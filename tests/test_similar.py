"""Tests for the similar-site classifier, host events and Cold Turkey import (mock Ollama)."""
import http.server
import importlib.machinery
import importlib.util
import json
import os
import select
import socket
import sqlite3
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "host"))
import similar as S  # noqa: E402
import firefox_ctl_host as host  # noqa: E402


def load_script(name, path):
    ld = importlib.machinery.SourceFileLoader(name, path)
    m = importlib.util.module_from_spec(importlib.util.spec_from_loader(name, ld))
    ld.exec_module(m)
    return m


cli = load_script("fctl_cli2", os.path.join(ROOT, "bin", "firefox-ctl"))
ct = load_script("ct_import", os.path.join(ROOT, "tools", "import-coldturkey.py"))
PATS = ["reddit.com", "archiveofourown.org", "knowyourmeme.com", "perchance.org"]


class MockOllama:
    """Minimal Ollama HTTP API: /api/tags, /api/chat, /api/generate, /api/ps."""

    def __init__(self, verdicts=None, models=("gemma3:4b",), delay=0.0, garbage=False, trickle=0.0, stall=0.0,
                 load_stall=0.0):
        self.verdicts = verdicts or {}
        self.models = list(models)
        self.calls = []
        self.loaded = set()
        self.delay = delay
        self.garbage = garbage
        self.trickle = trickle
        self.stall = stall
        self.load_stall = load_stall
        self.chat_lock = threading.Lock()
        self._stalled_once = False
        self._load_stalled_once = False
        self.holding = False
        self.aborted_at = None
        self.aborted = threading.Event()
        self.load_holding = False
        self.load_aborted = None
        self.load_done = threading.Event()
        self.stop = threading.Event()
        self.served = []
        mock = self

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, obj):
                b = json.dumps(obj).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(b)))
                self.end_headers()
                try:
                    self.wfile.write(b)
                except OSError:
                    pass

            def do_GET(self):
                if self.path == "/api/tags":
                    self._send({"models": [{"name": m} for m in mock.models]})
                elif self.path == "/api/ps":
                    self._send({"models": [{"name": m} for m in sorted(mock.loaded)]})
                else:
                    self.send_error(404)

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                mock.calls.append((self.path, body))
                if self.path == "/api/generate":
                    if body.get("keep_alive") == 0:
                        mock.loaded.discard(body["model"])
                        self._send({"done": True})
                        return
                    if mock.load_stall and not mock._load_stalled_once:
                        mock._load_stalled_once = True
                        mock.load_holding = True
                        end = time.time() + float(mock.load_stall)
                        try:
                            while time.time() < end and not mock.stop.is_set():
                                if self._client_gone():
                                    mock.load_aborted = time.time()
                                    return
                        finally:
                            mock.load_holding = False
                            mock.load_done.set()
                        if mock.stop.is_set() or mock.load_aborted:
                            return
                    mock.loaded.add(body["model"])
                    self._send({"done": True})
                    return
                if self.path == "/api/chat":
                    if mock.stall:
                        mock.chat_lock.acquire()
                    try:
                        self._chat(body, mock)
                    finally:
                        if mock.stall:
                            mock.chat_lock.release()
                    return
                self.send_error(404)

            def _client_gone(self):
                try:
                    ready, _, _ = select.select([self.connection], [], [], 0.05)
                except (OSError, ValueError):
                    return True
                if not ready:
                    return False
                try:
                    peeked = self.connection.recv(1, socket.MSG_PEEK | socket.MSG_DONTWAIT)
                except BlockingIOError:
                    return False
                except OSError:
                    return True
                return peeked == b""

            def _chat(self, body, mock):
                while mock.load_holding and not mock.stop.is_set():
                    if self._client_gone():
                        return
                if body.get("keep_alive"):
                    mock.loaded.add(body["model"])
                user = body["messages"][-1]["content"]
                if mock.garbage:
                    content = "I think maybe yes?"
                else:
                    content = json.dumps({"category": "other or unsure", "confidence": 0.2})
                    for key, v in mock.verdicts.items():
                        if "NEW site: " + key in user:
                            if callable(v):
                                v = v(user)
                            content = json.dumps(v)
                            break
                payload = json.dumps({"message": {"content": content}}).encode()
                if mock.stall and not mock._stalled_once:
                    mock._stalled_once = True
                    mock.holding = True
                    end = time.time() + float(mock.stall)
                    try:
                        while time.time() < end and not mock.stop.is_set():
                            if self._client_gone():
                                mock.aborted_at = time.time()
                                mock.aborted.set()
                                return
                    finally:
                        mock.holding = False
                started = time.time()
                if mock.trickle:
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(payload)))
                    self.end_headers()
                    step = max(1, len(payload) // 20)
                    chunks = list(range(0, len(payload), step))
                    pause = float(mock.trickle) / max(1, len(chunks))
                    for i in chunks:
                        time.sleep(pause)
                        try:
                            self.wfile.write(payload[i:i + step])
                            self.wfile.flush()
                        except OSError:
                            return
                    mock.served.append((user, started, time.time()))
                    return
                time.sleep(mock.delay)
                self._send({"message": {"content": content}})
                mock.served.append((user, started, time.time()))

        self.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = "http://127.0.0.1:%d" % self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def chats(self):
        return [b for p, b in self.calls if p == "/api/chat"]

    def close(self):
        self.stop.set()
        self.srv.shutdown()
        self.srv.server_close()


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["FIREFOX_CTL_DIR"] = os.path.join(self.tmp.name, "st")
        for key in list(os.environ):
            if key.startswith("LUMI_"):
                del os.environ[key]
        self.mock = None

    def tearDown(self):
        if self.mock:
            self.mock.close()
        self.tmp.cleanup()

    def clf(self, **kw):
        if self.mock:
            self.mock.close()
        self.mock = MockOllama(**kw)
        cfg = S.load_config()
        cfg["ollama_url"] = self.mock.url
        cfg["timeout"] = 3
        return S.Classifier(cfg)


class ParseTest(unittest.TestCase):
    def test_focus_host_raises_safe_without_changing_the_allowlist(self):
        learned = S.scoring.empty_profile()
        learned["focusSites"] = ["notes.example"]
        plain = S.scoring.judge("https://notes.example/a", "hello", ["reddit.com"], level="light")
        marked = S.scoring.judge("https://notes.example/a", "hello", ["reddit.com"], learned=learned, level="light")
        self.assertGreaterEqual(marked["safe"], 0.5)
        self.assertGreaterEqual(marked["safe"], plain["safe"])
        listed = S.scoring.judge("https://notes.example/a", "hello", ["notes.example"], learned=learned, level="light")
        self.assertEqual(listed["source"], "exact")

    def test_category_drives_similar(self):
        self.assertEqual(S.parse_verdict('{"category":"memes or humor","confidence":0.9}'),
                         {"similar": True, "confidence": 0.9, "category": "memes or humor"})
        self.assertFalse(S.parse_verdict('{"category":"science or math learning","confidence":1}')["similar"])
        self.assertIn("AI character chat or generator", S.DISTRACT_CATEGORIES)
        self.assertIn("sexually explicit or adult content", S.DISTRACT_CATEGORIES)
        self.assertIn("sexually explicit or adult content", S.CONFIRM_CATEGORIES)
        self.assertNotIn("game database or wiki", S.CATEGORIES)
        self.assertNotIn("general or work AI assistants", S.CATEGORIES)
        for name in S.CATEGORIES:
            self.assertLessEqual(len(name), 40, name)
        self.assertIn("None of those is an", S.SYSTEM)
        self.assertNotIn("ProtonDB", S.SYSTEM)
        self.assertNotIn("Bored Panda", S.SYSTEM)
        self.assertNotIn("Popular Mechanics", S.SYSTEM)
        self.assertNotIn("Steven Universe", S.SYSTEM)
        self.assertIn("mechanics magazines and their archives", S.SYSTEM)
        self.assertIn("shortened, truncated, or misspelled", S.SYSTEM)
        self.assertIn("the art of war", S.SYSTEM)
        chat = S.parse_verdict('{"category":"AI character chat or generator","confidence":0.9}')
        self.assertTrue(chat["similar"])
        study = S.parse_verdict('{"category":"science or math learning","confidence":0.92}')
        self.assertFalse(study["similar"])
        adult = S.parse_verdict('{"category":"sexually explicit or adult content","confidence":0.9}')
        self.assertTrue(adult["similar"])
        health = S.parse_verdict('{"category":"health or government","confidence":0.94}')
        self.assertFalse(health["similar"])

    def test_robust(self):
        self.assertEqual(S.parse_verdict('junk {"similar":"yes","confidence":"85%"} tail')["confidence"], 0.85)
        self.assertEqual(S.parse_verdict('{"similar":true,"confidence":95}')["confidence"], 0.95)
        self.assertEqual(S.parse_verdict('{"similar":true,"confidence":7}')["confidence"], 0.07)
        self.assertEqual(S.parse_verdict('{"similar":false,"confidence":-3}')["confidence"], 0.0)
        for bad in ("", "nope", "{}", '{"similar":true}', '{"category":"made up","confidence":0.9}',
                    '{"similar":"maybe","confidence":0.9}', '{"similar":true,"confidence":"x"}',
                    '{"similar":true,"confidence":true}', None, 5, "[1,2]"):
            self.assertIsNone(S.parse_verdict(bad), bad)

    def test_decide(self):
        cfg = S.DEFAULTS
        self.assertEqual(S.decide({"similar": True, "confidence": 0.8}, cfg), "close")
        self.assertEqual(S.decide({"similar": True, "confidence": 0.79}, cfg), "uncertain")
        self.assertEqual(S.decide({"similar": False, "confidence": 0.7}, cfg), "leave")
        self.assertEqual(S.decide({"similar": False, "confidence": 0.3}, cfg), "uncertain")
        self.assertEqual(S.decide({"similar": False, "confidence": 0.95, "category": "other or unsure"}, cfg), "uncertain")
        self.assertEqual(S.decide(None, cfg), "leave")

    def test_one_word_does_not_close_and_two_words_can(self):
        one = S.scoring.empty_profile()
        one["distract"]["terms"]["zither"] = 8
        one["distract"]["termHits"] = {"zither": 2}
        one["distract"]["weight"] = 8
        hit = S.scoring.judge("https://unseen.example/a", "zither recital", ["reddit.com"],
                              learned=one, level="light")
        self.assertNotEqual(hit["decision"], "close", hit)
        pair = S.scoring.empty_profile()
        pair["distract"]["terms"]["zither"] = 8
        pair["distract"]["terms"]["quilting"] = 8
        pair["distract"]["termHits"] = {"zither": 2, "quilting": 2}
        pair["distract"]["weight"] = 16
        both = S.scoring.judge("https://unseen.example/a", "zither quilting recital", ["reddit.com"],
                               learned=pair, level="light")
        self.assertGreaterEqual(both["distract"], 0.17, both)
        self.assertEqual(both["decision"], "close", both)
        held = S.scoring.empty_profile()
        held["distract"]["terms"]["zither"] = 8
        held["distract"]["termHits"] = {"zither": 2}
        held["distract"]["weight"] = 8
        held["safe"]["terms"]["lecture"] = 8
        held["safe"]["terms"]["homework"] = 8
        held["safe"]["termHits"] = {"lecture": 2, "homework": 2}
        held["safe"]["weight"] = 16
        mixed = S.scoring.judge("https://unseen.example/a", "lecture homework zither", ["reddit.com"],
                                learned=held, level="light")
        self.assertNotEqual(mixed["decision"], "close", mixed)
        dash = S.scoring.fold(S.scoring.empty_profile(), text="Dashboard", weight=1, host="tumblr.com")
        self.assertNotIn("dashboard", dash["distract"]["terms"])
        plain = S.scoring.judge("https://25live.example/", "Dashboard - 25Live", ["reddit.com"],
                                learned=dash, level="light")
        self.assertNotEqual(plain["decision"], "close", plain)


class AllowlistTest(unittest.TestCase):
    def test_never_classified(self):
        for u in ("https://www.pepperdine.edu/", "https://courses.pepperdine.edu/x", "https://canvas.instructure.com/",
                  "https://docs.google.com/document/d/1", "https://drive.google.com/", "https://arxiv.org/abs/1",
                  "https://www.wolframalpha.com/", "https://www.overleaf.com/",
                  "https://github.com/x", "https://stackoverflow.com/q/1", "https://www.khanacademy.org/",
                  "https://search.worldcat.org/", "https://www.desmos.com/calculator", "https://mail.google.com/",
                  "http://localhost:8000/", "http://127.0.0.1:3080/", "http://127.0.0.1:5001/", "http://[::1]:80/",
                  "moz-extension://abc/blocked.html", "about:addons", "file:///Users/g/x.pdf",
                  "https://getcoldturkey.com/", "https://www.nasa.gov/", "https://canvas.someschool.org/"):
            self.assertTrue(S.allow_reason(u), u)
        for u in ("https://accounts.youtube.com/ServiceLogin", "https://accounts.google.com/",
                  "https://accounts.firefox.com/", "https://login.pepperdine.edu/cas",
                  "https://duo.pepperdine.edu/", "https://api-1.duosecurity.com/frame",
                  "https://id.apple.com/", "https://appleid.apple.com/"):
            self.assertTrue(S.allow_reason(u), u)
        for u in ("https://9gag.com/", "https://character.ai/", "https://www.fimfiction.net/",
                  "https://music.youtube.com/", "https://x.com/home", "https://aidungeon.com/"):
            self.assertIsNone(S.allow_reason(u), u)
        for u in ("https://grok.com/", "https://claude.ai/chat", "https://chatgpt.com/",
                  "https://chat.openai.com/", "https://gemini.google.com/app",
                  "https://www.perplexity.ai/", "https://copilot.microsoft.com/",
                  "https://x.com/i/grok", "https://www.x.com/i/grok/"):
            self.assertEqual(S.allow_reason(u), "ai chat", u)
        self.assertIsNone(S.allow_reason("https://en.wikipedia.org/wiki/Spin"))
        self.assertEqual(S.allow_reason("https://en.wikipedia.org/wiki/Main_Page"), "wiki home")
        self.assertEqual(S.allow_reason("https://en.wikipedia.org/"), "wiki home")
        self.assertEqual(S.allow_reason("https://en.wikipedia.org/wiki/Special:Random"), "wiki home")
        self.assertIsNone(S.allow_reason("https://en.wikipedia.org/wiki/Special:Search?search=spin"))
        self.assertEqual(S.allow_reason("https://www.google.com/"), "search home")
        self.assertIsNone(S.allow_reason("https://www.google.com/search?q=spin"))
        self.assertEqual(S.allow_reason("https://kagi.com/"), "search home")
        self.assertIsNone(S.allow_reason("https://duckduckgo.com/?q=tv+show&ia=images&iax=images"))
        self.assertIsNone(S.allow_reason("https://lite.duckduckgo.com/lite/?q=spin"))
        self.assertEqual(S.allow_reason("https://html.duckduckgo.com/html/"), "search home")
        self.assertIsNone(S.allow_reason("https://borderline.test/s"))
        self.assertIsNone(S.allow_reason("https://www.fanfiction.net/s/1"))
        self.assertIsNone(S.allow_reason("https://oddfics.net/s/1"))
        self.assertFalse(S.scoring.looks_like_search_home("https://fanfiction.net/s/1"))
        self.assertTrue(S.scoring.looks_like_search_results("https://www.baidu.com/s?wd=calculus"))
        self.assertTrue(S.scoring.looks_like_search_home("https://www.ecosia.org/search"))

        self.assertIsNone(S.allow_reason("https://www.startpage.com/sp/search?query=spin"))
        self.assertEqual(S.allow_reason("https://scholar.google.com/scholar?q=spin"), "allowlist")
        self.assertEqual(S.allow_reason("https://notebooklm.google.com/notebook/1"), "allowlist")
        self.assertEqual(S.allow_reason("https://notebook.google.com/"), "allowlist")
        self.assertNotEqual(
            S.scoring.page_scope_key("https://cooking.stackexchange.com/questions/1"),
            S.scoring.page_scope_key("https://gaming.stackexchange.com/questions/1"))
        self.assertNotEqual(
            S.scoring.page_scope_key("https://sites.google.com/view/x"),
            S.scoring.page_scope_key("https://www.google.com/view/x"))
        self.assertTrue(S.scoring.listed_url("https://en.wikipedia.org/wiki/Spin", ["wikipedia.org/wiki/spin"]))
        self.assertEqual(S.allow_reason("https://math.stackexchange.com/questions/1"), "allowlist")
        self.assertIsNone(S.allow_reason("https://cooking.stackexchange.com/questions/1"))
        self.assertEqual(S.allow_reason("https://upload.wikimedia.org/wikipedia/commons/a.png"), "allowlist")
        self.assertIsNone(S.allow_reason("https://archive.org/details/old-tv"))
        self.assertTrue(S.scoring.title_is_brand("https://grok.com/", "Grok"))
        self.assertTrue(S.scoring.title_is_brand("https://chatgpt.com/", "Chat GPT"))
        self.assertFalse(S.scoring.title_is_brand("https://grok.com/", "Grok - the AI"))
        self.assertTrue(S.scoring.fandom_brand("Modding API reference | Fandom"))
        self.assertFalse(S.scoring.fandom_brand("DevDocs API Documentation"))

    def test_user_allow_file(self):
        with tempfile.TemporaryDirectory() as d:
            os.environ["FIREFOX_CTL_DIR"] = d
            with open(os.path.join(d, "similar-allow.txt"), "w") as f:
                f.write("# mine\nphysicsclassroom.com\n")
            c = S.Classifier(dict(S.DEFAULTS, ollama_url="http://127.0.0.1:9"))
            r = c.classify("https://www.physicsclassroom.com/x", "Circuits", PATS)
            self.assertEqual((r["decision"], r["source"]), ("leave", "allowlist"))


class TextSampleTest(unittest.TestCase):
    def test_sample(self):
        html = ("<html><nav>Home Login Sign up Menu</nav><script>var x=1</script><main><h1>Chapter 12</h1>"
                "<p>The dragon kissed the knight. Kudos! The dragon and the knight. Fandom: Dragons. Kudos.</p>"
                "</main><footer>Privacy Terms Cookies</footer></html>")
        t = S.html_to_text(html)
        self.assertNotIn("var x", t)
        self.assertNotIn("Login", t)
        s = S.text_sample(t)
        self.assertEqual(s["words"][:3], ["dragon", "knight", "kudos"])
        self.assertNotIn("the", s["words"])
        self.assertLessEqual(len(s["head"]), 300)
        big = " ".join("word%s" % chr(97 + i % 26) * (1 + i // 26) for i in range(300))
        self.assertLessEqual(len(S.text_sample(big)["words"]), 40)
        self.assertIsNone(S.text_sample("hi"))
        self.assertIsNone(S.text_sample(None))


class ClassifierTest(Base):
    def test_close_cache_and_files_private(self):
        title = "funny memes image macros jokes humor gifs"
        c = self.clf()
        r = c.classify("https://9gag.com/hot", title, PATS)
        self.assertEqual((r["decision"], r["source"], r["pass"]), ("close", "tfidf", 1))
        c.classify("https://m.9gag.com/", title, PATS)   # different host -> new score, still no chat model
        same = c.classify("https://9gag.com/hot", title, PATS)
        self.assertEqual((same["decision"], same["source"]), ("close", "cache"))
        other_path = c.classify("https://9gag.com/fresh", title, PATS)
        self.assertNotEqual(other_path["source"], "cache")
        other_title = c.classify("https://9gag.com/hot", "other title", PATS)
        self.assertNotEqual(other_title["source"], "cache")
        self.assertEqual(self.mock.chats(), [])
        path = os.path.join(os.environ["FIREFOX_CTL_DIR"], "similar-cache.json")
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(os.stat(os.environ["FIREFOX_CTL_DIR"]).st_mode), 0o700)
        data = json.load(open(path))
        blob = json.dumps(data)
        self.assertTrue(any(k.startswith("9gag.com/hot\n") for k in data["entries"]))
        self.assertIn(title, blob)                 # the title is part of the cache key
        self.assertNotIn("dragon", blob)           # page text is not
        self.assertNotIn("knight", blob)

    def test_no_title_never_closes_on_address_alone(self):
        learned = S.scoring.empty_profile()
        for _ in range(4):
            learned = S.scoring.fold(learned, text="quilted nebula example stories", weight=1)
        c = self.clf()
        c.learned = learned
        r = c.classify("https://quilted-nebula.example/", "", PATS)
        self.assertEqual((r["decision"], r["needText"]), ("uncertain", True))
        r = c.classify("https://quilted-nebula.example/", "quilted nebula example stories", PATS, use_cache=False)
        self.assertEqual(r["decision"], "close")

    def test_cache_survives_new_instance_but_not_model_change(self):
        title = "funny memes image macros jokes humor gifs"
        c = self.clf()
        c.classify("https://9gag.com/", title, PATS)
        self.assertEqual(S.Classifier(c.cfg).classify("https://9gag.com/", title, PATS)["source"], "cache")
        # The word-check cache is not the chat model. A different backend misses it.
        self.assertEqual(S.Classifier(dict(c.cfg, model="llama3.2:3b")).classify(
            "https://9gag.com/", title, PATS)["source"], "cache")
        other = S.Classifier(c.cfg, embedder=lambda text: [1.0, 0.0, 0.0])
        self.assertEqual(other.classify("https://9gag.com/", title, PATS)["backend"], "embedding")
        self.assertNotEqual(other.classify("https://imgflip.com/", title, PATS)["source"], "cache")

    def test_exact_and_allowlist_skip_model(self):
        c = self.clf()
        self.assertEqual(c.classify("https://www.reddit.com/", "", PATS)["source"], "exact")
        self.assertEqual(c.classify("https://reddit.com/", "", PATS)["source"], "exact")
        sub = c.classify("https://old.reddit.com/", "Plain Page", PATS)
        self.assertEqual(sub["source"], "exact")
        self.assertEqual(c.classify("https://music.youtube.com/watch", "Mix", ["youtube.com"])["source"], "exact")
        kept_music = c.classify("https://music.youtube.com/watch", "Mix", ["youtube.com"],
                                exceptions=("music.youtube.com",))
        self.assertEqual(kept_music["source"], "exception")
        self.assertEqual(c.classify("https://accounts.youtube.com/", "Sign in", ["youtube.com"])["source"], "allowlist")
        self.assertEqual(c.classify("https://arxiv.org/abs/1", "", PATS)["source"], "allowlist")
        kept = c.classify("https://www.ejmastnak.com/vim?x=1", "Home | ejmastnak", ["ejmastnak.com"],
                          exceptions=["ejmastnak.com/vim"])
        self.assertEqual(kept["source"], "exception")
        self.assertEqual(S.scoring.page_exception("https://www.ejmastnak.com/vim/?q=1"), "ejmastnak.com/vim")
        self.assertEqual(self.mock.chats(), [])

    def test_fail_open_ollama_down(self):
        c = S.Classifier(dict(S.DEFAULTS, ollama_url="http://127.0.0.1:9", timeout=1))
        r = c.classify("https://9gag.com/", "", PATS)
        self.assertEqual((r["decision"], r["source"]), ("leave", "tfidf"))
        self.assertNotEqual(r["source"], "error")

    def test_availability_needs_the_model_and_a_live_server(self):
        down = S.Ollama(dict(S.DEFAULTS, ollama_url="http://127.0.0.1:9"))
        self.assertEqual(down.availability(), {"reachable": False, "model": ""})
        mock = MockOllama(models=("llama3.2:3b",))
        try:
            missing = S.Ollama(dict(S.DEFAULTS, ollama_url=mock.url, models=["gemma3:4b"]))
            self.assertEqual(missing.availability(), {"reachable": False, "model": ""})
            present = S.Ollama(dict(S.DEFAULTS, ollama_url=mock.url, models=["llama3.2:3b", "gemma3:4b"]))
            self.assertEqual(present.availability(), {"reachable": True, "model": "llama3.2:3b"})
        finally:
            mock.close()
        self.assertEqual(host.with_gemma({"source": "model", "model": "gemma3:4b", "decision": "close"})["gemma"],
                         {"reachable": True, "model": "gemma3:4b"})
        self.assertEqual(host.with_gemma({"source": "error", "decision": "leave"})["gemma"]["reachable"], False)
        cached = {"source": "cache", "model": "gemma3:4b", "decision": "close"}
        self.assertNotIn("gemma", host.with_gemma(cached))

    def _borderline(self, c):
        c.cfg["level"] = "thorough"
        c.cfg["tfidf_close"] = 2
        c.cfg["tfidf_leave"] = -1
        return c

    def test_fail_open_garbage_and_no_model(self):
        c = self.clf(garbage=True)
        self.assertEqual(c.classify("https://9gag.com/", "", PATS)["decision"], "leave")
        c = self._borderline(self.clf(garbage=True))
        r = c.classify("https://9gag.com/", "funny memes jokes humor", PATS, use_cache=False)
        self.assertEqual((r["decision"], r["source"]), ("leave", "error"))
        self.assertIn("unparseable", r["reason"])
        c = self.clf(models=("deepseek-r1:14b",))
        c.cfg["level"] = "thorough"
        cache_path = os.path.join(os.environ["FIREFOX_CTL_DIR"], "similar-cache.json")
        if os.path.exists(cache_path):
            os.remove(cache_path)
        r = c.classify("https://9gag.com/", "funny memes jokes humor", PATS, use_cache=True)
        self.assertEqual((r["decision"], r["source"]), ("leave", "error"), r)
        self.assertIn("no small model", r.get("reason", ""))
        self.assertNotIn("balanced-fallback", json.dumps(r))
        self.assertFalse(os.path.exists(cache_path))

    def test_fail_open_timeout(self):
        c = self._borderline(self.clf(delay=2.5, verdicts={"9gag.com": {"category": "memes or humor", "confidence": 0.99}}))
        c.ollama.timeout = 1
        r = c.classify("https://9gag.com/", "funny memes jokes humor", PATS)
        self.assertEqual((r["decision"], r["source"]), ("leave", "error"))
        self.assertIn("ollama call failed", r["reason"])

    def test_second_pass_with_page_text(self):
        vague = "joke about the weather outside today really"
        c = self.clf()
        r1 = c.classify("https://oddfics.net/s/1", vague, PATS)
        self.assertEqual((r1["decision"], r1["needText"]), ("uncertain", True))
        r1b = c.classify("https://oddfics.net/s/1", vague, PATS)       # same path and title
        self.assertEqual((r1b["source"], r1b["decision"]), ("cache", "uncertain"))
        other = c.classify("https://oddfics.net/s/2", vague, PATS)
        self.assertNotEqual(other["source"], "cache")
        self.assertEqual(self.mock.chats(), [])
        text = "Chapter 3. The dragon and the knight. Kudos 41 Bookmarks 12 Comments. Kudos kudos dragon."
        r2 = c.classify("https://oddfics.net/s/1", vague, PATS, page_text=text)
        self.assertEqual((r2["decision"], r2["pass"]), ("close", 2))
        cache = open(os.path.join(os.environ["FIREFOX_CTL_DIR"], "similar-cache.json")).read()
        self.assertNotIn("dragon", cache)          # page text is never stored
        self.assertNotIn("knight", cache)

    def test_still_unsure_after_second_pass_is_leave(self):
        c = self.clf(verdicts={"mystery.net": {"category": "other or unsure", "confidence": 0.4}})
        r = c.classify("https://mystery.net/", "", PATS, page_text="some words about many things here " * 3)
        self.assertEqual((r["decision"], r["pass"]), ("leave", 2))
        r = c.classify("https://mystery.net/", "", PATS, page_text="other words " * 5)
        self.assertEqual((r["decision"], r["source"]), ("leave", "cache"))

    def test_keep_alive_follows_watch(self):
        c = self._borderline(self.clf(verdicts={"9gag.com": {"category": "memes or humor", "confidence": 0.93},
                                                "imgflip.com": {"category": "memes or humor", "confidence": 0.93}}))
        self.assertEqual(c.keep_alive_for(None), 0)
        self.assertEqual(c.keep_alive_for(time.time() * 1000 - 5), 0)
        ka = c.keep_alive_for(time.time() * 1000 + 30 * 60000)
        self.assertTrue(1850 <= ka <= 1861, ka)
        c.classify("https://9gag.com/", "funny memes jokes humor", PATS, ends_at_ms=time.time() * 1000 + 600000)
        last = self.mock.chats()[-1]
        self.assertGreater(last["keep_alive"], 600)
        self.assertEqual(last["options"]["temperature"], 0)
        self.assertLessEqual(last["options"]["num_predict"], 64)
        self.assertEqual(last["format"]["required"], ["category", "confidence"])
        c.classify("https://imgflip.com/", "funny memes jokes humor", PATS)   # outside a watch -> don't keep it loaded
        self.assertEqual(self.mock.chats()[-1]["keep_alive"], 0)

    def test_history_durable_and_in_prompt(self):
        c = self._borderline(self.clf(verdicts={"imgflip.com": {"category": "memes or humor", "confidence": 0.93}}))
        c.history.record("https://www.reddit.com/search?q=slime+girl", "Reddit", "exact")
        c.history.record("https://9gag.com/", "9GAG", "similar", "memes or humor")
        c.history.seed(["fimfiction.net"], ["fanfic", "homestuck"], "Cold Turkey: test")
        p = os.path.join(os.environ["FIREFOX_CTL_DIR"], "similar-history.json")
        self.assertEqual(stat.S_IMODE(os.stat(p).st_mode), 0o600)
        h = S.History().load()
        self.assertEqual(h["caught"]["reddit.com"]["count"], 1)
        self.assertIn("slime girl", h["queries"])
        summ = S.History().summary()
        for w in ("reddit.com", "9gag.com", "memes or humor", "slime girl", "homestuck"):
            self.assertIn(w, summ)
        self.assertLessEqual(len(summ), 700)
        c.classify("https://imgflip.com/", "funny memes jokes humor", PATS)
        self.assertIn("Previously caught", self.mock.chats()[-1]["messages"][-1]["content"])

    def test_generic_title_unsure_and_profile_in_the_prompt(self):
        c = self.clf(verdicts={
            "ejmastnak.com": {"category": "AI character chat or generator", "confidence": 0.9},
            "imgur.com": {"category": "other or unsure", "confidence": 0.6},
        })
        c.cfg["level"] = "thorough"
        c.cfg["model"] = "gemma3:4b"
        c.learned = {
            "version": 1,
            "focusSites": ["notes.example"],
            "distract": {"terms": {"zither": 8}, "weight": 8, "count": 1, "centroid": None},
            "safe": {"terms": {"lecture": 6}, "weight": 6, "count": 1, "centroid": None},
        }
        home = c.classify("https://www.ejmastnak.com/", "Home | ejmastnak", PATS)
        self.assertEqual((home["decision"], home.get("needText")), ("uncertain", True), home)
        chat = self.mock.chats()[-1]
        prompt = chat["messages"][-1]["content"]
        self.assertIn("Focus examples: notes.example", prompt)
        self.assertIn("Focus words: lecture", prompt)
        self.assertIn("Distraction words: zither", prompt)
        self.assertIn("Do not borrow a category", chat["messages"][0]["content"])
        imgur = c.classify("https://imgur.com/", "Imgur", PATS, use_cache=False)
        self.assertEqual((imgur["decision"], imgur.get("needText")), ("uncertain", True), imgur)
        listed = c.classify("https://www.reddit.com/", "Home", ["reddit.com"])
        self.assertEqual(listed["source"], "exact")

    def test_confident_close_stands_unless_the_page_is_near_focus(self):
        sites = list(S.scoring.DATA["defaultSites"])
        others = [h for h in sites if h != "fanfiction.net"]
        verdicts = {
            "proofwiki.org": {"category": "fandom wiki or tv tropes", "confidence": 0.9},
            "notes.example": {"category": "fandom wiki or tv tropes", "confidence": 0.9},
            "starwars.fandom.com": {"category": "fandom wiki or tv tropes", "confidence": 0.9},
            "ejmastnak.com": {"category": "AI character chat or generator", "confidence": 0.9},
            "aidungeon.com": {"category": "AI character chat or generator", "confidence": 0.95},
            "fanfiction.net": {"category": "fanfiction or web fiction", "confidence": 1.0},
            "royalroad.com": {"category": "fanfiction or web fiction", "confidence": 0.9},
            "play.blooket.com": {"category": "games", "confidence": 0.9},
            "vimtricks.wiki": {"category": "fandom wiki or tv tropes", "confidence": 0.8},
            "shy.example": {"category": "games", "confidence": 0.5},
            "reddit.com": {"category": "social feed or forum", "confidence": 0.9},
            "itch.io": {"category": "games", "confidence": 0.9},
        }
        c = self.clf(verdicts=verdicts)
        c.cfg["level"] = "thorough"
        c.learned = {
            "version": 1,
            "focusSites": ["ncatlab.org"],
            "distract": {"terms": {}, "termHits": {}, "weight": 0, "count": 0, "centroid": None},
            "safe": {
                "terms": {
                    "theorem": 4,
                    "vector calculus proofs": 4,
                    "vim editor": 4,
                    "university course site": 4,
                },
                "termHits": {"theorem": 2},
                "weight": 4,
                "count": 1,
                "centroid": None,
            },
        }
        proof = c.classify("https://proofwiki.org/wiki/Dot_Product", "Dot Product of Vector with Itself",
                           sites, use_cache=False)
        # The helper returns the model's close. The extension applies the margin.
        self.assertEqual(proof["decision"], "close", proof)
        chat = self.mock.chats()[-1]
        self.assertIn("Focus examples: ncatlab.org", chat["messages"][-1]["content"])
        self.assertIn("Study and reference look like:", chat["messages"][-1]["content"])
        self.assertIn("math physics reference", chat["messages"][-1]["content"])
        self.assertIn("not a fandom wiki", chat["messages"][0]["content"])
        self.assertNotIn("proofwiki", chat["messages"][0]["content"])
        home = c.classify("https://www.ejmastnak.com/", "Home | ejmastnak", sites, use_cache=False)
        self.assertEqual((home["decision"], home.get("needText")), ("uncertain", True), home)
        shy = c.classify("https://shy.example/play", "Tower Defense Game", sites, use_cache=False)
        self.assertEqual(shy["decision"], "uncertain", shy)
        math_page = (
            "The dot product of a vector with itself is the square of its length. "
            "Vector calculus proofs start from that identity."
        )
        second = c.classify("https://proofwiki.org/wiki/Dot_Product", "Dot Product of Vector with Itself",
                            sites, page_text=math_page, use_cache=False)
        self.assertEqual(second["decision"], "close", second)
        self.assertEqual(second["pass"], 2, second)
        c.learned = S.scoring.empty_profile()
        bare = c.classify("https://proofwiki.org/wiki/Other", "Dot Product of Vector with Itself",
                          sites, use_cache=False)
        self.assertEqual(bare["decision"], "close", bare)
        env = {k: v for k, v in os.environ.items() if not k.startswith("LUMI_")}
        script = os.path.join(ROOT, "tests", "focus_margin_check.mjs")
        proc = subprocess.run(["node", script], cwd=ROOT, env=env, capture_output=True, text=True, timeout=180)
        self.assertEqual(proc.returncode, 0, proc.stderr[-2000:] + proc.stdout[-500:])
        line = [ln for ln in proc.stdout.splitlines() if ln.startswith("RESULT ")][-1]
        got = json.loads(line[len("RESULT "):])
        self.assertEqual(got["margin"], 0.05)
        expect = {
            "proofwiki": "open",
            "tapasHome": "close",
            "notes": "open",
            "starwars": "close",
            "aidungeon": "close",
            "fanfiction": "close",
            "royalroad": "close",
            "blooket": "close",
            "vim": "open",
            "vimGenericTitle": "open",
            "proofwikiPage": "open",
            "starwarsPage": "close",
            "vimPage": "open",
            "redditSlime": "close",
            "itchSlime": "close",
            "emptyProfile": "close",
            "missingEmbedder": "close",
        }
        for key, decision in expect.items():
            self.assertEqual(got[key], decision, "%s %s" % (key, got.get(key)))

    def test_a_missing_embedder_does_not_override_a_confident_close(self):
        self.assertFalse(os.path.exists(os.path.join(ROOT, "host", "minilm.py")))
        with open(os.path.join(ROOT, "host", "similar.py"), encoding="utf-8") as f:
            src = f.read()
        self.assertNotIn("import minilm", src)
        self.assertNotIn("closer_to_focus", src)
        c = self.clf(verdicts={
            "proofwiki.org": {"category": "fandom wiki or tv tropes", "confidence": 0.9},
        })
        c.cfg["level"] = "thorough"
        c.learned = {
            "version": 1,
            "focusSites": ["ncatlab.org"],
            "distract": {"terms": {}, "weight": 0, "count": 0, "centroid": None},
            "safe": {"terms": {"theorem": 4}, "weight": 4, "count": 1, "centroid": None},
        }
        r = c.classify("https://proofwiki.org/wiki/Dot_Product", "Dot Product of Vector with Itself",
                       ["reddit.com"], use_cache=False)
        self.assertEqual(r["decision"], "close", r)

    def test_deadline_aborts_and_a_queued_check_fails_open(self):
        c = self.clf(stall=5.0, verdicts={
            "9gag.com": {"category": "memes or humor", "confidence": 0.99},
            "imgflip.com": {"category": "memes or humor", "confidence": 0.99},
        })
        c.cfg["level"] = "thorough"
        c.ollama.timeout = 0.8
        results = {}

        def run(name, url):
            results[name] = c.classify(url, "funny memes jokes humor", PATS, use_cache=False)

        started = time.time()
        first = threading.Thread(target=run, args=("first", "https://9gag.com/"))
        first.start()
        for _ in range(50):
            if self.mock.holding:
                break
            time.sleep(0.02)
        self.assertTrue(self.mock.holding)
        # Queued for less time than the in-flight call has left, so its deadline
        # passes while it is still waiting. It must not be sent.
        c.ollama.timeout = 0.2
        queued_at = time.time()
        queued = threading.Thread(target=run, args=("queued", "https://imgflip.com/"))
        queued.start()
        queued.join(2)
        queued_elapsed = time.time() - queued_at
        self.assertLess(queued_elapsed, 0.8, queued_elapsed)
        self.assertEqual(results["queued"]["source"], "error", results["queued"])
        self.assertEqual(results["queued"]["decision"], "leave", results["queued"])
        self.assertIn("deadline", results["queued"].get("reason", ""))
        self.assertEqual(len(self.mock.chats()), 1)
        first.join(2)
        self.assertLess(time.time() - started, 2.0)
        self.assertEqual(results["first"]["source"], "error", results["first"])
        self.assertEqual(results["first"]["decision"], "leave", results["first"])
        self.assertIn("deadline", results["first"].get("reason", ""))
        # The server notices the closed socket on its own thread. Waiting here
        # keeps the assertion from depending on which test ran before this one.
        self.assertTrue(self.mock.aborted.wait(3), "in-flight check was not aborted")
        self.assertIsNotNone(self.mock.aborted_at)
        body = self.mock.chats()[0]
        self.assertEqual(body["options"]["num_predict"], 48)
        self.assertIn("keep_alive", body)
        c.ollama.timeout = 2
        fresh = c.classify("https://imgflip.com/after", "funny memes jokes humor", PATS, use_cache=False)
        self.assertEqual(fresh["source"], "model", fresh)
        self.assertEqual(fresh["decision"], "close", fresh)

    def test_a_saturated_queue_drops_checks_past_the_deadline(self):
        hosts = ["imgflip.com", "memes.test", "jokes.test", "gags.test"]
        verdicts = {h: {"category": "memes or humor", "confidence": 0.99} for h in hosts}
        verdicts["9gag.com"] = {"category": "memes or humor", "confidence": 0.99}
        c = self.clf(stall=5.0, verdicts=verdicts)
        c.cfg["level"] = "thorough"
        c.ollama.timeout = 1.2
        first = {}

        def run_first():
            first["r"] = c.classify("https://9gag.com/", "funny memes jokes humor", PATS, use_cache=False)

        inflight = threading.Thread(target=run_first)
        inflight.start()
        for _ in range(50):
            if self.mock.holding:
                break
            time.sleep(0.02)
        self.assertTrue(self.mock.holding)
        c.ollama.timeout = 0.3
        results = []
        lock = threading.Lock()

        def run(host):
            r = c.classify("https://%s/hot" % host, "funny memes jokes humor", PATS, use_cache=False)
            with lock:
                results.append(r)

        started = time.time()
        threads = [threading.Thread(target=run, args=(h,)) for h in hosts]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(2)
        elapsed = time.time() - started
        self.assertEqual(len(results), len(hosts), results)
        self.assertLess(elapsed, 1.0, elapsed)
        self.assertEqual(len(self.mock.chats()), 1)
        for r in results:
            self.assertEqual(r["source"], "error", r)
            self.assertEqual(r["decision"], "leave", r)
            self.assertIn("deadline", r.get("reason", ""))
        inflight.join(2)
        self.assertEqual(first["r"]["source"], "error", first["r"])
        self.assertLess(time.time() - started, 2.5)

    def test_a_check_deadline_does_not_abort_the_model_load(self):
        c = self.clf(load_stall=3.0, verdicts={
            "9gag.com": {"category": "memes or humor", "confidence": 0.99},
        })
        c.cfg["level"] = "thorough"
        c.cfg["model"] = "gemma3:4b"
        c.ollama.warm_background(60)
        for _ in range(50):
            if self.mock.load_holding:
                break
            time.sleep(0.02)
        self.assertTrue(self.mock.load_holding)
        c.ollama.timeout = 0.4
        started = time.time()
        r = c.classify("https://9gag.com/", "funny memes jokes humor", PATS, use_cache=False)
        elapsed = time.time() - started
        self.assertLess(elapsed, 1.2, elapsed)
        self.assertEqual(r["source"], "error", r)
        self.assertEqual(r["decision"], "leave", r)
        self.assertIn("deadline", r.get("reason", ""))
        self.assertIsNone(self.mock.load_aborted)
        self.assertTrue(self.mock.load_done.wait(5))
        self.assertIsNone(self.mock.load_aborted)
        self.assertIn("gemma3:4b", self.mock.loaded)
        c.ollama.timeout = 2
        fresh = c.classify("https://9gag.com/after", "funny memes jokes humor", PATS, use_cache=False)
        self.assertEqual(fresh["source"], "model", fresh)
        self.assertEqual(fresh["decision"], "close", fresh)

    def test_the_model_stays_loaded_until_the_idle_window(self):
        c = self.clf(verdicts={"9gag.com": {"category": "memes or humor", "confidence": 0.99}})
        c.cfg["level"] = "thorough"
        c.cfg["model"] = "gemma3:4b"
        c.cfg["idle_unload"] = 0.6
        c.ollama.mark_session(True, 30)
        self.assertTrue(wait_until(lambda: "gemma3:4b" in self.mock.loaded, 2))
        warm = [b for p, b in self.mock.calls if p == "/api/generate"][0]
        self.assertGreaterEqual(warm["keep_alive"], 30)
        c.ollama.mark_session(False)
        time.sleep(0.2)
        self.assertIn("gemma3:4b", self.mock.loaded)
        c.ollama.timeout = 2
        mid = c.classify("https://9gag.com/", "funny memes jokes humor", PATS, use_cache=False,
                         ends_at_ms=None)
        self.assertEqual(mid["decision"], "close", mid)
        self.assertGreaterEqual(self.mock.chats()[-1]["keep_alive"], 1)
        # The check reset the idle clock, so the model is still here.
        time.sleep(0.25)
        self.assertIn("gemma3:4b", self.mock.loaded)
        self.assertTrue(wait_until(lambda: "gemma3:4b" not in self.mock.loaded, 2))

    def test_trickle_hits_the_wall_clock(self):
        c = self._borderline(self.clf(
            trickle=2.0, verdicts={"9gag.com": {"category": "memes or humor", "confidence": 0.99}}))
        c.ollama.timeout = 0.5
        t0 = time.time()
        r = c.classify("https://9gag.com/", "funny memes jokes humor", PATS)
        elapsed = time.time() - t0
        self.assertLess(elapsed, 1.2, elapsed)
        self.assertGreater(elapsed, 0.4, elapsed)
        self.assertEqual(r["source"], "error")
        self.assertIn("ollama call failed", r["reason"])

    def test_a_failed_thorough_check_falls_back_without_polluting_the_cache(self):
        title = "9GAG funny memes image macros jokes humor gifs"
        study = "The Physics Classroom circuits electricity voltage homework"
        c = self.clf(delay=2.0, verdicts={
            "9gag.com": {"category": "memes or humor", "confidence": 0.99},
            "physicsclassroom.com": {"category": "science or math learning", "confidence": 0.93},
            "shy.example": {"category": "other or unsure", "confidence": 0.4},
        })
        c.cfg["level"] = "thorough"
        c.cfg["model"] = "gemma3:4b"
        c.ollama.timeout = 0.4
        missed = c.classify("https://9gag.com/gag/1", title, PATS)
        self.assertEqual(missed["source"], "error", missed)
        self.assertEqual(missed["decision"], "leave", missed)
        self.assertIn("deadline", missed.get("reason", ""))
        cache_path = os.path.join(os.environ["FIREFOX_CTL_DIR"], "similar-cache.json")
        self.assertFalse(os.path.exists(cache_path))
        down = S.Classifier(dict(c.cfg, ollama_url="http://127.0.0.1:9", timeout=0.4))
        offline = down.classify("https://9gag.com/gag/1", title, PATS)
        self.assertEqual(offline["source"], "error", offline)
        self.assertIn("ollama", offline.get("reason", ""))
        self.assertFalse(os.path.exists(cache_path))
        env = {k: v for k, v in os.environ.items() if not k.startswith("LUMI_")}
        script = os.path.join(ROOT, "tests", "balanced_fallback_check.mjs")
        proc = subprocess.run(["node", script], cwd=ROOT, env=env, capture_output=True, text=True, timeout=180)
        self.assertEqual(proc.returncode, 0, proc.stderr[-2000:] + proc.stdout[-500:])
        line = [ln for ln in proc.stdout.splitlines() if ln.startswith("RESULT ")][-1]
        got = json.loads(line[len("RESULT "):])
        self.assertEqual(got["deadlineDistraction"], "close", got)
        self.assertEqual(got["deadlineFocus"], "leave", got)
        self.assertEqual(got["ollamaDown"], "close", got)
        self.assertEqual(got["sources"]["deadlineDistraction"], "balanced-fallback")
        self.assertEqual(got["sources"]["deadlineFocus"], "balanced-fallback")
        self.assertEqual(got["sources"]["ollamaDown"], "balanced-fallback")
        self.assertFalse(got["uncertainFallsBack"])
        self.assertFalse(got["clearNoFallsBack"])
        self.assertEqual(got["uncertainStays"], "leave")
        c.ollama.timeout = 5
        unsure = c.classify("https://shy.example/play", "Tower Defense Game", PATS)
        self.assertEqual((unsure["decision"], unsure["source"]), ("uncertain", "model"), unsure)
        unsure_again = c.classify("https://shy.example/play", "Tower Defense Game", PATS)
        self.assertEqual(unsure_again["source"], "cache", unsure_again)
        self.assertEqual(unsure_again["decision"], "uncertain")
        fresh = c.classify("https://9gag.com/gag/1", title, PATS)
        self.assertEqual((fresh["source"], fresh["decision"]), ("model", "close"), fresh)
        study_r = c.classify("https://www.physicsclassroom.com/class/circuits", study, PATS)
        self.assertEqual((study_r["source"], study_r["decision"]), ("model", "leave"), study_r)
        with open(cache_path, encoding="utf-8") as f:
            blob = f.read()
        self.assertNotIn("balanced-fallback", blob)
        self.assertIn("9gag.com", blob)


class StrictModeTest(Base):
    """Thorough uses the Ollama check itself: 0.8 close, 0.7 clear-no, fail open."""

    LABELS = {
        "https://www.fimfiction.net/story/1": ("fanfiction or web fiction", 0.91, "close"),
        "https://forums.spacebattles.com/threads/1": ("fanfiction or web fiction", 0.88, "close"),
        "https://www.scribblehub.com/series/1": ("fanfiction or web fiction", 0.9, "close"),
        "https://9gag.com/gag/1": ("memes or humor", 0.95, "close"),
        "https://character.ai/chat/1": ("social or roleplay AI chat", 0.92, "close"),
        "https://janitorai.com/characters/1": ("social or roleplay AI chat", 0.9, "close"),
        "https://www.webtoons.com/en/1": ("webcomic or manga", 0.86, "close"),
        "https://mangadex.org/title/1": ("webcomic or manga", 0.84, "close"),
        "https://www.physicsclassroom.com/class/circuits": ("science or math learning", 0.93, "leave"),
        "https://www.chase.com/": ("banking or finance", 0.9, "leave"),
        "https://www.apple.com/iphone": ("shopping", 0.85, "leave"),
        "https://www.nytimes.com/": ("general news", 0.8, "leave"),
        "https://ncatlab.org/nlab/show/HomePage": ("science or math learning", 0.88, "leave"),
        "https://www.falstad.com/circuit/": ("science or math learning", 0.91, "leave"),
    }

    def test_thresholds_second_pass_cache_and_allowlist(self):
        verdicts = {}
        for url, (cat, conf, _d) in self.LABELS.items():
            verdicts[S.host_of(url)] = {"category": cat, "confidence": conf}
        verdicts["borderline.test"] = {"category": "memes or humor", "confidence": 0.79}
        verdicts["clearish.test"] = {"category": "general news", "confidence": 0.69}
        c = self.clf(verdicts=verdicts)
        c.cfg["level"] = "thorough"
        c.cfg["model"] = "gemma3:4b"
        caught = left = 0
        latencies = []
        for url, (_cat, _conf, want) in self.LABELS.items():
            r = c.classify(url, "A realistic tab title", ["reddit.com"], ends_at_ms=time.time() * 1000 + 600000)
            self.assertEqual(r["decision"], want, url)
            self.assertEqual(r["source"], "model")
            self.assertEqual(r["model"], "gemma3:4b")
            latencies.append(r["latencyMs"])
            if want == "close":
                caught += 1
            else:
                left += 1
        self.assertEqual((caught, left), (8, 6))
        low = c.classify("https://borderline.test/", "Memes", ["reddit.com"], use_cache=False)
        self.assertEqual((low["decision"], low["needText"]), ("uncertain", True))
        soft = c.classify("https://clearish.test/", "News", ["reddit.com"], use_cache=False)
        self.assertEqual(soft["decision"], "uncertain")
        alone = c.classify("https://9gag.com/bare", "", ["reddit.com"], use_cache=False)
        self.assertEqual((alone["decision"], alone["needText"]), ("uncertain", True))
        fx = c.classify("https://9gag.com/bare", "9gag.com/bare", ["reddit.com"], use_cache=False)
        self.assertEqual((fx["decision"], fx["needText"]), ("uncertain", True))
        self.assertIn("Tab title: (none)", self.mock.chats()[-1]["messages"][-1]["content"])
        allow = c.classify("https://www.pepperdine.edu/", "Courses", ["reddit.com"])
        self.assertEqual(allow["source"], "allowlist")
        exact = c.classify("https://archiveofourown.org/works/1", "AO3", ["archiveofourown.org"])
        self.assertEqual(exact["source"], "exact")
        exc = c.classify("https://music.youtube.com/watch", "Mix", ["youtube.com"],
                         exceptions=("music.youtube.com",))
        self.assertEqual((exc["decision"], exc["source"]), ("leave", "exception"))
        self.assertTrue(all("music.youtube.com" not in m["messages"][-1]["content"] for m in self.mock.chats()))
        text = "Chapter 3. The dragon and the knight. Kudos kudos kudos. Bookmarks. Fandom."
        second = c.classify("https://borderline.test/s", "Memes", ["reddit.com"], page_text=text, use_cache=False)
        prompt = self.mock.chats()[-1]["messages"][-1]["content"]
        self.assertIn("Most frequent words", prompt)
        self.assertIn("dragon", prompt)
        self.assertEqual(second["pass"], 2)
        cache = open(os.path.join(os.environ["FIREFOX_CTL_DIR"], "similar-cache.json")).read()
        self.assertNotIn("dragon", cache)
        again = S.Classifier(c.cfg).classify("https://9gag.com/gag/1", "A realistic tab title", ["reddit.com"])
        self.assertEqual(again["source"], "cache")
        missed = S.Classifier(c.cfg).classify("https://9gag.com/gag/1", "other", ["reddit.com"])
        self.assertNotEqual(missed["source"], "cache")
        self.assertGreaterEqual(min(latencies), 0)
        prec = caught / caught
        rec = caught / 8
        self.assertEqual((prec, rec), (1.0, 1.0))

    def test_social_ai_closes_and_work_assistants_stay_open(self):
        social_hosts = {
            "character.ai": "https://character.ai/chat/1",
            "aidungeon.com": "https://aidungeon.com/",
            "voyage.ai": "https://voyage.ai/",
            "shapes.inc": "https://shapes.inc/",
            "janitorai.com": "https://janitorai.com/characters/1",
            "chub.ai": "https://chub.ai/",
            "sillytavern.example": "https://sillytavern.example/",
        }
        work_hosts = {
            "grok.com": "https://grok.com/",
            "chatgpt.com": "https://chatgpt.com/",
            "claude.ai": "https://claude.ai/",
            "perplexity.ai": "https://www.perplexity.ai/",
            "copilot.microsoft.com": "https://copilot.microsoft.com/",
        }
        model_work = {"platform.openai.com": "https://platform.openai.com/docs"}
        verdicts = {h: {"category": "AI character chat or generator", "confidence": 0.9} for h in social_hosts}
        verdicts.update({h: {"category": "AI character chat or generator", "confidence": 0.9} for h in work_hosts})
        verdicts.update({h: {"category": "programming or documentation", "confidence": 0.9} for h in model_work})
        verdicts["kaggle.com"] = {"category": "AI character chat or generator", "confidence": 0.85}
        verdicts["protondb.com"] = {"category": "other or unsure", "confidence": 0.65}
        verdicts["boredpanda.com"] = {"category": "other or unsure", "confidence": 0.6}
        c = self.clf(verdicts=verdicts)
        c.cfg["level"] = "thorough"
        for host, url in social_hosts.items():
            r = c.classify(url, "Character chat", ["reddit.com"], use_cache=False)
            self.assertEqual((r["decision"], r["category"]), ("close", "AI character chat or generator"), host)
        for host, url in work_hosts.items():
            r = c.classify(url, "Grok" if "grok" in host else "Assistant", ["reddit.com"], use_cache=False)
            self.assertEqual((r["decision"], r["source"]), ("leave", "allowlist"), host)
        for host, url in model_work.items():
            r = c.classify(url, "API docs", ["reddit.com"], use_cache=False)
            self.assertEqual((r["decision"], r["category"]), ("leave", "programming or documentation"), host)
        proton = c.classify("https://www.protondb.com/app/1", "Cyberpunk 2077", ["reddit.com"], use_cache=False)
        self.assertEqual(proton["decision"], "uncertain", proton)
        panda = c.classify("https://www.boredpanda.com/list", "20 photos", ["reddit.com"], use_cache=False)
        self.assertEqual(panda["decision"], "uncertain", panda)
        kaggle = c.classify("https://www.kaggle.com/", "Kaggle datasets", ["reddit.com"], use_cache=False)
        self.assertEqual((kaggle["decision"], kaggle["category"]), ("close", "AI character chat or generator"), kaggle)
        prompt = self.mock.chats()[-1]["messages"][0]["content"]
        self.assertIn("None of those is an", prompt)
        self.assertNotIn("ProtonDB", prompt)


class FakeExt:
    def __init__(self):
        r1, w1 = os.pipe()
        r2, w2 = os.pipe()
        self.host_out, self.ext_in = os.fdopen(w1, "wb"), os.fdopen(r1, "rb")
        self.host_in, self.ext_out = os.fdopen(r2, "rb"), os.fdopen(w2, "wb")
        self.got = []
        threading.Thread(target=self.loop, daemon=True).start()

    def loop(self):
        while True:
            m = host.read_native(self.ext_in)
            if m is None:
                return
            self.got.append(m)

    def send(self, obj):
        self.ext_out.write(host.encode_native(obj))
        self.ext_out.flush()

    def wait(self, pred, t=5):
        end = time.time() + t
        while time.time() < end:
            for m in list(self.got):
                if pred(m):
                    return m
            time.sleep(0.05)
        return None


def wait_until(pred, t=5):
    end = time.time() + t
    while time.time() < end and not pred():
        time.sleep(0.05)
    return pred()


class HostEventsTest(Base):
    def setUp(self):
        super().setUp()
        self.mock = MockOllama(verdicts={"9gag.com": {"category": "memes or humor", "confidence": 0.95}})
        os.makedirs(os.environ["FIREFOX_CTL_DIR"], exist_ok=True)
        with open(os.path.join(os.environ["FIREFOX_CTL_DIR"], "similar.json"), "w") as f:
            json.dump({"ollama_url": self.mock.url, "timeout": 3, "level": "thorough",
                       "idle_unload": 1.2, "tfidf_close": 2, "tfidf_leave": -1}, f)
        self.ext = FakeExt()
        self.b = host.Bridge(self.ext.host_in, self.ext.host_out)
        threading.Thread(target=self.b.ext_reader, daemon=True).start()

    def test_classify_roundtrip_and_lifecycle(self):
        ends = int(time.time() * 1000) + 20 * 60000
        self.ext.send({"type": "watchState", "args": {"active": True, "similar": True, "endsAt": ends}})
        self.assertTrue(wait_until(lambda: "gemma3:4b" in self.mock.loaded))      # warmed at start
        warm = [b for p, b in self.mock.calls if p == "/api/generate"][0]
        self.assertGreater(warm["keep_alive"], 1150)
        self.ext.send({"type": "classify", "rid": 7, "args": {"url": "https://9gag.com/",
                                                                "title": "funny memes jokes humor", "patterns": PATS}})
        m = self.ext.wait(lambda m: m.get("type") == "classifyResult" and m.get("rid") == 7)
        self.assertEqual(m["result"]["decision"], "close")
        self.ext.send({"type": "caught", "args": {"url": "https://9gag.com/", "title": "9GAG", "reason": "similar",
                                                   "category": "memes or humor"}})
        self.assertTrue(wait_until(lambda: "9gag.com" in S.History().load()["caught"]))
        self.ext.send({"type": "watchState", "args": {"active": False, "similar": True, "endsAt": None}})
        # The session ends into the idle hold. A keep_alive refresh is not an unload.
        self.assertTrue(wait_until(lambda: any(
            p == "/api/generate" and b.get("keep_alive") == 2 for p, b in self.mock.calls)))
        self.assertIn("gemma3:4b", self.mock.loaded)
        self.assertTrue(wait_until(lambda: self.mock.loaded == set(), 3))

    def test_second_pass_exception_and_cache_over_the_bridge(self):
        """The native message path: unsure → page words → close, exceptions skip the model, cache survives."""
        def reply(user):
            if "Most frequent words" in user:
                return {"category": "fanfiction or web fiction", "confidence": 0.91}
            return {"category": "memes or humor", "confidence": 0.79}
        self.mock.verdicts["unsure.test"] = reply
        ends = int(time.time() * 1000) + 20 * 60000
        self.ext.send({"type": "watchState", "args": {"active": True, "similar": True, "endsAt": ends, "level": "thorough"}})
        self.assertTrue(wait_until(lambda: "gemma3:4b" in self.mock.loaded))
        self.ext.send({"type": "classify", "rid": 11, "args": {
            "url": "https://unsure.test/s", "title": "Memes", "patterns": ["reddit.com"], "level": "thorough"}})
        first = self.ext.wait(lambda m: m.get("type") == "classifyResult" and m.get("rid") == 11)
        self.assertEqual((first["result"]["decision"], first["result"]["needText"], first["result"]["model"]),
                         ("uncertain", True, "gemma3:4b"))
        text = "Chapter 3. The dragon and the knight. Kudos kudos kudos. Bookmarks. Fandom."
        self.ext.send({"type": "classify", "rid": 12, "args": {
            "url": "https://unsure.test/s", "title": "Memes", "patterns": ["reddit.com"], "level": "thorough",
            "text": text}})
        second = self.ext.wait(lambda m: m.get("type") == "classifyResult" and m.get("rid") == 12)
        self.assertEqual((second["result"]["decision"], second["result"]["pass"], second["result"]["source"]),
                         ("close", 2, "model"))
        self.assertEqual(second["result"]["gemma"], {"reachable": True, "model": "gemma3:4b"})
        prompt = self.mock.chats()[-1]["messages"][-1]["content"]
        self.assertIn("dragon", prompt)
        self.assertGreater(self.mock.chats()[-1]["keep_alive"], 600)
        with open(os.path.join(os.environ["FIREFOX_CTL_DIR"], "similar-cache.json")) as f:
            cache = f.read()
        self.assertNotIn("dragon", cache)
        before = len(self.mock.chats())
        self.ext.send({"type": "classify", "rid": 13, "args": {
            "url": "https://music.youtube.com/watch", "title": "Mix", "patterns": ["youtube.com"],
            "exceptions": ["music.youtube.com"], "level": "thorough"}})
        exc = self.ext.wait(lambda m: m.get("type") == "classifyResult" and m.get("rid") == 13)
        self.assertEqual((exc["result"]["decision"], exc["result"]["source"]), ("leave", "exception"))
        self.assertEqual(len(self.mock.chats()), before)
        again = S.Classifier(self.b.classifier().cfg).classify("https://unsure.test/s", "Memes", ["reddit.com"])
        self.assertEqual((again["source"], again["decision"]), ("cache", "close"))
        missed = S.Classifier(self.b.classifier().cfg).classify("https://unsure.test/s", "other", ["reddit.com"])
        self.assertNotEqual(missed["source"], "cache")

    def test_profile_reply_strips_vectors_and_a_slow_check_does_not_block(self):
        big = S.scoring.empty_profile()
        big["exemplars"] = {"distract": [{"text": "fan fiction archive", "vector": [0.01] * 80000}], "safe": []}
        big["distract"]["centroid"] = [0.2, 0.3]
        self.ext.send({"type": "profile", "rid": 3, "args": {"profile": big}})
        saved_msg = self.ext.wait(lambda m: m.get("type") == "profileResult" and m.get("rid") == 3)
        self.assertTrue(saved_msg["result"]["ok"], saved_msg)
        path = self.b.classifier().profile_path()
        saved = json.load(open(path))
        self.assertIsNone(saved["distract"]["centroid"])
        self.assertNotIn("vector", saved["exemplars"]["distract"][0])
        fat = S.scoring.empty_profile()
        fat["pad"] = "x" * 2_100_000
        self.ext.send({"type": "profile", "rid": 4, "args": {"profile": fat}})
        bad = self.ext.wait(lambda m: m.get("type") == "profileResult" and m.get("rid") == 4, t=8)
        self.assertFalse(bad["result"]["ok"], bad)
        self.assertIn("too large", bad["result"]["error"])
        self.b.classifier().classify("https://9gag.com/hot", "funny memes image macros jokes humor gifs", PATS)
        self.ext.send({"type": "invalidate-cache", "rid": 5})
        cleared = self.ext.wait(lambda m: m.get("type") == "profileResult" and m.get("rid") == 5)
        self.assertTrue(cleared["result"]["ok"])
        cache = json.load(open(os.path.join(os.environ["FIREFOX_CTL_DIR"], "similar-cache.json")))
        self.assertEqual(cache.get("entries"), {})
        self.mock.trickle = 2.0
        self.b.classifier().ollama.timeout = 0.45
        self.ext.send({"type": "classify", "rid": 21, "args": {
            "url": "https://9gag.com/", "title": "funny memes jokes humor", "patterns": PATS, "level": "thorough"}})
        time.sleep(0.05)
        t0 = time.time()
        self.ext.send({"type": "classify", "rid": 22, "args": {
            "url": "https://arxiv.org/abs/1", "title": "paper", "patterns": PATS, "level": "thorough"}})
        fast = self.ext.wait(lambda m: m.get("type") == "classifyResult" and m.get("rid") == 22, t=1.2)
        self.assertIsNotNone(fast)
        self.assertLess(time.time() - t0, 0.6)
        self.assertEqual(fast["result"]["source"], "allowlist")
        slow = self.ext.wait(lambda m: m.get("type") == "classifyResult" and m.get("rid") == 21, t=3)
        self.assertEqual(slow["result"]["source"], "error")
        self.assertIn("ollama", slow["result"].get("reason", ""))
        self.assertEqual(slow["result"]["gemma"]["reachable"], False)

    def test_gemma_status_reports_the_installed_model(self):
        self.ext.send({"type": "gemmaStatus", "rid": 8})
        m = self.ext.wait(lambda m: m.get("type") == "gemmaStatusResult" and m.get("rid") == 8)
        self.assertEqual(m["result"], {"reachable": True, "model": "gemma3:4b"})

    def test_classify_fail_open_bad_args(self):
        self.ext.send({"type": "classify", "rid": 9, "args": {"url": 5, "patterns": "x"}})
        m = self.ext.wait(lambda m: m.get("type") == "classifyResult" and m.get("rid") == 9)
        self.assertEqual(m["result"]["decision"], "leave")

    def test_no_unload_when_not_loaded(self):
        self.ext.send({"type": "watchState", "args": {"active": False}})
        time.sleep(0.4)
        self.assertEqual([p for p, b in self.mock.calls if p == "/api/generate"], [])


class CliTest(Base):
    def test_watch_flags_and_exceptions(self):
        self.assertTrue(cli.to_request(["watch", "--minutes", "30"])[1]["similar"])
        self.assertFalse(cli.to_request(["watch", "--minutes", "30", "--no-similar"])[1]["similar"])
        self.assertTrue(cli.to_request(["watch", "--minutes", "30", "--similar"])[1]["similar"])
        p = os.path.join(self.tmp.name, "s.txt")
        with open(p, "w") as f:
            f.write("youtube.com\n!music.youtube.com\n")
        a = cli.to_request(["watch", "--minutes", "9", "--sites-file", p])[1]
        self.assertEqual((a["patterns"], a["exceptions"]), (["youtube.com"], ["music.youtube.com"]))
        for bad in (["watch", "--status", "--similar"], ["watch", "--stop", "--no-similar"],
                    ["watch", "--minutes", "5", "--similar", "--no-similar"]):
            with self.assertRaises(SystemExit):
                cli.to_request(bad)

    def test_request_and_approve_forms(self):
        self.assertEqual(cli.to_request(["request", "stop"])[:2],
                         ("approval", {"action": "request", "what": "stop", "arg": ""}))
        self.assertEqual(cli.to_request(["request", "remove", "reddit.com"])[1]["arg"], "reddit.com")
        self.assertEqual(cli.to_request(["approve", "P", "S"])[1], {"action": "apply", "payload": "P", "signature": "S"})
        for bad in (["request", "remove"], ["request", "stop", "x.com"], ["request", "extend"], ["approve", "P"]):
            with self.assertRaises(SystemExit):
                cli.to_request(bad)

    def test_classify_forms(self):
        self.assertEqual(cli.to_request(["classify", "42"])[:2], ("classify", {"id": 42}))
        self.assertEqual(cli.to_request(["classify", "9gag.com", "--title", "x", "--fresh"])[:2],
                         ("classify-url", {"url": "9gag.com", "title": "x", "fresh": True}))

    def test_classify_url_offline_dry_run(self):
        os.makedirs(os.environ["FIREFOX_CTL_DIR"], exist_ok=True)
        self.mock = MockOllama(verdicts={"9gag.com": {"category": "memes or humor", "confidence": 0.95}})
        with open(os.path.join(os.environ["FIREFOX_CTL_DIR"], "similar.json"), "w") as f:
            json.dump({"ollama_url": self.mock.url}, f)
        out, code = cli.classify_url({"url": "9gag.com", "title": "funny memes image macros jokes humor gifs",
                                      "fresh": False})
        self.assertEqual((code, out["result"]["decision"], out["result"]["dryRun"], out["result"]["source"]),
                         (0, "close", True, "tfidf"))
        self.assertEqual(self.mock.chats(), [])       # balanced word check does not call Ollama


class ColdTurkeyImportTest(Base):
    def make_db(self, d):
        settings = {"blocks": {
            "Work Block": {"enabled": "true", "type": "scheduled", "window": "lock@9,0@19,0@0123456",
                           "web": ["*.fandom.com", "*fanfic*", "*slime*", "reddit.com", "youtube.com",
                                   "youtube.com/watch?v=*", "yahoo.com/entertainment", "stackoverflow.com",
                                   "fimfiction.net", "www.royalroad.com"],
                           "exceptions": ["file://*.*", "music.youtube.com"]},
            "Tiny": {"enabled": "true", "type": "scheduled", "web": ["x.com"], "exceptions": []},
            "Off": {"enabled": "false", "type": "continuous", "web": ["a.com"] * 50, "exceptions": []}}}
        raw = json.dumps(settings).encode()
        enc = "CTB17" + bytes((b + 0x11) % 256 for b in raw).hex().upper()
        os.makedirs(d, exist_ok=True)
        con = sqlite3.connect(os.path.join(d, "data-app.db"))
        con.execute('CREATE TABLE settings ("key" TEXT PRIMARY KEY NOT NULL, "value" TEXT NOT NULL)')
        con.execute("insert into settings values ('settings', ?)", (enc,))
        con.commit()
        con.close()

    def test_decode_pick_split_and_apply_only_grows(self):
        d = os.path.join(self.tmp.name, "ct")
        self.make_db(d)
        before = {n: (os.stat(os.path.join(d, n)).st_mtime_ns, open(os.path.join(d, n), "rb").read())
                  for n in os.listdir(d)}
        data = ct.read_settings(d)
        after = {n: (os.stat(os.path.join(d, n)).st_mtime_ns, open(os.path.join(d, n), "rb").read())
                 for n in os.listdir(d)}
        self.assertEqual(after, before)                              # original never touched
        name = ct.pick_block(data["blocks"], None)
        self.assertEqual(name, "Work Block")
        b = data["blocks"][name]
        sites, kw, exc, skipped = ct.split_entries(b["web"], b["exceptions"])
        self.assertEqual(sites, ["fandom.com", "reddit.com", "youtube.com", "fimfiction.net", "royalroad.com"])
        self.assertEqual(kw, ["fanfic", "slime"])
        self.assertEqual(exc, ["music.youtube.com"])
        self.assertTrue(any("stackoverflow" in s for s in skipped))
        self.assertTrue(any("yahoo.com/entertainment" in s for s in skipped))
        sf = os.path.join(os.environ["FIREFOX_CTL_DIR"], "watch-sites.txt")
        os.makedirs(os.environ["FIREFOX_CTL_DIR"], exist_ok=True)
        with open(sf, "w") as f:
            f.write("reddit.com\nmysite.org\n")
        argv = sys.argv
        try:
            import contextlib, io
            for _ in range(2):                                       # idempotent
                sys.argv = ["x", "--ct-dir", d, "--apply"]
                with contextlib.redirect_stdout(io.StringIO()):
                    ct.main()
        finally:
            sys.argv = argv
        lines = [l.strip() for l in open(sf) if l.strip() and not l.startswith("#")]
        self.assertEqual(lines, ["reddit.com", "mysite.org", "fandom.com", "youtube.com", "fimfiction.net",
                                 "royalroad.com", "!music.youtube.com"])
        self.assertEqual(S.History().load()["seed"]["keywords"], ["fanfic", "slime"])
        a = cli.to_request(["watch", "--minutes", "5"])[1]
        self.assertIn("music.youtube.com", a["exceptions"])
        self.assertNotIn("!music.youtube.com", a["patterns"])


class LearningProfileTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["FIREFOX_CTL_DIR"] = os.path.join(self.tmp.name, "st")

    def tearDown(self):
        self.tmp.cleanup()

    def test_marks_shift_an_unseen_page_and_reset_clears_it(self):
        patterns = ["reddit.com"]
        url = "https://quilted-nebula.example/post"
        title = "Notes on quantum quilting nebula tapestry"
        before = S.scoring.judge(url, title, patterns, level="light")
        profile = S.scoring.empty_profile()
        phrase = "quantum quilting nebula tapestry stitch atlas"
        for text in (phrase, "nebula quilting quantum stitches tapestry atlas",
                     "tapestry atlas of quantum quilting nebula"):
            profile = S.scoring.fold(profile, text=text, weight=1, vector=S.scoring.hash_embed(text), host="marked.example")
        after = S.scoring.judge(url, title, patterns, learned=profile, level="light")
        self.assertGreater(after["distract"], before["distract"] + 0.05)
        self.assertNotIn(phrase, json.dumps(profile))
        mild = S.scoring.fold(profile, polarity="safe", text=title, weight=S.scoring.MILD_WEIGHT, host="quilted-nebula.example")
        once = S.scoring.judge(url, title, patterns, learned=mild, level="light")
        self.assertLessEqual(once["safe"], after["safe"] + 1e-9)
        self.assertLess(mild["safe"]["weight"], 1)
        mild = S.scoring.fold(mild, polarity="safe", text=title, weight=S.scoring.MILD_WEIGHT, host="quilted-nebula.example")
        softened = S.scoring.judge(url, title, patterns, learned=mild, level="light")
        self.assertGreater(softened["safe"], after["safe"])
        reset = S.scoring.empty_profile()
        back = S.scoring.judge(url, title, patterns, learned=reset, level="light")
        self.assertLessEqual(back["distract"], before["distract"] + 1e-9)
        c = S.Classifier(dict(S.DEFAULTS))
        profile["distract"]["centroid"] = [1.0, 0.0, 0.0]
        profile["exemplars"] = {"distract": [{"text": "quantum quilting notes", "vector": [1.0, 0.0]}], "safe": []}
        c.save_profile(profile)
        path = c.profile_path()
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        raw = open(path).read()
        self.assertNotIn(phrase, raw)
        saved = json.loads(raw)
        self.assertIsNone(saved["distract"]["centroid"])
        self.assertNotIn("vector", saved["exemplars"]["distract"][0])
        fat = S.scoring.empty_profile()
        fat["pad"] = "y" * 2_100_000
        with self.assertRaises(ValueError):
            c.save_profile(fat)

    def test_same_profile_keeps_the_cache_and_a_change_drops_it(self):
        os.makedirs(os.environ["FIREFOX_CTL_DIR"], exist_ok=True)
        c = S.Classifier(dict(S.DEFAULTS, level="light"))
        title = "funny memes image macros jokes humor gifs"
        c.classify("https://9gag.com/hot", title, PATS)
        profile = S.scoring.empty_profile()
        c.save_profile(profile)
        self.assertNotEqual(c.classify("https://9gag.com/hot", title, PATS)["source"], "cache")
        c.save_profile(json.loads(json.dumps(profile)))
        self.assertEqual(c.classify("https://9gag.com/hot", title, PATS)["source"], "cache")
        changed = S.scoring.empty_profile()
        changed["distract"]["terms"]["zither"] = 1
        changed["distract"]["termHits"] = {"zither": 2}
        c.save_profile(changed)
        self.assertNotEqual(c.classify("https://9gag.com/hot", title, PATS)["source"], "cache")


class CutoffFileTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ.pop("LUMI_CUTOFFS", None)

    def tearDown(self):
        os.environ.pop("LUMI_CUTOFFS", None)
        self.tmp.cleanup()

    def test_named_cutoffs_and_eval_file(self):
        lines = S.scoring.named_cutoffs(include_file=False)
        self.assertEqual(lines, S.scoring.DATA["cutoffs"])
        for level in ("light", "balanced"):
            for key in ("close", "leave", "margin"):
                self.assertGreater(lines[level][key], 0)
                self.assertLessEqual(lines[level][key], 1)
        self.assertGreater(lines["thorough"]["close"], 0)
        self.assertGreater(lines["thorough"]["clearNo"], 0)
        url = "https://www.webtoons.com/en/1"
        title = "WEBTOON webcomic manga comic reader chapters"
        base = S.scoring.judge(url, title, S.scoring.DATA["defaultSites"], level="light")
        self.assertEqual(base["decision"], "close", base)
        path = os.path.join(self.tmp.name, "cuts.json")
        with open(path, "w") as f:
            json.dump({"light": {"close": 0.99, "leave": 0.5, "margin": 0.5}}, f)
        os.environ["LUMI_CUTOFFS"] = path
        held = S.scoring.judge(url, title, S.scoring.DATA["defaultSites"], level="light")
        self.assertNotEqual(held["decision"], "close", held)
        cfg = S.load_config()
        self.assertEqual(cfg["tfidf_close"], 0.99)
        self.assertEqual(cfg["threshold"], 0.8)
        os.environ.pop("LUMI_CUTOFFS", None)
        again = S.scoring.judge(url, title, S.scoring.DATA["defaultSites"], level="light")
        self.assertEqual(again["decision"], "close", again)


class Round15RulesTest(unittest.TestCase):
    def test_interstitial_path_and_opinion(self):
        cold = S.scoring.judge("https://proofwiki.org/wiki/X", "Blocked by Cold Turkey",
                               S.scoring.DATA["defaultSites"], level="light")
        self.assertEqual(cold["source"], "interstitial", cold)
        moment = S.scoring.judge("https://boards.4chan.org/g/", "Just a moment...",
                                 S.scoring.DATA["defaultSites"], level="light")
        self.assertEqual(moment["source"], "exact", moment)
        unlisted = S.scoring.judge("https://example.org/challenge", "Just a moment...",
                                   ["reddit.com"], level="light")
        self.assertEqual(unlisted["source"], "interstitial", unlisted)
        self.assertFalse(S.scoring.is_interstitial("https://4chan.org/", "4chan"))
        c = S.Classifier(dict(S.DEFAULTS, ollama_url="http://127.0.0.1:9", level="balanced"))
        listed = c.classify("https://boards.4chan.org/g/", "Just a moment...", S.scoring.DATA["defaultSites"])
        self.assertEqual(listed["source"], "exact", listed)
        strict = c.classify_strict("https://boards.4chan.org/g/", "Just a moment...", S.scoring.DATA["defaultSites"])
        self.assertEqual(strict["source"], "exact", strict)
        skipped = c.classify("https://example.org/challenge", "Just a moment...", ["reddit.com"])
        self.assertEqual(skipped["source"], "interstitial", skipped)
        shorts = S.scoring.judge("https://www.youtube.com/shorts/abc", "Short", ["youtube.com/shorts"])
        self.assertEqual(shorts["source"], "exact", shorts)
        watch = S.scoring.judge("https://www.youtube.com/watch?v=1", "A lecture", ["youtube.com/shorts"], level="light")
        self.assertNotEqual(watch["source"], "exact", watch)
        self.assertEqual(S.scoring.judge("https://accounts.youtube.com/", "Sign in", ["youtube.com"])["source"], "allowlist")
        comic = S.scoring.judge("https://tapas.io/series/x", "Romance comic episode reader",
                                ["reddit.com"], level="light", opinion_hosts=["tapas.io"])
        self.assertEqual((comic["decision"], comic.get("gentle"), comic["source"]), ("close", None, "lumi-opinion"), comic)
        gentle = S.scoring.judge("https://tapas.io/series/x", "Romance comic episode reader",
                                 ["reddit.com"], level="light", opinion_hosts=["tapas.io"], strictness="gentle")
        self.assertEqual(gentle.get("gentle"), True, gentle)
        study = S.scoring.judge("https://tapas.io/notes", "Lecture notes homework circuits voltage physics",
                                ["reddit.com"], level="light", opinion_hosts=["tapas.io"])
        self.assertNotEqual(study["decision"], "close", study)
        plain = S.scoring.judge("https://tapas.io/series/x", "Romance comic episode reader", ["reddit.com"], level="light")
        self.assertNotEqual(plain["decision"], "close", plain)
        self.assertEqual(S.scoring.page_scope_key("https://www.youtube.com/watch?v=9"), "youtube.com/watch?v=9")
        self.assertIsNone(S.scoring.page_scope_key("https://www.youtube.com/watch"))
        self.assertIsNone(S.scoring.page_scope_key("https://www.google.com/search"))
        self.assertEqual(S.scoring.page_scope_key("https://duckduckgo.com/?q=cats"), "duckduckgo.com?q=cats")
        self.assertTrue(S.scoring.listed_url("https://m.youtube.com/watch?v=9", ["youtube.com/watch?v=9"]))
        self.assertFalse(S.scoring.listed_url("https://www.youtube.com/watch?v=1", ["youtube.com/watch?v=9"]))
        self.assertFalse(S.scoring.listed_url("https://www.youtube.com/watch", ["youtube.com/watch?v=9"]))
        hit = S.scoring.judge("https://www.youtube.com/watch?v=9", "Romance comic episode reader",
                              ["reddit.com"], level="light", opinion_hosts=["youtube.com/watch?v=9"])
        self.assertEqual(hit["source"], "lumi-opinion", hit)
        miss = S.scoring.judge("https://www.youtube.com/watch?v=1", "Romance comic episode reader",
                               ["reddit.com"], level="light", opinion_hosts=["youtube.com/watch?v=9"])
        self.assertNotEqual(miss["source"], "lumi-opinion", miss)


class ConfirmSearchTests(unittest.TestCase):
    def _clf(self, replies):
        import similar as S

        class FakeOllama(object):
            def __init__(self):
                self.calls = []

            def model(self):
                return "gemma3:4b"

            def chat(self, msgs, keep):
                self.calls.append("chat")
                return replies.pop(0)

            def chat_confirm(self, msgs, keep):
                self.calls.append("confirm:" + msgs[-1]["content"])
                return replies.pop(0)

        o = FakeOllama()
        cfg = dict(S.DEFAULTS)
        cfg.update(level="thorough", threshold=0.8, clear_no=0.7)
        return S.Classifier(cfg, ollama=o), o

    def test_study_search_left_open(self):
        clf, o = self._clf(['{"similar": true, "confidence": 0.9, "category": "fanfiction or web fiction"}',
                            '{"kind": "study"}'])
        r = clf.classify("https://www.google.com/search?q=frank+starling+law+of+the+heart", "", use_cache=False,
                         level="thorough")
        self.assertEqual(r["decision"], "leave")
        self.assertEqual(r.get("confirm"), "study")
        self.assertEqual(o.calls[1], 'confirm:Search: "frank starling law of the heart"')

    def test_fun_search_still_closes(self):
        clf, o = self._clf(['{"similar": true, "confidence": 0.9, "category": "fanfiction or web fiction"}',
                            '{"kind": "fun"}'])
        r = clf.classify("https://duckduckgo.com/?q=rick+and+mort", "", use_cache=False, level="thorough")
        self.assertEqual(r["decision"], "close")

    def test_other_categories_not_asked(self):
        clf, o = self._clf(['{"similar": true, "confidence": 0.9, "category": "entertainment, gaming or gadget news"}'])
        r = clf.classify("https://duckduckgo.com/?q=infinity+train+book+3", "", use_cache=False, level="thorough")
        self.assertEqual(r["decision"], "close")
        self.assertEqual(o.calls, ["chat"])

    def test_prompt_keeps_class_novels_and_show_season_books_apart(self):
        self.assertIn("Great Gatsby", S.CONFIRM_SYSTEM)
        self.assertIn("Infinity Train book 3", S.CONFIRM_SYSTEM)
        self.assertIn("season, episode, or installment", S.CONFIRM_SYSTEM)

        self.assertIn("animated series", S.CONFIRM_SYSTEM)
        self.assertIn("only the word art", S.CONFIRM_SYSTEM)
        self.assertIn("the art of war", S.CONFIRM_SYSTEM)
        self.assertIn("sex chromosomes", S.CONFIRM_SYSTEM)
        self.assertIn("adult tube or cam sites", S.CONFIRM_SYSTEM)
        self.assertIn("sexually explicit or adult content", S.SYSTEM)
        self.assertIn("Planned Parenthood", S.SYSTEM)
        self.assertIn("generic practical lookup", S.CONFIRM_SYSTEM)
        self.assertNotIn("Steven Universe", S.CONFIRM_SYSTEM)

    def test_confirm_messages_examples_and_named_concepts(self):
        m = S.confirm_messages("touhou patchouli")
        self.assertEqual(m[0], {"role": "system", "content": S.CONFIRM_SYSTEM})
        self.assertEqual(len(m), 2 + 2 * len(S.CONFIRM_EXAMPLES))
        self.assertEqual(m[-1], {"role": "user", "content": 'Search: "touhou patchouli"'})
        for q in ("frank starling law of the heart", "meme theory Dawkins", "coriolis effect"):
            self.assertTrue(S.confirm_named_concept(q), q)
            self.assertEqual(len(S.confirm_messages(q)), 2)
        for q in ("gravity falls fan theory", "infinity train book 3"):
            self.assertFalse(S.confirm_named_concept(q), q)

    def test_uncertain_study_keeps_page_text_pass(self):
        clf, o = self._clf(['{"similar": false, "confidence": 0.7, "category": "other or unsure"}',
                            '{"kind": "study"}'])
        r = clf.classify("https://duckduckgo.com/?q=death+stran", "", use_cache=False, level="thorough")
        self.assertEqual(r["decision"], "uncertain")
        self.assertTrue(r["needText"])

    def test_build_messages_carries_search_correction(self):
        url = "https://duckduckgo.com/?q=steve+univ"
        m = S.build_messages("duckduckgo.com", url, "", [], "", None, None, "steven universe")
        self.assertIn("NEW search: steve univ\nThe search engine corrected it to: steven universe\n", m[1]["content"])
        m = S.build_messages("duckduckgo.com", url, "", [], "", None, None, "Steve Univ")
        self.assertNotIn("corrected it to", m[1]["content"])

    def test_corrected_query_live_ddg_layout(self):
        import scoring
        live = ('Safe search: moderate Any time Including results for gravity falls Search only for "gravty" falls? '
                "More Images Gravity Falls TV Series 2012-2016 Animation")
        self.assertEqual(scoring.corrected_query(live), "gravity falls")
        self.assertEqual(scoring.corrected_query("Showing results for gravity falls Search instead for gravty falls"), "gravity falls")
        self.assertIsNone(scoring.corrected_query("Including results for " + "word " * 20))

    def test_uncertain_shorthand_confirm_closes(self):
        clf, o = self._clf(['{"similar": false, "confidence": 0.7, "category": "other or unsure"}',
                            '{"kind": "fun"}'])
        r = clf.classify("https://duckduckgo.com/?q=steve+univ", "", use_cache=False, level="thorough")
        self.assertEqual(r["decision"], "close")
        self.assertEqual(r.get("confirm"), "fun")
        self.assertEqual(o.calls[1], 'confirm:Search: "steve univ"')

    def test_bare_art_confirm_stays_closed(self):
        clf, o = self._clf(['{"similar": true, "confidence": 0.8, "category": "fan art or image board"}',
                            '{"kind": "fun"}'])
        r = clf.classify("https://duckduckgo.com/?q=art", "", use_cache=False, level="thorough")
        self.assertEqual(r["decision"], "close")
        self.assertEqual(r.get("confirm"), "fun")

    def test_generic_one_word_uncertain_is_not_confirmed(self):
        clf, o = self._clf(['{"similar": false, "confidence": 0.8, "category": "other or unsure"}',
                            '{"kind": "fun"}'])
        r = clf.classify("https://duckduckgo.com/?q=hello", "", use_cache=False, level="thorough")
        self.assertEqual(r["decision"], "uncertain")
        self.assertFalse(r.get("confirm"))
        self.assertEqual(o.calls, ["chat"])
        ddg = lambda q: "https://duckduckgo.com/?q=" + q.replace(" ", "+")
        for q in ("hello", "hi", "weather", "translate", "calculator", "news", "dictionary",
                  "hello world", "hi there", "weather today", "translate hello"):
            self.assertFalse(S.needs_confirm(ddg(q), "duckduckgo.com", "uncertain", "other or unsure"), q)
        for q in ("steve univ", "my little po", "art", "fanart", "memes"):
            self.assertTrue(S.needs_confirm(ddg(q), "duckduckgo.com", "uncertain", "other or unsure"), q)


if __name__ == "__main__":
    unittest.main()
