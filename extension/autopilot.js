const AP_OVERSTAY_GRACE_MIN = 2;   // still away this long after the break ended = too long
/* Break overstay: still away AP_OVERSTAY_GRACE_MIN after a break ended = the pause ran too long.
 * Nag once, and (Gamer) the current beat is a Boo. */
async function apFocusWindow(windowId) {
  try {
    if (windowId != null && browser.windows) await browser.windows.update(windowId, { focused: true, drawAttention: true });
    else if (browser.windows) {
      const w = await browser.windows.getLastFocused();
      if (w) await browser.windows.update(w.id, { focused: true, drawAttention: true });
    }
  } catch (e) { /* no windows API */ }
}
async function apFocusBreakScreen(tab) {
  try {
    if (tab && tab.id != null) await browser.tabs.update(tab.id, { active: true });
    await apFocusWindow(tab && tab.windowId);
  } catch (e) { /* no tabs */ }
}

async function apOpenOverstayNag() {
  const url = browser.runtime.getURL("autopilot-break.html?overstay=1");
  try {
    const open = await browser.tabs.query({ url: browser.runtime.getURL("autopilot-break.html") + "*" });
    if (open.length) { await browser.tabs.update(open[0].id, { active: true, url }); await apFocusBreakScreen(open[0]); return; }
    const tab = await browser.tabs.create({ url, active: true });
    await apFocusBreakScreen(tab);
  } catch (e) { /* no tabs */ }
}

/* Break audio: "mute tabs" when a break starts. Lumi remembers exactly which tabs it
 * muted and unmutes only those; tabs the person muted themselves are never touched. */
const AP_MUTED_KEY = "autopilotMutedTabs";
async function apMuteForBreak() {
  try {
    const p = await loadPrefs();
    if (p.breakAudio !== "mute") return;
    const tabs = await browser.tabs.query({});
    const stored = (await browser.storage.local.get(AP_MUTED_KEY))[AP_MUTED_KEY] || [];
    const mine = new Set(stored);
    for (const t of tabs) {
      if (!t.audible || (t.mutedInfo && t.mutedInfo.muted)) continue;
      try { await browser.tabs.update(t.id, { muted: true }); mine.add(t.id); } catch (e) { /* gone */ }
    }
    await browser.storage.local.set({ [AP_MUTED_KEY]: [...mine] });
  } catch (e) { /* no tabs */ }
}
async function apUnmuteAfterBreak() {
  try {
    const ids = (await browser.storage.local.get(AP_MUTED_KEY))[AP_MUTED_KEY] || [];
    for (const id of ids) {
      try {
        const t = await browser.tabs.get(id);
        if (t && t.mutedInfo && t.mutedInfo.muted && t.mutedInfo.reason === "extension") await browser.tabs.update(id, { muted: false });
      } catch (e) { /* closed */ }
    }
    await browser.storage.local.remove(AP_MUTED_KEY);
  } catch (e) { /* ignore */ }
}
/* Autopilot's overall rhythm: the long-run learned work length over all history (not the
 * time-of-day or latest adjustment). Before anything is learned, the survey start. */
function apOverallSuggestion(p) {
  const prof = apState && apState.profile;
  const drift = ["short", "medium", "long"].includes(p && p.autopilotDrift) ? p.autopilotDrift : "medium";
  if (prof && prof.work && AP.planFor(prof, null).source === "learned") {
    const work = Math.round(prof.work);
    return { work, rest: AP.restFor(prof, work), learned: true };
  }
  const st = (prof && prof.start) || AP.startRhythm(drift);
  return { work: st.work, rest: st.rest, learned: false };
}
"use strict";
/* Lumi Autopilot (preview): suggests breaks during a long block.
 * Background glue around autopilot-logic.js (LumiAutopilot). Loaded after
 * background.js and uses its globals (watchCache, W, loadPrefs, updateToolbar).
 * Quiet: Lumi turns white in the toolbar and the popup offers the break.
 * Loud: a break tab opens with a suggested break timer.
 * Everything stays in this browser's storage. */
const AP = globalThis.LumiAutopilot;
const MOOD = globalThis.LumiMoods;
const AP_KEY = "autopilot";
const AP_ALARM = "lumi-autopilot-tick";
const AP_IDLE_SECONDS = 60;
var apState = null;           // { profile, live, fp }
var apIdleSince = null;       // ms when the computer went idle, or null

async function apLoad() {
  if (apState) return apState;
  let s = null;
  try { s = (await browser.storage.local.get(AP_KEY))[AP_KEY]; } catch (e) { s = null; }
  apState = s && s.profile ? s : { profile: null, live: null, fp: { total: 0 } };
  return apState;
}
async function apSave() { try { await browser.storage.local.set({ [AP_KEY]: apState }); } catch (e) { /* ignore */ } }
async function apPrefs() {
  const p = MOOD.migrateBreakStyle(await loadPrefs());
  const eff = MOOD.effective(p);
  const mode = eff.autopilot ? p.autopilotMode : "off";   // Zen without "keep Autopilot" pauses it
  const drift = ["short", "medium", "long"].includes(p.autopilotDrift) ? p.autopilotDrift : "medium";
  const style = MOOD.breakStyleOf(p);
  const rhythm = { work: clampMin(p.rhythmWork, 10, 120, 50), rest: clampMin(p.rhythmRest, 1, 30, 10) };
  const gamerMin = clampMin(p.gamerMinMinutes, 5, 180, 20);
  return { mode, drift, style, rhythm, eff, setMode: p.autopilotMode || "off", gamerMin };
}
function clampMin(v, lo, hi, d) { v = Math.round(Number(v)); return Number.isFinite(v) && v >= lo && v <= hi ? v : d; }
let apPrefsCache = null;
/* A steady rhythm never adapts; Autopilot uses what it has learned. */
function apPlan(now) {
  const pr = apPrefsCache;
  if (pr && pr.style === "rhythm") return { work: pr.rhythm.work, rest: pr.rhythm.rest, source: "fixed" };
  return AP.planFor(apState.profile, now);
}
function apMin(live, now) { return (now - live.stretchStart) / 60000; }
function apDay(now) { const d = new Date(now); return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate(); }

function apNewStretch(now, offset) {
  const plan = apPlan(now);
  return { stretchStart: now, offset: offset || 0, plan, attempts: [], selfReports: [], checkins: [], idle: [], suggestions: [],
           pending: null, onBreak: null, fp: apState.live ? apState.live.fp : 0 };
}
function apRecord(live, now) {
  const length = Math.max(0, Math.round(apMin(live, now)));
  const idle = live.idle.slice();
  if (apIdleSince && apIdleSince >= live.stretchStart) idle.push({ from: Math.round((apIdleSince - live.stretchStart) / 60000), to: length });
  return { overstayBoo: !!live.overstayBoo, length, offset: live.offset, attempts: live.attempts, selfReports: live.selfReports || [], checkins: live.checkins, idle,
           plannedWork: live.plan.work, tod: AP.todOf(live.stretchStart), day: apDay(live.stretchStart) };
}
/* Close the current stretch: score it and learn from it. */
function apCloseStretch(now) {
  const live = apState.live;
  const rec = apRecord(live, now);
  const fp = AP.scoreStretch(rec, live.plan);
  live.fp += fp; apState.fp.total += fp;
  if (rec.length >= 5 && live.plan.source !== "fixed") apState.profile = AP.learn(apState.profile, rec);
  if (apState.session) { apState.session.stretches.push({ rec, plan: live.plan }); apState.session.fp += fp; }
  return rec;
}

/* A long block: at least one full work + rest cycle left when the session started. */
/* Planned block length in minutes; null when it isn't known up front (runs to the 12 h cap). */
function apWatch() {
  try {
    if (globalThis.LumiBlocking && typeof LumiBlocking.watch === "function") return LumiBlocking.watch();
  } catch (e) { /* glue tests stub watchCache */ }
  return typeof watchCache !== "undefined" ? watchCache : null;
}
function apPlannedMin() {
  const st = apWatch();
  if (!st || !st.endsAt) return null;
  const len = (st.endsAt - (st.startedAt || Date.now())) / 60000;
  return len >= 719 ? null : len;
}
/* Is this session long enough for the full Gamer (Ready to start?, combo, end screen, records)? */
function apGamerFull(now, pr) {
  const x = (pr || apPrefsCache || {}).gamerMin || 20;
  const len = apPlannedMin();
  if (len !== null) return len >= x;
  const st = apWatch();
  return !!st && (now - (st.startedAt || now)) / 60000 >= x;
}
function apLongBlock(now) {
  const st = apWatch();
  if (!W.isActive(st, now)) return false;
  const plan = apPlan(now);
  return (st.endsAt - (st.startedAt || now)) >= (plan.work + plan.rest) * 60000;
}

async function autopilotTick(now) {
  now = now || Date.now();
  const pr = apPrefsCache = await apPrefs();
  await apLoad();
  if (pr.mode === "off") { if (apState.live) { if (!apState.live.onBreak) apCloseStretch(now); await apUnmuteAfterBreak(); apState.live = null; apState.session = null; await apSave(); apIcon(); } return { mode: "off" }; }
  if (!apState.profile) apState.profile = AP.newProfile(AP.startRhythm(pr.drift));
  const active = W.isActive(apWatch(), now);
  const gamerShortOk = active && pr.eff.gamer;   // short blocks with Gamer on still earn fp and judgments
  if (!active || !(apLongBlock(now) || gamerShortOk)) {
    if (apState.live) { if (!apState.live.onBreak) apCloseStretch(now); await apUnmuteAfterBreak(); apState.live = null; await apFinishPeriod(now, pr); await apSave(); apIcon(); }
    return { mode: pr.mode, running: false };
  }
  if (!apState.live) {
    apState.live = apNewStretch(now, 0);
    apState.session = { startedAt: now, stretches: [], breaks: [], fp: 0, workType: apNextWorkType || "screen" };
    apState.session.shortGamer = !apGamerFull(now, pr);
    if (apState.session.shortGamer && apPlannedMin() === null) apState.session.openEnded = true;
    apNextWorkType = null;
  }
  const live = apState.live;
  /* Open-ended session that passes X minutes: Gamer comes on fully from here (no Ready to start?). */
  if (apState.session && apState.session.shortGamer && apState.session.openEnded && apGamerFull(now, pr)) apState.session.shortGamer = false;
  if (live.onBreak) {
    if (now >= live.onBreak.endsAt) {
      const wasIdle = !!(live.onBreak.idleFrom || apIdleSince);
      const endedAt = live.onBreak.endsAt;
      await apEndBreak(now);
      if (apState.live) apState.live.breakIdleWatch = endedAt;   // watch for leaving after the timer, even if they were here at the end
    }    await apSave();
    return autopilotStatus(now);
  }
  if (live.breakIdleWatch) {
    if (!apIdleSince) live.breakIdleWatch = null;           // came back in time
    else if (now - live.breakIdleWatch >= AP_OVERSTAY_GRACE_MIN * 60000) {
      live.breakIdleWatch = null;
      live.overstayBoo = true;                               // Gamer: this beat is a Boo
      await apOpenOverstayNag();
    }
  }
  if (!live.pending) {
    const m = apMin(live, now);
    const sg = (live.plan && live.plan.source === "fixed")
      ? (m >= live.plan.work && !(live.suggestions || []).length ? { reason: "due" } : null)
      : AP.suggestNow(live, m, live.plan, apState.profile);
    if (sg) {
      live.suggestions.push(Math.round(m));
      live.pending = { reason: sg.reason, at: now };
      apIcon();
      await apMuteForBreak();          // mute as soon as the break popup/screen appears
      await apFocusWindow();
      if (pr.mode === "loud") await apOpenTab();
    }
  }
  await apSave();
  return autopilotStatus(now);
}

async function apOpenTab() {
  const url = browser.runtime.getURL("autopilot-break.html");
  try {
    const open = await browser.tabs.query({ url });
    if (open.length) { await browser.tabs.update(open[0].id, { active: true }); await apFocusBreakScreen(open[0]); return; }
    const tab = await browser.tabs.create({ url, active: true });
    await apFocusBreakScreen(tab);
  } catch (e) { /* no tabs */ }
}

/* Popup pause button: start a break now, even before Lumi suggested one. Same flow as
 * taking a break (blocking stays on, break timer, paused icon, tab muting if chosen).
 * Only while Autopilot (or Budget) runs a work stretch. It was not taken at an offer,
 * so it is not a first-offer break and earns no PERFECT break bonus. */
async function autopilotBreakEarly(now) {
  now = now || Date.now();
  const pr = await apPrefs();
  await apLoad();
  const live = apState.live;
  if (pr.mode === "off" || !(pr.eff.autopilot || pr.eff.budget) || !live || live.onBreak) return autopilotStatus(now);
  const hadOffer = !!live.pending;
  const st = await autopilotTakeBreak(now);
  if (!hadOffer && apState.live && apState.live.onBreak) { apState.live.onBreak.firstOffer = false; await apSave(); }
  if (apState.live && apState.live.onBreak) await apOpenTab();   // the user asked: show the recommended break
  return autopilotStatus(now);
}
async function autopilotTakeBreak(now) {
  now = now || Date.now();
  await apLoad();
  const live = apState.live;
  if (!live || live.onBreak) return autopilotStatus(now);
  const rec = apCloseStretch(now);
  const active = rec.length - (rec.idle || []).reduce((s, g) => s + Math.max(0, g.to - g.from), 0);
  live.onBreak = { firstOffer: live.suggestions.length <= 1, startedAt: now, endsAt: now + live.plan.rest * 60000, rest: live.plan.rest,
                   workedMin: active, clockMin: rec.length + (live.offset || 0), awayMs: 0, idleFrom: apIdleSince };
  live.pending = null;
  await apSave(); apIcon();
  await apMuteForBreak();
  await apFocusWindow();
  try { if (globalThis.LumiBus) LumiBus.emit("break-started", { at: now }); } catch (e) { /* ignore */ }
  return autopilotStatus(now);
}
async function apEndBreak(now) {
  await apUnmuteAfterBreak();
  const live = apState.live, b = live.onBreak;
  let away = b.awayMs;
  const from = Math.max(b.startedAt, b.idleFrom || apIdleSince || Infinity);
  if ((b.idleFrom || apIdleSince) && from < now) away += Math.min(now, b.endsAt) - from;
  const br = AP.scoreBreak({ awayMin: Math.round(away / 60000), workedMin: b.workedMin, clockMin: b.clockMin }, live.plan);
  live.fp += br.fp; apState.fp.total += br.fp;
  const fp = live.fp;
  const elapsed = Math.max(0, Math.min(now, b.endsAt) - b.startedAt);
  const usedMin = Math.max(0, (elapsed - away) / 60000);
  const brk = { firstOffer: !!b.firstOffer, earned: br.fp > 0, awayMin: Math.round(away / 60000), rest: b.rest, usedMin };
  const perfect = MOOD.isPerfectBreak(brk);
  if (apState.session) { apState.session.breaks.push(brk); apState.session.fp += br.fp; }
  apState.live = apNewStretch(now, br.carry);
  apState.live.fp = fp;
  apState.live.lastBreak = { fp: br.fp, real: br.real, perfect, at: now };
  apIcon();
  try { if (globalThis.LumiBus) LumiBus.emit("break-ended", { at: now, perfect: perfect }); } catch (e) { /* ignore */ }
}
async function autopilotSkip(now) {
  now = now || Date.now();
  await apLoad();
  if (apState.live) apState.live.pending = null;
  await apUnmuteAfterBreak();
  await apSave(); apIcon();
  return autopilotStatus(now);
}
async function autopilotEndBreakNow(now) {
  now = now || Date.now();
  await apLoad();
  if (apState.live && apState.live.onBreak) { await apEndBreak(now); await apSave(); }
  return autopilotStatus(now);
}

async function autopilotStatus(now) {
  now = now || Date.now();
  const pr = await apPrefs();
  await apLoad();
  const live = apState.live;
  const out = { mode: pr.mode, style: pr.style, running: !!live, plan: live ? live.plan : AP.planFor(apState.profile, now) };
  if (!live) return out;
  out.minutesIn = Math.floor(apMin(live, now));
  out.pending = live.pending;
  out.lastBreak = live.lastBreak || null;
  if (live.onBreak) out.onBreak = { msLeft: Math.max(0, live.onBreak.endsAt - now), rest: live.onBreak.rest };
  out.moods = pr.eff;
  if (typeof moodsEnrichStatus === "function") await moodsEnrichStatus(out, now, pr, live);
  else if (pr.eff.gamer && apState.session) {
    const partial = live.onBreak ? [] : [{ rec: apRecord(live, now), plan: live.plan }];
    const j = MOOD.judgeSession(apState.session.stretches.concat(partial), { live: true, workType: apState.session.workType });
    const sr = j.stretches.length ? j.stretches[j.stretches.length - 1] : null;
    const sessFp = apState.session.fp + (live.onBreak ? 0 : AP.scoreStretch(partial[0].rec, live.plan));
    const hist = await apHistory();
    const curBoo = !live.onBreak && MOOD.liveBeatBoo({ rec: partial[0].rec, plan: live.plan }, { workType: apState.session.workType });
    out.gamer = { full: apGamerFull(now, pr), booNow: curBoo, combo: j.combo, bestCombo: j.bestCombo, last: j.last,
                  stretch: sr ? { judgment: sr.judgment, combo: sr.combo } : null, fp: sessFp, best: MOOD.bestAt(hist, (now - apState.session.startedAt) / 60000, apState.session.workType),
                  perfectBreaks: apState.session.breaks.filter(MOOD.isPerfectBreak).length };
  }
  return out;
}

async function apHistory() {
  if (typeof moodsHistory === "function") return moodsHistory();
  try { return (await browser.storage.local.get("gamerHistory")).gamerHistory || []; } catch (e) { return []; }
}
/* End of a period: build the end screens (Gamer, later Budget, then Stats) for the moods that are on. */
async function apFinishPeriod(now, pr) {
  const sess = apState.session;
  apState.session = null;
  if (typeof moodsFinishPeriod === "function") return moodsFinishPeriod(now, pr, sess, apState.fp);
  if (!sess || !sess.stretches.length) return null;
  const gFull = !sess.shortGamer;
  let chain = MOOD.endChain(pr.eff);
  if (!gFull && pr.eff.gamer) chain = [];   // short Gamer block: no end screen at all
  const hist = await apHistory();
  const summary = MOOD.summarize(Object.assign({}, sess, { workType: sess.workType || "screen", minutes: Math.round((now - sess.startedAt) / 60000), endedAt: now }), hist);
  summary.chain = chain;
  if (pr.eff.gamer) apState.fp.total += summary.bonus.fp + summary.bonus.extra;
  if (gFull && (chain.length || (await loadPrefs()).rateFocus === true)) {
    try { await browser.storage.local.set({ gamerHistory: MOOD.addHistory(hist, summary) }); } catch (e) { /* ignore */ }
  }
  try { await browser.storage.local.set({ lastPeriod: summary }); } catch (e) { /* ignore */ }
  if (chain.length) {
    try { await browser.tabs.create({ url: browser.runtime.getURL("period-done.html"), active: true }); } catch (e) { /* no tabs */ }
  }
  return summary;
}

function breaksSessionSnapshot(now) {
  now = now || Date.now();
  const live = apState && apState.live;
  return {
    session: apState && apState.session,
    gamerFull: apGamerFull(now, apPrefsCache),
    partial: live && !live.onBreak ? [{ rec: apRecord(live, now), plan: live.plan }] : []
  };
}
globalThis.LumiBreaks = {
  sessionSnapshot: breaksSessionSnapshot,
  live: function () { return apState && apState.live; }
};

/* Hooks kept for glue tests; production notices arrive on LumiBus. */
function autopilotNoteAttempt(n) {
  if (!apState || !apState.live || apState.live.onBreak) return;
  const m = Math.round(apMin(apState.live, Date.now()));
  for (let i = 0; i < (n || 1); i++) apState.live.attempts.push(m);
  apSave();
}
/* "I'm distracted": the person says so themselves (Gamer: an OK if they get back). */
function autopilotNoteSelfReport() {
  if (!apState || !apState.live || apState.live.onBreak) return;
  if (!apState.live.selfReports) apState.live.selfReports = [];
  apState.live.selfReports.push(Math.round(apMin(apState.live, Date.now())));
  apSave();
}
function autopilotNoteCheckin(focused) {
  if (!apState || !apState.live || apState.live.onBreak) return;
  if (!focused) {
    if (!apState.live.selfReports) apState.live.selfReports = [];
    apState.live.selfReports.push(Math.round(apMin(apState.live, Date.now())));
  }
  apState.live.checkins.push({ at: Math.round(apMin(apState.live, Date.now())), focused: !!focused });
  apSave();
}
/* Quiet signal: Lumi turns white while a break is offered or running. */
function autopilotIconOverride() {
  const live = apState && apState.live;
  if (!live || !(live.pending || live.onBreak)) return null;
  return { path: { 16: "icons/paused-16.png", 32: "icons/paused-32.png", 48: "icons/paused-48.png", 96: "icons/paused-96.png", 128: "icons/paused-128.png" }, title: live.onBreak ? "Lumi: on a break" : "Lumi: break time" };
}
function apIcon() { try { updateToolbar(); } catch (e) { /* headless */ } }

function apOnIdle(state) {
  const now = Date.now();
  if (state === "active") {
    if (apIdleSince && apState && apState.live) {
      const live = apState.live;
      if (live.onBreak) live.onBreak.awayMs += Math.max(0, Math.min(now, live.onBreak.endsAt) - Math.max(apIdleSince, live.onBreak.startedAt));
      else {
        const from = Math.max(0, Math.round((apIdleSince - live.stretchStart) / 60000)), to = Math.round(apMin(live, now));
        // A long time away in the middle of work is a break Lumi didn't have to suggest.
        if (to - from >= live.plan.rest) {
          apIdleSince = null;
          const rec = apRecord(live, apIdleSince || now);
          rec.length = from; live.idle = live.idle.filter(g => g.to <= from);
          const fp = AP.scoreStretch(rec, live.plan); live.fp += fp; apState.fp.total += fp;
          if (rec.length >= 5 && live.plan.source !== "fixed") apState.profile = AP.learn(apState.profile, rec);
          const br = AP.scoreBreak({ awayMin: to - from, workedMin: from, clockMin: from + (live.offset || 0) }, live.plan);
          live.fp += br.fp; apState.fp.total += br.fp;
          if (apState.session) {
            apState.session.stretches.push({ rec, plan: live.plan }); apState.session.fp += fp + br.fp;
            apState.session.breaks.push({ firstOffer: false, earned: br.fp > 0, awayMin: to - from, rest: live.plan.rest });
          }
          const keep = live.fp;
          apState.live = apNewStretch(now, br.carry); apState.live.fp = keep;
        } else if (to > from) live.idle.push({ from, to });
      }
      apSave();
    }
    apIdleSince = null;
  } else if (!apIdleSince) {
    apIdleSince = now - AP_IDLE_SECONDS * 1000;
    if (apState && apState.live && apState.live.onBreak && !apState.live.onBreak.idleFrom) apState.live.onBreak.idleFrom = apIdleSince;
  }
}

try {
  if (globalThis.LumiBus && typeof LumiBus.on === "function") {
    LumiBus.on("distraction-closed", function (p) { autopilotNoteAttempt(p && p.count); });
    LumiBus.on("self-report", function () { autopilotNoteSelfReport(); });
    LumiBus.on("checkin-answered", function (p) { autopilotNoteCheckin(p && p.focused); });
    LumiBus.on("session-ended", function (p) { autopilotTick(p && p.now).catch(function () {}); });
    LumiBus.on("beat-tick", function (p) { autopilotTick(p && p.now).catch(function () {}); });
  }
} catch (e) { /* bus optional in partial boots */ }
try {
  if (browser.idle) {
    browser.idle.setDetectionInterval(AP_IDLE_SECONDS);
    browser.idle.onStateChanged.addListener(apOnIdle);
  }
} catch (e) { /* no idle API */ }
try {
  browser.alarms.create(AP_ALARM, { periodInMinutes: 1 });
  browser.alarms.onAlarm.addListener(al => { if (al.name === AP_ALARM) autopilotTick().catch(() => {}); });
} catch (e) { /* no alarms */ }

/* Routed here from background.js's message handler. */
/* Mood and break changes read, change and save prefs; run them one at a time so quick clicks don't undo each other. */
var apSerialTail = Promise.resolve();
function apSerial(fn) {
  const run = apSerialTail.then(fn, fn);
  apSerialTail = run.catch(() => null);
  return run;
}
function autopilotMessage(msg) {
  if (/^autopilot-(rate|export)/.test(msg.cmd)) return (typeof moodsMessageRatings === "function" ? moodsMessageRatings(msg) : autopilotMessageRatings(msg));
  if (msg.cmd === "autopilot-status") return autopilotStatus();
  if (msg.cmd === "autopilot-take-break") return autopilotTakeBreak();
  if (msg.cmd === "autopilot-break-early") return autopilotBreakEarly();
  if (msg.cmd === "autopilot-skip") return autopilotSkip();
  if (msg.cmd === "autopilot-end-break") return autopilotEndBreakNow();
  if (msg.cmd === "autopilot-period") return (async () => {
    if (typeof moodsLastPeriod === "function") return moodsLastPeriod();
    try { return (await browser.storage.local.get("lastPeriod")).lastPeriod || null; } catch (e) { return null; }
  })();
  if (msg.cmd === "autopilot-break-audio") return apSerial(async () => {
    const prefs = Object.assign({}, await loadPrefs(), { breakAudio: msg.value === "mute" ? "mute" : "off" });
    await savePrefs(prefs); return { ok: true, breakAudio: prefs.breakAudio };
  });
  if (msg.cmd === "autopilot-gamer-min") return apSerial(async () => {
    const prefs = Object.assign({}, await loadPrefs(), { gamerMinMinutes: clampMin(msg.minutes, 5, 180, 20) });
    await savePrefs(prefs); return { ok: true, gamerMinMinutes: prefs.gamerMinMinutes };
  });
  if (msg.cmd === "autopilot-moods") return (async () => {
    const p = await loadPrefs();
    try { await apLoad(); } catch (e) { /* ignore */ }
    return { overallSuggestion: apOverallSuggestion(p), breakAudio: p.breakAudio === "mute" ? "mute" : "off",
    gamerMinMinutes: clampMin(p.gamerMinMinutes, 5, 180, 20), moods: MOOD.cleanMoods(p), effective: MOOD.effective(p), breakStyle: MOOD.breakStyleOf(p), autopilotMode: p.autopilotMode || "off",
             drift: p.autopilotDrift || "medium", rhythm: { work: p.rhythmWork || 50, rest: p.rhythmRest || 10 } };
  })();
  if (msg.cmd === "autopilot-mood-set") return apSerial(async () => {
    const r = MOOD.setMood(await loadPrefs(), msg.name, msg.on === true);
    await savePrefs(r.prefs); await autopilotTick();
    return { ok: true, note: r.note, moods: MOOD.cleanMoods(r.prefs), effective: MOOD.effective(r.prefs) };
  });
  if (msg.cmd === "autopilot-breaks-set") return apSerial(async () => {
    const r = MOOD.setBreaks(await loadPrefs(), msg.style, msg.mode);
    if (msg.style === "rhythm") { r.prefs.rhythmWork = clampMin(msg.work, 10, 120, r.prefs.rhythmWork || 50); r.prefs.rhythmRest = clampMin(msg.rest, 1, 30, r.prefs.rhythmRest || 10); }
    await savePrefs(r.prefs); await autopilotTick();
    return { ok: true, note: r.note, autopilotMode: r.prefs.autopilotMode, breakStyle: r.prefs.breakStyle };
  });
  /* Long block warning's Auto-Break: make sure breaks are on, then the block starts as asked. */
  if (msg.cmd === "autopilot-ensure") return (async () => {
    const p = await loadPrefs();
    if (MOOD.hasBreakMode(p)) return { ok: true };
    const r = MOOD.setBreaks(p, "autopilot", "quiet");
    await savePrefs(r.prefs);
    return { ok: true, turnedOn: true };
  })();
  if (msg.cmd === "autopilot-set") return (async () => {
    const prefs = Object.assign({}, await loadPrefs());
    if (["off", "quiet", "loud"].includes(msg.mode)) prefs.autopilotMode = msg.mode;
    if (["short", "medium", "long"].includes(msg.drift)) {
      prefs.autopilotDrift = msg.drift;
      await apLoad();
      if (!apState.profile || !(apState.profile.records || []).length) apState.profile = AP.newProfile(AP.startRhythm(msg.drift));
      await apSave();
    }
    await savePrefs(prefs);
    return autopilotTick();
  })();
  throw new Error("unknown autopilot command");
}

/* Work type from "Ready to start?": carried into the session so Gamer judges quiet time by it. */
var apNextWorkType = null;
function autopilotSetWorkType(t) { apNextWorkType = t; }
async function autopilotMoodsEffective() { return MOOD.effective(await loadPrefs()); }
/* "Ready to start?" asks for the plan before the session exists. */
async function autopilotPlanPreview() { try { apPrefsCache = await apPrefs(); return apPlan(Date.now()); } catch (e) { return null; } }

/* Focus ratings and export. */
async function autopilotMessageRatings(msg) {
  if (msg.cmd === "autopilot-rate-get") {
    const p = await loadPrefs();
    return { on: p.rateFocus === true };
  }
  if (msg.cmd === "autopilot-rate-set") {
    const p = Object.assign({}, await loadPrefs(), { rateFocus: msg.on === true });
    await savePrefs(p); return { on: p.rateFocus };
  }
  if (msg.cmd === "autopilot-rate") return (async () => {
    const hist = await apHistory();
    let at = Number(msg.at) || 0;
    if (!at) { try { at = ((await browser.storage.local.get("lastPeriod")).lastPeriod || {}).at || 0; } catch (e) { at = 0; } }
    await browser.storage.local.set({ gamerHistory: MOOD.rateSession(hist, at, msg.rating) });
    return { ok: true };
  })();
  if (msg.cmd === "autopilot-export") return { history: await apHistory() };
  return undefined;
}
