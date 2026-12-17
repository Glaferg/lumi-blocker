#!/usr/bin/env bash
# Package an unsigned Lumi 1.9.1.8 build. Rerunnable:
#   tools/package-1918.sh [--merge] [--windows-zip FILE] [--skip-tests]
# --merge          re-merge v1918-mac-installer (windowed Mac installer work) first
# --windows-zip F  refresh installer/windows from a CI-built "Lumi Setup" zip
# Never signs or installs anything.
set -euo pipefail
cd "$(dirname "$0")/.."
MERGE=0; WZIP=""; TESTS=1
while [[ $# -gt 0 ]]; do case "$1" in
  --merge) MERGE=1;; --windows-zip) WZIP="$2"; shift;; --skip-tests) TESTS=0;;
  *) echo "unknown arg $1"; exit 2;; esac; shift; done
G="git -c user.name=lumi -c user.email=lumi@local"
[[ -z "$(git status --porcelain --untracked-files=no)" ]] || { echo "tree dirty; commit first"; exit 1; }
if [[ $MERGE == 1 ]]; then
  if [[ -n "$(git log --oneline HEAD..v1918-mac-installer)" ]]; then
    $G merge --no-edit -m "Merge v1918-mac-installer" v1918-mac-installer
  else echo "v1918-mac-installer: nothing new"; fi
fi
if [[ -n "$WZIP" ]]; then
  LUMI_WINDOWS_SETUP_ZIP="$WZIP" bash tools/refresh-windows-installer.sh
  git add -A installer/windows && $G commit -qm "Refresh bundled Windows setup" || true
fi
V=$(python3 -c 'import json;print(json.load(open("extension/manifest.json"))["version"])')
[[ "$V" == "1.9.1.8" ]] || { echo "manifest version is $V, expected 1.9.1.8"; exit 1; }
test -f "installer/Install Lumi.command" || { echo "Mac installer missing"; exit 1; }
test -f "installer/windows/Install Lumi.zip.bin" || { echo "Windows installer missing"; exit 1; }
python3 - <<'PY'
import zipfile;n=zipfile.ZipFile("installer/windows/Install Lumi.zip.bin").namelist()
assert any(x.endswith("LumiHelper.exe") for x in n), "LumiHelper.exe missing from Windows bundle"
PY
if [[ $TESTS == 1 ]]; then
  node --test tests/*.test.js 2>&1 | tail -8
  python3 -m unittest tests.test_similar tests.test_bridge tests.test_mcp tests.test_decision_log tests.test_shorthand guard.tests.test_guard 2>&1 | tail -3
fi
SHA=$(git rev-parse --short HEAD)
OUT=/workspace/lumi-builds/lumi-1.9.1.8-$SHA.tar.gz
git ls-files -z | tar --null -T - -czf "$OUT" --transform 's,^,./,'
echo "$OUT" > /workspace/lumi-builds/lumi-1.9.1.8-hello-latest.txt
echo "built $OUT"; sha256sum "$OUT"
# Unsigned XPI (not for install; signing needs the owner's go). Must carry both installers.
python3 build-xpi.py >/dev/null
XPI=/workspace/lumi-builds/lumi-1.9.1.8-$SHA-unsigned.xpi
mv firefox-ctl.xpi "$XPI"
python3 - "$XPI" <<'PY2'
import json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1]); n = z.namelist()
assert json.loads(z.read("manifest.json"))["version"] == "1.9.1.8"
need = ["installer/Install Lumi.command", "installer/mac/installer-ui.js", "installer/mac/Info.plist",
        "installer/windows/Install Lumi.zip.bin", "installer/windows/LumiHelper.exe", "installer/windows/Launch-Lumi.vbs"]
miss = [x for x in need if x not in n]
assert not miss, "XPI missing %s" % miss
# web-ext sign drops *.zip and *.xpi from the source by default, so the add-on must not ship any.
bad = [x for x in n if x.lower().endswith((".zip", ".xpi"))]
assert not bad, "web-ext would drop %s" % bad
print("xpi ok: %d installer files" % sum(1 for x in n if x.startswith("installer/")))
PY2
sha256sum "$XPI"
