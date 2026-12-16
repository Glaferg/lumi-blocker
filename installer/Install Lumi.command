#!/bin/bash
# Lumi Thorough Mode installer __LUMI_VERSION__.
# macOS only. Uses the Ollama.app bundled CLI. No Homebrew, no Xcode, no Python.
# Safe to run again. It does not change any other software.
set -euo pipefail

EXT_ID="firefox-ctl@gabriel.local"
MODEL="gemma3:4b"
AGENT_LABEL="com.lumi.ollama-origins"
TOTAL_STEPS=5

BG_PID=""
TMP_DIR=""
PULL_LOG=""
PROGRESS_ACTIVE=0
USE_COLOR=0

# Machine-readable channel for Install Lumi.app. The window starts this script
# as: bash "Install Lumi.command" --gui EVENTS_FILE ANSWERS_FILE
# Events are tab-separated lines: STEP n total title | LINE text |
# PROGRESS pct-or-dash text | ASK restart question | DONE text | FAIL problem hint log
LUMI_EVENTS=""
LUMI_ANSWERS=""
if [[ "${1:-}" == "--gui" ]]; then
  LUMI_EVENTS="${2:-}"
  LUMI_ANSWERS="${3:-}"
  shift 3 || shift $#
fi
LAST_PROBLEM=""
LAST_HINT=""
# shellcheck disable=SC2088
LOG_DISPLAY='~/Library/Logs/Lumi/install.log'
FINISHED=0

emit() {
  [[ -n "${LUMI_EVENTS}" ]] || return 0
  local IFS=$'\t'
  printf '%s\n' "$*" >> "${LUMI_EVENTS}" 2>/dev/null || true
}

ESC=$'\033'
RESET=""
CLR_EOL=""
BG_SLATE=""
FG_CREAM=""
FG_SAGE=""
FG_BLUE=""
FG_MUTE=""

if [[ -t 1 && -z "${NO_COLOR:-}" && "${TERM:-}" != "dumb" ]]; then
  if [[ "${COLORTERM:-}" == "truecolor" || "${COLORTERM:-}" == "24bit" || "${TERM:-}" == *256color* || "${TERM_PROGRAM:-}" == "Apple_Terminal" || "${TERM_PROGRAM:-}" == "iTerm.app" || "${TERM_PROGRAM:-}" == "WezTerm" || "${TERM_PROGRAM:-}" == "ghostty" ]]; then
    USE_COLOR=1
    RESET="${ESC}[0m"
    CLR_EOL="${ESC}[K"
    if [[ "${COLORTERM:-}" == "truecolor" || "${COLORTERM:-}" == "24bit" ]]; then
      BG_SLATE="${ESC}[48;2;30;34;42m"
      FG_CREAM="${ESC}[38;2;229;233;240m"
      FG_SAGE="${ESC}[38;2;163;190;140m"
      FG_BLUE="${ESC}[38;2;106;140;175m"
      FG_MUTE="${ESC}[38;2;166;174;189m"
    else
      BG_SLATE="${ESC}[48;5;235m"
      FG_CREAM="${ESC}[38;5;255m"
      FG_SAGE="${ESC}[38;5;108m"
      FG_BLUE="${ESC}[38;5;67m"
      FG_MUTE="${ESC}[38;5;249m"
    fi
  fi
fi

finish_progress_line() {
  if [[ "${PROGRESS_ACTIVE}" -eq 1 ]]; then
    if [[ "${USE_COLOR}" -eq 1 ]]; then
      printf '\r%s%s%s' "${BG_SLATE}" "${CLR_EOL}" "${RESET}"
    else
      printf '\r\033[K'
    fi
    PROGRESS_ACTIVE=0
  fi
}

_emit_line() {
  local color="$1"
  shift
  finish_progress_line
  if [[ "${USE_COLOR}" -eq 1 ]]; then
    printf '%s%s%s%s%s\n' "${BG_SLATE}" "${color}" "$*" "${CLR_EOL}" "${RESET}"
  else
    printf '%s\n' "$*"
  fi
  if [[ -n "$*" ]]; then
    emit LINE "$(printf '%s' "$*" | sed 's/^ *//')"
  fi
}

say() {
  [[ -n "$*" ]] && LAST_PROBLEM="$(printf '%s' "$*" | sed 's/^ *//')" && LAST_HINT=""
  _emit_line "${FG_CREAM}" "$*"
}
say_blue() { _emit_line "${FG_BLUE}" "$*"; }
say_sage() { _emit_line "${FG_SAGE}" "$*"; }
say_muted() {
  case "$*" in
    *"Setup details were saved to"*) ;;
    *) LAST_HINT="$(printf '%s' "$*" | sed 's/^ *//')" ;;
  esac
  _emit_line "${FG_MUTE}" "$*"
}

say_step() {
  local num="$1"
  local title="$2"
  emit STEP "${num}" "${TOTAL_STEPS}" "${title}"
  say ""
  say_blue "Step ${num} of ${TOTAL_STEPS} — ${title}"
}

say_prompt() {
  finish_progress_line
  if [[ "${USE_COLOR}" -eq 1 ]]; then
    printf '%s%s%s%s' "${BG_SLATE}" "${FG_CREAM}" "$*" "${CLR_EOL}"
  else
    printf '%s' "$*"
  fi
}

show_progress_line() {
  local msg="$1"
  local pct="${2:--}"
  emit PROGRESS "${pct}" "$(printf '%s' "${msg}" | sed 's/^ *//')"
  [[ -t 1 ]] || return 0
  PROGRESS_ACTIVE=1
  if [[ "${USE_COLOR}" -eq 1 ]]; then
    printf '\r%s%s%s%s%s' "${BG_SLATE}" "${FG_MUTE}" "${msg}" "${CLR_EOL}" "${RESET}"
  else
    printf '\r%s' "${msg}"
  fi
}

dots_for() {
  case $(($1 % 3)) in
    0) printf '.' ;;
    1) printf '..' ;;
    *) printf '...' ;;
  esac
}

# shellcheck disable=SC2317
cleanup() {
  local rc=$?
  if [[ "${rc}" -ne 0 && "${FINISHED}" -eq 0 ]]; then
    local problem="${LAST_PROBLEM}" hint="${LAST_HINT}"
    [[ -n "${problem}" ]] || problem="Lumi could not finish setting up this time."
    [[ -n "${hint}" ]] || hint="Run Install Lumi again whenever you like."
    emit FAIL "${problem}" "${hint}" "${LOG_DISPLAY}"
  fi
  if [[ -n "${BG_PID}" ]]; then
    kill "${BG_PID}" >/dev/null 2>&1 || true
    wait "${BG_PID}" >/dev/null 2>&1 || true
    BG_PID=""
  fi
  if [[ -n "${TMP_DIR}" && -d "${TMP_DIR}" ]]; then
    rm -rf "${TMP_DIR}"
    TMP_DIR=""
  fi
  if [[ -n "${PULL_LOG}" && -f "${PULL_LOG}" ]]; then
    rm -f "${PULL_LOG}"
    PULL_LOG=""
  fi
  if [[ "${USE_COLOR}" -eq 1 ]]; then
    printf '%s' "${RESET}"
  fi
}
trap cleanup EXIT
trap 'exit 143' TERM HUP INT

if [[ "${1:-}" == "--dry-run" ]]; then
  printf '%s\n' "dry-run: would install Ollama.app if it is missing (official macOS download, no Homebrew)"
  printf '%s\n' "dry-run: would start the Ollama server from the app only when it is not already running"
  printf '%s\n' "dry-run: would use the bundled CLI at Ollama.app/Contents/Resources/ollama"
  printf '%s\n' "dry-run: would set OLLAMA_ORIGINS to this install's extension origin, keeping any origins already set"
  printf '%s\n' "dry-run: would not quit Ollama, and would not add a login item"
  printf '%s\n' "dry-run: would ask before restarting Ollama if POST /api/show is blocked"
  printf '%s\n' "dry-run: would check readiness with POST /api/show and an Origin header, and only treat HTTP 200 as ready"
  printf '%s\n' "dry-run: --uninstall removes ~/Library/LaunchAgents/${AGENT_LABEL}.plist"
  printf '%s\n' "dry-run: would run: ollama pull ${MODEL}"
  printf '%s\n' "dry-run: would not register a Python native host"
  printf '%s\n' "dry-run: would show ${TOTAL_STEPS} plain-language steps and save verbose logs to ~/Library/Logs/Lumi/install.log"
  printf '%s\n' "dry-run: Thorough for ${EXT_ID} talks to Ollama on this Mac"
  printf '%s\n' "Lumi Thorough Mode dry-run complete."
  exit 0
fi

if [[ "$(uname -s)" != "Darwin" ]]; then
  say "This installer supports macOS."
  exit 1
fi

ORIGIN="${LUMI_ORIGIN:-__LUMI_ORIGIN__}"
LAUNCH_DIR="${HOME}/Library/LaunchAgents"
AGENT="${LAUNCH_DIR}/${AGENT_LABEL}.plist"
SUPPORT="${HOME}/Library/Application Support/Lumi"
HELPER="${SUPPORT}/ollama-origins.sh"
LOG_DIR="${HOME}/Library/Logs/Lumi"
LOG_FILE="${LOG_DIR}/install.log"
UID_NUM="$(id -u)"

init_log() {
  mkdir -p "${LOG_DIR}"
  {
    printf '\n=== Lumi Thorough Mode setup (%s) ===\n' "$(date '+%Y-%m-%d %H:%M:%S %Z')"
  } >> "${LOG_FILE}"
}

log_line() {
  [[ -n "${LOG_FILE:-}" && -d "${LOG_DIR:-}" ]] || return 0
  printf '[%s] %s\n' "$(date '+%H:%M:%S')" "$*" >> "${LOG_FILE}" 2>/dev/null || true
}

log_failure_hint() {
  say_muted "  Setup details were saved to ${LOG_DISPLAY}."
}

strip_origin() {
  local current cleaned part
  if [[ ! "${ORIGIN}" =~ ^moz-extension://[A-Za-z0-9-]+$ ]]; then
    return 0
  fi
  current="$(launchctl getenv OLLAMA_ORIGINS || true)"
  if [[ -z "${current}" ]]; then
    return 0
  fi
  cleaned=""
  IFS=',' read -r -a _parts <<< "${current}"
  for part in "${_parts[@]}"; do
    if [[ -n "${part}" && "${part}" != "${ORIGIN}" ]]; then
      if [[ -n "${cleaned}" ]]; then
        cleaned="${cleaned},${part}"
      else
        cleaned="${part}"
      fi
    fi
  done
  if [[ -z "${cleaned}" ]]; then
    launchctl unsetenv OLLAMA_ORIGINS || true
  elif [[ "${cleaned}" != "${current}" ]]; then
    launchctl setenv OLLAMA_ORIGINS "${cleaned}" || true
  fi
}

if [[ "${1:-}" == "--uninstall" ]]; then
  init_log
  log_line "Running --uninstall"
  launchctl bootout "gui/${UID_NUM}/${AGENT_LABEL}" >>"${LOG_FILE}" 2>&1 || true
  rm -f "${AGENT}"
  rm -f "${HELPER}"
  if [[ ! "${ORIGIN}" =~ ^moz-extension://[A-Za-z0-9-]+$ && -f "${SUPPORT}/ollama-origin.txt" ]]; then
    ORIGIN="$(head -n 1 "${SUPPORT}/ollama-origin.txt" || true)"
  fi
  if [[ "${ORIGIN}" =~ ^moz-extension://[A-Za-z0-9-]+$ ]]; then
    strip_origin >>"${LOG_FILE}" 2>&1 || true
    rm -f "${SUPPORT}/ollama-origin.txt"
  else
    say "OLLAMA_ORIGINS was left set because this installer was not given Lumi's origin."
  fi
  say_sage "Removed the Lumi Ollama origins helper."
  say_muted "Ollama itself was left in place."
  exit 0
fi

# 1.9.2.0: the installer is downloaded prebuilt from Lumi's public release
# page, so it can't carry this Firefox's Lumi origin. Read it (read-only) from
# the Firefox profile that has Lumi installed; newest profile wins.
find_lumi_origin() {
  local base="${HOME}/Library/Application Support/Firefox/Profiles"
  local f uuid newest="" newest_t=0 t
  [[ -d "${base}" ]] || return 1
  for f in "${base}"/*/prefs.js; do
    [[ -f "${f}" ]] || continue
    uuid="$(grep -o 'firefox-ctl@gabriel\.local\\":\\"[0-9A-Fa-f-]\{36\}' "${f}" 2>/dev/null | head -n 1 | sed 's/.*\\"//')"
    [[ -n "${uuid}" ]] || continue
    t="$(stat -f %m "${f}" 2>/dev/null || stat -c %Y "${f}" 2>/dev/null || echo 0)"
    if [[ -z "${newest}" || "${t}" -gt "${newest_t}" ]]; then newest="${uuid}"; newest_t="${t}"; fi
  done
  [[ -n "${newest}" ]] || return 1
  printf 'moz-extension://%s\n' "${newest}"
}
if [[ ! "${ORIGIN}" =~ ^moz-extension://[A-Za-z0-9-]+$ ]]; then
  ORIGIN="$(find_lumi_origin || true)"
fi

if [[ ! "${ORIGIN}" =~ ^moz-extension://[A-Za-z0-9-]+$ ]]; then
  say "This installer needs Lumi's own extension origin, not every Firefox extension."
  say_muted "Open Firefox with Lumi installed, then open this installer again."
  say_muted "Or run: LUMI_ORIGIN=moz-extension://YOUR-ID bash \"Install Lumi.command\""
  exit 1
fi

app_path() {
  if [[ -d "/Applications/Ollama.app" ]]; then
    printf '%s\n' "/Applications/Ollama.app"
    return 0
  fi
  if [[ -d "${HOME}/Applications/Ollama.app" ]]; then
    printf '%s\n' "${HOME}/Applications/Ollama.app"
    return 0
  fi
  return 1
}

bundled_cli() {
  local app
  app="$(app_path)" || return 1
  local cli="${app}/Contents/Resources/ollama"
  if [[ -x "${cli}" ]]; then
    printf '%s\n' "${cli}"
    return 0
  fi
  return 1
}

install_ollama() {
  if app_path >/dev/null 2>&1; then
    log_line "Found existing Ollama at $(app_path)"
    say_sage "  Ollama is already on this Mac."
    return 0
  fi
  local zip rc bytes mb tick=0
  TMP_DIR="$(mktemp -d)"
  zip="${TMP_DIR}/Ollama.zip"
  say "  Downloading Ollama for Mac (this may take a minute)..."
  log_line "Downloading https://ollama.com/download/Ollama-darwin.zip"
  curl -fsSL -o "${zip}" "https://ollama.com/download/Ollama-darwin.zip" >>"${LOG_FILE}" 2>&1 &
  BG_PID=$!
  while kill -0 "${BG_PID}" 2>/dev/null; do
    bytes="$({ [[ -f "${zip}" ]] && wc -c < "${zip}" | tr -d ' '; } || printf '0')"
    if [[ "${bytes}" =~ ^[0-9]+$ && "${bytes}" -gt 0 ]]; then
      mb=$((bytes / 1048576))
      show_progress_line "  Downloading Ollama... ${mb} MB"
    else
      show_progress_line "  Connecting to Ollama download$(dots_for "${tick}")"
    fi
    tick=$((tick + 1))
    sleep 0.5
  done
  rc=0
  wait "${BG_PID}" || rc=$?
  BG_PID=""
  finish_progress_line
  if [[ "${rc}" -ne 0 || ! -s "${zip}" ]]; then
    log_line "Ollama download failed (exit ${rc})"
    say "  Lumi couldn't finish downloading Ollama right now."
    say_muted "  Check your internet connection, then run Install Lumi.command again."
    log_failure_hint
    return 1
  fi

  say "  Adding Ollama to Applications..."
  rc=0
  unzip -oq "${zip}" -d "${TMP_DIR}" >>"${LOG_FILE}" 2>&1 || rc=$?
  if [[ "${rc}" -ne 0 || ! -d "${TMP_DIR}/Ollama.app" ]]; then
    log_line "Ollama unzip failed (exit ${rc})"
    say "  Lumi couldn't open the Ollama download."
    say_muted "  Run Install Lumi.command again to retry the download."
    log_failure_hint
    return 1
  fi
  mkdir -p "${HOME}/Applications"
  rm -rf "${HOME}/Applications/Ollama.app"
  mv "${TMP_DIR}/Ollama.app" "${HOME}/Applications/Ollama.app"
  rm -rf "${TMP_DIR}"
  TMP_DIR=""
  log_line "Installed Ollama to ${HOME}/Applications/Ollama.app"
  say_sage "  Ollama is ready in Applications."
  return 0
}

show_code() {
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' -X POST \
    -H "Origin: ${ORIGIN}" \
    -H "Content-Type: application/json" \
    --max-time 5 \
    -d '{"model":"gemma3:4b"}' \
    "http://127.0.0.1:11434/api/show" 2>>"${LOG_FILE}" || true)"
  if [[ "${code}" =~ ^[0-9]{3}$ ]]; then
    printf '%s' "${code}"
  else
    printf '000'
  fi
}

ask_restart() {
  say "  Ollama is already open, so it hasn't read Lumi's connection setting yet."
  local answer=""
  if [[ -n "${LUMI_EVENTS}" && -n "${LUMI_ANSWERS}" ]]; then
    rm -f "${LUMI_ANSWERS}"
    log_line "Asking in the window before restarting Ollama"
    emit ASK restart "Restart Ollama now so it reads OLLAMA_ORIGINS?"
    local started="${SECONDS}"
    while [[ ! -s "${LUMI_ANSWERS}" ]]; do
      if (( SECONDS - started > 900 )); then
        break
      fi
      sleep 0.2
    done
    answer="$(head -n 1 "${LUMI_ANSWERS}" 2>/dev/null || true)"
    rm -f "${LUMI_ANSWERS}"
  elif [[ ! -t 0 ]]; then
    log_line "Non-interactive stdin; cannot prompt for Ollama restart"
    say_muted "  Quit and reopen Ollama, or run this installer in Terminal and confirm a restart."
    log_failure_hint
    return 1
  else
    say_prompt "  Restart Ollama now so it reads OLLAMA_ORIGINS? [y/N] "
    read -r answer || true
    if [[ "${USE_COLOR}" -eq 1 ]]; then
      printf '%s' "${RESET}"
    fi
  fi
  if [[ "${answer}" != "y" && "${answer}" != "Y" ]]; then
    log_line "User declined Ollama restart"
    say_muted "  Leaving Ollama running. Quit and reopen it once when you are ready."
    return 1
  fi
  log_line "User confirmed Ollama restart; quitting Ollama"
  osascript -e 'tell application "Ollama" to quit' >>"${LOG_FILE}" 2>&1 || true
  local _i
  for _i in 1 2 3 4 5 6 7 8; do
    if ! curl -fs -o /dev/null --max-time 2 "http://127.0.0.1:11434/api/version" 2>>"${LOG_FILE}"; then
      break
    fi
    sleep 1
  done
  if curl -fs -o /dev/null --max-time 2 "http://127.0.0.1:11434/api/version" 2>>"${LOG_FILE}"; then
    log_line "Ollama remained running after quit attempt"
    say "  Ollama is still running without Lumi's origin (it may have been started from Terminal, Homebrew, or as a login item). Stop it and start it again with OLLAMA_ORIGINS set, or quit and reopen the Ollama app."
    log_failure_hint
    return 1
  fi
  log_line "Reopening ${APP}"
  open "${APP}" >>"${LOG_FILE}" 2>&1 || true
  return 0
}

init_log
log_line "Starting Lumi Thorough Mode setup for origin ${ORIGIN}"

if [[ "${USE_COLOR}" -eq 1 && -z "${LUMI_EVENTS}" ]]; then
  printf '%s\033[2J\033[H' "${BG_SLATE}"
fi

say ""
say_blue "Lumi Focus — Thorough Mode Setup"
say_muted "Everything stays on this Mac. Safe to run again."

say_step 1 "Checking Ollama"
install_ollama || exit 1

say_step 2 "Connecting Lumi and Ollama"
APP="$(app_path)"
mkdir -p "${LAUNCH_DIR}" "${SUPPORT}"
cat > "${HELPER}" <<EOF
#!/bin/bash
# Lumi login helper: give Ollama Lumi's origin, then make sure the running
# Ollama actually uses it. Ollama.app can start at login before this runs, and
# then it refuses Lumi (403) until it is restarted. Safe to run again.
origin='${ORIGIN}'
current="\$(launchctl getenv OLLAMA_ORIGINS || true)"
case ",\${current}," in
  *",\${origin},"*) ;;
  *)
    if [[ -z "\${current}" ]]; then
      launchctl setenv OLLAMA_ORIGINS "\${origin}"
    else
      launchctl setenv OLLAMA_ORIGINS "\${current},\${origin}"
    fi ;;
esac
O="\$(launchctl getenv OLLAMA_ORIGINS || true)"
[[ -n "\${LUMI_NO_RESTART:-}" ]] && exit 0
probe() {
  curl -s -o /dev/null -w '%{http_code}' --max-time 5 -X POST \
    -H "Origin: \${origin}" -H 'Content-Type: application/json' \
    -d '{"model":"lumi-origin-check"}' http://127.0.0.1:11434/api/show 2>/dev/null || true
}
missing_env() {
  local pid env_line
  for pid in \$(pgrep -x ollama 2>/dev/null); do
    env_line="\$(ps -wwE -p "\${pid}" -o command= 2>/dev/null || true)"
    case "\${env_line}" in
      *OLLAMA_ORIGINS=*) ;;
      *HOME=*) return 0 ;;
    esac
  done
  return 1
}
restart_ollama() {
  osascript -e 'tell application "Ollama" to quit' >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5; do pgrep -x Ollama >/dev/null 2>&1 || pgrep -x ollama >/dev/null 2>&1 || break; sleep 1; done
  if pgrep -x Ollama >/dev/null 2>&1 || pgrep -x ollama >/dev/null 2>&1; then
    # "User canceled" or a stuck quit: stop it directly.
    pkill -x Ollama >/dev/null 2>&1 || true
    pkill -x ollama >/dev/null 2>&1 || true
    sleep 2
  fi
  open -g -a Ollama --env "OLLAMA_ORIGINS=\${O}" >/dev/null 2>&1 || true
}
restarted=0
for _ in \$(seq 1 30); do
  code="\$(probe)"
  if [[ "\${code}" == "403" ]] || { [[ "\${code}" != "000" && -n "\${code}" ]] && missing_env; }; then
    if [[ "\${restarted}" == "1" ]]; then sleep 2; continue; fi
    restart_ollama
    restarted=1
    sleep 5
    continue
  fi
  if [[ "\${code}" != "000" && -n "\${code}" ]]; then exit 0; fi
  # Ollama is not answering yet (still starting, or not running). Wait a little.
  sleep 2
done
exit 0
EOF
chmod 755 "${HELPER}"

cat > "${AGENT}" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${AGENT_LABEL}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${HELPER}</string>
  </array>
</dict>
</plist>
PLIST
launchctl bootout "gui/${UID_NUM}/${AGENT_LABEL}" >>"${LOG_FILE}" 2>&1 || true
launchctl bootstrap "gui/${UID_NUM}" "${AGENT}" >>"${LOG_FILE}" 2>&1 || true
LUMI_NO_RESTART=1 /bin/bash "${HELPER}" >>"${LOG_FILE}" 2>&1

printf '%s\n' "${ORIGIN}" > "${SUPPORT}/ollama-origin.txt"
log_line "Configured LaunchAgent ${AGENT_LABEL}"
say_sage "  Saved Lumi's connection settings."

say_step 3 "Starting Ollama"
if curl -fs -o /dev/null --max-time 2 "http://127.0.0.1:11434/api/version" 2>>"${LOG_FILE}"; then
  log_line "Ollama already running"
  say "  Ollama is already running."
  if [[ ! -t 0 && -z "${LUMI_EVENTS}" ]]; then
    say_muted "  If Gemma can't connect yet, quit and reopen Ollama once so it reads OLLAMA_ORIGINS."
  fi
else
  log_line "Opening ${APP}"
  say "  Opening the Ollama app..."
  open "${APP}" >>"${LOG_FILE}" 2>&1 || true
fi

ready=0
attempt=0
code="000"
asked=0
while [[ "${attempt}" -lt 30 ]]; do
  attempt=$((attempt + 1))
  code="$(show_code)"
  if [[ "${code}" == "403" && "${asked}" -eq 0 ]]; then
    finish_progress_line
    asked=1
    ask_restart || exit 1
    code="$(show_code)"
    if [[ "${code}" == "403" ]]; then
      if curl -fs -o /dev/null --max-time 2 "http://127.0.0.1:11434/api/version" 2>>"${LOG_FILE}"; then
        log_line "Ollama still returned 403 after restart"
        say "  Ollama is still running without Lumi's origin (it may have been started from Terminal, Homebrew, or as a login item). Stop it and start it again with OLLAMA_ORIGINS set, or quit and reopen the Ollama app."
        log_failure_hint
        exit 1
      fi
    fi
  fi
  if [[ "${code}" == "200" || "${code}" == "404" ]]; then
    ready=1
    break
  fi
  show_progress_line "  Waiting for Ollama$(dots_for "${attempt}")"
  sleep 1
done
finish_progress_line
if [[ "${ready}" -ne 1 ]]; then
  if curl -fs -o /dev/null --max-time 2 "http://127.0.0.1:11434/api/version" 2>>"${LOG_FILE}"; then
    code="$(show_code)"
    if [[ "${code}" == "403" ]]; then
      log_line "Ollama returned 403 while waiting for readiness"
      say "  Ollama is still running without Lumi's origin (it may have been started from Terminal, Homebrew, or as a login item). Stop it and start it again with OLLAMA_ORIGINS set, or quit and reopen the Ollama app."
      log_failure_hint
      exit 1
    fi
  fi
  log_line "Ollama did not become ready within 30s (HTTP ${code})"
  say "  Ollama didn't finish starting up yet."
  say_muted "  Open the Ollama app, then run this installer again."
  log_failure_hint
  exit 1
fi
say_sage "  Ollama is listening and ready."

say_step 4 "Getting the Gemma model ready (${MODEL})"
CLI="$(bundled_cli)" || {
  log_line "Bundled ollama CLI missing inside ${APP}"
  say "  The Ollama app doesn't have its command-line helper inside."
  say_muted "  Reinstall Ollama.app, then run this installer again."
  log_failure_hint
  exit 1
}

say "  Downloading Gemma if needed (about 4 GB, stays on this Mac)..."
PULL_LOG="$(mktemp)"
log_line "Running ${CLI} pull ${MODEL}"
"${CLI}" pull "${MODEL}" >"${PULL_LOG}" 2>&1 &
BG_PID=$!
tick=0
while kill -0 "${BG_PID}" 2>/dev/null; do
  pct="$(tr '\r' '\n' < "${PULL_LOG}" 2>/dev/null | grep -oE '[0-9]{1,3}%' | tail -n 1 || true)"
  if [[ -n "${pct}" ]]; then
    show_progress_line "  Downloading Gemma... ${pct}" "${pct%\%}"
  else
    show_progress_line "  Preparing Gemma$(dots_for "${tick}")"
  fi
  sleep 1
  tick=$((tick + 1))
done
pull_rc=0
wait "${BG_PID}" || pull_rc=$?
BG_PID=""
finish_progress_line
tr '\r' '\n' < "${PULL_LOG}" | sed "s/${ESC}\[[0-9;?]*[A-Za-z]//g" >> "${LOG_FILE}" 2>/dev/null || true
rm -f "${PULL_LOG}"
PULL_LOG=""
if [[ "${pull_rc}" -ne 0 ]]; then
  log_line "ollama pull ${MODEL} failed (exit ${pull_rc})"
  say "  Gemma couldn't finish downloading right now."
  say_muted "  Check your internet connection, then run this installer again."
  log_failure_hint
  exit 1
fi
say_sage "  Gemma is ready on this Mac."

say_step 5 "Checking that Lumi can talk to Gemma"
code="$(show_code)"
if [[ "${code}" == "403" ]]; then
  ask_restart || exit 1
  code="$(show_code)"
fi
if [[ "${code}" == "403" ]]; then
  log_line "Post-pull /api/show returned 403"
  say "  Ollama is still running without Lumi's origin (it may have been started from Terminal, Homebrew, or as a login item). Stop it and start it again with OLLAMA_ORIGINS set, or quit and reopen the Ollama app."
  log_failure_hint
  exit 1
fi
if [[ "${code}" != "200" ]]; then
  log_line "Post-pull /api/show returned HTTP ${code}"
  say "  Gemma didn't answer yet (HTTP ${code})."
  say_muted "  Open the Ollama app, then run this installer again."
  log_failure_hint
  exit 1
fi

log_line "Setup completed successfully (HTTP 200)"
FINISHED=1
say ""
say_sage "Lumi Thorough Mode installed."
say_muted "You can close this window and go back to Firefox."
emit DONE "Lumi Thorough Mode installed."
exit 0
