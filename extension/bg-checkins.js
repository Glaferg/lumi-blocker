"use strict";
/* Check-ins: dwell, prompt, strikes, recovery, chat glances.
 * Owns checkinStrikes, checkinDwell, checkin:*, checkinOrphans.
 * Declared deps: LumiBus, LumiBlocking, WatchLogic, SimilarLogic, JudgeQueue,
 * and LumiCheckInHost (injected by the orchestrator after load). */
const WL = globalThis.WatchLogic;
const SL = globalThis.SimilarLogic;

function checkInHost() {
  const h = globalThis.LumiCheckInHost;
  if (!h) throw new Error("LumiCheckInHost is not registered");
  return h;
}
function checkInIsPrivateTab(tab) { return !!(tab && tab.incognito); }
function checkInIsOwnPage(url) {
  if (typeof url !== "string") return false;
  try {
    const page = browser.runtime.getURL("message.html");
    if (url.startsWith(page)) return true;
    const origin = new URL(page).origin;
    return origin !== "null" && url.startsWith(origin + "/");
  } catch (e) { return false; }
}
function checkInEmit(name, payload) {
  try {
    if (globalThis.LumiBus && typeof LumiBus.emit === "function") LumiBus.emit(name, payload);
  } catch (e) {
    try { console.error("LumiBus emit failed", name, e); } catch (x) { /* ignore */ }
  }
}

function checkInWatch() {
  try {
    if (globalThis.LumiBlocking && typeof LumiBlocking.watch === "function") return LumiBlocking.watch();
  } catch (e) { /* blocking API required at runtime */ }
  return null;
}

/* 1.9.2.0 check-in strikes: one stored count; a new session sets it to 0. */
const STRIKES_KEY = "checkinStrikes";
async function loadStrikes() {
  const stored = (await browser.storage.local.get(STRIKES_KEY))[STRIKES_KEY];
  const now = WL.strikesNow(stored, checkInWatch(), Date.now());
  if (!stored || stored.count !== now.count || stored.session !== now.session)
    await browser.storage.local.set({ [STRIKES_KEY]: now });
  return now;
}
async function saveStrikes(count) {
  const cur = await loadStrikes();
  const next = { count: Math.max(0, count), session: cur.session };
  await browser.storage.local.set({ [STRIKES_KEY]: next });
  return next;
}


const dwellByTab = new Map();
let gemmaLeadMs = 0;
const DWELL_KEY = "checkinDwell";
const CHECK_ALARM = "lumi-checkin-tick";
let dwellRestored = false;
let computerIdle = false;
let idleSince = 0;

function dwellSnapshot() {
  const out = {};
  for (const [id, d] of dwellByTab) if (d) out[id] = d;
  return out;
}
async function saveDwellStore() {
  try { await browser.storage.local.set({ [DWELL_KEY]: dwellSnapshot() }); } catch (e) { /* ignore */ }
}
function clampDwellClock(d, now) {
  if (!d) return d;
  for (const k of ["since", "lastSeen", "shownAt", "followSince", "askedAt", "verdictAt"]) {
    if (d[k] > now) d[k] = now;
  }
  return d;
}
async function stashOrphanCheckIn(id) {
  try {
    const key = "checkin:" + id;
    const saved = (await browser.storage.local.get(key))[key];
    const dwell = dwellByTab.get(id) || null;
    if ((saved && saved.url) || (dwell && dwell.shownAt && !dwell.answered)) {
      const bag = (await browser.storage.local.get("checkinOrphans"))["checkinOrphans"] || [];
      bag.push({ url: (saved && saved.url) || (dwell && dwell.url) || "", title: (saved && saved.title) || (dwell && dwell.title) || "", dwell, at: Date.now() });
      await browser.storage.local.set({ checkinOrphans: bag.slice(-20) });
    }
  } catch (e) { /* ignore */ }
  await clearCheckIn(id);
}
let pendingCheckInsRecovered = false;
const checkInDedupeClosing = new Set();
const recoveredCheckInTabs = new Set();
let checkInSettleBusy = false;

async function readAllLocal() {
  try { return (await browser.storage.local.get(null)) || {}; } catch (e) { return {}; }
}

function checkInKeyId(key) {
  if (typeof key !== "string" || key.indexOf("checkin:") !== 0) return 0;
  const n = Number(key.slice(8));
  return Number.isInteger(n) && n > 0 ? n : 0;
}

function checkInTabCovers(tab, item, all) {
  if (!tab || !isCheckInPage(tab.url || "")) return false;
  if (item.id && tab.id === item.id) return true;
  let oldId = "";
  try { oldId = new URL(tab.url).searchParams.get("tab") || ""; } catch (e) { oldId = ""; }
  if (item.id && oldId === String(item.id)) return true;
  const saved = all["checkin:" + tab.id];
  if (saved && safeReturnUrl(saved.url) === item.url) return true;
  if (oldId) {
    const old = all["checkin:" + oldId];
    if (old && safeReturnUrl(old.url) === item.url) return true;
  }
  return false;
}

function tabStillRestoring(tab) {
  if (!tab || checkInIsPrivateTab(tab)) return false;
  if (tab.pendingUrl) return true;
  if (!tab.url) return true;
  return false;
}

function checkInTabParam(tab) {
  try { return new URL((tab && tab.url) || "").searchParams.get("tab") || ""; } catch (e) { return ""; }
}

async function savedCheckInForTab(tab) {
  if (!tab || !Number.isInteger(tab.id)) return { saved: {}, oldId: "" };
  const key = "checkin:" + tab.id;
  let saved = {};
  try { saved = (await browser.storage.local.get(key))[key] || {}; } catch (e) { saved = {}; }
  const oldId = checkInTabParam(tab);
  if ((!saved || !saved.url) && oldId) {
    try { saved = (await browser.storage.local.get("checkin:" + oldId))["checkin:" + oldId] || {}; } catch (e) { saved = {}; }
  }
  return { saved: saved || {}, oldId };
}

/* Copy checkin:<oldId> onto the tab that now shows that prompt. The old key
 * stays until the new key is stored, so a restored page can still answer. */
async function rekeyCheckInTab(tab, all) {
  if (!tab || !Number.isInteger(tab.id) || !isCheckInPage(tab.url || "")) return all;
  const key = "checkin:" + tab.id;
  let saved = all[key];
  const oldId = checkInTabParam(tab);
  if ((!saved || !saved.url) && oldId && oldId !== String(tab.id)) {
    saved = all["checkin:" + oldId];
    if (saved && saved.url) {
      await browser.storage.local.set({ [key]: { url: saved.url, title: saved.title || "" } });
      all[key] = { url: saved.url, title: saved.title || "" };
      const oldDwell = dwellByTab.get(Number(oldId));
      if (oldDwell) {
        dwellByTab.delete(Number(oldId));
        dwellByTab.set(tab.id, clampDwellClock(oldDwell, Date.now()));
      }
    }
  }
  return all;
}

function checkInPromptId(tab, all) {
  const savedHere = all["checkin:" + tab.id];
  const here = safeReturnUrl(savedHere && savedHere.url);
  if (here) return here;
  const oldId = checkInTabParam(tab);
  const savedOld = oldId ? all["checkin:" + oldId] : null;
  return safeReturnUrl(savedOld && savedOld.url) || (oldId ? "tab:" + oldId : "");
}

async function dedupeCheckInTabs() {
  let tabs = [];
  try { tabs = await browser.tabs.query({}); } catch (e) { return; }
  const all = await readAllLocal();
  const groups = new Map();
  for (const tab of tabs) {
    if (!tab || !Number.isInteger(tab.id) || checkInIsPrivateTab(tab) || !isCheckInPage(tab.url || "")) continue;
    const prompt = checkInPromptId(tab, all);
    if (!prompt) continue;
    if (!groups.has(prompt)) groups.set(prompt, []);
    groups.get(prompt).push(tab);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => {
      const aStale = checkInTabParam(a) && checkInTabParam(a) !== String(a.id) ? 0 : 1;
      const bStale = checkInTabParam(b) && checkInTabParam(b) !== String(b.id) ? 0 : 1;
      if (aStale !== bStale) return aStale - bStale;
      const aRec = recoveredCheckInTabs.has(a.id) ? 1 : 0;
      const bRec = recoveredCheckInTabs.has(b.id) ? 1 : 0;
      if (aRec !== bRec) return aRec - bRec;
      const aKey = all["checkin:" + a.id] && all["checkin:" + a.id].url ? 0 : 1;
      const bKey = all["checkin:" + b.id] && all["checkin:" + b.id].url ? 0 : 1;
      if (aKey !== bKey) return aKey - bKey;
      return a.id - b.id;
    });
    const keep = group[0];
    for (const extra of group.slice(1)) {
      checkInDedupeClosing.add(extra.id);
      if (extra.id !== keep.id) {
        try { await browser.storage.local.remove("checkin:" + extra.id); } catch (e) { /* gone */ }
      }
      try { await browser.tabs.remove(extra.id); } catch (e) { checkInDedupeClosing.delete(extra.id); }
    }
  }
}

async function settleRestoredCheckIns() {
  if (checkInSettleBusy) return;
  checkInSettleBusy = true;
  try {
    let tabs = [];
    try { tabs = await browser.tabs.query({}); } catch (e) { tabs = []; }
    await reassociateCheckIns(tabs);
    await dedupeCheckInTabs();
    await recoverPendingCheckIns();
    try { tabs = await browser.tabs.query({}); } catch (e) { tabs = []; }
    await reassociateCheckIns(tabs);
    await dedupeCheckInTabs();
  } finally { checkInSettleBusy = false; }
}

/* Reload closes moz-extension pages and drops in-memory dwell. A leftover
 * checkin:* key, or an orphan saved while the old background died, is shown
 * again so an update never drops the prompt or its strike count.
 * Session restore can list the old tab before its URL is filled in, so
 * recovery waits and never drops checkin:<oldId> before that tab is re-keyed. */
async function recoverPendingCheckIns() {
  let tabs = [];
  try { tabs = await browser.tabs.query({}); } catch (e) { tabs = []; }
  if (tabs.some(tabStillRestoring)) return;
  const all = await readAllLocal();
  const pending = [];
  const seen = new Set();
  for (const key of Object.keys(all)) {
    const id = checkInKeyId(key);
    if (!id) continue;
    const saved = all[key];
    const back = safeReturnUrl(saved && saved.url);
    if (!back || seen.has(back)) continue;
    if (tabs.some(t => checkInTabCovers(t, { id, url: back }, all))) continue;
    seen.add(back);
    pending.push({ id, url: back, title: (saved && saved.title) || "", key });
  }
  if (!pendingCheckInsRecovered) {
    const orphans = Array.isArray(all.checkinOrphans) ? all.checkinOrphans : [];
    for (const o of orphans) {
      const back = safeReturnUrl(o && o.url);
      if (!back || seen.has(back)) continue;
      if (tabs.some(t => checkInTabCovers(t, { id: 0, url: back }, all))) continue;
      seen.add(back);
      pending.push({ id: 0, url: back, title: (o && o.title) || "", dwell: o && o.dwell, orphan: true });
    }
  }
  pendingCheckInsRecovered = true;
  if (!pending.length) return;
  for (const item of pending) {
    try { tabs = await browser.tabs.query({}); } catch (e) { tabs = []; }
    if (tabs.some(tabStillRestoring)) return;
    const latest = await readAllLocal();
    if (tabs.some(t => checkInTabCovers(t, item, latest))) continue;
    let tab = tabs.find(t => t && !checkInIsPrivateTab(t) && !isCheckInPage(t.url || "") && t.url === item.url) || null;
    if (!tab && item.id) {
      const live = tabs.find(t => t && t.id === item.id && !checkInIsPrivateTab(t));
      if (live && !isCheckInPage(live.url || "") && live.url === item.url) tab = live;
    }
    if (!tab) {
      try { tab = await browser.tabs.create({ url: item.url, active: true }); }
      catch (e) { tab = null; }
    }
    if (!tab || !Number.isInteger(tab.id)) continue;
    const now = Date.now();
    const host = WL.hostOf(item.url);
    const prev = item.dwell && typeof item.dwell === "object" ? clampDwellClock(Object.assign({}, item.dwell), now) : {};
    dwellByTab.set(tab.id, Object.assign({
      since: now, site: WL.registrableDomain(host) || host, page: item.url, host: host,
      url: item.url, title: item.title, lastSeen: now, askedAt: 0, askedPage: "",
      verdict: null, verdictPage: "", verdictAt: 0, offTrack: 0, followSince: 0,
      followShown: false, chat: false
    }, prev, { shownAt: now, answered: "", url: item.url, title: item.title, lastSeen: now }));
    try { await showCheckIn(tab, item.url, item.title); }
    catch (e) { continue; }
    recoveredCheckInTabs.add(tab.id);
    /* Drop the old key only after the prompt is stored on the live tab. */
    if (item.key && item.key !== "checkin:" + tab.id) {
      try { await browser.storage.local.remove(item.key); } catch (e) { /* gone */ }
    }
    tabs.push({ id: tab.id, url: browser.runtime.getURL("checkin.html") + "?tab=" + tab.id });
  }
  try { await browser.storage.local.remove("checkinOrphans"); } catch (e) { /* ignore */ }
  await saveDwellStore();
}

async function reassociateCheckIns(tabs) {
  const now = Date.now();
  let orphans = [];
  try { orphans = (await browser.storage.local.get("checkinOrphans"))["checkinOrphans"] || []; } catch (e) { orphans = []; }
  const liveIds = new Set((tabs || []).map(t => t && t.id).filter(id => Number.isInteger(id)));
  for (const [id, d] of [...dwellByTab.entries()]) {
    if (!liveIds.has(id)) {
      const match = (tabs || []).find(t => t && d && d.url && (t.url === d.url || (isCheckInPage(t.url || "") && String(t.url).indexOf("tab=" + id) >= 0)));
      if (match) {
        dwellByTab.delete(id);
        dwellByTab.set(match.id, clampDwellClock(d, now));
      }
    } else clampDwellClock(d, now);
  }
  let all = await readAllLocal();
  for (const tab of tabs || []) {
    if (!tab || !Number.isInteger(tab.id) || !isCheckInPage(tab.url || "")) continue;
    all = await rekeyCheckInTab(tab, all);
    const key = "checkin:" + tab.id;
    let saved = all[key] || (await browser.storage.local.get(key))[key];
    if ((!saved || !saved.url) && orphans.length) {
      const hit = orphans.shift();
      if (hit && hit.url) {
        await browser.storage.local.set({ [key]: { url: hit.url, title: hit.title || "" } });
        if (hit.dwell) dwellByTab.set(tab.id, clampDwellClock(hit.dwell, now));
        try { await browser.tabs.update(tab.id, { url: browser.runtime.getURL("checkin.html") + "?tab=" + tab.id }); } catch (e) { /* gone */ }
      }
    }
  }
  for (const tab of tabs || []) {
    if (!tab || !Number.isInteger(tab.id) || isCheckInPage(tab.url || "")) continue;
    const idx = orphans.findIndex(o => o && o.url && o.url === tab.url);
    if (idx < 0) continue;
    const hit = orphans.splice(idx, 1)[0];
    if (hit.dwell) dwellByTab.set(tab.id, clampDwellClock(Object.assign({}, hit.dwell, { shownAt: hit.dwell.shownAt || now, answered: "" }), now));
    await showCheckIn(tab, hit.url, hit.title || tab.title || "");
  }
  const openCheckIn = (tabs || []).some(t => t && isCheckInPage(t.url || ""));
  if (!openCheckIn) orphans = orphans.filter(o => o && (tabs || []).some(t => t && t.url === o.url));
  try { await browser.storage.local.set({ checkinOrphans: orphans }); } catch (e) { /* ignore */ }
  await saveDwellStore();
}
async function restoreDwellStore() {
  dwellRestored = true;
  try {
    const stored = (await browser.storage.local.get(DWELL_KEY))[DWELL_KEY] || {};
    for (const id of Object.keys(stored)) {
      const n = Number(id);
      if (Number.isInteger(n) && stored[id] && !dwellByTab.has(n)) dwellByTab.set(n, stored[id]);
    }
  } catch (e) { /* start fresh */ }
}
function shiftDwellClocks(ms) {
  if (!(ms > 0)) return;
  for (const d of dwellByTab.values()) {
    if (!d) continue;
    if (d.since) d.since += ms;
    if (d.lastSeen) d.lastSeen += ms;
    if (d.shownAt) d.shownAt += ms;
    if (d.followSince) d.followSince += ms;
    if (d.askedAt) d.askedAt += ms;
    if (d.verdictAt) d.verdictAt += ms;
  }
}
async function noteIdleState(state) {
  const idle = state === "idle" || state === "locked";
  if (idle && !computerIdle) {
    computerIdle = true;
    idleSince = Date.now();
    return;
  }
  if (!idle && computerIdle) {
    const away = Date.now() - (idleSince || Date.now());
    computerIdle = false;
    idleSince = 0;
    if (away >= WL.CHECKIN_AWAY_MS) {
      dwellByTab.clear();
      try { await browser.storage.local.remove(DWELL_KEY); } catch (e) { /* ignore */ }
    } else shiftDwellClocks(away);
    await saveDwellStore();
  }
}
async function refreshIdleState() {
  try {
    if (!browser.idle || typeof browser.idle.queryState !== "function") return;
    const state = await browser.idle.queryState(60);
    await noteIdleState(state);
  } catch (e) { /* the idle listener still updates the flag */ }
}

function isCheckInPage(url) {
  if (typeof url !== "string" || url.indexOf("/checkin.html") < 0) return false;
  if (checkInIsOwnPage(url)) return true;
  try { return url.startsWith(browser.runtime.getURL("checkin.html")); } catch (e) { return false; }
}

/* A page to return to after a check-in. http(s) only, with a host and no
 * embedded user, password, or whitespace. */
function safeReturnUrl(url) {
  if (typeof url !== "string" || !url || /[\u0000-\u0020]/.test(url)) return "";
  let u;
  try { u = new URL(url); } catch (e) { return ""; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "";
  if (u.username || u.password) return "";
  if (!u.hostname) return "";
  return u.href;
}

async function showCheckIn(tab, backUrl, backTitle) {
  const back = backUrl || tab.url || "";
  await browser.storage.local.set({ ["checkin:" + tab.id]: { url: back, title: backTitle || tab.title || "" } });
  await browser.tabs.update(tab.id, { url: browser.runtime.getURL("checkin.html") + "?tab=" + tab.id });
}

async function markDistraction(url) {
  const data = await checkInHost().loadProfileData();
  if (data && SL.allowReason(data, url, checkInHost().extraAllow())) return;
  const keys = WL.markKeys(url);
  if (!keys.length) return;
  try { await removeAllowFor(url); } catch (e) { /* marking still happens */ }
  const settings = await checkInHost().loadSettings() || { sites: [], exceptions: [], similar: true };
  let sites = (settings.sites || []).slice();
  let changed = false;
  for (const key of keys) {
    if (sites.indexOf(key) < 0) { sites = sites.concat([key]); changed = true; }
  }
  if (changed) await checkInHost().saveSettings(Object.assign({}, settings, { sites }));
  const st = await LumiBlocking.load();
  if (WL.isActive(st, Date.now())) {
    const grown = WL.growPatterns(st, keys);
    if (grown.added) await LumiBlocking.save(grown.state);
  }
}

/* After No or no answer: the follow-up round starts now. No strike here;
 * the strike was counted when the check-in showed. */
function followAgain(d) {
  d.followSince = Date.now();
  d.followShown = false;
  d.verdict = null;
  d.verdictPage = "";
  d.askedAt = 0;
  d.askedPage = "";
}

/* A strike for No or no response. Once `limit` strikes stand, a session starts
 * (unless one is running) and a quiet interrupt shows. Yes never adds one. */
async function strikeCheckIn(tab, url, title) {
  if (WL.checkInsPaused(checkInWatch(), Date.now())) return "paused";
  const prefs = await checkInHost().loadPrefs();
  const strikes = await loadStrikes();
  const count = strikes.count + 1;
  const limit = WL.strikeLimitOf(prefs);
  if (limit > 0 && count > limit) {
    logCheckIn({ url, title }, "checkin strike session", null, "strikes:" + strikes.count);
    await saveStrikes(0);
    if (tab) await checkInHost().gentleInPlace(tab, url, title, { text: WL.STRIKE_TEXT, title: WL.STRIKE_TITLE, tone: "blue" });
    if (!WL.isActive(checkInWatch(), Date.now())) {
      const minutes = Math.min(60, WL.normalizeDefaultMinutes(prefs.defaultMinutes));
      try { await checkInHost().cmdHelpFocus({ minutes }); } catch (e) { /* the interrupt still shows */ }
    }
    return "session";
  }
  await saveStrikes(count);
  logCheckIn({ url, title }, "checkin strike", null, "strikes:" + count);
  try {
    if (globalThis.LumiBus) LumiBus.emit("strike-added", { count: count, url: url, title: title });
  } catch (e) { /* a mood subscriber cannot undo a strike */ }
  return "strike";
}

/* A check-in is due on this tab: always show "Are you on track?". Nothing is
 * counted yet; a strike is added only for No or no response (see strikeCheckIn). */
async function presentCheckIn(tab, d, url, title, which) {
  // 1.9.2.0: a work session already polices tabs, so no check-in shows
  // during one and nothing counts as a strike.
  if (WL.checkInsPaused(checkInWatch(), Date.now())) return "suppressed";
  const prevShown = d.shownAt || 0;
  const prevAnswered = d.answered || "";
  d.shownAt = Date.now();
  d.answered = "";
  logCheckIn(Object.assign({}, d, { url, title }), "checkin shown", d.verdict, (which || "checkin") + ":shown");
  try { await showCheckIn(tab, url, title); }
  catch (e) {
    d.shownAt = prevShown;
    d.answered = prevAnswered;
    throw e;
  }
  await saveDwellStore();
  return "shown";
}

/* The allowed list: sites in profile.focusSites (the sorter's F writes the same record) and, for mixed-use
 * sites, page entries in settings.allowedPages. Yes allows, "I'm distracted" or No takes it back. */
async function allowedNow() {
  const profile = await checkInHost().loadProfile();
  const settings = (await checkInHost().loadSettings()) || {};
  return { sites: (profile && profile.focusSites) || [], pages: settings.allowedPages || [] };
}
async function isAllowedPage(url) {
  try { return WL.allowCovers(url, await allowedNow()); } catch (e) { return false; }
}
async function allowFromCheckIn(url) {
  if (!url || !/^https?:/i.test(url)) return;
  const data = await checkInHost().loadProfileData();
  if (data && SL.allowReason(data, url, checkInHost().extraAllow())) return;      // already always open
  const cur = await allowedNow();
  const r = WL.allowAdd(cur, url);
  if (!r.changed) return;
  if (r.entry.kind === "site") {
    const profile = JSON.parse(JSON.stringify(await checkInHost().loadProfile()));
    profile.focusSites = r.allowed.sites;
    await checkInHost().saveProfile(profile);
  } else {
    const settings = (await checkInHost().loadSettings()) || { sites: [], exceptions: [], similar: true };
    await checkInHost().saveSettings(Object.assign({}, settings, { allowedPages: r.allowed.pages }));
  }
}
async function removeAllowFor(url) {
  if (!url || !/^https?:/i.test(url)) return false;
  const cur = await allowedNow();
  const r = WL.allowRemoveFor(cur, url);
  if (!r.changed) return false;
  if (r.allowed.sites.length !== cur.sites.length) {
    const profile = JSON.parse(JSON.stringify(await checkInHost().loadProfile()));
    profile.focusSites = r.allowed.sites;
    await checkInHost().saveProfile(profile);
  }
  if (r.allowed.pages.length !== cur.pages.length) {
    const settings = (await checkInHost().loadSettings()) || { sites: [], exceptions: [], similar: true };
    await checkInHost().saveSettings(Object.assign({}, settings, { allowedPages: r.allowed.pages }));
  }
  return true;
}
async function removeAllowEntry(kind, entry) {
  const e = String(entry || "").toLowerCase();
  if (kind === "site") {
    const profile = JSON.parse(JSON.stringify(await checkInHost().loadProfile()));
    profile.focusSites = (profile.focusSites || []).filter(h => String(h).toLowerCase() !== e);
    await checkInHost().saveProfile(profile);
  } else {
    const settings = (await checkInHost().loadSettings()) || { sites: [], exceptions: [], similar: true };
    await checkInHost().saveSettings(Object.assign({}, settings, { allowedPages: (settings.allowedPages || []).filter(p => String(p).toLowerCase() !== e) }));
  }
}

async function answerCheckIn(tab, answer) {
  if (!tab || !Number.isInteger(tab.id)) return { ok: false };
  if (answer !== "yes" && answer !== "no") return { ok: false };
  let live;
  try { live = await browser.tabs.get(tab.id); } catch (e) { return { ok: false }; }
  if (!isCheckInPage(live.url || "")) return { ok: false };
  checkInEmit("checkin-answered", { focused: answer === "yes" });
  const key = "checkin:" + tab.id;
  const found = await savedCheckInForTab(live);
  let saved = found.saved || {};
  if (!saved.url) return { ok: false };   // a second click, or a stale page, spends nothing
  const d = dwellByTab.get(tab.id) || {};
  const back = safeReturnUrl(saved.url || "");
  try { await browser.storage.local.remove(key); } catch (e) { /* gone */ }
  if (found.oldId && found.oldId !== String(tab.id)) {
    try { await browser.storage.local.remove("checkin:" + found.oldId); } catch (e) { /* gone */ }
  }
  if (!back) return { ok: false };
  if (d.chat) {
    const rec = chatByTab.get(tab.id) || {};
    rec.since = Date.now();
    rec.showing = false;
    chatByTab.set(tab.id, rec);
  }
  logCheckIn(Object.assign({}, d, { url: back, title: saved.title || d.title }),
    answer === "no" ? "checkin answer no" : "checkin answer yes", null, d.chat ? "chat" : "");
  let interrupt = false;
  if (answer === "no") {
    /* No judgement: back to the page, and the site counts as distracting.
     * Follow-up 0 means this answer does not schedule another prompt.
     * The strike stays: it was counted when this check-in came due. */
    d.answered = "no";
    d.marked = true;
    if (back) await markDistraction(back);
    if (Number((await checkInHost().loadPrefs()).followUpMinutes) > 0) followAgain(d);
    interrupt = (await strikeCheckIn(tab, back, saved.title || d.title)) === "session";
  } else {
    d.answered = "yes";
    /* Yes: on track, so no strike and no session. */
  }
  dwellByTab.set(tab.id, d);
  await saveDwellStore();
  /* The strike limit already replaced this tab with the quiet interrupt. */
  if (!interrupt) {
    try { await browser.tabs.update(tab.id, { url: back }); } catch (e) { /* gone */ }
  }
  /* Allowing the page talks to the native host, which can sit silent for 10s.
   * The tab is already back, so that sync happens after the return. */
  if (answer === "yes" && !d.chat) { try { await allowFromCheckIn(back); } catch (e) { /* the answer still counts */ } }
  return { ok: true };
}

/* Send a check-in tab back to the page it covered. Unsafe saved URLs are dropped. */
async function returnFromCheckIn(tab) {
  if (!tab || !Number.isInteger(tab.id)) return "";
  const key = "checkin:" + tab.id;
  const found = await savedCheckInForTab(tab);
  const saved = found.saved || {};
  const d = dwellByTab.get(tab.id);
  const back = safeReturnUrl((saved && saved.url) || (d && d.url) || "");
  try { await browser.storage.local.remove(key); } catch (e) { /* gone */ }
  if (found.oldId && found.oldId !== String(tab.id)) {
    try { await browser.storage.local.remove("checkin:" + found.oldId); } catch (e) { /* gone */ }
  }
  if (back) {
    try { await browser.tabs.update(tab.id, { url: back }); } catch (e) { /* gone */ }
  }
  return back;
}

/* Vacation hides an open check-in. The stay keeps its start, and the prompt
 * can show again after vacation if it is still due. */
async function dismissOpenCheckIns() {
  let tabs = [];
  try { tabs = await browser.tabs.query({}); } catch (e) { tabs = []; }
  for (const tab of tabs) {
    if (!tab || !Number.isInteger(tab.id) || checkInIsPrivateTab(tab) || !isCheckInPage(tab.url || "")) continue;
    await returnFromCheckIn(tab);
    const d = dwellByTab.get(tab.id);
    if (d && !d.answered) { d.shownAt = 0; d.followShown = false; }
  }
}

/* A session started: check-in pages that are showing go back to their page
 * (the session's own checks take over) and dwell starts fresh afterwards.
 * Nothing here counts as a strike. */
async function pauseCheckInsForSession() {
  let tabs = [];
  try { tabs = await browser.tabs.query({}); } catch (e) { tabs = []; }
  for (const tab of tabs) {
    if (!tab || !Number.isInteger(tab.id) || !isCheckInPage(tab.url || "")) continue;
    await returnFromCheckIn(tab);
  }
  if (dwellByTab.size) { dwellByTab.clear(); }
  try { await browser.storage.local.remove(DWELL_KEY); } catch (e) { /* ignore */ }
}

async function clearCheckIn(id) {
  dwellByTab.delete(id);
  checkInQueue.forget(id);
  try { await browser.storage.local.remove("checkin:" + id); } catch (e) { /* gone */ }
  await saveDwellStore();
}

/* Check-ins ask through one queue: one judgment per tab at a time, and the
 * answer lands on the tab's record as it is when the answer arrives (the
 * 5 second tick replaces that record, so the old one must not be written). */
const checkInQueue = JudgeQueue.create({ retryMs: 60000 });

function logCheckIn(d, action, v, reason) {
  try {
    checkInHost().logDecision({
      url: d.url || "", title: d.title || "", pageType: "site", query: "",
      rule: "checkin" + (reason ? ":" + reason : "") + (v && v.source ? ":" + v.source : ""),
      pass: v && v.pass || null, confidence: WL.checkInConfidence(v),
      category: v && v.category || "", action
    });
  } catch (e) { /* logging cannot stop a check-in */ }
}

function askCheckIn(tabId, d) {
  const page = d.page, url = d.url, title = d.title || "", site = d.site;
  d.askedAt = Date.now();
  d.askedPage = page;
  const t0 = Date.now();
  const req = checkInQueue.request(tabId, page, async () => {
    const settings = await checkInHost().loadSettings();
    const judgeTab = { id: tabId, url, title, status: "complete" };
    return checkInHost().judge(judgeTab, (settings && settings.sites) || [], undefined, undefined, { cover: false, skipCache: true });
  });
  if (!req.started && !req.queued) return;
  req.promise.then((out) => {
    if (!out || out.dropped) return;
    if (out.verdict && out.verdict.source !== "allowlist") gemmaLeadMs = Math.max(5000, Date.now() - t0);
    const cur = dwellByTab.get(tabId);
    if (!cur || cur.site !== site) return;
    const v = out.verdict || { decision: "uncertain", source: "error", reason: String(out.error && out.error.message || "no answer") };
    if (v.stale || v.moved) return;           // the tab left that page; the next tick asks for the new one
    if (cur.page !== page && cur.verdictPage === cur.page && (cur.verdictAt || 0) >= (cur.askedAt || 0)) return;
    cur.verdict = v;
    cur.verdictPage = page;
    cur.verdictAt = Date.now();
    logCheckIn(Object.assign({}, cur, { url, title }), "checkin verdict", v, WL.checkInClearlyWork(v) ? "work" : "not work");
  }).catch(() => {});
}

async function runCheckPlan(tab, d, prefs) {
  const now = Date.now();
  const plan = WL.checkInPlan(now, d, {
    level: prefs.level, checkInOn: prefs.checkInOn, checkInMinutes: prefs.checkInMinutes,
    followUpMinutes: prefs.followUpMinutes, gemmaLeadMs: gemmaLeadMs
  }, { inFlight: checkInQueue.inFlight(tab.id, d.page), retryMs: checkInQueue.retryMs });
  const action = plan.action;
  if (action === "prefetch") {
    askCheckIn(tab.id, d);
  } else if (action === "ignored") {
    d.answered = "ignored";
    logCheckIn(d, "checkin ignored", null, "");
    const struck = await strikeCheckIn(tab, d.url, d.title);
    try { await browser.storage.local.remove("checkin:" + tab.id); } catch (e) { /* gone */ }
    followAgain(d);
    if (struck !== "session") {
      const back = safeReturnUrl(d.url || "");
      if (back) {
        try { await browser.tabs.update(tab.id, { url: back }); } catch (e) { /* gone */ }
      }
    }
  } else if (action === "show") {
    d.followShown = plan.which === "follow";
    await presentCheckIn(tab, d, d.url, d.title || "", plan.which + ":" + (plan.reason || ""));
  }
}

function siblingDwell(tabId, site) {
  let best = null;
  for (const [id, d] of dwellByTab) {
    if (id === tabId || !d || d.site !== site) continue;
    if (!best || (d.lastSeen || 0) > (best.lastSeen || 0)) best = d;
  }
  return best;
}

async function activeTab() {
  try {
    const wins = await browser.windows.getLastFocused({});
    const found = await browser.tabs.query({ active: true, windowId: wins && wins.id });
    return found && found[0];
  } catch (e) { return null; }
}

let checkTickBusy = false;
async function tickCheckIn() {
  if (checkTickBusy) return;               // a slow tick must not overlap the next one
  checkTickBusy = true;
  try { await tickCheckInOnce(); } finally { checkTickBusy = false; }
}
async function tickCheckInOnce() {
  await restoreDwellStore();
  await refreshIdleState();
  const prefs = await checkInHost().loadPrefs();
  if (!WL.checkInEnabled(prefs)) return;
  if (computerIdle) return;   // nobody is here to answer; clocks pause until they return
  if (checkInHost().vacationPresent() && (await checkInHost().settleVacation()) === "active") {
    await dismissOpenCheckIns();
    return;  // check-ins are off on vacation
  }
  if (WL.checkInsPaused(checkInWatch(), Date.now())) { await loadStrikes(); await pauseCheckInsForSession(); return; }
  const active = await activeTab();
  let tabs = [];
  try { tabs = await browser.tabs.query({}); } catch (e) { tabs = []; }
  await reassociateCheckIns(tabs);
  await dedupeCheckInTabs();
  await recoverPendingCheckIns();
  try { tabs = await browser.tabs.query({}); } catch (e) { tabs = []; }
  await reassociateCheckIns(tabs);
  await dedupeCheckInTabs();
  try { tabs = await browser.tabs.query({}); } catch (e) { tabs = []; }
  const seen = new Set();
  const now = Date.now();
  for (const tab of tabs) {
    if (!tab || !Number.isInteger(tab.id) || !isCheckInPage(tab.url || "")) continue;
    if (checkInIsPrivateTab(tab)) continue;
    let d = dwellByTab.get(tab.id);
    if (!d) {
      const saved = (await savedCheckInForTab(tab)).saved || {};
      const back = safeReturnUrl(saved.url || "");
      if (!back) { await returnFromCheckIn(tab); continue; }
      const host = WL.hostOf(back);
      d = { since: now, site: WL.registrableDomain(host) || host, page: back, host, url: back, title: saved.title || "",
            lastSeen: now, askedAt: 0, askedPage: "", verdict: null, verdictPage: "", verdictAt: 0,
            shownAt: now, answered: "", offTrack: 0, followSince: 0, followShown: false, chat: false };
      dwellByTab.set(tab.id, d);
    }
    if (active && tab.id === active.id) d.lastSeen = now;
    seen.add(tab.id);
    await runCheckPlan(tab, d, prefs);
  }
  await saveDwellStore();
  if (!active || seen.has(active.id)) return;
  if (checkInIsPrivateTab(active)) return;            // no check-ins or strikes from private windows
  const url = active.url || "";
  if (!/^https?:/i.test(url) || checkInIsOwnPage(url)) return;
  const page = WL.appScopeKey(url) || url.split("#")[0];
  const host = WL.hostOf(url);
  const site = WL.registrableDomain(host) || host;
  const prev = dwellByTab.get(active.id);
  if (await isAllowedPage(url)) {                // allowed by a past Yes (or F): no check-ins for it
    if (prev) await clearCheckIn(active.id);
    return;
  }
  const stepped = WL.stepCheckInDwell(prev, {
    site, url, page, title: active.title || "", host, now,
    sibling: (!prev || prev.site !== site) ? siblingDwell(active.id, site) : null
  });
  if (stepped.reset && prev) await clearCheckIn(active.id);
  dwellByTab.set(active.id, stepped.dwell);
  await runCheckPlan(active, stepped.dwell, prefs);
  await saveDwellStore();
}

const chatByTab = new Map();

async function judgeChatGlance(tab, sample) {
  const prefs = await checkInHost().loadPrefs();
  const data = await checkInHost().loadProfileData();
  const text = String(sample || "").slice(-1500);
  if (prefs.level !== "thorough") {
    const learned = await checkInHost().loadProfile();
    const judged = SL.judge({
      data, url: tab.url || "", title: tab.title || "", text,
      words: SL.tokenize(text, data).slice(0, 40),
      patterns: (checkInWatch() && checkInWatch().patterns) || [],
      level: prefs.level, learned, keywords: checkInHost().gemmaKeywords() || [], chatScreen: true
    });
    if (judged && judged.confidence == null && judged.distract != null)
      return Object.assign({ confidence: judged.distract }, judged);
    return judged || { decision: "leave" };
  }
  const learned = await checkInHost().loadProfile();
  const user = SL.thoroughUser({
    url: tab.url || "", title: tab.title || "",
    patterns: (checkInWatch() && checkInWatch().patterns) || [],
    data, learned, history: "",
    words: SL.tokenize(text, data).slice(0, 40),
    head: text.slice(0, 300)
  });
  const res = await fetch(checkInHost().ollamaBase() + "/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "gemma3:4b", stream: false,
      messages: [
        { role: "system", content: SL.THOROUGH_SYSTEM },
        { role: "user", content: user }
      ],
      options: { temperature: 0, num_predict: 48 }
    })
  });
  if (!res || res.status !== 200) return { decision: "leave", source: "error" };
  const payload = await res.json();
  const verdict = SL.parseModelVerdict(payload && payload.message && payload.message.content);
  if (!verdict) return { decision: "leave", source: "error" };
  return SL.thoroughFromVerdict(tab.url || "", tab.title || "", verdict, 2);
}

async function tickChatScreen() {
  try {
    const prefs = await checkInHost().loadPrefs();
    if (!WL.chatCheckOn(prefs)) return;
    if (!WL.isActive(checkInWatch(), Date.now())) return;
    // 1.9.2.0: chat glances only ran in sessions, and check-ins no longer
    // fire in sessions, so there is nothing to show (and no Gemma call).
    if (WL.checkInsPaused(checkInWatch(), Date.now())) return;
    const data = await checkInHost().loadProfileData();
    let tabs = [];
    try { tabs = await browser.tabs.query({}); } catch (e) { return; }
    const now = Date.now();
    for (const tab of tabs) {
      try {
        if (!tab || !Number.isInteger(tab.id) || checkInIsPrivateTab(tab)) continue;
        const url = tab.url || "";
        if (!data || SL.allowReason(data, url) !== "ai chat") continue;
        const rec = chatByTab.get(tab.id) || {};
        const due = WL.planChatScreen(rec, now, {
          enabled: true, session: true, minutes: prefs.aiChatCheckMinutes, verdict: null
        });
        if (due.action !== "screen") continue;
        let text = tab.title || "";
        try {
          if (browser.permissions && await browser.permissions.contains({ origins: ["<all_urls>"] })) {
            const got = await browser.tabs.executeScript(tab.id, { file: "/chat-extract.js", runAt: "document_idle" });
            if (got && typeof got[0] === "string" && got[0].trim()) text = got[0].slice(-1500);
          }
        } catch (e) { text = tab.title || ""; }
        const verdict = await judgeChatGlance(tab, text);
        if (!WL.chatDrifted(verdict)) {
          chatByTab.set(tab.id, { since: now, showing: false, url });
          continue;
        }
        const d = dwellByTab.get(tab.id) || {};
        d.chat = true;
        d.url = url;
        d.title = tab.title || "";
        d.shownAt = now;
        d.answered = "";
        dwellByTab.set(tab.id, d);
        const shown = await presentCheckIn(tab, d, url, tab.title || "", "chat");
        chatByTab.set(tab.id, { since: now, showing: shown === "shown", url });
      } catch (e) { /* this chat cannot affect the others */ }
    }
  } catch (e) { /* a chat glance cannot affect page screening */ }
}



let checkTimer = null;
let chatTimer = null;
function syncCheckTimer(prefs) {
  const on = WL.checkInEnabled(prefs);
  if (on && !checkTimer) checkTimer = setInterval(() => { tickCheckIn().catch(() => {}); }, 5000);
  if (on) {
    try { browser.alarms.create(CHECK_ALARM, { periodInMinutes: 1 }); } catch (e) { /* no alarms */ }
  }
  if (!on && checkTimer) { clearInterval(checkTimer); checkTimer = null; dwellByTab.clear(); }
  if (!on) {
    try { browser.alarms.clear(CHECK_ALARM); } catch (e) { /* none */ }
    dwellByTab.clear();
    browser.storage.local.remove(DWELL_KEY).catch(() => {});
  }
}
try {
  if (browser.idle && browser.idle.onStateChanged) {
    browser.idle.setDetectionInterval(60);
    browser.idle.onStateChanged.addListener(state => { noteIdleState(state).catch(() => {}); });
  }
} catch (e) { /* no idle API */ }

