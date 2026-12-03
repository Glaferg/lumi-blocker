#!/usr/bin/env python3
"""Rasterize the owner's Lumi drawings into toolbar PNGs.

Sources (128x128 viewBox; replace the file, then re-run — this script does not redraw them):
  extension/icons/lumi-active.svg    watching, soft blue #6A8CAF, darker rim
  extension/icons/lumi-resting.svg   resting, soft red #B5706C, darker rim
  extension/icons/lumi-happy.svg     90% reward

Also refreshes extension/icon.svg, icon-watching.svg, and icon-resting.svg
so the listing icons and the color check stay on the same drawings.
"""
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICONS = os.path.join(ROOT, "extension", "icons")
EXT = os.path.join(ROOT, "extension")
SIZES = (16, 32, 48, 96, 128)
SOURCES = (
    ("lumi-active.svg", "active", ("icon.svg", "icon-watching.svg")),
    ("lumi-resting.svg", "resting", ("icon-resting.svg",)),
    ("lumi-happy.svg", "happy", ()),
)


def main():
    rsvg = shutil.which("rsvg-convert")
    if not rsvg:
        sys.exit("rsvg-convert is required (librsvg)")
    for src_name, stem, copies in SOURCES:
        src = os.path.join(ICONS, src_name)
        if not os.path.isfile(src):
            sys.exit("missing " + src)
        text = open(src, encoding="utf-8").read()
        if 'viewBox="0 0 128 128"' not in text:
            sys.exit(src_name + " is not a 128x128 viewBox drawing")
        for name in copies:
            shutil.copyfile(src, os.path.join(EXT, name))
        small = os.path.join(ICONS, src_name.replace(".svg", "-small.svg"))
        for size in SIZES:
            use = small if size in (16, 32) and os.path.isfile(small) else src
            out = os.path.join(ICONS, "%s-%d.png" % (stem, size))
            subprocess.check_call([rsvg, "-w", str(size), "-h", str(size), use, "-o", out])
            print(out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
