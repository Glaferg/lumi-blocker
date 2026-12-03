#!/usr/bin/env bash
# Refresh installer/windows from the Windows installer repo (PR #1).
# Default source: https://github.com/Glaferg/lumi-blocker-windows-installer
# branch cursor/refine-windows-installer-6a2a
#
# Optional:
#   LUMI_WINDOWS_REPO   git URL
#   LUMI_WINDOWS_REF    branch, tag, or commit
#   LUMI_WINDOWS_SETUP_ZIP  path to a built dist/LumiSetup-win.zip (adds LumiHelper.exe)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO="${LUMI_WINDOWS_REPO:-https://github.com/Glaferg/lumi-blocker-windows-installer.git}"
REF="${LUMI_WINDOWS_REF:-cursor/refine-windows-installer-6a2a}"
DEST="$ROOT/installer/windows"
WORKDIR="$(mktemp -d "${TMPDIR:-/tmp}/lumi-win-installer.XXXXXX")"
cleanup() { rm -rf "$WORKDIR"; }
trap cleanup EXIT

echo "cloning $REPO @$REF"
git clone --depth 1 --branch "$REF" "$REPO" "$WORKDIR/src" 2>/dev/null \
  || git clone "$REPO" "$WORKDIR/src"
# If REF is a commit, depth-1 branch clone may have failed or missed it.
git -C "$WORKDIR/src" fetch --depth 1 origin "$REF" 2>/dev/null || git -C "$WORKDIR/src" fetch origin "$REF" || true
git -C "$WORKDIR/src" checkout "$REF"
COMMIT="$(git -C "$WORKDIR/src" rev-parse HEAD)"

rm -rf "$DEST"
mkdir -p "$DEST/lib" "$DEST/share"
python3 - "$DEST" <<'PY'
from pathlib import Path
import sys
dest = Path(sys.argv[1])
cmd = (
    "@echo off\r\n"
    "cd /d \"%~dp0\"\r\n"
    "powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "
    "\"Get-ChildItem -LiteralPath . -Recurse -File | Unblock-File\"\r\n"
    "powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File "
    "\"%~dp0Install-Lumi.ps1\" %*\r\n"
)
(dest / "Install Lumi.cmd").write_bytes(cmd.encode("ascii"))
PY
cp "$WORKDIR/src/src/installer/Install-Lumi.ps1" "$DEST/Install-Lumi.ps1"
cp "$WORKDIR/src/src/installer/lib/"*.ps1 "$DEST/lib/"
cp "$WORKDIR/src/share/"* "$DEST/share/"

SETUP_ZIP="${LUMI_WINDOWS_SETUP_ZIP:-}"
if [[ -z "$SETUP_ZIP" && -f "$WORKDIR/src/dist/LumiSetup-win.zip" ]]; then
  SETUP_ZIP="$WORKDIR/src/dist/LumiSetup-win.zip"
fi
HELPER=""
if [[ -n "$SETUP_ZIP" && -f "$SETUP_ZIP" ]]; then
  python3 - "$SETUP_ZIP" "$DEST" <<'PY'
import sys, zipfile
from pathlib import Path
src, dest = Path(sys.argv[1]), Path(sys.argv[2])
with zipfile.ZipFile(src) as z:
    names = z.namelist()
    helper = next((n for n in names if n.replace("\\", "/").endswith("LumiHelper.exe")), "")
    if not helper:
        raise SystemExit("no LumiHelper.exe in %s" % src)
    # Extract the helper next to Install Lumi.cmd
    data = z.read(helper)
    (dest / "LumiHelper.exe").write_bytes(data)
    print("included LumiHelper.exe (%d bytes)" % len(data))
    # Use the CI-tested launcher (Install Lumi.cmd plus any .vbs/.cmd at the zip root),
    # so the bundle matches the setup the Windows test run built.
    for n in names:
        flat = n.replace("\\", "/")
        if "/" in flat:
            continue
        if flat.lower().endswith((".cmd", ".vbs")):
            (dest / flat).write_bytes(z.read(n))
            print("included launcher %s" % flat)
PY
  HELPER="yes"
fi

python3 - "$DEST" "$REPO" "$REF" "$COMMIT" "$HELPER" <<'PY'
import json, sys, zipfile
from pathlib import Path
dest, repo, ref, commit, helper = Path(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]
meta = {
    "repo": repo.replace(".git", ""),
    "branch": ref,
    "pr": 1,
    "commit": commit,
    "entry": "Install Lumi.cmd",
    "download": "Install Lumi.zip",
    "helper": bool(helper),
}
if not helper:
    meta["note"] = (
        "LumiHelper.exe is built on Windows by build/Build-Installer.ps1 and is not in this tree. "
        "Re-run with LUMI_WINDOWS_SETUP_ZIP pointing at dist/LumiSetup-win.zip to include it."
    )
(dest / "SOURCE.json").write_text(json.dumps(meta, indent=2) + "\n")
zip_path = dest / "Install Lumi.zip.bin"  # .bin: web-ext sign drops *.zip
if zip_path.exists():
    zip_path.unlink()
with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as z:
    for p in sorted(dest.rglob("*")):
        if p.is_dir() or p.name in ("Install Lumi.zip", "Install Lumi.zip.bin", "SOURCE.json"):
            continue
        z.write(p, p.relative_to(dest).as_posix())
    print("wrote", zip_path, "files:", ", ".join(z.namelist()))
PY

mkdir -p "$ROOT/extension/installer"
ln -sfn ../../installer/windows "$ROOT/extension/installer/windows"
echo "refreshed installer/windows from $REF ($COMMIT)"
