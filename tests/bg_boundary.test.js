"use strict";
/* Module boundary guards. Moods may subscribe to events; they must not touch
 * check-in or blocking internals or storage keys. Check-ins and blocking must
 * not mention moods. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const EXT = path.join(__dirname, "..", "extension");
const read = f => fs.readFileSync(path.join(EXT, f), "utf8");

const MOOD_FILES = ["moods-logic.js", "bg-moods.js", "long-moods.js"];
const OVERLAY_FILES = ["gamer-overlay.js", "gamer-overlay-logic.js", "gamer-overlay-content.js"];
const CHECKIN_BLOCKING_MARKERS = [
  "checkinStrikes", "checkinDwell", "checkinOrphans", "dwellByTab", "tickCheckIn",
  "loadStrikes", "saveStrikes", "WATCH_KEY", "watchCache", "loadWatch", "saveWatch",
  "closeTabsForWatch", "LumiBlocking", "bg-checkins", "bg-blocking", "checkInWatch"
];
const MOOD_MARKERS = ["LumiMoods", "moods-logic", "bg-moods", "gamerHistory", "LumiMoodsGlue", "gamer-"];

test("moods files do not reference check-in or blocking internals or storage keys", () => {
  for (const file of MOOD_FILES) {
    const src = read(file);
    for (const marker of CHECKIN_BLOCKING_MARKERS) {
      assert.ok(!src.includes(marker), file + " references " + marker);
    }
  }
});

test("check-ins and blocking do not reference moods", () => {
  for (const file of ["bg-checkins.js", "bg-blocking.js"]) {
    const src = read(file);
    for (const marker of MOOD_MARKERS) {
      assert.ok(!src.includes(marker), file + " references " + marker);
    }
  }
});

test("breaks do not score Gamer when the moods module is absent", () => {
  const src = read("autopilot.js");
  assert.ok(!src.includes("MOOD.judgeSession"), "autopilot.js still scores Gamer");
  assert.ok(!src.includes("MOOD.liveBeatBoo"), "autopilot.js still reads live Gamer beats");
  assert.ok(!src.includes("gamerHistory"), "autopilot.js still writes Gamer history");
});

test("check-ins and blocking ignore future gamer overlay files", () => {
  for (const file of ["bg-checkins.js", "bg-blocking.js"]) {
    const src = read(file);
    assert.ok(!/gamer-/i.test(src), file + " references a gamer overlay");
  }
});

test("overlay files never write check-in, strike, blocking, or session keys", () => {
  for (const file of OVERLAY_FILES) {
    const src = read(file);
    for (const marker of CHECKIN_BLOCKING_MARKERS) {
      assert.ok(!src.includes(marker), file + " references " + marker);
    }
    assert.ok(!/storage\.local\.set/.test(src), file + " writes storage");
    assert.ok(!src.includes("gamerHistory"), file + " writes Gamer history");
    assert.ok(!src.includes("gamerComboReset"), file + " writes the combo reset key");
  }
});

test("breaks and prefs do not reference the overlay module", () => {
  for (const file of ["autopilot.js", "bg-prefs.js"]) {
    const src = read(file);
    assert.ok(!/gamer-overlay/i.test(src), file + " references the overlay");
    assert.ok(!src.includes("HURRY_UP_READY"), file + " references HURRY_UP_READY");
  }
});

test("check-ins call injected host and blocking APIs, not background.js globals", () => {
  const src = read("bg-checkins.js");
  assert.match(src, /LumiCheckInHost/);
  assert.match(src, /LumiBlocking\.load/);
  for (const bare of ["await loadPrefs(", "await loadSettings(", "await judge(", "await cmdHelpFocus(",
                      "await gentleInPlace(", "vacationCache", "gemmaHist", "lumiEmit(", "watchCache"]) {
    assert.ok(!src.includes(bare), "bg-checkins.js still has " + bare);
  }
});

test("a throwing overlay subscriber is isolated by the bus", () => {
  const sandbox = { console: { log() {}, error() {}, warn() {}, info() {} }, globalThis: null };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read("bg-bus.js"), sandbox);
  sandbox.LumiBus.on("checkin-answered", () => { throw new Error("overlay boom"); });
  sandbox.LumiBus.on("distraction-closed", () => { throw new Error("overlay boom"); });
  let checkins = 0, blocking = 0;
  sandbox.LumiBus.on("checkin-answered", () => { checkins += 1; });
  sandbox.LumiBus.on("distraction-closed", () => { blocking += 1; });
  assert.doesNotThrow(() => sandbox.LumiBus.emit("checkin-answered", { focused: false }));
  assert.doesNotThrow(() => sandbox.LumiBus.emit("distraction-closed", { count: 1 }));
  assert.strictEqual(checkins, 1);
  assert.strictEqual(blocking, 1);
});

test("a throwing mood subscriber is isolated by the bus", () => {
  const sandbox = { console: { log() {}, error() {}, warn() {}, info() {} }, globalThis: null };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read("bg-bus.js"), sandbox);
  sandbox.LumiBus.on("strike-added", () => { throw new Error("gamer boom"); });
  let heard = 0;
  sandbox.LumiBus.on("strike-added", () => { heard += 1; });
  assert.doesNotThrow(() => sandbox.LumiBus.emit("strike-added", { count: 1 }));
  assert.strictEqual(heard, 1);
});
