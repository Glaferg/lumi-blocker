// Check-in audit. Follow-up minutes of 0 means follow-up is off.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const EXT = path.join(ROOT, "extension");
const W = require(path.join(EXT, "watch-logic.js"));

const CHECKIN = "moz-extension://lumi/checkin.html?tab=";

function boot(opts) {
  opts = opts || {};
  const profile = JSON.parse(fs.readFileSync(path.join(EXT, "profile.json"), "utf8"));
  const now = Date.now();
  const store = {
    prefs: { level: "thorough", checkInOn: true, checkInMinutes: 10, followUpMinutes: 0, strikeLimit: 2, defaultMinutes: 15 },
    settings: { sites: ["reddit.com"], exceptions: [], similar: true, lumiOpinion: [] },
    watch: { active: false, startedAt: 0, endsAt: now - 1000, patterns: [], exceptions: [], similar: true, recent: [], notified: true }
  };
  Object.assign(store, opts.store || {});
  const updated = [];
  const removed = [];
  const known = new Map();
  const messages = [];
  const logs = [];
  let exposed = null;
  let onRemoved = null;
  const updatedListeners = [];
  const api = { store, updated, removed, known, messages, logs, exposed: null, onRemoved: null, idleState: "active", updatedListeners };
  const browser = {
    runtime: {
      getURL: (p) => "moz-extension://lumi/" + String(p).replace(/^\//, ""),
      getManifest: () => ({ version: "1.9.2.1" }),
      connectNative: () => {
        let host = null;
        return {
          postMessage(msg) {
            if (msg && msg.type === "logDecision") logs.push(msg.args);
            /* 2.0.1+: Yes on a check-in saves the profile, which waits for the host's answer. */
            if (opts.hostSilent) return;
            if (msg && msg.type === "profile" && host) host({ type: "profileResult", rid: msg.rid, result: { ok: true } });
          },
          onMessage: { addListener(fn) { host = fn; } },
          onDisconnect: { addListener() {} }
        };
      },
      onMessage: { addListener(fn) { messages.push(fn); } },
      sendMessage() { return Promise.resolve(); }
    },
    storage: {
      local: {
        get: async (key) => {
          if (typeof key === "string") return { [key]: store[key] };
          if (key == null) return Object.assign({}, store);
          return {};
        },
        set: async (obj) => { Object.assign(store, obj); },
        remove: async (keys) => {
          const list = typeof keys === "string" ? [keys] : (Array.isArray(keys) ? keys : []);
          for (const k of list) delete store[k];
        }
      }
    },
    tabs: {
      query: async (q) => {
        const all = [...known.values()];
        if (q && q.active) return all.filter(t => t.active && (!q.windowId || t.windowId === q.windowId));
        return all;
      },
      get: async (id) => {
        const t = known.get(id);
        if (!t) throw new Error("no tab " + id);
        return Object.assign({}, t);
      },
      remove: async (id) => { removed.push(id); known.delete(id); if (onRemoved) onRemoved(id); },
      update: async (id, info) => {
        const next = info && info.url;
        if (opts.failUpdate && next && String(next).includes(opts.failUpdate)) throw new Error("update failed");
        const t = known.get(id) || { id };
        if (next) t.url = next;
        known.set(id, t);
        updated.push({ id, info });
        return Object.assign({}, t);
      },
      create: async (info) => {
        const id = 90 + known.size + 1;
        const tab = { id, url: (info && info.url) || "", title: "", windowId: 1, active: !info || info.active !== false };
        known.set(id, tab);
        return Object.assign({}, tab);
      },
      executeScript: async () => { throw new Error("no script"); },
      onCreated: { addListener() {} },
      onUpdated: { addListener(fn) { updatedListeners.push(fn); } },
      onRemoved: { addListener(fn) { onRemoved = fn; api.onRemoved = fn; } }
    },
    alarms: { onAlarm: { addListener() {} }, clear: async () => {}, create() {} },
    menus: { create() {}, onClicked: { addListener() {} } },
    windows: { getLastFocused: async () => ({ id: 1 }) },
    commands: { onCommand: { addListener() {} } },
    browserAction: { setIcon() {}, setTitle() {}, setBadgeText() {}, setBadgeBackgroundColor() {}, getTitle: async () => "" },
    sessions: { MAX_SESSION_RESULTS: 25, getRecentlyClosed: async () => [], restore: async () => ({}) },
    permissions: { contains: async () => false },
    idle: {
      setDetectionInterval() {},
      queryState: async () => api.idleState || "active",
      onStateChanged: { addListener() {} }
    }
  };
  const sandbox = {
    console: { log() {}, error() {}, warn() {}, info() {} },
    setTimeout: (fn, ms) => (ms > 500 ? 0 : setTimeout(fn, ms || 0)),
    clearTimeout,
    setInterval: () => 1,
    clearInterval() {},
    fetch: async (url) => {
      if (String(url).endsWith("profile.json")) return { ok: true, json: async () => profile };
      if (String(url).indexOf("/api/") >= 0) return { ok: true, status: 200, json: async () => ({ models: [{ name: "gemma3:4b" }] }) };
      throw new Error("unexpected fetch " + url);
    },
    URL, TextEncoder, TextDecoder, Promise, Map, Set, Date, JSON, Math, Number,
    Object, Array, String, Error, RegExp, parseInt, isFinite, queueMicrotask,
    browser,
    __lumiExpose(x) { exposed = x; }
  };
  vm.createContext(sandbox);
  for (const name of ["watch-logic.js", "similar-logic.js", "calibration-logic.js", "starter-deck.js", "sorter-logic.js", "onboarding-logic.js", "focus-logic.js", "judge-queue.js", "distraction-cache.js", "bg-bus.js", "bg-prefs.js", "bg-blocking.js", "bg-checkins.js", "background.js"]) {
    vm.runInContext(fs.readFileSync(path.join(EXT, name), "utf8"), sandbox, { filename: name });
  }
  if (opts.throwMood && sandbox.LumiBus) {
    sandbox.LumiBus.on("strike-added", () => { throw new Error("gamer boom"); });
    sandbox.LumiBus.on("checkin-answered", () => { throw new Error("gamer boom"); });
  }
  api.exposed = exposed;
  api.removeTab = (id) => browser.tabs.remove(id);
  return api;
}

async function settle(b) {
  for (let i = 0; i < 30 && !b.exposed; i++) await new Promise(r => setTimeout(r, 10));
  await new Promise(r => setTimeout(r, 30));
  assert.strictEqual(typeof b.exposed.tickCheckIn, "function");
}

function send(b, msg, sender) {
  const listener = b.messages[b.messages.length - 1];
  return new Promise((resolve) => listener(msg, sender || {}, resolve));
}

function prefs(extra) {
  return Object.assign({ level: "thorough", checkInOn: true, checkInMinutes: 10, gemmaLeadMs: 20000 }, extra || {});
}

function wentTo(b, id) {
  const hit = b.updated.filter(u => u.id === id).pop();
  return hit && hit.info && hit.info.url;
}

test("follow-up 0 is off: an open prompt is not dismissed and is not asked again", () => {
  const start = 1_000_000;
  const showing = { since: start, shownAt: start, page: "p", url: "https://comic.test/1" };
  const off = prefs({ followUpMinutes: 0 });
  assert.strictEqual(W.checkInPlan(start + 1, showing, off).action, "idle");
  assert.strictEqual(W.checkInPlan(start + 10 * 60000, showing, off).action, "idle");
  assert.strictEqual(W.checkInPlan(start + 240 * 60000, showing, off).action, "idle");
  const afterNo = {
    since: start, shownAt: start, answered: "no", followSince: start, followShown: false,
    page: "p", url: "https://comic.test/1",
    verdict: { decision: "close", confidence: 0.95 }, verdictPage: "p", verdictAt: start + 10 * 60000
  };
  assert.strictEqual(W.checkInPlan(start + 10 * 60000, afterNo, off).action, "idle");
  assert.notStrictEqual(W.checkInPlan(start + 10 * 60000, afterNo, off).action, "show");
});

test("a positive follow-up still dismisses a silent prompt and asks again after No", () => {
  const start = 1_000_000;
  const on = prefs({ followUpMinutes: 5 });
  const showing = { since: start, shownAt: start, page: "p" };
  assert.strictEqual(W.checkInPlan(start + 5 * 60000 - 1, showing, on).action, "idle");
  assert.strictEqual(W.checkInPlan(start + 5 * 60000, showing, on).action, "ignored");
  const afterNo = {
    since: start, shownAt: start, answered: "no", followSince: start, followShown: false, page: "p",
    askedPage: "p", askedAt: start + 5 * 60000 - 20000,
    verdictPage: "p", verdictAt: start + 5 * 60000 - 5000,
    verdict: { decision: "close", confidence: 0.9 }
  };
  const follow = W.checkInPlan(start + 5 * 60000, afterNo, on);
  assert.strictEqual(follow.action, "show");
  assert.strictEqual(follow.which, "follow");
});

test("check-in minutes above 240 are capped and a missing interval stays the default", () => {
  assert.strictEqual(W.checkInMinutesOf({ checkInMinutes: 9999 }), 240);
  assert.strictEqual(W.checkInMinutesOf({ checkInMinutes: 0 }), W.CHECKIN_DEFAULT_MINUTES);
  assert.strictEqual(W.checkInMinutesOf({}), W.CHECKIN_DEFAULT_MINUTES);
});

test("set-checkin stores 0 follow-up as off and clamps the other fields", async () => {
  const b = boot();
  await settle(b);
  await send(b, { cmd: "popup-status" });
  const saved = await send(b, {
    cmd: "set-checkin", checkInOn: true, checkInMinutes: 9999, followUpMinutes: 0, strikeLimit: 99
  });
  assert.strictEqual(saved.checkInMinutes, 240);
  assert.strictEqual(saved.followUpMinutes, 0);
  assert.strictEqual(saved.strikeLimit, 20);
  assert.strictEqual(saved.checkInOn, true);
  const off = await send(b, {
    cmd: "set-checkin", checkInOn: true, checkInMinutes: "nope", followUpMinutes: -4, strikeLimit: 2
  });
  assert.strictEqual(off.checkInMinutes, W.CHECKIN_DEFAULT_MINUTES);
  assert.strictEqual(off.followUpMinutes, 0);
});

test("only yes and no from the check-in page are answers", async () => {
  const b = boot();
  await settle(b);
  await send(b, { cmd: "popup-status" });
  const sites = b.store.settings.sites.slice();
  b.known.set(5, { id: 5, url: CHECKIN + "5", title: "Check-in", windowId: 1 });
  b.store["checkin:5"] = { url: "https://tv.test/ep", title: "Episode" };
  const yes = await send(b, { cmd: "checkin-answer", answer: "yes", tab: "999" }, { tab: { id: 5 } });
  assert.strictEqual(yes.ok, true);
  assert.strictEqual(wentTo(b, 5), "https://tv.test/ep");
  assert.deepStrictEqual(b.store.settings.sites, sites);
  assert.strictEqual(b.store["checkin:5"], undefined);

  b.known.set(6, { id: 6, url: CHECKIN + "6", title: "Check-in", windowId: 1 });
  b.store["checkin:6"] = { url: "javascript:alert(1)", title: "x" };
  const sneaky = await send(b, { cmd: "checkin-answer", answer: "no" }, { tab: { id: 6 } });
  assert.strictEqual(sneaky.ok, false);
  assert.strictEqual(wentTo(b, 6), undefined);
  assert.ok(!b.store.settings.sites.includes("alert(1)"));

  b.known.set(7, { id: 7, url: CHECKIN + "7", title: "Check-in", windowId: 1 });
  b.store["checkin:7"] = { url: "https://user:pass@evil.test/a", title: "x" };
  const creds = await send(b, { cmd: "checkin-answer", answer: "no" }, { tab: { id: 7 } });
  assert.strictEqual(creds.ok, false);
  assert.ok(!String(wentTo(b, 7) || "").includes("evil.test"));
  assert.ok(!b.store.settings.sites.some(s => String(s).includes("evil.test")));

  b.known.set(8, { id: 8, url: CHECKIN + "8", title: "Check-in", windowId: 1 });
  b.store["checkin:8"] = { url: "https://evil.test/\nhttps://good.test/", title: "x" };
  const nl = await send(b, { cmd: "checkin-answer", answer: "No" }, { tab: { id: 8 } });
  assert.strictEqual(nl.ok, false);
  assert.deepStrictEqual(b.store.settings.sites, sites);

  b.known.set(9, { id: 9, url: "https://options.test/", title: "Options", windowId: 1 });
  b.store["checkin:9"] = { url: "https://tv.test/other", title: "Other" };
  const foreign = await send(b, { cmd: "checkin-answer", answer: "no" }, { tab: { id: 9 } });
  assert.strictEqual(foreign.ok, false);
  assert.ok(!b.store.settings.sites.includes("tv.test"));
});

test("showing a check-in spends nothing; Yes adds no strike; No adds one", async () => {
  const b = boot();
  await settle(b);
  await send(b, { cmd: "popup-status" });
  const tab = { id: 4, url: "https://comic.test/1", title: "Comic", windowId: 1, active: true };
  b.known.set(4, tab);
  assert.strictEqual(await b.exposed.presentCheckIn(tab, {}, tab.url, tab.title), "shown");
  assert.strictEqual((b.store.checkinStrikes || {}).count || 0, 0, "showing a check-in adds no strike");
  const yes = await send(b, { cmd: "checkin-answer", answer: "yes" }, { tab: { id: 4 } });
  assert.strictEqual(yes.ok, true, JSON.stringify(yes));
  assert.strictEqual((b.store.checkinStrikes || {}).count || 0, 0);
  assert.strictEqual(wentTo(b, 4), "https://comic.test/1");

  b.known.set(4, { id: 4, url: "https://comic.test/1", title: "Comic", windowId: 1, active: true });
  assert.strictEqual(await b.exposed.presentCheckIn(tab, {}, tab.url, tab.title), "shown");
  assert.strictEqual((b.store.checkinStrikes || {}).count || 0, 0);
  b.known.set(4, { id: 4, url: CHECKIN + "4", title: "Check-in", windowId: 1 });
  b.store["checkin:4"] = { url: "https://comic.test/1", title: "Comic" };
  const no = await send(b, { cmd: "checkin-answer", answer: "no" }, { tab: { id: 4 } });
  assert.strictEqual(no.ok, true, JSON.stringify(no));
  assert.strictEqual(b.store.checkinStrikes.count, 1);
});

test("a throwing mood subscriber does not change check-in or strike behavior", async () => {
  const b = boot({ throwMood: true });
  await settle(b);
  await send(b, { cmd: "popup-status" });
  const tab = { id: 4, url: "https://comic.test/1", title: "Comic", windowId: 1, active: true };
  b.known.set(4, tab);
  assert.strictEqual(await b.exposed.presentCheckIn(tab, {}, tab.url, tab.title), "shown");
  b.known.set(4, { id: 4, url: CHECKIN + "4", title: "Check-in", windowId: 1 });
  b.store["checkin:4"] = { url: "https://comic.test/1", title: "Comic" };
  const no = await send(b, { cmd: "checkin-answer", answer: "no" }, { tab: { id: 4 } });
  assert.strictEqual(no.ok, true, JSON.stringify(no));
  assert.strictEqual(b.store.checkinStrikes.count, 1);
  assert.strictEqual(wentTo(b, 4), "https://comic.test/1");
});

test("No on an http page marks that site and returns, and adds one strike", async () => {
  const b = boot();
  await settle(b);
  await send(b, { cmd: "popup-status" });
  b.store.checkinStrikes = { count: 1, session: 0 };
  b.known.set(5, { id: 5, url: CHECKIN + "5", title: "Check-in", windowId: 1 });
  b.store["checkin:5"] = { url: "http://tv.test/ep", title: "Episode" };
  const r = await send(b, { cmd: "checkin-answer", answer: "no" }, { tab: { id: 5 } });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(wentTo(b, 5), "http://tv.test/ep");
  assert.ok(b.store.settings.sites.includes("tv.test"), JSON.stringify(b.store.settings.sites));
  assert.strictEqual(b.store.checkinStrikes.count, 2);
  assert.strictEqual(b.store["checkin:5"], undefined);
});

test("a failed check-in page spends no strike (only No or no response do)", async () => {
  const b = boot({ failUpdate: "checkin.html" });
  await settle(b);
  await send(b, { cmd: "popup-status" });
  const tab = { id: 4, url: "https://comic.test/1", title: "Comic", windowId: 1, active: true };
  b.known.set(4, tab);
  const d = {};
  await assert.rejects(() => b.exposed.presentCheckIn(tab, d, tab.url, tab.title));
  assert.strictEqual((b.store.checkinStrikes || {}).count || 0, 0);
  assert.ok(!d.shownAt, "a failed open does not leave the prompt marked as showing");
  assert.notStrictEqual(wentTo(b, 4), CHECKIN + "4");
});

test("vacation and a lost dwell both leave the check-in page", async () => {
  const now = Date.now();
  const b = boot({
    store: { vacation: { startedAt: now - 1000, endsAt: now + 30 * 60000 } }
  });
  await settle(b);
  await send(b, { cmd: "popup-status" });
  b.known.set(3, { id: 3, active: true, url: CHECKIN + "3", title: "Check-in", windowId: 1 });
  b.store["checkin:3"] = { url: "https://comic.test/stay", title: "Stay" };
  b.exposed.seedDwell(3, { site: "comic.test", url: "https://comic.test/stay", page: "https://comic.test/stay", since: now - 60000, shownAt: now - 1000, lastSeen: now });
  await b.exposed.tickCheckIn();
  assert.strictEqual(b.known.get(3).url, "https://comic.test/stay");
  assert.strictEqual(b.store["checkin:3"], undefined);

  const lost = boot();
  await settle(lost);
  await send(lost, { cmd: "popup-status" });
  lost.known.set(4, { id: 4, active: true, url: CHECKIN + "4", title: "Check-in", windowId: 1 });
  lost.store["checkin:4"] = { url: "https://comic.test/reload", title: "Reload" };
  await lost.exposed.tickCheckIn();
  assert.strictEqual(lost.known.get(4).url, CHECKIN + "4", "a saved prompt stays up after the dwell is lost");
  assert.ok(lost.store["checkin:4"]);
});

test("closing the check-in tab drops its saved page", async () => {
  const b = boot();
  await settle(b);
  b.known.set(5, { id: 5, url: CHECKIN + "5", windowId: 1 });
  b.store["checkin:5"] = { url: "https://comic.test/x", title: "X" };
  await b.removeTab(5);
  await new Promise(r => setTimeout(r, 20));
  assert.strictEqual(b.store["checkin:5"], undefined);
});

test("a due check-in always asks, even at the strike limit; the next No starts the session", async () => {
  const b = boot();
  await settle(b);
  await send(b, { cmd: "popup-status" });
  b.store.prefs.strikeLimit = 2;
  b.store.checkinStrikes = { count: 2, session: 0 };
  const a = { id: 1, url: "https://comic.test/a", title: "A", windowId: 1 };
  const c = { id: 2, url: "https://comic.test/b", title: "B", windowId: 1 };
  b.known.set(1, a);
  b.known.set(2, c);
  assert.strictEqual(await b.exposed.presentCheckIn(a, {}, a.url, a.title), "shown");
  assert.strictEqual(await b.exposed.presentCheckIn(c, {}, c.url, c.title), "shown");
  assert.ok(!b.store.watch || !b.store.watch.active, "no session before an answer");
  b.known.set(1, { id: 1, url: CHECKIN + "1", title: "Check-in", windowId: 1 });
  b.store["checkin:1"] = { url: "https://comic.test/a", title: a.title };
  await send(b, { cmd: "checkin-answer", answer: "no" }, { tab: { id: 1 } });
  assert.strictEqual(b.store.watch.active, true);
  assert.strictEqual((b.store.checkinStrikes || {}).count || 0, 0);
});

test("a drifted AI chat does not raise a check-in during a focus session", async () => {
  const now = Date.now();
  const b = boot({
    store: {
      watch: { active: true, startedAt: now - 1000, endsAt: now + 60 * 60000, patterns: [], exceptions: [], similar: true, recent: [] },
      prefs: { level: "thorough", checkInOn: true, checkInMinutes: 1, followUpMinutes: 1, aiChatCheckOn: true, aiChatCheckMinutes: 1, strikeLimit: 2, defaultMinutes: 15 }
    }
  });
  await settle(b);
  await send(b, { cmd: "popup-status" });
  b.known.set(8, { id: 8, active: true, url: "https://chatgpt.com/c/1", title: "television episode recap", windowId: 1 });
  await b.exposed.tickChatScreen();
  assert.ok(!b.updated.some(u => /checkin\.html/.test(String(u.info && u.info.url))));
  assert.strictEqual(b.store.checkinStrikes, undefined);
});

test("Yes on one tab is not asked again on a new tab of the same site", () => {
  const now = 5_000_000;
  const sib = { site: "comic.test", since: now - 50000, lastSeen: now - 1000, answered: "yes", shownAt: now - 10000 };
  const d = W.stepCheckInDwell(null, {
    site: "comic.test", page: "https://comic.test/2", url: "https://comic.test/2", host: "comic.test", now, sibling: sib
  }).dwell;
  assert.strictEqual(W.checkInPlan(now, d, prefs()).action, "idle");
});

test("the check-in page sends only yes and no and does not render a stored title", () => {
  const html = fs.readFileSync(path.join(EXT, "checkin.html"), "utf8");
  const js = fs.readFileSync(path.join(EXT, "checkin.js"), "utf8");
  assert.match(html, /data-answer="yes"/);
  assert.match(html, /data-answer="no"/);
  assert.doesNotMatch(html, /innerHTML/);
  assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|document\.write/);
  assert.match(js, /answer !== "yes" && answer !== "no"|btn\.disabled = false/);
});

test("no response to a check-in adds a strike; Yes on an on-track site adds none and starts no session", async () => {
  const now = Date.now();
  const b = boot({ store: { prefs: { level: "thorough", checkInOn: true, checkInMinutes: 10, followUpMinutes: 5, strikeLimit: 2, defaultMinutes: 15 } } });
  await settle(b);
  await send(b, { cmd: "popup-status" });
  b.known.set(3, { id: 3, active: true, url: CHECKIN + "3", title: "Check-in", windowId: 1 });
  b.store["checkin:3"] = { url: "https://comic.test/stay", title: "Stay" };
  b.exposed.seedDwell(3, { site: "comic.test", url: "https://comic.test/stay", page: "https://comic.test/stay", since: now - 20 * 60000,
                           shownAt: now - 6 * 60000, answered: "", lastSeen: now });
  await b.exposed.tickCheckIn();
  assert.strictEqual((b.store.checkinStrikes || {}).count, 1, "ignored check-in is a strike");

  b.store.checkinStrikes = { count: 2, session: 0 };
  b.known.set(4, { id: 4, url: CHECKIN + "4", title: "Check-in", windowId: 1, active: true });
  b.store["checkin:4"] = { url: "https://arxiv.test/paper", title: "Paper" };
  const yes = await send(b, { cmd: "checkin-answer", answer: "yes" }, { tab: { id: 4 } });
  assert.strictEqual(yes.ok, true);
  assert.strictEqual(b.store.checkinStrikes.count, 2);
  assert.ok(!b.store.watch.active, "Yes never starts a session");
});

test("a second No click spends no extra strike", async () => {
  const b = boot();
  await settle(b);
  await send(b, { cmd: "popup-status" });
  b.known.set(4, { id: 4, url: CHECKIN + "4", title: "Check-in", windowId: 1 });
  b.store["checkin:4"] = { url: "https://comic.test/1", title: "Comic" };
  const first = await send(b, { cmd: "checkin-answer", answer: "no" }, { tab: { id: 4 } });
  assert.strictEqual(first.ok, true);
  assert.strictEqual(b.store.checkinStrikes.count, 1);
  b.known.set(4, { id: 4, url: CHECKIN + "4", title: "Check-in", windowId: 1 });
  const second = await send(b, { cmd: "checkin-answer", answer: "no" }, { tab: { id: 4 } });
  assert.strictEqual(second.ok, false);
  assert.strictEqual(b.store.checkinStrikes.count, 1);
});

test("dwell survives a background reload so a due check-in is not lost", async () => {
  const now = Date.now();
  const b = boot();
  await settle(b);
  await send(b, { cmd: "popup-status" });
  b.store.checkinDwell = {
    3: { site: "comic.test", url: "https://comic.test/stay", page: "https://comic.test/stay", host: "comic.test",
         since: now - 11 * 60000, lastSeen: now - 1000, askedAt: now - 25000, askedPage: "https://comic.test/stay",
         verdict: { decision: "close", confidence: 0.95 }, verdictPage: "https://comic.test/stay", verdictAt: now - 20000,
         shownAt: 0, answered: "", followSince: 0, followShown: false }
  };
  b.known.set(3, { id: 3, active: true, url: "https://comic.test/stay", title: "Stay", windowId: 1 });
  await b.exposed.tickCheckIn();
  assert.match(String(wentTo(b, 3) || b.known.get(3).url), /checkin\.html/);
});

test("idle pauses check-ins and a long idle starts the stay over", async () => {
  const b = boot();
  await settle(b);
  await send(b, { cmd: "popup-status" });
  const now = Date.now();
  b.exposed.seedDwell(3, { site: "comic.test", url: "https://comic.test/stay", page: "https://comic.test/stay",
                           since: now - 11 * 60000, lastSeen: now, shownAt: 0, answered: "",
                           askedAt: now - 25000, askedPage: "https://comic.test/stay",
                           verdict: { decision: "close", confidence: 0.95 }, verdictPage: "https://comic.test/stay", verdictAt: now - 20000 });
  b.known.set(3, { id: 3, active: true, url: "https://comic.test/stay", title: "Stay", windowId: 1 });
  b.idleState = "idle";
  await b.exposed.noteIdleState("idle");
  await b.exposed.tickCheckIn();
  assert.strictEqual(wentTo(b, 3), undefined, "no prompt while the computer is idle");
  b.idleState = "active";
  await b.exposed.noteIdleState("active");
  await b.exposed.tickCheckIn();
  assert.match(String(wentTo(b, 3) || ""), /checkin\.html/, "the due prompt shows after a short idle");
});

test("saved I'll take my breaks myself migrates to quiet Autopilot", async () => {
  const b = boot({ store: { prefs: { level: "balanced", breakStyle: "self", autopilotMode: "off" } } });
  await settle(b);
  await send(b, { cmd: "popup-status" });
  assert.strictEqual(b.store.prefs.breakStyle, "autopilot");
  assert.strictEqual(b.store.prefs.autopilotMode, "quiet");
});

test("a session dismisses an open check-in without a strike, and a new session resets strikes", async () => {
  const now = Date.now();
  const b = boot();
  await settle(b);
  await send(b, { cmd: "popup-status" });
  b.store.checkinStrikes = { count: 2, session: 0 };
  b.known.set(3, { id: 3, active: true, url: CHECKIN + "3", title: "Check-in", windowId: 1 });
  b.store["checkin:3"] = { url: "https://comic.test/stay", title: "Stay" };
  b.store.checkinDwell = { 3: { site: "comic.test", url: "https://comic.test/stay", shownAt: now, answered: "" } };
  b.store.watch = { active: true, startedAt: now, endsAt: now + 30 * 60000, patterns: ["reddit.com"], exceptions: [], similar: true, recent: [] };
  await send(b, { cmd: "popup-status" });
  await b.exposed.tickCheckIn();
  assert.strictEqual(b.known.get(3).url, "https://comic.test/stay", "session returns the check-in page");
  assert.strictEqual((b.store.checkinStrikes || {}).count || 0, 0, "a new session resets strikes");
  assert.strictEqual(b.store.checkinDwell, undefined, "pending dwell is cleared for the session");
});

test("a due check-in does not fire while a focus session is running", async () => {
  const now = Date.now();
  const b = boot();
  await settle(b);
  b.store.watch = { active: true, startedAt: now - 1000, endsAt: now + 30 * 60000, patterns: [], exceptions: [], similar: true, recent: [] };
  await send(b, { cmd: "popup-status" });
  b.known.set(3, { id: 3, active: true, url: "https://comic.test/stay", title: "Stay", windowId: 1 });
  b.exposed.seedDwell(3, { site: "comic.test", url: "https://comic.test/stay", page: "https://comic.test/stay",
                           since: now - 20 * 60000, lastSeen: now, shownAt: 0, answered: "",
                           verdict: { decision: "close", confidence: 0.95 }, verdictPage: "https://comic.test/stay", verdictAt: now });
  await b.exposed.tickCheckIn();
  assert.strictEqual(wentTo(b, 3), undefined);
  assert.strictEqual((b.store.checkinStrikes || {}).count || 0, 0);
});

test("idle while a check-in is due spends no strike", async () => {
  const now = Date.now();
  const b = boot({ store: { prefs: { level: "thorough", checkInOn: true, checkInMinutes: 10, followUpMinutes: 5, strikeLimit: 2, defaultMinutes: 15 } } });
  await settle(b);
  b.known.set(3, { id: 3, active: true, url: CHECKIN + "3", title: "Check-in", windowId: 1 });
  b.store["checkin:3"] = { url: "https://comic.test/stay", title: "Stay" };
  b.exposed.seedDwell(3, { site: "comic.test", url: "https://comic.test/stay", page: "https://comic.test/stay",
                           since: now - 20 * 60000, shownAt: now - 6 * 60000, answered: "", lastSeen: now });
  b.idleState = "idle";
  await b.exposed.noteIdleState("idle");
  await b.exposed.tickCheckIn();
  assert.strictEqual((b.store.checkinStrikes || {}).count || 0, 0);
  assert.strictEqual(b.known.get(3).url, CHECKIN + "3", "the prompt stays up while idle");
});

test("a restored check-in finds its prompt after the tab id changes", async () => {
  const b = boot();
  await settle(b);
  await send(b, { cmd: "popup-status" });
  b.known.set(3, { id: 3, active: true, url: CHECKIN + "3", title: "Check-in", windowId: 1 });
  b.store["checkin:3"] = { url: "https://comic.test/stay", title: "Stay" };
  b.exposed.seedDwell(3, { site: "comic.test", url: "https://comic.test/stay", page: "https://comic.test/stay",
                           since: Date.now() - 60000, shownAt: Date.now(), answered: "", lastSeen: Date.now() });
  b.known.delete(3);
  await b.removeTab(3);
  await new Promise(r => setTimeout(r, 20));
  b.known.set(9, { id: 9, active: true, url: CHECKIN + "3", title: "Check-in", windowId: 1 });
  await b.exposed.tickCheckIn();
  assert.strictEqual(b.store["checkin:9"] && b.store["checkin:9"].url, "https://comic.test/stay");
  const yes = await send(b, { cmd: "checkin-answer", answer: "yes" }, { tab: { id: 9 } });
  assert.strictEqual(yes.ok, true, JSON.stringify(yes));
  assert.strictEqual(wentTo(b, 9), "https://comic.test/stay");
  assert.strictEqual((b.store.checkinStrikes || {}).count || 0, 0);
});

test("a clock that jumps backward does not hide a due check-in forever", async () => {
  const now = Date.now();
  const b = boot();
  await settle(b);
  b.known.set(3, { id: 3, active: true, url: "https://comic.test/stay", title: "Stay", windowId: 1 });
  b.exposed.seedDwell(3, { site: "comic.test", url: "https://comic.test/stay", page: "https://comic.test/stay",
                           since: now - 11 * 60000, lastSeen: now + 60 * 60000, shownAt: 0, answered: "",
                           askedAt: now - 25000, askedPage: "https://comic.test/stay",
                           verdict: { decision: "close", confidence: 0.95 }, verdictPage: "https://comic.test/stay", verdictAt: now - 20000 });
  await b.exposed.tickCheckIn();
  assert.match(String(wentTo(b, 3) || ""), /checkin\.html/);
});

test("Yes returns the tab before a silent native host answers", async () => {
  const b = boot({ hostSilent: true });
  await settle(b);
  await send(b, { cmd: "popup-status" });
  b.known.set(4, { id: 4, url: CHECKIN + "4", title: "Check-in", windowId: 1, active: true });
  b.store["checkin:4"] = { url: "https://comic.test/1", title: "Comic" };
  const started = Date.now();
  send(b, { cmd: "checkin-answer", answer: "yes" }, { tab: { id: 4 } });
  while (Date.now() - started < 400 && wentTo(b, 4) !== "https://comic.test/1") {
    await new Promise(r => setTimeout(r, 10));
  }
  assert.ok(Date.now() - started < 400, "Yes must return the tab before the host answers");
  assert.strictEqual(wentTo(b, 4), "https://comic.test/1");
  assert.strictEqual((b.store.checkinStrikes || {}).count || 0, 0);
});

test("the strike limit keeps the quiet interrupt instead of returning to the page", async () => {
  const b = boot();
  await settle(b);
  await send(b, { cmd: "popup-status" });
  b.store.prefs.strikeLimit = 1;
  b.store.checkinStrikes = { count: 1, session: 0 };
  b.known.set(4, { id: 4, url: CHECKIN + "4", title: "Check-in", windowId: 1, active: true });
  b.store["checkin:4"] = { url: "https://comic.test/1", title: "Comic" };
  const no = await send(b, { cmd: "checkin-answer", answer: "no" }, { tab: { id: 4 } });
  assert.strictEqual(no.ok, true, JSON.stringify(no));
  assert.match(String(b.known.get(4).url || ""), /message\.html/, "the interrupt stays on the tab");
  assert.ok(b.known.get(4), "the tab is not closed by returning to the blocked page");
  assert.strictEqual(b.store.watch.active, true);

  const ignored = boot({
    store: { prefs: { level: "thorough", checkInOn: true, checkInMinutes: 10, followUpMinutes: 5, strikeLimit: 1, defaultMinutes: 15 } }
  });
  await settle(ignored);
  await send(ignored, { cmd: "popup-status" });
  ignored.store.checkinStrikes = { count: 1, session: 0 };
  const now = Date.now();
  ignored.known.set(6, { id: 6, active: true, url: CHECKIN + "6", title: "Check-in", windowId: 1 });
  ignored.store["checkin:6"] = { url: "https://comic.test/stay", title: "Stay" };
  ignored.exposed.seedDwell(6, { site: "comic.test", url: "https://comic.test/stay", page: "https://comic.test/stay",
                                 since: now - 20 * 60000, shownAt: now - 6 * 60000, answered: "", lastSeen: now });
  await ignored.exposed.tickCheckIn();
  assert.match(String(ignored.known.get(6).url || ""), /message\.html/, "an ignored prompt at the limit keeps the interrupt");
  assert.strictEqual(ignored.store.watch.active, true);
});

test("a reload reopens a check-in whose extension tab was closed", async () => {
  const b = boot();
  await settle(b);
  await send(b, { cmd: "popup-status" });
  b.store.checkinStrikes = { count: 1, session: 0 };
  b.store["checkin:3"] = { url: "https://comic.test/stay", title: "Stay" };
  await b.exposed.tickCheckIn();
  const open = [...b.known.values()].find(t => /checkin\.html/.test(t.url || ""));
  assert.ok(open, "the pending prompt is shown again after the tab is gone");
  const key = "checkin:" + open.id;
  assert.strictEqual(b.store[key] && b.store[key].url, "https://comic.test/stay");
  assert.strictEqual(b.store.checkinStrikes.count, 1, "recovery does not spend or clear strikes");
  const yes = await send(b, { cmd: "checkin-answer", answer: "yes" }, { tab: { id: open.id } });
  assert.strictEqual(yes.ok, true, JSON.stringify(yes));
  assert.strictEqual(wentTo(b, open.id), "https://comic.test/stay");
  assert.strictEqual(b.store.checkinStrikes.count, 1);
});

test("idle queryState blocks a new prompt and an unanswered strike", async () => {
  const now = Date.now();
  const b = boot({
    store: { prefs: { level: "thorough", checkInOn: true, checkInMinutes: 10, followUpMinutes: 5, strikeLimit: 2, defaultMinutes: 15 } }
  });
  await settle(b);
  await send(b, { cmd: "popup-status" });
  b.idleState = "idle";
  b.known.set(3, { id: 3, active: true, url: "https://comic.test/stay", title: "Stay", windowId: 1 });
  b.exposed.seedDwell(3, { site: "comic.test", url: "https://comic.test/stay", page: "https://comic.test/stay",
                           since: now - 11 * 60000, lastSeen: now, shownAt: 0, answered: "",
                           askedAt: now - 25000, askedPage: "https://comic.test/stay",
                           verdict: { decision: "close", confidence: 0.95 }, verdictPage: "https://comic.test/stay", verdictAt: now - 20000 });
  await b.exposed.tickCheckIn();
  assert.strictEqual(wentTo(b, 3), undefined, "a due prompt does not open while idle");
  assert.strictEqual((b.store.checkinStrikes || {}).count || 0, 0);

  b.known.set(5, { id: 5, active: true, url: CHECKIN + "5", title: "Check-in", windowId: 1 });
  b.store["checkin:5"] = { url: "https://comic.test/stay", title: "Stay" };
  b.exposed.seedDwell(5, { site: "comic.test", url: "https://comic.test/stay", page: "https://comic.test/stay",
                           since: now - 20 * 60000, shownAt: now - 6 * 60000, answered: "", lastSeen: now });
  await b.exposed.tickCheckIn();
  assert.strictEqual((b.store.checkinStrikes || {}).count || 0, 0, "silence while idle is not a strike");
  assert.strictEqual(b.known.get(5).url, CHECKIN + "5");
});

test("session restore waits for the check-in URL and does not open a second prompt", async () => {
  const b = boot();
  await settle(b);
  await send(b, { cmd: "popup-status" });
  b.store.checkinStrikes = { count: 1, session: 0 };
  b.store["checkin:6"] = { url: "https://comic.test/stay", title: "Stay" };
  b.known.set(6, { id: 6, active: true, url: "", status: "loading", windowId: 1 });
  await b.exposed.tickCheckIn();
  assert.strictEqual(b.store["checkin:6"] && b.store["checkin:6"].url, "https://comic.test/stay", "the saved prompt stays until the restored tab has a URL");
  assert.strictEqual([...b.known.values()].filter(t => /checkin\.html/.test(t.url || "")).length, 0);
  assert.strictEqual(b.known.size, 1, "restore must not open a second tab while the URL is still empty");

  const restored = b.known.get(6);
  restored.url = CHECKIN + "6";
  restored.status = "complete";
  for (const fn of b.updatedListeners) await fn(6, { url: restored.url, status: "complete" }, Object.assign({}, restored));
  await new Promise(r => setTimeout(r, 30));
  await b.exposed.tickCheckIn();
  const open = [...b.known.values()].filter(t => /checkin\.html/.test(t.url || ""));
  assert.strictEqual(open.length, 1, "only the restored check-in tab stays open");
  assert.strictEqual(open[0].id, 6);
  const yes = await send(b, { cmd: "checkin-answer", answer: "yes" }, { tab: { id: 6 } });
  assert.strictEqual(yes.ok, true, JSON.stringify(yes));
  assert.strictEqual(wentTo(b, 6), "https://comic.test/stay");
  assert.strictEqual(b.store.checkinStrikes.count, 1);
});

test("a restored check-in with a stale tab id still answers, and an extra prompt is closed", async () => {
  const b = boot();
  await settle(b);
  await send(b, { cmd: "popup-status" });
  b.store["checkin:6"] = { url: "https://comic.test/stay", title: "Stay" };
  b.known.set(4, { id: 4, active: true, url: "", status: "loading", windowId: 1 });
  await b.exposed.tickCheckIn();
  assert.ok(b.store["checkin:6"], "recovery waits while the restored tab URL is empty");

  b.known.set(4, { id: 4, active: true, url: CHECKIN + "6", status: "complete", title: "Check-in", windowId: 1 });
  b.known.set(8, { id: 8, active: false, url: CHECKIN + "8", status: "complete", title: "Check-in", windowId: 1 });
  b.store["checkin:8"] = { url: "https://comic.test/stay", title: "Stay" };
  await b.exposed.tickCheckIn();
  const open = [...b.known.values()].filter(t => /checkin\.html/.test(t.url || ""));
  assert.strictEqual(open.length, 1, JSON.stringify(open));
  assert.strictEqual(open[0].id, 4, "the restored tab is kept");
  assert.strictEqual(b.store["checkin:4"] && b.store["checkin:4"].url, "https://comic.test/stay");
  const yes = await send(b, { cmd: "checkin-answer", answer: "yes" }, { tab: { id: 4 } });
  assert.strictEqual(yes.ok, true, JSON.stringify(yes));
  assert.strictEqual(wentTo(b, 4), "https://comic.test/stay");
  assert.strictEqual((b.store.checkinStrikes || {}).count || 0, 0);
});

test("a watch that ended while the browser was closed is cleared on the next wake", async () => {
  const now = Date.now();
  const b = boot({
    store: { watch: { active: true, startedAt: now - 120 * 60000, endsAt: now - 1000, patterns: ["reddit.com"], exceptions: [], similar: true, recent: [], notified: false } }
  });
  await settle(b);
  const st = await send(b, { cmd: "popup-status" });
  assert.strictEqual(st.active, false);
  assert.strictEqual(b.store.watch.active, false);
});
