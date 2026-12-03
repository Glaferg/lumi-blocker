#!/usr/bin/env python3
"""Live Thorough check: headless Firefox, real Ollama gemma3:4b.

Proves the native bridge, that a Thorough watch loads the model,
the page-text second pass, the cache across watches, allowlist and exceptions,
and that a close from the model is at confidence >= 0.8.
"""
import json
import os
import sys
import tempfile
import threading
import time
import urllib.request
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tests"))
sys.argv = sys.argv[:1]
import e2e_watch as E  # noqa: E402

OLLAMA = "http://127.0.0.1:11434"
E.PORT = 8777
E.HOSTS = "calm.edu,gag.test,memes.test,study.test,music.video.test,example.org,video.test"
E.FAIL = []


class Proxy:
    def __init__(self):
        outer = self
        self.events = []
        self.lock = threading.Lock()

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _forward(self):
                n = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(n) if n else None
                rec = {"path": self.path, "method": self.command}
                if body:
                    try:
                        parsed = json.loads(body)
                    except ValueError:
                        parsed = {}
                    rec["keep_alive"] = parsed.get("keep_alive")
                    msgs = parsed.get("messages") or []
                    if msgs:
                        rec["user"] = (msgs[-1].get("content") or "")[:4000]
                req = urllib.request.Request(OLLAMA + self.path, data=body, method=self.command,
                                              headers={"Content-Type": self.headers.get("Content-Type") or "application/json"})
                try:
                    with urllib.request.urlopen(req, timeout=120) as r:
                        data = r.read()
                        code = r.status
                except Exception as e:  # noqa: BLE001
                    data = json.dumps({"error": str(e)}).encode()
                    code = 502
                if self.path == "/api/chat":
                    try:
                        rec["reply"] = json.loads(data).get("message", {}).get("content", "")[:500]
                    except ValueError:
                        rec["reply"] = ""
                with outer.lock:
                    outer.events.append(rec)
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                try:
                    self.wfile.write(data)
                except BrokenPipeError:
                    pass

            def do_GET(self):
                self._forward()

            def do_POST(self):
                self._forward()

        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = "http://127.0.0.1:%d" % self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def chats(self):
        with self.lock:
            return [e for e in self.events if e["path"] == "/api/chat"]

    def warms(self):
        with self.lock:
            return [e for e in self.events if e["path"] == "/api/generate"]


def model_loaded():
    try:
        with urllib.request.urlopen(OLLAMA + "/api/ps", timeout=5) as r:
            names = [m.get("name", "") for m in json.loads(r.read()).get("models", [])]
    except Exception:  # noqa: BLE001
        return False
    return any(n.split(":")[0] == "gemma3" or n.startswith("gemma3:4b") for n in names)


def unload():
    body = json.dumps({"model": "gemma3:4b", "prompt": "", "keep_alive": 0}).encode()
    req = urllib.request.Request(OLLAMA + "/api/generate", data=body, headers={"Content-Type": "application/json"})
    try:
        urllib.request.urlopen(req, timeout=30).read()
    except Exception:  # noqa: BLE001
        pass


def build_xpi(dst):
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
                    if "<all_urls>" not in m["permissions"]:
                        m["permissions"] = m["permissions"] + ["<all_urls>"]
                    z.writestr(rel, json.dumps(m))
                else:
                    z.write(full, rel)


def main():
    unload()
    E.check("model is not loaded before a watch", E.wait_for(lambda: not model_loaded(), 20), model_loaded())
    proxy = Proxy()
    st = os.path.expanduser("~/.firefox-ctl")
    os.makedirs(st, mode=0o700, exist_ok=True)
    for name in ("similar-cache.json", "similar-history.json", "watch-sites.txt"):
        p = os.path.join(st, name)
        if os.path.exists(p):
            os.remove(p)
    cfgp = os.path.join(st, "similar.json")
    with open(cfgp, "w") as f:
        json.dump({"ollama_url": proxy.url, "level": "thorough", "model": "gemma3:4b", "timeout": 90,
                   "threshold": 0.8, "clear_no": 0.7}, f)

    xpi = tempfile.mktemp(suffix=".xpi")
    build_xpi(xpi)
    E.XPI = xpi
    site = tempfile.mkdtemp(prefix="strict-live-")
    pages = {
        "plain.html": "<title>Plain Page</title><main><p>Hello.</p></main>",
        "meme.html": "<title>9GAG funny memes image macros jokes humor gifs</title><main><p>memes jokes humor</p></main>",
        "bare.html": "<title> </title><main><p>The dragon and the knight. Kudos kudos kudos. Bookmarks. Fandom. Funny memes jokes humor gifs.</p></main>",
        "study.html": "<title>The Physics Classroom circuits electricity voltage homework</title><main><p>voltage current lesson</p></main>",
    }
    for n, b in pages.items():
        open(os.path.join(site, n), "w").write("<!doctype html>" + b)
    import subprocess
    srv = subprocess.Popen([sys.executable, "-m", "http.server", str(E.PORT), "--bind", "127.0.0.1",
                            "--directory", site], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    sites_file = os.path.join(site, "sites.txt")
    open(sites_file, "w").write("video.test\n!music.video.test\n")
    ff = None
    try:
        prof = E.make_profile()
        ff = E.start_ff(prof)
        E.ctl("level", "balanced")
        embed_ok = E.wait_for(lambda: E.ctl("watch", "--status")["result"].get("embed") == "embedding", 90)
        embed_status = E.ctl("watch", "--status")["result"]
        E.check("bundled embedding loads inside the extension", embed_ok,
                {"embed": embed_status.get("embed"), "embedError": embed_status.get("embedError")})
        E.ctl("level", "thorough")
        E.check("thorough does not keep the model loaded before a watch",
                E.wait_for(lambda: not model_loaded(), 15) or not model_loaded(), model_loaded())
        for host, page in (("calm.edu", "plain.html"), ("gag.test", "meme.html"), ("memes.test", "bare.html"),
                           ("study.test", "study.html"), ("music.video.test", "plain.html"), ("example.org", "plain.html")):
            E.ctl("open", E.u(host, page), "--background")
        E.wait_for(lambda: sum(1 for t in E.tabs() if ":%d/" % E.PORT in t["url"]) >= 6, 20)
        time.sleep(1)
        titles = {t["url"]: t.get("title") for t in E.tabs()}
        r = E.ctl("watch", "--minutes", "10", "--sites-file", sites_file)["result"]
        E.check("watch started with the exception saved",
                r.get("active") and "music.video.test" in (r.get("exceptions") or []), r)
        E.check("model loads when the watch starts", E.wait_for(model_loaded, 40), proxy.warms()[-2:])
        # /api/ps can show the model while the proxied /api/generate is still in flight.
        def warm_ready():
            return any(isinstance(w.get("keep_alive"), int) and w["keep_alive"] > 60 for w in proxy.warms())
        E.wait_for(warm_ready, 45)
        warm = [w for w in proxy.warms() if isinstance(w.get("keep_alive"), int) and w["keep_alive"] > 60]
        E.check("warm keep_alive is the time left in the watch", bool(warm) and warm[-1]["keep_alive"] > 60, warm[-1] if warm else proxy.warms())
        closed = E.wait_for(lambda: not any("gag.test" in t["url"] for t in E.content_tabs()), 90)
        E.check("gag.test closed", closed, [t["url"] for t in E.tabs()])

        def settled():
            hosts = set()
            path = os.path.join(st, "similar-cache.json")
            if os.path.exists(path):
                try:
                    hosts = set((json.load(open(path)).get("entries") or {}))
                except ValueError:
                    hosts = set()
            chats_now = proxy.chats()
            second = any("memes.test" in (c.get("user") or "") and "Most frequent words" in (c.get("user") or "")
                         for c in chats_now)
            return second and not any("study.test" in (c.get("user") or "") for c in chats_now)

        E.check("word-frequency second pass and study verdict finished", E.wait_for(settled, 120),
                {"chats": len(proxy.chats()), "titles": {k: v for k, v in titles.items() if "memes.test" in k}})
        urls = [t["url"] for t in E.content_tabs()]
        E.check("calm.edu allowlist stayed open", any("calm.edu" in u for u in urls), urls)
        E.check("exception music.video.test stayed open", any("music.video.test" in u for u in urls), urls)
        E.check("study page stayed open", any("study.test" in u for u in urls), urls)
        chats = proxy.chats()
        blob = "\n".join(c.get("user") or "" for c in chats)
        E.check("allowlisted calm.edu was not sent to the model", "calm.edu" not in blob, blob[-500:])
        E.check("exception was not sent to the model", "music.video.test" not in blob, blob[-500:])
        E.check("study page was not sent to the model", "study.test" not in blob, blob[-500:])
        meme_chats = [c for c in chats if "memes.test" in (c.get("user") or "")]
        second = [c for c in meme_chats if "Most frequent words" in (c.get("user") or "")]
        E.check("blank-title site got a word-frequency second pass", bool(second) and "kudos" in second[-1]["user"],
                {"titles": {k: v for k, v in titles.items() if "memes.test" in k},
                 "passes": len(meme_chats),
                 "titleLine": (meme_chats[-1].get("user") or "").split("Most frequent words")[0][-180:] if meme_chats else ""})
        cache_path = os.path.join(st, "similar-cache.json")
        cache_raw = open(cache_path).read() if os.path.exists(cache_path) else ""
        E.check("page text is not stored in the cache", "dragon" not in cache_raw and "kudos" not in cache_raw, cache_raw[:400])
        cache = json.loads(cache_raw) if cache_raw else {}
        for host, entry in (cache.get("entries") or {}).items():
            if entry.get("decision") == "close" and entry.get("source", "model"):
                conf = entry.get("confidence")
                label = host.replace("\n", " | ")
                E.check("cached close for %s is at least 0.8" % label, conf is not None and conf >= 0.8, entry)
        blank_key = next((k for k in (cache.get("entries") or {}) if k.startswith("memes.test/")), "")
        blank_title = blank_key.split("\n", 1)[1] if "\n" in blank_key else ""
        c = E.ctl("classify", E.u("memes.test", "bare.html"), "--title", blank_title)["result"]
        E.check("blank title reuses the cached model verdict", c.get("source") == "cache", c)
        E.stop_ff(ff)
        ff = None
        E.check("model unloads when Firefox quits", E.wait_for(lambda: not model_loaded(), 20), model_loaded())
        ff = E.start_ff(prof)
        c = E.ctl("classify", E.u("gag.test", "meme.html"), "--title", "9GAG funny memes image macros jokes humor gifs")["result"]
        E.check("a new Firefox still closes the meme page", c.get("decision") == "close", c)
        E.stop_ff(ff)
        ff = None
    finally:
        if ff:
            E.stop_ff(ff)
        srv.terminate()
        proxy.srv.shutdown()
        unload()
    print("\n%d failure(s)" % len(E.FAIL))
    return 1 if E.FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
