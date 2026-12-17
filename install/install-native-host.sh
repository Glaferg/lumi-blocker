#!/bin/sh
# Registers the firefox-ctl native-messaging host for the current user.
# Touches ONLY: ~/.firefox-ctl/ and Firefox's per-user NativeMessagingHosts dir
# (one file: firefox_ctl.json). Does not modify Firefox, profiles, or any other
# extension (Cold Turkey is untouched). Undo with: uninstall-native-host.sh
set -eu
HERE=$(cd "$(dirname "$0")/.." && pwd)
PY=$(command -v python3)
case "$(uname)" in
  Darwin) NMH="$HOME/Library/Application Support/Mozilla/NativeMessagingHosts" ;;
  *)      NMH="$HOME/.mozilla/native-messaging-hosts" ;;
esac
mkdir -p "$HOME/.firefox-ctl" "$NMH"
chmod 700 "$HOME/.firefox-ctl"
# Firefox launches hosts with a minimal PATH, so pin the python interpreter.
WRAP="$HOME/.firefox-ctl/host.sh"
cat > "$WRAP" <<W
#!/bin/sh
exec "$PY" "$HERE/host/firefox_ctl_host.py" "\$@"
W
chmod 700 "$WRAP"
cat > "$NMH/firefox_ctl.json" <<J
{
  "name": "firefox_ctl",
  "description": "firefox-ctl bridge for Lumi",
  "path": "$WRAP",
  "type": "stdio",
  "allowed_extensions": ["firefox-ctl@gabriel.local"]
}
J
echo "Registered: $NMH/firefox_ctl.json -> $WRAP"
echo "Optional: ln -s \"$HERE/bin/firefox-ctl\" /usr/local/bin/firefox-ctl  (or add $HERE/bin to PATH)"
