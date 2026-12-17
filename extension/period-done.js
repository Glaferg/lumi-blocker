"use strict";
/* End-of-period screens: Gamer, then (later) Budget, then Stats. One screen at a time;
 * Gamer reveals frequency, then the grade, then the bonus, then Continue. */
(async () => {
  const api = globalThis.browser;
  const M = globalThis.LumiMoods;
  const $ = id => document.getElementById(id);
  let s = null;
  try { s = await api.runtime.sendMessage({ cmd: "autopilot-period" }); } catch (e) { s = null; }
  const chain = (s && s.chain) || [];
  let idx = -1, groups = [], step = 0, timer = null;
  const fmt = n => Number(n || 0).toLocaleString("en-US");

  function fillGamer() {
    for (const k of ["perfect", "streak", "good", "ok", "boo"]) $("n-" + k).textContent = s.counts[k] || 0;
    const g = $("grade");
    g.textContent = s.grade; g.className = "grade g-" + s.grade.replace("+", "plus");
    $("encourage").textContent = s.encouragement;
    $("best").textContent = s.bestLine || ("First " + s.label + " on the board.");
    $("best").classList.toggle("won", !!s.bestTier);
    const ph = $("paper-hint");
    if (ph) { ph.hidden = !s.paperHint; ph.textContent = s.paperHint || ""; }
    const b = s.bonus;
    if (!b.breaks) $("bonus-group").remove();
    else if (b.allPerfect) {
      $("bonus").classList.add("all");
      $("bonus-text").textContent = "BONUS: ALL BREAKS PERFECT!!";
      $("bonus-fp").textContent = "+" + fmt(b.fp) + " fp";
      $("bonus-extra").hidden = false; $("bonus-extra").textContent = "+" + b.extra;
    } else {
      $("bonus-text").textContent = "BONUS: " + b.perfect + " perfect break" + (b.perfect === 1 ? "" : "s");
      $("bonus-fp").textContent = "+" + fmt(b.fp) + " fp";
    }
    $("total").textContent = "+" + fmt(s.total) + " fp";
  }
  function fillStats() {
    $("s-focus").textContent = "About " + s.focusedMin + " focused minutes";
    $("s-breaks").textContent = s.bonus.breaks === 1 ? "1 break taken" : s.bonus.breaks + " breaks taken";
    $("s-caught").textContent = s.attempts === 1 ? "1 distraction caught" : s.attempts + " distractions caught";
  }
  function reveal() {
    if (step >= groups.length) return;
    groups[step].classList.add("shown"); step++;
    clearTimeout(timer);
    if (step < groups.length) timer = setTimeout(reveal, 1100);
  }
  function next() {
    document.querySelectorAll(".screen").forEach(el => { el.hidden = true; });
    idx++;
    if (idx >= chain.length) { close(); return; }
    const scr = $(chain[idx]);
    if (!scr) return next();
    if (chain[idx] === "gamer") fillGamer();
    if (chain[idx] === "stats") fillStats();
    scr.hidden = false;
    groups = [...scr.querySelectorAll(".group")]; step = 0;
    if (groups.length) setTimeout(reveal, 400);
  }
  async function close() {
    try { const t = await api.tabs.getCurrent(); if (t) { await api.tabs.remove(t.id); return; } } catch (e) { /* fall through */ }
    try { globalThis.close(); } catch (e) { /* gone */ }
  }
  document.addEventListener("click", e => {
    if (e.target.closest(".next")) { next(); return; }
    if (step < groups.length) reveal();
  });
  document.addEventListener("keydown", e => {
    if (e.code !== "Space") return;
    e.preventDefault();
    if (step < groups.length) reveal(); else next();
  });
  try {
    const r = await api.runtime.sendMessage({ cmd: "autopilot-rate-get" });
    if (r && r.on) {
      $("rate").hidden = false;
      $("rate").addEventListener("click", async e => {
        const b = e.target.closest("[data-rate]");
        if (!b) return;
        e.stopPropagation();
        $("rate").querySelectorAll("[data-rate]").forEach(x => { x.classList.toggle("picked", x === b); x.setAttribute("aria-pressed", x === b ? "true" : "false"); });
        try { await api.runtime.sendMessage({ cmd: "autopilot-rate", at: s && s.at, rating: Number(b.dataset.rate) }); } catch (x) { /* ignore */ }
        $("rate-thanks").hidden = false;
      });
    }
  } catch (e) { /* no rating */ }
  if (!s || !chain.length) { close(); return; }
  next();
})();
