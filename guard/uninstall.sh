#!/bin/sh
# Schedule removal of Lumi Tab Guard. Always waits at least 15 minutes.
# Running this again does NOT reset or shorten the wait.
# Using sudo joins the same queue — it does not skip the wait.
#
#   sh /Users/gabriel/Documents/firefox-ctl/guard/uninstall.sh
#
# Shows a calm message with no countdown. Lumi is notified via events.jsonl.
set -eu
SUPPORT="/Library/Application Support/LumiTabBridge"
GUARD="$SUPPORT/bin/lumi-tab-guard.py"
MSG="Take a slow breath, set the Mac down for a little while, and sip some water. Things will settle on their own."

if [ ! -x "$GUARD" ]; then
  echo "The guard does not seem to be installed (nothing at $GUARD)."
  echo "If files were deleted by hand, use the emergency path in docs/If-the-Block-Malfunctions.md."
  exit 1
fi

# Even with sudo we only ask the guard to schedule — we never delete here.
if [ "$(id -u)" -eq 0 ]; then
  /usr/bin/python3 "$GUARD" request-uninstall
else
  # Prefer running through the installed copy so the request lands in the live state dir.
  /usr/bin/python3 "$GUARD" request-uninstall
fi >/tmp/lumi-uninstall-$$.json 2>/tmp/lumi-uninstall-$$.err || {
  echo "Could not reach the guard. See docs/If-the-Block-Malfunctions.md."
  cat /tmp/lumi-uninstall-$$.err 2>/dev/null || true
  exit 1
}

echo ""
echo "$MSG"
echo ""
echo "(A removal request is on file. Asking again will not make it sooner.)"
echo "Lumi has been told. The Firefox force-install profile is removed as the last step"
echo "by the guard itself, or you can run:  sudo profiles remove -identifier com.gabriel.lumi-tab-bridge"
echo "after the wait, if you prefer to do that by hand."
rm -f /tmp/lumi-uninstall-$$.json /tmp/lumi-uninstall-$$.err
