"""Read-only summary of the last week of Lumi decision logs.

Does not modify log files or any Lumi state. Run:

    firefox-ctl decisions-summary
    python3 host/summarize_decisions.py

Logs are read from ~/Library/Logs/Lumi/decisions-YYYY-MM-DD.jsonl
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import decision_log  # noqa: E402


def _read_rows(days=7, home=None):
    rows = []
    files = []
    for path in decision_log.iter_log_paths(days=days, home=home):
        files.append(str(path))
        try:
            text = path.read_text(encoding="utf-8")
        except OSError:
            continue
        for line in text.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if isinstance(rec, dict):
                rows.append(rec)
    return rows, files


def summarize(days=7, home=None):
    rows, files = _read_rows(days, home)
    actions = Counter(r.get("action") or "(missing)" for r in rows)
    rules = Counter(r.get("rule") or "(none)" for r in rows)
    pages = Counter(r.get("pageType") or "(none)" for r in rows)
    shadow_would = sum(1 for r in rows if r.get("action") == "would-close")
    search_left = sum(1 for r in rows if r.get("pageType") == "search" and r.get("action") == "left open")
    search_closed = sum(1 for r in rows if r.get("pageType") == "search" and r.get("action") in ("closed", "would-close"))
    user = sum(1 for r in rows if r.get("action") == "user said not a distraction")
    return {
        "ok": True,
        "days": days,
        "files": files,
        "logDir": str(decision_log.log_dir(home)),
        "pathPattern": str(decision_log.log_dir(home) / "decisions-YYYY-MM-DD.jsonl"),
        "events": len(rows),
        "actions": dict(actions),
        "rules": dict(rules),
        "pageTypes": dict(pages),
        "searchLeftOpen": search_left,
        "searchWouldOrClosed": search_closed,
        "shadowWouldClose": shadow_would,
        "userSaidNotADistraction": user,
    }


def format_text(summary):
    lines = [
        "Lumi decision log (last %s day%s)" % (summary["days"], "" if summary["days"] == 1 else "s"),
        "Directory: " + summary["logDir"],
        "Files: %s" % (len(summary["files"])),
        "Events: %s" % summary["events"],
        "",
        "Actions:",
    ]
    actions = summary.get("actions") or {}
    if not actions:
        lines.append("  (none)")
    for k in ("closed", "would-close", "left open", "user said not a distraction"):
        if k in actions:
            lines.append("  %s: %s" % (k, actions[k]))
    extras = [k for k in actions if k not in ("closed", "would-close", "left open", "user said not a distraction")]
    for k in extras:
        lines.append("  %s: %s" % (k, actions[k]))
    lines.append("Search left open: %s" % summary.get("searchLeftOpen", 0))
    lines.append("Search closed or would-close: %s" % summary.get("searchWouldOrClosed", 0))
    lines.append("Ctrl+Alt+S (user said not a distraction): %s" % summary.get("userSaidNotADistraction", 0))
    rules = summary.get("rules") or {}
    if rules:
        lines.append("Rules:")
        for k, n in sorted(rules.items(), key=lambda kv: (-kv[1], kv[0])):
            lines.append("  %s: %s" % (k, n))
    return "\n".join(lines) + "\n"


def main(argv=None):
    p = argparse.ArgumentParser(description="Summarize the last week of Lumi decision logs (read-only).")
    p.add_argument("--days", type=int, default=7, help="how many days back to read (default 7)")
    p.add_argument("--json", action="store_true", help="print JSON instead of text")
    ns = p.parse_args(argv)
    days = max(1, min(int(ns.days or 7), 31))
    summary = summarize(days=days)
    if ns.json:
        sys.stdout.write(json.dumps(summary, indent=2) + "\n")
    else:
        sys.stdout.write(format_text(summary))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
