#!/bin/bash
# Background, offscreen test of Install Lumi.app's window. Never activates it.
set -u
BASE="$HOME/lumi-mac-tests/ui-test"
APP="$BASE/sandbox/Install Lumi.app"
T="$BASE/run"; rm -rf "$T"; mkdir -p "$T/home" "$T/shots"
EV="$T/events"; : > "$EV"; : > "$T/commands"
log() { echo "[$(date +%H:%M:%S)] $*"; }
st() { cat "$T/status.json" 2>/dev/null; }
waitfor() { # pattern seconds
  local i=0; while (( i < $2 * 10 )); do grep -q "$1" "$T/status.json" 2>/dev/null && return 0; sleep 0.1; ((i++)); done
  log "TIMEOUT waiting for $1"; st; echo; return 1; }
shot() { sleep "${2:-0.9}"; echo "snap $1" >> "$T/commands"
  local i=0; while (( i < 30 )) && [[ ! -s "$T/shots/$1.png" ]]; do sleep 0.1; ((i++)); done
  [[ -s "$T/shots/$1.png" ]] && log "shot $1" || log "shot $1 FAILED"; cat "$T/status.json" > "$T/shots/$1.json"; }
ev() { printf '%s\n' "$1" >> "$EV"; }
press() { echo "press $1" >> "$T/commands"; }
FRONT_BEFORE=$(lsappinfo info -only name "$(lsappinfo front)" 2>/dev/null)
HOME="$T/home" LUMI_UI_TEST_DIR="$T" perl -e 'alarm 240; exec @ARGV' /usr/bin/osascript -l JavaScript "$APP/Contents/Resources/installer-ui.js" "$APP/Contents/Resources" >"$T/osa.out" 2>"$T/osa.err" &
OSA=$!; log "osascript pid $OSA"
waitfor '"screen":"welcome"' 15 || { kill $OSA 2>/dev/null; echo FATAL:; cat "$T/fatal" 2>/dev/null; cat "$T/osa.err"; exit 1; }
shot 01-welcome 1.2
log "front app now: $(lsappinfo info -only name "$(lsappinfo front)")  (before: $FRONT_BEFORE)"
press 0   # Continue
waitfor '"screen":"working"' 5; [[ -f "$T/started" ]] && log "engine start requested"
ev $'STEP\t1\t5\tChecking this Mac'; ev $'LINE\tmacOS 15 on Apple silicon, 52 GB free.'; shot 02-step1
ev $'STEP\t2\t5\tGetting Ollama'; ev $'PROGRESS\t37\tDownloading Ollama... 37%'; shot 03-step2-progress
ev $'STEP\t3\t5\tLetting Lumi talk to Ollama'; ev $'LINE\tOnly Lumi in Firefox can reach it.'; shot 04-step3
ev $'ASK\trestart\tRestart Ollama now so it reads OLLAMA_ORIGINS?'; waitfor '"screen":"ask"' 5; shot 05-ask
press 0   # Restart now
for i in $(seq 1 30); do [[ -s "$T/answers" ]] && break; sleep 0.1; done; log "answer written: $(cat "$T/answers" 2>/dev/null)"
waitfor '"screen":"working"' 5
ev $'STEP\t4\t5\tGetting the Gemma model'; ev $'PROGRESS\t72\tDownloading Gemma... 2.4 of 3.3 GB'; shot 06-step4-progress
ev $'STEP\t5\t5\tMaking sure it all works'; ev $'LINE\tAsking Gemma a tiny test question...'; shot 07-step5
ev $'DONE\tLumi Thorough Mode installed.'; touch "$T/engine-exited"
waitfor '"screen":"done"' 5; shot 08-done 0.6
sleep 3.4; echo "snap 08b-fading" >> "$T/commands"
waitfor '"screen":"ready"' 15; shot 09-ready 1.0
# error screen: retry path
rm -f "$T/engine-exited"; : > "$EV"
press 0   # Retry? on ready this is the close/primary button; check which
sleep 0.5; log "after press on ready: $(grep -o '"screen":"[a-z]*"' "$T/status.json")"
log "front app at end: $(lsappinfo info -only name "$(lsappinfo front)")"
echo quit >> "$T/commands"; sleep 1
kill -0 $OSA 2>/dev/null && { log "still running, killing"; kill $OSA; }
wait $OSA 2>/dev/null; log "osascript exit $?"
echo "--- osa.err"; cat "$T/osa.err"; echo "--- shot-errors"; cat "$T/shot-errors" 2>/dev/null
grep -o '"errors":\[[^]]*\]' "$T/status.json"
