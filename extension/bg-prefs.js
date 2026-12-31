"use strict";
/* Prefs and settings. Owns the prefs and settings storage keys.
 * Other modules read through LumiPrefs; writes emit prefs-changed. */
const PREFS_KEY = "prefs";
const SETTINGS_KEY = "settings";
var prefsCache = { defaultMinutes: 15, level: "balanced", approvalMode: "wait" };
var prefsHooks = { afterLoad: null, afterSave: null };

function prefsLogic() { return globalThis.WatchLogic; }

function clampStoredMinutes(raw, max) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(max, Math.round(n));
}

async function loadPrefs() {
  const W = prefsLogic();
  const r = await browser.storage.local.get(PREFS_KEY);
  const p = r[PREFS_KEY] || {};
  prefsCache = {
    defaultMinutes: W.normalizeDefaultMinutes(p.defaultMinutes == null ? W.DEFAULT_MINUTES : p.defaultMinutes),
    level: p.level === "light" || p.level === "thorough" ? p.level : "balanced",
    approvalMode: p.approvalMode === "lumi" ? "lumi" : "wait",
    lumiOpinionOn: p.lumiOpinionOn !== false,
    blockingStrictness: p.blockingStrictness === "gentle" ? "gentle" : "close",
    /* 2.1.9: "When I open a distracting tab". Separate from Blocking strictness. */
    distractingTabAction: (p.distractingTabAction === "soft" || p.blockingStrictness === "soft") ? "soft" : "close",
    /* 2.1.0: Beta Test Mode and Shadow mode left Settings, so they stay off after an upgrade. */
    betaTest: false,
    betaIdentity: typeof p.betaIdentity === "string" ? p.betaIdentity : "",
    checkInOn: p.checkInOn === true || (p.checkInOn !== false && Number(p.checkInMinutes) > 0),
    checkBeforeVisit: p.checkBeforeVisit !== false,
    coverPauseSeconds: W.clampCoverSeconds(p.coverPauseSeconds == null ? W.COVER_DEFAULT_SECONDS : p.coverPauseSeconds),
    checkInMinutes: clampStoredMinutes(p.checkInMinutes, 240),
    followUpMinutes: clampStoredMinutes(p.followUpMinutes, 240),
    strikeLimit: W.strikeLimitOf(p),
    aiChatCheckOn: p.aiChatCheckOn !== false,
    aiChatCheckMinutes: W.clampChatMinutes(p.aiChatCheckMinutes == null ? W.AI_CHAT_DEFAULT_MINUTES : p.aiChatCheckMinutes),
    searchResultsCheckOn: p.searchResultsCheckOn !== false,
    shadowMode: false,
    timerDoneInterrupt: p.timerDoneInterrupt === true,
    cacheDistractions: p.cacheDistractions === true,
    logVacation: p.logVacation === true,
    /* Autopilot (preview): break suggestions during long blocks. Off unless chosen. */
    autopilotMode: p.autopilotMode === "quiet" || p.autopilotMode === "loud" ? p.autopilotMode : "off",
    autopilotDrift: p.autopilotDrift === "short" || p.autopilotDrift === "long" ? p.autopilotDrift : "medium",
    /* Moods replace the old planned "Hardc0re Gamer Vibes" / "Show Session Statistics" checkboxes (moved once here). */
    moods: globalThis.LumiMoods ? LumiMoods.cleanMoods(p) : p.moods,
    breakAudio: p.breakAudio === "mute" ? "mute" : "off",
    breakStyle: p.breakStyle === "rhythm" ? "rhythm" : "autopilot",
    rhythmWork: Number.isFinite(Number(p.rhythmWork)) && p.rhythmWork >= 10 && p.rhythmWork <= 120 ? Number(p.rhythmWork) : 50,
    rhythmRest: Number.isFinite(Number(p.rhythmRest)) && p.rhythmRest >= 1 && p.rhythmRest <= 30 ? Number(p.rhythmRest) : 10,
    lastWorkType: ["screen", "mixed", "paper"].includes(p.lastWorkType) ? p.lastWorkType : "screen",
    gamerMinMinutes: Number.isFinite(Number(p.gamerMinMinutes)) && Number(p.gamerMinMinutes) >= 5 && Number(p.gamerMinMinutes) <= 180 ? Number(p.gamerMinMinutes) : 20,
    hurryUpCountdown: p.hurryUpCountdown === true,
    /* "Rate my focus after sessions": off unless chosen; a personal test build may default it on. */
    rateFocus: typeof p.rateFocus === "boolean" ? p.rateFocus
      : !!(globalThis.LUMI_BUILD_DEFAULTS && globalThis.LUMI_BUILD_DEFAULTS.rateFocus)
  };
  if (p.breakStyle === "self") {
    prefsCache.breakStyle = "autopilot";
    if (prefsCache.autopilotMode === "off") prefsCache.autopilotMode = "quiet";
    try { await browser.storage.local.set({ prefs: Object.assign({}, p, { breakStyle: "autopilot", autopilotMode: prefsCache.autopilotMode }) }); } catch (e) { /* ignore */ }
  }
  if (typeof prefsHooks.afterLoad === "function") prefsHooks.afterLoad(prefsCache);
  return prefsCache;
}

async function savePrefs(p) {
  prefsCache = p;
  await browser.storage.local.set({ [PREFS_KEY]: p });
  if (typeof prefsHooks.afterSave === "function") prefsHooks.afterSave(p);
  try {
    if (globalThis.LumiBus && typeof LumiBus.emit === "function") LumiBus.emit("prefs-changed", { prefs: p });
  } catch (e) {
    try { console.error("LumiBus emit failed", "prefs-changed", e); } catch (x) { /* ignore */ }
  }
  return prefsCache;
}

async function loadSettings() {
  const W = prefsLogic();
  const s = (await browser.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY] || null;
  if (!s || !Array.isArray(s.exceptions)) return s;
  const cleaned = typeof cleanedExceptions === "function" ? cleanedExceptions(s.exceptions) : s.exceptions;
  const nextEx = W.dropWholeSearchExceptions(cleaned);
  if (nextEx === s.exceptions) return s;
  const next = Object.assign({}, s, { exceptions: nextEx });
  await saveSettings(next);
  return next;
}
async function saveSettings(s) { await browser.storage.local.set({ [SETTINGS_KEY]: s }); }

globalThis.LumiPrefs = {
  key: PREFS_KEY,
  settingsKey: SETTINGS_KEY,
  load: loadPrefs,
  save: savePrefs,
  cache: function () { return prefsCache; },
  loadSettings: loadSettings,
  saveSettings: saveSettings,
  setHooks: function (hooks) { prefsHooks = Object.assign({}, prefsHooks, hooks || {}); }
};
