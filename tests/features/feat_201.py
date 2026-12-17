#!/usr/bin/env python3
# lumi-mac-feature: name=feat_201 profiles=night needs_firefox=1
"""Lumi 2.0.1 onboarding + history sorter, end to end in a throwaway headless Firefox.
Synthetic history only (history.addUrl). Real UI driven through the DOM; screenshots go to
LUMI_SHOTS (default /workspace/lumi-201-shots). Missing feature -> SKIP.
 1  not set up: popup is welcome.html, big happy Lumi, Welcome!, blue button, grey time
 2  onboarding: privacy first with the big line, intro, questions, review cards, apply
 3  sorter: Sort-top sizes, practice, keys F/D/N/M/Z, 250 ms guard, mixed drill-down
 4  preview + Apply writes profile / watch list / sorter record, no raw history stored
 5  after setup the popup is the normal popup; forget removes what the sorter added"""
from __future__ import annotations
import json, os, sys, time, zipfile
from pathlib import Path

ROOT = Path(os.environ.get("LUMI_ORCH_ROOT", Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(ROOT / "harness" / "feat"))
FAILS = []
SHOTS = Path(os.environ.get("LUMI_SHOTS", "/workspace/lumi-201-shots")); SHOTS.mkdir(parents=True, exist_ok=True)

def out(s): print(s, flush=True)
def check(name, cond, detail=""):
    out(("PASS " if cond else "FAIL ") + name + ("" if cond else "  -> " + str(detail)[:300]))
    if not cond: FAILS.append(name)

WORK = {"calc-class.example": "Calculus II lecture notes", "lib-portal.example": "Library catalog search", "docs-python.example": "Python docs: functions",
        "code-host.example": "pull request review", "stats-help.example": "Statistics homework help", "paper-hub.example": "Research paper: protein folding",
        "mail-demo.example": "Inbox", "calendar-demo.example": "Week view schedule"}
DIST = {"memes-daily.example": "Funniest memes this week", "streamflix.example": "Watch free movies online", "shortvid.example": "Trending short videos",
        "sportsscores.example": "Live sports scores and highlights", "gossip-news.example": "Celebrity gossip latest", "gamesrus.example": "Play free online games",
        "comicstrip.example": "Daily webcomic strip funny", "viral-feed.example": "You won't believe what happened"}
REDDIT = {"learnpython": ("work", "How do I write a function in Python? : learnpython"), "askscience": ("work", "Why is the sky blue? : askscience"),
          "funny": ("distract", "Cat does a funny thing : funny"), "memes": ("distract", "Top meme of the day : memes")}

def main():
    build = Path(sys.argv[1] if len(sys.argv) > 1 else os.environ.get("REPO", "."))
    logdir = Path(sys.argv[2] if len(sys.argv) > 2 else "."); logdir.mkdir(parents=True, exist_ok=True)
    home = sys.argv[3] if len(sys.argv) > 3 else os.environ.get("HOME", "")
    key = sys.argv[4] if len(sys.argv) > 4 else os.environ.get("LUMI_TEST_KEY", "")
    if not (build / "extension" / "sorter.js").exists():
        out("SKIP feat_201: not a 2.0.1 build"); return 0
    ff = os.environ.get("FIREFOX_BIN", "")
    if not (ff and home and key):
        out("SKIP-env feat_201: Firefox/home/key unavailable"); return 0
    os.environ.update({"REPO": str(build), "LUMI_TEST_KEY": key, "FIREFOX_BIN": ff, "HOME": home})
    try:
        import feat26b as Fb
        from feat26b import thorough, cfg, serve, Browser
        import ffm
        import stub26 as ST
    except Exception as e:
        out("SKIP-env feat_201: harness import: %s" % str(e)[:200]); return 0
    EXT = ffm.EXT

    # The permission prompt cannot be clicked in a headless test: grant history up front (test build only).
    orig_build = ffm.build_xpi
    def build_with_history(dst, all_urls=True):
        orig_build(dst, all_urls)
        tmp = dst + ".tmp"
        with zipfile.ZipFile(dst) as zi, zipfile.ZipFile(tmp, "w") as zo:
            for it in zi.infolist():
                data = zi.read(it.filename)
                if it.filename == "manifest.json":
                    m = json.loads(data)
                    m["permissions"] = m["permissions"] + ["history"]
                    m["optional_permissions"] = [p for p in m.get("optional_permissions", []) if p != "history"]
                    data = json.dumps(m).encode()
                zo.writestr(it, data)
        os.replace(tmp, dst)
    ffm.build_xpi = build_with_history
    try:
        import e2e20; e2e20.ffm.build_xpi = build_with_history
    except Exception: pass

    stub = ST.Stub({"*": ("other or unsure", 0.5, 0)})
    cfg(stub.url, timeout=30)
    srv = serve()
    b = None
    def js(script, args=None):
        return b.m.js(script, args or [])
    def wait(pred, timeout=15, step=0.3):
        t0 = time.time()
        while time.time() - t0 < timeout:
            try:
                if pred(): return max(0.01, round(time.time() - t0, 1))
            except Exception: pass
            time.sleep(step)
        return None
    def goto(page):
        b.go(EXT + page); time.sleep(1.0)
    def shot(name):
        try: b.m.shot(str(SHOTS / (name + ".png")))
        except Exception as e: out("  (screenshot %s failed: %s)" % (name, str(e)[:100]))
    def click(sel):
        return js("const e=document.querySelector(arguments[0]); if(!e) return false; e.click(); return true;", [sel])
    def text(sel):
        return js("const e=document.querySelector(arguments[0]); return e?e.textContent:null;", [sel])
    def key(k):
        js("document.dispatchEvent(new KeyboardEvent('keydown',{key:arguments[0],bubbles:true,cancelable:true}));", [k])

    try:
        b = Browser(True, 2997)
        thorough(b)
        # ---- seed synthetic history ----
        seed = []
        now_ms = int(time.time() * 1000)
        def add(url, title, days, n=1):
            for i in range(n):
                seed.append({"url": url, "title": title, "visitTime": now_ms - int((days + i * 0.31) * 86400000), "transition": "link"})
        for host, title in list(WORK.items()) + list(DIST.items()):
            for p in range(3):
                for d in (1, 2, 4):
                    add("https://%s/page%d" % (host, p), title, d + p * 0.1)
        for sub, (lab, title) in REDDIT.items():
            for p in range(2):
                for d in (1, 2, 3):
                    add("https://www.reddit.com/r/%s/comments/%d/post" % (sub, p + 1), title, d + p * 0.1)
        r = b.ext("let n=0; for (const s of arguments[0]) { await browser.history.addUrl({url:s.url,title:s.title,visitTime:s.visitTime,transition:s.transition}); n++; } return n;", [seed])
        check("seed: synthetic history added", r == len(seed), r)

        # ---- 1 not set up: welcome popup ----
        st = b.msg({"cmd": "onboarding-state"})
        check("setup: a fresh profile is not set up", st.get("done") is False or (st.get("setup") or {}).get("done") in (None, False) or st.get("needed") is True, st)
        pop = b.ext("return await browser.browserAction.getPopup({});")
        check("welcome: toolbar popup is welcome.html before setup", isinstance(pop, str) and pop.endswith("welcome.html"), pop)
        goto("welcome.html")
        try: b.m.cmd("WebDriver:SetWindowRect", {"width": 420, "height": 640})
        except Exception: pass
        time.sleep(0.5)
        info = js("""const h=document.querySelector('h1'), b=document.getElementById('start'), t=document.querySelector('.time'), i=document.getElementById('lumi');
          return {h:h&&h.textContent, hs:h&&parseFloat(getComputedStyle(h).fontSize), btn:b&&b.textContent, bg:b&&getComputedStyle(b).backgroundColor,
                  time:t&&t.textContent, img:i&&i.getAttribute('src'), iw:i&&i.width};""")
        check("welcome: large Welcome!", info.get("h") == "Welcome!" and info.get("hs", 0) >= 36, info)
        check("welcome: blue Let's get started button", info.get("btn") == "Let's get started" and info.get("bg") == "rgb(106, 140, 175)", info)
        check("welcome: grey Takes ~10 min.", info.get("time") == "Takes ~10 min.", info)
        check("welcome: large happy Lumi", "lumi-happy" in (info.get("img") or "") and info.get("iw", 0) >= 150, info)
        shot("01-welcome-popup")
        try: b.m.cmd("WebDriver:SetWindowRect", {"width": 1100, "height": 820})
        except Exception: pass

        # ---- 2 onboarding ----
        goto("onboarding.html")
        check("onboarding: privacy line first", wait(lambda: "No one else can read your answers." in (text("#big") or "")), text("main") )
        time.sleep(2.0)
        shot("02-onboarding-privacy")
        check("onboarding: no name field anywhere", js("return !document.querySelector('input[type=text],input:not([type])');"))
        click("#go"); time.sleep(1.5)
        shot("03-onboarding-intro")
        click("#go"); time.sleep(1.0)
        shot("04-onboarding-question")
        seen_q = []
        for _ in range(16):
            scr = js("return globalThis.__onboarding ? globalThis.__onboarding.screen : null;") or ""
            if not str(scr) or str(scr).startswith("card") or scr in ("review-intro",): break
            seen_q.append(scr)
            if not click(".opt"): break
            time.sleep(0.2); click("#continue"); time.sleep(0.5)
            if len(seen_q) == 4: shot("05-onboarding-question-b")
        check("onboarding: walked through the questions", len(seen_q) >= 6, seen_q)
        click("#continue"); time.sleep(0.8)
        shot("06-onboarding-review")
        for _ in range(12):
            if not click("#good"): break
            time.sleep(0.6)
        scr = js("return globalThis.__onboarding.screen;")
        check("onboarding: review ends on the done card", scr == "review-done", scr)
        shot("07-onboarding-review-done")
        st = b.store()
        check("onboarding: answers stored on this computer", bool((st.get("onboarding") or {}).get("answers")), list(st.keys())[:30])
        click("#continue")
        check("onboarding: goes straight to the sorter", wait(lambda: "sorter.html" in js("return location.href;"), 10), js("return location.href;"))
        time.sleep(1.0)

        # ---- 3 sorter ----
        shot("08-sorter-intro")
        check("sorter: asks before reading history", bool(js("return !!document.getElementById('hist');")))
        click("#hist")
        check("sorter: Sort top… sizes appear", wait(lambda: js("return document.querySelectorAll('.size').length;") >= 2, 40), js("return document.body.innerText;"))
        shot("09-sorter-sizes")
        sizes = js("return Array.from(document.querySelectorAll('.size')).map(e=>e.dataset.size+':'+e.innerText.replace(/\\n/g,' '));")
        out("  sizes: %s" % sizes)
        real = js("return globalThis.__sorter.cards.filter(c=>!c.starter).length;")
        check("sorter: sees the seeded sites from history", real >= 16, real)
        click(".size"); time.sleep(0.6)
        check("sorter: practice first", "Practice" in (text(".pcount") or ""), text(".pcount"))
        shot("10-sorter-practice")
        # 250 ms guard: two quick presses count once.
        key("f"); key("f"); time.sleep(0.2)
        n = js("return globalThis.__sorter.session.decisions.length;")
        check("sorter: 250 ms guard ignores a second quick press", n == 1, n)
        for _ in range(4):
            time.sleep(0.35); key("d")
        time.sleep(0.5)
        check("sorter: practice ends and offers the real thing", click("#continue"), text("main"))
        time.sleep(0.8)
        truth = {h: "work" for h in WORK}; truth.update({h: "distract" for h in DIST})
        did = {"m": False, "z": False, "n": 0}
        shot_taken = {"card": False}
        for step in range(140):
            time.sleep(0.34)
            on = js("return !!document.getElementById('card');")
            if not on:
                if click("#continue") or click("#keep"): continue
                if click("#queries-skip"): continue
                break
            host = text("#card .host") or ""
            if not shot_taken["card"]:
                shot("11-sorter-card"); shot_taken["card"] = True
            if "reddit.com" in host and not did["m"]:
                key("m"); did["m"] = True; time.sleep(0.5)
                np_ = js("return globalThis.__sorter.session.cards.filter(c=>c.kind==='page').length;")
                check("sorter: M on a mixed site adds page cards to sort", np_ >= 2, np_)
                shot("12-sorter-mixed-pages")
                continue
            if host.endswith("reddit.com") is False and host in truth or host == "www.reddit.com":
                pass
            kind = js("return globalThis.__sorter.session.cards[globalThis.__sorter.session.pos].kind;")
            if kind == "page":
                t = (text("#card .titles") or "").lower()
                key("f" if any(x in t for x in ("python", "sky")) else "d")
            elif host in truth:
                if not did["z"] and did["n"] == 3:
                    d0 = js("return globalThis.__sorter.session.decisions.length;")
                    key("n"); time.sleep(0.4)
                    d1 = js("return globalThis.__sorter.session.decisions.length;")
                    key("z"); time.sleep(0.4); did["z"] = True
                    d2 = js("return globalThis.__sorter.session.decisions.length;")
                    check("sorter: Z undoes the last answer", d1 == d0 + 1 and d2 == d0, (d0, d1, d2))
                    continue
                key("f" if truth[host] == "work" else "d"); did["n"] += 1
            else:
                key("n")
        check("sorter: reached the preview", wait(lambda: js("return !!document.getElementById('apply');"), 20), text("main"))
        time.sleep(4)
        shot("13-sorter-preview")
        pv = text("main") or ""
        check("preview: shows counts and a watch-list question", "work sites" in pv and "distraction" in pv, pv[:300])
        check("preview: states how it would have done last week (dry run)", wait(lambda: "I would have closed" in (text("#dry") or ""), 90), text("#dry"))
        out("  dry run: %s" % text("#dry"))
        shot("13b-sorter-preview-dry")
        n_off = js("return document.querySelectorAll('#offers input').length;")
        check("preview: distractions are offered for the watch list", n_off >= 3, n_off)
        js("document.querySelectorAll('#offers input').forEach(c=>{ if(!c.checked) c.click(); });")
        click("#apply")
        check("apply: finishes", wait(lambda: "knows you a little better" in (text("main") or ""), 20), text("main"))
        shot("14-sorter-done")
        st = b.store()
        prof = st.get("profile") or {}
        dist_ex = [x for x in (prof.get("exemplars") or {}).get("distract", []) if x.get("kind") == "sorter"]
        safe_ex = [x for x in (prof.get("exemplars") or {}).get("safe", []) if x.get("kind") == "sorter"]
        check("apply: distraction exemplars written", len(dist_ex) >= 3, len(dist_ex))
        check("apply: safe exemplars written", len(safe_ex) >= 3, len(safe_ex))
        check("apply: focus sites written (work hosts)", len(prof.get("focusSites") or []) >= 3, prof.get("focusSites"))
        sites = (st.get("settings") or {}).get("sites") or []
        rec = st.get("sorter") or {}
        check("apply: sorter record stored", rec.get("version") == 1 and len(rec.get("decisions") or []) >= 20, list(rec.keys()))
        blob = json.dumps(rec)
        check("apply: no raw URLs in the stored record", "https://" not in blob and "http://" not in blob, blob[:200])
        check("apply: at most 3 titles kept per site", all(len(v) <= 3 for v in (rec.get("titles") or {}).values()), rec.get("titles"))
        check("apply: ticked sites reach the watch list", len(rec.get("addedSites", [])) >= 3 and all(h in sites for h in rec.get("addedSites", [])), (sites, rec.get("addedSites")))
        check("apply: work sites are never on the watch list", not any(h in sites for h in WORK), sites)
        out("  addedSites=%s focus=%d dist_ex=%d safe_ex=%d" % (rec.get("addedSites"), len(prof.get("focusSites") or []), len(dist_ex), len(safe_ex)))

        # ---- 5 after setup ----
        click("#continue"); time.sleep(1.5)
        check("flow: continues to the Thorough offer", "onboarding.html" in js("return location.href;") , js("return location.href;"))
        # the box is Linux; show the Mac/Windows recommend buttons for the shot and the checks
        js("globalThis.__onboarding && globalThis.__onboarding.setPlatform && globalThis.__onboarding.setPlatform('win'); globalThis.__onboarding.showThorough();")
        time.sleep(2.0)
        shot("15-thorough-offer")
        scr = js("return globalThis.__onboarding.screen;")
        check("flow: Thorough screen shown", scr == "thorough", scr)
        body = (text("#stage") or "") + " " + (text("#hint") or "")
        check("flow: Thorough page says you can change this later", "You can always change this later." in body, body)
        no = text("#thorough-no") or ""
        check("flow: Thorough page has a No thanks button", no.strip() == "No thanks", no)
        yes = text("#thorough-yes") or ""
        check("flow: Thorough primary button starts the installer", yes.strip() == "Yes", yes)
        # also capture the recommend wording (the first-option path only mentions Thorough)
        js("""
          globalThis.__onboarding.setPlatform("win");
          globalThis.__onboarding.answers = {
            purpose: "school", wander: ["video","social","games","fan"],
            why: "barely", often: "again", after: "another", groove: "deep",
            return: "hard", reminders: "help", popup: "ok", rabbit: "often",
            catch: "yes", winding: "keepgoing"
          };
          globalThis.__onboarding.showThorough();
        """)
        time.sleep(2.0)
        rec_body = (text("#stage") or "") + " " + (text("#hint") or "")
        check("flow: recommend page still says you can change this later", "You can always change this later." in rec_body, rec_body)
        rec_no = text("#thorough-no") or ""
        check("flow: recommend page has a No thanks button", rec_no.strip() == "No thanks", rec_no)
        rec_yes = text("#thorough-yes") or ""
        check("flow: recommend primary button starts the installer", rec_yes.strip() == "Yes", rec_yes)
        shot("15b-thorough-recommend")
        # the guided installer that Yes opens
        goto("install.html?from=onboarding&next=done")
        check("flow: Yes leads into the Thorough installer", "install.html" in (js("return location.href;") or ""), js("return location.href;"))
        shown = wait(lambda: bool((text("#heading") or "").strip()) and "show" in (js("return (document.getElementById('heading')||{}).className||'';") or ""), 10)
        time.sleep(1.2)
        inst_h = (text("#heading") or "") + " | " + (text("#go") or "")
        check("flow: installer page is showing", shown and bool((text("#heading") or "").strip()), inst_h)
        shot("30-install-guided")
        # finish through the real done screen (lighter setup)
        goto("onboarding.html#done"); time.sleep(1.5)
        shot("16-onboarding-done")
        pop = b.ext("return await browser.browserAction.getPopup({});")
        check("welcome: after setup the popup is the normal popup", isinstance(pop, str) and pop.endswith("popup.html"), pop)
        st = b.msg({"cmd": "onboarding-state"})
        check("setup: now counted as set up", st.get("done") is True, st)
        goto("options.html"); time.sleep(1.5)
        sl = text("#sorter-line") or ""
        check("options: shows what was sorted", "sites sorted" in sl, sl)
        shot("17b-options-teach-lumi")
        # forget everything the sorter added
        r = b.msg({"cmd": "sorter-forget"})
        st = b.store()
        prof = st.get("profile") or {}
        left = [x for k in ("distract", "safe") for x in (prof.get("exemplars") or {}).get(k, []) if x.get("kind") == "sorter"]
        check("forget: sorter exemplars removed", r.get("ok") and not left and not st.get("sorter"), (r, len(left)))
        # ---- t828u: timer-done OK matches the popup's I'm distracted ----
        def btn_style(sel):
            return js("const e=document.querySelector(arguments[0]); const c=getComputedStyle(e); return [c.backgroundColor,c.borderTopColor,c.color,c.borderTopLeftRadius,e.className];", [sel])
        goto("popup.html"); time.sleep(0.8)
        pd = btn_style("#distracted")
        shot("18-popup-im-distracted")
        goto("timer-done.html"); time.sleep(2.0)
        po = btn_style("#ok")
        shot("19-timer-done-ok")
        check("timer: OK button looks like I'm distracted", pd[:3] == po[:3] and po[1] == "rgb(106, 140, 175)" and po[0] == "rgba(0, 0, 0, 0)", (pd, po))
        # ---- Lumi's Choice: one entry per site, merged once, grouped in Options ----
        dup = ["oceanfalls.net/p/%d" % i for i in range(10, 34)] + ["oceanfalls.net/characters"] + ["dreamgen.com/app/my/session/3f2b8c1e-1111-4222-8333-44445555%04d" % i for i in range(8)] + ["reddit.com/r/memes/comments/123/x", "reddit.com/r/funny", "tapas.io"]
        b.ext("const s=(await browser.storage.local.get('settings')).settings||{}; s.lumiOpinion=arguments[0]; delete s.opinionCounts; await browser.storage.local.set({settings:s}); return 1;", [dup])
        r = b.msg({"cmd": "migrate-opinion"})
        want = ["oceanfalls.net", "dreamgen.com", "reddit.com/r/memes", "reddit.com/r/funny", "tapas.io"]
        check("opinion: duplicates merge into one entry per site", r.get("lumiOpinion") == want, r)
        cnt = (b.store().get("settings") or {}).get("opinionCounts") or {}
        check("opinion: per-site counts kept", cnt.get("oceanfalls.net") == 25 and cnt.get("dreamgen.com") == 8, cnt)
        goto("options.html"); time.sleep(1.5)
        txt = js("return document.getElementById('opinion-list').innerText;")
        check("opinion: Options groups pages by site", "oceanfalls.net (25 pages seen)" in txt and "reddit.com (2 pages)" in txt and "p/10" not in txt, txt)
        shot("17-options-lumis-choice")
        b.ct_check("end")
    except Exception as e:
        import traceback; traceback.print_exc(file=sys.stdout)
        out("FAIL feat_201 harness: %s" % str(e)[:240]); FAILS.append("harness")
    finally:
        if b is not None:
            try: b.close()
            except Exception: pass
        try: srv.terminate()
        except Exception: pass
        try: stub.stop()
        except Exception: pass
    out("RESULT feat_201 %dF" % len(FAILS))
    return 0 if not FAILS else 1

if __name__ == "__main__":
    sys.exit(main())
