"""TF-IDF scoring and the local distraction profile.

Mirrors extension/similar-logic.js. Page text becomes term weights or a
centroid and is not kept. No network and no ONNX import here.
"""
import json
import math
import os
import re
import urllib.parse

_HERE = os.path.dirname(os.path.abspath(__file__))
_PROFILE = os.path.join(_HERE, "..", "extension", "profile.json")
with open(_PROFILE, encoding="utf-8") as _f:
    DATA = json.load(_f)

TOKEN_RE = re.compile(r"[a-z0-9]{2,}")
STOP = set(DATA.get("stopwords") or [])
GENERIC = set(DATA.get("genericTerms") or [])
MILD_WEIGHT = float(DATA.get("mildWeight") or 0.35)
MARK_WEIGHT = 1.0
MAX_TERMS = 400
MAX_SIGNALS = 200
MIN_SIGHTINGS = 2
MIN_TERMS_ON_PAGE = 2


def stem(w):
    if len(w) > 4 and w.endswith("ies"):
        return w[:-3] + "y"
    if len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
        return w[:-1]
    return w


def tokenize(text):
    out = []
    if not text:
        return out
    for raw in TOKEN_RE.findall(str(text).lower()):
        w = stem(raw)
        if len(w) < 2 or raw in STOP or w in STOP:
            continue
        out.append(w)
    return out


def host_of(url):
    try:
        u = urllib.parse.urlsplit(url if "://" in str(url) else "http://" + str(url))
    except ValueError:
        return None
    if u.scheme not in ("http", "https"):
        return None
    h = (u.hostname or "").lower().rstrip(".")
    if h.startswith("www."):
        h = h[4:]
    return h or None


def search_query(url):
    try:
        u = urllib.parse.urlsplit(url)
        qs = urllib.parse.parse_qs(u.query)
    except ValueError:
        return None
    for k in ("q", "query", "search", "s", "search_query", "keywords", "tags", "work_search[query]", "p", "text", "wd"):
        v = qs.get(k)
        if v and v[0].strip():
            return v[0].strip()[:200]
    return None



def _norm_phrase(s):
    return re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip()


def _edits_at_most_1(a, b):
    if a == b:
        return True
    la, lb = len(a), len(b)
    if abs(la - lb) > 1:
        return False
    if la > lb:
        return _edits_at_most_1(b, a)
    if la == lb:
        diffs = 0
        i = 0
        while i < la:
            if a[i] != b[i]:
                if i + 1 < la and a[i] == b[i + 1] and a[i + 1] == b[i] and a[i + 2:] == b[i + 2:]:
                    return True
                diffs += 1
                if diffs > 1:
                    return False
            i += 1
        return diffs <= 1
    i = j = used = 0
    while i < la and j < lb:
        if a[i] == b[j]:
            i += 1
            j += 1
            continue
        used += 1
        if used > 1:
            return False
        j += 1
    return True


def typo_token(a, b):
    if not a or not b:
        return False
    if a == b:
        return True
    lo, hi = (a, b) if len(a) <= len(b) else (b, a)
    if len(lo) >= 4 and hi.startswith(lo) and len(hi) - len(lo) <= 4:
        return True
    return min(len(a), len(b)) >= 5 and _edits_at_most_1(a, b)


def typo_near(query, keyword):
    q, kw = _norm_phrase(query), _norm_phrase(keyword)
    if not q or not kw:
        return False
    if q == kw:
        return True
    lo, hi = (q, kw) if len(q) <= len(kw) else (kw, q)
    if len(lo) >= 4 and hi.startswith(lo) and len(hi) - len(lo) <= 5:
        return True
    qt = [t for t in q.split() if t]
    kt = [t for t in kw.split() if t]
    if len(qt) >= 2 and len(kt) >= 2 and _edits_at_most_1(q, kw):
        return True
    if len(qt) == len(kt) and qt:
        exact = near = 0
        for i, t in enumerate(qt):
            if t == kt[i]:
                exact += 1
                continue
            if typo_token(t, kt[i]):
                near += 1
            else:
                return False
        return near == 0 or (near <= 1 and exact >= len(qt) - 1)
    if abs(len(qt) - len(kt)) == 1 and max(len(qt), len(kt)) >= 3:
        longer, shorter = (qt, kt) if len(qt) > len(kt) else (kt, qt)
        i = j = skip = 0
        while i < len(shorter) and j < len(longer):
            if typo_token(shorter[i], longer[j]):
                i += 1
                j += 1
                continue
            skip += 1
            if skip > 1:
                return False
            j += 1
        return i == len(shorter) and skip <= 1
    if len(qt) == 1 and len(kt) == 1:
        return typo_token(q, kw)
    return False


def _phrase_in(hay, needle):
    h = " " + _norm_phrase(hay) + " "
    n = " " + _norm_phrase(needle) + " "
    return bool(n.strip()) and n in h


def corrected_query(text):
    if not text:
        return None
    s = re.sub(r"<[^>]+>", " ", str(text))
    s = re.sub(r"\s+", " ", s).strip()
    # 1.9.1.9: live DuckDuckGo puts "Search only for ..." right after the
    # correction with no full stop. Keep in step with similar-logic.js.
    stop = r"(?=\.\s|\.?\s*(?:search (?:only|instead) for|do you want results only for|did you mean)\b|\s+\(|\?|$)"
    pats = [
        r"including results for[:\s]+(.+?)" + stop,
        r"showing results for[:\s]+(.+?)" + stop,
        r"did you mean[:\s]+(.+?)(?:\?|$)",
    ]
    for pat in pats:
        m = re.search(pat, s, re.I)
        if not m or not m.group(1):
            continue
        c = re.sub(r'^["\u201c]|["\u201d.]$', "", m.group(1).strip()).strip()
        if len(c) < 2:
            continue
        if len(c) > 80 or len(c.split()) > 8:
            return None
        return c
    return None


def keyword_hits(url, title="", text=None, words=None, keywords=None):
    kws = [_norm_phrase(k) for k in (keywords or []) if len(_norm_phrase(k)) >= 3]
    if not kws:
        return False
    q = search_query(url) or ""
    # Typed query and a DDG-style correction line only; never result snippets or the raw title.
    corr = corrected_query(text) or corrected_query(title)
    fields = [f for f in (q, corr) if f]
    if not fields:
        return False
    for kw in kws:
        multi = " " in kw
        for f in fields:
            if typo_near(f, kw):
                return True
            if multi and _phrase_in(f, kw):
                return True
    return False



# Shortened / typo queries matched against learned distraction titles and terms.
# Not Cold Turkey keywords. History search queries are not used as phrases:
# they include wrongly closed academic searches.
_STOP = frozenset({
    "a", "an", "the", "and", "or", "of", "to", "in", "on", "for", "at", "by",
    "is", "it", "with", "from", "as", "be", "this", "that", "my", "your",
})
_SKIP_TITLE = (
    "blocked by cold turkey", "just a moment", "checking your browser",
    "attention required", "please wait",
)


def _tokens(text):
    raw = re.findall(r"[a-z0-9]+", (text or "").lower())
    return raw


def _content_tokens(text):
    return [t for t in _tokens(text) if t not in _STOP and len(t) >= 2]


def _token_fit(qtok, ptok, *, last=False, exact_prior=0):
    """Query token vs one phrase token: exact, truncation, or typo.

    Directional: the query is trying to say the phrase token. A longer
    dictionary word is not a typo of a shorter one (photon is not photo).
    """
    if not qtok or not ptok:
        return False
    if qtok == ptok:
        return True
    if ptok.startswith(qtok) and len(qtok) >= 3:
        return True
    # "my little po" -> pony: short last token after at least one exact hit.
    if last and exact_prior >= 1 and len(qtok) >= 2 and len(ptok) >= 4 and ptok.startswith(qtok):
        return True
    if qtok.startswith(ptok) and qtok != ptok:
        return False
    return min(len(qtok), len(ptok)) >= 5 and _edits_at_most_1(qtok, ptok)


def _phrase_from_slug(text):
    s = re.sub(r"[._/|#]+", "-", str(text or "").lower())
    s = s.replace("-", " ")
    s = re.sub(r"\s+", " ", s).strip()
    return s


def known_distract_phrases(history=None, learned=None):
    """Multi-word titles and slugs from non-search caught hosts, plus multi-word distract terms."""
    phrases = []
    seen = set()

    def add(text):
        s = re.sub(r"\s+", " ", str(text or "").strip().lower())
        if not s or s in seen:
            return
        if any(b in s for b in _SKIP_TITLE):
            return
        # Drop "at duckduckgo" tails and bare host-only strings.
        s = re.sub(r"\s+at duckduckgo$", "", s)
        if "." in s and " " not in s:
            s = _phrase_from_slug(s)
        if " " not in s and "-" in str(text or ""):
            s = _phrase_from_slug(text)
        toks = _content_tokens(s)
        if len(toks) < 2:
            return
        seen.add(s)
        phrases.append(" ".join(toks) if toks else s)

    learned = learned or {}
    for term, _w in ((learned.get("distract") or {}).get("terms") or {}).items():
        if isinstance(term, str) and " " in term.strip():
            add(term)
    history = history or {}
    for host, rec in (history.get("caught") or {}).items():
        h = _bare(host)
        if _search_host(h):
            continue
        add(_phrase_from_slug(h))
        for title in rec.get("titles") or []:
            if not isinstance(title, str):
                continue
            add(title)
            # Path slugs inside a pasted URL title.
            if "/" in title:
                for part in re.split(r"[/?=&]", title):
                    if "-" in part and len(part) >= 8:
                        add(_phrase_from_slug(part))
    return phrases
def _align_phrase(qt, pt):
    """True if all query tokens align in order with a consecutive span of phrase tokens."""
    if len(qt) < 2 or len(pt) < 2:
        return False
    for start in range(0, len(pt) - len(qt) + 1):
        exact = 0
        ok = True
        for i, qtok in enumerate(qt):
            ptok = pt[start + i]
            last = i == len(qt) - 1
            if qtok == ptok:
                exact += 1
            if not _token_fit(qtok, ptok, last=last, exact_prior=exact if last else 0):
                ok = False
                break
        if ok:
            return True
    return False
def shorthand_hits(query, history=None, learned=None):
    """Prefix/fuzzy match of a search query to a whole learned distraction phrase or title.

    Tokens must align contiguously and in order. There is no bag-of-tokens
    membership check. Requires two or more content tokens and at least six
    letters in those tokens. Does not use Cold Turkey keywords or raw
    caught-search query history (those lists mix study and distract).
    """
    qt = _content_tokens(query or "")
    if len(qt) < 2 or sum(len(t) for t in qt) < 6:
        return False
    phrases = known_distract_phrases(history, learned)
    for ph in phrases:
        pt = _content_tokens(ph)
        if _align_phrase(qt, pt):
            return True
    return False


def typo_prefix_hit(query, history=None, learned=None):
    """1.9.1.9: one cut-off word ("spla") that starts the first word of a phrase he was caught on.

    Only a tie-breaker after the page-text pass came back unsure: at least
    four letters, at least half of the phrase word (six letters or more),
    and not a number.
    """
    qt = _content_tokens(query or "")
    if len(qt) != 1:
        return False
    q = qt[0]
    if len(q) < 4 or q.isdigit():
        return False
    for ph in known_distract_phrases(history, learned):
        pt = _content_tokens(ph)
        if not pt:
            continue
        w = pt[0]
        if len(w) >= 6 and w != q and w.startswith(q) and 2 * len(q) >= len(w):
            return True
    return False


def typo_prefix_hit_url(url, history=None, learned=None):
    q = search_query(url)
    return bool(q) and typo_prefix_hit(q, history=history, learned=learned)


def shorthand_hits_url(url, history=None, learned=None):
    q = search_query(url)
    if not q:
        return False
    return shorthand_hits(q, history=history, learned=learned)


def _suffix(host, suffixes):
    return any(host == s or host.endswith("." + s) for s in suffixes)


def _wiki_home(url, host):
    """Wikipedia's own front door, not an article. A Special page with a query is judged."""
    if host != "wikipedia.org" and not str(host).endswith(".wikipedia.org"):
        return False
    try:
        path = urllib.parse.urlsplit(url).path or "/"
    except ValueError:
        return False
    bare = path.rstrip("/") or "/"
    low = bare.lower()
    if low in ("/", "/wiki/main_page"):
        return True
    if low.startswith("/wiki/special:") and not search_query(url):
        return True
    return False


def _search_host(host):
    hosts = DATA.get("searchHosts") or []
    if any(host == s for s in hosts):
        return True
    # html. and lite. duckduckgo.com are the same engine. scholar.google.com is not.
    return host.endswith(".duckduckgo.com")


def _search_home(url):
    """Bare search-engine home, including html and lite. A query is judged."""
    if search_query(url):
        return False
    try:
        path = (urllib.parse.urlsplit(url).path or "/").lower()
    except ValueError:
        return False
    if len(path) > 1:
        path = path.rstrip("/")
    return path in ("/", "/search", "/html", "/lite", "/sp/search", "/do/search")


def _search_path(url, short=False):
    """Conventional search paths. /s is only a search path when short=True
    (used with a query). Bare /s on an ordinary host is not a search home
    (fanfiction.net/s/1, test paths like /s)."""
    try:
        path = (urllib.parse.urlsplit(url).path or "/").lower()
    except ValueError:
        return False
    if len(path) > 1:
        path = path.rstrip("/")
    names = ("/search", "/results") + (("/s",) if short else ())
    return path in names or path.startswith(tuple(n + "/" for n in names))


def _search_subdomain(host):
    h = str(host or "").lower()
    return h == "search" or h.startswith("search.")


def looks_like_search_results(url):
    """Conservative: query plus a search path or search. host. Not bare ?q= on a random site."""
    if not search_query(url):
        return False
    h = host_of(url)
    if not h:
        return False
    return _search_subdomain(h) or _search_path(url, short=True)


def looks_like_search_home(url):
    if search_query(url):
        return False
    h = host_of(url)
    if not h:
        return False
    return _search_subdomain(h) or _search_path(url)


def allow_reason(url, extra=()):
    if not isinstance(url, str):
        return "not a url"
    low = url.strip().lower()
    if not (low.startswith("http://") or low.startswith("https://")):
        return "not a web page"
    h = host_of(url)
    if not h:
        return "no host"
    if h in ("localhost",) or h.endswith(".localhost") or h.endswith(".local") or ":" in h or h.startswith("["):
        return "local"
    if re.fullmatch(r"\d{1,3}(\.\d{1,3}){3}", h):
        return "local"
    if "coldturkey" in h or "cold-turkey" in h:
        return "cold turkey"
    if is_auth_host(h):
        return "allowlist"
    if _suffix(h, DATA.get("chatHosts") or []):
        return "ai chat"
    if _path_allow(url, DATA.get("chatPaths") or []):
        return "ai chat"
    if _wiki_home(url, h):
        return "wiki home"
    check_search = DATA.get("searchResultsCheckOn", True) is not False
    if _search_host(h) and _search_home(url):
        return "search home"
    if _search_host(h) and search_query(url):
        return None if check_search else "search results"
    suffixes = list(DATA.get("allowSuffixes") or []) + list(extra or [])
    if _suffix(h, suffixes):
        return "allowlist"
    if _path_allow(url, DATA.get("allowPaths") or []):
        return "allowlist"
    if re.search(r"(^|\.)(canvas|moodle|blackboard|brightspace|lms|courses?)\.", h):
        return "allowlist (lms)"
    if looks_like_search_home(url):
        return "search home"
    if looks_like_search_results(url):
        return None if check_search else "search results"
    return None


def _path_allow(url, paths):
    """A listed path, not the whole host. x.com/i/grok stays open; x.com does not."""
    h = host_of(url)
    if not h:
        return False
    try:
        parts = urllib.parse.urlsplit(url)
    except ValueError:
        return False
    path = (parts.path or "/").lower()
    if len(path) > 1:
        path = path.rstrip("/")
    key = h + path
    for raw in paths or []:
        s = str(raw or "").strip().lower()
        if s.startswith("www."):
            s = s[4:]
        i = s.find("/")
        if i < 0:
            continue
        pp = s[i:].rstrip("/") or "/"
        full = s[:i] + pp
        if key == full or key.startswith(full + "/"):
            return True
    return False


def exact_match(host, patterns):
    return bool(host) and any(host == p or host.endswith("." + p) for p in patterns or [])


def _bare(host):
    h = (host or "").lower().rstrip(".")
    return h[4:] if h.startswith("www.") else h


def _pattern_parts(p):
    s = _bare(str(p or ""))
    i = s.find("/")
    if i < 0:
        return s, ""
    path = s[i:].rstrip("/") or "/"
    return s[:i], path


def listed_host(host, patterns):
    """Instant list match: this host, www, and every other subdomain.

    A pattern with a path is not a whole-site rule. Sign-in hosts are
    refused in allow_reason before a close uses this.
    """
    h = _bare(host)
    if not h:
        return False
    for p in patterns or []:
        b, path = _pattern_parts(p)
        if path or not b:
            continue
        if h == b or h.endswith("." + b):
            return True
    return False


_SCOPE_SUFFIX = {
    "co.uk", "org.uk", "ac.uk", "gov.uk", "co.jp", "ne.jp", "or.jp", "ac.jp",
    "com.au", "net.au", "org.au", "edu.au", "co.nz", "org.nz", "com.br", "com.mx",
    "co.kr", "com.tr", "co.za", "com.sg", "com.hk", "co.in", "com.cn", "com.tw",
    "com.ar", "co.il", "com.ua", "github.io", "blogspot.com", "pages.dev", "netlify.app",
}
_IDENT_PARAMS = ("v", "list", "q", "query", "search_query", "search", "p", "text", "wd")
_BARE_SECTIONS = {"/watch", "/search", "/results", "/playlist", "/embed"}


def _registrable(host):
    h = _bare(host)
    if not h or "." not in h:
        return h or None
    parts = h.split(".")
    last2 = ".".join(parts[-2:])
    if last2 in _SCOPE_SUFFIX and len(parts) >= 3:
        return ".".join(parts[-3:])
    return last2


def _scope_label(host):
    """Full host for Stack Exchange, Google, and wiki language editions. Else the registrable domain."""
    h = _bare(host)
    reg = _registrable(h)
    if reg in ("stackexchange.com", "google.com", "wikipedia.org", "wiktionary.org", "wikibooks.org"):
        return h
    return reg


def page_scope_key(url):
    """One video or search on a mixed-use site. A bare /watch or /search is not a page.

    Keep in step with similar-logic.js pageScopeKey.
    """
    try:
        u = urllib.parse.urlsplit(url or "")
    except ValueError:
        return None
    host = _bare(u.hostname or "")
    reg = _scope_label(host)
    if not reg:
        return None
    path = (u.path or "/").lower()
    if len(path) > 1:
        path = path.rstrip("/")
    try:
        qs = urllib.parse.parse_qs(u.query, keep_blank_values=False)
    except ValueError:
        qs = {}
    ident = None
    for name in _IDENT_PARAMS:
        vals = qs.get(name)
        if vals and str(vals[0]).strip():
            ident = name + "=" + str(vals[0]).strip().lower()[:180]
            break
    if ident:
        return reg + ("" if path == "/" else path) + "?" + ident
    if path == "/" or path in _BARE_SECTIONS:
        return None
    return reg + path


def page_scope_keys(url):
    """Current key plus the older registrable-domain form."""
    full = page_scope_key(url)
    if not full:
        return []
    host = host_of(url or "")
    reg = _registrable(host)
    keys = [full]
    if host and reg and host != reg and full.startswith(host):
        legacy = reg + full[len(host):]
        if legacy != full:
            keys.append(legacy)
    return keys


def listed_url(url, patterns):
    """Host rule, a path prefix, or one identifying query (youtube.com/watch?v=9)."""
    keys = page_scope_keys(url)
    if keys:
        for p in patterns or []:
            raw = str(p or "").strip().lower()
            if raw.startswith("www."):
                raw = raw[4:]
            if raw in keys:
                return True
    host = host_of(url or "")
    if listed_host(host, patterns):
        return True
    if not host:
        return False
    try:
        path = urllib.parse.urlsplit(url).path or "/"
    except ValueError:
        return False
    if len(path) > 1:
        path = path.rstrip("/")
    h = _bare(host)
    for p in patterns or []:
        ph, pp = _pattern_parts(p)
        if not pp or not ph:
            continue
        if not (h == ph or h.endswith("." + ph)):
            continue
        if path == pp or path.startswith(pp + "/"):
            return True
    return False


def is_interstitial(url, title):
    """Challenge and blocker pages are not the site behind them."""
    t = re.sub(r"\s+", " ", (title or "").strip().lower())
    if not t:
        return False
    if "blocked by cold turkey" in t:
        return True
    if "just a moment" in t and len(t) < 80:
        return True
    if "checking your browser" in t:
        return True
    if "attention required" in t and "cloudflare" in t:
        return True
    return t in {"please wait...", "please wait", "one moment...", "redirecting..."}


def is_auth_host(host):
    """Sign-in and SSO hosts. Keep in step with the JS isAuthHost helpers."""
    h = _bare(host)
    if not h or "." not in h:
        return False
    label = h.split(".", 1)[0]
    if re.fullmatch(r"accounts|account|login|signin|signon|logon|auth|sso|idp|oauth|cas|duo|appleid", label):
        return True
    if h == "duosecurity.com" or h.endswith(".duosecurity.com"):
        return True
    return h == "id.apple.com"


def exception_covers(url, exceptions):
    """A host exception covers that host. A host/path or host?q= exception covers that page only.

    A bare search-engine host (duckduckgo.com, google.com, …) never covers
    other searches on that engine. Ctrl+Alt+S greylists one query page.
    Existing bare-engine entries are left in the list; they are just not
    treated as a whole-engine allow.
    """
    try:
        u = urllib.parse.urlsplit(url or "")
    except ValueError:
        return False
    if u.scheme not in ("http", "https"):
        return False
    host = _bare(u.hostname or "")
    path = u.path or "/"
    if len(path) > 1:
        path = path.rstrip("/")
    search_page = bool(search_query(url) and _search_host(host))
    keys = [k.lower() for k in page_scope_keys(url)]
    for raw in exceptions or []:
        ex = str(raw or "").strip().lower()
        if ex.startswith("www."):
            ex = ex[4:]
        if not ex:
            continue
        if "?" in ex:
            if ex in keys:
                return True
            continue
        slash = ex.find("/")
        if slash < 0:
            if search_page and _search_host(ex):
                continue
            if host == ex or host.endswith("." + ex):
                return True
            continue
        eh = _bare(ex[:slash])
        ep = ex[slash:].rstrip("/") or "/"
        if host == eh and path == ep:
            return True
    return False


def page_exception(url):
    """Host plus path, no query. The page 'Not a distraction' keeps open."""
    try:
        u = urllib.parse.urlsplit(url or "")
    except ValueError:
        return None
    if u.scheme not in ("http", "https"):
        return None
    host = _bare(u.hostname or "")
    if not host or "." not in host:
        return None
    path = u.path or "/"
    if len(path) > 1:
        path = path.rstrip("/")
    if not path.startswith("/"):
        path = "/" + path
    return host + path


def family_ids(patterns):
    ids = []
    fams = DATA.get("families") or {}
    for pattern in patterns or []:
        for fid, fam in fams.items():
            if fid in ids:
                continue
            hosts = fam.get("hosts") or []
            if any(pattern == h or pattern.endswith("." + h) or h.endswith("." + pattern) or h == pattern for h in hosts):
                ids.append(fid)
    return ids


def term_weights(text):
    toks = tokenize(text)
    counts = {}
    for t in toks:
        counts[t] = counts.get(t, 0) + 1
    n = float(len(toks) or 1)
    return {t: c / n for t, c in counts.items()}


def tf_from_weights(weights):
    s = sum(weights.values()) if weights else 0
    if s <= 0:
        return None
    return {t: v / s for t, v in weights.items()}


def term_gain(weight):
    w = float(weight or 0)
    return 1 - math.exp(-w / 2) if w > 0 else 0.0


def _eligible(side):
    """Learned words count only after they have been seen more than once."""
    hits = (side or {}).get("termHits") or {}
    terms = (side or {}).get("terms") or {}
    return {t: w for t, w in terms.items()
            if w and w > 0 and hits.get(t, 0) >= MIN_SIGHTINGS and t not in GENERIC and t not in STOP}


def _overlap(elig, text):
    toks = set(tokenize(text or ""))
    return sum(1 for t in elig if t in toks)


def _learned_doc(side, text):
    """The learned bag counts only when at least two of its words are on the page."""
    if not side or not side.get("weight", 0):
        return None
    elig = _eligible(side)
    if _overlap(elig, text) < MIN_TERMS_ON_PAGE:
        return None
    tf = tf_from_weights(elig)
    if not tf:
        return None
    return {"tf": tf, "learned": True, "weight": side["weight"]}


def _docs(patterns, learned, keywords, text=""):
    docs = [{"tf": term_weights(DATA["families"][i]["blurb"]), "learned": False} for i in family_ids(patterns)]
    if keywords:
        docs.append({"tf": term_weights(" ".join(keywords)), "learned": False})
    learned_doc = _learned_doc((learned or {}).get("distract") or {}, text)
    if learned_doc:
        docs.append(learned_doc)
    return docs


def _safe_docs(learned, text=""):
    docs = [{"tf": term_weights(doc), "learned": False} for doc in DATA.get("safeDocs") or []]
    learned_doc = _learned_doc((learned or {}).get("safe") or {}, text)
    if learned_doc:
        docs.append(learned_doc)
    return docs


def _idf(bags):
    n = len(bags)
    df = {}
    for tf in bags:
        for t in tf:
            df[t] = df.get(t, 0) + 1
    return {t: math.log((1 + n) / (1 + d)) + 1 for t, d in df.items()}


def _apply(tf, idf):
    return {t: w * idf.get(t, 0) for t, w in tf.items()}


def _cosine(a, b):
    dot = na = nb = 0.0
    for t, v in a.items():
        na += v * v
        if t in b:
            dot += v * b[t]
    for v in b.values():
        nb += v * v
    if na <= 0 or nb <= 0:
        return 0.0
    return dot / math.sqrt(na * nb)


def profile_strength(weight):
    return 1 - math.exp(-weight) if weight and weight > 0 else 0.0


def title_is_address(url, title):
    """True when the tab has no real title.

    Firefox fills an empty <title> with the address, scheme stripped
    (``memes.test:8777/bare.html``). That is still just the address.
    """
    t = (title or "").strip().lower().rstrip("/")
    if not t:
        return True
    raw = (url or "").strip().lower().rstrip("/")
    if not raw:
        return False
    rest = re.sub(r"^[a-z][a-z0-9+.-]*://", "", raw)
    host = rest.split("/", 1)[0]
    path = rest[len(host):]
    host_no_port = re.sub(r":\d+$", "", host)
    return t in {raw, rest, host, host_no_port, host_no_port + path}


def candidate_text(url, title, words):
    parts = []
    q = search_query(url) if url else None
    if q:
        parts.append(q)
    elif url:
        h = host_of(url)
        if h:
            parts.append(re.sub(r"[.\-]+", " ", h))
    if title and not title_is_address(url, title):
        parts.append(title)
    if words:
        parts.append(" ".join(words))
    return " ".join(parts)


def address_alone(url, title, words):
    return not search_query(url or "") and title_is_address(url, title) and not words


def title_is_generic(url, title):
    """A title that is only Home, Welcome, or the address itself."""
    if title_is_address(url, title):
        return True
    t = (title or "").strip().lower()
    first = re.split(r"[|\-–—:]", t, maxsplit=1)[0].strip()
    return first in {"home", "index", "welcome", "untitled"}


def title_is_brand(url, title):
    """The title is only the site's own name, with no other words."""
    if title_is_address(url, title):
        return False
    host = host_of(url or "")
    if not host:
        return False
    label = re.sub(r"[^a-z0-9]", "", host.split(".")[0])
    if len(label) < 2:
        return False
    words = re.findall(r"[a-z0-9]+", (title or "").lower())
    if not words:
        return False
    return "".join(words) == label


def fandom_brand(title):
    """A title whose last segment is Fandom, such as 'Modding API reference | Fandom'."""
    parts = re.split(r"[|\-–—]", (title or "").lower())
    last = re.sub(r"\s+", " ", re.sub(r"[^a-z0-9 ]", " ", parts[-1] if parts else "")).strip()
    return last in {"fandom", "fandom wiki"}


_STUDY_WORDS = {
    "lecture", "homework", "syllabus", "textbook", "assignment", "coursework",
    "laboratory", "dissertation", "equation", "proof", "theorem", "lemma",
    "calculus", "algebra", "geometry", "mathematics", "topology", "homotopy",
    "physics", "chemistry", "voltage", "circuit", "quantum", "hypothesis",
    "experiment", "integral", "derivative", "matrix", "polynomial", "logarithm",
    "binomial", "eigenvalue", "differential", "factorial", "citation", "vector",
}
_REFERENCE_HOSTS = (
    "vimtricks.wiki", "vimhelp.org", "kaggle.com", "devdocs.io",
    "developer.mozilla.org", "numpy.org", "scipy.org", "matplotlib.org",
    "sympy.org", "pytorch.org", "tensorflow.org", "scikit-learn.org",
    "pandas.pydata.org", "jupyter.org", "cppreference.com",
)
_VIRAL_HOSTS = ("boredpanda.com",)


def _host_in(host, names):
    return bool(host) and any(host == s or host.endswith("." + s) for s in names)


def reference_host(url):
    host = host_of(url or "") or ""
    if not host:
        return False
    if host.startswith("docs."):
        return True
    if host == "readthedocs.io" or host.endswith(".readthedocs.io"):
        return True
    if host == "readthedocs.org" or host.endswith(".readthedocs.org"):
        return True
    if host == "vimhelp.org" or host.endswith(".vimhelp.org") or ".vimhelp." in host:
        return True
    return _host_in(host, _REFERENCE_HOSTS)


def viral_host(url):
    return _host_in(host_of(url or "") or "", _VIRAL_HOSTS)


def has_study_signals(text):
    words = re.findall(r"[a-z0-9]{2,}", (text or "").lower())
    n = 0
    for w in words:
        if w not in _STUDY_WORDS:
            continue
        n += 1
        if len(w) >= 6:
            return True
    return n >= 2


def exemplar_spec(patterns, learned=None):
    """Texts the embedding compares against. Mirrors similar-logic.js exemplarSpec."""
    learned = learned or {}
    distract, safe = [], []
    seen_d, seen_s = set(), set()

    def add(bucket, seen, text, weight, kind, vector=None):
        t = re.sub(r"\s+", " ", str(text or "")).strip()
        if not t:
            return
        key = t.lower()
        if key in seen:
            return
        seen.add(key)
        item = {"text": t, "weight": weight if weight and weight > 0 else 1, "kind": kind or "example"}
        if vector:
            item["vector"] = list(vector)
        bucket.append(item)

    cats = DATA.get("categoryExemplars") or {}
    for text in cats.get("distract") or []:
        add(distract, seen_d, text, 1, "category")
    for fid in family_ids(patterns):
        add(distract, seen_d, DATA["families"][fid]["blurb"], 1, "family")
    ex = learned.get("exemplars") or {}
    for item in ex.get("distract") or []:
        phrase = item.get("text") or ""
        if " " not in str(phrase).strip():
            continue
        add(distract, seen_d, phrase, item.get("weight"), item.get("kind") or "import", item.get("vector"))
    for doc in DATA.get("safeDocs") or []:
        add(safe, seen_s, doc, 1, "safe")
    for text in cats.get("safe") or []:
        add(safe, seen_s, text, 1, "category")
    for host in learned.get("focusSites") or []:
        add(safe, seen_s, re.sub(r"[.\-]+", " ", str(host)), 1, "focus")
    for item in ex.get("safe") or []:
        phrase = item.get("text") or ""
        if " " not in str(phrase).strip():
            continue
        add(safe, seen_s, phrase, item.get("weight"), item.get("kind") or "import", item.get("vector"))
    return {"distract": distract, "safe": safe}


def score_tfidf(patterns, text, learned=None, keywords=None):
    cand = term_weights(text)
    d = _docs(patterns, learned, keywords, text)
    s = _safe_docs(learned, text)
    idf = _idf([x["tf"] for x in d] + [x["tf"] for x in s] + [cand])
    cvec = _apply(cand, idf)

    def best(docs):
        m = 0.0
        for doc in docs:
            c = _cosine(cvec, _apply(doc["tf"], idf))
            if doc.get("term"):
                c *= term_gain(doc.get("weight") or 0)
            elif doc.get("learned"):
                c *= profile_strength(doc.get("weight") or 0)
            if c > m:
                m = c
        return m

    return {"distract": best(d), "safe": best(s)}


def _cosine_arr(a, b):
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = na = nb = 0.0
    for x, y in zip(a, b):
        dot += x * y
        na += x * x
        nb += y * y
    if na <= 0 or nb <= 0:
        return 0.0
    return dot / math.sqrt(na * nb)


def score_vectors(vector, proto, learned):
    proto = proto or {}
    distract = max([_cosine_arr(vector, v) for v in proto.get("distract") or []] or [0])
    safe = max([_cosine_arr(vector, v) for v in proto.get("safe") or []] or [0])
    dside = (learned or {}).get("distract") or {}
    sside = (learned or {}).get("safe") or {}
    if dside.get("centroid") and dside.get("weight", 0) > 0:
        distract = max(distract, _cosine_arr(vector, dside["centroid"]) * profile_strength(dside["weight"]))
    if sside.get("centroid") and sside.get("weight", 0) > 0:
        safe = max(safe, _cosine_arr(vector, sside["centroid"]) * profile_strength(sside["weight"]))
    return {"distract": distract, "safe": safe}


def decide(scores, th):
    margin = scores["distract"] - scores["safe"]
    if scores["distract"] >= th["close"] and margin >= th["margin"]:
        return "close"
    if margin <= 0 or scores["distract"] <= th["leave"]:
        return "leave"
    return "uncertain"


def clearly_focus(scores):
    d = float((scores or {}).get("distract") or 0)
    s = float((scores or {}).get("safe") or 0)
    if s >= 0.28 and s >= d + 0.06:
        return True
    return s > d and s >= 0.42


def opinion_adjust(scores, th):
    """Strong lean for a Lumi's Opinion domain. Study-shaped pages stay put."""
    d = float((scores or {}).get("distract") or 0)
    s = float((scores or {}).get("safe") or 0)
    if clearly_focus(scores):
        return {"distract": d, "safe": s, "pushed": False, "clearlyFocus": True}
    close = float(th["close"]) if th and th.get("close") is not None else 0.47
    margin = float(th["margin"]) if th and th.get("margin") is not None else 0.04
    need = max(close, s + (margin if margin > 0 else 0))
    distract = min(1.0, max(d, need))
    return {"distract": distract, "safe": s, "pushed": distract > d + 1e-12, "clearlyFocus": False}


def named_cutoffs(include_file=True):
    """Light, Balanced, and Thorough lines. One object in profile.json.

    LUMI_CUTOFFS, when set, is a small JSON file that overrides them for an eval.
    """
    raw = DATA["cutoffs"]
    light = dict(raw["light"])
    balanced = dict(raw["balanced"])
    thorough = dict(raw["thorough"])
    if include_file:
        path = os.environ.get("LUMI_CUTOFFS")
        if path and os.path.isfile(path):
            with open(path, encoding="utf-8") as f:
                over = json.load(f)
            for name, block in (("light", light), ("balanced", balanced), ("thorough", thorough)):
                extra = (over or {}).get(name) or {}
                for key, val in extra.items():
                    if isinstance(val, (int, float)):
                        block[key] = float(val)
    return {"light": light, "balanced": balanced, "thorough": thorough}


def strip_vectors(profile):
    """Drop embedding vectors. Examples stay as text and are embedded again locally."""
    if not isinstance(profile, dict):
        return profile
    out = json.loads(json.dumps(profile))
    for side in ("distract", "safe"):
        block = out.get(side)
        if isinstance(block, dict):
            block["centroid"] = None
    ex = out.get("exemplars") or {}
    if isinstance(ex, dict):
        for side in ("distract", "safe"):
            for item in ex.get(side) or []:
                if isinstance(item, dict):
                    item.pop("vector", None)
    return out


def thresholds_for(backend, cfg=None):
    lines = named_cutoffs()
    th = dict(lines["balanced"] if backend == "embedding" else lines["light"])
    cfg = cfg or {}
    for key, src in (("close", backend + "_close"), ("leave", backend + "_leave"), ("margin", backend + "_margin")):
        if cfg.get(src) is not None:
            th[key] = float(cfg[src])
    # aliases used by the thorough-tiebreak tests
    if backend == "tfidf":
        for key, src in (("close", "tfidf_close"), ("leave", "tfidf_leave"), ("margin", "tfidf_margin")):
            if cfg.get(src) is not None:
                th[key] = float(cfg[src])
    return th


def plan_backend(level, embed_ready):
    use = level != "light" and bool(embed_ready)
    return {"backend": "embedding" if use else "tfidf", "tiebreak": level == "thorough"}


def judge(url, title="", patterns=(), words=None, learned=None, level="balanced", vector=None,
          proto=None, embed_ready=False, keywords=None, cfg=None, extra_allow=(), opinion_hosts=(),
          strictness="close"):
    try:
        reason = allow_reason(url, extra_allow)
        if reason:
            return {"decision": "leave", "source": "allowlist", "reason": reason}
        host = host_of(url or "")
        if listed_url(url, patterns) and not _search_host(host):
            return {"decision": "close", "source": "exact", "reason": "on the watch list", "host": host}
        if is_interstitial(url, title):
            return {"decision": "leave", "source": "interstitial", "reason": "interstitial page",
                    "host": host, "skip": True}
        if keyword_hits(url, title, text=None, words=words, keywords=keywords):
            return {"decision": "close", "source": "keyword", "reason": "matches a blocked keyword",
                    "host": host, "needText": False}
        plan = plan_backend(level, embed_ready and vector is not None)
        text = candidate_text(url, title, words)
        if plan["backend"] == "embedding":
            scores = score_vectors(vector, proto, learned)
        else:
            scores = score_tfidf(patterns, text, learned, keywords)
        focus = (learned or {}).get("focusSites") or ()
        if host and listed_host(host, focus):
            scores = dict(scores)
            scores["safe"] = max(scores["safe"], 0.5)
        th = thresholds_for(plan["backend"], cfg)
        opinion_on = listed_url(url, opinion_hosts or ())
        pushed = False
        if opinion_on and not clearly_focus(scores):
            adj = opinion_adjust(scores, th)
            if adj["pushed"]:
                scores = {"distract": adj["distract"], "safe": adj["safe"]}
                pushed = True
        decision = decide(scores, th)
        alone = address_alone(url, title, words)
        bare = not words
        generic = title_is_generic(url, title) and bare
        brand = title_is_brand(url, title)
        brand_bare = brand and bare
        need = False
        if (alone or generic or brand_bare) and decision == "close" and not pushed:
            decision = "uncertain"
            need = True
        elif brand_bare and decision == "close":
            decision = "uncertain"
            need = True
        elif pushed and decision == "close" and (alone or generic) and bare:
            need = True
        elif decision == "uncertain" and bare:
            need = True
        study = has_study_signals(" ".join([title or ""] + list(words or [])))
        fandom_close = fandom_brand(title) and not reference_host(url) and not study
        if fandom_close:
            decision = "close"
            need = False
        gentle = bool(strictness == "gentle" and opinion_on and decision == "close" and not fandom_close)
        out = {
            "decision": decision,
            "source": "lumi-opinion" if pushed and decision == "close" else plan["backend"],
            "backend": plan["backend"],
            "tiebreak": bool(plan["tiebreak"] and decision == "uncertain" and not alone),
            "distract": round(scores["distract"], 4), "safe": round(scores["safe"], 4),
            "margin": round(scores["distract"] - scores["safe"], 4),
            "needText": need, "host": host, "pass": 2 if words else 1,
        }
        if brand and not fandom_close:
            out["brandTitle"] = True
        if fandom_close:
            out["fandomClose"] = True
        if viral_host(url):
            out["viralFeed"] = True
        if gentle:
            out["gentle"] = True
        return out
    except Exception as e:  # noqa: BLE001
        return {"decision": "leave", "source": "error", "reason": str(e)}


def empty_profile():
    side = lambda: {"terms": {}, "termHits": {}, "weight": 0, "count": 0, "centroid": None}  # noqa: E731
    return {"version": 1, "distract": side(), "safe": side(), "signals": [], "focusSites": []}


def _prune(terms):
    if len(terms) <= MAX_TERMS:
        return terms
    keys = sorted(terms, key=lambda t: (-terms[t], t))[:MAX_TERMS]
    return {k: terms[k] for k in keys}


def fold(profile, polarity="distract", text="", vector=None, weight=MARK_WEIGHT, host=None, now=0):
    polarity = "safe" if polarity == "safe" else "distract"
    w = weight if weight and weight > 0 else MARK_WEIGHT
    nxt = json.loads(json.dumps(profile or empty_profile()))
    nxt.setdefault("distract", empty_profile()["distract"])
    nxt.setdefault("safe", empty_profile()["safe"])
    nxt.setdefault("signals", [])
    nxt.setdefault("focusSites", [])
    side = nxt[polarity]
    side.setdefault("termHits", {})
    hits = side["termHits"]
    for t, val in term_weights(text).items():
        if t in GENERIC or t in STOP:
            continue
        side["terms"][t] = side["terms"].get(t, 0) + val * w
        hits[t] = hits.get(t, 0) + 1
    side["terms"] = _prune(side["terms"])
    kept = set(side["terms"])
    side["termHits"] = {t: n for t, n in hits.items() if t in kept}
    side["weight"] = (side.get("weight") or 0) + w
    side["count"] = (side.get("count") or 0) + 1
    side["centroid"] = None
    if host:
        nxt["signals"].append({"host": host, "at": now, "polarity": polarity, "weight": w})
        nxt["signals"] = nxt["signals"][-MAX_SIGNALS:]
    return nxt


def hash_embed(text, dim=32):
    v = [0.0] * dim
    for t in tokenize(text):
        h = 2166136261
        for ch in t:
            h = (h ^ ord(ch)) * 16777619 & 0xFFFFFFFF
        # JS Math.imul keeps signed 32-bit; mirror that sign for the bit test.
        signed = h - 0x100000000 if h & 0x80000000 else h
        v[abs(signed) % dim] += 1 if signed & 1 else -1
    n = math.sqrt(sum(x * x for x in v))
    if n:
        v = [x / n for x in v]
    return v
