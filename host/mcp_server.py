#!/usr/bin/env python3
"""Optional local MCP server for firefox-ctl. Off until `firefox-ctl mcp`.

stdio uses Content-Length framing. `--http` also listens on 127.0.0.1 with a
bearer token in ~/.firefox-ctl/mcp.json (mode 0600). Responses never send
Access-Control-Allow-Origin, and OPTIONS does not unlock a browser fetch.

Tools call the same commands as the CLI. request_stop is exactly
{"action": "stop"} on the watch command, which waits 15 minutes and cannot
be cancelled. Nothing here shortens that wait.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), "bin"))

import importlib.machinery
import importlib.util

_CLI = os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), "bin", "firefox-ctl")
_loader = importlib.machinery.SourceFileLoader("fctl_cli_mcp", _CLI)
cli = importlib.util.module_from_spec(importlib.util.spec_from_loader("fctl_cli_mcp", _loader))
_loader.exec_module(cli)

PROTOCOL = "2024-11-05"
SERVER = {"name": "firefox-ctl", "version": "1.9.2.1"}

TOOLS = [
    {"name": "start_watch", "description": "Start a watch, or extend one that is already running. A running watch only grows.",
     "inputSchema": {"type": "object", "properties": {"minutes": {"type": "integer"}}, "additionalProperties": False}},
    {"name": "extend_watch", "description": "Extend a running watch to now plus these minutes when that is later. Never shortens it.",
     "inputSchema": {"type": "object", "properties": {"minutes": {"type": "integer"}}, "additionalProperties": False}},
    {"name": "status", "description": "Watch status, detection level, and which check is active.",
     "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}},
    {"name": "list_sites", "description": "Sites on the watch list.",
     "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}},
    {"name": "add_site", "description": "Add a site. The list only grows.",
     "inputSchema": {"type": "object", "properties": {"host": {"type": "string"}}, "required": ["host"], "additionalProperties": False}},
    {"name": "list_keywords", "description": "Keywords you added. The learned profile stores term weights, not page text.",
     "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}},
    {"name": "add_keyword", "description": "Fold a keyword into the local distraction profile.",
     "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"], "additionalProperties": False}},
    {"name": "classify_url", "description": "Dry run. Never closes a tab.",
     "inputSchema": {"type": "object", "properties": {"url": {"type": "string"}, "title": {"type": "string"}}, "required": ["url"], "additionalProperties": False}},
    {"name": "gentle_message", "description": "Show the calm message screen on a matching tab.",
     "inputSchema": {"type": "object", "properties": {"match": {"type": "string"}, "text": {"type": "string"}}, "required": ["match"], "additionalProperties": False}},
    {"name": "request_stop", "description": "Ask to end the watch. Waits 15 minutes. Cannot be cancelled or shortened.",
     "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}},
    {"name": "request_removal", "description": "Ask to remove a site. Waits 15 minutes while a watch is running.",
     "inputSchema": {"type": "object", "properties": {"host": {"type": "string"}}, "required": ["host"], "additionalProperties": False}},
]


def plan_tool(name, arguments=None):
    """Return (cmd, args, list_filter) for a tool. request_stop is {action: stop}."""
    arguments = arguments or {}
    if name == "request_stop":
        return "watch", {"action": "stop"}, None
    if name == "request_removal":
        host = str(arguments.get("host") or "").strip()
        if not host:
            raise ValueError("need a site")
        return "approval", {"action": "request", "what": "remove", "arg": host}, None
    if name == "status":
        return "watch", {"action": "status"}, None
    if name in ("start_watch", "extend_watch"):
        minutes = arguments.get("minutes", 15)
        return cli.to_request(["watch", "--minutes", str(int(minutes))])
    if name == "list_sites":
        return "sites", {"action": "list", "host": None}, None
    if name == "add_site":
        return "sites", {"action": "add", "host": arguments.get("host")}, None
    if name == "list_keywords":
        return "keywords", {"action": "list", "text": None}, None
    if name == "add_keyword":
        return "keywords", {"action": "add", "text": arguments.get("text")}, None
    if name == "classify_url":
        argv = ["classify", str(arguments.get("url") or "")]
        if arguments.get("title"):
            argv += ["--title", str(arguments["title"])]
        return cli.to_request(argv)
    if name == "gentle_message":
        match = str(arguments.get("match") or "").strip()
        if not match:
            raise ValueError("need a match")
        argv = ["message", "--match", match]
        if arguments.get("text"):
            argv.append(str(arguments["text"]))
        return cli.to_request(argv)
    raise ValueError("unknown tool: " + str(name))


def execute(planned):
    cmd, args, _filt = planned
    local = {
        "sites": cli.do_sites,
        "keywords": cli.do_keywords,
        "classify-url": cli.classify_url,
        "level": cli.do_level,
        "config": cli.do_config,
        "setup": cli.do_setup,
    }
    if cmd in local:
        return local[cmd](args)
    reply = cli.call(cmd, args, timeout=80 if "classify" in cmd else 25, quiet=True)
    if not reply:
        return {"ok": False, "error": "bridge not running: is Firefox open with the extension installed?"}, 3
    return reply, 0 if reply.get("ok") else 1


def _tool_result(name, arguments):
    try:
        planned = plan_tool(name, arguments)
        # The stop tool's payload is fixed. Callers cannot attach a cancel or a shorter wait.
        if name == "request_stop" and planned[1] != {"action": "stop"}:
            raise RuntimeError("stop payload drifted")
        body, code = execute(planned)
        text = json.dumps(body, ensure_ascii=False)
        return {"content": [{"type": "text", "text": text}], "isError": code != 0}
    except (ValueError, SystemExit) as e:
        msg = e.code if isinstance(e, SystemExit) and isinstance(e.code, str) else str(e)
        return {"content": [{"type": "text", "text": json.dumps({"ok": False, "error": msg})}], "isError": True}


def handle_message(msg):
    if not isinstance(msg, dict):
        return {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}}
    method = msg.get("method")
    mid = msg.get("id")
    if isinstance(method, str) and method.startswith("notifications/"):
        return None
    if method == "initialize":
        return {"jsonrpc": "2.0", "id": mid, "result": {
            "protocolVersion": PROTOCOL,
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": SERVER,
        }}
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": mid, "result": {"tools": TOOLS}}
    if method == "tools/call":
        params = msg.get("params") or {}
        return {"jsonrpc": "2.0", "id": mid, "result": _tool_result(params.get("name"), params.get("arguments") or {})}
    if method == "ping":
        return {"jsonrpc": "2.0", "id": mid, "result": {}}
    return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": "method not found"}}


def _read_message(stream):
    headers = {}
    while True:
        line = stream.readline()
        if not line:
            return None
        if line in (b"\r\n", b"\n"):
            break
        if b":" in line:
            k, v = line.decode("ascii", "replace").split(":", 1)
            headers[k.strip().lower()] = v.strip()
    n = int(headers.get("content-length") or "0")
    if n <= 0 or n > 1024 * 1024:
        return None
    raw = stream.read(n)
    if len(raw) < n:
        return None
    return json.loads(raw.decode("utf-8"))


def _write_message(stream, obj):
    if obj is None:
        return
    raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    stream.write(("Content-Length: %d\r\n\r\n" % len(raw)).encode("ascii") + raw)
    stream.flush()


def serve_stdio():
    while True:
        try:
            msg = _read_message(sys.stdin.buffer)
        except ValueError:
            _write_message(sys.stdout.buffer, {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}})
            continue
        if msg is None:
            return 0
        _write_message(sys.stdout.buffer, handle_message(msg))


def _token_file(port, token):
    path = os.path.join(cli.state_dir(), "mcp.json")
    cli._write_private(path, {"token": token, "port": port, "bind": "127.0.0.1"})
    return path


httpd = None


def serve_http(port):
    import hmac
    import secrets
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    global httpd
    token = secrets.token_hex(32)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            return

        def _send(self, code, body=b"", content_type="application/json"):
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            # No Access-Control-Allow-Origin. A browser page cannot read this.
            self.end_headers()
            if body:
                self.wfile.write(body)

        def do_OPTIONS(self):
            self._send(405, b"")

        def do_GET(self):
            self._send(404, b'{"ok":false}')

        def do_POST(self):
            if self.path.split("?", 1)[0] != "/mcp":
                self._send(404, b'{"ok":false}')
                return
            auth = self.headers.get("Authorization", "")
            if not hmac.compare_digest(auth, "Bearer " + token):
                self._send(401, b'{"ok":false,"error":"unauthorized"}')
                return
            n = int(self.headers.get("Content-Length") or "0")
            if n <= 0 or n > 1024 * 1024:
                self._send(400, b'{"ok":false}')
                return
            try:
                msg = json.loads(self.rfile.read(n).decode("utf-8"))
            except ValueError:
                self._send(400, b'{"ok":false}')
                return
            reply = handle_message(msg)
            raw = json.dumps(reply or {}, ensure_ascii=False).encode("utf-8")
            self._send(200, raw)

    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    bound = httpd.server_address[1]
    path = _token_file(bound, token)
    if httpd.server_address[0] != "127.0.0.1":
        raise RuntimeError("MCP HTTP must bind 127.0.0.1")
    sys.stderr.write("firefox-ctl mcp listening on 127.0.0.1:%d (token in %s)\n" % (bound, path))
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        return 0
    return 0


def serve(args):
    if args and args.get("http"):
        return serve_http(int(args.get("port") or 0))
    return serve_stdio()


if __name__ == "__main__":
    raise SystemExit(serve({"http": "--http" in sys.argv}))
