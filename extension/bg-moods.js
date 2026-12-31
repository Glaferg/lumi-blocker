"use strict";
/* Moods glue: Gamer history, period summaries, ratings, export.
 * Owns gamerHistory and lastPeriod. Subscribes to session and break events.
 * Reads break/session snapshots through LumiBreaks; never writes check-in or watch keys. */
const MOODS_HISTORY_KEY = "gamerHistory";
const MOODS_PERIOD_KEY = "lastPeriod";
const MOODS_COMBO_RESET_KEY = "gamerComboReset";
let moodsComboResetBeats = null;

async function moodsHistory() {
  try { return (await browser.storage.local.get(MOODS_HISTORY_KEY))[MOODS_HISTORY_KEY] || []; } catch (e) { return []; }
}
async function moodsSaveHistory(hist) {
  try { await browser.storage.local.set({ [MOODS_HISTORY_KEY]: hist }); } catch (e) { /* ignore */ }
}
async function moodsLastPeriod() {
  try { return (await browser.storage.local.get(MOODS_PERIOD_KEY))[MOODS_PERIOD_KEY] || null; } catch (e) { return null; }
}
async function moodsSavePeriod(summary) {
  try { await browser.storage.local.set({ [MOODS_PERIOD_KEY]: summary }); } catch (e) { /* ignore */ }
}

async function moodsEnrichStatus(out, now, pr, live) {
  if (!out || !pr || !pr.eff || !pr.eff.gamer || !live) return out;
  const snap = globalThis.LumiBreaks && typeof LumiBreaks.sessionSnapshot === "function"
    ? LumiBreaks.sessionSnapshot(now) : null;
  if (!snap || !snap.session) return out;
  const MOOD = globalThis.LumiMoods;
  const AP = globalThis.LumiAutopilot;
  const partial = snap.partial || [];
  const j = MOOD.judgeSession(snap.session.stretches.concat(partial), { live: true, workType: snap.session.workType });
  const sr = j.stretches.length ? j.stretches[j.stretches.length - 1] : null;
  const sessFp = snap.session.fp + (live.onBreak ? 0 : AP.scoreStretch(partial[0].rec, live.plan));
  const hist = await moodsHistory();
  const curBoo = !live.onBreak && partial[0] && MOOD.liveBeatBoo({ rec: partial[0].rec, plan: live.plan }, { workType: snap.session.workType });
  const liveCombo = moodsLiveCombo(j);
  out.gamer = { full: snap.gamerFull, booNow: curBoo, combo: liveCombo, bestCombo: j.bestCombo, last: j.last,
                stretch: sr ? { judgment: sr.judgment, combo: sr.combo } : null, fp: sessFp,
                best: MOOD.bestAt(hist, (now - snap.session.startedAt) / 60000, snap.session.workType),
                perfectBreaks: snap.session.breaks.filter(MOOD.isPerfectBreak).length };
  return out;
}

async function moodsFinishPeriod(now, pr, sess, fpState) {
  if (!sess || !sess.stretches.length) return null;
  const MOOD = globalThis.LumiMoods;
  const gFull = !sess.shortGamer;
  let chain = MOOD.endChain(pr.eff);
  if (!gFull && pr.eff.gamer) chain = [];
  const hist = await moodsHistory();
  const summary = MOOD.summarize(Object.assign({}, sess, { workType: sess.workType || "screen", minutes: Math.round((now - sess.startedAt) / 60000), endedAt: now }), hist);
  summary.chain = chain;
  if (pr.eff.gamer && fpState) fpState.total += summary.bonus.fp + summary.bonus.extra;
  if (gFull && (chain.length || (await loadPrefs()).rateFocus === true)) {
    await moodsSaveHistory(MOOD.addHistory(hist, summary));
  }
  await moodsSavePeriod(summary);
  if (chain.length) {
    try { await browser.tabs.create({ url: browser.runtime.getURL("period-done.html"), active: true }); } catch (e) { /* no tabs */ }
  }
  return summary;
}

async function moodsMessageRatings(msg) {
  if (msg.cmd === "autopilot-rate-get") {
    const p = await loadPrefs();
    return { on: p.rateFocus === true };
  }
  if (msg.cmd === "autopilot-rate-set") {
    const p = Object.assign({}, await loadPrefs(), { rateFocus: msg.on === true });
    await savePrefs(p); return { on: p.rateFocus };
  }
  if (msg.cmd === "autopilot-rate") return (async () => {
    const MOOD = globalThis.LumiMoods;
    const hist = await moodsHistory();
    let at = Number(msg.at) || 0;
    if (!at) { try { at = ((await moodsLastPeriod()) || {}).at || 0; } catch (e) { at = 0; } }
    await moodsSaveHistory(MOOD.rateSession(hist, at, msg.rating));
    return { ok: true };
  })();
  if (msg.cmd === "autopilot-export") return { history: await moodsHistory() };
  return undefined;
}

function moodsLiveCombo(judged) {
  const MOOD = globalThis.LumiMoods;
  if (!judged) return 0;
  if (moodsComboResetBeats == null || !MOOD || typeof MOOD.comboAfterReset !== "function") return judged.combo || 0;
  return MOOD.comboAfterReset(judged, moodsComboResetBeats);
}

async function moodsLoadComboReset() {
  try {
    const rec = (await browser.storage.local.get(MOODS_COMBO_RESET_KEY))[MOODS_COMBO_RESET_KEY];
    moodsComboResetBeats = rec && Number.isFinite(Number(rec.beats)) ? Number(rec.beats) : null;
  } catch (e) { moodsComboResetBeats = null; }
}

async function moodsResetCombo() {
  const now = Date.now();
  const snap = globalThis.LumiBreaks && typeof LumiBreaks.sessionSnapshot === "function"
    ? LumiBreaks.sessionSnapshot(now) : null;
  const MOOD = globalThis.LumiMoods;
  let beats = 0;
  if (MOOD && snap && snap.session) {
    const judged = MOOD.judgeSession((snap.session.stretches || []).concat(snap.partial || []), {
      live: true, workType: snap.session.workType
    });
    beats = judged.beats || 0;
  }
  moodsComboResetBeats = beats;
  try { await browser.storage.local.set({ [MOODS_COMBO_RESET_KEY]: { beats: beats, at: now } }); } catch (e) { /* ignore */ }
  return { combo: 0, beats: beats };
}

async function moodsHurryUpMessage(msg) {
  if (msg.cmd === "moods-hurry-up-get") {
    const p = await loadPrefs();
    const ready = !!(globalThis.LumiMoods && LumiMoods.HURRY_UP_READY);
    return { on: p.hurryUpCountdown === true, ready: ready };
  }
  if (msg.cmd === "moods-hurry-up-set") {
    const ready = !!(globalThis.LumiMoods && LumiMoods.HURRY_UP_READY);
    if (!ready) return { on: false, ready: false };
    const p = Object.assign({}, await loadPrefs(), { hurryUpCountdown: msg.on === true });
    await savePrefs(p);
    return { on: p.hurryUpCountdown === true, ready: true };
  }
  return undefined;
}

try {
  if (globalThis.LumiBus && typeof LumiBus.on === "function") {
    LumiBus.on("session-ended", function () {
      moodsComboResetBeats = null;
      try {
        if (typeof browser !== "undefined" && browser.storage && browser.storage.local && browser.storage.local.remove)
          browser.storage.local.remove(MOODS_COMBO_RESET_KEY);
      } catch (e) { /* ignore */ }
    });
    LumiBus.on("break-started", function () {});
    LumiBus.on("break-ended", function () {});
    LumiBus.on("beat-tick", function () {});
    LumiBus.on("checkin-answered", function () {});
    LumiBus.on("strike-added", function () {});
  }
} catch (e) { /* bus optional in partial boots */ }

globalThis.LumiMoodsGlue = {
  history: moodsHistory,
  saveHistory: moodsSaveHistory,
  lastPeriod: moodsLastPeriod,
  savePeriod: moodsSavePeriod,
  enrichStatus: moodsEnrichStatus,
  finishPeriod: moodsFinishPeriod,
  messageRatings: moodsMessageRatings,
  liveCombo: moodsLiveCombo,
  resetCombo: moodsResetCombo,
  loadComboReset: moodsLoadComboReset,
  hurryUpMessage: moodsHurryUpMessage
};
try { moodsLoadComboReset(); } catch (e) { /* ignore */ }
