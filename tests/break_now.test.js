"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const EXT = path.join(__dirname, "..", "extension");
const ext = f => fs.readFileSync(path.join(EXT, f), "utf8");

function boot(prefs) {
  const store = { prefs: Object.assign({ autopilotMode: "loud", autopilotDrift: "medium" }, prefs) };
  const browser = {
    storage: { local: { get: async k => ({ [k]: store[k] }), set: async o => { Object.assign(store, JSON.parse(JSON.stringify(o))); }, remove: async k => { delete store[k]; } } },
    runtime: { getURL: p => "moz-extension://lumi/" + p, onMessage: { addListener() {} } },
    tabs: { query: async () => [], create: async o => o, update: async (id, info) => ({ id, mutedInfo: { muted: !!info.muted, reason: "extension" } }), get: async id => ({ id, mutedInfo: { muted: true, reason: "extension" } }) },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    idle: { setDetectionInterval() {}, onStateChanged: { addListener() {} } }
  };
  const sb = { browser, console, Date, Math, setTimeout, clearTimeout, globalThis: null };
  sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(ext("watch-logic.js"), sb);
  vm.runInContext(`var W = globalThis.LumiWatch || globalThis.WatchLogic; var watchCache = null;
    async function loadPrefs() { return (await browser.storage.local.get("prefs")).prefs || {}; }
    async function savePrefs(p) { await browser.storage.local.set({ prefs: p }); }
    function updateToolbar() {}`, sb);
  for (const f of ["autopilot-logic.js", "moods-logic.js", "bg-bus.js", "autopilot.js", "bg-moods.js"]) vm.runInContext(ext(f), sb, { filename: f });
  if (!sb.W) sb.W = { isActive: (st, now) => !!(st && st.active && now < st.endsAt) };
  return { sb, store };
}
const MIN = 60000;

test("pause button: an early break starts the break right away, and it is not a first-offer break", async () => {
  const b = boot();
  const t0 = Date.parse("2027-01-05T14:00:00");
  b.sb.watchCache = { active: true, startedAt: t0, endsAt: t0 + 180 * MIN };
  await b.sb.autopilotTick(t0);
  const st = await b.sb.autopilotMessage({ cmd: "autopilot-break-early" });
  const s2 = await b.sb.autopilotStatus(t0 + 20 * MIN);
  assert.ok(s2.onBreak, "on a break");
  assert.ok(b.sb.apState.live.onBreak.endsAt > Date.now() - 1000, "break timer set");
  assert.strictEqual(b.sb.apState.live.onBreak.firstOffer, false, "early, unoffered break earns no PERFECT bonus");
  assert.ok(b.sb.autopilotIconOverride(), "Lumi shows paused");
  const again = await b.sb.autopilotBreakEarly(t0 + 21 * MIN);
  assert.ok(again.onBreak, "clicking again while on a break changes nothing");
});

test("pause button: does nothing when Autopilot is off", async () => {
  const b = boot({ autopilotMode: "off" });
  const t0 = Date.parse("2027-01-05T14:00:00");
  b.sb.watchCache = { active: true, startedAt: t0, endsAt: t0 + 180 * MIN };
  await b.sb.autopilotTick(t0);
  await b.sb.autopilotBreakEarly(t0 + 5 * MIN);
  assert.ok(!b.sb.apState.live || !b.sb.apState.live.onBreak);
});

test("pause button: markup is subtle, labelled, hidden by default; shown only while Autopilot/Budget run a work stretch", () => {
  const h = ext("popup.html");
  assert.match(h, /id="break-now"[^>]*hidden[^>]*aria-label="Take a break now"/);
  const j = ext("popup-autopilot.js");
  assert.match(j, /bn\.hidden = !\(st && st\.running && !st\.onBreak && st\.mode !== "off" && mo && \(mo\.effective\.autopilot \|\| mo\.effective\.budget\)\)/);
  assert.match(j, /cmd: "autopilot-break-early"/);
  assert.match(ext("popup.css"), /\.break-now \{[^}]*color: #6A8CAF/);
});

test("pause button: an overstayed break (still away when its time is up) nags and makes the next beat a Boo", async () => {
  const b = boot();
  const t0 = Date.parse("2027-01-05T14:00:00");
  b.sb.watchCache = { active: true, startedAt: t0, endsAt: t0 + 180 * MIN };
  await b.sb.autopilotTick(t0);
  await b.sb.autopilotBreakEarly(t0 + 20 * MIN);
  const end = b.sb.apState.live.onBreak.endsAt;
  b.sb.apState.live.onBreak.idleFrom = t0 + 21 * MIN;   // away since early in the break
  b.sb.apIdleSince = t0 + 21 * MIN;                     // the computer is idle
  await b.sb.autopilotTick(end + 1000);
  assert.ok(!b.sb.apState.live.overstayBoo, "not yet: grace after the break");
  await b.sb.autopilotTick(end + 2 * MIN + 1000);
  assert.ok(!b.sb.apState.live.onBreak, "break ended");
  assert.strictEqual(b.sb.apState.live.overstayBoo, true);
  const M = require("../extension/moods-logic.js");
  const rec = { length: 6, overstayBoo: true };
  assert.strictEqual(M.judgeSession([{ rec, plan: { work: 50, rest: 10 } }]).counts.boo >= 1, true);
  assert.strictEqual(M.liveBeatBoo({ rec: { length: 1, overstayBoo: true }, plan: { work: 50, rest: 10 } }, {}), true);
});

test("leaving after the break timer still nags once the grace passes", async () => {
  const b = boot();
  const t0 = Date.parse("2027-01-05T14:00:00");
  b.sb.watchCache = { active: true, startedAt: t0, endsAt: t0 + 180 * MIN };
  await b.sb.autopilotTick(t0);
  await b.sb.autopilotBreakEarly(t0 + 20 * MIN);
  const end = b.sb.apState.live.onBreak.endsAt;
  await b.sb.autopilotTick(end + 1000);
  assert.ok(!b.sb.apState.live.onBreak, "break ended while the person was still here");
  assert.ok(b.sb.apState.live.breakIdleWatch, "overstay watch starts even if they were at the computer");
  b.sb.apIdleSince = end + 2000;
  await b.sb.autopilotTick(end + 2 * MIN + 3000);
  assert.strictEqual(b.sb.apState.live.overstayBoo, true);
});

test("fixed rhythm offers a break only when the work stretch is due", async () => {
  const b = boot({ breakStyle: "rhythm", rhythmWork: 25, rhythmRest: 5, autopilotMode: "quiet" });
  const t0 = Date.parse("2027-01-05T14:00:00");
  b.sb.watchCache = { active: true, startedAt: t0, endsAt: t0 + 180 * MIN };
  await b.sb.autopilotTick(t0);
  b.sb.autopilotNoteAttempt(1);
  b.sb.autopilotNoteAttempt(1);
  const early = await b.sb.autopilotTick(t0 + 20 * MIN);
  assert.strictEqual(early.pending, null, "no fade suggestion on a fixed rhythm");
  const due = await b.sb.autopilotTick(t0 + 25 * MIN);
  assert.strictEqual(due.pending && due.pending.reason, "due");
});

test("pause button: a break that ends with the person at the computer does not nag", async () => {
  const b = boot();
  const t0 = Date.parse("2027-01-05T14:00:00");
  b.sb.watchCache = { active: true, startedAt: t0, endsAt: t0 + 180 * MIN };
  await b.sb.autopilotTick(t0);
  await b.sb.autopilotBreakEarly(t0 + 20 * MIN);
  await b.sb.autopilotTick(b.sb.apState.live.onBreak.endsAt + 1000);
  assert.ok(!b.sb.apState.live.overstayBoo);
});

test("fixed rhythm: a 1-minute break stays 1 minute, not 10", async () => {
  const b = boot({ breakStyle: "rhythm", rhythmWork: 25, rhythmRest: 1, autopilotMode: "loud" });
  const t0 = Date.parse("2027-01-05T14:00:00");
  b.sb.watchCache = { active: true, startedAt: t0, endsAt: t0 + 180 * MIN };
  let st = await b.sb.autopilotTick(t0);
  assert.strictEqual(st.plan.rest, 1, "plan uses the saved 1-minute rest");
  assert.strictEqual(st.plan.work, 25);
  st = await b.sb.autopilotTick(t0 + 25 * MIN);
  assert.ok(st.pending, "break offered on the fixed rhythm");
  await b.sb.autopilotTakeBreak(t0 + 25 * MIN);
  assert.strictEqual(b.sb.apState.live.onBreak.rest, 1);
  assert.ok(b.sb.apState.live.onBreak.endsAt - (t0 + 25 * MIN) <= 1 * MIN + 50, "timer is 1 minute");
  const src = ext("autopilot.js") + require("./bg-source").backgroundSource() + ext("options.html");
  assert.match(src, /rhythmRest, 1, 30/);
  assert.match(require("./bg-source").backgroundSource(), /rhythmRest >= 1/);
  assert.match(ext("options.html"), /id="rhythm-rest"[^>]*min="1"/);
});

test("session end while a break is offered unmutes tabs Lumi muted", async () => {
  const b = boot({ breakAudio: "mute" });
  const t0 = Date.parse("2027-01-05T14:00:00");
  b.sb.watchCache = { active: true, startedAt: t0, endsAt: t0 + 180 * MIN };
  await b.sb.autopilotTick(t0);
  await b.sb.autopilotTick(t0 + 50 * MIN);
  assert.ok(b.sb.apState.live && b.sb.apState.live.pending, "break offered");
  b.store.autopilotMutedTabs = [7];
  b.sb.watchCache = { active: false, startedAt: t0, endsAt: t0 + 50 * MIN };
  await b.sb.autopilotTick(t0 + 51 * MIN);
  assert.strictEqual(b.store.autopilotMutedTabs, undefined, "muted-tab list cleared when the session ends");
});

test("fixed rhythm wording: scheduled break, not a suggestion", () => {
  const COPY = require("../extension/autopilot-copy.js");
  assert.strictEqual(COPY.popupOfferRhythm, "Your scheduled break is now!");
  assert.match(ext("popup-autopilot.js"), /popupOfferRhythm/);
  assert.match(ext("autopilot-break.js"), /dueRhythm/);
});
