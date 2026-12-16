"""Append-only local decision log for Lumi (JSONL, one line per event).

Path: ~/Library/Logs/Lumi/decisions-YYYY-MM-DD.jsonl
Daily rotation by filename. If a file would exceed MAX_BYTES, a new part
file decisions-YYYY-MM-DD-2.jsonl (then -3, ...) is used. Logs stay on this
computer. Never writes ~/.firefox-ctl.
"""
from __future__ import annotations

import json
import os
import re
from datetime import datetime
from pathlib import Path

LOG_DIRNAME = os.path.join("Library", "Logs", "Lumi")
FILE_PREFIX = "decisions-"
MAX_BYTES = 8 * 1024 * 1024
MAX_PARTS = 9
ACTIONS = (
    "closed",
    "would-close",
    "left open",
    "user said not a distraction",
    "checkin verdict",
    "checkin shown",
    "checkin answer yes",
    "checkin answer no",
    "checkin ignored",
    "vacation label",
    "vacation start",
    "vacation extend",
    "vacation end",
)
PAGE_TYPES = ("search", "site")

# Keep each line small and free of page text / cookies / tokens.
_MAX = {
    "query": 180,
    "host": 80,
    "rule": 40,
    "category": 80,
    "title": 120,
    "exception": 220,
    "version": 20,
    "pageType": 16,
    "action": 40,
}


def log_dir(home=None):
    root = Path(home or os.path.expanduser("~"))
    return root / "Library" / "Logs" / "Lumi"


def _day_stamp(when=None):
    now = when or datetime.now().astimezone()
    return now.strftime("%Y-%m-%d"), now


def log_path_for(when=None, part=1, home=None):
    day, _ = _day_stamp(when)
    name = FILE_PREFIX + day + ("" if part == 1 else "-%d" % part) + ".jsonl"
    return log_dir(home) / name


def iter_log_paths(days=7, home=None, now=None):
    """Existing daily (and part) files covering the last `days` days, oldest first."""
    from datetime import timedelta
    base = now or datetime.now().astimezone()
    found = []
    for i in range(max(1, int(days))):
        d = base - timedelta(days=i)
        for part in range(1, MAX_PARTS + 1):
            p = log_path_for(d, part, home)
            if p.is_file():
                found.append(p)
    found.sort()
    return found


def _clip(val, key):
    if val is None:
        return None
    s = str(val).replace("\n", " ").replace("\r", " ").strip()
    return s[: _MAX.get(key, 200)]


def normalize_record(rec, when=None):
    """Return a safe, flat record or None if it is not a usable event."""
    if not isinstance(rec, dict):
        return None
    _, now = _day_stamp(when)
    action = str(rec.get("action") or "").strip()
    if action not in ACTIONS:
        return None
    page = str(rec.get("pageType") or rec.get("page_type") or "").strip()
    if page not in PAGE_TYPES:
        page = "search" if rec.get("query") else "site"
    conf = rec.get("confidence")
    try:
        conf = float(conf) if conf is not None and conf != "" else None
    except (TypeError, ValueError):
        conf = None
    passed = rec.get("pass")
    try:
        passed = int(passed) if passed is not None and passed != "" else None
    except (TypeError, ValueError):
        passed = None
    if passed is not None and passed not in (1, 2):
        passed = None
    shadow = rec.get("shadow")
    if shadow not in (True, False):
        shadow = None
    out = {
        "time": now.isoformat(timespec="seconds"),
        "pageType": page,
        "query": _clip(rec.get("query"), "query"),
        "host": _clip(rec.get("host"), "host"),
        "rule": _clip(rec.get("rule") or rec.get("source"), "rule"),
        "pass": passed,
        "confidence": conf,
        "category": _clip(rec.get("category"), "category"),
        "action": action,
        "version": _clip(rec.get("version") or "1.9.2.1", "version"),
        "shadow": shadow,
    }
    dur = rec.get("durationSec")
    if dur is not None and dur != "" and not isinstance(dur, bool):
        try:
            out["durationSec"] = max(0, min(int(float(dur)), 86400))
        except (TypeError, ValueError):
            pass
    if rec.get("exception"):
        out["exception"] = _clip(rec.get("exception"), "exception")
    if rec.get("title"):
        out["title"] = _clip(rec.get("title"), "title")
    return out


def _choose_path(home=None, when=None, add_bytes=0):
    for part in range(1, MAX_PARTS + 1):
        path = log_path_for(when, part, home)
        try:
            size = path.stat().st_size if path.is_file() else 0
        except OSError:
            size = 0
        if size + add_bytes <= MAX_BYTES:
            return path
    return log_path_for(when, MAX_PARTS, home)


def append_decision(rec, home=None, when=None):
    """Write one JSONL line. Returns the path written, or None on skip/error."""
    row = normalize_record(rec, when=when)
    if not row:
        return None
    line = json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n"
    path = _choose_path(home, when, add_bytes=len(line.encode("utf-8")))
    try:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        flags = os.O_WRONLY | os.O_APPEND | os.O_CREAT
        fd = os.open(str(path), flags, 0o600)
        try:
            os.write(fd, line.encode("utf-8"))
        finally:
            os.close(fd)
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
        return path
    except OSError:
        return None
