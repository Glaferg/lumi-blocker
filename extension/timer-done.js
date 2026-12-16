"use strict";
(() => {
  const api = globalThis.browser;
  /* 2.1.9: Restore distracting tabs, shown only when Lumi saved some. */
  const restore = document.getElementById("restore-tabs");
  (async () => {
    try {
      const st = await api.runtime.sendMessage({ cmd: "distraction-cache-status" });
      if (st && st.count > 0) restore.hidden = false;
    } catch (err) { /* stays hidden */ }
  })();
  restore.addEventListener("click", async () => {
    restore.disabled = true;
    let r = null;
    try { r = await api.runtime.sendMessage({ cmd: "restore-distractions" }); } catch (err) { r = null; }
    if (r && r.ok) restore.hidden = true;
    else restore.disabled = false;
  });
  document.getElementById("ok").addEventListener("click", async () => {
    try {
      if (api && api.tabs && typeof api.tabs.getCurrent === "function") {
        const tab = await api.tabs.getCurrent();
        if (tab && Number.isInteger(tab.id)) { await api.tabs.remove(tab.id); return; }
      }
    } catch (err) { /* fall through */ }
    try { globalThis.close(); } catch (err) { /* already gone */ }
  });
})();
