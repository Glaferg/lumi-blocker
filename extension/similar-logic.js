"use strict";
/*
 * Local similar-site scoring and the distraction profile.
 * Page text is turned into term weights (and, when a model is available, one
 * vector) and then discarded. The profile never keeps raw page text.
 * Shared with host/scoring.py — keep the two in step.
 */
(function (root) {
  const MILD_WEIGHT = 0.35;
  const MARK_WEIGHT = 1;
  const REOPEN_GRACE_MS = 10 * 60 * 1000;
  const MAX_TERMS = 400;
  const MAX_SIGNALS = 200;

  function stem(w) {
    if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
    if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
    return w;
  }

  function stopset(data) {
    return new Set((data && data.stopwords) || []);
  }

  function tokenize(text, data) {
    const stop = stopset(data);
    const out = [];
    if (!text) return out;
    const re = /[a-z0-9]{2,}/g;
    const s = String(text).toLowerCase();
    let m;
    while ((m = re.exec(s))) {
      const raw = m[0];
      const w = stem(raw);
      if (w.length < 2) continue;
      if (stop.has(raw) || stop.has(w)) continue;
      out.push(w);
    }
    return out;
  }

  function hostOf(url) {
    try {
      const u = new URL(url);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      return u.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "") || null;
    } catch (e) { return null; }
  }

  function searchQuery(url) {
    let u;
    try { u = new URL(url); } catch (e) { return null; }
    const keys = ["q", "query", "search", "s", "search_query", "keywords", "tags", "work_search[query]", "p", "text", "wd"];
    for (const k of keys) {
      const v = u.searchParams.get(k);
      if (v && v.trim()) return v.trim().slice(0, 200);
    }
    return null;
  }

  function normPhrase(s) {
    return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  /* Damerau-Levenshtein distance of at most one: add, drop, swap, or substitute. */
  function editsAtMost1(a, b) {
    if (a === b) return true;
    const la = a.length, lb = b.length;
    if (Math.abs(la - lb) > 1) return false;
    if (la > lb) return editsAtMost1(b, a);
    if (la === lb) {
      let diffs = 0;
      for (let i = 0; i < la; i++) {
        if (a[i] !== b[i]) {
          if (i + 1 < la && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
            return true;
          diffs++;
          if (diffs > 1) return false;
        }
      }
      return diffs <= 1;
    }
    let i = 0, j = 0, used = 0;
    while (i < la && j < lb) {
      if (a[i] === b[j]) { i++; j++; continue; }
      used++;
      if (used > 1) return false;
      j++;
    }
    return true;
  }

  function typoToken(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    const lo = a.length <= b.length ? a : b;
    const hi = a.length <= b.length ? b : a;
    if (lo.length >= 4 && hi.startsWith(lo) && hi.length - lo.length <= 4) return true;
    /* One-edit typos only for longer tokens; short keywords must match exactly or as a prefix. */
    return Math.min(a.length, b.length) >= 5 && editsAtMost1(a, b);
  }

  /* True when a typed query is a typo or truncation of a blocked keyword, not a
   * looser shared-word overlap. "death" alone does not match "death stranding". */
  function typoNear(query, keyword) {
    const q = normPhrase(query);
    const kw = normPhrase(keyword);
    if (!q || !kw) return false;
    if (q === kw) return true;
    const lo = q.length <= kw.length ? q : kw;
    const hi = q.length <= kw.length ? kw : q;
    if (lo.length >= 4 && hi.startsWith(lo) && hi.length - lo.length <= 5) return true;
    const qt0 = q.split(" ").filter(Boolean);
    const kt0 = kw.split(" ").filter(Boolean);
    /* A one-edit typo in a multi-word phrase ("archive o our own"). */
    if (qt0.length >= 2 && kt0.length >= 2 && editsAtMost1(q, kw)) return true;
    const qt = q.split(" ").filter(Boolean);
    const kt = kw.split(" ").filter(Boolean);
    if (qt.length === kt.length && qt.length >= 1) {
      let exact = 0, near = 0;
      for (let i = 0; i < qt.length; i++) {
        if (qt[i] === kt[i]) { exact++; continue; }
        if (typoToken(qt[i], kt[i])) near++;
        else return false;
      }
      return near === 0 || (near <= 1 && exact >= qt.length - 1);
    }
    if (Math.abs(qt.length - kt.length) === 1 && Math.max(qt.length, kt.length) >= 3) {
      const longer = qt.length > kt.length ? qt : kt;
      const shorter = qt.length > kt.length ? kt : qt;
      let i = 0, j = 0, skip = 0;
      while (i < shorter.length && j < longer.length) {
        if (typoToken(shorter[i], longer[j])) { i++; j++; continue; }
        skip++;
        if (skip > 1) return false;
        j++;
      }
      return i === shorter.length && skip <= 1;
    }
    if (qt.length === 1 && kt.length === 1) return typoToken(q, kw);
    return false;
  }

  function phraseIn(hay, needle) {
    const h = " " + normPhrase(hay) + " ";
    const n = " " + normPhrase(needle) + " ";
    return n.trim() && h.indexOf(n) !== -1;
  }

  function correctedQuery(text) {
    if (!text) return null;
    const s = String(text).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    /* 1.9.1.9: live DuckDuckGo puts "Search only for ..." and the results right
     * after the correction with no full stop, so stop there too, and drop a
     * capture that is too long to be a corrected query. */
    const stop = "(?=\\.\\s|\\.?\\s*(?:search (?:only|instead) for|do you want results only for|did you mean)\\b|\\s+\\(|\\?|$)";
    const pats = [
      new RegExp("including results for[:\\s]+(.+?)" + stop, "i"),
      new RegExp("showing results for[:\\s]+(.+?)" + stop, "i"),
      /did you mean[:\s]+(.+?)(?:\?|$)/i
    ];
    for (let i = 0; i < pats.length; i++) {
      const m = s.match(pats[i]);
      if (!m || !m[1]) continue;
      const c = m[1].trim().replace(/^["\u201c]|["\u201d.]$/g, "").trim();
      if (c.length < 2) continue;
      if (c.length > 80 || c.split(/\s+/).length > 8) return null;
      return c;
    }
    return null;
  }

  function keywordHits(url, title, text, words, keywords) {
    const kws = (keywords || []).map(k => normPhrase(k)).filter(k => k.length >= 3);
    if (!kws.length) return false;
    const q = searchQuery(url) || "";
    /* Scan only the typed query and a DDG-style correction line, never result snippets or the raw title. */
    const corr = correctedQuery(text) || correctedQuery(title);
    const fields = [q, corr].filter(Boolean);
    if (!fields.length) return false;
    for (let i = 0; i < kws.length; i++) {
      const kw = kws[i];
      const multi = kw.indexOf(" ") >= 0;
      for (let j = 0; j < fields.length; j++) {
        const f = fields[j];
        if (typoNear(f, kw)) return true;
        /* Multi-word keywords may appear inside a longer query; short tokens must be the whole query. */
        if (multi && phraseIn(f, kw)) return true;
      }
    }
    return false;
  }

  function suffixHit(host, suffixes) {
    return suffixes.some(s => host === s || host.endsWith("." + s));
  }

  /* Keep in step with watch-logic.js isAuthHost and host/scoring.py is_auth_host. */
  function isAuthHost(host) {
    const h = String(host || "").toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
    if (!h || h.indexOf(".") < 0) return false;
    const label = h.split(".")[0];
    if (/^(accounts|account|login|signin|signon|logon|auth|sso|idp|oauth|cas|duo|appleid)$/.test(label)) return true;
    if (h === "duosecurity.com" || h.endsWith(".duosecurity.com")) return true;
    if (h === "id.apple.com") return true;
    return false;
  }

  function allowReason(data, url, extra) {
    if (typeof url !== "string") return "not a url";
    const low = url.trim().toLowerCase();
    if (!(low.startsWith("http://") || low.startsWith("https://"))) return "not a web page";
    const h = hostOf(url);
    if (!h) return "no host";
    if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") ||
        /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(":") || h.startsWith("[")) return "local";
    if (h.includes("coldturkey") || h.includes("cold-turkey")) return "cold turkey";
    if (isAuthHost(h)) return "allowlist";
    if (suffixHit(h, (data && data.chatHosts) || [])) return "ai chat";
    if (pathAllow(url, (data && data.chatPaths) || [])) return "ai chat";
    if (wikiHome(url, h)) return "wiki home";
    const checkSearch = !data || data.searchResultsCheckOn !== false;
    if (isSearchHost(data, h) && searchHome(url)) return "search home";
    if (isSearchHost(data, h) && searchQuery(url)) return checkSearch ? null : "search results";
    const suffixes = ((data && data.allowSuffixes) || []).concat(extra || []);
    if (suffixHit(h, suffixes)) return "allowlist";
    if (pathAllow(url, (data && data.allowPaths) || [])) return "allowlist";
    if (/(^|\.)(canvas|moodle|blackboard|brightspace|lms|courses?)\./.test(h)) return "allowlist (lms)";
    /* Unknown engines (search.brave.com, ecosia.org/search?q=). Site-internal
     * ?q= on ordinary hosts (ptable.com, mynoise.net) is not a search engine. */
    if (looksLikeSearchHome(url)) return "search home";
    if (looksLikeSearchResults(url)) return checkSearch ? null : "search results";
    return null;
  }

  /* Wikipedia's own front door, not an article. A Special page with a query is judged. */
  function wikiHome(url, host) {
    if (host !== "wikipedia.org" && !host.endsWith(".wikipedia.org")) return false;
    let u;
    try { u = new URL(url); } catch (e) { return false; }
    let path = (u.pathname || "/").replace(/\/+$/, "") || "/";
    const low = path.toLowerCase();
    if (low === "/" || low === "/wiki/main_page") return true;
    if (low.startsWith("/wiki/special:") && !searchQuery(url)) return true;
    return false;
  }

  function isSearchHost(data, host) {
    const fallback = ["google.com", "bing.com", "duckduckgo.com", "kagi.com", "startpage.com"];
    const list = (data && Array.isArray(data.searchHosts) && data.searchHosts.length)
      ? data.searchHosts : fallback;
    if (list.some(s => host === s)) return true;
    /* html. and lite. duckduckgo.com are the same engine. scholar.google.com is not. */
    return !!(host && host.endsWith(".duckduckgo.com"));
  }

  /* Bare search-engine home, including html/lite endpoints. A query is judged. */
  function searchHome(url) {
    if (searchQuery(url)) return false;
    let u;
    try { u = new URL(url); } catch (e) { return false; }
    let path = (u.pathname || "/").toLowerCase();
    if (path.length > 1) path = path.replace(/\/+$/, "");
    return path === "/" || path === "/search" || path === "/html" || path === "/lite" ||
      path === "/sp/search" || path === "/do/search";
  }

  function isSearchPath(url, includeShort) {
    /* /s is only a search path when includeShort is set (and the caller
     * already required a query). Bare /s is a common story path, not a search home. */
    let u;
    try { u = new URL(url); } catch (e) { return false; }
    let path = (u.pathname || "/").toLowerCase();
    if (path.length > 1) path = path.replace(/\/+$/, "");
    const short = includeShort === true && (path === "/s" || path.startsWith("/s/"));
    return path === "/search" || path === "/results" || short ||
      path.startsWith("/search/") || path.startsWith("/results/");
  }

  function isSearchSubdomain(host) {
    const h = String(host || "").toLowerCase();
    return h === "search" || h.startsWith("search.");
  }

  /* Conservative: a query plus a search path or search. host. Not bare ?q= on a random site. */
  function looksLikeSearchResults(url) {
    if (!searchQuery(url)) return false;
    const h = hostOf(url);
    if (!h) return false;
    return isSearchSubdomain(h) || isSearchPath(url, true);
  }

  function looksLikeSearchHome(url) {
    if (searchQuery(url)) return false;
    const h = hostOf(url);
    if (!h) return false;
    return isSearchSubdomain(h) || isSearchPath(url);
  }

  /* Focus noise, rain, and ambient sound tools. Not one site: the words. */
  function focusAid(text) {
    const t = String(text || "").toLowerCase();
    if (/\b(white|brown|pink|ambient)\s+noise\b/.test(t)) return true;
    if (/\bnoise\s+generator\b/.test(t)) return true;
    if (/\bfocus\s+(music|sounds?|noise)\b/.test(t)) return true;
    if (/\b(rain|ocean|thunder)\s+sounds?\b/.test(t)) return true;
    return /\bnoise\b/.test(t) && /\b(focus|ambient|concentration|study)\b/.test(t);
  }

  /* A listed path, not the whole host. x.com/i/grok stays open; x.com does not. */
  function pathAllow(url, paths) {
    let u;
    try { u = new URL(url); } catch (e) { return false; }
    const host = hostOf(url);
    if (!host) return false;
    let path = (u.pathname || "/").toLowerCase();
    if (path.length > 1) path = path.replace(/\/+$/, "");
    const key = host + path;
    return (paths || []).some(raw => {
      let s = String(raw || "").trim().toLowerCase().replace(/^www\./, "");
      const i = s.indexOf("/");
      if (i < 0) return false;
      const pp = s.slice(i).replace(/\/+$/, "") || "/";
      const full = s.slice(0, i) + pp;
      return key === full || key.startsWith(full + "/");
    });
  }

  function exactMatch(host, patterns) {
    return !!host && (patterns || []).some(p => host === p || host.endsWith("." + p));
  }

  function patternParts(p) {
    const s = String(p || "").toLowerCase().replace(/^www\./, "");
    const i = s.indexOf("/");
    if (i < 0) return { host: s, path: "" };
    const path = s.slice(i).replace(/\/+$/, "");
    return { host: s.slice(0, i), path: path || "/" };
  }

  /* List close: the host, www, and every other subdomain. A pattern with a
   * path (youtube.com/shorts) is not a whole-site rule. Sign-in hosts are
   * refused in allowReason before this runs. */
  function listedHost(host, patterns) {
    if (!host) return false;
    const h = String(host).toLowerCase().replace(/^www\./, "");
    return (patterns || []).some(p => {
      const parts = patternParts(p);
      if (!parts.host || parts.path) return false;
      return h === parts.host || h.endsWith("." + parts.host);
    });
  }

  /* Same key as watch-logic pageScopeKey. A query entry matches one video or search. */
  const SCOPE_SUFFIX = new Set((
    "co.uk,org.uk,ac.uk,gov.uk,co.jp,ne.jp,or.jp,ac.jp,com.au,net.au,org.au,edu.au," +
    "co.nz,org.nz,com.br,com.mx,co.kr,com.tr,co.za,com.sg,com.hk,co.in,com.cn,com.tw," +
    "com.ar,co.il,com.ua,github.io,blogspot.com,pages.dev,netlify.app"
  ).split(","));
  const SCOPE_PARAMS = ["v", "list", "q", "query", "search_query", "search", "p", "text", "wd"];
  const BARE_SECTIONS = new Set(["/watch", "/search", "/results", "/playlist", "/embed"]);

  function scopeReg(host) {
    const h = String(host || "").toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    if (!h || h.indexOf(".") < 0) return h || null;
    const parts = h.split(".");
    const last2 = parts.slice(-2).join(".");
    if (SCOPE_SUFFIX.has(last2) && parts.length >= 3) return parts.slice(-3).join(".");
    return last2;
  }

  function scopeLabel(host) {
    const h = String(host || "").toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    const reg = scopeReg(h);
    if (reg === "stackexchange.com" || reg === "google.com" || reg === "wikipedia.org" ||
        reg === "wiktionary.org" || reg === "wikibooks.org") return h;
    return reg;
  }

  function pageScopeKey(url) {
    let u;
    try { u = new URL(url); } catch (e) { return null; }
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const reg = scopeLabel(host);
    if (!reg) return null;
    let path = (u.pathname || "/").toLowerCase();
    if (path.length > 1) path = path.replace(/\/+$/, "");
    let ident = null;
    for (let i = 0; i < SCOPE_PARAMS.length; i++) {
      const val = u.searchParams.get(SCOPE_PARAMS[i]);
      if (val && String(val).trim()) {
        ident = SCOPE_PARAMS[i] + "=" + String(val).trim().toLowerCase().slice(0, 180);
        break;
      }
    }
    if (ident) return reg + (path === "/" ? "" : path) + "?" + ident;
    if (path === "/" || BARE_SECTIONS.has(path)) return null;
    return reg + path;
  }

  function scopeKeys(url) {
    const full = pageScopeKey(url);
    if (!full) return [];
    const host = hostOf(url);
    const reg = scopeReg(host);
    const keys = [full];
    if (host && reg && host !== reg && full.indexOf(host) === 0) {
      const legacy = reg + full.slice(host.length);
      if (legacy !== full) keys.push(legacy);
    }
    return keys;
  }

  /* Host rule, or a path prefix on that host and its subdomains.
   * A key with a query (youtube.com/watch?v=9) matches that page only.
   * An older registrable-domain key still matches. */
  function listedUrl(url, patterns) {
    const host = hostOf(url);
    const keys = scopeKeys(url);
    if (keys.length && (patterns || []).some(p => keys.indexOf(String(p || "").toLowerCase().replace(/^www\./, "")) !== -1))
      return true;
    if (listedHost(host, patterns)) return true;
    if (!host) return false;
    let path = "/";
    try { path = new URL(url).pathname || "/"; } catch (e) { return false; }
    if (path.length > 1) path = path.replace(/\/+$/, "");
    const h = host.replace(/^www\./, "");
    return (patterns || []).some(p => {
      const parts = patternParts(p);
      if (!parts.path || !parts.host) return false;
      if (!(h === parts.host || h.endsWith("." + parts.host))) return false;
      return path === parts.path || path.startsWith(parts.path + "/");
    });
  }

  function familyIds(data, patterns) {
    const ids = [];
    const fams = (data && data.families) || {};
    for (const pattern of patterns || []) {
      for (const id of Object.keys(fams)) {
        if (ids.includes(id)) continue;
        const hosts = fams[id].hosts || [];
        if (hosts.some(h => pattern === h || pattern.endsWith("." + h) || h.endsWith("." + pattern) || h === pattern))
          ids.push(id);
      }
    }
    return ids;
  }

  function termWeights(text, data) {
    const toks = tokenize(text, data);
    const counts = {};
    for (const t of toks) counts[t] = (counts[t] || 0) + 1;
    const n = toks.length || 1;
    const tf = {};
    for (const t in counts) tf[t] = counts[t] / n;
    return tf;
  }

  function tfFromWeights(weights) {
    let s = 0;
    for (const t in weights) s += weights[t];
    if (s <= 0) return null;
    const tf = {};
    for (const t in weights) tf[t] = weights[t] / s;
    return tf;
  }

  const MIN_SIGHTINGS = 2;
  const MIN_TERMS_ON_PAGE = 2;

  function genericTerm(t, data) {
    const list = (data && data.genericTerms) || [];
    return list.indexOf(t) !== -1;
  }

  function termGain(weight) {
    const w = Number(weight) || 0;
    return w > 0 ? 1 - Math.exp(-w / 2) : 0;
  }

  function eligibleTerms(side, data) {
    const out = {};
    const hits = (side && side.termHits) || {};
    const terms = (side && side.terms) || {};
    const stop = new Set((data && data.stopwords) || []);
    for (const t in terms) {
      if (!(terms[t] > 0)) continue;
      if ((hits[t] || 0) < MIN_SIGHTINGS) continue;
      if (genericTerm(t, data) || stop.has(t)) continue;
      out[t] = terms[t];
    }
    return out;
  }

  function overlapCount(elig, text, data) {
    const toks = new Set(tokenize(text, data));
    let n = 0;
    for (const t in elig) if (toks.has(t)) n++;
    return n;
  }

  function learnedBag(side, text, data) {
    if (!side || !(side.weight > 0)) return null;
    const elig = eligibleTerms(side, data);
    if (overlapCount(elig, text, data) < MIN_TERMS_ON_PAGE) return null;
    const tf = tfFromWeights(elig);
    if (!tf) return null;
    return { tf, learned: true, weight: side.weight };
  }

  function distractBags(data, patterns, learned, keywords, text) {
    const docs = [];
    for (const id of familyIds(data, patterns)) docs.push({ tf: termWeights(data.families[id].blurb, data), learned: false });
    if (keywords && keywords.length) docs.push({ tf: termWeights(keywords.join(" "), data), learned: false });
    const bag = learnedBag(learned && learned.distract, text, data);
    if (bag) docs.push(bag);
    return docs;
  }

  function safeBags(data, learned, text) {
    const docs = [];
    for (const doc of (data && data.safeDocs) || []) docs.push({ tf: termWeights(doc, data), learned: false });
    const bag = learnedBag(learned && learned.safe, text, data);
    if (bag) docs.push(bag);
    return docs;
  }

  function idfOf(bags) {
    const n = bags.length;
    const df = {};
    for (const tf of bags) for (const t in tf) df[t] = (df[t] || 0) + 1;
    const idf = {};
    for (const t in df) idf[t] = Math.log((1 + n) / (1 + df[t])) + 1;
    return idf;
  }

  function applyIdf(tf, idf) {
    const v = {};
    for (const t in tf) v[t] = tf[t] * (idf[t] || 0);
    return v;
  }

  function centroid(vecs, weights) {
    const acc = {};
    let wsum = 0;
    vecs.forEach((v, i) => {
      const w = weights[i];
      if (!(w > 0)) return;
      wsum += w;
      for (const t in v) acc[t] = (acc[t] || 0) + v[t] * w;
    });
    if (!wsum) return {};
    for (const t in acc) acc[t] /= wsum;
    return acc;
  }

  function cosineMap(a, b) {
    let dot = 0, na = 0, nb = 0;
    for (const t in a) {
      na += a[t] * a[t];
      if (b[t]) dot += a[t] * b[t];
    }
    for (const t in b) nb += b[t] * b[t];
    if (na <= 0 || nb <= 0) return 0;
    return dot / Math.sqrt(na * nb);
  }

  function titleIsAddress(url, title) {
    // Firefox shows the address itself when a page has no real title.
    const t = String(title || "").trim().toLowerCase().replace(/\/+$/, "");
    if (!t) return true;
    const raw = String(url || "").trim().toLowerCase().replace(/\/+$/, "");
    if (!raw) return false;
    const rest = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
    const slash = rest.indexOf("/");
    const host = slash < 0 ? rest : rest.slice(0, slash);
    const path = rest.slice(host.length);
    const hostNoPort = host.replace(/:\d+$/, "");
    return t === raw || t === rest || t === host || t === hostNoPort || t === hostNoPort + path;
  }

  /* Search-engine tabs often paint a generic "Search" title before the query
   * appears. Classify and prompt with the query we already have from the URL
   * until the live title actually contains it. */
  function effectiveTitle(url, title) {
    const raw = String(title || "").trim();
    const q = searchQuery(url);
    if (!q) return raw;
    /* Firefox paints the address (scheme stripped) until the real title
     * arrives. Query words also appear inside ?q=..., so that is not a
     * live title that already contains the query. */
    if (!raw || titleIsAddress(url, raw)) return q;
    const t = raw.toLowerCase();
    const ql = q.toLowerCase();
    if (t.indexOf(ql) !== -1) return raw;
    const words = ql.split(/\s+/).filter(w => w.length > 2);
    if (words.length && words.every(w => t.indexOf(w) !== -1)) return raw;
    return q;
  }

  function candidateText(url, title, words) {
    const parts = [];
    const q = url ? searchQuery(url) : null;
    if (q) parts.push(q);
    else if (url) {
      const h = hostOf(url);
      if (h) parts.push(h.replace(/[.\-]+/g, " "));
    }
    if (title && !titleIsAddress(url, title)) parts.push(title);
    if (words && words.length) parts.push([].concat(words).join(" "));
    return parts.join(" ");
  }

  function addressAlone(url, title, words) {
    return !searchQuery(url || "") && titleIsAddress(url, title) && !(words && words.length);
  }

  function titleIsGeneric(url, title) {
    if (titleIsAddress(url, title)) return true;
    const t = String(title || "").trim().toLowerCase();
    const first = t.split(/[|\-–—:]/)[0].trim();
    return first === "home" || first === "index" || first === "welcome" || first === "untitled";
  }

  /* The title is only the site's own name. "Grok" on grok.com, or Chat GPT
   * on chatgpt.com. Extra words ("Grok - the AI") are not this. */
  function titleIsBrand(url, title) {
    if (titleIsAddress(url, title)) return false;
    const host = hostOf(url);
    if (!host) return false;
    const label = (host.split(".")[0] || "").replace(/[^a-z0-9]/g, "");
    if (label.length < 2) return false;
    const words = String(title || "").toLowerCase().match(/[a-z0-9]+/g) || [];
    if (!words.length) return false;
    return words.join("") === label;
  }

  /* "Modding API reference | Fandom" is a fandom wiki, even with API in the title. */
  function fandomBrand(title) {
    const parts = String(title || "").toLowerCase().split(/[|\-–—]/);
    const last = (parts[parts.length - 1] || "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
    return last === "fandom" || last === "fandom wiki";
  }

  /* Challenge and blocker pages. They are not the site, so they are never
   * scored, learned, or cached. The real page is checked when it loads. */
  function isInterstitial(url, title) {
    const t = String(title || "").trim().toLowerCase().replace(/\s+/g, " ");
    if (!t) return false;
    if (t.indexOf("blocked by cold turkey") !== -1) return true;
    if (t.indexOf("just a moment") !== -1 && t.length < 80) return true;
    if (t.indexOf("checking your browser") !== -1) return true;
    if (t.indexOf("attention required") !== -1 && t.indexOf("cloudflare") !== -1) return true;
    if (t === "please wait..." || t === "please wait" || t === "one moment..." || t === "redirecting...") return true;
    return false;
  }

  function scoreTfidf(data, patterns, text, learned, keywords) {
    const cand = termWeights(text, data);
    const d = distractBags(data, patterns, learned, keywords, text);
    const s = safeBags(data, learned, text);
    const all = d.map(x => x.tf).concat(s.map(x => x.tf), [cand]);
    const idf = idfOf(all);
    const cVec = applyIdf(cand, idf);
    const best = docs => {
      let m = 0;
      for (const doc of docs) {
        let c = cosineMap(cVec, applyIdf(doc.tf, idf));
        if (doc.term) c *= termGain(doc.weight);
        else if (doc.learned) c *= profileStrength(doc.weight);
        if (c > m) m = c;
      }
      return m;
    };
    return { distract: best(d), safe: best(s) };
  }

  function cosineArr(a, b) {
    if (!a || !b || !a.length || a.length !== b.length) return 0;
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      na += a[i] * a[i];
      nb += b[i] * b[i];
    }
    if (na <= 0 || nb <= 0) return 0;
    return dot / Math.sqrt(na * nb);
  }

  function profileStrength(weight) {
    return weight > 0 ? 1 - Math.exp(-weight) : 0;
  }

  /* Texts the embedding compares against. The extension and the eval both use this. */
  function exemplarSpec(data, patterns, learned) {
    const distract = [];
    const safe = [];
    const seenD = new Set();
    const seenS = new Set();
    function add(list, seen, text, weight, kind, vector) {
      const t = String(text || "").replace(/\s+/g, " ").trim();
      if (!t) return;
      const key = t.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      const item = { text: t, weight: weight > 0 ? weight : 1, kind: kind || "example" };
      if (vector && vector.length) item.vector = vector;
      list.push(item);
    }
    const cats = (data && data.categoryExemplars) || {};
    for (const text of cats.distract || []) add(distract, seenD, text, 1, "category");
    for (const id of familyIds(data, patterns)) add(distract, seenD, data.families[id].blurb, 1, "family");
    const ex = (learned && learned.exemplars) || {};
    for (const item of ex.distract || []) {
      if (String(item.text || "").trim().indexOf(" ") === -1) continue;
      add(distract, seenD, item.text, item.weight, item.kind || "import", item.vector);
    }
    for (const doc of (data && data.safeDocs) || []) add(safe, seenS, doc, 1, "safe");
    for (const text of cats.safe || []) add(safe, seenS, text, 1, "category");
    for (const host of (learned && learned.focusSites) || [])
      add(safe, seenS, String(host).replace(/[.\-]+/g, " "), 1, "focus");
    for (const item of ex.safe || []) {
      if (String(item.text || "").trim().indexOf(" ") === -1) continue;
      add(safe, seenS, item.text, item.weight, item.kind || "import", item.vector);
    }
    return { distract, safe };
  }

  function scoreVectors(vector, proto, learned) {
    proto = proto || {};
    let distract = 0, safe = 0;
    for (const v of proto.distract || []) distract = Math.max(distract, cosineArr(vector, v));
    for (const v of proto.safe || []) safe = Math.max(safe, cosineArr(vector, v));
    if (learned && learned.distract && learned.distract.centroid && learned.distract.weight > 0)
      distract = Math.max(distract, cosineArr(vector, learned.distract.centroid) * profileStrength(learned.distract.weight));
    if (learned && learned.safe && learned.safe.centroid && learned.safe.weight > 0)
      safe = Math.max(safe, cosineArr(vector, learned.safe.centroid) * profileStrength(learned.safe.weight));
    return { distract, safe };
  }

  function decide(scores, th) {
    const margin = scores.distract - scores.safe;
    if (scores.distract >= th.close && margin >= th.margin) return "close";
    if (margin <= 0 || scores.distract <= th.leave) return "leave";
    return "uncertain";
  }

  /* Lumi's Opinion is a strong lean, weaker than the user's own list.
   * A page on that domain closes unless it already looks like study. */
  function clearlyFocus(scores) {
    const d = Number(scores && scores.distract) || 0;
    const s = Number(scores && scores.safe) || 0;
    if (s >= 0.28 && s >= d + 0.06) return true;
    if (s > d && s >= 0.42) return true;
    return false;
  }

  function opinionAdjust(scores, th) {
    const d = Number(scores && scores.distract) || 0;
    const s = Number(scores && scores.safe) || 0;
    if (clearlyFocus(scores)) return { distract: d, safe: s, pushed: false, clearlyFocus: true };
    const close = th && th.close != null ? Number(th.close) : 0.47;
    const margin = th && th.margin != null ? Number(th.margin) : 0.04;
    const need = Math.max(close, s + (margin > 0 ? margin : 0));
    const distract = Math.min(1, Math.max(d, need));
    return { distract: distract, safe: s, pushed: distract > d + 1e-12, clearlyFocus: false };
  }

  /* Study words. A low distraction score is not evidence the page is safe. */
  const STUDY_WORDS = new Set([
    "lecture", "homework", "syllabus", "textbook", "assignment", "coursework",
    "laboratory", "dissertation", "equation", "proof", "theorem", "lemma",
    "calculus", "algebra", "geometry", "mathematics", "topology", "homotopy",
    "physics", "chemistry", "voltage", "circuit", "quantum", "hypothesis",
    "experiment", "integral", "derivative", "matrix", "polynomial", "logarithm",
    "binomial", "eigenvalue", "differential", "factorial", "citation", "vector"
  ]);

  /* Coding, data, and tool-reference words. They count only in the title,
   * the URL path, or the page text. The host name is not evidence:
   * slimes.github.io is not a GitHub reference, and "linux" in a hostname
   * is not a Linux manual. */
  const TECH_WORDS = new Set([
    "vim", "neovim", "emacs", "unix", "linux", "bash", "regex", "sql",
    "python", "javascript", "typescript", "programming", "dataset", "datasets",
    "notebook", "notebooks", "kaggle", "pandas", "jupyter", "colab",
    "kubernetes", "docker", "github", "compiler", "algorithm", "algorithms",
    "dataframe", "sklearn", "tensorflow", "pytorch", "documentation", "docs",
    "devdocs", "docstring", "codebase", "repository", "stackoverflow", "readme"
  ]);
  /* Title or path words that beat a fandom or AI-chat miss. They do not
   * beat games, social roleplay chat, anime, manga, or memes. */
  const STRONG_TECH = new Set(["vim", "kaggle", "docs", "documentation", "api", "reference"]);
  /* Any of these means the label is a distraction. A safe category, including
   * general or work AI assistants, is not in this list. */
  const STRONG_DISTRACT = [
    "game", "gaming", "idle", "clicker", "fandom", "meme", "humor", "fanfiction", "fan fiction",
    "web fiction", "manga", "anime", "webcomic", "roleplay", "ai character", "character chat",
    "companion", "image board", "fan art", "social feed", "streaming",
    "sexually explicit", "adult content"
  ];
  /* The category override. These close even when the title says "vim" or "docs".
   * Fandom and a leftover "AI character chat" label are not in this list:
   * a reference host, or vim/docs/API/reference in the title or path, beats them. */
  const HARD_DISTRACT = [
    "game", "gaming", "idle", "clicker", "meme", "humor", "manga", "anime", "webcomic",
    "roleplay", "companion", "sexually explicit", "adult content"
  ];
  /* Known documentation hosts. One wrong Gemma label does not close these.
   * github.io is not here: a game on a user page is not a GitHub reference. */
  const REFERENCE_HOSTS = [
    "vimtricks.wiki", "vimhelp.org", "kaggle.com", "devdocs.io",
    "developer.mozilla.org", "numpy.org", "scipy.org", "matplotlib.org",
    "sympy.org", "pytorch.org", "tensorflow.org", "scikit-learn.org",
    "pandas.pydata.org", "jupyter.org", "cppreference.com"
  ];
  /* Anyone can publish a page here. A Balanced leave is not confident
   * without study wording, so Thorough still asks Gemma. */
  const USER_CONTENT_HOSTS = [
    "github.io", "gitlab.io", "bitbucket.io", "blogspot.com",
    "pages.dev", "netlify.app", "vercel.app", "web.app",
    "firebaseapp.com", "neocities.org"
  ];
  /* Picture-list sites. A Balanced leave without study words is not confident. */
  const VIRAL_HOSTS = ["boredpanda.com"];

  function strongDistraction(category) {
    const c = String(category || "").trim().toLowerCase();
    if (!c || c === "other or unsure" || c === "other/unsure") return false;
    for (let i = 0; i < STRONG_DISTRACT.length; i++) if (c.indexOf(STRONG_DISTRACT[i]) >= 0) return true;
    return false;
  }

  function hardDistraction(category) {
    const c = String(category || "").trim().toLowerCase();
    if (!c || c === "other or unsure" || c === "other/unsure") return false;
    if (c.indexOf("general or work") >= 0) return false;
    for (let i = 0; i < HARD_DISTRACT.length; i++) if (c.indexOf(HARD_DISTRACT[i]) >= 0) return true;
    return false;
  }

  /* A fandom wiki label, or the old AI-character label, on a docs page. */
  function fandomOrAiChat(category) {
    const c = String(category || "").trim().toLowerCase();
    if (!c || hardDistraction(c)) return false;
    return c.indexOf("fandom") >= 0 || c.indexOf("tv tropes") >= 0 ||
      c.indexOf("ai character") >= 0 || c.indexOf("character chat") >= 0;
  }

  /* Path only. A bare host, including github.io, contributes nothing. */
  function pagePath(urlOrHost) {
    const raw = String(urlOrHost || "");
    if (raw.indexOf("://") >= 0) {
      try { return new URL(raw).pathname || ""; } catch (e) { return ""; }
    }
    const slash = raw.indexOf("/");
    return slash >= 0 ? raw.slice(slash) : "";
  }

  function bareHost(urlOrHost) {
    const raw = String(urlOrHost || "").trim();
    if (!raw) return "";
    if (raw.indexOf("://") >= 0) return hostOf(raw) || "";
    let h = raw.toLowerCase().split(/[/?#]/)[0].replace(/\.$/, "");
    if (h.startsWith("www.")) h = h.slice(4);
    if (!h || h.indexOf(".") < 0) return "";
    return h;
  }

  function hostInList(host, list) {
    if (!host) return false;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (host === s || host.endsWith("." + s)) return true;
    }
    return false;
  }

  function referenceHost(urlOrHost) {
    const host = bareHost(urlOrHost);
    if (!host) return false;
    if (host.startsWith("docs.")) return true;
    if (host === "readthedocs.io" || host.endsWith(".readthedocs.io")) return true;
    if (host === "readthedocs.org" || host.endsWith(".readthedocs.org")) return true;
    if (host === "vimhelp.org" || host.endsWith(".vimhelp.org") || host.indexOf(".vimhelp.") >= 0) return true;
    return hostInList(host, REFERENCE_HOSTS);
  }

  function userContentHost(urlOrHost) {
    return hostInList(bareHost(urlOrHost), USER_CONTENT_HOSTS);
  }

  function viralHost(urlOrHost) {
    return hostInList(bareHost(urlOrHost), VIRAL_HOSTS);
  }

  function strongTech(title, path) {
    const toks = evidenceTokens([title || "", path || ""].join(" "));
    for (let i = 0; i < toks.length; i++) if (STRONG_TECH.has(toks[i])) return true;
    return false;
  }

  function hasTechnicalReference(urlOrHost, title, words, category) {
    if (referenceHost(urlOrHost)) return true;
    /* A Fandom wiki title is not saved by the words API or reference. */
    if (fandomBrand(title)) return false;
    if (hardDistraction(category)) return false;
    const path = pagePath(urlOrHost).replace(/[\/_.-]+/g, " ");
    const strong = strongTech(title, path);
    /* Fandom and a leftover AI-character label lose to vim, docs, API, or reference. */
    if (fandomOrAiChat(category)) return strong;
    /* A social feed, fanfic, or stream is not saved by the word linux or github. */
    if (strongDistraction(category)) return false;
    if (strong) return true;
    const toks = evidenceTokens([title || "", path].concat(words || []).join(" "));
    for (let i = 0; i < toks.length; i++) if (TECH_WORDS.has(toks[i])) return true;
    return false;
  }

  function hasStudySignals(text) {
    const toks = evidenceTokens(text);
    let n = 0;
    for (const w of toks) {
      if (!STUDY_WORDS.has(w)) continue;
      n += 1;
      if (w.length >= 6) return true;
    }
    return n >= 2;
  }

  /* Safe evidence is a safe score that clears the close line by the margin,
   * and leads the distraction score, or real study wording. */
  function safeEvidence(local) {
    if (!local || typeof local !== "object") return false;
    if (local.study) return true;
    /* A Home or viral list with no study words is not a confident leave. */
    if (local.navigationHeavy || local.genericTitle) return false;
    const s = Number(local.safe) || 0;
    const d = Number(local.distract) || 0;
    const close = local.closeCutoff != null ? Number(local.closeCutoff) : 0.47;
    const margin = local.marginCutoff != null ? Number(local.marginCutoff) : 0.04;
    return s >= close + margin && s >= d + margin;
  }

  /* A close is settled. A leave is settled only with safe evidence.
   * A thin leave still goes to Gemma. Allowlist, exceptions, and
   * interstitials do not. */
  function balancedSettles(local) {
    if (!local || typeof local !== "object") return false;
    if (local.source === "error" || local.source === "timeout") return false;
    if (local.source === "interstitial" || local.source === "allowlist" || local.source === "exception") return true;
    if (local.decision === "close") {
      /* A title that is only the site name does not settle a close.
       * Thorough still asks Gemma. A fandom-wiki title is a real close. */
      if (local.brandTitle && !local.fandomClose) return false;
      return true;
    }
    if (local.decision !== "leave" || local.stillUnsure) return false;
    /* A user page (github.io and the same kind of host) is not a confident
     * leave unless the page itself has study wording. Thorough asks Gemma.
     * A viral picture list is the same kind of thin leave. */
    if ((local.userContent || local.viralFeed) && !local.study) return false;
    return safeEvidence(local);
  }

  /* Page text never arrived. A confident similar title verdict stands. */
  function keepTitleClose(result) {
    if (!result || result.decision !== "uncertain") return result;
    const cat = String(result.category || "").trim().toLowerCase();
    if (!cat || cat === "other or unsure" || cat === "other/unsure") return result;
    if (result.similar !== true) return result;
    if (!(Number(result.confidence) >= 0.8)) return result;
    return Object.assign({}, result, { decision: "close", needText: false, titleVerdict: true });
  }

  function round4(n) { return Math.round(n * 10000) / 10000; }

  function planBackend(level, embedReady) {
    const useEmbed = level !== "light" && !!embedReady;
    return { backend: useEmbed ? "embedding" : "tfidf", tiebreak: level === "thorough" };
  }

  /* A Thorough check failed open. Uncertain and a clear no are real answers. */
  function thoroughFailed(result) {
    if (!result || typeof result !== "object") return true;
    const source = result.source || "";
    if (source === "timeout" || source === "error") return true;
    if (result.fallback === "balanced" && source !== "balanced-fallback") return true;
    return false;
  }

  /* The extension's Balanced verdict, marked so it is not stored as Thorough. */
  function asBalancedFallback(local, reason) {
    const r = Object.assign({}, local || { decision: "leave" });
    if (r.decision === "uncertain") {
      r.decision = "leave";
      r.stillUnsure = true;
    }
    r.source = "balanced-fallback";
    r.fallback = "balanced";
    if (reason) r.fallbackReason = String(reason).slice(0, 300);
    delete r.model;
    return r;
  }

  function judge(input) {
    try {
      const data = input.data;
      const url = input.url || "";
      const reason = input.chatScreen ? null : allowReason(data, url, input.extraAllow);
      if (reason) return { decision: "leave", source: "allowlist", reason };
      if (focusAid([url, input.title].concat(input.words || []).join(" ")))
        return { decision: "leave", source: "allowlist", reason: "focus aid", study: true };
      const host = hostOf(url);
      if (listedUrl(url, input.patterns) && !isSearchHost(data, host))
        return { decision: "close", source: "exact", reason: "on the watch list", host };
      if (isInterstitial(url, input.title))
        return { decision: "leave", source: "interstitial", reason: "interstitial page", host, skip: true };
      const pageText = input.text != null ? input.text : null;
      if (keywordHits(url, input.title, pageText, input.words, input.keywords))
        return { decision: "close", source: "keyword", reason: "matches a blocked keyword", host, needText: false };
      if (shorthandHitsUrl(url, input.history, input.learned))
        return { decision: "close", source: "shorthand", reason: "shortened distraction query", host, needText: false };
      const plan = planBackend(input.level || "balanced", input.embedReady && input.vector);
      const learned = input.learned || emptyProfile();
      const text = input.text != null ? input.text : candidateText(url, input.title, input.words);
      let scores = plan.backend === "embedding"
        ? scoreVectors(input.vector, input.protoVectors, learned)
        : scoreTfidf(data, input.patterns, text, learned, input.keywords);
      if (listedHost(host, learned.focusSites || []))
        scores = { distract: scores.distract, safe: Math.max(scores.safe, 0.5) };
      const named = (data && data.cutoffs) || {};
      const th = plan.backend === "embedding" ? named.balanced : named.light;
      if (!th || th.close == null) return { decision: "leave", source: "error", reason: "cutoffs missing" };
      const opinionOn = listedUrl(url, input.opinionHosts || []);
      let pushed = false;
      if (opinionOn && !clearlyFocus(scores)) {
        const adj = opinionAdjust(scores, th);
        if (adj.pushed) {
          scores = { distract: adj.distract, safe: adj.safe };
          pushed = true;
        }
      }
      let decision = decide(scores, th);
      let needText = false;
      const bare = !(input.words && input.words.length);
      const alone = addressAlone(url, input.title, input.words);
      const generic = titleIsGeneric(url, input.title) && bare;
      const brand = titleIsBrand(url, input.title);
      const brandBare = brand && bare;
      if ((alone || generic || brandBare) && decision === "close" && !pushed) { decision = "uncertain"; needText = true; }
      else if (brandBare && decision === "close") { decision = "uncertain"; needText = true; }
      else if (pushed && decision === "close" && (alone || generic) && bare) needText = true;
      else if (decision === "uncertain" && bare) needText = true;
      const study = hasStudySignals([input.title || ""].concat(input.words || []).join(" "));
      const fandomClose = fandomBrand(input.title) && !referenceHost(url) && !study;
      if (fandomClose) { decision = "close"; needText = false; }
      const gentle = input.strictness === "gentle" && opinionOn && decision === "close" && !fandomClose;
      const navHeavy = navigationHeavy(input.title, input.words);
      const genericTitle = titleIsGeneric(url, input.title);
      return {
        decision, source: pushed && decision === "close" ? "lumi-opinion" : plan.backend, backend: plan.backend,
        tiebreak: plan.tiebreak && decision === "uncertain" && !alone,
        distract: round4(scores.distract), safe: round4(scores.safe),
        margin: round4(scores.distract - scores.safe), needText, host, pass: (input.words && input.words.length) ? 2 : 1,
        closeCutoff: th.close, marginCutoff: th.margin,
        study: study || undefined,
        navigationHeavy: navHeavy || undefined,
        genericTitle: genericTitle || undefined,
        opinion: opinionOn || undefined,
        brandTitle: (brand && !fandomClose) || undefined,
        fandomClose: fandomClose || undefined,
        userContent: userContentHost(url) || undefined,
        viralFeed: viralHost(url) || undefined,
        gentle: gentle || undefined
      };
    } catch (e) {
      return { decision: "leave", source: "error", reason: String(e && e.message || e) };
    }
  }

  function emptySide() { return { terms: {}, termHits: {}, weight: 0, count: 0, centroid: null }; }

  function emptyProfile() {
    return { version: 1, distract: emptySide(), safe: emptySide(), signals: [], focusSites: [] };
  }

  function pruneTerms(terms) {
    const keys = Object.keys(terms);
    if (keys.length <= MAX_TERMS) return terms;
    keys.sort((a, b) => terms[b] - terms[a] || (a < b ? -1 : 1));
    const next = {};
    for (const k of keys.slice(0, MAX_TERMS)) next[k] = terms[k];
    return next;
  }

  function fold(profile, sample) {
    const polarity = sample && sample.polarity === "safe" ? "safe" : "distract";
    const w = sample && sample.weight > 0 ? sample.weight : MARK_WEIGHT;
    const next = profile ? JSON.parse(JSON.stringify(profile)) : emptyProfile();
    if (!next.distract) next.distract = emptySide();
    if (!next.safe) next.safe = emptySide();
    if (!next.signals) next.signals = [];
    const side = next[polarity];
    if (!side.termHits) side.termHits = {};
    const tf = termWeights(sample && sample.text || "", sample && sample.data);
    for (const t in tf) {
      if (genericTerm(t, sample && sample.data)) continue;
      side.terms[t] = (side.terms[t] || 0) + tf[t] * w;
      side.termHits[t] = (side.termHits[t] || 0) + 1;
    }
    side.terms = pruneTerms(side.terms);
    const kept = side.terms;
    const hits = {};
    for (const t in side.termHits) if (kept[t]) hits[t] = side.termHits[t];
    side.termHits = hits;
    side.weight += w;
    side.count += 1;
    side.centroid = null;
    if (sample && sample.host) {
      next.signals.push({
        host: sample.host, at: sample.now || 0, polarity, weight: w
      });
      if (next.signals.length > MAX_SIGNALS) next.signals = next.signals.slice(-MAX_SIGNALS);
    }
    return next;
  }

  function noteClose(log, host, now) {
    const next = (log || []).concat(host ? [{ host, at: now }] : []);
    return next.filter(e => e && e.host && now - e.at <= REOPEN_GRACE_MS).slice(-30);
  }

  function takeReopen(log, host, now) {
    let hit = false;
    const next = [];
    for (const e of log || []) {
      if (!e || now - e.at > REOPEN_GRACE_MS) continue;
      if (!hit && e.host === host) { hit = true; continue; }
      next.push(e);
    }
    return { log: next, hit };
  }

  /*
   * Thorough focus check. A confident model close stands unless the page is
   * nearer the user's focus examples than their distraction examples by
   * FOCUS_MARGIN. Host and title are embedded separately and averaged. Page
   * words join the title on the second pass. Generic words are not evidence.
   * A missing embedding leaves the close alone. Embed one phrase at a time:
   * the bundled WASM session rejects overlapping runs.
   */
  const FOCUS_MARGIN = 0.05;
  const EVIDENCE_SKIP = new Set([
    "wiki", "page", "reader", "game", "news", "chat", "thread", "article"
  ]);
  const NAV_WORDS = new Set([
    "home", "spotlight", "menu", "index", "welcome", "untitled", "loading",
    "moment", "just", "please", "wait", "redirect", "redirecting", "dashboard",
    "login", "signin", "signon", "navigation", "nav", "browse", "explore",
    "discover", "featured", "trending", "popular", "official", "main"
  ]);
  /* Chrome around a page. It is not study evidence and it does not describe the title. */
  const PAGE_CHROME = new Set([
    "review", "reviews", "rating", "ratings", "cast", "director", "trailer",
    "watchlist", "follow", "share", "comment", "comments", "subscribe", "cookie",
    "privacy", "signup", "episode", "episodes", "chapter", "film", "films",
    "movie", "movies", "poster", "soundtrack", "member", "members", "profile",
    "notification", "notifications", "footer", "header", "search", "about",
    "contact", "settings", "star", "stars", "list", "lists", "user", "users",
    "read", "reading", "video", "videos", "photo", "photos", "image", "images",
    "click", "here", "site", "download", "free", "account", "app"
  ]);

  /* 0.80 stays at FOCUS_MARGIN. 0.95 needs a clearly larger gap. */
  function focusMarginFor(confidence) {
    const c = typeof confidence === "number" && isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0.8;
    return FOCUS_MARGIN + Math.max(0, c - 0.8) * 0.5;
  }

  function contentTokens(title, pageWords) {
    return evidenceTokens([title || ""].concat(pageWords || []).join(" ")).filter(w => !NAV_WORDS.has(w) && !PAGE_CHROME.has(w));
  }

  function navigationHeavy(title, pageWords) {
    const raw = evidenceTokens([title || ""].concat(pageWords || []).join(" "));
    if (!raw.length) return false;
    const content = contentTokens(title, pageWords);
    if (content.length >= 2) return false;
    if (content.length === 1 && content[0].length >= 6) return false;
    return true;
  }

  function sameSite(a, b) {
    const ha = String(a || "").toLowerCase().replace(/^www\./, "");
    const hb = String(b || "").toLowerCase().replace(/^www\./, "");
    if (!ha || !hb) return false;
    return ha === hb || ha.endsWith("." + hb) || hb.endsWith("." + ha);
  }

  function evidenceTokens(text) {
    const out = [];
    const re = /[a-z0-9]+/g;
    const s = String(text || "").toLowerCase();
    let m;
    while ((m = re.exec(s))) {
      const w = m[0];
      if (w.length > 1 && !EVIDENCE_SKIP.has(w)) out.push(w);
    }
    return out;
  }

  function evidenceVocab(texts) {
    const vocab = new Set();
    for (const text of texts || []) {
      for (const word of evidenceTokens(text)) {
        if (word.length >= 3) vocab.add(word);
      }
    }
    return vocab;
  }

  function evidencePhrase(text, vocab) {
    const prefs = [];
    vocab.forEach(w => { if (w.length >= 3) prefs.push(w); });
    prefs.sort((a, b) => b.length - a.length);
    const out = [];
    for (const token of evidenceTokens(text)) {
      if (vocab.has(token)) { out.push(token); continue; }
      let hit = null;
      for (const pref of prefs) {
        if (token.length > pref.length + 2 && (token.startsWith(pref) || token.endsWith(pref))) {
          hit = pref;
          break;
        }
      }
      if (!hit) { out.push(token); continue; }
      const rest = token.startsWith(hit) ? token.slice(hit.length) : token.slice(0, -hit.length);
      if (rest.length < 3 || EVIDENCE_SKIP.has(rest)) { out.push(token); continue; }
      out.push(hit);
      out.push(rest);
    }
    return out.join(" ");
  }

  function hasFocus(learned) {
    learned = learned || {};
    const sites = (learned.focusSites || []).filter(h => typeof h === "string" && h.trim());
    if (sites.length) return true;
    const terms = (learned.safe && learned.safe.terms) || {};
    for (const w of Object.keys(terms)) {
      const weight = terms[w];
      if (typeof weight === "number" && weight > 0) return true;
    }
    return false;
  }

  function weightedTexts(terms) {
    const out = [];
    for (const term of Object.keys(terms || {})) {
      const weight = terms[term];
      if (typeof term === "string" && typeof weight === "number" && weight > 0 && term.trim())
        out.push(term.trim());
    }
    return out;
  }

  function exemplarPhrases(items) {
    const out = [];
    for (const item of items || []) {
      const phrase = item && item.text;
      if (typeof phrase === "string" && phrase.trim().indexOf(" ") !== -1) out.push(phrase.trim());
    }
    return out;
  }

  function focusAndDistractTexts(learned, patterns) {
    learned = learned || {};
    const focus = [];
    for (const site of learned.focusSites || []) {
      if (typeof site === "string" && site.trim()) focus.push(site.trim());
    }
    focus.push.apply(focus, weightedTexts(learned.safe && learned.safe.terms));
    focus.push.apply(focus, exemplarPhrases(learned.exemplars && learned.exemplars.safe));
    const distract = [];
    for (const pattern of patterns || []) {
      if (typeof pattern === "string" && pattern.trim() && pattern.trim().charAt(0) !== "!")
        distract.push(pattern.trim());
    }
    distract.push.apply(distract, weightedTexts(learned.distract && learned.distract.terms));
    distract.push.apply(distract, exemplarPhrases(learned.exemplars && learned.exemplars.distract));
    return [focus, distract];
  }

  function unitAdd(left, right) {
    const total = left.map((a, i) => a + right[i]);
    let norm = 0;
    for (const x of total) norm += x * x;
    norm = Math.sqrt(norm) || 1;
    return total.map(x => x / norm);
  }

  function dot(left, right) {
    let s = 0;
    const n = Math.min(left.length, right.length);
    for (let i = 0; i < n; i++) s += left[i] * right[i];
    return s;
  }

  function uniquePhrases(source, vocab) {
    const dest = [];
    const seen = new Set();
    for (const text of source) {
      const phrase = evidencePhrase(text, vocab);
      if (phrase && !seen.has(phrase)) {
        seen.add(phrase);
        dest.push(phrase);
      }
    }
    return dest;
  }

  async function focusKeepsOpen(host, title, learned, patterns, pageWords, embed, opts) {
    opts = opts || {};
    /* Default Close tab uses 1.6.0: flat 0.05, no word filter, no recent-close skip. */
    if (opts.gold) {
      if (typeof embed !== "function" || !hasFocus(learned)) return false;
      const words = pageWords || [];
      const sides = focusAndDistractTexts(learned, patterns);
      const vocab = evidenceVocab(sides[0].concat(sides[1]));
      const focusPhrases = uniquePhrases(sides[0], vocab);
      const distractPhrases = uniquePhrases(sides[1], vocab);
      if (!focusPhrases.length || !distractPhrases.length) return false;
      const hostPhrase = evidencePhrase(host || "", vocab);
      const titlePhrase = evidencePhrase([title || ""].concat(words).join(" "), vocab);
      if (!hostPhrase && !titlePhrase) return false;
      const order = [];
      const seen = new Set();
      for (const phrase of focusPhrases.concat(distractPhrases, [hostPhrase, titlePhrase])) {
        if (phrase && !seen.has(phrase)) { seen.add(phrase); order.push(phrase); }
      }
      const vectors = {};
      for (const phrase of order) {
        let vector = null;
        try { vector = await embed(phrase); } catch (e) { vector = null; }
        if (!vector || !vector.length) return false;
        vectors[phrase] = vector;
      }
      let page;
      if (hostPhrase && titlePhrase) page = unitAdd(vectors[hostPhrase], vectors[titlePhrase]);
      else page = vectors[hostPhrase || titlePhrase];
      let nearFocus = -Infinity, nearDistract = -Infinity;
      for (const phrase of focusPhrases) nearFocus = Math.max(nearFocus, dot(page, vectors[phrase]));
      for (const phrase of distractPhrases) nearDistract = Math.max(nearDistract, dot(page, vectors[phrase]));
      return (nearFocus - nearDistract) >= FOCUS_MARGIN;
    }
    if (listedHost(host, patterns)) return false;
    if ((opts.closedHosts || []).some(h => sameSite(host, h))) return false;
    const words = (pageWords || []).filter(w => {
      const t = String(w || "").toLowerCase();
      return t && !NAV_WORDS.has(t) && !PAGE_CHROME.has(t);
    });
    const confidence = typeof opts.confidence === "number" && isFinite(opts.confidence) ? opts.confidence : 0.8;
    const blob = [title || ""].concat(words).join(" ");
    /* A known reference host, or vim/docs/API in the title or path, stays open.
     * Games, social roleplay chat, anime, manga, and memes do not take this
     * branch unless the host itself is on the reference list. */
    /* Default Thorough (gold) uses the 1.6.0 focus comparison only. */
    if (!opts.gold && hasTechnicalReference(opts.url || host, title, words, opts.category)) return true;
    if (!opts.gold && navigationHeavy(title, words)) return false;
    if (!opts.gold && !hasStudySignals(blob)) return false;
    if (typeof embed !== "function" || !hasFocus(learned)) return false;
    const sides = focusAndDistractTexts(learned, patterns);
    const vocab = evidenceVocab(sides[0].concat(sides[1]));
    const focusPhrases = uniquePhrases(sides[0], vocab);
    const distractPhrases = uniquePhrases(sides[1], vocab);
    if (!focusPhrases.length || !distractPhrases.length) return false;
    const hostPhrase = evidencePhrase(host || "", vocab);
    const titlePhrase = evidencePhrase([title || ""].concat(words).join(" "), vocab);
    if (!hostPhrase && !titlePhrase) return false;
    const order = [];
    const seen = new Set();
    for (const phrase of focusPhrases.concat(distractPhrases, [hostPhrase, titlePhrase])) {
      if (phrase && !seen.has(phrase)) {
        seen.add(phrase);
        order.push(phrase);
      }
    }
    const vectors = {};
    for (const phrase of order) {
      let vector = null;
      try { vector = await embed(phrase); } catch (e) { vector = null; }
      if (!vector || !vector.length) return false;
      vectors[phrase] = vector;
    }
    let page;
    if (hostPhrase && titlePhrase) page = unitAdd(vectors[hostPhrase], vectors[titlePhrase]);
    else page = vectors[hostPhrase || titlePhrase];
    let nearFocus = -Infinity;
    for (const phrase of focusPhrases) nearFocus = Math.max(nearFocus, dot(page, vectors[phrase]));
    let nearDistract = -Infinity;
    for (const phrase of distractPhrases) nearDistract = Math.max(nearDistract, dot(page, vectors[phrase]));
    return (nearFocus - nearDistract) >= focusMarginFor(confidence);
  }

  function hashEmbed(text, data, dim) {
    dim = dim || 32;
    const v = new Array(dim).fill(0);
    for (const t of tokenize(text, data)) {
      let h = 2166136261;
      for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619);
      v[Math.abs(h) % dim] += (h & 1) ? 1 : -1;
    }
    let n = 0;
    for (const x of v) n += x * x;
    n = Math.sqrt(n);
    if (n) for (let i = 0; i < dim; i++) v[i] /= n;
    return v;
  }

  /* 1.6.0 Thorough categories and prompt. Default close-tab mode uses these. */
  const THOROUGH_DISTRACT = [
    "fanfiction or web fiction", "memes or humor", "fandom wiki or tv tropes", "fan art or image board",
    "AI character chat or generator", "webcomic or manga", "social feed or forum",
    "entertainment, gaming or gadget news", "video or streaming", "movies or TV streaming", "games",
    "sexually explicit or adult content"
  ];
  const THOROUGH_SAFE = [
    "school or course site", "science or math learning", "programming or documentation",
    "email, calendar or productivity", "banking or finance", "shopping", "general news",
    "health or government", "other or unsure"
  ];
  const THOROUGH_SYSTEM = (
    "You sort websites for a student's focus timer. He keeps a list of sites that pull him away from " +
    "schoolwork. Put the NEW site into exactly one category from this list: " +
    THOROUGH_DISTRACT.concat(THOROUGH_SAFE).join("; ") + ". " +
    "Judge what the site is mainly for, using its name, address and title. Learning sites (physics, " +
    "maths, chemistry, homework help, lectures) are 'science or math learning' even if they look fun. " +
    "Tutorials, Vim, LaTeX, and course notes are 'programming or documentation' or " +
    "'science or math learning'. " +
    "When focus examples are listed, judge reference and study pages from those " +
    "examples and from the category descriptions, not from a site name. " +
    "A page that resembles the focus examples is 'science or math learning' or " +
    "'programming or documentation', not a fandom wiki. " +
    "When judging a search, classify the query's intent. Questions in history, " +
    "law, medicine, religion, literature, science, or the arts " +
    "(art history, art theory, music theory, film analysis) are schoolwork: " +
    "use 'school or course site', 'science or math learning', 'health or government', " +
    "or 'other or unsure' as fits. Use 'fandom wiki or tv tropes', 'fanfiction or web " +
    "fiction', or 'memes or humor' only when the search names a specific entertainment " +
    "title, franchise, creator, or meme, not a scholarly concept, primary source, or " +
    "legal or medical term. " +
    "A shortened, truncated, or misspelled name of a cartoon, TV show, game, or fandom " +
    "still belongs in an entertainment category (movies or TV streaming, games, " +
    "fanfiction or web fiction, or fandom wiki or tv tropes), not 'other or unsure'. " +
    "A search that is only the word art, fanart, or memes, with no field of study, is " +
    "browsing: use 'fan art or image board' or 'memes or humor'. Art history, art theory, " +
    "the art of war, and liberal arts are schoolwork. " +
    "A shortened given name plus a scientific term (a law, theorem, or equation) is " +
    "schoolwork, not a show. " +
    "Science, engineering, and mechanics magazines and their archives are " +
    "'science or math learning' or 'general news', not 'entertainment, gaming or gadget news'. " +
    "Use that entertainment category for games, consumer gadgets, and pop-culture tech, " +
    "not for how-things-work or engineering magazines. " +
    "Novelty toy sites, idle or clicker games, and 'spend a billionaire's money' games are 'games'. " +
    "A webcomic is 'webcomic or manga' even when its joke is about science or math. " +
    "Sexually explicit or adult entertainment (tube sites, cam sites, porn, NSFW galleries) is " +
    "'sexually explicit or adult content'. Use that category even if the site is not on the " +
    "student's list. " +
    "Sex education, reproductive health, medicine (STI information, clinic pages such as " +
    "Planned Parenthood, Mayo Clinic, or the CDC), biology and genetics (sex chromosomes, " +
    "sexual reproduction as a science topic), and news about those topics are not that " +
    "category: use 'health or government', 'science or math learning', 'school or course site', " +
    "or 'general news' as fits. " +
    "If it is not clearly a distraction category, use 'other or unsure'. " +
    "A title that is only Home, Welcome, or the site's own name is weak. If you do not recognise " +
    "the hostname, use 'other or unsure' with confidence at most 0.6. " +
    "If you recognise the site, use the category for what it is. reddit is 'social feed or forum'. " +
    "imgur is 'fan art or image board'. patreon is 'social feed or forum'. " +
    "Netflix, Hulu, and free movie or TV sites are 'movies or TV streaming'. None of those is an " +
    "AI character chat, and patreon is not programming or documentation. " +
    "Do not borrow a category from the example list just because the title is short. " +
    "confidence is how sure you are of the category, from 0.0 to 1.0. " +
    "Reply only with JSON: {\"category\": \"...\", \"confidence\": 0.0-1.0}."
  );

  function modelDecide(verdict) {
    if (!verdict) return "leave";
    const cat = String(verdict.category || "").trim().toLowerCase();
    if (cat === "other or unsure" || cat === "other/unsure") return "uncertain";
    const similar = verdict.similar === true;
    const confidence = Number(verdict.confidence);
    if (similar && confidence >= 0.8) return "close";
    if (verdict.similar === false && confidence >= 0.7) return "leave";
    return "uncertain";
  }

  /* Same post-process as 1.6.0 classify_strict: a bare address or a generic
   * title does not close on the first pass. A second-pass unsure leaves. */
  function topLearned(terms) {
    return Object.keys(terms || {}).filter(t => Number(terms[t]) > 0)
      .sort((a, b) => Number(terms[b]) - Number(terms[a]) || (a < b ? -1 : 1)).slice(0, 12);
  }

  /* 1.6.0 host/similar.py text_sample, including its stopword and boilerplate lists. */
  const STOPWORDS = new Set((
    "a about above after again against all also am an and any are aren as at be because been before being below " +
    "between both but by can cannot could did do does doing down during each few for from further get got had has " +
    "have having he her here hers herself him himself his how i if in into is it its itself just let me more most " +
    "my myself no nor not now of off on once only or other our ours ourselves out over own same she should so some " +
    "such than that the their theirs them themselves then there these they this those through to too under until up " +
    "very was we were what when where which while who whom why will with would you your yours yourself yourselves " +
    "one two new like may many much make made use used using via per within without upon yet ever every " +
    "http https www com org net html amp nbsp quot"
  ).split(/\s+/).filter(Boolean));
  const BOILERPLATE = new Set((
    "login log sign signin signup register account password cookie cookies privacy policy terms service conditions " +
    "menu home search subscribe newsletter share tweet follow copyright rights reserved contact help faq skip " +
    "content main navigation nav footer header sidebar toggle close open click here read more next previous prev " +
    "loading javascript enable browser advertisement ads sponsored accept reject settings preferences notifications"
  ).split(/\s+/).filter(Boolean));

  function textSample(text, top, headN) {
    top = top || 40;
    headN = headN == null ? 300 : headN;
    if (typeof text !== "string") return null;
    text = text.replace(/\s+/g, " ").trim().slice(0, 20000);
    if (text.length < 20) return null;
    const counts = new Map();
    const re = /[^\W\d_][^\W_]{2,24}/gu;
    const lower = text.toLowerCase();
    let m;
    while ((m = re.exec(lower))) {
      const w = m[0];
      if (STOPWORDS.has(w) || BOILERPLATE.has(w)) continue;
      counts.set(w, (counts.get(w) || 0) + 1);
    }
    const words = Array.from(counts.entries())
      .sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .slice(0, top)
      .map(kv => kv[0]);
    return { words: words, head: text.slice(0, headN) };
  }


  const SHORTHAND_STOP = {
    a:1, an:1, the:1, and:1, or:1, of:1, to:1, in:1, on:1, for:1, at:1, by:1,
    is:1, it:1, with:1, from:1, as:1, be:1, this:1, that:1, my:1, your:1
  };

  function shorthandTokens(text) {
    return String(text || "").toLowerCase().match(/[a-z0-9]+/g) || [];
  }
  function shorthandContent(text) {
    return shorthandTokens(text).filter(t => t.length >= 2 && !SHORTHAND_STOP[t]);
  }
  function shorthandTokenFit(qtok, ptok, last, exactPrior) {
    /* Directional: the query is trying to say the phrase token.
     * photon is not a typo of photo. */
    if (!qtok || !ptok) return false;
    if (qtok === ptok) return true;
    if (ptok.indexOf(qtok) === 0 && qtok.length >= 3) return true;
    if (last && exactPrior >= 1 && qtok.length >= 2 && ptok.length >= 4 && ptok.indexOf(qtok) === 0) return true;
    if (qtok.indexOf(ptok) === 0 && qtok !== ptok) return false;
    return Math.min(qtok.length, ptok.length) >= 5 && editsAtMost1(qtok, ptok);
  }
  function phraseFromSlug(text) {
    return String(text || "").toLowerCase().replace(/[._/|#]+/g, " ").replace(/-/g, " ").replace(/\s+/g, " ").trim();
  }
  function knownDistractPhrases(history, learned) {
    const phrases = [];
    const seen = {};
    function add(text) {
      let s = String(text || "").replace(/\s+/g, " ").trim().toLowerCase();
      if (!s || seen[s]) return;
      if (/blocked by cold turkey|just a moment|checking your browser|attention required|please wait/.test(s)) return;
      s = s.replace(/\s+at duckduckgo$/, "");
      if (s.indexOf(".") >= 0 && s.indexOf(" ") < 0) s = phraseFromSlug(s);
      const toks = shorthandContent(s);
      if (toks.length < 2) return;
      const key = toks.join(" ");
      if (seen[key]) return;
      seen[s] = seen[key] = true;
      phrases.push(key);
    }
    learned = learned || {};
    const terms = ((learned.distract || {}).terms) || {};
    Object.keys(terms).forEach(term => { if (term.indexOf(" ") >= 0) add(term); });
    history = history || {};
    const caught = history.caught || {};
    Object.keys(caught).forEach(host => {
      const h = String(host || "").toLowerCase().replace(/^www\./, "");
      if (isSearchHost({}, h)) return;
      add(phraseFromSlug(h));
      (caught[host].titles || []).forEach(title => {
        if (typeof title !== "string") return;
        add(title);
        if (title.indexOf("/") >= 0) {
          title.split(/[/?=&]/).forEach(part => {
            if (part.indexOf("-") >= 0 && part.length >= 8) add(phraseFromSlug(part));
          });
        }
      });
    });
    return phrases;
  }
  function alignPhrase(qt, pt) {
    if (qt.length < 2 || pt.length < 2) return false;
    for (let start = 0; start <= pt.length - qt.length; start++) {
      let exact = 0, ok = true;
      for (let i = 0; i < qt.length; i++) {
        const last = i === qt.length - 1;
        const ptok = pt[start + i];
        if (qt[i] === ptok) exact++;
        if (!shorthandTokenFit(qt[i], ptok, last, last ? exact : 0)) { ok = false; break; }
      }
      if (ok) return true;
    }
    return false;
  }
  function shorthandHits(query, history, learned) {
    const qt = shorthandContent(query || "");
    if (qt.length < 2) return false;
    let letters = 0;
    for (let i = 0; i < qt.length; i++) letters += qt[i].length;
    if (letters < 6) return false;
    const phrases = knownDistractPhrases(history, learned);
    for (let i = 0; i < phrases.length; i++) {
      if (alignPhrase(qt, shorthandContent(phrases[i]))) return true;
    }
    return false;
  }
  /* 1.9.1.9: one cut-off word ("spla") that starts the first word of a phrase he was caught on.
   * Only a tie-breaker after the page-text pass came back unsure. */
  function typoPrefixHit(query, history, learned) {
    const qt = shorthandContent(query || "");
    if (qt.length !== 1) return false;
    const q = qt[0];
    if (q.length < 4 || /^[0-9]+$/.test(q)) return false;
    const phrases = knownDistractPhrases(history, learned);
    for (let i = 0; i < phrases.length; i++) {
      const pt = shorthandContent(phrases[i]);
      if (!pt.length) continue;
      const w = pt[0];
      if (w.length >= 6 && w !== q && w.indexOf(q) === 0 && 2 * q.length >= w.length) return true;
    }
    return false;
  }
  function typoPrefixHitUrl(url, history, learned) {
    const q = searchQuery(url);
    return !!(q && typoPrefixHit(q, history, learned));
  }
  function shorthandHitsUrl(url, history, learned) {
    const q = searchQuery(url);
    return !!(q && shorthandHits(q, history, learned));
  }

    /* 1.6.0 History.summary. caught/topics/queries/keywords, capped at 700 characters. */
  function historySummary(h, limit) {
    h = h || {};
    const parts = [];
    const caught = Object.keys(h.caught || {}).map(k => [k, h.caught[k] || {}])
      .filter(kv => !isSearchHost({}, String(kv[0] || "").toLowerCase().replace(/^www\./, "")));
    caught.sort((a, b) => ((b[1].count || 0) - (a[1].count || 0)) || ((b[1].last || 0) - (a[1].last || 0)));
    if (caught.length) {
      parts.push("Previously caught: " + caught.slice(0, 15).map(kv => {
        const cat = kv[1].category;
        return kv[0] + (cat ? " (" + cat + ")" : "");
      }).join(", "));
    }
    const topics = h.topics || {};
    const top = Object.keys(topics).sort((a, b) => (topics[b] || 0) - (topics[a] || 0)).slice(0, 10);
    if (top.length) parts.push("Recurring topics: " + top.join(", "));
    const queries = (h.queries || []).slice(-8);
    if (queries.length) parts.push("Recent caught searches: " + queries.join("; "));
    const kw = (h.keywords || []).slice(0, 45);
    if (kw.length) parts.push("Keywords he blocks in Cold Turkey: " + kw.join(", "));
    return parts.join("\n").slice(0, limit || 700);
  }

  /* The user message 1.6.0's build_messages sends, including the closing question. */
  function thoroughUser(opts) {
    opts = opts || {};
    const data = opts.data || {};
    const learned = opts.learned || {};
    const patterns = opts.patterns || [];
    let path = "";
    try { path = new URL(opts.url || "").pathname.slice(0, 80); } catch (e) { path = ""; }
    const host = hostOf(opts.url || "") || "";
    const clean = patterns.filter(p => !isSearchHost({}, String(p || "").split("/")[0].split("?")[0].replace(/^www\./, "")));
    const lines = ["Distraction examples: " + clean.slice(0, 40).join(", ")];
    const dterms = topLearned((learned.distract || {}).terms);
    if (dterms.length) lines.push("Distraction words: " + dterms.join(", "));
    const focus = (learned.focusSites || []).filter(h => typeof h === "string").slice(0, 20);
    const sterms = topLearned((learned.safe || {}).terms);
    if (focus.length) lines.push("Focus examples: " + focus.join(", "));
    if (sterms.length) lines.push("Focus words: " + sterms.join(", "));
    const cats = data.categoryExemplars || {};
    if ((focus.length || sterms.length) && cats.safe && cats.safe.length)
      lines.push("Study and reference look like: " + cats.safe.join("; "));
    if ((focus.length || sterms.length) && cats.distract && cats.distract.length)
      lines.push("Distractions look like: " + cats.distract.join("; "));
    if (opts.history) lines.push(opts.history);
    let title = String(effectiveTitle(opts.url, opts.title) || "").trim().slice(0, 120);
    if (titleIsAddress(opts.url, title)) title = "";
    const q = searchQuery(opts.url);
    const searchPage = !!(q && isSearchHost({}, host));
    if (searchPage) {
      lines.push("NEW search: " + q);
      /* 1.9.1.9: DuckDuckGo/Bing "Including results for ..." line from the page text. */
      const corr = String(opts.corrected || "").trim();
      if (corr && corr.toLowerCase() !== String(q).trim().toLowerCase())
        lines.push("The search engine corrected it to: " + corr.slice(0, 120));
      lines.push("Tab title: " + (title || "(none)"));
      if (opts.words) {
        lines.push("Most frequent words on the page: " + opts.words.join(", "));
        lines.push("Page starts: " + String(opts.head || ""));
      }
      lines.push("A scholarly, historical, legal, medical, or religious-studies query is schoolwork, not fandom, fanfiction, or memes, unless it names a specific entertainment title, franchise, creator, or meme.");
      lines.push("Which category is this search?");
    } else {
      lines.push("NEW site: " + host + (path && path !== "/" ? path : ""));
      lines.push("Tab title: " + (title || "(none)"));
      if (q && title.toLowerCase().indexOf(q.toLowerCase()) < 0) lines.push("Search query: " + q);
      if (opts.words) {
        lines.push("Most frequent words on the page: " + opts.words.join(", "));
        lines.push("Page starts: " + String(opts.head || ""));
      }
      lines.push("Which category is the NEW site?");
    }
    return lines.join("\n");
  }

  function thoroughFromVerdict(url, title, verdict, pass) {
    if (!verdict || typeof verdict.similar !== "boolean")
      return { decision: "leave", source: "error", reason: "unparseable model reply" };
    let d = modelDecide(verdict);
    const p = pass === 2 ? 2 : 1;
    /* A search URL already carries the query. Do not downgrade a close just
     * because Firefox is still showing the address as the tab title. */
    if (p === 1 && d === "close" && !searchQuery(url)
        && (addressAlone(url, title, null) || titleIsGeneric(url, title)))
      d = "uncertain";
    if (p === 2 && d === "uncertain") d = "leave";
    if (d === "close" && focusAid(candidateText(url, title))) d = "leave";
    return {
      decision: d, source: "model", similar: verdict.similar,
      confidence: verdict.confidence, category: verdict.category || "",
      pass: p, needText: d === "uncertain"
    };
  }

  /* 1.9.1.7: a model close on a search page in a fan-content category is
   * double-checked with one short question: is this search study or fun?
   * Scholarly queries ("frank starling law of the heart", "unreliable narrator
   * in the great gatsby") were sometimes labelled fanfiction. The confirm prompt
   * also treats animated-series seasons called "books" (Infinity Train book 3)
   * as fun, so a cartoon is not mistaken for a class novel. Keyword,
   * shorthand and watch-list closes never reach this check. */
  const CONFIRM_CATEGORIES = [
    "fanfiction or web fiction", "memes or humor", "fandom wiki or tv tropes", "fan art or image board",
    "sexually explicit or adult content"
  ];
  const CONFIRM_SYSTEM = (
    "You check one web search a student typed. Decide what the person wants.\n" +
    "study = learning about a real subject: science, medicine, biology, physiology, chemistry, physics, math, law, history, " +
    "literature or a book's themes and characters for class, philosophy, religion, economics, art history, languages, " +
    "or how to do something. Laws, theorems, effects, equations and methods named after a person are study. " +
    "A novel or play taught in class (The Great Gatsby, Hamlet) is study.\n" +
    "fun = fan content or entertainment: fanfiction, fan art, fandom wikis, memes, video games, TV shows, anime, " +
    "cartoons, animated series, movies, web fiction, celebrity or franchise news, or a time-wasting toy site.\n" +
    "Animated series and TV shows are fun even when a season is called a book " +
    "(for example Infinity Train book 3 or Adventure Time). Do not treat a show or cartoon title as a book for class. " +
    "A query that names a season, episode, or installment of a show or cartoon is fun, even if you do not recognise the title.\n" +
    "Shorthand or misspelled names of games, shows or fandoms are fun. " +
    "A short, incomplete title of a cartoon, anime, or show is fun even when a word is cut off " +
    "(a first name plus univ is a show called Universe, not a university, unless the query names a real school).\n" +
    "A search that is only the word art, fanart, or memes is fun (browsing), not a class topic. " +
    "Art history, art theory, the art of war, and liberal arts are study. " +
    "Sex education, reproductive health, medicine (STI or sexual health), biology and genetics " +
    "(sex chromosomes), and news about those topics are study. A query that uses the word sex " +
    "for health, education, or science is study. " +
    "Sexually explicit or adult content (porn, NSFW entertainment, adult tube or cam sites) is " +
    "fun, not study. A search that is only porn, nsfw, or xxx, or that names a well-known adult " +
    "site, is fun. " +
    "A greeting or a generic practical lookup (hello, hi, weather, translate, calculator, news, dictionary) " +
    "is not entertainment. Reply study.\n" +
    'Reply only with JSON: {"kind": "study" or "fun"}'
  );
  const BARE_FUN_QUERIES = { art: 1, fanart: 1, memes: 1, "fan art": 1, "fan-art": 1, "fan_art": 1, porn: 1, porno: 1, nsfw: 1, xxx: 1 };
  const GENERIC_TOKENS = {};
  "hello hi hey hiya yo greetings world there everyone all good morning afternoon evening night how are you whats what is the a an test testing ok okay thanks thank weather forecast today tomorrow time date translate translation calculator calc news dictionary define definition near me map maps".split(" ").forEach(w => { GENERIC_TOKENS[w] = 1; });
  function shouldConfirmUncertain(url) {
    const q = String(searchQuery(url) || "").trim().toLowerCase().replace(/\s+/g, " ");
    if (!q) return false;
    if (BARE_FUN_QUERIES[q]) return true;
    const tokens = q.match(/[a-z0-9]+/g) || [];
    // Greetings and generic lookups (hello world, weather today) are never typo show names.
    if (tokens.length && tokens.every(t => GENERIC_TOKENS[t])) return false;
    return tokens.length >= 2;
  }
  function needsConfirm(url, out) {
    if (!out || out.source !== "model" || !searchQuery(url)) return false;
    if (out.decision === "close"
        && CONFIRM_CATEGORIES.indexOf(String(out.category || "").toLowerCase()) >= 0) return true;
    if (out.decision === "uncertain") return shouldConfirmUncertain(url);
    return false;
  }
  function confirmUser(url) {
    return 'Search: "' + String(searchQuery(url) || "").slice(0, 200) + '"';
  }
  /* 1.9.1.9: worked examples help the small model recognise less famous
   * shows, games and web fiction (Undertale, Bluey, Worm, Infinity Train)
   * instead of calling them study. None of these examples is in the eval sets.
   * A search with a named-concept word (law, theorem, theory, effect...) keeps
   * the plain 1.9.1.8 prompt, which reads "Frank Starling law" and
   * "meme theory Dawkins" as study more reliably. */
  const CONFIRM_EXAMPLES = [
    ["hollow knight hornet", "fun"], ["le chatelier principle", "study"], ["arcane jinx", "fun"],
    ["odyssey book 9 cyclops", "study"], ["metal family season 2", "fun"], ["the crucible abigail motives", "study"],
    ["dead cells boss order", "fun"], ["gauss law cylinder", "study"],
    ["human sex chromosome aneuploidy", "study"], ["chaturbate", "fun"]
  ];
  const CONCEPT_WORDS = /\b(laws?|theorems?|theory|theories|principles?|equations?|effects?|lemmas?|paradox|constants?|hypothesis|conjecture|syndrome)\b/;
  function confirmNamedConcept(url) {
    const q = String(searchQuery(url) || "").toLowerCase();
    return CONCEPT_WORDS.test(q) && !/\bfan theor(y|ies)\b/.test(q);
  }
  function confirmMessages(url) {
    const m = [{ role: "system", content: CONFIRM_SYSTEM }];
    if (!confirmNamedConcept(url)) {
      CONFIRM_EXAMPLES.forEach(e => {
        m.push({ role: "user", content: 'Search: "' + e[0] + '"' });
        m.push({ role: "assistant", content: '{"kind": "' + e[1] + '"}' });
      });
    }
    m.push({ role: "user", content: confirmUser(url) });
    return m;
  }
  /* "study" turns the close into leave. "fun", an error or an odd reply keeps the close. */
  function applyConfirm(out, raw) {
    let kind = "";
    try {
      const m = String(raw || "").match(/\{[\s\S]*\}/);
      kind = m ? String(JSON.parse(m[0]).kind || "").toLowerCase() : "";
    } catch (e) { kind = ""; }
    /* 1.9.1.9: an unsure first look that reads as study still gets the page-text
     * look, so a cut-off game or show name ("death stran") is judged from its
     * results instead of being left open on the query alone. */
    if (kind === "study" && out.decision === "uncertain" && out.pass !== 2)
      return Object.assign({}, out, { confirm: "study", needText: true });
    if (kind === "study") return Object.assign({}, out, { decision: "leave", confirm: "study", needText: false,
      reason: "search reads as study" });
    if (kind === "fun" && out.decision === "uncertain") return Object.assign({}, out, { decision: "close", confirm: "fun", needText: false,
      reason: "search reads as fun" });
    return Object.assign({}, out, { confirm: kind || "unparsed" });
  }

  function parseModelVerdict(raw) {
    let obj = raw;
    if (typeof raw === "string") {
      const m = raw.match(/\{[\s\S]*\}/);
      if (!m) return null;
      try { obj = JSON.parse(m[0]); } catch (e) { return null; }
    }
    if (!obj || typeof obj !== "object") return null;
    let similar = obj.similar;
    const cat = typeof obj.category === "string" ? obj.category.replace(/\s+/g, " ").trim().slice(0, 40) : "";
    if (typeof similar !== "boolean" && cat) {
      const low = cat.toLowerCase();
      if (THOROUGH_DISTRACT.some(c => c.toLowerCase() === low)) similar = true;
      else if (THOROUGH_SAFE.some(c => c.toLowerCase() === low)) similar = false;
    }
    if (typeof similar === "string") {
      const s = similar.trim().toLowerCase();
      if (s === "yes" || s === "true") similar = true;
      else if (s === "no" || s === "false") similar = false;
    }
    if (typeof similar !== "boolean") return null;
    let c = obj.confidence;
    if (typeof c === "string") c = Number(c.replace("%", "")) / (String(obj.confidence).indexOf("%") >= 0 ? 100 : 1);
    if (typeof c !== "number" || !isFinite(c)) return null;
    if (c > 1) c = c <= 100 ? c / 100 : 1;
    c = Math.max(0, Math.min(1, c));
    return { similar, confidence: Math.round(c * 1000) / 1000, category: cat };
  }

  const api = {
    MILD_WEIGHT, MARK_WEIGHT, REOPEN_GRACE_MS, stem, tokenize, hostOf, searchQuery, effectiveTitle, allowReason,
    typoNear, typoToken, editsAtMost1, correctedQuery, keywordHits, shorthandHits, shorthandHitsUrl,
    isAuthHost, exactMatch, listedHost, listedUrl, familyIds, exemplarSpec, candidateText, addressAlone,
    titleIsGeneric, titleIsBrand, titleIsAddress, fandomBrand, isInterstitial, scoreTfidf, scoreVectors, decide, clearlyFocus, opinionAdjust,
    balancedSettles, safeEvidence, hasStudySignals, hasTechnicalReference, strongDistraction,
    hardDistraction, referenceHost, userContentHost, viralHost, pageScopeKey,
    keepTitleClose, judge,
    planBackend, emptyProfile, fold, noteClose, takeReopen, hashEmbed, cosineArr, pruneTerms: pruneTerms,
    FOCUS_MARGIN, focusMarginFor, navigationHeavy, evidenceTokens, evidenceVocab, evidencePhrase,
    hasFocus, focusKeepsOpen, thoroughFailed, asBalancedFallback,
    THOROUGH_SYSTEM, THOROUGH_DISTRACT, THOROUGH_SAFE, modelDecide, thoroughFromVerdict, parseModelVerdict,
    focusAid, isSearchHost, looksLikeSearchResults, looksLikeSearchHome,
    thoroughUser, textSample, historySummary, typoPrefixHit, typoPrefixHitUrl,
    CONFIRM_CATEGORIES, CONFIRM_SYSTEM, CONFIRM_EXAMPLES, needsConfirm, confirmUser, confirmNamedConcept, confirmMessages, applyConfirm
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SimilarLogic = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
