"use strict";
/*
 * firefox-ctl background script.
 * Connects to the native-messaging host "firefox_ctl" (a Python process that
 * Firefox itself launches). The host relays commands from the local CLI.
 *
 * Cold Turkey safety: every navigation goes through tabs.create / tabs.update
 * with a normal URL, so other extensions' webRequest blocking (Cold Turkey)
 * still applies. This extension has no "management", "webRequest", "proxy"
 * or host permissions, so it cannot disable, inspect, or route around any
 * other extension. It refuses to touch other extensions' pages, privileged
 * about:/chrome: pages, and non-http(s) schemes.
 */

const HOST_NAME = "firefox_ctl";
const MSG_PAGE = browser.runtime.getURL("message.html");
const OWN_ORIGIN = new URL(MSG_PAGE).origin;
const MAX_MESSAGE_LEN = 20000;
const DEFAULT_TEXT = "Take a slow breath, close this tab, and step away for a glass of water.";
const DEFAULT_TITLE = "A quiet moment";

let port = null;
let retryMs = 1000;

/* 1.9.2.0 private windows (Mozilla policy: nothing from private browsing is
 * stored). If the user lets Lumi run there, sites already on the block list
 * still close during a session, but nothing is judged, learned, logged,
 * labelled or counted from a private tab. */
function isPrivateTab(tab) { return !!(tab && tab.incognito); }
function isOwnPage(url) {
  if (typeof url !== "string") return false;
  if (url.startsWith(MSG_PAGE)) return true;
  return OWN_ORIGIN !== "null" && url.startsWith(OWN_ORIGIN + "/");
}

function isForeignExtensionPage(url) {
  return typeof url === "string" && url.startsWith("moz-extension://") && !isOwnPage(url);
}

function checkOpenUrl(url) {
  let u;
  try { u = new URL(url); } catch (e) { throw new Error("invalid URL: " + url); }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error("only http(s) URLs may be opened (got " + u.protocol + ")");
  }
  return u.href;
}

function tabInfo(t, saved) {
  const o = {
    id: t.id, windowId: t.windowId, index: t.index, active: t.active,
    title: t.title || "", url: t.url || "", status: t.status
  };
  if (isOwnPage(t.url)) {
    o.messageScreen = true;
    if (saved) { o.originalUrl = saved.url; o.originalTitle = saved.title; }
  }
  return o;
}

async function getSaved(tabId) {
  const k = "saved:" + tabId;
  const r = await browser.storage.local.get(k);
  return r[k] || null;
}

async function listTabs() {
  const tabs = await browser.tabs.query({});
  const out = [];
  for (const t of tabs) out.push(tabInfo(t, isOwnPage(t.url) ? await getSaved(t.id) : null));
  return out;
}

/* target: {id: number} or {match: string}; returns array of tabs */
async function resolveTargets(target, { allowMulti }) {
  const tabs = await browser.tabs.query({});
  let hits;
  if (target && Number.isInteger(target.id)) {
    hits = tabs.filter(t => t.id === target.id);
    if (!hits.length) throw new Error("no tab with id " + target.id);
  } else if (target && typeof target.match === "string" && target.match.length) {
    const needle = target.match.toLowerCase();
    hits = tabs.filter(t =>
      (t.url || "").toLowerCase().includes(needle) ||
      (t.title || "").toLowerCase().includes(needle));
    if (!hits.length) throw new Error("no tab matches " + JSON.stringify(target.match));
    if (hits.length > 1 && !allowMulti) {
      const err = new Error(hits.length + " tabs match " + JSON.stringify(target.match) +
        "; pass --all or use a tab id");
      err.candidates = hits.map(t => tabInfo(t));
      throw err;
    }
  } else {
    throw new Error("target must be {id} or {match}");
  }
  return hits;
}

async function cmdOpen(a) {
  const url = checkOpenUrl(a.url);
  const opts = { url, active: !a.background };
  if (Number.isInteger(a.windowId)) opts.windowId = a.windowId;
  const t = await browser.tabs.create(opts);
  return { opened: tabInfo(t) };
}

async function cmdClose(a) {
  const hits = await resolveTargets(a, { allowMulti: !!a.all });
  for (const t of hits) {
    if (isForeignExtensionPage(t.url)) throw new Error("refusing to close another extension's page (tab " + t.id + ")");
  }
  const ids = hits.map(t => t.id);
  await browser.tabs.remove(ids);
  await browser.storage.local.remove(ids.map(i => "saved:" + i).concat(ids.map(i => "msg:" + i)));
  return { closed: hits.map(t => tabInfo(t)) };
}

async function cmdMessage(a) {
  if (a.text == null || (typeof a.text === "string" && !a.text.trim())) a.text = DEFAULT_TEXT;
  if (typeof a.text !== "string") throw new Error("text must be a string");
  if (a.text.length > MAX_MESSAGE_LEN) throw new Error("text too long");
  const hits = await resolveTargets(a, { allowMulti: !!a.all });
  for (const t of hits) {
    if (isForeignExtensionPage(t.url)) throw new Error("refusing to cover another extension's page (tab " + t.id + ")");
  }
  const done = [];
  for (const t of hits) {
    const data = { ["msg:" + t.id]: { text: a.text, title: a.title || DEFAULT_TITLE } };
    // Only remember the original page the first time; re-messaging keeps it.
    if (!isOwnPage(t.url)) data["saved:" + t.id] = { url: t.url || "", title: t.title || "" };
    await browser.storage.local.set(data);
    const u = MSG_PAGE + "?tab=" + t.id + "&n=" + Date.now();
    await browser.tabs.update(t.id, { url: u });
    if (a.focus) await browser.tabs.update(t.id, { active: true });
    const saved = await getSaved(t.id);
    done.push({ id: t.id, originalUrl: saved && saved.url });
  }
  return { messaged: done };
}

async function cmdRestore(a) {
  const hits = await resolveTargets(a, { allowMulti: !!a.all });
  const done = [];
  for (const t of hits) {
    const saved = await getSaved(t.id);
    if (!isOwnPage(t.url) || !saved) {
      done.push({ id: t.id, restored: false, reason: "tab is not showing a message screen" });
      continue;
    }
    const url = saved.url;
    try {
      const data = await loadProfileData();
      const sig = F.planReopen(data, await loadProfile(), await loadCloses(), { url, title: saved.title || "" }, Date.now());
      if (sig.folded) { await saveProfile(sig.profile); await saveCloses(sig.log); }
    } catch (e) { /* a restore still completes */ }
    // Restore with a normal navigation so Cold Turkey re-checks it.
    // Extensions can't navigate to privileged (about:, file:) pages; use a blank tab then.
    const ok = /^https?:/i.test(url);
    if (ok) await browser.tabs.update(t.id, { url });
    else await browser.tabs.update(t.id, { url: "about:blank" }).catch(() => {});
    await browser.storage.local.remove(["saved:" + t.id, "msg:" + t.id]);
    done.push({ id: t.id, restored: true, url: ok ? url : "about:blank" });
  }
  return { restored: done };
}

function closedInfo(entry) {
  const o = { closedAt: entry.lastModified };
  if (entry.tab) {
    const t = entry.tab;
    Object.assign(o, { kind: "tab", sessionId: t.sessionId, title: t.title || "", url: t.url || "", windowId: t.windowId });
  } else if (entry.window) {
    const w = entry.window;
    Object.assign(o, { kind: "window", sessionId: w.sessionId,
      tabs: (w.tabs || []).map(t => ({ title: t.title || "", url: t.url || "" })) });
  }
  if (typeof o.closedAt === "number" && o.closedAt < 1e11) o.closedAt *= 1000; // seconds -> ms
  return o;
}

async function cmdClosed(a) {
  let n = Number.isInteger(a.max) ? a.max : 25;
  n = Math.max(1, Math.min(n, browser.sessions.MAX_SESSION_RESULTS || 25));
  const entries = await browser.sessions.getRecentlyClosed({ maxResults: n });
  return { closed: entries.map(closedInfo) };
}

async function cmdReopen(a) {
  if (typeof a.sessionId !== "string" || !a.sessionId) throw new Error("sessionId required");
  // sessions.restore reloads the page through the normal network stack,
  // so Cold Turkey's blocking still applies to the reopened tab.
  const s = await browser.sessions.restore(a.sessionId);
  const tab = s && (s.tab || (s.window && s.window.tabs && s.window.tabs[0]));
  if (tab && tab.url) {
    try {
      const data = await loadProfileData();
      const sig = F.planReopen(data, await loadProfile(), await loadCloses(),
                               { url: tab.url, title: tab.title || "" }, Date.now());
      if (sig.folded) { await saveProfile(sig.profile); await saveCloses(sig.log); }
    } catch (e) { /* reopen still completes */ }
  }
  if (s && s.tab) return { reopened: tabInfo(s.tab) };
  if (s && s.window) return { reopened: { windowId: s.window.id, tabs: (s.window.tabs || []).map(t => tabInfo(t)) } };
  return { reopened: null };
}

/* ---------------- timed watch window ---------------- */
const W = globalThis.WatchLogic;
const S = globalThis.SimilarLogic;
const F = globalThis.FocusLogic;
const DC = globalThis.DistractionCache;

/* Cross-module notices. Moods and breaks subscribe; a missing bus falls back
 * to the old direct hooks so a partial test boot still behaves the same. */
function lumiEmit(name, payload) {
  try {
    if (globalThis.LumiBus && typeof LumiBus.emit === "function") {
      LumiBus.emit(name, payload);
      return;
    }
  } catch (e) {
    try { console.error("LumiBus emit failed", name, e); } catch (x) { /* ignore */ }
  }
  try {
    if (name === "distraction-closed" && typeof autopilotNoteAttempt === "function")
      autopilotNoteAttempt(payload && payload.count);
    else if (name === "self-report" && typeof autopilotNoteSelfReport === "function")
      autopilotNoteSelfReport();
    else if (name === "checkin-answered" && typeof autopilotNoteCheckin === "function")
      autopilotNoteCheckin(payload && payload.focused);
    else if ((name === "session-ended" || name === "beat-tick") && typeof autopilotTick === "function")
      autopilotTick(payload && payload.now).catch(function () {});
  } catch (e) { /* ignore */ }
}
async function lumiEmitAsync(name, payload) {
  try {
    if (globalThis.LumiBus && typeof LumiBus.emitAsync === "function") {
      await LumiBus.emitAsync(name, payload);
      return;
    }
  } catch (e) {
    try { console.error("LumiBus emit failed", name, e); } catch (x) { /* ignore */ }
  }
  lumiEmit(name, payload);
}
const SETTINGS_KEY = "settings";
const APPROVALS_KEY = "approvals";
/* Lumi's Ed25519 public key. Only Lumi holds the private key; it is not on this Mac. */
const LUMI_PUBKEY_B64 = "BwpNOy0m3yXqxLZ1OzbNqzPV7dV2A+78B08QDuI7iR8=";
const WATCH_KEY = "watch";
const WATCH_ALARM = "firefox-ctl-watch-end";
let watchCache = null;               // mirror of storage for fast listener checks
const closing = new Set();           // tab ids we are already closing
let chain = Promise.resolve();
let lastForcedClose = null;
function locked(fn) { const p = chain.then(fn); chain = p.catch(() => {}); return p; }

/* ---------- Vacation mode ---------- */
const VACATION_KEY = "vacation";
const VACATION_ALARM = "lumi-vacation-end";
let vacationCache = null;
/* True only after this browsing session has seen the vacation running.
 * A launch that finds the vacation already over stays quiet. */
let vacationSeenActive = false;
function onVacation(now) { return W.vacationActive(vacationCache, now == null ? Date.now() : now); }
async function loadVacation() {
  try { vacationCache = (await browser.storage.local.get(VACATION_KEY))[VACATION_KEY] || null; }
  catch (e) { vacationCache = null; }
  if (W.vacationActive(vacationCache, Date.now())) vacationSeenActive = true;
  return vacationCache;
}
async function saveVacation(v) {
  const before = vacationCache;
  vacationCache = v || null;
  logVacationChange(before, vacationCache);
  if (!v) vacationSeenActive = false;
  else if (W.vacationActive(v, Date.now())) vacationSeenActive = true;
  try {
    if (v) await browser.storage.local.set({ [VACATION_KEY]: v });
    else await browser.storage.local.remove(VACATION_KEY);
  } catch (e) { /* kept in memory */ }
  await scheduleVacationAlarm();
  try { updateToolbar(); } catch (e) { /* headless */ }
}
/* 2.1.9: Developer Settings > "Log vacation start, end and duration". Off by
 * default. Writes only the action, the length in seconds and why it ended. */
function logVacationChange(before, after) {
  try {
    if (!prefsCache || prefsCache.logVacation !== true) return;
    const ev = W.vacationLogEvent(before, after, Date.now());
    if (!ev) return;
    const rec = { action: ev.action, durationSec: ev.durationSec, pageType: "site" };
    if (ev.reason) rec.rule = ev.reason;
    hostEvent("logDecision", Object.assign({ version: lumiVersion(), shadow: false }, rec));
  } catch (e) { /* logging never changes a vacation */ }
}
async function scheduleVacationAlarm() {
  try { await browser.alarms.clear(VACATION_ALARM); } catch (e) { /* none */ }
  const v = vacationCache;
  if (!W.vacationActive(v, Date.now())) return;
  const when = Math.min(v.endsAt, W.nextMidnight(v.startedAt));
  try { browser.alarms.create(VACATION_ALARM, { when }); } catch (e) { /* no alarms */ }
}
/* Ends a vacation that ran out. If Firefox was open while it was running,
 * the welcome-back page opens. If Firefox quit before it ended, the next
 * launch clears it and shows nothing. Midnight stays silent. Back to Work
 * never interrupts. */
async function settleVacation(now) {
  now = now == null ? Date.now() : now;
  if (!vacationCache) await loadVacation();
  const kind = W.vacationEndKind(vacationCache, now);
  if (kind === "active") vacationSeenActive = true;
  if (kind === "none" || kind === "active") return kind;
  const show = kind === "ended" && vacationSeenActive;
  vacationSeenActive = false;
  await saveVacation(null);
  if (show) {
    await openVacationEnd();
    // 1.9.2.0: check open search results right away, so Close distractions
    // also catches off-topic searches. Nothing closes without the button.
    welcomeBackSearchCheck = vacationCheckSearches().catch(() => null);
  }
  return kind;
}
let welcomeBackSearchCheck = null;
/* Search pages are judged fresh at welcome-back. A label from during the
 * vacation is only trusted when it was a confident close. */
function searchLabelUsable(label) {
  if (!label) return false;
  return label.decision === "close" || String(label.source || "").indexOf("welcome-back") === 0;
}
async function judgeSearchTab(t, patterns, exceptions) {
  const url = t.url || "";
  if (W.exceptionCovers(url, exceptions)) return { decision: "leave", source: "exception" };
  if (W.urlMatches(url, patterns, exceptions)) return { decision: "close", source: "exact" };
  return judge(t, patterns, exceptions, { url, gen: navGen.get(t.id) || 0 }, { cover: false, skipCache: true });
}
async function vacationCheckSearches() {
  await loadVacationLabels();
  const set = await loadSettings();
  const patterns = (set && set.sites) || [];
  const exceptions = (set && set.exceptions) || [];
  let tabs = [];
  try { tabs = await browser.tabs.query({}); } catch (e) { tabs = []; }
  let checked = 0, offTopic = 0;
  for (const t of tabs) {
    const url = (t && t.url) || "";
    if (!t || !Number.isInteger(t.id) || !/^https?:/i.test(url) || !isSearchDecisionUrl(url)) continue;
    if (t.incognito) continue;
    const key = labelKey(url);
    if (searchLabelUsable(vacationLabels.get(key))) continue;
    let v = null;
    try { v = await judgeSearchTab(t, patterns, exceptions); } catch (e) { v = null; }
    checked += 1;
    if (!v || v.stale || v.moved || v.source === "error" || v.source === "timeout" || v.source === "balanced-fallback") continue;
    const decision = v.decision === "close" ? "close" : "leave";
    if (decision === "close") offTopic += 1;
    vacationLabels.set(key, { decision, gentle: !!v.gentle, source: "welcome-back:" + (v.source || ""),
                              category: v.category || "", confidence: W.checkInConfidence(v), at: Date.now() });
    logDecision({ url, title: t.title || "", rule: "welcome-back search:" + (v.source || ""), pass: v.pass || null,
                  confidence: W.checkInConfidence(v), category: v.category || "", action: "welcome-back search " + decision });
  }
  await saveVacationLabels();
  return { checked, offTopic };
}
async function openVacationEnd() {
  const url = browser.runtime.getURL("vacation-end.html");
  try {
    const open = await browser.tabs.query({ url });
    if (open && open[0]) { await browser.tabs.update(open[0].id, { active: true }); return; }
  } catch (e) { /* query by url unsupported */ }
  try { await browser.tabs.create({ url, active: true }); } catch (e) { /* no window */ }
}
async function vacationExtra() {
  const now = Date.now();
  const prefs = await loadPrefs();
  const on = onVacation(now);
  return { vacation: W.vacationStatus(vacationCache, now),
           vacationRow: W.vacationRowVisible(prefs, W.isActive(watchCache, now), on) };
}
async function startVacation(addMs) {
  const wasOn = onVacation();
  const plan = W.planVacation(vacationCache, addMs, Date.now());
  if (!wasOn && plan.vacation && W.vacationActive(plan.vacation, Date.now())) await clearVacationLabels();
  if (plan.vacation !== vacationCache) await saveVacation(plan.vacation);
  if (plan.vacation && W.vacationActive(plan.vacation, Date.now())) vacationSeenActive = true;
  for (const id of [...dwellByTab.keys()]) await clearCheckIn(id);
  if (!wasOn && plan.vacation && W.vacationActive(plan.vacation, Date.now())) { try { await releaseHeldCovers(); } catch (e) { /* ignore */ } offerCachedOnVacation(); }
  return plan;
}
/* A session cannot start during a vacation. The same controls add vacation
 * time instead, still under the 12 hour cap. Returns null when no vacation
 * is running so the caller starts a session as usual. */
async function asVacationTime(addMs, choice) {
  await settleVacation();
  if (!onVacation()) return null;
  const add = Number(addMs);
  if (!(add > 0)) throw new Error("minutes must be a whole number from 1 to 720");
  const now = Date.now();
  const remaining = Math.max(0, vacationCache.endsAt - now);
  const gate = W.vacationGate(add, choice, { totalMs: remaining + add });
  if (gate.confirm) {
    await openLongPage({ kind: "vacation", ms: remaining + add, addMs: add });
    return Object.assign({ ok: true, started: false, longConfirm: { ms: remaining + add, label: gate.label } },
      W.status(watchCache, Date.now()), await extraStatus(), await vacationExtra());
  }
  if (gate.drop) return Object.assign({ ok: true, started: false, dropped: true },
    W.status(watchCache, Date.now()), await extraStatus(), await vacationExtra());
  const plan = await startVacation(gate.ms);
  return Object.assign({ ok: true, started: false, extended: !!plan.extended, atCap: !!plan.atCap },
    W.status(watchCache, Date.now()), await extraStatus(), await vacationExtra());
}
/* Vacation labels: while a vacation runs, a page that stays in front for a
 * few seconds is judged quietly in the background (no cover, nothing
 * closes), one page at a time. "Close distractions" on the welcome-back page
 * uses these labels and only judges tabs that have none. */
const VACATION_LABEL_DWELL_MS = 4000;
const VACATION_LABEL_MAX = 400;
const vacationQueue = JudgeQueue.create({ serial: true, retryMs: 120000 });
const vacationLabels = new Map();   // label key -> { decision, gentle, source, category, confidence, at }
const labelTimers = new Map();
let labelsLoaded = false;
function labelKey(url) {
  const app = W.appScopeKey(url || "");
  return app || String(url || "").split("#")[0];
}
async function loadVacationLabels() {
  if (labelsLoaded) return;
  labelsLoaded = true;
  try {
    const r = await browser.storage.local.get("vacationLabels");
    const saved = (r && r.vacationLabels) || {};
    for (const k of Object.keys(saved)) if (!vacationLabels.has(k)) vacationLabels.set(k, saved[k]);
  } catch (e) { /* none saved */ }
}
async function saveVacationLabels() {
  while (vacationLabels.size > VACATION_LABEL_MAX) vacationLabels.delete(vacationLabels.keys().next().value);
  const out = {};
  for (const [k, v] of vacationLabels) out[k] = v;
  try { await browser.storage.local.set({ vacationLabels: out }); } catch (e) { /* storage full */ }
}
async function clearVacationLabels() {
  vacationLabels.clear();
  labelsLoaded = true;
  try { await browser.storage.local.remove("vacationLabels"); } catch (e) { /* gone */ }
}
function scheduleVacationLabel(tabId) {
  if (!Number.isInteger(tabId) || !onVacation()) return;
  const old = labelTimers.get(tabId);
  if (old) clearTimeout(old);
  labelTimers.set(tabId, setTimeout(() => {
    labelTimers.delete(tabId);
    labelIfStill(tabId).catch(() => {});
  }, VACATION_LABEL_DWELL_MS));
}
async function labelIfStill(tabId) {
  if (!onVacation()) return null;
  const front = await activeTab();
  if (!front || front.id !== tabId) return null;          // it did not stay in front
  if (isPrivateTab(front)) return null;
  const url = front.url || "";
  if (!/^https?:/i.test(url) || isOwnPage(url) || isForeignExtensionPage(url)) return null;
  if (front.status !== "complete") { scheduleVacationLabel(tabId); return null; }
  await loadVacationLabels();
  const key = labelKey(url);
  if (vacationLabels.has(key)) return vacationLabels.get(key);
  const req = vacationQueue.request(tabId, key, async () => {
    let live = null;
    try { live = await browser.tabs.get(tabId); } catch (e) { return null; }
    if (!live || (live.url || "") !== url || !onVacation()) return null;
    const set = await loadSettings();
    const patterns = (set && set.sites) || [];
    const exceptions = (set && set.exceptions) || [];
    if (W.exceptionCovers(url, exceptions)) return { decision: "leave", source: "exception" };
    if (W.urlMatches(url, patterns, exceptions)) return { decision: "close", source: "exact" };
    return judge(live, patterns, exceptions, { url, gen: navGen.get(tabId) || 0 }, { cover: false });
  });
  const out = await req.promise;
  const v = out && out.verdict;
  if (!v || v.stale || v.moved || v.source === "error" || v.source === "timeout" || v.source === "balanced-fallback") return null;
  const label = { decision: v.decision === "close" ? "close" : "leave", gentle: !!v.gentle, source: v.source || "",
                  category: v.category || "", confidence: W.checkInConfidence(v), at: Date.now() };
  vacationLabels.set(key, label);
  await saveVacationLabels();
  logDecision({ url, title: front.title || "", rule: "vacation:" + (v.source || ""), pass: v.pass || null,
                confidence: label.confidence, category: label.category, action: "vacation label" });
  return label;
}

/* "Close distractions" on the welcome-back page: one pass over open tabs at
 * the current level, the same check a new session uses. It does not start
 * a watch. The last tab closed can be reopened with Ctrl+Alt+S. */
async function vacationCloseDistractions() {
  await loadVacationLabels();
  if (welcomeBackSearchCheck) { try { await welcomeBackSearchCheck; } catch (e) { /* fresh check below */ } welcomeBackSearchCheck = null; }
  const set = await loadSettings();
  const patterns = (set && set.sites) || [];
  const exceptions = (set && set.exceptions) || [];
  let tabs = [];
  try { tabs = await browser.tabs.query({}); } catch (e) { tabs = []; }
  let closed = 0;
  let last = null;
  for (const t of tabs) {
    if (!t || !Number.isInteger(t.id) || closing.has(t.id)) continue;
    const url = t.url || "";
    if (!/^https?:/i.test(url) || isOwnPage(url) || isForeignExtensionPage(url)) continue;
    if (isPrivateTab(t)) {
      // Listed sites only; nothing judged, logged or kept for undo.
      if (W.urlMatches(url, patterns, exceptions)) {
        try { await browser.tabs.remove(t.id); closed += 1; } catch (e) { /* gone */ }
      }
      continue;
    }
    const data = await loadProfileData();
    if (data && S.allowReason(data, url, extraAllow)) continue;
    if (W.exceptionCovers(url, exceptions)) continue;
    let close = W.urlMatches(url, patterns, exceptions);
    let gentle = false;
    let verdict = close ? { source: "exact", decision: "close" } : null;
    let label = close ? null : vacationLabels.get(labelKey(url));
    // 1.9.2.0: an open search page gets a fresh check unless welcome-back
    // (or a confident vacation close) already judged it.
    if (!close && isSearchDecisionUrl(url) && !searchLabelUsable(label)) {
      label = null;
      try {
        const v = await judgeSearchTab(t, patterns, exceptions);
        verdict = v;
        close = !!(v && v.decision === "close" && !v.stale && !v.moved);
        gentle = !!(close && v.gentle);
      } catch (e) { close = false; }
    } else if (label) {
      verdict = Object.assign({}, label, { source: "vacation-label:" + (label.source || "") });
      close = label.decision === "close";
      gentle = !!(close && label.gentle);
    } else if (!close) {
      try {
        const v = await judge(t, patterns, exceptions, { url, gen: navGen.get(t.id) || 0 }, { cover: false });
        verdict = v;
        close = !!(v && v.decision === "close" && !v.stale && !v.moved);
        gentle = !!(close && v.gentle);
      } catch (e) { close = false; }
    }
    if (!close) {
      if (isSearchDecisionUrl(url)) logSearchVerdict(url, t.title || "", verdict || { source: "leave" }, "left open");
      continue;
    }
    const shadow = (await loadPrefs()).shadowMode === true;
    if (shadow) {
      logSearchVerdict(url, t.title || "", verdict || { source: "exact" }, "would-close");
      continue;
    }
    try {
      if (gentle) await gentleInPlace(t, url, t.title || "");
      else await browser.tabs.remove(t.id);
      logSearchVerdict(url, t.title || "", verdict || { source: "exact" }, "closed");
      closed += 1;
      if (!gentle) last = t;
    } catch (e) { /* gone */ }
  }
  if (last) lastForcedClose = { url: last.url, title: last.title || "", at: Date.now() };
  return { ok: true, closed };
}
let exceptionHint = "";

function cleanedExceptions(list) {
  if (!Array.isArray(list)) return list;
  // 1.9.1 dropped bare-host search-engine exceptions (duckduckgo.com, etc.).
  // 1.9.1.1 leaves those existing entries in place unless Gabriel OKs a migration.
  const n = W.normalizePatterns(list);
  if (n.ok.length === list.length && n.ok.every((x, i) => x === list[i])) return list;
  if (n.bad.length) exceptionHint = "Left out an exception that wasn't a site.";
  return n.ok;
}
function takeExceptionHint() {
  const h = exceptionHint;
  exceptionHint = "";
  return h;
}
async function loadWatch() {
  watchCache = (await browser.storage.local.get(WATCH_KEY))[WATCH_KEY] || null;
  if (watchCache && Array.isArray(watchCache.exceptions)) {
    const next = W.dropWholeSearchExceptions(cleanedExceptions(watchCache.exceptions));
    if (next !== watchCache.exceptions) {
      watchCache = Object.assign({}, watchCache, { exceptions: next });
      await saveWatch(watchCache);
    }
  }
  return watchCache;
}
async function saveWatch(st) {
  watchCache = st;
  await browser.storage.local.set({ [WATCH_KEY]: st });
  updateToolbar();
  if (W.isActive(st, Date.now())) { try { await loadStrikes(); } catch (e) { /* strikes catch up next read */ } }
}

/* 1.9.2.0 check-in strikes: one stored count; a new session sets it to 0. */
const STRIKES_KEY = "checkinStrikes";
async function loadStrikes() {
  const stored = (await browser.storage.local.get(STRIKES_KEY))[STRIKES_KEY];
  const now = W.strikesNow(stored, watchCache, Date.now());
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

/* Toolbar: "Resting", "Watching", or "Watching — going wonderfully". */
let toolbarTimer = null;
let prefsCache = { defaultMinutes: W.DEFAULT_MINUTES, level: "balanced", approvalMode: "wait" };
let embedFailed = false, embedReady = false, embedError = "", embedStage = "", embedLoading = null, extractor = null;
const embedCache = new Map();
let profileData = null;
let learnedCache = null;
let profileSyncError = "";
let closeLog = [];

function iconSet(phase) {
  const name = phase === "happy" ? "happy" : phase === "watching" ? "active" : phase === "vacation" ? "vacation" : "resting";
  const path = {};
  for (const s of [16, 32, 48, 96, 128]) path[s] = "icons/" + name + "-" + s + ".png";
  return path;
}
function updateToolbar() {
  let phase = W.toolbarPhase(watchCache, Date.now());
  if (phase === "resting" && onVacation()) phase = "vacation";
  const title = phase === "happy" ? "Watching — going wonderfully" : phase === "watching" ? "Watching"
    : phase === "vacation" ? "On Vacation" : "Resting";
  const ap = typeof autopilotIconOverride === "function" ? autopilotIconOverride() : null;
  try {
    browser.browserAction.setIcon({ path: ap ? ap.path : iconSet(phase) });
    browser.browserAction.setTitle({ title: ap ? ap.title : title });
  } catch (e) { /* no toolbar (e.g. headless) */ }
  clearTimeout(toolbarTimer);
  const st = watchCache;
  if (W.isActive(st, Date.now())) {
    const times = [st.endsAt];
    const happy = W.happyAt(st);
    if (happy > Date.now() && !(st.closedCount)) times.push(happy);
    for (const p of st.pending || []) if (p.dueAt > Date.now()) times.push(p.dueAt);
    const when = Math.min.apply(null, times);
    toolbarTimer = setTimeout(() => { expireIfDue(); updateToolbar(); },
                              Math.min(Math.max(250, when - Date.now() + 250), 2147483000));
  }
}
async function scheduleAlarm(st) {
  await browser.alarms.clear(WATCH_ALARM);
  if (!st) return;
  const now = Date.now();
  const times = [];
  if (W.isActive(st, now)) times.push(st.endsAt);
  const happy = W.happyAt(st);
  if (W.isActive(st, now) && happy > now && !(st.closedCount)) times.push(happy);
  for (const p of st.pending || []) if (p.dueAt > now) times.push(p.dueAt);
  if (times.length) browser.alarms.create(WATCH_ALARM, { when: Math.min.apply(null, times) });
}
function clampStoredMinutes(raw, max) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(max, Math.round(n));
}
async function loadPrefs() {
  const r = await browser.storage.local.get("prefs");
  const p = r.prefs || {};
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
    /* "Rate my focus after sessions": off unless chosen; a personal test build may default it on. */
    rateFocus: typeof p.rateFocus === "boolean" ? p.rateFocus
      : !!(globalThis.LUMI_BUILD_DEFAULTS && globalThis.LUMI_BUILD_DEFAULTS.rateFocus)
  };
  if (p.breakStyle === "self") {
    prefsCache.breakStyle = "autopilot";
    if (prefsCache.autopilotMode === "off") prefsCache.autopilotMode = "quiet";
    try { await browser.storage.local.set({ prefs: Object.assign({}, p, { breakStyle: "autopilot", autopilotMode: prefsCache.autopilotMode }) }); } catch (e) { /* ignore */ }
  }
  if (profileData) profileData.searchResultsCheckOn = prefsCache.searchResultsCheckOn;
  return prefsCache;
}
async function savePrefs(p) {
  prefsCache = p;
  if (profileData) profileData.searchResultsCheckOn = p.searchResultsCheckOn !== false;
  await browser.storage.local.set({ prefs: p });
  if (p.level === "light") stopEmbed();
}
async function loadProfile() {
  if (learnedCache) return learnedCache;
  const r = await browser.storage.local.get("profile");
  learnedCache = r.profile && r.profile.version === 1 ? r.profile : S.emptyProfile();
  return learnedCache;
}
function stripVectors(p) {
  const next = JSON.parse(JSON.stringify(p || S.emptyProfile()));
  if (next.distract) next.distract.centroid = null;
  if (next.safe) next.safe.centroid = null;
  const ex = next.exemplars || {};
  for (const side of ["distract", "safe"]) {
    for (const item of ex[side] || []) if (item) delete item.vector;
  }
  return next;
}
async function saveProfile(p, opts) {
  const clean = stripVectors(p);
  learnedCache = clean;
  await browser.storage.local.set({ profile: clean });
  verdictMemo.clearMemo();
  if (!opts || opts.send !== false) await sendProfile(clean);
  return clean;
}
async function loadCloses() {
  const r = await browser.storage.local.get("recentCloses");
  closeLog = r.recentCloses || [];
  return closeLog;
}
async function saveCloses(log) {
  closeLog = log || [];
  await browser.storage.local.set({ recentCloses: closeLog });
}
async function loadProfileData() {
  if (!profileData) {
    const r = await fetch(browser.runtime.getURL("profile.json"));
    profileData = await r.json();
  }
  profileData.searchResultsCheckOn = !prefsCache || prefsCache.searchResultsCheckOn !== false;
  return profileData;
}

function shouldClose(tab, st) {
  if (!tab || !Number.isInteger(tab.id) || closing.has(tab.id)) return false;
  if (!W.isActive(st, Date.now())) return false;
  const url = tab.url || "";
  if (isOwnPage(url) || isForeignExtensionPage(url)) return false; // existing guard
  if (profileData && S.allowReason(profileData, url, extraAllow)) return false;
  if (W.urlMatches(url, st.patterns, st.exceptions)) return true;
  if (S.isInterstitial(url, tab.title)) return false;
  if (!W.sessionCovers(url, st)) return false;
  if (!profileData) return false;
  if (S.allowReason(profileData, url, extraAllow)) return false;
  return true;
}

/* Every close (exact or similar) goes through here, inside the lock.
 * Counts only tabs that were really removed, one by one, so a sweep that
 * closes 3 tabs adds exactly 3 (the 1.3.0 bug: the count could lag behind
 * closes still queued when the status was read). */
const inflight = new Set();
function track(p) { inflight.add(p); p.finally(() => inflight.delete(p)); return p; }
async function settle() { while (inflight.size) await Promise.allSettled([...inflight]); }

/* 2.1.9 Soft-cover mode ("When I open a distracting tab: Soft-cover it").
 * Instead of closing the tab, the non-lifting soft cover stays and fades into
 * the "Close this tab" message. The page stays underneath; Ctrl+Alt+S lifts it.
 * The "Not a distraction" button follows the Close-tab path: it is offered on
 * the first close notification of the session only (watch.notified). */
const heldCovers = new Map();   // tab id -> { url, button }
function softCoverModeOn(prefs) {
  return !!prefs && prefs.distractingTabAction === "soft";
}
function holdCoverKey(tabId) { return "coverHold:" + tabId; }
function holdMessageCode(button, url) {
  const label = (() => { try { const u = new URL(url); return u.hostname.toLowerCase().replace(/^www\./, "") + (!u.pathname || u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, "")); } catch (e) { return ""; } })();
  return "(function(){var el=document.getElementById('lumi-checking-cover');" +
    "if(!el){el=document.createElement('div');el.id='lumi-checking-cover';el.setAttribute('role','status');" +
    "el.style.cssText='position:fixed;inset:0;z-index:2147483646;background:#1E222A;color:#E5E9F0;display:flex;flex-direction:column;align-items:center;justify-content:center;font:300 22px/1.4 -apple-system,system-ui,sans-serif;opacity:0;transition:opacity 600ms ease';(document.documentElement||document.body).appendChild(el);}" +
    "if(el.getAttribute('data-lumi-held'))return;el.setAttribute('data-lumi-held','1');" +
    "el.style.transition='opacity 500ms ease';el.style.opacity='0';" +
    "setTimeout(function(){el.textContent='';el.style.gap='0';" +
    "var m=document.createElement('div');m.style.cssText='box-sizing:border-box;max-width:32ch;padding:3em 2em;font-size:clamp(22px,2.6vw,36px);line-height:1.55;text-align:center;white-space:pre-wrap;color:#E5E9F0;font-weight:300';m.textContent=" + JSON.stringify(DEFAULT_TEXT) + ";" +
    "var line=document.createElement('div');line.style.cssText='width:2.5em;height:2px;margin:1.2em auto 0;border-radius:1px;background:#A3BE8C;opacity:.7';m.appendChild(line);el.appendChild(m);" +
    (button ? ("var o=document.createElement('div');o.style.cssText='max-width:32ch;margin:0 1.5em 2em;text-align:center;font-weight:300;font-size:18px;line-height:1.5;color:#E5E9F0';" +
    "var n=document.createElement('p');n.textContent='If this one was fine, it can come back.';n.style.margin='0 0 .8em';o.appendChild(n);" +
    "var b=document.createElement('button');b.type='button';b.textContent='Not a distraction';b.style.cssText='display:block;margin:.7em auto 0;padding:.15em .2em;font:inherit;font-size:18px;color:#A3BE8C;background:#1E222A;cursor:pointer';" +
    (label ? "var w=document.createElement('span');w.style.cssText='display:block;margin-top:.2em;color:#E5E9F0';w.textContent=" + JSON.stringify(label) + ";b.appendChild(w);" : "") +
    "b.addEventListener('click',function(){b.disabled=true;n.textContent='OK';try{browser.runtime.sendMessage({cmd:'not-distraction',url:" + JSON.stringify(url) + ",liftCover:true});}catch(e){}});" +
    "o.appendChild(b);el.appendChild(o);") : "") +
    "el.style.transition='opacity 1500ms ease-out';requestAnimationFrame(function(){el.style.opacity='1';});},520);})();";
}
async function holdSoftCover(tab, pageUrl, button) {
  const id = tab.id;
  heldCovers.set(id, { url: pageUrl, button: !!button });
  clearCoverWatchdog(id);
  let live = "";
  try { live = ((await browser.tabs.get(id)) || {}).url || ""; } catch (e) { return; }
  if (isCoverPage(live) || coverNav.has(id)) {
    softCoverTabs.set(id, { url: pageUrl, mode: "page" });
    try { await browser.storage.local.set({ [holdCoverKey(id)]: { button: !!button, url: pageUrl } }); } catch (e) { /* ignore */ }
    return;
  }
  let injected = false;
  try { await browser.tabs.executeScript(id, { code: holdMessageCode(!!button, pageUrl) }); injected = true; } catch (e) { injected = false; }
  if (injected) {
    softCoverTabs.set(id, { url: pageUrl, mode: "inject" });
    return;
  }
  if (!/^https?:/i.test(pageUrl)) return;
  coverNav.set(id, pageUrl);
  try { await browser.storage.local.set({ [holdCoverKey(id)]: { button: !!button, url: pageUrl } }); } catch (e) { /* ignore */ }
  try {
    await browser.tabs.update(id, { url: MSG_PAGE + "?cover=1&tab=" + id + "&back=" + encodeURIComponent(pageUrl) });
    softCoverTabs.set(id, { url: pageUrl, mode: "page" });
  } catch (e) { coverNav.delete(id); }
}
/* When the session is over, held soft covers lift by themselves and the
 * original page is usable again. Unlike Ctrl+Alt+S this does not mark the page
 * "not a distraction". */
async function releaseHeldCovers() {
  let stored = {};
  try { stored = await browser.storage.local.get(null); } catch (e) { stored = {}; }
  const ids = new Set([...heldCovers.keys()].map(Number));
  for (const k of Object.keys(stored || {})) if (k.indexOf("coverHold:") === 0) ids.add(Number(k.slice("coverHold:".length)));
  for (const id of ids) {
    if (!Number.isInteger(id)) continue;
    const rec = heldCovers.get(id) || stored[holdCoverKey(id)] || {};
    let live = "";
    try { live = ((await browser.tabs.get(id)) || {}).url || ""; } catch (e) { await clearHeldCover(id); continue; }
    let original = rec.url || coverNav.get(id) || "";
    if (!original && isCoverPage(live)) { try { original = new URL(live).searchParams.get("back") || ""; } catch (e) { original = ""; } }
    await clearHeldCover(id);
    try { await hideCover(id, true, original); } catch (e) { /* gone */ }
  }
}

async function clearHeldCover(tabId) {
  heldCovers.delete(tabId);
  try { await browser.storage.local.remove(holdCoverKey(tabId)); } catch (e) { /* ignore */ }
}

async function gentleInPlace(tab, originalUrl, originalTitle, copy) {
  const url = originalUrl || tab.url || "";
  const title = originalTitle || tab.title || "";
  const data = { ["msg:" + tab.id]: copy || { text: DEFAULT_TEXT, title: DEFAULT_TITLE } };
  if (!isOwnPage(url)) data["saved:" + tab.id] = { url, title };
  await browser.storage.local.set(data);
  await browser.tabs.update(tab.id, { url: MSG_PAGE + "?tab=" + tab.id + "&n=" + Date.now() });
}

function closeTabsForWatch(items) {
  // items: [{tab, reason, host?, gentle?, confidence?, category?, words?}]
  items = items.filter(i => i && i.tab && Number.isInteger(i.tab.id) && !closing.has(i.tab.id));
  if (!items.length) return Promise.resolve(0);
  for (const i of items) closing.add(i.tab.id);
  return track(locked(async () => {
    const st = await loadWatch();
    if (!W.isActive(st, Date.now())) return 0;
    const data = await loadProfileData();
    const prefsNow = await loadPrefs();
    const shadow = prefsNow.shadowMode === true;
    const softMode = softCoverModeOn(prefsNow);
    const firstNotice = !st.notified;
    const done = [];
    async function take(cur, reason, host, extra) {
      extra = extra || {};
      const pageUrl = extra.originalUrl || cur.url || "";
      const pageTitle = extra.originalTitle || cur.title || "";
      /* A Cold Turkey (or other) interstitial title on the same http URL
       * must not drop a close of the page we already judged. */
      if (reason !== "exact" && S.isInterstitial(pageUrl, pageTitle) && !/^https?:/i.test(pageUrl)) return;
      if (S.allowReason(data, pageUrl, extraAllow)) return;
      if (isPrivateTab(cur)) {
        // Close a listed site, remember nothing about it.
        if (!shadow && (reason === "exact" || reason === "session")) {
          if (softMode) { try { await holdSoftCover(cur, pageUrl, false); } catch (e) { /* ignore */ } return; }
          try { await browser.tabs.remove(cur.id); } catch (e) { /* gone */ }
        }
        return;
      }
      if (shadow && reason !== "marked") {
        logDecision({
          url: pageUrl, title: pageTitle, rule: reason,
          confidence: extra.confidence, category: extra.category,
          pass: extra.pass, action: "would-close", shadow: true
        });
        return;
      }
      const row = { id: cur.id, host: host || W.hostOf(pageUrl), reason, title: pageTitle, url: pageUrl,
                    confidence: extra.confidence, category: extra.category, words: extra.words, gentle: !!extra.gentle };
      if (softMode && !isOwnPage(cur.url || "") || (softMode && isCoverPage(cur.url || ""))) {
        try { await holdSoftCover(cur, pageUrl, firstNotice); } catch (e) { return; }
        row.soft = true;
        row.gentle = !!(extra.gentle || reason === "session");
        done.push(row);
        logDecision({
          url: pageUrl, title: pageTitle, rule: reason,
          confidence: extra.confidence, category: extra.category,
          pass: extra.pass, action: "closed", shadow: false
        });
        return;
      }
      if (extra.gentle || reason === "session") {
        try { await gentleInPlace(cur, pageUrl, pageTitle); } catch (e) { return; }
        row.gentle = true;
        row.keptOpen = reason === "session";
        done.push(row);
        return;
      }
      const cacheRow = startTabCacheRow(cur, pageUrl, pageTitle);
      try { await browser.tabs.remove(cur.id); } catch (e) { return; }
      if (cacheRow) await saveDistraction(cacheRow);
      done.push(row);
      logDecision({
        url: pageUrl, title: pageTitle, rule: reason,
        confidence: extra.confidence, category: extra.category,
        pass: extra.pass, action: "closed", shadow: false
      });
    }
    for (const i of items) {
      let cur;
      try { cur = await browser.tabs.get(i.tab.id); } catch (e) { continue; }
      const live = cur.url || "";
      const url = (isOwnPage(live) && i.originalUrl) ? i.originalUrl : live;
      if (isForeignExtensionPage(live)) continue;
      if (isOwnPage(live) && !i.originalUrl) continue;
      if (isPrivateTab(cur) && i.reason !== "exact") continue;
      const host = i.host || W.hostOf(url);
      let ok = false;
      if (i.reason === "exact") ok = !isOwnPage(url) && !S.allowReason(data, url, extraAllow) && (W.urlMatches(url, st.patterns, st.exceptions) || W.sessionCovers(url, st));
      else if (i.reason === "marked") ok = !isOwnPage(url) && !!host && !W.isAuthHost(host) && !S.allowReason(data, url, extraAllow);
      else if (i.reason === "opinion") ok = !isOwnPage(url) && !!host && !W.isAuthHost(host) && !S.allowReason(data, url, extraAllow) && !W.exceptionCovers(url, st.exceptions);
      else ok = !isOwnPage(url) && host === i.host && W.semanticCandidate(url, st);
      if (!ok) continue;
      if (i.reason !== "exact" && S.isInterstitial(url, i.originalTitle || cur.title) && !/^https?:/i.test(url)) continue;
      await take(cur, i.reason, host, Object.assign({}, i, { originalUrl: url, originalTitle: i.originalTitle || cur.title }));
    }
    if (!done.length) return 0;
    let next = st;
    const suffixes = (data && data.allowSuffixes) || [];
    for (const d of done) {
      if (d.gentle || !d.url) continue;
      const key = W.sessionScope(d.url, st.patterns, { allowSuffixes: suffixes });
      if (key) next = W.noteSessionBlock(next, key);
    }
    if (next.sessionBlocked && next.sessionBlocked.length) {
      const tabs = await browser.tabs.query({});
      const seen = new Set(done.map(d => d.id));
      for (const t of tabs) {
        if (!t || seen.has(t.id) || closing.has(t.id)) continue;
        const url = t.url || "";
        if (isOwnPage(url) || isForeignExtensionPage(url) || S.isInterstitial(url, t.title)) continue;
        if (!W.sessionCovers(url, next) || S.allowReason(data, url, extraAllow)) continue;
        closing.add(t.id);
        seen.add(t.id);
        try { await take(t, "session", W.hostOf(url), {}); }
        finally { closing.delete(t.id); }
      }
    }
    const first = !st.notified;
    try {
      let profile = await loadProfile();
      let log = await loadCloses();
      for (const d of done) {
        if (S.isInterstitial(d.url, d.title)) continue;
        const folded = F.foldClose(data, profile, log, d, Date.now());
        profile = folded.profile;
        log = folded.log;
      }
      await saveProfile(profile, { send: false });
      await saveCloses(log);
    } catch (e) { /* learning must not block the close */ }
    const counted = done.filter(d => !d.gentle).map(d => {
      const e = { host: d.host, reason: d.reason };
      if (d.reason === "similar" || d.reason === "opinion") { e.confidence = d.confidence; e.category = d.category; }
      return e;
    });
    if (counted.length) await saveWatch(W.recordClose(next, counted, Date.now()));
    else if (next !== st) await saveWatch(next);
    if (counted.length) lumiEmit("distraction-closed", { count: counted.length });
    for (const d of done) {
      if (d.gentle || S.isInterstitial(d.url, d.title)) continue;
      hostEvent("caught", { url: d.url, title: d.title, reason: d.reason, category: d.category || "" });
      rememberCatch(d.url, d.category || "");
    }
    const forced = done.filter(d => !d.gentle);
    const recoverable = done.filter(d => d.url && /^https?:/i.test(d.url) && (d.reason === "session" || !d.gentle));
    if (recoverable.length) {
      const last = recoverable[recoverable.length - 1];
      lastForcedClose = { url: last.url, title: last.title || "", at: Date.now() };
    }
    if (first && forced.length && !softMode) {
      const backs = forced.map(d => d.url).filter(u => typeof u === "string" && /^https?:/i.test(u)).slice(0, 5);
      const q = backs.map(u => "back=" + encodeURIComponent(u)).join("&");
      await browser.tabs.create({ url: MSG_PAGE + "?tab=watch" + (q ? "&" + q : ""), active: true });
    }
    return done.length;
  }).finally(() => { for (const i of items) closing.delete(i.tab.id); }));
}

function closeForWatch(tab) {
  if (!shouldClose(tab, watchCache)) return Promise.resolve(0);
  return closeTabsForWatch([{ tab, reason: "exact" }]);
}

/* ---------- similar-site checks (classification runs in the native host) ---------- */
let rid = 0;
const hostWaiters = new Map();
function hostEvent(type, args) { try { port && port.postMessage({ type, args }); } catch (e) { /* port gone */ } }
function lumiVersion() {
  try { return (browser.runtime.getManifest() || {}).version || "1.9.2.0"; } catch (e) { return "1.9.2.0"; }
}
function isSearchDecisionUrl(url) {
  /* 2.1.2: a helper that is missing or throws must never stop a check. This is
   * only a label for the decision log, so any failure means "not a search". */
  try {
    const host = W.hostOf(url || "");
    if (!S.searchQuery(url)) return false;
    if (W.isKnownSearchEngineHost(host)) return true;
    const looks = typeof W.looksLikeSearchResults === "function" ? W.looksLikeSearchResults
      : (typeof S.looksLikeSearchResults === "function" ? S.looksLikeSearchResults : null);
    return !!(looks && looks(url));
  } catch (e) { return false; }
}
function decisionPageType(url) {
  return isSearchDecisionUrl(url) ? "search" : "site";
}
function logDecision(rec) {
  if (!rec) return;
  const url = rec.url || "";
  rec = Object.assign({
    version: lumiVersion(),
    shadow: !!(prefsCache && prefsCache.shadowMode),
    pageType: rec.pageType || decisionPageType(url),
    host: rec.host || W.hostOf(url) || "",
    query: rec.query != null ? rec.query : (S.searchQuery(url) || ""),
  }, rec);
  hostEvent("logDecision", rec);
}
function logSearchVerdict(url, title, verdict, action) {
  if (!verdict) return;
  logDecision({
    url, title: title || "",
    rule: verdict.source || verdict.reason || "",
    pass: verdict.pass || null,
    confidence: verdict.confidence,
    category: verdict.category || "",
    action: action
  });
}
function sendProfile(p) {
  const clean = stripVectors(p);
  return new Promise(resolve => {
    if (!port) {
      profileSyncError = "host not connected";
      return resolve({ ok: false, error: profileSyncError });
    }
    const id = ++rid;
    const timer = setTimeout(() => {
      hostWaiters.delete(id);
      profileSyncError = "the profile was not saved";
      resolve({ ok: false, error: profileSyncError });
    }, 10000);
    hostWaiters.set(id, r => {
      clearTimeout(timer);
      if (r && r.ok) profileSyncError = "";
      else profileSyncError = (r && r.error) || "the profile was not saved";
      resolve(r || { ok: false, error: profileSyncError });
    });
    try { port.postMessage({ type: "profile", rid: id, args: { profile: clean } }); }
    catch (e) {
      hostWaiters.delete(id);
      clearTimeout(timer);
      profileSyncError = String(e && e.message || e);
      resolve({ ok: false, error: profileSyncError });
    }
  });
}
function invalidateHostCache() {
  verdictMemo.clearMemo();
  hostEvent("invalidate-cache", {});
}
let gemma = { reachable: false, model: "" };
let gemmaAt = 0;
let gemmaPending = false;
let gemmaChats = 0;
let gemmaBlockWaits = 0;
function gemmaHold() {
  if (gemma.reachable && !gemma.blocked) return 60000;
  if (gemma.blocked) return [5000, 15000, 60000][Math.min(Math.max(gemmaBlockWaits, 1), 3) - 1];
  return 5000;
}

function noteGemma(info) {
  const model = info && info.model ? String(info.model) : "";
  const blocked = !!(info && info.blocked);
  const reachable = !blocked && !!(info && info.reachable && model);
  gemma = { reachable, model: reachable ? model : "", blocked, path: gemmaPath || "extension" };
  try {
    const sent = browser.runtime.sendMessage({ cmd: "gemma-status", gemma });
    if (sent && typeof sent.then === "function") sent.then(() => {}, () => {});
  } catch (e) { /* popup is closed, or this runtime has no listeners */ }
}

function noteGemmaFromResult(result) {
  if (!result || typeof result !== "object" || !result.gemma) return;
  noteGemma(result.gemma);
}

/* Ask the host whether Ollama is up and a model is installed. The popup reads
 * the cached answer at once, then this reply. */
/* Local Ollama only. A LAN or remote OLLAMA_HOST still needs the optional
 * <all_urls> grant; otherwise the fetch fails and Thorough uses Balanced. */
let ollamaBase = "http://127.0.0.1:11434";
let gemmaPath = "extension";
let extraAllow = [];
let gemmaHist = { caught: {}, topics: {}, queries: [], keywords: [] };
let histLoaded = false;

/* POST /api/show carries the extension Origin (403 when blocked, 404 when the
 * model is missing, 200 when it is installed) and does not load Gemma.
 * A successful answer is kept for about a minute. A failure is asked again
 * sooner. A timeout while a real /api/chat is in flight does not flip the light. */
function probeOllamaShow(opts) {
  opts = opts || {};
  if (gemmaPending) return Promise.resolve(gemma);
  const now = Date.now();
  const hold = gemmaHold();
  if (!opts.force && gemmaAt && now - gemmaAt < hold) return Promise.resolve(gemma);
  gemmaPending = true;
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = setTimeout(() => { try { if (ctrl) ctrl.abort(); } catch (e) { /* abort */ } }, 4000);
  return fetch(ollamaBase + "/api/show", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gemma3:4b" }),
    signal: ctrl ? ctrl.signal : undefined
  }).then(r => {
    clearTimeout(timer);
    gemmaPending = false;
    gemmaAt = Date.now();
    gemmaPath = "extension";
    const status = typeof r.status === "number" ? r.status : (r.ok === false ? 0 : 200);
    if (status === 403) {
      gemmaBlockWaits = Math.min(gemmaBlockWaits + 1, 3);
      noteGemma({ reachable: false, model: "", blocked: true });
    } else if (status === 200) {
      gemmaBlockWaits = 0;
      noteGemma({ reachable: true, model: "gemma3:4b", blocked: false });
    }
    else if (gemmaChats > 0) return gemma;
    else noteGemma({ reachable: false, model: "", blocked: false });
    return gemma;
  }).catch(() => {
    clearTimeout(timer);
    gemmaPending = false;
    gemmaPath = "extension";
    if (gemmaChats > 0) return gemma;
    gemmaAt = Date.now();
    noteGemma({ reachable: false, model: "", blocked: false });
    return gemma;
  });
}

function requestGemma() {
  return loadPrefs().then(prefs => {
    if (!prefs || prefs.level !== "thorough") return gemma;
    return probeOllamaShow();
  }).catch(() => gemma);
}

function canAskOllamaDirect() {
  try { return typeof location !== "undefined" && location.protocol === "moz-extension:"; }
  catch (e) { return false; }
}

const gemmaCache = new Map();

function gemmaCacheKey(url, title) {
  let host = "", path = "/";
  try {
    const u = new URL(url || "");
    host = (u.hostname || "").toLowerCase().replace(/^www\./, "");
    path = u.pathname || "/";
    if (path.length > 1) path = path.replace(/\/+$/, "");
  } catch (e) { /* empty key parts */ }
  return host + path + "\n" + String(title || "").trim().toLowerCase().replace(/\s+/g, " ").slice(0, 120);
}

function keepAliveSeconds() {
  const st = watchCache;
  const now = Date.now();
  if (!st || !W.isActive(st, now)) return 0;
  return Math.max(0, Math.min(Math.ceil((st.endsAt - now) / 1000) + 60, 4 * 3600 + 600));
}

async function loadGemmaHist() {
  try {
    const r = await browser.storage.local.get("gemmaHist");
    if (r && r.gemmaHist && typeof r.gemmaHist === "object") {
      if (!histLoaded) gemmaHist = r.gemmaHist;
      else if (Array.isArray(r.gemmaHist.keywords) && r.gemmaHist.keywords.length
               && !(gemmaHist.keywords && gemmaHist.keywords.length))
        gemmaHist = Object.assign({}, gemmaHist, { keywords: r.gemmaHist.keywords });
    }
  } catch (e) { /* first run */ }
  histLoaded = true;
  return gemmaHist;
}

function mergeHostHist(remote) {
  if (!remote || typeof remote !== "object") return;
  histLoaded = true;
  const caught = Object.assign({}, gemmaHist.caught);
  for (const k of Object.keys(remote.caught || {})) {
    const v = remote.caught[k] || {};
    const cur = caught[k];
    const count = Number(v.count) || 0;
    let last = Number(v.last) || 0;
    if (last && last < 1e12) last *= 1000;
    if (!cur || count >= (Number(cur.count) || 0))
      caught[k] = { count, last, category: v.category || (cur && cur.category) || "" };
  }
  const topics = Object.assign({}, gemmaHist.topics);
  for (const k of Object.keys(remote.topics || {}))
    topics[k] = Math.max(Number(topics[k]) || 0, Number(remote.topics[k]) || 0);
  const queries = (gemmaHist.queries || []).slice();
  for (const q of remote.queries || []) {
    if (typeof q === "string" && q && queries.indexOf(q) < 0) queries.push(q);
  }
  /* Cold Turkey keywords only arrive with the helper hello. With no helper the
   * line stays empty. That matches 1.6.0 when the helper is present, and a
   * no-helper install has nothing local to read. */
  const keywords = Array.isArray(remote.keywords) && remote.keywords.length
    ? remote.keywords.filter(k => typeof k === "string").slice(0, 45)
    : (gemmaHist.keywords || []);
  gemmaHist = { caught, topics, queries: queries.slice(-60), keywords };
  try {
    const saved = browser.storage.local.set({ gemmaHist });
    if (saved && typeof saved.then === "function") saved.then(() => {}, () => {});
  } catch (e) { /* storage busy */ }
}

function rememberCatch(url, category) {
  const host = W.hostOf(url || "");
  if (!host) return;
  const caught = Object.assign({}, gemmaHist.caught);
  const prev = caught[host] || { count: 0, last: 0, category: "" };
  caught[host] = { count: (prev.count || 0) + 1, last: Date.now(), category: category || prev.category || "" };
  const topics = Object.assign({}, gemmaHist.topics);
  if (category) {
    const k = String(category).toLowerCase();
    topics[k] = (Number(topics[k]) || 0) + 1;
  }
  const queries = (gemmaHist.queries || []).slice();
  const q = S.searchQuery(url);
  if (q && queries.indexOf(q) < 0) queries.push(q);
  gemmaHist = { caught, topics, queries: queries.slice(-60), keywords: gemmaHist.keywords || [] };
  try {
    const saved = browser.storage.local.set({ gemmaHist });
    if (saved && typeof saved.then === "function") saved.then(() => {}, () => {});
  } catch (e) { /* storage busy */ }
}

/* The only Gemma call. A connected helper is not asked to classify. */
async function askOllamaDirect(args, timeoutMs) {
  const url = args.url || "";
  let title = args.title || "";
  if (S.titleIsAddress(url, title)) title = "";
  const data = await loadProfileData();
  const why = S.allowReason(data, url, extraAllow);
  if (why) return { decision: "leave", source: "allowlist", reason: why, path: "extension" };
  await loadGemmaHist();
  if (S.keywordHits(url, title, args.text, args.words, gemmaHist.keywords || []))
    return { decision: "close", source: "keyword", reason: "matches a blocked keyword", path: "extension" };
  if (S.shorthandHitsUrl(url, gemmaHist, await loadProfile()))
    return { decision: "close", source: "shorthand", reason: "shortened distraction query", path: "extension" };
  let sample = null;
  if (!args.tiebreak && args.text) sample = S.textSample(args.text);
  else if (args.words && args.words.length) sample = { words: args.words.slice(0, 40), head: String(args.head || "") };
  const pass = args.tiebreak ? 1 : (sample ? 2 : 1);
  const key = gemmaCacheKey(url, title);
  if (!args.skipCache && !args.tiebreak && gemmaCache.has(key)) {
    const hit = gemmaCache.get(key);
    const final = hit.decision !== "uncertain" || hit.pass === 2;
    if (final || !sample) return Object.assign({}, hit, { source: "cache", path: "extension" });
  }
  const learned = await loadProfile();
  await loadGemmaHist();
  const user = S.thoroughUser({
    url, title, patterns: args.patterns || [], data, learned,
    history: S.historySummary(gemmaHist),
    words: sample ? sample.words : null,
    head: sample ? sample.head : "",
    corrected: !args.tiebreak && args.text ? S.correctedQuery(args.text) : null
  });
  const body = {
    model: "gemma3:4b", stream: false,
    format: {
      type: "object",
      properties: {
        category: { type: "string", enum: S.THOROUGH_DISTRACT.concat(S.THOROUGH_SAFE) },
        confidence: { type: "number" }
      },
      required: ["category", "confidence"]
    },
    keep_alive: keepAliveSeconds(),
    options: { temperature: 0, num_predict: 48, num_ctx: 2048, seed: 7 },
    messages: [
      { role: "system", content: S.THOROUGH_SYSTEM },
      { role: "user", content: user }
    ]
  };
  gemmaPath = "extension";
  const timerMs = timeoutMs || 60000;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = setTimeout(() => { try { if (ctrl) ctrl.abort(); } catch (e) { /* done */ } }, timerMs);
    try {
      gemmaChats += 1;
      let res;
      try {
        res = await fetch(ollamaBase + "/api/chat", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body), signal: ctrl ? ctrl.signal : undefined
        });
      } finally {
        gemmaChats -= 1;
      }
      const status = typeof res.status === "number" ? res.status : (res.ok === false ? 0 : 200);
      if (status === 403) {
        clearTimeout(timer);
        noteGemma({ reachable: false, model: "", blocked: true });
        return { decision: "leave", source: "error", reason: "Gemma blocked (OLLAMA_ORIGINS)", path: "extension" };
      }
      if (status !== 200) {
        clearTimeout(timer);
        noteGemma({ reachable: false, model: "", blocked: false });
        return { decision: "leave", source: "error", reason: "ollama http " + status, path: "extension" };
      }
      const payload = await res.json();
      clearTimeout(timer);
      const content = payload && payload.message && payload.message.content;
      const verdict = S.parseModelVerdict(content);
      if (!verdict) continue;
      let out = S.thoroughFromVerdict(url, title, verdict, pass);
      if (S.needsConfirm(url, out)) out = await confirmSearch(url, out, timerMs);
      if (pass === 2 && out.decision !== "close" && out.category === "other or unsure" &&
          S.typoPrefixHitUrl(url, gemmaHist, learned)) {
        /* 1.9.1.9: "spla" after a caught "splatoon wiki"; only when the page text left it unsure. */
        out = Object.assign({}, out, { decision: "close", similar: true, typoPrefix: true });
      }
      out.model = "gemma3:4b";
      out.path = "extension";
      out.gemma = { reachable: true, model: "gemma3:4b" };
      if (!args.tiebreak) {
        gemmaCache.set(key, out);
        hostEvent("cacheVerdict", {
          url, title,
          entry: {
            decision: out.decision, similar: out.similar, confidence: out.confidence,
            category: out.category || "", pass: out.pass || pass
          }
        });
      }
      noteGemma({ reachable: true, model: "gemma3:4b", blocked: false });
      return out;
    } catch (e) {
      clearTimeout(timer);
      noteGemma({ reachable: false, model: "", blocked: false });
      return { decision: "leave", source: "error", reason: String(e && e.message || e), path: "extension" };
    }
  }
  return { decision: "uncertain", source: "model", needText: pass === 1, unparsed: true, path: "extension" };
}

/* 1.9.1.7: second look at a fan-category model close on a search page. Any failure keeps the close. */
async function confirmSearch(url, out, timerMs) {
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = setTimeout(() => { try { if (ctrl) ctrl.abort(); } catch (e) { /* done */ } }, timerMs || 60000);
  try {
    gemmaChats += 1;
    let res;
    try {
      res = await fetch(ollamaBase + "/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "gemma3:4b", stream: false,
          format: { type: "object", properties: { kind: { type: "string", enum: ["study", "fun"] } }, required: ["kind"] },
          keep_alive: keepAliveSeconds(),
          options: { temperature: 0, num_predict: 16, num_ctx: 2048, seed: 7 },
          messages: S.confirmMessages(url)
        }),
        signal: ctrl ? ctrl.signal : undefined
      });
    } finally {
      gemmaChats -= 1;
    }
    const status = typeof res.status === "number" ? res.status : (res.ok === false ? 0 : 200);
    if (status !== 200) return Object.assign({}, out, { confirm: "error" });
    const payload = await res.json();
    return S.applyConfirm(out, payload && payload.message && payload.message.content);
  } catch (e) {
    return Object.assign({}, out, { confirm: "error" });
  } finally {
    clearTimeout(timer);
  }
}

function askHost(args, timeoutMs) {
  return askOllamaDirect(args, timeoutMs);
}
function askTiebreak(args, timeoutMs) {
  const words = ((args && args.words) || []).filter(w => typeof w === "string").slice(0, 40);
  return askOllamaDirect(Object.assign({}, args, { text: "", words, head: "", tiebreak: true }), timeoutMs);
}

async function pageTextAllowed() {
  try { return await browser.permissions.contains({ origins: ["<all_urls>"] }); } catch (e) { return false; }
}

/* Second pass only: read visible text of the page. Sent to the local host, never stored. */
async function extractText(tabId) {
  if (!(await pageTextAllowed())) return null;
  const once = async () => {
    const r = await browser.tabs.executeScript(tabId, { file: "/extract.js", runAt: "document_idle" });
    const v = r && r[0];
    if (!v || typeof v.text !== "string") return "";
    return ((v.description || "") + " " + v.text).replace(/\s+/g, " ").trim().slice(0, 20000);
  };
  try {
    let text = await once();
    /* A background tab sometimes answers before its text is ready. One short
     * retry is enough for the page-text pass; the sample is still not stored. */
    if (text.length < 20) {
      await new Promise(res => setTimeout(res, 400));
      text = await once();
    }
    return text.length ? text : null;
  } catch (e) { return null; }
}

/* The bundled MiniLM comparison. A null embedding leaves the model's close alone.
 * A generic title, a site the user already marked, or one Lumi already closed
 * is not kept open. */
async function focusKeeps(url, title, patterns, pageWords, confidence, category, gold) {
  try {
    const learned = await loadProfile();
    const closed = (await loadCloses()).map(e => e && e.host).filter(Boolean);
    const blocked = (watchCache && W.isActive(watchCache, Date.now()) && watchCache.sessionBlocked) || [];
    return await S.focusKeepsOpen(
      S.hostOf(url) || "", title, learned, patterns, pageWords || null, cachedEmbed,
      { confidence: confidence, closedHosts: closed.concat(blocked), category: category, url: url, gold: !!gold }
    );
  } catch (e) {
    return false;
  }
}

const COVER_BUDGET_MS = 15000;
function coverBudgetMs() {
  const s = prefsCache && prefsCache.coverPauseSeconds;
  return (W.clampCoverSeconds(s == null ? W.COVER_DEFAULT_SECONDS : s) * 1000) || COVER_BUDGET_MS;
}
function coverWatchdogMs() {
  return coverBudgetMs() + 5000;
}
/* A tab already open at the start has no cover to dismiss, so the host
 * may take as long as a cold model load. A covered check still stops at the pause. */
const OPEN_TAB_WAIT_MS = 90000;
const COVER_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 128 128" aria-hidden="true"><circle cx="64" cy="64" r="60" fill="#6A8CAF"/><line x1="44" y1="36" x2="56" y2="56" stroke="#E5E9F0" stroke-width="21" stroke-linecap="round"/><line x1="78" y1="28" x2="89" y2="46" stroke="#E5E9F0" stroke-width="20" stroke-linecap="round"/></svg>';
function coverCode() {
  return "(function(){if(document.getElementById('lumi-checking-cover'))return;var el=document.createElement('div');el.id='lumi-checking-cover';el.setAttribute('role','status');el.style.cssText='position:fixed;inset:0;z-index:2147483646;background:#1E222A;color:#E5E9F0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;font:300 22px/1.4 -apple-system,system-ui,sans-serif;opacity:0;transition:opacity 280ms ease';el.innerHTML=" + JSON.stringify(COVER_SVG + "<p style=\"margin:0;color:#A3BE8C\">Checking...</p>") + ";(document.documentElement||document.body).appendChild(el);requestAnimationFrame(function(){el.style.opacity='1';});})();";
}
const coverNav = new Map();
const coverBack = new Map(); // tab id -> { url, pulled }, while a finished check may still land on the cover
const skipUntil = new Map();
const navGen = new Map();   // tab id -> how many times its http(s) URL changed
const navUrl = new Map();   // tab id -> last real page (cover navigations do not count)
const failedOpen = new Map(); // tab id -> URL we already returned to after a host error
/* 2.1.5: tabs showing a soft cover right now (injected or our cover page), and
 * tabs where Ctrl+Alt+S lifted the cover. The second one stops the check that is
 * still running from closing or covering that page again. */
const softCoverTabs = new Map();   // tab id -> { url, mode }
const coverLifted = new Map();     // tab id -> { url }

function coverLiftedFor(tabId, url) {
  const slot = coverLifted.get(tabId);
  if (!slot || typeof url !== "string" || !url) return false;
  if (isOwnPage(url)) return true;
  return !W.httpLeft(url, slot.url) && !W.httpLeft(slot.url, url);
}

/* A cover navigation is ours. The first real URL is generation 0.
 * A later different page bumps the generation so an in-flight verdict can be dropped. */
function noteNavigation(id, url) {
  if (!Number.isInteger(id) || typeof url !== "string" || !url) return;
  if (isOwnPage(url) || isForeignExtensionPage(url)) return;
  if (!/^https?:/i.test(url)) return;
  const prev = navUrl.get(id);
  if (!prev) { navUrl.set(id, url); return; }
  if (prev === url) return;
  navUrl.set(id, url);
  /* Same search query (encoding, param order, trailing slash, ia=images)
   * is not a leave. Bumping the generation would drop a close verdict. */
  if (!W.httpLeft(url, prev)) return;
  navGen.set(id, (navGen.get(id) || 0) + 1);
}

async function pageLeft(tabId, startUrl, startGen) {
  // A URL dry run has no tab. Only a real tab can have navigated away.
  if (!Number.isInteger(tabId)) return false;
  let live = "";
  try {
    const t = await browser.tabs.get(tabId);
    live = (t && t.url) || "";
  } catch (e) {
    return true;
  }
  if (!live || isOwnPage(live)) return false;
  /* navGen can bump on a same-query string change; only a real page leave counts. */
  return W.httpLeft(live, startUrl);
}
async function injectCover(tabId) {
  try {
    await browser.tabs.executeScript(tabId, { code: coverCode() });
    return true;
  } catch (e) { return false; }
}
async function showCover(tab) {
  if (!tab || !Number.isInteger(tab.id)) return "none";
  if (prefsCache.checkBeforeVisit === false) return "none";
  if (coverNav.has(tab.id)) return "page";
  if (await injectCover(tab.id)) {
    softCoverTabs.set(tab.id, { url: tab.url || "", mode: "inject" });
    return "inject";
  }
  const url = tab.url || "";
  if (!/^https?:/i.test(url)) return "none";
  coverNav.set(tab.id, url);
  try {
    await browser.tabs.update(tab.id, { url: MSG_PAGE + "?cover=1&tab=" + tab.id + "&back=" + encodeURIComponent(url) });
    softCoverTabs.set(tab.id, { url, mode: "page" });
    return "page";
  } catch (e) {
    coverNav.delete(tab.id);
    return "none";
  }
}
const coverWatch = new Map();
const coverWatchdog = new Map();

function stopCoverWatch(tabId) {
  const handle = coverWatch.get(tabId);
  if (handle) clearTimeout(handle);
  coverWatch.delete(tabId);
}

function clearCoverWatchdog(tabId) {
  const slot = coverWatchdog.get(tabId);
  if (slot && slot.handle) clearTimeout(slot.handle);
  coverWatchdog.delete(tabId);
}

function isCoverPage(url) {
  return !!(url && isOwnPage(url) && String(url).indexOf("cover=1") !== -1);
}

/* A cover that never hears a verdict goes back to the original page. */
async function fireCoverWatchdog(tabId) {
  const slot = coverWatchdog.get(tabId);
  coverWatchdog.delete(tabId);
  let live = "";
  try { live = ((await browser.tabs.get(tabId)) || {}).url || ""; } catch (e) { return; }
  if (!isCoverPage(live)) return;
  const back = coverNav.get(tabId) || (slot && slot.url) || "";
  if (!back || isOwnPage(back)) return;
  coverBack.set(tabId, { url: back, pulled: false });
  await pullCover(tabId);
  watchCover(tabId);
}

function armCoverWatchdog(tabId) {
  clearCoverWatchdog(tabId);
  const saved = coverNav.get(tabId) || "";
  const fire = () => { fireCoverWatchdog(tabId); };
  const handle = setTimeout(fire, coverWatchdogMs());
  coverWatchdog.set(tabId, { handle, fire, url: saved });
}

/* Pull the tab off our cover page. "back" means it is already on the saved URL.
 * "pulled" means we sent it there. "wait" means the cover has not committed yet. */
async function pullCover(tabId) {
  const slot = coverBack.get(tabId);
  if (!slot) return "done";
  let live = "";
  try { live = ((await browser.tabs.get(tabId)) || {}).url || ""; } catch (e) {
    coverBack.delete(tabId);
    stopCoverWatch(tabId);
    return "done";
  }
  if (live === slot.url) return slot.pulled ? "back" : "wait";
  if (!isOwnPage(live)) return "wait";
  slot.pulled = true;
  skipUntil.set(tabId, { url: slot.url, until: Date.now() + 5000 });
  try { await browser.tabs.update(tabId, { url: slot.url }); } catch (e) { /* gone */ }
  return "pulled";
}

/* The cover navigation can commit after the check, and the update event may
 * not carry a URL. Keep looking for a few seconds, then stop. */
function watchCover(tabId) {
  stopCoverWatch(tabId);
  let n = 0;
  let confirm = false;
  const poke = () => {
    if (!coverBack.has(tabId)) return;
    n += 1;
    pullCover(tabId).then((state) => {
      if (state === "done") return;
      if (state === "pulled") confirm = false;
      if (state === "back" || n >= 24) {
        if (state === "back" && !confirm && n < 24) {
          confirm = true;
          coverWatch.set(tabId, setTimeout(poke, 300));
          return;
        }
        coverBack.delete(tabId);
        coverWatch.delete(tabId);
        return;
      }
      coverWatch.set(tabId, setTimeout(poke, 200));
    });
  };
  coverWatch.set(tabId, setTimeout(poke, 40));
}

async function hideCover(tabId, keepOpen, fallbackUrl) {
  try {
    await browser.tabs.executeScript(tabId, { code: "(function(){var n=document.getElementById('lumi-checking-cover');if(!n)return;n.id='lumi-checking-cover-leaving';n.style.pointerEvents='none';n.style.opacity='0';setTimeout(function(){n.remove();},320);})();" });
  } catch (e) { /* the tab may already be our page */ }
  softCoverTabs.delete(tabId);
  const back = coverNav.get(tabId) || fallbackUrl || "";
  const drop = () => {
    coverNav.delete(tabId);
    clearCoverWatchdog(tabId);
    coverBack.delete(tabId);
    stopCoverWatch(tabId);
  };
  if (!(back && keepOpen && !isOwnPage(back))) { drop(); return; }
  let live = "";
  try { live = ((await browser.tabs.get(tabId)) || {}).url || ""; } catch (e) { live = ""; }
  if (live && W.httpLeft(live, back) && !isOwnPage(live)) { drop(); return; }
  coverBack.set(tabId, { url: back, pulled: false });
  await pullCover(tabId);
  watchCover(tabId);
}

/* A model close stays a close unless the page is a known reference host,
 * or the title or path is a technical reference that this category does not
 * override. Title-only closes go through here too. The host name is not a
 * reference word: github.io is not kept open for the word github. */
async function soften(r, url, title, patterns, words) {
  if (!r || r.decision !== "close" || r.focusMargin) return r;
  if (S.hasTechnicalReference(url, title, words, r.category))
    return Object.assign({}, r, { decision: "leave", needText: false, focusMargin: true, technical: true });
  if (await focusKeeps(url, title, patterns, words, r.confidence, r.category))
    return Object.assign({}, r, { decision: "leave", needText: false, focusMargin: true });
  return r;
}

/* Thorough failed open. Score the page with the bundled Balanced check.
 * The close page is the same one a normal close uses. */
async function balancedFallback(tab, patterns, exceptions, failed) {
  const local = await judgeLocal(tab, patterns, "balanced", exceptions);
  const reason = failed && (failed.reason || failed.fallbackReason);
  return S.asBalancedFallback(local, reason);
}

/* Thorough asks the native host, which runs the Ollama check from similar.py.
 * A confident close is compared here, against the profile's focus and
 * distraction examples. The helper does not embed. A failed check (deadline,
 * Ollama error, helper disconnected, model still loading) is scored here
 * with Balanced. Uncertain and a clear no are not failures. */
async function judgeStrict(tab, patterns, exceptions, prior, stamp, opts) {
  const startUrl = (stamp && stamp.url) || tab.url || "";
  const startGen = stamp && Number.isInteger(stamp.gen) ? stamp.gen : (navGen.get(tab.id) || 0);
  const title = S.effectiveTitle(startUrl, tab.title || "");
  if (exceptions == null) exceptions = await currentExceptions();
  if (await pageLeft(tab.id, startUrl, startGen))
    return { decision: "leave", stale: true, source: "stale" };
  const gold = !!(opts && opts.gold);
  const mode = opts && opts.cover === false ? "none" : await showCover(tab);
  if (mode === "page") armCoverWatchdog(tab.id);
  const started = Date.now();
  const waitMs = gold ? 60000 : (mode === "none" ? OPEN_TAB_WAIT_MS : coverBudgetMs());
  const budgetLeft = () => waitMs - (Date.now() - started);
  let r;
  let hostFailed = false;
  // A down host (source error) must not flip the tab back onto the cover.
  // A slow reply is a timeout: the next check may still use the model's answer.
  const noteHost = (result) => {
    if (result && result.source === "error") hostFailed = true;
    return S.thoroughFailed(result);
  };
  try {
    if (await pageLeft(tab.id, startUrl, startGen)) {
      r = { decision: "leave", stale: true, source: "stale" };
    } else {
      const wait = budgetLeft();
      await loadGemmaHist();
      const ask = { url: startUrl, title, patterns, exceptions, level: "thorough", keywords: gemmaHist.keywords || [] };
      if (opts && opts.direct) ask.directOllama = true;
      if (opts && opts.skipCache) ask.skipCache = true;
      if (!gold && prior && prior.brandTitle && prior.words && prior.words.length) ask.text = prior.words.join(" ");
      r = wait < 500
        ? { decision: "leave", source: "timeout", reason: mode === "none" ? "host wait" : "cover budget" }
        : await askHost(ask, wait);
      if (await pageLeft(tab.id, startUrl, startGen)) {
        noteHost(r);
        r = Object.assign({}, r || { decision: "leave" }, { moved: true });
      } else if (noteHost(r)) {
        r = prior ? S.asBalancedFallback(prior, r && (r.reason || r.fallbackReason)) : await balancedFallback(tab, patterns, exceptions, r);
      } else if (r && r.decision === "close") {
        if (gold) {
          if (await focusKeeps(startUrl, title, patterns, null, r.confidence, null, true))
            r = Object.assign({}, r, { decision: "leave", needText: false, focusMargin: true });
        } else r = await soften(r, startUrl, title, patterns, null);
      } else if (r && r.decision === "uncertain" && r.needText) {
        let text = null;
        const wait2 = budgetLeft();
        if (mode !== "page" && wait2 >= 500) text = await extractText(tab.id);
        if (await pageLeft(tab.id, startUrl, startGen)) {
          r = Object.assign({}, r, { moved: true });
        } else if (text) {
          const ask2 = { url: startUrl, title, patterns, exceptions, level: "thorough", text, keywords: gemmaHist.keywords || [] };
          if (opts && opts.direct) ask2.directOllama = true;
          if (opts && opts.skipCache) ask2.skipCache = true;
          r = await askHost(ask2, wait2);
          if (await pageLeft(tab.id, startUrl, startGen)) {
            noteHost(r);
            r = Object.assign({}, r || { decision: "leave" }, { moved: true });
          } else if (noteHost(r)) {
            r = prior ? S.asBalancedFallback(prior, r && (r.reason || r.fallbackReason)) : await balancedFallback(tab, patterns, exceptions, r);
          } else if (r && r.decision === "close") {
            const data = await loadProfileData();
            const words = S.tokenize(text, data).slice(0, 40);
            if (gold) {
              if (await focusKeeps(startUrl, title, patterns, words, r.confidence, null, true))
                r = Object.assign({}, r, { decision: "leave", needText: false, focusMargin: true });
            } else r = await soften(r, startUrl, title, patterns, words);
          }
        } else {
          r = Object.assign({}, r, { pageText: "unavailable" });
          if (!gold) {
            r = S.keepTitleClose(r);
            r = await soften(r, startUrl, title, patterns, null);
          }
        }
      }
    }
    if (r && r.decision === "uncertain" && !r.stale && !r.moved)
      r = Object.assign({}, r, { decision: "leave", stillUnsure: true });
    if (r && r.decision === "close" && opts && opts.strictness === "gentle") {
      const opinion = await opinionHostsFor();
      if (S.listedUrl(startUrl, opinion)) r.gentle = true;
    }
    if (r && r.decision === "close" && !r.focusMargin && !r.moved && !r.stale)
      await rememberOpinion(startUrl, r);
  } finally {
    if (hostFailed && startUrl) failedOpen.set(tab.id, startUrl);
    if (r && r.decision === "close" && coverLiftedFor(tab.id, startUrl))
      r = Object.assign({}, r, { decision: "leave", coverLifted: true });
    const keep = !(r && r.decision === "close" && !r.moved && !r.stale);
    if (r && !keep && mode === "page") {
      r = Object.assign({}, r, {
        originalUrl: coverNav.get(tab.id) || startUrl,
        originalTitle: title
      });
    }
    const holdInstead = !keep && softCoverModeOn(await loadPrefs());
    if (mode !== "none" && !holdInstead) {
      let restore = keep;
      if (restore && mode === "page") {
        let liveUrl = "";
        try { liveUrl = ((await browser.tabs.get(tab.id)) || {}).url || ""; } catch (e) { liveUrl = ""; }
        /* A different http page means the user already left. The original URL
         * still showing means the cover navigation has not committed yet. */
        if (liveUrl && W.httpLeft(liveUrl, startUrl) && !isOwnPage(liveUrl)) restore = false;
      }
      await hideCover(tab.id, restore, mode === "page" && restore ? startUrl : "");
    }
  }
  return r;
}

/* One Thorough host check at a time. The cover clock starts when this tab's
 * turn starts, so a page waiting behind another check is not failed open. */
let strictChain = Promise.resolve();
function queueStrict(fn) {
  const run = strictChain.then(fn, fn);
  strictChain = run.then(() => {}, () => {});
  return run;
}

/* Full check for one tab. Light and Balanced score here. Thorough uses the host. */
async function currentExceptions() {
  const st = watchCache;
  if (st && W.isActive(st, Date.now())) return st.exceptions || [];
  const settings = await loadSettings();
  return (settings && settings.exceptions) || [];
}
async function judge(tab, patterns, exceptions, stamp, opts) {
  const level = (await loadPrefs()).level;
  const ex = exceptions || await currentExceptions();
  const mark = stamp || { url: tab.url || "", gen: navGen.get(tab.id) || 0 };
  if (level === "thorough") {
    const strictness = (await loadPrefs()).blockingStrictness;
    if (await pageLeft(tab.id, mark.url, mark.gen))
      return { decision: "leave", stale: true, source: "stale" };
    const data = await loadProfileData();
    const why = S.allowReason(data, tab.url || "", extraAllow);
    if (why) return { decision: "leave", source: "allowlist", reason: why };
    if (S.focusAid(S.candidateText(tab.url || "", tab.title || "")))
      return { decision: "leave", source: "allowlist", reason: "focus aid" };
    /* CT keywords (and typo/truncation of them) close before Gemma is asked. */
    await loadGemmaHist();
    const kwTitle = S.effectiveTitle(tab.url || "", tab.title || "");
    if (S.keywordHits(tab.url || "", kwTitle, null, null, gemmaHist.keywords || []))
      return { decision: "close", source: "keyword", reason: "matches a blocked keyword" };
    if (S.shorthandHitsUrl(tab.url || "", gemmaHist, await loadProfile()))
      return { decision: "close", source: "shorthand", reason: "shortened distraction query" };
    /* Default is Close tab: ask Gemma the way 1.6.0 did. Gentle interrupt is opt-in. */
    if (strictness !== "gentle")
      return queueStrict(() => judgeStrict(tab, patterns, ex, null, mark, Object.assign({}, opts, { gold: true, direct: !port })));
    const local = await judgeLocal(tab, patterns, "balanced", ex, { keepUnsure: true, strictness: "gentle" });
    if (await pageLeft(tab.id, mark.url, mark.gen))
      return { decision: "leave", stale: true, source: "stale" };
    const onOpinion = S.listedUrl(tab.url || "", await opinionHostsFor());
    if (!onOpinion && S.balancedSettles(local)) return local;
    return queueStrict(() => judgeStrict(tab, patterns, ex, local, mark, Object.assign({}, opts, { strictness: "gentle" })));
  }
  return judgeLocal(tab, patterns, level, ex, { strictness: (await loadPrefs()).blockingStrictness });
}
async function opinionHostsFor() {
  const prefs = await loadPrefs();
  if (prefs.lumiOpinionOn === false) return [];
  const settings = await loadSettings();
  return (settings && settings.lumiOpinion) || [];
}
async function rememberOpinion(url, result) {
  if (!result || result.decision !== "close" || result.focusMargin) return;
  if (!(Number(result.confidence) >= 0.9)) return;
  if (result.source === "balanced-fallback" || result.source === "lumi-opinion") return;
  const prefs = await loadPrefs();
  if (prefs.lumiOpinionOn === false) return;
  const data = await loadProfileData();
  if (S.allowReason(data, url, extraAllow)) return;
  const settings = await loadSettings();
  if (!settings) return;
  if (S.listedUrl(url, settings.sites || [])) return;
  // One entry per site. Mixed-use sites keep a page-level entry, never an id.
  const key = W.opinionKey(url);
  if (!key) return;
  const list = settings.lumiOpinion || [];
  const counts = Object.assign({}, settings.opinionCounts || {});
  if (list.indexOf(key) !== -1) {
    counts[key] = (Number(counts[key]) || 1) + 1;
    await saveSettings(Object.assign({}, settings, { opinionCounts: counts }));
    return;
  }
  if (S.listedUrl(url, list)) return;
  counts[key] = 1;
  await saveSettings(Object.assign({}, settings, { lumiOpinion: list.concat([key]), opinionCounts: counts }));
}
/* One time: merge the per-page entries older versions stored into one entry per site, keeping counts. */
async function migrateOpinionList(force) {
  const done = (await browser.storage.local.get("opinionMigrated")).opinionMigrated;
  if (done && !force) return;
  const settings = await loadSettings();
  if (settings && Array.isArray(settings.lumiOpinion) && settings.lumiOpinion.length) {
    const r = W.migrateOpinion(settings.lumiOpinion, settings.opinionCounts || {});
    const keep = Object.assign({}, settings, { lumiOpinion: r.list, opinionCounts: r.counts });
    if (r.changed || !settings.opinionCounts) await saveSettings(keep);
  }
  await browser.storage.local.set({ opinionMigrated: 1 });
}
async function judgeLocal(tab, patterns, level, exceptions, opts) {
  const data = await loadProfileData();
  const url = tab.url || "", title = S.effectiveTitle(tab.url || "", tab.title || "");
  const learned = await loadProfile();
  await loadGemmaHist();
  const keywords = gemmaHist.keywords || [];
  if (exceptions == null) exceptions = await currentExceptions();
  if (W.exceptionCovers(url, exceptions))
    return { decision: "leave", source: "exception", reason: "on the exception list" };
  let words = null;
  let vector = null;
  let protoVectors = null;
  const blocked = S.allowReason(data, url) || (S.listedUrl(url, patterns) ? "exact" : null) || (S.isInterstitial(url, title) ? "interstitial" : null);
  async function score() {
    if (!blocked && level !== "light" && !embedFailed) {
      vector = await embedText(S.candidateText(url, title, words));
      if (vector && !protoVectors) protoVectors = await embedSpec(S.exemplarSpec(data, patterns, learned));
    }
    return S.judge({
      data, url, title, words, patterns, level, learned, keywords,
      embedReady: !!vector, vector, protoVectors,
      opinionHosts: await opinionHostsFor(),
      strictness: opts && opts.strictness
    });
  }
  let r = await score();
  if (r && r.needText) {
    const text = await extractText(tab.id);
    if (text) {
      words = S.tokenize(text, data).slice(0, 40);
      r = await score();
    } else r = Object.assign({}, r, { pageText: "unavailable" });
  }
  if (r && r.tiebreak) {
    const tb = await askTiebreak({ url, title, words: words || [], patterns });
    if (tb && tb.source !== "error" && tb.decision) {
      r = Object.assign({}, r, { decision: tb.decision, source: "ollama", category: tb.category, confidence: tb.confidence });
    } else r = Object.assign({}, r, { fallback: "balanced" });
  }
  if (r && r.decision === "uncertain" && !(opts && opts.keepUnsure))
    r = Object.assign({}, r, { decision: "leave", stillUnsure: true });
  if (r) {
    const gentle = opts && opts.strictness === "gentle" && r.opinion && r.decision === "close" && !r.fandomClose;
    if (gentle) r.gentle = true;
    else delete r.gentle;
  }
  if (words) r.words = words;
  return r;
}

const semBusy = new Set();
const semRetry = new Map();   // tab id -> { url, title, opts } skipped because a check was in flight
/* Shared judging queues (judge-queue.js). verdictMemo holds one verdict per
 * scope for this Firefox session; web apps such as Maps have one scope, so a
 * pan or a title change reuses it. preSessionQueue checks one tab that was
 * already open when the session started, when it comes to the front. */
const verdictMemo = JudgeQueue.create();
const APP_LEAVE_MS = 30 * 60 * 1000;
const preSessionQueue = JudgeQueue.create({ retryMs: 90000 });
const preSession = new Map();  // tab id -> URL it showed when the session started
async function maybeSimilar(tab, opts) {
  try {
    const st = watchCache;
    if (!tab || !Number.isInteger(tab.id) || !W.isActive(st, Date.now())) return;
    if (isPrivateTab(tab)) return;   // no judging (and no host log) in private windows
    const skip = skipUntil.get(tab.id);
    if (skip && Date.now() < skip.until && ((tab.url || "") === skip.url || isCoverPage(tab.url || ""))) return;
    if (skip && Date.now() >= skip.until) skipUntil.delete(tab.id);
    const url = tab.url || "";
    if (isOwnPage(url) || isForeignExtensionPage(url)) return;
    noteNavigation(tab.id, url);
    if (failedOpen.has(tab.id)) {
      if (failedOpen.get(tab.id) === url) return;
      failedOpen.delete(tab.id);
    }
    if (coverLifted.has(tab.id)) {
      if (coverLiftedFor(tab.id, url)) return;
      coverLifted.delete(tab.id);
    }
    if (S.isInterstitial(url, tab.title)) {
      if (W.urlMatches(url, st.patterns, st.exceptions)) await closeForWatch(tab);
      return;
    }
    const hosts = await opinionHostsFor();
    const similar = W.semanticCandidate(url, st);
    const opinion = hosts.length && S.listedUrl(url, hosts) && !W.isAuthHost(W.hostOf(url))
      && !W.exceptionCovers(url, st.exceptions) && !W.listedUrl(url, st.patterns);
    if (!similar && !opinion) return;
    if (tab.status !== "complete") return;                 // wait for the title
    const data = await loadProfileData();
    const scope = W.verdictScope(url, (data && data.allowSuffixes) || []);
    const host = W.hostOf(url), key = tab.id + "|" + scope;
    if (semBusy.has(key)) {
      semRetry.set(tab.id, { url, title: tab.title || "", opts: opts });
      return;
    }
    semBusy.add(key);
    const stamp = { url, gen: navGen.get(tab.id) || 0 };
    let follow = null;
    try {
      /* A web app (Maps, Calendar, one Doc) that was left open stays left open
       * for APP_LEAVE_MS even when the model was unsure, so panning, zooming or
       * a title change does not bring the cover back. A close is never kept
       * this way, and a new Maps search has its own scope. */
      const app = W.appScopeKey(url);
      let v = verdictMemo.recall(scope) || (app ? verdictMemo.recall("app|" + scope, APP_LEAVE_MS) : null);
      let asked = false;
      if (!v || opinion) {
        v = await judge(tab, st.patterns, undefined, stamp, opts);
        asked = true;
        // A fallback is not a Thorough verdict. The next check asks the model again.
        // An opinion lean is per page, so a study page on that site can still stay.
        const cacheable = v && !v.stale && !v.moved && !v.gentle && v.source !== "lumi-opinion" && v.source !== "interstitial"
          && v.source !== "error" && v.source !== "timeout" && v.source !== "stale"
          && v.source !== "balanced-fallback" && !v.stillUnsure;
        let liveNow = null;
        try { liveNow = await browser.tabs.get(tab.id); } catch (e) { liveNow = null; }
        const onCover = !!(liveNow && isCoverPage(liveNow.url || ""));
        const titled = !liveNow || onCover || (liveNow.title || "") === (tab.title || "");
        if (cacheable && !opinion && titled) verdictMemo.remember(scope, v);
        else if (app && v && v.decision !== "close" && !v.stale && !v.moved && v.source !== "error"
                 && v.source !== "timeout" && v.source !== "stale") verdictMemo.remember("app|" + scope, v);
      }
      let live = null;
      try { live = await browser.tabs.get(tab.id); } catch (e) { live = null; }
      const liveUrl = (live && live.url) || "";
      /* A cached close must not inherit moved/stale from an earlier attempt.
       * Those flags only apply to the in-flight stamp that produced this v.
       * A navGen bump is not a leave unless the live URL is a different page
       * (same-query encoding / param-order / ia=images changes stay). */
      const left = (!!liveUrl && !isOwnPage(liveUrl) && W.httpLeft(liveUrl, url))
        || !!(v && (v.stale || v.moved) && W.httpLeft(liveUrl, url));
      if (left) {
        if (live && liveUrl && !isOwnPage(liveUrl) && liveUrl !== url) follow = live;
      } else if (v && v.decision === "close" && coverLiftedFor(tab.id, url)) {
        /* Ctrl+Alt+S lifted the cover while this check ran: keep the page. */
      } else if (v && v.decision === "close") {
        const strictness = (await loadPrefs()).blockingStrictness;
        const gentle = strictness === "gentle" && !!(v.gentle || v.source === "lumi-opinion");
        await closeTabsForWatch([{
          tab, reason: gentle ? "opinion" : "similar", host, gentle,
          confidence: v.confidence, category: v.category, words: v.words,
          pass: v.pass, originalUrl: v.originalUrl, originalTitle: v.originalTitle
        }]);
      } else if (v) {
        /* Logging only. It runs after the verdict, so it can never undo a cover or a close. */
        try {
          if (isSearchDecisionUrl(url) || (asked && !v.stale && !v.moved))
            logSearchVerdict(url, tab.title || "", v, "left open");   // a site check that asked, so web-app checks can be counted
        } catch (e) { /* ignore */ }
      }
    } finally { semBusy.delete(key); }
    const again = semRetry.get(tab.id);
    if (again) {
      semRetry.delete(tab.id);
      let next = null;
      try { next = await browser.tabs.get(tab.id); } catch (e) { next = null; }
      if (next && ((next.url || "") !== url || (next.title || "") !== (tab.title || "")))
        await maybeSimilar(next, again.opts || opts);
    }
    if (follow) await maybeSimilar(follow, opts);
  } catch (e) {
    try { console.error("maybeSimilar: " + (e && e.stack || e && e.message || e)); } catch (err) { /* ignore */ }
  }
}

async function sweep() {
  const st = watchCache;
  if (!W.isActive(st, Date.now())) return;
  const tabs = await browser.tabs.query({});
  noteStartTabs(tabs);
  await closeTabsForWatch(tabs.filter(t => shouldClose(t, st)).map(t => ({ tab: t, reason: "exact" })));
  const opinionOn = (await opinionHostsFor()).length > 0;
  if (st.similar || opinionOn) {
    /* No sweep of every open tab. Tabs already open are checked one at a
     * time when they come to the front (soft cover, that tab only). The tab
     * in front now is checked right away. */
    notePreSessionTabs(tabs);
    const front = await activeTab();
    if (front && Number.isInteger(front.id)) checkPreSessionTab(front.id);
  }
}

/* 2.1.9 "Cache previously open distractions": the tabs open when this session
 * started (tab id -> URL). Kept apart from preSession, which forgets a tab once
 * it has been checked. */
const startTabs = new Map();
let startTabsFor = null;
function noteStartTabs(tabs) {
  const started = watchCache && watchCache.startedAt;
  if (startTabsFor === started) return;
  startTabsFor = started;
  startTabs.clear();
  for (const t of tabs || []) {
    if (!t || !Number.isInteger(t.id) || isPrivateTab(t)) continue;
    const url = t.url || "";
    if (!/^https?:/i.test(url) || isOwnPage(url) || isForeignExtensionPage(url)) continue;
    startTabs.set(t.id, url);
  }
}
function startTabCacheRow(tab, pageUrl, pageTitle) {
  if (!DC) return null;
  const ok = DC.shouldSave({
    on: prefsCache && prefsCache.cacheDistractions === true, private: isPrivateTab(tab), closed: true,
    url: pageUrl, startUrl: startTabs.get(tab.id) || "",
    samePage: (a, b) => !W.httpLeft(a, b)
  });
  if (!ok) return null;
  return { url: pageUrl, title: pageTitle, at: Date.now(), cookieStoreId: tab.cookieStoreId,
           groupId: tab.groupId, windowId: tab.windowId, index: tab.index };
}
let cacheChain = Promise.resolve();
function saveDistraction(row) {
  cacheChain = cacheChain.then(async () => {
    const cur = (await browser.storage.local.get("distractionCache")).distractionCache || [];
    if (DC) await browser.storage.local.set({ distractionCache: DC.addEntry(cur, row) });
  }).catch(() => {});
  return cacheChain;
}
async function distractionCacheList() {
  try { return ((await browser.storage.local.get("distractionCache")).distractionCache || []).filter(e => e && e.url); }
  catch (e) { return []; }
}
async function distractionCacheStatus() {
  const prefs = await loadPrefs();
  return { on: prefs.cacheDistractions === true, count: (await distractionCacheList()).length, active: W.isActive(watchCache, Date.now()) };
}
/* Restore every saved tab: same container and same tab group where Firefox
 * still has them, otherwise a plain tab (and a new group for tabs that were
 * grouped together). Not during a session, which would close them again. */
async function restoreDistractions() {
  if (W.isActive(await expireIfDue(), Date.now()))
    return { ok: false, restored: 0, hint: "Your session is still running. Restore them when it ends." };
  let restored = 0;
  await (cacheChain = cacheChain.then(async () => {
    if (!DC) return;
    const plan = DC.planRestore((await browser.storage.local.get("distractionCache")).distractionCache || []);
    const byGroup = new Map();
    const keep = [];
    for (const r of plan.rows) {
      const info = { url: r.url, active: false };
      if (Number.isInteger(r.windowId)) {
        try { await browser.windows.get(r.windowId); info.windowId = r.windowId; } catch (e) { /* window gone */ }
      }
      let tab = null;
      if (r.cookieStoreId) {
        try { tab = await browser.tabs.create(Object.assign({}, info, { cookieStoreId: r.cookieStoreId })); } catch (e) { tab = null; }
      }
      if (!tab) {
        try { tab = await browser.tabs.create(info); } catch (e) { tab = null; }
      }
      if (!tab) { keep.push(r); continue; }
      restored += 1;
      if (Number.isInteger(r.groupId)) {
        if (!byGroup.has(r.groupId)) byGroup.set(r.groupId, []);
        byGroup.get(r.groupId).push(tab.id);
      }
    }
    if (browser.tabs && typeof browser.tabs.group === "function") {
      for (const [gid, ids] of byGroup) {
        let live = false;
        try { live = (await browser.tabs.query({})).some(t => t && t.groupId === gid && ids.indexOf(t.id) === -1); } catch (e) { live = false; }
        try {
          if (live) await browser.tabs.group({ groupId: gid, tabIds: ids });
          else await browser.tabs.group({ tabIds: ids });
        } catch (e) { /* groups not available: plain tabs */ }
      }
    }
    await browser.storage.local.set({ distractionCache: keep });
  }).catch(() => {}));
  return { ok: true, restored };
}
const VACATION_CACHE_PAGE = browser.runtime.getURL("vacation-cache.html");
async function offerCachedOnVacation() {
  try {
    const prefs = await loadPrefs();
    if (prefs.cacheDistractions !== true) return;
    if (!(await distractionCacheList()).length) return;
    await browser.tabs.create({ url: VACATION_CACHE_PAGE, active: true });
  } catch (e) { /* no window */ }
}

let preSessionFor = null;   // startedAt of the session the list belongs to
function notePreSessionTabs(tabs) {
  /* Only the tabs open when this session started (or when Firefox resumed it).
   * An extension or a grown list does not make later tabs "old". */
  const started = watchCache && watchCache.startedAt;
  if (preSessionFor === started) return;
  preSessionFor = started;
  preSession.clear();
  for (const t of tabs || []) {
    if (!t || !Number.isInteger(t.id) || closing.has(t.id)) continue;
    const url = t.url || "";
    if (!/^https?:/i.test(url) || isOwnPage(url) || isForeignExtensionPage(url)) continue;
    if (!preSession.has(t.id)) preSession.set(t.id, url);
  }
}

function checkPreSessionTab(tabId) {
  if (!preSession.has(tabId)) return null;
  if (!W.isActive(watchCache, Date.now())) { preSession.clear(); return null; }
  const was = preSession.get(tabId);
  preSession.delete(tabId);
  const req = preSessionQueue.request(tabId, was, async () => {
    let tab = null;
    try { tab = await browser.tabs.get(tabId); } catch (e) { return null; }
    if (!tab || (tab.url || "") !== was) return null;     // it moved on; onUpdated judges the new page
    await maybeSimilar(tab, {});
    return true;
  });
  return track(req.promise);
}

function sendWatchState() {
  const st = watchCache;
  const active = W.isActive(st, Date.now());
  hostEvent("watchState", { active, similar: !!(st && st.similar), endsAt: active ? st.endsAt : null, level: prefsCache.level });
  let status = { active };
  try {
    status = Object.assign(W.status(st, Date.now()), { level: prefsCache.level || "balanced", gemma,
      vacationRow: W.vacationRowVisible(prefsCache, active, onVacation()) });
  } catch (e) { /* status still reports whether a watch is active */ }
  try {
    const sent = browser.runtime.sendMessage({ cmd: "watch-status", status });
    if (sent && typeof sent.then === "function") sent.then(() => {}, () => {});
  } catch (e) { /* popup is closed */ }
}

async function expireIfDue() {
  return locked(async () => {
    const now = Date.now();
    let st = await loadWatch();
    const due = W.applyDue(await loadSettings(), st, now);
    if (due.applied.length) {
      await saveSettings(due.settings);
      let prefs = await loadPrefs();
      for (const p of due.applied) if (p.action === "level") prefs = Object.assign({}, prefs, { level: p.arg });
      await savePrefs(prefs);
      syncCheckTimer(prefs);
      st = due.watch;
    }
    const wasRunning = !!(st && st.active);
    const endsAt = st && st.endsAt;
    const early = !!(st && st.stoppedEarly);
    const next = W.planExpire(st, now);
    if (next !== st || due.applied.length) { await saveWatch(next); sendWatchState(); }
    await scheduleAlarm(next);
    // Only when a window actually ends. A resting status check must not
    // unload the embedding that Balanced just started.
    if (wasRunning && !(next && next.active)) { verdictMemo.clearMemo(); stopEmbed(); preSession.clear(); startTabs.clear(); startTabsFor = null; try { await releaseHeldCovers(); } catch (e) { /* ignore */ } sessionEnded(now, endsAt, early); lumiEmit("session-ended", { now: now, endsAt: endsAt, stoppedEarly: early }); }
    return next;
  });
}

/* A session just ended: popups drop the session look (the Take Vacation row
 * comes back only if it should), and "Interrupt when timer is done" opens the
 * Timer Done! tab, only when the timer ran out on its own (not after a
 * stop, which marks the watch stoppedEarly). A session that ended long ago (Firefox was closed) does
 * not interrupt on the next start. */
const TIMER_DONE_STALE_MS = 10 * 60 * 1000;
async function sessionEnded(now, endsAt, stoppedEarly) {
  sendWatchState();
  try {
    const prefs = await loadPrefs();
    if (prefs.timerDoneInterrupt !== true) return;
    if (stoppedEarly) return;                 // only when the timer runs out on its own
    if (Number(endsAt) > 0 && now - Number(endsAt) > TIMER_DONE_STALE_MS) return;
    await browser.tabs.create({ url: browser.runtime.getURL("timer-done.html"), active: true });
  } catch (e) { /* no window */ }
}

async function cmdWatch(a) {
  const action = a.action || "status";
  if (action === "status") {
    await settleExact();
    const st = await expireIfDue();
    return Object.assign(W.status(st, Date.now()), await extraStatus());
  }
  if (action === "start") {
    const redirected = await asVacationTime(W.requestedDurationMs(a));
    if (redirected) return redirected;
    const res = await locked(async () => {
      const now = Date.now();
      const st = W.planExpire(await loadWatch(), now);
      if (a.durationMs == null && (!Number.isInteger(a.minutes) || a.minutes < W.MIN_MINUTES || a.minutes > W.MAX_MINUTES))
        throw new Error("minutes must be a whole number from 1 to 720");
      // Sites/exceptions/similar are remembered across windows; shrinking waits or needs Lumi.
      const m = W.mergeSettings(await loadSettings(), a.patterns, a.exceptions, a.similar);
      await saveSettings(m.settings);
      const plan = W.planStart(st, now, a.minutes, m.settings.sites,
                               { similar: m.settings.similar, exceptions: m.settings.exceptions, durationMs: a.durationMs,
                                 blankStart: !!m.settings.blankStart, add: !!a.add });
      if (plan.started) verdictMemo.clearMemo();
      await saveWatch(plan.state);
      await scheduleAlarm(plan.state);
      plan.needsApproval = [];
      for (const n of m.needsApproval) plan.needsApproval.push(await newRequest(n.action, n.arg));
      return plan;
    });
    sendWatchState();
    if ((await loadPrefs()).level !== "light") ensureWorker();
    const after = (async () => { await sweep(); await settleExact(); })();
    if (a.deferSweep) track(after); else await after;
    const out = { started: res.started, extended: res.extended, addedPatterns: res.addedPatterns, atCap: !!res.atCap };
    if (res.droppedExceptions && res.droppedExceptions.length)
      out.hint = "Left out an exception that wasn't a site.";
    if (res.similarTurnedOn) out.similarTurnedOn = true;
    if (res.needsApproval.length) out.needsLumiApproval = res.needsApproval;
    return Object.assign(out, W.status(watchCache, Date.now()), await extraStatus());
  }
  if (action === "stop") {
    const st = await expireIfDue();
    if (!W.isActive(st, Date.now())) return Object.assign({ shortened: false, reason: "no active watch" }, W.status(st, Date.now()));
    if ((await loadPrefs()).approvalMode === "lumi") {
      const req = await newRequest("stop", "");
      return Object.assign({ shortened: false, reason: "stopping early needs Lumi's approval",
                             needsLumiApproval: [req] }, W.status(watchCache, Date.now()));
    }
    const r = await locked(async () => {
      const cur = await loadWatch();
      const plan = W.schedulePending(cur, Date.now(), "stop", "");
      if (plan.state && plan.state !== cur) { await saveWatch(plan.state); await scheduleAlarm(plan.state); }
      return plan;
    });
    return Object.assign({ shortened: false, scheduled: !!r.scheduled, reason: r.reason || "waiting",
                           dueAt: r.dueAt || null }, W.status(watchCache, Date.now()), await extraStatus());
  }
  throw new Error("watch action must be start, status, or stop");
}

/* ---------- settings + Lumi approvals ---------- */
async function loadSettings() {
  const s = (await browser.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY] || null;
  if (!s || !Array.isArray(s.exceptions)) return s;
  const nextEx = W.dropWholeSearchExceptions(cleanedExceptions(s.exceptions));
  if (nextEx === s.exceptions) return s;
  const next = Object.assign({}, s, { exceptions: nextEx });
  await saveSettings(next);
  return next;
}
async function saveSettings(s) { await browser.storage.local.set({ [SETTINGS_KEY]: s }); }

function b64bytes(s) {
  const bin = atob(String(s).replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, ""));
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

async function verifyLumi(payload, sigB64) {
  try {
    const sig = b64bytes(sigB64);
    if (sig.length !== 64) return false;
    const key = await crypto.subtle.importKey("raw", b64bytes(LUMI_PUBKEY_B64), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, sig, new TextEncoder().encode(payload));
  } catch (e) { return false; }
}

async function newRequest(action, arg) {
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
  const expiresAt = Date.now() + W.APPROVAL_TTL_MS;
  const payload = W.makePayload(action, arg, nonce, expiresAt);
  const all = (await browser.storage.local.get(APPROVALS_KEY))[APPROVALS_KEY] || {};
  for (const [k, v] of Object.entries(all)) if (v.expiresAt < Date.now()) delete all[k];
  const keys = Object.keys(all);
  if (keys.length >= 20) delete all[keys[0]];
  all[nonce] = { payload, expiresAt };
  await browser.storage.local.set({ [APPROVALS_KEY]: all });
  return { action, arg: W.parsePayload(payload).arg, payload,
           next: "Lumi signs the payload; then: firefox-ctl approve '<payload>' <signature>" };
}

async function cmdApproval(a) {
  if (a.action === "request") {
    if (!W.PROTECTED.includes(a.what)) throw new Error("request must be one of: " + W.PROTECTED.join(", "));
    if ((await loadPrefs()).approvalMode === "lumi") return { request: await newRequest(a.what, a.arg || "") };
    const now = Date.now();
    return locked(async () => {
      const cur = await loadWatch();
      const settings = await loadSettings();
      if (!W.isActive(cur, now)) {
        if (a.what === "stop" || a.what === "similar-off") return { scheduled: false, reason: "no active watch" };
        const out = W.applyApproved(settings || { sites: [], exceptions: [], similar: true }, cur,
                                     { action: a.what, arg: a.arg || "" }, now);
        await saveSettings(out.settings);
        if (out.watch) await saveWatch(out.watch);
        return Object.assign({ immediate: true }, out.result || {});
      }
      const plan = W.schedulePending(cur, now, a.what, a.arg || "");
      if (plan.state && plan.state !== cur) { await saveWatch(plan.state); await scheduleAlarm(plan.state); }
      return { scheduled: !!plan.scheduled, dueAt: plan.dueAt || null, reason: plan.reason || "waiting", action: a.what };
    });
  }
  if (a.action !== "apply") throw new Error("approval action must be request or apply");
  return locked(async () => {
    const req = W.parsePayload(a.payload);
    if (!req) throw new Error("not a valid approval payload");
    const all = (await browser.storage.local.get(APPROVALS_KEY))[APPROVALS_KEY] || {};
    const pending = all[req.nonce];
    if (!pending || pending.payload !== a.payload) throw new Error("unknown or already used request");
    if (Date.now() > pending.expiresAt) throw new Error("request expired; make a new one");
    if (!(await verifyLumi(a.payload, a.signature))) throw new Error("signature is not Lumi's");
    delete all[req.nonce];                                  // single use
    await browser.storage.local.set({ [APPROVALS_KEY]: all });
    const now = Date.now();
    const out = W.applyApproved(await loadSettings(), W.planExpire(await loadWatch(), now), req, now);
    await saveSettings(out.settings);
    if (out.watch) { await saveWatch(out.watch); await scheduleAlarm(out.watch); }
    sendWatchState();
    return Object.assign({ approved: req.action }, out.result, W.status(watchCache, now));
  });
}

/* Wait for exact-match closes already queued, so counts are final when reported.
 * (Background similar checks are not awaited; their closes show up in later status calls.) */
async function settleExact() { await locked(async () => {}); }

async function extraStatus() {
  let toolbar = null;
  try { toolbar = await browser.browserAction.getTitle({}); } catch (e) { /* ignore */ }
  const set = await loadSettings();
  const prefs = await loadPrefs();
  const profile = await loadProfile();
  const phase = W.toolbarPhase(watchCache, Date.now());
  return { pageTextPermission: await pageTextAllowed(), similarChecksRunning: semBusy.size, toolbar,
           level: prefs.level, defaultMinutes: prefs.defaultMinutes, approvalMode: prefs.approvalMode,
           phase, embed: prefs.level === "light" ? "off" : (embedFailed ? "tfidf" : (embedReady ? "embedding" : "starting")),
           embedError, embedStage,
           profile: { distract: (profile.distract && profile.distract.count) || 0, safe: (profile.safe && profile.safe.count) || 0 },
           profileSyncError: profileSyncError || "",
           remembered: set ? { sites: set.sites.length, exceptions: set.exceptions, similar: set.similar } : null,
           gemma };
}

async function cmdClassify(a) {
  // Dry run: verdict only, never closes. Same list and exceptions a watch would use.
  const tab = await browser.tabs.get(a.id).catch(() => null);
  if (!tab) throw new Error("no tab with id " + a.id);
  const st = watchCache;
  const settings = await loadSettings();
  const active = W.isActive(st, Date.now());
  const patterns = active ? st.patterns : (a.patterns || (settings && settings.sites) || []);
  const exceptions = active ? (st.exceptions || []) : ((settings && settings.exceptions) || []);
  const url = tab.url || "";
  if (isOwnPage(url) || isForeignExtensionPage(url)) return { id: tab.id, decision: "leave", source: "extension page" };
  if (W.exceptionCovers(url, exceptions))
    return { id: tab.id, url, decision: "leave", source: "exception", dryRun: true };
  if (W.urlMatches(url, patterns, exceptions))
    return { id: tab.id, url, decision: "close", source: "exact", dryRun: true };
  const v = await judge(tab, patterns, exceptions);
  return Object.assign({ id: tab.id, title: tab.title || "", dryRun: true }, v);
}


browser.alarms.onAlarm.addListener(al => {
  if (al.name === WATCH_ALARM) expireIfDue();
  if (al.name === VACATION_ALARM) settleVacation().catch(() => {});
  if (al.name === CHECK_ALARM) {
    expireIfDue().catch(() => {});
    loadPrefs().then(prefs => { syncCheckTimer(prefs); return tickCheckIn(); }).catch(() => {});
  }
});
browser.tabs.onCreated.addListener(tab => { closeForWatch(tab); });
if (browser.tabs.onActivated && typeof browser.tabs.onActivated.addListener === "function")
  browser.tabs.onActivated.addListener(info => {
    if (info && Number.isInteger(info.tabId) && preSession.has(info.tabId)) checkPreSessionTab(info.tabId);
    if (info && Number.isInteger(info.tabId) && vacationCache) scheduleVacationLabel(info.tabId);
  });
browser.tabs.onUpdated.addListener((id, info, tab) => {
  const seen = (info && info.url) || (tab && tab.url) || "";
  if (coverBack.has(id) && isOwnPage(seen)) {
    pullCover(id);
    return;
  }
  if (info.url) noteNavigation(id, info.url);
  if (info.url && preSession.has(id) && preSession.get(id) !== info.url) preSession.delete(id);
  if (info.url) {
    closeForWatch(tab);
  }
  if (info.status === "complete" || typeof info.title === "string") maybeSimilar(tab);
  if ((info.status === "complete" || info.url) && tab && tab.active && vacationCache) scheduleVacationLabel(id);
  /* Session restore fills a restored check-in URL after the first tick. */
  if (isCheckInPage(seen) || (info && (info.status === "complete" || info.url))) {
    settleRestoredCheckIns().catch(() => {});
  }
});

// Startup: resume a persisted window (e.g. after a Firefox restart) and re-sweep open tabs.
function stopEmbed() {
  embedReady = false;
  extractor = null;
  embedLoading = null;
  if (embedStage === "ready") embedStage = "";
}
function ensureWorker() {
  if (embedFailed || embedReady || embedLoading) return;
  embedStage = "script";
  embedLoading = new Promise((resolve) => {
    const fail = (msg) => {
      embedFailed = true;
      embedReady = false;
      extractor = null;
      embedError = String(msg || "embedding failed").slice(0, 300);
      embedStage = "failed";
      resolve();
    };
    let script;
    try {
      script = document.createElement("script");
    } catch (e) {
      fail(e && e.message || e);
      return;
    }
    script.type = "module";
    script.src = browser.runtime.getURL("embed-page.js");
    const timer = setTimeout(() => fail("library took too long"), 30000);
    script.onload = async () => {
      clearTimeout(timer);
      const api = globalThis.__lumiEmbed;
      if (!api || !api.pipeline) { fail("library missing"); return; }
      try {
        const { env, pipeline } = api;
        env.allowRemoteModels = false;
        env.allowLocalModels = true;
        env.useBrowserCache = false;
        env.localModelPath = browser.runtime.getURL("models/");
        if (env.backends && env.backends.onnx && env.backends.onnx.wasm) {
          env.backends.onnx.wasm.wasmPaths = browser.runtime.getURL("vendor/");
          env.backends.onnx.wasm.numThreads = 1;
        }
        embedStage = "pipeline";
        extractor = await Promise.race([
          pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", { dtype: "q8" }),
          new Promise((_, reject) => setTimeout(() => reject(new Error("model took too long")), 60000))
        ]);
        embedReady = true;
        embedError = "";
        embedStage = "ready";
        resolve();
      } catch (e) {
        fail(e && e.message || e);
      }
    };
    script.onerror = () => { clearTimeout(timer); fail("library did not load"); };
    (document.documentElement || document.head).appendChild(script);
  });
}
async function embedText(text) {
  if (!embedReady && !embedFailed) ensureWorker();
  if (embedLoading) await embedLoading;
  if (!extractor) return null;
  try {
    const out = await extractor(String(text || "").slice(0, 2000), { pooling: "mean", normalize: true });
    return Array.from(out.data);
  } catch (e) {
    return null;
  }
}
async function cachedEmbed(text) {
  const key = String(text || "");
  if (!key) return null;
  if (embedCache.has(key)) return embedCache.get(key);
  const v = await embedText(key);
  if (v) embedCache.set(key, v);
  return v;
}
async function embedSpec(spec) {
  const proto = { distract: [], safe: [] };
  for (const side of ["distract", "safe"]) {
    for (const item of (spec && spec[side]) || []) {
      const v = (item.vector && item.vector.length) ? item.vector : await cachedEmbed(item.text);
      if (v) proto[side].push(v);
    }
  }
  return proto;
}
async function warmExemplarCache(profile, data, patterns) {
  if (embedFailed) return { ok: false, error: embedError || "the small model is not available" };
  try {
    if (!embedReady) ensureWorker();
    if (embedLoading) await embedLoading;
    if (!extractor) return { ok: false, error: embedError || "the small model is not available" };
    await embedSpec(S.exemplarSpec(data, patterns, profile));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}
async function ensureSettings() {
  let s = await loadSettings();
  if (s && s.blankStart) return s;
  const data = await loadProfileData();
  if (!s || !s.sites || !s.sites.length) {
    const seeded = W.seedDefaults(s, data.defaultSites);
    await saveSettings(seeded);
    return seeded;
  }
  if (!s.seeded17) {
    const seeded = W.seedDefaults(s, W.SEED_17);
    await saveSettings(seeded);
    const st = await loadWatch();
    if (W.isActive(st, Date.now())) {
      const grown = W.growPatterns(st, W.SEED_17);
      if (grown.added) await saveWatch(grown.state);
    }
    return seeded;
  }
  return s;
}
/* "OK, blocking!" is the badge title when the site is blocklisted and the tab closes. */
function showBadge(c) {
  if (!c) return;
  try {
    browser.browserAction.setBadgeBackgroundColor({ color: c.badgeColor });
    browser.browserAction.setBadgeText({ text: c.badge });
    browser.browserAction.setTitle({ title: c.title });
  } catch (e) { /* headless */ }
  setTimeout(() => {
    try { browser.browserAction.setBadgeText({ text: "" }); } catch (e) { /* ignore */ }
    updateToolbar();
  }, c.ms || 2600);
}
let pendingLong = null;


/* "Ready to start?" (Gamer or Budget only, never plain Lumi or Zen): ask what kind of
 * work this session is before it starts. One tap on Start continues the same start. */
let pendingReady = null;
async function readyNeeded(msg) {
  if (msg && msg.readyDone) return false;
  if (typeof autopilotMoodsEffective !== "function") return false;
  try {
    const e = await autopilotMoodsEffective();
    if (!(e && (e.gamer || e.budget) && !e.zen)) return false;
    /* Only blocks at least "Show Gamer end screen after X minutes" long; unknown length skips it. */
    const p = await loadPrefs();
    const x = Number(p.gamerMinMinutes) >= 5 && Number(p.gamerMinMinutes) <= 180 ? Number(p.gamerMinMinutes) : 20;
    const mins = msg && Number(msg.minutes) > 0 ? Number(msg.minutes) : (msg && msg.ms ? Number(msg.ms) / 60000 : null);
    if (msg && msg.add) return false;
    return mins !== null && mins < 719 && mins >= x;
  } catch (x) { return false; }
}
async function openReadyPage(pending) {
  pendingReady = pending;
  try { await browser.storage.local.set({ readyPending: pending }); } catch (e) { /* preview */ }
  const url = browser.runtime.getURL("ready.html");
  let existing = [];
  try { existing = await browser.tabs.query({ url }); } catch (e) { existing = []; }
  if (existing && existing[0]) { try { await browser.tabs.update(existing[0].id, { active: true, url }); } catch (e) { /* gone */ } return; }
  try { await browser.tabs.create({ url, active: true }); } catch (e) { /* no tabs */ }
}

async function openLongPage(pending) {
  pendingLong = pending;
  try { await browser.storage.local.set({ longPending: pending }); } catch (e) { /* preview */ }
  const url = browser.runtime.getURL("long.html");
  let existing = [];
  try { existing = await browser.tabs.query({ url }); } catch (e) { existing = []; }
  if (existing && existing[0]) {
    try { await browser.tabs.update(existing[0].id, { active: true, url }); } catch (e) { /* gone */ }
    return;
  }
  await browser.tabs.create({ url, active: true });
}

function extensionTotalMs(ms) {
  const st0 = watchCache;
  const now = Date.now();
  const remaining = W.isActive(st0, now) ? Math.max(0, st0.endsAt - now) : 0;
  return { remaining, total: remaining + ms };
}
async function cmdHelpFocus(opts) {
  opts = opts || {};
  const prefs = await loadPrefs();
  const minutes = opts.minutes != null ? opts.minutes : W.normalizeDefaultMinutes(prefs.defaultMinutes);
  const ms = minutes * 60000;
  const redirected = await asVacationTime(ms, opts.choice);
  if (redirected) return redirected;
  const span = extensionTotalMs(ms);
  let use = minutes;
  if (opts.choice) {
    const gate = W.longBlockGate(ms, opts.choice, { totalMs: span.total });
    if (gate.drop) return Object.assign({ ok: true, dropped: true }, W.status(await expireIfDue(), Date.now()), await extraStatus());
    use = Math.max(1, Math.round(gate.ms / 60000));
  } else {
    const gate = W.longBlockGate(ms, null, { totalMs: span.total });
    if (gate.confirm) {
      await openLongPage({ kind: "help-focus", ms: span.total, addMs: ms });
      return Object.assign({ ok: true, longConfirm: { ms: span.total, label: gate.label } }, W.status(await expireIfDue(), Date.now()), await extraStatus());
    }
  }
  if (!((await expireIfDue()) || {}).active && await readyNeeded(opts)) {
    await openReadyPage({ kind: "help-focus", opts: Object.assign({}, opts, { minutes: use, readyDone: true }), ms: use * 60000 });
    return Object.assign({ ok: true, ready: true }, W.status(await expireIfDue(), Date.now()), await extraStatus());
  }
  const settings = await ensureSettings();
  const now = Date.now();
  const res = await locked(async () => {
    const st = W.planExpire(await loadWatch(), now);
    const plan = W.planHelpFocus(st, now, use, settings.sites,
                                 { similar: settings.similar !== false, exceptions: settings.exceptions });
    await saveWatch(plan.state);
    await scheduleAlarm(plan.state);
    return plan;
  });
  sendWatchState();
  if (prefs.level !== "light") ensureWorker();
  await sweep();
  return Object.assign({ started: !!res.started, extended: !!res.extended, atCap: !!res.atCap },
                       W.status(watchCache, Date.now()), await extraStatus());
}
async function pageSample(tab) {
  const data = await loadProfileData();
  let words = null;
  if (tab && Number.isInteger(tab.id)) {
    const text = await extractText(tab.id);
    if (text) words = S.tokenize(text, data).slice(0, 40);
  }
  let vector = null;
  if ((await loadPrefs()).level !== "light" && !embedFailed && tab)
    vector = await embedText(S.candidateText(tab.url, tab.title, words));
  return { url: tab && tab.url, title: tab && tab.title, words, vector };
}
async function applyMark(plan, tab, now) {
  if (plan.settings) await saveSettings(plan.settings);
  if (plan.profile) await saveProfile(plan.profile);
  // "I'm distracted" takes the site (or page) off the allowed list again.
  if (tab && tab.url) { try { await removeAllowFor(tab.url); } catch (e) { /* marking still happens */ } }
  if (plan.watch && plan.watch !== watchCache) {
    await saveWatch(plan.watch);
    await scheduleAlarm(plan.watch);
  }
  if (plan.closeTab && tab && W.isActive(plan.watch || watchCache, now))
    await closeTabsForWatch([{ tab, reason: "marked", host: plan.host }]);
  if (plan.confirmation) showBadge(plan.confirmation);
  return plan;
}
function privateRefusal() {
  const confirmation = { badge: "!", badgeColor: "#A3BE8C", title: "Lumi doesn't save anything from private windows.", ms: 2600 };
  showBadge(confirmation);
  return { ok: false, private: true, confirmation };
}
async function cmdImDistracted() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (isPrivateTab(tab)) return privateRefusal();
  const data = await loadProfileData();
  const sample = await pageSample(tab);
  const now = Date.now();
  const plan = F.planImDistracted(data, await loadSettings(), await loadWatch(), await loadProfile(), sample, now);
  if (!plan.ok) {
    if (plan.confirmation) showBadge(plan.confirmation);
    return plan;
  }
  const out = await applyMark(plan, tab, now);
  lumiEmit("self-report", {});
  return out;
}
async function cmdMarkSignal() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (isPrivateTab(tab)) return privateRefusal();
  const data = await loadProfileData();
  const now = Date.now();
  const plan = F.planSignal(data, await loadProfile(), await pageSample(tab), now, await loadSettings(), await loadWatch());
  if (!plan.ok) {
    if (plan.confirmation) showBadge(plan.confirmation);
    return plan;
  }
  const out = await applyMark(plan, tab, now);
  return { ok: true, closeTab: !!out.closeTab, host: out.host, confirmation: out.confirmation };
}
async function cmdHelpFocusTab(tab, opts) {
  opts = opts || {};
  if (!tab || !tab.id) [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const prefs = await loadPrefs();
  const minutes = opts.minutes != null ? opts.minutes : W.normalizeDefaultMinutes(prefs.defaultMinutes);
  const ms = minutes * 60000;
  const redirected = await asVacationTime(ms, opts.choice);
  if (redirected) return redirected;
  const span = extensionTotalMs(ms);
  let use = minutes;
  if (opts.choice) {
    const gate = W.longBlockGate(ms, opts.choice, { totalMs: span.total });
    if (gate.drop) return Object.assign({ ok: true, dropped: true }, W.status(await expireIfDue(), Date.now()));
    use = Math.max(1, Math.round(gate.ms / 60000));
  } else {
    const gate = W.longBlockGate(ms, null, { totalMs: span.total });
    if (gate.confirm) {
      await openLongPage({ kind: "help-focus-tab", ms: span.total, addMs: ms, tabId: tab && tab.id });
      return { ok: true, longConfirm: { ms: span.total, label: gate.label } };
    }
  }
  const data = await loadProfileData();
  const now = Date.now();
  const prefsUse = Object.assign({}, prefs, { defaultMinutes: use });
  const sample = tab ? await pageSample(tab) : { url: "", title: "" };
  const plan = F.planHelpFocusTab(data, await ensureSettings(), await loadWatch(), await loadProfile(), prefsUse, sample, now);
  if (plan.settings) await saveSettings(plan.settings);
  if (plan.profile) await saveProfile(plan.profile);
  if (plan.watch) {
    await saveWatch(plan.watch);
    await scheduleAlarm(plan.watch);
  }
  sendWatchState();
  if (prefs.level !== "light") ensureWorker();
  if (plan.closeTab && tab) await closeTabsForWatch([{ tab, reason: "marked", host: plan.host }]);
  await sweep();
  if (plan.confirmation) showBadge(plan.confirmation);
  return Object.assign({ ok: true, closeTab: !!plan.closeTab, spared: !!plan.spared, host: plan.host || null },
                       W.status(watchCache, Date.now()));
}
async function applyBetaIdentity(prefs) {
  if (!prefs || !prefs.betaTest || prefs.level !== "thorough") return;
  const id = String(prefs.betaIdentity || "").trim().toLowerCase();
  if (id !== "exactly") return;
  const settings = await loadSettings() || { sites: [], exceptions: [], similar: true };
  if (settings.betaApplied === "exactly") return;
  const applied = W.applyBetaIdentity(id, settings);
  await saveSettings(Object.assign({}, applied.settings, { betaApplied: "exactly" }));
  await saveProfile(S.emptyProfile());
  await saveCloses([]);
  gemmaCache.clear();
}

async function cmdSetLevel(level) {
  const now = Date.now();
  const r = W.requestLevel(await loadPrefs(), await loadWatch(), now, level);
  await savePrefs(r.prefs);
  await applyBetaIdentity(r.prefs);
  if (r.watch) { await saveWatch(r.watch); await scheduleAlarm(r.watch); }
  sendWatchState();
  syncCheckTimer(r.prefs);
  if (r.prefs.level !== "light") ensureWorker();
  return { immediate: !!r.immediate, dueAt: r.dueAt || null, level: (await loadPrefs()).level, reason: r.reason || "" };
}

async function cmdCalibration(msg) {
  const data = await loadProfileData();
  const settings = await loadSettings();
  const profile = await loadProfile();
  const watch = await loadWatch();
  const now = Date.now();
  if (msg.cmd === "export-calibration") {
    return { ok: true, file: CalibrationLogic.exportProfile({ data, settings, profile, now }) };
  }
  if (msg.cmd === "preview-calibration") return CalibrationLogic.preview(msg.file, { data, settings, profile, watch, now });
  const out = CalibrationLogic.apply(msg.file, { data, settings, profile, watch, now });
  if (!out.ok) return out;
  await saveProfile(out.profile);
  if (profileSyncError) out.lines.push("The helper did not keep the profile: " + profileSyncError);
  if ((await loadPrefs()).level !== "light") {
    const warm = await warmExemplarCache(out.profile, data, out.settings.sites);
    if (!warm.ok) out.lines.push("The examples are saved. The small model could not read them yet: " + warm.error);
  }
  await saveSettings(out.settings);
  if (out.watch && JSON.stringify(out.watch) !== JSON.stringify(watch)) {
    await saveWatch(out.watch);
    if (W.isActive(out.watch, now)) await sweep();
  }
  return { ok: true, lines: out.lines, profile: out.profile };
}

browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const run = async () => {
    if (!msg || !msg.cmd) throw new Error("missing command");
    if (typeof msg.cmd === "string" && msg.cmd.indexOf("autopilot-") === 0 && typeof autopilotMessage === "function") return autopilotMessage(msg);
    if (msg.cmd === "onboarding-state") {
      const ob = setupCache || await loadSetup();
      return { ok: true, setup: ob, done: setupDone(), prefs: await loadPrefs(), settings: await loadSettings(), sorter: await loadSorterRecord(),
        helper: !!port, gemma, platform: (await browser.runtime.getPlatformInfo().catch(() => ({}))).os || "" };
    }
    if (msg.cmd === "onboarding-save") {
      return { ok: true, setup: await saveSetup({ answers: cleanAnswers(msg.answers), step: typeof msg.step === "string" ? msg.step.slice(0, 20) : "" }) };
    }
    if (msg.cmd === "onboarding-apply") return cmdOnboardingApply(msg);
    if (msg.cmd === "onboarding-finish") {
      return { ok: true, setup: await saveSetup({ done: true, skipped: msg.skipped === true, doneAt: Date.now() }) };
    }
    if (msg.cmd === "onboarding-reset") return { ok: true, setup: await saveSetup({ done: false, skipped: false }) };
    if (msg.cmd === "sorter-embed") return cmdSorterEmbed(msg);
    if (msg.cmd === "sorter-apply") return cmdSorterApply(msg);
    if (msg.cmd === "sorter-forget") return cmdSorterForget();
    if (msg.cmd === "sorter-keep-titles") return cmdSorterKeepTitles(msg.on !== false);
    if (msg.cmd === "sorter-state") return { ok: true, sorter: await loadSorterRecord(), settings: await ensureSettings(), profile: await loadProfile(), level: (await loadPrefs()).level };
    if (msg.cmd === "popup-status") {
      requestGemma();
      await settleVacation();
      const status = Object.assign(W.status(await expireIfDue(), Date.now()), await extraStatus(), await vacationExtra());
      const hint = takeExceptionHint();
      if (hint) status.hint = hint;
      return status;
    }
    if (msg.cmd === "start") {
      await askPageAccess();
      const redirected = await asVacationTime(W.requestedDurationMs(msg), msg.longChoice);
      if (redirected) return redirected;
      const settings = await ensureSettings();
      const ms = W.requestedDurationMs(msg);
      const span = extensionTotalMs(ms);
      const gate = W.longBlockGate(ms, msg.longChoice, { totalMs: span.total });
      if (gate.confirm) {
        await openLongPage({ kind: "start", ms: span.total, addMs: ms, minutes: msg.minutes, durationMs: msg.durationMs, add: !!msg.add });
        return Object.assign({ ok: true, longConfirm: { ms: span.total, label: gate.label } }, W.status(await expireIfDue(), Date.now()), await extraStatus());
      }
      if (gate.drop) return Object.assign({ ok: true, dropped: true }, W.status(await expireIfDue(), Date.now()), await extraStatus());
      if (!msg.add && !((await expireIfDue()) || {}).active && await readyNeeded(Object.assign({}, msg, { minutes: gate.ms / 60000 }))) {
        await openReadyPage({ kind: "start", msg: Object.assign({}, msg, { readyDone: true, longChoice: msg.longChoice || "keep" }), ms: gate.ms });
        return Object.assign({ ok: true, ready: true }, W.status(await expireIfDue(), Date.now()), await extraStatus());
      }
      return cmdWatch({ action: "start", durationMs: gate.ms, add: !!msg.add,
                        patterns: settings.sites, similar: settings.similar, exceptions: settings.exceptions });
    }
    if (msg.cmd === "vacation-start") {
      await settleVacation();
      const st = await expireIfDue();
      if (W.isActive(st, Date.now())) {
        return Object.assign({ ok: false, error: W.VACATION_DURING_SESSION },
          W.status(st, Date.now()), await extraStatus(), await vacationExtra());
      }
      const add = W.requestedDurationMs(msg);
      const now = Date.now();
      const remaining = onVacation(now) ? Math.max(0, vacationCache.endsAt - now) : 0;
      const gate = W.vacationGate(add, msg.longChoice, { totalMs: remaining + add });
      if (gate.confirm) {
        await openLongPage({ kind: "vacation", ms: remaining + add, addMs: add });
        return Object.assign({ ok: true, longConfirm: { ms: remaining + add, label: gate.label } }, await vacationExtra());
      }
      if (gate.drop) return Object.assign({ ok: true, dropped: true }, await vacationExtra());
      const plan = await startVacation(gate.ms);
      return Object.assign({ ok: true, started: plan.started, extended: plan.extended, atCap: plan.atCap }, await vacationExtra());
    }
    if (msg.cmd === "vacation-end") {
      await saveVacation(null);
      return Object.assign({ ok: true }, W.status(await expireIfDue(), Date.now()), await extraStatus(), await vacationExtra());
    }
    if (msg.cmd === "vacation-status") { await settleVacation(); return vacationExtra(); }
    if (msg.cmd === "vacation-close-distractions") return vacationCloseDistractions();
    if (msg.cmd === "long-pending") {
      if (pendingLong) return pendingLong;
      try { return (await browser.storage.local.get("longPending")).longPending || null; } catch (e) { return null; }
    }
    if (msg.cmd === "ready-pending") {
      const plan = typeof autopilotPlanPreview === "function" ? await autopilotPlanPreview() : null;
      const withPlan = x => (x ? Object.assign({ plan: plan && { work: plan.work, rest: plan.rest } }, x) : null);
      if (pendingReady) return withPlan(pendingReady);
      try { return withPlan((await browser.storage.local.get("readyPending")).readyPending || null); } catch (e) { return null; }
    }
    if (msg.cmd === "ready-start") {
      let stored = pendingReady;
      if (!stored) { try { stored = (await browser.storage.local.get("readyPending")).readyPending || null; } catch (e) { stored = null; } }
      pendingReady = null;
      try { await browser.storage.local.remove("readyPending"); } catch (e) { /* ignore */ }
      const type = ["screen", "mixed", "paper"].includes(msg.workType) ? msg.workType : "screen";
      const prefs = Object.assign({}, await loadPrefs(), { lastWorkType: type });
      await savePrefs(prefs);
      if (typeof autopilotSetWorkType === "function") autopilotSetWorkType(type);
      if (sender && sender.tab && Number.isInteger(sender.tab.id)) { try { await browser.tabs.remove(sender.tab.id); } catch (e) { /* gone */ } }
      if (!stored) return { ok: false, error: "nothing waiting" };
      if (stored.kind === "help-focus") return cmdHelpFocus(stored.opts);
      const settings = await ensureSettings();
      const res = await cmdWatch({ action: "start", durationMs: stored.msg.durationMs, add: false,
                                   patterns: settings.sites, similar: settings.similar, exceptions: settings.exceptions });
      return res;
    }
    if (msg.cmd === "long-choice") {
      let stored = pendingLong;
      if (!stored) {
        try { stored = (await browser.storage.local.get("longPending")).longPending || null; } catch (e) { stored = null; }
      }
      pendingLong = null;
      try { await browser.storage.local.remove("longPending"); } catch (e) { /* ignore */ }
      if (sender && sender.tab && Number.isInteger(sender.tab.id)) {
        try { await browser.tabs.remove(sender.tab.id); } catch (e) { /* already gone */ }
      }
      if (!stored) return { ok: false, error: "nothing waiting" };
      const add = stored.addMs != null ? stored.addMs : stored.ms;
      const gate = stored.kind === "vacation"
        ? W.vacationGate(add, msg.choice, { totalMs: stored.ms })
        : W.longBlockGate(add, msg.choice, { totalMs: stored.ms });
      try {
        if (gate.drop) return Object.assign({ ok: true, dropped: true }, W.status(await expireIfDue(), Date.now()), await extraStatus());
        if (stored.kind === "vacation") {
          const plan = await startVacation(gate.ms);
          return Object.assign({ ok: true, started: false, extended: !!plan.extended, atCap: !!plan.atCap },
            W.status(watchCache, Date.now()), await vacationExtra());
        }
        if (stored.kind === "start") {
          const settings = await ensureSettings();
          if (!stored.add && await readyNeeded({ minutes: gate.ms / 60000 })) {
            await openReadyPage({ kind: "start", msg: { cmd: "start", durationMs: gate.ms, readyDone: true, longChoice: "keep" }, ms: gate.ms });
            return Object.assign({ ok: true, ready: true }, W.status(await expireIfDue(), Date.now()), await extraStatus());
          }
          return await cmdWatch({ action: "start", durationMs: gate.ms, deferSweep: true, add: !!stored.add,
                                  patterns: settings.sites, similar: settings.similar, exceptions: settings.exceptions });
        }
        if (stored.kind === "help-focus")
          return await cmdHelpFocus({ minutes: Math.max(1, Math.round(add / 60000)), choice: msg.choice });
        let tab = null;
        if (Number.isInteger(stored.tabId)) {
          try { tab = await browser.tabs.get(stored.tabId); } catch (e) { tab = null; }
        }
        return await cmdHelpFocusTab(tab, { minutes: Math.max(1, Math.round(add / 60000)), choice: msg.choice });
      } catch (e) {
        const text = String(e && e.message || e);
        showBadge({ badge: "!", badgeColor: "#A3BE8C", title: text, ms: 4000 });
        return { ok: false, error: text };
      }
    }
    if (msg.cmd === "im-distracted") return cmdImDistracted();
    if (msg.cmd === "help-focus") return cmdHelpFocus(msg.longChoice ? { choice: msg.longChoice } : {});
    if (msg.cmd === "help-focus-tab") return cmdHelpFocusTab(null, msg.longChoice ? { choice: msg.longChoice } : {});
    if (msg.cmd === "seed-keywords") {
      const kws = (Array.isArray(msg.keywords) ? msg.keywords : [])
        .filter(k => typeof k === "string" && k.trim()).map(k => k.trim()).slice(0, 45);
      await loadGemmaHist();
      gemmaHist = Object.assign({}, gemmaHist, { keywords: kws });
      try { await browser.storage.local.set({ gemmaHist }); } catch (e) { /* storage busy */ }
      return { ok: true, count: kws.length };
    }
    if (msg.cmd === "set-level") {
      if (msg.level === "thorough") await askPageAccess();
      return cmdSetLevel(msg.level);
    }
    if (msg.cmd === "set-default-minutes") {
      const prefs = Object.assign({}, await loadPrefs(), { defaultMinutes: W.normalizeDefaultMinutes(msg.minutes) });
      await savePrefs(prefs);
      return prefs;
    }
    if (msg.cmd === "reset-profile") {
      await saveProfile(S.emptyProfile());
      await saveCloses([]);
      return { ok: true };
    }
    if (msg.cmd === "get-options") {
      requestGemma();
      const settings = await loadSettings();
      const hint = takeExceptionHint();
      return {
        prefs: await loadPrefs(), profile: await loadProfile(),
        settings, watch: W.status(await expireIfDue(), Date.now()),
        gemma, hint: hint || ""
      };
    }
    if (msg.cmd === "set-opinion-on") {
      const prefs = Object.assign({}, await loadPrefs(), { lumiOpinionOn: msg.on !== false });
      await savePrefs(prefs);
      return prefs;
    }
    if (msg.cmd === "set-strictness") {
      const prefs = Object.assign({}, await loadPrefs(), { blockingStrictness: msg.strictness === "gentle" ? "gentle" : "close" });
      await savePrefs(prefs);
      return prefs;
    }
    if (msg.cmd === "set-distracting-tab-action") {
      const prefs = Object.assign({}, await loadPrefs(), { distractingTabAction: msg.action === "soft" ? "soft" : "close" });
      await savePrefs(prefs);
      return prefs;
    }
    if (msg.cmd === "set-beta") {
      const prefs = Object.assign({}, await loadPrefs(), {
        betaTest: msg.on === true,
        betaIdentity: typeof msg.identity === "string" ? msg.identity.slice(0, 80) : ""
      });
      await savePrefs(prefs);
      await applyBetaIdentity(prefs);
      return prefs;
    }
    if (msg.cmd === "set-cover") {
      const cur = await loadPrefs();
      const prefs = Object.assign({}, cur, {
        checkBeforeVisit: msg.on !== false,
        coverPauseSeconds: W.clampCoverSeconds(msg.seconds == null ? cur.coverPauseSeconds : msg.seconds)
      });
      await savePrefs(prefs);
      return prefs;
    }
    if (msg.cmd === "remove-exception") {
      return cmdApproval({ action: "request", what: "unallow", arg: msg.host || "" });
    }
    if (msg.cmd === "add-exception") {
      return cmdApproval({ action: "request", what: "allow", arg: msg.host || "" });
    }
    if (msg.cmd === "clear-exceptions") {
      const settings = await loadSettings() || { sites: [], exceptions: [], similar: true };
      const list = (settings.exceptions || []).slice();
      let last = { ok: true, exceptions: [] };
      for (const host of list) last = await cmdApproval({ action: "request", what: "unallow", arg: host });
      return Object.assign({ ok: true }, last, { cleared: list.length });
    }
    if (msg.cmd === "set-ai-chat") {
      const prefs = Object.assign({}, await loadPrefs(), {
        aiChatCheckOn: msg.on !== false,
        aiChatCheckMinutes: W.clampChatMinutes(msg.minutes == null ? W.AI_CHAT_DEFAULT_MINUTES : msg.minutes)
      });
      await savePrefs(prefs);
      return prefs;
    }
    if (msg.cmd === "set-search-results") {
      const prefs = Object.assign({}, await loadPrefs(), { searchResultsCheckOn: msg.on !== false });
      await savePrefs(prefs);
      return prefs;
    }
    if (msg.cmd === "set-log-vacation") {
      const prefs = Object.assign({}, await loadPrefs(), { logVacation: msg.on === true });
      await savePrefs(prefs);
      return prefs;
    }
    if (msg.cmd === "set-cache-distractions") {
      const prefs = Object.assign({}, await loadPrefs(), { cacheDistractions: msg.on === true });
      await savePrefs(prefs);
      return prefs;
    }
    if (msg.cmd === "distraction-cache-status") return distractionCacheStatus();
    if (msg.cmd === "restore-distractions") return restoreDistractions();
    if (msg.cmd === "set-timer-done") {
      const prefs = Object.assign({}, await loadPrefs(), { timerDoneInterrupt: msg.on === true });
      await savePrefs(prefs);
      return prefs;
    }
    if (msg.cmd === "set-shadow-mode") {
      const prefs = Object.assign({}, await loadPrefs(), { shadowMode: msg.on === true });
      await savePrefs(prefs);
      return prefs;
    }
    if (msg.cmd === "set-checkin") {
      const on = msg.checkInOn === true;
      let mins = clampStoredMinutes(msg.checkInMinutes, 240);
      if (on && mins <= 0) mins = W.CHECKIN_DEFAULT_MINUTES;
      const prefs = Object.assign({}, await loadPrefs(), {
        checkInOn: on,
        checkInMinutes: mins,
        followUpMinutes: clampStoredMinutes(msg.followUpMinutes, 240),
        strikeLimit: W.strikeLimitFromMessage(msg, (await loadPrefs()).strikeLimit)
      });
      delete prefs.autoLock; delete prefs.autoLockWhen; delete prefs.autoLockAfter;
      await savePrefs(prefs);
      syncCheckTimer(prefs);
      return prefs;
    }
    if (msg.cmd === "checkin-answer") return answerCheckIn(sender && sender.tab, msg.answer);
    if (msg.cmd === "remove-opinion") {
      const settings = await loadSettings();
      if (!settings) return { ok: true, lumiOpinion: [] };
      const host = String(msg.host || "").trim().toLowerCase().replace(/^www\./, "");
      const list = (settings.lumiOpinion || []).filter(h => h !== host);
      const counts = Object.assign({}, settings.opinionCounts || {}); delete counts[host];
      await saveSettings(Object.assign({}, settings, { lumiOpinion: list, opinionCounts: counts }));
      return { ok: true, lumiOpinion: list };
    }
    if (msg.cmd === "migrate-opinion") { await migrateOpinionList(true); return { ok: true, lumiOpinion: ((await loadSettings()) || {}).lumiOpinion || [] }; }
    if (msg.cmd === "allowed-check") return { ok: true, allowed: await isAllowedPage(String(msg.url || "")) };
    if (msg.cmd === "allowed-list") return { ok: true, groups: W.groupAllowed(await allowedNow()) };
    if (msg.cmd === "allowed-remove") { await removeAllowEntry(msg.kind === "page" ? "page" : "site", msg.entry); return { ok: true, groups: W.groupAllowed(await allowedNow()) }; }
    if (msg.cmd === "remove-opinion-site") {
      const settings = await loadSettings();
      if (!settings) return { ok: true, lumiOpinion: [] };
      const site = String(msg.site || "").trim().toLowerCase().replace(/^www\./, "");
      const groups = W.groupOpinion(settings.lumiOpinion || [], settings.opinionCounts || {});
      const gone = new Set(((groups.find(g => g.site === site) || {}).entries || []).map(e => e.entry));
      const list = (settings.lumiOpinion || []).filter(h => !gone.has(h));
      const counts = Object.assign({}, settings.opinionCounts || {}); gone.forEach(h => { delete counts[h]; });
      await saveSettings(Object.assign({}, settings, { lumiOpinion: list, opinionCounts: counts }));
      return { ok: true, lumiOpinion: list };
    }
    if (msg.cmd === "clear-opinion") {
      const settings = await loadSettings();
      if (settings) await saveSettings(Object.assign({}, settings, { lumiOpinion: [], opinionCounts: {} }));
      return { ok: true, lumiOpinion: [] };
    }
    if (msg.cmd === "not-distraction") {
      if (sender && sender.tab && Number.isInteger(sender.tab.id)) {
        const covered = await softCoverOn(sender.tab);
        if (msg.liftCover || covered) return liftSoftCover(sender.tab, msg.url || covered);
      }
      const tabId = msg.sameTab && sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
      return cmdNotDistraction(msg.url, tabId != null ? { tabId } : undefined);
    }
    if (msg.cmd === "watch-status" || msg.cmd === "gemma-status") return { ok: true };
    if (msg.cmd === "installer-status") {
      await probeOllamaShow({ force: true });
      return { helper: !!port, gemma, path: "extension" };
    }
    if (msg.cmd === "delete-all") {
      /* Only Lumi's own extension storage. Never Cold Turkey, never Firefox data. */
      await browser.storage.local.clear();
      setTimeout(() => { try { browser.runtime.reload(); } catch (e) { /* stays cleared */ } }, 600);
      return { ok: true };
    }
    if (msg.cmd === "preview-calibration" || msg.cmd === "apply-calibration" || msg.cmd === "export-calibration")
      return cmdCalibration(msg);
    throw new Error("unknown popup command");
  };
  run().then(sendResponse, e => sendResponse({ ok: false, error: String(e && e.message || e) }));
  return true;
});

try {
  browser.menus.create({
    id: "help-me-focus",
    title: "Help me focus",
    contexts: ["page", "browser_action"]
  });
} catch (e) { /* already registered */ }
try {
  browser.menus.create({
    id: "mark-distracting",
    title: "Mark as distracting",
    contexts: ["page", "browser_action"]
  });
} catch (e) { /* already registered */ }
if (browser.menus && browser.menus.onClicked) {
  browser.menus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === "help-me-focus") cmdHelpFocusTab(tab);
    else if (info.menuItemId === "mark-distracting") cmdMarkSignal();
  });
}
if (browser.commands && browser.commands.onCommand) {
  browser.commands.onCommand.addListener(name => {
    if (name === "help-me-focus") {
      return expireIfDue().then(st => {
        if (W.isActive(st, Date.now())) return cmdMarkSignal();
        return cmdHelpFocusTab();
      }).catch(() => {});
    }
    if (name === "mark-distracting") return cmdMarkSignal();
    if (name === "not-a-distraction") return cmdNotDistractionShortcut();
  });
}

(async () => {
  await loadPrefs();
  await loadProfileData().catch(() => {});
  await loadProfile();
  await loadCloses();
  const st = await expireIfDue();
  await restoreStuckCovers();
  updateToolbar();
  if (W.isActive(st, Date.now())) {
    if (prefsCache.level !== "light") ensureWorker();
    await sweep();
  }
  lumiEmit("beat-tick", { now: Date.now() });
})();

async function cmdNotDistraction(url, opts) {
  if (typeof url !== "string" || !/^https?:/i.test(url)) return { ok: false, hint: "This page doesn't have an address to keep." };
  const ex = W.greylistException(url);
  if (!ex) return { ok: false, hint: "This page doesn't have an address to keep." };
  await locked(async () => {
    const settings = await ensureSettings();
    const exceptions = (settings.exceptions || []).slice();
    if (!exceptions.includes(ex)) exceptions.push(ex);
    const opinion = (settings.lumiOpinion || []).filter(h => !W.opinionHits(url, h));
    await saveSettings(Object.assign({}, settings, { exceptions, lumiOpinion: opinion }));
    const st = await loadWatch();
    if (st && Array.isArray(st.exceptions) && !st.exceptions.includes(ex))
      await saveWatch(Object.assign({}, st, { exceptions: st.exceptions.concat([ex]) }));
  });
  invalidateHostCache();
  logDecision({
    url: url,
    pageType: decisionPageType(url),
    host: W.hostOf(url) || "",
    query: S.searchQuery(url) || "",
    rule: "ctrl+alt+s",
    action: "user said not a distraction",
    exception: ex
  });
  if (opts && Number.isInteger(opts.tabId)) {
    await browser.tabs.update(opts.tabId, { url, active: true });
    return { ok: true, exception: ex, reopened: true, sameTab: true };
  }
  const reopen = !opts || opts.reopen !== false;
  if (reopen) await browser.tabs.create({ url, active: true });
  return { ok: true, exception: ex, reopened: reopen };
}
async function askPageAccess() {
  try {
    if (!browser.permissions || typeof browser.permissions.contains !== "function") return;
    await browser.permissions.contains({ origins: ["<all_urls>"] });
  } catch (e) { /* the page cover still works without it */ }
}
async function restoreStuckCovers() {
  let tabs = [];
  try { tabs = await browser.tabs.query({}); } catch (e) { return; }
  for (const t of tabs) {
    if (!t || !isCoverPage(t.url || "")) continue;
    let back = "";
    try { back = new URL(t.url).searchParams.get("back") || ""; } catch (e) { back = ""; }
    if (!back || !/^https?:/i.test(back)) continue;
    try { await browser.tabs.update(t.id, { url: back }); } catch (e) { /* gone */ }
  }
}
async function undoLastClose(rec) {
  await locked(async () => {
    const st = await loadWatch();
    const next = W.liftSessionBlock(st, rec.url);
    if (next !== st) await saveWatch(next);
  });
  const result = await cmdNotDistraction(rec.url, { reopen: true });
  if (result && result.ok) showBadge({ badge: "ok", badgeColor: "#A3BE8C", title: "Reopened and kept.", ms: 2600 });
  else showBadge({ badge: "!", badgeColor: "#A3BE8C", title: (result && result.hint) || "This page doesn't have an address to keep.", ms: 2600 });
  lastForcedClose = null;
  return result;
}
/* 2.1.5: is this tab showing a soft cover? Returns the covered page URL or "". */
async function softCoverOn(tab) {
  if (!tab || !Number.isInteger(tab.id)) return "";
  const slot = softCoverTabs.get(tab.id);
  if (slot && slot.url) return slot.url;
  const live = tab.url || "";
  if (isCoverPage(live)) {
    let back = coverNav.get(tab.id) || "";
    if (!back) { try { back = new URL(live).searchParams.get("back") || ""; } catch (e) { back = ""; } }
    if (/^https?:/i.test(back)) return back;
  }
  return "";
}

/* Ctrl+Alt+S while the soft cover is up: keep the page (as the shortcut always
 * does when it can) and lift the cover now. The running check cannot close it. */
async function liftSoftCover(tab, original) {
  if (isPrivateTab(tab)) return privateRefusal();
  coverLifted.set(tab.id, { url: original });
  softCoverTabs.delete(tab.id);
  await clearHeldCover(tab.id);
  const result = await cmdNotDistraction(original, { reopen: false });
  await hideCover(tab.id, true, original);
  if (result && result.ok) showBadge({ badge: "ok", badgeColor: "#A3BE8C", title: "This one stays open.", ms: 2600 });
  return Object.assign({}, result || {}, { coverLifted: true });
}

async function cmdNotDistractionShortcut() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const url = tab && tab.url || "";
  const covered = await softCoverOn(tab);
  if (covered) return liftSoftCover(tab, covered);
  const undo = W.planUndoClose(lastForcedClose, Date.now());
  if (undo.undo) return undoLastClose(undo);
  if (isPrivateTab(tab)) return privateRefusal();
  if (isOwnPage(url) && url.indexOf("message.html") !== -1) {
    let backs = [];
    try { backs = new URL(url).searchParams.getAll("back").filter(u => /^https?:/i.test(u)).slice(0, 5); }
    catch (e) { backs = []; }
    if (!backs.length) {
      showBadge({ badge: "!", badgeColor: "#A3BE8C", title: "This page doesn't have an address to keep.", ms: 2600 });
      return { ok: false, hint: "This page doesn't have an address to keep." };
    }
    let last = null;
    for (const back of backs) last = await cmdNotDistraction(back, { reopen: true });
    if (last && last.ok) showBadge({ badge: "ok", badgeColor: "#A3BE8C", title: "This one stays open.", ms: 2600 });
    return last;
  }
  const result = await cmdNotDistraction(url, { reopen: false });
  if (result && result.ok) showBadge({ badge: "ok", badgeColor: "#A3BE8C", title: "This one stays open.", ms: 2600 });
  else showBadge({ badge: "!", badgeColor: "#A3BE8C", title: (result && result.hint) || "This page doesn't have an address to keep.", ms: 2600 });
  return result;
}
async function cmdClassifyUrl(a) {
  const data = await loadProfileData();
  const settings = await loadSettings();
  const st = watchCache;
  const active = W.isActive(st, Date.now());
  const patterns = active ? st.patterns
    : (a.patterns || (settings && settings.sites) || data.defaultSites);
  const exceptions = active ? (st.exceptions || []) : ((settings && settings.exceptions) || []);
  const url = typeof a.url === "string" && a.url.includes("://") ? a.url : "https://" + (a.url || "");
  if (W.exceptionCovers(url, exceptions))
    return { dryRun: true, url, decision: "leave", source: "exception" };
  if (W.urlMatches(url, patterns, exceptions))
    return { dryRun: true, url, decision: "close", source: "exact" };
  const v = await judge({ url, title: a.title || "" }, patterns, exceptions);
  if (v) delete v.words;
  return Object.assign({ dryRun: true }, v);
}
async function cmdFocus(a) {
  if (a.action === "level") return cmdSetLevel(a.level);
  if (a.action === "approval-mode") {
    const mode = a.mode === "lumi" ? "lumi" : "wait";
    const prefs = Object.assign({}, await loadPrefs(), { approvalMode: mode });
    await savePrefs(prefs);
    return { approvalMode: mode };
  }
  if (a.action === "default-minutes") {
    const prefs = Object.assign({}, await loadPrefs(), { defaultMinutes: W.normalizeDefaultMinutes(a.minutes) });
    await savePrefs(prefs);
    return prefs;
  }
  if (a.action === "reset-profile") {
    await saveProfile(S.emptyProfile());
    await saveCloses([]);
    return { ok: true };
  }
  if (a.action === "add-site") {
    const data = await loadProfileData();
    const raw = String(a.host || "").trim();
    const host = S.hostOf(raw.includes("://") ? raw : "https://" + raw);
    if (!host) return { ok: false, hint: "This page doesn't have a site to watch." };
    if (S.allowReason(data, "https://" + host + "/")) return { ok: false, hint: "This one stays open. It's on the calm list." };
    const settings = await ensureSettings();
    const merged = W.mergeSettings(settings, [host], [], undefined);
    await saveSettings(merged.settings);
    const st = await loadWatch();
    if (W.isActive(st, Date.now())) {
      const grown = W.growPatterns(st, [host]);
      if (grown.state !== st) { await saveWatch(grown.state); await scheduleAlarm(grown.state); await sweep(); }
    }
    return { ok: true, sites: merged.settings.sites };
  }
  if (a.action === "keyword") {
    const text = String(a.text || "").slice(0, 80).trim();
    if (!text) return { ok: false, hint: "need a keyword" };
    const profile = S.fold(await loadProfile(), {
      polarity: "distract", text, weight: S.MARK_WEIGHT, now: Date.now(), data: await loadProfileData()
    });
    await saveProfile(profile);
    return { ok: true };
  }
  if (a.action === "status") return Object.assign(W.status(await expireIfDue(), Date.now()), await extraStatus());
  throw new Error("unknown focus action");
}
const HANDLERS = {
  watch: cmdWatch,
  focus: cmdFocus,
  "classify-url": cmdClassifyUrl,
  classify: cmdClassify,
  approval: cmdApproval,
  closed: cmdClosed,
  reopen: cmdReopen,
  ping: async () => ({ pong: true, version: browser.runtime.getManifest().version }),
  list: async () => ({ tabs: await listTabs() }),
  open: cmdOpen,
  close: cmdClose,
  message: cmdMessage,
  restore: cmdRestore
};

async function handle(msg) {
  const reply = { id: msg.id };
  try {
    const fn = HANDLERS[msg.cmd];
    if (!fn) throw new Error("unknown command: " + msg.cmd);
    reply.ok = true;
    reply.result = await fn(msg.args || {});
  } catch (e) {
    reply.ok = false;
    reply.error = String(e && e.message || e);
    if (e && e.candidates) reply.candidates = e.candidates;
  }
  try { port && port.postMessage(reply); } catch (e) { /* port gone */ }
}

function connect() {
  try {
    port = browser.runtime.connectNative(HOST_NAME);
  } catch (e) {
    port = null;
    setTimeout(connect, retryMs);
    return;
  }
  port.onMessage.addListener(m => {
    retryMs = 1000;
    if (m && m.type === "hello") {
      if (m.ollama) ollamaBase = String(m.ollama).replace(/\/$/, "");
      if (Array.isArray(m.userAllow))
        extraAllow = m.userAllow.filter(s => typeof s === "string" && s).map(s => s.toLowerCase());
      if (m.history) mergeHostHist(m.history);
      sendProfile(learnedCache || S.emptyProfile());
      sendWatchState();
      const st = watchCache;
      if (W.isActive(st, Date.now()) && st.similar) {
        // Re-check open tabs now that the host can answer (e.g. right after a Firefox restart).
        track((async () => {
          notePreSessionTabs(await browser.tabs.query({}));
          const front = await activeTab();
          if (front && Number.isInteger(front.id)) await checkPreSessionTab(front.id);
        })());
      }
      return;
    }
    if (m && (m.type === "classifyResult" || m.type === "tiebreakResult" || m.type === "profileResult" || m.type === "gemmaStatusResult")) {
      const w = hostWaiters.get(m.rid);
      if (w) { hostWaiters.delete(m.rid); w(m.result); }
      return;
    }
    if (m && typeof m.id !== "undefined") handle(m);
  });
  port.onDisconnect.addListener(() => {
    port = null;
    retryMs = Math.min(retryMs * 2, 60000);
    setTimeout(connect, retryMs);
  });
}

// Clean up stored originals when tabs close by other means.
browser.tabs.onRemoved.addListener(id => {
  browser.storage.local.remove(["saved:" + id, "msg:" + id]);
  chatByTab.delete(id);
  navGen.delete(id);
  navUrl.delete(id);
  failedOpen.delete(id);
  coverNav.delete(id);
  coverBack.delete(id);
  softCoverTabs.delete(id);
  coverLifted.delete(id);
  heldCovers.delete(id);
  browser.storage.local.remove(holdCoverKey(id)).catch(() => {});
  stopCoverWatch(id);
  clearCoverWatchdog(id);
  skipUntil.delete(id);
  semRetry.delete(id);
  preSession.delete(id);
  startTabs.delete(id);
  preSessionQueue.forget(id);
  if (checkInDedupeClosing.has(id)) {
    checkInDedupeClosing.delete(id);
    dwellByTab.delete(id);
    browser.storage.local.remove("checkin:" + id).catch(() => {});
  } else stashOrphanCheckIn(id);
});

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
  if (!tab || isPrivateTab(tab)) return false;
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
    if (!tab || !Number.isInteger(tab.id) || isPrivateTab(tab) || !isCheckInPage(tab.url || "")) continue;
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
    let tab = tabs.find(t => t && !isPrivateTab(t) && !isCheckInPage(t.url || "") && t.url === item.url) || null;
    if (!tab && item.id) {
      const live = tabs.find(t => t && t.id === item.id && !isPrivateTab(t));
      if (live && !isCheckInPage(live.url || "") && live.url === item.url) tab = live;
    }
    if (!tab) {
      try { tab = await browser.tabs.create({ url: item.url, active: true }); }
      catch (e) { tab = null; }
    }
    if (!tab || !Number.isInteger(tab.id)) continue;
    const now = Date.now();
    const host = W.hostOf(item.url);
    const prev = item.dwell && typeof item.dwell === "object" ? clampDwellClock(Object.assign({}, item.dwell), now) : {};
    dwellByTab.set(tab.id, Object.assign({
      since: now, site: W.registrableDomain(host) || host, page: item.url, host: host,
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
    if (away >= W.CHECKIN_AWAY_MS) {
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
  if (isOwnPage(url)) return true;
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
  const data = await loadProfileData();
  if (data && S.allowReason(data, url, extraAllow)) return;
  const keys = W.markKeys(url);
  if (!keys.length) return;
  try { await removeAllowFor(url); } catch (e) { /* marking still happens */ }
  const settings = await loadSettings() || { sites: [], exceptions: [], similar: true };
  let sites = (settings.sites || []).slice();
  let changed = false;
  for (const key of keys) {
    if (sites.indexOf(key) < 0) { sites = sites.concat([key]); changed = true; }
  }
  if (changed) await saveSettings(Object.assign({}, settings, { sites }));
  const st = await loadWatch();
  if (W.isActive(st, Date.now())) {
    const grown = W.growPatterns(st, keys);
    if (grown.added) await saveWatch(grown.state);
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
  if (W.checkInsPaused(watchCache, Date.now())) return "paused";
  const prefs = await loadPrefs();
  const strikes = await loadStrikes();
  const count = strikes.count + 1;
  const limit = W.strikeLimitOf(prefs);
  if (limit > 0 && count > limit) {
    logCheckIn({ url, title }, "checkin strike session", null, "strikes:" + strikes.count);
    await saveStrikes(0);
    if (tab) await gentleInPlace(tab, url, title, { text: W.STRIKE_TEXT, title: W.STRIKE_TITLE, tone: "blue" });
    if (!W.isActive(watchCache, Date.now())) {
      const minutes = Math.min(60, W.normalizeDefaultMinutes(prefs.defaultMinutes));
      try { await cmdHelpFocus({ minutes }); } catch (e) { /* the interrupt still shows */ }
    }
    return "session";
  }
  await saveStrikes(count);
  logCheckIn({ url, title }, "checkin strike", null, "strikes:" + count);
  return "strike";
}

/* A check-in is due on this tab: always show "Are you on track?". Nothing is
 * counted yet; a strike is added only for No or no response (see strikeCheckIn). */
async function presentCheckIn(tab, d, url, title, which) {
  // 1.9.2.0: a work session already polices tabs, so no check-in shows
  // during one and nothing counts as a strike.
  if (W.checkInsPaused(watchCache, Date.now())) return "suppressed";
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
  const profile = await loadProfile();
  const settings = (await loadSettings()) || {};
  return { sites: (profile && profile.focusSites) || [], pages: settings.allowedPages || [] };
}
async function isAllowedPage(url) {
  try { return W.allowCovers(url, await allowedNow()); } catch (e) { return false; }
}
async function allowFromCheckIn(url) {
  if (!url || !/^https?:/i.test(url)) return;
  const data = await loadProfileData();
  if (data && S.allowReason(data, url, extraAllow)) return;      // already always open
  const cur = await allowedNow();
  const r = W.allowAdd(cur, url);
  if (!r.changed) return;
  if (r.entry.kind === "site") {
    const profile = JSON.parse(JSON.stringify(await loadProfile()));
    profile.focusSites = r.allowed.sites;
    await saveProfile(profile);
  } else {
    const settings = (await loadSettings()) || { sites: [], exceptions: [], similar: true };
    await saveSettings(Object.assign({}, settings, { allowedPages: r.allowed.pages }));
  }
}
async function removeAllowFor(url) {
  if (!url || !/^https?:/i.test(url)) return false;
  const cur = await allowedNow();
  const r = W.allowRemoveFor(cur, url);
  if (!r.changed) return false;
  if (r.allowed.sites.length !== cur.sites.length) {
    const profile = JSON.parse(JSON.stringify(await loadProfile()));
    profile.focusSites = r.allowed.sites;
    await saveProfile(profile);
  }
  if (r.allowed.pages.length !== cur.pages.length) {
    const settings = (await loadSettings()) || { sites: [], exceptions: [], similar: true };
    await saveSettings(Object.assign({}, settings, { allowedPages: r.allowed.pages }));
  }
  return true;
}
async function removeAllowEntry(kind, entry) {
  const e = String(entry || "").toLowerCase();
  if (kind === "site") {
    const profile = JSON.parse(JSON.stringify(await loadProfile()));
    profile.focusSites = (profile.focusSites || []).filter(h => String(h).toLowerCase() !== e);
    await saveProfile(profile);
  } else {
    const settings = (await loadSettings()) || { sites: [], exceptions: [], similar: true };
    await saveSettings(Object.assign({}, settings, { allowedPages: (settings.allowedPages || []).filter(p => String(p).toLowerCase() !== e) }));
  }
}

async function answerCheckIn(tab, answer) {
  if (!tab || !Number.isInteger(tab.id)) return { ok: false };
  if (answer !== "yes" && answer !== "no") return { ok: false };
  let live;
  try { live = await browser.tabs.get(tab.id); } catch (e) { return { ok: false }; }
  if (!isCheckInPage(live.url || "")) return { ok: false };
  lumiEmit("checkin-answered", { focused: answer === "yes" });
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
    if (Number((await loadPrefs()).followUpMinutes) > 0) followAgain(d);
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
    if (!tab || !Number.isInteger(tab.id) || isPrivateTab(tab) || !isCheckInPage(tab.url || "")) continue;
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
    logDecision({
      url: d.url || "", title: d.title || "", pageType: "site", query: "",
      rule: "checkin" + (reason ? ":" + reason : "") + (v && v.source ? ":" + v.source : ""),
      pass: v && v.pass || null, confidence: W.checkInConfidence(v),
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
    const settings = await loadSettings();
    const judgeTab = { id: tabId, url, title, status: "complete" };
    return judge(judgeTab, (settings && settings.sites) || [], undefined, undefined, { cover: false, skipCache: true });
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
    logCheckIn(Object.assign({}, cur, { url, title }), "checkin verdict", v, W.checkInClearlyWork(v) ? "work" : "not work");
  }).catch(() => {});
}

async function runCheckPlan(tab, d, prefs) {
  const now = Date.now();
  const plan = W.checkInPlan(now, d, {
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
  const prefs = await loadPrefs();
  if (!W.checkInEnabled(prefs)) return;
  if (computerIdle) return;   // nobody is here to answer; clocks pause until they return
  if (vacationCache && (await settleVacation()) === "active") {
    await dismissOpenCheckIns();
    return;  // check-ins are off on vacation
  }
  if (W.checkInsPaused(watchCache, Date.now())) { await loadStrikes(); await pauseCheckInsForSession(); return; }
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
    if (isPrivateTab(tab)) continue;
    let d = dwellByTab.get(tab.id);
    if (!d) {
      const saved = (await savedCheckInForTab(tab)).saved || {};
      const back = safeReturnUrl(saved.url || "");
      if (!back) { await returnFromCheckIn(tab); continue; }
      const host = W.hostOf(back);
      d = { since: now, site: W.registrableDomain(host) || host, page: back, host, url: back, title: saved.title || "",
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
  if (isPrivateTab(active)) return;            // no check-ins or strikes from private windows
  const url = active.url || "";
  if (!/^https?:/i.test(url) || isOwnPage(url)) return;
  const page = W.appScopeKey(url) || url.split("#")[0];
  const host = W.hostOf(url);
  const site = W.registrableDomain(host) || host;
  const prev = dwellByTab.get(active.id);
  if (await isAllowedPage(url)) {                // allowed by a past Yes (or F): no check-ins for it
    if (prev) await clearCheckIn(active.id);
    return;
  }
  const stepped = W.stepCheckInDwell(prev, {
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
  const prefs = await loadPrefs();
  const data = await loadProfileData();
  const text = String(sample || "").slice(-1500);
  if (prefs.level !== "thorough") {
    const learned = await loadProfile();
    const judged = S.judge({
      data, url: tab.url || "", title: tab.title || "", text,
      words: S.tokenize(text, data).slice(0, 40),
      patterns: (watchCache && watchCache.patterns) || [],
      level: prefs.level, learned, keywords: gemmaHist.keywords || [], chatScreen: true
    });
    if (judged && judged.confidence == null && judged.distract != null)
      return Object.assign({ confidence: judged.distract }, judged);
    return judged || { decision: "leave" };
  }
  const learned = await loadProfile();
  const user = S.thoroughUser({
    url: tab.url || "", title: tab.title || "",
    patterns: (watchCache && watchCache.patterns) || [],
    data, learned, history: "",
    words: S.tokenize(text, data).slice(0, 40),
    head: text.slice(0, 300)
  });
  const res = await fetch(ollamaBase + "/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "gemma3:4b", stream: false,
      messages: [
        { role: "system", content: S.THOROUGH_SYSTEM },
        { role: "user", content: user }
      ],
      options: { temperature: 0, num_predict: 48 }
    })
  });
  if (!res || res.status !== 200) return { decision: "leave", source: "error" };
  const payload = await res.json();
  const verdict = S.parseModelVerdict(payload && payload.message && payload.message.content);
  if (!verdict) return { decision: "leave", source: "error" };
  return S.thoroughFromVerdict(tab.url || "", tab.title || "", verdict, 2);
}

async function tickChatScreen() {
  try {
    const prefs = await loadPrefs();
    if (!W.chatCheckOn(prefs)) return;
    if (!W.isActive(watchCache, Date.now())) return;
    // 1.9.2.0: chat glances only ran in sessions, and check-ins no longer
    // fire in sessions, so there is nothing to show (and no Gemma call).
    if (W.checkInsPaused(watchCache, Date.now())) return;
    const data = await loadProfileData();
    let tabs = [];
    try { tabs = await browser.tabs.query({}); } catch (e) { return; }
    const now = Date.now();
    for (const tab of tabs) {
      try {
        if (!tab || !Number.isInteger(tab.id) || isPrivateTab(tab)) continue;
        const url = tab.url || "";
        if (!data || S.allowReason(data, url) !== "ai chat") continue;
        const rec = chatByTab.get(tab.id) || {};
        const due = W.planChatScreen(rec, now, {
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
        if (!W.chatDrifted(verdict)) {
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


/* ---------- setup, welcome interview and history sorter (2.0.1) ---------- */
let setupCache = null;
function setupDone() { return !setupCache || setupCache.done === true; }
function applyPopupForSetup() {
  try { browser.browserAction.setPopup({ popup: setupDone() ? "popup.html" : "welcome.html" }); } catch (e) { /* headless */ }
}
async function loadSetup() {
  const r = await browser.storage.local.get(["onboarding", "prefs", "settings", "watch"]);
  let ob = r.onboarding;
  if (!ob) {
    /* Anyone who used Lumi before 2.0.1 is already set up. */
    if (r.prefs || r.settings || r.watch) {
      ob = { version: 1, done: true, legacy: true, at: Date.now() };
      try { await browser.storage.local.set({ onboarding: ob }); } catch (e) { /* kept in memory */ }
    } else ob = { version: 1, done: false };
  }
  setupCache = ob;
  applyPopupForSetup();
  return ob;
}
async function saveSetup(patch) {
  const cur = setupCache || (await loadSetup());
  const next = Object.assign({ version: 1 }, cur, patch);
  setupCache = next;
  await browser.storage.local.set({ onboarding: next });
  applyPopupForSetup();
  return next;
}
function cleanAnswers(a) {
  const out = {};
  if (!a || typeof a !== "object") return out;
  for (const q of OnboardingLogic.QUESTIONS) {
    const v = a[q.id];
    if (q.kind === "multi") {
      if (Array.isArray(v)) out[q.id] = v.filter(x => q.options.some(o => o.id === x)).slice(0, 10);
    } else if (typeof v === "string" && q.options.some(o => o.id === v)) out[q.id] = v;
  }
  return out;
}
/* The person may change a suggestion on the review screen, so the page sends the final values. */
async function cmdOnboardingApply(msg) {
  const answers = cleanAnswers(msg.answers);
  const sug = Object.assign(OnboardingLogic.settingsFor(answers), msg.settings && typeof msg.settings === "object" ? msg.settings : {});
  const cur = await loadPrefs();
  const on = sug.checkInOn === true;
  let mins = Math.max(0, Math.min(240, Math.floor(Number(sug.checkInMinutes) || 0)));
  if (on && mins <= 0) mins = W.CHECKIN_DEFAULT_MINUTES;
  const prefs = Object.assign({}, cur, {
    defaultMinutes: W.normalizeDefaultMinutes(sug.defaultMinutes),
    blockingStrictness: sug.blockingStrictness === "gentle" ? "gentle" : "close",
    distractingTabAction: sug.distractingTabAction === "soft" ? "soft" : "close",
    cacheDistractions: sug.cacheDistractions === true,
    /* Moods and breaks from the setup questions. Budget is recorded only for now. */
    moods: Object.assign({}, cur.moods || {}, { gamer: sug.moodGamer === true, budget: sug.moodBudget === true }),
    breakStyle: sug.breakStyle === "rhythm" ? "rhythm" : "autopilot",
    autopilotMode: ["quiet", "loud", "off"].includes(sug.autopilotMode) ? sug.autopilotMode : "off",
    autopilotDrift: ["short", "medium", "long"].includes(sug.autopilotDrift) ? sug.autopilotDrift : "medium",
    rhythmWork: Number(sug.rhythmWork) || 50,
    rhythmRest: Number(sug.rhythmRest) || 10,
    checkInOn: on,
    checkInMinutes: on ? mins : 0,
    followUpMinutes: 0,
    strikeLimit: W.strikeLimitFromMessage({ strikeLimit: sug.strikeLimit }, cur.strikeLimit),
    searchResultsCheckOn: sug.searchResultsCheckOn !== false,
    timerDoneInterrupt: sug.timerDoneInterrupt === true,
    checkBeforeVisit: sug.checkBeforeVisit !== false
  });
  delete prefs.autoLock; delete prefs.autoLockWhen; delete prefs.autoLockAfter;
  await savePrefs(prefs);
  syncCheckTimer(prefs);
  let added = [];
  const hosts = Array.isArray(msg.starter) ? msg.starter.map(h => String(h).toLowerCase().trim()).filter(Boolean).slice(0, 80) : [];
  if (hosts.length) {
    const data = await loadProfileData();
    const settings = Object.assign({ sites: [], exceptions: [], similar: true, lumiOpinion: [] }, await ensureSettings());
    const have = new Set((settings.sites || []).map(x => String(x).toLowerCase()));
    const sites = (settings.sites || []).slice();
    for (const h of hosts) {
      if (!/^[a-z0-9.\-]+$/.test(h) || have.has(h) || S.allowReason(data, "https://" + h + "/")) continue;
      sites.push(h); added.push(h);
    }
    if (added.length) await saveSettings(Object.assign({}, settings, { sites }));
  }
  await saveSetup({ answers, appliedAt: Date.now(), tier: sug.tier });
  return { ok: true, prefs: await loadPrefs(), added, tier: sug.tier };
}
async function cmdSorterEmbed(msg) {
  const prefs = await loadPrefs();
  const texts = (Array.isArray(msg.texts) ? msg.texts : []).slice(0, 400).map(t => String(t || "").slice(0, 600));
  if (prefs.level === "light") return { ok: true, vectors: texts.map(() => null), model: false };
  if (!embedReady && !embedFailed) ensureWorker();
  const vectors = [];
  for (const t of texts) vectors.push(await cachedEmbed(t));
  return { ok: true, vectors, model: !embedFailed && !!extractor };
}
async function loadSorterRecord() {
  const r = await browser.storage.local.get("sorter");
  return r.sorter && r.sorter.version === 1 ? r.sorter : null;
}
async function cmdSorterApply(msg) {
  const data = await loadProfileData();
  const settings = await ensureSettings();
  const profile = await loadProfile();
  const prior = await loadSorterRecord();
  const cardsById = {};
  for (const c of (Array.isArray(msg.cards) ? msg.cards : []).slice(0, 2000)) {
    if (c && typeof c.id === "string") cardsById[c.id] = {
      id: c.id, kind: c.kind, host: String(c.host || ""), titles: (c.titles || []).slice(0, 5).map(t => String(t).slice(0, 90)),
      title: c.title ? String(c.title).slice(0, 90) : "", text: c.text ? String(c.text).slice(0, 80) : "", path: c.path ? String(c.path).slice(0, 44) : "",
      sensitive: !!c.sensitive
    };
  }
  const decisions = (Array.isArray(msg.decisions) ? msg.decisions : []).slice(0, 2000).filter(d => d && typeof d.id === "string" && cardsById[d.id] && SorterLogic.LABELS.indexOf(d.label) >= 0)
    .map(d => ({ id: d.id, kind: d.kind, host: String(d.host || ""), label: d.label, accepted: !!d.accepted, quick: !!d.quick, at: Number(d.at) || Date.now(), url: d.url ? String(d.url).slice(0, 300) : "" }));
  const out = SorterLogic.planApply(decisions, cardsById, {
    settings, profile, data, now: Date.now(), keepTitles: msg.keepTitles !== false,
    watch: new Set(Array.isArray(msg.watch) ? msg.watch.slice(0, 200) : []), prior
  });
  await saveProfile(out.profile);
  if ((await loadPrefs()).level !== "light") await warmExemplarCache(out.profile, data, out.settings.sites);
  await saveSettings(out.settings);
  await browser.storage.local.set({ sorter: out.record });
  const st = await loadWatch();
  if (W.isActive(st, Date.now()) && out.addedNow.length) {
    const grown = W.growPatterns(st, out.addedNow);
    if (grown.added) { await saveWatch(grown.state); await sweep(); }
  }
  return { ok: true, added: out.addedNow, skippedAllow: out.skippedAllow, decisions: out.record.decisions.length };
}
async function cmdSorterForget() {
  const rec = await loadSorterRecord();
  if (!rec) return { ok: true, nothing: true };
  const out = SorterLogic.planForget(rec, { settings: await ensureSettings(), profile: await loadProfile() });
  await saveProfile(out.profile);
  await saveSettings(out.settings);
  await browser.storage.local.remove("sorter");
  return { ok: true };
}
async function cmdSorterKeepTitles(on) {
  const rec = await loadSorterRecord();
  if (!rec) return { ok: true };
  if (!on) rec.titles = {};
  rec.keepTitles = !!on;
  await browser.storage.local.set({ sorter: rec });
  return { ok: true };
}

let checkTimer = null;
let chatTimer = null;
function syncCheckTimer(prefs) {
  const on = W.checkInEnabled(prefs);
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

loadSetup().catch(() => {});
migrateOpinionList().catch(() => {});
loadGemmaHist().finally(() => { connect(); });
loadVacation().then(() => settleVacation()).then(() => scheduleVacationAlarm()).catch(() => {});
loadPrefs().then(prefs => {
  syncCheckTimer(prefs);
  if (!chatTimer) chatTimer = setInterval(() => { tickChatScreen().catch(() => {}); }, 5000);
  tickCheckIn().catch(() => {});
}).catch(() => {});

if (typeof globalThis.__lumiExpose === "function") globalThis.__lumiExpose({
  maybeSimilar, fireCoverWatchdog,
  seedDwell(id, d) { dwellByTab.set(id, d); },
  noteForcedClose(rec) { lastForcedClose = rec; },
  tickCheckIn, tickChatScreen, presentCheckIn, loadStrikes, noteIdleState, vacationCheckSearches,
  settleVacation, startVacation, vacationCloseDistractions, labelIfStill,
  vacationLabels, checkInQueue, verdictMemo, sessionEnded, checkPreSessionTab, preSession, sweep, judge,
  getVacation() { return vacationCache; }
});
