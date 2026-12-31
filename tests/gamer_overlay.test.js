"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const Logic = require("../extension/gamer-overlay-logic.js");
const M = require("../extension/moods-logic.js");

const EXT = path.join(__dirname, "..", "extension");
const read = f => fs.readFileSync(path.join(EXT, f), "utf8");

function readyCtx(extra) {
  return Object.assign({
    ready: true, gamer: true, setting: true, combo: 7, workStretch: true,
    onBreak: false, idle: false, ownPage: false, checkIn: false, breakScreen: false,
    httpPage: true, tabId: 2, url: "https://videos.example/watch", workTabId: 1,
    reducedMotion: false, reason: "checkin-no"
  }, extra || {});
}

test("shipped flag: hurry-up stays off, same as Budget", () => {
  assert.strictEqual(M.HURRY_UP_READY, false);
  assert.strictEqual(M.BUDGET_READY, false);
  assert.match(read("moods-logic.js"), /HURRY_UP_READY = false/);
  assert.match(read("options.html"), /id="gamer-hurry-row" hidden/);
  assert.match(read("options.js"), /LumiMoods\.HURRY_UP_READY/);
});

test("state machine: flag off, setting off, and plain Lumi do nothing", () => {
  const idle = Logic.idleState();
  assert.strictEqual(Logic.trigger(idle, readyCtx({ ready: false }), 0).phase, "idle");
  assert.strictEqual(Logic.trigger(idle, readyCtx({ setting: false }), 0).phase, "idle");
  assert.strictEqual(Logic.trigger(idle, readyCtx({ gamer: false }), 0).phase, "idle");
  assert.strictEqual(Logic.trigger(idle, readyCtx({ combo: 0 }), 0).phase, "idle");
  assert.strictEqual(Logic.trigger(idle, readyCtx({ idle: true }), 0).phase, "idle");
  assert.strictEqual(Logic.trigger(idle, readyCtx({ checkIn: true }), 0).phase, "idle");
  assert.strictEqual(Logic.trigger(idle, readyCtx({ ownPage: true, httpPage: false }), 0).phase, "idle");
  assert.strictEqual(Logic.trigger(idle, readyCtx({ onBreak: true }), 0).phase, "idle");
});

test("state machine: trigger, follow across tabs, recover and keep combo", () => {
  let s = Logic.trigger(Logic.idleState(), readyCtx(), 1000);
  assert.strictEqual(s.phase, "countdown");
  assert.strictEqual(s.combo, 7);
  s = Logic.follow(s, { tabId: 3, url: "https://other.example/", work: false }, 2000);
  assert.strictEqual(s.phase, "countdown");
  assert.strictEqual(s.tabId, 3);
  assert.ok(Logic.remainingMs(s, 2000) > 8000);
  s = Logic.follow(s, { tabId: 1, url: "https://notes.example/", work: true }, 4000);
  assert.strictEqual(s.phase, "recovered");
  assert.strictEqual(s.combo, 7);
  const snap = Logic.snapshot(s, 4100);
  assert.strictEqual(snap.visual, "ok");
  s = Logic.tick(s, 4000 + Logic.RECOVER_MS + Logic.FADE_MS);
  assert.strictEqual(s.phase, "idle");
});

test("state machine: time running out loses the combo", () => {
  let s = Logic.trigger(Logic.idleState(), readyCtx(), 0);
  s = Logic.tick(s, 9999);
  assert.strictEqual(s.phase, "countdown");
  assert.strictEqual(Logic.visualPhase(s, 8000), "urgent");
  s = Logic.tick(s, 10000);
  assert.strictEqual(s.phase, "lost");
  assert.strictEqual(Logic.dismissLost(s, 11000).phase, "lost");
  assert.strictEqual(Logic.dismissLost(s, 12000).phase, "idle");
});

test("state machine: reduced motion keeps a static urgent look", () => {
  const s = Logic.trigger(Logic.idleState(), readyCtx({ reducedMotion: true }), 0);
  assert.strictEqual(s.reducedMotion, true);
  assert.strictEqual(Logic.visualPhase(s, 1000), "reduced");
  assert.strictEqual(Logic.snapshot(s, 1000).reducedMotion, true);
});

test("gamer combo reset starts the live combo over without rewriting past beats", () => {
  const plan = { work: 50, rest: 10 };
  const judged = M.judgeSession([{ rec: { length: 50 }, plan }], { live: true });
  assert.ok(judged.combo >= 1, JSON.stringify(judged));
  assert.strictEqual(M.comboAfterReset(judged, judged.beats), 0);
  const later = M.judgeSession([{ rec: { length: 50 }, plan }, { rec: { length: 20 }, plan }], { live: true });
  const reset = M.comboAfterReset(later, judged.beats);
  assert.ok(reset >= 1);
  assert.ok(reset < later.combo);
});

function bootOverlay(opts) {
  opts = opts || {};
  const store = {
    prefs: Object.assign({
      moods: { gamer: true }, autopilotMode: "quiet", hurryUpCountdown: true
    }, opts.prefs || {})
  };
  const tabs = opts.tabs || [
    { id: 1, url: "https://notes.example/work", active: false },
    { id: 2, url: "https://videos.example/watch", active: true }
  ];
  const painted = [];
  const browser = {
    storage: { local: { get: async k => ({ [k]: store[k] }), set: async o => Object.assign(store, o), remove: async k => { delete store[k]; } } },
    runtime: {
      getURL: p => "moz-extension://lumi/" + p,
      onMessage: { addListener(fn) { browser._onMessage = fn; } },
      sendMessage: async () => ({})
    },
    tabs: {
      query: async q => {
        if (q && q.active) return tabs.filter(t => t.active);
        return tabs.slice();
      },
      get: async id => tabs.find(t => t.id === id),
      executeScript: async (id) => { painted.push(id); return [true]; },
      sendMessage: async () => ({}),
      onActivated: { addListener() {} },
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} }
    },
    idle: { queryState: async () => opts.idle || "active" }
  };
  const sb = {
    browser, console, Date, Math, setTimeout, clearTimeout, setInterval, clearInterval,
    URL, Promise, globalThis: null
  };
  sb.globalThis = sb;
  vm.createContext(sb);
  for (const f of ["watch-logic.js", "autopilot-logic.js", "moods-logic.js", "bg-bus.js", "bg-prefs.js", "gamer-overlay-logic.js"]) {
    vm.runInContext(read(f), sb, { filename: f });
  }
  sb.LumiMoods.HURRY_UP_READY = opts.ready === true;
  sb.LUMI_HURRY_UP_READY = opts.ready === true;
  sb.LumiBreaks = {
    sessionSnapshot: () => ({
      session: { stretches: [{ rec: { length: 50 }, plan: { work: 50, rest: 10 } }], workType: "screen", startedAt: 1, breaks: [], fp: 0 },
      partial: [{ rec: { length: 10 }, plan: { work: 50, rest: 10 } }],
      gamerFull: true
    }),
    live: () => ({ onBreak: !!opts.onBreak })
  };
  let reset = 0;
  sb.LumiMoodsGlue = {
    liveCombo: j => j.combo,
    resetCombo: async () => { reset += 1; return { combo: 0 }; }
  };
  vm.runInContext(read("gamer-overlay.js"), sb, { filename: "gamer-overlay.js" });
  return { sb, store, tabs, painted, resets: () => reset };
}

test("overlay glue: flag off never triggers, even with Gamer and the setting on", async () => {
  const b = bootOverlay({ ready: false });
  b.sb.LumiBus.emit("checkin-answered", { focused: false });
  await new Promise(r => setTimeout(r, 20));
  assert.strictEqual(b.sb.LumiGamerOverlay.state().phase, "idle");
  assert.deepStrictEqual(b.painted, []);
  b.sb.LumiGamerOverlay.resetForTest();
});

test("overlay glue: injected flag on, check-in No starts the countdown", async () => {
  const b = bootOverlay({ ready: true });
  b.sb.LumiGamerOverlay.setWorkTabForTest(1);
  await b.sb.LumiGamerOverlay.triggerForTest(b.tabs[1], "checkin-no");
  assert.strictEqual(b.sb.LumiGamerOverlay.state().phase, "countdown");
  assert.ok(b.painted.includes(2));
  b.sb.LumiGamerOverlay.resetForTest();
});

test("overlay glue: setting off and plain Lumi do nothing", async () => {
  const off = bootOverlay({ ready: true, prefs: { hurryUpCountdown: false } });
  await off.sb.LumiGamerOverlay.triggerForTest(off.tabs[1], "checkin-no");
  assert.strictEqual(off.sb.LumiGamerOverlay.state().phase, "idle");
  const plain = bootOverlay({ ready: true, prefs: { moods: { gamer: false }, hurryUpCountdown: true } });
  await plain.sb.LumiGamerOverlay.triggerForTest(plain.tabs[1], "checkin-no");
  assert.strictEqual(plain.sb.LumiGamerOverlay.state().phase, "idle");
  off.sb.LumiGamerOverlay.resetForTest();
  plain.sb.LumiGamerOverlay.resetForTest();
});

test("overlay glue: landing on the work tab recovers; timeout resets combo", async () => {
  const b = bootOverlay({ ready: true });
  b.sb.LumiGamerOverlay.setWorkTabForTest(1);
  await b.sb.LumiGamerOverlay.triggerForTest(b.tabs[1], "page-judged");
  b.tabs[0].active = true; b.tabs[1].active = false;
  await b.sb.LumiGamerOverlay.landForTest(b.tabs[0]);
  assert.strictEqual(b.sb.LumiGamerOverlay.state().phase, "recovered");
  assert.strictEqual(b.resets(), 0);

  const lose = bootOverlay({ ready: true });
  lose.sb.LumiGamerOverlay.setWorkTabForTest(1);
  await lose.sb.LumiGamerOverlay.triggerForTest(lose.tabs[1], "self-report");
  lose.sb.LumiGamerOverlay.state().endsAt = Date.now() - 1;
  await lose.sb.LumiGamerOverlay.tickForTest();
  assert.strictEqual(lose.sb.LumiGamerOverlay.state().phase, "lost");
  assert.strictEqual(lose.resets(), 1);
  b.sb.LumiGamerOverlay.resetForTest();
  lose.sb.LumiGamerOverlay.resetForTest();
});

test("overlay glue: a throwing overlay does not stop check-in or blocking notices", async () => {
  const b = bootOverlay({ ready: true });
  b.sb.LumiBus.on("checkin-answered", () => { throw new Error("overlay boom"); });
  b.sb.LumiBus.on("distraction-closed", () => { throw new Error("overlay boom"); });
  let answered = 0, closed = 0;
  b.sb.LumiBus.on("checkin-answered", () => { answered += 1; });
  b.sb.LumiBus.on("distraction-closed", () => { closed += 1; });
  assert.doesNotThrow(() => b.sb.LumiBus.emit("checkin-answered", { focused: false }));
  assert.doesNotThrow(() => b.sb.LumiBus.emit("distraction-closed", { count: 1 }));
  assert.strictEqual(answered, 1);
  assert.strictEqual(closed, 1);
  b.sb.LumiGamerOverlay.resetForTest();
});

test("content script stays quiet on about pages and uses a 60% slate scrim", () => {
  const src = read("gamer-overlay-content.js");
  assert.match(src, /fill-opacity="0\.60"/);
  assert.match(src, /pointer-events:none/);
  assert.match(src, /SAVE YOUR COMBO!/);
  assert.match(src, /HURRY UP!/);
  assert.match(src, /combo saved/);
  assert.match(src, /Get back to work anyway/);
  assert.match(src, /prefers-reduced-motion/);
  assert.match(src, /about:/);
  assert.doesNotMatch(src, /#000\b|#000000/);
});
