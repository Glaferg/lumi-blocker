#!/usr/bin/env python3
# lumi-mac-feature: name=feat_201_allow profiles=night needs_firefox=1
"""Lumi 2.0.1 check-in allow list in a throwaway headless Firefox (stub Ollama, synthetic pages).
 1 Yes on an 'Are you on track?' check-in allows the site (profile.focusSites, the sorter's F record)
 2 the same site is not checked in on again
 3 'I'm distracted' takes it off the list again and the check-ins come back
 4 Yes on a mixed-use page (Wikipedia) allows only that page, never the host
 5 Options lists allowed sites once per host with Remove buttons
Missing feature -> SKIP."""
from __future__ import annotations
import json, os, sys, time
from pathlib import Path

ROOT = Path(os.environ.get("LUMI_ORCH_ROOT", Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(ROOT / "harness" / "feat"))
FAILS = []
SHOTS = Path(os.environ.get("LUMI_SHOTS", "/workspace/lumi-201-shots")); SHOTS.mkdir(parents=True, exist_ok=True)
def out(s): print(s, flush=True)
def check(name, cond, detail=""):
    out(("PASS " if cond else "FAIL ") + name + ("" if cond else "  -> " + str(detail)[:300]))
    if not cond: FAILS.append(name)

def main():
    build = Path(sys.argv[1] if len(sys.argv) > 1 else os.environ.get("REPO", "."))
    home = sys.argv[3] if len(sys.argv) > 3 else os.environ.get("HOME", "")
    key = sys.argv[4] if len(sys.argv) > 4 else os.environ.get("LUMI_TEST_KEY", "")
    bg = ""
    for name in ("background.js", "bg-checkins.js"):
        p = build / "extension" / name
        if p.exists():
            bg += p.read_text(errors="ignore")
    if "allowFromCheckIn" not in bg:
        out("SKIP feat_201_allow: not a 2.0.1 allow-list build"); return 0
    ff = os.environ.get("FIREFOX_BIN", "")
    if not (ff and home and key):
        out("SKIP-env feat_201_allow: Firefox/home/key unavailable"); return 0
    os.environ.update({"REPO": str(build), "LUMI_TEST_KEY": key, "FIREFOX_BIN": ff, "HOME": home})
    try:
        import feat26b as Fb
        from feat26b import thorough, cfg, serve, Browser, u
        from checkin23 import answer, wait_checkin, checkin_tabs
        import stub26 as ST
    except Exception as e:
        out("SKIP-env feat_201_allow: harness import: %s" % str(e)[:200]); return 0
    for h in ("al1.test", "al2.test"):
        if h not in Fb.E.HOSTS: Fb.E.HOSTS.append(h)
    stub = ST.Stub({"al1.test": ("memes or humor", 0.95, 1), "al2.test": ("memes or humor", 0.95, 1),
                    "en.wikipedia.org": ("memes or humor", 0.95, 1), "*": ("other or unsure", 0.5, 0)})
    cfg(stub.url, timeout=30)
    srv = serve()
    b = None
    def urls():
        r = b.ext("return (await browser.tabs.query({})).map(t => t.url);")
        return [x for x in r if "ctUserConsent" not in (x or "")] if isinstance(r, list) else []
    def wait(pred, timeout, step=1.0):
        t0 = time.time()
        while time.time() - t0 < timeout:
            if pred(): return max(0.01, round(time.time() - t0, 1))
            time.sleep(step)
        return None
    def keep_front(host):
        try:
            b.ext("const own=browser.runtime.getURL(''); const ts=await browser.tabs.query({});"
                  " for (const t of ts) if (t.url.startsWith('moz-extension://') && !t.url.startsWith(own)"
                  " && !t.url.includes('checkin.html') && !t.url.includes('message.html'))"
                  " { try { await browser.tabs.remove(t.id); } catch(e){} }"
                  " const t=(await browser.tabs.query({})).find(x=>x.url.includes(arguments[0]));"
                  " if (t && !t.active) await browser.tabs.update(t.id,{active:true}); return 1;", [host])
        except Exception: pass
    def fresh(url):
        if checkin_tabs():
            try: answer(b, "yes")
            except Exception: pass
            time.sleep(1)
        b.new_main(url)
    def wait_check(host, timeout=130):
        t0 = time.time()
        while time.time() - t0 < timeout:
            keep_front(host)
            if checkin_tabs(): return round(time.time() - t0)
            time.sleep(1)
        return None
    def prof(): return b.store().get("profile") or {}
    def allowed_pages(): return (b.store().get("settings") or {}).get("allowedPages") or []
    try:
        b = Browser(True, 2999)
        thorough(b)
        b.msg({"cmd": "set-checkin", "checkInOn": True, "checkInMinutes": 1, "followUpMinutes": 1, "strikeLimit": 0})
        b.ct_check("start")
        # 1 Yes allows the site
        fresh(u("al1.test", "comic/1.html"))
        t = wait_check("al1.test")
        check("allow: a check-in shows on a distracting-looking site", t is not None, urls())
        if t:
            answer(b, "yes"); time.sleep(3)
        fs = prof().get("focusSites") or []
        check("allow: Yes adds the site to the allowed record (profile.focusSites)", "al1.test" in fs, fs)
        check("allow: Yes does not touch the watch list", "al1.test" not in ((b.store().get("settings") or {}).get("sites") or []), "")
        # 2 no more check-ins for it
        fresh(u("al1.test", "comic/2.html"))
        t = wait_check("al1.test", 100)
        check("allow: no further check-in for an allowed site", t is None, (t, urls()))
        # 5 Options lists it once, with Remove
        b.m.cmd("WebDriver:SwitchToWindow", {"handle": b.ctl_handle, "focus": False}); b.m.nav(Fb.ffm.EXT + "options.html"); time.sleep(1.5)
        txt = b.m.js("return document.getElementById('allowed-list').innerText;")
        check("allow: Options lists the site once", (txt or "").count("al1.test") == 1, txt)
        try: b.m.shot(str(SHOTS / "20-options-allowed-sites.png"))
        except Exception: pass
        b.m.cmd("WebDriver:SwitchToWindow", {"handle": b.main, "focus": True})
        # 3 I'm distracted takes it back off
        fresh(u("al1.test", "comic/3.html")); time.sleep(2)
        keep_front("al1.test")
        r = b.msg({"cmd": "im-distracted"})
        time.sleep(2)
        fs = prof().get("focusSites") or []
        check("allow: I'm distracted takes the site off the allowed list", "al1.test" not in fs and (r or {}).get("ok") is not False, (fs, r))
        check("allow: ...and marks it distracting", "al1.test" in ((b.store().get("settings") or {}).get("sites") or []), (b.store().get("settings") or {}).get("sites"))
        fresh(u("al1.test", "comic/4.html"))
        t = wait_check("al1.test", 130)
        check("allow: check-ins come back for the site", t is not None, urls())
        if t:
            answer(b, "yes"); time.sleep(2)
        # 4 mixed-use host: page level only
        fresh(u("en.wikipedia.org", "wiki/Rick_and_Morty"))
        t = wait_check("en.wikipedia.org")
        check("mixed: a check-in shows on a Wikipedia page", t is not None, urls())
        if t:
            answer(b, "yes"); time.sleep(3)
        fs = prof().get("focusSites") or []
        check("mixed: Yes never allows the whole host", not any("wikipedia" in x for x in fs), fs)
        ap = allowed_pages()
        check("mixed: Yes allows only that page", any(x.endswith("wiki/rick_and_morty") for x in ap), ap)
        same = b.msg({"cmd": "allowed-check", "url": u("en.wikipedia.org", "wiki/Rick_and_Morty")})
        other = b.msg({"cmd": "allowed-check", "url": u("en.wikipedia.org", "wiki/Hellraiser")})
        check("mixed: that page is allowed and another Wikipedia page is not", same.get("allowed") is True and other.get("allowed") is False, (same, other))
        # Options: remove the page entry
        b.m.cmd("WebDriver:SwitchToWindow", {"handle": b.ctl_handle, "focus": False}); b.m.nav(Fb.ffm.EXT + "options.html"); time.sleep(1.5)
        txt = b.m.js("return document.getElementById('allowed-list').innerText;")
        check("mixed: Options groups the page under wikipedia.org", "wikipedia.org" in (txt or ""), txt)
        n = b.m.js("const bs=[...document.querySelectorAll('#allowed-list button')].filter(x=>x.dataset.kind==='page'); const c=bs.length; bs.forEach(x=>x.click()); return c;")
        time.sleep(1.5)
        check("mixed: Remove takes the page entries off", n >= 1 and not allowed_pages(), (n, allowed_pages()))
        b.ct_check("end")
    except Exception as e:
        import traceback; traceback.print_exc(file=sys.stdout)
        out("FAIL feat_201_allow harness: %s" % str(e)[:240]); FAILS.append("harness")
    finally:
        if b is not None:
            try: b.close()
            except Exception: pass
        try: srv.terminate()
        except Exception: pass
        try: stub.stop()
        except Exception: pass
    out("RESULT feat_201_allow %dF" % len(FAILS))
    return 0 if not FAILS else 1

if __name__ == "__main__":
    sys.exit(main())
