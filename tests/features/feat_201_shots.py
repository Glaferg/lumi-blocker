#!/usr/bin/env python3
# lumi-mac-feature: name=feat_201_shots profiles=none needs_firefox=1
"""Capture 2.0.1 screenshots of the new interview questions and scrolled Options lists. Not a product test."""
from __future__ import annotations
import os, sys, time
from pathlib import Path
ROOT = Path(os.environ.get("LUMI_ORCH_ROOT", "/workspace/lumi-mac-tests"))
sys.path.insert(0, str(ROOT / "harness" / "feat"))
SHOTS = Path(os.environ.get("LUMI_SHOTS", "/workspace/lumi-201-shots")); SHOTS.mkdir(parents=True, exist_ok=True)

def main():
    import feat26b as Fb
    from feat26b import thorough, cfg, serve, Browser
    import ffm, stub26 as ST
    stub = ST.Stub({"*": ("other or unsure", 0.5, 0)})
    cfg(stub.url, timeout=30)
    srv = serve()
    b = None
    EXT = ffm.EXT
    def js(script, args=None):
        return b.m.js(script, args or [])
    def wait(pred, timeout=15, step=0.3):
        t0 = time.time()
        while time.time() - t0 < timeout:
            try:
                if pred(): return True
            except Exception: pass
            time.sleep(step)
        return False
    def goto(page):
        b.go(EXT + page); time.sleep(1.0)
    def shot(name):
        b.m.shot(str(SHOTS / (name + ".png"))); print("shot", name, flush=True)
    def click(sel):
        return js("const e=document.querySelector(arguments[0]); if(!e) return false; e.click(); return true;", [sel])
    def text(sel):
        return js("const e=document.querySelector(arguments[0]); return e?e.textContent:null;", [sel])
    try:
        b = Browser(True, 2988)
        thorough(b)
        try: b.m.cmd("WebDriver:SetWindowRect", {"width": 1100, "height": 820})
        except Exception: pass
        # ---- interview questions ----
        goto("onboarding.html")
        wait(lambda: text("h1") or text("#heading"), 10)
        # privacy + intro
        for _ in range(2):
            click("#go"); time.sleep(0.8)
        # habit questions whose answers infer session length, check-ins, and the timer nudge
        wanted = {
            "groove": "21-onboarding-groove",
            "return": "22-onboarding-coming-back",
            "reminders": "23-onboarding-reminders",
            "rabbit": "27-onboarding-searching",
            "catch": "28-onboarding-catch",
            "winding": "24-onboarding-stretch-ends",
        }
        seen = []
        for i in range(24):
            scr = js("return globalThis.__onboarding ? globalThis.__onboarding.screen : null;") or ""
            seen.append(scr)
            if scr in wanted:
                time.sleep(0.4); shot(wanted[scr])
            if scr == "review-intro":
                click("#go") or click("#continue")
                time.sleep(0.8)
                continue
            if str(scr).startswith("card:"):
                if scr == "card:sessions":
                    time.sleep(0.4); shot("25-review-sessions-why")
                elif scr == "card:checkin":
                    time.sleep(0.4); shot("26-review-checkins-why")
                elif scr == "card:extras":
                    time.sleep(0.4); shot("29-review-extras-why")
                    break
                click("#good") or click("#continue")
                time.sleep(0.5)
                continue
            if scr == "groove":
                click('.opt[data-id="15"]') or click(".opt")
            elif scr == "return":
                click('.opt[data-id="remind"]') or click(".opt")
            elif scr == "reminders":
                click('.opt[data-id="help"]') or click(".opt")
            elif scr == "rabbit":
                click('.opt[data-id="yes"]') or click(".opt")
            elif scr == "catch":
                click('.opt[data-id="yes"]') or click(".opt")
            elif scr == "winding":
                click('.opt[data-id="keep"]') or click(".opt")
            else:
                if not click(".opt"):
                    pass
            time.sleep(0.2)
            click("#continue")
            time.sleep(0.5)
        print("screens seen:", seen, flush=True)

        # ---- Options: Allowed sites + Lumi's Choice, scrolled into view ----
        dup = ["oceanfalls.net/p/%d" % i for i in range(10, 34)] + ["oceanfalls.net/characters"] + [
            "dreamgen.com/app/my/session/3f2b8c1e-1111-4222-8333-44445555%04d" % i for i in range(8)
        ] + ["reddit.com/r/memes/comments/123/x", "reddit.com/r/funny", "tapas.io"]
        b.ext(
            "let s=(await browser.storage.local.get(['settings','profile']));"
            " const set=s.settings||{sites:[],exceptions:[],similar:true};"
            " set.lumiOpinion=arguments[0]; delete set.opinionCounts;"
            " set.allowedPages=['reddit.com/r/learnpython','youtube.com/watch?v=dqw4w9wgxcq'];"
            " const p=s.profile||{version:1,focusSites:[]}; p.focusSites=['al1.test','oceanfalls.net','keep.test'];"
            " await browser.storage.local.set({settings:set, profile:p, opinionMigrated:0});"
            " await browser.runtime.sendMessage({cmd:'migrate-opinion'});"
            " return 1;", [dup])
        goto("options.html"); time.sleep(1.5)
        # Allowed sites section
        js("const e=document.getElementById('allowed-list')||document.getElementById('allowed-line'); if(e) e.scrollIntoView({block:'center'});")
        time.sleep(0.3); shot("20-options-allowed-sites")
        # Lumi's Choice: reveal the list, then scroll
        click("#opinion-show"); time.sleep(0.4)
        js("const e=document.getElementById('opinion-list'); if(e) e.scrollIntoView({block:'center'});")
        time.sleep(0.3); shot("17-options-lumis-choice")
        print("PASS feat_201_shots: screenshots written", flush=True)
    finally:
        if b is not None:
            try: b.close()
            except Exception: pass
        try: srv.terminate()
        except Exception: pass
        try: stub.stop()
        except Exception: pass

if __name__ == "__main__":
    sys.exit(main() or 0)
