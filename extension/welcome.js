"use strict";
/* The popup before Lumi is set up: one button opens the welcome interview. */
(function () {
  const api = globalThis.browser || globalThis.chrome;
  document.getElementById("start").addEventListener("click", async () => {
    try {
      const url = api.runtime.getURL("onboarding.html");
      const tabs = await api.tabs.query({ url });
      if (tabs && tabs.length) await api.tabs.update(tabs[0].id, { active: true });
      else await api.tabs.create({ url });
    } catch (e) { window.open("onboarding.html", "_blank"); }
    window.close();
  });
  document.getElementById("start").focus();
})();
