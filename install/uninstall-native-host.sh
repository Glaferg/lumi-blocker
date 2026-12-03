#!/bin/sh
set -eu
case "$(uname)" in
  Darwin) NMH="$HOME/Library/Application Support/Mozilla/NativeMessagingHosts" ;;
  *)      NMH="$HOME/.mozilla/native-messaging-hosts" ;;
esac
rm -f "$NMH/firefox_ctl.json" "$HOME/.firefox-ctl/host.sh" "$HOME/.firefox-ctl/bridge.json"
rmdir "$HOME/.firefox-ctl" 2>/dev/null || true
echo "firefox-ctl native host removed (remove the extension itself in about:addons)."
