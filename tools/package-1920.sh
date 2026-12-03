#!/usr/bin/env bash
# Package an unsigned Lumi 1.9.2.0 build plus the installer release assets.
#   tools/package-1920.sh [--skip-tests]
# 1.9.2.0: the add-on ships no installers. The helper installers are release
# assets (tools/release-zip.js) for the public release that install.js points at.
# Never signs, uploads or installs anything.
set -euo pipefail
cd "$(dirname "$0")/.."
TESTS=1
while [[ $# -gt 0 ]]; do case "$1" in
  --skip-tests) TESTS=0;; *) echo "unknown arg $1"; exit 2;; esac; shift; done
[[ -z "$(git status --porcelain --untracked-files=no)" ]] || { echo "tree dirty; commit first"; exit 1; }
V=$(python3 -c 'import json;print(json.load(open("extension/manifest.json"))["version"])')
[[ "$V" == "1.9.2.1" ]] || { echo "manifest version is $V, expected 1.9.2.1"; exit 1; }
[[ ! -e extension/installer ]] || { echo "extension/installer must not exist in 1.9.2.0"; exit 1; }
if [[ $TESTS == 1 ]]; then
  node --test tests/*.test.js 2>&1 | tail -8
  python3 -m unittest tests.test_similar tests.test_bridge tests.test_mcp tests.test_decision_log tests.test_shorthand guard.tests.test_guard 2>&1 | tail -3
fi
SHA=$(git rev-parse --short HEAD)
OUT=/workspace/lumi-builds/lumi-1.9.2.0-$SHA.tar.gz
git ls-files -z | tar --null -T - -czf "$OUT" --transform 's,^,./,'
echo "$OUT" > /workspace/lumi-builds/lumi-1.9.2.0-latest.txt
echo "built $OUT"; sha256sum "$OUT"
python3 build-xpi.py >/dev/null
XPI=/workspace/lumi-builds/lumi-1.9.2.0-$SHA-unsigned.xpi
mv firefox-ctl.xpi "$XPI"
python3 - "$XPI" <<'PY2'
import json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1]); n = z.namelist()
m = json.loads(z.read("manifest.json"))
assert m["version"] == "1.9.2.1"
assert m["browser_specific_settings"]["gecko"]["data_collection_permissions"]["required"] != ["none"]
bad = [x for x in n if x.startswith("installer/") or x.lower().endswith((".exe", ".bin", ".command", ".ps1", ".cmd", ".vbs", ".zip", ".xpi", ".dmg", ".pkg"))]
assert not bad, "XPI must not ship installers or binaries: %s" % bad
print("xpi ok: %d files, no installers" % len(n))
PY2
sha256sum "$XPI"
ASSETS=/workspace/lumi-builds/lumi-1.9.2.0-$SHA-release-assets
node tools/release-zip.js "$ASSETS"
python3 - "$ASSETS" <<'PY3'
import sys, zipfile, os
d = sys.argv[1]
mac = zipfile.ZipFile(os.path.join(d, "Install-Lumi-mac.zip"))
assert mac.testzip() is None and "Install Lumi.app/Contents/MacOS/Install Lumi" in mac.namelist()
win = zipfile.ZipFile(os.path.join(d, "Install-Lumi-windows.zip"))
assert win.testzip() is None and any(x.endswith("LumiHelper.exe") for x in win.namelist())
assert any(x.endswith("Uninstall-Lumi.ps1") for x in win.namelist())
umac = zipfile.ZipFile(os.path.join(d, "Uninstall-Lumi-mac.zip"))
assert umac.testzip() is None and "Uninstall Lumi.app/Contents/MacOS/Uninstall Lumi" in umac.namelist()
uwin = zipfile.ZipFile(os.path.join(d, "Uninstall-Lumi-windows.zip"))
assert uwin.testzip() is None and "Uninstall-Lumi.ps1" in uwin.namelist()
print("release assets ok")
PY3
sha256sum "$ASSETS"/*
