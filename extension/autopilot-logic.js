"use strict";
/* Lumi Autopilot: pure rules for break timing, learning a person's rhythm, and fp.
 * Everything here runs on this computer. No clock, storage or browser calls:
 * callers pass times in, and get plain objects back.
 *
 * Words used below
 *   stretch  one run of work between breaks. Times inside it are minutes from its start.
 *   fade     the minute in a stretch where focus starts to slip (attempts bunch up,
 *            or a check-in says so).
 *   plan     { work, rest } in minutes, for the next stretch.
 *   profile  what Lumi has learned: the starting rhythm plus recent stretch records.
 */
(function (root) {
  const DEFAULTS = Object.freeze({
    // fp
    basePerMin: 20,          // fp for one fully useful minute
    rampFloor: 0.6,          // rate share at the start of a stretch; climbs to 1 when the break is due
    taperTau: 0.33,          // after a due break: rate halves about every 0.23 x work minutes
    taperFloor: 0.15,
    distractDip: 0.3,        // rate share right after a distraction attempt
    distractRecoverMin: 5,   // minutes to climb back
    idleCreditRate: 0.5,     // short idle gaps in a stretch (reading, writing on paper)
    idleCreditMaxMin: 10,    // longer gaps earn nothing and count as a break
    idleCreditShare: 0.25,   // idle credit is at most this share of a stretch's credited minutes
    breakRate: 1,            // fp share per break minute away from the computer
    breakMinWorkShare: 0.5,  // a break earns fp only after this share of the work target
    breakAwayShare: 0.7,     // away at least this share of the rest = a real break, full reset
    // learning
    minObs: 10,              // stretches before the rhythm moves at all
    minDays: 10,             // ...spread over at least this many days (about two weeks of use)
    window: 40,              // most recent stretches used
    priorWeight: 6,          // the starting rhythm counts as this many stretches
    quantile: 0.3,           // break when this share of stretches would already have faded
    maxStep: 0.08,           // the work target moves at most 8% per stretch
    exploreStep: 0.1,        // no fades seen up to the target: try 10% later
    todWeight: 3,            // time-of-day estimates lean on the overall one this much
    todMinObs: 5,
    workMin: 15, workMax: 120, restMin: 5, restMax: 20,
    // fade detection and suggestions
    baseGapPrior: 40,        // minutes between attempts when focused, before data
    clusterGapFactor: 0.25,  // two attempts this close (share of the usual gap) = fading
    clusterGapMin: 3, clusterGapMax: 8,
    clusterSize: 2,          // attempts in a row, each within the gap, that count as fading
    fadeLead: 1,             // the slip began about this share of the pair's gap before the first attempt
    fadeMinShare: 0.6,       // a fading suggestion needs this share of the work target first
    snoozeShare: 0.3, snoozeMin: 10, maxResuggest: 2
  });

  let P = DEFAULTS;
  /* Tuning and tests only: swap parameters, get the old ones back. */
  function configure(over) { const old = P; P = Object.freeze(Object.assign({}, DEFAULTS, over || {})); return old; }

  /* Survey answer "how long before your mind drifts" -> starting rhythm. */
  const START = { short: { work: 25, rest: 5 }, medium: { work: 50, rest: 10 }, long: { work: 90, rest: 20 } };
  function startRhythm(answer) { return Object.assign({}, START[answer] || START.medium); }

  function clamp(x, lo, hi) { return Math.min(hi, Math.max(lo, x)); }
  function todOf(ts) {
    const h = new Date(ts).getHours();
    return h >= 5 && h < 12 ? "morning" : h >= 12 && h < 17 ? "afternoon" : h >= 17 && h < 22 ? "evening" : "night";
  }

  function ready(records) {
    if (records.length < P.minObs) return false;
    const days = new Set(records.map(r => r.day).filter(d => d !== undefined && d !== null));
    return days.size === 0 || days.size >= P.minDays;
  }

  function newProfile(rhythm, opts) {
    const r = rhythm && rhythm.work ? rhythm : START.medium;
    return { start: { work: r.work, rest: r.rest }, fixed: !!(opts && opts.fixed),
             work: r.work, workByTod: {}, records: [] };
  }

  function restFor(profile, work) {
    const ratio = profile.start.rest / profile.start.work;
    return clamp(Math.round(work * ratio), P.restMin, P.restMax);
  }

  function planFor(profile, ts) {
    if (!profile) return Object.assign({ source: "default" }, START.medium);
    if (profile.fixed) return { work: profile.start.work, rest: profile.start.rest, source: "fixed" };
    const tod = ts ? todOf(ts) : null;
    const byTod = tod && profile.workByTod ? profile.workByTod[tod] : null;
    const work = Math.round(byTod || profile.work);
    const learned = ready(profile.records || []);
    return { work, rest: learned ? restFor(profile, work) : profile.start.rest, source: learned ? "learned" : "starting" };
  }

  /* Usual minutes between attempts while still focused (first half of stretches). */
  function baseGap(profile) {
    let mins = 0, n = 0;
    for (const r of (profile.records || []).slice(-P.window)) {
      const half = Math.min(r.length, (r.plannedWork || profile.work) / 2);
      mins += half; n += (r.attempts || []).filter(a => a < half).length;
    }
    // Prior: 2 attempts over 2 x baseGapPrior minutes.
    return (mins + 2 * P.baseGapPrior) / (n + 2);
  }
  function clusterGap(profile) { return clamp(P.clusterGapFactor * baseGap(profile), P.clusterGapMin, P.clusterGapMax); }

  /* First run of clusterSize attempts, each within g of the one before. */
  function firstCluster(at, g) {
    let run = 1;
    for (let i = 1; i < at.length; i++) {
      run = at[i] - at[i - 1] <= g ? run + 1 : 1;
      if (run >= P.clusterSize) { const from = at[i - P.clusterSize + 1]; return { from, gap: (at[i] - from) / (P.clusterSize - 1), end: at[i] }; }
    }
    return null;
  }

  /* When did focus fade in this finished stretch? {t, observed}. Not observed = it was
   * still fine at t (right-censored). Check-ins are ground truth and win over attempts. */
  function fadeOf(rec, profile) {
    const g = clusterGap(profile);
    const at = (rec.attempts || []).slice().sort((a, b) => a - b);
    const c = firstCluster(at, g);
    let cluster = c ? Math.max(0, c.from - P.fadeLead * c.gap) : null;
    const cks = rec.checkins || [];
    const drift = cks.filter(c => c.focused === false).map(c => c.at);
    const fine = cks.filter(c => c.focused === true).map(c => c.at);
    const lastFine = fine.length ? Math.max.apply(null, fine) : -1;
    if (cluster !== null && lastFine > cluster) cluster = null;   // they said they were fine after it
    const cands = drift.concat(cluster === null ? [] : [cluster]).filter(t => t > lastFine);
    if (cands.length) return { t: Math.min.apply(null, cands), observed: true };
    return { t: Math.max(rec.length, lastFine), observed: false };
  }

  /* Weighted Kaplan-Meier: first time the share already faded reaches q. null if never. */
  function kmQuantile(obs, q) {
    const pts = obs.slice().sort((a, b) => a.t - b.t || (b.observed - a.observed));
    let atRisk = pts.reduce((s, o) => s + o.w, 0), surv = 1;
    for (let i = 0; i < pts.length;) {
      const t = pts[i].t; let d = 0, c = 0;
      while (i < pts.length && pts[i].t === t) { if (pts[i].observed) d += pts[i].w; else c += pts[i].w; i++; }
      if (d > 0 && atRisk > 0) { surv *= 1 - d / atRisk; if (1 - surv >= q) return t; }
      atRisk -= d + c;
    }
    return null;
  }
  function priorObs(work, weight) {
    return [0.8, 0.9, 1, 1.1, 1.25].map(f => ({ t: work * f, observed: true, w: weight / 5 }));
  }
  function estimate(recs, profile, center, weight) {
    const obs = priorObs(center, weight).concat(recs.map(r => Object.assign({ w: 1 }, fadeOf(r, profile))));
    const q = kmQuantile(obs, P.quantile);
    if (q !== null) return q;
    const reach = Math.max.apply(null, obs.map(o => o.t));
    return reach * (1 + P.exploreStep);
  }
  function step(prev, raw) { return clamp(clamp(raw, prev * (1 - P.maxStep), prev * (1 + P.maxStep)), P.workMin, P.workMax); }

  /* Add one finished stretch and re-estimate. Returns a new profile. */
  function learn(profile, rec) {
    const records = (profile.records || []).concat([rec]).slice(-P.window * 3);
    const out = Object.assign({}, profile, { records, workByTod: Object.assign({}, profile.workByTod) });
    if (profile.fixed || !ready(records)) return out;
    const recent = records.slice(-P.window);
    out.work = step(profile.work, estimate(recent, out, profile.start.work, P.priorWeight));
    const tod = rec.tod;
    if (tod) {
      const mine = records.filter(r => r.tod === tod).slice(-P.window);
      if (mine.length >= P.todMinObs) {
        const prev = profile.workByTod[tod] || out.work;
        out.workByTod[tod] = step(prev, estimate(mine, out, out.work, P.todWeight));
      }
    }
    return out;
  }

  /* During a stretch: should Lumi suggest a break now? live = { attempts[], suggestions[] }. */
  function suggestNow(live, nowMin, plan, profile) {
    const sug = live.suggestions || [];
    if (sug.length > P.maxResuggest) return null;
    const last = sug.length ? sug[sug.length - 1] : null;
    if (last !== null) {
      const snooze = Math.max(P.snoozeMin, P.snoozeShare * plan.work);
      return nowMin >= last + snooze ? { reason: "again" } : null;
    }
    if (nowMin >= plan.work) return { reason: "due" };
    if (nowMin < Math.max(P.workMin, P.fadeMinShare * plan.work)) return null;
    const at = (live.attempts || []).filter(a => a <= nowMin);
    const n = at.length;
    const k = P.clusterSize;
    if (n >= k && nowMin - at[n - 1] <= 2) {
      const g = clusterGap(profile);
      let ok = true;
      for (let i = n - k + 1; i < n; i++) if (at[i] - at[i - 1] > g) ok = false;
      if (ok) return { reason: "fading" };
    }
    return null;
  }

  /* fp rate share at minute t of a stretch whose break is due at work minutes. */
  function rhythmShare(t, work) {
    if (t < work) return P.rampFloor + (1 - P.rampFloor) * (t / work);
    return P.taperFloor + (1 - P.taperFloor) * Math.exp(-(t - work) / (P.taperTau * work));
  }

  /* fp for a stretch. rec = { length, offset?, attempts[], idle: [{from,to}] }.
   * offset: minutes carried over when the last break wasn't a real one. */
  function scoreStretch(rec, plan) {
    const off = rec.offset || 0;
    const att = rec.attempts || [];
    const gaps = (rec.idle || []).filter(g => g.to > g.from);
    let active = 0, idleCredit = 0;
    for (let m = 0; m < Math.floor(rec.length); m++) {
      const gap = gaps.find(g => m >= g.from && m < g.to);
      let w = 1;
      if (gap) {
        const credited = gap.to - gap.from <= P.idleCreditMaxMin && gap.to < rec.length;
        if (!credited) continue;
        w = P.idleCreditRate;
      }
      let f = rhythmShare(m + off, plan.work);
      for (const a of att) if (a <= m && m - a < P.distractRecoverMin)
        f *= P.distractDip + (1 - P.distractDip) * ((m - a) / P.distractRecoverMin);
      if (gap) idleCredit += f * w; else active += f;
    }
    idleCredit = Math.min(idleCredit, active * P.idleCreditShare / (1 - P.idleCreditShare));
    return Math.round((active + idleCredit) * P.basePerMin);
  }

  /* fp for a break, and how much of the stretch clock it resets. */
  function scoreBreak(b, plan) {
    const away = Math.max(0, Math.min(b.awayMin || 0, plan.rest));
    const earned = (b.workedMin || 0) >= P.breakMinWorkShare * plan.work;
    const real = (b.awayMin || 0) >= P.breakAwayShare * plan.rest;
    const reset = real ? 1 : Math.min(1, (b.awayMin || 0) / (P.breakAwayShare * plan.rest));
    return { fp: earned ? Math.round(away * P.breakRate * P.basePerMin) : 0, real, carry: Math.round((b.clockMin || 0) * (1 - reset)) };
  }

  /* Budget: minutes of work fp stands for. */
  function workEstimate(fp) { return Math.round(fp / P.basePerMin); }

  const api = { DEFAULTS, get P() { return P; }, configure, START, startRhythm, todOf, newProfile, restFor, planFor, baseGap, clusterGap, fadeOf, kmQuantile,
                learn, suggestNow, rhythmShare, scoreStretch, scoreBreak, workEstimate };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.LumiAutopilot = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
