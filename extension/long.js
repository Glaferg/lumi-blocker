"use strict";
(async () => {
  const browserApi = globalThis.browser;
  const keep = document.getElementById("keep");
  let pending = null;
  try {
    if (browserApi && browserApi.runtime) pending = await browserApi.runtime.sendMessage({ cmd: "long-pending" });
  } catch (e) { pending = null; }
  const ms = pending && Number(pending.ms);
  const W = globalThis.WatchLogic;
  const vacation = !!(pending && pending.kind === "vacation");
  if (vacation) {
    // Phase 2 colors: sky-blue buttons, red (resting) Lumi.
    document.body.classList.add("vac-ask");
    document.title = "That's kind of a long vacation";
    const v = W.longVacationLabels(ms || 0);
    document.getElementById("ask").textContent = v.title;
    document.getElementById("note").textContent = "A long break is lovely, but it's easy to drift. Maybe start with an hour?";
    document.getElementById("drop").textContent = v.drop;
    document.getElementById("cap").textContent = v.cap;
    keep.textContent = v.keep;
    if (v.hideCap) document.getElementById("cap").hidden = true;
    const mark = document.getElementById("mark");
    mark.src = "icons/resting-128.png";
    mark.hidden = false;
  }
  const labels = vacation ? null : (W && W.longWorkLabels ? W.longWorkLabels(ms || 0) : null);
  if (vacation) { /* labels set above */ } else if (labels) {
    keep.textContent = labels.keep;
    if (labels.hideCap) {
      const cap = document.getElementById("cap");
      if (cap) cap.hidden = true;
    }
  } else keep.textContent = "Work " + (W ? W.formatDurationShort(ms || 0) : "");
  document.querySelector(".actions").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-choice]");
    if (!btn || !browserApi || !browserApi.runtime || btn.disabled) return;
    document.querySelectorAll("button").forEach(b => { b.disabled = true; });
    if (btn.dataset.auto) { try { await browserApi.runtime.sendMessage({ cmd: "autopilot-ensure" }); } catch (err) { /* block still starts */ } }
    const note = document.getElementById("note");
    if (vacation && btn.dataset.choice !== "drop") {
      // Same ~700 ms crossfade into the vacation palette before the page closes.
      document.body.classList.add("vacation");
      const mark = document.getElementById("mark");
      if (mark) mark.src = "icons/vacation-128.png";
      if (note) note.textContent = "Have some fun, check-ins disabled!";
      await new Promise(r => setTimeout(r, 750));
    } else if (note) note.textContent = "OK";
    try {
      const r = await browserApi.runtime.sendMessage({ cmd: "long-choice", choice: btn.dataset.choice });
      if (r && r.error && note) note.textContent = r.error;
    } catch (err) {
      if (note) note.textContent = "That didn't start. Try again from the popup.";
    }
  });
})();
