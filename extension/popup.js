"use strict";
function previewApi() {
  let state = { active: false, phase: "resting", level: "balanced", defaultMinutes: 15 };
  const rank = { light: 0, balanced: 1, thorough: 2 };
  return {
    runtime: {
      sendMessage(msg) {
        if (msg.cmd === "start" || msg.cmd === "help-focus" || msg.cmd === "help-focus-tab") {
          state = Object.assign({}, state, { active: true, phase: "watching" });
        } else if (msg.cmd === "set-level") {
          const wait = state.active && rank[msg.level] < rank[state.level];
          if (!wait) state = Object.assign({}, state, { level: msg.level });
          return Promise.resolve({ immediate: !wait, level: state.level });
        } else if (msg.cmd === "im-distracted") {
          return Promise.resolve({ ok: true });
        }
        return Promise.resolve(state);
      },
      openOptionsPage() { window.location.href = "options.html"; }
    }
  };
}
function extensionApi() {
  const c = globalThis.browser || globalThis.chrome;
  if (c && c.runtime && typeof c.runtime.sendMessage === "function") return c;
  return null;
}
const api = extensionApi() || previewApi();
const W = globalThis.WatchLogic;
const DISTRACTED_LABEL = "I'm distracted";
const PROMPT_TITLE = "Site Watched! Start a Session?";

const phaseEl = document.getElementById("phase");
const statusEl = document.getElementById("status");
const hintEl = document.getElementById("hint");
const previewEl = document.getElementById("preview");
const customGo = document.getElementById("custom-go");
const timeInput = document.getElementById("time");
const prompt = document.getElementById("prompt");
const mark = document.getElementById("mark");
let snapshot = { active: false, phase: "resting", level: "balanced" };
/* Vacation: "off", "pick" (choosing a length), or "on". */
let vacMode = "off";
let vacRow = false;
const vacBtn = document.getElementById("take-vacation");
let addedTimer = 0;

function showHint(text) {
  hintEl.hidden = !text;
  hintEl.textContent = text || "";
}

function bodyClass(name, on) {
  const b = typeof document !== "undefined" && document.body;
  if (b && b.classList) b.classList.toggle(name, !!on);
}
function noteVacation(s) {
  if (s && typeof s.vacationRow === "boolean") vacRow = s.vacationRow;
  if (!s || !s.vacation) return;
  const on = !!s.vacation.active;
  if (on) vacMode = "on";
  else if (vacMode === "on") vacMode = "off";
  if (typeof s.vacationRow === "boolean") vacRow = s.vacationRow;
}

function render(s) {
  snapshot = s || snapshot;
  noteVacation(s);
  const phase = snapshot.phase || (snapshot.active ? "watching" : "resting");
  phaseEl.textContent = W.toolbarTitle(phase);
  statusEl.textContent = W.statusLine(phase);
  let active = !!snapshot.active;
  bodyClass("vac-pick", vacMode === "pick");
  bodyClass("vacation", vacMode === "on");
  if (vacBtn) vacBtn.hidden = !(vacRow && vacMode === "off" && !active);
  if (vacMode === "pick") phaseEl.textContent = "Enter Vacation Duration";
  if (vacMode === "on") {
    phaseEl.textContent = "On Vacation";
    statusEl.textContent = "Have some fun, check-ins disabled!";
    active = true;   // time buttons extend the vacation
    prompt.hidden = true;
  }
  document.querySelectorAll("[data-minutes]").forEach(btn => {
    btn.textContent = W.presetLabel(Number(btn.dataset.minutes), active);
  });
  customGo.textContent = W.customButtonLabel(active);
  document.getElementById("distracted").textContent =
    vacMode === "pick" ? "Never mind" : vacMode === "on" ? "Back to Work" : DISTRACTED_LABEL;
  const icon = vacMode === "on" ? "icons/vacation-32.png" : phase === "happy" ? "icons/happy-32.png" : phase === "watching" ? "icons/active-32.png" : "icons/resting-32.png";
  mark.src = icon;
  const level = snapshot.level || "balanced";
  document.getElementById("level-summary").textContent = level.charAt(0).toUpperCase() + level.slice(1);
  const radio = document.querySelector('input[name="level"][value="' + level + '"]');
  if (radio) radio.checked = true;
  renderGemma(level, snapshot.gemma);
  if (snapshot.atCap) showHint("This window is already as long as it can be.");
  else if (snapshot.hint) showHint(snapshot.hint);
}

function renderGemma(level, gemma) {
  const el = document.getElementById("gemma-light");
  if (!el) return;
  const show = level === "thorough";
  el.hidden = !show;
  if (!show) return;
  const blocked = !!(gemma && gemma.blocked);
  const ok = !blocked && !!(gemma && gemma.reachable && gemma.model);
  el.classList.toggle("off", !ok);
  const tip = blocked ? "Gemma blocked (OLLAMA_ORIGINS)" : (ok ? "Gemma connected" : "Gemma not reachable: using Balanced");
  el.title = tip;
  el.setAttribute("aria-label", tip);
}

function parsedCustom() {
  return W.parseDuration(timeInput.value);
}

timeInput.addEventListener("input", () => {
  const p = parsedCustom();
  previewEl.textContent = p.ok ? (p.hint || p.preview) : (timeInput.value.trim() ? p.hint : "");
});

let accessAsked = false;
function loadAccessAsked() {
  const live = extensionApi();
  if (!live || !live.storage || !live.storage.local || typeof live.storage.local.get !== "function") return;
  try {
    const p = live.storage.local.get("accessAsked");
    if (p && typeof p.then === "function") {
      p.then(r => { if (r && r.accessAsked === true) accessAsked = true; }).catch(() => {});
    }
  } catch (e) { /* this popup still asks at most once */ }
}
function rememberAccessAsked() {
  accessAsked = true;
  const live = extensionApi();
  if (!live || !live.storage || !live.storage.local || typeof live.storage.local.set !== "function") return;
  try {
    const p = live.storage.local.set({ accessAsked: true });
    if (p && typeof p.catch === "function") p.catch(() => {});
  } catch (e) { /* the ask is already recorded in this popup */ }
}
loadAccessAsked();
function requestReadingAccess() {
  const plan = W.noteAccessAsk({ asked: accessAsked }, "start");
  if (!plan.ask) return;
  rememberAccessAsked();
  const live = extensionApi();
  if (!live || !live.permissions || typeof live.permissions.request !== "function") return;
  try { live.permissions.request({ origins: ["<all_urls>"] }); } catch (e) { /* still works without it */ }
}

async function vacationStart(msg) {
  const r = await api.runtime.sendMessage(Object.assign({ cmd: "vacation-start" }, msg));
  if (r && (r.longConfirm || r.dropped)) { if (r.dropped) { vacMode = "off"; render(r); } return r; }
  if (r && r.atCap) showHint("That's as long as a vacation can be.");
  else if (r && r.error) showHint(r.error);
  if (r && !r.error) render(r);
  return r;
}

if (vacBtn) vacBtn.addEventListener("click", () => {
  vacMode = "pick";
  showHint("");
  prompt.hidden = true;
  render();
});

document.getElementById("presets").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-minutes]");
  if (!btn) return;
  if (vacMode !== "off") { await vacationStart({ minutes: Number(btn.dataset.minutes) }); return; }
  requestReadingAccess();
  const r = await api.runtime.sendMessage({ cmd: "start", minutes: Number(btn.dataset.minutes), add: true });
  if (r && (r.longConfirm || r.dropped)) return;
  if (r && r.error) showHint(r.error);
  else if (r && r.hint) showHint(r.hint);
  else render(r);
});

document.getElementById("custom").addEventListener("submit", async (e) => {
  e.preventDefault();
  const p = parsedCustom();
  if (!p.ok) { showHint(p.hint); return; }
  if (p.capped) showHint(p.hint);
  if (vacMode !== "off") { await vacationStart({ durationMs: p.ms }); return; }
  const adding = customGo.textContent === "Add time";
  requestReadingAccess();
  const r = await api.runtime.sendMessage({ cmd: "start", durationMs: p.ms, add: true });
  if (r && (r.longConfirm || r.dropped)) return;
  if (r && r.atCap) showHint("This window is already as long as it can be.");
  else if (r && r.error) showHint(r.error);
  if (r && !r.error) render(r);
  if (!(adding && r && !r.error && !r.atCap)) return;
  const restore = p.hint || p.preview || "";
  const note = r.extended ? "Added!" : "Already longer than that";
  previewEl.style.opacity = "0";
  setTimeout(() => {
    previewEl.textContent = note;
    previewEl.style.opacity = "1";
  }, 180);
  clearTimeout(addedTimer);
  addedTimer = setTimeout(() => {
    previewEl.style.opacity = "0";
    setTimeout(() => {
      const again = parsedCustom();
      previewEl.textContent = again.ok ? (again.hint || again.preview) : restore;
      previewEl.style.opacity = "1";
    }, 180);
  }, 2500);
});

document.getElementById("distracted").addEventListener("click", async () => {
  if (vacMode === "pick") { vacMode = "off"; render(); return; }
  if (vacMode === "on") {
    const r = await api.runtime.sendMessage({ cmd: "vacation-end" });
    vacMode = "off";
    render(r);
    return;
  }
  const r = await api.runtime.sendMessage({ cmd: "im-distracted" });
  if (!r || r.ok === false) {
    showHint((r && (r.hint || (r.confirmation && r.confirmation.title))) || "This page doesn't have a site to watch.");
    prompt.hidden = true;
    return;
  }
  if (r.closeTab || (r.confirmation && r.confirmation.title === "OK, blocking!")) {
    prompt.hidden = true;
    showHint("OK, blocking!");
    render(r);
    return;
  }
  document.getElementById("prompt-title").textContent = PROMPT_TITLE;
  document.getElementById("start-default").textContent = "Start a session";
  document.getElementById("dismiss").textContent = "Not now";
  prompt.hidden = false;
  showHint("");
});

document.getElementById("start-default").addEventListener("click", async () => {
  const r = await api.runtime.sendMessage({ cmd: "help-focus-tab" });
  prompt.hidden = true;
  if (r && (r.longConfirm || r.dropped)) return;
  if (r && r.atCap) showHint("This window is already as long as it can be.");
  else if (r && (r.closeTab || (r.confirmation && r.confirmation.title === "OK, blocking!"))) showHint("OK, blocking!");
  else if (r && r.confirmation && r.confirmation.title) showHint(r.confirmation.title);
  if (r && !r.error) render(r);
});

document.getElementById("dismiss").addEventListener("click", () => { prompt.hidden = true; });

document.getElementById("levels").addEventListener("change", async (e) => {
  if (!e.target.value) return;
  const r = await api.runtime.sendMessage({ cmd: "set-level", level: e.target.value });
  const note = document.getElementById("level-note");
  note.textContent = r && r.immediate === false ? "That change waits 15 minutes." : "";
  const s = await api.runtime.sendMessage({ cmd: "popup-status" });
  render(s);
});

document.getElementById("settings").addEventListener("click", () => {
  if (api.runtime.openOptionsPage) api.runtime.openOptionsPage();
});

if (api.runtime.onMessage && typeof api.runtime.onMessage.addListener === "function") {
  api.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.cmd === "watch-status" && msg.status) {
      snapshot = Object.assign({}, snapshot, msg.status);
      render(snapshot);
      return;
    }
    if (msg.cmd !== "gemma-status") return;
    snapshot = Object.assign({}, snapshot, { gemma: msg.gemma });
    renderGemma(snapshot.level, msg.gemma);
  });
}

api.runtime.sendMessage({ cmd: "popup-status" }).then(render).catch(() => showHint("Firefox is still waking up."))
  .finally(() => {
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
    raf(() => raf(() => bodyClass("no-anim", false)));
  });
