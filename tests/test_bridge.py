"""Unit tests for the firefox-ctl host bridge and CLI (stdlib unittest)."""
import importlib.machinery
import importlib.util
import io
import json
import os
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "host"))
import firefox_ctl_host as host  # noqa: E402

CLI = os.path.join(ROOT, "bin", "firefox-ctl")
_loader = importlib.machinery.SourceFileLoader("fctl_cli", CLI)
cli = importlib.util.module_from_spec(importlib.util.spec_from_loader("fctl_cli", _loader))
_loader.exec_module(cli)


class FakeExtension:
    """Plays the extension's side of native messaging over OS pipes."""

    def __init__(self, handler):
        r1, w1 = os.pipe()  # host -> ext
        r2, w2 = os.pipe()  # ext -> host
        self.host_out = os.fdopen(w1, "wb")
        self.ext_in = os.fdopen(r1, "rb")
        self.host_in = os.fdopen(r2, "rb")
        self.ext_out = os.fdopen(w2, "wb")
        self.handler = handler
        self.seen = []
        threading.Thread(target=self.loop, daemon=True).start()

    def loop(self):
        while True:
            msg = host.read_native(self.ext_in)
            if msg is None:
                return
            self.seen.append(msg)
            if msg.get("type") == "hello":
                continue
            reply = self.handler(msg)
            if reply is not None:
                reply["id"] = msg["id"]
                self.ext_out.write(host.encode_native(reply))
                self.ext_out.flush()

    def disconnect(self):
        self.ext_out.close()


def echo_handler(msg):
    if msg["cmd"] == "closed":
        return {"ok": True, "result": {"closed": [
            {"kind": "tab", "sessionId": "9", "title": "YouTube", "url": "https://www.youtube.com/"},
            {"kind": "window", "sessionId": "4", "tabs": [{"title": "Reddit", "url": "https://reddit.com/"}]},
            {"kind": "tab", "sessionId": "3", "title": "Moodle", "url": "https://courses.pepperdine.edu/"}]}}
    if msg["cmd"] == "list":
        return {"ok": True, "result": {"tabs": [
            {"id": 1, "title": "Moodle", "url": "https://courses.pepperdine.edu/"},
            {"id": 2, "title": "YouTube", "url": "https://www.youtube.com/"}]}}
    return {"ok": True, "result": {"cmd": msg["cmd"], "args": msg["args"]}}


class BridgeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["FIREFOX_CTL_DIR"] = os.path.join(self.tmp.name, "state")
        self.ext = FakeExtension(echo_handler)
        self.b = host.Bridge(self.ext.host_in, self.ext.host_out)
        self.b.listen()
        self.state = self.b.write_state()
        threading.Thread(target=self.b.accept_loop, daemon=True).start()
        threading.Thread(target=self.b.ext_reader, daemon=True).start()

    def tearDown(self):
        self.b.sock.close()
        self.tmp.cleanup()

    def raw(self, payload):
        with socket.create_connection(("127.0.0.1", self.b.port), timeout=5) as s:
            s.sendall(payload)
            s.shutdown(socket.SHUT_WR)
            data = b""
            while True:
                c = s.recv(65536)
                if not c:
                    break
                data += c
        return data

    def req(self, cmd, args=None, token=None):
        line = json.dumps({"token": self.b.token if token is None else token,
                           "cmd": cmd, "args": args or {}}) + "\n"
        return json.loads(self.raw(line.encode()))

    # --- security ---
    def test_binds_loopback_only(self):
        self.assertEqual(self.b.sock.getsockname()[0], "127.0.0.1")

    def test_state_file_permissions(self):
        st = os.stat(self.state)
        self.assertEqual(stat.S_IMODE(st.st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(os.stat(os.path.dirname(self.state)).st_mode), 0o700)
        with open(self.state) as f:
            data = json.load(f)
        self.assertEqual(data["port"], self.b.port)
        self.assertEqual(len(data["token"]), 64)

    def test_bad_token_rejected_and_not_forwarded(self):
        r = self.req("list", token="nope")
        self.assertEqual(r, {"ok": False, "error": "unauthorized"})
        self.assertFalse([m for m in self.ext.seen if m.get("cmd")])

    def test_missing_token_rejected(self):
        r = json.loads(self.raw(b'{"cmd":"list"}\n'))
        self.assertEqual(r["error"], "unauthorized")

    def test_http_request_dropped(self):
        body = json.dumps({"token": self.b.token, "cmd": "list"})
        out = self.raw(("POST / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n" + body + "\n").encode())
        self.assertEqual(out, b"")

    def test_unknown_command_rejected(self):
        self.assertEqual(self.req("eval", {"code": "x"})["error"], "unknown command")

    def test_oversize_dropped(self):
        self.assertEqual(self.raw(b"{" + b"a" * (host.MAX_REQ + 10)), b"")

    # --- relay ---
    def test_list_relayed(self):
        r = self.req("list")
        self.assertTrue(r["ok"])
        self.assertEqual([t["id"] for t in r["result"]["tabs"]], [1, 2])
        self.assertNotIn("id", r)

    def test_args_relayed(self):
        r = self.req("message", {"match": "youtube", "text": "Back to physics!"})
        self.assertEqual(r["result"]["args"]["text"], "Back to physics!")
        sent = [m for m in self.ext.seen if m.get("cmd") == "message"][0]
        self.assertNotIn("token", json.dumps(sent))  # token never reaches Firefox

    def test_concurrent_requests(self):
        results = []
        def go(i):
            results.append(self.req("open", {"url": "https://example.com/%d" % i}))
        ts = [threading.Thread(target=go, args=(i,)) for i in range(10)]
        [t.start() for t in ts]; [t.join() for t in ts]
        self.assertEqual(sorted(r["result"]["args"]["url"] for r in results),
                         sorted("https://example.com/%d" % i for i in range(10)))

    def test_timeout_when_extension_silent(self):
        self.ext.handler = lambda m: None
        r = self.b.call_ext("ping", {}, timeout=0.3)
        self.assertEqual(r["error"], "timed out waiting for Firefox")

    def test_remove_state_on_exit(self):
        self.b.remove_state()
        self.assertFalse(os.path.exists(self.state))

    # --- CLI end to end against the bridge ---
    def run_cli(self, *args, stdin=None):
        p = subprocess.run([sys.executable, CLI, *args], capture_output=True, text=True,
                           input=stdin, env=dict(os.environ), timeout=30)
        return p.returncode, json.loads(p.stdout)

    def test_cli_list_with_filter(self):
        code, out = self.run_cli("list", "--match", "tube")
        self.assertEqual(code, 0)
        self.assertEqual([t["id"] for t in out["result"]["tabs"]], [2])

    def test_cli_closed_filter(self):
        code, out = self.run_cli("closed", "--match", "reddit")
        self.assertEqual([e["sessionId"] for e in out["result"]["closed"]], ["4"])

    def test_cli_message_stdin(self):
        code, out = self.run_cli("message", "7", "--stdin", stdin="line1\nline2")
        self.assertEqual(out["result"]["args"], {"id": 7, "text": "line1\nline2"})

    def test_cli_error_exit_code(self):
        self.ext.handler = lambda m: {"ok": False, "error": "no tab with id 99"}
        code, out = self.run_cli("close", "99")
        self.assertEqual(code, 1)
        self.assertFalse(out["ok"])

    def test_cli_bridge_down(self):
        os.remove(self.state)
        code, out = self.run_cli("list")
        self.assertEqual(code, 3)


class CliParseTest(unittest.TestCase):
    def t(self, *a):
        return cli.to_request(list(a))

    def test_open(self):
        self.assertEqual(self.t("open", "https://x.org"), ("open", {"url": "https://x.org", "background": False}, None))
        self.assertEqual(self.t("open", "https://x.org", "--background")[1]["background"], True)

    def test_close(self):
        self.assertEqual(self.t("close", "12")[1], {"id": 12})
        self.assertEqual(self.t("close", "--match", "reddit", "--all")[1], {"match": "reddit", "all": True})

    def test_message_forms(self):
        self.assertEqual(self.t("message", "5", "Hi")[1], {"id": 5, "text": "Hi"})
        self.assertEqual(self.t("message", "--match", "youtube", "Study time")[1],
                         {"match": "youtube", "text": "Study time"})
        a = self.t("message", "5", "Hi", "--focus", "--title", "Lumi")[1]
        self.assertEqual(a, {"id": 5, "text": "Hi", "focus": True, "title": "Lumi"})

    def test_closed_and_reopen(self):
        self.assertEqual(self.t("closed"), ("closed", {"max": 25}, None))
        self.assertEqual(self.t("closed", "--max", "5", "--match", "yt"), ("closed", {"max": 5}, "yt"))
        self.assertEqual(self.t("reopen", "17"), ("reopen", {"sessionId": "17"}, None))

    def test_message_default_text(self):
        self.assertEqual(self.t("message", "5")[1], {"id": 5})
        self.assertEqual(self.t("message", "--match", "yt")[1], {"match": "yt"})

    def test_restore(self):
        self.assertEqual(self.t("restore", "5"), ("restore", {"id": 5}, None))

    def test_usage_errors(self):
        for bad in (["close"], ["close", "abc"], ["message"], ["close", "3", "--match", "x"]):
            with self.assertRaises(SystemExit):
                self.t(*bad)


class WatchCliTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["FIREFOX_CTL_DIR"] = os.path.join(self.tmp.name, "st")

    def tearDown(self):
        self.tmp.cleanup()

    def test_default_file_created(self):
        cmd, args, _ = cli.to_request(["watch", "--minutes", "30"])
        self.assertEqual(cmd, "watch")
        self.assertEqual(args["action"], "start")
        self.assertEqual(args["minutes"], 30)
        profile = json.load(open(os.path.join(ROOT, "extension", "profile.json")))
        self.assertEqual(args["patterns"], cli.DEFAULT_SITES)
        self.assertEqual(cli.DEFAULT_SITES, profile["defaultSites"])
        self.assertIn("4chan.org", cli.DEFAULT_SITES)
        self.assertIn("youtube.com/shorts", cli.DEFAULT_SITES)
        path = os.path.join(os.environ["FIREFOX_CTL_DIR"], "watch-sites.txt")
        self.assertTrue(os.path.exists(path))

    def test_edited_file_respected_and_match_added(self):
        cli.to_request(["watch", "--minutes", "5"])
        path = os.path.join(os.environ["FIREFOX_CTL_DIR"], "watch-sites.txt")
        with open(path, "w") as f:
            f.write("# mine\nreddit.com  # inline comment\n\nwattpad.com\n")
        args = cli.to_request(["watch", "--minutes", "5", "--match", "pixiv.net", "--match", "reddit.com"])[1]
        self.assertEqual(args["patterns"], ["reddit.com", "wattpad.com", "pixiv.net"])

    def test_sites_file(self):
        p = os.path.join(self.tmp.name, "s.txt")
        with open(p, "w") as f:
            f.write("tumblr.com\n")
        self.assertEqual(cli.to_request(["watch", "--minutes", "9", "--sites-file", p])[1]["patterns"], ["tumblr.com"])
        with self.assertRaises(SystemExit):
            cli.to_request(["watch", "--minutes", "9", "--sites-file", p + ".missing"])

    def test_status_stop_and_bounds(self):
        self.assertEqual(cli.to_request(["watch", "--status"])[1], {"action": "status"})
        self.assertEqual(cli.to_request(["watch", "--stop"])[1], {"action": "stop"})
        for bad in (["watch"], ["watch", "--minutes", "0"], ["watch", "--minutes", "721"],
                    ["watch", "--stop", "--status"], ["watch", "--stop", "--match", "x.com"]):
            with self.assertRaises(SystemExit):
                cli.to_request(bad)
        self.assertEqual(cli.to_request(["watch", "--minutes", "500"])[1]["minutes"], 500)


@unittest.skipUnless(shutil.which("node"), "node not installed")
class WatchLogicJsTest(unittest.TestCase):
    def test_node_rules(self):
        p = subprocess.run(["node", "--test", os.path.join(ROOT, "tests", "watch_logic.test.js"),
                            os.path.join(ROOT, "tests", "focus_logic.test.js"),
                            os.path.join(ROOT, "tests", "calibration.test.js")],
                           capture_output=True, text=True, timeout=60)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)


class FramingTest(unittest.TestCase):
    def test_roundtrip_unicode(self):
        obj = {"text": "Mochi says hi 🌙", "n": 1}
        self.assertEqual(host.read_native(io.BytesIO(host.encode_native(obj))), obj)

    def test_eof(self):
        self.assertIsNone(host.read_native(io.BytesIO(b"\x05\x00")))


if __name__ == "__main__":
    unittest.main()


class MessageScreenStyleTest(unittest.TestCase):
    """Guards the calm-screen requirements from the assistant."""
    EXT = os.path.join(ROOT, "extension")

    def read(self, name):
        with open(os.path.join(self.EXT, name), encoding="utf-8") as f:
            return f.read()

    def test_palette(self):
        css = self.read("message.css").lower()
        self.assertIn("#1e222a", css)
        self.assertIn("#e5e9f0", css)
        import re
        code = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
        self.assertEqual(set(re.findall(r"#[0-9a-f]{3,8}\b", code)), {"#1e222a", "#e5e9f0", "#a3be8c", "#6a8caf"})
        for decl in re.findall(r"(?:color|background)\s*:\s*([^;]+);", code):
            self.assertRegex(decl.strip(), r"^var\(--(bg|text|accent)\)$")
        html = self.read("message.html").lower()
        self.assertEqual(set(re.findall(r"#[0-9a-f]{3,8}\b", html)), {"#1e222a"})
        self.assertIn("1.5s", css)
        self.assertIn("prefers-reduced-motion", css)
        self.assertIn("32ch", css)
        self.assertNotIn("border:", css)

    def test_toolbar_icons_soft_blue_and_red(self):
        import re
        m = json.load(open(os.path.join(self.EXT, "manifest.json")))
        self.assertEqual(m["browser_action"]["default_title"], "Resting")
        self.assertEqual(m["browser_action"]["default_popup"], "popup.html")
        self.assertIn("menus", m["permissions"])
        self.assertIn("Code written with thanks to Grok Bot.", m["description"])
        self.assertEqual(m["commands"]["help-me-focus"]["description"], "Help me focus")
        cols = {}
        for n in ("icon-watching.svg", "icon-resting.svg"):
            cols[n] = re.search(r'circle[^>]*fill="(#[0-9A-Fa-f]{6})"', self.read(n)).group(1)
        def hsv(h):
            import colorsys
            return colorsys.rgb_to_hsv(*(int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)))
        hw, sw, vw = hsv(cols["icon-watching.svg"])
        hr, sr, vr = hsv(cols["icon-resting.svg"])
        self.assertTrue(0.5 < hw < 0.7, cols)                 # blue
        self.assertTrue(hr < 0.05 or hr > 0.95, cols)         # red
        self.assertLess(max(sw, sr), 0.5, cols)               # muted, not neon
        bg = self.read("background.js")
        self.assertIn('"Watching"', bg)
        self.assertIn('"Resting"', bg)
        import struct
        for name in ("lumi-active.svg", "lumi-resting.svg", "lumi-happy.svg"):
            self.assertIn('viewBox="0 0 128 128"', self.read(os.path.join("icons", name)))
        self.assertIn('stroke="#4C6A8C"', self.read(os.path.join("icons", "lumi-active.svg")))
        self.assertIn('stroke="#8F5450"', self.read(os.path.join("icons", "lumi-resting.svg")))
        self.assertIn('stroke="#2A1B6E"', self.read(os.path.join("icons", "lumi-happy.svg")))
        for kind in ("active", "resting", "happy"):
            for size in (16, 32, 48, 96, 128):
                path = os.path.join(self.EXT, "icons", "%s-%d.png" % (kind, size))
                with open(path, "rb") as f:
                    raw = f.read(24)
                self.assertEqual(raw[:8], b"\x89PNG\r\n\x1a\n", path)
                self.assertEqual(struct.unpack(">II", raw[16:24]), (size, size), path)

    def test_user_visible_text_is_gentle(self):
        import re
        texts = self.read("message.html") + self.read("message.js") + self.read("background.js")
        visible = " ".join(re.findall(r'"([^"]*)"', texts)) + self.read("message.html")
        for w in ("override", "lock", "diagnostic", "recalibrat", "protocol", "blocked", "warning",
                  "minutes", "hours", "wasted", "time spent"):
            # error strings aren't shown on screen, but keep the defaults clean
            for s in (re.search(r'DEFAULT_TEXT = "([^"]*)"', texts).group(1),
                      re.search(r'DEFAULT_TITLE = "([^"]*)"', texts).group(1),
                      re.search(r"<title>(.*?)</title>", self.read("message.html")).group(1)):
                self.assertNotIn(w, s.lower(), (w, s))
        self.assertIn("A quiet moment", self.read("message.html"))
        self.assertIn("Take a slow breath, close this tab, and step away for a glass of water.", self.read("message.js"))
        self.assertIn("Not a distraction", self.read("message.js"))
        self.assertIn("If this one was fine, it can come back.", self.read("message.js"))
        self.assertIn("It's back, and it can stay.", self.read("message.js"))
