"use strict";
(() => {
  const api = globalThis.browser;
  const reduce = globalThis.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const settle = () => { if (document.body) document.body.classList.add("settled"); };
  if (reduce) settle();
  else {
    const raf = globalThis.requestAnimationFrame || (fn => setTimeout(fn, 16));
    raf(() => raf(settle));
  }
  const CMD = { close: "vacation-close-distractions", session: "help-focus" };
  document.querySelector("main .actions").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn || btn.classList.contains("done")) return;
    const act = btn.dataset.act;
    if (act === "ok") {
      try {
        if (api && api.tabs && typeof api.tabs.getCurrent === "function") {
          const tab = await api.tabs.getCurrent();
          if (tab && Number.isInteger(tab.id)) { await api.tabs.remove(tab.id); return; }
        }
      } catch (err) { /* fall through to window.close */ }
      try { globalThis.close(); } catch (err) { /* already gone */ }
      return;
    }
    let ok = true;
    const label = btn.textContent;
    const slow = act === "close";
    if (slow) {
      // Checking open tabs can take a while: grey it out and say so.
      btn.textContent = "Working…";
      btn.classList.add("done", "working");
      btn.disabled = true;
    }
    if (CMD[act] && api && api.runtime) {
      try {
        const r = await api.runtime.sendMessage({ cmd: CMD[act] });
        ok = !(r && r.ok === false);
      } catch (err) { ok = false; }
    }
    if (!ok) {
      if (slow) { btn.textContent = label; btn.classList.remove("done", "working"); btn.disabled = false; }
      return;
    }
    btn.classList.remove("working");
    // A pressed button turns grey and reads "Done!"; the others stay usable.
    btn.textContent = "Done!";
    btn.classList.add("done");
    btn.disabled = true;
  });
})();
