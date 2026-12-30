"use strict";
const test = require("node:test");
const assert = require("node:assert");
const M = require("../extension/moods-logic.js");
const OB = require("../extension/onboarding-logic.js");
const plan = { work: 50, rest: 10 };

test("moods: the old planned checkboxes move into moods once", () => {
  assert.deepStrictEqual(M.cleanMoods({ hardcoreGamerVibes: true, showSessionStatistics: true }),
    { gamer: true, budget: false, stats: true, zen: false, zenKeepAutopilot: false });
  assert.deepStrictEqual(M.cleanMoods({}), { gamer: false, budget: false, stats: false, zen: false, zenKeepAutopilot: false });
  assert.strictEqual(M.cleanMoods({ hardcoreGamerVibes: true, moods: { gamer: false } }).gamer, false, "saved moods win after the move");
});

test("moods: Gamer needs a break mode, and turns Autopilot on gently", () => {
  const r = M.setMood({ autopilotMode: "off", breakStyle: "autopilot" }, "gamer", true);
  assert.strictEqual(r.prefs.autopilotMode, "quiet");
  assert.strictEqual(r.prefs.breakStyle, "autopilot");
  assert.match(r.note, /always skip/);
  const kept = M.setMood({ autopilotMode: "loud", breakStyle: "rhythm" }, "gamer", true);
  assert.strictEqual(kept.prefs.autopilotMode, "loud"); assert.strictEqual(kept.prefs.breakStyle, "rhythm"); assert.strictEqual(kept.note, "");
  assert.strictEqual(M.setBreaks({ autopilotMode: "quiet" }, "rhythm").prefs.breakStyle, "rhythm");
  assert.strictEqual(M.effective({ moods: { gamer: true }, autopilotMode: "off" }).gamer, false, "no breaks, no Gamer");
});

test("settings: I'll take my breaks myself is gone, and old self users migrate to quiet Autopilot", () => {
  const fs = require("node:fs"), path = require("node:path");
  const html = fs.readFileSync(path.join(__dirname, "../extension/options.html"), "utf8");
  const js = fs.readFileSync(path.join(__dirname, "../extension/options.js"), "utf8");
  assert.ok(!/breaks-self|I'll take my breaks myself/.test(html + js));
  assert.strictEqual(M.breakStyleOf({ breakStyle: "self" }), "autopilot");
  const moved = M.migrateBreakStyle({ breakStyle: "self", autopilotMode: "off" });
  assert.strictEqual(moved.breakStyle, "autopilot");
  assert.strictEqual(moved.autopilotMode, "quiet");
  assert.strictEqual(M.setBreaks({}, "self").prefs.breakStyle, "autopilot");
});

test("moods: Zen pauses Gamer and Autopilot without changing the saved choices", () => {
  const p = { autopilotMode: "loud", moods: { gamer: true, stats: true, zen: true } };
  assert.deepStrictEqual(M.effective(p), { zen: true, gamer: false, budget: false, stats: false, autopilot: false });
  assert.strictEqual(M.cleanMoods(p).gamer, true, "Gamer stays saved");
  const keep = Object.assign({}, p, { moods: Object.assign({}, p.moods, { zenKeepAutopilot: true }) });
  assert.strictEqual(M.effective(keep).autopilot, true);
  assert.strictEqual(M.effective(keep).gamer, false);
  const off = M.setMood(p, "zen", false).prefs;
  assert.deepStrictEqual(M.effective(off), { zen: false, gamer: true, budget: false, stats: true, autopilot: true });
});

test("moods: end screens go Gamer, (Budget later), Stats, skipping moods you don't have", () => {
  assert.deepStrictEqual(M.endChain({ gamer: true, budget: true, stats: true }), ["gamer", "stats"]);
  assert.deepStrictEqual(M.endChain({ gamer: false, budget: true, stats: true }), ["stats"]);
  assert.deepStrictEqual(M.endChain({ gamer: false, stats: false }), []);
});

test("gamer: five beats per stretch, each judged only on its own slice", () => {
  const p25 = { work: 25, rest: 5 };
  const p60 = { work: 60, rest: 10 };
  assert.strictEqual(M.beatLenOf(p25), 5);
  assert.strictEqual(M.beatLenOf(p60), 12);
  assert.strictEqual(M.beatLenOf(plan), 10);
  const clean = M.judgeSession([{ rec: { length: 50 }, plan }]);
  assert.strictEqual(clean.beats, 5, "exactly five beats in a finished stretch");
  assert.deepStrictEqual(clean.counts, { perfect: 2, streak: 3, good: 0, ok: 0, boo: 0 });
  assert.strictEqual(clean.accuracy, 1); assert.strictEqual(clean.fullCombo, true);
  const hour = M.judgeSession([{ rec: { length: 60 }, plan: p60 }]);
  assert.strictEqual(hour.beats, 5); assert.strictEqual(hour.accuracy, 1);
  assert.strictEqual(M.judgeShare(0.02), "perfect"); assert.strictEqual(M.judgeShare(0.021), "good");
  assert.strictEqual(M.judgeShare(0.1), "good"); assert.strictEqual(M.judgeShare(0.11), "ok");
  assert.strictEqual(M.judgeShare(0.28), "ok"); assert.strictEqual(M.judgeShare(0.281), "boo");
  const one = M.judgeSession([{ rec: { length: 25, attempts: [3] }, plan: p25 }]);
  assert.strictEqual(one.counts.boo, 1, "a flagged distraction makes its beat a Boo");
  assert.ok(one.counts.perfect + one.counts.streak + one.counts.good >= 3, "later beats recover on their own slice: " + JSON.stringify(one.counts));
  const late = M.judgeSession([{ rec: { length: 25, attempts: [22] }, plan: p25 }]);
  assert.ok(late.counts.perfect + late.counts.streak >= 3, "an early clean run is not dragged down by a late slip: " + JSON.stringify(late.counts));
  assert.strictEqual(late.counts.boo, 1);
  const grind = M.judgeSession([{ rec: { length: 120 }, plan }]);
  assert.strictEqual(grind.beats, 5, "overtime stays inside the fifth beat");
  assert.ok(grind.counts.boo >= 1, JSON.stringify(grind.counts));
  assert.ok(grind.counts.perfect + grind.counts.streak >= 3, "clean beats before overtime stay clean: " + JSON.stringify(grind.counts));
  assert.strictEqual(M.judgeSession([{ rec: { length: 50, idle: [{ from: 0, to: 50 }] }, plan }]).accuracy, 0, "a long still spell scores nothing");
  assert.strictEqual(M.judgeSession([]).accuracy, 0, "no beats, no points");
});

test("gamer: fp scales with stretch length, with no consolation points", () => {
  const AP = require("../extension/autopilot-logic.js");
  const short = AP.scoreStretch({ length: 25 }, { work: 25, rest: 5 });
  const hour = AP.scoreStretch({ length: 60 }, { work: 60, rest: 10 });
  assert.ok(hour > short * 1.8, "an hour is worth more than 25 minutes: " + hour + " vs " + short);
  assert.strictEqual(AP.scoreStretch({ length: 0 }, { work: 25, rest: 5 }), 0);
});

test("gamer: quiet (reading) beats take the next active beat's judgment, so reading can be Perfect", () => {
  const read = M.judgeSession([{ rec: { length: 50, idle: [{ from: 0, to: 8 }] }, plan }]);
  assert.deepStrictEqual(read.counts, { perfect: 2, streak: 3, good: 0, ok: 0, boo: 0 }, "focused work after reading proves the reading");
  const sloppy = M.judgeSession([{ rec: { length: 50, idle: [{ from: 0, to: 8 }], attempts: [12, 14, 16, 18] }, plan }]);
  assert.ok(sloppy.counts.boo >= 2, "a sloppy beat after reading drags the reading down: " + JSON.stringify(sloppy.counts));
  assert.ok(sloppy.counts.perfect + sloppy.counts.streak >= 1, "later clean beats can still recover: " + JSON.stringify(sloppy.counts));
  const tail = M.judgeSession([{ rec: { length: 30, idle: [{ from: 20, to: 30 }] }, plan }]);
  assert.strictEqual(tail.counts.boo + tail.counts.ok, 0, "stretch ends while quiet: previous active beat");
  const onlyQuiet = M.judgeSession([{ rec: { length: 10, idle: [{ from: 0, to: 10 }] }, plan }]);
  assert.deepStrictEqual([onlyQuiet.counts.good, onlyQuiet.beats], [1, 1], "no active beat at all: Good");
  const live = M.judgeSession([{ rec: { length: 30, idle: [{ from: 20, to: 30 }] }, plan }], { live: true });
  assert.strictEqual(live.last, "pending"); assert.strictEqual(live.pending, 1); assert.strictEqual(live.beats, 2, "pending beats aren't counted yet");
});

test("gamer: self-reported drift is an OK if back within the OK band, and overrides a flagged Boo", () => {
  const p25 = { work: 25, rest: 5 };
  const C = (rec) => M.judgeSession([{ rec, plan: p25 }]).counts;
  assert.strictEqual(C({ length: 25, selfReports: [12] }).ok, 1);
  assert.strictEqual(C({ length: 25, attempts: [13], selfReports: [12] }).boo, 0, "honesty beats getting caught");
  assert.ok(C({ length: 25, attempts: [13], selfReports: [12] }).ok >= 1);
  assert.strictEqual(C({ length: 25, attempts: [13], selfReports: [9] }).boo, 0, "a self-report in the beat before covers it");
  assert.strictEqual(C({ length: 25, attempts: [2, 7, 12, 17], selfReports: [12] }).boo >= 1, true, "not back within the band: Boo");
  assert.strictEqual(C({ length: 25, attempts: [3, 20], selfReports: [3] }).boo, 1, "a later unowned flagged distraction is still a Boo");
});

test("gamer: quiet time tiers: up to 25% judged by the next beat, 25-40% OK, above 40% Boo", () => {
  const p50 = { work: 50, rest: 10 };
  const C = (rec) => M.judgeSession([{ rec, plan: p50 }]).counts;
  const gaps = []; for (let f = 0; f < 50; f += 10) gaps.push({ from: f, to: f + 9 });
  const c = C({ length: 50, idle: gaps });
  assert.ok(c.ok >= 1 && c.boo >= 3, JSON.stringify(c));
  assert.strictEqual(M.QUIET_OK_SHARE, 0.4);
  const some = C({ length: 50, idle: [{ from: 0, to: 9 }, { from: 15, to: 24 }, { from: 30, to: 38 }] });
  assert.ok(some.ok >= 1, "quiet past 25% is OK: " + JSON.stringify(some));
});

test("gamer: idling can't farm Perfects (quiet time is capped like idle fp)", () => {
  const { gamingChecks } = require("../tools/gamer-sim.js");
  const g = gamingChecks();
  assert.strictEqual(g.readThenWork.accuracy, 1);
  assert.ok(g.idle9work1.accuracy < 0.1, JSON.stringify(g.idle9work1));
  assert.ok(g.idle9work1.counts.perfect + g.idle9work1.counts.streak <= 3, "at most the 25% quiet allowance can be Perfect: " + JSON.stringify(g.idle9work1));
  assert.ok(g.idle9work1ThenCleanBeat.accuracy < 0.1, JSON.stringify(g.idle9work1ThenCleanBeat));
  assert.ok(g.longIdle.counts.boo >= 3, "the long still spell itself is Boo: " + JSON.stringify(g.longIdle));
  assert.ok(g.longIdle.accuracy < 0.5, "idling cannot farm a full Perfect stretch");
});

test("gamer: grades are steep, earned on a fixed bar, and history can only hold them down", () => {
  const J = (accuracy, extra) => Object.assign({ accuracy, fullCombo: false, counts: { boo: 0 } }, extra);
  assert.strictEqual(M.grade(J(0.99, { fullCombo: true }), [], 120).grade, "S+", "AAA on the first period is S+");
  assert.strictEqual(M.grade(J(0.99), [], 120).grade, "S", "no full combo, no S+");
  assert.strictEqual(M.grade(J(0.9, { counts: { boo: 2 } }), [], 120).grade, "A", "S allows at most one Boo");
  assert.strictEqual(M.grade(J(0.8), [], 120).grade, "A");
  assert.strictEqual(M.grade(J(0.7), [], 120).grade, "B");
  assert.strictEqual(M.grade(J(0.5), [], 120).grade, "C");
  assert.strictEqual(M.grade(J(0.4), [], 120).grade, "D");
  assert.strictEqual(M.grade(J(0.2), [], 120).grade, "F");
  const weak = [0.2, 0.25, 0.3, 0.35].map(a => ({ bucket: 120, accuracy: a, grade: "F" }));
  const r = M.grade(J(0.5), weak, 120);
  assert.strictEqual(r.grade, "C", "beating your own weak past doesn't lift a C"); assert.strictEqual(r.newBest, true);
  const strong = [0.8, 0.85, 0.9, 0.95].map(a => ({ bucket: 120, accuracy: a, grade: "A" }));
  assert.strictEqual(M.grade(J(0.8), strong, 120).grade, "C", "an A-bar period below your usual form is held down");
  assert.strictEqual(M.grade(J(0.8), strong, 60).grade, "A", "other lengths don't count");
  assert.strictEqual(M.bucketLabel(95), "1h 30m");
});

test("gamer: best-of titles are earned, same length only, biggest record beaten wins", () => {
  const D = (y, mo, d, h) => new Date(y, mo, d, h).getTime();
  const at = D(2027, 2, 10, 20); // Wed Mar 10 2027
  assert.deepStrictEqual(M.bestOf(0.7, at, 120, []), { tier: null, first: true, line: "First 2h on the board." });
  const h = [
    { at: D(2026, 5, 1, 10), bucket: 120, accuracy: 0.95, grade: "S" },   // last year
    { at: D(2027, 0, 5, 10), bucket: 120, accuracy: 0.85, grade: "A" },   // this year
    { at: D(2027, 2, 2, 10), bucket: 120, accuracy: 0.8, grade: "A" },    // this month, last week
    { at: D(2027, 2, 8, 10), bucket: 120, accuracy: 0.7, grade: "B" },    // this week (Mon)
    { at: D(2027, 2, 10, 9), bucket: 120, accuracy: 0.6, grade: "C" },    // today
    { at: D(2027, 2, 10, 12), bucket: 60, accuracy: 0.99, grade: "S+" }   // other length
  ];
  assert.strictEqual(M.bestOf(0.96, at, 120, h).line, "NEW BEST EVER! (2h)");
  assert.strictEqual(M.bestOf(0.9, at, 120, h).line, "NEW BEST THIS YEAR! (2h)");
  assert.strictEqual(M.bestOf(0.82, at, 120, h).line, "NEW BEST THIS MONTH! (2h)");
  assert.strictEqual(M.bestOf(0.75, at, 120, h).line, "NEW BEST THIS WEEK! (2h)");
  assert.strictEqual(M.bestOf(0.65, at, 120, h).line, "NEW BEST TODAY! (2h)");
  assert.strictEqual(M.bestOf(0.6, at, 120, h).line, "Today's best at 2h: C. Chase it!", "a tie isn't a best");
  const noToday = h.filter(x => x.at !== D(2027, 2, 10, 9));
  assert.strictEqual(M.bestOf(0.5, at, 120, noToday).line, "This week's best at 2h: B. Chase it!", "first period of the day gets no best today");
  assert.strictEqual(M.bestOf(0.5, at, 60, h).line, "Today's best at 1h: S+. Chase it!");
  const s = M.summarize({ stretches: [{ rec: { length: 50 }, plan }, { rec: { length: 50 }, plan }], breaks: [], fp: 0, minutes: 120, endedAt: at }, h);
  assert.strictEqual(s.bestTier, "ever"); assert.strictEqual(s.newBest, true);
  assert.match(s.encouragement, /New personal best/);
});

test("gamer: break bonuses, with ALL BREAKS PERFECT and the extra +50", () => {
  const perfect = { firstOffer: true, earned: true, awayMin: 10, rest: 10, usedMin: 0 };
  const skippedFirst = Object.assign({}, perfect, { firstOffer: false });
  const short = Object.assign({}, perfect, { awayMin: 5, usedMin: 5 });
  const oneMin = Object.assign({}, perfect, { usedMin: 1 });
  const overMin = Object.assign({}, perfect, { usedMin: 1.01 });
  assert.deepStrictEqual(M.bonus([perfect, perfect]), { breaks: 2, perfect: 2, fp: 500, allPerfect: true, extra: 50 });
  assert.deepStrictEqual(M.bonus([perfect, skippedFirst, short]), { breaks: 3, perfect: 1, fp: 250, allPerfect: false, extra: 0 });
  assert.strictEqual(M.bonus([]).allPerfect, false);
  assert.strictEqual(M.isPerfectBreak(Object.assign({}, perfect, { earned: false })), false, "a break needs real work before it");
  assert.strictEqual(M.isPerfectBreak(oneMin), true, "at most 1 minute of computer use is still Perfect");
  assert.strictEqual(M.isPerfectBreak(overMin), false, "more than 1 minute of computer use is not Perfect");
  assert.strictEqual(M.isPerfectBreak({ firstOffer: true, earned: true, awayMin: 9, rest: 10 }), true, "1 minute used, from rest minus away");
  assert.strictEqual(M.isPerfectBreak({ firstOffer: true, earned: true, awayMin: 8, rest: 10 }), false, "2 minutes used is not Perfect");
  const s = M.summarize({ stretches: [{ rec: { length: 50 }, plan }, { rec: { length: 50 }, plan }], breaks: [perfect], fp: 1600, minutes: 110 }, []);
  assert.strictEqual(s.total, 1600 + 250 + 50);
  assert.strictEqual(s.grade, "S+");
  assert.strictEqual(s.encouragement, "UNREAL. Somebody stop this person!", "first S+ isn't called a personal best");
  assert.strictEqual(s.bestLine, "First 2h on the board.");
  const sloppy = M.summarize({ stretches: [{ rec: { length: 50, attempts: [5, 25] }, plan }], breaks: [skippedFirst], fp: 900, minutes: 60 }, []);
  assert.strictEqual(sloppy.total, 900, "no consolation fp");
});

test("gamer words: rowdy is fine, but no banned words, no lost time, under 25 words", () => {
  const lines = Object.values(M.ENCOURAGE).concat(Object.values(M.BEAT_WORDS), M.BEST_TIERS.map(t => t.title), [M.BREAK_WORDS.perfect, M.BREAK_WORDS.good, M.BREAK_WORDS.offer, M.BREAK_WORDS.onBreak, M.BREAK_WORDS.combo(7), M.COPY.needBreaks, M.COPY.keptBreaks]);
  for (const l of lines) {
    assert.ok(l.split(/\s+/).length < 25, l);
    assert.ok(!OB.BANNED.test(l), l);
    assert.ok(!/\b(minutes?|time) (lost|gone|wasted)|\bwasted\b|\blost\b|%/i.test(l), l);
  }
  assert.strictEqual(M.ENCOURAGE.F, "...bruh. Relax and feel the rhythm.");
  assert.strictEqual(M.ENCOURAGE.D, "Come on! You can do better!");
});

test("gamer: long block estimate is a big round number", () => {
  const est = M.estimateFp(180, plan);
  assert.ok(est >= 2500 && est % 100 === 0, String(est));
});

test("gamer sim: decent rhythm lands mostly B to A, S/S+ rare, the grinder clearly lower", () => {
  const { gamerStats } = require("../tools/gamer-sim.js");
  const good = gamerStats("steady", { policy: "rhythm" }), grind = gamerStats("steady", { policy: "grind" });
  assert.ok(good.grades.A + good.grades.B >= 55, JSON.stringify(good.grades));
  assert.ok(good.grades["S+"] + good.grades.S <= 15, JSON.stringify(good.grades));
  assert.ok(grind.meanAccuracy < good.meanAccuracy, JSON.stringify(grind));
  assert.ok(grind.grades.F + grind.grades.D + grind.grades.C >= 60, JSON.stringify(grind.grades));
  assert.ok((grind.judgments.boo || 0) > (good.judgments.boo || 0), "the grinder collects more Boos");
});
