"use strict";
/* Lumi moods: which extra panels and screens a person gets, and Gamer's scoring.
 * Pure rules. Moods add to existing pages; nothing shows unless its mood is on.
 * Zen turns every mood off (and Autopilot, unless "keep Autopilot" is on) without
 * changing the saved choices. fp and Gamer history never leave this browser. */
(function (root) {
  const AP = (typeof module !== "undefined" && module.exports) ? require("./autopilot-logic.js") : root.LumiAutopilot;
  const MOODS = ["gamer", "budget", "stats"];
  const BUDGET_READY = false;    // Budget is recorded from the survey, but has no screens yet.
  const HURRY_UP_READY = false;  // Gamer hurry-up overlay is built, but not activated.

  /* Saved moods, plus a one-time move from the old planned checkboxes. */
  function cleanMoods(p) {
    p = p || {};
    const m = p.moods && typeof p.moods === "object" ? p.moods : null;
    if (!m) return {
      gamer: p.hardcoreGamerVibes === true || p.gamerVibes === true,
      budget: false,
      stats: p.showSessionStatistics === true || p.showSessionStats === true,
      zen: false, zenKeepAutopilot: false
    };
    return { gamer: m.gamer === true, budget: m.budget === true, stats: m.stats === true,
             zen: m.zen === true, zenKeepAutopilot: m.zenKeepAutopilot === true };
  }
  function breakStyleOf(p) { return p && p.breakStyle === "rhythm" ? "rhythm" : "autopilot"; }
  /* Old "I'll take my breaks myself" is gone. Those users get a gentle Autopilot rhythm. */
  function migrateBreakStyle(p) {
    const prefs = Object.assign({}, p || {});
    if (prefs.breakStyle === "self") {
      prefs.breakStyle = "autopilot";
      if (prefs.autopilotMode !== "quiet" && prefs.autopilotMode !== "loud") prefs.autopilotMode = "quiet";
    }
    return prefs;
  }
  function hasBreakMode(p) { return !!p && (p.autopilotMode === "quiet" || p.autopilotMode === "loud"); }

  /* What is actually on right now. */
  function effective(p) {
    const m = cleanMoods(p);
    const breaks = hasBreakMode(p) && (!m.zen || m.zenKeepAutopilot);
    if (m.zen) return { zen: true, gamer: false, budget: false, stats: false, autopilot: breaks };
    return { zen: false, gamer: m.gamer && breaks, budget: m.budget && breaks, stats: m.stats, autopilot: breaks };
  }

  const COPY = {
    needBreaks: "Gamer runs on Lumi's breaks, so I'll keep a gentle rhythm going. You can always skip one.",
    keptBreaks: "Gamer runs on Lumi's breaks, so I kept a gentle rhythm going. You can always skip one."
  };

  /* Turn a mood on or off. Gamer and Budget need a break mode; if there is none,
   * Autopilot comes on (quiet) with a gentle note. Returns { prefs, note }. */
  function setMood(p, name, on) {
    const prefs = Object.assign({}, p);
    const m = cleanMoods(p);
    let note = "";
    if (name === "zen") m.zen = !!on;
    else if (name === "zenKeepAutopilot") m.zenKeepAutopilot = !!on;
    else if (MOODS.includes(name)) m[name] = !!on;
    else return { prefs, note };
    if ((name === "gamer" || name === "budget") && on && !hasBreakMode(prefs)) {
      prefs.autopilotMode = "quiet";
      prefs.breakStyle = breakStyleOf(prefs);
      note = COPY.needBreaks;
    }
    prefs.moods = m;
    return { prefs, note };
  }
  /* Change how breaks happen: Autopilot suggestions, or a fixed work/break rhythm. */
  function setBreaks(p, style, mode) {
    const prefs = Object.assign({}, p);
    let note = "";
    prefs.breakStyle = style === "rhythm" ? "rhythm" : "autopilot";
    prefs.autopilotMode = mode === "loud" || mode === "quiet" ? mode : (hasBreakMode(p) ? p.autopilotMode : "quiet");
    return { prefs, note };
  }

  /* End-of-period screens, in order, skipping moods the person doesn't have. */
  function endChain(eff) {
    const out = [];
    if (eff.gamer) out.push("gamer");
    if (eff.budget && BUDGET_READY) out.push("budget");
    if (eff.stats) out.push("stats");
    return out;
  }

  /* ---------- Gamer scoring (DDR-strict) ----------
   * Every work stretch has exactly five beats, each one fifth of the planned stretch
   * (25 min → 5 min beats, 60 min → 12 min beats). Each beat is judged only on its
   * own slice: the share of that beat's minutes that slipped. Same bands as before.
   * Overtime past the planned stretch counts as slip inside the fifth beat, so a
   * stretch never grows extra beats. The share is internal: screens only show the
   * judgment and combo. Short still spells (reading, paper work) are judged by the
   * next active beat. */
  const BEATS_PER_STRETCH = 5;
  const BEAT_MIN = 5;                 // beat length of the classic 25-minute stretch
  const SLIP = { perfect: 0.02, good: 0.1, ok: 0.28 };
  const WEIGHT = { perfect: 1, streak: 1, good: 0.6, ok: 0.2, boo: -0.25 };
  const STREAK_AT = 3, QUIET_BEAT_SHARE = 0.6, SELF_COVER_MIN = 5, QUIET_OK_SHARE = 0.4;
  const BEAT_READY_MIN = 3;           // a partial beat is judged once it has this many minutes
  function beatLenOf(plan) { return Math.max(1, Number(plan && plan.work) || 25) / BEATS_PER_STRETCH; }
  function beatIndexOf(minute, plan) {
    const len = beatLenOf(plan);
    return Math.min(BEATS_PER_STRETCH - 1, Math.max(0, Math.floor(minute / len)));
  }
  function currentBeatIndex(n, plan) {
    if (!(n > 0)) return 0;
    if (n >= (plan && plan.work)) return BEATS_PER_STRETCH - 1;
    const len = beatLenOf(plan);
    if (Math.abs(n / len - Math.round(n / len)) < 1e-6) return Math.min(BEATS_PER_STRETCH - 1, Math.round(n / len));
    return beatIndexOf(n, plan);
  }
  function minutesInBeat(mins, bi, plan) {
    const len = beatLenOf(plan), out = [], idx = [];
    for (let m = 0; m < mins.length; m++) {
      if (beatIndexOf(m, plan) === bi) { out.push(mins[m]); idx.push(m); }
    }
    return { slice: out, idx, len };
  }
  function beatReady(slice, plan) { return slice.length >= Math.min(BEAT_READY_MIN, beatLenOf(plan)); }
  function isQuietBeat(slice) { return slice.length > 0 && slice.filter(x => x.quiet).length / slice.length >= QUIET_BEAT_SHARE; }
  /* "Ready to start?" work types: quiet allowance, then OK up to quietOk; lotsQuiet
   * is when the end screen suggests "Screen and paper" next round. */
  const WORK_TYPES = {
    screen: { quiet: 0.25, quietOk: 0.4, sPlus: true, lotsQuiet: 0.3 },
    mixed: { quiet: 0.5, quietOk: 0.65, sPlus: false, lotsQuiet: 1 },
    paper: { quiet: 0.75, quietOk: 0.9, sPlus: false, lotsQuiet: 1 }
  };
  const WORK_LABELS = { screen: "on screen", mixed: "screen and paper", paper: "paper" };
  function workTypeOf(t) { return WORK_TYPES[t] ? t : "screen"; }
  const ORDER = { perfect: 0, streak: 0, good: 1, ok: 2, boo: 3 };
  const worse = (a, b) => (!a ? b : !b ? a : ORDER[a] >= ORDER[b] ? a : b);
  const PERFECT_BREAK_FP = 250, ALL_PERFECT_EXTRA = 50;

  /* Per minute: how much slipped (0..1) and whether it was a credited still minute. */
  function minuteSlips(rec, plan, workType) {
    const WT = WORK_TYPES[workTypeOf(workType)];
    const P = AP.P, off = rec.offset || 0, att = rec.attempts || [];
    const gaps = (rec.idle || []).filter(g => g.to > g.from);
    const L = Math.floor(rec.length || 0);
    const base = Math.max(L, plan.work);
    const quietCap = WT.quiet * base;          // within the allowance: judged by the next active beat
    const quietOkCap = WT.quietOk * base;      // up to the OK cutoff: OK; above it: Boo
    let quiet = 0;
    const out = [];
    for (let m = 0; m < L; m++) {
      const t = m + off;
      if (t >= plan.work) { out.push({ slip: 1, quiet: false, tier: null }); continue; }   // overtime sits in the last beat
      const gap = gaps.find(g => m >= g.from && m < g.to);
      if (gap) {
        const short = gap.to - gap.from <= P.idleCreditMaxMin;
        if (!short) { out.push({ slip: 1, quiet: false, tier: null }); continue; }
        quiet++;
        if (quiet <= quietCap) out.push({ slip: 0, quiet: true, tier: null });
        else if (quiet <= quietOkCap) out.push({ slip: 0, quiet: false, tier: "ok" });
        else out.push({ slip: 1, quiet: false, tier: "boo" });
        continue;
      }
      const best = t < plan.work ? AP.rhythmShare(t, plan.work) : 1;
      let f = AP.rhythmShare(t, plan.work);
      for (const a of att) if (a <= m && m - a < P.distractRecoverMin) f *= P.distractDip + (1 - P.distractDip) * ((m - a) / P.distractRecoverMin);
      out.push({ slip: Math.max(0, 1 - f / best), quiet: false, tier: null });
    }
    return out;
  }
  function judgeShare(x) { return x <= SLIP.perfect ? "perfect" : x <= SLIP.good ? "good" : x <= SLIP.ok ? "ok" : "boo"; }

  /* Is the beat in progress right now already a Boo? Same rules as a finished beat,
   * on the minutes so far of the current beat only (new five-beat boundaries).
   * opts: { current: true } = the person is on a flagged distraction right now.
   * A self-report that keeps the beat within the OK band turns it into an OK (shown again). */
  function liveBeatBoo(stretch, opts) {
    if (!stretch || !stretch.rec) return false;
    const o = opts || {};
    const workType = workTypeOf(o.workType);
    const s = stretch, mins = minuteSlips(s.rec, s.plan, workType);
    const beatLen = beatLenOf(s.plan);
    const bi = currentBeatIndex(mins.length, s.plan);
    const { slice: part, idx } = minutesInBeat(mins, bi, s.plan);
    const start = idx.length ? idx[0] : (bi * beatLen);
    const att = s.rec.attempts || [], self = (s.rec.selfReports || []).slice().sort((a, b) => a - b);
    const share = part.length ? part.reduce((a, x) => a + x.slip, 0) / part.length : 0;
    const inCur = x => beatIndexOf(x, s.plan) === bi && x >= start - 1e-9;
    const inPrev = x => bi > 0 && beatIndexOf(x, s.plan) === bi - 1;
    const covered = a => self.some(x => (inCur(x) || inPrev(x)) && Math.abs(x - a) <= SELF_COVER_MIN);
    let floor = null;
    if (att.some(a => inCur(a) && !covered(a))) floor = "boo";
    if (o.current && !self.some(inCur)) floor = "boo";
    if (self.some(inCur)) floor = worse(floor, share <= SLIP.ok ? "ok" : "boo");
    if (part.some(x => x.tier === "boo")) floor = "boo";
    else if (part.some(x => x.tier === "ok")) floor = worse(floor, "ok");
    if (s.rec.overstayBoo && bi === 0) return true;
    if (!part.length && !o.current) return false;
    const quiet = part.length && part.filter(x => x.quiet).length === part.length;
    const base = quiet ? null : judgeShare(share);
    return worse(base, floor) === "boo";
  }

  /* Judge beats across a session's stretches. Perfect and Good keep the combo; OK and
   * Boo break it; a Perfect with the combo at 3+ shows as streak. A quiet beat waits
   * for the next active beat in its stretch and takes its judgment; if the stretch
   * ends first it takes the last active beat's, or Good if there is none.
   * opts.live: trailing quiet beats are reported as pending instead of guessed. */
  function judgeSession(stretches, opts) {
    const workType = workTypeOf(opts && opts.workType);
    const live = !!(opts && opts.live);
    const counts = { perfect: 0, streak: 0, good: 0, ok: 0, boo: 0 };
    let combo = 0, bestCombo = 0, beats = 0, points = 0, last = null, lastActive = null, pending = 0;
    const results = [];
    const beatJudgments = [];
    const list = stretches || [];
    list.forEach((s, si) => {
      const mins = minuteSlips(s.rec, s.plan, workType);
      const raw = [], floors = [];
      const att = s.rec.attempts || [], self = (s.rec.selfReports || []).slice().sort((a, b) => a - b);
      let quietRun = false;
      for (let bi = 0; bi < BEATS_PER_STRETCH; bi++) {
        const { slice, idx } = minutesInBeat(mins, bi, s.plan);
        if (!beatReady(slice, s.plan)) continue;
        const share = slice.reduce((a, x) => a + x.slip, 0) / slice.length;
        const quiet = isQuietBeat(slice);
        const inb = x => idx.indexOf(x) >= 0 || (idx.length && x >= idx[0] && x <= idx[idx.length - 1]);
        const inPrev = x => bi > 0 && beatIndexOf(x, s.plan) === bi - 1;
        const selfHere = self.some(inb);
        /* A flagged distraction is a Boo, unless the person owned it with a
         * self-report (this beat or the one before) and got back within the OK band. */
        const flagged = att.some(a => inb(a) && !self.some(x => (inb(x) || inPrev(x)) && Math.abs(x - a) <= SELF_COVER_MIN));
        let floor = null;
        if (flagged) floor = "boo";
        if (selfHere) floor = worse(floor, share <= SLIP.ok ? "ok" : "boo");
        if (slice.some(x => x.tier === "boo")) floor = "boo";
        else if (slice.some(x => x.tier === "ok")) floor = worse(floor, "ok");
        if (s.rec.overstayBoo && bi === 0) floor = "boo";   // the break before ran too long
        if (quiet) { raw.push(null); quietRun = true; }
        else {
          let j = judgeShare(share);
          if (quietRun) {
            /* Back from reading: carries only what slipped while active. */
            const act = slice.filter(x => !x.quiet);
            j = judgeShare(act.reduce((a, x) => a + x.slip, 0) / Math.max(1, act.filter(x => x.tier !== "ok").length));
            quietRun = false;
          }
          raw.push(j);
        }
        floors.push(floor);
      }
      /* Resolve quiet beats. */
      const isLast = si === list.length - 1;
      let tail = 0;
      for (let i = raw.length - 1; i >= 0 && raw[i] === null; i--) tail++;
      let next = null;
      for (let i = raw.length - 1; i >= 0; i--) {
        if (raw[i] !== null) { next = raw[i]; continue; }
        if (next) raw[i] = next;
      }
      for (let i = 0; i < raw.length; i++) {
        if (raw[i] === null) {
          if (live && isLast) { pending = raw.length - i; break; }
          raw[i] = lastActive || "good";
        } else lastActive = raw[i];
        let j = worse(raw[i], floors[i]);
        if (j === "perfect" || j === "good") combo++; else combo = 0;
        if (j === "perfect" && combo >= STREAK_AT) j = "streak";
        bestCombo = Math.max(bestCombo, combo);
        counts[j]++; beats++; points += WEIGHT[j]; last = j;
        beatJudgments.push(j);
      }
      /* The stretch's own callout: its last beat's judgment, or the whole-stretch
       * share when the stretch was too short for a beat. */
      const share = mins.reduce((a, x) => a + x.slip, 0) / Math.max(mins.length, s.plan.work, 1);
      const lastBeat = raw.length ? raw[raw.length - 1] : null;
      results.push({ judgment: lastBeat || (tail ? "pending" : judgeShare(share)), combo, slipShare: Math.round(share * 1000) / 1000 });
    });
    const accuracy = beats ? Math.max(0, points / beats) : 0;
    const fullCombo = beats > 0 && counts.ok === 0 && counts.boo === 0;
    let quietMin = 0, allMin = 0;
    for (const s of list) for (const g of (s.rec.idle || [])) { const len = g.to - g.from; if (len > 0 && len <= AP.P.idleCreditMaxMin) quietMin += len; }
    for (const s of list) allMin += Math.floor(s.rec.length || 0);
    return { counts, beats, accuracy: Math.round(accuracy * 1000) / 1000, combo, bestCombo, fullCombo,
             last: pending ? "pending" : last, pending, stretches: results, workType, beatJudgments,
             quietShare: allMin ? Math.round(quietMin / allMin * 1000) / 1000 : 0 };
  }

  /* After a hurry-up miss, live combo starts over from the next beat.
   * Past beats stay in the session record; only the running combo changes. */
  function comboAfterReset(judged, resetBeats) {
    if (!judged) return 0;
    if (resetBeats == null || !(resetBeats >= 0)) return judged.combo || 0;
    const log = judged.beatJudgments || [];
    if (log.length <= resetBeats) return 0;
    let combo = 0;
    for (let i = resetBeats; i < log.length; i++) {
      const j = log[i];
      if (j === "perfect" || j === "streak" || j === "good") combo++;
      else combo = 0;
    }
    return combo;
  }

  const GRADES = ["F", "D", "C", "B", "A", "S", "S+"];
  function durationBucket(min) { return Math.max(30, Math.round((min || 0) / 30) * 30); }
  function bucketLabel(min) { const b = durationBucket(min); return b % 60 === 0 ? (b / 60) + "h" : b >= 60 ? Math.floor(b / 60) + "h " + (b % 60) + "m" : b + "m"; }

  /* The fixed bar every grade has to clear. S+ is the AAA: every beat Perfect or
   * Good, no OK or Boo anywhere, and accuracy 0.97 or more. S allows one Boo at most. */
  const BAR = { "S+": 0.98, S: 0.9, A: 0.76, B: 0.62, C: 0.48, D: 0.3 };
  function absoluteGrade(j) {
    const a = j.accuracy;
    if (a >= BAR["S+"] && j.fullCombo) return "S+";
    if (a >= BAR.S && j.counts.boo <= 1) return "S";
    return a >= BAR.A ? "A" : a >= BAR.B ? "B" : a >= BAR.C ? "C" : a >= BAR.D ? "D" : "F";
  }
  /* Own-history grade at the same length (last 30 periods there), as a percentile. */
  const REL_MIN = 3, REL_WINDOW = 30;
  function relativeGrade(accuracy, past) {
    const below = past.filter(a => a < accuracy).length + 0.5 * past.filter(a => a === accuracy).length;
    const frac = below / past.length;
    return frac >= 0.9 ? "S" : frac >= 0.55 ? "A" : frac >= 0.25 ? "B" : frac >= 0.08 ? "C" : frac >= 0.02 ? "D" : "F";
  }
  /* The grade is the lower of the fixed bar and your own history, so it is never
   * handed out: beating your past self can't lift a sloppy period, and a period that
   * clears the bar still has to measure up to your own form. S+ is only the AAA. */
  function sameKind(h, b, workType) { return h.bucket === b && workTypeOf(h.workType) === workTypeOf(workType); }
  function grade(judged, history, minutes, workType) {
    const j = typeof judged === "number" ? { accuracy: judged, fullCombo: judged >= BAR["S+"], counts: { boo: 0 } } : judged;
    const b = durationBucket(minutes);
    const past = (history || []).filter(h => sameKind(h, b, workType)).map(h => h.accuracy).slice(-REL_WINDOW);
    let abs = absoluteGrade(j);
    if (abs === "S+" && !WORK_TYPES[workTypeOf(workType)].sPlus) abs = "S";   // only on-screen sessions reach S+
    const newBest = past.length > 0 && j.accuracy > Math.max.apply(null, past);
    if (abs === "S+" || past.length < REL_MIN) return { grade: abs, relative: false, newBest, absolute: abs };
    const rel = relativeGrade(j.accuracy, past);
    const g = GRADES[Math.min(GRADES.indexOf(abs), GRADES.indexOf(rel))];
    return { grade: g, relative: GRADES.indexOf(rel) < GRADES.indexOf(abs), newBest, absolute: abs };
  }
  function bestAt(history, minutes, workType) {
    const b = durationBucket(minutes);
    let best = null;
    for (const h of history || []) if (sameKind(h, b, workType) && (best === null || GRADES.indexOf(h.grade) > GRADES.indexOf(best))) best = h.grade;
    return best;
  }

  /* Best-of titles, only against your own periods of the same length. The biggest
   * record actually beaten wins: ever > this year > this month > this week > today.
   * A window with no earlier period in it can't be beaten (no "best today" for the
   * first period of the day), and a first-ever period at a length is just "on the board". */
  const BEST_TIERS = [
    { key: "ever", title: "NEW BEST EVER!", chase: "Best ever" },
    { key: "year", title: "NEW BEST THIS YEAR!", chase: "This year's best" },
    { key: "month", title: "NEW BEST THIS MONTH!", chase: "This month's best" },
    { key: "week", title: "NEW BEST THIS WEEK!", chase: "This week's best" },
    { key: "today", title: "NEW BEST TODAY!", chase: "Today's best" }
  ];
  function windowStart(key, at) {
    const d = new Date(at);
    if (key === "ever") return -Infinity;
    if (key === "year") return new Date(d.getFullYear(), 0, 1).getTime();
    if (key === "month") return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    if (key === "week") { const day = (d.getDay() + 6) % 7; return new Date(d.getFullYear(), d.getMonth(), d.getDate() - day).getTime(); }
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }
  function bestOf(accuracy, at, minutes, history, workType) {
    const b = durationBucket(minutes);
    const wt = workTypeOf(workType);
    const label = bucketLabel(minutes) + (wt === "screen" ? "" : ", " + WORK_LABELS[wt]);
    const past = (history || []).filter(h => sameKind(h, b, wt) && (h.at || 0) <= at);
    if (!past.length) return { tier: null, first: true, line: "First " + label + " on the board." };
    let chase = null;
    for (const t of BEST_TIERS) {
      const from = windowStart(t.key, at);
      const scope = past.filter(h => (h.at || 0) >= from);
      if (!scope.length) continue;
      const top = scope.reduce((a, h) => (h.accuracy > a.accuracy ? h : a));
      if (accuracy > top.accuracy) return { tier: t.key, first: false, line: t.title + " (" + label + ")" };
      chase = { t, top };
    }
    return { tier: null, first: false, line: chase.t.chase + " at " + label + ": " + chase.top.grade + ". Chase it!" };
  }

  /* Computer minutes during a break. Prefer the recorded usedMin; else rest minus away. */
  const PERFECT_BREAK_USE_MAX = 1;
  function breakUsedMin(b) {
    if (!b) return Infinity;
    if (b.usedMin != null && Number.isFinite(Number(b.usedMin))) return Number(b.usedMin);
    return Math.max(0, (Number(b.rest) || 0) - (Number(b.awayMin) || 0));
  }
  /* A perfect break: taken at the first offer, after real work, and at most 1 minute
   * of computer use. More than 1 minute is not Perfect. No other grace. */
  function isPerfectBreak(b) { return !!(b && b.firstOffer && b.earned && breakUsedMin(b) <= PERFECT_BREAK_USE_MAX); }
  function bonus(breaks) {
    const list = breaks || [];
    const perfect = list.filter(isPerfectBreak).length;
    const all = list.length > 0 && perfect === list.length;
    return { breaks: list.length, perfect, fp: perfect * PERFECT_BREAK_FP, allPerfect: all, extra: all ? ALL_PERFECT_EXTRA : 0 };
  }

  const ENCOURAGE = {
    "S+": "UNREAL. New personal best! Somebody stop this person!",
    "S": "Huge! That was a clean run. Bet you can't do it twice.",
    "A": "Great work! Because this message is pre-recorded, any observations related to your performance are speculation on our part. Please disregard any undeserved compliments.",
    "B": "Solid! A couple of wobbles, but the beat held. Run it back!",
    "C": "[insert placeholder for thoughtful encouragement here]",
    "D": "Come on! You can do better!",
    "F": "...bruh. Relax and feel the rhythm."
  };
  /* S+ with no history yet: earned on the same bar, just not a personal best yet. */
  const ENCOURAGE_FIRST_SPLUS = "UNREAL. Somebody stop this person!";

  const BREAK_WORDS = {
    perfect: "PERFECT BREAK!",
    good: "Break done. Not a PERFECT, no bonus. The next one's yours.",
    combo: n => "Combo x" + n + "!",
    offer: "Take it now and stay off the screen for a PERFECT break.",
    onBreak: "Hands off the keyboard! Stay away for a PERFECT.",
    newBest: "NEW BEST!"
  };
  /* Live beat calls in the popup (Gamer only). They can sting a little. */
  const BEAT_WORDS = {
    perfect: "PERFECT!",
    streak: "PERFECT!",
    good: "Good.",
    ok: "OK... combo dropped.",
    boo: "BOO! Combo's gone. Get back on the beat!",
    pending: "Quiet beat... your next beat decides it."
  };

  const PAPER_HINT = "Lots of paper time! Try 'Screen and paper' next round.";

  /* Everything the end screen needs, from one finished period. */
  function summarize(session, history) {
    const wt = workTypeOf(session.workType);
    const j = judgeSession(session.stretches, { workType: wt });
    const minutes = session.minutes || 0;
    const g = grade(j, history, minutes, wt);
    const at = session.endedAt || 0;
    const best = bestOf(j.accuracy, at, minutes, history, wt);
    const lotsQuiet = wt === "screen" && j.quietShare > WORK_TYPES.screen.lotsQuiet;
    const bo = bonus(session.breaks);
    const workFp = session.fp || 0;
    return { at: session.endedAt || 0, minutes, bucket: durationBucket(minutes), label: bucketLabel(minutes),
             workType: wt, lotsQuiet, paperHint: lotsQuiet ? PAPER_HINT : "",
             counts: j.counts, beats: j.beats, accuracy: j.accuracy, bestCombo: j.bestCombo, fullCombo: j.fullCombo,
             grade: g.grade, relative: g.relative, absolute: g.absolute, newBest: best.tier === "ever", bestTier: best.tier, bestLine: best.line,
             bestBefore: bestAt(history, minutes, wt),
             encouragement: g.grade === "S+" && best.tier !== "ever" ? ENCOURAGE_FIRST_SPLUS : ENCOURAGE[g.grade], bonus: bo, fp: workFp, total: workFp + bo.fp + bo.extra,
             quietShare: j.quietShare,
             slipShare: j.stretches.length ? Math.round(j.stretches.reduce((a, x) => a + (x.slipShare || 0), 0) / j.stretches.length * 1000) / 1000 : 0,
             selfReports: (session.stretches || []).reduce((a, s) => a + ((s.rec.selfReports || []).length), 0),
             attempts: (session.stretches || []).reduce((a, s) => a + ((s.rec.attempts || []).length), 0),
             focusedMin: AP.workEstimate(workFp) };
  }
  /* Keep history small and local. */
  function addHistory(history, summary) {
    return (history || []).concat([{ at: summary.at, bucket: summary.bucket, minutes: summary.minutes, accuracy: summary.accuracy, grade: summary.grade,
                  workType: workTypeOf(summary.workType), fp: summary.total, counts: summary.counts, quietShare: summary.quietShare,
                  slipShare: summary.slipShare, selfReports: summary.selfReports }]).slice(-200);
  }
  /* Long block warning: a rough fp haul if the rhythm holds. */
  function estimateFp(minutes, plan) {
    const cyc = plan.work + plan.rest;
    let fp = 0, left = minutes;
    while (left > 0) {
      const w = Math.min(plan.work, left);
      fp += AP.scoreStretch({ length: w }, plan); left -= w;
      if (left > 0) { const r = Math.min(plan.rest, left); fp += AP.scoreBreak({ awayMin: r, workedMin: w }, plan).fp; left -= r; }
    }
    return Math.round(fp / 100) * 100 || 0;
  }

  /* Export for comparing your own focus ratings with Lumi's grades. Local only. */
  const GRADE_SCORE = { F: 0, D: 1, C: 2, B: 3, A: 4, S: 5, "S+": 6 };
  function csvCell(v) { const t = v == null ? "" : String(v); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }
  function localStamp(at) {
    const d = new Date(at || 0), p = n => String(n).padStart(2, "0");
    return { date: d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()), time: p(d.getHours()) + ":" + p(d.getMinutes()) };
  }
  const pct = x => Math.round((Number(x) || 0) * 1000) / 10;
  function sessionsCsv(history) {
    const rows = [["date", "time", "minutes", "work_type", "grade", "grade_score", "accuracy", "fp", "perfect", "good", "ok", "boo",
                   "quiet_pct", "slip_pct", "self_reports", "focus_rating"]];
    for (const h of history || []) {
      const t = localStamp(h.at), c = h.counts || {};
      rows.push([t.date, t.time, h.minutes != null ? h.minutes : h.bucket, workTypeOf(h.workType), h.grade, GRADE_SCORE[h.grade],
                 h.accuracy, h.fp, (c.perfect || 0) + (c.streak || 0), c.good || 0, c.ok || 0, c.boo || 0,
                 h.quietShare != null ? pct(h.quietShare) : "", h.slipShare != null ? pct(h.slipShare) : "",
                 h.selfReports != null ? h.selfReports : "", h.rating != null ? h.rating : ""]);
    }
    return rows.map(r => r.map(csvCell).join(",")).join("\n") + "\n";
  }
  function daysCsv(history) {
    const days = new Map();
    for (const h of history || []) {
      const d = localStamp(h.at).date, e = days.get(d) || { n: 0, ratings: [], scores: [] };
      e.n++; if (h.rating != null) e.ratings.push(h.rating);
      if (GRADE_SCORE[h.grade] != null) e.scores.push(GRADE_SCORE[h.grade]);
      days.set(d, e);
    }
    const avg = a => a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length * 100) / 100 : "";
    const rows = [["date", "sessions", "avg_focus_rating", "avg_grade_score"]];
    for (const d of [...days.keys()].sort()) { const e = days.get(d); rows.push([d, e.n, avg(e.ratings), avg(e.scores)]); }
    return rows.map(r => r.map(csvCell).join(",")).join("\n") + "\n";
  }
  /* Save a rating on the session that ended at `at`. */
  function rateSession(history, at, rating) {
    const r = Math.round(Number(rating));
    if (!(r >= 1 && r <= 5)) return history || [];
    return (history || []).map(h => (h.at === at ? Object.assign({}, h, { rating: r }) : h));
  }

  const api = { MOODS, BUDGET_READY, HURRY_UP_READY, cleanMoods, breakStyleOf, migrateBreakStyle, hasBreakMode, effective, setMood, setBreaks, endChain, COPY, comboAfterReset,
                BEAT_MIN, BEATS_PER_STRETCH, beatLenOf, SLIP, WEIGHT, QUIET_OK_SHARE, WORK_TYPES, WORK_LABELS, workTypeOf, PAPER_HINT, SELF_COVER_MIN, minuteSlips, judgeShare, STREAK_AT, BAR, absoluteGrade, relativeGrade, BEAT_WORDS, liveBeatBoo, PERFECT_BREAK_FP, ALL_PERFECT_EXTRA, PERFECT_BREAK_USE_MAX, breakUsedMin, judgeSession, GRADES, durationBucket,
                bucketLabel, grade, bestAt, BEST_TIERS, bestOf, isPerfectBreak, bonus, ENCOURAGE, BREAK_WORDS, summarize, addHistory, estimateFp, GRADE_SCORE, sessionsCsv, daysCsv, rateSession };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.LumiMoods = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
