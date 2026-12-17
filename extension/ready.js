"use strict";
/* "Ready to start?": work length, the kind of work (last choice preselected), Start. */
(async () => {
  const api = globalThis.browser;
  const $ = id => document.getElementById(id);
  let pend = null, mo = null;
  try { pend = await api.runtime.sendMessage({ cmd: "ready-pending" }); } catch (e) { pend = null; }
  mo = pend;
  const mins = pend && pend.ms ? Math.round(pend.ms / 60000) : 0;
  const plan = mo && mo.plan;
  const len = m => (m >= 60 ? (m % 60 ? Math.floor(m / 60) + " hours " + (m % 60) + " minutes" : (m === 60 ? "1 hour" : m / 60 + " hours")) : m + " minutes");
  $("plan").textContent = plan && mins > plan.work
    ? plan.work + " minutes of focus, then a " + plan.rest + "-minute break"
    : (mins ? len(mins) + " of focus" : "");
  const pills = [...document.querySelectorAll(".pill-choice")];
  function pick(btn, focus) {
    for (const p of pills) { const on = p === btn; p.setAttribute("aria-checked", on ? "true" : "false"); p.tabIndex = on ? 0 : -1; }
    if (focus) btn.focus();
  }
  for (const p of pills) p.addEventListener("click", () => pick(p));
  document.getElementById("types").addEventListener("keydown", e => {
    const i = pills.indexOf(document.activeElement);
    if (i < 0) return;
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault(); pick(pills[(i + d + pills.length) % pills.length], true);
  });
  let last = "screen";
  try { const st = await api.storage.local.get("prefs"); last = (st.prefs && st.prefs.lastWorkType) || "screen"; } catch (e) { /* default */ }
  pick(pills.find(p => p.dataset.type === last) || pills[0]);
  $("start").addEventListener("click", async () => {
    $("start").disabled = true;
    const workType = (document.querySelector('.pill-choice[aria-checked="true"]') || { dataset: {} }).dataset.type || "screen";
    try { await api.runtime.sendMessage({ cmd: "ready-start", workType }); } catch (e) { /* gone */ }
  });
})();
