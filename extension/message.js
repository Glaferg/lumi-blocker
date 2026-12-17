"use strict";
const DEFAULT_TEXT = "Take a slow breath, close this tab, and step away for a glass of water.";
const DEFAULT_TITLE = "A quiet moment";
const OUTLIER_NOTE = "If this one was fine, it can come back.";
const OUTLIER_DONE = "It's back, and it can stay.";
const OUTLIER_BUTTON = "Not a distraction";

function pageLabel(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const path = !u.pathname || u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, "");
    return host + path;
  } catch (e) { return ""; }
}

(async () => {
  const browserApi = globalThis.browser;
  const el = document.getElementById("msg");
  const params = new URLSearchParams(location.search);
  if (params.get("cover") === "1") {
    const face = document.getElementById("lumi-face");
    face.hidden = false;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "72");
    svg.setAttribute("height", "72");
    svg.setAttribute("viewBox", "0 0 128 128");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = '<circle cx="64" cy="64" r="60" fill="#6A8CAF"/><line x1="44" y1="36" x2="56" y2="56" stroke="#E5E9F0" stroke-width="21" stroke-linecap="round"/><line x1="78" y1="28" x2="89" y2="46" stroke="#E5E9F0" stroke-width="20" stroke-linecap="round"/>';
    face.appendChild(svg);
    el.textContent = "Checking...";
    document.title = "Checking...";
    requestAnimationFrame(() => el.classList.add("shown"));
    const back = params.get("back");
    const coverTab = params.get("tab");
    let backTimer = setTimeout(() => {
      if (back && /^https?:/i.test(back)) location.replace(back);
      else history.back();
    }, 20000);
    /* 2.1.9 Soft-cover mode: the checking cover stays and fades into the
     * "Close this tab" message instead of the tab being closed. */
    let held = false;
    const holdKey = "coverHold:" + coverTab;
    const applyHold = (hold) => {
      if (held || !hold) return;
      held = true;
      clearTimeout(backTimer);
      el.classList.remove("shown");
      face.style.transition = "opacity 600ms ease";
      face.style.opacity = "0";
      el.style.transition = "opacity 600ms ease";
      el.style.opacity = "0";
      setTimeout(() => {
        face.hidden = true;
        el.textContent = DEFAULT_TEXT;
        document.title = DEFAULT_TITLE;
        el.style.transition = "";
        el.classList.remove("shown");
        void el.offsetWidth;
        el.classList.add("shown");
        el.style.opacity = "";
        const box = document.getElementById("outlier");
        if (hold.button && back && /^https?:/i.test(back) && box) {
          document.getElementById("outlier-note").textContent = OUTLIER_NOTE;
          const actions = document.getElementById("outlier-actions");
          actions.textContent = "";
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = OUTLIER_BUTTON;
          const where = pageLabel(back);
          if (where) {
            const cap = document.createElement("span");
            cap.className = "where";
            cap.textContent = where;
            button.appendChild(cap);
          }
          button.addEventListener("click", async () => {
            button.disabled = true;
            document.getElementById("outlier-note").textContent = "OK";
            await new Promise(resolve => setTimeout(resolve, 700));
            let ok = true;
            try {
              const r = await browserApi.runtime.sendMessage({ cmd: "not-distraction", url: back, sameTab: false, liftCover: true });
              ok = !!(r && r.ok);
            } catch (e) { ok = false; }
            if (!ok) { button.disabled = false; return; }
            document.getElementById("outlier-note").textContent = OUTLIER_DONE;
            button.remove();
          });
          actions.appendChild(button);
          box.hidden = false;
          requestAnimationFrame(() => box.classList.add("shown"));
        }
      }, 600);
    };
    if (browserApi && browserApi.storage) {
      browserApi.storage.local.get(holdKey).then(r => applyHold(r && r[holdKey])).catch(() => {});
      if (browserApi.storage.onChanged) {
        browserApi.storage.onChanged.addListener((changes, area) => {
          if (area === "local" && changes[holdKey]) applyHold(changes[holdKey].newValue);
        });
      }
    }
    return;
  }
  const tab = params.get("tab");
  let data = null;
  try {
    if (browserApi && browserApi.storage) {
      const k = "msg:" + tab;
      data = (await browserApi.storage.local.get(k))[k];
    }
  } catch (e) { /* fall back to the defaults */ }
  const text = data && typeof data.text === "string" && data.text.trim() ? data.text : DEFAULT_TEXT;
  // textContent only: Lumi's text is never parsed as HTML.
  el.textContent = text;
  document.title = data && data.title ? data.title : DEFAULT_TITLE;
  // 1.9.2.0: the check-in strike interrupt uses the soft blue accent line.
  if (data && data.tone === "blue") document.documentElement.classList.add("tone-blue");
  const pages = params.getAll("back").filter(u => /^https?:/i.test(u)).slice(0, 5);
  const box = document.getElementById("outlier");
  if (pages.length && box) {
    document.getElementById("outlier-note").textContent = OUTLIER_NOTE;
    const actions = document.getElementById("outlier-actions");
    for (const url of pages) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = OUTLIER_BUTTON;
      const where = pageLabel(url);
      if (where) {
        const cap = document.createElement("span");
        cap.className = "where";
        cap.textContent = where;
        button.appendChild(cap);
      }
      button.addEventListener("click", async () => {
        button.disabled = true;
        const note = document.getElementById("outlier-note");
        if (note) note.textContent = "OK";
        await new Promise(resolve => setTimeout(resolve, 700));
        let ok = true;
        if (browserApi && browserApi.runtime && browserApi.runtime.sendMessage) {
          try {
            const r = await browserApi.runtime.sendMessage({ cmd: "not-distraction", url, sameTab: true });
            ok = !!(r && r.ok);
          } catch (e) { ok = false; }
        }
        if (!ok) { button.disabled = false; return; }
        document.getElementById("outlier-note").textContent = OUTLIER_DONE;
        button.remove();
      });
      actions.appendChild(button);
    }
    box.hidden = false;
  }
  requestAnimationFrame(() => {
    el.classList.add("shown");
    if (box && !box.hidden) box.classList.add("shown");
  });
})();
