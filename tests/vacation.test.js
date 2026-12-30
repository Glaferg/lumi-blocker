// Vacation mode (1.9.1): pure logic plus the real background script in a vm.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ROOT = path.join(__dirname, "..");
const EXT = path.join(ROOT, "extension");
const W = require(path.join(EXT, "watch-logic.js"));
const H = 3600000, M = 60000;

function noonToday() { const d = new Date(); d.setHours(12, 0, 0, 0); return d.getTime(); }

test("vacation caps at 12 hours and extends a running vacation", () => {
  const now = noonToday() - 4 * H;   // 8 AM
  const a = W.planVacation(null, 30 * M, now);
  assert.ok(a.started && !a.extended);
  assert.strictEqual(a.vacation.endsAt, now + 30 * M);
  const b = W.planVacation(a.vacation, 15 * M, now + 5 * M);
  assert.ok(b.extended && !b.started);
  assert.strictEqual(b.vacation.endsAt, now + 45 * M);
  assert.strictEqual(b.vacation.startedAt, now);
  const c = W.planVacation(null, 20 * H, now);
  assert.strictEqual(c.vacation.endsAt, now + 12 * H);
  assert.ok(c.atCap);
  const d = W.planVacation(c.vacation, 5 * M, now);
  assert.ok(d.atCap && !d.extended);
  assert.strictEqual(W.planVacation(null, 0, now).vacation, null);
});

test("vacation ends on its own with an interrupt, and resets silently at midnight", () => {
  const start = noonToday();
  const vac = { startedAt: start, endsAt: start + 30 * M };
  assert.strictEqual(W.vacationEndKind(vac, start + 10 * M), "active");
  assert.strictEqual(W.vacationEndKind(vac, start + 31 * M), "ended");
  const late = { startedAt: start + 11 * H, endsAt: start + 13 * H };   // 11 PM to 1 AM
  const midnight = W.nextMidnight(late.startedAt);
  assert.ok(W.vacationActive(late, midnight - 1));
  assert.ok(!W.vacationActive(late, midnight));
  assert.strictEqual(W.vacationEndKind(late, midnight + 1), "midnight");
  const toMidnight = { startedAt: start, endsAt: W.nextMidnight(start) };
  assert.strictEqual(W.vacationEndKind(toMidnight, toMidnight.endsAt), "midnight");
  assert.strictEqual(W.vacationEndKind(null, start), "none");
});

test("a vacation strictly over 1 hour asks first; 1h and Never mind work like the long block", () => {
  assert.ok(!W.vacationGate(H, undefined, { totalMs: H }).confirm);
  assert.ok(W.vacationGate(H + M, undefined, { totalMs: H + M }).confirm);
  assert.ok(W.vacationGate(3 * H, "drop", { totalMs: 3 * H }).drop);
  assert.strictEqual(W.vacationGate(3 * H, "cap", { totalMs: 3 * H }).ms, H);
  assert.strictEqual(W.vacationGate(3 * H, "keep", { totalMs: 3 * H }).ms, 3 * H);
  // 20 min left + 1h asked: "Vacation 1h" means 1 hour from now, so it adds 40 min.
  assert.strictEqual(W.vacationGate(H, "cap", { totalMs: H + 20 * M }).ms, 40 * M);
  const labels = W.longVacationLabels(3 * H);
  assert.deepStrictEqual([labels.title, labels.drop, labels.cap, labels.keep],
    ["That's kind of a long vacation", "Never mind", "Vacation 1h", "Vacation 3h"]);
});

test("the Take Vacation row shows only with check-ins on and no session", () => {
  const on = { level: "thorough", checkInOn: true, checkInMinutes: 5 };
  assert.ok(W.vacationRowVisible(on, false, false));
  assert.ok(!W.vacationRowVisible(on, true, false));
  assert.ok(!W.vacationRowVisible(on, false, true));
  assert.ok(!W.vacationRowVisible(Object.assign({}, on, { checkInOn: false }), false, false));
  assert.ok(!W.vacationRowVisible(Object.assign({}, on, { level: "balanced" }), false, false));
});

function boot(opts) {
  opts = opts || {};
  const profile = JSON.parse(fs.readFileSync(path.join(EXT, "profile.json"), "utf8"));
  const store = Object.assign({
    prefs: { level: "thorough", checkInOn: true, checkInMinutes: 1, defaultMinutes: 15 },
    settings: { sites: ["reddit.com"], exceptions: [], similar: false, lumiOpinion: [] }
  }, opts.store || {});
  const created = [], removed = [], updated = [], alarms = [], icons = [], commandListeners = [], posted = [];
  let exposed = null;
  const listeners = [];
  let tabs = opts.tabs || [];
  const browser = {
    runtime: {
      getURL: (p) => "moz-extension://lumi/" + String(p).replace(/^\//, ""),
      getManifest: () => ({ version: "1.9.1.6" }),
      connectNative: () => ({ postMessage(m) { posted.push(m); }, onMessage: { addListener() {} }, onDisconnect: { addListener() {} } }),
      onMessage: { addListener(fn) { listeners.push(fn); } },
      sendMessage: async () => ({})
    },
    storage: { local: {
      get: async (key) => (typeof key === "string" ? { [key]: store[key] } : {}),
      set: async (obj) => { Object.assign(store, obj); },
      remove: async (k) => { for (const x of [].concat(k)) delete store[x]; }
    } },
    tabs: {
      query: async (q) => (q && q.url ? tabs.filter(t => t.url === q.url) : q && q.active ? tabs.filter(t => t.active) : tabs.slice()),
      get: async (id) => tabs.find(t => t.id === id),
      remove: async (id) => { removed.push(id); tabs = tabs.filter(t => t.id !== id); },
      update: async (id, info) => { updated.push({ id, info }); return { id }; },
      create: async (info) => { created.push(info); return { id: 900 + created.length }; },
      executeScript: async () => { throw new Error("no script"); },
      onCreated: { addListener() {} }, onUpdated: { addListener() {} }, onRemoved: { addListener() {} },
      onActivated: { addListener() {} }
    },
    alarms: { onAlarm: { addListener() {} }, clear: async () => {}, create(name, info) { alarms.push({ name, info }); } },
    menus: { create() {}, onClicked: { addListener() {} } },
    commands: { onCommand: { addListener(fn) { commandListeners.push(fn); } } },
    browserAction: { setIcon(a) { icons.push(a.path[32]); }, setTitle() {}, getTitle: async () => "", setBadgeText() {}, setBadgeBackgroundColor() {} },
    sessions: { MAX_SESSION_RESULTS: 25, getRecentlyClosed: async () => [], restore: async () => ({}) },
    permissions: { contains: async () => false, request: async () => false },
    windows: { getCurrent: async () => ({ id: 1 }), getLastFocused: async () => ({ id: 1 }), WINDOW_ID_CURRENT: -2 }
  };
  const sandbox = {
    console: { log() {}, error() {}, warn() {}, info() {} },
    setTimeout: (fn, ms) => (ms > 500 ? 0 : setTimeout(fn, ms || 0)), clearTimeout,
    setInterval: () => 0, clearInterval() {},
    fetch: async (url) => {
      if (String(url).endsWith("profile.json")) return { json: async () => profile };
      throw new Error("offline");
    },
    URL, URLSearchParams, TextEncoder, TextDecoder, Promise, Map, Set, Date, JSON, Math, Number,
    Object, Array, String, Error, RegExp, parseInt, isFinite, queueMicrotask, browser,
    __lumiExpose(api) { exposed = api; }
  };
  vm.createContext(sandbox);
  for (const name of ["watch-logic.js", "similar-logic.js", "calibration-logic.js", "focus-logic.js", "judge-queue.js", "distraction-cache.js", "bg-bus.js", "bg-prefs.js", "bg-blocking.js", "bg-checkins.js", "background.js"])
    vm.runInContext(fs.readFileSync(path.join(EXT, name), "utf8"), sandbox, { filename: name });
  async function send(msg, sender) {
    for (const fn of listeners) {
      let out;
      const ret = fn(msg, sender || {}, (r) => { out = r; });
      if (ret && typeof ret.then === "function") return ret;
      if (ret === true) { await new Promise(r => setTimeout(r, 30)); return out; }
    }
    return undefined;
  }
  async function command(name) {
    for (const fn of commandListeners) {
      const ret = fn(name);
      if (ret && typeof ret.then === "function") await ret;
    }
  }
  return { store, created, removed, updated, alarms, icons, posted, send, command, get exposed() { return exposed; },
           setTabs(t) { tabs = t; } };
}

test("background: start, extend, long ask, Back to Work, and check-ins stay off", async () => {
  const b = boot();
  await new Promise(r => setTimeout(r, 40));
  let s = await b.send({ cmd: "popup-status" });
  assert.strictEqual(s.vacationRow, true);
  assert.strictEqual(s.vacation.active, false);

  s = await b.send({ cmd: "vacation-start", minutes: 30 });
  assert.ok(s.ok && s.vacation.active && s.started);
  assert.strictEqual(s.vacationRow, false);
  assert.ok(b.store.vacation && b.store.vacation.endsAt > Date.now());
  assert.ok(b.alarms.some(a => a.name === "lumi-vacation-end"));
  assert.strictEqual(b.icons[b.icons.length - 1], "icons/vacation-32.png");

  s = await b.send({ cmd: "vacation-start", minutes: 15 });
  assert.ok(s.extended);
  assert.ok(Math.abs(s.vacation.minutesLeft - 45) < 0.5, String(s.vacation.minutesLeft));

  // 45 min left + 1h = over an hour: the long-vacation page opens, nothing changes yet.
  const before = b.store.vacation.endsAt;
  s = await b.send({ cmd: "vacation-start", minutes: 60 });
  assert.ok(s.longConfirm);
  assert.strictEqual(b.store.longPending.kind, "vacation");
  assert.ok(b.created.some(c => /long\.html/.test(c.url)));
  assert.strictEqual(b.store.vacation.endsAt, before);
  s = await b.send({ cmd: "long-choice", choice: "cap" }, { tab: { id: 77 } });
  assert.ok(s.ok && s.vacation.active);
  assert.ok(Math.abs(s.vacation.minutesLeft - 60) < 0.5, String(s.vacation.minutesLeft));

  // Check-ins are off while on vacation: a long dwell never opens the check-in page.
  b.setTabs([{ id: 5, active: true, url: "https://example.org/a", title: "A", windowId: 1 }]);
  const seed = () => b.exposed.seedDwell(5, {
    site: "example.org", url: "https://example.org/a", page: "https://example.org/a", host: "example.org", title: "A",
    since: Date.now() - 30 * M, lastSeen: Date.now(), askedAt: Date.now() - 20000, askedPage: "https://example.org/a",
    verdictAt: Date.now() - 1000, verdictPage: "https://example.org/a",
    verdict: { decision: "close", confidence: 0.9, category: "games" }, shownAt: 0, answered: "" });
  const shown = () => b.updated.some(u => /checkin\.html/.test(String(u.info && u.info.url)));
  seed();
  await b.exposed.tickCheckIn();
  assert.ok(!shown(), "no check-in on vacation");

  s = await b.send({ cmd: "vacation-end" });
  assert.strictEqual(s.vacation.active, false);
  assert.strictEqual(b.store.vacation, undefined);
  assert.strictEqual(b.icons[b.icons.length - 1], "icons/resting-32.png");
  assert.ok(!b.created.some(c => /vacation-end\.html/.test(c.url)), "Back to Work shows no interrupt");
  // Control: back at work, the same dwell does bring the check-in.
  seed();
  await b.exposed.tickCheckIn();
  assert.ok(shown(), "check-ins are back on after the vacation");
});

test("background: an end while Firefox is open shows welcome-back once; a quit before the end stays quiet", async () => {
  const now = Date.now();
  // Firefox quit before the vacation ended: the next launch shows nothing,
  // even if the end was only a second ago.
  const quit = boot({ store: { vacation: { startedAt: now - 20 * M, endsAt: now - 1000 } } });
  await new Promise(r => setTimeout(r, 40));
  await quit.exposed.settleVacation();
  assert.ok(!quit.created.some(c => /vacation-end\.html/.test(c.url)));
  assert.strictEqual(quit.store.vacation, undefined);

  const longAgo = boot({ store: { vacation: { startedAt: now - 5 * H, endsAt: now - 2 * H } } });
  await new Promise(r => setTimeout(r, 40));
  assert.ok(!longAgo.created.some(c => /vacation-end\.html/.test(c.url)));
  assert.strictEqual(longAgo.store.vacation, undefined);

  // This session saw the vacation running, then it ended.
  const start = now - 1000;
  const live = boot({ store: { vacation: { startedAt: start, endsAt: start + 30 * M } } });
  await new Promise(r => setTimeout(r, 40));
  assert.ok(!live.created.some(c => /vacation-end\.html/.test(c.url)), "still on vacation");
  await live.exposed.settleVacation(start + 31 * M);
  assert.strictEqual(live.created.filter(c => /vacation-end\.html/.test(c.url)).length, 1);
  await live.exposed.settleVacation(start + 40 * M);
  assert.strictEqual(live.created.filter(c => /vacation-end\.html/.test(c.url)).length, 1, "the page opens once");
  assert.strictEqual(live.store.vacation, undefined);

  const y = new Date(now); y.setDate(y.getDate() - 1); y.setHours(23, 0, 0, 0);
  const mid = boot({ store: { vacation: { startedAt: y.getTime(), endsAt: y.getTime() + 12 * H } } });
  await new Promise(r => setTimeout(r, 40));
  await mid.exposed.settleVacation();
  assert.ok(!mid.created.some(c => /vacation-end\.html/.test(c.url)), "midnight reset is silent");
  assert.strictEqual(mid.store.vacation, undefined);
});

test("background: a session cannot start during a vacation; those controls add vacation time", async () => {
  const b = boot();
  await new Promise(r => setTimeout(r, 40));
  let s = await b.send({ cmd: "vacation-start", minutes: 20 });
  assert.ok(s.vacation.active);
  s = await b.send({ cmd: "start", minutes: 10, add: true });
  assert.strictEqual(s.active, false);
  assert.ok(s.vacation.active);
  assert.ok(Math.abs(s.vacation.minutesLeft - 30) < 0.5, String(s.vacation.minutesLeft));
  s = await b.send({ cmd: "help-focus" });
  assert.strictEqual(s.active, false);
  assert.ok(s.vacation.active);
  assert.ok(Math.abs(s.vacation.minutesLeft - 45) < 0.5, String(s.vacation.minutesLeft));
  s = await b.send({ cmd: "help-focus-tab" });
  assert.strictEqual(s.active, false);
  assert.ok(Math.abs(s.vacation.minutesLeft - 60) < 0.5, String(s.vacation.minutesLeft));
  assert.ok(!b.store.watch || !b.store.watch.active, "no focus session");
  // Still capped at 12 hours from now.
  const cap = await b.send({ cmd: "start", minutes: 720 });
  assert.ok(cap.longConfirm, "over an hour still asks");
  assert.ok(!b.store.watch || !b.store.watch.active);
  const kept = await b.send({ cmd: "long-choice", choice: "keep" }, { tab: { id: 77 } });
  assert.strictEqual(kept.active, false);
  assert.ok(kept.vacation.active);
  assert.ok(kept.vacation.minutesLeft <= 12 * 60 + 0.2, String(kept.vacation.minutesLeft));
  assert.ok(kept.vacation.minutesLeft > 11 * 60, String(kept.vacation.minutesLeft));
});

test("background: Close distractions closes listed sites only, keeps Ctrl+Alt+S undo, starts no watch", async () => {
  const b = boot({ tabs: [
    { id: 1, url: "https://www.reddit.com/r/x", title: "r/x" },
    { id: 2, url: "https://en.wikipedia.org/wiki/Spin", title: "Spin" },
    { id: 3, url: "moz-extension://lumi/vacation-end.html", title: "Welcome back" }
  ] });
  await new Promise(r => setTimeout(r, 40));
  const r = await b.send({ cmd: "vacation-close-distractions" });
  assert.deepStrictEqual([r.ok, r.closed], [true, 1]);
  assert.deepStrictEqual(b.removed, [1]);
  assert.ok(!b.store.watch || !b.store.watch.active, "no watch started");
  await b.command("not-a-distraction");
  assert.ok(b.created.some(c => c.url === "https://www.reddit.com/r/x"), "Ctrl+Alt+S reopens the last close");
});

test("background: Close distractions also uses the level check, not only the block list", async () => {
  const b = boot({
    store: {
      prefs: { level: "light", checkInOn: true, checkInMinutes: 1, defaultMinutes: 15, blockingStrictness: "close" },
      settings: { sites: ["reddit.com"], exceptions: [], similar: false, lumiOpinion: [] }
    },
    tabs: [
      { id: 1, url: "https://www.reddit.com/r/x", title: "r/x" },
      { id: 4, url: "https://fan.example/wiki/show", title: "Show | Fandom" },
      { id: 2, url: "https://en.wikipedia.org/wiki/Spin", title: "Spin" },
      { id: 3, url: "moz-extension://lumi/vacation-end.html", title: "Welcome back" }
    ]
  });
  await new Promise(r => setTimeout(r, 40));
  const r = await b.send({ cmd: "vacation-close-distractions" });
  assert.strictEqual(r.ok, true);
  assert.ok(b.removed.includes(1), "listed site");
  assert.ok(b.removed.includes(4), "judged distraction");
  assert.ok(!b.removed.includes(2), "allowlist stays");
  assert.ok(!b.removed.includes(3));
  assert.strictEqual(r.closed, 2);
  assert.ok(!b.store.watch || !b.store.watch.active, "no watch started");
  await b.command("not-a-distraction");
  assert.ok(b.created.some(c => c.url === "https://fan.example/wiki/show"), "undo reopens the last judged close");
});

test("vacation pages and styles are wired in", () => {
  const read = (f) => fs.readFileSync(path.join(EXT, f), "utf8");
  const popup = read("popup.html");
  assert.match(popup, /id="take-vacation"/);
  assert.match(popup, /popup-vacation\.css/);
  assert.match(read("options.html"), /options-vacation\.js/);
  assert.match(read("long.js"), /kind === "vacation"/);
  const end = read("vacation-end.html");
  for (const t of W.VACATION_END_COPY.buttons.concat([W.VACATION_END_COPY.title, W.VACATION_END_COPY.subtext]))
    assert.ok(end.includes(t), t);
  for (const s of [16, 32, 48, 96, 128]) assert.ok(fs.existsSync(path.join(EXT, "icons/vacation-" + s + ".png")), s);
  const pj = read("popup.js");
  assert.match(pj, /Back to Work/);
  assert.match(pj, /Never mind/);
  assert.match(pj, /Enter Vacation Duration/);
});

test("welcome-back opens in the vacation palette and crossfades to the gentle page", () => {
  const css = fs.readFileSync(path.join(EXT, "vacation-end.css"), "utf8");
  const js = fs.readFileSync(path.join(EXT, "vacation-end.js"), "utf8");
  const html = fs.readFileSync(path.join(EXT, "vacation-end.html"), "utf8");
  assert.match(html, /class="vac-scene"/);
  assert.match(css, /\.vac-scene/);
  assert.match(css, /#36216A/);
  assert.match(css, /#261947/);
  assert.match(css, /#1E1438/);
  assert.match(css, /#F3EEFF/);
  assert.match(css, /opacity 3500ms ease-in-out/);
  assert.match(css, /will-change:\s*opacity/);
  assert.ok(!/color 3500ms/.test(css), "crossfade must be opacity-only, not a color transition");
  assert.match(css, /#1E222A/);
  assert.match(css, /#E5E9F0/);
  assert.match(css, /#A3BE8C/);
  assert.match(css, /#6A8CAF/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /animation: fade-in 1600ms ease-in-out 3500ms forwards/);
  assert.ok(!/opacity 700ms/.test(css), "welcome-back color fade must be 5x the old 700ms");
  assert.match(js, /settled/);
  assert.match(js, /prefers-reduced-motion/);
});

test("only the Welcome Back color crossfade is 5x longer; other pages stay at 700ms", () => {
  const longCss = fs.readFileSync(path.join(EXT, "long.css"), "utf8");
  const popupCss = fs.readFileSync(path.join(EXT, "popup-vacation.css"), "utf8");
  const optCss = fs.readFileSync(path.join(EXT, "options-vacation.css"), "utf8");
  const bg = require("./bg-source").backgroundSource();
  assert.match(longCss, /opacity 700ms ease/);
  assert.match(popupCss, /700 ms/);
  assert.match(popupCss, /opacity 700ms ease/);
  assert.match(optCss, /700 ms/);
  assert.match(optCss, /opacity 700ms ease/);
  assert.match(bg, /transition:opacity 280ms ease/);
  const end = fs.readFileSync(path.join(EXT, "vacation-end.css"), "utf8");
  assert.match(end, /opacity 3500ms ease-in-out/);
  assert.match(end, /1600ms ease-in-out 3500ms/);
});

test("background: a running session refuses vacation-start with a gentle message", async () => {
  const b = boot();
  await new Promise(r => setTimeout(r, 40));
  const started = await b.send({ cmd: "start", minutes: 20 });
  assert.ok(started && started.active !== false);
  const s = await b.send({ cmd: "vacation-start", minutes: 30 });
  assert.strictEqual(s.ok, false);
  assert.strictEqual(s.error, W.VACATION_DURING_SESSION);
  assert.ok(!s.vacation || s.vacation.active === false);
  assert.strictEqual(b.store.vacation, undefined);
  assert.strictEqual(s.vacationRow, false);
});

test("Welcome Back OK closes the welcome-back tab", () => {
  const src = fs.readFileSync(path.join(EXT, "vacation-end.js"), "utf8");
  assert.ok(/data-act="ok"|act === "ok"/.test(src) || src.includes('act === "ok"'));
  assert.ok(src.includes('act === "ok"'));
  assert.ok(/tabs\.remove|getCurrent/.test(src));
  assert.ok(src.includes("tabs.remove") || src.includes("getCurrent"));
  const css = fs.readFileSync(path.join(EXT, "vacation-end.css"), "utf8");
  assert.ok(/fade|opacity|transition/i.test(css));
});

test("1.9.2.0: welcome-back text stays put through the crossfade (main and overlay share one centered box)", () => {
  const css = fs.readFileSync(path.join(EXT, "vacation-end.css"), "utf8");
  const html = fs.readFileSync(path.join(EXT, "vacation-end.html"), "utf8");
  // body must fill the viewport the same way the fixed overlay does; a %
  // min-height of an auto-height html collapses and put main at the top.
  const body = css.match(/\nbody\s*\{([^}]*)\}/)[1];
  assert.match(body, /height:\s*100vh/);
  assert.match(body, /align-items:\s*center/);
  assert.match(body, /justify-content:\s*center/);
  assert.match(css, /\.vac-scene\s*\{[^}]*position:\s*fixed;\s*inset:\s*0/);
  assert.match(css, /\.vac-scene\s*\{[^}]*align-items:\s*center[^}]*justify-content:\s*center/);
  assert.match(css, /main, \.vac-inner \{[^}]*max-width: 36rem;[^}]*padding: 3rem 1\.5rem/);
  // Same text and the same button row (hidden, still taking space) in both layers.
  const main = html.match(/<main>([\s\S]*?)<\/main>/)[1];
  const scene = html.match(/<div class="vac-inner">([\s\S]*?)<\/div>\s*<\/div>/)[1];
  const text = (h) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  assert.strictEqual(text(scene), text(main));
  assert.match(css, /\.vac-scene \.actions \{[^}]*visibility: hidden/);
  assert.ok(!/\.vac-scene \.actions \{[^}]*display:\s*none/.test(css), "hidden row must keep its height");
});

test("1.9.2.0: welcome-back checks open search result pages and Close distractions closes off-topic ones", async () => {
  const now = Date.now();
  const start = now - 1000;
  const b = boot({
    store: {
      vacation: { startedAt: start, endsAt: start + 30 * M },
      prefs: { level: "balanced", checkInOn: true, checkInMinutes: 1, defaultMinutes: 15, blockingStrictness: "close" },
      gemmaHist: { caught: {}, topics: {}, queries: [], keywords: ["homestuck"] },
      // A label from during the vacation said leave; welcome-back judges again.
      vacationLabels: { "https://www.google.com/search?q=homestuck+walkthrough": { decision: "leave", source: "model", at: start } }
    },
    tabs: [
      { id: 1, url: "https://duckduckgo.com/?q=homestuck+fan+comic&ia=web", title: "homestuck fan comic at DuckDuckGo" },
      { id: 2, url: "https://www.google.com/search?q=homestuck+walkthrough", title: "homestuck walkthrough - Google Search" },
      { id: 3, url: "https://www.bing.com/search?q=laplace+transform+table", title: "laplace transform table - Search" },
      { id: 4, url: "https://en.wikipedia.org/wiki/Laplace_transform", title: "Laplace transform - Wikipedia" }
    ]
  });
  await new Promise(r => setTimeout(r, 40));
  await b.exposed.settleVacation(start + 31 * M);
  assert.strictEqual(b.created.filter(c => /vacation-end\.html/.test(c.url)).length, 1);
  await new Promise(r => setTimeout(r, 150));   // the automatic pass runs in the background
  const labels = b.store.vacationLabels;
  const lab = (u) => labels[u] || (Array.isArray(labels) ? (labels.find(x => x[0] === u) || [])[1] : null);
  assert.strictEqual(lab("https://duckduckgo.com/?q=homestuck+fan+comic&ia=web").decision, "close");
  assert.strictEqual(lab("https://www.google.com/search?q=homestuck+walkthrough").decision, "close", "stale vacation leave is re-judged");
  assert.match(lab("https://duckduckgo.com/?q=homestuck+fan+comic&ia=web").source, /^welcome-back:/);
  assert.ok(b.removed.length === 0, "nothing closes before the button");
  const r = await b.send({ cmd: "vacation-close-distractions" });
  assert.strictEqual(r.ok, true);
  assert.ok(b.removed.includes(1) && b.removed.includes(2), "off-topic searches close");
  assert.ok(!b.removed.includes(3), "on-topic search stays");
  assert.ok(!b.removed.includes(4));
});

test("1.9.2.0: Close distractions re-checks a search page even without the welcome-back pass", async () => {
  const b = boot({
    store: {
      prefs: { level: "balanced", checkInOn: true, checkInMinutes: 1, defaultMinutes: 15, blockingStrictness: "close" },
      gemmaHist: { caught: {}, topics: {}, queries: [], keywords: ["homestuck"] },
      vacationLabels: { "https://duckduckgo.com/?q=homestuck+comic": { decision: "leave", source: "model", at: Date.now() } }
    },
    tabs: [{ id: 7, url: "https://duckduckgo.com/?q=homestuck+comic", title: "homestuck comic at DuckDuckGo" }]
  });
  await new Promise(r => setTimeout(r, 40));
  const r = await b.send({ cmd: "vacation-close-distractions" });
  assert.deepStrictEqual([r.ok, r.closed, b.removed], [true, 1, [7]]);
});


/* ---------- 2.1.9: vacation logging (Developer Settings, off by default) ---------- */
test("2.1.9 vacationLogEvent: start, extend, and the three end reasons", () => {
  const t0 = new Date(2026, 11, 10, 9, 0, 0).getTime();
  const v1 = { startedAt: t0, endsAt: t0 + 30 * 60000 };
  assert.deepStrictEqual(W.vacationLogEvent(null, v1, t0), { action: "vacation start", durationSec: 1800, reason: "" });
  const v2 = { startedAt: t0, endsAt: t0 + 45 * 60000 };
  assert.deepStrictEqual(W.vacationLogEvent(v1, v2, t0 + 60000), { action: "vacation extend", durationSec: 2700, reason: "" });
  assert.strictEqual(W.vacationLogEvent(v1, v1, t0 + 60000), null);
  assert.deepStrictEqual(W.vacationLogEvent(v1, null, t0 + 31 * 60000), { action: "vacation end", durationSec: 1800, reason: "scheduled" });
  assert.deepStrictEqual(W.vacationLogEvent(v1, null, t0 + 10 * 60000), { action: "vacation end", durationSec: 600, reason: "early" });
  const late = { startedAt: new Date(2026, 11, 10, 23, 30, 0).getTime(), endsAt: new Date(2026, 11, 11, 1, 0, 0).getTime() };
  const ev = W.vacationLogEvent(late, null, new Date(2026, 11, 11, 0, 5, 0).getTime());
  assert.strictEqual(ev.reason, "midnight");
  assert.strictEqual(ev.durationSec, 1800);
  assert.strictEqual(W.vacationLogEvent(null, null, t0), null);
});

test("2.1.9 vacation rows are written only when Developer Settings logging is on", async () => {
  const off = boot();
  await new Promise(r => setTimeout(r, 40));
  await off.send({ cmd: "vacation-start", minutes: 30 });
  await off.send({ cmd: "vacation-end" });
  assert.ok(!off.posted.some(m => m && m.type === "logDecision" && /^vacation (start|extend|end)$/.test(m.args && m.args.action)), "off by default");

  const on = boot({ store: { prefs: { level: "thorough", checkInOn: true, checkInMinutes: 1, defaultMinutes: 15, logVacation: true } } });
  await new Promise(r => setTimeout(r, 40));
  await on.send({ cmd: "vacation-start", minutes: 30 });
  await on.send({ cmd: "vacation-start", minutes: 15 });
  await on.send({ cmd: "vacation-end" });
  const rows = on.posted.filter(m => m && m.type === "logDecision" && /^vacation (start|extend|end)$/.test(m.args && m.args.action)).map(m => m.args);
  assert.deepStrictEqual(rows.map(r => r.action), ["vacation start", "vacation extend", "vacation end"], JSON.stringify(rows));
  assert.strictEqual(rows[0].durationSec, 1800);
  assert.strictEqual(rows[1].durationSec, 2700);
  assert.strictEqual(rows[2].rule, "early");
  assert.ok(rows[2].durationSec >= 0 && rows[2].durationSec < 5);
  for (const r of rows) assert.ok(!("url" in r) && !("title" in r) && !("query" in r), "no page data");
});

test("2.1.9 Developer Settings: collapsed section with the off-by-default checkbox", async () => {
  const html = fs.readFileSync(path.join(EXT, "options.html"), "utf8");
  assert.match(html, /<details class="section" id="sec-dev">/);
  assert.doesNotMatch(html, /<details[^>]*id="sec-dev"[^>]*open/);
  assert.match(html, /<input id="log-vacation-on" type="checkbox">/);
  const b = boot();
  await new Promise(r => setTimeout(r, 40));
  const prefs = await b.send({ cmd: "set-log-vacation", on: true });
  assert.strictEqual(prefs.logVacation, true);
  assert.strictEqual((await b.send({ cmd: "set-log-vacation", on: false })).logVacation, false);
});
