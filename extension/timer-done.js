"use strict";
(() => {
  const api = globalThis.browser;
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
