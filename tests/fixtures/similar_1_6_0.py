"""Semantic "similar site" classifier for firefox-ctl watch mode (stdlib only).

The native host (and the CLI's `classify` dry-run) use this to ask a small
local Ollama model whether a tab that is NOT on the watch list is the same
kind of distraction as the sites that are. Design rules:

  * Local only: talks to Ollama on 127.0.0.1 (configurable), nothing else.
  * Fail open: any error, timeout, bad JSON or low confidence => "leave".
  * Hard allowlist (schoolwork, study tools, localhost, ...) is never sent to
    the model and never closed.
  * One verdict per path and title, cached in ~/.firefox-ctl/similar-cache.json
    (0600). Page text used for a second pass is never written to disk; only
    the resulting verdict is cached. Import, a profile change, and
    "Not a distraction" clear the cache.
  * A durable history of caught sites/topics/queries (similar-history.json,
    0600) is summarised into every prompt as context.
"""
import http.client
import json
import os
import re
import socket
import threading
import time
import urllib.parse
import urllib.request

import scoring

CACHE_VERSION = 4
CACHE_TTL = 30 * 24 * 3600
DEFAULTS = {
    "ollama_url": "http://127.0.0.1:11434",
    "models": ["gemma3:4b", "llama3.2:3b", "qwen2.5:1.5b"],   # first installed wins
    "model": None,                 # explicit override; else first installed of "models"
    "threshold": 0.8,              # close only if similar and confidence >= this
    "clear_no": 0.7,               # "not similar" with confidence >= this is final
    "timeout": 45.0,               # seconds per Ollama call (first call may load the model)
    "num_ctx": 2048,
    "max_keep_alive": 4 * 3600 + 600,
    "idle_unload": 30 * 60,        # unload this long after the last check and the session
    "level": "balanced",
    "tfidf_close": None,
    "tfidf_leave": None,
    "tfidf_margin": None,
}

# Never classified, never closed (suffix match). Shared with the extension via profile.json.
# A search engine with a query is judged by that query instead (see allow_reason).
ALLOW_SUFFIXES = list(scoring.DATA["allowSuffixes"])
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"}

STOPWORDS = set("""
a about above after again against all also am an and any are aren as at be because been before being below
between both but by can cannot could did do does doing down during each few for from further get got had has
have having he her here hers herself him himself his how i if in into is it its itself just let me more most
my myself no nor not now of off on once only or other our ours ourselves out over own same she should so some
such than that the their theirs them themselves then there these they this those through to too under until up
very was we were what when where which while who whom why will with would you your yours yourself yourselves
one two new like may many much make made use used using via per within without upon yet ever every
http https www com org net html amp nbsp quot
""".split())
BOILERPLATE = set("""
login log sign signin signup register account password cookie cookies privacy policy terms service conditions
menu home search subscribe newsletter share tweet follow copyright rights reserved contact help faq skip
content main navigation nav footer header sidebar toggle close open click here read more next previous prev
loading javascript enable browser advertisement ads sponsored accept reject settings preferences notifications
""".split())


def state_dir():
    return os.environ.get("FIREFOX_CTL_DIR") or os.path.join(os.path.expanduser("~"), ".firefox-ctl")


def _ensure_dir():
    d = state_dir()
    os.makedirs(d, mode=0o700, exist_ok=True)
    try:
        os.chmod(d, 0o700)
    except OSError:
        pass
    return d


def write_private_json(path, obj):
    _ensure_dir()
    tmp = path + ".tmp%d" % os.getpid()
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(obj, f, indent=1, ensure_ascii=False)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def read_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            v = json.load(f)
        return v if isinstance(v, type(default)) else default
    except (OSError, ValueError):
        return default


def load_config():
    cfg = dict(DEFAULTS)
    lines = scoring.named_cutoffs(include_file=False)
    cfg["threshold"] = float(lines["thorough"]["close"])
    cfg["clear_no"] = float(lines["thorough"].get("clearNo", cfg["clear_no"]))
    user = read_json(os.path.join(state_dir(), "similar.json"), {})
    for k, v in user.items():
        if k in DEFAULTS:
            cfg[k] = v
    # A small eval file wins over the saved config. The extension does not read it.
    if os.environ.get("LUMI_CUTOFFS"):
        ev = scoring.named_cutoffs(include_file=True)
        cfg["threshold"] = float(ev["thorough"]["close"])
        cfg["clear_no"] = float(ev["thorough"].get("clearNo", cfg["clear_no"]))
        cfg["tfidf_close"] = float(ev["light"]["close"])
        cfg["tfidf_leave"] = float(ev["light"]["leave"])
        cfg["tfidf_margin"] = float(ev["light"]["margin"])
    return cfg


# ---------------- hosts / allowlist ----------------
def host_of(url):
    try:
        u = urllib.parse.urlsplit(url if "://" in url else "http://" + url)
    except ValueError:
        return None
    if u.scheme not in ("http", "https"):
        return None
    h = (u.hostname or "").lower().rstrip(".")
    if h.startswith("www."):
        h = h[4:]
    return h or None


def _suffix_hit(host, suffixes):
    return any(host == s or host.endswith("." + s) for s in suffixes)


def load_user_allow():
    path = os.path.join(state_dir(), "similar-allow.txt")
    out = []
    try:
        with open(path) as f:
            for line in f:
                s = line.split("#", 1)[0].strip().lower()
                if s:
                    out.append(host_of(s) or s)
    except OSError:
        pass
    return out


def allow_reason(url, extra=()):
    """Return a reason string if this URL must never be classified/closed, else None."""
    return scoring.allow_reason(url, extra)


def exact_match(host, patterns):
    return any(host == p or host.endswith("." + p) for p in patterns or [])


# ---------------- page text -> compact sample ----------------
_TAG_RE = re.compile(r"<(script|style|noscript|nav|header|footer|aside|form|svg)\b.*?</\1>", re.S | re.I)


def html_to_text(html):
    html = _TAG_RE.sub(" ", html)
    html = re.sub(r"<[^>]+>", " ", html)
    import html as _h
    return re.sub(r"\s+", " ", _h.unescape(html)).strip()


def text_sample(text, top=40, head=300):
    """Word-frequency list (stopwords/boilerplate removed) + the first ~300 chars."""
    if not isinstance(text, str):
        return None
    text = re.sub(r"\s+", " ", text).strip()[:20000]
    if len(text) < 20:
        return None
    counts = {}
    for w in re.findall(r"[^\W\d_][^\W_]{2,24}", text.lower()):
        if w in STOPWORDS or w in BOILERPLATE:
            continue
        counts[w] = counts.get(w, 0) + 1
    words = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:top]
    return {"words": [w for w, _ in words], "head": text[:head]}


# ---------------- verdict parsing ----------------
def parse_verdict(raw):
    """Parse the model's reply into {similar, confidence, category} or None."""
    if isinstance(raw, dict):
        obj = raw
    else:
        if not isinstance(raw, str):
            return None
        m = re.search(r"\{.*\}", raw, re.S)
        if not m:
            return None
        try:
            obj = json.loads(m.group(0))
        except ValueError:
            return None
    if not isinstance(obj, dict):
        return None
    s = obj.get("similar")
    cat0 = obj.get("category")
    if s is None and isinstance(cat0, str):
        low = cat0.strip().lower()
        if low in [c.lower() for c in DISTRACT_CATEGORIES]:
            s = True
        elif low in [c.lower() for c in SAFE_CATEGORIES]:
            s = False
    if isinstance(s, str):
        s = {"yes": True, "true": True, "no": False, "false": False}.get(s.strip().lower())
    if not isinstance(s, bool):
        return None
    c = obj.get("confidence")
    if isinstance(c, str):
        try:
            c = float(c.strip().rstrip("%")) / (100 if c.strip().endswith("%") else 1)
        except ValueError:
            return None
    if isinstance(c, bool) or not isinstance(c, (int, float)) or c != c:
        return None
    c = float(c)
    if c > 1:
        c = c / 100.0 if c <= 100 else 1.0
    c = max(0.0, min(1.0, c))
    cat = obj.get("category")
    cat = re.sub(r"\s+", " ", cat).strip()[:40] if isinstance(cat, str) else ""
    return {"similar": s, "confidence": round(c, 3), "category": cat}


def decide(v, cfg):
    if not v:
        return "leave"
    cat = (v.get("category") or "").strip().lower()
    # "other or unsure" is not a final leave. The page-text pass gets a look.
    if cat in ("other or unsure", "other/unsure"):
        return "uncertain"
    if v["similar"] and v["confidence"] >= cfg["threshold"]:
        return "close"
    if not v["similar"] and v["confidence"] >= cfg["clear_no"]:
        return "leave"
    return "uncertain"


# ---------------- history (durable, across all watches) ----------------
class History:
    MAX_HOSTS = 400
    MAX_QUERIES = 60

    def __init__(self):
        self.path = os.path.join(state_dir(), "similar-history.json")
        self.lock = threading.Lock()

    def load(self):
        h = read_json(self.path, {})
        h.setdefault("caught", {})
        h.setdefault("topics", {})
        h.setdefault("queries", [])
        h.setdefault("seed", {"sites": [], "keywords": [], "source": None})
        return h

    def save(self, h):
        if len(h["caught"]) > self.MAX_HOSTS:
            keep = sorted(h["caught"].items(), key=lambda kv: -kv[1].get("last", 0))[:self.MAX_HOSTS]
            h["caught"] = dict(keep)
        h["queries"] = h["queries"][-self.MAX_QUERIES:]
        write_private_json(self.path, h)

    def record(self, url, title, reason, category=""):
        host = host_of(url or "")
        if not host:
            return
        with self.lock:
            h = self.load()
            now = int(time.time())
            e = h["caught"].get(host) or {"count": 0, "first": now}
            e["count"] += 1
            e["last"] = now
            e["reason"] = reason
            if category:
                e["category"] = category
            if title:
                titles = [t for t in e.get("titles", []) if t != title[:80]]
                e["titles"] = (titles + [title[:80]])[-3:]
            h["caught"][host] = e
            if category:
                k = category.lower()
                h["topics"][k] = h["topics"].get(k, 0) + 1
            q = search_query(url)
            if q and q not in h["queries"]:
                h["queries"].append(q)
            self.save(h)

    def seed(self, sites, keywords, source):
        with self.lock:
            h = self.load()
            s = h["seed"]
            s["sites"] = sorted(set(s.get("sites", [])) | set(sites))
            s["keywords"] = sorted(set(s.get("keywords", [])) | set(keywords))
            s["source"] = source
            self.save(h)

    def summary(self, limit=700):
        h = self.load()
        parts = []
        caught = sorted(h["caught"].items(), key=lambda kv: (-kv[1].get("count", 0), -kv[1].get("last", 0)))
        if caught:
            parts.append("Previously caught: " + ", ".join(
                "%s%s" % (k, " (%s)" % v["category"] if v.get("category") else "") for k, v in caught[:15]))
        if h["topics"]:
            top = sorted(h["topics"].items(), key=lambda kv: -kv[1])[:10]
            parts.append("Recurring topics: " + ", ".join(k for k, _ in top))
        if h["queries"]:
            parts.append("Recent caught searches: " + "; ".join(h["queries"][-8:]))
        kw = h["seed"].get("keywords") or []
        if kw:
            parts.append("Keywords he blocks in Cold Turkey: " + ", ".join(kw[:45]))
        s = "\n".join(parts)
        return s[:limit]


def search_query(url):
    try:
        u = urllib.parse.urlsplit(url)
        qs = urllib.parse.parse_qs(u.query)
    except ValueError:
        return None
    for k in ("q", "query", "search", "s", "search_query", "keywords", "tags", "work_search[query]"):
        v = qs.get(k)
        if v and v[0].strip():
            return v[0].strip()[:80]
    return None


# ---------------- cache ----------------
class Cache:
    def __init__(self):
        self.path = os.path.join(state_dir(), "similar-cache.json")
        self.lock = threading.Lock()

    def _load(self, model):
        c = read_json(self.path, {})
        if c.get("version") != CACHE_VERSION or c.get("model") != model:
            c = {"version": CACHE_VERSION, "model": model, "entries": {}}
        c.setdefault("entries", {})
        return c

    def get(self, key, model):
        with self.lock:
            e = self._load(model)["entries"].get(key)
        if e and time.time() - e.get("at", 0) < CACHE_TTL:
            return e
        return None

    def put(self, key, model, entry):
        with self.lock:
            c = self._load(model)
            entry = dict(entry, at=int(time.time()))
            c["entries"][key] = entry
            if len(c["entries"]) > 5000:
                c["entries"] = dict(sorted(c["entries"].items(), key=lambda kv: -kv[1].get("at", 0))[:4000])
            write_private_json(self.path, c)

    def clear(self):
        with self.lock:
            write_private_json(self.path, {"version": CACHE_VERSION, "entries": {}})


def cache_key(url, title):
    """Path plus title. The query is ignored, and www is stripped."""
    try:
        u = urllib.parse.urlsplit(url or "")
    except ValueError:
        u = None
    host = ""
    path = "/"
    if u is not None:
        host = scoring._bare(u.hostname or "")
        path = u.path or "/"
        if len(path) > 1:
            path = path.rstrip("/")
    title_key = re.sub(r"\s+", " ", (title or "").strip().lower())[:120]
    return host + path + "\n" + title_key


# ---------------- Ollama ----------------
DISTRACT_CATEGORIES = [
    "fanfiction or web fiction", "memes or humor", "fandom wiki or tv tropes", "fan art or image board",
    "AI character chat or generator", "webcomic or manga", "social feed or forum",
    "entertainment, gaming or gadget news", "video or streaming", "games",
]
SAFE_CATEGORIES = [
    "school or course site", "science or math learning", "programming or documentation",
    "email, calendar or productivity", "banking or finance", "shopping", "general news",
    "health or government", "other or unsure",
]
CATEGORIES = DISTRACT_CATEGORIES + SAFE_CATEGORIES

SCHEMA = {
    "type": "object",
    "properties": {
        "category": {"type": "string", "enum": CATEGORIES},
        "confidence": {"type": "number"},
    },
    "required": ["category", "confidence"],
}

SYSTEM = (
    "You sort websites for a student's focus timer. He keeps a list of sites that pull him away from "
    "schoolwork. Put the NEW site into exactly one category from this list: "
    + "; ".join(CATEGORIES) + ". "
    "Judge what the site is mainly for, using its name, address and title. Learning sites (physics, "
    "maths, chemistry, homework help, lectures) are 'science or math learning' even if they look fun. "
    "Tutorials, Vim, LaTeX, and course notes are 'programming or documentation' or "
    "'science or math learning'. "
    "When focus examples are listed, judge reference and study pages from those "
    "examples and from the category descriptions, not from a site name. "
    "A page that resembles the focus examples is 'science or math learning' or "
    "'programming or documentation', not a fandom wiki. "
    "If it is not clearly a distraction category, use 'other or unsure'. "
    "A title that is only Home, Welcome, or the site's own name is weak. If you do not recognise "
    "the hostname, use 'other or unsure' with confidence at most 0.6. "
    "If you recognise the site, use the category for what it is. reddit is 'social feed or forum'. "
    "imgur is 'fan art or image board'. patreon is 'social feed or forum'. None of those is an "
    "AI character chat, and patreon is not programming or documentation. "
    "Do not borrow a category from the example list just because the title is short. "
    "confidence is how sure you are of the category, from 0.0 to 1.0. "
    "Reply only with JSON: {\"category\": \"...\", \"confidence\": 0.0-1.0}."
)


# One in-flight HTTP call. A check's deadline is the moment it was queued
# plus the timeout, so waiting behind another call spends the same budget.
_SOCKET_SLICE = 0.5


class _OllamaCall:
    def __init__(self, path, body, deadline, budget):
        self.path = path
        self.body = body
        self.deadline = deadline
        self.budget = budget
        self.event = threading.Event()
        self.error = None
        self.value = None
        self.dropped = False
        self.conn = None
        self.lock = threading.Lock()


class Ollama:
    def __init__(self, cfg):
        self.base = cfg["ollama_url"].rstrip("/")
        self.timeout = float(cfg["timeout"])
        self.cfg = cfg
        self._model = None
        self._cv = threading.Condition()
        self._queue = []
        self._worker = None
        # The model load uses its own connection. A check deadline closes only
        # that check's socket, never this one.
        self._load_lock = threading.Lock()
        self._load_conn = None
        self._load_thread = None
        self._state_lock = threading.Lock()
        self.session_active = False
        self._hold = False
        self._last_activity = 0.0
        self._idle_stop = threading.Event()
        self._idle_thread = None

    def _open_conn(self, timeout):
        parsed = urllib.parse.urlsplit(self.base)
        host = parsed.hostname or "127.0.0.1"
        if parsed.scheme == "https":
            return http.client.HTTPSConnection(host, parsed.port or 443, timeout=timeout)
        return http.client.HTTPConnection(host, parsed.port or 80, timeout=timeout)

    def _post(self, path, body, timeout=None):
        """One wall clock from enqueue through queue wait, connect, and read.

        A per-read socket timeout resets while bytes trickle in, so the cap is
        an absolute deadline. The socket slice stays short and the read loop
        checks that deadline. A call whose deadline already passed in the queue
        is not sent.
        """
        budget = float(self.timeout if timeout is None else timeout)
        if budget <= 0:
            raise TimeoutError("ollama deadline exceeded (0s)")
        deadline = time.monotonic() + budget
        call = _OllamaCall(path, body, deadline, budget)
        with self._cv:
            self._queue.append(call)
            self._ensure_worker()
            self._cv.notify()
        remaining = deadline - time.monotonic()
        if not call.event.wait(max(0.0, remaining)) or time.monotonic() >= call.deadline:
            with call.lock:
                call.dropped = True
                conn = call.conn
            _close_conn(conn)
            raise TimeoutError("ollama deadline exceeded (%.1fs)" % budget)
        if call.error:
            raise call.error
        return call.value

    def _ensure_worker(self):
        if self._worker is not None and self._worker.is_alive():
            return
        self._worker = threading.Thread(target=self._pump, name="ollama-queue", daemon=True)
        self._worker.start()

    def _pump(self):
        while True:
            with self._cv:
                while not self._queue:
                    self._cv.wait()
                call = self._queue.pop(0)
            try:
                self._finish(call)
            except Exception as exc:  # noqa: BLE001
                call.error = exc
                call.value = None
                call.event.set()

    def _finish(self, call):
        """Run one HTTP call, or drop it when the deadline passed while it waited."""
        if call.dropped or time.monotonic() >= call.deadline:
            call.error = TimeoutError("ollama deadline exceeded (%.1fs)" % call.budget)
            call.value = None
            call.event.set()
            return
        holder = {}

        def run():
            conn = None
            try:
                if call.dropped or time.monotonic() >= call.deadline:
                    raise TimeoutError("ollama deadline exceeded (%.1fs)" % call.budget)
                left = max(0.05, call.deadline - time.monotonic())
                conn = self._open_conn(left)
                with call.lock:
                    call.conn = conn
                    if call.dropped:
                        raise TimeoutError("ollama deadline exceeded (%.1fs)" % call.budget)
                conn.request("POST", call.path, body=json.dumps(call.body).encode(),
                             headers={"Content-Type": "application/json"})
                try:
                    resp = conn.getresponse()
                except (socket.timeout, TimeoutError):
                    raise TimeoutError("ollama deadline exceeded (%.1fs)" % call.budget)
                chunks = []
                while True:
                    if call.dropped or time.monotonic() >= call.deadline:
                        raise TimeoutError("ollama deadline exceeded (%.1fs)" % call.budget)
                    sock = getattr(conn, "sock", None)
                    if sock is not None:
                        sock.settimeout(min(_SOCKET_SLICE, max(0.05, call.deadline - time.monotonic())))
                    try:
                        part = resp.read1(4096)
                    except (socket.timeout, TimeoutError):
                        continue
                    if not part:
                        break
                    chunks.append(part)
                raw = b"".join(chunks)
                if resp.status >= 400:
                    raise RuntimeError("ollama http %s" % resp.status)
                holder["value"] = json.loads(raw.decode("utf-8"))
            except Exception as exc:  # noqa: BLE001
                holder["error"] = exc
            finally:
                _close_conn(conn)

        worker = threading.Thread(target=run, daemon=True)
        worker.start()
        left = call.deadline - time.monotonic()
        worker.join(max(0.0, left))
        if worker.is_alive() or time.monotonic() >= call.deadline or call.dropped:
            with call.lock:
                call.dropped = True
                conn = call.conn
            _close_conn(conn)
            worker.join(1.0)
            holder.pop("value", None)
            holder["error"] = holder.get("error") or TimeoutError(
                "ollama deadline exceeded (%.1fs)" % call.budget)
        if "error" in holder and "value" not in holder:
            call.error = holder["error"]
            call.value = None
        elif time.monotonic() >= call.deadline or call.dropped:
            call.error = TimeoutError("ollama deadline exceeded (%.1fs)" % call.budget)
            call.value = None
        else:
            call.value = holder.get("value")
        call.event.set()

    def model(self):
        if self._model:
            return self._model
        if self.cfg.get("model"):
            self._model = self.cfg["model"]
            return self._model
        with urllib.request.urlopen(self.base + "/api/tags", timeout=5) as r:
            names = [m.get("name") for m in json.loads(r.read().decode()).get("models", [])]
        for want in self.cfg["models"]:
            if want in names or (want + ":latest") in names:
                self._model = want
                return want
        raise RuntimeError("no small model installed (wanted one of %s)" % ", ".join(self.cfg["models"]))

    def chat(self, messages, keep_alive):
        # num_predict stops a runaway generation. keep_alive is 0 outside a watch
        # unless a Thorough session, or the idle hold after one, is keeping the model.
        self.touch()
        body = {"model": self.model(), "messages": messages, "stream": False, "format": SCHEMA,
                "keep_alive": self._keep_seconds(keep_alive),
                "options": {"temperature": 0, "num_predict": 48, "num_ctx": int(self.cfg["num_ctx"]),
                            "seed": 7}}
        r = self._post("/api/chat", body)
        return (r.get("message") or {}).get("content", "")

    def _idle_seconds(self):
        try:
            return float(self.cfg.get("idle_unload") or DEFAULTS["idle_unload"])
        except (TypeError, ValueError):
            return float(DEFAULTS["idle_unload"])

    def _keep_seconds(self, requested):
        """Refresh keep_alive on a check while the model is meant to stay resident."""
        try:
            req = int(requested or 0)
        except (TypeError, ValueError):
            req = 0
        idle = self._idle_seconds()
        with self._state_lock:
            holding = self.session_active or self._hold
        if holding and idle > 0:
            return max(req, int(idle + 0.999))
        return req

    def touch(self):
        with self._state_lock:
            self._last_activity = time.monotonic()

    def mark_session(self, active, keep_alive=0):
        """Warm on a Thorough session. Ending it starts the idle hold, and does not unload now.

        A repeated "session ended" does not reset the idle clock.
        """
        start = False
        refresh = False
        with self._state_lock:
            if active:
                self.session_active = True
                self._hold = True
                self._last_activity = time.monotonic()
                start = True
            elif self.session_active:
                self.session_active = False
                self._hold = True
                self._last_activity = time.monotonic()
                refresh = True
            self._ensure_idle_locked()
        if start:
            self.warm_background(max(int(keep_alive or 0), int(self._idle_seconds() + 0.999)))
        elif refresh:
            self.warm_background(int(self._idle_seconds() + 0.999))

    def warm_background(self, keep_alive):
        """Load, or refresh keep_alive, off the check queue. A check cannot abort this."""
        try:
            keep = int(keep_alive or 0)
        except (TypeError, ValueError):
            keep = 0
        if keep <= 0:
            keep = int(self._idle_seconds() + 0.999)

        def run():
            try:
                self._generate_direct(keep, timeout=600, track=True)
            except Exception:  # noqa: BLE001
                pass

        with self._load_lock:
            if self._load_thread is not None and self._load_thread.is_alive():
                return
            self._load_thread = threading.Thread(target=run, name="ollama-load", daemon=True)
            self._load_thread.start()

    def warm(self, keep_alive):
        self.warm_background(keep_alive)

    def _generate_direct(self, keep_alive, timeout, track=False):
        """POST /api/generate on a connection the check queue does not own."""
        body = {"model": self.model(), "prompt": "", "keep_alive": keep_alive,
                "options": {"num_ctx": int(self.cfg["num_ctx"])}}
        conn = self._open_conn(timeout)
        if track:
            with self._load_lock:
                self._load_conn = conn
        try:
            conn.request("POST", "/api/generate", body=json.dumps(body).encode(),
                         headers={"Content-Type": "application/json"})
            resp = conn.getresponse()
            raw = resp.read()
            if resp.status >= 400:
                raise RuntimeError("ollama http %s" % resp.status)
            if raw:
                return json.loads(raw.decode("utf-8"))
            return {}
        finally:
            if track:
                with self._load_lock:
                    if self._load_conn is conn:
                        self._load_conn = None
            _close_conn(conn)

    def _ensure_idle_locked(self):
        if self._idle_thread is not None and self._idle_thread.is_alive():
            return
        self._idle_stop.clear()
        self._idle_thread = threading.Thread(target=self._idle_loop, name="ollama-idle", daemon=True)
        self._idle_thread.start()

    def _idle_loop(self):
        """Unload once the session is over and no check has arrived for idle_unload seconds."""
        while not self._idle_stop.is_set():
            with self._state_lock:
                idle = self._idle_seconds()
                if idle < 0.05:
                    idle = 0.05
                if self.session_active or not self._hold:
                    unload = False
                    wait = 0.2
                else:
                    elapsed = time.monotonic() - self._last_activity
                    if elapsed >= idle:
                        unload = True
                        self._hold = False
                        wait = 0
                    else:
                        unload = False
                        wait = min(0.2, max(0.05, idle - elapsed))
            if unload:
                with self._load_lock:
                    loading = self._load_thread
                if loading is not None and loading.is_alive():
                    loading.join(2.0)
                    with self._state_lock:
                        self._hold = True
                    continue
                try:
                    self._generate_direct(0, timeout=10, track=False)
                except Exception:  # noqa: BLE001
                    pass
                return
            if self._idle_stop.wait(wait):
                return

    def unload(self):
        """Firefox quit, or an explicit drop. This may close an in-flight load."""
        self._idle_stop.set()
        with self._state_lock:
            self.session_active = False
            self._hold = False
        with self._load_lock:
            conn = self._load_conn
            self._load_conn = None
        _close_conn(conn)
        try:
            self._generate_direct(0, timeout=10, track=False)
        except Exception:  # noqa: BLE001
            pass

    def loaded(self):
        with urllib.request.urlopen(self.base + "/api/ps", timeout=5) as r:
            return [m.get("name") for m in json.loads(r.read().decode()).get("models", [])]


def _close_conn(conn):
    if conn is None:
        return
    sock = getattr(conn, "sock", None)
    if sock is not None:
        try:
            sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
    try:
        conn.close()
    except OSError:
        pass



def _top_terms(terms, n=12):
    items = [(t, w) for t, w in (terms or {}).items() if isinstance(w, (int, float)) and w > 0]
    items.sort(key=lambda kv: (-kv[1], kv[0]))
    return [t for t, _ in items[:n]]


def build_messages(host, url, title, patterns, history_summary, sample=None, learned=None):
    try:
        path = urllib.parse.urlsplit(url).path[:80]
    except ValueError:
        path = ""
    learned = learned or {}
    ex = ", ".join((patterns or [])[:40])
    user = ["Distraction examples: " + ex]
    dterms = _top_terms((learned.get("distract") or {}).get("terms"))
    if dterms:
        user.append("Distraction words: " + ", ".join(dterms))
    focus = [h for h in (learned.get("focusSites") or []) if isinstance(h, str)][:20]
    if focus:
        user.append("Focus examples: " + ", ".join(focus))
    sterms = _top_terms((learned.get("safe") or {}).get("terms"))
    if sterms:
        user.append("Focus words: " + ", ".join(sterms))
    if focus or sterms:
        cats = scoring.DATA.get("categoryExemplars") or {}
        if cats.get("safe"):
            user.append("Study and reference look like: " + "; ".join(cats["safe"]))
        if cats.get("distract"):
            user.append("Distractions look like: " + "; ".join(cats["distract"]))
    if history_summary:
        user.append(history_summary)
    user.append("NEW site: %s%s" % (host, path if path not in ("", "/") else ""))
    user.append("Tab title: " + ((title or "").strip()[:120] or "(none)"))
    if sample:
        user.append("Most frequent words on the page: " + ", ".join(sample["words"]))
        user.append("Page starts: " + sample["head"])
    user.append("Which category is the NEW site?")
    return [{"role": "system", "content": SYSTEM}, {"role": "user", "content": "\n".join(user)}]


class Classifier:
    def __init__(self, cfg=None, ollama=None, embedder=None, learned=None):
        self.cfg = cfg or load_config()
        self.ollama = ollama or Ollama(self.cfg)
        self.embedder = embedder
        self.learned = learned
        self.cache = Cache()
        self.history = History()
        self.lock = threading.Lock()   # one model call at a time (low power)

    def profile_path(self):
        return os.path.join(state_dir(), "distraction-profile.json")

    def load_profile(self):
        if self.learned is not None:
            return self.learned
        data = read_json(self.profile_path(), {})
        if data.get("version") != 1 or "distract" not in data:
            return scoring.empty_profile()
        return data

    def save_profile(self, profile):
        # Text and term weights only. Embedding vectors are rebuilt from the examples.
        # The cache drops only when the saved profile actually changes, so a
        # reconnect that sends the same file keeps verdicts from the last watch.
        profile = scoring.strip_vectors(profile)
        blob = json.dumps(profile)
        if len(blob) > 2_000_000:
            raise ValueError("profile too large")
        path = self.profile_path()
        previous = read_json(path, {})
        write_private_json(path, profile)
        self.learned = profile
        if previous != profile:
            self.cache.clear()

    def classify_strict(self, url, title="", patterns=(), page_text=None, ends_at_ms=None,
                        use_cache=True, exceptions=()):
        """Thorough / strict. Close only when the model is confident.

        Close only when the model says similar with confidence at or above the
        thorough close line. A clear "not similar" at the clear-no line leaves
        the tab. Anything else is unsure. An address with no title is not
        enough to close. The extension, not this helper, compares a confident
        close with the bundled MiniLM model. Below the close line that check
        does not run. A second pass uses a word-frequency sample of the page,
        never the raw text, and a remaining unsure becomes leave. A deadline,
        an Ollama error, or no model returns an error and is not cached. The
        extension then runs its own Balanced check. Uncertain and a clear no
        stay as the model's answer. keep_alive follows the watch
        when one is running, and a Thorough session also holds the model until
        idle_unload seconds after the last check.
        """
        t0 = time.time()
        res = {"url": url, "host": host_of(url or ""), "decision": "leave", "pass": 0, "level": "thorough"}

        def done(**kw):
            res.update(kw)
            res["latencyMs"] = int((time.time() - t0) * 1000)
            return res

        reason = allow_reason(url, load_user_allow())
        if reason:
            return done(source="allowlist", reason=reason)
        host = res["host"]
        if scoring.exception_covers(url, exceptions or ()) or exact_match(host, exceptions or ()):
            return done(source="exception", decision="leave", reason="on the exception list")
        if scoring.listed_host(host, patterns):
            return done(source="exact", decision="close", reason="on the watch list")
        try:
            model = self.ollama.model()
        except Exception as e:  # noqa: BLE001  Ollama down or no model. Not cached.
            return done(source="error", reason="ollama unavailable: %s" % e)
        res["model"] = model
        sample = text_sample(page_text) if page_text else None
        # Firefox puts the address in the title when the page has none.
        if scoring.title_is_address(url, title):
            title = ""
        key = cache_key(url, title)
        if use_cache:
            cached = self.cache.get(key, model)
            if cached:
                final = cached["decision"] != "uncertain" or cached.get("pass") == 2
                if final or not sample:
                    return done(source="cache", decision=cached["decision"], similar=cached.get("similar"),
                                confidence=cached.get("confidence"), category=cached.get("category", ""),
                                model=model, needText=not final, **{"pass": cached.get("pass")})
        learned = self.load_profile()
        msgs = build_messages(host, url, title, patterns, self.history.summary(), sample, learned)
        try:
            raw = self.ollama.chat(msgs, self.keep_alive_for(ends_at_ms))
        except Exception as e:  # noqa: BLE001
            return done(source="error", reason="ollama call failed: %s" % e)
        v = parse_verdict(raw)
        if not v:
            return done(source="error", reason="unparseable model reply")
        d = decide(v, self.cfg)
        p = 2 if sample else 1
        if p == 1 and d == "close" and (scoring.address_alone(url, title, None) or scoring.title_is_generic(url, title)):
            d = "uncertain"
        if p == 2 and d == "uncertain":
            d_final = "leave"
        else:
            d_final = d
        entry = {"decision": d_final if p == 2 else d, "similar": v["similar"], "confidence": v["confidence"],
                 "category": v["category"], "pass": p}
        if use_cache:
            self.cache.put(key, model, entry)
        return done(source="model", decision=entry["decision"], similar=v["similar"],
                    confidence=v["confidence"], category=v["category"], model=model,
                    **{"pass": p}, needText=(entry["decision"] == "uncertain"))

    def tiebreak(self, url, title, words, patterns, ends_at_ms):
        """Ollama only. Used when Thorough is still unsure. Words, never raw page text."""
        host = host_of(url or "") or ""
        try:
            model = self.ollama.model()
        except Exception as e:  # noqa: BLE001
            return {"source": "error", "decision": "uncertain", "reason": "ollama unavailable: %s" % e}
        sample = {"words": [w for w in (words or []) if isinstance(w, str)][:40], "head": ""} if words else None
        msgs = build_messages(host, url, title, patterns, self.history.summary(), sample, self.load_profile())
        try:
            raw = self.ollama.chat(msgs, self.keep_alive_for(ends_at_ms))
        except Exception as e:  # noqa: BLE001
            return {"source": "error", "decision": "uncertain", "reason": "ollama call failed: %s" % e}
        v = parse_verdict(raw)
        if not v:
            return {"source": "error", "decision": "uncertain", "reason": "unparseable model reply"}
        return {"source": "ollama", "decision": decide(v, self.cfg), "model": model,
                "similar": v["similar"], "confidence": v["confidence"], "category": v["category"]}

    def keep_alive_for(self, ends_at_ms):
        """Seconds to keep the model loaded: until the watch ends (+60 s), or 0 outside a watch."""
        if not ends_at_ms:
            return 0
        left = ends_at_ms / 1000.0 - time.time()
        if left <= 0:
            return 0
        return int(min(left + 60, self.cfg["max_keep_alive"]))

    def classify(self, url, title="", patterns=(), page_text=None, ends_at_ms=None, use_cache=True, level=None,
                 exceptions=()):
        """Light and Balanced stay local. Thorough uses classify_strict (Ollama)."""
        t0 = time.time()
        level = level or self.cfg.get("level") or "balanced"
        if level == "thorough":
            return self.classify_strict(url, title, patterns, page_text=page_text, ends_at_ms=ends_at_ms,
                                        use_cache=use_cache, exceptions=exceptions)
        res = {"url": url, "host": host_of(url or ""), "decision": "leave", "pass": 0, "level": level}

        def done(**kw):
            res.update(kw)
            res["latencyMs"] = int((time.time() - t0) * 1000)
            return res

        reason = allow_reason(url, load_user_allow())
        if reason:
            return done(source="allowlist", reason=reason)
        host = res["host"]
        if scoring.exception_covers(url, exceptions or ()) or exact_match(host, exceptions or ()):
            return done(source="exception", decision="leave", reason="on the exception list")
        if scoring.listed_host(host, patterns):
            return done(source="exact", decision="close", reason="on the watch list")
        sample = text_sample(page_text) if page_text else None
        words = sample["words"] if sample else None
        if scoring.title_is_address(url, title):
            title = ""
        key = cache_key(url, title)
        embed_ready = False
        vector = None
        learned = self.load_profile()
        proto = None
        if level != "light" and self.embedder:
            try:
                vector = self.embedder(scoring.candidate_text(url, title, words))
                embed_ready = vector is not None
                if embed_ready:
                    proto = {"distract": [], "safe": []}
                    spec = scoring.exemplar_spec(patterns, learned)
                    for side in ("distract", "safe"):
                        for item in spec[side]:
                            v = item.get("vector") or self.embedder(item["text"])
                            if v:
                                proto[side].append(v)
            except Exception:  # noqa: BLE001
                embed_ready = False
                vector = None
                proto = None
        backend = "embedding" if embed_ready else "tfidf"
        if use_cache:
            cached = self.cache.get(key, backend)
            if cached:
                final = cached["decision"] != "uncertain" or cached.get("pass") == 2
                if final or not words:
                    out = dict(source="cache", decision=cached["decision"], backend=backend,
                               distract=cached.get("distract"), safe=cached.get("safe"),
                               needText=not final, **{"pass": cached.get("pass")})
                    return done(**out)
        local = scoring.judge(url, title or "", patterns, words=words, learned=learned,
                              level=level, vector=vector, proto=proto, embed_ready=embed_ready, cfg=self.cfg,
                              extra_allow=load_user_allow())
        decision = local["decision"]
        source = local.get("source") or backend
        extra = {}
        if local.get("tiebreak"):
            tb = self.tiebreak(url, title, words, patterns, ends_at_ms)
            if tb.get("source") == "error":
                extra["fallback"] = "balanced"
                extra["fallbackReason"] = tb.get("reason")
            else:
                decision = tb["decision"]
                source = "ollama"
                backend = "ollama:" + str(tb.get("model") or "")
                extra.update(model=tb.get("model"), similar=tb.get("similar"),
                             confidence=tb.get("confidence"), category=tb.get("category", ""))
        if decision == "uncertain" and words:
            decision = "leave"
            local["needText"] = False
        p = 2 if words else local.get("pass") or 1
        if use_cache and source != "error":
            self.cache.put(key, backend, {
                "decision": decision, "pass": p, "backend": backend,
                "distract": local.get("distract"), "safe": local.get("safe"),
            })
        return done(source=source, decision=decision, backend=local.get("backend") or backend,
                    distract=local.get("distract"), safe=local.get("safe"), margin=local.get("margin"),
                    needText=bool(local.get("needText") and decision == "uncertain"), **{"pass": p}, **extra)
