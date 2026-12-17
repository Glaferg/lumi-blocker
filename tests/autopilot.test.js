"use strict";
const test = require("node:test");
const assert = require("node:assert");
const A = require("../extension/autopilot-logic.js");
const S = require("../tools/autopilot-sim.js");

const plan = { work: 50, rest: 10 };
function rec(length, extra) { return Object.assign({ length, attempts: [], checkins: [], idle: [], plannedWork: 50 }, extra); }

test("autopilot: survey answer picks the starting rhythm", () => {
  assert.deepStrictEqual(A.startRhythm("short"), { work: 25, rest: 5 });
  assert.deepStrictEqual(A.startRhythm("medium"), { work: 50, rest: 10 });
  assert.deepStrictEqual(A.startRhythm("long"), { work: 90, rest: 20 });
  assert.deepStrictEqual(A.startRhythm("???"), { work: 50, rest: 10 });
});

test("autopilot: nothing moves until about two weeks of use", () => {
  let p = A.newProfile(A.startRhythm("medium"));
  for (let i = 0; i < 30; i++) p = A.learn(p, rec(20, { attempts: [10, 12], day: i % 5 }));
  assert.strictEqual(p.work, 50, "only 5 distinct days: still the starting rhythm");
  assert.strictEqual(A.planFor(p).source, "starting");
  for (let i = 0; i < 12; i++) p = A.learn(p, rec(20, { attempts: [10, 12], day: 10 + i }));
  assert.ok(p.work < 50, "after enough days it learns: " + p.work);
  assert.strictEqual(A.planFor(p).source, "learned");
});

test("autopilot: a fixed rhythm never adapts", () => {
  let p = A.newProfile({ work: 45, rest: 15 }, { fixed: true });
  for (let i = 0; i < 40; i++) p = A.learn(p, rec(20, { attempts: [5, 6], day: i }));
  assert.deepStrictEqual(A.planFor(p), { work: 45, rest: 15, source: "fixed" });
});

test("autopilot: check-ins are ground truth for when focus faded", () => {
  const p = A.newProfile(A.startRhythm("medium"));
  assert.deepStrictEqual(A.fadeOf(rec(60, { attempts: [30, 32] }), p), { t: 28, observed: true });
  assert.deepStrictEqual(A.fadeOf(rec(60, { attempts: [30, 32], checkins: [{ at: 40, focused: true }] }), p), { t: 60, observed: false });
  assert.deepStrictEqual(A.fadeOf(rec(60, { checkins: [{ at: 35, focused: false }] }), p), { t: 35, observed: true });
  assert.deepStrictEqual(A.fadeOf(rec(45, { attempts: [5, 40] }), p), { t: 45, observed: false }, "far-apart attempts are not fading");
});

test("autopilot: Kaplan-Meier quantile handles still-focused stretches", () => {
  const obs = [{ t: 10, observed: true, w: 1 }, { t: 20, observed: false, w: 1 }, { t: 30, observed: true, w: 1 }, { t: 40, observed: true, w: 1 }];
  assert.strictEqual(A.kmQuantile(obs, 0.25), 10);
  assert.strictEqual(A.kmQuantile(obs, 0.5), 30);
  assert.strictEqual(A.kmQuantile([{ t: 50, observed: false, w: 1 }], 0.3), null);
});

test("autopilot: learns earlier and later drift points, a little at a time", () => {
  let down = A.newProfile(A.startRhythm("medium")), up = A.newProfile(A.startRhythm("medium"));
  const seen = [];
  for (let d = 0; d < 40; d++) {
    down = A.learn(down, rec(40, { attempts: [26, 28, 30], day: d }));
    up = A.learn(up, rec(up.work, { day: d }));      // took every break, never faded
    seen.push(down.work);
  }
  assert.ok(down.work > 15 && down.work < 32, "down " + down.work);
  assert.ok(up.work > 60, "explores later when no fade is ever seen: " + up.work);
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] >= seen[i - 1] * (1 - A.P.maxStep) - 1e-9, "step limit");
  assert.ok(up.work <= A.P.workMax && down.work >= A.P.workMin);
});

test("autopilot: time-of-day rhythms are learned separately", () => {
  let p = A.newProfile(A.startRhythm("medium"));
  for (let d = 0; d < 30; d++) {
    p = A.learn(p, rec(40, { attempts: [20, 22, 24], day: d, tod: "morning" }));
    p = A.learn(p, rec(p.workByTod.evening || p.work, { day: d, tod: "evening" }));
  }
  assert.ok(p.workByTod.morning < 30, JSON.stringify(p.workByTod));
  assert.ok(p.workByTod.evening > p.workByTod.morning + 15, JSON.stringify(p.workByTod));
  const ev = new Date(2027, 0, 5, 19).getTime();
  assert.strictEqual(A.planFor(p, ev).work, Math.round(p.workByTod.evening));
});

test("autopilot: suggestions are due, fading, then gently repeated at most twice", () => {
  const p = A.newProfile(A.startRhythm("medium"));
  assert.strictEqual(A.suggestNow({ attempts: [] }, 49, plan, p), null);
  assert.deepStrictEqual(A.suggestNow({ attempts: [] }, 50, plan, p), { reason: "due" });
  assert.strictEqual(A.suggestNow({ attempts: [5, 7] }, 8, plan, p), null, "too early in the stretch to call it fading");
  assert.deepStrictEqual(A.suggestNow({ attempts: [33, 35] }, 36, plan, p), { reason: "fading" });
  assert.strictEqual(A.suggestNow({ attempts: [33, 35] }, 40, plan, p), null, "only right after the attempts");
  assert.strictEqual(A.suggestNow({ suggestions: [50] }, 60, plan, p), null, "snoozed");
  assert.deepStrictEqual(A.suggestNow({ suggestions: [50] }, 65, plan, p), { reason: "again" });
  assert.strictEqual(A.suggestNow({ suggestions: [50, 65, 80] }, 200, plan, p), null, "no more than three asks per stretch");
});

test("autopilot fp: the rate climbs to the break, then tapers", () => {
  assert.ok(A.rhythmShare(0, 50) < A.rhythmShare(25, 50) && A.rhythmShare(25, 50) < A.rhythmShare(49, 50));
  assert.ok(A.rhythmShare(60, 50) < A.rhythmShare(50, 50) && A.rhythmShare(90, 50) < A.rhythmShare(60, 50));
  assert.ok(A.rhythmShare(500, 50) >= A.P.taperFloor);
});

test("autopilot fp: keeping a rhythm beats grinding straight through", () => {
  const hour = A.scoreStretch(rec(50), plan) + A.scoreBreak({ awayMin: 10, workedMin: 50, clockMin: 50 }, plan).fp;
  assert.ok(hour > A.scoreStretch(rec(60), plan), "one hour");
  assert.ok(3 * hour > 1.5 * A.scoreStretch(rec(180), plan), "three hours");
  assert.ok(hour >= 900 && hour <= 1300, "an interval is a big number: " + hour);
});

test("autopilot fp: idling and break farming can't win", () => {
  const plan = { work: 50, rest: 10 };
  assert.strictEqual(A.scoreStretch(rec(60, { idle: [{ from: 0, to: 60 }] }), plan), 0);
  const a = S.adversaries();
  assert.ok(a.idleFarmHour < 0.2 * a.honestHour && a.breakFarmHour < 0.5 * a.honestHour, JSON.stringify(a));
  assert.strictEqual(A.scoreBreak({ awayMin: 60, workedMin: 50 }, plan).fp, A.scoreBreak({ awayMin: 10, workedMin: 50 }, plan).fp, "break fp is capped");
  assert.strictEqual(A.scoreBreak({ awayMin: 10, workedMin: 10 }, plan).fp, 0, "a break needs work before it");
  const onScreen = A.scoreBreak({ awayMin: 2, workedMin: 50, clockMin: 50 }, plan);
  assert.ok(!onScreen.real && onScreen.carry > 0, "a break at the screen doesn't fully reset the clock");
  assert.deepStrictEqual(A.scoreBreak({ awayMin: 9, workedMin: 50, clockMin: 50 }, plan).carry, 0);
});

test("autopilot fp: short reading gaps count a little, distractions cost a little, check-ins cost nothing", () => {
  const base = A.scoreStretch(rec(50), plan);
  const reading = A.scoreStretch(rec(50, { idle: [{ from: 20, to: 26 }] }), plan);
  assert.ok(reading < base && reading > base * 0.9, reading + " vs " + base);
  const slip = A.scoreStretch(rec(50, { attempts: [30] }), plan);
  assert.ok(slip < base && slip > base * 0.9);
  assert.strictEqual(A.scoreStretch(rec(50, { checkins: [{ at: 20, focused: false }] }), plan), base);
  assert.strictEqual(A.workEstimate(1000), 50);
});

test("autopilot simulator: rhythm beats grinding and learning helps, for every persona", () => {
  for (const n of Object.keys(S.PERSONAS)) {
    const own = S.summarize(n, [1], { weeks: 4 }), grind = S.summarize(n, [1], { weeks: 4, policy: "grind" });
    assert.ok(own.fpPerHour > grind.fpPerHour, n);
    assert.ok(own.nagShare < 0.3, n + " nag " + own.nagShare);
  }
});
