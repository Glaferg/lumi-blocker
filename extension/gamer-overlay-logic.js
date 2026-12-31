"use strict";
/* Pure hurry-up overlay state machine. No DOM, no storage writes.
 * Background glue feeds it Gamer/moods facts and tab landings. */
(function (root) {
  const COUNTDOWN_MS = 10000;
  const URGENT_AT = 0.25;
  const RECOVER_MS = 1400;
  const LOST_FOLLOW_MS = 900;
  const LOST_DISMISS_MS = 2000;
  const LOST_AUTO_MS = 5000;
  const FADE_MS = 450;

  function idleState() {
    return {
      phase: "idle",
      startedAt: 0,
      endsAt: 0,
      combo: 0,
      tabId: null,
      url: "",
      workTabId: null,
      recoveredAt: 0,
      lostAt: 0,
      reducedMotion: false,
      reason: ""
    };
  }

  function canTrigger(ctx) {
    ctx = ctx || {};
    if (ctx.ready !== true) return false;
    if (ctx.gamer !== true) return false;
    if (ctx.setting !== true) return false;
    if (!(Number(ctx.combo) >= 1)) return false;
    if (ctx.workStretch !== true) return false;
    if (ctx.onBreak === true) return false;
    if (ctx.idle === true) return false;
    if (ctx.ownPage === true) return false;
    if (ctx.checkIn === true) return false;
    if (ctx.breakScreen === true) return false;
    if (ctx.httpPage !== true) return false;
    return true;
  }

  function remainingMs(state, now) {
    if (!state || state.phase !== "countdown") return 0;
    return Math.max(0, (state.endsAt || 0) - (now || 0));
  }

  function fractionLeft(state, now) {
    return remainingMs(state, now) / COUNTDOWN_MS;
  }

  function visualPhase(state, now) {
    if (!state || state.phase === "idle") return "idle";
    if (state.phase === "recovered") return "ok";
    if (state.phase === "lost") return "lost";
    if (state.reducedMotion) return "reduced";
    return fractionLeft(state, now) <= URGENT_AT ? "urgent" : "countdown";
  }

  function trigger(state, ctx, now) {
    state = state || idleState();
    now = now || 0;
    if (state.phase === "countdown") return follow(state, ctx, now);
    if (state.phase === "recovered" || state.phase === "lost") return state;
    if (!canTrigger(ctx)) return state;
    return {
      phase: "countdown",
      startedAt: now,
      endsAt: now + COUNTDOWN_MS,
      combo: Math.max(1, Math.round(Number(ctx.combo) || 1)),
      tabId: ctx.tabId == null ? null : ctx.tabId,
      url: ctx.url || "",
      workTabId: ctx.workTabId == null ? null : ctx.workTabId,
      recoveredAt: 0,
      lostAt: 0,
      reducedMotion: ctx.reducedMotion === true,
      reason: ctx.reason || ""
    };
  }

  function follow(state, tab, now) {
    state = state || idleState();
    tab = tab || {};
    now = now || 0;
    if (state.phase !== "countdown") return state;
    if (now >= state.endsAt) return lose(state, now);
    if (tab.work === true) return recover(state, tab, now);
    return Object.assign({}, state, {
      tabId: tab.tabId == null ? state.tabId : tab.tabId,
      url: tab.url || state.url
    });
  }

  function recover(state, tab, now) {
    state = state || idleState();
    if (state.phase !== "countdown") return state;
    now = now || 0;
    if (now >= state.endsAt) return lose(state, now);
    tab = tab || {};
    return Object.assign({}, state, {
      phase: "recovered",
      recoveredAt: now,
      tabId: tab.tabId == null ? state.tabId : tab.tabId,
      url: tab.url || state.url
    });
  }

  function lose(state, now) {
    state = state || idleState();
    if (state.phase !== "countdown") return state;
    return Object.assign({}, state, {
      phase: "lost",
      lostAt: now || 0,
      endsAt: now || state.endsAt
    });
  }

  function tick(state, now) {
    state = state || idleState();
    now = now || 0;
    if (state.phase === "countdown" && now >= state.endsAt) return lose(state, now);
    if (state.phase === "recovered" && now >= (state.recoveredAt || 0) + RECOVER_MS + FADE_MS) return idleState();
    if (state.phase === "lost" && now >= (state.lostAt || 0) + LOST_AUTO_MS) return idleState();
    return state;
  }

  function dismissLost(state, now) {
    state = state || idleState();
    now = now || 0;
    if (state.phase !== "lost") return state;
    if (now < (state.lostAt || 0) + LOST_DISMISS_MS) return state;
    return idleState();
  }

  function snapshot(state, now) {
    state = state || idleState();
    now = now || 0;
    const live = tick(state, now);
    const frac = live.phase === "countdown" ? fractionLeft(live, now) : (live.phase === "recovered" ? 1 : 0);
    return {
      phase: live.phase,
      visual: visualPhase(live, now),
      remainingMs: remainingMs(live, now),
      fraction: frac,
      combo: live.combo || 0,
      tabId: live.tabId,
      url: live.url,
      workTabId: live.workTabId,
      reducedMotion: !!live.reducedMotion,
      capturing: live.phase === "lost",
      dismissReady: live.phase === "lost" && now >= (live.lostAt || 0) + LOST_DISMISS_MS,
      followup: live.phase === "lost" && now >= (live.lostAt || 0) + LOST_FOLLOW_MS,
      urgent: live.phase === "countdown" && frac <= URGENT_AT,
      fadeMs: FADE_MS,
      lostAt: live.lostAt || 0,
      recoveredAt: live.recoveredAt || 0
    };
  }

  const api = {
    COUNTDOWN_MS, URGENT_AT, RECOVER_MS, LOST_FOLLOW_MS, LOST_DISMISS_MS, LOST_AUTO_MS, FADE_MS,
    idleState, canTrigger, remainingMs, fractionLeft, visualPhase,
    trigger, follow, recover, lose, tick, dismissLost, snapshot
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.LumiGamerOverlayLogic = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
