#!/usr/bin/env python3
"""Replay Gemma replies through 1.6.0 and the shipping extension prompt.

Each input line is JSON: {"url", "title", "reply", "pass"?, "text"?}.
The shipping path is similar-logic.js: thoroughUser, parseModelVerdict,
thoroughFromVerdict. Prints one DIFF line per disagreement. Exits 0 on match.
"""
import json
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CFG = {"threshold": 0.8, "clear_no": 0.7}
NODE = r"""
const fs = require("fs");
const S = require("./extension/similar-logic.js");
const rows = fs.readFileSync(process.argv[1], "utf8").split("\n");
for (const line of rows) {
  if (!line.trim()) continue;
  const row = JSON.parse(line);
  let title = row.title || "";
  if (S.titleIsAddress(row.url || "", title)) title = "";
  const sample = row.text ? S.textSample(row.text) : (row.words ? { words: row.words, head: row.head || "" } : null);
  const pass = sample ? 2 : (Number(row.pass) || 1);
  const user = S.thoroughUser({
    url: row.url, title, patterns: row.patterns || [],
    history: row.history || "",
    words: sample ? sample.words : null,
    head: sample ? sample.head : ""
  });
  const verdict = S.parseModelVerdict(row.reply || "");
  const out = S.thoroughFromVerdict(row.url, title, verdict, pass);
  let decision = out.decision;
  if (decision === "uncertain") decision = "leave";
  process.stdout.write(JSON.stringify({ url: row.url, decision, user }) + "\n");
}
"""


def load_old():
    # 1.6.0's host/similar.py: from git when this tree has the history, else
    # the copy kept in tests/fixtures (from lumi-focus-1.6.0-src.tar.gz).
    try:
        src = subprocess.check_output(["git", "show", "2cd6722:host/similar.py"], cwd=ROOT, text=True,
                                      stderr=subprocess.DEVNULL)
    except (subprocess.CalledProcessError, OSError):
        with open(os.path.join(ROOT, "tests", "fixtures", "similar_1_6_0.py"), encoding="utf-8") as handle:
            src = handle.read()
    ns = {"json": json, "re": __import__("re")}
    cats = src.index("DISTRACT_CATEGORIES = [")
    exec(src[cats:src.index("\nSCHEMA", cats)], ns)  # noqa: S102
    exec(src[src.index("def parse_verdict"):src.index("\nclass History")], ns)  # noqa: S102
    return ns


def finish(decision, url, title, pass_n, scoring):
    d = decision
    if pass_n == 1 and d == "close" and (
            scoring.address_alone(url, title, None) or scoring.title_is_generic(url, title)):
        d = "uncertain"
    if pass_n == 2 and d == "uncertain":
        d = "leave"
    return "leave" if d == "uncertain" else d


def main():
    if len(sys.argv) != 2:
        print("usage: replay_thorough.py replies.jsonl", file=sys.stderr)
        return 2
    sys.path.insert(0, os.path.join(ROOT, "host"))
    import scoring  # noqa: E402
    import similar  # noqa: E402
    old = load_old()
    proc = subprocess.run(
        ["node", "-e", NODE, sys.argv[1]], cwd=ROOT, capture_output=True, text=True)
    if proc.returncode != 0:
        print(proc.stderr or proc.stdout, file=sys.stderr)
        return proc.returncode or 1
    js_rows = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    diffs = 0
    with open(sys.argv[1], encoding="utf-8") as handle:
        rows = [json.loads(line) for line in handle if line.strip()]
    if len(rows) != len(js_rows):
        print("DIFF js rows %d file rows %d" % (len(js_rows), len(rows)))
        return 1
    for row, js in zip(rows, js_rows):
        url, title = row.get("url") or "", row.get("title") or ""
        reply = row.get("reply") or ""
        sample = similar.text_sample(row["text"]) if row.get("text") else None
        if row.get("words"):
            sample = {"words": row["words"], "head": row.get("head") or ""}
        pass_n = 2 if sample else int(row.get("pass") or 1)
        old_v = old["parse_verdict"](reply)
        old_d = finish(old["decide"](old_v, CFG), url, title, pass_n, scoring)
        shown = title
        if scoring.title_is_address(url, title):
            shown = ""
        host = similar.host_of(url) or ""
        py_user = similar.build_messages(
            host, url, shown, row.get("patterns") or [], row.get("history") or "", sample, {})[1]["content"]
        if old_d != js.get("decision") or py_user != js.get("user"):
            diffs += 1
            print("DIFF %s old=%s new=%s title=%s" % (url, old_d, js.get("decision"), title))
            if py_user != js.get("user"):
                print("PROMPT old:\n%s\nPROMPT new:\n%s" % (py_user, js.get("user")))
    if not diffs:
        print("match")
    return 1 if diffs else 0


if __name__ == "__main__":
    sys.exit(main())
