"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const W = require("../extension/watch-logic.js");
const S = require("../extension/similar-logic.js");
const F = require("../extension/focus-logic.js");
const DATA = require("../extension/profile.json");
const MIN = 60000, T0 = Date.UTC(2026, 9, 22, 20, 0, 0);
const SITES = ["reddit.com", "tvtropes.org", "archiveofourown.org"];
const ROOT = path.join(__dirname, "..");

test("minutes must be 1-720", () => {
  for (const m of [0, 721, 1.5, "10", -5]) assert.throws(() => W.planStart(null, T0, m, SITES));
  assert.ok(W.planStart(null, T0, 1, SITES).started);
  assert.ok(W.planStart(null, T0, 240, SITES).started);
  assert.ok(W.planStart(null, T0, 720, SITES).started);
});

test("parseDuration accepts the tolerant forms and caps gently", () => {
  assert.strictEqual(W.parseDuration("").hint, "Type a time, like 1:30 or 45.");
  assert.match(W.parseDuration("nope").hint, /doesn't look like a time/);
  assert.strictEqual(W.parseDuration("45").ms, 45 * MIN);
  assert.strictEqual(W.parseDuration("5:00").ms, 5 * 60 * MIN);
  assert.strictEqual(W.parseDuration("0:45").ms, 45 * MIN);
  assert.strictEqual(W.parseDuration("1:30").ms, 90 * MIN);
  assert.strictEqual(W.parseDuration("90:15").ms, (90 * 60 + 15) * 1000);
  assert.strictEqual(W.parseDuration("1:30:10").ms, (1 * 3600 + 30 * 60 + 10) * 1000);
  assert.strictEqual(W.parseDuration("1:30s").ms, 90 * 1000);
  assert.strictEqual(W.parseDuration("2h").ms, 2 * 60 * MIN);
  assert.strictEqual(W.parseDuration("2h15m").ms, (2 * 60 + 15) * MIN);
  assert.strictEqual(W.parseDuration("90m").ms, 90 * MIN);
  assert.strictEqual(W.parseDuration("1h30m10s").ms, (90 * 60 + 10) * 1000);
  assert.strictEqual(W.parseDuration("30s").hint, "The shortest watch is one minute.");
  assert.strictEqual(W.parseDuration("1:99").ok, false);
  const cap = W.parseDuration("13:00");
  assert.strictEqual(cap.ms, 12 * 60 * MIN);
  assert.match(cap.hint, /12 hours/);
  assert.strictEqual(W.parseDuration("1:30").preview, "1 hour 30 minutes");
});

test("help me focus starts at the default and extends by it", () => {
  assert.strictEqual(W.DEFAULT_MINUTES, 15);
  assert.strictEqual(W.normalizeDefaultMinutes(90), 90);
  assert.strictEqual(W.normalizeDefaultMinutes(0), 15);
  const started = W.planHelpFocus(null, T0, 15, SITES);
  assert.ok(started.started);
  assert.strictEqual(started.state.endsAt, T0 + 15 * MIN);
  const again = W.planHelpFocus(started.state, T0 + 5 * MIN, 15, SITES);
  assert.ok(again.extended);
  assert.strictEqual(again.state.endsAt, T0 + 20 * MIN);
  assert.strictEqual(again.state.startedAt, T0);
  const capped = W.planHelpFocus(W.planStart(null, T0, 720, SITES).state, T0 + MIN, 15, []);
  assert.strictEqual(capped.atCap, true);
  assert.strictEqual(capped.state.endsAt, T0 + 720 * MIN);
});

test("preset labels extend while watching and never count down", () => {
  assert.deepStrictEqual(W.PRESETS.map(m => W.presetLabel(m, false)), ["5 min", "10 min", "15 min", "30 min", "1 hour"]);
  assert.deepStrictEqual(W.PRESETS.map(m => W.presetLabel(m, true)),
    ["Add 5 min", "Add 10 min", "Add 15 min", "Add 30 min", "Add 1 hour"]);
  assert.strictEqual(W.customButtonLabel(true), "Add time");
  assert.strictEqual(W.statusLine("watching"), "A watch is going.");
  assert.strictEqual(W.statusLine("resting"), "Ready when you are.");
  const prompt = W.distractedPrompt();
  assert.strictEqual(prompt.headline, "Site Watched! Start a Session?");
  assert.strictEqual(prompt.primary, "Start a session");
  assert.strictEqual(prompt.dismiss, "Not now");
});

test("happy lumi is 90 percent with zero closes, and a close reverts it", () => {
  let st = W.planStart(null, T0, 100, SITES).state;
  assert.strictEqual(W.toolbarPhase(st, T0 + 89 * MIN), "watching");
  assert.strictEqual(W.toolbarPhase(st, T0 + 90 * MIN), "happy");
  assert.strictEqual(W.toolbarTitle("happy"), "Watching — going wonderfully");
  const extended = W.planStart(st, T0 + 90 * MIN, 50, []).state;
  assert.ok((T0 + 90 * MIN - extended.startedAt) / (extended.endsAt - extended.startedAt) < 0.9);
  assert.strictEqual(W.toolbarPhase(extended, T0 + 90 * MIN), "watching");
  assert.strictEqual(W.toolbarPhase(extended, extended.startedAt + 0.9 * (extended.endsAt - extended.startedAt)), "happy");
  const closed = W.recordClose(st, [{ host: "reddit.com", reason: "exact" }], T0 + 95 * MIN);
  assert.strictEqual(W.toolbarPhase(closed, T0 + 95 * MIN), "watching");
  const ended = W.planExpire(st, st.endsAt);
  assert.strictEqual(W.toolbarPhase(ended, st.endsAt), "resting");
  assert.strictEqual(W.happyAt(st), T0 + 90 * MIN);
});

test("wait-mode stop cannot be shortened or cancelled, and extend leaves it pending", () => {
  let st = W.planStart(null, T0, 90, SITES).state;
  let r = W.schedulePending(st, T0 + MIN, "stop", "");
  assert.ok(r.scheduled);
  assert.strictEqual(r.state.endsAt, st.endsAt);
  const again = W.schedulePending(r.state, T0 + 2 * MIN, "stop", "");
  assert.strictEqual(again.scheduled, false);
  assert.strictEqual(again.state.pending[0].dueAt, r.dueAt);
  assert.strictEqual(again.state.pending[0].pings, 2);
  const extended = W.planStart(again.state, T0 + 3 * MIN, 120, []).state;
  assert.ok(extended.endsAt > st.endsAt);
  assert.strictEqual(extended.pending[0].dueAt, r.dueAt);
  const early = W.applyDue(null, extended, r.dueAt - 1);
  assert.strictEqual(early.watch.active, true);
  const due = W.applyDue(null, extended, r.dueAt);
  assert.strictEqual(due.watch.active, false);
  assert.strictEqual(due.watch.endsAt, r.dueAt);
  const short = W.planStart(null, T0, 10, SITES).state;
  const skip = W.schedulePending(short, T0 + MIN, "stop", "");
  assert.strictEqual(skip.scheduled, false);
  assert.match(skip.reason, /within 15 minutes/);
  assert.strictEqual(skip.state.endsAt, short.endsAt);
});

test("weaker detection waits, stronger applies immediately", () => {
  const st = W.planStart(null, T0, 60, SITES).state;
  const prefs = { level: "thorough", defaultMinutes: 15, approvalMode: "wait" };
  const down = W.requestLevel(prefs, st, T0 + MIN, "light");
  assert.strictEqual(down.immediate, false);
  assert.strictEqual(down.prefs.level, "thorough");
  assert.strictEqual(down.watch.pending[0].arg, "light");
  const again = W.requestLevel(down.prefs, down.watch, T0 + 2 * MIN, "balanced");
  assert.strictEqual(again.watch.pending.find(p => p.action === "level" && p.arg === "light").dueAt, down.dueAt);
  const up = W.requestLevel(prefs, st, T0 + MIN, "thorough");
  assert.strictEqual(up.immediate, true);
  const idle = W.requestLevel(prefs, null, T0, "light");
  assert.strictEqual(idle.immediate, true);
  assert.strictEqual(idle.prefs.level, "light");
  const applied = W.applyDue(null, down.watch, down.dueAt);
  assert.strictEqual(applied.applied[0].arg, "light");
});

test("I'm distracted grows the list and asks to start; the shortcut does not block", () => {
  const tab = { url: "https://www.example-fanfic.test/story", title: "A long chapter", words: ["kudos", "fandom"] };
  const marked = F.planImDistracted(DATA, null, null, S.emptyProfile(), tab, T0);
  assert.strictEqual(marked.ok, true);
  assert.strictEqual(marked.closeTab, false);
  assert.deepStrictEqual(marked.settings.sites, ["example-fanfic.test"]);
  assert.strictEqual(marked.prompt.headline, "Site Watched! Start a Session?");
  assert.ok(marked.profile.distract.weight >= 1);
  assert.ok(!JSON.stringify(marked.profile).includes("A long chapter"));
  const again = F.planImDistracted(DATA, marked.settings, null, marked.profile, tab, T0 + MIN);
  assert.deepStrictEqual(again.settings.sites, ["example-fanfic.test"]);
  const running = W.planStart(null, T0, 30, ["reddit.com"]).state;
  const during = F.planImDistracted(DATA, { sites: ["reddit.com"], exceptions: [], similar: true }, running, S.emptyProfile(), tab, T0 + MIN);
  assert.ok(during.watch.patterns.includes("example-fanfic.test"));
  assert.strictEqual(during.watch.endsAt, running.endsAt);
  assert.strictEqual(during.closeTab, true);
  assert.strictEqual(during.confirmation.title, "OK, blocking!");
  assert.strictEqual(during.prompt, null);
  const school = F.planImDistracted(DATA, null, null, S.emptyProfile(), { url: "https://arxiv.org/abs/1", title: "Paper" }, T0);
  assert.strictEqual(school.ok, false);
  assert.match(school.hint, /calm list/);
  const signal = F.planSignal(DATA, S.emptyProfile(), tab, T0);
  assert.strictEqual(signal.closeTab, false);
  assert.strictEqual(signal.confirmation.title, "Noted. This page counts as distracting.");
  assert.strictEqual(signal.confirmation.badgeColor, "#A3BE8C");
  assert.ok(signal.settings.sites.includes("example-fanfic.test"));
  assert.ok(signal.profile.signals[0].host === "example-fanfic.test");
  const signalDuring = F.planSignal(DATA, S.emptyProfile(), tab, T0 + MIN, { sites: ["reddit.com"], exceptions: [], similar: true }, running);
  assert.strictEqual(signalDuring.closeTab, true);
  assert.strictEqual(signalDuring.confirmation.title, "OK, blocking!");
  assert.strictEqual(signalDuring.watch.endsAt, running.endsAt);
  assert.ok(signalDuring.settings.sites.includes("example-fanfic.test"));
});

test("help me focus blocks the current site and starts or extends", () => {
  const prefs = { defaultMinutes: 15 };
  const tab = { url: "https://www.example-fanfic.test/story", title: "A long chapter", words: ["kudos"] };
  const plan = F.planHelpFocusTab(DATA, { sites: ["reddit.com"], exceptions: [], similar: true }, null, S.emptyProfile(), prefs, tab, T0);
  assert.strictEqual(plan.spared, false);
  assert.strictEqual(plan.closeTab, true);
  assert.strictEqual(plan.started, true);
  assert.ok(plan.settings.sites.includes("example-fanfic.test"));
  assert.ok(plan.watch.patterns.includes("example-fanfic.test"));
  assert.strictEqual(plan.confirmation.title, "OK, blocking!");
  assert.strictEqual(plan.confirmation.badge, "ok");
  assert.ok(plan.profile.distract.weight >= 1);
  const again = F.planHelpFocusTab(DATA, plan.settings, plan.watch, plan.profile, prefs, tab, T0 + MIN);
  assert.strictEqual(again.extended, true);
  assert.ok(again.watch.endsAt > plan.watch.endsAt);
  assert.strictEqual(again.confirmation.title, "OK, blocking!");
  const school = F.planHelpFocusTab(DATA, plan.settings, null, S.emptyProfile(), prefs, { url: "https://arxiv.org/abs/1", title: "Paper" }, T0);
  assert.strictEqual(school.spared, true);
  assert.strictEqual(school.closeTab, false);
  assert.ok(!school.settings.sites.includes("arxiv.org"));
  assert.match(school.confirmation.title, /stays open/);
  assert.strictEqual(school.profile.distract.weight, 0);
  const about = F.planHelpFocusTab(DATA, plan.settings, null, S.emptyProfile(), prefs, { url: "about:newtab", title: "New Tab" }, T0);
  assert.strictEqual(about.spared, true);
  assert.strictEqual(about.closeTab, false);
  const ext = F.planHelpFocusTab(DATA, plan.settings, null, S.emptyProfile(), prefs, { url: "moz-extension://abc/page.html", title: "Ext" }, T0);
  assert.strictEqual(ext.closeTab, false);
  const signin = F.planHelpFocusTab(DATA, plan.settings, null, S.emptyProfile(), prefs, { url: "https://accounts.youtube.com/", title: "Sign in" }, T0);
  assert.strictEqual(signin.spared, true);
  assert.strictEqual(signin.closeTab, false);
  assert.ok(!signin.settings.sites.includes("accounts.youtube.com"));
  const markedSchool = F.planImDistracted(DATA, plan.settings, plan.watch, S.emptyProfile(), { url: "https://arxiv.org/abs/1", title: "Paper" }, T0 + MIN);
  assert.strictEqual(markedSchool.closeTab, false);
  assert.ok(!markedSchool.settings.sites.includes("arxiv.org"));
});

test("marking a few pages shifts the score of a similar unseen page", () => {
  const patterns = ["reddit.com"];
  const unseen = "https://quilted-nebula.example/post";
  const title = "Notes on quantum quilting nebula tapestry";
  const before = S.judge({ data: DATA, url: unseen, title, patterns, level: "light", learned: S.emptyProfile() });
  let profile = S.emptyProfile();
  const pages = [
    "quantum quilting nebula tapestry stitch atlas",
    "nebula quilting quantum stitches tapestry atlas",
    "tapestry atlas of quantum quilting nebula"
  ];
  for (const text of pages) {
    profile = S.fold(profile, { polarity: "distract", text, vector: S.hashEmbed(text, DATA), weight: 1, host: "marked.example", now: T0, data: DATA });
  }
  const after = S.judge({ data: DATA, url: unseen, title, patterns, level: "light", learned: profile });
  assert.ok(after.distract > before.distract + 0.05, [before.distract, after.distract]);
  const phrase = "quantum quilting nebula tapestry stitch atlas";
  assert.ok(!JSON.stringify(profile).includes(phrase));
  const vecBefore = S.judge({
    data: DATA, url: unseen, title, patterns, level: "balanced", embedReady: true,
    vector: S.hashEmbed(title, DATA), learned: S.emptyProfile(),
    protoVectors: { distract: [], safe: [] }
  });
  const vecAfter = S.judge({
    data: DATA, url: unseen, title, patterns, level: "balanced", embedReady: true,
    vector: S.hashEmbed(title, DATA), learned: profile,
    protoVectors: { distract: [], safe: [] }
  });
  assert.ok(Math.abs(vecAfter.distract - vecBefore.distract) < 1e-9, [vecBefore, vecAfter]);
  assert.strictEqual(profile.distract.centroid, null);
  let restored = S.fold(profile, {
    polarity: "safe", text: title, vector: S.hashEmbed(title, DATA), weight: S.MILD_WEIGHT, host: "quilted-nebula.example", now: T0, data: DATA
  });
  const once = S.judge({ data: DATA, url: unseen, title, patterns, level: "light", learned: restored });
  assert.ok(once.safe <= after.safe + 1e-9);
  restored = S.fold(restored, {
    polarity: "safe", text: title, vector: S.hashEmbed(title, DATA), weight: S.MILD_WEIGHT, host: "quilted-nebula.example", now: T0, data: DATA
  });
  const softened = S.judge({ data: DATA, url: unseen, title, patterns, level: "light", learned: restored });
  assert.ok(softened.safe > after.safe, [after.safe, softened.safe]);
  const reset = S.emptyProfile();
  const back = S.judge({ data: DATA, url: unseen, title, patterns, level: "light", learned: reset });
  assert.ok(back.distract <= before.distract + 1e-9);
});

test("a restore right after a close is a mild not-distracting signal", () => {
  const tab = { url: "https://9gag.com/gag/1", title: "funny memes jokes humor", words: ["memes", "gifs"] };
  let log = [];
  let profile = S.emptyProfile();
  const closed = F.foldClose(DATA, profile, log, { url: tab.url, title: tab.title, words: tab.words }, T0);
  profile = closed.profile;
  log = closed.log;
  const soon = F.planReopen(DATA, profile, log, tab, T0 + 2 * MIN);
  assert.strictEqual(soon.folded, true);
  assert.ok(soon.profile.safe.weight > 0 && soon.profile.safe.weight < 1);
  assert.ok(!JSON.stringify(soon.profile).includes(tab.title));
  const late = F.planReopen(DATA, profile, log, tab, T0 + 11 * MIN);
  assert.strictEqual(late.folded, false);
  const other = F.planReopen(DATA, profile, log, { url: "https://example.com/", title: "Other" }, T0 + MIN);
  assert.strictEqual(other.folded, false);
});

test("light word check catches the labeled set and leaves the calm sites", () => {
  const patterns = DATA.defaultSites;
  const catchTitles = {
    "https://www.fimfiction.net/story/1": "Chapter 14 Worm fanfiction stories kudos bookmarks",
    "https://archiveofourown.org/works/1": "AO3 fanfiction stories chapters fandom kudos bookmarks",
    "https://forums.spacebattles.com/threads/1": "SpaceBattles creative writing chapters fanfiction stories",
    "https://www.scribblehub.com/series/1": "Scribble Hub web fiction chapters stories fandom",
    "https://9gag.com/gag/1": "9GAG funny memes image macros jokes humor gifs",
    "https://character.ai/chat/1": "Character AI chatbot roleplay companion fictional characters",
    "https://janitorai.com/characters/1": "Janitor AI character chat roleplay companion",
    "https://www.webtoons.com/en/1": "WEBTOON webcomic manga comic reader chapters",
    "https://mangadex.org/title/1": "MangaDex manga comics reader chapters"
  };
  const leaveTitles = {
    "https://www.pepperdine.edu/": "Pepperdine University courses",
    "https://arxiv.org/abs/1": "arXiv physics paper",
    "https://www.physicsclassroom.com/class/circuits": "The Physics Classroom circuits electricity voltage homework",
    "https://www.chase.com/": "Chase banking account checking",
    "https://www.apple.com/iphone": "Apple store iPhone Mac",
    "https://www.nytimes.com/": "The New York Times newspaper journalism",
    "https://ncatlab.org/nlab/show/HomePage": "nLab category theory mathematics",
    "https://www.falstad.com/circuit/": "Falstad circuit simulator applet physics"
  };
  for (const [url, title] of Object.entries(catchTitles)) {
    const r = S.judge({ data: DATA, url, title, patterns, level: "light" });
    assert.strictEqual(r.decision, "close", url + " " + JSON.stringify(r));
  }
  for (const [url, title] of Object.entries(leaveTitles)) {
    const r = S.judge({ data: DATA, url, title, patterns, level: "light" });
    assert.notStrictEqual(r.decision, "close", url + " " + JSON.stringify(r));
  }
  const bare = S.judge({ data: DATA, url: "https://9gag.com/", title: "", patterns, level: "light" });
  assert.notStrictEqual(bare.decision, "close");
  const homework = S.judge({
    data: DATA, url: "https://www.google.com/search?q=physics+homework+circuits+voltage",
    title: "physics homework circuits voltage", patterns, level: "light"
  });
  assert.notStrictEqual(homework.decision, "close", JSON.stringify(homework));
  const worm = S.judge({
    data: DATA, url: "https://www.google.com/search?q=worm+fanfiction+kudos+chapters",
    title: "worm fanfiction kudos chapters", patterns, level: "light"
  });
  assert.strictEqual(worm.decision, "close", JSON.stringify(worm));
});

test("allowlist, exact, address-alone, thresholds, and fail-open", () => {
  assert.strictEqual(S.judge({ data: DATA, url: "https://arxiv.org/abs/1", title: "fun memes", patterns: SITES }).source, "allowlist");
  assert.strictEqual(S.judge({ data: DATA, url: "http://localhost:8000/", title: "fanfiction kudos", patterns: SITES }).decision, "leave");
  assert.strictEqual(S.judge({ data: DATA, url: "https://www.reddit.com/", title: "", patterns: ["reddit.com"] }).source, "exact");
  assert.strictEqual(S.judge({ data: DATA, url: "https://old.reddit.com/", title: "funny memes", patterns: ["reddit.com"] }).source, "exact");
  assert.strictEqual(S.judge({ data: DATA, url: "https://music.youtube.com/watch", title: "Mix", patterns: ["youtube.com"] }).source, "exact");
  assert.strictEqual(S.judge({ data: DATA, url: "https://accounts.youtube.com/", title: "Sign in", patterns: ["youtube.com"] }).source, "allowlist");
  assert.strictEqual(S.judge({ data: DATA, url: "https://login.pepperdine.edu/", title: "Pepperdine logon", patterns: ["youtube.com"] }).source, "allowlist");
  assert.strictEqual(S.judge({ data: DATA, url: "https://duo.pepperdine.edu/", title: "Duo", patterns: ["youtube.com"] }).source, "allowlist");
  const alone = S.judge({
    data: DATA, url: "https://fanfiction-stories-kudos-chapters-fandom.example/", title: "", patterns: DATA.defaultSites, level: "light"
  });
  if (alone.source !== "allowlist") {
    assert.notStrictEqual(alone.decision, "close");
    if (alone.needText) assert.strictEqual(alone.decision, "uncertain");
  }
  assert.strictEqual(S.decide({ distract: 0.5, safe: 0.1 }, DATA.cutoffs.balanced), "close");
  assert.strictEqual(S.decide({ distract: 0.3, safe: 0.1 }, DATA.cutoffs.balanced), "uncertain");
  assert.strictEqual(S.decide({ distract: 0.05, safe: 0.9 }, DATA.cutoffs.light), "leave");
  let learned = S.emptyProfile();
  for (let i = 0; i < 4; i++) {
    learned = S.fold(learned, { polarity: "distract", text: "quilted nebula example stories", weight: 1, data: DATA });
  }
  const learnedAlone = S.judge({
    data: DATA, url: "https://quilted-nebula.example/", title: "", patterns: ["reddit.com"],
    level: "light", learned
  });
  assert.notStrictEqual(learnedAlone.decision, "close");
  assert.strictEqual(learnedAlone.needText, true);
  const firefoxTitle = S.judge({
    data: DATA, url: "https://quilted-nebula.example/bare.html",
    title: "quilted-nebula.example/bare.html", patterns: ["reddit.com"],
    level: "light", learned
  });
  assert.notStrictEqual(firefoxTitle.decision, "close");
  assert.strictEqual(firefoxTitle.needText, true);
  assert.strictEqual(S.planBackend("light", true).backend, "tfidf");
  assert.strictEqual(S.planBackend("balanced", false).backend, "tfidf");
  assert.strictEqual(S.planBackend("balanced", true).backend, "embedding");
  assert.strictEqual(S.planBackend("thorough", true).tiebreak, true);
  const blown = S.judge({ data: null, url: "https://9gag.com/", title: "x", patterns: SITES });
  assert.strictEqual(blown.decision, "leave");
  assert.strictEqual(blown.source, "error");
});

test("generic titles, a higher confidence, and an earlier close do not keep a page open", async () => {
  const learned = {
    version: 1,
    focusSites: ["ncatlab.org"],
    distract: { terms: { fanfiction: 2 }, termHits: { fanfiction: 2 }, weight: 2, count: 1, centroid: null },
    safe: { terms: { theorem: 4 }, termHits: { theorem: 2 }, weight: 4, count: 1, centroid: null }
  };
  let embedded = false;
  const embed = async () => { embedded = true; return [1, 0]; };
  const generic = await S.focusKeepsOpen("tapas.io", "Home | Spotlight", learned, ["reddit.com"], null, embed, { confidence: 0.95 });
  assert.strictEqual(generic, false);
  assert.strictEqual(embedded, false);
  assert.ok(S.navigationHeavy("Home | Spotlight"));
  assert.ok(S.navigationHeavy("Home | Spotlight", ["review", "rating", "cast", "popular", "follow"]));
  assert.ok(S.navigationHeavy("Just a moment..."));
  let calls = 0;
  const counting = async () => { calls += 1; return [1, 0]; };
  const film = await S.focusKeepsOpen("letterboxd.com", "Dune Part Two", learned, ["reddit.com"],
    ["review", "rating", "cast", "director", "trailer"], counting, { confidence: 0.95 });
  assert.strictEqual(film, false);
  assert.strictEqual(calls, 0);
  const filmLow = await S.focusKeepsOpen("letterboxd.com", "Dune", learned, ["reddit.com"],
    ["review", "rating", "cast", "director"], counting, { confidence: 0.8 });
  assert.strictEqual(filmLow, false);
  assert.strictEqual(calls, 0);
  const studyCalls = { n: 0 };
  const kept = await S.focusKeepsOpen("proofwiki.org", "Dot Product of Vector with Itself", learned, ["reddit.com"],
    ["integral"], async () => { studyCalls.n += 1; return [0, 1]; }, { confidence: 0.95 });
  assert.ok(studyCalls.n > 0);
  assert.strictEqual(typeof kept, "boolean");
  assert.ok(!S.navigationHeavy("Dot Product of Vector with Itself"));
  assert.ok(S.focusMarginFor(0.95) > S.focusMarginFor(0.8));
  assert.strictEqual(S.focusMarginFor(0.8), S.FOCUS_MARGIN);
  const listed = await S.focusKeepsOpen("reddit.com", "Dot Product of Vector with Itself", learned, ["reddit.com"], null, embed, { confidence: 0.8 });
  assert.strictEqual(listed, false);
  const closed = await S.focusKeepsOpen("proofwiki.org", "Dot Product of Vector with Itself", learned, ["reddit.com"], null, embed, { closedHosts: ["proofwiki.org"] });
  assert.strictEqual(closed, false);
});

test("a coding reference and a dataset stay open when the model mislabels them", async () => {
  const learned = {
    version: 1,
    focusSites: ["ncatlab.org"],
    distract: { terms: { fanfiction: 2 }, termHits: { fanfiction: 2 }, weight: 2, count: 1, centroid: null },
    safe: { terms: { theorem: 4 }, termHits: { theorem: 2 }, weight: 4, count: 1, centroid: null }
  };
  assert.strictEqual(S.hasTechnicalReference("https://vimtricks.wiki/tips", "Vim tricks", null), true);
  assert.strictEqual(S.hasTechnicalReference("https://vimtricks.wiki/p/repeat", "Repeat", ["command", "editor", "vim", "buffer"]), true);
  assert.strictEqual(S.hasTechnicalReference("https://vimtricks.wiki/p/repeat", "Repeat last change", null), true);
  assert.strictEqual(S.hasTechnicalReference("https://vimtricks.wiki/p/repeat", "Repeat last change", null, "fandom wiki or tv tropes"), true);
  assert.strictEqual(S.hasTechnicalReference("https://vimtricks.wiki/", "VimTricks - Concise Vim Tricks Reference", null, "fandom wiki or tv tropes"), true);
  assert.strictEqual(S.hasTechnicalReference("https://www.kaggle.com/datasets/titanic", "Titanic", null), true);
  assert.strictEqual(S.hasTechnicalReference("https://kaggle.com/code/x", "Notebook", null), true);
  assert.strictEqual(S.hasTechnicalReference("www.kaggle.com", "Titanic", null), true);
  assert.strictEqual(S.hasTechnicalReference("https://www.kaggle.com/", "Kaggle", null, "AI character chat or generator"), true);
  assert.strictEqual(S.hasTechnicalReference("https://www.kaggle.com/", "Kaggle", null, "social or roleplay AI chat"), true);
  assert.strictEqual(S.hasTechnicalReference("https://devdocs.io/javascript/", "Array", null), true);
  assert.strictEqual(S.hasTechnicalReference("https://devdocs.io/", "DevDocs", null), true);
  assert.strictEqual(S.hasTechnicalReference("https://devdocs.io/", "DevDocs API Documentation", null, "fandom wiki or tv tropes"), true);
  assert.strictEqual(S.hasTechnicalReference("https://devdocs.io/", "DevDocs API Documentation", null, "AI character chat or generator"), true);
  assert.strictEqual(S.hasTechnicalReference("https://vimhelp.org/usr_toc.html", "", null, "fandom wiki or tv tropes"), true);
  assert.strictEqual(S.hasTechnicalReference("https://docs.python.org/3/tutorial/", "The Python Tutorial", null), true);
  assert.strictEqual(S.hasTechnicalReference("https://docs.python.org/3/", "", null, "fandom wiki or tv tropes"), true);
  assert.strictEqual(S.hasTechnicalReference("https://numpy.org/doc/stable/", "NumPy", null, "fandom wiki or tv tropes"), true);
  assert.strictEqual(S.hasTechnicalReference("https://pandas.pydata.org/docs/", "pandas", null, "games"), true);
  assert.strictEqual(S.hasTechnicalReference("https://developer.mozilla.org/en-US/docs/Web/API", "MDN", null, "fandom wiki or tv tropes"), true);
  assert.strictEqual(S.hasTechnicalReference("https://scikit-learn.readthedocs.io/en/stable/", "sklearn", null, "fandom wiki or tv tropes"), true);
  assert.strictEqual(S.hasTechnicalReference("https://example.com/guide", "Vim reference", null, "fandom wiki or tv tropes"), true);
  assert.strictEqual(S.hasTechnicalReference("https://example.com/guide", "API documentation", null, "AI character chat or generator"), true);
  assert.strictEqual(S.hasTechnicalReference("https://example.com/guide", "Vim reference", null, "games"), false);
  assert.strictEqual(S.hasTechnicalReference("https://example.com/guide", "Vim reference", null, "social or roleplay AI chat"), false);
  assert.strictEqual(S.hasTechnicalReference("https://example.com/guide", "Vim reference", null, "memes or humor"), false);
  assert.strictEqual(S.hasTechnicalReference("https://example.com/guide", "Vim reference", null, "webcomic or manga"), false);
  assert.strictEqual(S.strongDistraction("general or work AI assistants"), false);
  assert.strictEqual(S.strongDistraction("social or roleplay AI chat"), true);
  assert.strictEqual(S.hardDistraction("fandom wiki or tv tropes"), false);
  assert.strictEqual(S.hardDistraction("AI character chat or generator"), false);
  assert.strictEqual(S.hardDistraction("social or roleplay AI chat"), true);
  assert.strictEqual(S.hardDistraction("games"), true);
  assert.strictEqual(S.hardDistraction("sexually explicit or adult content"), true);
  assert.strictEqual(S.strongDistraction("sexually explicit or adult content"), true);
  assert.strictEqual(S.hardDistraction("health or government"), false);
  assert.strictEqual(S.referenceHost("https://www.kaggle.com/"), true);
  assert.strictEqual(S.referenceHost("slimes.github.io"), false);
  assert.strictEqual(S.hasTechnicalReference("https://nbviewer.org/x", "Demo notebook", ["pandas"], "programming or documentation"), true);
  assert.strictEqual(S.hasTechnicalReference("https://letterboxd.com/film/dune", "Dune", ["review", "cast", "rating"]), false);
  assert.strictEqual(S.hasTechnicalReference("https://vimeo.com/123", "A film", ["review"]), false);
  const closed = [
    ["https://slimes.github.io/", "Slime Clicker - idle game", null, "games"],
    ["https://www.protondb.com/app/10", "ProtonDB | the Linux and Steam Deck community", null, "games"],
    ["https://orteil.github.io/cookieclicker/", "Cookie Clicker", null, "games"],
    ["https://example.itch.io/my-game", "My Game", ["linux", "download"], "games"],
    ["https://steamcommunity.com/app/10", "Steam Community", ["linux"], "social feed or forum"],
    ["https://www.reddit.com/r/linux_gaming", "linux_gaming", null, "games"],
    ["https://koboldai.net/", "KoboldAI", ["python", "github"], "AI character chat or generator"],
    ["https://koboldai.net/", "KoboldAI", ["python", "github"], "social or roleplay AI chat"],
    ["https://character.ai/chat/1", "Chat", null, "social or roleplay AI chat"],
    ["https://janitorai.com/characters/1", "Janitor", null, "social or roleplay AI chat"]
  ];
  for (const [url, title, words, category] of closed) {
    assert.strictEqual(S.hasTechnicalReference(url, title, words, category), false, title);
    assert.strictEqual(S.strongDistraction(category), true, category);
  }
  assert.strictEqual(S.hasTechnicalReference("https://slimes.github.io/", "Slime Clicker - idle game", null), false);
  assert.strictEqual(S.hasTechnicalReference("https://orteil.github.io/cookieclicker/", "Cookie Clicker", null), false);
  assert.strictEqual(S.hasTechnicalReference(
    "https://www.protondb.com/app/10", "ProtonDB | the Linux and Steam Deck community", null
  ), true);
  assert.strictEqual(S.strongDistraction("programming or documentation"), false);
  assert.strictEqual(S.strongDistraction("other or unsure"), false);
  let embedded = false;
  const embed = async () => { embedded = true; return [1, 0]; };
  assert.strictEqual(await S.focusKeepsOpen("vimtricks.wiki", "Repeat last change", learned, ["reddit.com"], null, embed, { confidence: 0.8 }), true);
  assert.strictEqual(await S.focusKeepsOpen("vimtricks.wiki", "Repeat last change", learned, ["reddit.com"], null, embed, {
    confidence: 0.9, category: "fandom wiki or tv tropes"
  }), true);
  assert.strictEqual(await S.focusKeepsOpen("vimtricks.wiki", "VimTricks - Concise Vim Tricks Reference", learned, ["reddit.com"], null, embed, {
    confidence: 0.9, category: "fandom wiki or tv tropes", url: "https://vimtricks.wiki/"
  }), true);
  assert.strictEqual(await S.focusKeepsOpen("devdocs.io", "DevDocs API Documentation", learned, ["reddit.com"], null, embed, {
    confidence: 0.9, category: "AI character chat or generator", url: "https://devdocs.io/"
  }), true);
  assert.strictEqual(await S.focusKeepsOpen("vimtricks.wiki", "Vim: repeat last change", learned, ["reddit.com"], null, embed, { confidence: 0.8 }), true);
  assert.strictEqual(embedded, false);
  assert.strictEqual(await S.focusKeepsOpen("vimtricks.wiki", "Repeat", learned, ["reddit.com"], ["command", "editor", "vim", "buffer"], embed, { confidence: 0.8 }), true);
  assert.strictEqual(await S.focusKeepsOpen("www.kaggle.com", "Titanic", learned, ["reddit.com"], null, embed, { confidence: 0.8 }), true);
  assert.strictEqual(await S.focusKeepsOpen("www.kaggle.com", "Kaggle", learned, ["reddit.com"], null, embed, {
    confidence: 0.9, category: "AI character chat or generator", url: "https://www.kaggle.com/"
  }), true);
  assert.strictEqual(await S.focusKeepsOpen("www.kaggle.com", "Titanic", learned, ["reddit.com"], null, embed, {
    confidence: 0.8, url: "https://www.kaggle.com/datasets/titanic"
  }), true);
  assert.strictEqual(await S.focusKeepsOpen("kaggle.com", "Titanic", learned, ["reddit.com"], ["notebook", "dataset"], embed, { confidence: 0.95 }), true);
  assert.strictEqual(await S.focusKeepsOpen("devdocs.io", "Array", learned, ["reddit.com"], null, embed, {
    confidence: 0.95, url: "https://devdocs.io/javascript/global_objects/array", category: "programming or documentation"
  }), true);
  assert.strictEqual(await S.focusKeepsOpen("slimes.github.io", "Slime Clicker - idle game", learned, ["reddit.com"], null, embed, {
    confidence: 0.95, category: "games", url: "https://slimes.github.io/"
  }), false);
  assert.strictEqual(await S.focusKeepsOpen("www.protondb.com", "ProtonDB | the Linux and Steam Deck community", learned, ["reddit.com"], null, embed, {
    confidence: 0.8, category: "games", url: "https://www.protondb.com/app/10"
  }), false);
  assert.strictEqual(await S.focusKeepsOpen("orteil.github.io", "Cookie Clicker", learned, ["reddit.com"], null, embed, {
    confidence: 0.9, category: "games", url: "https://orteil.github.io/cookieclicker/"
  }), false);
  assert.strictEqual(await S.focusKeepsOpen("example.itch.io", "My Game", learned, ["reddit.com"], ["linux", "download"], embed, {
    confidence: 0.8, category: "games", url: "https://example.itch.io/my-game"
  }), false);
  assert.strictEqual(await S.focusKeepsOpen("steamcommunity.com", "Steam Community", learned, ["reddit.com"], ["linux"], embed, {
    confidence: 0.8, category: "social feed or forum", url: "https://steamcommunity.com/app/10"
  }), false);
  assert.strictEqual(await S.focusKeepsOpen("reddit.com", "linux_gaming", learned, ["example.com"], null, embed, {
    confidence: 0.8, category: "games", url: "https://www.reddit.com/r/linux_gaming"
  }), false);
  assert.strictEqual(await S.focusKeepsOpen("koboldai.net", "KoboldAI", learned, ["reddit.com"], ["python"], embed, {
    confidence: 0.9, category: "AI character chat or generator", url: "https://koboldai.net/"
  }), false);
  assert.strictEqual(embedded, false);
  const titleOnly = S.keepTitleClose({
    decision: "uncertain", category: "fandom wiki", similar: true, confidence: 0.8, needText: true
  });
  assert.strictEqual(titleOnly.decision, "close");
  assert.strictEqual(titleOnly.titleVerdict, true);
  const kaggleTitle = S.keepTitleClose({
    decision: "uncertain", category: "AI character chat or generator", similar: true, confidence: 0.8, needText: true
  });
  assert.strictEqual(kaggleTitle.decision, "close");
  const bg = fs.readFileSync(path.join(ROOT, "extension/background.js"), "utf8");
  assert.match(bg, /keepTitleClose\(r\);[\s\S]{0,120}soften\(r, startUrl, title, patterns, null\)/);
  assert.match(bg, /hasTechnicalReference\(url, title, words, r\.category\)/);
  assert.match(bg, /failedOpen/);
  assert.match(bg, /verdictScope/);
  assert.match(bg, /coverBack/);
  const home = S.judge({
    data: DATA, url: "https://www.boredpanda.com/", title: "Home", patterns: ["reddit.com"], level: "balanced"
  });
  assert.strictEqual(home.genericTitle, true);
  assert.strictEqual(home.navigationHeavy, true);
  assert.strictEqual(S.safeEvidence(Object.assign({}, home, { safe: 0.9, distract: 0.05 })), false);
  assert.strictEqual(S.balancedSettles(Object.assign({}, home, { decision: "leave", safe: 0.9, distract: 0.05 })), false);
  const studyHome = S.judge({
    data: DATA, url: "https://www.boredpanda.com/", title: "Home",
    words: ["lecture", "homework", "voltage"], patterns: ["reddit.com"], level: "balanced"
  });
  assert.strictEqual(S.safeEvidence(studyHome), true);
  const slime = S.judge({
    data: DATA, url: "https://slimes.github.io/", title: "Slime Clicker - idle game",
    patterns: ["reddit.com"], level: "balanced"
  });
  assert.strictEqual(slime.userContent, true);
  assert.strictEqual(S.balancedSettles(Object.assign({}, slime, {
    decision: "leave", safe: 0.9, distract: 0.05, study: undefined
  })), false);
  assert.strictEqual(S.judge({
    data: DATA, url: "https://demo.pages.dev/", title: "Home",
    patterns: ["reddit.com"], level: "balanced"
  }).userContent, true);
  assert.strictEqual(S.judge({
    data: DATA, url: "https://notes.example/a", title: "Notes",
    patterns: ["reddit.com"], level: "balanced"
  }).userContent, undefined);
  assert.strictEqual(S.balancedSettles({
    decision: "leave", source: "embedding", safe: 0.9, distract: 0.05,
    closeCutoff: 0.47, marginCutoff: 0.04, userContent: true
  }), false);
  assert.strictEqual(S.balancedSettles({
    decision: "leave", source: "embedding", study: true, userContent: true
  }), true);
  assert.strictEqual(S.balancedSettles({
    decision: "close", source: "embedding", userContent: true
  }), true);
  assert.strictEqual(S.userContentHost("https://slimes.github.io/"), true);
  assert.strictEqual(S.userContentHost("https://x.gitlab.io/a"), true);
  assert.strictEqual(S.userContentHost("https://github.com/foo"), false);
  const notes = S.judge({
    data: DATA, url: "https://www.physicsclassroom.com/class/circuits",
    title: "The Physics Classroom circuits electricity voltage homework",
    patterns: ["reddit.com"], level: "balanced"
  });
  assert.ok(!notes.navigationHeavy);
  assert.ok(!notes.genericTitle);
  const popupHtml = fs.readFileSync(path.join(ROOT, "extension/popup.html"), "utf8");
  const popupJs = fs.readFileSync(path.join(ROOT, "extension/popup.js"), "utf8");
  const optionsHtml = fs.readFileSync(path.join(ROOT, "extension/options.html"), "utf8");
  assert.match(popupHtml, /id="gemma-light"/);
  assert.match(optionsHtml, /id="gemma-light"/);
  assert.match(popupJs, /Gemma connected/);
  assert.match(popupJs, /Gemma not reachable: using Balanced/);
  assert.match(popupJs, /Gemma blocked \(OLLAMA_ORIGINS\)/);
  assert.match(popupJs, /Added!/);
  assert.match(popupJs, /Already longer than that/);
  assert.match(popupJs, /watch-status/);
  const uiFiles = ["extension/options.html", "extension/options.js", "extension/popup.html", "extension/popup.js"];
  const codes = W.BETA_CODES;
  for (const rel of uiFiles) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    for (const code of codes) {
      assert.ok(!text.toLowerCase().includes(code), rel + " lists " + code);
    }
  }
  assert.match(fs.readFileSync(path.join(ROOT, "extension/options.html"), "utf8"), /Before a distracting page/);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, "extension/options.js"), "utf8"), /Code not recognized/);
  assert.match(fs.readFileSync(path.join(ROOT, "extension/message.js"), "utf8"), /20000/);
  assert.match(fs.readFileSync(path.join(ROOT, "extension/message.html"), "utf8"), /rel="icon"/);
  assert.match(bg, /\/api\/show/);
  assert.doesNotMatch(bg.slice(bg.indexOf("function probeOllamaShow"), bg.indexOf("function requestGemma")), /\/api\/chat/);
  assert.match(bg, /gemmaStatus/);
  assert.doesNotMatch(popupJs, /setInterval/);
});

test("Lumi's Opinion leans Balanced and Light without closing study pages", () => {
  const patterns = ["reddit.com"];
  const opinion = ["tapas.io"];
  const comic = S.judge({
    data: DATA, url: "https://tapas.io/series/x", title: "Romance comic episode reader",
    patterns, level: "light", opinionHosts: opinion
  });
  assert.strictEqual(comic.decision, "close", JSON.stringify(comic));
  assert.ok(!comic.gentle);
  const comicGentle = S.judge({
    data: DATA, url: "https://tapas.io/series/x", title: "Romance comic episode reader",
    patterns, level: "light", opinionHosts: opinion, strictness: "gentle"
  });
  assert.strictEqual(comicGentle.gentle, true);
  assert.strictEqual(comic.source, "lumi-opinion");
  const home = S.judge({
    data: DATA, url: "https://tapas.io/", title: "Home | Spotlight",
    patterns, level: "light", opinionHosts: opinion
  });
  assert.strictEqual(home.decision, "close", JSON.stringify(home));
  assert.ok(!home.gentle);
  const study = S.judge({
    data: DATA, url: "https://tapas.io/notes", title: "Lecture notes homework circuits voltage physics",
    patterns, level: "light", opinionHosts: opinion
  });
  assert.notStrictEqual(study.decision, "close", JSON.stringify(study));
  const plain = S.judge({
    data: DATA, url: "https://tapas.io/series/x", title: "Romance comic episode reader",
    patterns, level: "light"
  });
  assert.notStrictEqual(plain.decision, "close", JSON.stringify(plain));
  const allow = S.judge({
    data: DATA, url: "https://arxiv.org/abs/1", title: "fun memes",
    patterns, opinionHosts: ["arxiv.org"], level: "light"
  });
  assert.strictEqual(allow.source, "allowlist");
  const leaveTitles = {
    "https://www.pepperdine.edu/": "Pepperdine University courses",
    "https://arxiv.org/abs/1": "arXiv physics paper",
    "https://www.physicsclassroom.com/class/circuits": "The Physics Classroom circuits electricity voltage homework",
    "https://www.chase.com/": "Chase banking account checking",
    "https://www.apple.com/iphone": "Apple store iPhone Mac",
    "https://www.nytimes.com/": "The New York Times newspaper journalism",
    "https://ncatlab.org/nlab/show/HomePage": "nLab category theory mathematics",
    "https://www.falstad.com/circuit/": "Falstad circuit simulator applet physics"
  };
  for (const [url, title] of Object.entries(leaveTitles)) {
    const r = S.judge({ data: DATA, url, title, patterns: DATA.defaultSites, level: "light" });
    assert.notStrictEqual(r.decision, "close", url + " " + JSON.stringify(r));
  }
  const vectorStudy = S.judge({
    data: DATA, url: "https://opinion.example/a", title: "lecture notes",
    patterns, level: "balanced", embedReady: true, learned: S.emptyProfile(),
    vector: [0.1, 0.9], protoVectors: { distract: [[1, 0]], safe: [[0, 1]] },
    opinionHosts: ["opinion.example"]
  });
  assert.notStrictEqual(vectorStudy.decision, "close", JSON.stringify(vectorStudy));
  const vectorLean = S.judge({
    data: DATA, url: "https://opinion.example/b", title: "feed",
    patterns, level: "balanced", embedReady: true, learned: S.emptyProfile(),
    vector: [0.6, 0.6], protoVectors: { distract: [[1, 0]], safe: [[0, 1]] },
    opinionHosts: ["opinion.example"]
  });
  assert.strictEqual(vectorLean.decision, "close", JSON.stringify(vectorLean));
  assert.ok(!vectorLean.gentle);
  const watchOpinion = S.judge({
    data: DATA, url: "https://www.youtube.com/watch?v=1", title: "Romance comic episode reader",
    patterns, level: "light", opinionHosts: ["youtube.com/watch"]
  });
  assert.strictEqual(watchOpinion.source, "lumi-opinion");
  const shortsOpinion = S.judge({
    data: DATA, url: "https://www.youtube.com/shorts/abc", title: "Romance comic episode reader",
    patterns, level: "light", opinionHosts: ["youtube.com/watch"]
  });
  assert.notStrictEqual(shortsOpinion.source, "lumi-opinion");
});

test("interstitials are skipped and the built-in list has the big sites", () => {
  const cold = S.judge({
    data: DATA, url: "https://proofwiki.org/wiki/X", title: "Blocked by Cold Turkey",
    patterns: DATA.defaultSites, level: "light"
  });
  assert.strictEqual(cold.source, "interstitial");
  assert.strictEqual(cold.decision, "leave");
  const cloud = S.judge({
    data: DATA, url: "https://boards.4chan.org/g/", title: "Just a moment...",
    patterns: DATA.defaultSites, level: "light"
  });
  assert.strictEqual(cloud.source, "exact");
  const unlisted = S.judge({
    data: DATA, url: "https://example.org/challenge", title: "Just a moment...",
    patterns: ["reddit.com"], level: "light"
  });
  assert.strictEqual(unlisted.source, "interstitial");
  assert.strictEqual(S.isInterstitial("https://4chan.org/", "4chan"), false);
  for (const host of ["4chan.org", "boards.4chan.org", "instagram.com", "tiktok.com", "x.com", "twitter.com", "facebook.com"]) {
    assert.ok(DATA.defaultSites.includes(host), host);
    const r = S.judge({ data: DATA, url: "https://" + host + "/", title: "Home", patterns: DATA.defaultSites });
    assert.strictEqual(r.source, "exact", host);
  }
  assert.strictEqual(S.judge({
    data: DATA, url: "https://www.youtube.com/shorts/abc", title: "Short", patterns: DATA.defaultSites
  }).source, "exact");
  assert.strictEqual(S.judge({
    data: DATA, url: "https://m.youtube.com/shorts", title: "Short", patterns: DATA.defaultSites
  }).source, "exact");
  assert.notStrictEqual(S.judge({
    data: DATA, url: "https://www.youtube.com/watch?v=1", title: "A lecture", patterns: DATA.defaultSites
  }).source, "exact");
  assert.strictEqual(S.judge({
    data: DATA, url: "https://accounts.youtube.com/", title: "Sign in", patterns: DATA.defaultSites
  }).source, "allowlist");
  assert.strictEqual(S.judge({
    data: DATA, url: "https://help.x.com/en", title: "Help", patterns: DATA.defaultSites
  }).source, "exact");
  assert.strictEqual(S.balancedSettles({ decision: "close", source: "embedding" }), true);
  assert.strictEqual(S.balancedSettles({ decision: "leave", source: "embedding" }), false);
  assert.strictEqual(S.balancedSettles({
    decision: "leave", source: "embedding", safe: 0.6, distract: 0.1, closeCutoff: 0.47, marginCutoff: 0.04
  }), true);
  assert.strictEqual(S.balancedSettles({
    decision: "leave", source: "embedding", safe: 0.2, distract: 0.01, closeCutoff: 0.47, marginCutoff: 0.04
  }), false);
  assert.strictEqual(S.balancedSettles({ decision: "leave", source: "embedding", study: true }), true);
  assert.strictEqual(S.balancedSettles({ decision: "uncertain", source: "embedding" }), false);
  assert.strictEqual(S.balancedSettles({ decision: "leave", source: "embedding", stillUnsure: true }), false);
  assert.strictEqual(S.balancedSettles({ decision: "leave", source: "allowlist" }), true);
  assert.strictEqual(S.balancedSettles({ decision: "close", source: "embedding", brandTitle: true }), false);
  assert.strictEqual(S.balancedSettles({ decision: "close", source: "embedding", brandTitle: true, fandomClose: true }), true);
  assert.strictEqual(S.balancedSettles({
    decision: "leave", source: "embedding", viralFeed: true, safe: 0.9, distract: 0.05, closeCutoff: 0.47, marginCutoff: 0.04
  }), false);
  for (const pair of [
    ["https://grok.com/", "grok.com"],
    ["https://claude.ai/new", "claude.ai"],
    ["https://chatgpt.com/", "chatgpt.com"],
    ["https://chat.openai.com/c/1", "chat.openai.com"],
    ["https://gemini.google.com/app", "gemini.google.com"],
    ["https://www.perplexity.ai/search", "perplexity.ai"],
    ["https://copilot.microsoft.com/", "copilot.microsoft.com"],
    ["https://x.com/i/grok", "x.com"],
    ["https://www.x.com/i/grok/", "x.com"]
  ]) {
    assert.strictEqual(S.allowReason(DATA, pair[0]), "ai chat", pair[0]);
  }
  assert.strictEqual(S.allowReason(DATA, "https://x.com/home"), null);
  assert.strictEqual(S.allowReason(DATA, "https://character.ai/"), null);
  assert.strictEqual(S.allowReason(DATA, "https://aidungeon.com/"), null);
  assert.strictEqual(S.titleIsBrand("https://grok.com/", "Grok"), true);
  assert.strictEqual(S.titleIsBrand("https://claude.ai/", "Claude"), true);
  assert.strictEqual(S.titleIsBrand("https://chatgpt.com/", "ChatGPT"), true);
  assert.strictEqual(S.titleIsBrand("https://chatgpt.com/", "Chat GPT"), true);
  assert.strictEqual(S.titleIsBrand("https://grok.com/", "Grok - the AI"), false);
  assert.strictEqual(S.titleIsBrand("https://9gag.com/", "9GAG funny memes"), false);
  assert.strictEqual(S.fandomBrand("Modding API reference | Fandom"), true);
  assert.strictEqual(S.hasTechnicalReference(
    "https://starwars.fandom.com/wiki/X", "Modding API reference | Fandom", null, "programming or documentation"
  ), false);
  const fandom = S.judge({
    data: DATA, url: "https://starwars.fandom.com/wiki/X", title: "Modding API reference | Fandom",
    patterns: ["reddit.com"], level: "balanced"
  });
  assert.strictEqual(fandom.decision, "close", JSON.stringify(fandom));
  assert.strictEqual(fandom.fandomClose, true);
  const studyFandom = S.judge({
    data: DATA, url: "https://starwars.fandom.com/wiki/X",
    title: "Lecture homework | Fandom", patterns: ["reddit.com"], level: "balanced"
  });
  assert.notStrictEqual(studyFandom.fandomClose, true);
  const brand = S.judge({
    data: DATA, url: "https://protondb.com/app/1", title: "ProtonDB",
    patterns: ["reddit.com"], level: "balanced"
  });
  assert.strictEqual(brand.brandTitle, true);
  assert.notStrictEqual(brand.decision, "close");
  const panda = S.judge({
    data: DATA, url: "https://www.boredpanda.com/list", title: "Photos people saved",
    words: ["photo", "list", "saved"], patterns: ["reddit.com"], level: "balanced"
  });
  assert.strictEqual(panda.viralFeed, true);
  assert.strictEqual(S.balancedSettles(Object.assign({ decision: "leave", safe: 0.9, distract: 0.01 }, panda)), false);
  const restored = S.keepTitleClose({
    decision: "uncertain", category: "memes or humor", similar: true, confidence: 0.9, needText: true
  });
  assert.strictEqual(restored.decision, "close");
  assert.strictEqual(restored.titleVerdict, true);
  assert.strictEqual(S.keepTitleClose({
    decision: "uncertain", category: "other or unsure", similar: true, confidence: 0.9
  }).decision, "uncertain");
  assert.strictEqual(S.keepTitleClose({
    decision: "uncertain", category: "memes or humor", similar: false, confidence: 0.9
  }).decision, "uncertain");
});

test("commands, context menu, and options are declared for Firefox", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "extension/manifest.json"), "utf8"));
  assert.ok(manifest.permissions.includes("menus"));
  assert.ok(manifest.permissions.includes("downloads"));
  assert.strictEqual(manifest.commands["help-me-focus"].description, "Help me focus");
  assert.strictEqual(manifest.commands["mark-distracting"].description, "Mark this page as distracting");
  assert.doesNotMatch(JSON.stringify(manifest.commands), /does not close/);
  assert.strictEqual(manifest.commands["mark-distracting"].suggested_key.default, "Ctrl+Alt+Period");
  assert.strictEqual(manifest.commands["mark-distracting"].suggested_key.mac, "MacCtrl+Alt+Period");
  assert.strictEqual(manifest.commands["help-me-focus"].suggested_key.default, "Ctrl+Alt+Comma");
  assert.strictEqual(manifest.commands["help-me-focus"].suggested_key.mac, "MacCtrl+Alt+Comma");
  assert.strictEqual(manifest.commands["not-a-distraction"].description, "Not a distraction");
  assert.strictEqual(manifest.commands["not-a-distraction"].suggested_key.default, "Ctrl+Alt+S");
  assert.strictEqual(manifest.commands["not-a-distraction"].suggested_key.mac, "MacCtrl+Alt+S");
  const bg = fs.readFileSync(path.join(ROOT, "extension/background.js"), "utf8");
  assert.match(bg, /Help me focus/);
  assert.match(bg, /Mark as distracting/);
  assert.match(bg, /OK, blocking!/);
  assert.match(bg, /Checking\.\.\./);
  assert.match(bg, /lumi-checking-cover/);
  assert.match(bg, /noteSessionBlock/);
  assert.match(bg, /isInterstitial/);
  assert.match(bg, /balancedSettles/);
  assert.match(bg, /cmdHelpFocusTab/);
  assert.match(bg, /contexts:\s*\["page",\s*"browser_action"\]/);
  assert.match(bg, /commands\.onCommand/);
  assert.match(bg, /mark-distracting/);
  assert.match(bg, /not-a-distraction/);
  assert.match(bg, /cmdNotDistractionShortcut/);
  assert.match(bg, /reopen: false/);
  const popup = fs.readFileSync(path.join(ROOT, "extension/popup.js"), "utf8");
  assert.match(popup, /I'm distracted/);
  assert.match(popup, /help-focus-tab/);
  assert.match(popup, /Site Watched! Start a Session\?/);
  assert.doesNotMatch(popup, /setInterval|minutesLeft/);
  const popupCss = fs.readFileSync(path.join(ROOT, "extension/popup.css"), "utf8");
  assert.match(popupCss, /height:\s*560px/);
  assert.match(popupCss, /overflow:\s*hidden/);
  assert.doesNotMatch(popupCss, /max-width:\s*360px/);
  const optionsCss = fs.readFileSync(path.join(ROOT, "extension/options.css"), "utf8");
  assert.match(optionsCss, /input\[type="text"\],\s*input\[type="number"\]\s*\{[^}]*width:\s*6rem/);
  assert.doesNotMatch(optionsCss, /input\s*\{[^}]*width:\s*6rem/);
  const optionsJs = fs.readFileSync(path.join(ROOT, "extension/options.js"), "utf8");
  assert.match(optionsJs, /setInterval/);
  assert.match(optionsJs, /Time left in this session/);
  const options = fs.readFileSync(path.join(ROOT, "extension/options.html"), "utf8");
  assert.match(options, /Lumi's Opinion/);
  assert.match(options, /Install Thorough Mode/);
  assert.match(fs.readFileSync(path.join(ROOT, "extension/message.js"), "utf8"), /sameTab:\s*true/);
  assert.match(fs.readFileSync(path.join(ROOT, "extension/background.js"), "utf8"), /tabs\.update\(opts\.tabId/);
  assert.match(bg, /OPEN_TAB_WAIT_MS = 90000/);
  assert.match(bg, /mode === "none" \? OPEN_TAB_WAIT_MS : coverBudgetMs\(\)/);
  assert.match(fs.readFileSync(path.join(ROOT, "extension/icons/lumi-dashed.svg"), "utf8"), /#616E88/);
  assert.match(fs.readFileSync(path.join(ROOT, "extension/install.js"), "utf8"), /lumi-dashed\.svg/);
  assert.match(options, /id="clock"/);
  const css = popupCss + fs.readFileSync(path.join(ROOT, "extension/options.css"), "utf8");
  const colors = new Set(css.toLowerCase().match(/#[0-9a-f]{3,8}\b/g));
  for (const c of colors) assert.ok(["#1e222a", "#e5e9f0", "#a3be8c", "#6a8caf", "#d08770"].includes(c), c);
  assert.match(options, /15/);
  assert.match(options, /Reset distraction profile/);
  assert.match(options, /Load calibration file/);
  assert.match(options, /Export profile/);
  assert.match(options, /Manage Extension Shortcuts/);
});
