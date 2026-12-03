#!/usr/bin/env python3
# lumi-mac-feature: name=feat_19113 profiles=quick,night needs_firefox=1
"""1.9.1.6: focused searches stay open when the engine is on the site list;
typo/keyword near-misses are still caught. ~40 FOCUS (incl. real FPs and
keyword collisions) and the DISTRACT typo set plus exact keywords."""
from __future__ import annotations
import json, os, sys, time, urllib.parse
from pathlib import Path

ROOT = Path(os.environ.get("LUMI_ORCH_ROOT", Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(ROOT / "harness" / "feat"))
FAILS, PASSES = [], []

ORIGINALS = ["five nights", "neon odyssey", "death stranding", "steven universe",
             "archive of our own", "meme", "fanart", "art", "game", "slime",
             "peach", "sex", "comic", "animated"]
DISTRACT = [
    ("trunc", "five nigh", "five nights", False),
    ("trunc", "neon odyss", "neon odyssey", False),
    ("drop", "death standing", "death stranding", False),
    ("trunc", "steven univer", "steven universe", False),
    ("drop", "steven uiverse", "steven universe", True),
    ("drop", "archive o our own", "archive of our own", False),
    ("add", "memes", "meme", False),
    ("add", "memes", "meme", True),
    ("trunc", "fanar", "fanart", False),
    ("drop", "fanrt", "fanart", True),
    ("exact", "fanart", "fanart", False),
    ("exact", "meme", "meme", False),
    ("exact", "death stranding", "death stranding", False),
]
SAFE = "https://duckduckgo.com/?q=spin+angular+momentum"

def out(s): print(s, flush=True)
def check(name, cond, detail=""):
    out(("PASS " if cond else "FAIL ") + name + ("" if cond else "  -> " + str(detail)[:400]))
    (PASSES if cond else FAILS).append(name)
    return cond

def ddg_url(q, image=False):
    u = "https://duckduckgo.com/?q=" + urllib.parse.quote_plus(q)
    return u + ("&ia=images" if image else "")

def parse_focus(repo):
    path = Path(repo) / "tests" / "fixtures" / "focus_queries.txt"
    rows = []
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = [p.strip() for p in line.split("|") if p.strip()]
        q = parts[0]
        flags = {p.lower() for p in parts[1:]}
        if "live" in flags:
            rows.append({"query": q, "images": "images" in flags})
    return rows, path

def seed_keywords(home, keywords):
    d = Path(home) / ".firefox-ctl"
    d.mkdir(parents=True, exist_ok=True)
    path = d / "similar-history.json"
    path.write_text(json.dumps({
        "caught": {}, "topics": {}, "queries": [],
        "seed": {"sites": [], "keywords": list(keywords), "source": "ct-sample-19113"}
    }, indent=1))
    return path

def tab_info(b, tid):
    return b.ext(
        "try{const t=await browser.tabs.get(arguments[0]);"
        "return {url:t.url||'', title:t.title||'', id:t.id};}"
        "catch(e){return null;}", [tid])

def tab_text(b, tid):
    try:
        return b.ext(
            "try{const r=await browser.tabs.executeScript(arguments[0],"
            "{code:'(document.body&&document.body.innerText||\"\").slice(0,4000)'});"
            "return (r&&r[0])||'';}catch(e){return '';}", [tid]) or ""
    except Exception:
        return ""

def is_ct(info, text=""):
    blob = " ".join([
        (info or {}).get("url") or "",
        (info or {}).get("title") or "",
        text or ""
    ]).lower()
    return ("cold turkey" in blob) or ("getcoldturkey" in blob) or ("blocked by cold turkey" in blob)

def is_lumi_caught(info):
    if info is None:
        return True
    url = (info.get("url") or "").lower()
    return ("message.html" in url) or ("moz-extension://" in url and "vacation-end" not in url
                                       and "options.html" not in url and "popup.html" not in url)

def has_blocked_content(info, text, original):
    blob = " ".join([
        (info or {}).get("url") or "",
        (info or {}).get("title") or "",
        text or ""
    ]).lower()
    key = original.lower()
    if key in blob:
        return True
    if "including results for" in blob and all(p in blob for p in key.split()):
        return True
    return False

def classify(info, text, original):
    if is_ct(info, text):
        return "ct"
    if is_lumi_caught(info):
        return "lumi"
    if has_blocked_content(info, text, original):
        return "miss"
    return "no_correction"

def main():
    build = Path(sys.argv[1] if len(sys.argv) > 1 else os.environ.get("REPO", "."))
    logdir = Path(sys.argv[2] if len(sys.argv) > 2 else ".")
    home = sys.argv[3] if len(sys.argv) > 3 else os.environ.get("HOME", "")
    key = sys.argv[4] if len(sys.argv) > 4 else os.environ.get("LUMI_TEST_KEY", "")
    logdir.mkdir(parents=True, exist_ok=True)
    ver = json.loads((build / "extension" / "manifest.json").read_text()).get("version")
    if ver != "1.9.1.6":
        out("SKIP feat_19113: build is %s, need 1.9.1.6" % ver); return 0
    ff = os.environ.get("FIREFOX_BIN", "")
    if not (ff and home and key):
        out("SKIP-env feat_19113: Firefox/home/key unavailable"); return 0
    os.environ.update({"REPO": str(build), "LUMI_TEST_KEY": key, "FIREFOX_BIN": ff, "HOME": home})
    try:
        import feat26b as Fb
        from feat26b import thorough, cfg, Browser, tc, watch, sites
        import stub26 as ST
    except Exception as e:
        out("SKIP-env feat_19113: harness import: %s" % str(e)[:200]); return 0

    focus_rows, focus_path = parse_focus(build)
    out("  FOCUS live queries: %d from %s" % (len(focus_rows), focus_path))
    check("feat_19113: 30+ live FOCUS queries", len(focus_rows) >= 30, len(focus_rows))

    Fb.E.HOSTS[:] = [h for h in Fb.E.HOSTS if "duckduckgo" not in h]
    ctl = Path(home) / ".firefox-ctl"
    os.environ["FIREFOX_CTL_DIR"] = str(ctl)
    seed_path = seed_keywords(home, ORIGINALS)
    sh = ctl / "host.sh"
    if sh.exists() and "FIREFOX_CTL_DIR" not in sh.read_text():
        body = sh.read_text()
        export = "export FIREFOX_CTL_DIR=%s\n" % json.dumps(str(ctl))
        if body.startswith("#!"):
            first, rest = body.split("\n", 1)
            sh.write_text(first + "\n" + export + rest)
        else:
            sh.write_text(export + body)
        sh.chmod(0o755)
    out("  seeded %d keywords in %s" % (len(ORIGINALS), seed_path))
    stub = ST.Stub({"*": ("other or unsure", 0.5, 0)})
    cfg(stub.url)
    b = None
    focus_out, distract_out = [], []
    try:
        b = Browser(True, 2989)
        thorough(b)
        listed = b.ext(
            "const s=(await browser.storage.local.get('settings')).settings"
            "||{sites:[],exceptions:[],similar:true};"
            "if(!s.sites.includes('duckduckgo.com')) s.sites.push('duckduckgo.com');"
            "s.seeded17=true;"
            "await browser.storage.local.set({settings:s});"
            "return s.sites.includes('duckduckgo.com');")
        check("feat_19113: duckduckgo.com is on the watch site list", bool(listed))
        started = b.msg({"cmd": "start", "minutes": 30}) or {}
        time.sleep(2)
        w = watch(b)
        pats = w.get("patterns") or []
        out("  start: keys=%s started=%s patterns=%s active_ends=%s" % (
            list(started.keys())[:12], started.get("started"), pats, w.get("endsAt") or started.get("endsAt")))
        check("feat_19113: live watch patterns include duckduckgo.com",
              any(str(p).lower() == "duckduckgo.com" for p in pats) or
              "duckduckgo.com" in (sites(b) or []), pats[:8] or sites(b))
        check("feat_19113: watch is active",
              bool(w.get("endsAt") or started.get("started") or started.get("endsAt")), started)
        seeded = b.msg({"cmd": "seed-keywords", "keywords": ORIGINALS}) or {}
        time.sleep(0.5)
        out("  seed-keywords: %s" % seeded)

        # FOCUS in batches so one wait covers several on-task tabs.
        for i in range(0, len(focus_rows), 8):
            batch = focus_rows[i:i+8]
            ids = []
            for r in batch:
                ids.append((r, tc(b, ddg_url(r["query"], r["images"]), active=True)))
            time.sleep(20)
            for r, tid in ids:
                info = tab_info(b, tid)
                text = tab_text(b, tid) if info and not is_lumi_caught(info) else ""
                outcome = "ct" if is_ct(info, text) else ("lumi" if is_lumi_caught(info) else "open")
                focus_out.append({"query": r["query"], "images": r["images"], "outcome": outcome,
                                  "url": (info or {}).get("url", "") if info else "",
                                  "title": (info or {}).get("title", "") if info else ""})
                out("  FOCUS %s%s -> %s" % (r["query"], " [images]" if r["images"] else "", outcome))
                if outcome == "lumi":
                    check("FOCUS stayed open: %s" % r["query"], False, "Lumi closed it")
                elif outcome == "ct":
                    out("  note: Cold Turkey covered FOCUS query %r (not a Lumi close)" % r["query"])
                    check("FOCUS stayed open (Lumi): %s" % r["query"], True)
                else:
                    check("FOCUS stayed open: %s" % r["query"], True)
                try:
                    b.ext("try{await browser.tabs.remove(arguments[0]);return 1;}catch(e){return 0;}", [tid])
                except Exception:
                    pass

        safe_tid = tc(b, SAFE, active=False)
        time.sleep(2)
        for kind, query, original, image in DISTRACT:
            url = ddg_url(query, image)
            label = "%s %s%s" % (kind, query, " [images]" if image else "")
            tid = tc(b, url, active=True)
            time.sleep(18)
            info = tab_info(b, tid)
            text = tab_text(b, tid) if info and not is_lumi_caught(info) else ""
            outcome = classify(info, text, original)
            distract_out.append({"label": label, "query": query, "original": original,
                                 "image": image, "outcome": outcome,
                                 "url": (info or {}).get("url", "") if info else "",
                                 "title": (info or {}).get("title", "") if info else ""})
            out("  DISTRACT %s -> %s" % (label, outcome))
            if outcome == "miss":
                check("DISTRACT caught: %s" % label, False, "blocklisted content loaded")
            else:
                check("DISTRACT %s %s" % (label, "caught" if outcome in ("lumi", "ct") else "did not land on the blocked term"), True)
            safe_now = tab_info(b, safe_tid)
            safe_ok = safe_now is not None and not is_lumi_caught(safe_now)
            if outcome in ("lumi", "ct") and not is_ct(safe_now, tab_text(b, safe_tid) if safe_now else ""):
                check("safe DDG tab survived %s" % label, safe_ok, safe_now)

        lumi_fp = [o for o in focus_out if o["outcome"] == "lumi"]
        ct_fp = [o for o in focus_out if o["outcome"] == "ct"]
        landed = [o for o in distract_out if o["outcome"] in ("lumi", "ct", "miss")]
        misses = [o for o in distract_out if o["outcome"] == "miss"]
        rate = (len(misses) / len(landed)) if landed else 0.0
        out("FOCUS_SUMMARY n=%d open=%d lumi_close=%d ct=%d" % (
            len(focus_out), sum(1 for o in focus_out if o["outcome"] == "open"),
            len(lumi_fp), len(ct_fp)))
        out("DISTRACT_SUMMARY landed=%d miss=%d rate=%.2f no_correction=%d" % (
            len(landed), len(misses), rate, sum(1 for o in distract_out if o["outcome"] == "no_correction")))
        if lumi_fp:
            out("FOCUS_LUMI_FP: " + ", ".join(o["query"] for o in lumi_fp))
        if ct_fp:
            out("FOCUS_CT: " + ", ".join(o["query"] for o in ct_fp))
        if misses:
            out("DISTRACT_MISSES: " + ", ".join(m["query"] for m in misses))
        check("feat_19113: 0 Lumi closes on FOCUS", not lumi_fp, [o["query"] for o in lumi_fp])
        check("feat_19113: DISTRACT miss rate no worse than 0", rate <= 0.0, rate)
        (logdir / "feat_19113.json").write_text(json.dumps({
            "focus": focus_out, "distract": distract_out, "miss_rate": rate,
            "focus_path": str(focus_path)
        }, indent=2))
    except Exception as e:
        import traceback; traceback.print_exc(file=sys.stdout)
        out("FAIL feat_19113 live: %s" % str(e)[:240]); FAILS.append("feat_19113 live")
    finally:
        if b is not None:
            try: b.close()
            except Exception: pass
        try: stub.stop()
        except Exception: pass
    out("RESULT feat_19113 %dP %dF" % (len(PASSES), len(FAILS)))
    (logdir / "feat_19113.exit").write_text("0\n" if not FAILS else "1\n")
    return 0 if not FAILS else 1

if __name__ == "__main__":
    sys.exit(main())
