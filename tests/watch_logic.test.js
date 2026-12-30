// node --test tests/  (pure rules for the watch window, fake clock)
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const W = require("../extension/watch-logic.js");
const S = require("../extension/similar-logic.js");
const MIN = 60000, T0 = Date.UTC(2026, 9, 22, 20, 0, 0);
const SITES = ["reddit.com", "tvtropes.org", "archiveofourown.org"];

test("normalize patterns", () => {
  assert.strictEqual(W.normalizePattern("https://www.Reddit.com/r/x"), "reddit.com");
  assert.strictEqual(W.normalizePattern("*.pixiv.net"), "pixiv.net");
  assert.strictEqual(W.normalizePattern("tumblr.com:443"), "tumblr.com");
  assert.strictEqual(W.normalizePattern("com"), null);
  assert.strictEqual(W.normalizePattern("# comment"), null);
  assert.strictEqual(W.normalizePattern("bad host!"), null);
  assert.deepStrictEqual(W.normalizePatterns(["a.com", "A.com", "", "x y"]), { ok: ["a.com"], bad: ["x y"] });
});

test("a listed host closes itself, www, and other subdomains; sign-in hosts do not", () => {
  const P = ["reddit.com", "fanfiction.net", "youtube.com"];
  assert.ok(W.urlMatches("https://reddit.com/", P));
  assert.ok(W.urlMatches("https://www.reddit.com/r/physics", P));
  assert.ok(W.urlMatches("https://www.youtube.com/watch?v=1", ["youtube.com"]));
  assert.ok(W.urlMatches("https://old.reddit.com/r/physics", P));
  assert.ok(W.urlMatches("http://m.fanfiction.net:8080/s/1", P));
  assert.ok(W.urlMatches("https://music.youtube.com/watch", ["youtube.com"]));
  assert.ok(!W.urlMatches("https://music.youtube.com/watch", ["youtube.com"], ["music.youtube.com"]));
  assert.ok(!W.urlMatches("https://accounts.youtube.com/ServiceLogin", ["youtube.com"]));
  assert.ok(!W.urlMatches("https://accounts.youtube.com/", ["accounts.youtube.com"]));
  assert.ok(!W.urlMatches("https://accounts.google.com/", ["google.com"]));
  assert.ok(!W.urlMatches("https://accounts.firefox.com/", P));
  assert.ok(!W.urlMatches("https://login.pepperdine.edu/", P));
  assert.ok(!W.urlMatches("https://duo.pepperdine.edu/", P));
  assert.ok(!W.urlMatches("https://api-1.duosecurity.com/frame", P));
  assert.ok(W.urlMatches("https://old.reddit.com/", ["old.reddit.com"]));
  assert.ok(!W.urlMatches("https://notreddit.com/", P));
  assert.ok(!W.urlMatches("https://reddit.com.evil.org/", P));
  assert.ok(!W.urlMatches("https://example.org/?u=reddit.com", P));
  assert.ok(!W.urlMatches("moz-extension://abc/blocked.html?reddit.com", P));
  assert.ok(!W.urlMatches("about:blank", P));
  assert.ok(!W.urlMatches("not a url", P));
  assert.strictEqual(W.pageException("https://www.ejmastnak.com/vim/?q=1"), "ejmastnak.com/vim");
  assert.strictEqual(W.pageException("https://ejmastnak.com/"), "ejmastnak.com");
  assert.strictEqual(W.pageException("http://home.test/"), "home.test");
  assert.strictEqual(W.normalizePattern("duckduckgo.com/"), "duckduckgo.com");
  assert.strictEqual(W.normalizePattern("ptable.com/"), "ptable.com");
  assert.ok(W.exceptionCovers("https://www.ejmastnak.com/vim?x=1", ["ejmastnak.com/vim"]));
  assert.ok(!W.exceptionCovers("https://ejmastnak.com/other", ["ejmastnak.com/vim"]));
  assert.ok(!W.urlMatches("https://www.ejmastnak.com/vim?x=1", ["ejmastnak.com"], ["ejmastnak.com/vim"]));
  assert.ok(W.urlMatches("https://ejmastnak.com/other", ["ejmastnak.com"], ["ejmastnak.com/vim"]));
  assert.ok(W.exceptionCovers("https://music.youtube.com/watch", ["music.youtube.com"]));
});

test("a path prefix blocks that path, and a session block is the registrable domain", () => {
  assert.strictEqual(W.normalizePattern("youtube.com/shorts"), "youtube.com/shorts");
  assert.strictEqual(W.normalizePattern("https://www.youtube.com/shorts/abc"), "youtube.com");
  assert.strictEqual(W.normalizePattern("https://www.Reddit.com/r/x"), "reddit.com");
  const shorts = ["youtube.com/shorts"];
  assert.ok(W.urlMatches("https://www.youtube.com/shorts/abc", shorts));
  assert.ok(W.urlMatches("https://m.youtube.com/shorts", shorts));
  assert.ok(!W.urlMatches("https://www.youtube.com/watch?v=1", shorts));
  assert.ok(!W.urlMatches("https://accounts.youtube.com/shorts", shorts));
  assert.ok(W.urlMatches("https://help.x.com/en", ["x.com"]));
  let st = W.planStart(null, T0, 30, ["reddit.com"]).state;
  st = W.noteSessionBlock(st, "www.anilist.co");
  assert.strictEqual(W.registrableDomain("www.anilist.co"), "anilist.co");
  assert.strictEqual(W.registrableDomain("boards.4chan.org"), "4chan.org");
  assert.strictEqual(W.registrableDomain("news.bbc.co.uk"), "bbc.co.uk");
  assert.ok(W.sessionCovers("https://anilist.co/anime/2", st));
  assert.ok(!W.sessionCovers("https://example.org/", st));
  const yt = W.noteSessionBlock(st, "youtube.com");
  assert.ok(W.sessionCovers("https://www.youtube.com/feed", yt));
  assert.ok(!W.sessionCovers("https://accounts.youtube.com/", yt));
  const kept = Object.assign({}, yt, { exceptions: yt.exceptions.concat(["music.youtube.com"]) });
  assert.ok(!W.sessionCovers("https://music.youtube.com/watch", kept));
  const ended = W.planExpire(Object.assign({}, yt, { endsAt: T0 }), T0);
  assert.strictEqual(ended.active, false);
  assert.ok(!ended.sessionBlocked);
  const seeded = W.seedDefaults({ sites: ["reddit.com"], exceptions: [], similar: true }, W.SEED_17);
  assert.ok(seeded.sites.includes("4chan.org"));
  assert.ok(seeded.sites.includes("youtube.com/shorts"));
  assert.strictEqual(seeded.seeded17, true);
  assert.ok(!W.seedDefaults(seeded, ["nope.com"]).sites.includes("nope.com"));
  const allow = ["google.com", "edu", "github.com"];
  assert.strictEqual(W.sessionScope("https://www.youtube.com/shorts/abc", ["youtube.com/shorts"]), "youtube.com/shorts/abc");
  assert.strictEqual(W.sessionScope("https://www.youtube.com/watch?v=1", ["youtube.com/shorts"]), "youtube.com/watch?v=1");
  assert.strictEqual(W.sessionScope("https://www.youtube.com/watch", ["youtube.com/shorts"]), null);
  assert.strictEqual(W.sessionScope("https://www.youtube.com/", ["reddit.com"]), null);
  assert.strictEqual(W.sessionScope("https://anilist.co/anime/2", []), "anilist.co/anime/2");
  assert.strictEqual(W.sessionScope("https://medium.com/some-story", []), "medium.com/some-story");
  assert.strictEqual(W.sessionScope("https://www.google.com/search?q=cats", [], { allowSuffixes: allow }), "google.com/search?q=cats");
  assert.strictEqual(W.sessionScope("https://www.google.com/search", [], { allowSuffixes: allow }), null);
  assert.strictEqual(W.sessionScope("https://github.com/foo/bar", [], { allowSuffixes: allow }), "github.com/foo/bar");
  assert.strictEqual(W.sessionScope("https://www.reddit.com/r/x", []), "reddit.com/r/x");
  assert.strictEqual(W.pageScopeKey("https://m.youtube.com/watch?v=9&t=10"), "youtube.com/watch?v=9");
  assert.strictEqual(W.pageScopeKey("https://www.youtube.com/watch?v=9&list=PL"), "youtube.com/watch?v=9");
  assert.strictEqual(W.pageScopeKey("https://www.youtube.com/playlist?list=PL"), "youtube.com/playlist?list=pl");
  assert.strictEqual(W.pageScopeKey("https://duckduckgo.com/?q=cats"), "duckduckgo.com?q=cats");
  assert.strictEqual(S.pageScopeKey("https://m.youtube.com/watch?v=9&t=10"), W.pageScopeKey("https://m.youtube.com/watch?v=9&t=10"));
  assert.strictEqual(S.pageScopeKey("https://www.google.com/search?q=cats"), W.pageScopeKey("https://www.google.com/search?q=cats"));
  assert.ok(S.listedUrl("https://www.youtube.com/watch?v=9", ["youtube.com/watch?v=9"]));
  assert.ok(!S.listedUrl("https://www.youtube.com/watch?v=1", ["youtube.com/watch?v=9"]));
  assert.ok(!S.listedUrl("https://www.youtube.com/watch", ["youtube.com/watch?v=9"]));
  let vid = W.planStart(null, T0, 30, ["youtube.com/shorts"]).state;
  vid = W.noteSessionBlock(vid, "youtube.com/watch?v=9");
  assert.ok(W.sessionCovers("https://m.youtube.com/watch?v=9", vid));
  assert.ok(W.sessionCovers("https://www.youtube.com/watch?v=9&t=10", vid));
  assert.ok(!W.sessionCovers("https://www.youtube.com/watch?v=1", vid));
  assert.ok(!W.sessionCovers("https://www.youtube.com/watch?v=2", vid));
  assert.ok(!W.sessionCovers("https://www.youtube.com/watch", vid));
  assert.ok(W.opinionHits("https://www.youtube.com/watch?v=9", "youtube.com/watch?v=9"));
  assert.ok(W.opinionHits("https://m.youtube.com/watch?v=9&t=3", "youtube.com/watch?v=9"));
  assert.ok(!W.opinionHits("https://www.youtube.com/watch?v=1", "youtube.com/watch?v=9"));
  assert.ok(!W.opinionHits("https://www.youtube.com/watch?v=2", "youtube.com/watch?v=9"));
  let ddg = W.planStart(null, T0, 30, ["reddit.com"]).state;
  ddg = W.noteSessionBlock(ddg, "duckduckgo.com?q=cats");
  assert.deepStrictEqual(ddg.sessionBlocked, ["duckduckgo.com?q=cats"]);
  assert.ok(W.sessionCovers("https://duckduckgo.com/?q=cats", ddg));
  assert.ok(!W.sessionCovers("https://duckduckgo.com/?q=dogs", ddg));
  assert.strictEqual(W.verdictScope("https://www.google.com/search?q=calculus", allow), "google.com/search?q=calculus");
  assert.strictEqual(W.verdictScope("https://www.google.com/search?q=funny+memes", allow), "google.com/search?q=funny memes");
  assert.notStrictEqual(
    W.verdictScope("https://www.google.com/search?q=calculus", allow),
    W.verdictScope("https://www.google.com/search?q=funny+memes", allow)
  );
  assert.strictEqual(W.verdictScope("https://www.youtube.com/watch?v=1", []), "youtube.com/watch?v=1");
  assert.strictEqual(W.verdictScope("https://www.youtube.com/watch?v=2", []), "youtube.com/watch?v=2");
  assert.strictEqual(W.verdictScope("https://www.reddit.com/r/x", []), "reddit.com");
  let scoped = W.planStart(null, T0, 30, ["youtube.com/shorts"]).state;
  scoped = W.noteSessionBlock(scoped, "youtube.com/shorts");
  assert.ok(W.sessionCovers("https://m.youtube.com/shorts/zzz", scoped));
  assert.ok(!W.sessionCovers("https://www.youtube.com/watch?v=1", scoped));
  assert.ok(W.opinionHits("https://m.youtube.com/shorts/zzz", "youtube.com/shorts"));
  assert.ok(!W.opinionHits("https://www.youtube.com/watch?v=1", "youtube.com/shorts"));
  assert.ok(W.opinionHits("https://www.youtube.com/watch?v=1", "youtube.com"));
  assert.ok(!W.opinionHits("https://example.org/", "youtube.com/shorts"));
});

test("minutes must be 1-720", () => {
  for (const m of [0, 721, 1.5, "10", -5]) assert.throws(() => W.planStart(null, T0, m, SITES));
  assert.ok(W.planStart(null, T0, 1, SITES).started);
  assert.ok(W.planStart(null, T0, 240, SITES).started);
  assert.ok(W.planStart(null, T0, 720, SITES).started);
});

test("fresh start", () => {
  const p = W.planStart(null, T0, 60, SITES);
  assert.deepStrictEqual(p.state, { active: true, startedAt: T0, endsAt: T0 + 60 * MIN,
    patterns: SITES, exceptions: [], similar: true, closedCount: 0, similarClosedCount: 0, recent: [],
    notified: false });
  assert.strictEqual(W.planStart(null, T0, 60, SITES, { similar: false }).state.similar, false);
  assert.throws(() => W.planStart(null, T0, 60, []), /no site patterns/);
  assert.throws(() => W.planStart(null, T0, 60, ["ok.com", "nope"]), /invalid/);
});

test("starting again while active only extends, never shortens; patterns only grow", () => {
  let st = W.planStart(null, T0, 120, SITES).state;
  st.closedCount = 3; st.notified = true;
  const shorter = W.planStart(st, T0 + 10 * MIN, 30, ["pixiv.net"]);
  assert.strictEqual(shorter.state.endsAt, T0 + 120 * MIN);
  assert.strictEqual(shorter.extended, false);
  const added = W.planStart(st, T0 + 10 * MIN, 30, ["pixiv.net"], { add: true });
  assert.strictEqual(added.state.endsAt, T0 + 150 * MIN);
  assert.strictEqual(added.extended, true);
  assert.deepStrictEqual(shorter.state.patterns, SITES.concat(["pixiv.net"]));
  assert.strictEqual(shorter.state.startedAt, T0);
  assert.strictEqual(shorter.state.closedCount, 3);
  assert.strictEqual(shorter.state.notified, true);
  const longer = W.planStart(st, T0 + 100 * MIN, 60, []);
  assert.strictEqual(longer.state.endsAt, T0 + 160 * MIN);
  assert.ok(longer.extended);
  const addedLong = W.planStart(st, T0 + 100 * MIN, 60, [], { add: true });
  assert.strictEqual(addedLong.state.endsAt, T0 + 180 * MIN);
});

test("stop shortens to start+15 only", () => {
  const st = W.planStart(null, T0, 90, SITES).state;
  const s = W.planStop(st, T0 + 5 * MIN);
  assert.ok(s.changed);
  assert.strictEqual(s.state.endsAt, T0 + 15 * MIN);
  assert.ok(W.isActive(s.state, T0 + 5 * MIN));         // never cancels outright
  const again = W.planStop(s.state, T0 + 6 * MIN);
  assert.ok(!again.changed);
  assert.strictEqual(again.state.endsAt, T0 + 15 * MIN);
});

test("stop after 15 minutes is a no-op", () => {
  const st = W.planStart(null, T0, 90, SITES).state;
  const s = W.planStop(st, T0 + 20 * MIN);
  assert.ok(!s.changed);
  assert.strictEqual(s.state, st);
  assert.match(s.reason, /15 minutes have passed/);
  assert.strictEqual(W.status(st, T0 + 20 * MIN).minutesLeft, 70);
});

test("stop never lengthens a short window", () => {
  const st = W.planStart(null, T0, 5, SITES).state;
  const s = W.planStop(st, T0 + MIN);
  assert.ok(!s.changed);
  assert.strictEqual(s.state.endsAt, T0 + 5 * MIN);
});

test("extend after stop works; stop floor stays tied to the original start", () => {
  let st = W.planStop(W.planStart(null, T0, 90, SITES).state, T0 + MIN).state;
  st = W.planStart(st, T0 + 2 * MIN, 60, []).state;
  assert.strictEqual(st.endsAt, T0 + 62 * MIN);
  const stacked = W.planStart(W.planStop(W.planStart(null, T0, 90, SITES).state, T0 + MIN).state, T0 + 2 * MIN, 60, [], { add: true }).state;
  assert.strictEqual(stacked.endsAt, T0 + 75 * MIN);
  assert.strictEqual(W.planStop(st, T0 + 3 * MIN).state.endsAt, T0 + 15 * MIN);
});

test("expiry, status, restart in a new window", () => {
  const st = W.planStart(null, T0, 30, SITES).state;
  assert.strictEqual(W.planExpire(st, T0 + 29 * MIN), st);
  const ex = W.planExpire(st, T0 + 30 * MIN);
  assert.strictEqual(ex.active, false);
  const early = W.applyDue({ sites: [], exceptions: [], similar: true },
    Object.assign({}, st, { sessionBlocked: ["reddit.com"], pending: [{ action: "stop", dueAt: T0 + MIN }] }), T0 + MIN);
  assert.strictEqual(early.watch.active, false);
  assert.ok(!early.watch.sessionBlocked, "an early stop drops the session block list");
  const leftover = W.planExpire({ active: false, sessionBlocked: ["reddit.com"] }, T0);
  assert.ok(!leftover.sessionBlocked, "an inactive watch does not keep session blocks");
  const s = W.status(ex, T0 + 31 * MIN);
  assert.strictEqual(s.active, false);
  assert.strictEqual(s.minutesLeft, 0);
  assert.ok(!W.planStop(ex, T0 + 31 * MIN).changed);
  const fresh = W.planStart(ex, T0 + 40 * MIN, 20, ["pixiv.net"]);
  assert.ok(fresh.started);
  assert.strictEqual(fresh.state.startedAt, T0 + 40 * MIN);
  assert.deepStrictEqual(fresh.state.patterns, ["pixiv.net"]);
  const st2 = W.status(W.planStart(null, T0, 30, SITES).state, T0 + 10 * MIN);
  assert.deepStrictEqual([st2.active, st2.minutesLeft, st2.endsAt], [true, 20, new Date(T0 + 30 * MIN).toISOString()]);
});

test("similar checks: can switch on mid-window, never off", () => {
  let st = W.planStart(null, T0, 60, SITES, { similar: false }).state;
  assert.strictEqual(st.similar, false);
  const on = W.planStart(st, T0 + MIN, 10, [], { similar: true });
  assert.ok(on.similarTurnedOn);
  assert.strictEqual(on.state.similar, true);
  const off = W.planStart(on.state, T0 + 2 * MIN, 10, [], { similar: false });
  assert.strictEqual(off.state.similar, true);
  assert.strictEqual(W.planStop(on.state, T0 + 3 * MIN).state.similar, true);
});

test("exceptions only at window start; they beat the list", () => {
  const st = W.planStart(null, T0, 60, ["youtube.com"], { exceptions: ["music.youtube.com"] }).state;
  assert.ok(W.urlMatches("https://www.youtube.com/watch?v=1", st.patterns, st.exceptions));
  assert.ok(!W.urlMatches("https://music.youtube.com/", st.patterns, st.exceptions));
  const more = W.planStart(st, T0 + MIN, 60, [], { exceptions: ["www.youtube.com"] });
  assert.deepStrictEqual(more.state.exceptions, ["music.youtube.com"]);   // can't widen mid-window
  assert.strictEqual(more.ignoredExceptions, 1);
  const messy = W.planStart(null, T0, 60, SITES, { exceptions: ["bad host", "duckduckgo.com/"] });
  assert.strictEqual(messy.started, true);
  assert.deepStrictEqual(messy.state.exceptions, ["duckduckgo.com"]);
  assert.deepStrictEqual(messy.droppedExceptions, ["bad host"]);
});

test("semantic candidates skip listed hosts, their subdomains, exceptions, sign-in, and local", () => {
  const st = W.planStart(null, T0, 60, ["reddit.com"], { exceptions: ["music.youtube.com"] }).state;
  assert.ok(W.semanticCandidate("https://9gag.com/", st));
  assert.ok(!W.semanticCandidate("https://old.reddit.com/", st));
  assert.ok(!W.semanticCandidate("https://www.reddit.com/", st));
  assert.ok(!W.semanticCandidate("https://reddit.com/r/all", st));
  assert.ok(!W.semanticCandidate("https://music.youtube.com/", st));
  assert.ok(!W.semanticCandidate("https://accounts.youtube.com/", st));
  const open = W.planStart(null, T0, 60, ["youtube.com"]).state;
  assert.ok(!W.semanticCandidate("https://music.youtube.com/", open));
  assert.ok(!W.semanticCandidate("https://www.youtube.com/feed", open));
  for (const u of ["http://localhost:8000/", "http://127.0.0.1:3080/", "http://192.168.1.4/", "http://mac.local/",
                   "moz-extension://x/blocked.html", "about:blank", "file:///x"])
    assert.ok(!W.semanticCandidate(u, st), u);
  assert.ok(!W.semanticCandidate("https://9gag.com/", Object.assign({}, st, { similar: false })));
  assert.strictEqual(W.hostOf("https://WWW.Fimfiction.net/story/1"), "fimfiction.net");
});

test("recordClose counts every closed tab (3 in one sweep -> 3)", () => {
  let st = W.planStart(null, T0, 60, SITES).state;
  st = W.recordClose(st, [{ host: "reddit.com", reason: "exact" }, { host: "tvtropes.org", reason: "exact" },
                          { host: "9gag.com", reason: "similar", confidence: 0.9 }], T0 + MIN);
  assert.strictEqual(st.closedCount, 3);
  assert.strictEqual(st.similarClosedCount, 1);
  assert.strictEqual(st.notified, true);
  assert.strictEqual(W.recordClose(st, [], T0).closedCount, 3);
  for (let i = 0; i < 30; i++) st = W.recordClose(st, [{ host: "x" + i + ".com", reason: "exact" }], T0);
  assert.strictEqual(st.closedCount, 33);
  assert.strictEqual(st.recent.length, 20);
  const s = W.status(st, T0 + 2 * MIN);
  assert.strictEqual(s.recent.length, 10);
  assert.strictEqual(s.similarClosedCount, 1);
  assert.strictEqual(s.similar, true);
});

test("remembered settings: grow freely, shrinking needs approval", () => {
  let m = W.mergeSettings(null, ["reddit.com"], ["music.youtube.com"], undefined);
  assert.deepStrictEqual(m.settings, { sites: ["reddit.com"], exceptions: ["music.youtube.com"], similar: true });
  m = W.mergeSettings(m.settings, ["pixiv.net"], [], true);
  assert.deepStrictEqual(m.settings.sites, ["reddit.com", "pixiv.net"]);
  assert.deepStrictEqual(m.needsApproval, []);
  const m2 = W.mergeSettings(m.settings, [], ["www.reddit.com"], false);
  assert.deepStrictEqual(m2.settings, m.settings);                  // nothing weakened
  assert.deepStrictEqual(m2.needsApproval.map(x => x.action), ["allow", "similar-off"]);
  assert.strictEqual(W.mergeSettings(null, ["a.com"], [], false).settings.similar, false); // first setup only
  assert.throws(() => W.mergeSettings(null, ["bad host"], [], true), /invalid/);
});

test("approval payloads are exact and bound to one action", () => {
  const n = "0123456789abcdef0123456789abcdef";
  const p = W.makePayload("remove", "https://www.Reddit.com/r/x", n, 123);
  assert.strictEqual(p, "lumi-approve|v1|remove|reddit.com|" + n + "|123");
  assert.deepStrictEqual(W.parsePayload(p), { action: "remove", arg: "reddit.com", nonce: n, expiresAt: 123 });
  assert.strictEqual(W.makePayload("stop", "ignored", n, 1), "lumi-approve|v1|stop||" + n + "|1");
  for (const bad of ["", "x", p + "|", p.replace("v1", "v2"), p.replace("remove", "extend"), p.replace(n, "zz"), 5])
    assert.strictEqual(W.parsePayload(bad), null, String(bad));
  assert.throws(() => W.makePayload("extend", "", n, 1));
  assert.throws(() => W.makePayload("remove", "not a host", n, 1));
});

test("applyApproved", () => {
  const set = { sites: ["reddit.com", "pixiv.net"], exceptions: [], similar: true };
  let w = W.planStart(null, T0, 90, set.sites).state;
  let r = W.applyApproved(set, w, { action: "stop", arg: "" }, T0 + MIN);
  assert.strictEqual(r.watch.endsAt, T0 + 15 * MIN);
  r = W.applyApproved(set, w, { action: "remove", arg: "pixiv.net" }, T0);
  assert.deepStrictEqual([r.settings.sites, r.watch.patterns], [["reddit.com"], ["reddit.com"]]);
  r = W.applyApproved(set, w, { action: "similar-off", arg: "" }, T0);
  assert.deepStrictEqual([r.settings.similar, r.watch.similar], [false, false]);
  r = W.applyApproved(set, null, { action: "allow", arg: "music.youtube.com" }, T0);
  assert.deepStrictEqual([r.settings.exceptions, r.watch], [["music.youtube.com"], null]);
});

test("long block confirm: formatting and the three choices", () => {
  assert.strictEqual(W.formatDurationShort(2 * 60 * 60000 + 30 * 60000), "2h30m");
  assert.strictEqual(W.formatDurationShort(2 * 60 * 60000), "2h");
  assert.strictEqual(W.formatDurationShort(45 * 60000), "45m");
  assert.strictEqual(W.formatDurationShort(60 * 60000), "1h");
  assert.strictEqual(W.formatDurationShort(90 * 60000), "1h30m");
  const hour = W.longBlockGate(60 * 60000, null);
  assert.strictEqual(hour.confirm, false);
  assert.strictEqual(hour.ms, 60 * 60000);
  const justOver = W.longBlockGate(61 * 60000, null);
  assert.strictEqual(justOver.confirm, true);
  const short = W.longBlockGate(15 * 60000, null);
  assert.strictEqual(short.confirm, false);
  assert.strictEqual(short.ms, 15 * 60000);
  const asked = W.longBlockGate(150 * 60000, null);
  assert.strictEqual(asked.confirm, true);
  assert.strictEqual(asked.label, "2h30m");
  const dropped = W.longBlockGate(150 * 60000, "drop");
  assert.strictEqual(dropped.drop, true);
  assert.strictEqual(dropped.confirm, false);
  const capped = W.longBlockGate(150 * 60000, "cap");
  assert.strictEqual(capped.ms, 60 * 60000);
  assert.strictEqual(capped.drop, false);
  const kept = W.longBlockGate(150 * 60000, "keep");
  assert.strictEqual(kept.ms, 150 * 60000);
  const extend = W.longBlockGate(90 * 60000, null);
  assert.strictEqual(extend.confirm, true);
  assert.strictEqual(extend.label, "1h30m");
  assert.strictEqual(W.longBlockGate(90 * 60000, "cap").ms, 60 * 60000);
  const page = require("fs").readFileSync(require("path").join(__dirname, "../extension/long.html"), "utf8");
  assert.match(page, /Are you sure\?/);
  assert.match(page, /A long block means you can't take a break when you want to\. Consider working in smaller periods instead!/);
  assert.match(page, /data-choice="drop"/);
  assert.match(page, /data-choice="cap"/);
  assert.match(page, />Work 1h</);
  assert.match(page, /data-choice="keep"/);
  const same = W.longWorkLabels(60 * 60000);
  assert.strictEqual(same.hideCap, true);
  assert.strictEqual(same.keep, "Work 1h");
  const longerLabel = W.longWorkLabels(90 * 60000);
  assert.strictEqual(longerLabel.hideCap, false);
  assert.strictEqual(longerLabel.keep, "Work 1h30m");
  const added = W.longBlockGate(20 * 60000, null, { totalMs: 70 * 60000 });
  assert.strictEqual(added.confirm, true);
  assert.strictEqual(added.label, "1h10m");
  assert.strictEqual(W.httpLeft("about:blank", "https://mathsisfun.com/"), false);
  assert.strictEqual(W.httpLeft("", "https://mathsisfun.com/"), false);
  assert.strictEqual(W.httpLeft("https://other.test/", "https://mathsisfun.com/"), true);
  assert.strictEqual(W.httpLeft("https://mathsisfun.com/", "https://mathsisfun.com/"), false);
  const ddg = "http://duckduckgo.com:18961/search?q=steven+universe+fanart&ia=images";
  assert.strictEqual(W.httpLeft(ddg, ddg), false);
  assert.strictEqual(W.httpLeft("http://duckduckgo.com:18961/search?q=steven%20universe%20fanart&ia=images", ddg), false);
  assert.strictEqual(W.httpLeft("http://duckduckgo.com:18961/search/?q=steven+universe+fanart&ia=images", ddg), false);
  assert.strictEqual(W.httpLeft("http://duckduckgo.com:18961/search?ia=images&q=steven+universe+fanart", ddg), false);
  assert.strictEqual(W.httpLeft("http://duckduckgo.com:18961/search?q=spin+angular+momentum", ddg), true);
});

test("Ctrl+Alt+S greylists one page, never the whole site", () => {
  assert.strictEqual(W.greylistException("https://duckduckgo.com/?q=cats"), "duckduckgo.com?q=cats");
  assert.strictEqual(W.greylistException("https://duckduckgo.com/?q=cats&ia=images"), "duckduckgo.com?q=cats");
  assert.strictEqual(W.greylistException("https://www.reddit.com/r/x/comments/ab/hi"), "reddit.com/r/x/comments/ab/hi");
  assert.strictEqual(W.greylistException("https://duckduckgo.com/"), null);
  assert.notStrictEqual(W.greylistException("https://duckduckgo.com/?q=cats"), "duckduckgo.com");
  assert.strictEqual(W.normalizePattern("duckduckgo.com?q=cats"), "duckduckgo.com?q=cats");
  assert.strictEqual(W.normalizePattern("https://duckduckgo.com/?q=cats"), "duckduckgo.com");
  assert.ok(W.exceptionCovers("https://duckduckgo.com/?q=cats&ia=images", ["duckduckgo.com?q=cats"]));
  assert.ok(!W.exceptionCovers("https://duckduckgo.com/?q=dogs", ["duckduckgo.com?q=cats"]));
  // A bare search-engine exception must not skip other queries (1.9.1.6).
  assert.ok(!W.exceptionCovers("https://duckduckgo.com/?q=spin", ["duckduckgo.com"]));

  const st = W.noteSessionBlock(W.planStart(null, 1, 30, ["reddit.com"]).state,
    W.sessionScope("https://duckduckgo.com/?q=cats&ia=images", []));
  assert.deepStrictEqual(st.sessionBlocked, ["duckduckgo.com?q=cats"]);
  assert.ok(W.sessionCovers("https://duckduckgo.com/?q=cats", st));
  assert.ok(!W.sessionCovers("https://duckduckgo.com/?q=dogs", st));
  const red = W.noteSessionBlock(W.planStart(null, 1, 30, ["reddit.com"]).state,
    W.sessionScope("https://www.reddit.com/r/x", []));
  assert.deepStrictEqual(red.sessionBlocked, ["reddit.com/r/x"]);
  assert.ok(W.sessionCovers("https://www.reddit.com/r/x", red));
  assert.ok(!W.sessionCovers("https://www.reddit.com/r/y", red));
  assert.ok(W.urlMatches("https://www.reddit.com/r/y", ["reddit.com"]));
  const words = W.VACATION_DURING_SESSION.trim().split(/\s+/);
  assert.ok(words.length <= 25, W.VACATION_DURING_SESSION);
  assert.ok(/end it first/i.test(W.VACATION_DURING_SESSION));
});

test("search engines on the site list are not exact-matched", () => {
  const sites = ["duckduckgo.com", "google.com", "reddit.com"];
  assert.ok(!W.urlMatches("https://duckduckgo.com/?q=integral+of+2x%5E2", sites));
  assert.ok(!W.urlMatches("https://duckduckgo.com/?q=electron+orbitals&ia=images", sites));
  assert.ok(!W.urlMatches("https://www.google.com/search?q=python+numpy+array", sites));
  assert.ok(!W.urlMatches("https://duckduckgo.com/", sites));
  assert.ok(W.urlMatches("https://reddit.com/r/physics", sites));
  assert.ok(W.isKnownSearchEngineHost("duckduckgo.com"));
  assert.ok(W.isKnownSearchEngineHost("www.google.com"));
  assert.ok(!W.isKnownSearchEngineHost("9to5google.com"));
});

test("a bare search-engine session block does not close every query", () => {
  const st = { sessionBlocked: ["duckduckgo.com"], exceptions: [] };
  assert.ok(!W.sessionCovers("https://duckduckgo.com/?q=math+is+fun", st));
  assert.ok(W.sessionCovers("https://duckduckgo.com/?q=death+stran", {
    sessionBlocked: ["duckduckgo.com?q=death stran"], exceptions: []
  }));
});

test("search engines on the site list still get a semantic check", () => {
  const st = W.planStart(null, T0, 60, ["duckduckgo.com", "reddit.com"]).state;
  assert.ok(W.semanticCandidate("https://duckduckgo.com/?q=death+stranding", st));
  assert.ok(W.semanticCandidate("https://duckduckgo.com/?q=integral+of+2x%5E2", st));
  assert.ok(!W.semanticCandidate("https://reddit.com/r/all", st));
});


test("Ctrl+Alt+S greylist never stops the search-engine check for other queries", () => {
  const greylist = W.greylistException("https://duckduckgo.com/?q=cats");
  assert.strictEqual(greylist, "duckduckgo.com?q=cats");
  const exceptions = [greylist, "duckduckgo.com"]; // leftover bare host, if any, stays in the list
  // Exact greylisted page is allowed.
  assert.ok(W.exceptionCovers("https://duckduckgo.com/?q=cats", exceptions));
  assert.ok(W.exceptionCovers("https://duckduckgo.com/?q=cats&ia=images", exceptions));
  // Every other search on that engine is still judged.
  for (const url of [
    "https://duckduckgo.com/?q=dogs",
    "https://duckduckgo.com/?q=electron",
    "https://www.duckduckgo.com/?q=cats+videos"
  ]) {
    assert.ok(!W.exceptionCovers(url, [greylist]), url);
  }
  assert.ok(!W.exceptionCovers("https://duckduckgo.com/?q=dogs", ["duckduckgo.com"]));
  assert.ok(!W.exceptionCovers("https://www.google.com/search?q=orbitals", ["google.com"]));
  assert.ok(!W.exceptionCovers("https://www.bing.com/search?q=pony", ["bing.com"]));
  // A non-search host exception still covers that host.
  assert.ok(W.exceptionCovers("https://music.youtube.com/watch?v=1", ["music.youtube.com"]));
  assert.ok(W.exceptionCovers("https://ptable.com/", ["ptable.com"]));
  // urlMatches still never exact-closes a search engine.
  assert.ok(!W.urlMatches("https://duckduckgo.com/?q=dogs", ["duckduckgo.com"], exceptions));
  assert.ok(!W.urlMatches("https://www.google.com/search?q=dogs", ["google.com"], ["google.com"]));
});

/* Lumi's Choice: one entry per site, ids never stored, one-time merge of old duplicates */
test("opinion: a non-mixed site is stored once as its domain, whatever the page", () => {
  for (const u of ["https://oceanfalls.net/p/10", "https://www.oceanfalls.net/p/33", "https://oceanfalls.net/characters",
    "https://dreamgen.com/app/my/session/3f2b8c1e-1111-4222-8333-444455556666", "https://dreamgen.com/app/my/session/9"]) {
    const k = W.opinionKey(u);
    assert.ok(k === "oceanfalls.net" || k === "dreamgen.com", u + " -> " + k);
  }
  assert.strictEqual(W.opinionKey("https://blog.example.co.uk/post/9"), "example.co.uk");
  assert.strictEqual(W.opinionKey("https://x.com/foo/status/123"), "x.com");
});
test("opinion: mixed-use sites keep a stable path prefix and never an id", () => {
  assert.strictEqual(W.opinionKey("https://www.reddit.com/r/memes/comments/1abc23/title"), "reddit.com/r/memes");
  assert.strictEqual(W.opinionKey("https://github.com/a/b/issues/12"), "github.com/a/b");
  assert.strictEqual(W.opinionKey("https://en.wikipedia.org/wiki/Rick_and_Morty"), "en.wikipedia.org/wiki/rick_and_morty");
  assert.strictEqual(W.opinionKey("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), "youtube.com/watch?v=dqw4w9wgxcq");
  assert.strictEqual(W.opinionKey("https://www.youtube.com/watch?v=123456"), null, "a numeric id alone is not stored, and /watch is never widened");
  assert.strictEqual(W.opinionKey("https://www.youtube.com/"), null);
  assert.strictEqual(W.opinionKey("https://example.org/s/3f2b8c1e-1111-4222-8333-444455556666"), "example.org");
  for (const u of ["https://www.reddit.com/r/a/comments/99/x", "https://github.com/o/r/pull/3f2b8c1e1111"]) {
    assert.ok(!/\d{6,}|[0-9a-f]{8}-/.test(W.opinionKey(u)), u);
  }
});
test("opinion: a mixed-use entry is never widened to the whole site", () => {
  assert.ok(!W.opinionHits("https://www.reddit.com/r/funny/comments/1/x", "reddit.com/r/memes"));
  assert.ok(W.opinionHits("https://www.reddit.com/r/memes/comments/1/x", "reddit.com/r/memes"));
  assert.strictEqual(W.opinionMixed("youtube.com"), true);
  assert.strictEqual(W.opinionMixed("oceanfalls.net"), false);
  assert.strictEqual(W.opinionMixed("x.com"), false);
});
test("opinion migration: merges per-page duplicates into one host entry and keeps counts", () => {
  const list = [];
  for (let i = 10; i <= 33; i++) list.push("oceanfalls.net/p/" + i);
  list.push("oceanfalls.net/characters");
  for (let i = 0; i < 6; i++) list.push("dreamgen.com/app/my/session/" + ["3f2b8c1e-1111-4222-8333-44445555666", "a", "b", "c", "d", "e"][i] + i);
  list.push("reddit.com/r/memes/comments/123/x", "reddit.com/r/memes", "reddit.com/r/funny", "youtube.com/watch?v=99", "tapas.io");
  const r = W.migrateOpinion(list, { "oceanfalls.net/p/10": 3 });
  assert.deepStrictEqual(r.list, ["oceanfalls.net", "dreamgen.com", "reddit.com/r/memes", "reddit.com/r/funny", "tapas.io"]);
  assert.strictEqual(r.counts["oceanfalls.net"], 24 + 1 + 2, "24 pages + characters, with the saved count of 3 for one");
  assert.strictEqual(r.counts["dreamgen.com"], 6);
  assert.strictEqual(r.counts["reddit.com/r/memes"], 2);
  assert.ok(r.changed);
  const again = W.migrateOpinion(r.list, r.counts);
  assert.deepStrictEqual(again.list, r.list);
  assert.deepStrictEqual(again.counts, r.counts);
  assert.strictEqual(again.changed, false, "running it twice changes nothing");
});
test("opinion list groups by site for the Options page", () => {
  const g = W.groupOpinion(["oceanfalls.net", "reddit.com/r/memes", "reddit.com/r/funny", "en.wikipedia.org/wiki/spin"], { "oceanfalls.net": 12 });
  assert.deepStrictEqual(g.map(x => [x.site, x.entries.length, x.total]), [["oceanfalls.net", 1, 12], ["reddit.com", 2, 2], ["wikipedia.org", 1, 1]]);
});

/* The allowed list: Yes on a check-in allows a site; mixed-use sites only allow a page or path */
test("allowed: a non-mixed site is allowed once as its domain, and covers its pages and subdomains", () => {
  let a = { sites: [], pages: [] };
  let r = W.allowAdd(a, "https://www.oceanfalls.net/p/10"); a = r.allowed;
  assert.deepStrictEqual(a.sites, ["oceanfalls.net"]); assert.ok(r.changed);
  r = W.allowAdd(a, "https://oceanfalls.net/characters"); a = r.allowed;
  assert.deepStrictEqual(a.sites, ["oceanfalls.net"], "deduped by host"); assert.ok(!r.changed);
  assert.ok(W.allowCovers("https://oceanfalls.net/anything/else", a));
  assert.ok(W.allowCovers("https://forum.oceanfalls.net/", a));
  assert.ok(!W.allowCovers("https://oceanfalls.org/", a));
});
test("allowed: mixed-use sites never allow the whole host", () => {
  let a = { sites: [], pages: [] };
  for (const u of ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.reddit.com/r/learnpython/comments/9/x", "https://en.wikipedia.org/wiki/Spin"]) a = W.allowAdd(a, u).allowed;
  assert.deepStrictEqual(a.sites, []);
  assert.strictEqual(a.pages.length, 3);
  assert.ok(W.allowCovers("https://www.reddit.com/r/learnpython/top", a));
  assert.ok(!W.allowCovers("https://www.reddit.com/r/funny/", a));
  assert.ok(!W.allowCovers("https://www.youtube.com/watch?v=other", a));
  assert.ok(!W.allowCovers("https://en.wikipedia.org/wiki/Hellraiser", a));
  // a whole-host entry for a mixed site (an import, say) is ignored
  assert.ok(!W.allowCovers("https://www.youtube.com/watch?v=other", { sites: ["youtube.com"], pages: [] }));
  assert.strictEqual(W.allowAdd({ sites: [], pages: [] }, "https://www.youtube.com/").changed, false, "a bare home page is not a page");
  assert.ok(!/\d{6,}/.test(a.pages.join(" ")));
});
test("allowed: x.com and sign-in pages are never allowed", () => {
  assert.strictEqual(W.allowEntryFor("https://x.com/home"), null);
  assert.strictEqual(W.allowEntryFor("http://localhost:3000/"), null);
  assert.strictEqual(W.allowEntryFor("about:blank"), null);
});
test("allowed: I'm distracted takes the site or page back off", () => {
  let a = { sites: ["oceanfalls.net", "tapas.io"], pages: ["reddit.com/r/learnpython", "reddit.com/r/askscience"] };
  let r = W.allowRemoveFor(a, "https://oceanfalls.net/p/3");
  assert.deepStrictEqual(r.allowed.sites, ["tapas.io"]); assert.ok(r.changed);
  r = W.allowRemoveFor(r.allowed, "https://www.reddit.com/r/learnpython/comments/1/x");
  assert.deepStrictEqual(r.allowed.pages, ["reddit.com/r/askscience"]);
  r = W.allowRemoveFor(r.allowed, "https://example.org/");
  assert.ok(!r.changed);
});
test("allowed: the Options list is one row per host", () => {
  const g = W.groupAllowed({ sites: ["tapas.io", "oceanfalls.net"], pages: ["reddit.com/r/a", "reddit.com/r/b", "en.wikipedia.org/wiki/spin"] });
  assert.deepStrictEqual(g.map(x => [x.site, x.entries.length]), [["oceanfalls.net", 1], ["reddit.com", 2], ["tapas.io", 1], ["wikipedia.org", 1]]);
});
