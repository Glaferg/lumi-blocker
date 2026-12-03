"""MCP planning and the localhost HTTP listener. No Firefox required."""
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "host"))
import mcp_server as mcp  # noqa: E402


class McpPlanTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["FIREFOX_CTL_DIR"] = os.path.join(self.tmp.name, "st")

    def tearDown(self):
        self.tmp.cleanup()

    def test_stop_is_the_wait_action(self):
        cmd, args, _ = mcp.plan_tool("request_stop", {})
        self.assertEqual(cmd, "watch")
        self.assertEqual(args, {"action": "stop"})
        self.assertNotIn("cancel", args)

    def test_removal_is_a_request(self):
        cmd, args, _ = mcp.plan_tool("request_removal", {"host": "reddit.com"})
        self.assertEqual((cmd, args["action"], args["what"], args["arg"]), ("approval", "request", "remove", "reddit.com"))

    def test_tools_list_and_stop_call(self):
        listed = mcp.handle_message({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        names = [t["name"] for t in listed["result"]["tools"]]
        self.assertIn("request_stop", names)
        self.assertIn("classify_url", names)
        called = mcp.handle_message({
            "jsonrpc": "2.0", "id": 2, "method": "tools/call",
            "params": {"name": "request_stop", "arguments": {}}
        })
        body = json.loads(called["result"]["content"][0]["text"])
        self.assertFalse(body.get("ok"))
        self.assertIn("bridge", body.get("error", ""))

    def test_extend_uses_start_rules(self):
        cmd, args, _ = mcp.plan_tool("extend_watch", {"minutes": 15})
        self.assertEqual(cmd, "watch")
        self.assertEqual(args["action"], "start")
        self.assertEqual(args["minutes"], 15)
        self.assertTrue(args["patterns"])


class McpHttpTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["FIREFOX_CTL_DIR"] = os.path.join(self.tmp.name, "st")
        self.thread = threading.Thread(target=lambda: mcp.serve_http(0), daemon=True)
        self.thread.start()
        path = os.path.join(os.environ["FIREFOX_CTL_DIR"], "mcp.json")
        for _ in range(50):
            if os.path.exists(path) and mcp.httpd:
                break
            self.thread.join(0.05)
        with open(path) as f:
            self.info = json.load(f)
        self.assertEqual(self.info["bind"], "127.0.0.1")
        self.assertEqual(mcp.httpd.server_address[0], "127.0.0.1")
        mode = os.stat(path).st_mode & 0o777
        self.assertEqual(mode, 0o600)

    def tearDown(self):
        if mcp.httpd:
            mcp.httpd.shutdown()
            mcp.httpd.server_close()
            mcp.httpd = None
        self.tmp.cleanup()

    def _open(self, method, body=None, token=True):
        url = "http://127.0.0.1:%d/mcp" % self.info["port"]
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(url, data=data, method=method)
        if token:
            req.add_header("Authorization", "Bearer " + self.info["token"])
        if data is not None:
            req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, dict(resp.headers), resp.read()
        except urllib.error.HTTPError as e:
            return e.code, dict(e.headers), e.read()

    def test_no_cors_and_stop_roundtrip(self):
        status, headers, _ = self._open("OPTIONS")
        self.assertEqual(status, 405)
        joined = " ".join("%s:%s" % (k, v) for k, v in headers.items()).lower()
        self.assertNotIn("access-control-allow-origin", joined)
        status, headers, _ = self._open("POST", {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, token=False)
        self.assertEqual(status, 401)
        self.assertNotIn("access-control-allow-origin", " ".join(headers).lower())
        status, headers, raw = self._open("POST", {"jsonrpc": "2.0", "id": 3, "method": "tools/list"})
        self.assertEqual(status, 200)
        self.assertNotIn("Access-Control-Allow-Origin", headers)
        names = [t["name"] for t in json.loads(raw)["result"]["tools"]]
        self.assertIn("request_stop", names)
        status, _, raw = self._open("POST", {
            "jsonrpc": "2.0", "id": 4, "method": "tools/call",
            "params": {"name": "request_stop", "arguments": {"cancel": True}}
        })
        self.assertEqual(status, 200)
        body = json.loads(json.loads(raw)["result"]["content"][0]["text"])
        self.assertIn("bridge", body.get("error", ""))


class CliConfigTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["FIREFOX_CTL_DIR"] = os.path.join(self.tmp.name, "st")

    def tearDown(self):
        self.tmp.cleanup()

    def test_approval_mode_and_site_removal(self):
        body, code = mcp.cli.do_config({"key": "approval-mode", "value": "lumi"})
        self.assertEqual(code, 0)
        self.assertEqual(body["result"]["approvalMode"], "lumi")
        body, code = mcp.cli.do_config({"key": "approval-mode", "value": None})
        self.assertEqual(body["result"]["approvalMode"], "lumi")
        body, code = mcp.cli.do_sites({"action": "remove", "host": "reddit.com"})
        self.assertEqual(code, 1)
        self.assertIn("15 minutes", body["error"])
        body, code = mcp.cli.do_setup({"level": "balanced", "pull": False})
        self.assertEqual(code, 0)
        self.assertIn("No download", body["result"]["note"])
        body, code = mcp.cli.do_keywords({"action": "add", "text": "quantum quilting nebula"})
        self.assertEqual(code, 0)
        prof = os.path.join(os.environ["FIREFOX_CTL_DIR"], "distraction-profile.json")
        raw = open(prof).read()
        self.assertNotIn("quantum quilting nebula", raw)
        self.assertEqual(os.stat(prof).st_mode & 0o777, 0o600)


if __name__ == "__main__":
    unittest.main()
