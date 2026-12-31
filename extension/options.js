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
  const groups = globalThis.WatchLogic.groupOpinion(hosts, (settings && settings.opinionCounts) || {});
  if (line) line.textContent = groups.length ? groups.length + (groups.length === 1 ? " site." : " sites.") : "Nothing here yet.";
  const on = document.getElementById("opinion-on");
  if (on && prefs) on.checked = prefs.lumiOpinionOn !== false;
  fillOpinionList(settings);
}
function fillOpinionList(settings) {
  const list = document.getElementById("opinion-list");
  if (!list) return;
  list.textContent = "";
  const hosts = (settings && settings.lumiOpinion) || [];
  if (!hosts.length) {
    const li = document.createElement("li");
    li.textContent = "Nothing here yet.";
    list.appendChild(li);
    return;
  }
  const refresh = async () => {
    const again = await api.runtime.sendMessage({ cmd: "get-options" });
    renderOpinion(again && again.settings, again && again.prefs);
  };
  const removeButton = (label, msg) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "quiet";
    button.textContent = label;
    button.addEventListener("click", async () => { await api.runtime.sendMessage(msg); await refresh(); });
    return button;
  };
  const groups = globalThis.WatchLogic.groupOpinion(hosts, (settings && settings.opinionCounts) || {});
  for (const g of groups) {
    const li = document.createElement("li");
    li.className = "opinion-site";
    if (g.entries.length === 1 && g.entries[0].entry === g.site) {
      li.textContent = g.site + (g.total > 1 ? " (" + g.total + " pages seen) " : " ");
      li.appendChild(removeButton("Remove", { cmd: "remove-opinion", host: g.site }));
      list.appendChild(li);
      continue;
    }
    li.textContent = g.site + " (" + g.entries.length + (g.entries.length === 1 ? " page) " : " pages) ");
    li.appendChild(removeButton("Remove all", { cmd: "remove-opinion-site", site: g.site }));
    const sub = document.createElement("ul");
    for (const e of g.entries) {
      const row = document.createElement("li");
      row.textContent = e.entry + " ";
      row.appendChild(removeButton("Remove", { cmd: "remove-opinion", host: e.entry }));
      sub.appendChild(row);
    }
    li.appendChild(sub);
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
  const softTop = prefs.distractingTabAction === "soft";
  const top = document.querySelector('#distracting-tab input[value="' + (softTop ? "soft" : "close") + '"]');
  if (top) top.checked = true;
  const strictBox = document.getElementById("strictness");
  if (strictBox) strictBox.hidden = softTop;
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
document.getElementById("distracting-tab").addEventListener("change", async () => {
  const picked = document.querySelector('#distracting-tab input:checked');
  const soft = !!picked && picked.value === "soft";
  const strictBox = document.getElementById("strictness");
  if (strictBox) strictBox.hidden = soft;
  await api.runtime.sendMessage({ cmd: "set-distracting-tab-action", action: soft ? "soft" : "close" });
});
document.getElementById("search-results-on").addEventListener("change", () => saveSearchResults());
document.getElementById("ai-chat-on").addEventListener("change", () => saveAiChat());
document.getElementById("ai-chat-minutes").addEventListener("change", () => saveAiChat());
document.getElementById("timer-done-on").addEventListener("change", async (e) => {
  await api.runtime.sendMessage({ cmd: "set-timer-done", on: !!e.target.checked });
});
/* 2.1.9: Developer Settings */
async function renderDev() {
  const box = document.getElementById("log-vacation-on");
  if (!box) return;
  let p = null;
  try { p = (await api.storage.local.get("prefs")).prefs || {}; } catch (e) { p = {}; }
  box.checked = p.logVacation === true;
}
document.getElementById("log-vacation-on").addEventListener("change", async (e) => {
  await api.runtime.sendMessage({ cmd: "set-log-vacation", on: !!e.target.checked });
});
renderDev();
/* 2.1.9: Cache previously open distractions */
async function renderCache() {
  let st = null;
  try { st = await api.runtime.sendMessage({ cmd: "distraction-cache-status" }); } catch (e) { st = null; }
  const box = document.getElementById("cache-distractions-on");
  const btn = document.getElementById("restore-distractions");
  const count = document.getElementById("cache-count");
  if (!st || !box) return;
  box.checked = st.on === true;
  btn.disabled = !(st.count > 0) || st.active === true;
  count.textContent = st.count > 0 ? (st.count === 1 ? "1 tab saved." : st.count + " tabs saved.") : "No tabs saved.";
}
document.getElementById("cache-distractions-on").addEventListener("change", async (e) => {
  await api.runtime.sendMessage({ cmd: "set-cache-distractions", on: !!e.target.checked });
  await renderCache();
});
document.getElementById("restore-distractions").addEventListener("click", async (e) => {
  e.target.disabled = true;
  const r = await api.runtime.sendMessage({ cmd: "restore-distractions" });
  if (r && r.hint) document.getElementById("cache-count").textContent = r.hint;
  else await renderCache();
});
renderCache();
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
document.getElementById("checkin").addEventListener("submit", async (e) => {
  e.preventDefault();
  await saveCheckIn();
  const b = document.getElementById("save-checkin");
  b.textContent = "Saved!";
  b.classList.add("just-saved");
  setTimeout(() => { b.textContent = "Save check-in"; b.classList.remove("just-saved"); }, 1600);
});
async function saveCheckIn() {
  const onEl = document.getElementById("checkin-on");
  toggleExtra("checkin-more", !!(onEl && onEl.checked));
  const num = (id, lo, hi, dflt) => {
    const el = document.getElementById(id);
    let n = Math.round(Number(el.value));
    if (!Number.isFinite(n)) n = dflt;
    n = Math.min(hi, Math.max(lo, n));
    el.value = n;
    return n;
  };
  num("checkin-minutes", 1, 240, 10); num("follow-minutes", 0, 240, 0); num("strike-limit", 0, 20, 2);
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
document.getElementById("sort-history").addEventListener("click", () => { api.tabs.create({ url: api.runtime.getURL("sorter.html") }); });
document.getElementById("retake-survey").addEventListener("click", () => { api.tabs.create({ url: api.runtime.getURL("onboarding.html?again=1") }); });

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


/* Teach Lumi your sites: the history sorter and the setup interview */
async function renderSorter() {
  const line = document.getElementById("sorter-line");
  if (!line) return;
  let r = null;
  try { r = await api.runtime.sendMessage({ cmd: "sorter-state" }); } catch (e) { r = null; }
  const rec = r && r.sorter;
  const ds = (rec && rec.decisions) || [];
  const count = l => ds.filter(d => d.label === l).length;
  line.textContent = rec
    ? ds.length + " sites sorted: " + count("work") + " work, " + count("distract") + " distraction, " + count("mixed") + " mixed."
    : "You haven't sorted any sites yet.";
  const t = document.getElementById("sorter-titles");
  if (t) t.checked = !rec || rec.keepTitles !== false;
  const f = document.getElementById("sorter-forget");
  if (f) { f.disabled = !rec; f.textContent = "Forget sorted sites"; }
}
document.getElementById("sorter-titles").addEventListener("change", async (e) => {
  await api.runtime.sendMessage({ cmd: "sorter-keep-titles", on: !!e.target.checked });
});
document.getElementById("sorter-forget").addEventListener("click", async (e) => {
  const b = e.target;
  if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "Press again to forget"; return; }
  delete b.dataset.sure;
  await api.runtime.sendMessage({ cmd: "sorter-forget" });
  await renderSorter();
});
renderSorter();


/* Allowed sites: Yes on a check-in and F in the sorter, one row per site */
async function renderAllowed() {
  const list = document.getElementById("allowed-list");
  if (!list) return;
  let r = null;
  try { r = await api.runtime.sendMessage({ cmd: "allowed-list" }); } catch (e) { r = null; }
  const groups = (r && r.groups) || [];
  list.textContent = "";
  const line = document.getElementById("allowed-line");
  if (line) line.textContent = groups.length ? groups.length + (groups.length === 1 ? " site." : " sites.") : "Nothing here yet.";
  const rm = (label, kind, entry) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "quiet"; b.textContent = label; b.dataset.kind = kind; b.dataset.entry = entry;
    b.addEventListener("click", async () => { await api.runtime.sendMessage({ cmd: "allowed-remove", kind, entry }); await renderAllowed(); });
    return b;
  };
  for (const g of groups) {
    const li = document.createElement("li");
    li.className = "allowed-site";
    const only = g.entries.length === 1 ? g.entries[0] : null;
    if (only && only.kind === "site") {
      li.appendChild(document.createTextNode(g.site + " "));
      li.appendChild(rm("Remove", "site", only.entry));
    } else {
      li.appendChild(document.createTextNode(g.site + " (" + g.entries.length + (g.entries.length === 1 ? " page) " : " pages) ")));
      const sub = document.createElement("ul");
      for (const e of g.entries) {
        const row = document.createElement("li");
        row.appendChild(document.createTextNode(e.entry + " "));
        row.appendChild(rm("Remove", e.kind, e.entry));
        sub.appendChild(row);
      }
      li.appendChild(sub);
    }
    list.appendChild(li);
  }
}
renderAllowed();


/* Delete all settings and lists: two steps, extension storage only. */
document.getElementById("delete-all").addEventListener("click", () => {
  document.getElementById("delete-confirm").hidden = false;
  document.getElementById("delete-yes").focus();
});
document.getElementById("delete-no").addEventListener("click", () => {
  document.getElementById("delete-confirm").hidden = true;
});
document.getElementById("delete-yes").addEventListener("click", async () => {
  document.getElementById("delete-confirm").hidden = true;
  const r = await api.runtime.sendMessage({ cmd: "delete-all" });
  const done = document.getElementById("delete-done");
  done.hidden = false;
  if (!r || !r.ok) done.textContent = "Couldn't delete. Please try again.";
});

/* Mindful pauses: each one folds like Lumi's Opinion, with a Show / Hide pill. */
document.querySelectorAll("button.fold").forEach((btn) => {
  btn.addEventListener("click", () => {
    const body = document.getElementById(btn.dataset.fold);
    if (!body) return;
    const open = body.hidden;
    body.hidden = !open;
    btn.textContent = open ? "Hide" : "Show";
    btn.setAttribute("aria-expanded", open ? "true" : "false");
  });
});
/* Moods and breaks */
async function renderMoods(note) {
  let mo = null;
  try { mo = await api.runtime.sendMessage({ cmd: "autopilot-moods" }); } catch (e) { mo = null; }
  if (!mo || !mo.moods || !mo.rhythm || !document.getElementById("moods")) return;
  const breaksOn = mo.autopilotMode === "quiet" || mo.autopilotMode === "loud";
  const shown = mo.breakStyle === "rhythm" || !breaksOn ? "rhythm" : "autopilot";
  document.getElementById("autopilot-on").checked = shown === "autopilot";
  const m = document.querySelector('#break-style input[name="autopilot-mode"][value="' + (mo.autopilotMode === "loud" ? "loud" : "quiet") + '"]'); if (m) m.checked = true;
  document.getElementById("rhythm-row").hidden = shown !== "rhythm";
  const sg = document.getElementById("rhythm-suggest"), os_ = mo.overallSuggestion;
  sg.hidden = shown !== "rhythm" || !os_;
  if (os_) sg.textContent = os_.learned
    ? "Autopilot's suggestion, from your overall rhythm: " + os_.work + " minutes work, " + os_.rest + " minutes break."
    : "Autopilot's suggestion (a starting point until it learns your rhythm): " + os_.work + " minutes work, " + os_.rest + " minutes break.";
  document.getElementById("loud-row").hidden = !breaksOn;
  document.getElementById("drift-row").hidden = shown !== "autopilot";
  document.getElementById("autopilot-drift").value = mo.drift;
  if (document.activeElement !== document.getElementById("rhythm-work")) document.getElementById("rhythm-work").value = String(mo.rhythm.work);
  if (document.activeElement !== document.getElementById("rhythm-rest")) document.getElementById("rhythm-rest").value = String(mo.rhythm.rest);
  document.getElementById("break-audio").value = mo.breakAudio === "mute" ? "mute" : "off";
  document.getElementById("mood-gamer").checked = mo.moods.gamer;
  const gm = document.getElementById("gamer-min");
  if (gm && document.activeElement !== gm) gm.value = String(mo.gamerMinMinutes || 20);
  const gr = document.getElementById("gamer-min-row"); if (gr) gr.hidden = !(mo.moods.gamer && !mo.moods.zen);
  const hurryRow = document.getElementById("gamer-hurry-row");
  const hurryReady = !!(globalThis.LumiMoods && LumiMoods.HURRY_UP_READY);
  if (hurryRow) hurryRow.hidden = !(hurryReady && mo.moods.gamer && !mo.moods.zen);
  document.getElementById("mood-stats").checked = mo.moods.stats;
  document.getElementById("mood-zen").checked = mo.moods.zen;
  document.getElementById("mood-zen-keep").checked = mo.moods.zenKeepAutopilot;
  document.getElementById("zen-keep-opt").hidden = !(mo.moods.zen && mo.autopilotMode !== "off");
  const n = document.getElementById("mood-note");
  if (note) { n.textContent = note; n.hidden = false; }
}
async function sendBreaks(style) {
  const mode = (document.querySelector('#break-style input[name="autopilot-mode"]:checked') || {}).value;
  const r = await api.runtime.sendMessage({ cmd: "autopilot-breaks-set", style, mode,
    work: Number(document.getElementById("rhythm-work").value), rest: Number(document.getElementById("rhythm-rest").value) });
  renderMoods(r && r.note);
}
if (document.getElementById("moods")) {
  document.getElementById("autopilot-on").addEventListener("change", e => sendBreaks(e.target.checked ? "autopilot" : "rhythm"));
  for (const el of document.querySelectorAll('#loud-row input, #rhythm-work, #rhythm-rest')) el.addEventListener("change", () =>
    sendBreaks(document.getElementById("autopilot-on").checked ? "autopilot" : "rhythm"));
  document.getElementById("break-audio").addEventListener("change", e => api.runtime.sendMessage({ cmd: "autopilot-break-audio", value: e.target.value }));
  document.getElementById("autopilot-drift").addEventListener("change", e => api.runtime.sendMessage({ cmd: "autopilot-set", drift: e.target.value }));
  for (const [id, name] of [["mood-gamer", "gamer"], ["mood-stats", "stats"], ["mood-zen", "zen"], ["mood-zen-keep", "zenKeepAutopilot"]])
    document.getElementById(id).addEventListener("change", async e => {
      const r = await api.runtime.sendMessage({ cmd: "autopilot-mood-set", name, on: e.target.checked });
      renderMoods(r && r.note);
    });
  renderMoods();
  const hurry = document.getElementById("gamer-hurry");
  if (hurry) {
    api.runtime.sendMessage({ cmd: "moods-hurry-up-get" }).then(st => { hurry.checked = !!(st && st.on); }).catch(() => {});
    hurry.addEventListener("change", () => api.runtime.sendMessage({ cmd: "moods-hurry-up-set", on: hurry.checked }));
  }
}

/* Focus ratings and session export (local only). */
(async () => {
  const box = document.getElementById("rate-focus");
  if (!box) return;
  try { const st = await api.runtime.sendMessage({ cmd: "autopilot-rate-get" }); box.checked = !!(st && st.on); } catch (e) { /* ignore */ }
  box.addEventListener("change", () => api.runtime.sendMessage({ cmd: "autopilot-rate-set", on: box.checked }));
  document.getElementById("export-sessions").addEventListener("click", async () => {
    const note = document.getElementById("export-note");
    try {
      const r = await api.runtime.sendMessage({ cmd: "autopilot-export" });
      const M = globalThis.LumiMoods, stamp = new Date().toISOString().slice(0, 10);
      for (const [name, text] of [["lumi-sessions-" + stamp + ".csv", M.sessionsCsv(r.history)], ["lumi-days-" + stamp + ".csv", M.daysCsv(r.history)]]) {
        const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
        await api.downloads.download({ url, filename: name, saveAs: false });
      }
      note.textContent = (r.history || []).length + " sessions saved to Downloads.";
    } catch (e) { note.textContent = "Export didn't work this time."; }
  });
})();
