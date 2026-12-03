#!/bin/sh
# One-time installer for Lumi Tab Guard. Needs your admin password once.
# Does NOT run anything by itself when you open this file — you choose to run it.
#
#   sudo sh path/to/lumi/guard/install.sh
#
# What it does (and only this):
#   * Copies the signed extension, native host, scripts and a calm waiting page
#     into /Library/Application Support/LumiTabBridge/ (root-owned).
#   * Makes a second copy at .../LumiTabBridgeBackup/ for the independent watcher.
#   * Installs two visible LaunchDaemons:
#       com.gabriel.lumi-tab-guard         (checks every minute)
#       com.gabriel.lumi-tab-guard-backup  (restores files every 5 minutes)
#   * Registers the native-messaging host system-wide.
#   * Installs a Firefox configuration profile that force-installs Lumi Tab Bridge
#     (other add-ons, including Cold Turkey, are left alone).
#   * Never touches Cold Turkey, Docker, MongoDB, local chat apps, Ollama models,
#     or school sites. Does not write to /etc/hosts at install time.
#
# To remove later:  sh .../guard/uninstall.sh   (schedules a 15-minute wait)
set -eu
if [ "$(id -u)" -ne 0 ]; then
  echo "Please run with sudo so the files can be root-owned:"
  echo "  sudo sh $0"
  exit 1
fi
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/.." && pwd)
USER_NAME="${SUDO_USER:-}"
if [ -z "$USER_NAME" ] || [ "$USER_NAME" = "root" ]; then
  echo "Please run with sudo from your own account so SUDO_USER is set."
  exit 1
fi
USER_HOME=$(eval echo "~$USER_NAME")
SUPPORT="/Library/Application Support/LumiTabBridge"
BACKUP="/Library/Application Support/LumiTabBridgeBackup"
NMH="/Library/Application Support/Mozilla/NativeMessagingHosts"
DAEMONS="/Library/LaunchDaemons"

# Refuse if the signed xpi isn't present.
XPI="$REPO/firefox-ctl-signed.xpi"
if [ ! -f "$XPI" ]; then
  echo "missing $XPI — build and sign the extension first"
  exit 1
fi

echo "Installing Lumi Tab Guard for $USER_NAME..."
rm -rf "$SUPPORT" "$BACKUP"
mkdir -p "$SUPPORT/bin" "$SUPPORT/host" "$SUPPORT/state" "$SUPPORT/plists" "$NMH" "$DAEMONS"
chmod 755 "$SUPPORT" "$SUPPORT/bin" "$SUPPORT/host"
chmod 700 "$SUPPORT/state"

cp "$XPI" "$SUPPORT/firefox-ctl-signed.xpi"
cp "$REPO/host/firefox_ctl_host.py" "$REPO/host/similar.py" "$SUPPORT/host/"
# Pin the system python3 (Command Line Tools) so Anaconda upgrades can't break the host.
cat > "$SUPPORT/host.sh" <<W
#!/bin/sh
exec /usr/bin/python3 "$SUPPORT/host/firefox_ctl_host.py" "\$@"
W
chmod 755 "$SUPPORT/host.sh"
cp "$HERE/bin/guard_lib.py" "$HERE/bin/lumi-tab-guard.py" "$HERE/bin/lumi-tab-guard-backup.py" "$SUPPORT/bin/"
chmod 755 "$SUPPORT/bin/"*.py
cp "$HERE/msg/waiting.html" "$SUPPORT/waiting.html"
cp "$HERE/plists/"*.plist "$SUPPORT/plists/"

# Native messaging host (system-wide).
cat > "$NMH/firefox_ctl.json" <<J
{
  "name": "firefox_ctl",
  "description": "firefox-ctl bridge for Lumi",
  "path": "$SUPPORT/host.sh",
  "type": "stdio",
  "allowed_extensions": ["firefox-ctl@gabriel.local"]
}
J
cp "$NMH/firefox_ctl.json" "$SUPPORT/firefox_ctl.json"

# Backup copy (independent watcher reads only this).
cp -a "$SUPPORT" "$BACKUP"
# State is live; keep it only in SUPPORT.
rm -rf "$BACKUP/state"
mkdir -p "$BACKUP"
# Put the backup's own entry point where its plist expects it.
mkdir -p "$BACKUP/bin"
cp "$HERE/bin/guard_lib.py" "$HERE/bin/lumi-tab-guard-backup.py" "$BACKUP/bin/"

# LaunchDaemons (visible names).
cp "$HERE/plists/com.gabriel.lumi-tab-guard.plist" "$DAEMONS/"
cp "$HERE/plists/com.gabriel.lumi-tab-guard-backup.plist" "$DAEMONS/"
chmod 644 "$DAEMONS/com.gabriel.lumi-tab-guard.plist" "$DAEMONS/com.gabriel.lumi-tab-guard-backup.plist"

# Firefox force-install profile. Rebuild so the PayloadUUIDs are unique per install.
python3 "$HERE/profiles/build-mobileconfig.py" \
  --xpi-url "file:///Library/Application%20Support/LumiTabBridge/firefox-ctl-signed.xpi" \
  -o "$SUPPORT/LumiTabBridge.mobileconfig"
profiles install -path="$SUPPORT/LumiTabBridge.mobileconfig"

# Bootstrap daemons.
launchctl bootout system/com.gabriel.lumi-tab-guard 2>/dev/null || true
launchctl bootout system/com.gabriel.lumi-tab-guard-backup 2>/dev/null || true
launchctl bootstrap system "$DAEMONS/com.gabriel.lumi-tab-guard.plist"
launchctl bootstrap system "$DAEMONS/com.gabriel.lumi-tab-guard-backup.plist"

# Seed ownership note for Lumi.
cat > "$SUPPORT/state/README.txt" <<R
Lumi Tab Guard state. events.jsonl is where Lumi reads what happened.
uninstall-request.json is the 15-minute removal queue (cannot be shortened).
R
chown -R root:wheel "$SUPPORT" "$BACKUP"
chmod 700 "$SUPPORT/state"

echo "Done."
echo "Restart Firefox once so it picks up the force-install profile."
echo "To remove later:  sh $HERE/uninstall.sh"
echo "If something goes wrong: see docs/If-the-Block-Malfunctions.md"
