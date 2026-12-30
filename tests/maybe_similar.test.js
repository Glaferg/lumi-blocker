// Runs the real background script. A non-empty Opinion list used to throw
// inside maybeSimilar, and the catch hid it, so every semantic check stopped.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const EXT = path.join(ROOT, "extension");

test("maybeSimilar runs with a non-empty Opinion list at every level and logs thrown errors", async () => {
  const profile = JSON.parse(fs.readFileSync(path.join(EXT, "profile.json"), "utf8"));
  const now = Date.now();
  const store = {
    prefs: { level: "light", lumiOpinionOn: true, defaultMinutes: 15 },
    settings: { sites: ["reddit.com"], exceptions: [], similar: true, lumiOpinion: ["tapas.io"] },
    watch: {
      active: true, startedAt: now - 1000, endsAt: now + 60 * 60000,
      patterns: ["reddit.com"], exceptions: [], similar: true,
      closedCount: 0, similarClosedCount: 0, recent: [], notified: true
    }
  };
  let getThrow = false;
  const errors = [];
  const updated = [];
  const removed = [];
  const known = new Map();
  let exposed = null;
  const listeners = [];

  function setTimeoutFake(fn, ms) {
    if (ms > 500) return 0;
    return setTimeout(fn, ms || 0);
  }

  const browser = {
    runtime: {
      getURL: (p) => "moz-extension://lumi/" + String(p).replace(/^\//, ""),
      getManifest: () => ({ version: "1.7.0" }),
      connectNative: () => {
        const handlers = [];
        return {
          postMessage(msg) {
            if (!msg || msg.type !== "classify") return;
            for (const fn of handlers) fn({
              type: "classifyResult", rid: msg.rid,
              result: { decision: "close", similar: true, confidence: 0.9, category: "games", source: "model" }
            });
          },
          onMessage: { addListener(fn) { handlers.push(fn); } },
          onDisconnect: { addListener() {} }
        };
      },
      onMessage: { addListener(fn) { listeners.push(fn); } }
    },
    storage: {
      local: {
        get: async (key) => {
          if (getThrow) throw new Error("storage down");
          if (typeof key === "string") return { [key]: store[key] };
          return {};
        },
        set: async (obj) => { Object.assign(store, obj); },
        remove: async () => {}
      }
    },
    tabs: {
      query: async () => [],
      get: async (id) => {
        const t = known.get(id);
        if (!t) throw new Error("no tab " + id);
        return Object.assign({}, t);
      },
      remove: async (id) => { removed.push(id); },
      update: async (id, info) => { updated.push({ id, info }); return { id }; },
      create: async () => ({ id: 90 }),
      executeScript: async () => { throw new Error("no script"); },
      onCreated: { addListener() {} },
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} }
    },
    alarms: { onAlarm: { addListener() {} }, clear: async () => {}, create() {} },
    menus: { create() {}, onClicked: { addListener() {} } },
    commands: { onCommand: { addListener() {} } },
    browserAction: { setIcon() {}, setTitle() {} },
    sessions: { MAX_SESSION_RESULTS: 25, getRecentlyClosed: async () => [], restore: async () => ({}) },
    permissions: { contains: async () => false }
  };

  const sandbox = {
    console: {
      log() {},
      error(...args) { errors.push(args.map(String).join(" ")); },
      warn() {},
      info() {}
    },
    setTimeout: setTimeoutFake,
    clearTimeout,
    fetch: async (url) => {
      if (String(url).endsWith("profile.json")) return { json: async () => profile };
      throw new Error("unexpected fetch " + url);
    },
    URL, TextEncoder, TextDecoder, Promise, Map, Set, Date, JSON, Math, Number,
    Object, Array, String, Error, RegExp, parseInt, isFinite, queueMicrotask,
    browser,
    __lumiExpose(api) { exposed = api; }
  };
  vm.createContext(sandbox);
  for (const name of ["watch-logic.js", "similar-logic.js", "calibration-logic.js", "focus-logic.js", "judge-queue.js", "distraction-cache.js", "bg-bus.js", "bg-prefs.js", "bg-blocking.js", "bg-checkins.js", "background.js"]) {
    vm.runInContext(fs.readFileSync(path.join(EXT, name), "utf8"), sandbox, { filename: name });
  }
  await new Promise(r => setTimeout(r, 40));
  assert.strictEqual(typeof exposed.maybeSimilar, "function");

  for (const level of ["light", "balanced", "thorough"]) {
    store.prefs = Object.assign({}, store.prefs, { level });
    const id = { light: 1, balanced: 2, thorough: 3 }[level];
    const tab = {
      id, status: "complete",
      url: "https://tapas.io/series/x",
      title: "Romance comic episode reader"
    };
    known.set(id, tab);
    const before = updated.length;
    const errBefore = errors.length;
    await exposed.maybeSimilar(tab);
    assert.strictEqual(errors.length, errBefore, level + " " + errors.slice(errBefore).join("\n"));
    assert.ok(removed.indexOf(id) >= 0, level + " did not close the opinion page");
    assert.ok(!updated.slice(before).some(u => /message\.html/.test(String(u.info && u.info.url)) && !/cover=1/.test(String(u.info.url))), level);
  }
  assert.strictEqual(removed.length, 3);
  store.prefs = Object.assign({}, store.prefs, { level: "balanced", blockingStrictness: "gentle" });
  const gentleTab = { id: 8, status: "complete", url: "https://tapas.io/series/x", title: "Romance comic episode reader" };
  known.set(8, gentleTab);
  const beforeGentle = updated.length;
  await exposed.maybeSimilar(gentleTab);
  assert.ok(updated.length > beforeGentle);
  assert.match(String(updated[updated.length - 1].info.url), /message\.html/);

  getThrow = true;
  const tab = { id: 4, status: "complete", url: "https://tapas.io/series/x", title: "Romance comic episode reader" };
  known.set(4, tab);
  await assert.doesNotReject(exposed.maybeSimilar(tab));
  assert.ok(errors.some(line => line.includes("maybeSimilar")), errors);
});

function bootThorough(reply, opts) {
  opts = opts || {};
  const profile = JSON.parse(fs.readFileSync(path.join(EXT, "profile.json"), "utf8"));
  const now = Date.now();
  const store = {
    prefs: { level: "thorough", lumiOpinionOn: true, defaultMinutes: 15 },
    settings: { sites: ["reddit.com"], exceptions: opts.settingsExceptions || [], similar: true, lumiOpinion: [] },
    watch: {
      active: true, startedAt: now - 1000, endsAt: now + 60 * 60000,
      patterns: ["reddit.com"], exceptions: opts.watchExceptions || [], similar: true,
      closedCount: 0, similarClosedCount: 0, recent: [], notified: true
    }
  };
  const updated = [];
  const removed = [];
  const known = new Map();
  const classifies = [];
  const confirms = [];
  const messages = [];
  const created = [];
  let exposed = null;
  let onUpdated = null;
  let hostListener = null;
  const fetches = [];
  const outbound = [];
  const commandListeners = [];
  const badges = [];
  const scripts = [];
  Object.assign(store, opts.store || {});
  const logs = [];
  const api = { store, updated, removed, known, classifies, confirms, created, messages, fetches, outbound, commandListeners, badges, scripts, logs, exposed: null, onUpdated: null, reply() {} };
  const browser = {
    runtime: {
      getURL: (p) => "moz-extension://lumi/" + String(p).replace(/^\//, ""),
      getManifest: () => ({ version: "1.7.0" }),
      connectNative: () => ({
        postMessage(msg) {
          if (msg && msg.type === "profile" && hostListener) {
            hostListener({ type: "profileResult", rid: msg.rid, result: { ok: true } });
            return;
          }
          if (msg && msg.type === "logDecision") { logs.push(msg.args); return; }
          if (!msg || msg.type !== "classify") return;
          classifies.push(msg);
          if (hostListener) reply(msg, hostListener, classifies);
        },
        onMessage: { addListener(fn) { hostListener = fn; api.reply = (rid, result) => fn({ type: "classifyResult", rid, result }); } },
        onDisconnect: { addListener() {} }
      }),
      onMessage: { addListener(fn) { messages.push(fn); } },
      sendMessage(msg) { outbound.push(msg); return Promise.resolve(); }
    },
    storage: {
      local: {
        get: async (key) => (typeof key === "string" ? { [key]: store[key] } : {}),
        set: async (obj) => { Object.assign(store, obj); },
        remove: async () => {}
      }
    },
    tabs: {
      query: async (q) => {
        const all = [...known.values()];
        if (q && q.active) return all.filter(t => t.active);
        return all;
      },
      get: async (id) => {
        const t = known.get(id);
        if (!t) throw new Error("no tab " + id);
        return Object.assign({}, t);
      },
      remove: async (id) => { removed.push(id); known.delete(id); },
      update: async (id, info) => {
        const t = known.get(id) || { id };
        const next = info && info.url;
        const hold = opts.delayCover && next && String(next).includes("cover=1");
        if (next && !hold) t.url = next;
        known.set(id, t);
        updated.push({ id, info });
        return Object.assign({}, t);
      },
      create: async (info) => { created.push(info || {}); return { id: 91 }; },
      executeScript: async (id, details) => {
        scripts.push((details && (details.file || details.code)) || "");
        if (opts.allowScript) return [true];
        throw new Error("no script");
      },
      onCreated: { addListener() {} },
      onUpdated: { addListener(fn) { onUpdated = fn; } },
      onRemoved: { addListener() {} }
    },
    alarms: { onAlarm: { addListener() {} }, clear: async () => {}, create() {} },
    menus: { create() {}, onClicked: { addListener() {} } },
    windows: { getLastFocused: async () => ({ id: 1 }) },
    commands: { onCommand: { addListener(fn) { commandListeners.push(fn); } } },
    browserAction: {
      setIcon() {},
      setTitle(info) { badges.push(info || {}); },
      setBadgeText(info) { badges.push(info || {}); },
      setBadgeBackgroundColor() {},
      getTitle: async () => ""
    },
    sessions: { MAX_SESSION_RESULTS: 25, getRecentlyClosed: async () => [], restore: async () => ({}) },
    permissions: { contains: async () => false }
  };
  const sandbox = {
    console: { log() {}, error() {}, warn() {}, info() {} },
    setTimeout: (fn, ms) => (ms > 500 ? 0 : setTimeout(fn, ms || 0)),
    clearTimeout,
    fetch: async (url, init) => {
      const u = String(url);
      fetches.push(u);
      if (u.endsWith("profile.json")) return { ok: true, json: async () => profile };
      if (u.indexOf("/api/tags") >= 0) return { ok: true, json: async () => ({ models: [{ name: "gemma3:4b" }] }) };
      if (u.indexOf("/api/show") >= 0) return { ok: true, status: 200, json: async () => ({}) };
      if (u.indexOf("/api/chat") >= 0) {
        const body = JSON.parse((init && init.body) || "{}");
        if (body.format && body.format.properties && body.format.properties.kind) {
          confirms.push(((body.messages || []).filter(m => m.role === "user").pop() || {}).content || "");
          const kind = opts.confirmKind;
          const content = kind ? JSON.stringify({ kind }) : "{}";
          return { ok: true, status: 200, json: async () => ({ message: { content } }) };
        }
        const user = ((body.messages || []).filter(m => m.role === "user").pop() || {}).content || "";
        const fake = { type: "classify", rid: classifies.length + 1, args: { url: user, title: user, text: user.indexOf("Most frequent words") >= 0 ? "words" : "" } };
        classifies.push(fake);
        let result = null;
        reply(fake, (msg) => { if (msg && msg.result) result = msg.result; }, classifies);
        const pack = (res) => ({ ok: true, json: async () => ({ message: { content: JSON.stringify({ category: res.category || "other or unsure", confidence: res.confidence != null ? res.confidence : 0.2 }) } }) });
        if (result) {
          if (result.source === "error") throw new Error(result.reason || "ollama");
          return pack(result);
        }
        return new Promise((resolve) => {
          const prev = api.reply;
          api.reply = (rid, res) => {
            if (rid !== fake.rid) { if (typeof prev === "function") prev(rid, res); return; }
            if (res && res.source === "error") resolve(Promise.reject(new Error(res.reason || "ollama")));
            else resolve(pack(res || {}));
          };
        });
      }
      throw new Error("unexpected fetch " + url);
    },
    URL, TextEncoder, TextDecoder, Promise, Map, Set, Date, JSON, Math, Number,
    Object, Array, String, Error, RegExp, parseInt, isFinite, queueMicrotask,
    browser,
    __lumiExpose(api) { exposed = api; }
  };
  vm.createContext(sandbox);
  for (const name of ["watch-logic.js", "similar-logic.js", "calibration-logic.js", "focus-logic.js", "judge-queue.js", "distraction-cache.js", "bg-bus.js", "bg-prefs.js", "bg-blocking.js", "bg-checkins.js", "background.js"]) {
    vm.runInContext(fs.readFileSync(path.join(EXT, name), "utf8"), sandbox, { filename: name });
  }
  api.exposed = exposed;
  api.onUpdated = onUpdated;
  return api;
}

async function settleBoot(boot) {
  for (let i = 0; i < 20 && !boot.exposed; i++) await new Promise(r => setTimeout(r, 10));
  await new Promise(r => setTimeout(r, 40));
  assert.strictEqual(typeof boot.exposed.maybeSimilar, "function");
}

test("an off-task DDG images query still closes if the URL encoding shifts mid-check", async () => {
  const start = "http://duckduckgo.com:18961/search?q=steven+universe+fanart&ia=images";
  const shifted = "http://duckduckgo.com:18961/search?q=steven%20universe%20fanart&ia=images";
  const boot = bootThorough((msg, listener) => {
    const tab = boot.known.get(31);
    if (tab) tab.url = shifted;
    listener({
      type: "classifyResult", rid: msg.rid,
      result: { decision: "close", similar: true, confidence: 0.95, category: "fandom wiki or tv tropes", source: "model" }
    });
  });
  await settleBoot(boot);
  const tab = { id: 31, status: "complete", url: start, title: "Search" };
  boot.known.set(31, Object.assign({}, tab));
  await boot.exposed.maybeSimilar(tab);
  assert.ok(boot.removed.indexOf(31) >= 0, "DDG images query should close, got removed=" + JSON.stringify(boot.removed));
  assert.ok(boot.classifies.length >= 1, "expected a thorough check");
  const user = String((boot.classifies[0].args && (boot.classifies[0].args.title || boot.classifies[0].args.url || boot.classifies[0].args.text)) || "");
  // fetch mock stashes the prompt in args.url; the query must be what was classified.
  assert.ok(/steven universe fanart/i.test(user), user.slice(0, 200));
});

test("an off-task DDG images query still closes if the URL flickers mid-check and returns to the same string", async () => {
  const start = "http://duckduckgo.com:18961/search?q=steven+universe+fanart&ia=images";
  const shifted = "http://duckduckgo.com:18961/search?q=steven%20universe%20fanart&ia=images";
  const boot = bootThorough((msg, listener) => {
    const tab = boot.known.get(31);
    if (tab && boot.onUpdated) {
      tab.url = shifted;
      boot.onUpdated(31, { url: shifted }, Object.assign({}, tab));
      tab.url = start;
      boot.onUpdated(31, { url: start }, Object.assign({}, tab));
    }
    listener({
      type: "classifyResult", rid: msg.rid,
      result: { decision: "close", similar: true, confidence: 0.95, category: "fandom wiki or tv tropes", source: "model" }
    });
  });
  await settleBoot(boot);
  const tab = { id: 31, status: "complete", url: start, title: "Search" };
  boot.known.set(31, Object.assign({}, tab));
  await boot.exposed.maybeSimilar(tab);
  assert.ok(boot.removed.indexOf(31) >= 0, "DDG images query should close after a same-query URL flicker, got removed=" + JSON.stringify(boot.removed));
  assert.ok(boot.classifies.length >= 1, "expected a thorough check");
});

test("an off-task DDG images query closes when the injected cover succeeds and the URL does not change", async () => {
  const start = "http://duckduckgo.com:18961/search?q=steven+universe+fanart&ia=images";
  const boot = bootThorough((msg, listener) => {
    listener({
      type: "classifyResult", rid: msg.rid,
      result: { decision: "close", similar: true, confidence: 0.95, category: "fandom wiki or tv tropes", source: "model" }
    });
  }, { allowScript: true });
  await settleBoot(boot);
  const tab = { id: 31, status: "complete", url: start, title: "Search" };
  boot.known.set(31, Object.assign({}, tab));
  await boot.exposed.maybeSimilar(tab);
  assert.ok(boot.removed.indexOf(31) >= 0, "DDG images query should close with inject cover, got removed=" + JSON.stringify(boot.removed) + " updated=" + JSON.stringify(boot.updated));
  assert.ok(boot.classifies.length >= 1, "expected a thorough check");
  assert.ok(boot.scripts.length >= 1, "expected an injected cover");
});


test("an off-task DDG images query closes when Firefox is still showing the address as the title", async () => {
  const start = "http://duckduckgo.com:18961/search?q=steven+universe+fanart&ia=images";
  const addressTitle = "duckduckgo.com:18961/search?q=steven+universe+fanart&ia=images";
  const boot = bootThorough((msg, listener) => {
    listener({
      type: "classifyResult", rid: msg.rid,
      result: { decision: "close", similar: true, confidence: 0.95, category: "fandom wiki or tv tropes", source: "model" }
    });
  }, { allowScript: true });
  await settleBoot(boot);
  const tab = { id: 31, status: "complete", url: start, title: addressTitle };
  boot.known.set(31, Object.assign({}, tab));
  await boot.exposed.maybeSimilar(tab);
  assert.ok(boot.removed.indexOf(31) >= 0, "DDG images query should close when the tab title is still the address, got removed=" + JSON.stringify(boot.removed));
  assert.ok(boot.classifies.length >= 1, "expected a thorough check");
  const user = String((boot.classifies[0].args && (boot.classifies[0].args.title || boot.classifies[0].args.url || boot.classifies[0].args.text)) || "");
  assert.ok(/steven universe fanart/i.test(user), user.slice(0, 240));
});


test("an off-task DDG images query still closes if Cold Turkey retitles the tab mid-check", async () => {
  const start = "http://duckduckgo.com:18961/search?q=steven+universe+fanart&ia=images";
  const addressTitle = "duckduckgo.com:18961/search?q=steven+universe+fanart&ia=images";
  const boot = bootThorough((msg, listener) => {
    const tab = boot.known.get(31);
    if (tab) tab.title = "Blocked by Cold Turkey";
    listener({
      type: "classifyResult", rid: msg.rid,
      result: { decision: "close", similar: true, confidence: 0.95, category: "fandom wiki or tv tropes", source: "model" }
    });
  }, { allowScript: true });
  await settleBoot(boot);
  const tab = { id: 31, status: "complete", url: start, title: addressTitle };
  boot.known.set(31, Object.assign({}, tab));
  await boot.exposed.maybeSimilar(tab);
  assert.ok(boot.removed.indexOf(31) >= 0, "DDG images query should close even if the title becomes a Cold Turkey interstitial, got removed=" + JSON.stringify(boot.removed));
});

test("a host error restores the original page once and does not cover it again", async () => {
  const boot = bootThorough((msg, listener) => {
    listener({
      type: "classifyResult", rid: msg.rid,
      result: { decision: "leave", source: "error", reason: "ollama unavailable" }
    });
  });
  await settleBoot(boot);
  const url = "https://example.org/page";
  const tab = { id: 8, status: "complete", url, title: "Plain Page" };
  boot.known.set(8, Object.assign({}, tab));
  await boot.exposed.maybeSimilar(tab);
  const covers = () => boot.updated.filter(u => String(u.info && u.info.url || "").includes("cover=1"));
  const backs = () => boot.updated.filter(u => u.info && u.info.url === url);
  assert.strictEqual(covers().length, 1, JSON.stringify(boot.updated));
  assert.strictEqual(backs().length, 1, JSON.stringify(boot.updated));
  assert.strictEqual(boot.classifies.length, 1);
  assert.deepStrictEqual(boot.removed, []);
  const live = boot.known.get(8);
  boot.onUpdated(8, { url, status: "complete" }, live);
  boot.onUpdated(8, { status: "complete" }, live);
  await new Promise(r => setTimeout(r, 40));
  assert.strictEqual(covers().length, 1, JSON.stringify(boot.updated));
  assert.strictEqual(boot.classifies.length, 1);
  assert.deepStrictEqual(boot.removed, []);
});

test("a host error before the cover navigation commits still restores the page", async () => {
  const boot = bootThorough((msg, listener) => {
    listener({
      type: "classifyResult", rid: msg.rid,
      result: { decision: "leave", source: "error", reason: "ollama unavailable" }
    });
  }, { delayCover: true });
  await settleBoot(boot);
  const url = "https://example.org/manga";
  const tab = { id: 9, status: "complete", url, title: "Plain Page" };
  boot.known.set(9, Object.assign({}, tab));
  await boot.exposed.maybeSimilar(tab);
  const covers = () => boot.updated.filter(u => String(u.info && u.info.url || "").includes("cover=1"));
  const backs = () => boot.updated.filter(u => u.info && u.info.url === url);
  assert.strictEqual(covers().length, 1, JSON.stringify(boot.updated));
  assert.strictEqual(backs().length, 0, JSON.stringify(boot.updated));
  assert.strictEqual(boot.known.get(9).url, url);
  const coverUrl = covers()[0].info.url;
  const live = boot.known.get(9);
  live.url = coverUrl;
  boot.onUpdated(9, { url: coverUrl, status: "complete" }, live);
  await new Promise(r => setTimeout(r, 30));
  assert.strictEqual(backs().length, 1, JSON.stringify(boot.updated));
  assert.strictEqual(boot.known.get(9).url, url);
  assert.ok(!String(boot.known.get(9).url).includes("cover=1"));
  boot.onUpdated(9, { url, status: "complete" }, boot.known.get(9));
  boot.onUpdated(9, { status: "complete" }, boot.known.get(9));
  await new Promise(r => setTimeout(r, 40));
  assert.strictEqual(covers().length, 1, JSON.stringify(boot.updated));
  assert.strictEqual(boot.classifies.length, 1);
  assert.deepStrictEqual(boot.removed, []);
});

test("a cover that commits without a url event is still sent back", async () => {
  const boot = bootThorough((msg, listener) => {
    listener({
      type: "classifyResult", rid: msg.rid,
      result: { decision: "leave", source: "error", reason: "ollama unavailable" }
    });
  }, { delayCover: true });
  await settleBoot(boot);
  const url = "https://example.org/home";
  const tab = { id: 10, status: "complete", url, title: "Home" };
  boot.known.set(10, Object.assign({}, tab));
  await boot.exposed.maybeSimilar(tab);
  const covers = () => boot.updated.filter(u => String(u.info && u.info.url || "").includes("cover=1"));
  const backs = () => boot.updated.filter(u => u.info && u.info.url === url);
  assert.strictEqual(covers().length, 1);
  assert.strictEqual(backs().length, 0);
  const coverUrl = covers()[0].info.url;
  const live = boot.known.get(10);
  live.url = coverUrl;
  boot.onUpdated(10, { status: "complete" }, live);
  await new Promise(r => setTimeout(r, 40));
  assert.strictEqual(backs().length, 1, JSON.stringify(boot.updated));
  assert.strictEqual(boot.known.get(10).url, url);
});

test("a cover that appears after the check, with no navigation event, is still sent back", async () => {
  const boot = bootThorough((msg, listener) => {
    listener({
      type: "classifyResult", rid: msg.rid,
      result: { decision: "leave", source: "error", reason: "ollama unavailable" }
    });
  }, { delayCover: true });
  await settleBoot(boot);
  const url = "https://example.org/feed";
  const tab = { id: 15, status: "complete", url, title: "Home" };
  boot.known.set(15, Object.assign({}, tab));
  await boot.exposed.maybeSimilar(tab);
  const covers = () => boot.updated.filter(u => String(u.info && u.info.url || "").includes("cover=1"));
  const backs = () => boot.updated.filter(u => u.info && u.info.url === url);
  assert.strictEqual(backs().length, 0);
  const coverUrl = covers()[0].info.url;
  setTimeout(() => { boot.known.get(15).url = coverUrl; }, 80);
  await new Promise(r => setTimeout(r, 400));
  assert.strictEqual(backs().length, 1, JSON.stringify(boot.updated));
  assert.strictEqual(boot.known.get(15).url, url);
  assert.ok(!String(boot.known.get(15).url).includes("cover=1"));
});

test("a verdict is not reused for a different page on the same mixed-use site", async () => {
  const boot = bootThorough((msg, listener) => {
    listener({
      type: "classifyResult", rid: msg.rid,
      result: { decision: "leave", similar: false, confidence: 0.2, category: "other or unsure", source: "ollama" }
    });
  });
  await settleBoot(boot);
  async function visit(id, url, title) {
    const tab = { id, status: "complete", url, title };
    boot.known.set(id, Object.assign({}, tab));
    await boot.exposed.maybeSimilar(tab);
  }
  await visit(11, "https://www.youtube.com/watch?v=1", "Plain Page");
  assert.strictEqual(boot.classifies.length, 1);
  await visit(11, "https://www.youtube.com/watch?v=1", "Plain Page");
  assert.strictEqual(boot.classifies.length, 1);
  await visit(12, "https://www.youtube.com/watch?v=2", "Second video");
  assert.strictEqual(boot.classifies.length, 2);
  await visit(13, "https://www.google.com/search?q=calculus", "calculus - Google Search");
  assert.strictEqual(boot.classifies.length, 3);
  await visit(14, "https://www.google.com/search?q=funny+memes", "funny memes - Google Search");
  assert.strictEqual(boot.classifies.length, 4, boot.classifies.map(m => m.args.url).join(" "));
  assert.ok(boot.classifies.some(m => String(m.args.url).includes("funny+memes") || String(m.args.url).includes("funny")));
});

test("a stale close does not close the page the tab navigated to", async () => {
  const boot = bootThorough((msg, listener) => {
    if (String(msg.args && msg.args.url || "").includes("anime.test")) {
      listener({
        type: "classifyResult", rid: msg.rid,
        result: { decision: "leave", similar: false, confidence: 0.2, category: "other or unsure", source: "ollama" }
      });
    }
  });
  await settleBoot(boot);
  const tab = { id: 21, status: "complete", url: "http://manga.test/page", title: "Plain Page" };
  boot.known.set(21, Object.assign({}, tab));
  const done = boot.exposed.maybeSimilar(tab);
  for (let i = 0; i < 50 && boot.classifies.length === 0; i++) await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(boot.classifies.length, 1);
  assert.match(boot.classifies[0].args.url, /manga\.test/);
  const anime = { id: 21, status: "complete", url: "http://anime.test/page", title: "Plain Page" };
  boot.known.set(21, anime);
  boot.onUpdated(21, { url: anime.url, status: "complete" }, anime);
  boot.reply(boot.classifies[0].rid, {
    decision: "close", similar: true, confidence: 0.95, category: "webcomic or manga", source: "ollama"
  });
  await done;
  for (let i = 0; i < 50 && !boot.classifies.some(m => String(m.args.url).includes("anime.test")); i++)
    await new Promise(r => setTimeout(r, 10));
  assert.deepStrictEqual(boot.removed, []);
  assert.ok(boot.classifies.some(m => String(m.args.url).includes("anime.test")), boot.classifies.map(m => m.args.url));
  assert.ok(!(boot.store.watch.sessionBlocked || []).some(k => String(k).includes("anime.test")), boot.store.watch.sessionBlocked);
  assert.ok(!(boot.store.watch.sessionBlocked || []).some(k => String(k).includes("manga.test")), boot.store.watch.sessionBlocked);
});

test("a tab already open when the watch starts is judged with no cover", async () => {
  const boot = bootThorough((msg, listener) => {
    listener({
      type: "classifyResult", rid: msg.rid,
      result: { decision: "leave", similar: false, confidence: 0.4, category: "other or unsure", source: "ollama" }
    });
  });
  await settleBoot(boot);
  const url = "https://example.org/already";
  const tab = { id: 31, status: "complete", url, title: "Plain Page" };
  boot.known.set(31, Object.assign({}, tab));
  await boot.exposed.maybeSimilar(tab, { cover: false });
  const covers = boot.updated.filter(u => String(u.info && u.info.url || "").includes("cover=1"));
  assert.strictEqual(covers.length, 0, JSON.stringify(boot.updated));
  assert.strictEqual(boot.known.get(31).url, url);
});

test("a cover left up with no verdict is restored by the watchdog", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  const url = "https://example.org/stuck";
  const tab = { id: 32, status: "complete", url, title: "Plain Page" };
  boot.known.set(32, Object.assign({}, tab));
  const pending = boot.exposed.maybeSimilar(tab);
  let cover = null;
  for (let i = 0; i < 40 && !cover; i++) {
    cover = boot.updated.find(u => String(u.info && u.info.url || "").includes("cover=1"));
    if (!cover) await new Promise(r => setTimeout(r, 15));
  }
  assert.ok(cover, JSON.stringify(boot.updated));
  boot.known.get(32).url = cover.info.url;
  await boot.exposed.fireCoverWatchdog(32);
  assert.strictEqual(boot.known.get(32).url, url);
  void pending;
});

function send(boot, msg, sender) {
  const listener = boot.messages[boot.messages.length - 1];
  assert.strictEqual(typeof listener, "function");
  return new Promise((resolve) => listener(msg, sender || {}, resolve));
}

test("a session or extension of 1h or more uses the long-block screen", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  const endsBefore = boot.store.watch.endsAt;
  const asked = await send(boot, { cmd: "start", minutes: 150 });
  assert.strictEqual(asked.longConfirm && asked.longConfirm.label, "3h30m", JSON.stringify(asked));
  assert.ok(boot.created.some(c => String(c.url).includes("long.html")), JSON.stringify(boot.created));
  const dropped = await send(boot, { cmd: "long-choice", choice: "drop" }, { tab: { id: 91 } });
  assert.strictEqual(dropped.dropped, true);
  assert.strictEqual(boot.store.watch.endsAt, endsBefore);
  const askedKeep = await send(boot, { cmd: "start", durationMs: 2 * 60 * 60000 });
  assert.strictEqual(askedKeep.longConfirm.label, "3h");
  const kept = await send(boot, { cmd: "long-choice", choice: "keep" }, { tab: { id: 91 } });
  assert.ok(!kept.longConfirm && !kept.dropped, JSON.stringify(kept));
  assert.ok(kept.endsAtMs - Date.now() > 90 * 60000, kept.endsAtMs);
  boot.store.prefs.defaultMinutes = 90;
  const extend = await send(boot, { cmd: "help-focus" });
  assert.strictEqual(extend.longConfirm && extend.longConfirm.label, "3h30m", JSON.stringify(extend));
  const beforeCap = boot.store.watch.endsAt;
  const capped = await send(boot, { cmd: "long-choice", choice: "cap" }, { tab: { id: 91 } });
  assert.ok(!capped.error, JSON.stringify(capped));
  assert.strictEqual(boot.store.watch.endsAt, beforeCap);
});

test("Balanced with no watch does not call Gemma", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  boot.store.prefs = Object.assign({}, boot.store.prefs, { level: "balanced" });
  boot.store.watch = { active: false, endsAt: 0, patterns: [], exceptions: [], similar: true, recent: [] };
  boot.fetches.length = 0;
  for (let i = 0; i < 5; i++) await send(boot, { cmd: "popup-status" });
  const hits = boot.fetches.filter(u => /\/api\/(chat|show|ps)/.test(u));
  assert.deepStrictEqual(hits, [], boot.fetches.join("\n"));
});

test("Thorough readiness is one /api/show and it is cached", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  boot.store.prefs = Object.assign({}, boot.store.prefs, { level: "thorough" });
  boot.store.watch = { active: false, endsAt: 0, patterns: [], exceptions: [], similar: true, recent: [] };
  boot.fetches.length = 0;
  await send(boot, { cmd: "popup-status" });
  await send(boot, { cmd: "popup-status" });
  assert.deepStrictEqual(boot.fetches.filter(u => u.includes("/api/chat")), []);
  assert.strictEqual(boot.fetches.filter(u => u.includes("/api/show")).length, 1, boot.fetches.join("\n"));
});

test("a watch started outside the popup is pushed to it", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  boot.store.watch = { active: false, endsAt: 0, patterns: ["reddit.com"], exceptions: [], similar: true, recent: [] };
  boot.store.settings = { sites: ["reddit.com"], exceptions: [], similar: true, seeded17: true };
  const asked = await send(boot, { cmd: "start", minutes: 20 });
  assert.ok(asked.longConfirm, JSON.stringify(asked));
  boot.outbound.length = 0;
  const kept = await send(boot, { cmd: "long-choice", choice: "keep" });
  assert.strictEqual(kept.active, true, JSON.stringify(kept));
  assert.ok(boot.outbound.some(m => m && m.cmd === "watch-status" && m.status && (m.status.phase === "watching" || m.status.active)),
    JSON.stringify(boot.outbound));
});

test("a root exception does not stop the next session", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  boot.store.watch = { active: false, endsAt: 0, patterns: [], exceptions: [], similar: true, recent: [] };
  boot.store.settings = {
    sites: ["reddit.com"], exceptions: ["duckduckgo.com/", "ptable.com/"], similar: true, seeded17: true
  };
  const noted = await send(boot, { cmd: "not-distraction", url: "https://duckduckgo.com/?q=cats" });
  assert.strictEqual(noted.exception, "duckduckgo.com?q=cats", JSON.stringify(noted));
  assert.ok(boot.store.settings.exceptions.includes("duckduckgo.com?q=cats"), JSON.stringify(boot.store.settings.exceptions));
  assert.ok(!boot.store.settings.exceptions.includes("duckduckgo.com"), "a bare search host is dropped so it cannot allow every query");
  const root = await send(boot, { cmd: "not-distraction", url: "http://home.test/" });
  assert.strictEqual(root.ok, false, JSON.stringify(root));
  assert.ok(!boot.store.settings.exceptions.includes("home.test"), JSON.stringify(boot.store.settings.exceptions));
  const started = await send(boot, { cmd: "start", minutes: 20 });
  assert.strictEqual(started.active, true, JSON.stringify(started));
  assert.ok(!started.error, JSON.stringify(started));
  assert.ok(!boot.store.settings.exceptions.some(x => /\/$/.test(x)), JSON.stringify(boot.store.settings.exceptions));
});

test("a bad stored exception is mentioned once", async () => {
  const boot = bootThorough(() => {}, { watchExceptions: ["bad host", "keep.test"] });
  await settleBoot(boot);
  assert.ok(boot.store.watch.exceptions.includes("keep.test"), JSON.stringify(boot.store.watch.exceptions));
  assert.ok(!boot.store.watch.exceptions.includes("bad host"));
  const status = await send(boot, { cmd: "popup-status" });
  assert.strictEqual(status.hint, "Left out an exception that wasn't a site.");
  const again = await send(boot, { cmd: "popup-status" });
  assert.ok(!again.hint);
});

test("a stored host slash is kept and does not warn", async () => {
  const boot = bootThorough(() => {}, { watchExceptions: ["keep.test/"] });
  await settleBoot(boot);
  assert.strictEqual([].concat(boot.store.watch.exceptions).join(","), "keep.test");
  const status = await send(boot, { cmd: "popup-status" });
  assert.ok(!status.hint, JSON.stringify(status.hint));
});

test("help-me-focus shortcut marks during a session and starts one when resting", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  boot.store.prefs.level = "light";
  const ends = boot.store.watch.endsAt;
  boot.known.set(7, { id: 7, active: true, url: "https://shows.test/ep", title: "Episode" });
  assert.strictEqual(boot.commandListeners.length, 1);
  await boot.commandListeners[0]("help-me-focus");
  assert.strictEqual(boot.store.watch.endsAt, ends);
  assert.ok(boot.badges.some(b => b.title === "OK, blocking!" || b.title === "Noted. This page counts as distracting."),
    JSON.stringify(boot.badges));
  boot.store.watch = { active: false, endsAt: 0, patterns: ["reddit.com"], exceptions: [], similar: true, recent: [] };
  boot.badges.length = 0;
  await boot.commandListeners[0]("help-me-focus");
  assert.strictEqual(boot.store.watch.active, true, JSON.stringify(boot.store.watch));
  assert.ok(boot.badges.some(b => b.title === "OK, blocking!" || b.text === "ok"), JSON.stringify(boot.badges));
});

test("1.9.2.0: No goes back to the page without judgement, marks the site, and leaves the strike count", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  boot.store.prefs = Object.assign({}, boot.store.prefs, { level: "light" });
  boot.store.watch = Object.assign({}, boot.store.watch, { active: false, endsAt: 0 });
  boot.store.checkinStrikes = { count: 1, session: 0 };
  boot.known.set(5, { id: 5, url: "moz-extension://lumi/checkin.html?tab=5", title: "Check-in" });
  boot.store["checkin:5"] = { url: "https://tv.test/ep", title: "Episode" };
  const r = await send(boot, { cmd: "checkin-answer", answer: "no" }, { tab: { id: 5 } });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const back = boot.updated.filter(u => u.id === 5).pop();
  assert.strictEqual(back && back.info && back.info.url, "https://tv.test/ep");
  assert.ok(boot.store.settings.sites.includes("tv.test"), JSON.stringify(boot.store.settings.sites));
  assert.ok(!(boot.store.watch.sessionBlocked || []).some(k => String(k).includes("tv.test")));
  assert.strictEqual(boot.store.checkinStrikes.count, 2, "No adds a strike");
});

test("check-ins always show Yes/No; two Nos make two strikes, the third No starts a session with the quiet interrupt", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  boot.store.watch = { active: false, endsAt: 0, patterns: [], exceptions: [], similar: true, recent: [] };
  boot.store.prefs = Object.assign({}, boot.store.prefs, { level: "light", strikeLimit: 2 });
  await send(boot, { cmd: "popup-status" });
  delete boot.store.checkinStrikes;
  const tab = { id: 9, url: "https://comic.test/1", title: "Comic" };
  boot.known.set(9, tab);
  const d = {};
  const say = async answer => {
    boot.known.set(9, { id: 9, url: "moz-extension://lumi/checkin.html?tab=9", title: "Check-in" });
    boot.store.watch = Object.assign({}, boot.store.watch, { active: false });
    boot.store["checkin:9"] = { url: "https://comic.test/1", title: tab.title };
    const r = await send(boot, { cmd: "checkin-answer", answer }, { tab: { id: 9 } });
    boot.known.set(9, tab);
    return r;
  };
  assert.strictEqual(await boot.exposed.presentCheckIn(tab, d, tab.url, tab.title), "shown");
  assert.strictEqual((boot.store.checkinStrikes || {}).count || 0, 0, "showing adds no strike");
  assert.match(String(boot.updated.filter(u => u.id === 9).pop().info.url), /checkin\.html/);
  await say("yes");
  assert.strictEqual(await boot.exposed.presentCheckIn(tab, d, tab.url, tab.title), "shown");
  await say("no");
  assert.strictEqual(((boot.store.checkinStrikes || {}).count || 0), 1);
  assert.strictEqual(await boot.exposed.presentCheckIn(tab, d, tab.url, tab.title), "shown");
  await say("no");
  assert.strictEqual(((boot.store.checkinStrikes || {}).count || 0), 2);
  boot.store.checkinStrikes = { count: 2, session: 0 };
  assert.strictEqual(await boot.exposed.presentCheckIn(tab, d, tab.url, tab.title), "shown", "at the limit the question still shows");
  await say("yes");
  assert.ok(!boot.store.watch.active, "Yes at the limit starts no session");
  assert.strictEqual(((boot.store.checkinStrikes || {}).count || 0), 2);
  assert.strictEqual(await boot.exposed.presentCheckIn(tab, d, tab.url, tab.title), "shown");
  await say("no");
  assert.strictEqual(boot.store.watch.active, true, JSON.stringify(boot.store.watch));
  assert.strictEqual(((boot.store.checkinStrikes || {}).count || 0), 0);
  assert.ok(boot.updated.some(u => u.id === 9 && /message\.html/.test(String(u.info.url))), "the quiet interrupt showed");
  assert.strictEqual(boot.store["msg:9"].text, require("../extension/watch-logic.js").STRIKE_TEXT);
  assert.strictEqual(boot.store["msg:9"].tone, "blue");
  // 1.9.2.0: no check-in shows during that session, and none counts.
  const before = boot.updated.length;
  assert.strictEqual(await boot.exposed.presentCheckIn(tab, d, tab.url, tab.title), "suppressed");
  assert.strictEqual(((boot.store.checkinStrikes || {}).count || 0), 0);
  assert.strictEqual(boot.updated.length, before, "nothing navigates");
  // After the session, the countdown starts over from zero.
  boot.store.watch = Object.assign({}, boot.store.watch, { active: false, endsAt: Date.now() - 1000 });
  await send(boot, { cmd: "popup-status" });
  assert.strictEqual(await boot.exposed.presentCheckIn(tab, d, tab.url, tab.title), "shown");
  assert.strictEqual(((boot.store.checkinStrikes || {}).count || 0), 0, "showing a check-in adds no strike");
});

test("1.9.2.0: check-ins never fire during a work session and count no strikes", async () => {
  const W = require("../extension/watch-logic.js");
  const now = Date.now();
  assert.strictEqual(W.checkInsPaused({ active: true, startedAt: now - 1000, endsAt: now + 60000 }, now), true);
  assert.strictEqual(W.checkInsPaused({ active: true, startedAt: now - 9000, endsAt: now - 1000 }, now), false, "ended session");
  assert.strictEqual(W.checkInsPaused(null, now), false);
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  const status = await send(boot, { cmd: "popup-status" });
  assert.strictEqual(status.active, true, "boot runs with a session");
  Object.assign(boot.store.prefs, { level: "thorough", checkInOn: true, checkInMinutes: 1, strikeLimit: 2 });
  await send(boot, { cmd: "popup-status" });
  boot.store.checkinStrikes = { count: 1, session: boot.store.watch.startedAt };
  const tab = { id: 11, active: true, status: "complete", url: "https://comic.test/2", title: "Comic two" };
  boot.known.set(11, tab);
  // A check-in that would be long overdue still does not show.
  boot.exposed.seedDwell(11, { site: "comic.test", url: tab.url, page: tab.url, title: tab.title, since: now - 30 * 60000,
                               verdict: { decision: "close", confidence: 0.99 }, verdictPage: tab.url, verdictAt: now });
  assert.strictEqual(await boot.exposed.presentCheckIn(tab, {}, tab.url, tab.title), "suppressed");
  await boot.exposed.tickCheckIn();
  assert.ok(!boot.updated.some(u => u.id === 11 && /checkin\.html|message\.html/.test(String(u.info.url))), JSON.stringify(boot.updated));
  assert.strictEqual(boot.store.checkinStrikes.count, 1, "the count waits, untouched, during the session");
  // A check-in page left open when the session starts goes back to its page, uncounted.
  boot.known.set(12, { id: 12, url: "moz-extension://lumi/checkin.html?tab=12", title: "Check-in" });
  boot.store["checkin:12"] = { url: "https://comic.test/3", title: "Comic three" };
  await boot.exposed.tickCheckIn();
  assert.ok(boot.updated.some(u => u.id === 12 && u.info.url === "https://comic.test/3"), JSON.stringify(boot.updated));
  assert.strictEqual(boot.store.checkinStrikes.count, 1);
});

test("an off-task AI chat is never screened, closed, or blocked", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  boot.store.prefs = Object.assign({}, boot.store.prefs, {
    level: "balanced", aiChatCheckOn: true, aiChatCheckMinutes: 2
  });
  const status = await send(boot, { cmd: "popup-status" });
  assert.strictEqual(status.active, true, JSON.stringify(status));
  assert.ok(!status.error);
  boot.known.set(8, { id: 8, active: true, status: "complete", url: "https://chatgpt.com/c/1", title: "television episode recap sitcom" });
  await boot.exposed.maybeSimilar(boot.known.get(8));
  assert.ok(!boot.removed.includes(8));
  assert.ok(!boot.scripts.some(s => String(s).includes("chat-extract")), JSON.stringify(boot.scripts));
  boot.store.prefs = Object.assign({}, boot.store.prefs, { autoLock: true, autoLockWhen: "immediate", level: "light" });
  boot.known.set(6, { id: 6, url: "moz-extension://lumi/checkin.html?tab=6", title: "Check-in" });
  boot.store["checkin:6"] = { url: "https://chatgpt.com/c/1", title: "Chat" };
  const sites = boot.store.settings.sites.slice();
  const r = await send(boot, { cmd: "checkin-answer", answer: "no" }, { tab: { id: 6 } });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(boot.store.settings.sites, sites);
  assert.ok(!(boot.store.watch.sessionBlocked || []).length, JSON.stringify(boot.store.watch.sessionBlocked));
});

test("a check-in No on one Wikipedia article marks only that article", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  boot.store.prefs = Object.assign({}, boot.store.prefs, { level: "light" });
  boot.known.set(11, { id: 11, url: "moz-extension://lumi/checkin.html?tab=11", title: "Check-in" });
  boot.store["checkin:11"] = { url: "https://en.wikipedia.org/wiki/The_Office", title: "The Office" };
  const r = await send(boot, { cmd: "checkin-answer", answer: "no" }, { tab: { id: 11 } });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(boot.store.settings.sites.includes("en.wikipedia.org/wiki/the_office"), JSON.stringify(boot.store.settings.sites));
  assert.ok(!boot.store.settings.sites.includes("wikipedia.org"), JSON.stringify(boot.store.settings.sites));
  assert.ok(!boot.store.settings.sites.includes("en.wikipedia.org"));
});

test("Ctrl+Alt+S within 60s reopens the closed page and lifts the host block", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  boot.store.watch = Object.assign({}, boot.store.watch, { sessionBlocked: ["noise.test"], exceptions: [] });
  boot.store.settings = { sites: ["reddit.com"], exceptions: [], similar: true, seeded17: true };
  boot.exposed.noteForcedClose({ url: "https://noise.test/rain", title: "ambient noise focus", at: Date.now() });
  boot.known.set(3, { id: 3, active: true, url: "https://example.test/", title: "Other" });
  await boot.commandListeners[0]("not-a-distraction");
  assert.ok(boot.store.settings.exceptions.some(e => String(e).indexOf("noise.test") === 0),
    JSON.stringify(boot.store.settings.exceptions));
  assert.ok(!(boot.store.watch.sessionBlocked || []).includes("noise.test"),
    JSON.stringify(boot.store.watch.sessionBlocked));
  assert.ok(boot.badges.some(b => b.title === "Reopened and kept."), JSON.stringify(boot.badges));
  assert.ok(boot.created.some(c => String(c.url).indexOf("noise.test/rain") >= 0), JSON.stringify(boot.created));
});

test("Ctrl+Alt+S after 60s keeps the current tab instead of the old close", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  boot.store.settings = { sites: ["reddit.com"], exceptions: [], similar: true, seeded17: true };
  boot.exposed.noteForcedClose({ url: "https://noise.test/rain", title: "ambient noise focus", at: Date.now() - 61000 });
  boot.known.set(4, { id: 4, active: true, url: "https://memes.test/a", title: "Meme" });
  await boot.commandListeners[0]("not-a-distraction");
  assert.ok(!boot.badges.some(b => b.title === "Reopened and kept."), JSON.stringify(boot.badges));
  assert.ok(boot.store.settings.exceptions.some(e => String(e).indexOf("memes.test") === 0),
    JSON.stringify(boot.store.settings.exceptions));
  assert.ok(!boot.created.some(c => String(c.url).indexOf("noise.test") >= 0));
});

/* ---------- 1.9.1.7: check-ins, Maps, pre-session tabs, vacation labels, timer done ---------- */
const wait = (ms) => new Promise(r => setTimeout(r, ms));
function heldBoot(opts) {
  const held = [];
  const boot = bootThorough((msg) => { held.push(msg); }, opts);
  boot.held = held;
  boot.answered = 0;
  boot.answerAll = async (result) => {
    for (let round = 0; round < 6; round++) {
      await wait(15);
      if (boot.answered >= held.length) continue;
      while (boot.answered < held.length) boot.reply(held[boot.answered++].rid, result);
    }
  };
  return boot;
}
const CLOSE = { decision: "close", similar: true, confidence: 0.95, category: "webcomic or manga", source: "model" };
const UNSURE = { decision: "leave", similar: false, confidence: 0.6, category: "other or unsure", source: "model" };
const WORK = { decision: "leave", similar: false, confidence: 0.95, category: "science or math learning", source: "model" };
const shownOn = (boot, id) => boot.updated.some(u => u.id === id && /checkin\.html/.test(String(u.info && u.info.url)));

async function checkInBoot(opts) {
  const boot = heldBoot(opts);
  await settleBoot(boot);
  Object.assign(boot.store.prefs, { checkInOn: true, checkInMinutes: 1 });
  // Check-ins only run outside a work session (1.9.2.0).
  boot.store.watch = Object.assign({}, boot.store.watch, { active: false, endsAt: Date.now() - 1000 });
  await send(boot, { cmd: "popup-status" });
  return boot;
}
function comicTab(boot, id, url, active) {
  boot.known.set(id, { id, active: active !== false, status: "complete", url, title: "Strip", windowId: 1 });
}

for (const [name, result, expectShown] of [["a slow close", CLOSE, true], ["a slow unsure leave", UNSURE, true], ["a slow clearly-work leave", WORK, false]]) {
  test("check-in: " + name + " lands on the current record (ticks keep replacing it)", async () => {
    const boot = await checkInBoot();
    const url = "https://comic.test/strip/1";
    comicTab(boot, 5, url);
    const now = Date.now();
    boot.exposed.seedDwell(5, { since: now - 61000, site: "comic.test", page: url, url, host: "comic.test", title: "Strip", lastSeen: now });
    await boot.exposed.tickCheckIn();
    await wait(30);
    assert.strictEqual(boot.held.length, 1, "one question to Gemma");
    // Gemma is slow: four more 5 s ticks replace the record while it thinks.
    for (let i = 0; i < 4; i++) { await boot.exposed.tickCheckIn(); await wait(5); }
    assert.strictEqual(boot.held.length, 1, "no second question while the first is in flight");
    assert.ok(!shownOn(boot, 5), "nothing shows before the answer (grace not reached)");
    await boot.answerAll(result);
    await boot.exposed.tickCheckIn();
    assert.strictEqual(shownOn(boot, 5), expectShown);
    const actions = boot.logs.map(l => l.action);
    assert.ok(actions.indexOf("checkin verdict") >= 0, JSON.stringify(actions));
    assert.strictEqual(actions.indexOf("checkin shown") >= 0, expectShown);
  });
}

test("check-in: overlapping ticks do not double-ask, and a reload mid-question still shows", async () => {
  const boot = await checkInBoot();
  const url = "https://comic.test/strip/2";
  comicTab(boot, 5, url);
  const now = Date.now();
  boot.exposed.seedDwell(5, { since: now - 61000, site: "comic.test", page: url, url, host: "comic.test", title: "Strip", lastSeen: now });
  await Promise.all([boot.exposed.tickCheckIn(), boot.exposed.tickCheckIn(), boot.exposed.tickCheckIn()]);
  await wait(30);
  assert.strictEqual(boot.held.length, 1);
  // Reload: same address, loading then complete.
  boot.onUpdated(5, { status: "loading" }, Object.assign({}, boot.known.get(5)));
  boot.onUpdated(5, { status: "complete" }, Object.assign({}, boot.known.get(5)));
  await boot.exposed.tickCheckIn();
  await boot.answerAll(UNSURE);
  await boot.exposed.tickCheckIn();
  assert.ok(shownOn(boot, 5));
});

test("check-in: the next comic page mid-question still gets the check-in on time", async () => {
  const boot = await checkInBoot();
  const first = "https://comic.test/strip/3", next = "https://comic.test/strip/4";
  comicTab(boot, 5, first);
  const now = Date.now();
  boot.exposed.seedDwell(5, { since: now - 61000, site: "comic.test", page: first, url: first, host: "comic.test", title: "Strip", lastSeen: now });
  await boot.exposed.tickCheckIn();
  await wait(30);
  boot.known.get(5).url = next;                 // he flips to the next page while Gemma thinks
  await boot.exposed.tickCheckIn();
  await boot.answerAll(CLOSE);                  // the answer is about strip/3
  await boot.exposed.tickCheckIn();
  assert.ok(shownOn(boot, 5), "a not-work verdict for this site is enough");
});

test("check-in: a new tab on the same site keeps the stay's start (tab switch)", async () => {
  const boot = await checkInBoot();
  const a = "https://comic.test/strip/5", b = "https://comic.test/strip/6";
  comicTab(boot, 5, a, false);
  comicTab(boot, 6, b, true);
  const now = Date.now();
  boot.exposed.seedDwell(5, { since: now - 61000, site: "comic.test", page: a, url: a, host: "comic.test", title: "Strip", lastSeen: now - 1000 });
  await boot.exposed.tickCheckIn();
  await wait(30);
  assert.strictEqual(boot.held.length, 1, "tab 6 inherits the 61 s stay and asks");
  await boot.answerAll(CLOSE);
  await boot.exposed.tickCheckIn();
  assert.ok(shownOn(boot, 6));
  assert.ok(!shownOn(boot, 5));
});

test("check-in: keyword matches are certain and show without Gemma", async () => {
  const boot = await checkInBoot();
  boot.exposed.setKeywords && boot.exposed.setKeywords(["webcomicz"]);
  const W2 = require(path.join(EXT, "watch-logic.js"));
  assert.strictEqual(W2.checkInConfidence({ decision: "close", source: "keyword" }), 1);
  assert.strictEqual(W2.checkInConfidence({ decision: "close", source: "shorthand" }), 1);
  assert.strictEqual(W2.checkInClearlyWork({ decision: "leave", source: "allowlist" }), true);
  assert.strictEqual(W2.checkInClearlyWork({ decision: "uncertain", source: "model" }), false);
  assert.strictEqual(W2.checkInClearlyWork({ decision: "leave", source: "error" }), false);
});

test("Maps: panning and title changes reuse one verdict", async () => {
  const boot = bootThorough((msg, listener) => listener({ type: "classifyResult", rid: msg.rid,
    result: { decision: "leave", similar: false, confidence: 0.8, category: "other or unsure", source: "model" } }));
  await settleBoot(boot);
  const views = [
    ["https://www.google.com/maps/@34.03,-118.70,14z", "Google Maps"],
    ["https://www.google.com/maps/@34.04,-118.71,15z", "Google Maps"],
    ["https://www.google.com/maps/place/Pepperdine/@34.03,-118.70,14z/data=!3m1", "Pepperdine - Google Maps"],
    ["https://www.google.com/maps/@34.05,-118.72,16z", "Google Maps"]
  ];
  for (const [url, title] of views) {
    const tab = { id: 40, status: "complete", url, title };
    boot.known.set(40, Object.assign({}, tab));
    await boot.exposed.maybeSimilar(tab);
  }
  const passes = boot.classifies.length;
  assert.ok(passes >= 1 && passes <= 2, "one check (1-2 passes) for the whole Maps visit, got " + passes);
  // A Maps search is still its own question, and so is a Google web search.
  const search = { id: 40, status: "complete", url: "https://www.google.com/maps/search/coffee/@34.03,-118.70,14z", title: "coffee - Google Maps" };
  boot.known.set(40, Object.assign({}, search));
  await boot.exposed.maybeSimilar(search);
  assert.ok(boot.classifies.length > passes, "a Maps search is judged");
});

test("pre-session tabs: no sweep of every tab; the tab in front and a switched-to tab are checked with the cover", async () => {
  const boot = bootThorough((msg, listener) => listener({ type: "classifyResult", rid: msg.rid,
    result: { decision: "close", similar: true, confidence: 0.95, category: "webcomic or manga", source: "model" } }),
    { store: { watch: null } });
  await settleBoot(boot);
  boot.known.set(1, { id: 1, active: true, status: "complete", url: "https://comic-a.test/1", title: "Comic A", windowId: 1 });
  boot.known.set(2, { id: 2, active: false, status: "complete", url: "https://comic-b.test/1", title: "Comic B", windowId: 1 });
  boot.known.set(3, { id: 3, active: false, status: "complete", url: "https://comic-c.test/1", title: "Comic C", windowId: 1 });
  const started = await new Promise((res) => {
    const r = boot.messages[0]({ cmd: "start", minutes: 30 }, {}, res);
    if (r && typeof r.then === "function") r.then(res);
  });
  assert.ok(started && started.active, JSON.stringify(started && { active: started.active, error: started.error }));
  for (let i = 0; i < 10; i++) await wait(10);
  assert.ok(boot.removed.indexOf(1) >= 0, "the tab in front is checked: " + JSON.stringify(boot.removed));
  assert.ok(boot.removed.indexOf(2) < 0 && boot.removed.indexOf(3) < 0, "background tabs wait");
  assert.ok(boot.exposed.preSession.has(2) && boot.exposed.preSession.has(3));
  boot.known.get(2).active = true;
  await boot.exposed.checkPreSessionTab(2);
  assert.ok(boot.removed.indexOf(2) >= 0, "tab 2 is checked when it comes to the front");
  assert.ok(boot.removed.indexOf(3) < 0);
  assert.ok(boot.updated.some(u => u.id === 2 && /cover=1/.test(String(u.info && u.info.url))) || boot.scripts.length > 0,
    "the soft cover is shown for that tab");
});

test("vacation: a page that stays in front is labelled once, and Close distractions uses the label", async () => {
  const now = Date.now();
  const boot = bootThorough((msg, listener) => listener({ type: "classifyResult", rid: msg.rid,
    result: { decision: "close", similar: true, confidence: 0.95, category: "webcomic or manga", source: "model" } }),
    { store: { vacation: { startedAt: now - 1000, endsAt: now + 30 * 60000 } } });
  await settleBoot(boot);
  boot.store.watch = null;
  boot.known.set(7, { id: 7, active: true, status: "complete", url: "https://comic.test/v/1", title: "Comic", windowId: 1 });
  const label = await boot.exposed.labelIfStill(7);
  assert.ok(label && label.decision === "close", JSON.stringify(label));
  assert.ok(boot.logs.some(l => l.action === "vacation label"));
  assert.ok(boot.removed.indexOf(7) < 0, "labelling never closes anything");
  const asked = boot.classifies.length;
  assert.strictEqual((await boot.exposed.labelIfStill(7)).decision, "close");
  assert.strictEqual(boot.classifies.length, asked, "a labelled page is not asked again");
  const out = await boot.exposed.vacationCloseDistractions();
  assert.strictEqual(out.closed, 1);
  assert.ok(boot.removed.indexOf(7) >= 0);
  assert.strictEqual(boot.classifies.length, asked, "Close distractions used the label instead of asking");
});

test("timer done: off by default; on, a session end opens Timer Done!; a stale end stays quiet", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  const now = Date.now();
  await boot.exposed.sessionEnded(now, now);
  assert.ok(!boot.created.some(c => /timer-done\.html/.test(String(c.url))));
  boot.store.prefs.timerDoneInterrupt = true;
  await boot.exposed.sessionEnded(now, now - 60 * 60000);
  assert.ok(!boot.created.some(c => /timer-done\.html/.test(String(c.url))), "an hour-old end does not interrupt");
  await boot.exposed.sessionEnded(now, now, true);
  assert.ok(!boot.created.some(c => /timer-done\.html/.test(String(c.url))), "an early stop does not interrupt");
  await boot.exposed.sessionEnded(now, now);
  assert.ok(boot.created.some(c => /timer-done\.html/.test(String(c.url))));
  const msg = boot.outbound.filter(m => m && m.cmd === "watch-status").pop();
  assert.ok(msg && msg.status && msg.status.vacationRow === false, "popups refresh the Take Vacation row");
});

for (const [kind, closes] of [["study", false], ["fun", true]]) {
  test("1.9.1.7 confirm: a fanfiction-labelled search reads as " + kind + (closes ? " and closes" : " and stays open"), async () => {
    const boot = bootThorough((msg, listener) => listener({
      type: "classifyResult", rid: msg.rid,
      result: { decision: "close", similar: true, confidence: 0.9, category: "fanfiction or web fiction", source: "model" }
    }), { confirmKind: kind });
    await settleBoot(boot);
    const url = "http://duckduckgo.com:18961/?q=frank+starling+law+of+the+heart";
    const tab = { id: 41, status: "complete", url, title: "Search" };
    boot.known.set(41, Object.assign({}, tab));
    await boot.exposed.maybeSimilar(tab);
    assert.strictEqual(boot.removed.indexOf(41) >= 0, closes, "removed=" + JSON.stringify(boot.removed));
    assert.deepStrictEqual(boot.confirms, ['Search: "frank starling law of the heart"']);
  });
}

test("1.9.2.0: private windows: listed sites still close, but nothing is judged, logged, learned or counted", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  const status = await send(boot, { cmd: "popup-status" });
  assert.strictEqual(status.active, true);
  const before = JSON.stringify({ closes: boot.store.closes, profile: boot.store.profile, settings: boot.store.settings,
                                  gemmaHist: boot.store.gemmaHist, recent: boot.store.watch.recent });
  const logs0 = boot.logs.length, classifies0 = boot.classifies.length;
  // Listed site in a private window: closed, remembered nowhere.
  boot.known.set(31, { id: 31, incognito: true, active: false, status: "complete", url: "https://www.reddit.com/r/secret", title: "r/secret" });
  await boot.exposed.maybeSimilar(boot.known.get(31));
  await boot.onUpdated(31, { url: "https://www.reddit.com/r/secret" }, boot.known.get(31));
  await wait(40);
  assert.ok(boot.removed.includes(31), "listed site closes in a private window");
  // Unlisted page in a private window: not judged at all.
  boot.known.set(32, { id: 32, incognito: true, active: true, status: "complete", url: "https://comic.test/private", title: "Webcomic strip" });
  await boot.exposed.maybeSimilar(boot.known.get(32));
  await wait(40);
  assert.ok(!boot.removed.includes(32));
  assert.strictEqual(boot.classifies.length, classifies0, "no question to the helper or Gemma");
  assert.strictEqual(boot.logs.length, logs0, "no decision log line");
  // Mark as distracting from a private window saves nothing.
  const r = await send(boot, { cmd: "im-distracted" });
  assert.strictEqual(r && r.private, true, JSON.stringify(r));
  for (const fn of boot.commandListeners) { const ret = fn("mark-distracting"); if (ret && ret.then) await ret; }
  for (const fn of boot.commandListeners) { const ret = fn("not-a-distraction"); if (ret && ret.then) await ret; }
  const after = JSON.stringify({ closes: boot.store.closes, profile: boot.store.profile, settings: boot.store.settings,
                                 gemmaHist: boot.store.gemmaHist, recent: boot.store.watch.recent });
  assert.strictEqual(after, before, "storage unchanged: " + JSON.stringify(r));
});

test("1.9.2.0: private windows get no check-ins and add no strikes", async () => {
  const boot = await checkInBoot();
  boot.store.checkinStrikes = { count: 1, session: 0 };
  const url = "https://comic.test/strip/9";
  boot.known.set(33, { id: 33, incognito: true, active: true, status: "complete", url, title: "Strip", windowId: 1 });
  const now = Date.now();
  boot.exposed.seedDwell(33, { since: now - 10 * 60000, site: "comic.test", page: url, url, host: "comic.test", title: "Strip", lastSeen: now,
                               verdict: { decision: "close", confidence: 0.99 }, verdictPage: url, verdictAt: now });
  for (let i = 0; i < 3; i++) { await boot.exposed.tickCheckIn(); await wait(5); }
  assert.ok(!boot.updated.some(u => u.id === 33), JSON.stringify(boot.updated));
  assert.strictEqual(boot.held.length, 0, "no question to Gemma");
  assert.strictEqual(boot.store.checkinStrikes.count, 1);
});

test("2.0.1: Yes on a check-in allows the site (profile.focusSites, the sorter's F record); strikes are untouched", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  boot.store.prefs = Object.assign({}, boot.store.prefs, { level: "light" });
  boot.store.watch = Object.assign({}, boot.store.watch, { active: false, endsAt: 0 });
  boot.store.checkinStrikes = { count: 1, session: 0 };
  boot.known.set(5, { id: 5, url: "moz-extension://lumi/checkin.html?tab=5", title: "Check-in" });
  boot.store["checkin:5"] = { url: "https://www.oceanfalls.net/p/10", title: "Chapter 10" };
  const r = await send(boot, { cmd: "checkin-answer", answer: "yes" }, { tab: { id: 5 } });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(JSON.stringify(boot.store.profile.focusSites), '["oceanfalls.net"]');
  assert.ok(!(boot.store.settings.sites || []).includes("oceanfalls.net"), "Yes never touches the watch list");
  assert.strictEqual(boot.store.checkinStrikes.count, 1, "Yes leaves the strikes as they were");
  // a second Yes on another page of that site adds nothing new
  boot.known.set(6, { id: 6, url: "moz-extension://lumi/checkin.html?tab=6", title: "Check-in" });
  boot.store["checkin:6"] = { url: "https://oceanfalls.net/characters", title: "Characters" };
  await send(boot, { cmd: "checkin-answer", answer: "yes" }, { tab: { id: 6 } });
  assert.strictEqual(JSON.stringify(boot.store.profile.focusSites), '["oceanfalls.net"]');
  const list = await send(boot, { cmd: "allowed-list" });
  assert.strictEqual(JSON.stringify(list.groups.map(g => g.site)), '["oceanfalls.net"]');
  // No takes it back off and marks the site
  boot.known.set(7, { id: 7, url: "moz-extension://lumi/checkin.html?tab=7", title: "Check-in" });
  boot.store["checkin:7"] = { url: "https://oceanfalls.net/p/11", title: "Chapter 11" };
  await send(boot, { cmd: "checkin-answer", answer: "no" }, { tab: { id: 7 } });
  assert.ok(!boot.store.profile.focusSites.includes("oceanfalls.net"));
  assert.ok(boot.store.settings.sites.includes("oceanfalls.net"));
});

test("2.0.1: Yes on a mixed-use site allows only that page or path, and Remove takes it off", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  boot.store.prefs = Object.assign({}, boot.store.prefs, { level: "light" });
  for (const [id, url] of [[5, "https://www.reddit.com/r/learnpython/comments/123/how-do-i"], [6, "https://www.youtube.com/watch?v=dQw4w9WgXcQ"]]) {
    boot.known.set(id, { id, url: "moz-extension://lumi/checkin.html?tab=" + id, title: "Check-in" });
    boot.store["checkin:" + id] = { url, title: "t" };
    await send(boot, { cmd: "checkin-answer", answer: "yes" }, { tab: { id } });
  }
  const sites = (boot.store.profile && boot.store.profile.focusSites) || [];
  assert.ok(!sites.includes("reddit.com") && !sites.includes("youtube.com"), JSON.stringify(sites));
  assert.strictEqual(JSON.stringify(boot.store.settings.allowedPages), '["reddit.com/r/learnpython","youtube.com/watch?v=dqw4w9wgxcq"]');
  const list = await send(boot, { cmd: "allowed-list" });
  assert.strictEqual(JSON.stringify(list.groups.map(g => g.site)), '["reddit.com","youtube.com"]');
  await send(boot, { cmd: "allowed-remove", kind: "page", entry: "reddit.com/r/learnpython" });
  assert.strictEqual(JSON.stringify(boot.store.settings.allowedPages), '["youtube.com/watch?v=dqw4w9wgxcq"]');
});

test("2.0.1: the I'm distracted button takes the page's site off the allowed list", async () => {
  const seeded = Object.assign(require(path.join(EXT, "similar-logic.js")).emptyProfile(), { focusSites: ["tv.test", "keep.test"] });
  const boot = bootThorough(() => {}, { store: { profile: seeded } });
  await settleBoot(boot);
  boot.store.prefs = Object.assign({}, boot.store.prefs, { level: "light" });
  boot.known.set(9, { id: 9, active: true, url: "https://tv.test/ep", title: "Episode" });
  const r = await send(boot, { cmd: "im-distracted" });
  assert.ok(r && r.ok !== false, JSON.stringify(r));
  assert.ok(!boot.store.profile.focusSites.includes("tv.test"), JSON.stringify(boot.store.profile.focusSites));
  assert.ok(boot.store.profile.focusSites.includes("keep.test"));
});

/* ---------- 2.1.5: Ctrl+Alt+S lifts a soft cover ---------- */
async function pressShortcut(boot) {
  for (const fn of boot.commandListeners) { const ret = fn("not-a-distraction"); if (ret && ret.then) await ret; }
}
async function waitFor(fn) {
  for (let i = 0; i < 60; i++) { if (fn()) return true; await wait(15); }
  return false;
}
const COVER_CLOSE = { decision: "close", similar: true, confidence: 0.95, category: "webcomic or manga", source: "model" };

for (const mode of ["page", "inject"]) {
  test("2.1.5 Ctrl+Alt+S lifts the " + mode + " soft cover and the pending close does not close the tab", async () => {
    const boot = heldBoot(mode === "inject" ? { allowScript: true } : {});
    await settleBoot(boot);
    const url = "https://vrchat.example/home";
    const tab = { id: 41, active: true, status: "complete", url, title: "VRChat home" };
    boot.known.set(41, Object.assign({}, tab));
    const pending = boot.exposed.maybeSimilar(tab);
    const shown = await waitFor(() => mode === "inject"
      ? boot.scripts.some(s => String(s).includes("lumi-checking-cover'"))
      : boot.updated.some(u => String(u.info && u.info.url || "").includes("cover=1")));
    assert.ok(shown, "cover should be up: " + JSON.stringify(boot.updated));
    if (mode === "page") {
      const cover = boot.updated.find(u => String(u.info && u.info.url || "").includes("cover=1"));
      boot.known.get(41).url = cover.info.url;
    }
    await pressShortcut(boot);
    if (mode === "page") {
      assert.strictEqual(boot.known.get(41).url, url, "page cover should go back to the page");
    } else {
      assert.ok(boot.scripts.some(s => String(s).includes("lumi-checking-cover-leaving")), "injected cover should be removed");
      assert.strictEqual(boot.known.get(41).url, url, "no reload");
    }
    assert.ok(boot.store.settings.exceptions.some(e => String(e).indexOf("vrchat.example") === 0),
      "marked not a distraction: " + JSON.stringify(boot.store.settings.exceptions));
    assert.ok(!boot.created.length, "no new tab");
    await boot.answerAll(COVER_CLOSE);
    await pending;
    await wait(40);
    assert.ok(!boot.removed.includes(41), "tab must not be closed after Ctrl+Alt+S, removed=" + JSON.stringify(boot.removed));
    assert.strictEqual(boot.known.get(41).url, url);
  });
}

test("2.1.5 Ctrl+Alt+S with no cover keeps the old undo-close behavior", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  boot.store.watch = Object.assign({}, boot.store.watch, { sessionBlocked: ["noise.test"], exceptions: [] });
  boot.exposed.noteForcedClose({ url: "https://noise.test/rain", title: "ambient", at: Date.now() });
  boot.known.set(3, { id: 3, active: true, url: "https://example.test/", title: "Other" });
  await pressShortcut(boot);
  assert.ok(boot.badges.some(b => b.title === "Reopened and kept."), JSON.stringify(boot.badges));
});


/* ---------- 2.1.9: Cache previously open distractions ---------- */
test("2.1.9 a listed tab open at session start is saved (with its container and group) and restored after the session", async () => {
  const now = Date.now();
  const boot = bootThorough(() => {}, { store: { prefs: { level: "thorough", lumiOpinionOn: true, defaultMinutes: 15, cacheDistractions: true },
    watch: { active: false, patterns: [], exceptions: [], similar: true, closedCount: 0, recent: [] } } });
  await settleBoot(boot);
  boot.known.set(51, { id: 51, url: "https://www.reddit.com/r/aww", title: "aww", status: "complete", cookieStoreId: "firefox-container-1", groupId: 12, windowId: 1, index: 4 });
  boot.known.set(52, { id: 52, url: "https://docs.test/notes", title: "Notes", status: "complete", active: true, windowId: 1, index: 5 });
  const started = await send(boot, { cmd: "start", minutes: 30 });
  assert.ok(started && started.active, JSON.stringify(started));
  assert.ok(boot.removed.includes(51), "listed tab closed at start");
  const saved = boot.store.distractionCache || [];
  assert.strictEqual(saved.length, 1, JSON.stringify(saved));
  assert.strictEqual(saved[0].url, "https://www.reddit.com/r/aww");
  assert.strictEqual(saved[0].cookieStoreId, "firefox-container-1");
  assert.strictEqual(saved[0].groupId, 12);
  // A new distracting tab opened during the session still closes and is not saved.
  const fresh = { id: 53, url: "https://www.reddit.com/r/pics", title: "pics", status: "complete" };
  boot.known.set(53, fresh);
  await boot.exposed.sweep();
  assert.ok(boot.removed.includes(53));
  assert.strictEqual((boot.store.distractionCache || []).length, 1, "new tabs are not saved");
  // During the session, restore refuses.
  const during = await send(boot, { cmd: "restore-distractions" });
  assert.strictEqual(during.ok, false);
  assert.ok(!boot.created.some(c => String(c.url).indexOf("reddit.com") === 0), JSON.stringify(boot.created));
  // After the session ends, restore brings it back in its container.
  boot.store.watch = Object.assign({}, boot.store.watch, { endsAt: Date.now() - 1000 });
  const r = await send(boot, { cmd: "restore-distractions" });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.restored, 1);
  const made = boot.created.find(c => c.url === "https://www.reddit.com/r/aww");
  assert.ok(made, JSON.stringify(boot.created));
  assert.strictEqual(made.cookieStoreId, "firefox-container-1");
  assert.strictEqual(made.active, false);
  assert.strictEqual(boot.store.distractionCache.length, 0);
});

test("2.1.9 nothing is saved when the setting is off, or from a private window", async () => {
  const boot = bootThorough(() => {});
  await settleBoot(boot);
  boot.known.set(61, { id: 61, url: "https://www.reddit.com/r/aww", title: "aww", status: "complete" });
  await boot.exposed.sweep();
  assert.ok(boot.removed.includes(61));
  assert.ok(!(boot.store.distractionCache || []).length, "off by default");
  const boot2 = bootThorough(() => {}, { store: { prefs: { level: "thorough", cacheDistractions: true } } });
  await settleBoot(boot2);
  boot2.known.set(62, { id: 62, url: "https://www.reddit.com/r/aww", title: "aww", status: "complete", incognito: true });
  await boot2.exposed.sweep();
  assert.ok(boot2.removed.includes(62));
  assert.ok(!(boot2.store.distractionCache || []).length, "private tabs are never saved");
});

test("2.1.9 status reports the setting and the count", async () => {
  const boot = bootThorough(() => {}, { store: { prefs: { level: "thorough", cacheDistractions: true }, distractionCache: [{ url: "https://a.test/", at: 1 }] } });
  await settleBoot(boot);
  const st = await send(boot, { cmd: "distraction-cache-status" });
  assert.strictEqual(st.on, true);
  assert.strictEqual(st.count, 1);
  const off = await send(boot, { cmd: "set-cache-distractions", on: false });
  assert.strictEqual(off.cacheDistractions, false);
});
