"use strict";
/* Core blocking: watch/session, block decisions, exceptions, Not-a-Distraction,
 * search-engine exceptions. Owns the watch storage key and in-memory watch cache.
 * Other modules read through LumiBlocking; they do not write watch keys. */

const WATCH_KEY = "watch";
const WATCH_ALARM = "firefox-ctl-watch-end";
let watchCache = null;               // mirror of storage for fast listener checks
const closing = new Set();           // tab ids we are already closing
let chain = Promise.resolve();
let lastForcedClose = null;
function locked(fn) { const p = chain.then(fn); chain = p.catch(() => {}); return p; }


let exceptionHint = "";

function cleanedExceptions(list) {
  if (!Array.isArray(list)) return list;
  // 1.9.1 dropped bare-host search-engine exceptions (duckduckgo.com, etc.).
  // 1.9.1.1 leaves those existing entries in place unless a later migration is approved.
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


function blockingWatch() { return watchCache; }
function blockingTotalMs(ms) {
  const W = globalThis.WatchLogic;
  const now = Date.now();
  const remaining = W.isActive(watchCache, now) ? Math.max(0, watchCache.endsAt - now) : 0;
  return { remaining: remaining, total: remaining + ms };
}
function blockingLongGate(ms, choice, opts) {
  const W = globalThis.WatchLogic;
  const span = opts && opts.totalMs != null ? { remaining: 0, total: opts.totalMs } : blockingTotalMs(ms);
  const gate = W.longBlockGate(ms, choice, { totalMs: span.total });
  return Object.assign({ span: span }, gate);
}
globalThis.LumiBlocking = {
  watch: blockingWatch,
  load: loadWatch,
  save: saveWatch,
  totalMs: blockingTotalMs,
  longGate: blockingLongGate,
  isActive: function (now) { return !!(watchCache && globalThis.WatchLogic && WatchLogic.isActive(watchCache, now == null ? Date.now() : now)); },
  checkInsPaused: function (now) { return !!(globalThis.WatchLogic && WatchLogic.checkInsPaused(watchCache, now == null ? Date.now() : now)); }
};
