"use strict";
/* Settings switch to the vacation palette while a vacation runs. */
(() => {
  const api = globalThis.browser;
  if (!api || !api.runtime || !document.body) return;
  /* A session-style countdown under the title while a vacation runs. */
  let endsAt = 0, ticker = 0;
  function clock(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const two = (n) => (n < 10 ? "0" : "") + n;
    return (h ? h + ":" + two(m) : String(m)) + ":" + two(sec);
  }
  function timerEl() {
    let el = document.getElementById("vacation-left");
    if (!el) {
      el = document.createElement("p");
      el.id = "vacation-left";
      el.className = "clock vacation-left";
      el.setAttribute("aria-live", "off");
      const session = document.getElementById("clock");
      const h1 = document.querySelector("h1");
      if (session && session.parentNode) session.parentNode.insertBefore(el, session.nextSibling);
      else if (h1 && h1.parentNode) h1.parentNode.insertBefore(el, h1.nextSibling);
      else document.body.insertBefore(el, document.body.firstChild);
    }
    return el;
  }
  function tick() {
    const left = endsAt - Date.now();
    const el = timerEl();
    if (!(endsAt > 0) || left <= 0) { el.hidden = true; if (ticker) { clearInterval(ticker); ticker = 0; } if (endsAt > 0) refresh(); endsAt = 0; return; }
    el.hidden = false;
    el.textContent = "Time left on vacation: " + clock(left);
  }
  function apply(on, ends) {
    document.body.classList.toggle("vacation", !!on);
    endsAt = on && ends > 0 ? ends : 0;
    tick();
    if (endsAt && !ticker) ticker = setInterval(tick, 1000);
  }
  function refresh() {
    try {
      api.runtime.sendMessage({ cmd: "vacation-status" })
        .then(r => apply(r && r.vacation && r.vacation.active, r && r.vacation && r.vacation.endsAtMs)).catch(() => {});
    } catch (e) { /* preview */ }
  }
  refresh();
  if (api.storage && api.storage.onChanged && typeof api.storage.onChanged.addListener === "function")
    api.storage.onChanged.addListener((changes, area) => { if (area === "local" && changes.vacation) refresh(); });
})();
