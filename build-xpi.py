#!/usr/bin/env python3
"""Pack extension/ into firefox-ctl.xpi (stdlib zipfile). Skips dotfiles and source maps."""
import os
import zipfile

here = os.path.dirname(os.path.abspath(__file__))
src = os.path.join(here, "extension")
out = os.path.join(here, "firefox-ctl.xpi")
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for dirpath, dirnames, filenames in os.walk(src, followlinks=True):
        dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
        for name in sorted(filenames):
            if name.startswith(".") or name.endswith(".map") or name == ".amo-upload-uuid":
                continue
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, src).replace(os.sep, "/")
            z.write(full, rel)
print(out)
print(os.path.getsize(out))
