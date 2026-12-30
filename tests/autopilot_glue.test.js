"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const EXT = path.join(__dirname, "..", "extension");
const OB = require("../extension/onboarding-logic.js");
const COPY = require("../extension/autopilot-copy.js");

function boot(prefs) {
  const store = { prefs: Object.assign({ autopilotMode: "loud", autopilotDrift: "medium" }, prefs) };
  const created = [], icons = [];
  let idleListener = null;
  const browser = {
    storage: { local: { get: async k => ({ [k]: store[k] }), set: async o => { Object.assign(store, JSON.parse(JSON.stringify(o))); } } },
    runtime: { getURL: p => "moz-extension://lumi/" + p, onMessage: { addListener() {} } },
    tabs: { query: async () => created.filter(c => !c.closed), create: async o => { created.push(o); return o; }, update: async () => ({}) },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    idle: { setDetectionInterval() {}, onStateChanged: { addListener(fn) { idleListener = fn; } } }
  };
  const sb = { browser, console, Date, Math, setTimeout, clearTimeout, globalThis: null };
  sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(EXT, "watch-logic.js"), "utf8"), sb);
  vm.runInContext(`var W = globalThis.LumiWatch || globalThis.WatchLogic; var watchCache = null;
    async function loadPrefs() { return (await browser.storage.local.get("prefs")).prefs || {}; }
    async function savePrefs(p) { await browser.storage.local.set({ prefs: p }); }
    var toolbarCalls = 0; function updateToolbar() { toolbarCalls++; }`, sb);
  for (const f of ["autopilot-logic.js", "moods-logic.js", "bg-bus.js", "autopilot.js", "bg-moods.js"]) vm.runInContext(fs.readFileSync(path.join(EXT, f), "utf8"), sb, { filename: f });
  if (!sb.W) sb.W = { isActive: (st, now) => !!(st && st.active && now < st.endsAt) };
  return { sb, store, created, icons, idle: s => idleListener(s) };
}
const MIN = 60000;

test("autopilot glue: loud mode offers a break when due, the break earns fp, and the clock restarts", async () => {
  const b = boot();
  const t0 = Date.parse("2027-01-05T14:00:00");
  b.sb.watchCache = { active: true, startedAt: t0, endsAt: t0 + 180 * MIN };
  let st = await b.sb.autopilotTick(t0);
  assert.strictEqual(st.running, true);
  assert.strictEqual(JSON.stringify(st.plan), JSON.stringify({ work: 50, rest: 10, source: "starting" }));
  st = await b.sb.autopilotTick(t0 + 49 * MIN);
  assert.strictEqual(st.pending, null);
  assert.strictEqual(b.created.length, 0);
  st = await b.sb.autopilotTick(t0 + 50 * MIN);
  assert.strictEqual(st.pending.reason, "due");
  assert.match(b.created[0].url, /autopilot-break\.html$/);
  assert.ok(b.sb.autopilotIconOverride(), "Lumi turns white");
  await b.sb.autopilotTakeBreak(t0 + 51 * MIN);
  // Away from the computer for the whole break (idle reported 60 s after leaving).
  b.sb.Date = Date;
  const realNow = Date.now;
  try {
    Date.now = () => t0 + 52 * MIN; b.idle("idle");
    Date.now = () => t0 + 61 * MIN; b.idle("active");
  } finally { Date.now = realNow; }
  st = await b.sb.autopilotTick(t0 + 62 * MIN);
  assert.ok(!st.onBreak, "break over");
  assert.ok(st.lastBreak.real && st.lastBreak.fp > 0, JSON.stringify(st.lastBreak));
  assert.strictEqual(st.minutesIn, 0);
  assert.strictEqual(b.sb.autopilotIconOverride(), null, "colour back");
  assert.ok(b.store.autopilot.fp.total > 900, "an interval is a big number: " + b.store.autopilot.fp.total);
});

test("autopilot glue: quiet mode opens no tab; skip clears the offer; short blocks and Off do nothing", async () => {
  const b = boot({ autopilotMode: "quiet" });
  const t0 = Date.parse("2027-01-05T14:00:00");
  b.sb.watchCache = { active: true, startedAt: t0, endsAt: t0 + 120 * MIN };
  await b.sb.autopilotTick(t0);
  const st = await b.sb.autopilotTick(t0 + 50 * MIN);
  assert.strictEqual(st.pending.reason, "due");
  assert.strictEqual(b.created.length, 0);
  assert.strictEqual((await b.sb.autopilotSkip(t0 + 50 * MIN)).pending, null);
  const s = boot({ autopilotMode: "loud" });
  s.sb.watchCache = { active: true, startedAt: t0, endsAt: t0 + 30 * MIN };
  assert.strictEqual((await s.sb.autopilotTick(t0 + 29 * MIN)).running, false, "30-minute block: no breaks");
  const off = boot({ autopilotMode: "off" });
  off.sb.watchCache = { active: true, startedAt: t0, endsAt: t0 + 180 * MIN };
  assert.strictEqual((await off.sb.autopilotTick(t0 + 60 * MIN)).mode, "off");
});

test("autopilot glue: attempts bunching up after a while suggest an early break", async () => {
  const b = boot({ autopilotMode: "quiet" });
  const t0 = Date.now() - 40 * MIN;
  b.sb.watchCache = { active: true, startedAt: t0, endsAt: t0 + 180 * MIN };
  await b.sb.autopilotTick(t0);
  b.sb.autopilotNoteAttempt(1);
  b.sb.autopilotNoteAttempt(1);
  const st = await b.sb.autopilotTick(Date.now());
  assert.strictEqual(st.pending && st.pending.reason, "fading");
});

test("autopilot words: warm, short, one physical action, no banned words", () => {
  const lines = [];
  for (const k of ["due", "fading", "again", "onBreak", "back"]) lines.push(COPY[k].title, COPY[k].line);
  lines.push(COPY.take(10), COPY.skip, COPY.popupOffer, COPY.popupOfferRhythm, COPY.popupOnBreak, COPY.dueRhythm.title, COPY.dueRhythm.line);
  for (const l of lines) {
    assert.ok(l.split(/\s+/).length < 25, l);
    assert.ok(!OB.BANNED.test(l), "banned word: " + l);
    assert.ok(!/\b(lost|wasted|minutes? left|late|behind|fail)/i.test(l), l);
  }
  for (const k of ["due", "fading", "again", "onBreak"]) assert.match(COPY[k].line, /\b(stand|stretch|step|walk|roll|steps|glass|breath)/i, k);
  assert.strictEqual(COPY.popupOfferRhythm, "Your scheduled break is now!");
  assert.match(COPY.popupOffer, /Lumi suggests/);
});

test("autopilot UI: Lumi colours, gentle fade-in, no jet black", () => {
  const css = fs.readFileSync(path.join(EXT, "autopilot-break.css"), "utf8");
  for (const c of ["#1E222A", "#E5E9F0", "#A3BE8C", "#6A8CAF"]) assert.ok(css.includes(c), c);
  assert.ok(/animation: fade-in/.test(css));
  assert.ok(!/#000\b|#000000|\bblack\b/i.test(css));
  const svg = fs.readFileSync(path.join(EXT, "icons/lumi-paused.svg"), "utf8");
  assert.ok(!/#000/.test(svg));
});

test("gamer glue: a full Gamer period ends with the end screen, history and bonus; Zen stops it", async () => {
  const b = boot({ autopilotMode: "loud", moods: { gamer: true, stats: true } });
  const t0 = Date.parse("2027-01-05T14:00:00");
  b.sb.watchCache = { active: true, startedAt: t0, endsAt: t0 + 120 * MIN };
  await b.sb.autopilotTick(t0);
  let st = await b.sb.autopilotTick(t0 + 50 * MIN);
  assert.strictEqual(st.pending.reason, "due");
  assert.ok(st.gamer && st.gamer.combo >= 3, "combo shows in the status: " + JSON.stringify(st.gamer));
  await b.sb.autopilotTakeBreak(t0 + 50 * MIN);
  b.sb.apState.live.onBreak.idleFrom = t0 + 50 * MIN;
  st = await b.sb.autopilotTick(t0 + 60 * MIN);
  assert.strictEqual(st.lastBreak.perfect, true);
  b.sb.watchCache = Object.assign({}, b.sb.watchCache, { endsAt: t0 + 110 * MIN });
  st = await b.sb.autopilotTick(t0 + 111 * MIN);
  assert.strictEqual(st.running, false);
  const s = b.store.lastPeriod;
  assert.deepStrictEqual([...s.chain], ["gamer", "stats"]);
  assert.strictEqual(s.bonus.allPerfect, true);
  assert.strictEqual(s.total, s.fp + 300);
  assert.strictEqual(b.store.gamerHistory.length, 1);
  assert.ok(b.created.some(c => /period-done\.html$/.test(c.url)), "end screen opens");

  const z = boot({ autopilotMode: "loud", moods: { gamer: true, zen: true } });
  z.sb.watchCache = { active: true, startedAt: t0, endsAt: t0 + 120 * MIN };
  assert.strictEqual((await z.sb.autopilotTick(t0 + 50 * MIN)).mode, "off", "Zen pauses Autopilot");
  const k = boot({ autopilotMode: "loud", moods: { gamer: true, zen: true, zenKeepAutopilot: true } });
  k.sb.watchCache = { active: true, startedAt: t0, endsAt: t0 + 120 * MIN };
  await k.sb.autopilotTick(t0);
  st = await k.sb.autopilotTick(t0 + 50 * MIN);
  assert.strictEqual(st.pending.reason, "due", "Zen with Keep Autopilot still offers breaks");
  assert.strictEqual(st.gamer, undefined, "but no Gamer panel");
});
