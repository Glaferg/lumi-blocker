#!/usr/bin/env python3
"""Headless end-to-end test of similar-site checks + the closedCount fix (box only).

A mock Ollama answers on 127.0.0.1; ~/.firefox-ctl/similar.json points the host at it
(restored afterwards). Run twice by the test: once with the signed-like build (optional
<all_urls> NOT granted, so no page-text pass), once with a test build where <all_urls> is
a granted permission so the page-text second pass runs.
"""
import json, os, shutil, subprocess, sys, tempfile, time, zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tests"))
sys.argv = sys.argv[:1]
import e2e_watch as E  # noqa: E402
from test_similar import MockOllama  # noqa: E402

E.HOSTS += ",ninegag.test,fics.test,lecture.test,mystery.test,nice.test,notes.test,board.test,lore.test,forum.test"
FAIL = E.FAIL


def build(dst, grant_all_urls):
    src = os.path.join(ROOT, "extension")
    with zipfile.ZipFile(dst, "w") as z:
        for dirpath, dirnames, filenames in os.walk(src):
            dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
            for n in sorted(filenames):
                if n.startswith(".") or n.endswith(".map"):
                    continue
                full = os.path.join(dirpath, n)
                rel = os.path.relpath(full, src).replace(os.sep, "/")
                if rel == "manifest.json":
                    m = json.load(open(full))
                    if grant_all_urls:
                        m["permissions"] = m["permissions"] + ["<all_urls>"]
                    z.writestr(rel, json.dumps(m))
                else:
                    z.write(full, rel)


def run(grant):
    tag = "[page-text %s] " % ("granted" if grant else "not granted")
    xpi = tempfile.mktemp(suffix=".xpi")
    build(xpi, grant)
    E.XPI = xpi

    def fics(user):
        if "Most frequent words" in user and "kudos" in user:
            return {"category": "fanfiction or web fiction", "confidence": 0.92}
        return {"category": "other or unsure", "confidence": 0.3}
    mock = MockOllama(verdicts={"ninegag.test": {"category": "memes or humor", "confidence": 0.95},
                                "lecture.test": {"category": "science or math learning", "confidence": 0.95},
                                "fics.test": fics,
                                "mystery.test": {"category": "other or unsure", "confidence": 0.4},
                                "nice.test": {"category": "memes or humor", "confidence": 0.6}})
    st_dir = os.path.expanduser("~/.firefox-ctl")
    if os.path.exists(os.path.join(st_dir, "watch-sites.txt")):
        os.remove(os.path.join(st_dir, "watch-sites.txt"))      # fresh default list
    sites_file = os.path.join(st_dir, "e2e-similar-sites.txt")
    with open(sites_file, "w") as f:
        f.write("board.test\nlore.test\nforum.test\n")
    cfgp = os.path.join(st_dir, "similar.json")
    for n in ("similar-cache.json", "similar-history.json"):
        if os.path.exists(os.path.join(st_dir, n)):
            os.remove(os.path.join(st_dir, n))
    with open(cfgp, "w") as f:
        json.dump({"ollama_url": mock.url, "timeout": 5, "level": "thorough", "model": "gemma3:4b"}, f)
    site = tempfile.mkdtemp()
    pages = {"page.html": "<title>Plain Page</title>hi",
             "notes.html": "<title>Lecture notes homework circuits voltage physics</title>"
                           "<main><p>Lecture notes homework circuits voltage physics.</p></main>",
             "fic.html": "<title>Chapter 3</title><main><p>The dragon and the knight. Kudos kudos kudos. "
                         "Bookmarks. Comments. Kudos dragon knight chapter fandom.</p></main>"}
    for n, b in pages.items():
        open(os.path.join(site, n), "w").write("<!doctype html>" + b)
    srv = subprocess.Popen([sys.executable, "-m", "http.server", str(E.PORT), "--bind", "127.0.0.1",
                            "--directory", site], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    prof = E.make_profile()
    ff = E.start_ff(prof)
    try:
        for h in ("board.test", "lore.test", "forum.test", "lecture.test", "mystery.test", "nice.test",
                  "example.org"):
            E.ctl("open", E.u(h), "--background")
        E.ctl("open", "http://127.0.0.1:%d/page.html" % E.PORT, "--background")
        E.wait_for(lambda: sum(1 for t in E.tabs() if ":%d/" % E.PORT in t["url"]) == 8)
        time.sleep(1.5)
        E.ctl("level", "thorough")
        r = E.ctl("watch", "--minutes", "30", "--sites-file", sites_file)["result"]
        E.check(tag + "start: 3 exact tabs closed -> closedCount 3 immediately", r["closedCount"] == 3, r)
        E.check(tag + "similar on by default", r["similar"] is True, r)
        E.check(tag + "pageTextPermission reported", r["pageTextPermission"] is grant, r)
        E.check(tag + "model warmed at start", E.wait_for(lambda: "gemma3:4b" in mock.loaded, 5), mock.calls)
        # Since 1.9.1.7, tabs open before a session are not swept (they are checked when
        # brought to the front), so the pages this test expects Gemma to judge open after start.
        E.ctl("open", E.u("notes.test", "notes.html"), "--background")
        E.ctl("open", E.u("fics.test", "fic.html"), "--background")
        E.ctl("open", E.u("ninegag.test"), "--background")
        E.check(tag + "similar site closed", E.wait_for(
            lambda: not any("ninegag.test" in t["url"] for t in E.content_tabs()), 15),
            [t["url"] for t in E.content_tabs()])
        stay = ("lecture.test", "mystery.test", "nice.test", "example.org", "notes.test", "127.0.0.1")
        def still_open():
            if any("cover=1" in (t.get("url") or "") for t in E.tabs()):
                return False
            urls = [t["url"] for t in E.content_tabs()]
            return all(any(h in x for x in urls) for h in stay)
        E.check(tag + "focus and unsure pages stayed open", E.wait_for(still_open, 25),
                [t["url"] for t in E.tabs()])
        def fic_settled():
            urls = [t["url"] for t in E.tabs()]
            if grant:
                return not any("fics.test" in u or "cover=1" in u for u in urls)
            return any("fics.test" in u for u in urls)
        E.check(tag + ("uncertain site closed after page-text pass" if grant else
                       "uncertain site left open without page-text permission"),
                E.wait_for(fic_settled, 25), [t["url"] for t in E.tabs()])
        chats = [b["messages"][-1]["content"] for p, b in mock.calls if p == "/api/chat"]
        E.check(tag + "localhost never sent to the model", not any("127.0.0.1" in c.split("NEW site:")[-1]
                                                                   for c in chats), chats)
        # 1.6.0 classify_strict sends every page that is not on the allowlist.
        # notes.test is not allowlisted, so Gemma is asked, and a study verdict leaves it open.
        E.check(tag + "study page was sent to Gemma and left open (1.6.0 asks; it is not allowlisted)",
                any("notes.test" in c for c in chats), chats)
        E.check(tag + "thin page was sent to Gemma", any("ninegag.test" in c for c in chats), chats)
        E.check(tag + "page text only sent when granted",
                any("Most frequent words" in c for c in chats) == grant, chats)
        s = E.ctl("watch", "--status")["result"]
        want = 3 + 1 + (1 if grant else 0)
        E.check(tag + "status closedCount == %d, similarClosedCount == %d" % (want, want - 3),
                s["closedCount"] == want and s["similarClosedCount"] == want - 3, s)
        E.check(tag + "recent lists similar hits", any(x["reason"] == "similar" and x["host"] == "ninegag.test"
                                                       for x in s["recent"]), s["recent"])
        chats_before = len(chats)
        c = E.ctl("classify", E.u("ninegag.test"), "--title", "Plain Page")["result"]
        chats_after = len([b["messages"][-1]["content"] for p, b in mock.calls if p == "/api/chat"])
        E.check(tag + "classify dry run closes without another model call",
                c["decision"] == "close" and c["source"] in ("cache", "lumi-opinion") and chats_after == chats_before, c)
        tid = [t for t in E.tabs() if "lecture.test" in t["url"]][0]["id"]
        c = E.ctl("classify", str(tid))["result"]
        E.check(tag + "classify tab dry run leaves it", c["decision"] == "leave" and
                any(t["id"] == tid for t in E.tabs()), c)
        r = E.ctl("watch", "--minutes", "10", "--no-similar")["result"]
        E.check(tag + "--no-similar can't switch it off mid-window", r["similar"] is True, r)
        hist = json.load(open(os.path.join(st_dir, "similar-history.json")))
        E.check(tag + "history recorded catches", "ninegag.test" in hist["caught"] and "board.test" in hist["caught"],
                hist)
        cache = open(os.path.join(st_dir, "similar-cache.json")).read()
        E.check(tag + "page text not stored", "dragon" not in cache and "dragon" not in json.dumps(hist), cache)
        # end of window -> unload
        E.stop_ff(ff)
        E.check(tag + "model unloaded when Firefox quits", E.wait_for(lambda: not mock.loaded, 8), mock.loaded)
        ff = None
    finally:
        if ff:
            E.stop_ff(ff)
        srv.terminate()
        mock.close()
        os.remove(cfgp)
        if os.path.exists(sites_file):
            os.remove(sites_file)


def expiry_unload():
    xpi = tempfile.mktemp(suffix=".xpi")
    build(xpi, False)
    E.XPI = xpi
    mock = MockOllama()
    cfgp = os.path.expanduser("~/.firefox-ctl/similar.json")
    json.dump({"ollama_url": mock.url, "level": "thorough", "model": "gemma3:4b",
               "idle_unload": 2}, open(cfgp, "w"))
    ff = E.start_ff(E.make_profile())
    try:
        E.ctl("level", "thorough")
        E.ctl("watch", "--minutes", "1")
        E.check("[expiry] warmed", E.wait_for(lambda: mock.loaded, 5))
        time.sleep(63)
        E.ctl("watch", "--status")
        E.check("[expiry] unloaded after the idle hold", E.wait_for(lambda: not mock.loaded, 8), mock.calls[-2:])
    finally:
        E.stop_ff(ff)
        mock.close()
        os.remove(cfgp)


if __name__ == "__main__":
    run(False)
    run(True)
    expiry_unload()
    print("\n%d failure(s)" % len(FAIL))
    sys.exit(1 if FAIL else 0)
