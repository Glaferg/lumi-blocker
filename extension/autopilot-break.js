"use strict";
const api = typeof browser !== "undefined" ? browser : chrome;
const C = globalThis.AutopilotCopy;
const $ = id => document.getElementById(id);
let view = "";
const OVERSTAY = new URLSearchParams(location.search).get("overstay") === "1";
function showOverstay(st) {
  const gamer = !!(st && st.moods && st.moods.gamer);
  view = "overstay";
  $("title").textContent = "Break time is up";
  $("line").textContent = gamer ? "Break's over! Stretch once, then jump back on the beat."
    : "Your break ran a little long. Stand up, stretch, and ease back in when you're ready.";
  $("take").hidden = true; $("skip").hidden = true; $("back").hidden = true; $("clock").hidden = true;
  $("ok").hidden = false;
  $("beat-call").hidden = true; $("gamer-line").hidden = true;
}
function show(kind, st) {
  const c = C[kind];
  if (view !== kind) { const m = $("main"); m.classList.remove("swap"); void m.offsetWidth; m.classList.add("swap"); }
  view = kind;
  const rhythm = !!(st && (st.style === "rhythm" || (st.plan && st.plan.source === "fixed")));
  const scheduled = rhythm && (kind === "due" || kind === "fading" || kind === "again") && C.dueRhythm;
  $("title").textContent = scheduled ? C.dueRhythm.title : c.title;
  $("line").textContent = scheduled ? C.dueRhythm.line : c.line;
  const offer = kind === "due" || kind === "fading" || kind === "again";
  $("take").hidden = !offer; $("skip").hidden = !offer;
  $("back").hidden = kind !== "onBreak"; $("ok").hidden = kind !== "back";
  $("clock").hidden = kind !== "onBreak";
  if (offer && st && st.plan) $("take").textContent = C.take(st.plan.rest);
  if (kind === "onBreak" && st && st.onBreak) {
    const s = Math.ceil(st.onBreak.msLeft / 1000);
    $("clock").textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }
}
/* Gamer panel on the pause page: only when the Gamer mood is on. */
function gamerLine(kind, st) {
  const el = $("gamer-line"), B = globalThis.LumiMoods && LumiMoods.BREAK_WORDS;
  const on = !!(st && st.moods && st.moods.gamer && B);
  el.hidden = !on;
  if (!on) return;
  el.classList.toggle("perfect", false);
  const g = st.gamer || {};
  if (kind === "onBreak") el.textContent = B.onBreak;
  else if (kind === "back") {
    const lb = st.lastBreak;
    if (lb && lb.perfect) { el.textContent = B.perfect + " +" + LumiMoods.PERFECT_BREAK_FP + " fp"; el.classList.add("perfect"); }
    else if (lb) el.textContent = B.good;
    else el.hidden = true;
  } else el.textContent = B.offer;
}
/* The stretch that just ended: judgment and combo, nothing else. */
const CALL = { perfect: "PERFECT!", streak: "PERFECT!", good: "GOOD", ok: "OK", boo: "BOO!" };
function beatCall(kind, st) {
  const el = $("beat-call");
  const sr = st && st.moods && st.moods.gamer && st.gamer && st.gamer.stretch;
  const word = sr && CALL[sr.judgment];
  el.hidden = !(word && (kind === "offer" || kind === "onBreak"));
  if (el.hidden) return;
  el.className = "beat-call j-" + (sr.judgment === "streak" ? "perfect" : sr.judgment);
  $("beat-word").textContent = word;
  $("beat-combo").textContent = sr.combo ? "COMBO x" + sr.combo : "COMBO BROKEN";
}
async function refresh() {
  let st = null;
  try { st = await api.runtime.sendMessage({ cmd: "autopilot-status" }); } catch (e) { st = null; }
  const kind = st && st.onBreak ? "onBreak" : st && st.pending ? "offer" : "back";
  gamerLine(kind, st);
  beatCall(kind, st);
  if (st && st.onBreak) return show("onBreak", st);
  if (OVERSTAY && !(st && st.pending)) return showOverstay(st);
  if (st && st.pending) return show(st.pending.reason === "fading" ? "fading" : st.pending.reason === "again" ? "again" : "due", st);
  return show("back", st);
}
$("take").addEventListener("click", async () => { await api.runtime.sendMessage({ cmd: "autopilot-take-break" }); refresh(); });
$("skip").addEventListener("click", async () => { await api.runtime.sendMessage({ cmd: "autopilot-skip" }); window.close(); });
$("back").addEventListener("click", async () => { await api.runtime.sendMessage({ cmd: "autopilot-end-break" }); refresh(); });
$("ok").addEventListener("click", () => window.close());
refresh();
setInterval(refresh, 1000);
