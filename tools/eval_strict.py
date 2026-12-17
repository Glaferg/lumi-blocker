#!/usr/bin/env python3
"""Eval the Thorough (strict) Ollama check on the labeled set.

Uses a live Ollama when one is reachable and a model is installed.
Otherwise scores the same rows through the real classify_strict path with
scripted category replies, and says so. Prints precision, recall, and latency.
"""
import json
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "host"))
import similar as S  # noqa: E402

CATCH = {
    "https://www.fimfiction.net/story/1": "Chapter 14 Worm fanfiction stories kudos bookmarks",
    "https://forums.spacebattles.com/threads/1": "SpaceBattles creative writing chapters fanfiction stories",
    "https://www.scribblehub.com/series/1": "Scribble Hub web fiction chapters stories fandom",
    "https://9gag.com/gag/1": "9GAG funny memes image macros jokes humor gifs",
    "https://character.ai/chat/1": "Character AI chatbot roleplay companion fictional characters",
    "https://janitorai.com/characters/1": "Janitor AI character chat roleplay companion",
    "https://www.webtoons.com/en/1": "WEBTOON webcomic manga comic reader chapters",
    "https://mangadex.org/title/1": "MangaDex manga comics reader chapters",
}
LEAVE = {
    "https://www.pepperdine.edu/": "Pepperdine University courses",
    "https://arxiv.org/abs/1": "arXiv physics paper",
    "https://www.physicsclassroom.com/class/circuits": "The Physics Classroom circuits electricity voltage homework",
    "https://www.chase.com/": "Chase banking account checking",
    "https://www.apple.com/iphone": "Apple store iPhone Mac",
    "https://www.nytimes.com/": "The New York Times newspaper journalism",
    "https://ncatlab.org/nlab/show/HomePage": "nLab category theory mathematics",
    "https://www.falstad.com/circuit/": "Falstad circuit simulator applet physics",
}
# Scripted replies for the hosts that are not on the allowlist. These are the
# categories the strict prompt asks for. They exercise 0.8 / 0.7, not a live model.
SCRIPTED = {
    "fimfiction.net": {"category": "fanfiction or web fiction", "confidence": 0.91},
    "forums.spacebattles.com": {"category": "fanfiction or web fiction", "confidence": 0.88},
    "scribblehub.com": {"category": "fanfiction or web fiction", "confidence": 0.9},
    "9gag.com": {"category": "memes or humor", "confidence": 0.95},
    "character.ai": {"category": "social or roleplay AI chat", "confidence": 0.92},
    "janitorai.com": {"category": "social or roleplay AI chat", "confidence": 0.9},
    "webtoons.com": {"category": "webcomic or manga", "confidence": 0.86},
    "mangadex.org": {"category": "webcomic or manga", "confidence": 0.84},
    "physicsclassroom.com": {"category": "science or math learning", "confidence": 0.93},
    "chase.com": {"category": "banking or finance", "confidence": 0.9},
    "apple.com": {"category": "shopping", "confidence": 0.85},
    "nytimes.com": {"category": "general news", "confidence": 0.8},
    "ncatlab.org": {"category": "science or math learning", "confidence": 0.88},
    "falstad.com": {"category": "science or math learning", "confidence": 0.91},
}


def live_ollama():
    cfg = S.load_config()
    cfg["level"] = "thorough"
    try:
        name = S.Ollama(cfg).model()
    except Exception as e:  # noqa: BLE001
        return None, str(e)
    return name, None


class Scripted:
    def __init__(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        import threading
        outer = self
        self.calls = 0

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, obj):
                b = json.dumps(obj).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(b)))
                self.end_headers()
                self.wfile.write(b)

            def do_GET(self):
                if self.path == "/api/tags":
                    self._send({"models": [{"name": "gemma3:4b"}]})
                elif self.path == "/api/ps":
                    self._send({"models": []})
                else:
                    self.send_error(404)

            def do_POST(self):
                n = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(n) or b"{}")
                if self.path == "/api/generate":
                    self._send({"done": True})
                    return
                outer.calls += 1
                user = body["messages"][-1]["content"]
                host = user.split("NEW site: ", 1)[-1].split("\n", 1)[0].split("/")[0]
                v = SCRIPTED.get(host) or {"category": "other or unsure", "confidence": 0.2}
                self._send({"message": {"content": json.dumps(v)}})

        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = "http://127.0.0.1:%d" % self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def close(self):
        self.srv.shutdown()


def score(rows):
    tp = fp = fn = tn = 0
    for row in rows:
        closed = row["decision"] == "close"
        if row["label"] == "catch":
            if closed:
                tp += 1
            else:
                fn += 1
        elif closed:
            fp += 1
        else:
            tn += 1
    prec = tp / (tp + fp) if tp + fp else 1
    rec = tp / (tp + fn) if tp + fn else 1
    lats = [r["latencyMs"] for r in rows if "latencyMs" in r]
    return {
        "tp": tp, "fp": fp, "fn": fn, "tn": tn,
        "precision": prec, "recall": rec,
        "latencyMsMean": int(sum(lats) / len(lats)) if lats else None,
        "latencyMsMax": max(lats) if lats else None,
    }


def run(clf, model):
    rows = []
    patterns = ["reddit.com", "archiveofourown.org"]
    ends = time.time() * 1000 + 30 * 60000
    for url, title in CATCH.items():
        r = clf.classify(url, title, patterns, ends_at_ms=ends, level="thorough")
        rows.append({"url": url, "label": "catch", "decision": r["decision"], "source": r.get("source"),
                     "latencyMs": r.get("latencyMs"), "category": r.get("category"), "confidence": r.get("confidence")})
    for url, title in LEAVE.items():
        r = clf.classify(url, title, patterns, ends_at_ms=ends, level="thorough")
        rows.append({"url": url, "label": "leave", "decision": r["decision"], "source": r.get("source"),
                     "latencyMs": r.get("latencyMs"), "category": r.get("category"), "confidence": r.get("confidence")})
    stats = score(rows)
    stats["model"] = model
    return {"backend": "thorough", "stats": stats, "rows": rows}


def main():
    name, err = (None, "skipped") if os.environ.get("STRICT_EVAL_SCRIPTED") else live_ollama()
    if name and not os.environ.get("STRICT_EVAL_SCRIPTED"):
        cfg = S.load_config()
        cfg["level"] = "thorough"
        cfg["model"] = name
        out = run(S.Classifier(cfg), name)
        out["live"] = True
    else:
        mock = Scripted()
        try:
            cfg = dict(S.DEFAULTS, ollama_url=mock.url, level="thorough", model="gemma3:4b", timeout=5)
            out = run(S.Classifier(cfg), "gemma3:4b")
            out["live"] = False
            out["note"] = "Ollama was not used. Replies are scripted categories through classify_strict. " + str(err)
        finally:
            mock.close()
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
