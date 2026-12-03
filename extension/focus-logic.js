"use strict";
/*
 * Popup, shortcut, and menu actions.
 * Marking adds the site to the blocklist and teaches the profile.
 * During a session it also closes the tab. Help me focus does that and
 * starts or extends the session. Always-allowed, sign-in, and internal
 * pages are left open.
 */
(function (root) {
  const W = (typeof module !== "undefined" && module.exports) ? require("./watch-logic.js") : root.WatchLogic;
  const S = (typeof module !== "undefined" && module.exports) ? require("./similar-logic.js") : root.SimilarLogic;

  function sampleText(data, tab) {
    return S.candidateText(tab && tab.url, tab && tab.title, tab && tab.words);
  }

  function sparedReason(data, url) {
    if (typeof url !== "string" || !/^https?:/i.test(String(url).trim())) return "internal";
    return S.allowReason(data, url);
  }

  function teach(data, profile, tab, host, now) {
    return S.fold(profile, {
      polarity: "distract", text: sampleText(data, tab), vector: tab && tab.vector,
      weight: S.MARK_WEIGHT, host, now, data
    });
  }

  /* Shared by the button, the shortcut, and the menu. Does not change the
   * session's end time. Closes only while a session is already running. */
  function planMark(data, settings, watch, profile, tab, now) {
    const url = tab && tab.url || "";
    const spared = sparedReason(data, url);
    const active = W.isActive(watch, now);
    if (spared) {
      return {
        ok: false, spared: true, closeTab: false, profile, settings, watch,
        hint: spared === "allowlist" || spared === "allowlist (lms)" || spared === "cold turkey"
          ? "This one stays open. It's on the calm list."
          : "This one stays open.",
        confirmation: active ? W.staysOpenConfirmation() : null
      };
    }
    const host = S.hostOf(url);
    if (!host) {
      return { ok: false, hint: "This page doesn't have a site to watch.", profile, settings, watch, closeTab: false };
    }
    const keys = W.markKeys(url);
    if (!keys.length) {
      return {
        ok: false, spared: true, closeTab: false, profile, settings, watch,
        hint: "This one stays open.",
        confirmation: active ? W.staysOpenConfirmation() : null
      };
    }
    const merged = W.mergeSettings(settings, keys, [], undefined);
    let nextWatch = watch;
    if (active) nextWatch = W.growPatterns(watch, keys).state;
    return {
      ok: true, spared: false, host: keys[0], settings: merged.settings, watch: nextWatch,
      profile: teach(data, profile, tab, host, now),
      closeTab: active,
      added: keys.some(k => !((settings && settings.sites) || []).includes(k))
    };
  }

  function planImDistracted(data, settings, watch, profile, tab, now) {
    const plan = planMark(data, settings, watch, profile, tab, now);
    if (!plan.ok) return plan;
    if (plan.closeTab) return Object.assign({}, plan, { prompt: null, confirmation: W.blockingConfirmation() });
    return Object.assign({}, plan, { prompt: W.distractedPrompt(), confirmation: null });
  }

  function planSignal(data, profile, tab, now, settings, watch) {
    const plan = planMark(data, settings, watch, profile, tab, now);
    if (!plan.ok) {
      if (plan.spared) return Object.assign({}, plan, { confirmation: W.staysOpenConfirmation() });
      return plan;
    }
    if (plan.closeTab) return Object.assign({}, plan, { confirmation: W.blockingConfirmation() });
    return Object.assign({}, plan, { confirmation: W.markConfirmation() });
  }

  function planHelpFocusTab(data, settings, watch, profile, prefs, tab, now) {
    const minutes = W.normalizeDefaultMinutes(prefs && prefs.defaultMinutes);
    const url = tab && tab.url || "";
    const spared = sparedReason(data, url);
    let base = settings && Array.isArray(settings.sites) && settings.sites.length
      ? settings
      : W.mergeSettings(settings, (data && data.defaultSites) || [], [], undefined).settings;
    let host = null;
    let learned = profile;
    let closeTab = false;
    if (!spared) {
      const keys = W.markKeys(url);
      host = keys[0] || null;
      if (host) {
        base = W.mergeSettings(base, keys, [], undefined).settings;
        learned = teach(data, profile, tab, S.hostOf(url), now);
        closeTab = true;
      }
    }
    const started = W.planHelpFocus(watch || null, now, minutes, base.sites, {
      similar: base.similar !== false,
      exceptions: base.exceptions || []
    });
    let next = started.state;
    if (host && next && next.patterns && next.patterns.indexOf(host) < 0)
      next = W.growPatterns(next, [host]).state;
    const confirmation = closeTab
      ? W.blockingConfirmation()
      : W.sparedSessionConfirmation(!!started.extended && !started.started);
    return {
      ok: true, spared: !!spared, host, closeTab, settings: base, watch: next, profile: learned,
      started: !!started.started, extended: !!started.extended, atCap: !!started.atCap,
      confirmation
    };
  }

  function planReopen(data, profile, log, tab, now) {
    const host = S.hostOf(tab && tab.url || "");
    const taken = S.takeReopen(log, host, now);
    if (!host || !taken.hit) return { profile, log: taken.log, folded: false };
    const learned = S.fold(profile, {
      polarity: "safe", text: sampleText(data, tab), vector: tab && tab.vector,
      weight: S.MILD_WEIGHT, host, now, data
    });
    return { profile: learned, log: taken.log, folded: true, host };
  }

  function foldClose(data, profile, log, item, now) {
    const host = item.host || S.hostOf(item.url || "");
    if (!host) return { profile, log };
    const text = item.text || S.candidateText(item.url, item.title, item.words);
    const learned = S.fold(profile, {
      polarity: "distract", text, vector: item.vector, weight: S.MARK_WEIGHT, host, now, data
    });
    return { profile: learned, log: S.noteClose(log, host, now), host };
  }

  const api = { planImDistracted, planSignal, planMark, planHelpFocusTab, planReopen, foldClose, sparedReason };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.FocusLogic = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
