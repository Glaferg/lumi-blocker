"use strict";
(async () => {
  const browserApi = globalThis.browser;
  const params = new URLSearchParams(location.search);
  const tab = params.get("tab");
  document.querySelector(".actions").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-answer]");
    if (!btn) return;
    btn.disabled = true;
    const answer = btn.dataset.answer;
    if (browserApi && browserApi.runtime) {
      try { await browserApi.runtime.sendMessage({ cmd: "checkin-answer", answer: answer, tab: tab }); }
      catch (err) { btn.disabled = false; }
    }
  });
})();
