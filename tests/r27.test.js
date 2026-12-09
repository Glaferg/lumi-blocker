"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const W = require(path.join(ROOT, "extension/watch-logic.js"));
const S = require(path.join(ROOT, "extension/similar-logic.js"));
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, "extension/profile.json"), "utf8"));

test("an AI chat glance checks in only when a session is on and the chat drifted", () => {
  const on = { decision: "leave", confidence: 0.2 };
  const off = { decision: "close", confidence: 0.91 };
  const start = 5_000_000;
  let entry = {};
  for (let i = 0; i < 3; i++) {
    const plan = W.planChatScreen(entry, start + i * 5 * 60 * 1000, {
      enabled: true, session: true, minutes: 5, verdict: on
    });
    assert.strictEqual(plan.action, "screen", String(i));
    entry = plan.entry;
  }
  const drifted = W.planChatScreen({}, start, { enabled: true, session: true, minutes: 5, verdict: off });
  assert.strictEqual(drifted.action, "checkin");
  assert.strictEqual(W.planChatScreen(drifted.entry, start + 60 * 1000, {
    enabled: true, session: true, minutes: 5, verdict: off
  }).action, "waiting");
  assert.strictEqual(W.planChatScreen({}, start, { enabled: true, session: false, minutes: 5, verdict: off }).action, "idle");
  assert.strictEqual(W.planChatScreen({}, start, { enabled: false, session: true, minutes: 5, verdict: off }).action, "idle");
  let two = {};
  two = W.planChatScreen(two, start, { enabled: true, session: true, minutes: 2, verdict: on }).entry;
  assert.strictEqual(W.planChatScreen(two, start + 60 * 1000, {
    enabled: true, session: true, minutes: 2, verdict: off
  }).action, "wait");
  assert.strictEqual(W.planChatScreen(two, start + 2 * 60 * 1000, {
    enabled: true, session: true, minutes: 2, verdict: off
  }).action, "checkin");
  assert.strictEqual(W.clampChatMinutes("abc"), 5);
  assert.strictEqual(W.clampChatMinutes(0), 1);
  assert.strictEqual(W.clampChatMinutes(61), 60);
  assert.strictEqual(W.clampCoverSeconds("abc"), 15);
  assert.strictEqual(W.clampCoverSeconds(0), 5);
  assert.strictEqual(W.clampCoverSeconds(4), 5);
  assert.strictEqual(W.clampCoverSeconds(31), 30);
  assert.strictEqual(W.clampCoverSeconds(10), 10);
});

test("a focus-noise page is left and a fiction page is not that rule", () => {
  const aid = S.judge({
    data: DATA, url: "https://noise.test/rain", title: "ambient noise focus",
    patterns: ["reddit.com"], level: "balanced"
  });
  assert.strictEqual(aid.decision, "leave", JSON.stringify(aid));
  assert.strictEqual(aid.reason, "focus aid");
  const fiction = S.judge({
    data: DATA, url: "https://fiction.test/story", title: "a long fanfiction chapter",
    patterns: ["reddit.com"], level: "light"
  });
  assert.notStrictEqual(fiction.reason, "focus aid");
  const model = S.thoroughFromVerdict("https://noise.test/", "white noise generator", {
    category: "fanfiction or web fiction", confidence: 0.9
  }, 1);
  assert.strictEqual(model.decision, "leave");
});

test("search engines are judged per query, including image and html endpoints", () => {
  const off = "https://duckduckgo.com/?q=tv+show+episode+recap&ia=images&iax=images";
  const on = "https://duckduckgo.com/?q=spin+angular+momentum&ia=images";
  const lite = "https://lite.duckduckgo.com/lite/?q=tv+show";
  const html = "https://html.duckduckgo.com/html/?q=spin+angular+momentum";
  assert.strictEqual(S.allowReason(DATA, off), null);
  assert.strictEqual(S.allowReason(DATA, on), null);
  assert.strictEqual(S.allowReason(DATA, lite), null);
  assert.strictEqual(S.allowReason(DATA, html), null);
  assert.strictEqual(S.allowReason(DATA, "https://duckduckgo.com/"), "search home");
  assert.strictEqual(S.allowReason(DATA, "https://html.duckduckgo.com/html/"), "search home");
  assert.strictEqual(S.allowReason(DATA, "https://scholar.google.com/scholar?q=spin"), "allowlist");
  assert.ok(S.candidateText(off, "tv show episode recap").indexOf("tv show episode recap") >= 0);
  const offKey = W.pageScopeKey(off);
  const onKey = W.pageScopeKey(on);
  assert.notStrictEqual(offKey, onKey);
  let st = W.noteSessionBlock({ sessionBlocked: [] }, offKey);
  assert.strictEqual(W.sessionCovers(off, st), true);
  assert.strictEqual(W.sessionCovers("https://duckduckgo.com/", st), false);
  assert.strictEqual(W.sessionCovers(on, st), false);
});

test("search-result screening is on by default and can be turned off", () => {
  const ddg = "https://duckduckgo.com/?q=steven+universe+fanart&ia=images";
  const google = "https://www.google.com/search?q=tv+show+episode+recap&tbm=isch";
  const kagi = "https://kagi.com/search?q=spin+angular+momentum";
  const off = Object.assign({}, DATA, { searchResultsCheckOn: false });
  assert.strictEqual(S.allowReason(DATA, ddg), null);
  assert.strictEqual(S.allowReason(DATA, google), null);
  assert.strictEqual(S.allowReason({}, ddg), null); // missing key = ON
  assert.strictEqual(S.allowReason(off, ddg), "search results");
  assert.strictEqual(S.allowReason(off, google), "search results");
  assert.strictEqual(S.allowReason(off, kagi), "search results");
  assert.strictEqual(S.allowReason(off, "https://duckduckgo.com/"), "search home");
  assert.strictEqual(S.allowReason(off, "https://www.google.com/"), "search home");
  assert.strictEqual(S.allowReason(off, "https://reddit.com/r/physics"), null);
  assert.strictEqual(S.allowReason(off, "https://en.wikipedia.org/wiki/Spin"), null);
});

test("unknown search engines are detected, site-internal ?q= is not", () => {
  const brave = "https://search.brave.com/search?q=spin+angular+momentum";
  const startpage = "https://www.startpage.com/sp/search?query=spin+angular+momentum";
  const ecosia = "https://www.ecosia.org/search?q=steven+universe+fanart";
  const kagi = "https://kagi.com/search?q=spin";
  const baidu = "https://www.baidu.com/s?wd=calculus";
  const yandex = "https://yandex.com/search/?text=calculus";
  assert.strictEqual(S.allowReason(DATA, brave), null);
  assert.strictEqual(S.allowReason(DATA, startpage), null);
  assert.strictEqual(S.allowReason(DATA, ecosia), null);
  assert.strictEqual(S.allowReason(DATA, kagi), null);
  assert.strictEqual(S.allowReason(DATA, baidu), null);
  assert.strictEqual(S.allowReason(DATA, yandex), null);
  assert.ok(S.looksLikeSearchResults(brave));
  assert.ok(S.looksLikeSearchResults(ecosia));
  const off = Object.assign({}, DATA, { searchResultsCheckOn: false });
  assert.strictEqual(S.allowReason(off, brave), "search results");
  assert.strictEqual(S.allowReason(off, ecosia), "search results");
  assert.strictEqual(S.allowReason(DATA, "https://search.brave.com/"), "search home");
  assert.strictEqual(S.allowReason(DATA, "https://www.ecosia.org/search"), "search home");
  // Bare /s is a common story path (fanfiction.net/s/1), not a search home.
  assert.strictEqual(S.allowReason(DATA, "https://borderline.test/s"), null);
  assert.strictEqual(S.allowReason(DATA, "https://www.fanfiction.net/s/1"), null);
  assert.strictEqual(S.allowReason(DATA, "https://oddfics.net/s/1"), null);
  assert.strictEqual(S.looksLikeSearchHome("https://www.ecosia.org/search"), true);
  assert.strictEqual(S.looksLikeSearchHome("https://fanfiction.net/s/1"), false);
  assert.strictEqual(S.looksLikeSearchResults("https://www.baidu.com/s?wd=calculus"), true);

  // Site-internal ?q= is not a search engine (ptable, mynoise, ordinary pages).
  assert.strictEqual(S.looksLikeSearchResults("https://ptable.com/?q=Fe"), false);
  assert.strictEqual(S.looksLikeSearchResults("https://mynoise.net/?q=rain"), false);
  assert.strictEqual(S.allowReason(DATA, "https://ptable.com/?q=Fe"), null);
  assert.strictEqual(S.allowReason(DATA, "https://mynoise.net/?q=rain"), null);
  assert.strictEqual(S.looksLikeSearchResults("https://example.com/about?ref=1"), false);
  assert.strictEqual(S.looksLikeSearchResults("https://notes.example/page?id=12"), false);
  assert.strictEqual(S.allowReason(DATA, "https://example.com/about?ref=1"), null);
  // Allowed sites keep their allowance even if the path looks like search.
  assert.strictEqual(S.allowReason(DATA, "https://scholar.google.com/scholar?q=spin"), "allowlist");
  // Per-query scope for an unknown engine, not the whole host.
  const a = "https://www.ecosia.org/search?q=cats";
  const b = "https://www.ecosia.org/search?q=dogs";
  assert.notStrictEqual(W.verdictScope(a, []), W.verdictScope(b, []));
  assert.ok(String(W.verdictScope(a, [])).indexOf("cats") >= 0);
});

test("a search tab uses the query when the title is still Search", () => {
  const url = "https://duckduckgo.com/?q=steven+universe+fanart&ia=images";
  assert.strictEqual(S.effectiveTitle(url, "Search"), "steven universe fanart");
  assert.strictEqual(S.effectiveTitle(url, "steven universe fanart - Images - Search"),
    "steven universe fanart - Images - Search");
  assert.strictEqual(S.effectiveTitle("https://duckduckgo.com/", "DuckDuckGo"), "DuckDuckGo");
  const user = S.thoroughUser({ url, title: "Search", data: DATA, patterns: ["reddit.com"] });
  assert.match(user, /Tab title: steven universe fanart/);
});

test("a search tab uses the query when Firefox is still showing the address as the title", () => {
  const live = "http://duckduckgo.com:18961/search?q=steven+universe+fanart&ia=images";
  const addressTitle = "duckduckgo.com:18961/search?q=steven+universe+fanart&ia=images";
  assert.ok(S.titleIsAddress(live, addressTitle), "Firefox address title should count as the address");
  assert.strictEqual(S.effectiveTitle(live, addressTitle), "steven universe fanart");
  assert.strictEqual(S.effectiveTitle(live, live), "steven universe fanart");
  const verdict = S.parseModelVerdict('{"category":"fandom wiki or tv tropes","confidence":0.95}');
  const raw = S.thoroughFromVerdict(live, addressTitle, verdict, 1);
  assert.strictEqual(raw.decision, "close", "search query must keep a fandom close even if the title is the address, got " + JSON.stringify(raw));
  const viaEffective = S.thoroughFromVerdict(live, S.effectiveTitle(live, addressTitle), verdict, 1);
  assert.strictEqual(viaEffective.decision, "close");
  const user = S.thoroughUser({ url: live, title: addressTitle, data: DATA, patterns: ["reddit.com"] });
  assert.match(user, /Tab title: steven universe fanart/);
});

test("upgrade drops a whole-site search exception and unallow removes one live", () => {
  const migrated = W.dropWholeSearchExceptions(["duckduckgo.com", "duckduckgo.com?q=spin", "notes.test"]);
  assert.deepStrictEqual(migrated, ["duckduckgo.com?q=spin", "notes.test"]);
  const notes = ["notes.test"];
  assert.strictEqual(W.dropWholeSearchExceptions(notes), notes);
  const settings = { sites: ["reddit.com"], exceptions: ["duckduckgo.com", "duckduckgo.com?q=spin"], similar: true };
  const watch = { active: true, exceptions: ["duckduckgo.com", "keep.test"], patterns: ["reddit.com"] };
  const out = W.applyApproved(settings, watch, { action: "unallow", arg: "duckduckgo.com" }, 1);
  assert.deepStrictEqual(out.settings.exceptions, ["duckduckgo.com?q=spin"]);
  assert.deepStrictEqual(out.watch.exceptions, ["keep.test"]);
  assert.strictEqual(out.result.unallowed, "duckduckgo.com");
  const now = 1_000_000;
  assert.strictEqual(W.planUndoClose({ url: "https://noise.test/rain", at: now - 1000 }, now).undo, true);
  assert.strictEqual(W.planUndoClose({ url: "https://noise.test/rain", at: now - 61000 }, now).undo, false);
  const blocked = W.liftSessionBlock({ sessionBlocked: ["noise.test"], exceptions: [] }, "https://noise.test/rain");
  assert.ok(!blocked.sessionBlocked);
});
