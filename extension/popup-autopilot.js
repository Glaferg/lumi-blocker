"use strict";
/* Autopilot card in the popup (quiet mode's pause button). Hidden unless a break is offered or running. */
(function () {
  const api = typeof browser !== "undefined" ? browser : chrome;
  const C = globalThis.AutopilotCopy;
  const box = document.getElementById("autopilot");
  if (!box || !C) return;
  async function render() {
    let st = null;
    try { st = await api.runtime.sendMessage({ cmd: "autopilot-status" }); } catch (e) { st = null; }
    const offer = !!(st && st.pending), onBreak = !!(st && st.onBreak);
    box.hidden = !(offer || onBreak);
    if (box.hidden) return;
    const rhythm = !!(st && (st.style === "rhythm" || (st.plan && st.plan.source === "fixed")));
    document.getElementById("ap-text").textContent = onBreak ? C.popupOnBreak : (rhythm ? C.popupOfferRhythm : C.popupOffer);
    const take = document.getElementById("ap-take"), skip = document.getElementById("ap-skip");
    take.hidden = !offer; skip.textContent = onBreak ? "I'm back" : C.skip;
    if (offer && st.plan) take.textContent = C.take(st.plan.rest);
  }
  document.getElementById("ap-take").addEventListener("click", async () => { await api.runtime.sendMessage({ cmd: "autopilot-take-break" }); render(); });
  document.getElementById("ap-skip").addEventListener("click", async () => {
    const st = await api.runtime.sendMessage({ cmd: "autopilot-status" }).catch(() => null);
    await api.runtime.sendMessage({ cmd: st && st.onBreak ? "autopilot-end-break" : "autopilot-skip" });
    render();
  });
  render();

  /* Gamer corner (only with the Gamer mood): combo on top, fp below. Zen lives in Settings only. */
  const fmt = n => Number(n || 0).toLocaleString("en-US");
  async function renderMoods() {
    let st = null, mo = null;
    try { st = await api.runtime.sendMessage({ cmd: "autopilot-status" }); mo = await api.runtime.sendMessage({ cmd: "autopilot-moods" }); } catch (e) { return; }
    const mk = document.getElementById("mark");
    if (mk && st && st.running && (st.pending || st.onBreak)) mk.src = "icons/paused-32.png";   // paused Lumi during a break offer or break
    const bn = document.getElementById("break-now");
    if (bn) bn.hidden = !(st && st.running && !st.onBreak && st.mode !== "off" && mo && (mo.effective.autopilot || mo.effective.budget));
    const gp = document.getElementById("gamer-panel");
    if (gp) {
      const g = st && st.gamer;
      gp.hidden = !g;
      // While the beat in progress is a Boo, the whole corner hides but keeps its two rows, so the buttons don't jump.
      gp.classList.toggle("boo-hide", !!(g && g.booNow));
      if (g) {
        const WORDS = { perfect: "PERFECT!", streak: "PERFECT!", good: "GOOD!", ok: "OK", boo: "BOO" };
        const last = g.last === "pending" && g.stretch ? g.stretch.judgment : g.last;
        const el = document.getElementById("g-combo");
        el.textContent = "";
        if (!WORDS[last]) el.textContent = "Start a combo!";
        else {
          const w = document.createElement("span");
          w.className = "g-judge j-" + (last === "streak" ? "perfect" : last);
          w.textContent = WORDS[last];
          el.appendChild(w);
          if (g.combo && g.full !== false) { const c = document.createElement("span"); c.className = "g-x"; c.textContent = " x" + g.combo; el.appendChild(c); }
        }
        document.getElementById("g-fp").textContent = fmt(g.fp) + " fp";
      }
    }
  }
  const bn = document.getElementById("break-now");
  if (bn) bn.addEventListener("click", async () => {
    bn.disabled = true;
    try { await api.runtime.sendMessage({ cmd: "autopilot-break-early" }); } catch (e) { /* ignore */ }
    bn.disabled = false;
    renderMoods(); render();
  });
  renderMoods();
  setInterval(() => { render(); renderMoods(); }, 1000);
})();
