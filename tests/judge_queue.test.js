"use strict";
// 1.9.1.7: the shared per-tab judging queue and the check-in plan around it.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const Q = require(path.join(__dirname, "../extension/judge-queue.js"));
const W = require(path.join(__dirname, "../extension/watch-logic.js"));

function deferred() { let resolve; const p = new Promise(r => { resolve = r; }); return { p, resolve }; }

test("one judgment per tab: the same key joins, a new key waits (newest only)", async () => {
  let clock = 0;
  const q = Q.create({ now: () => clock, retryMs: 60000 });
  const runs = [];
  const gate = deferred();
  const job = (name, p) => async () => { runs.push(name); await p; return { decision: name }; };
  const a = q.request(1, "a", job("a", gate.p));
  const a2 = q.request(1, "a", job("a-again"));
  assert.ok(a.started && a2.joined);
  const b = q.request(1, "b", job("b"));
  const c = q.request(1, "c", job("c"));
  assert.ok(b.queued && c.queued);
  const other = q.request(2, "a", job("tab2"));
  assert.ok(other.started, "another tab is not blocked");
  gate.resolve();
  const [ra, rb, rc] = await Promise.all([a.promise, b.promise, c.promise]);
  assert.strictEqual(ra.verdict.decision, "a");
  assert.strictEqual(ra.current, true);
  assert.ok(rb.dropped, "an older waiting key is dropped");
  assert.strictEqual(rc.verdict.decision, "c");
  assert.deepStrictEqual(runs.filter(r => r !== "tab2"), ["a", "c"]);
});

test("a flight with no answer for retryMs is lost; a late answer arrives as not current", async () => {
  let clock = 0;
  const q = Q.create({ now: () => clock, retryMs: 60000 });
  const slow = deferred();
  const first = q.request(1, "p", async () => { await slow.p; return { decision: "close" }; });
  clock = 30000;
  assert.ok(q.inFlight(1, "p"));
  assert.ok(q.request(1, "p", async () => ({})).joined);
  clock = 61000;
  assert.ok(!q.inFlight(1, "p"), "lost after 60 s");
  const second = q.request(1, "p", async () => ({ decision: "leave" }));
  assert.ok(second.started, "asked again");
  const r2 = await second.promise;
  assert.strictEqual(r2.current, true);
  slow.resolve();
  const r1 = await first.promise;
  assert.strictEqual(r1.current, false);
  assert.strictEqual(r1.verdict.decision, "close");
});

test("serial queues run one job at a time across tabs; errors become results", async () => {
  const q = Q.create({ serial: true });
  let running = 0, peak = 0;
  const job = (fail) => async () => {
    running++; peak = Math.max(peak, running);
    await new Promise(r => setTimeout(r, 5));
    running--;
    if (fail) throw new Error("model down");
    return { decision: "leave" };
  };
  const outs = await Promise.all([1, 2, 3].map(id => q.request(id, "k" + id, job(id === 2)).promise));
  assert.strictEqual(peak, 1);
  assert.strictEqual(outs[1].verdict, null);
  assert.match(String(outs[1].error), /model down/);
});

test("memo: remember, recall with a max age, forget", () => {
  let clock = 0;
  const q = Q.create({ now: () => clock });
  q.remember("google.com/maps", { decision: "leave" });
  clock = 10 * 60000;
  assert.ok(q.recall("google.com/maps"));
  assert.strictEqual(q.recall("google.com/maps", 5 * 60000), null);
  q.forgetKey("google.com/maps");
  assert.strictEqual(q.recall("google.com/maps"), null);
});

test("check-in plan: a lost question is asked again; no answer at all still checks in after the grace", () => {
  const prefs = { level: "thorough", checkInOn: true, checkInMinutes: 1, gemmaLeadMs: 20000 };
  const t0 = 1_000_000;
  const d = { since: t0, page: "p", askedPage: "p", askedAt: t0 + 40000 };
  assert.strictEqual(W.checkInPlan(t0 + 60000, d, prefs, { inFlight: true }).action, "idle");
  assert.strictEqual(W.checkInPlan(t0 + 60000 + 20000 + W.CHECKIN_GRACE_MS, d, prefs, { inFlight: true }).reason, "no answer");
  assert.strictEqual(W.checkInPlan(t0 + 40000 + 60000, d, prefs, { inFlight: false }).action, "show");
  const early = { since: t0, page: "p", askedPage: "p", askedAt: t0 + 40000 };
  assert.strictEqual(W.checkInPlan(t0 + 55000, early, prefs, { inFlight: false, retryMs: 10000 }).action, "prefetch", "lost: ask again");
  // A clearly-work page never checks in, however long.
  const work = { since: t0, page: "p", askedPage: "p", askedAt: t0 + 40000, verdictPage: "p", verdictAt: t0 + 45000,
                 verdict: { decision: "leave", source: "allowlist" } };
  assert.strictEqual(W.checkInPlan(t0 + 3600000, work, prefs).action, "idle");
  // Off, or not Thorough, stays idle.
  assert.strictEqual(W.checkInPlan(t0 + 3600000, d, Object.assign({}, prefs, { checkInOn: false })).action, "idle");
});

test("check-in dwell: a sibling tab on the same site keeps the start and a Yes", () => {
  const now = 2_000_000;
  const sib = { site: "comic.test", since: now - 50000, lastSeen: now - 2000, answered: "yes", shownAt: now - 10000 };
  const d = W.stepCheckInDwell(null, { site: "comic.test", page: "x", url: "x", host: "comic.test", now, sibling: sib }).dwell;
  assert.strictEqual(d.since, now - 50000);
  assert.strictEqual(d.answered, "yes");
  const stale = Object.assign({}, sib, { lastSeen: now - 6 * 60000 });
  assert.strictEqual(W.stepCheckInDwell(null, { site: "comic.test", page: "x", url: "x", host: "comic.test", now, sibling: stale }).dwell.since, now);
});

test("web apps: Maps pans share one scope; searches and other sites keep their own", () => {
  const maps = ["https://www.google.com/maps/@37.77,-122.41,14z", "https://www.google.com/maps/place/X/@1,2,3z/data=!3m1", "https://maps.google.com/"];
  for (const u of maps) { assert.strictEqual(W.verdictScope(u, []), "google.com/maps"); assert.strictEqual(W.pageScopeKey(u), "google.com/maps"); }
  assert.strictEqual(W.httpLeft(maps[1], maps[0]), false);
  assert.strictEqual(W.verdictScope("https://www.google.com/maps/search/coffee/@1,2,3z", []), "google.com/maps/search/coffee");
  assert.strictEqual(W.verdictScope("https://www.google.com/search?q=steven+universe", []), "google.com/search?q=steven universe");
  assert.strictEqual(W.verdictScope("https://calendar.google.com/calendar/u/0/r/week/2026/11/18", []), "calendar.google.com");
  assert.strictEqual(W.verdictScope("https://docs.google.com/document/d/abc/edit", []), "docs.google.com/document/d/abc");
  assert.strictEqual(W.appScopeKey("https://www.youtube.com/watch?v=1"), null);
});

test("timer done: a stop marks the watch stoppedEarly; a natural end and an extension do not", () => {
  const t0 = 1_000_000, M = 60000;
  const st = W.planStart(null, t0, 60, ["reddit.com"], { similar: true, exceptions: [] }).state;
  assert.ok(!st.stoppedEarly);
  const ended = W.planExpire(st, st.endsAt);
  assert.strictEqual(ended.active, false);
  assert.ok(!ended.stoppedEarly, "ran out on its own");
  const shortened = W.planStop(st, t0 + 5 * M);
  assert.strictEqual(shortened.changed, true);
  assert.strictEqual(shortened.state.stoppedEarly, true);
  const pend = W.schedulePending(st, t0 + 20 * M, "stop", "").state;
  const due = W.applyDue({ sites: [], exceptions: [], similar: true }, pend, t0 + 36 * M);
  assert.strictEqual(due.watch.active, false);
  assert.strictEqual(due.watch.stoppedEarly, true);
  const extended = W.planStart(shortened.state, t0 + 6 * M, 30, ["reddit.com"], { similar: true, exceptions: [] }).state;
  assert.strictEqual(extended.stoppedEarly, false, "extending again clears it");
});
