#!/bin/bash
# Throwaway diagnostic: does the published Install Lumi.app launch on this runner?
set -u
OUT="${RUNNER_TEMP:-/tmp}/hang"; mkdir -p "$OUT/shots"; cd "$OUT"
TO() { perl -e 'alarm shift; exec @ARGV' "$@"; }
{
 sw_vers; uname -m; sysctl -n machdep.cpu.brand_string; echo "translated=$(sysctl -n sysctl.proc_translated 2>&1)"
 echo "WindowServer: $(pgrep -l WindowServer)"; echo "console user: $(stat -f %Su /dev/console)"
} | tee env.txt
curl -fsSL -o app.zip "${LUMI_ZIP_URL:-https://github.com/Glaferg/lumi-blocker/releases/latest/download/Install-Lumi-mac.zip}"
shasum -a 256 app.zip | tee -a env.txt
mkdir a && ditto -x -k app.zip a
APP="$OUT/a/Install Lumi.app"; RES="$APP/Contents/Resources"
file "$APP/Contents/MacOS/Install Lumi" | tee -a env.txt

echo "=== E1: JXA sanity (NSApplication + registerSubclass + timer, quits itself after 3s)"
cat > sanity.js <<'EOF'
ObjC.import("Cocoa");
function run() {
  var app = $.NSApplication.sharedApplication;
  app.setActivationPolicy(0);
  ObjC.registerSubclass({ name: "SanityCtl", superclass: "NSObject",
    methods: { "tick:": { types: ["void", ["id"]], implementation: function () { app.terminate(null); } } } });
  var c = $.SanityCtl.alloc.init;
  $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(3, c, "tick:", null, false);
  app.run;
}
EOF
SECONDS=0; TO 40 /usr/bin/osascript -l JavaScript sanity.js > e1.out 2>&1; echo "E1 exit=$? after ${SECONDS}s"; head -5 e1.out

echo "=== E2: installer-ui.js in test mode (no window shown), 20s"
mkdir -p t2; : > t2/events
( LUMI_UI_TEST_DIR="$OUT/t2" TO 25 /usr/bin/osascript -l JavaScript "$RES/installer-ui.js" "$RES" > e2.out 2>&1; echo "E2 osascript exit=$?" >> e2.out ) &
sleep 12; echo "status.json: $(head -c 300 t2/status.json 2>&1)"; echo "fatal: $(cat t2/fatal 2>&1 | head -3)"
echo quit >> t2/commands; sleep 3; cat e2.out | head

echo "=== E3: real launch, no quarantine, via open"
defaults write com.apple.dock autohide -bool false 2>/dev/null
TO 20 /usr/bin/open "$APP" > open.out 2>&1; echo "open exit=$?"; cat open.out
for i in 1 2 3 4 5 6; do sleep 5; echo "-- t=$((i*5))s"; ps -axo pid,ppid,stat,etime,command | grep -iE "Install Lumi|installer-ui|osascript" | grep -v grep; done
screencapture -x shots/e3.png; echo "shot rc=$?"
PID=$(pgrep -f installer-ui.js | head -1); echo "ui pid=$PID"
if [[ -n "$PID" ]]; then TO 30 sample "$PID" 3 -file sample-e3.txt >/dev/null 2>&1; head -60 sample-e3.txt | tee -a e3-sample-head.txt; fi
echo "-- unified log"; TO 60 log show --last 2m --style compact --predicate 'process == "osascript" OR eventMessage CONTAINS "Install Lumi" OR process == "launchservicesd"' 2>&1 | tail -60 > unified.txt; tail -40 unified.txt
pkill -f installer-ui.js; sleep 1

echo "=== E4: real launch with quarantine xattr"
mkdir b && ditto -x -k app.zip b; APPQ="$OUT/b/Install Lumi.app"
xattr -r -w com.apple.quarantine "0083;$(printf %x $(date +%s));Safari;$(uuidgen)" "$APPQ"
spctl --assess --type execute -vv "$APPQ" 2>&1 | head -3
TO 20 /usr/bin/open "$APPQ" > openq.out 2>&1; echo "open exit=$?"; cat openq.out
sleep 15; ps -axo pid,ppid,stat,etime,command | grep -iE "Install Lumi|installer-ui|osascript|CoreServicesUIAgent|UserNotification" | grep -v grep
screencapture -x shots/e4.png
echo "=== done"
ls -R shots
