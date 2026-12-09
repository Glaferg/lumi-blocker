"use strict";
const live = globalThis.browser || globalThis.chrome;
const preview = { level: "balanced" };
const api = (live && live.runtime && typeof live.runtime.sendMessage === "function") ? live : {
  runtime: {
    sendMessage: async (msg) => {
      if (msg && msg.cmd === "set-level") {
        preview.level = msg.level || "balanced";
        return { level: preview.level };
      }
      if (msg && msg.cmd === "popup-status")
        return { level: preview.level, active: false, gemma: { reachable: false, model: "" } };
      return { prefs: { defaultMinutes: 15, level: preview.level }, profile: null, gemma: { reachable: false, model: "" } };
    }
  },
  commands: { getAll: async () => [] }
};

function line(profile) {
  const d = profile && profile.distract ? profile.distract.count || 0 : 0;
  const s = profile && profile.safe ? profile.safe.count || 0 : 0;
  const f = profile && profile.focusSites ? profile.focusSites.length : 0;
  if (!d && !s && !f) return "Nothing learned yet.";
  const bits = [];
  bits.push(d + " distracting " + (d === 1 ? "mark" : "marks"));
  bits.push(s + " gentle " + (s === 1 ? "interrupt" : "interrupts"));
  if (f) bits.push(f + " focus " + (f === 1 ? "site" : "sites"));
  return bits.join(", ") + ".";
}

let bundle = null;
let localProfile = null;
let localSettings = null;
let pendingFile = null;

function inExtension() {
  return !!(live && live.runtime && live.runtime.id && typeof live.runtime.sendMessage === "function");
}

async function loadBundle() {
  if (bundle) return bundle;
  const r = await fetch("profile.json");
  bundle = await r.json();
  return bundle;
}

function showError(text) {
  const el = document.getElementById("cal-error");
  el.hidden = !text;
  el.textContent = text || "";
  document.getElementById("cal-done").hidden = true;
}

function showPreview(view) {
  showError("");
  const box = document.getElementById("cal-preview");
  const body = document.getElementById("cal-preview-body");
  body.textContent = "";
  if (!view || !view.ok) {
    box.hidden = true;
    showError(view && view.error ? view.error : "This file isn't a calibration file.");
    pendingFile = null;
    return;
  }
  for (const lineText of view.lines || []) {
    const p = document.createElement("p");
    p.textContent = lineText;
    body.appendChild(p);
  }
  box.hidden = false;
}

function download(file) {
  const blob = new Blob([JSON.stringify(file, null, 2) + "\n"], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "lumi-calibration.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function renderClock(watch) {
  const el = document.getElementById("clock");
  if (!el) return;
  if (!watch || !watch.active || !watch.endsAtMs) { el.hidden = true; return; }
  const left = Math.max(0, watch.endsAtMs - Date.now());
  const m = Math.floor(left / 60000);
  const sec = Math.floor((left % 60000) / 1000);
  el.hidden = false;
  el.textContent = "Time left in this session: " + m + ":" + String(sec).padStart(2, "0");
}

function countLine(n, one, many, empty) {
  if (!n) return empty;
  return n + (n === 1 ? one : many);
}

function renderOpinion(settings, prefs) {
  const line = document.getElementById("opinion-line");
  const hosts = (settings && settings.lumiOpinion) || [];
  if (line) line.textContent = countLine(hosts.length, " site.", " sites.", "Nothing here yet.");
  const on = document.getElementById("opinion-on");
  if (on && prefs) on.checked = prefs.lumiOpinionOn !== false;
  fillHostList("opinion-list", hosts, async (host) => {
    await api.runtime.sendMessage({ cmd: "remove-opinion", host });
    const again = await api.runtime.sendMessage({ cmd: "get-options" });
    renderOpinion(again && again.settings, again && again.prefs);
    renderAllowed(again && again.settings);
  });
}

function renderAllowed(settings) {
  const line = document.getElementById("allowed-line");
  const hosts = (settings && settings.exceptions) || [];
  if (line) line.textContent = countLine(hosts.length, " site.", " sites.", "Nothing here yet.");
  fillHostList("allowed-list", hosts, async (host) => {
    await api.runtime.sendMessage({ cmd: "remove-exception", host });
    const again = await api.runtime.sendMessage({ cmd: "get-options" });
    renderAllowed(again && again.settings);
  });
}

function fillHostList(id, hosts, onRemove) {
  const list = document.getElementById(id);
  if (!list) return;
  list.textContent = "";
  if (!hosts.length) {
    const li = document.createElement("li");
    li.textContent = "Nothing here yet.";
    list.appendChild(li);
    return;
  }
  for (const host of hosts) {
    const li = document.createElement("li");
    li.textContent = host + " ";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "quiet";
    button.textContent = "Remove";
    button.addEventListener("click", () => onRemove(host));
    li.appendChild(button);
    list.appendChild(li);
  }
}

function setSelect(el, value, label) {
  if (!el) return;
  const v = String(value);
  const opts = el.options;
  let found = false;
  if (opts && opts.length) {
    for (let i = 0; i < opts.length; i++) if (opts[i].value === v) { found = true; break; }
  }
  if (!found && opts) {
    const opt = document.createElement("option");
    opt.value = v;
    opt.textContent = label || v;
    el.appendChild(opt);
  }
  el.value = v;
}

function toggleExtra(id, on) {
  const box = document.getElementById(id);
  if (!box) return;
  const fields = box.querySelectorAll ? box.querySelectorAll("select, input") : [];
  for (const field of fields) field.disabled = !on;
}

function renderInstall(gemma) {
  const btn = document.getElementById("install-thorough");
  if (!btn) return;
  const ready = !!(gemma && gemma.reachable && gemma.model);
  btn.textContent = ready ? "Thorough ready" : "Install Thorough Mode";
  btn.disabled = ready;
  btn.classList.toggle("ready", ready);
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
  const path = document.getElementById("gemma-path");
  if (path) path.textContent = "Gemma path: " + ((gemma && gemma.path) || "extension");
}

function renderExtra(prefs) {
  prefs = prefs || {};
  const strict = document.querySelector('#strictness input[value="' + (prefs.blockingStrictness === "gentle" ? "gentle" : "close") + '"]');
  if (strict) strict.checked = true;
  const check = document.getElementById("checkin-minutes");
  const follow = document.getElementById("follow-minutes");
  const strike = document.getElementById("strike-limit");
  const cover = document.getElementById("cover-on");
  const checkOn = document.getElementById("checkin-on");
  if (cover) cover.checked = prefs.checkBeforeVisit !== false;
  const timerDone = document.getElementById("timer-done-on");
  if (timerDone) timerDone.checked = prefs.timerDoneInterrupt === true;
  const checkInOn = prefs.checkInOn === true || (prefs.checkInOn !== false && Number(prefs.checkInMinutes) > 0);
  if (checkOn) checkOn.checked = checkInOn;
  const checkMins = prefs.checkInMinutes > 0 ? prefs.checkInMinutes : ((globalThis.WatchLogic && globalThis.WatchLogic.CHECKIN_DEFAULT_MINUTES) || 10);
  setSelect(check, checkMins, "every " + checkMins + " minutes");
  setSelect(follow, prefs.followUpMinutes || 0, prefs.followUpMinutes ? prefs.followUpMinutes + " minutes" : "Off");
  const strikeN = prefs.strikeLimit == null ? 2 : prefs.strikeLimit;
  setSelect(strike, strikeN, strikeN === 0 ? "Never" : strikeN + (strikeN === 1 ? " check-in" : " check-ins"));
  const pause = document.getElementById("cover-pause");
  const logic = globalThis.WatchLogic;
  const seconds = logic ? logic.clampCoverSeconds(prefs.coverPauseSeconds == null ? 15 : prefs.coverPauseSeconds) : 15;
  setSelect(pause, seconds, seconds + " seconds");
  toggleExtra("checkin-more", checkInOn);
  toggleExtra("cover-more", cover ? cover.checked : true);
  renderCheckInLevel(prefs.level);
  renderAiChat(prefs);
  renderSearchResults(prefs);
}

function chatTip(minutes) {
  return "During a session, Lumi glances at your AI chats every " + minutes + " minutes, right on this computer.";
}

function renderAiChat(prefs) {
  const logic = globalThis.WatchLogic;
  const on = document.getElementById("ai-chat-on");
  const mins = document.getElementById("ai-chat-minutes");
  const label = document.getElementById("ai-chat-label");
  if (!on || !mins) return;
  const checked = !prefs || prefs.aiChatCheckOn !== false;
  const n = logic ? logic.clampChatMinutes(prefs && prefs.aiChatCheckMinutes != null ? prefs.aiChatCheckMinutes : 5) : 5;
  on.checked = checked;
  setSelect(mins, n, n === 1 ? "1 minute" : n + " minutes");
  mins.disabled = !checked;
  toggleExtra("ai-chat-more", checked);
  if (label) label.title = chatTip(n);
}

function renderSearchResults(prefs) {
  const on = document.getElementById("search-results-on");
  if (!on) return;
  on.checked = !prefs || prefs.searchResultsCheckOn !== false;
}

async function saveSearchResults() {
  const onEl = document.getElementById("search-results-on");
  if (!onEl) return;
  await api.runtime.sendMessage({ cmd: "set-search-results", on: !!onEl.checked });
}

async function saveAiChat() {
  const onEl = document.getElementById("ai-chat-on");
  const mins = document.getElementById("ai-chat-minutes");
  const logic = globalThis.WatchLogic;
  const minutes = logic ? logic.clampChatMinutes(mins.value) : 5;
  setSelect(mins, minutes, minutes === 1 ? "1 minute" : minutes + " minutes");
  mins.disabled = !onEl.checked;
  toggleExtra("ai-chat-more", !!onEl.checked);
  const label = document.getElementById("ai-chat-label");
  if (label) label.title = chatTip(minutes);
  await api.runtime.sendMessage({ cmd: "set-ai-chat", on: !!onEl.checked, minutes });
}

function renderCheckInLevel(level) {
  const note = document.getElementById("checkin-level-note");
  if (note) note.hidden = level === "thorough";
}

function renderLevel(prefs, gemma) {
  const level = (prefs && prefs.level) || "balanced";
  const radio = document.querySelector('#levels input[name="level"][value="' + level + '"]');
  if (radio) radio.checked = true;
  renderGemma(level, gemma);
  renderCheckInLevel(level);
}

async function load() {
  const r = await api.runtime.sendMessage({ cmd: "get-options" });
  const prefs = (r && r.prefs) || { defaultMinutes: 15 };
  document.getElementById("minutes").value = prefs.defaultMinutes || 15;
  document.getElementById("profile-line").textContent = line(r && r.profile);
  renderOpinion(r && r.settings, prefs);
  renderAllowed(r && r.settings);
  renderExtra(prefs);
  renderLevel(prefs, r && r.gemma);
  renderInstall(r && r.gemma);
  renderClock(r && r.watch);
  if (r && r.hint) {
    const saved = document.getElementById("saved");
    saved.hidden = false;
    saved.textContent = r.hint;
  }
  const cmds = api.commands && api.commands.getAll ? await api.commands.getAll() : [];
  const list = document.getElementById("keys");
  list.textContent = "";
  for (const c of cmds) {
    const li = document.createElement("li");
    li.textContent = c.description + " — " + (c.shortcut || "not set");
    list.appendChild(li);
  }
}

document.getElementById("install-thorough").addEventListener("click", () => {
  if (!live || !live.tabs || !live.runtime || !live.runtime.getURL) return;
  live.tabs.create({ url: live.runtime.getURL("install.html") });
});

document.getElementById("strictness").addEventListener("change", async () => {
  const picked = document.querySelector('#strictness input:checked');
  await api.runtime.sendMessage({ cmd: "set-strictness", strictness: picked ? picked.value : "close" });
});
document.getElementById("search-results-on").addEventListener("change", () => saveSearchResults());
document.getElementById("ai-chat-on").addEventListener("change", () => saveAiChat());
document.getElementById("ai-chat-minutes").addEventListener("change", () => saveAiChat());
document.getElementById("timer-done-on").addEventListener("change", async (e) => {
  await api.runtime.sendMessage({ cmd: "set-timer-done", on: !!e.target.checked });
});
document.getElementById("cover-on").addEventListener("change", () => saveCover());
document.getElementById("cover-pause").addEventListener("change", () => saveCover());
async function saveCover() {
  const onEl = document.getElementById("cover-on");
  const pause = document.getElementById("cover-pause");
  if (!onEl) return;
  if (onEl.checked && live && live.permissions && typeof live.permissions.request === "function") {
    try { live.permissions.request({ origins: ["<all_urls>"] }); } catch (err) { /* still works without it */ }
  }
  toggleExtra("cover-more", onEl.checked);
  const logic = globalThis.WatchLogic;
  const seconds = logic ? logic.clampCoverSeconds(pause && pause.value) : 15;
  if (pause) setSelect(pause, seconds, seconds + " seconds");
  await api.runtime.sendMessage({ cmd: "set-cover", on: !!onEl.checked, seconds });
}
function bindShowList(showId, listId) {
  const btn = document.getElementById(showId);
  if (!btn) return;
  btn.addEventListener("click", () => {
    const list = document.getElementById(listId);
    if (!list) return;
    const open = list.hidden;
    list.hidden = !open;
    btn.textContent = open ? "Hide list" : "Show list";
  });
}
bindShowList("opinion-show", "opinion-list");
bindShowList("allowed-show", "allowed-list");
document.getElementById("checkin-on").addEventListener("change", () => saveCheckIn());
document.getElementById("checkin-minutes").addEventListener("change", () => saveCheckIn());
document.getElementById("follow-minutes").addEventListener("change", () => saveCheckIn());
document.getElementById("strike-limit").addEventListener("change", () => saveCheckIn());
async function saveCheckIn() {
  const onEl = document.getElementById("checkin-on");
  toggleExtra("checkin-more", !!(onEl && onEl.checked));
  await api.runtime.sendMessage({
    cmd: "set-checkin",
    checkInOn: !!(onEl && onEl.checked),
    checkInMinutes: Number(document.getElementById("checkin-minutes").value),
    followUpMinutes: Number(document.getElementById("follow-minutes").value),
    strikeLimit: Number(document.getElementById("strike-limit").value)
  });
}

document.getElementById("defaults").addEventListener("submit", async (e) => {
  e.preventDefault();
  const minutes = Number(document.getElementById("minutes").value);
  const r = await api.runtime.sendMessage({ cmd: "set-default-minutes", minutes });
  document.getElementById("saved").hidden = false;
  if (r && r.defaultMinutes) document.getElementById("minutes").value = r.defaultMinutes;
});

document.getElementById("reset").addEventListener("click", async () => {
  await api.runtime.sendMessage({ cmd: "reset-profile" });
  localProfile = null;
  document.getElementById("profile-line").textContent = "Nothing learned yet.";
});

function pickCalibration() {
  document.getElementById("cal-file").click();
}
document.getElementById("load-cal").addEventListener("click", pickCalibration);
document.getElementById("sort-history").addEventListener("click", pickCalibration);

document.getElementById("cal-file").addEventListener("change", async () => {
  const input = document.getElementById("cal-file");
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  let text;
  try { text = await file.text(); }
  catch (e) { showPreview({ ok: false, error: "This file isn't a calibration file." }); return; }
  if (text.length > 500000) { showPreview({ ok: false, error: "This file is too large." }); return; }
  let json;
  try { json = JSON.parse(text); }
  catch (e) { showPreview({ ok: false, error: "This file isn't a calibration file." }); return; }
  pendingFile = json;
  if (inExtension()) showPreview(await live.runtime.sendMessage({ cmd: "preview-calibration", file: json }));
  else {
    const data = await loadBundle();
    showPreview(CalibrationLogic.preview(json, { data, settings: localSettings, profile: localProfile, now: Date.now() }));
  }
});

document.getElementById("cal-cancel").addEventListener("click", () => {
  pendingFile = null;
  document.getElementById("cal-preview").hidden = true;
  document.getElementById("cal-preview-body").textContent = "";
});

document.getElementById("cal-apply").addEventListener("click", async () => {
  if (!pendingFile) return;
  const file = pendingFile;
  let out;
  if (inExtension()) out = await live.runtime.sendMessage({ cmd: "apply-calibration", file });
  else {
    const data = await loadBundle();
    out = CalibrationLogic.apply(file, { data, settings: localSettings, profile: localProfile, now: Date.now() });
    if (out.ok) {
      localProfile = out.profile;
      localSettings = out.settings;
    }
  }
  if (!out || !out.ok) { showPreview(out || { ok: false }); return; }
  pendingFile = null;
  document.getElementById("cal-preview").hidden = true;
  document.getElementById("cal-preview-body").textContent = "";
  const done = document.getElementById("cal-done");
  done.hidden = false;
  done.textContent = "Added. " + (out.lines || []).slice(1).join(" ");
  if (out.profile) document.getElementById("profile-line").textContent = line(out.profile);
  else if (!inExtension() && localProfile) document.getElementById("profile-line").textContent = line(localProfile);
});

document.getElementById("export-cal").addEventListener("click", async () => {
  let file;
  if (inExtension()) {
    const out = await live.runtime.sendMessage({ cmd: "export-calibration" });
    file = out && out.file;
  } else {
    const data = await loadBundle();
    file = CalibrationLogic.exportProfile({ data, settings: localSettings, profile: localProfile, now: Date.now() });
  }
  if (file) download(file);
});

document.getElementById("opinion-on").addEventListener("change", async (e) => {
  await api.runtime.sendMessage({ cmd: "set-opinion-on", on: !!e.target.checked });
});

document.getElementById("opinion-clear").addEventListener("click", async () => {
  await api.runtime.sendMessage({ cmd: "clear-opinion" });
  const again = await api.runtime.sendMessage({ cmd: "get-options" });
  renderOpinion(again && again.settings, again && again.prefs);
});

document.getElementById("allowed-clear").addEventListener("click", async () => {
  await api.runtime.sendMessage({ cmd: "clear-exceptions" });
  const again = await api.runtime.sendMessage({ cmd: "get-options" });
  renderAllowed(again && again.settings);
});

document.getElementById("levels").addEventListener("change", async (e) => {
  if (!e.target || !e.target.value) return;
  const r = await api.runtime.sendMessage({ cmd: "set-level", level: e.target.value });
  const s = await api.runtime.sendMessage({ cmd: "popup-status" });
  renderLevel({ level: (s && s.level) || (r && r.level) || e.target.value }, s && s.gemma);
});

if (live && live.runtime && live.runtime.onMessage && typeof live.runtime.onMessage.addListener === "function") {
  live.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.cmd !== "gemma-status") return;
    const picked = document.querySelector('#levels input[name="level"]:checked');
    renderGemma(picked ? picked.value : "balanced", msg.gemma);
    renderInstall(msg.gemma);
  });
}

setInterval(async () => {
  const r = await api.runtime.sendMessage({ cmd: "popup-status" });
  renderClock(r);
  if (r) {
    renderGemma(r.level, r.gemma);
    renderInstall(r.gemma);
  }
}, 1000);

load();
