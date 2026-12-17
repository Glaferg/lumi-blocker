# If the Block Malfunctions

A calm, step-by-step guide for when Lumi Tab Bridge or Lumi Tab Guard is not behaving the way you expect. Nothing here is urgent. Take a breath, sip some water, and work through the section that matches what you see.

The guard is designed so a broken copy of itself cannot leave your Mac unable to reach school sites, Gmail, LibreChat/Ophelia, or anything on this computer (localhost). Those addresses are never written into the temporary block list.

---

## 1. How to tell something is off

Any of these counts as a malfunction:

- School sites (Pepperdine, Canvas), Gmail, Google Docs, arXiv, or `http://localhost:3080` (LibreChat/Ophelia) will not load, and the address bar shows something other than a normal page.
- Distraction sites stay reachable even though a watch is active and the toolbar icon is blue (“Watching”).
- The toolbar icon never changes, or `firefox-ctl ping` says the bridge is not running while Firefox is open.
- A page that looks like the quiet “A quiet moment” screen appears when you did not ask for a watch.
- Terminal says a LaunchDaemon named `com.gabriel.lumi-tab-guard` or `com.gabriel.lumi-tab-guard-backup` is missing or crashing every minute.

Quick checks (Terminal only; no windows required):

```bash
# Is the extension answering?
~/Documents/firefox-ctl/bin/firefox-ctl ping

# Is a watch running? What does the toolbar say?
~/Documents/firefox-ctl/bin/firefox-ctl watch --status

# Are the two guard daemons loaded?
launchctl print system/com.gabriel.lumi-tab-guard 2>&1 | head -20
launchctl print system/com.gabriel.lumi-tab-guard-backup 2>&1 | head -20

# Is there a temporary hosts block right now?
grep -n "Lumi Tab Guard" /etc/hosts || echo "no guard block in hosts"

# Recent guard events (Lumi reads this file too)
sudo cat "/Library/Application Support/LumiTabBridge/state/events.jsonl" | tail -20
```

---

## 2. Normal removal: the 15-minute uninstall request

This is the everyday way to take the guard off. It always waits at least fifteen minutes. Asking again does not make it sooner. Using `sudo` joins the same queue; it does not skip the wait.

```bash
sh ~/Documents/firefox-ctl/guard/uninstall.sh
```

You will see a short, warm message with no countdown. The request is written to:

`/Library/Application Support/LumiTabBridge/state/uninstall-request.json`

Lumi is told through `events.jsonl`. When the wait is over, the next guard tick removes the LaunchDaemons, the support folders, the native-messaging host files, and the Firefox force-install profile. Your Cold Turkey settings are never touched.

To see how the request is sitting:

```bash
sudo /usr/bin/python3 "/Library/Application Support/LumiTabBridge/bin/lumi-tab-guard.py" status
```

---

## 3. Stuck temporary hosts block (distraction sites only)

If the guard thought something was wrong, it may have written a marked block into `/etc/hosts` for sixty minutes. Only sites from your watch list go there. School sites, Gmail, localhost, and LibreChat/Ophelia are filtered out and cannot appear.

The block is wrapped in these two lines:

```
# BEGIN Lumi Tab Guard (auto; do not edit by hand)
...
# END Lumi Tab Guard
```

It clears itself when the hour is up. The backup daemon also clears it if the main guard files are gone. To clear it by hand right now:

```bash
sudo /usr/bin/python3 - <<'PY'
from pathlib import Path
p = Path("/etc/hosts")
text = p.read_text()
begin = "# BEGIN Lumi Tab Guard (auto; do not edit by hand)"
end = "# END Lumi Tab Guard"
if begin in text:
    out, skip = [], False
    for line in text.splitlines(True):
        if line.rstrip("\n") == begin:
            skip = True
            continue
        if line.rstrip("\n") == end:
            skip = False
            continue
        if not skip:
            out.append(line)
    p.write_text("".join(out))
    print("removed the Lumi Tab Guard block")
else:
    print("no Lumi Tab Guard block found")
# Always keep localhost intact
assert "localhost" in p.read_text()
PY
sudo rm -f "/Library/Application Support/LumiTabBridge/state/hosts-block-until"
```

Then flush the local DNS cache:

```bash
sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder
```

---

## 4. Emergency path when the guard itself is broken

Use this only when `uninstall.sh` cannot reach the guard (for example the scripts under `/Library/Application Support/LumiTabBridge/` were deleted, and the backup copy is broken too).

Even with admin rights, the friendly path is still the 15-minute queue. If both copies of the guard are gone, do these steps in order:

1. Clear any stuck hosts block with the script in section 3.
2. Remove the LaunchDaemons if their plist files are still present:

```bash
sudo launchctl bootout system/com.gabriel.lumi-tab-guard 2>/dev/null || true
sudo launchctl bootout system/com.gabriel.lumi-tab-guard-backup 2>/dev/null || true
sudo rm -f /Library/LaunchDaemons/com.gabriel.lumi-tab-guard.plist
sudo rm -f /Library/LaunchDaemons/com.gabriel.lumi-tab-guard-backup.plist
```

3. Remove the support trees and the native-messaging registration:

```bash
sudo rm -rf "/Library/Application Support/LumiTabBridge"
sudo rm -rf "/Library/Application Support/LumiTabBridgeBackup"
sudo rm -f "/Library/Application Support/Mozilla/NativeMessagingHosts/firefox_ctl.json"
rm -f "$HOME/Library/Application Support/Mozilla/NativeMessagingHosts/firefox_ctl.json"
```

4. Remove the Firefox force-install profile:

```bash
sudo profiles remove -identifier com.gabriel.lumi-tab-bridge
```

5. Optionally remove the add-on from your Firefox profile (Firefox closed):

```bash
rm -f "$HOME/Library/Application Support/Firefox/Profiles/"*.default-release/extensions/firefox-ctl@gabriel.local.xpi
```

Cold Turkey’s own files under `/Library/Application Support/Cold Turkey/` are never part of this.

---

## 5. Recovery Mode last resort

Only if the Mac will not reach ordinary websites even after section 3, or you cannot open a Terminal in a normal session:

1. Shut down. Hold the power button until you see the startup options. Open Options → Recovery.
2. From the menu bar choose Utilities → Terminal.
3. Your system volume is usually mounted under `/Volumes/Macintosh HD` (the name on the disk utility list). Adjust the path if yours differs.
4. Clear the marked hosts block on the real volume:

```bash
HOSTS="/Volumes/Macintosh HD/etc/hosts"
python3 - <<PY
from pathlib import Path
p = Path("$HOSTS")
text = p.read_text()
begin = "# BEGIN Lumi Tab Guard (auto; do not edit by hand)"
end = "# END Lumi Tab Guard"
out, skip = [], False
for line in text.splitlines(True):
    if line.rstrip("\n") == begin:
        skip = True; continue
    if line.rstrip("\n") == end:
        skip = False; continue
    if not skip: out.append(line)
p.write_text("".join(out))
print("done")
PY
```

5. If you also want the guard gone before the next boot:

```bash
rm -rf "/Volumes/Macintosh HD/Library/Application Support/LumiTabBridge"
rm -rf "/Volumes/Macintosh HD/Library/Application Support/LumiTabBridgeBackup"
rm -f "/Volumes/Macintosh HD/Library/LaunchDaemons/com.gabriel.lumi-tab-guard.plist"
rm -f "/Volumes/Macintosh HD/Library/LaunchDaemons/com.gabriel.lumi-tab-guard-backup.plist"
```

6. Restart. Networking for school sites and Gmail should be back. Finish any leftover cleanup with section 4 in a normal session.

A broken guard cannot stop the Mac from booting: the LaunchDaemons only run a short Python check, write under their own folders, and edit a marked region of `/etc/hosts`. They never change boot files, disk encryption, or network interfaces.

---

## 6. Reinstalling later

After a clean removal (section 2 or 4):

```bash
# Make sure the signed add-on is present
ls -l ~/Documents/firefox-ctl/firefox-ctl-signed.xpi

# One-time install (asks for your admin password once)
sudo sh ~/Documents/firefox-ctl/guard/install.sh
```

Then restart Firefox once. Check:

```bash
~/Documents/firefox-ctl/bin/firefox-ctl ping
launchctl print system/com.gabriel.lumi-tab-guard | head -5
profiles show -type configuration | grep -i lumi || true
```

---

## 7. Checking Firefox, the profile, and the LaunchDaemons

```bash
# Which Firefox profile is active?
cat "$HOME/Library/Application Support/Firefox/profiles.ini"

# Is Lumi Tab Bridge listed and active?
python3 - <<'PY'
import json, glob, os
base = os.path.expanduser("~/Library/Application Support/Firefox/Profiles")
for ej in glob.glob(base + "/*/extensions.json"):
    for a in json.load(open(ej)).get("addons", []):
        if a.get("id") == "firefox-ctl@gabriel.local":
            print(ej, a.get("version"), "active=", a.get("active"),
                  "userDisabled=", a.get("userDisabled"))
PY

# Force-install profile present?
profiles show -type configuration 2>/dev/null | grep -i "lumi tab" || echo "no Lumi profile"

# Guard files on disk
ls -la "/Library/Application Support/LumiTabBridge"
ls -la "/Library/Application Support/LumiTabBridgeBackup"
ls -la /Library/LaunchDaemons/com.gabriel.lumi-tab-guard*.plist

# Native-messaging host
cat "/Library/Application Support/Mozilla/NativeMessagingHosts/firefox_ctl.json"
```

If the add-on is missing but the force-install profile is present, restart Firefox and wait a minute; Firefox reinstalls it from:

`file:///Library/Application Support/LumiTabBridge/firefox-ctl-signed.xpi`

---

## 8. What this system will never do

- Change Cold Turkey’s settings, databases, or block lists.
- Block Pepperdine, any `.edu`, Gmail/Google Docs, arXiv, GitHub, Stack Overflow, Wikipedia, `.gov`, localhost, or LibreChat/Ophelia (`127.0.0.1:3080`).
- Shorten the 15-minute uninstall wait, even when run with `sudo`.
- Leave a hosts block in place after its hour is up (the backup daemon clears it if the main one cannot).
- Touch Docker, MongoDB, Ollama models, or boot configuration.

If something still feels wrong after these steps, tell Lumi (or Ophelia) what you saw and paste the last few lines of `events.jsonl`. You do not have to fix it alone.
