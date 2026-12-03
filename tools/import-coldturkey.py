#!/usr/bin/env python3
"""Seed the firefox-ctl watch list from a Cold Turkey block. READ-ONLY toward Cold Turkey.

It copies Cold Turkey's settings database (data-app.db plus its -wal/-shm) into a
private temp folder and reads only the copy, so the original files are never
opened by SQLite, written, locked or checkpointed. Cold Turkey keeps working
exactly as before.

  import-coldturkey.py                 # show blocks, and what would be imported
  import-coldturkey.py --block NAME    # pick a block (default: largest enabled scheduled block)
  import-coldturkey.py --apply         # grow ~/.firefox-ctl/watch-sites.txt + seed the history

Only grows the watch list. Exact domains become watch sites, '*keyword*' entries
become context keywords for the similar-site check, and Cold Turkey exceptions
for a listed site (e.g. music.youtube.com) become '!host' exception lines.
"""
import argparse, json, os, re, shutil, sqlite3, sys, tempfile

HERE = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys.path.insert(0, os.path.join(HERE, "host"))
import similar  # noqa: E402

CT_DIR = "/Library/Application Support/Cold Turkey"


def read_settings(ct_dir):
    tmp = tempfile.mkdtemp(prefix="ct-read-")
    os.chmod(tmp, 0o700)
    try:
        for n in ("data-app.db", "data-app.db-wal", "data-app.db-shm"):
            if os.path.exists(os.path.join(ct_dir, n)):
                shutil.copyfile(os.path.join(ct_dir, n), os.path.join(tmp, n))
        con = sqlite3.connect(os.path.join(tmp, "data-app.db"))
        row = con.execute("select value from settings where key='settings'").fetchone()
        con.close()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    if not row:
        raise SystemExit("no settings row in Cold Turkey's database copy")
    return decode(row[0])


def decode(value):
    """Cold Turkey stores JSON as hex with every byte shifted; find the shift from the leading '{'."""
    for off in range(0, 12):
        h = value[off:]
        h = h[:len(h) // 2 * 2]
        try:
            raw = bytes.fromhex(h)
        except ValueError:
            continue
        shift = (raw[0] - ord("{")) % 256
        txt = bytes((b - shift) % 256 for b in raw).decode("utf-8", "replace")
        try:
            obj, _ = json.JSONDecoder().raw_decode(txt)
            if isinstance(obj, dict) and "blocks" in obj:
                return obj
        except ValueError:
            continue
    raise SystemExit("could not decode Cold Turkey settings (format changed?)")


def pick_block(blocks, name):
    if name:
        if name not in blocks:
            raise SystemExit("no block named %r; blocks: %s" % (name, ", ".join(blocks)))
        return name
    cands = [(len(b.get("web", [])), n) for n, b in blocks.items()
             if b.get("enabled") == "true" and b.get("type") == "scheduled"]
    if not cands:
        raise SystemExit("no enabled scheduled block found; pass --block")
    return max(cands)[1]


def split_entries(web, exceptions):
    sites, keywords, skipped = [], [], []
    for e in web:
        s = e.strip().lower()
        if s.startswith("*") and s.endswith("*") and len(s) > 2 and "." not in s.strip("*"):
            keywords.append(s.strip("*"))
            continue
        s2 = re.sub(r"^\*\.", "", s)
        if "*" in s2 or "/" in s2:
            # path-only rules (youtube.com/watch?v=*, yahoo.com/entertainment) would widen to the whole site
            skipped.append(e + " (path rule; the whole site isn't added)")
            continue
        h = similar.host_of("https://" + s2)
        if not h or "." not in h:
            skipped.append(e)
            continue
        if similar.allow_reason("https://" + h):
            skipped.append(e + " (schoolwork allowlist)")
            continue
        if h not in sites:
            sites.append(h)
    exc = []
    for e in exceptions:
        h = similar.host_of("https://" + e.strip().lower()) if "://" not in e else similar.host_of(e)
        if h and any(h == s or h.endswith("." + s) for s in sites):
            exc.append(h)
    return sites, keywords, exc, skipped


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--block")
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--ct-dir", default=CT_DIR)
    a = ap.parse_args()
    d = read_settings(a.ct_dir)
    blocks = d["blocks"]
    name = pick_block(blocks, a.block)
    b = blocks[name]
    sites, keywords, exc, skipped = split_entries(b.get("web", []), b.get("exceptions", []))
    out = {"blocks": {n: len(x.get("web", [])) for n, x in blocks.items()}, "block": name,
           "schedule": b.get("window"), "sites": sites, "keywords": keywords, "exceptions": exc,
           "skipped": skipped}
    if a.apply:
        path = os.path.join(similar.state_dir(), "watch-sites.txt")
        os.makedirs(similar.state_dir(), mode=0o700, exist_ok=True)
        have = set()
        if os.path.exists(path):
            with open(path) as f:
                have = {l.split("#", 1)[0].strip().lower() for l in f}
        add = [s for s in sites if s not in have] + ["!" + e for e in exc if "!" + e not in have]
        if add:
            with open(path, "a") as f:
                f.write("\n# Imported (read-only) from Cold Turkey block: %s\n" % name.replace("\n", " "))
                f.write("\n".join(add) + "\n")
        similar.History().seed(sites, keywords, "Cold Turkey: " + name)
        out["added"] = add
        out["sitesFile"] = path
    print(json.dumps(out, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main()
