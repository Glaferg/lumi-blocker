#!/usr/bin/env python3
# lumi-mac-feature: name=feat_210 profiles=none needs_firefox=1
"""2.1.0 light check: Options layout (Mindful pauses folds, typed check-in form, pills),
Thorough helper link, onboarding Close this page, Delete all settings and lists. Writes screenshots."""
from __future__ import annotations
import os, sys, time
from pathlib import Path
ROOT = Path(os.environ.get("LUMI_ORCH_ROOT", "/workspace/lumi-mac-tests"))
sys.path.insert(0, str(ROOT / "harness" / "feat"))
SHOTS = Path(os.environ.get("LUMI_SHOTS", "/workspace/lumi-210-shots")); SHOTS.mkdir(parents=True, exist_ok=True)
FAILS = []
def out(s): print(s, flush=True)
def check(name, cond, detail=""):
    out(("PASS " if cond else "FAIL ") + name + ("" if cond else "  -> " + str(detail)[:300]))
    if not cond: FAILS.append(name)

def main():
    import feat26b as Fb
    from feat26b import thorough, cfg, serve, Browser
    import ffm, stub26 as ST
    stub = ST.Stub({"*": ("other or unsure", 0.5, 0)})
    cfg(stub.url, timeout=30)
    srv = serve()
    b = None
    EXT = ffm.EXT
    def js(script, args=None): return b.m.js(script, args or [])
    def wait(pred, timeout=15, step=0.3):
        t0 = time.time()
        while time.time() - t0 < timeout:
            try:
                if pred(): return True
            except Exception: pass
            time.sleep(step)
        return False
    def goto(page): b.go(EXT + page); time.sleep(1.2)
    def shot(name): b.m.shot(str(SHOTS / (name + ".png"))); out("shot " + name)
    def click(sel): return js("const e=document.querySelector(arguments[0]); if(!e) return false; e.click(); return true;", [sel])
    def text(sel): return js("const e=document.querySelector(arguments[0]); return e?e.textContent:null;", [sel])
    def scroll(sel): js("const e=document.querySelector(arguments[0]); if(e) e.scrollIntoView({block:'start'});", [sel]); time.sleep(0.4)
    try:
        b = Browser(True, 2991)
        thorough(b)
        try: b.m.cmd("WebDriver:SetWindowRect", {"width": 1100, "height": 900})
        except Exception: pass
        # ---------- Options ----------
        goto("options.html")
        wait(lambda: text("#sort-history"), 10)
        check("green pill says Sort more sites!", text("#sort-history") == "Sort more sites!", text("#sort-history"))
        check("reset is hollow blue", js("return document.getElementById('reset').className") == "lumi-outline")
        check("retake survey is a blue pill", js("return document.getElementById('retake-survey').className") == "lumi-fill")
        check("no shadow or beta", not js("return /Shadow mode|Beta Test Mode/.test(document.body.textContent)"))
        check("top-level sections are open (only Developer Settings is a closed details)", js("return Array.from(document.querySelectorAll('details.section')).map(d => d.id + ':' + d.open).join(',')") == "sec-moods:true,sec-dev:false")
        check("vacation logging is off by default", js("return document.getElementById('log-vacation-on').checked") is False)
        check("five pauses fold, all closed", js("return [...document.querySelectorAll('.pause-body')].filter(e=>e.hidden).length") == 5)
        check("allowed list starts collapsed", js("return document.getElementById('allowed-list').hidden") is True)
        shot("01-options-top")
        scroll("#sec-profile"); shot("02-options-profile-pauses-collapsed")
        for i in range(5): js("document.querySelectorAll('button.fold')[arguments[0]].click()", [i])
        time.sleep(0.4)
        check("all pauses open after Show", js("return [...document.querySelectorAll('.pause-body')].every(e=>!e.hidden)"))
        check("fold buttons say Hide", js("return [...document.querySelectorAll('button.fold')].every(e=>e.textContent==='Hide')"))
        scroll("#sec-pauses"); shot("03-options-pauses-expanded")
        # typed check-in form
        check("check-in inputs are typed", js("return ['checkin-minutes','follow-minutes','strike-limit'].every(id=>document.getElementById(id).type==='number')"))
        js("document.getElementById('checkin-on').checked=true; document.getElementById('checkin-on').dispatchEvent(new Event('change'));")
        time.sleep(0.5)
        js("document.getElementById('checkin-minutes').value='25'; document.getElementById('follow-minutes').value='5'; document.getElementById('strike-limit').value='3';")
        click("#save-checkin"); time.sleep(0.8)
        check("Save check-in says Saved!", text("#save-checkin") == "Saved!", text("#save-checkin"))
        scroll("#pause-checkin"); shot("04-options-checkin-form")
        p = (b.store().get("prefs") or {})
        check("check-in saved", p.get("checkInOn") is True and p.get("checkInMinutes") == 25 and p.get("followUpMinutes") == 5 and p.get("strikeLimit") == 3, p)
        goto("options.html"); wait(lambda: text("#sort-history"), 10); time.sleep(0.6)
        check("check-in values reload into the form", js("return [document.getElementById('checkin-minutes').value, document.getElementById('follow-minutes').value, document.getElementById('strike-limit').value].join(',')") == "25,5,3")
        # ---------- Thorough helper link ----------
        for plat, asset in (("win", "Install-Lumi.exe"), ("mac", "Install-Lumi-mac.zip")):
            goto("install.html?platform=" + plat)
            for _ in range(2):
                click("#go"); time.sleep(1.2)
            ok = wait(lambda: js("return !!document.getElementById('installer-link')"), 8)
            href = js("const a=document.getElementById('installer-link'); return a?a.href:'';") or ""
            check("%s helper link shows" % plat, ok and text("#installer-link") == "Click link to download the installer!", text("#installer-link"))
            check("%s link is releases/latest/download" % plat, href == "https://github.com/Glaferg/lumi-blocker/releases/latest/download/" + asset, href)
            time.sleep(1.2)
            if plat == "win": shot("05-thorough-link-windows")
            else: shot("06-thorough-link-mac")
        # ---------- end of onboarding ----------
        def handles():
            r = b.m.cmd("WebDriver:GetWindowHandles")
            return r if isinstance(r, list) else r.get("value", r)
        before = handles()
        r = b.m.cmd("WebDriver:NewWindow", {"type": "tab", "focus": True}); h = r["handle"]
        b.m.cmd("WebDriver:SwitchToWindow", {"handle": h, "focus": True})
        b.m.nav(EXT + "onboarding.html#done"); time.sleep(2.0)
        wait(lambda: js("return !!document.getElementById('close')"), 8)
        shot("07-onboarding-done")
        click("#close"); time.sleep(1.5)
        after = handles()
        check("Close this page closes the tab", h not in after, after)
        b.m.cmd("WebDriver:SwitchToWindow", {"handle": b.main, "focus": True})
        # ---------- Delete all settings and lists ----------
        b.ext("await browser.runtime.sendMessage({cmd:'set-default-minutes', minutes: 33}); return 1;")
        check("a setting to delete exists", (b.store().get("prefs") or {}).get("defaultMinutes") == 33)
        goto("options.html"); wait(lambda: text("#delete-all"), 10)
        check("delete is the last button on the page", js("const bs=[...document.querySelectorAll('button')].filter(x=>x.offsetParent); return bs[bs.length-1].id") == "delete-all")
        click("#delete-all"); time.sleep(0.5)
        check("delete asks first", js("return !document.getElementById('delete-confirm').hidden"))
        scroll("#delete-all"); shot("08-options-delete-confirm")
        click("#delete-no"); time.sleep(0.3)
        check("Keep my settings cancels", js("return document.getElementById('delete-confirm').hidden") and (b.store().get("prefs") or {}).get("defaultMinutes") == 33)
        ct_before = b.ct_check("before delete") if hasattr(b, "ct_check") else None
        keep = b.m.cmd("WebDriver:NewWindow", {"type": "tab", "focus": False})["handle"]
        click("#delete-all"); time.sleep(0.3); click("#delete-yes"); time.sleep(4)
        check("extension pages closed by the reload", b.main not in handles(), handles())
        b.m.cmd("WebDriver:SwitchToWindow", {"handle": keep, "focus": True})
        b.m.nav(EXT + "options.html"); time.sleep(2.5)
        left = js("const cb=arguments[arguments.length-1]; browser.storage.local.get(null).then(s=>cb(Object.keys(s)));") if False else None
        mins = js("return document.getElementById('minutes').value")
        check("after delete the default session is back to 15", str(mins) == "15", mins)
        try:
            b.ct_check("after delete"); check("Cold Turkey still active after delete", True)
        except Exception as e:
            check("Cold Turkey still active after delete", False, e)
        out(("PASS" if not FAILS else "FAIL") + " feat_210: %d failures %s" % (len(FAILS), FAILS))
    finally:
        if b is not None:
            try: b.close()
            except Exception: pass
        try: srv.terminate()
        except Exception: pass
        try: stub.stop()
        except Exception: pass
    return 1 if FAILS else 0

if __name__ == "__main__":
    sys.exit(main() or 0)
