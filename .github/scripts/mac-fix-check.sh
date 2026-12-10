#!/bin/bash
# Verifies the Mac installer fix on this runner: built zip -> Terminal line from the zip's own note -> window.
set -u
OUT="${RUNNER_TEMP:-/tmp}/fix"; mkdir -p "$OUT/shots" "$OUT/serve"; cd "$OUT"
TO() { perl -e 'alarm shift; exec @ARGV' "$@"; }
{ sw_vers; uname -m; sysctl -n machdep.cpu.brand_string; } | tee env.txt
REPO="$GITHUB_WORKSPACE"
node "$REPO/tools/release-zip.js" "$OUT/serve" | tee -a env.txt
cp "$OUT/serve/Install-Lumi-mac.zip" "$OUT/built.zip"
mkdir chk && ditto -x -k built.zip chk
echo "--- stamped version in Info.plist:"; /usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "chk/Install Lumi.app/Contents/Info.plist" | tee ver.txt
grep -c "__LUMI_VERSION__" "chk/Install Lumi.command" || true
head -2 "chk/Install Lumi.command" | tail -1
ls chk

echo "=== N1 (negative control): built zip WITH quarantine flag, plain open"
mkdir q && ditto -x -k built.zip q
xattr -r -w com.apple.quarantine "0083;$(printf %x $(date +%s));Safari;$(uuidgen)" "q/Install Lumi.app"
TO 15 /usr/bin/open "q/Install Lumi.app" > n1.out 2>&1; echo "open exit=$?"
sleep 8; screencapture -x shots/n1-quarantined.png
ps -axo pid,stat,etime,command | grep -E "Install Lumi|installer-ui" | grep -v grep
pkill -f "Install Lumi" ; pkill -f installer-ui.js; sleep 2

echo "=== F1: the Terminal line from the zip's own note, served locally (no quarantine)"
LINE="$(grep -E '^curl -fsSL' "chk/If macOS says Not Opened.txt")"
echo "note line: $LINE"
LOCAL="$(printf '%s' "$LINE" | sed 's#https://github.com/Glaferg/lumi-blocker/releases/latest/download/#http://127.0.0.1:8765/#; s#~/Downloads#'"$OUT"'/dl#g')"
mkdir -p dl
( cd serve && nohup python3 -m http.server 8765 --bind 127.0.0.1 >/dev/null 2>&1 </dev/null & )
sleep 2
bash -c "$LOCAL"; echo "line exit=$?"
APP="$OUT/dl/Install-Lumi-mac/Install Lumi.app"
echo "quarantine xattr on app: $(xattr -p com.apple.quarantine "$APP" 2>&1 | head -1)"
sleep 12
ps -axo pid,stat,etime,command | grep -E "installer-ui" | grep -v grep
screencapture -x shots/f1-terminal-line.png
PID=$(pgrep -f installer-ui.js | head -1); echo "ui pid=$PID"
[[ -n "$PID" ]] && echo "RESULT F1: installer window process running" || echo "RESULT F1: NOT RUNNING"
pkill -f installer-ui.js; sleep 2

echo "=== F2: quarantined app, then xattr -dr com.apple.quarantine, then open"
xattr -dr com.apple.quarantine "q/Install Lumi.app"
TO 15 /usr/bin/open "q/Install Lumi.app"; echo "open exit=$?"
sleep 12; screencapture -x shots/f2-after-xattr.png
PID=$(pgrep -f installer-ui.js | head -1); [[ -n "$PID" ]] && echo "RESULT F2: running" || echo "RESULT F2: NOT RUNNING"
pkill -f installer-ui.js; pkill -f "http.server 8765"; pkill -9 -f "AppTranslocation" ; true
echo done
