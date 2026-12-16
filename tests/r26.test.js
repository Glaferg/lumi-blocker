"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const W = require(path.join(ROOT, "extension/watch-logic.js"));
const S = require(path.join(ROOT, "extension/similar-logic.js"));
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, "extension/profile.json"), "utf8"));

test("version strings agree on 1.8.67", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "extension/manifest.json"), "utf8"));
  const mcp = fs.readFileSync(path.join(ROOT, "host/mcp_server.py"), "utf8");
  const installer = fs.readFileSync(path.join(ROOT, "installer/Install Lumi.command"), "utf8");
  assert.strictEqual(manifest.version, "2.1.9.1");
  assert.match(mcp, /"version":\s*"1\.9\.2\.[01]"/);
  assert.match(installer.split("\n")[1], /installer __LUMI_VERSION__\./);
  assert.ok(!fs.existsSync(path.join(ROOT, "extension/installer")), "installers are not inside the add-on");
  const removed = ["wikipedia.org", "wikimedia.org", "archive.org", "gutenberg.org", "google.com",
    "bing.com", "duckduckgo.com", "kagi.com", "startpage.com", "sites.google.com", "notion.site",
    "huggingface.co", "physicsforums.com", "mozilla.org", "stackexchange.com", "libgen.li",
    "chatgpt.com", "grok.com", "claude.ai"];
  for (const host of removed) assert.ok(!DATA.allowSuffixes.includes(host), host);
  assert.ok(DATA.allowSuffixes.includes("scholar.google.com"));
  assert.ok(DATA.allowSuffixes.includes("upload.wikimedia.org"));
  assert.ok(DATA.allowSuffixes.includes("math.stackexchange.com"));
  assert.ok(DATA.chatHosts.includes("gemini.google.com"));
  assert.ok(DATA.chatPaths.includes("x.com/i/grok"));
});

test("leave reasons: chats, wiki doors, search homes, and per-page sites", () => {
  assert.strictEqual(S.allowReason(DATA, "https://en.wikipedia.org/wiki/Spin"), null);
  assert.strictEqual(S.allowReason(DATA, "https://en.wikipedia.org/wiki/The_Office_(American_TV_series)"), null);
  assert.strictEqual(S.allowReason(DATA, "https://en.wikipedia.org/"), "wiki home");
  assert.strictEqual(S.allowReason(DATA, "https://en.wikipedia.org/wiki/Main_Page"), "wiki home");
  assert.strictEqual(S.allowReason(DATA, "https://en.wikipedia.org/wiki/Special:Random"), "wiki home");
  assert.strictEqual(S.allowReason(DATA, "https://en.wikipedia.org/wiki/Special:Search?search=spin+angular"), null);
  assert.strictEqual(S.allowReason(DATA, "https://scholar.google.com/scholar?q=spin"), "allowlist");
  assert.strictEqual(S.allowReason(DATA, "https://docs.google.com/document/d/1"), "allowlist");
  assert.strictEqual(S.allowReason(DATA, "https://math.stackexchange.com/questions/1"), "allowlist");
  assert.strictEqual(S.allowReason(DATA, "https://developer.mozilla.org/en-US/docs/Web"), "allowlist");
  assert.strictEqual(S.allowReason(DATA, "https://upload.wikimedia.org/wikipedia/commons/a.png"), "allowlist");
  for (const url of [
    "https://www.google.com/", "https://www.bing.com/search", "https://duckduckgo.com/",
    "https://kagi.com/", "https://www.startpage.com/sp/search"
  ]) assert.strictEqual(S.allowReason(DATA, url), "search home", url);
  assert.strictEqual(S.allowReason(DATA, "https://www.google.com/search?q=tv+show+episode+recap"), null);
  assert.strictEqual(S.allowReason(DATA, "https://kagi.com/search?q=spin+angular+momentum"), null);
  assert.strictEqual(S.allowReason(DATA, "https://www.startpage.com/sp/search?query=spin+angular+momentum+derivation"), null);
  assert.strictEqual(S.candidateText(
    "https://www.startpage.com/sp/search?query=spin+angular+momentum+derivation",
    "spin angular momentum derivation"
  ).includes("spin angular momentum derivation"), true);
  for (const url of [
    "https://www.gutenberg.org/ebooks/1", "https://openlibrary.org/works/1", "https://libgen.li/book/1",
    "https://cooking.stackexchange.com/questions/1", "https://sites.google.com/view/show",
    "https://happy.notion.site/Show", "https://huggingface.co/spaces/1",
    "https://www.physicsforums.com/threads/1", "https://addons.mozilla.org/en-US/firefox/addon/fun"
  ]) assert.strictEqual(S.allowReason(DATA, url), null, url);
  const tv = "https://en.wikipedia.org/wiki/The_Office";
  const spin = "https://en.wikipedia.org/wiki/Spin";
  const tvKey = W.sessionScope(tv, [], { allowSuffixes: DATA.allowSuffixes });
  const spinKey = W.sessionScope(spin, [], { allowSuffixes: DATA.allowSuffixes });
  assert.ok(tvKey && tvKey.indexOf("en.wikipedia.org/wiki/the_office") === 0, tvKey);
  assert.notStrictEqual(tvKey, spinKey);
  assert.notStrictEqual(tvKey, "wikipedia.org");
  let st = W.noteSessionBlock({ sessionBlocked: [] }, tvKey);
  assert.strictEqual(W.sessionCovers(tv, st), true);
  assert.strictEqual(W.sessionCovers(spin, st), false);
  assert.strictEqual(W.sessionCovers("https://en.wikipedia.org/", st), false);
  const q = "https://www.google.com/search?q=tv+show+episode+recap";
  const qKey = W.sessionScope(q, [], { allowSuffixes: DATA.allowSuffixes });
  st = W.noteSessionBlock({ sessionBlocked: [] }, qKey);
  assert.strictEqual(W.sessionCovers(q, st), true);
  assert.strictEqual(W.sessionCovers("https://www.google.com/", st), false);
  assert.strictEqual(W.sessionScope("https://www.google.com/", [], { allowSuffixes: DATA.allowSuffixes }), null);
});

function learned() {
  let profile = S.emptyProfile();
  for (let i = 0; i < 4; i++) {
    profile = S.fold(profile, { text: "television episode recap sitcom series", weight: 8, host: "shows.test", data: DATA });
    profile = S.fold(profile, { text: "spin angular momentum derivation physics", weight: 8, polarity: "safe", host: "physics.test", data: DATA });
  }
  return profile;
}

test("an off-task page is judged and an on-task page is left", () => {
  const learnedProfile = learned();
  function judge(url, title) {
    return S.judge({ data: DATA, url, title, patterns: ["reddit.com"], level: "balanced", learned: learnedProfile });
  }
  const tv = judge("https://en.wikipedia.org/wiki/The_Office", "television episode recap sitcom series");
  const spin = judge("https://en.wikipedia.org/wiki/Spin", "spin angular momentum derivation physics");
  assert.strictEqual(tv.decision, "close", JSON.stringify(tv));
  assert.notStrictEqual(spin.decision, "close", JSON.stringify(spin));
  const archiveOff = judge("https://archive.org/details/old-episodes", "television episode recap sitcom series");
  const archiveOn = judge("https://archive.org/details/textbook", "spin angular momentum derivation physics");
  assert.strictEqual(archiveOff.decision, "close", JSON.stringify(archiveOff));
  assert.notStrictEqual(archiveOn.decision, "close", JSON.stringify(archiveOn));
  for (const pair of [
    ["https://www.google.com/search?q=tv+show+episode+recap", "tv show episode recap"],
    ["https://www.bing.com/search?q=tv+show+episode+recap", "tv show episode recap"],
    ["https://duckduckgo.com/?q=tv+show+episode+recap", "tv show episode recap"],
    ["https://kagi.com/search?q=tv+show+episode+recap", "tv show episode recap"],
    ["https://www.startpage.com/sp/search?query=tv+show+episode+recap", "tv show episode recap"]
  ]) {
    const off = judge(pair[0], "television episode recap sitcom series");
    assert.strictEqual(off.decision, "close", pair[0] + " " + JSON.stringify(off));
  }
  const on = judge("https://www.google.com/search?q=spin+angular+momentum+derivation", "spin angular momentum derivation physics");
  assert.notStrictEqual(on.decision, "close", JSON.stringify(on));
  assert.strictEqual(S.judge({
    data: DATA, url: "https://scholar.google.com/scholar?q=spin", title: "television episode recap",
    patterns: ["reddit.com"], level: "thorough", learned: learnedProfile
  }).source, "allowlist");
});

test("check-in dwell stays on one site and follows the latest page", () => {
  const prefs = { level: "thorough", checkInOn: true, checkInMinutes: 10, gemmaLeadMs: 20000 };
  const start = 1_000_000;
  let d = null;
  const last = "https://read.test/p/12";
  for (let i = 0; i < 12; i++) {
    const now = start + Math.round(i * (9 * 60 * 1000) / 11);
    const url = "https://read.test/p/" + (i + 1);
    d = W.stepCheckInDwell(d, { site: "read.test", url, page: url, title: "Page " + (i + 1), host: "read.test", now }).dwell;
  }
  assert.strictEqual(d.since, start);
  const prefetchAt = start + 10 * 60 * 1000 - 20000;
  d = W.stepCheckInDwell(d, { site: "read.test", url: last, page: last, title: "Page 12", host: "read.test", now: prefetchAt }).dwell;
  assert.strictEqual(W.checkInPlan(prefetchAt, d, prefs).action, "prefetch");
  d.askedAt = prefetchAt; d.askedPage = last;
  assert.strictEqual(W.checkInPlan(prefetchAt + 5000, d, prefs, { inFlight: true }).action, "idle");
  d.verdict = { decision: "close", confidence: 0.91 };
  d.verdictPage = last; d.verdictAt = prefetchAt + 9000;
  const showAt = start + 10 * 60 * 1000;
  d = W.stepCheckInDwell(d, { site: "read.test", url: last, page: last, title: "Page 12", host: "read.test", now: showAt }).dwell;
  assert.strictEqual(W.checkInPlan(showAt, d, prefs).action, "show");
  assert.strictEqual(d.since, start);

  const moved = W.stepCheckInDwell(d, {
    site: "other.test", url: "https://other.test/a", page: "https://other.test/a",
    title: "Elsewhere", host: "other.test", now: showAt + 1000
  });
  assert.strictEqual(moved.reset, true);
  assert.strictEqual(moved.dwell.since, showAt + 1000);

  const away = W.stepCheckInDwell(d, {
    site: "read.test", url: last, page: last, title: "Page 12", host: "read.test",
    now: d.lastSeen + 6 * 60 * 1000
  });
  assert.strictEqual(away.reset, true);
  assert.strictEqual(away.dwell.since, d.lastSeen + 6 * 60 * 1000);

  // 1.9.1.7: a new page on a site that was not clearly work still gets the check-in on time.
  const next = "https://read.test/p/13";
  const changed = W.stepCheckInDwell(d, {
    site: "read.test", url: next, page: next, title: "Page 13", host: "read.test", now: showAt + 5000
  }).dwell;
  assert.strictEqual(changed.since, start);
  assert.strictEqual(changed.url, next);
  const plan = W.checkInPlan(showAt + 5000, changed, prefs);
  assert.strictEqual(plan.action, "show");
  assert.strictEqual(plan.reason, "site");
  // A work verdict on the earlier page waits for this page instead.
  const work = Object.assign({}, changed, { verdict: { decision: "leave", source: "allowlist" } });
  assert.strictEqual(W.checkInPlan(showAt + 5000, work, prefs).action, "prefetch");
});

test("AI chats stay trusted and a page mark stays on that page", () => {
  const F = require(path.join(ROOT, "extension/focus-logic.js"));
  for (const url of [
    "https://chatgpt.com/c/1", "https://chat.openai.com/c/1", "https://claude.ai/chat",
    "https://grok.com/", "https://gemini.google.com/app", "https://www.perplexity.ai/",
    "https://copilot.microsoft.com/", "https://x.com/i/grok"
  ]) {
    assert.strictEqual(S.allowReason(DATA, url), "ai chat", url);
    const plan = F.planMark(DATA, { sites: ["reddit.com"], exceptions: [], similar: true },
      W.planStart(null, 1, 30, ["reddit.com"]).state, S.emptyProfile(),
      { url, title: "television episode recap" }, 2);
    assert.strictEqual(plan.ok, false, url);
    assert.ok(!plan.closeTab, url);
  }
  assert.strictEqual(S.allowReason(DATA, "https://notebooklm.google.com/notebook/1"), "allowlist");
  assert.strictEqual(S.allowReason(DATA, "https://notebook.google.com/"), "allowlist");
  const settings = { sites: ["reddit.com"], exceptions: [], similar: true };
  const running = W.planStart(null, 1, 30, ["reddit.com"]).state;
  const article = "https://en.wikipedia.org/wiki/The_Office";
  const marked = F.planSignal(DATA, S.emptyProfile(), { url: article, title: "The Office" }, 2, settings, running);
  assert.strictEqual(marked.closeTab, true);
  assert.ok(marked.settings.sites.includes("en.wikipedia.org/wiki/the_office"), JSON.stringify(marked.settings.sites));
  assert.ok(!marked.settings.sites.includes("en.wikipedia.org"));
  assert.ok(!marked.settings.sites.includes("wikipedia.org"));
  assert.strictEqual(W.urlMatches("https://en.wikipedia.org/wiki/Spin", marked.watch.patterns, []), false);
  assert.strictEqual(W.urlMatches(article, marked.watch.patterns, []), true);
  const home = F.planSignal(DATA, S.emptyProfile(), { url: "https://www.youtube.com/", title: "YouTube" }, 2, settings, running);
  assert.strictEqual(home.ok, false);
  assert.match(home.confirmation.title, /stays open/);
  const query = F.planMark(DATA, settings, running, S.emptyProfile(),
    { url: "https://www.google.com/search?q=tv+show", title: "tv" }, 2);
  assert.ok(query.settings.sites.some(s => s.indexOf("q=tv") >= 0), JSON.stringify(query.settings.sites));
  assert.strictEqual(W.urlMatches("https://www.google.com/search?q=spin", query.watch.patterns, []), false);
  assert.strictEqual(W.urlMatches("https://www.google.com/", query.watch.patterns, []), false);
  const cooking = F.planMark(DATA, settings, null, S.emptyProfile(),
    { url: "https://cooking.stackexchange.com/questions/9", title: "Recipe" }, 2);
  assert.ok(cooking.settings.sites.includes("cooking.stackexchange.com/questions/9"));
  const archive = F.planMark(DATA, settings, running, S.emptyProfile(),
    { url: "https://archive.org/details/old-show", title: "Show" }, 2);
  assert.ok(archive.watch.patterns.includes("archive.org/details/old-show"));
  assert.strictEqual(W.urlMatches("https://archive.org/details/other", archive.watch.patterns, []), false);
  const meme = F.planMark(DATA, settings, running, S.emptyProfile(),
    { url: "https://memes.test/a", title: "Meme" }, 2);
  assert.ok(meme.settings.sites.includes("memes.test"));
  assert.strictEqual(W.urlMatches("https://memes.test/b", meme.watch.patterns, []), true);
  const post = F.planMark(DATA, settings, running, S.emptyProfile(),
    { url: "https://x.com/someone/status/1", title: "Post" }, 2);
  assert.ok(post.watch.patterns.includes("x.com"));
  assert.ok(post.watch.patterns.includes("twitter.com"));
  assert.strictEqual(W.urlMatches("https://x.com/other/status/2", post.watch.patterns, []), true);
  assert.strictEqual(S.allowReason(DATA, "https://x.com/i/grok"), "ai chat");
  const video = F.planMark(DATA, settings, running, S.emptyProfile(),
    { url: "https://www.youtube.com/watch?v=A", title: "A" }, 2);
  assert.strictEqual(W.urlMatches("https://www.youtube.com/watch?v=A", video.watch.patterns, []), true);
  assert.strictEqual(W.urlMatches("https://www.youtube.com/watch?v=B", video.watch.patterns, []), false);
  const started = F.planHelpFocusTab(DATA, settings, null, S.emptyProfile(), { defaultMinutes: 15 },
    { url: article, title: "The Office" }, 2);
  assert.strictEqual(started.started, true);
  assert.ok(started.settings.sites.includes("en.wikipedia.org/wiki/the_office"));
  assert.notStrictEqual(W.pageScopeKey("https://cooking.stackexchange.com/questions/1"),
    W.pageScopeKey("https://gaming.stackexchange.com/questions/1"));
  assert.notStrictEqual(W.pageScopeKey("https://sites.google.com/view/x"),
    W.pageScopeKey("https://www.google.com/view/x"));
  assert.strictEqual(W.listedUrl("https://sites.google.com/view/x", ["google.com/view/x"]), true);
  assert.strictEqual(W.listedUrl("https://en.wikipedia.org/wiki/Spin", ["wikipedia.org/wiki/spin"]), true);
  const first = W.noteAccessAsk({ asked: false }, "start");
  const second = W.noteAccessAsk(first, "start");
  assert.strictEqual(first.ask, true);
  assert.strictEqual(second.ask, false);
  assert.strictEqual(W.noteAccessAsk(second, "settings").ask, true);
  const html = fs.readFileSync(path.join(ROOT, "extension/options.html"), "utf8");
  const popup = fs.readFileSync(path.join(ROOT, "extension/popup.js"), "utf8");
  const bg = fs.readFileSync(path.join(ROOT, "extension/background.js"), "utf8");
  assert.ok(html.includes("On distracting AI chats"));
  assert.ok(html.includes("Before search engine results"));
  assert.ok(!popup.includes("chat.openai.com"));
  assert.ok(bg.includes("tickChatScreen"));
  assert.ok(!bg.includes("permissions.request"));
  assert.ok(fs.existsSync(path.join(ROOT, "extension/chat-extract.js")));
});

test("settings still load and the cover checkbox can ask", async () => {
  const html = fs.readFileSync(path.join(ROOT, "extension/options.html"), "utf8");
  const els = {};
  function make(id) {
    if (!els[id]) {
      els[id] = {
        id, value: "", checked: false, disabled: false, hidden: true, textContent: "", title: "",
        style: {}, classList: { toggle() {} }, children: [],
        addEventListener(type, fn) { this["on" + type] = fn; },
        dispatch(type) {
          const fn = this["on" + type];
          return fn ? fn({ target: this, preventDefault() {} }) : undefined;
        },
        appendChild() {},
        setAttribute() {},
        removeAttribute() {}
      };
    }
    return els[id];
  }
  const document = {
    getElementById: (id) => make(id),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => make("node")
  };
  const asked = [];
  const messages = [];
  const sandbox = {
    document, console, setInterval() { return 0; }, clearInterval() {},
    setTimeout, clearTimeout, URL, fetch: async () => { throw new Error("no fetch"); },
    globalThis: null,
    browser: {
      permissions: { request(opts) { asked.push(opts); return Promise.resolve(false); } },
      runtime: {
        sendMessage: async (msg) => {
          messages.push(msg);
          return { prefs: { defaultMinutes: 15, aiChatCheckOn: true, aiChatCheckMinutes: 2, level: "balanced", coverPauseSeconds: 10 } };
        }
      }
    }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const name of ["watch-logic.js", "similar-logic.js", "calibration-logic.js", "options.js"]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, "extension", name), "utf8"), sandbox, { filename: name });
  }
  await new Promise(r => setTimeout(r, 20));
  assert.strictEqual(els["ai-chat-on"].checked, true);
  assert.strictEqual(els["ai-chat-minutes"].value, "2");
  assert.strictEqual(els["ai-chat-minutes"].disabled, false);
  assert.match(els["ai-chat-label"].title, /every 2 minutes/);
  els["ai-chat-minutes"].value = "abc";
  await els["ai-chat-minutes"].dispatch("change");
  assert.strictEqual(els["ai-chat-minutes"].value, "5");
  els["ai-chat-minutes"].value = "0";
  await els["ai-chat-minutes"].dispatch("change");
  assert.strictEqual(els["ai-chat-minutes"].value, "1");
  els["ai-chat-minutes"].value = "61";
  await els["ai-chat-minutes"].dispatch("change");
  assert.strictEqual(els["ai-chat-minutes"].value, "60");
  els["ai-chat-on"].checked = false;
  await els["ai-chat-on"].dispatch("change");
  assert.strictEqual(els["ai-chat-minutes"].disabled, true);
  const cover = els["cover-on"];
  cover.checked = true;
  els["cover-pause"].value = "20";
  await cover.dispatch("change");
  assert.strictEqual(asked.length, 1);
  assert.strictEqual([].concat(asked[0].origins).join(","), "<all_urls>");
  const coverMsg = messages.filter(m => m && m.cmd === "set-cover").pop();
  assert.strictEqual(coverMsg.on, true);
  assert.strictEqual(coverMsg.seconds, 20);
});

test("happy icon files keep the 128 viewBox", () => {
  for (const name of ["lumi-happy.svg", "lumi-happy-small.svg"]) {
    const text = fs.readFileSync(path.join(ROOT, "extension/icons", name), "utf8");
    assert.match(text, /viewBox="0 0 128 128"/);
  }
  for (const size of [16, 32, 48, 96, 128]) {
    const file = path.join(ROOT, "extension/icons", "happy-" + size + ".png");
    assert.ok(fs.statSync(file).size > 80, file);
  }
});
