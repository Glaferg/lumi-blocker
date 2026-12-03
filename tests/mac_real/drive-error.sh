#!/bin/bash
set -u
BASE="$HOME/lumi-mac-tests/ui-test"; APP="$BASE/sandbox/Install Lumi.app"
T="$BASE/run-err"; rm -rf "$T"; mkdir -p "$T/home" "$T/shots"; EV="$T/events"; : > "$EV"; : > "$T/commands"
log() { echo "[$(date +%H:%M:%S)] $*"; }
waitfor() { local i=0; while (( i < $2 * 10 )); do grep -q "$1" "$T/status.json" 2>/dev/null && return 0; sleep 0.1; ((i++)); done; log "TIMEOUT $1"; cat "$T/status.json"; echo; return 1; }
shot() { sleep "${2:-0.9}"; echo "snap $1" >> "$T/commands"
  local i=0; while (( i < 30 )) && [[ ! -s "$T/shots/$1.png" ]]; do sleep 0.1; ((i++)); done
  [[ -s "$T/shots/$1.png" ]] && log "shot $1" || log "shot $1 FAILED"; cat "$T/status.json" > "$T/shots/$1.json"; }
HOME="$T/home" LUMI_UI_TEST_DIR="$T" perl -e 'alarm 120; exec @ARGV' /usr/bin/osascript -l JavaScript "$APP/Contents/Resources/installer-ui.js" "$APP/Contents/Resources" >"$T/osa.out" 2>"$T/osa.err" &
OSA=$!
waitfor '"screen":"welcome"' 15 || { kill $OSA 2>/dev/null; echo FATAL:; cat "$T/fatal" 2>/dev/null; cat "$T/osa.err"; exit 1; }
echo "press 0" >> "$T/commands"; waitfor '"screen":"working"' 5
printf 'STEP\t3\t5\tLetting Lumi talk to Ollama\nASK\trestart\tRestart Ollama now so it reads OLLAMA_ORIGINS?\n' >> "$EV"; waitfor '"screen":"ask"' 5
echo "press 1" >> "$T/commands"; for i in $(seq 1 30); do [[ -s "$T/answers" ]] && break; sleep 0.1; done; log "decline answer: $(cat "$T/answers")"; waitfor '"screen":"working"' 5
printf 'STEP\t4\t5\tGetting the Gemma model\n' >> "$EV"
printf 'LINE\tThe Gemma download stopped partway.\nLINE\tCheck your internet connection, then try again.\n' >> "$EV"
printf 'FAIL\tThe Gemma download stopped partway.\tCheck your internet connection, then try again.\t~/Library/Logs/Lumi/install.log\n' >> "$EV"
touch "$T/engine-exited"; waitfor '"screen":"error"' 5; shot 10-error
echo "press 1" >> "$T/commands"; sleep 0.5; log "opened-log: $(cat "$T/opened-log" 2>/dev/null)"
: > "$EV"; rm -f "$T/engine-exited"; echo "press 0" >> "$T/commands"; sleep 0.6
log "after retry: $(grep -o '"screen":"[a-z]*"' "$T/status.json") $(grep -o '"stepLabel":"[^"]*"' "$T/status.json")"
# engine dies silently mid-step
touch "$T/engine-exited"; sleep 0.8; log "after silent exit: $(grep -o '"screen":"[a-z]*"' "$T/status.json")"; shot 11-engine-gone
echo "press 1" >> "$T/commands"   # whichever
echo quit >> "$T/commands"; sleep 1; kill -0 $OSA 2>/dev/null && { log "killing"; kill $OSA; }
wait $OSA; log "exit $?"; echo "--- osa.err"; cat "$T/osa.err"; grep -o '"errors":\[[^]]*\]' "$T/status.json"
