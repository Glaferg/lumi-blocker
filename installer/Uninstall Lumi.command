#!/bin/bash
# Lumi uninstaller __LUMI_VERSION__.
# macOS. Removes what Install Lumi added. Never touches documents, Firefox
# profiles, or Cold Turkey. Safe to run again.
set -euo pipefail

EXT_ID="firefox-ctl@gabriel.local"
MODEL="gemma3:4b"
AGENT_LABEL="com.lumi.ollama-origins"
TOTAL_STEPS=3

USE_COLOR=0
LUMI_EVENTS=""
LUMI_ANSWERS=""
REMOVE_OLLAMA=""
ASSUME_YES=0
DRY_RUN=0

# Parse args. --gui consumes the next two paths.
while [[ $# -gt 0 ]]; do
  case "$1" in
    --gui)
      LUMI_EVENTS="${2:-}"
      LUMI_ANSWERS="${3:-}"
      shift 3 || shift $#
      ;;
    --dry-run) DRY_RUN=1; shift ;;
    --yes) ASSUME_YES=1; shift ;;
    --remove-ollama) REMOVE_OLLAMA="yes"; shift ;;
    --keep-ollama) REMOVE_OLLAMA="no"; shift ;;
    --help|-h)
      printf '%s\n' "Uninstall Lumi: removes the Lumi helper, login item, and the Gemma model (gemma3:4b)."
      printf '%s\n' "Options: --dry-run  --yes  --remove-ollama  --keep-ollama"
      exit 0
      ;;
    *)
      printf '%s\n' "Unknown option: $1"
      exit 2
      ;;
  esac
done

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

if [[ -t 1 && -z "${NO_COLOR:-}" && "${TERM:-}" != "dumb" && -z "${LUMI_EVENTS}" ]]; then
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

_emit_line() {
  local color="$1"
  shift
  if [[ "${USE_COLOR}" -eq 1 ]]; then
    printf '%s%s%s%s%s\n' "${BG_SLATE}" "${color}" "$*" "${CLR_EOL}" "${RESET}"
  else
    printf '%s\n' "$*"
  fi
  if [[ -n "$*" ]]; then
    emit LINE "$(printf '%s' "$*" | sed 's/^ *//')"
  fi
}

say() { _emit_line "${FG_CREAM}" "$*"; }
say_blue() { _emit_line "${FG_BLUE}" "$*"; }
say_sage() { _emit_line "${FG_SAGE}" "$*"; }
say_muted() { _emit_line "${FG_MUTE}" "$*"; }

say_step() {
  local num="$1"
  local title="$2"
  emit STEP "${num}" "${TOTAL_STEPS}" "${title}"
  say ""
  say_blue "Step ${num} of ${TOTAL_STEPS} — ${title}"
}

HOME_DIR="${HOME}"
LAUNCH_DIR="${HOME_DIR}/Library/LaunchAgents"
AGENT="${LAUNCH_DIR}/${AGENT_LABEL}.plist"
SUPPORT="${HOME_DIR}/Library/Application Support/Lumi"
HELPER="${SUPPORT}/ollama-origins.sh"
ORIGIN_FILE="${SUPPORT}/ollama-origin.txt"
LOG_DIR="${HOME_DIR}/Library/Logs/Lumi"
LOG_FILE="${LOG_DIR}/uninstall.log"
NMH_DIR="${HOME_DIR}/Library/Application Support/Mozilla/NativeMessagingHosts"
NMH_CTL="${NMH_DIR}/firefox_ctl.json"
NMH_FOCUS="${NMH_DIR}/lumi_focus.json"
CTL_DIR="${HOME_DIR}/.firefox-ctl"
CTL_HOST="${CTL_DIR}/host.sh"
CTL_BRIDGE="${CTL_DIR}/bridge.json"
HOME_OLLAMA="${HOME_DIR}/Applications/Ollama.app"
SYS_OLLAMA="/Applications/Ollama.app"
UID_NUM="$(id -u)"

# Reject any path that could leave Lumi's own folders.
is_forbidden() {
  local p="$1"
  case "${p}" in
    *..*) return 0 ;;
    *[Cc]old\ [Tt]urkey*) return 0 ;;
    *ColdTurkey*) return 0 ;;
    */Documents|/*/Documents/*) return 0 ;;
    */Desktop|/*/Desktop/*) return 0 ;;
    */Firefox/Profiles|/*/Firefox/Profiles/*) return 0 ;;
    */LumiTabBridge|/*/LumiTabBridge/*) return 0 ;;
  esac
  return 1
}

# A removal target must be exactly one of the known Lumi paths, under $HOME
# (or, for Ollama, the per-user Applications copy only).
is_allowed() {
  local p="$1"
  is_forbidden "${p}" && return 1
  case "${p}" in
    "${AGENT}"|"${HELPER}"|"${ORIGIN_FILE}"|"${SUPPORT}"|"${LOG_FILE}"|"${LOG_DIR}"|"${NMH_CTL}"|"${NMH_FOCUS}"|"${CTL_HOST}"|"${CTL_BRIDGE}"|"${CTL_DIR}"|"${HOME_OLLAMA}")
      return 0
      ;;
  esac
  return 1
}

path_exists() {
  [[ -e "$1" || -L "$1" ]]
}

# List items that are present, as: kind|path|description
plan_present() {
  if path_exists "${AGENT}"; then
    printf '%s\n' "file|${AGENT}|Lumi's login item (LaunchAgent)"
  fi
  if path_exists "${HELPER}"; then
    printf '%s\n' "file|${HELPER}|Ollama origins helper script"
  fi
  if path_exists "${ORIGIN_FILE}"; then
    printf '%s\n' "file|${ORIGIN_FILE}|Saved Lumi origin"
  fi
  if path_exists "${NMH_CTL}"; then
    printf '%s\n' "file|${NMH_CTL}|Firefox native-host registration (firefox_ctl)"
  fi
  if path_exists "${NMH_FOCUS}"; then
    printf '%s\n' "file|${NMH_FOCUS}|Firefox native-host registration (lumi_focus)"
  fi
  if path_exists "${CTL_HOST}" || path_exists "${CTL_BRIDGE}" || path_exists "${CTL_DIR}"; then
    if path_exists "${CTL_HOST}"; then
      printf '%s\n' "file|${CTL_HOST}|Native-host helper"
    fi
    if path_exists "${CTL_BRIDGE}"; then
      printf '%s\n' "file|${CTL_BRIDGE}|Native-host bridge"
    fi
    printf '%s\n' "dir_if_empty|${CTL_DIR}|Native-host folder (only if empty afterward)"
  fi
  if path_exists "${LOG_DIR}"; then
    printf '%s\n' "logs|${LOG_DIR}|Lumi setup logs"
  fi
  if path_exists "${SUPPORT}"; then
    printf '%s\n' "dir_if_empty|${SUPPORT}|Lumi support folder (only if empty afterward)"
  fi
  printf '%s\n' "origins||Lumi's OLLAMA_ORIGINS setting, if it was added"
  printf '%s\n' "model||The Gemma model Lumi uses (${MODEL}), if it is present"
  if path_exists "${HOME_OLLAMA}"; then
    printf '%s\n' "ollama|${HOME_OLLAMA}|Ollama in your Applications folder (only if you choose to remove it)"
  fi
}

print_plan() {
  local line kind rest desc
  say "This will remove:"
  while IFS= read -r line; do
    [[ -n "${line}" ]] || continue
    kind="${line%%|*}"
    rest="${line#*|}"
    desc="${rest#*|}"
    if [[ "${kind}" == "ollama" ]]; then
      say_muted "  • ${desc}"
    else
      say "  • ${desc}"
    fi
  done
  say ""
  say_muted "Left alone: your documents, your Firefox profile, and Cold Turkey."
  say_muted "The Firefox add-on is removed in about:addons after this finishes."
}

safe_rm() {
  local p="$1"
  if ! is_allowed "${p}"; then
    say "  Skipping a path that is not a Lumi file."
    return 1
  fi
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    say_muted "  dry-run: would remove ${p}"
    return 0
  fi
  if ! path_exists "${p}"; then
    return 0
  fi
  rm -f "${p}" 2>/dev/null || rm -rf "${p}" 2>/dev/null || true
}

safe_rmdir_if_empty() {
  local p="$1"
  if ! is_allowed "${p}"; then
    return 1
  fi
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    say_muted "  dry-run: would remove ${p} if it is empty"
    return 0
  fi
  [[ -d "${p}" ]] || return 0
  rmdir "${p}" 2>/dev/null || true
}

app_path() {
  if [[ -d "${SYS_OLLAMA}" ]]; then
    printf '%s\n' "${SYS_OLLAMA}"
    return 0
  fi
  if [[ -d "${HOME_OLLAMA}" ]]; then
    printf '%s\n' "${HOME_OLLAMA}"
    return 0
  fi
  return 1
}

bundled_cli() {
  local app cli
  app="$(app_path)" || return 1
  cli="${app}/Contents/Resources/ollama"
  if [[ -x "${cli}" ]]; then
    printf '%s\n' "${cli}"
    return 0
  fi
  return 1
}

init_log() {
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    return 0
  fi
  mkdir -p "${LOG_DIR}"
  {
    printf '\n=== Lumi uninstall (%s) ===\n' "$(date '+%Y-%m-%d %H:%M:%S %Z')"
  } >> "${LOG_FILE}"
}

log_line() {
  [[ "${DRY_RUN}" -eq 1 ]] && return 0
  [[ -n "${LOG_FILE:-}" ]] || return 0
  printf '[%s] %s\n' "$(date '+%H:%M:%S')" "$*" >> "${LOG_FILE}" 2>/dev/null || true
}

strip_origin() {
  local current cleaned part origin
  origin=""
  if [[ -f "${ORIGIN_FILE}" ]]; then
    origin="$(head -n 1 "${ORIGIN_FILE}" || true)"
  fi
  if [[ ! "${origin}" =~ ^moz-extension://[A-Za-z0-9-]+$ ]]; then
    return 0
  fi
  if ! command -v launchctl >/dev/null 2>&1; then
    return 0
  fi
  current="$(launchctl getenv OLLAMA_ORIGINS || true)"
  if [[ -z "${current}" ]]; then
    return 0
  fi
  cleaned=""
  IFS=',' read -r -a _parts <<< "${current}"
  for part in "${_parts[@]}"; do
    if [[ -n "${part}" && "${part}" != "${origin}" ]]; then
      if [[ -n "${cleaned}" ]]; then
        cleaned="${cleaned},${part}"
      else
        cleaned="${part}"
      fi
    fi
  done
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    say_muted "  dry-run: would restore OLLAMA_ORIGINS"
    return 0
  fi
  if [[ -z "${cleaned}" ]]; then
    launchctl unsetenv OLLAMA_ORIGINS || true
  elif [[ "${cleaned}" != "${current}" ]]; then
    launchctl setenv OLLAMA_ORIGINS "${cleaned}" || true
  fi
}

ask_ollama() {
  local answer=""
  if [[ "${REMOVE_OLLAMA}" == "yes" ]]; then
    return 0
  fi
  if [[ "${REMOVE_OLLAMA}" == "no" ]]; then
    return 1
  fi
  if [[ -n "${LUMI_EVENTS}" ]]; then
    rm -f "${LUMI_ANSWERS}"
    emit ASK ollama "Also remove Ollama? Lumi installed it in your Applications folder."
    say "  Waiting for you to choose whether to remove Ollama..."
    while [[ ! -f "${LUMI_ANSWERS}" ]]; do
      sleep 0.2
    done
    answer="$(head -n 1 "${LUMI_ANSWERS}" || true)"
    rm -f "${LUMI_ANSWERS}"
    [[ "${answer}" == "y" || "${answer}" == "Y" ]]
    return $?
  fi
  if [[ ! -t 0 || "${ASSUME_YES}" -eq 1 ]]; then
    # Non-interactive without an explicit flag: leave Ollama in place.
    return 1
  fi
  printf '%s' "  Also remove Ollama from your Applications folder? [y/N] "
  read -r answer || answer=""
  [[ "${answer}" == "y" || "${answer}" == "Y" ]]
}

if [[ "${DRY_RUN}" -eq 1 ]]; then
  printf '%s\n' "dry-run: would boot out and remove ~/Library/LaunchAgents/${AGENT_LABEL}.plist"
  printf '%s\n' "dry-run: would remove ~/Library/Application Support/Lumi/ollama-origins.sh and ollama-origin.txt"
  printf '%s\n' "dry-run: would restore OLLAMA_ORIGINS if Lumi's origin was saved"
  printf '%s\n' "dry-run: would remove the native-host files for ${EXT_ID} if they are present"
  printf '%s\n' "dry-run: would run: ollama rm ${MODEL} (only that model, never other models)"
  printf '%s\n' "dry-run: would ask before removing ~/Applications/Ollama.app (never /Applications/Ollama.app)"
  printf '%s\n' "dry-run: would remove ~/Library/Logs/Lumi and the Lumi support folder if they are empty afterward"
  printf '%s\n' "dry-run: would not touch documents, Firefox profiles, Cold Turkey, or Lumi Tab Guard"
  printf '%s\n' "dry-run: the Firefox add-on is removed by you in about:addons"
  printf '%s\n' "Present on this account:"
  plan_present | while IFS= read -r line; do
    printf '  %s\n' "${line#*|}"
  done
  printf '%s\n' "Lumi uninstall dry-run complete."
  exit 0
fi

PLAN="$(plan_present)"

# Terminal confirmation when not driven by the window and not --yes.
if [[ -z "${LUMI_EVENTS}" && "${ASSUME_YES}" -eq 0 ]]; then
  say "Remove Lumi from this Mac?"
  print_plan <<< "${PLAN}"
  if [[ ! -t 0 ]]; then
    say_muted "Run with --yes to confirm, or open Uninstall Lumi.app."
    exit 1
  fi
  printf '%s' "  Remove Lumi? [y/N] "
  read -r _ans || _ans=""
  if [[ "${_ans}" != "y" && "${_ans}" != "Y" ]]; then
    say_muted "Nothing was changed."
    exit 0
  fi
fi

init_log
log_line "Running uninstall (remove_ollama=${REMOVE_OLLAMA:-ask})"

say_step 1 "Looking at what's installed"
print_plan <<< "${PLAN}"

WANT_OLLAMA=0
if path_exists "${HOME_OLLAMA}"; then
  if ask_ollama; then
    WANT_OLLAMA=1
    log_line "User chose to remove ~/Applications/Ollama.app"
  else
    log_line "Leaving Ollama in place"
    say_muted "  Leaving Ollama in place."
  fi
fi

say_step 2 "Removing Lumi's helper"
if command -v launchctl >/dev/null 2>&1; then
  launchctl bootout "gui/${UID_NUM}/${AGENT_LABEL}" >>"${LOG_FILE}" 2>&1 || true
fi
safe_rm "${AGENT}"
safe_rm "${HELPER}"
strip_origin >>"${LOG_FILE}" 2>&1 || true
safe_rm "${ORIGIN_FILE}"
safe_rm "${NMH_CTL}"
safe_rm "${NMH_FOCUS}"
safe_rm "${CTL_HOST}"
safe_rm "${CTL_BRIDGE}"
safe_rmdir_if_empty "${CTL_DIR}"
say_sage "  The Lumi helper has been removed."

say_step 3 "Finishing up"
cli=""
cli="$(bundled_cli || true)"
if [[ -z "${cli}" ]] && command -v ollama >/dev/null 2>&1; then
  cli="$(command -v ollama)"
fi
if [[ -n "${cli}" ]]; then
  log_line "Removing model ${MODEL} with ${cli}"
  "${cli}" rm "${MODEL}" >>"${LOG_FILE}" 2>&1 || log_line "model removal skipped"
  say_sage "  Asked Ollama to drop ${MODEL}."
else
  say_muted "  Ollama's command was not found, so the Gemma model was left in place if it exists."
fi

if [[ "${WANT_OLLAMA}" -eq 1 ]]; then
  if command -v osascript >/dev/null 2>&1; then
    osascript -e 'tell application "Ollama" to quit' >>"${LOG_FILE}" 2>&1 || true
    sleep 1
  fi
  if is_allowed "${HOME_OLLAMA}"; then
    log_line "Removing ${HOME_OLLAMA}"
    rm -rf "${HOME_OLLAMA}"
    say_sage "  Ollama was removed from your Applications folder."
  fi
fi

safe_rmdir_if_empty "${SUPPORT}"
# Leave uninstall.log in place so the window can open details if needed,
# but drop the leftover install log.
if [[ -f "${LOG_DIR}/install.log" ]] && is_allowed "${LOG_DIR}/install.log"; then
  # install.log is under LOG_DIR, which is allowed as a dir; only delete the known file.
  if [[ "${LOG_DIR}/install.log" == "${HOME_DIR}/Library/Logs/Lumi/install.log" ]]; then
    rm -f "${LOG_DIR}/install.log"
  fi
fi

say ""
say_sage "Lumi has been removed."
say_muted "To remove the Firefox add-on, open about:addons in Firefox, find Lumi Focus, and click Remove."
emit DONE "Lumi has been removed."
exit 0
