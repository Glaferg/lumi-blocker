#!/usr/bin/env bash
# Package an unsigned Lumi 2.1.0 build (add-on only; the helper installers are unchanged from 1.9.2.0).
#   tools/package-201.sh [--skip-tests]
# Never signs, uploads or installs anything.
set -euo pipefail
cd "$(dirname "$0")/.."
TESTS=1
while [[ $# -gt 0 ]]; do case "$1" in
  --skip-tests) TESTS=0;; *) echo "unknown arg $1"; exit 2;; esac; shift; done
[[ -z "$(git status --porcelain --untracked-files=no)" ]] || { echo "tree dirty; commit first"; exit 1; }
V=$(python3 -c 'import json;print(json.load(open("extension/manifest.json"))["version"])')
[[ "$V" == "2.1.0.1" ]] || { echo "manifest version is $V, expected 2.1.0.1"; exit 1; }
[[ ! -e extension/installer ]] || { echo "extension/installer must not exist in 2.1.0"; exit 1; }
if [[ $TESTS == 1 ]]; then
  node --test tests/*.test.js 2>&1 | tail -8
  python3 -m unittest tests.test_similar tests.test_bridge tests.test_mcp tests.test_decision_log tests.test_shorthand guard.tests.test_guard 2>&1 | tail -3
fi
SHA=$(git rev-parse --short HEAD)
OUT=/workspace/lumi-builds/lumi-2.1.0-$SHA.tar.gz
git ls-files -z | tar --null -T - -czf "$OUT" --transform 's,^,./,'
echo "$OUT" > /workspace/lumi-builds/lumi-2.1.0-latest.txt
echo "built $OUT"; sha256sum "$OUT"
python3 build-xpi.py >/dev/null
XPI=/workspace/lumi-builds/lumi-2.1.0-$SHA-unsigned.xpi
mv firefox-ctl.xpi "$XPI"
python3 - "$XPI" <<'PY2'
import json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1]); n = z.namelist()
m = json.loads(z.read("manifest.json"))
assert m["version"] == "2.1.0.1"
assert m["browser_specific_settings"]["gecko"]["data_collection_permissions"]["required"] != ["none"]
bad = [x for x in n if x.startswith("installer/") or x.lower().endswith((".exe", ".bin", ".command", ".ps1", ".cmd", ".vbs", ".zip", ".xpi", ".dmg", ".pkg"))]
assert not bad, "XPI must not ship installers or binaries: %s" % bad
print("xpi ok: %d files, no installers" % len(n))
PY2
sha256sum "$XPI"
