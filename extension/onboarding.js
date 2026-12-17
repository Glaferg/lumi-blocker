"use strict";
/*
 * Lumi's welcome: a gentle interview, then the settings Lumi would suggest and why,
 * then the history sorter, then (when it fits) the Thorough helper. One calm screen at
 * a time. Everything stays in this browser.
 */
(function () {
  const api = globalThis.browser || globalThis.chrome;
  const O = globalThis.OnboardingLogic;
  const $ = id => document.getElementById(id);
  const heading = $("heading"), sub = $("sub"), body = $("body"), reply = $("reply"), actions = $("actions"), hint = $("hint"), dots = $("dots"), links = $("links"), stage = $("stage");

  let answers = {};
  let screen = "welcome";
  let final = null;          // settings as the person adjusts them
  let starterTicks = null;   // Set of hosts ticked on the review screen
  let cardIndex = 0;
  let state = null;
  let busy = false;

  function send(msg) { return api.runtime.sendMessage(msg); }
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function clear() { body.textContent = ""; actions.textContent = ""; links.textContent = ""; reply.hidden = true; reply.textContent = ""; sub.textContent = ""; sub.hidden = true; hint.textContent = ""; }
  function lines(list, mute) { list.forEach((t, i) => { const p = el("p", "line" + (mute && mute.indexOf(i) >= 0 ? " mute" : ""), t); p.style.opacity = "1"; p.style.animationDelay = (i * 0.2) + "s"; body.appendChild(p); }); }
  function button(label, cls, fn, id) { const b = el("button", "btn " + (cls || ""), label); b.type = "button"; if (id) b.id = id; b.addEventListener("click", fn); actions.appendChild(b); return b; }
  function link(label, fn, id) { const a = el("button", "", label); a.type = "button"; if (id) a.id = id; a.addEventListener("click", fn); links.appendChild(a); return a; }
  function setDots(n, total) { dots.textContent = ""; for (let i = 0; i < total; i++) dots.appendChild(el("i", i <= n ? "on" : "")); }
  function focusStage() { try { stage.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  function lumi(name) { $("lumi-img").src = "icons/lumi-" + name + ".svg"; }

  /* ---------- welcome ---------- */
  function showWelcome() {
    screen = "welcome"; clear(); lumi("active");
    const c = O.COPY.privacy;
    heading.textContent = c.heading;
    lines(c.lines, [0]);
    const big = el("p", "big fade", c.big); big.style.animationDelay = "1.4s"; big.id = "big";
    body.appendChild(big);
    button(O.COPY.next, "", showIntro, "go");
    link(O.COPY.skip, skipInterview, "skip-all");
    dots.textContent = "";
    $("go").focus();
  }
  function showIntro() {
    screen = "intro"; clear(); lumi("happy");
    const c = O.COPY.intro;
    heading.textContent = c.heading;
    lines(c.lines);
    hint.textContent = O.COPY.welcomeHint;
    button(O.COPY.go, "", () => nextFrom(null), "go");
    link(O.COPY.back, showWelcome, "back");
    link(O.COPY.skip, skipInterview, "skip-all");
    dots.textContent = "";
    $("go").focus();
  }

  /* ---------- questions ---------- */
  function visibleIds() { return O.visibleQuestions(answers).map(q => q.id); }
  function showQuestion(id) {
    screen = id; clear(); lumi("active");
    const q = O.questionById(id);
    heading.textContent = O.render(q.prompt, answers);
    if (q.sub) { sub.textContent = q.sub; sub.hidden = false; }
    const group = el("div", "options");
    group.setAttribute("role", q.kind === "multi" ? "group" : "radiogroup");
    group.setAttribute("aria-label", q.prompt);
    q.options.forEach((o, i) => {
      const b = el("button", "opt");
      b.type = "button"; b.dataset.id = o.id;
      b.setAttribute("role", q.kind === "multi" ? "checkbox" : "radio");
      b.appendChild(el("span", "num", String(i + 1)));
      b.appendChild(el("span", "", O.render(o.label, answers)));
      b.addEventListener("click", () => choose(q, o.id));
      group.appendChild(b);
    });
    body.appendChild(group);
    const ids = visibleIds();
    setDots(ids.indexOf(id), ids.length);
    paintChoice(q);
    const cont = button(O.COPY.next, "", () => advance(q), "continue");
    cont.disabled = !hasAnswer(q);
    link(O.COPY.back, goBack, "back");
    link(O.COPY.notSure, () => { delete answers[q.id]; save(); nextFrom(q.id); }, "not-sure");
    link(O.COPY.skip, skipInterview, "skip-all");
    hint.textContent = "Press 1 to " + q.options.length + " to choose, Enter to continue.";
    focusStage();
  }
  function hasAnswer(q) { const v = answers[q.id]; return q.kind === "multi" ? Array.isArray(v) && v.length > 0 : !!v; }
  function paintChoice(q) {
    for (const b of body.querySelectorAll(".opt")) {
      const v = answers[q.id];
      const on = q.kind === "multi" ? (v || []).indexOf(b.dataset.id) >= 0 : v === b.dataset.id;
      b.setAttribute("aria-checked", on ? "true" : "false");
    }
    const c = $("continue"); if (c) c.disabled = !hasAnswer(q);
  }
  function choose(q, optId) {
    const o = O.optionOf(q, optId);
    if (q.kind === "multi") {
      let cur = (answers[q.id] || []).slice();
      if (o.exclusive) cur = cur.indexOf(optId) >= 0 ? [] : [optId];
      else {
        cur = cur.filter(x => !(O.optionOf(q, x) || {}).exclusive);
        const i = cur.indexOf(optId); if (i >= 0) cur.splice(i, 1); else cur.push(optId);
      }
      answers[q.id] = cur;
      reply.textContent = cur.length ? (cur.length === 1 && cur[0] === "unsure" ? q.replyNone : q.reply) : "";
    } else {
      answers[q.id] = optId;
      reply.textContent = O.render(o.reply || "", answers);
    }
    reply.hidden = !reply.textContent;
    reply.style.animation = "none"; void reply.offsetWidth; reply.style.animation = "";
    paintChoice(q);
    save();
  }
  function save() { try { send({ cmd: "onboarding-save", answers, step: screen }); } catch (e) { /* ignore */ } }
  function advance(q) { if (hasAnswer(q)) nextFrom(q.id); }
  function nextFrom(id) {
    const nxt = O.nextQuestionId(answers, id);
    if (nxt) showQuestion(nxt); else startReview();
  }
  function goBack() {
    const prev = O.prevQuestionId(answers, screen);
    if (prev) showQuestion(prev); else showIntro();
  }
  async function skipInterview() {
    answers = {};
    final = O.settingsFor(answers);
    starterTicks = new Set();
    await applyAll(true);
    goSorter();
  }

  /* ---------- review ---------- */
  function startReview() {
    final = O.settingsFor(answers);
    const listed = (state && state.settings && state.settings.sites) || [];
    starterTicks = new Set(O.starterSites(answers, listed).filter(s => s.preselected).map(s => s.host));
    cardIndex = -1;
    showReviewIntro();
  }
  function showReviewIntro() {
    screen = "review-intro"; clear(); lumi("happy");
    heading.textContent = O.COPY.reviewIntro[0];
    lines(O.COPY.reviewIntro.slice(1));
    dots.textContent = "";
    button(O.COPY.next, "", () => { cardIndex = 0; showCard(); }, "continue");
    link(O.COPY.back, () => showQuestion(visibleIds()[visibleIds().length - 1]), "back");
    $("continue").focus();
  }
  function cards() { return O.reviewCards(answers, final); }
  function showCard(editing) {
    const list = cards();
    if (cardIndex >= list.length) return finishReview();
    const c = list[cardIndex];
    screen = "card:" + c.id; clear(); lumi("happy");
    heading.textContent = c.lines[0];
    sub.hidden = true;
    c.lines.slice(1).forEach(t => body.appendChild(el("p", "line", t)).style.animationDelay = "0s");
    setDots(cardIndex, list.length);
    if (editing) editor(c);
    if (c.id === "sites" && !editing) siteTicks();
    button(O.COPY.good, "", () => { cardIndex++; showCard(); }, "good");
    if (c.control !== "sites") button(O.COPY.change, "quiet", () => showCard(true), "change");
    link(O.COPY.back, () => { if (cardIndex > 0) { cardIndex--; showCard(); } else showReviewIntro(); }, "back");
    hint.textContent = "Press Enter for \"" + O.COPY.good + "\".";
    focusStage();
  }
  function chips(values, current, fmt, onPick) {
    const row = el("div", "row");
    for (const v of values) {
      const b = el("button", "chip", fmt(v)); b.type = "button"; b.setAttribute("aria-pressed", v === current ? "true" : "false");
      b.addEventListener("click", () => { onPick(v); showCard(true); });
      row.appendChild(b);
    }
    return row;
  }
  function editor(c) {
    const p = el("div", "panel");
    if (c.control === "minutes") {
      p.appendChild(chips([10, 15, 25, 45, 60, 90], final.defaultMinutes, v => v + " min", v => { final.defaultMinutes = v; }));
    } else if (c.control === "close") {
      p.appendChild(chips(["close", "gentle"], final.blockingStrictness, v => v === "close" ? "Close it quietly" : "Show a gentle note first", v => { final.blockingStrictness = v; }));
    } else if (c.control === "tabs") {
      const cur = final.distractingTabAction === "soft" ? "cover" : (final.cacheDistractions ? "save" : "close");
      p.appendChild(chips(["close", "save", "cover"], cur, v => v === "close" ? "Close them" : v === "save" ? "Close and keep for later" : "Cover them, keep tabs open", v => {
        final.distractingTabAction = v === "cover" ? "soft" : "close";
        final.cacheDistractions = v === "save";
      }));
    } else if (c.control === "breaks") {
      p.appendChild(chips(["autopilot", "rhythm", "self"], final.breakStyle, v => v === "autopilot" ? "Suggest them" : v === "rhythm" ? "Steady rhythm" : "My own breaks", v => {
        final.breakStyle = v;
        if (v === "self" && final.moodGamer) final.breakStyle = "autopilot";
        final.autopilotMode = final.breakStyle === "self" ? "off" : (final.moodGamer ? "loud" : "quiet");
      }));
      if (final.breakStyle === "rhythm") {
        p.appendChild(chips([25, 45, 50, 90], final.rhythmWork, v => v + " on", v => { final.rhythmWork = v; }));
        p.appendChild(chips([5, 10, 15, 20], final.rhythmRest, v => v + " off", v => { final.rhythmRest = v; }));
      }
    } else if (c.control === "gamer") {
      p.appendChild(chips([true, false], final.moodGamer, v => v ? "Gamer on" : "Keep it calm", v => {
        final.moodGamer = v;
        if (v && final.autopilotMode === "off") { final.breakStyle = "autopilot"; final.autopilotMode = "quiet"; }
      }));
    } else if (c.control === "checkin") {
      p.appendChild(chips([false, true], final.checkInOn, v => v ? "Check in with me" : "No check-ins", v => { final.checkInOn = v; if (v && !final.checkInMinutes) final.checkInMinutes = 10; }));
      if (final.checkInOn) {
        const r1 = el("div", "row"); r1.appendChild(el("span", "", "Ask after"));
        const sel = el("select"); sel.id = "ci-min";
        for (const m of [5, 10, 15, 20, 30]) { const o = el("option", "", m + " minutes"); o.value = m; if (m === final.checkInMinutes) o.selected = true; sel.appendChild(o); }
        sel.addEventListener("change", () => { final.checkInMinutes = Number(sel.value); showCard(true); });
        r1.appendChild(sel); p.appendChild(r1);
        const r2 = el("div", "row"); r2.appendChild(el("span", "", "Start a session after"));
        const s2 = el("select"); s2.id = "ci-limit";
        for (const [v, t] of [[1, "1 check-in"], [2, "2 check-ins"], [4, "4 check-ins"], [0, "never"]]) { const o = el("option", "", t); o.value = v; if (v === final.strikeLimit) o.selected = true; s2.appendChild(o); }
        s2.addEventListener("change", () => { final.strikeLimit = Number(s2.value); showCard(true); });
        r2.appendChild(s2); p.appendChild(r2);
      }
    } else if (c.control === "extras") {
      for (const [key, text] of [["searchResultsCheckOn", "Look at my searches on this computer"], ["checkBeforeVisit", "Pause a moment before a tempting page"], ["timerDoneInterrupt", "Nudge me to stretch when a session ends"]]) {
        const l = el("label"); const cb = el("input"); cb.type = "checkbox"; cb.checked = !!final[key];
        cb.addEventListener("change", () => { final[key] = cb.checked; });
        l.appendChild(cb); l.appendChild(el("span", "", text)); p.appendChild(l);
      }
    }
    body.appendChild(p);
  }
  function siteTicks() {
    const listed = (state && state.settings && state.settings.sites) || [];
    const sites = O.starterSites(answers, listed);
    const p = el("div", "panel"); p.id = "starter";
    if (!sites.length) { p.appendChild(el("p", "line mute", "Your list already has these.")); body.appendChild(p); return; }
    for (const s of sites) {
      const l = el("label"); const cb = el("input"); cb.type = "checkbox"; cb.value = s.host; cb.checked = starterTicks.has(s.host);
      cb.addEventListener("change", () => { if (cb.checked) starterTicks.add(s.host); else starterTicks.delete(s.host); });
      l.appendChild(cb); l.appendChild(el("span", "", s.host)); p.appendChild(l);
    }
    body.appendChild(p);
  }
  async function finishReview() {
    if (busy) return; busy = true;
    await applyAll(false);
    busy = false;
    screen = "review-done"; clear(); lumi("happy");
    heading.textContent = O.COPY.reviewDone[0];
    lines(O.COPY.reviewDone.slice(1));
    setDots(0, 0);
    button(O.COPY.next, "", goSorter, "continue");
    $("continue").focus();
  }
  async function applyAll(skipped) {
    try {
      await send({ cmd: "onboarding-apply", answers, settings: final, starter: Array.from(starterTicks || []) });
    } catch (e) { /* the page still moves on */ }
  }
  function goSorter() {
    const size = (final && final.sorterDefault) || 100;
    window.location.href = "sorter.html?from=onboarding&size=" + size;
  }

  /* ---------- after the sorter: the Thorough helper, then done ---------- */
  function showThorough() {
    const offer = O.thoroughOffer(answers || {});
    screen = "thorough"; clear(); lumi("happy"); dots.textContent = "";
    const copy = O.COPY.thorough[offer];
    heading.textContent = copy[0];
    const rest = copy.slice(1);
    // last line is "You can always change this later." — also set as hint so it stays visible
    const later = rest.length && rest[rest.length - 1] === O.COPY.thoroughChange;
    lines(later ? rest.slice(0, -1) : rest);
    if (later) hint.textContent = O.COPY.thoroughChange;
    if (offer === "none") { return button(O.COPY.next, "", showDone, "continue"); }
    const unsupported = state && state.platform && ["mac", "win"].indexOf(state.platform) < 0;
    if (unsupported) {
      body.appendChild(el("p", "line mute", O.COPY.thoroughUnavailable));
      return button(O.COPY.next, "", showDone, "continue");
    }
    button(O.COPY.thoroughYes, offer === "recommend" ? "" : "quiet", async () => {
      try { await send({ cmd: "onboarding-finish" }); } catch (e) { /* still go */ }
      const size = (final && final.sorterDefault) || 100;
      window.location.href = "install.html?from=onboarding&next=done&size=" + size;
    }, "thorough-yes");
    button(O.COPY.thoroughNo, offer === "recommend" ? "quiet" : "", () => {
      showDone();
    }, "thorough-no");
  }
  async function showDone() {
    screen = "done"; clear(); lumi("happy");
    heading.textContent = O.COPY.finish[0];
    lines(O.COPY.finish.slice(1));
    try { await send({ cmd: "onboarding-finish" }); } catch (e) { /* ignore */ }
    button("Open Options", "quiet", () => { api.runtime.openOptionsPage(); }, "options");
    button("Close this page", "", closeThisPage, "close");
  }

  /* window.close() is refused once the tab has history (sorter, installer), so close the tab itself. */
  async function closeThisPage() {
    const tabsApi = (globalThis.browser || globalThis.chrome || {}).tabs;
    try {
      const tab = tabsApi && tabsApi.getCurrent ? await tabsApi.getCurrent() : null;
      if (tab && Number.isInteger(tab.id)) { await tabsApi.remove(tab.id); return; }
    } catch (e) { /* fall back */ }
    window.close();
  }

  /* ---------- keys: single-character shortcuts only act while this page has focus ---------- */
  document.addEventListener("keydown", ev => {
    if (ev.altKey || ev.metaKey || ev.ctrlKey || ev.isComposing) return;
    const t = ev.target;
    if (t && (t.tagName === "SELECT" || t.tagName === "INPUT")) return;
    const q = screen && O.questionById(screen);
    if (q && /^[1-9]$/.test(ev.key)) {
      const o = q.options[Number(ev.key) - 1];
      if (o) { ev.preventDefault(); choose(q, o.id); }
      return;
    }
    if (ev.key === "Enter") {
      if (t && t.tagName === "BUTTON" && t.id !== "continue" && t.id !== "go" && t.id !== "good") return;
      const b = $("continue") || $("go") || $("good");
      if (b && !b.disabled) { ev.preventDefault(); b.click(); }
    } else if ((ev.key === "Backspace" || ev.key === "ArrowLeft") && $("back")) {
      ev.preventDefault(); $("back").click();
    }
  });

  async function init() {
    try { state = await send({ cmd: "onboarding-state" }); } catch (e) { state = null; }
    answers = (state && state.setup && state.setup.answers) || {};
    if (location.hash === "#thorough") {
      return showThorough();
    }
    if (location.hash === "#done") {
      return showDone();
    }
    answers = {};
    showWelcome();
  }
  init();
  globalThis.__onboarding = { get answers() { return answers; }, set answers(v) { answers = v || {}; }, get screen() { return screen; }, showThorough: showThorough, setPlatform: function (p) { state = state || {}; state.platform = p; } };
})();
