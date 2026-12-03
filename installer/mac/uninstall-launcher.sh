#!/bin/bash
# Uninstall Lumi.app/Contents/MacOS/Uninstall Lumi
# Opens the Lumi uninstall window (JXA, AppKit). The window runs
# Contents/Resources/Uninstall Lumi.command as its engine.
#
# Finder launches a script-based app under Rosetta on Apple silicon, and
# JXA's ObjC bridge hangs there, so come back as native arm64 first.
if [[ -z "${LUMI_NATIVE:-}" && "$(/usr/sbin/sysctl -n sysctl.proc_translated 2>/dev/null)" == "1" ]]; then
  export LUMI_NATIVE=1
  exec /usr/bin/arch -arm64 /bin/bash "$0" "$@"
fi
RES="$(cd "$(dirname "$0")/../Resources" && pwd)"
if [[ "${1:-}" == "--dry-run" || "${1:-}" == "--yes" || "${1:-}" == "--remove-ollama" || "${1:-}" == "--keep-ollama" ]]; then
  exec /bin/bash "${RES}/Uninstall Lumi.command" "$@"
fi
OSA="${LUMI_OSASCRIPT:-/usr/bin/osascript}"
if [[ -x "${OSA}" ]]; then
  exec "${OSA}" -l JavaScript "${RES}/uninstaller-ui.js" "${RES}"
fi
exec /usr/bin/open -a Terminal "${RES}/Uninstall Lumi.command"
