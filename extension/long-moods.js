"use strict";
/* Long block warning: Auto-Break when breaks fit this person; Gamer's fp estimate when Gamer is on. */
(async () => {
  const api = globalThis.browser, M = globalThis.LumiMoods;
  if (!api || !M) return;
  let mo = null, pend = null, st = null;
  try {
    mo = await api.runtime.sendMessage({ cmd: "autopilot-moods" });
    pend = await api.runtime.sendMessage({ cmd: "long-pending" });
    st = await api.runtime.sendMessage({ cmd: "autopilot-status" });
  } catch (e) { return; }
  if (!mo || (pend && pend.kind === "vacation")) return;
  const zenOff = mo.moods.zen && !mo.moods.zenKeepAutopilot;
  if (mo.breakStyle !== "self" && !zenOff) document.getElementById("autobreak").hidden = false;
  if (mo.effective.gamer && st && st.plan && pend && pend.ms) {
    const est = M.estimateFp(pend.ms / 60000, st.plan);
    const el = document.getElementById("gamer-est");
    el.textContent = "Big run! Keep the rhythm and this could haul about " + est.toLocaleString("en-US") + " fp.";
    el.hidden = false;
  }
})();
