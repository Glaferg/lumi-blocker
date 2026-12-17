"use strict";
/* Lumi Autopilot simulator. Synthetic people only; nothing here reads real data.
 *   node tools/autopilot-sim.js            -> tables (markdown) on stdout
 *   node tools/autopilot-sim.js --json     -> raw numbers
 * Each persona has a true "drift point" (minutes until focus fades), a distraction
 * pattern, and habits for taking or skipping breaks. The simulator runs the real
 * extension/autopilot-logic.js minute by minute over several weeks. */
const A = require("../extension/autopilot-logic.js");

function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function normal(r) { return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r()); }

const PERSONAS = {
  steady:     { answer: "medium", D: 70, sd: 0.15, lam0: 1 / 45, k: 5, takeBefore: 0.35, takeAfter: 0.9, away: 0.85, read: 0.01, ans: 0.5, sessions: [[14, 180]] },
  earlyDrift: { answer: "medium", D: 24, sd: 0.2, lam0: 1 / 35, k: 5, takeBefore: 0.5, takeAfter: 0.9, away: 0.8, read: 0.01, ans: 0.5, sessions: [[10, 120], [19, 90]] },
  grinder:    { answer: "long", D: 45, sd: 0.2, lam0: 1 / 40, k: 4, takeBefore: 0.05, takeAfter: 0.2, away: 0.6, read: 0.01, ans: 0.3, sessions: [[20, 240]] },
  mornEven:   { answer: "medium", D: 50, todD: { morning: 25, evening: 65 }, sd: 0.15, lam0: 1 / 40, k: 5, takeBefore: 0.4, takeAfter: 0.9, away: 0.8, read: 0.01, ans: 0.5, sessions: [[9, 120], [19, 150]] },
  inconsistent: { answer: "medium", D: 40, sd: 0.45, lam0: 1 / 30, k: 4, takeBefore: 0.4, takeAfter: 0.8, away: 0.6, read: 0.02, ans: 0.4, sessions: [[11, 90], [16, 120], [22, 60]], skipDay: 0.4 },
  pomodoro:   { answer: "short", D: 27, sd: 0.15, lam0: 1 / 40, k: 5, takeBefore: 0.3, takeAfter: 0.95, away: 0.9, read: 0.01, ans: 0.5, sessions: [[15, 150]] },
  paperReader:{ answer: "medium", D: 55, sd: 0.2, lam0: 1 / 60, k: 5, takeBefore: 0.4, takeAfter: 0.9, away: 0.8, read: 0.12, ans: 0.5, sessions: [[13, 150]] },
  growing:    { answer: "short", D: 30, Dend: 55, sd: 0.15, lam0: 1 / 40, k: 5, takeBefore: 0.4, takeAfter: 0.9, away: 0.8, read: 0.01, ans: 0.5, sessions: [[15, 150]] }
};

function trueD(p, hour, week, weeks) {
  const tod = A.todOf(new Date(2027, 0, 4, hour).getTime());
  let d = (p.todD && p.todD[tod]) || p.D;
  if (p.Dend) d = p.D + (p.Dend - p.D) * Math.min(1, week / Math.max(1, weeks - 2));
  return d;
}

/* policy: "own" (persona habits), "rhythm" (takes every break, away), "grind" (never breaks) */
function run(name, opts) {
  const p = PERSONAS[name], o = Object.assign({ weeks: 6, seed: 1, policy: "own", fixed: false }, opts);
  const r = rng(o.seed * 7919 + name.length * 31);
  let profile = A.newProfile(A.startRhythm(p.answer), { fixed: o.fixed });
  const out = { stretchFp: 0, fp: 0, useful: 0, minutes: 0, work: 0, sug: 0, nag: 0, late: 0, firstSug: 0, stretches: 0, breaksTaken: 0,
                weekly: [], byTod: {}, sessions: [] };
  for (let day = 0; day < o.weeks * 7; day++) {
    if (p.skipDay && r() < p.skipDay) continue;
    const week = Math.floor(day / 7);
    for (const [hour, len] of p.sessions) {
      const ts = new Date(2027, 0, 4 + day, hour).getTime();
      const tod = A.todOf(ts);
      const Dt = trueD(p, hour, week, o.weeks);
      let plan = A.planFor(profile, ts);
      const wk = out.weekly[week] || (out.weekly[week] = {}); (wk[tod] = wk[tod] || []).push({ target: plan.work, trueD: Dt });
      let t = 0, s = 0, m = 0, offset = 0, Di = Dt * Math.exp(p.sd * normal(r));
      let live = { attempts: [], suggestions: [], checkins: [], idle: [] }, readLeft = 0, readFrom = 0, activeMin = 0, firstDone = false;
      const sess = { day, minutes: len, stretches: [], breaks: [] };
      const close = () => {
        if (readLeft > 0) { live.idle.push({ from: readFrom, to: m }); readLeft = 0; }
        const rec = { length: m, offset, attempts: live.attempts, checkins: live.checkins, idle: live.idle, plannedWork: plan.work, tod, day };
        const sf = A.scoreStretch(rec, plan); out.fp += sf; out.stretchFp += sf; out.stretches++;
        sess.stretches.push({ rec, plan });
        profile = A.learn(profile, rec);
      };
      while (t < len) {
        // work minute
        if (readLeft > 0) { readLeft--; if (readLeft === 0) live.idle.push({ from: readFrom, to: m + 1 }); }
        else if (r() < p.read) { readLeft = 3 + Math.floor(r() * 6); readFrom = m; }
        else activeMin++;
        if (readLeft === 0 && r() < (s < Di ? p.lam0 : p.lam0 * p.k)) live.attempts.push(m);
        out.useful += s < Di ? 1 : Math.max(0.2, Math.exp(-(s - Di) / 20));
        out.work++;
        if (t > 0 && t % 30 === 0 && r() < p.ans) {
          const truth = s < Di; live.checkins.push({ at: m, focused: r() < 0.9 ? truth : !truth });
        }
        t++; m++; s++;
        const sg = A.suggestNow(live, m, plan, profile);
        if (!sg) continue;
        live.suggestions.push(m); out.sug++;
        if (s < 0.7 * Di) out.nag++;
        if (!firstDone) { firstDone = true; out.firstSug++; if (s > Di + 10) out.late++; }
        const pt = o.policy === "rhythm" ? 1 : o.policy === "grind" ? 0 : (s >= Di ? p.takeAfter : p.takeBefore);
        if (r() >= pt) continue;
        // break
        const away = o.policy === "rhythm" || r() < p.away;
        const awayMin = away ? Math.round(plan.rest * (0.8 + 0.5 * r())) : Math.round(plan.rest * 0.2);
        close();
        const br = A.scoreBreak({ awayMin, workedMin: activeMin, clockMin: m + offset }, plan);
        out.fp += br.fp; out.breaksTaken++;
        sess.breaks.push({ firstOffer: live.suggestions.length === 1, earned: br.fp > 0, awayMin, rest: plan.rest });
        t += Math.max(plan.rest, awayMin);
        s = br.real ? 0 : Math.round(s * 0.5); offset = br.carry;
        plan = A.planFor(profile, ts);
        Di = br.real ? Dt * Math.exp(p.sd * normal(r)) : Di;
        live = { attempts: [], suggestions: [], checkins: [], idle: [] }; m = 0; activeMin = 0; firstDone = false;
      }
      if (m > 0) close();
      out.minutes += len; out.sessions.push(sess);
    }
  }
  out.final = { work: profile.work, byTod: profile.workByTod };
  return out;
}

function summarize(name, seeds, opts) {
  const runs = seeds.map(seed => run(name, Object.assign({ seed }, opts)));
  const avg = k => runs.reduce((a, x) => a + x[k], 0) / runs.length;
  const hours = avg("minutes") / 60;
  const conv = [];
  for (const w of [0, 1, 3, 5]) {
    const rows = [];
    for (const x of runs) for (const [tod, list] of Object.entries(x.weekly[w] || {})) rows.push(...list.map(e => Object.assign({ tod }, e)));
    const tods = [...new Set(rows.map(e => e.tod))];
    conv.push({ week: w + 1, tods: tods.map(td => {
      const l = rows.filter(e => e.tod === td);
      return { tod: td, target: +(l.reduce((a, e) => a + e.target, 0) / l.length).toFixed(1), trueD: +(l.reduce((a, e) => a + e.trueD, 0) / l.length).toFixed(1) };
    }) });
  }
  return { name, fpPerHour: Math.round(avg("fp") / hours), usefulPerHour: +(avg("useful") / hours).toFixed(1),
           sugPerHour: +(avg("sug") / hours).toFixed(2), nagShare: +(avg("nag") / Math.max(1, avg("sug"))).toFixed(3),
           lateShare: +(avg("late") / Math.max(1, avg("firstSug"))).toFixed(3),
           budgetVsUseful: +(A.workEstimate(avg("stretchFp")) / avg("useful")).toFixed(2), conv };
}

function adversaries() {
  const plan = { work: 50, rest: 10 };
  // 1) Leaves the computer for an hour with a session running.
  const idler = A.scoreStretch({ length: 60, idle: [{ from: 0, to: 60 }] }, plan);
  // 2) Idles in 9-minute gaps with 1 active minute between, to farm idle credit.
  const gaps = []; for (let f = 1; f < 60; f += 10) gaps.push({ from: f, to: f + 9 });
  const jigglePaper = A.scoreStretch({ length: 60, idle: gaps }, plan);
  // 3) Break farmer: 10 min work, 10 min "break", repeated for an hour (3 cycles).
  let farm = 0; for (let i = 0; i < 3; i++) { farm += A.scoreStretch({ length: 10 }, plan); farm += A.scoreBreak({ awayMin: 10, workedMin: 10, clockMin: 10 }, plan).fp; }
  // 4) Long break to farm break fp: work 50, away 60.
  const longBreak = A.scoreStretch({ length: 50 }, plan) + A.scoreBreak({ awayMin: 60, workedMin: 50, clockMin: 50 }, plan).fp;
  // Honest references.
  const honestHour = A.scoreStretch({ length: 50 }, plan) + A.scoreBreak({ awayMin: 10, workedMin: 50, clockMin: 50 }, plan).fp;
  const grindHour = A.scoreStretch({ length: 60 }, plan);
  const grind3h = A.scoreStretch({ length: 180 }, plan);
  const rhythm3h = 3 * honestHour;
  return { idlerHour: idler, idleFarmHour: jigglePaper, breakFarmHour: farm, longBreak110min: longBreak, honestHour, grindHour, grind3h, rhythm3h };
}

module.exports = { PERSONAS, run, summarize, adversaries };

if (require.main === module) {
  const seeds = [1, 2, 3, 4, 5];
  const res = { personas: {}, policies: {}, fixed: {}, adversaries: adversaries(), params: A.P };
  for (const n of Object.keys(PERSONAS)) {
    res.personas[n] = summarize(n, seeds, {});
    res.policies[n] = { rhythm: summarize(n, seeds, { policy: "rhythm" }), grind: summarize(n, seeds, { policy: "grind" }) };
    res.fixed[n] = summarize(n, seeds, { fixed: true });
  }
  if (process.argv.includes("--json")) { console.log(JSON.stringify(res, null, 1)); process.exit(0); }
  const L = [];
  L.push("| persona | fp/h own | fp/h always-break | fp/h never-break | useful min/h own / break / never | suggestions/h | too early | late first | fixed-rhythm too early / late | Budget estimate ÷ useful minutes |");
  L.push("|---|---|---|---|---|---|---|---|---|---|");
  for (const n of Object.keys(PERSONAS)) {
    const a = res.personas[n], b = res.policies[n].rhythm, c = res.policies[n].grind, f = res.fixed[n];
    L.push(`| ${n} | ${a.fpPerHour} | ${b.fpPerHour} | ${c.fpPerHour} | ${a.usefulPerHour} / ${b.usefulPerHour} / ${c.usefulPerHour} | ${a.sugPerHour} | ${(a.nagShare * 100).toFixed(1)}% | ${(a.lateShare * 100).toFixed(1)}% | ${(f.nagShare * 100).toFixed(1)}% / ${(f.lateShare * 100).toFixed(1)}% | ${a.budgetVsUseful} |`);
  }
  L.push("", "| persona | time of day | true drift | target wk1 | wk2 | wk4 | wk6 |", "|---|---|---|---|---|---|---|");
  for (const n of Object.keys(PERSONAS)) {
    const c = res.personas[n].conv;
    for (const t of c[0].tods) {
      const row = c.map(w => (w.tods.find(x => x.tod === t.tod) || {}).target);
      const last = c[c.length - 1].tods.find(x => x.tod === t.tod) || t;
      L.push(`| ${n} | ${t.tod} | ${t.trueD}${last.trueD !== t.trueD ? "→" + last.trueD : ""} | ${row.join(" | ")} |`);
    }
  }
  L.push("", "Adversaries (fp, work 50 / rest 10): " + JSON.stringify(res.adversaries));
  console.log(L.join("\n"));
}
