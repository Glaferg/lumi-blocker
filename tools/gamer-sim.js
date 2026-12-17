"use strict";
/* Gamer scoring check on the Autopilot personas. Synthetic people only.
 *   node tools/gamer-sim.js [--json]
 * Each persona runs 6 weeks x 5 seeds under its own habits, plus an "always
 * breaks" day and a "never breaks" grinder policy. Grades use the real
 * extension/moods-logic.js with history building up session by session. */
const SIM = require("./autopilot-sim.js");
const M = require("../extension/moods-logic.js");

function gamerStats(name, opts, workType) {
  const grades = Object.fromEntries(M.GRADES.map(g => [g, 0]));
  const fixedGrades = Object.fromEntries(M.GRADES.map(g => [g, 0]));
  const judg = { perfect: 0, streak: 0, good: 0, ok: 0, boo: 0 };
  let n = 0, acc = 0, perfectBreaks = 0, breaks = 0, allPerfect = 0, bonusFp = 0;
  for (const seed of [1, 2, 3, 4, 5]) {
    const r = SIM.run(name, Object.assign({ seed }, opts));
    let hist = [];
    for (const s of r.sessions) {
      const sum = M.summarize({ stretches: s.stretches, breaks: s.breaks, minutes: s.minutes, fp: 0, workType: workType || "screen" }, hist);
      hist = M.addHistory(hist, sum);
      grades[sum.grade]++; fixedGrades[M.absoluteGrade({ accuracy: sum.accuracy, fullCombo: sum.fullCombo, counts: sum.counts })]++;
      for (const k in judg) judg[k] += sum.counts[k];
      n++; acc += sum.accuracy; perfectBreaks += sum.bonus.perfect; breaks += sum.bonus.breaks;
      if (sum.bonus.allPerfect) allPerfect++; bonusFp += sum.bonus.fp + sum.bonus.extra;
    }
  }
  const beats = Object.values(judg).reduce((a, b) => a + b, 0);
  const pct = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +(100 * v / (k in judg ? beats : n)).toFixed(1)]));
  return { name, policy: (opts && opts.policy) || "own", periods: n, meanAccuracy: +(acc / n).toFixed(3), grades: pct(grades), fixedBar: pct(fixedGrades),
           judgments: pct(judg), perfectBreakShare: breaks ? +(perfectBreaks / breaks).toFixed(2) : 0, allPerfectShare: +(allPerfect / n).toFixed(2),
           bonusFpPerPeriod: Math.round(bonusFp / n) };
}

/* Gaming checks: can idling farm Perfects? */
function gamingChecks() {
  const plan = { work: 50, rest: 10 };
  const j = rec => { const r = M.judgeSession([{ rec, plan }]); return { accuracy: r.accuracy, counts: r.counts }; };
  const farmGaps = []; for (let f = 0; f < 50; f += 10) farmGaps.push({ from: f, to: f + 9 });
  const tail = []; for (let f = 0; f < 45; f += 10) tail.push({ from: f, to: f + 9 });
  return {
    honest: j({ length: 50 }),
    readThenWork: j({ length: 50, idle: [{ from: 5, to: 13 }] }),
    idle9work1: j({ length: 50, idle: farmGaps }),
    idle9work1ThenCleanBeat: j({ length: 50, idle: tail }),
    longIdle: j({ length: 50, idle: [{ from: 0, to: 30 }] })
  };
}

module.exports = { gamerStats, gamingChecks };

if (require.main === module) {
  const rows = [];
  for (const name of Object.keys(SIM.PERSONAS)) for (const policy of ["own", "rhythm", "grind"]) rows.push(Object.assign({ workType: "screen" }, gamerStats(name, { policy })));
  for (const name of ["paperReader", "steady"]) for (const wt of ["mixed", "paper"]) for (const policy of ["own", "rhythm"]) rows.push(Object.assign({ workType: wt }, gamerStats(name, { policy }, wt)));
  if (process.argv.includes("--json")) { console.log(JSON.stringify(rows, null, 1)); process.exit(0); }
  const L = ["| persona | work type | habits | acc | S+ | S | A | B | C | D | F | fixed bar S+/S/A/B/C/D/F | Perfect+streak / Good / OK / Boo beats | perfect breaks | all-perfect periods |", "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|"];
  for (const r of rows) {
    const g = r.grades, f = r.fixedBar, j = r.judgments;
    L.push(`| ${r.name} | ${r.workType} | ${r.policy} | ${r.meanAccuracy} | ${g["S+"]} | ${g.S} | ${g.A} | ${g.B} | ${g.C} | ${g.D} | ${g.F} | ${["S+", "S", "A", "B", "C", "D", "F"].map(k => f[k]).join("/")} | ${(j.perfect + j.streak).toFixed(1)} / ${j.good} / ${j.ok} / ${j.boo} | ${r.perfectBreakShare} | ${r.allPerfectShare} |`);
  }
  console.log(L.join("\n"));
  console.log("\nGaming checks (one 50-min stretch): " + JSON.stringify(gamingChecks()));
}
