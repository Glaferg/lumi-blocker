#!/bin/bash
# Drive the published Install Lumi.app / Uninstall Lumi.app GUIs on a
# fresh GitHub-hosted macOS runner. Does not modify the installer itself.
set -u

TAG="${LUMI_RELEASE_TAG:-v1.9.2.0}"
ROOT="${LUMI_E2E_DIR:-${RUNNER_TEMP:-/tmp}/lumi-e2e}"
ASSET_BASE="https://github.com/Glaferg/lumi-blocker/releases/download/${TAG}"
HERE="$(cd "$(dirname "$0")" && pwd)"
UI_JS="${HERE}/mac-e2e-ui.js"

SHOTS="${ROOT}/shots"
LOGS="${ROOT}/logs"
WORK="${ROOT}/work"
REPORT="${ROOT}/report.txt"
TIMING="${ROOT}/timings.txt"
RESULT="${ROOT}/results.txt"

mkdir -p "$SHOTS" "$LOGS" "$WORK"
: > "$REPORT"
: > "$TIMING"
: > "$RESULT"

PASS=0
FAIL=0
JOB_RC=0

ts() { date '+%H:%M:%S'; }
log() { printf '[%s] %s\n' "$(ts)" "$*" | tee -a "$REPORT"; }
note() { printf '%s\n' "$*" | tee -a "$RESULT"; }
pass() { PASS=$((PASS + 1)); note "PASS  $1"; log "PASS  $1"; }
fail() { FAIL=$((FAIL + 1)); JOB_RC=1; note "FAIL  $1"; log "FAIL  $1"; }
info() { note "INFO  $1"; log "INFO  $1"; }

PHASE=""
PHASE_T0=0
phase_start() {
  PHASE="$1"
  PHASE_T0=$(date +%s)
  log "---- phase start: $PHASE ----"
}
phase_end() {
  local now rc="ok"
  now=$(date +%s)
  [[ "${1:-ok}" == "ok" ]] || rc="$1"
  printf '%s\t%s\t%ss\n' "$PHASE" "$rc" "$((now - PHASE_T0))" | tee -a "$TIMING"
  log "---- phase end: $PHASE (${rc}, $((now - PHASE_T0))s) ----"
  PHASE=""
}

ui() {
  # Bound every JXA call so a hung ObjC bridge cannot stall the job.
  perl -e 'alarm 20; exec @ARGV' /usr/bin/osascript -l JavaScript "$UI_JS" "$@"
}

# 'open' of a quarantined unsigned app hung the first run for over an hour.
open_timeout() {
  local path="$1" secs="${2:-12}"
  log "open (timeout ${secs}s): $path"
  if perl -e 'alarm shift; exec @ARGV' "$secs" /usr/bin/open "$path" >>"${LOGS}/open.log" 2>&1; then
    return 0
  fi
  log "open timed out or failed (exit $?) for $path"
  return 1
}

dump_windows() {
  local name="${1:-windows}"
  ui windows > "${LOGS}/${name}.json" 2>>"${LOGS}/ui.err" || true
}

find_win() {
  ui find "${1:-install}" 2>>"${LOGS}/ui.err" || true
}

window_id() {
  local kind="${1:-install}"
  python3 -c "
import json,sys
s=sys.stdin.read().strip()
try:
    d=json.loads(s)
except Exception:
    sys.exit(1)
if not d or not d.get('id'):
    sys.exit(1)
print(int(d['id']))
" <<< "$(find_win "$kind")" 2>/dev/null || true
}

shot() {
  local name="$1" kind="${2:-}"
  local dest="${SHOTS}/${name}.png" full="${SHOTS}/${name}-full.png"
  screencapture -x "$full" 2>>"${LOGS}/shot.err" || true
  if [[ -n "$kind" ]]; then
    local id
    id="$(window_id "$kind" || true)"
    if [[ -n "${id:-}" ]]; then
      screencapture -x -o -l "$id" "$dest" 2>>"${LOGS}/shot.err" || cp "$full" "$dest" 2>/dev/null || true
    else
      cp "$full" "$dest" 2>/dev/null || true
    fi
  else
    cp "$full" "$dest" 2>/dev/null || true
  fi
  dump_windows "win-${name}"
  if [[ -s "$dest" ]]; then
    log "shot ${name} ($(wc -c < "$dest" | tr -d ' ') bytes)"
  else
    log "shot ${name} FAILED"
  fi
}

wait_window() {
  local kind="$1" seconds="${2:-30}"
  local i=0
  while (( i < seconds * 2 )); do
    local id
    id="$(window_id "$kind" || true)"
    if [[ -n "${id:-}" ]]; then
      echo "$id"
      return 0
    fi
    sleep 0.5
    i=$((i + 1))
  done
  return 1
}

click_btn() {
  local kind="$1" which="$2" count="$3" mode="${4:-click-layout}"
  log "click ${mode} kind=$kind which=$which count=$count"
  ui "$mode" "$kind" "$which" "$count" | tee -a "${LOGS}/clicks.json" | tee -a "$REPORT"
  printf '\n' >> "${LOGS}/clicks.json"
}

INSTALL_LOG="${HOME}/Library/Logs/Lumi/install.log"
UNINSTALL_LOG="${HOME}/Library/Logs/Lumi/uninstall.log"
# Synthetic origin used only so a runner without Firefox + Lumi can exercise
# the published installer. Matches the format the engine reads from prefs.js.
TEST_UUID="c1e2e3e4-0000-4000-8000-abcd1234ef00"
ORIGIN="moz-extension://${TEST_UUID}"

keep_alive() {
  # Prevent the runner session from sleeping mid-download.
  caffeinate -dimsu -w $$ &
  CAFFEINE_PID=$!
}
cleanup_end() {
  if [[ -n "${CAFFEINE_PID:-}" ]]; then
    kill "$CAFFEINE_PID" 2>/dev/null || true
  fi
  {
    echo
    echo "======== summary ========"
    echo "pass=$PASS fail=$FAIL"
    echo "timings:"
    cat "$TIMING"
    echo "results:"
    cat "$RESULT"
  } | tee -a "$REPORT"
  if [[ -f "$INSTALL_LOG" ]]; then
    cp "$INSTALL_LOG" "${LOGS}/install.log" || true
  fi
  if [[ -f "$UNINSTALL_LOG" ]]; then
    cp "$UNINSTALL_LOG" "${LOGS}/uninstall.log" || true
  fi
  # Final full desktop shot.
  screencapture -x "${SHOTS}/zz-final-desktop.png" 2>/dev/null || true
}
trap cleanup_end EXIT

keep_alive

log "ROOT=$ROOT TAG=$TAG"
log "runner: $(sw_vers 2>/dev/null | tr '\n' ' ')"
log "arch: $(uname -m)  user: $(id -un)"

# Keep the Dock visible so the app icon can be judged in screenshots.
defaults write com.apple.dock autohide -bool false 2>/dev/null || true
killall Dock 2>/dev/null || true
sleep 2

############################################
phase_start "download-release-assets"
cd "$WORK"
if ! curl -fL --retry 3 -o Install-Lumi-mac.zip "${ASSET_BASE}/Install-Lumi-mac.zip"; then
  fail "download Install-Lumi-mac.zip"
  phase_end fail
  exit 1
fi
if ! curl -fL --retry 3 -o Uninstall-Lumi-mac.zip "${ASSET_BASE}/Uninstall-Lumi-mac.zip"; then
  fail "download Uninstall-Lumi-mac.zip"
  phase_end fail
  exit 1
fi
shasum -a 256 Install-Lumi-mac.zip Uninstall-Lumi-mac.zip | tee "${LOGS}/sha256.txt" | tee -a "$REPORT"
pass "downloaded ${TAG} mac zip assets"
phase_end

############################################
phase_start "unzip-ditto"
mkdir -p "${WORK}/install" "${WORK}/uninstall"
ditto -x -k Install-Lumi-mac.zip "${WORK}/install"
ditto -x -k Uninstall-Lumi-mac.zip "${WORK}/uninstall"
APP="${WORK}/install/Install Lumi.app"
UAPP="${WORK}/uninstall/Uninstall Lumi.app"
if [[ ! -d "$APP" ]]; then
  fail "Install Lumi.app missing after ditto"
  phase_end fail
  exit 1
fi
if [[ ! -d "$UAPP" ]]; then
  fail "Uninstall Lumi.app missing after ditto"
  phase_end fail
  exit 1
fi
ls -la "${WORK}/install" "${WORK}/uninstall" | tee "${LOGS}/unzip-ls.txt"
pass "ditto extracted both apps"
# Reveal in Finder so we can judge the icon the user would see.
# Timed; open -R returned quickly on the first run, but do not risk a hang.
perl -e 'alarm shift; exec @ARGV' 15 /usr/bin/open -R "$APP" >>"${LOGS}/open.log" 2>&1 || log "open -R timed out"

sleep 3
shot "01-finder-install-app"
phase_end

############################################
phase_start "gatekeeper"
{
  echo "=== xattr before quarantine ==="
  xattr -l "$APP" || true
  echo "=== codesign ==="
  codesign --verify --deep --strict --verbose=2 "$APP" 2>&1 || true
  codesign -dv --verbose=4 "$APP" 2>&1 || true
} | tee "${LOGS}/codesign.txt"

# Mimic a Safari / browser download.
QTS=$(printf '%x' "$(date +%s)")
QUID=$(uuidgen | tr '[:upper:]' '[:lower:]')
QVAL="0083;${QTS};Safari;${QUID}"
xattr -r -w com.apple.quarantine "$QVAL" "$APP" || true
{
  echo "=== set com.apple.quarantine=${QVAL} ==="
  xattr -l "$APP" || true
  echo "=== spctl --assess after quarantine ==="
  spctl --assess --type execute -vv "$APP" 2>&1 || true
  echo "spctl_exit=$?"
} | tee "${LOGS}/spctl-quarantine.txt"

SPCTL_OUT="$(cat "${LOGS}/spctl-quarantine.txt")"
if grep -qiE 'rejected|unnotar|no usable signature|source=Unknown|not accepted' "${LOGS}/spctl-quarantine.txt"; then
  pass "Gatekeeper rejected the unsigned quarantined app (expected)"
  info "spctl (quarantined): $(grep -iE 'assess|rejected|source|accepted|unnotar' "${LOGS}/spctl-quarantine.txt" | tr '\n' ' | ')"
else
  info "Gatekeeper result was not a clear rejection; see logs/spctl-quarantine.txt"
  # Not necessarily a product failure — record and continue.
fi

# Try launching while still quarantined, to capture the user-facing dialog.
# Close Finder first so the dialog is not hidden. Never let open block the job.
perl -e 'alarm 15; exec @ARGV' osascript -e 'tell application "Finder" to close every window' 2>/dev/null || true
sleep 1
shot "02-before-quarantined-open"
open_timeout "$APP" 15 || true
sleep 3
shot "03-quarantined-open"
dump_windows "quarantined-open"
# Dismiss the Gatekeeper agent without clicking 'Move to Trash'.
killall CoreServicesUIAgent 2>/dev/null || true
killall UserNotificationCenter 2>/dev/null || true
sleep 1

xattr -dr com.apple.quarantine "$APP" || true
{
  echo "=== xattr after clearing quarantine ==="
  xattr -l "$APP" || true
  echo "=== spctl after clearing quarantine ==="
  spctl --assess --type execute -vv "$APP" 2>&1 || true
} | tee "${LOGS}/spctl-cleared.txt"
pass "cleared quarantine after recording Gatekeeper"
phase_end

############################################
phase_start "seed-firefox-origin"
PROF="${HOME}/Library/Application Support/Firefox/Profiles/e2e00000.default-release"
mkdir -p "$PROF"
cat > "${PROF}/prefs.js" <<EOF
user_pref("extensions.webextensions.uuids", "{\"firefox-ctl@gabriel.local\":\"${TEST_UUID}\"}");
EOF
FOUND=$(grep -o 'firefox-ctl@gabriel\.local\\":\\"[0-9A-Fa-f-]\{36\}' "${PROF}/prefs.js" | sed 's/.*\\"//')
if [[ "$FOUND" == "$TEST_UUID" ]]; then
  pass "seeded Firefox prefs.js with test origin ${ORIGIN}"
else
  fail "prefs.js seed did not match installer grep (got: ${FOUND:-empty})"
  phase_end fail
  exit 1
fi
info "harness: Firefox+Lumi is required by the published installer; this seed is a stand-in for that profile"
phase_end

############################################
phase_start "launch-installer-gui"
# Close Finder windows so they do not cover the installer.
perl -e 'alarm 15; exec @ARGV' osascript -e 'tell application "Finder" to close every window' 2>/dev/null || true
sleep 1
shot "04-desktop-before-launch"

LAUNCHES=0
WIN_ID=""
launch_once() {
  LAUNCHES=$((LAUNCHES + 1))
  log "open Install Lumi.app (attempt ${LAUNCHES})"
  open_timeout "$APP" 15 || true
}
launch_once
if WIN_ID="$(wait_window install 25)"; then
  pass "installer window appeared on first open (id ${WIN_ID})"
  FIRST_LAUNCH="clean"
else
  info "no installer window after first open (25s); trying a second open"
  shot "05-no-window-first-open"
  launch_once
  if WIN_ID="$(wait_window install 25)"; then
    fail "installer window needed a second open (id ${WIN_ID})"
    FIRST_LAUNCH="double"
  else
    fail "installer window never appeared after two open attempts"
    shot "05-no-window-second-open"
    dump_windows "no-window"
    ps aux | tee "${LOGS}/ps-after-open.txt"
    phase_end fail
    exit 1
  fi
fi
sleep 2  # fade-in
shot "06-welcome" install
phase_end

############################################
phase_start "drive-install"
# Click Continue. Engine should then create the install log.
rm -f "$INSTALL_LOG"
click_btn install primary 2 click-layout
sleep 3
if [[ ! -f "$INSTALL_LOG" ]]; then
  info "Continue click (layout) did not start the engine; retrying with flipped coordinates"
  click_btn install primary 2 click-flipped
  sleep 4
fi
if [[ ! -f "$INSTALL_LOG" ]]; then
  # One more try: click the obvious left pill, then the right one is Not now — don't.
  info "engine still not started; clicking primary again"
  click_btn install primary 2 click-layout
  sleep 4
fi
if [[ -f "$INSTALL_LOG" ]]; then
  pass "Continue started the install engine (install.log created)"
else
  fail "Continue did not start the install engine (no install.log)"
  shot "07-continue-failed" install
  phase_end fail
  exit 1
fi

shot "07-after-continue" install

ASKED_RESTART=0
CLICKED_RESTART=0
LAST_SHOT_STEP=""
LAST_PERIOD=0
INSTALL_OK=0
T_DRIVE=$(date +%s)
# Model download can take a while on a cold runner.
LIMIT=3600

step_from_log() {
  if [[ ! -f "$INSTALL_LOG" ]]; then
    echo ""
    return
  fi
  # Prefer the most recent "Step N of 5" / "Getting the Gemma" style lines.
  grep -E 'Step [1-5] of 5|Setup completed successfully|Asking in the window|FAIL|couldn.t|Gemma couldn' "$INSTALL_LOG" | tail -n 1 || true
}

while true; do
  now=$(date +%s)
  elapsed=$((now - T_DRIVE))
  if (( elapsed > LIMIT )); then
    fail "install did not finish within ${LIMIT}s"
    shot "08-timeout" install
    break
  fi

  if [[ -f "$INSTALL_LOG" ]]; then
    if grep -q 'Setup completed successfully' "$INSTALL_LOG"; then
      INSTALL_OK=1
      pass "install log reports Setup completed successfully"
      break
    fi
    if grep -q 'Asking in the window before restarting Ollama' "$INSTALL_LOG"; then
      if [[ "$ASKED_RESTART" -eq 0 ]]; then
        ASKED_RESTART=1
        sleep 1
        shot "08-ask-restart" install
        click_btn install primary 2 click-layout
        CLICKED_RESTART=1
        info "clicked Restart Ollama"
        sleep 2
        # If still asking (click missed), try flipped.
        # The engine removes the answers file after reading; a missed click
        # means the ask screen stays up. Wait briefly and retry once.
        sleep 3
      fi
    fi
    # Failure lines the engine writes, or typical user-facing errors.
    if grep -qE 'couldn'\''t finish|Gemma couldn'\''t|Ollama didn'\''t finish|needs Lumi'\''s own extension origin|Setup details were saved' "$INSTALL_LOG"; then
      # The success path also might not include these. If DONE wasn't emitted
      # and we see a failure after the process likely ended, stop.
      if ! grep -q 'Setup completed successfully' "$INSTALL_LOG"; then
        # Give it a few seconds in case a later retry succeeds; only bail if
        # the window looks like the error screen for a while AND no more log growth.
        sleep 5
        if ! grep -q 'Setup completed successfully' "$INSTALL_LOG"; then
          if ! pgrep -f 'Install Lumi.command' >/dev/null 2>&1; then
            fail "installer engine stopped without success (see install.log)"
            shot "08-error" install
            break
          fi
        fi
      fi
    fi
  fi

  # Periodic screenshots: first time we see a new step, plus every 30s.
  cur="$(step_from_log)"
  if [[ -n "$cur" && "$cur" != "$LAST_SHOT_STEP" ]]; then
    LAST_SHOT_STEP="$cur"
    safe=$(printf '%s' "$cur" | tr -cd 'A-Za-z0-9._- ' | tr ' ' '_' | cut -c1-60)
    shot "09-step-${safe}" install
    log "progress: $cur"
  fi
  if (( elapsed - LAST_PERIOD >= 30 )); then
    LAST_PERIOD=$elapsed
    shot "09-period-${elapsed}s" install
    log "still running at ${elapsed}s; last log: $(tail -n 1 "$INSTALL_LOG" 2>/dev/null || echo none)"
  fi
  sleep 2
done

if [[ "$INSTALL_OK" -eq 1 ]]; then
  # Capture the brief 'Installation complete' hold, then the ready screen.
  shot "10-done-hold" install
  sleep 5
  shot "11-ready" install
  # Close the ready window so it does not cover the uninstaller.
  click_btn install single 1 click-layout
  sleep 2
  if [[ -n "$(window_id install || true)" ]]; then
    click_btn install single 1 click-flipped
    sleep 2
  fi
  if [[ -n "$(window_id install || true)" ]]; then
    info "Close click did not dismiss the installer; quitting via osascript/kill"
    perl -e 'alarm 15; exec @ARGV' osascript -e 'tell application "System Events" to set procs to (every process whose name is "Install Lumi" or name is "osascript")' 2>/dev/null || true
    # Soft quit: find pid of installer UI.
    pkill -f 'installer-ui.js' 2>/dev/null || true
    sleep 1
  fi
  shot "12-after-close"
fi

if [[ "$ASKED_RESTART" -eq 1 ]]; then
  info "installer asked to restart Ollama (clicked=${CLICKED_RESTART})"
else
  info "installer did not ask to restart Ollama (fresh start, expected if Ollama was not already running)"
fi
cp -f "$INSTALL_LOG" "${LOGS}/install.log" 2>/dev/null || true
phase_end "$([[ "$INSTALL_OK" -eq 1 ]] && echo ok || echo fail)"

############################################
phase_start "verify-install"
VERIFY_RC=0
{
  echo "=== sw_vers / arch ==="
  sw_vers
  uname -m
  echo "=== Ollama.app ==="
  if [[ -d "${HOME}/Applications/Ollama.app" ]]; then
    echo "present: ${HOME}/Applications/Ollama.app"
    ls -la "${HOME}/Applications/Ollama.app/Contents/MacOS" 2>/dev/null | head
  else
    echo "MISSING ~/Applications/Ollama.app"
  fi
  if [[ -d "/Applications/Ollama.app" ]]; then
    echo "also present: /Applications/Ollama.app"
  fi
  echo "=== ollama processes ==="
  pgrep -lf -i ollama || echo "(none)"
  echo "=== ollama list ==="
  CLI=""
  if [[ -x "${HOME}/Applications/Ollama.app/Contents/Resources/ollama" ]]; then
    CLI="${HOME}/Applications/Ollama.app/Contents/Resources/ollama"
  elif [[ -x "/Applications/Ollama.app/Contents/Resources/ollama" ]]; then
    CLI="/Applications/Ollama.app/Contents/Resources/ollama"
  elif command -v ollama >/dev/null; then
    CLI="$(command -v ollama)"
  fi
  echo "cli=${CLI:-missing}"
  if [[ -n "$CLI" ]]; then
    "$CLI" list || true
  fi
  echo "=== launchctl getenv OLLAMA_ORIGINS ==="
  launchctl getenv OLLAMA_ORIGINS || echo "(unset)"
  echo "=== LaunchAgent / helper ==="
  ls -la "${HOME}/Library/LaunchAgents/com.lumi.ollama-origins.plist" 2>&1 || true
  ls -la "${HOME}/Library/Application Support/Lumi/" 2>&1 || true
  echo "=== origin file ==="
  cat "${HOME}/Library/Application Support/Lumi/ollama-origin.txt" 2>&1 || true
  echo "=== curl /api/version ==="
  curl -sS --max-time 5 http://127.0.0.1:11434/api/version || echo "version-failed"
  echo
  echo "=== curl POST /api/show Origin=${ORIGIN} ==="
  curl -sS -D "${LOGS}/show-headers.txt" -o "${LOGS}/show-body.txt" --max-time 15 \
    -X POST -H "Origin: ${ORIGIN}" -H "Content-Type: application/json" \
    -d '{"model":"gemma3:4b"}' http://127.0.0.1:11434/api/show || echo "show-failed"
  echo
  echo "--- headers ---"
  cat "${LOGS}/show-headers.txt" 2>/dev/null || true
  echo "--- body (first 20 lines) ---"
  head -n 20 "${LOGS}/show-body.txt" 2>/dev/null || true
  echo "=== install.log tail ==="
  tail -n 80 "$INSTALL_LOG" 2>/dev/null || true
} | tee "${LOGS}/verify-install.txt"

if [[ -d "${HOME}/Applications/Ollama.app" ]] || [[ -d "/Applications/Ollama.app" ]]; then
  pass "Ollama.app is installed"
else
  fail "Ollama.app is not installed"
  VERIFY_RC=1
fi
if pgrep -i ollama >/dev/null 2>&1; then
  pass "Ollama process is running"
else
  fail "Ollama process is not running"
  VERIFY_RC=1
fi
if [[ -n "${CLI:-}" ]] && "$CLI" list 2>/dev/null | grep -q 'gemma3:4b'; then
  pass "ollama list shows gemma3:4b"
else
  fail "ollama list does not show gemma3:4b"
  VERIFY_RC=1
fi
ORIGINS_NOW="$(launchctl getenv OLLAMA_ORIGINS || true)"
if [[ ",${ORIGINS_NOW}," == *",${ORIGIN},"* ]]; then
  pass "OLLAMA_ORIGINS includes ${ORIGIN} (value: ${ORIGINS_NOW})"
else
  fail "OLLAMA_ORIGINS is '${ORIGINS_NOW}' (expected to include ${ORIGIN})"
  VERIFY_RC=1
fi
if [[ -f "${HOME}/Library/LaunchAgents/com.lumi.ollama-origins.plist" ]]; then
  pass "LaunchAgent com.lumi.ollama-origins.plist is present"
else
  fail "LaunchAgent plist is missing"
  VERIFY_RC=1
fi
if [[ -x "${HOME}/Library/Application Support/Lumi/ollama-origins.sh" ]]; then
  pass "helper ollama-origins.sh is present"
else
  fail "helper ollama-origins.sh is missing"
  VERIFY_RC=1
fi
if grep -qE '^HTTP/.* 200' "${LOGS}/show-headers.txt" 2>/dev/null; then
  pass "POST /api/show with Origin ${ORIGIN} returned HTTP 200"
else
  fail "POST /api/show with Origin ${ORIGIN} did not return HTTP 200"
  VERIFY_RC=1
fi
if grep -i 'Access-Control-Allow-Origin' "${LOGS}/show-headers.txt" 2>/dev/null | grep -q "${ORIGIN}"; then
  pass "Access-Control-Allow-Origin echoes the moz-extension origin"
else
  info "ACAO header: $(grep -i 'Access-Control-Allow-Origin' "${LOGS}/show-headers.txt" 2>/dev/null || echo none)"
fi
if [[ "$FIRST_LAUNCH" == "clean" && "$INSTALL_OK" -eq 1 ]]; then
  pass "first launch was enough (no double start needed)"
fi
phase_end "$([[ $VERIFY_RC -eq 0 ]] && echo ok || echo fail)"

############################################
phase_start "run-uninstaller-gui"
# Clear leftover installer windows.
pkill -f 'installer-ui.js' 2>/dev/null || true
sleep 1
shot "13-before-uninstall"
# Quarantine not required for the uninstaller path, but record spctl.
{
  echo "=== uninstaller codesign / spctl (no quarantine set) ==="
  codesign --verify --deep --strict --verbose=2 "$UAPP" 2>&1 || true
  spctl --assess --type execute -vv "$UAPP" 2>&1 || true
} | tee "${LOGS}/spctl-uninstall.txt"

open_timeout "$UAPP" 15 || true
if ! wait_window uninstall 25 >/dev/null; then
  fail "uninstaller window did not appear on first open; retrying"
  shot "14-uninstall-no-window-first"
  open_timeout "$UAPP" 15 || true
  if ! wait_window uninstall 25 >/dev/null; then
    fail "uninstaller window never appeared"
    shot "14-uninstall-no-window"
    phase_end fail
    # Skip drive; still try to report.
    exit 1
  fi
else
  pass "uninstaller window appeared on first open"
fi
sleep 2
shot "14-uninstall-welcome" uninstall

rm -f "$UNINSTALL_LOG"
click_btn uninstall primary 2 click-layout
sleep 3
if [[ ! -f "$UNINSTALL_LOG" ]]; then
  info "Remove Lumi click missed; retrying with flipped coordinates"
  click_btn uninstall primary 2 click-flipped
  sleep 4
fi
if [[ -f "$UNINSTALL_LOG" ]]; then
  pass "Remove Lumi started the uninstall engine"
else
  fail "Remove Lumi did not start the uninstall engine"
  shot "15-uninstall-continue-failed" uninstall
fi

# If the app asks about removing Ollama, choose Remove Ollama (primary).
T_UN=$(date +%s)
UN_OK=0
UN_ASKED=0
while true; do
  now=$(date +%s)
  if (( now - T_UN > 300 )); then
    fail "uninstall did not finish within 300s"
    shot "16-uninstall-timeout" uninstall
    break
  fi
  if [[ -f "$UNINSTALL_LOG" ]] && grep -q 'Lumi has been removed' "$UNINSTALL_LOG"; then
    UN_OK=1
    pass "uninstall log reports Lumi has been removed"
    break
  fi
  # The engine emits ASK ollama and waits for an answers file. Detect via log.
  if [[ "$UN_ASKED" -eq 0 ]] && [[ -f "$UNINSTALL_LOG" ]] && grep -qiE 'Waiting for you to choose whether to remove Ollama|Also remove Ollama' "$UNINSTALL_LOG"; then
    UN_ASKED=1
    sleep 1
    shot "15-uninstall-ask-ollama" uninstall
    click_btn uninstall primary 2 click-layout
    info "clicked Remove Ollama"
    sleep 3
    # Retry flipped if the log still shows waiting and no further progress.
    if ! grep -qE 'User chose to remove|Leaving Ollama|Removing .*Ollama.app|Ollama was removed' "$UNINSTALL_LOG"; then
      click_btn uninstall primary 2 click-flipped
      sleep 2
    fi
  fi
  # If the engine exited without success.
  if [[ -f "$UNINSTALL_LOG" ]] && ! pgrep -f 'Uninstall Lumi.command' >/dev/null 2>&1; then
    sleep 2
    if grep -q 'Lumi has been removed' "$UNINSTALL_LOG"; then
      UN_OK=1
      pass "uninstall log reports Lumi has been removed"
      break
    fi
    if (( now - T_UN > 15 )) && [[ "$UN_ASKED" -eq 1 || -s "$UNINSTALL_LOG" ]]; then
      # May still be in the UI hold/fade; check a little longer via the file only.
      if grep -qE 'couldn'\''t finish|Nothing was changed' "$UNINSTALL_LOG"; then
        fail "uninstaller engine stopped without success"
        shot "16-uninstall-error" uninstall
        break
      fi
    fi
  fi
  sleep 1
done

if [[ "$UN_OK" -eq 1 ]]; then
  shot "16-uninstall-done" uninstall
  sleep 5
  shot "17-uninstall-ready" uninstall
  click_btn uninstall single 1 click-layout
  sleep 2
  pkill -f 'uninstaller-ui.js' 2>/dev/null || true
fi
cp -f "$UNINSTALL_LOG" "${LOGS}/uninstall.log" 2>/dev/null || true
phase_end "$([[ "$UN_OK" -eq 1 ]] && echo ok || echo fail)"

############################################
phase_start "verify-uninstall"
{
  echo "=== after uninstall ==="
  echo "Ollama.app home: $([[ -d "${HOME}/Applications/Ollama.app" ]] && echo PRESENT || echo gone)"
  echo "Ollama.app /Applications: $([[ -d /Applications/Ollama.app ]] && echo PRESENT || echo gone)"
  echo "LaunchAgent: $([[ -f "${HOME}/Library/LaunchAgents/com.lumi.ollama-origins.plist" ]] && echo PRESENT || echo gone)"
  echo "helper: $([[ -e "${HOME}/Library/Application Support/Lumi/ollama-origins.sh" ]] && echo PRESENT || echo gone)"
  echo "origin file: $([[ -e "${HOME}/Library/Application Support/Lumi/ollama-origin.txt" ]] && echo PRESENT || echo gone)"
  echo "install.log: $([[ -e "${HOME}/Library/Logs/Lumi/install.log" ]] && echo PRESENT || echo gone)"
  echo "support dir:"; ls -la "${HOME}/Library/Application Support/Lumi" 2>&1 || true
  echo "OLLAMA_ORIGINS=$(launchctl getenv OLLAMA_ORIGINS || echo unset)"
  echo "ollama processes:"; pgrep -lf -i ollama || echo "(none)"
  if command -v ollama >/dev/null; then
    ollama list || true
  fi
  echo "=== ~/.ollama (models leftover?) ==="
  ls -la "${HOME}/.ollama" 2>&1 | head || true
  ls "${HOME}/.ollama/models/manifests/registry.ollama.ai/library/gemma3" 2>&1 || echo "no gemma3 manifest dir"
  echo "=== uninstall.log ==="
  cat "$UNINSTALL_LOG" 2>/dev/null || true
} | tee "${LOGS}/verify-uninstall.txt"

if [[ ! -f "${HOME}/Library/LaunchAgents/com.lumi.ollama-origins.plist" ]]; then
  pass "LaunchAgent removed"
else
  fail "LaunchAgent still present after uninstall"
fi
if [[ ! -e "${HOME}/Library/Application Support/Lumi/ollama-origins.sh" ]]; then
  pass "helper script removed"
else
  fail "helper script still present after uninstall"
fi
if [[ ! -e "${HOME}/Library/Application Support/Lumi/ollama-origin.txt" ]]; then
  pass "origin file removed"
else
  fail "origin file still present after uninstall"
fi
ORIGINS_AFTER="$(launchctl getenv OLLAMA_ORIGINS || true)"
if [[ -z "$ORIGINS_AFTER" || ",${ORIGINS_AFTER}," != *",${ORIGIN},"* ]]; then
  pass "Lumi origin cleared from OLLAMA_ORIGINS (value: '${ORIGINS_AFTER}')"
else
  fail "Lumi origin still in OLLAMA_ORIGINS (${ORIGINS_AFTER})"
fi
if [[ ! -d "${HOME}/Applications/Ollama.app" ]]; then
  pass "~/Applications/Ollama.app removed"
else
  fail "~/Applications/Ollama.app still present (Remove Ollama was requested)"
fi
if [[ -e "${HOME}/Library/Logs/Lumi/install.log" ]]; then
  fail "install.log still present (uninstaller should remove it)"
else
  pass "install.log removed"
fi
# Model: if Ollama is gone, ollama rm may have run first. Manifest leftovers are noted.
if [[ -d "${HOME}/.ollama/models/manifests/registry.ollama.ai/library/gemma3/4b" ]]; then
  info "gemma3:4b manifest still under ~/.ollama after uninstall (possible leftover)"
else
  pass "gemma3:4b manifest not present under ~/.ollama"
fi
shot "18-after-uninstall"
phase_end

log "done. pass=$PASS fail=$FAIL"
exit $JOB_RC
