#!/usr/bin/env python3
"""firefox-ctl native-messaging host (Python stdlib only).

Firefox launches this process itself when the firefox-ctl extension calls
runtime.connectNative("firefox_ctl"). It talks to the extension over
stdin/stdout (native messaging framing: 4-byte little-endian length + UTF-8
JSON) and opens a TCP listener on 127.0.0.1 (random port) for the local CLI.

Security:
  * binds 127.0.0.1 only, random ephemeral port;
  * a fresh 256-bit random token per session, written with the port to
    ~/.firefox-ctl/bridge.json (dir 0700, file 0600); every request must carry
    it (constant-time compare) or the connection is dropped;
  * the wire protocol is a single line of JSON, not HTTP; anything that looks
    like an HTTP request (i.e. a web page using fetch) is rejected outright;
  * only a fixed allow-list of commands is forwarded.
When Firefox closes stdin the host exits and deletes bridge.json.
"""
import hmac
import json
import os
import secrets
import socket
import struct
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import similar  # noqa: E402

COMMANDS = {"ping", "list", "open", "close", "message", "restore", "closed", "reopen", "watch", "classify",
            "classify-url", "approval", "focus"}
SLOW_COMMANDS = {"classify": 75.0}
MAX_REQ = 64 * 1024
REPLY_TIMEOUT = 15.0


def with_gemma(result):
    """Attach what this check learned about Ollama. A cache hit says nothing."""
    if not isinstance(result, dict):
        return result
    src = result.get("source")
    model = result.get("model") or ""
    if src in ("model", "ollama") and model:
        info = {"reachable": True, "model": str(model)}
    elif src == "error":
        info = {"reachable": False, "model": ""}
    else:
        return result
    out = dict(result)
    out["gemma"] = info
    return out


def state_dir():
    return os.environ.get("FIREFOX_CTL_DIR") or os.path.join(os.path.expanduser("~"), ".firefox-ctl")


# ---------- native messaging framing ----------
def read_native(stream):
    raw = stream.read(4)
    if len(raw) < 4:
        return None
    (n,) = struct.unpack("<I", raw)
    data = stream.read(n)
    if len(data) < n:
        return None
    return json.loads(data.decode("utf-8"))


def encode_native(obj):
    data = json.dumps(obj, separators=(",", ":")).encode("utf-8")
    return struct.pack("<I", len(data)) + data


class Bridge:
    def __init__(self, ext_in, ext_out, token=None):
        self.ext_in = ext_in
        self.ext_out = ext_out
        self.token = token or secrets.token_hex(32)
        self.out_lock = threading.Lock()
        self.pending = {}          # id -> [Event, reply]
        self.pending_lock = threading.Lock()
        self.next_id = 0
        self.sock = None
        self.port = None
        self.closed = threading.Event()
        self._classifier = None
        self.watch_ends = None       # ms epoch of the active watch with similar-site checks, else None
        self.model_warm = False
        self.sem_lock = threading.Lock()

    # --- similar-site checks (requests that come FROM the extension) ---
    def classifier(self):
        # The lock only covers creating the classifier. A slow check must not
        # hold it, or one Ollama call blocks every other tab.
        if self._classifier is None:
            with self.sem_lock:
                if self._classifier is None:
                    self._classifier = similar.Classifier()
        return self._classifier

    def _profile_result(self, rid, ok, error=None):
        self.send_ext({"type": "profileResult", "rid": rid, "result": {"ok": bool(ok), "error": error}})

    def handle_ext_event(self, msg):
        """Runs on a worker thread. Never raises; replies fail open."""
        t = msg.get("type")
        try:
            if t == "classify":
                a = msg.get("args") or {}
                level = a.get("level") if a.get("level") in ("light", "balanced", "thorough") else None
                kws = [k for k in (a.get("keywords") or []) if isinstance(k, str)][:45]
                r = self.classifier().classify(
                    str(a.get("url") or ""), str(a.get("title") or "")[:300],
                    [p for p in (a.get("patterns") or []) if isinstance(p, str)][:600],
                    page_text=a.get("text") if isinstance(a.get("text"), str) else None,
                    ends_at_ms=self.watch_ends, level=level,
                    exceptions=[p for p in (a.get("exceptions") or []) if isinstance(p, str)][:200],
                    keywords=kws)
                self.send_ext({"type": "classifyResult", "rid": msg.get("rid"), "result": with_gemma(r)})
            elif t == "gemmaStatus":
                try:
                    info = self.classifier().ollama.availability()
                except Exception:  # noqa: BLE001
                    info = {"reachable": False, "model": ""}
                self.send_ext({"type": "gemmaStatusResult", "rid": msg.get("rid"), "result": info})
            elif t == "tiebreak":
                a = msg.get("args") or {}
                words = [w for w in (a.get("words") or []) if isinstance(w, str)][:40]
                r = self.classifier().tiebreak(
                    str(a.get("url") or ""), str(a.get("title") or "")[:300], words,
                    [p for p in (a.get("patterns") or []) if isinstance(p, str)][:600],
                    self.watch_ends)
                self.send_ext({"type": "tiebreakResult", "rid": msg.get("rid"), "result": with_gemma(r)})
            elif t == "profile":
                a = msg.get("args") or {}
                prof = a.get("profile")
                if not (isinstance(prof, dict) and "distract" in prof and "safe" in prof):
                    self._profile_result(msg.get("rid"), False, "profile incomplete")
                else:
                    try:
                        self.classifier().save_profile(prof)
                    except Exception as e:  # noqa: BLE001
                        self._profile_result(msg.get("rid"), False, str(e))
                    else:
                        self._profile_result(msg.get("rid"), True, None)
            elif t == "invalidate-cache":
                self.classifier().cache.clear()
                self._profile_result(msg.get("rid"), True, None)
            elif t == "caught":
                a = msg.get("args") or {}
                self.classifier().history.record(str(a.get("url") or ""), str(a.get("title") or ""),
                                                 str(a.get("reason") or ""), str(a.get("category") or ""))
            elif t == "cacheVerdict":
                a = msg.get("args") or {}
                url = str(a.get("url") or "")
                title = str(a.get("title") or "")[:300]
                entry = a.get("entry") if isinstance(a.get("entry"), dict) else {}
                decision = entry.get("decision")
                if decision not in ("close", "leave", "uncertain"):
                    return
                try:
                    model = self.classifier().ollama.model()
                except Exception:  # noqa: BLE001
                    model = "gemma3:4b"
                if similar.scoring.title_is_address(url, title):
                    title = ""
                self.classifier().cache.put(similar.cache_key(url, title), model, {
                    "decision": decision,
                    "similar": entry.get("similar"),
                    "confidence": entry.get("confidence"),
                    "category": str(entry.get("category") or "")[:40],
                    "pass": 2 if entry.get("pass") == 2 else 1,
                })
            elif t == "logDecision":
                a = msg.get("args") or {}
                try:
                    import decision_log
                    decision_log.append_decision(a if isinstance(a, dict) else {})
                except Exception:
                    pass
            elif t == "watchState":
                a = msg.get("args") or {}
                self.set_watch(bool(a.get("active")) and bool(a.get("similar")), a.get("endsAt"), a.get("level"))
        except Exception as e:  # noqa: BLE001  (fail open)
            if t in ("classify", "tiebreak"):
                try:
                    kind = "tiebreakResult" if t == "tiebreak" else "classifyResult"
                    self.send_ext({"type": kind, "rid": msg.get("rid"),
                                   "result": {"decision": "leave", "source": "error", "reason": str(e)}})
                except OSError:
                    pass
            elif t in ("profile", "invalidate-cache"):
                try:
                    self._profile_result(msg.get("rid"), False, str(e))
                except OSError:
                    pass

    def set_watch(self, active, ends_at, level=None):
        """Warm Ollama only for Thorough. Balanced and Light never load it.

        The load is a background generate, so a check's deadline cannot cancel
        it. Ending the watch keeps the model for idle_unload (30 minutes)
        after the last check. Quitting Firefox unloads immediately.
        """
        c = self.classifier()
        if level in ("light", "balanced", "thorough"):
            c.cfg["level"] = level
        thorough = (c.cfg.get("level") or "balanced") == "thorough"
        running = (active and thorough and isinstance(ends_at, (int, float))
                   and ends_at > time.time() * 1000)
        if running:
            self.watch_ends = ends_at
            try:
                c.ollama.mark_session(True, c.keep_alive_for(ends_at))
                self.model_warm = True
            except Exception:  # noqa: BLE001
                pass
        else:
            self.watch_ends = None
            if self.model_warm:
                try:
                    c.ollama.mark_session(False)
                except Exception:  # noqa: BLE001
                    pass

    def unload(self):
        try:
            o = self.classifier().ollama
            if o.model() in o.loaded():   # only unload if it is actually resident
                o.unload()
        except Exception:  # noqa: BLE001
            pass
        self.model_warm = False

    # --- extension side ---
    def send_ext(self, obj):
        with self.out_lock:
            self.ext_out.write(encode_native(obj))
            self.ext_out.flush()

    def ext_reader(self):
        try:
            while True:
                msg = read_native(self.ext_in)
                if msg is None:
                    break
                if isinstance(msg, dict) and msg.get("type") in (
                        "classify", "caught", "watchState", "tiebreak", "profile", "invalidate-cache",
                        "gemmaStatus", "cacheVerdict", "logDecision"):
                    threading.Thread(target=self.handle_ext_event, args=(msg,), daemon=True).start()
                    continue
                rid = msg.get("id") if isinstance(msg, dict) else None
                with self.pending_lock:
                    slot = self.pending.get(rid)
                if slot:
                    slot[1] = msg
                    slot[0].set()
        finally:
            self.closed.set()

    def call_ext(self, cmd, args, timeout=REPLY_TIMEOUT):
        with self.pending_lock:
            self.next_id += 1
            rid = self.next_id
            slot = [threading.Event(), None]
            self.pending[rid] = slot
        try:
            self.send_ext({"id": rid, "cmd": cmd, "args": args})
            if not slot[0].wait(timeout):
                return {"ok": False, "error": "timed out waiting for Firefox"}
            reply = dict(slot[1])
            reply.pop("id", None)
            return reply
        finally:
            with self.pending_lock:
                self.pending.pop(rid, None)

    # --- CLI side ---
    def handle_request(self, line):
        """Validate one request line; return the reply dict."""
        try:
            req = json.loads(line)
        except Exception:
            return {"ok": False, "error": "bad json"}
        if not isinstance(req, dict):
            return {"ok": False, "error": "bad request"}
        tok = req.get("token")
        if not isinstance(tok, str) or not hmac.compare_digest(tok.encode(), self.token.encode()):
            return {"ok": False, "error": "unauthorized"}
        cmd = req.get("cmd")
        if cmd not in COMMANDS:
            return {"ok": False, "error": "unknown command"}
        args = req.get("args") or {}
        if not isinstance(args, dict):
            return {"ok": False, "error": "args must be an object"}
        return self.call_ext(cmd, args, SLOW_COMMANDS.get(cmd, REPLY_TIMEOUT))

    def serve_conn(self, conn):
        with conn:
            conn.settimeout(5)
            buf = b""
            try:
                while b"\n" not in buf:
                    chunk = conn.recv(4096)
                    if not chunk:
                        break
                    buf += chunk
                    if len(buf) > MAX_REQ:
                        return
                    # Reject browsers / HTTP clients immediately.
                    head = buf[:8].upper()
                    if head[:1].isalpha() and any(head.startswith(m) for m in
                            (b"GET ", b"POST", b"PUT ", b"OPTI", b"HEAD", b"DELE", b"PATC", b"CONN")):
                        return
                if not buf.strip():
                    return
                if buf.lstrip()[:1] != b"{":
                    return
                line = buf.split(b"\n", 1)[0].decode("utf-8", "replace")
                conn.settimeout(max(SLOW_COMMANDS.values()) + 5)
                reply = self.handle_request(line)
                conn.sendall((json.dumps(reply) + "\n").encode("utf-8"))
            except (OSError, ValueError):
                return

    def listen(self, port=0):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind(("127.0.0.1", port))
        s.listen(8)
        self.sock = s
        self.port = s.getsockname()[1]
        return self.port

    def accept_loop(self):
        while not self.closed.is_set():
            try:
                conn, addr = self.sock.accept()
            except OSError:
                break
            if addr[0] != "127.0.0.1":
                conn.close()
                continue
            threading.Thread(target=self.serve_conn, args=(conn,), daemon=True).start()

    def write_state(self):
        d = state_dir()
        os.makedirs(d, mode=0o700, exist_ok=True)
        os.chmod(d, 0o700)
        path = os.path.join(d, "bridge.json")
        tmp = path + ".tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump({"port": self.port, "token": self.token, "pid": os.getpid(),
                       "started": time.time()}, f)
        os.replace(tmp, path)
        return path

    def remove_state(self):
        path = os.path.join(state_dir(), "bridge.json")
        try:
            with open(path) as f:
                if json.load(f).get("pid") == os.getpid():
                    os.remove(path)
        except (OSError, ValueError):
            pass


def main():
    b = Bridge(sys.stdin.buffer, sys.stdout.buffer)
    b.listen()
    b.write_state()
    threading.Thread(target=b.accept_loop, daemon=True).start()
    try:
        try:
            c = b.classifier()
            ollama = c.cfg.get("ollama_url") or ""
            allow = similar.load_user_allow()
            h = c.history.load()
            caught = {}
            for key, val in (h.get("caught") or {}).items():
                if isinstance(val, dict):
                    caught[key] = {
                        "count": int(val.get("count") or 0),
                        "last": int(val.get("last") or 0),
                        "category": str(val.get("category") or ""),
                    }
            history = {
                "caught": caught,
                "topics": h.get("topics") or {},
                "queries": list(h.get("queries") or [])[-8:],
                "keywords": list((h.get("seed") or {}).get("keywords") or [])[:45],
            }
        except Exception:  # noqa: BLE001
            ollama = ""
            allow = []
            history = {}
            # Keywords still go out if only the classifier setup failed.
            try:
                h = similar.History().load()
                history = {
                    "caught": {},
                    "topics": h.get("topics") or {},
                    "queries": list(h.get("queries") or [])[-8:],
                    "keywords": list((h.get("seed") or {}).get("keywords") or [])[:45],
                }
            except Exception:
                pass
        b.send_ext({"type": "hello", "ollama": ollama, "userAllow": allow, "history": history})
    except OSError:
        pass
    try:
        b.ext_reader()
    finally:
        b.remove_state()
        if b.watch_ends or b.model_warm:
            b.unload()             # Firefox quit: don't leave the model in RAM
        try:
            b.sock.close()
        except OSError:
            pass


if __name__ == "__main__":
    main()
