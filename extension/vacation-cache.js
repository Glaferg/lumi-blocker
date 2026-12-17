"use strict";
/* 2.1.9: shown when a vacation starts and Lumi saved distracting tabs that were
 * open when a session started. Restore puts them back; nah leaves them saved. */
(() => {
  const api = globalThis.browser;
  const main = document.getElementById("cover");
  async function leave() {
    main.classList.add("leaving");
    await new Promise(r => setTimeout(r, 450));
    try {
      if (api && api.tabs && typeof api.tabs.getCurrent === "function") {
        const tab = await api.tabs.getCurrent();
        if (tab && Number.isInteger(tab.id)) { await api.tabs.remove(tab.id); return; }
      }
    } catch (err) { /* fall through */ }
    try { globalThis.close(); } catch (err) { /* already gone */ }
  }
  document.getElementById("restore").addEventListener("click", async (e) => {
    e.target.disabled = true;
    try { await api.runtime.sendMessage({ cmd: "restore-distractions" }); } catch (err) { /* keep going */ }
    await leave();
  });
  document.getElementById("nah").addEventListener("click", () => { leave(); });
})();
