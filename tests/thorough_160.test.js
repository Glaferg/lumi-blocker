"use strict";
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { spawnSync } = require("child_process");
const W = require("../extension/watch-logic.js");
const DATA = require("../extension/profile.json");

test("1.6.0 and 1.8.6 agree on the synthetic Gemma replies", () => {
  const script = path.join(__dirname, "../tools/replay_thorough.py");
  const fixture = path.join(__dirname, "fixtures/thorough_synthetic.jsonl");
  const run = spawnSync("python3", [script, fixture], { encoding: "utf8" });
  assert.strictEqual(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^match\s*$/m);
});

test("exactly is a blank start and correct keeps the current list", () => {
  const current = { sites: ["reddit.com"], exceptions: [], similar: true };
  const exact = W.applyBetaIdentity("exactly", current);
  assert.deepStrictEqual(exact.settings.sites, []);
  assert.strictEqual(exact.settings.blankStart, true);
  assert.strictEqual(exact.clearProfile, true);
  const kept = W.applyBetaIdentity("correct", current);
  assert.strictEqual(kept.settings, current);
  assert.strictEqual(kept.clearProfile, false);
});

test("textSample matches 1.6.0 and an address title is blank", () => {
  const S = require("../extension/similar-logic.js");
  const { spawnSync } = require("child_process");
  const samples = [
    "The dragon and the knight. Kudos kudos kudos. Bookmarks. Comments. Kudos dragon knight chapter fandom.",
    "Lecture notes homework circuits voltage physics.",
    "hi there"
  ];
  for (const text of samples) {
    const run = spawnSync("python3", ["-c",
      "import json,sys\nsys.path.insert(0,'host')\nimport similar\nprint(json.dumps(similar.text_sample(sys.argv[1])))",
      text], { encoding: "utf8" });
    assert.strictEqual(run.status, 0, run.stderr);
    const py = JSON.parse(run.stdout);
    const js = S.textSample(text);
    assert.deepStrictEqual(js, py);
  }
  const fic = S.textSample(samples[0]);
  assert.ok(fic.words.includes("kudos"));
  assert.ok(!fic.words.includes("the"));
  const user = S.thoroughUser({ url: "http://memes.test:8777/bare.html", title: "memes.test:8777/bare.html" });
  assert.match(user, /Tab title: \(none\)/);
  assert.doesNotMatch(user, /Most frequent words/);
  const summary = S.historySummary({
    caught: {
      "memes.test": { count: 2, last: 5, category: "memes or humor" },
      "a.test": { count: 2, last: 9 }
    },
    topics: { games: 1, memes: 3 },
    queries: ["q1", "q2"],
    keywords: ["fanfic"]
  });
  assert.strictEqual(summary,
    "Previously caught: a.test, memes.test (memes or humor)\n" +
    "Recurring topics: memes, games\n" +
    "Recent caught searches: q1; q2\n" +
    "Keywords he blocks in Cold Turkey: fanfic");
});

test("check-in counts ignored answers and Auto lock waits for N", () => {
  const prefs = { level: "thorough", checkInMinutes: 10, followUpMinutes: 5, gemmaLeadMs: 20000 };
  const start = 1000000;
  assert.strictEqual(W.checkInPlan(start + 10 * 60000 - 20000, { since: start }, prefs).action, "prefetch");
  const show = W.checkInPlan(start + 10 * 60000, {
    since: start, page: "p", askedPage: "p", askedAt: start + 10 * 60000 - 20000,
    verdictPage: "p", verdictAt: start + 10 * 60000 - 9000, verdict: { decision: "close", confidence: 0.9 }
  }, prefs);
  assert.strictEqual(show.which, "checkin");
  const ignored = W.checkInPlan(start + 5 * 60000, { since: start, shownAt: start }, prefs);
  assert.strictEqual(ignored.action, "ignored");
  const followPrefs = Object.assign({}, prefs, { followUpMinutes: 5 });
  const follow = (verdict) => W.checkInPlan(start + 5 * 60000, {
    since: start, shownAt: start, answered: "no", followSince: start, page: "p",
    askedPage: "p", askedAt: start + 5 * 60000 - 20000, verdictPage: "p", verdictAt: start + 5 * 60000 - 5000, verdict
  }, followPrefs);
  // 1.9.1.7: only a clearly-work page skips the follow-up. Unsure leaves still check in.
  assert.strictEqual(follow({ decision: "leave", confidence: 0.9, category: "science or math learning" }).action, "idle");
  assert.strictEqual(follow({ decision: "leave", confidence: 0.9 }).action, "show");
  assert.strictEqual(follow({ decision: "leave", confidence: 0.6, category: "programming or documentation" }).action, "show");
  const followClose = follow({ decision: "close", confidence: 0.85 });
  assert.strictEqual(followClose.which, "follow");
});

test("1.9.2.0 strike rule: a due check-in counts; Yes takes it back; the one after the limit starts a session", () => {
  assert.strictEqual(W.strikeLimitOf({}), 2);
  assert.strictEqual(W.strikeLimitOf({ strikeLimit: 0 }), 0);
  assert.strictEqual(W.strikeLimitOf({ strikeLimit: "5" }), 5);
  assert.strictEqual(W.strikeLimitOf({ strikeLimit: 99 }), 20);
  // Settings from before 1.9.2.0 keep their Auto lock number.
  assert.strictEqual(W.strikeLimitOf({ autoLock: true, autoLockWhen: "immediate" }), 1);
  assert.strictEqual(W.strikeLimitOf({ autoLock: true, autoLockWhen: "after", autoLockAfter: 3 }), 3);
  assert.strictEqual(W.strikeLimitOf({ autoLock: false }), 2);
  assert.strictEqual(W.strikeLimitFromMessage({ strikeLimit: 4 }, 2), 4);
  assert.strictEqual(W.strikeLimitFromMessage({ autoLock: false }, 2), 0);
  assert.strictEqual(W.strikeLimitFromMessage({}, 3), 3);
  let count = 0;
  const one = W.strikePlan(count, 2); assert.strictEqual(one.action, "show"); assert.strictEqual(one.count, 1);
  count = one.count;
  const two = W.strikePlan(count, 2); assert.strictEqual(two.action, "show"); assert.strictEqual(two.count, 2);
  count = two.count;
  const three = W.strikePlan(count, 2); assert.strictEqual(three.action, "session"); assert.strictEqual(three.count, 0);
  assert.strictEqual(W.strikePlan(50, 0).action, "show");
  assert.strictEqual(W.strikeAfterYes(1), 0);
  assert.strictEqual(W.strikeAfterYes(2), 1);
  assert.strictEqual(W.strikeAfterYes(0), 0);
  // Copy: under 25 words, one physical action, no lost-time words.
  assert.ok(W.STRIKE_TEXT.split(/\s+/).length < 25);
  assert.doesNotMatch(W.STRIKE_TEXT, /wast|lost|minutes|hours|time/i);
});

test("1.9.2.0 strikes survive leaving and coming back; only a new session wipes them", () => {
  const now = 1e12;
  const idle = { active: false, endsAt: 0 };
  let st = W.strikesNow({ count: 1, session: 0 }, idle, now);
  assert.strictEqual(st.count, 1);
  st = W.strikesNow(st, idle, now + 600000);           // back to work, clicking around
  assert.strictEqual(st.count, 1);
  const sess = { active: true, startedAt: now + 700000, endsAt: now + 9e6 };
  st = W.strikesNow({ count: 2, session: st.session }, sess, now + 700001);
  assert.strictEqual(st.count, 0);
  assert.strictEqual(st.session, sess.startedAt);
  st = W.strikesNow({ count: 1, session: st.session }, sess, now + 800000);   // same session: counts again
  assert.strictEqual(st.count, 1);
});

test("blank start is kept and an empty Thorough list can start once", () => {
  const cur = { sites: [], exceptions: [], similar: true, blankStart: true, betaApplied: "exactly" };
  const merged = W.mergeSettings(cur, [], [], true);
  assert.strictEqual(merged.settings.blankStart, true);
  assert.strictEqual(merged.settings.betaApplied, "exactly");
  const started = W.planStart(null, 1000, 30, [], { blankStart: true });
  assert.strictEqual(started.started, true);
  assert.deepStrictEqual(started.state.patterns, []);
});
