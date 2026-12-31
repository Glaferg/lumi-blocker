"use strict";
/* Gamer hurry-up overlay glue. Listens to LumiBus and Gamer/moods state.
 * Owns only in-memory overlay state. Never writes check-in, strike, blocking,
 * or session keys. Built behind LumiMoods.HURRY_UP_READY (default false). */
(function (root) {
  const Logic = root.LumiGamerOverlayLogic;
  let state = Logic ? Logic.idleState() : { phase: "idle" };
  let lastWorkTabId = null;
  let pending = null;
  let tickTimer = null;
  let started = false;

  function readyFlag() {
    try {
      if (root.LUMI_HURRY_UP_READY === true || root.LUMI_HURRY_UP_READY === false) return root.LUMI_HURRY_UP_READY === true;
    } catch (e) { /* ignore */ }
    try { return !!(root.LumiMoods && root.LumiMoods.HURRY_UP_READY); } catch (e) { return false; }
  }

  function ownUrl(url) {
    if (typeof url !== "string" || !url) return true;
    if (/^(about:|moz-extension:|chrome:|resource:|view-source:)/i.test(url)) return true;
    try {
      if (typeof browser !== "undefined" && browser.runtime && browser.runtime.getURL) {
        const origin = new URL(browser.runtime.getURL("message.html")).origin;
        if (origin && origin !== "null" && url.startsWith(origin + "/")) return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function checkInUrl(url) {
    return typeof url === "string" && url.indexOf("/checkin.html") >= 0;
  }

  function breakUrl(url) {
    return typeof url === "string" && (url.indexOf("autopilot-break.html") >= 0 || url.indexOf("period-done.html") >= 0);
  }

  function httpUrl(url) {
    return typeof url === "string" && /^https?:/i.test(url);
  }

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch (e) { return ""; }
  }

  async function prefsNow() {
    try {
      if (root.LumiPrefs && typeof root.LumiPrefs.load === "function") return await root.LumiPrefs.load();
    } catch (e) { /* ignore */ }
    return {};
  }

  async function idleNow() {
    try {
      if (typeof browser !== "undefined" && browser.idle && typeof browser.idle.queryState === "function") {
        const s = await browser.idle.queryState(60);
        return s === "idle" || s === "locked";
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function liveMoods(now) {
    const MOOD = root.LumiMoods;
    const snap = root.LumiBreaks && typeof root.LumiBreaks.sessionSnapshot === "function"
      ? root.LumiBreaks.sessionSnapshot(now) : null;
    const live = root.LumiBreaks && typeof root.LumiBreaks.live === "function" ? root.LumiBreaks.live() : null;
    if (!MOOD || !snap || !snap.session || !live || live.onBreak) {
      return { gamer: false, combo: 0, workStretch: false, onBreak: !!(live && live.onBreak), beats: 0 };
    }
    const partial = snap.partial || [];
    const judged = MOOD.judgeSession((snap.session.stretches || []).concat(partial), {
      live: true, workType: snap.session.workType
    });
    let combo = judged.combo || 0;
    if (root.LumiMoodsGlue && typeof root.LumiMoodsGlue.liveCombo === "function") {
      combo = root.LumiMoodsGlue.liveCombo(judged);
    }
    return {
      gamer: true,
      combo: combo,
      workStretch: true,
      onBreak: false,
      beats: judged.beats || 0,
      gamerFull: snap.gamerFull !== false
    };
  }

  async function activeTab() {
    try {
      const tabs = await browser.tabs.query({ active: true, currentWindow: true });
      return tabs && tabs[0] ? tabs[0] : null;
    } catch (e) { return null; }
  }

  async function tabById(id) {
    if (!Number.isInteger(id)) return null;
    try { return await browser.tabs.get(id); } catch (e) { return null; }
  }

  function classifyTab(tab, triggerHost) {
    const url = (tab && tab.url) || "";
    if (!tab || ownUrl(url) || checkInUrl(url) || breakUrl(url) || !httpUrl(url)) {
      return { work: false, skip: true, tabId: tab && tab.id, url: url };
    }
    if (state.workTabId != null && tab.id === state.workTabId) {
      return { work: true, skip: false, tabId: tab.id, url: url };
    }
    if (triggerHost && hostOf(url) === triggerHost) {
      return { work: false, skip: false, tabId: tab.id, url: url };
    }
    if (state.phase === "countdown" && state.tabId != null && tab.id === state.tabId) {
      return { work: false, skip: false, tabId: tab.id, url: url };
    }
    return { work: true, skip: false, tabId: tab.id, url: url };
  }

  async function contextFor(tab, extra) {
    extra = extra || {};
    const now = Date.now();
    const prefs = await prefsNow();
    const moods = liveMoods(now);
    const eff = root.LumiMoods && typeof root.LumiMoods.effective === "function"
      ? root.LumiMoods.effective(prefs) : { gamer: false };
    const url = (tab && tab.url) || extra.url || "";
    return {
      ready: readyFlag(),
      gamer: !!(eff && eff.gamer && moods.gamer && moods.gamerFull !== false),
      setting: prefs.hurryUpCountdown === true,
      combo: moods.combo,
      workStretch: moods.workStretch,
      onBreak: moods.onBreak,
      idle: await idleNow(),
      ownPage: ownUrl(url),
      checkIn: checkInUrl(url),
      breakScreen: breakUrl(url),
      httpPage: httpUrl(url),
      tabId: tab && tab.id,
      url: url,
      workTabId: extra.workTabId != null ? extra.workTabId : lastWorkTabId,
      reducedMotion: extra.reducedMotion === true,
      reason: extra.reason || ""
    };
  }

  function armTick() {
    if (tickTimer) return;
    tickTimer = setInterval(function () { overlayTick().catch(function () {}); }, 200);
  }

  function clearTick() {
    if (!tickTimer) return;
    clearInterval(tickTimer);
    tickTimer = null;
  }

  async function paintTab(tab) {
    if (!readyFlag()) return;
    if (!tab || !Number.isInteger(tab.id)) return;
    const url = tab.url || "";
    if (!httpUrl(url) || ownUrl(url)) return;
    try {
      await browser.tabs.executeScript(tab.id, { file: "/gamer-overlay-content.js", runAt: "document_idle" });
    } catch (e) { /* no access, or about: page */ }
    try {
      await browser.tabs.sendMessage(tab.id, { cmd: "gamer-overlay-paint", state: Logic.snapshot(state, Date.now()) });
    } catch (e) { /* content script asks for state itself */ }
  }

  async function paintActive() {
    const tab = await activeTab();
    if (tab) await paintTab(tab);
  }

  async function clearPaint() {
    try {
      const tabs = await browser.tabs.query({});
      for (const t of tabs || []) {
        if (!t || !Number.isInteger(t.id)) continue;
        try { await browser.tabs.sendMessage(t.id, { cmd: "gamer-overlay-clear" }); } catch (e) { /* ignore */ }
      }
    } catch (e) { /* ignore */ }
  }

  async function overlayTick() {
    if (!Logic) return;
    const now = Date.now();
    const before = state.phase;
    state = Logic.tick(state, now);
    if (before === "countdown" && state.phase === "lost") {
      try {
        if (root.LumiMoodsGlue && typeof root.LumiMoodsGlue.resetCombo === "function") {
          await root.LumiMoodsGlue.resetCombo();
        }
      } catch (e) { /* moods optional */ }
    }
    if (state.phase === "idle") {
      clearTick();
      await clearPaint();
      return;
    }
    await paintActive();
  }

  async function startOnTab(tab, reason) {
    if (!Logic || !readyFlag()) return;
    if (state.phase === "countdown") {
      await onLanding(tab);
      return;
    }
    const ctx = await contextFor(tab, { reason: reason, workTabId: lastWorkTabId });
    if (!Logic.canTrigger(ctx)) {
      if (pending && tab && httpUrl(tab.url || "") && !ownUrl(tab.url || "")) pending.tabId = tab.id;
      return;
    }
    pending = null;
    state = Logic.trigger(state, ctx, Date.now());
    armTick();
    await paintTab(tab);
  }

  async function onLanding(tab) {
    if (!Logic || !readyFlag()) return;
    if (!tab) tab = await activeTab();
    if (!tab) return;
    const url = tab.url || "";
    if (state.phase === "idle") {
      if (httpUrl(url) && !ownUrl(url) && !checkInUrl(url) && !breakUrl(url)) lastWorkTabId = tab.id;
      if (pending && httpUrl(url) && !ownUrl(url) && !checkInUrl(url)) {
        await startOnTab(tab, pending.reason);
      }
      return;
    }
    if (state.phase !== "countdown") {
      await paintTab(tab);
      return;
    }
    const kind = classifyTab(tab, hostOf(state.url));
    if (kind.skip) {
      await paintActive();
      return;
    }
    state = Logic.follow(state, kind, Date.now());
    if (state.phase === "lost") {
      try {
        if (root.LumiMoodsGlue && typeof root.LumiMoodsGlue.resetCombo === "function") {
          await root.LumiMoodsGlue.resetCombo();
        }
      } catch (e) { /* ignore */ }
    }
    await paintTab(tab);
  }

  function noteOffTrack(reason) {
    if (!readyFlag() || !Logic) return;
    pending = { reason: reason || "off-track", at: Date.now() };
    activeTab().then(function (tab) {
      if (!tab) return;
      const url = tab.url || "";
      if (checkInUrl(url) || ownUrl(url) || breakUrl(url)) return;
      return startOnTab(tab, pending.reason);
    }).catch(function () {});
  }

  function cancelIfIdleSurface() {
    if (state.phase === "countdown" || state.phase === "recovered" || state.phase === "lost") {
      overlayTick().catch(function () {});
    }
  }

  function onBus() {
    if (!root.LumiBus || typeof root.LumiBus.on !== "function") return;
    root.LumiBus.on("checkin-answered", function (p) {
      if (!readyFlag()) return;
      if (p && p.focused === false) noteOffTrack("checkin-no");
    });
    root.LumiBus.on("self-report", function () {
      if (!readyFlag()) return;
      noteOffTrack("self-report");
    });
    root.LumiBus.on("page-judged", function (p) {
      if (!readyFlag()) return;
      if (p && p.decision === "close" && p.kept === true) noteOffTrack("page-judged");
    });
    root.LumiBus.on("distraction-closed", function () {
      pending = null;
    });
    root.LumiBus.on("break-started", function () {
      pending = null;
      if (state.phase !== "idle") { state = Logic.idleState(); clearTick(); clearPaint().catch(function () {}); }
    });
    root.LumiBus.on("session-ended", function () {
      pending = null;
      if (state.phase !== "idle") { state = Logic.idleState(); clearTick(); clearPaint().catch(function () {}); }
    });
    root.LumiBus.on("beat-tick", function () { cancelIfIdleSurface(); });
    root.LumiBus.on("prefs-changed", function () {
      if (!readyFlag()) {
        pending = null;
        if (state.phase !== "idle") { state = Logic.idleState(); clearTick(); clearPaint().catch(function () {}); }
      }
    });
  }

  function onTabs() {
    if (typeof browser === "undefined" || !browser.tabs) return;
    try {
      if (browser.tabs.onActivated) {
        browser.tabs.onActivated.addListener(function (info) {
          if (!readyFlag()) return;
          tabById(info && info.tabId).then(onLanding).catch(function () {});
        });
      }
      if (browser.tabs.onUpdated) {
        browser.tabs.onUpdated.addListener(function (id, info, tab) {
          if (!readyFlag()) return;
          if (!(info && (info.status === "complete" || info.url))) return;
          if (tab && tab.active) onLanding(tab).catch(function () {});
          else if (pending && pending.tabId === id) tabById(id).then(function (t) { if (t && t.active) return onLanding(t); }).catch(function () {});
        });
      }
      if (browser.tabs.onRemoved) {
        browser.tabs.onRemoved.addListener(function () {
          if (!readyFlag() || state.phase !== "countdown") return;
          activeTab().then(onLanding).catch(function () {});
        });
      }
    } catch (e) { /* tabs optional in unit boots */ }
  }

  function onMessages() {
    if (typeof browser === "undefined" || !browser.runtime || !browser.runtime.onMessage) return;
    try {
      browser.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
        if (!msg || !msg.cmd) return;
        if (msg.cmd === "gamer-overlay-state") {
          const snap = Logic.snapshot(state, Date.now());
          snap.ready = readyFlag();
          if (!snap.ready) snap.phase = "idle";
          sendResponse(snap);
          return;
        }
        if (msg.cmd === "gamer-overlay-dismiss") {
          state = Logic.dismissLost(state, Date.now());
          if (state.phase === "idle") { clearTick(); clearPaint().catch(function () {}); }
          sendResponse({ ok: true, phase: state.phase });
          return;
        }
      });
    } catch (e) { /* ignore */ }
  }

  function start() {
    if (started) return;
    started = true;
    if (!Logic) return;
    onBus();
    onTabs();
    onMessages();
  }

  const api = {
    start: start,
    ready: readyFlag,
    state: function () { return state; },
    snapshot: function (now) { return Logic.snapshot(state, now || Date.now()); },
    triggerForTest: async function (tab, reason) { await startOnTab(tab, reason); return state; },
    landForTest: onLanding,
    tickForTest: overlayTick,
    resetForTest: function () { state = Logic.idleState(); pending = null; lastWorkTabId = null; clearTick(); },
    setWorkTabForTest: function (id) { lastWorkTabId = id; },
    noteOffTrackForTest: noteOffTrack
  };
  root.LumiGamerOverlay = api;
  try { start(); } catch (e) { /* partial boot */ }
})(typeof globalThis !== "undefined" ? globalThis : this);
