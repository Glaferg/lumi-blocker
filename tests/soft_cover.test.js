"use strict";
/* 2.1.9 Soft-cover mode: "When I open a distracting tab: Close it / Soft-cover it". */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const EXT = path.join(__dirname, "..", "extension");

function bootEnv(opts) {
  opts = opts || {};
  const profile = JSON.parse(fs.readFileSync(path.join(EXT, "profile.json"), "utf8"));
  const now = Date.now();
  const store = Object.assign({
    prefs: Object.assign({ level: "balanced", lumiOpinionOn: true, defaultMinutes: 15 }, opts.prefs || {}),
    settings: { sites: ["reddit.com"], exceptions: [], similar: true, lumiOpinion: [] },
    watch: { active: false, patterns: [], exceptions: [], similar: true, closedCount: 0, recent: [] }
  }, opts.store || {});
  const updated = [], removed = [], created = [], scripts = [], messages = [];
  const known = new Map();
  let exposed = null;
  const browser = {
    runtime: {
      getURL: (p) => "moz-extension://lumi/" + String(p).replace(/^\//, ""),
      getManifest: () => ({ version: "2.1.9" }),
      connectNative: () => ({ postMessage() {}, onMessage: { addListener() {} }, onDisconnect: { addListener() {} } }),
      onMessage: { addListener(fn) { messages.push(fn); } },
      sendMessage: async () => {}
    },
    storage: { local: {
      get: async (key) => {
        if (typeof key === "string") return { [key]: store[key] };
        if (Array.isArray(key)) { const o = {}; for (const k of key) o[k] = store[k]; return o; }
        return Object.assign({}, store);
      },
      set: async (obj) => { Object.assign(store, obj); },
      remove: async (keys) => { for (const k of [].concat(keys)) delete store[k]; }
    } },
    tabs: {
      query: async (q) => { const all = [...known.values()]; return q && q.active ? all.filter(t => t.active) : all; },
      get: async (id) => { const t = known.get(id); if (!t) throw new Error("no tab " + id); return Object.assign({}, t); },
      remove: async (id) => { removed.push(id); known.delete(id); },
      update: async (id, info) => { const t = known.get(id) || { id }; if (info && info.url) t.url = info.url; known.set(id, t); updated.push({ id, info }); return Object.assign({}, t); },
      create: async (info) => { created.push(info || {}); return { id: 91 }; },
      executeScript: async (id, d) => { scripts.push({ id, code: (d && d.code) || "" }); if (opts.allowScript) return [true]; throw new Error("no script"); },
      onCreated: { addListener() {} }, onUpdated: { addListener() {} }, onRemoved: { addListener() {} }
    },
    alarms: { onAlarm: { addListener() {} }, clear: async () => {}, create() {} },
    menus: { create() {}, onClicked: { addListener() {} } },
    windows: { getLastFocused: async () => ({ id: 1 }) },
    commands: { onCommand: { addListener() {} } },
    browserAction: { setIcon() {}, setTitle() {}, setBadgeText() {}, setBadgeBackgroundColor() {}, getTitle: async () => "" },
    sessions: { MAX_SESSION_RESULTS: 25, getRecentlyClosed: async () => [], restore: async () => ({}) },
    permissions: { contains: async () => false }
  };
  const sandbox = {
    console: { log() {}, error() {}, warn() {}, info() {} },
    setTimeout: (fn, ms) => (ms > 500 ? 0 : setTimeout(fn, ms || 0)), clearTimeout,
    fetch: async (url) => { if (String(url).endsWith("profile.json")) return { ok: true, json: async () => profile }; throw new Error("unexpected fetch " + url); },
    URL, TextEncoder, TextDecoder, Promise, Map, Set, Date, JSON, Math, Number, Object, Array, String, Error, RegExp, parseInt, isFinite, queueMicrotask,
    browser, __lumiExpose(api) { exposed = api; }
  };
  vm.createContext(sandbox);
  for (const name of ["watch-logic.js", "similar-logic.js", "calibration-logic.js", "focus-logic.js", "judge-queue.js", "distraction-cache.js", "bg-bus.js", "bg-prefs.js", "bg-blocking.js", "bg-checkins.js", "background.js"]) {
    vm.runInContext(fs.readFileSync(path.join(EXT, name), "utf8"), sandbox, { filename: name });
  }
  return { store, updated, removed, created, scripts, messages, known, get exposed() { return exposed; } };
}
async function settle(boot) {
  for (let i = 0; i < 20 && !boot.exposed; i++) await new Promise(r => setTimeout(r, 10));
  await new Promise(r => setTimeout(r, 40));
}
function send(boot, msg, sender) {
  const listener = boot.messages[boot.messages.length - 1];
  return new Promise((resolve) => listener(msg, sender || {}, resolve));
}
const held = (boot, id) => boot.store["coverHold:" + id];

test("soft-cover: default is Close, so a listed tab is still closed and saved", async () => {
  const boot = bootEnv({ prefs: { cacheDistractions: true } });
  await settle(boot);
  boot.known.set(51, { id: 51, url: "https://www.reddit.com/r/aww", title: "aww", status: "complete" });
  await send(boot, { cmd: "start", minutes: 30 });
  assert.ok(boot.removed.includes(51), "closed");
  assert.strictEqual((boot.store.distractionCache || []).length, 1);
});

test("soft-cover: Soft-cover it keeps a listed start tab open, shows the cover, and does not save it as closed", async () => {
  const boot = bootEnv({ prefs: { cacheDistractions: true, distractingTabAction: "soft" } });
  await settle(boot);
  boot.known.set(51, { id: 51, url: "https://www.reddit.com/r/aww", title: "aww", status: "complete" });
  await send(boot, { cmd: "start", minutes: 30 });
  assert.ok(!boot.removed.includes(51), "tab stays open");
  assert.ok(boot.known.has(51));
  assert.strictEqual((boot.store.distractionCache || []).length, 0, "not cached as closed");
  const cover = boot.updated.find(u => u.id === 51 && /cover=1/.test(String(u.info.url)));
  assert.ok(cover, "cover page shown: " + JSON.stringify(boot.updated));
  assert.ok(held(boot, 51), "cover told to hold the close message");
  assert.ok(!boot.created.some(c => /message\.html\?tab=watch/.test(String(c.url))), "no separate message tab");
});

test("gentle: the existing Gentle interrupt setting keeps its old behaviour (message page in place, no held cover)", async () => {
  const boot = bootEnv({ prefs: { blockingStrictness: "gentle" }, store: { settings: { sites: ["reddit.com"], exceptions: [], similar: true, lumiOpinion: ["tapas.io"] } } });
  await settle(boot);
  const r = await send(boot, { cmd: "get-options" });
  if (r && r.prefs) {
    assert.strictEqual(r.prefs.blockingStrictness, "gentle");
    assert.strictEqual(r.prefs.distractingTabAction, "close");
  }
  boot.known.set(51, { id: 51, url: "https://www.reddit.com/r/aww", title: "aww", status: "complete" });
  await send(boot, { cmd: "start", minutes: 30 });
  assert.ok(boot.removed.includes(51), "listed sites still close under Gentle interrupt");
  assert.strictEqual(held(boot, 51), undefined);
});
test("soft-cover: first close notification offers Not a distraction (soft close); later ones do not (hard close)", async () => {
  const boot = bootEnv({ prefs: { distractingTabAction: "soft" } });
  await settle(boot);
  boot.known.set(51, { id: 51, url: "https://www.reddit.com/r/aww", title: "aww", status: "complete" });
  await send(boot, { cmd: "start", minutes: 30 });
  assert.strictEqual(held(boot, 51).button, true, "first: button");
  assert.strictEqual(boot.store.watch.notified, true);
  const later = { id: 52, url: "https://www.reddit.com/r/pics", title: "pics", status: "complete" };
  boot.known.set(52, later);
  await boot.exposed.sweep();
  assert.ok(!boot.removed.includes(52));
  assert.ok(held(boot, 52), "later tab covered");
  assert.strictEqual(held(boot, 52).button, false, "later: no button");
});

test("close mode: first close opens the message tab with the button, later closes do not (same rule)", async () => {
  const boot = bootEnv({});
  await settle(boot);
  boot.known.set(51, { id: 51, url: "https://www.reddit.com/r/aww", title: "aww", status: "complete" });
  await send(boot, { cmd: "start", minutes: 30 });
  const msgTabs = () => boot.created.filter(c => /message\.html\?tab=watch/.test(String(c.url)));
  assert.strictEqual(msgTabs().length, 1);
  assert.match(String(msgTabs()[0].url), /back=/);
  boot.known.set(52, { id: 52, url: "https://www.reddit.com/r/pics", title: "pics", status: "complete" });
  await boot.exposed.sweep();
  assert.ok(boot.removed.includes(52));
  assert.strictEqual(msgTabs().length, 1, "no second message tab");
});

test("soft-cover: Not a distraction on the message page lifts the held cover", async () => {
  const boot = bootEnv({ prefs: { distractingTabAction: "soft" } });
  await settle(boot);
  boot.known.set(51, { id: 51, url: "https://www.reddit.com/r/aww", title: "aww", status: "complete", active: true });
  await send(boot, { cmd: "start", minutes: 30 });
  assert.ok(held(boot, 51));
  await send(boot, { cmd: "not-distraction", url: "https://www.reddit.com/r/aww", sameTab: true }, { tab: { id: 51 } });
  assert.strictEqual(held(boot, 51), undefined, "hold cleared without a separate liftCover flag");
  assert.strictEqual(boot.known.get(51).url, "https://www.reddit.com/r/aww");
});

test("soft-cover: Ctrl+Alt+S lifts the held cover and keeps the page", async () => {
  const boot = bootEnv({ prefs: { distractingTabAction: "soft" } });
  await settle(boot);
  boot.known.set(51, { id: 51, url: "https://www.reddit.com/r/aww", title: "aww", status: "complete", active: true });
  await send(boot, { cmd: "start", minutes: 30 });
  assert.ok(held(boot, 51));
  await send(boot, { cmd: "not-distraction", url: "https://www.reddit.com/r/aww", liftCover: true }, { tab: { id: 51 } });
  assert.strictEqual(held(boot, 51), undefined, "hold cleared");
  assert.strictEqual(boot.known.get(51).url, "https://www.reddit.com/r/aww", "back on the page");
  const ex = (boot.store.settings && boot.store.settings.exceptions) || [];
  assert.ok(ex.some(e => /reddit/.test(e)), JSON.stringify(ex));
});

test("options: two layers, top-level Close distractions / Hide distractions, Blocking strictness kept", () => {
  const html = fs.readFileSync(path.join(EXT, "options.html"), "utf8");
  assert.match(html, /When I open a distracting tab:/);
  assert.match(html, /name="distracting-tab" value="close" checked> Close distractions/);
  assert.match(html, /name="distracting-tab" value="soft"> Hide distractions/);
  assert.ok(html.indexOf('id="distracting-tab"') < html.indexOf('id="strictness"'), "top-level choice comes first");
  assert.match(html, /<legend>Blocking strictness<\/legend>/);
  assert.match(html, /name="strictness" value="gentle"> Gentle interrupt/);
  assert.ok(!/Soft-cover it|Close it</.test(html));
});

test("soft-cover: held covers lift by themselves when the session ends, leaving the original page", async () => {
  const boot = bootEnv({ prefs: { distractingTabAction: "soft" } });
  await settle(boot);
  boot.known.set(51, { id: 51, url: "https://www.reddit.com/r/aww", title: "aww", status: "complete" });
  await send(boot, { cmd: "start", minutes: 30 });
  assert.ok(held(boot, 51));
  assert.match(boot.known.get(51).url, /cover=1/);
  boot.store.watch = Object.assign({}, boot.store.watch, { endsAt: Date.now() - 1000 });
  const st = await send(boot, { cmd: "popup-status" });
  await new Promise(r => setTimeout(r, 300));
  assert.strictEqual(boot.known.get(51).url, "https://www.reddit.com/r/aww", "original page is back: " + boot.known.get(51).url);
  assert.strictEqual(held(boot, 51), undefined, "hold cleared");
  const ex = (boot.store.settings && boot.store.settings.exceptions) || [];
  assert.ok(!ex.some(e => /reddit/.test(e)), "lifting at session end does not mark not-a-distraction");
});

test("soft-cover: vacation start also lifts held covers", async () => {
  const boot = bootEnv({ prefs: { distractingTabAction: "soft" } });
  await settle(boot);
  boot.known.set(51, { id: 51, url: "https://www.reddit.com/r/aww", title: "aww", status: "complete" });
  await send(boot, { cmd: "start", minutes: 30 });
  assert.ok(held(boot, 51));
  boot.store.watch = Object.assign({}, boot.store.watch, { endsAt: Date.now() - 1000 });
  await send(boot, { cmd: "vacation-start", minutes: 30 });
  await new Promise(r => setTimeout(r, 300));
  assert.strictEqual(boot.known.get(51).url, "https://www.reddit.com/r/aww", boot.known.get(51).url);
  assert.strictEqual(held(boot, 51), undefined);
});
