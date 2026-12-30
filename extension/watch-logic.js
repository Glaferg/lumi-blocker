"use strict";
/*
 * Pure rules for the timed watch window (no browser APIs, so it can be unit-tested).
 * State: { active, startedAt, endsAt, patterns[], exceptions[], similar, closedCount,
 *          similarClosedCount, recent[], notified }  (times in ms)
 *  - similar: semantic "similar site" checks. Can be switched on while active, never off.
 *  - exceptions: hosts never closed (e.g. music.youtube.com). A host/path from
 *             "Not a distraction" keeps that one page. Set at the start, or by that button.
 *  - A listed host closes that host, www, and its other subdomains, instantly,
 *    the way Cold Turkey does. Sign-in hosts and user exceptions never close.
 *  - start:   1-720 minutes (12 hours). If a window is active it can only be EXTENDED
 *             (endsAt = max) and patterns only grow (union).
 *  - stop:    planStop (Lumi plugin) can only shorten the window to startedAt + 15 min.
 *             The default wait mode schedules a 15-minute pending stop that ends the
 *             watch when it comes due, and cannot be shortened or cancelled.
 */
(function (root) {
  const MIN_MINUTES = 1, MAX_MINUTES = 720, STOP_FLOOR_MS = 15 * 60 * 1000, MAX_PATTERNS = 500;
  const DEFAULT_MINUTES = 15, HAPPY_FRACTION = 0.9;
  const LEVELS = { light: 0, balanced: 1, thorough: 2 };
  const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

  function normalizePattern(p) {
    if (typeof p !== "string") return null;
    let s = p.trim().toLowerCase();
    if (!s || s.startsWith("#")) return null;
    const hadScheme = /^[a-z][a-z0-9+.-]*:\/\//.test(s);
    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");   // scheme
    // A pasted URL still means the whole site. A bare host/path is a path prefix.
    if (hadScheme || s.indexOf("/") < 0) {
      // Pasted URLs (with a scheme) still mean the whole site. A host?q= key
      // from Ctrl+Alt+S must keep the identifying query, never collapse to the host.
      const ident = hadScheme ? "" : patternIdent(s);
      s = s.split(/[\/?#]/)[0];
      s = s.replace(/:\d+$/, "");
      s = s.replace(/^\*\./, "").replace(/^www\./, "").replace(/\.$/, "");
      if (!HOST_RE.test(s)) return null;
      return ident ? s + ident : s;
    }
    const cut = s.split(/[?#]/)[0];
    const slash = cut.indexOf("/");
    let host = cut.slice(0, slash).replace(/:\d+$/, "").replace(/^\*\./, "").replace(/^www\./, "").replace(/\.$/, "");
    let path = cut.slice(slash).replace(/\/+$/, "");
    if (!HOST_RE.test(host)) return null;
    const ident = patternIdent(s);
    if (!path) return ident ? host + ident : host;
    if (!/^\/[a-z0-9._~-]+(\/[a-z0-9._~-]+)*$/.test(path)) return null;
    return host + path + ident;
  }

  /* Keep one identifying query (v, q, ...) so a marked search is that query only. */
  function patternIdent(s) {
    const q = String(s || "").indexOf("?");
    if (q < 0) return "";
    let params;
    try { params = new URLSearchParams(String(s).slice(q + 1)); } catch (e) { return ""; }
    for (let i = 0; i < IDENT_PARAMS.length; i++) {
      const name = IDENT_PARAMS[i];
      const val = params.get(name);
      if (val && String(val).trim()) return "?" + name + "=" + String(val).trim().toLowerCase().slice(0, 180);
    }
    return "";
  }

  function normalizePatterns(list) {
    const ok = [], bad = [];
    for (const p of list || []) {
      const n = normalizePattern(p);
      if (n) { if (!ok.includes(n)) ok.push(n); } else if (typeof p === "string" && p.trim() && !p.trim().startsWith("#")) bad.push(p);
    }
    return { ok, bad };
  }

  function bareHost(host) {
    return String(host || "").toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  }

  function hostMatches(host, patterns) {
    if (typeof host !== "string" || !host) return false;
    host = host.toLowerCase().replace(/\.$/, "");
    return patterns.some(p => host === p || host.endsWith("." + p));
  }

  /* Instant list match: the host, www, and every other subdomain.
   * Keep in step with similar-logic.js listedHost and host/scoring.py listed_host.
   * Sign-in hosts are refused earlier, in urlMatches. */
  function listedPage(host, patterns) {
    const h = bareHost(host);
    if (!h) return false;
    return (patterns || []).some(p => {
      const raw = String(p || "").toLowerCase();
      if (raw.indexOf("/") >= 0) return false;
      const b = bareHost(raw);
      return !!b && (h === b || h.endsWith("." + b));
    });
  }

  function listedUrl(url, patterns) {
    let u;
    try { u = new URL(url); } catch (e) { return false; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const keys = pageScopeKeys(url);
    if (keys.length && (patterns || []).some(p => keys.indexOf(String(p || "").toLowerCase().replace(/^www\./, "")) !== -1))
      return true;
    if (listedPage(u.hostname, patterns)) return true;
    const host = bareHost(u.hostname);
    let path = u.pathname || "/";
    if (path.length > 1) path = path.replace(/\/+$/, "");
    path = path.toLowerCase();
    return (patterns || []).some(p => {
      const raw = String(p || "").toLowerCase().replace(/^www\./, "");
      const slash = raw.indexOf("/");
      if (slash < 0) return false;
      const ph = bareHost(raw.slice(0, slash));
      const pp = raw.slice(slash).replace(/\/+$/, "") || "/";
      if (!ph || !(host === ph || host.endsWith("." + ph))) return false;
      return path === pp || path.startsWith(pp + "/");
    });
  }

  /* Sign-in and SSO hosts never close, even when the parent host is listed.
   * Keep in step with similar-logic.js isAuthHost and host/scoring.py is_auth_host. */
  function isAuthHost(host) {
    const h = bareHost(host);
    if (!h || h.indexOf(".") < 0) return false;
    const label = h.split(".")[0];
    if (/^(accounts|account|login|signin|signon|logon|auth|sso|idp|oauth|cas|duo|appleid)$/.test(label)) return true;
    if (h === "duosecurity.com" || h.endsWith(".duosecurity.com")) return true;
    if (h === "id.apple.com") return true;
    return false;
  }

  /* Host exceptions cover that host. A host/path or host?q= exception covers that page only.
   * A bare search-engine host never covers other searches on that engine. */
  function exceptionCovers(url, exceptions) {
    let u;
    try { u = new URL(url); } catch (e) { return false; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = bareHost(u.hostname);
    let path = u.pathname || "/";
    if (path.length > 1) path = path.replace(/\/+$/, "");
    const searchPage = looksLikeSearchResults(url) || (isKnownSearchEngineHost(host) && !!identQuery(u));
    const keys = pageScopeKeys(url);
    for (const raw of exceptions || []) {
      let ex = String(raw || "").trim().toLowerCase();
      if (ex.indexOf("www.") === 0) ex = ex.slice(4);
      if (!ex) continue;
      if (ex.indexOf("?") >= 0) {
        if (keys.indexOf(ex) !== -1) return true;
        continue;
      }
      const slash = ex.indexOf("/");
      if (slash < 0) {
        if (searchPage && isKnownSearchEngineHost(ex)) continue;
        if (host === ex || host.endsWith("." + ex)) return true;
        continue;
      }
      const eh = bareHost(ex.slice(0, slash));
      let ep = ex.slice(slash).replace(/\/+$/, "") || "/";
      if (host === eh && path === ep) return true;
    }
    return false;
  }

  function identQuery(u) {
    const keys = ["q", "query", "search", "s", "search_query", "keywords", "tags", "work_search[query]", "p", "text", "wd"];
    for (let i = 0; i < keys.length; i++) {
      const v = u.searchParams.get(keys[i]);
      if (v && String(v).trim()) return String(v).trim();
    }
    return "";
  }

  /* One page Ctrl+Alt+S may greylist: includes the search query, never a bare host. */
  function greylistException(url) {
    return pageScopeKey(url);
  }

  /* The page a "Not a distraction" click keeps open: host plus path, no query.
   * Do not use this for Ctrl+Alt+S; a search at path "/" would become the whole host. */
  function pageException(url) {
    let u;
    try { u = new URL(url); } catch (e) { return null; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const host = bareHost(u.hostname);
    if (!host || host.indexOf(".") < 0) return null;
    let path = u.pathname || "/";
    if (path.length > 1) path = path.replace(/\/+$/, "");
    if (path.charAt(0) !== "/") path = "/" + path;
    if (path === "/") return host;
    return host + path;
  }

  /* about:blank and other non-pages are not "the user left". */
  function httpLeft(live, startUrl) {
    if (typeof live !== "string" || !/^https?:/i.test(live)) return false;
    if (live === startUrl) return false;
    /* Same search query (encoding, param order, trailing slash, ia=images) is
     * not a navigation. A strict string compare would drop a close verdict. */
    const a = pageScopeKey(live);
    const b = pageScopeKey(startUrl);
    if (a && b && a === b) return false;
    return true;
  }

  function urlMatches(url, patterns, exceptions) {
    let u;
    try { u = new URL(url); } catch (e) { return false; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return false; // never extension/about pages
    if (isAuthHost(u.hostname)) return false;
    if (exceptionCovers(url, exceptions)) return false;
    /* Search engines on the site list are judged per query, not closed as a whole site. */
    if (isKnownSearchEngineHost(bareHost(u.hostname))) return false;
    return listedUrl(url, patterns);
  }

  function hostOf(url) {
    try {
      const u = new URL(url);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      return u.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "") || null;
    } catch (e) { return null; }
  }

  /* Local pages (SillyTavern, LibreChat, KoboldCpp, ...) and IPs are never sent for checks. */
  function isLocalHost(h) {
    return !h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") ||
      /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(":") || h.startsWith("[");
  }

  /* Unlisted pages get a semantic check. A listed host and its subdomains,
   * exceptions, sign-in hosts, and local pages do not. */
  function semanticCandidate(url, st) {
    if (!st || !st.similar) return false;
    const h = hostOf(url);
    if (!h || isLocalHost(h)) return false;
    if (isAuthHost(h)) return false;
    if (exceptionCovers(url, st.exceptions)) return false;
    /* Search engines on the site list are still judged per query. */
    if (isKnownSearchEngineHost(h)) return true;
    return !listedUrl(url, st.patterns);
  }

  const RECENT_MAX = 20;
  function recordClose(st, entries, now) {
    const n = entries.length;
    if (!n) return st;
    const sim = entries.filter(e => e.reason === "similar").length;
    const recent = (st.recent || []).concat(entries.map(e => Object.assign({ at: now }, e))).slice(-RECENT_MAX);
    return Object.assign({}, st, { closedCount: (st.closedCount || 0) + n,
      similarClosedCount: (st.similarClosedCount || 0) + sim, recent, notified: true });
  }

  function isActive(st, now) {
    return !!(st && st.active && now < st.endsAt);
  }

  function durationOf(minutes, opts) {
    if (opts && Number.isFinite(opts.durationMs)) {
      const ms = opts.durationMs;
      if (ms < MIN_MINUTES * 60000 || ms > MAX_MINUTES * 60000)
        throw new Error("duration must be from 1 minute to 12 hours");
      return ms;
    }
    if (!Number.isInteger(minutes) || minutes < MIN_MINUTES || minutes > MAX_MINUTES) {
      throw new Error("minutes must be a whole number from 1 to 720");
    }
    return minutes * 60000;
  }

  function planStart(st, now, minutes, patterns, opts) {
    opts = opts || {};
    const dur = durationOf(minutes, opts);
    const { ok, bad } = normalizePatterns(patterns);
    if (bad.length) throw new Error("invalid site patterns: " + bad.join(", "));
    const want = now + dur;
    if (isActive(st, now)) {
      const merged = st.patterns.slice();
      for (const p of ok) if (!merged.includes(p)) merged.push(p);
      if (merged.length > MAX_PATTERNS) throw new Error("too many site patterns");
      const capAt = st.startedAt + MAX_MINUTES * 60000;
      const endsAt = opts.add
        ? Math.min(capAt, st.endsAt + dur)
        : Math.min(capAt, Math.max(st.endsAt, now + dur));
      const similar = !!st.similar || opts.similar === true;          // can turn on, never off
      const extended = endsAt > st.endsAt;
      return { state: Object.assign({}, st, { endsAt, patterns: merged, similar, stoppedEarly: false }),
               started: false, extended, atCap: !extended,
               addedPatterns: merged.length - st.patterns.length,
               similarTurnedOn: similar && !st.similar,
               ignoredExceptions: normalizePatterns(opts.exceptions).ok.length };
    }
    if (!ok.length && !(opts && opts.blankStart)) throw new Error("no site patterns given");
    if (ok.length > MAX_PATTERNS) throw new Error("too many site patterns");
    const ex = normalizePatterns(opts.exceptions);
    return { state: { active: true, startedAt: now, endsAt: want, patterns: ok, exceptions: ex.ok,
                      similar: opts.similar !== false, closedCount: 0, similarClosedCount: 0, recent: [],
                      notified: false },
             started: true, extended: false, addedPatterns: ok.length,
             droppedExceptions: ex.bad };
  }

  function planStop(st, now) {
    if (!isActive(st, now)) return { state: st, changed: false, reason: "no active watch" };
    const floor = st.startedAt + STOP_FLOOR_MS;
    if (now >= floor) return { state: st, changed: false, reason: "15 minutes have passed since the start; the window keeps its end time" };
    if (st.endsAt <= floor) return { state: st, changed: false, reason: "already ends 15 minutes (or less) after its start" };
    return { state: Object.assign({}, st, { endsAt: floor, stoppedEarly: true }), changed: true, reason: "shortened to 15 minutes after the start" };
  }

  const MULTI_SUFFIX = new Set((
    "co.uk,org.uk,ac.uk,gov.uk,co.jp,ne.jp,or.jp,ac.jp,com.au,net.au,org.au,edu.au," +
    "co.nz,org.nz,com.br,com.mx,co.kr,com.tr,co.za,com.sg,com.hk,co.in,com.cn,com.tw," +
    "com.ar,co.il,com.ua,github.io,blogspot.com,pages.dev,netlify.app"
  ).split(","));

  function registrableDomain(host) {
    const h = bareHost(host);
    if (!h || h.indexOf(".") < 0) return null;
    const parts = h.split(".");
    const last2 = parts.slice(-2).join(".");
    if (MULTI_SUFFIX.has(last2) && parts.length >= 3) return parts.slice(-3).join(".");
    return last2;
  }

  /* Mixed-use sites. One closed page is not the whole domain. */
  const MULTI_PURPOSE = new Set([
    "google.com", "youtube.com", "medium.com", "duckduckgo.com", "github.com",
    "wikisource.org", "wikipedia.org", "wiktionary.org", "wikibooks.org",
    "bing.com", "yahoo.com", "amazon.com", "apple.com", "microsoft.com",
    "archive.org", "wordpress.com", "blogspot.com", "x.com", "twitter.com",
    "wikimedia.org", "gutenberg.org", "openlibrary.org", "libgen.li", "stackexchange.com",
    "notion.site", "huggingface.co", "physicsforums.com", "mozilla.org", "kagi.com", "startpage.com"
  ]);

  function domainAllowlisted(host, suffixes) {
    const reg = registrableDomain(host);
    const h = bareHost(host);
    if (!reg && !h) return false;
    return (suffixes || []).some(s => {
      const suf = bareHost(s);
      if (!suf) return false;
      return h === suf || h.endsWith("." + suf) || reg === suf || (reg && reg.endsWith("." + suf));
    });
  }

  function matchingPathPattern(url, patterns) {
    let best = null;
    for (const p of patterns || []) {
      const raw = String(p || "").toLowerCase().replace(/^www\./, "");
      if (raw.indexOf("/") < 0) continue;
      if (!listedUrl(url, [raw])) continue;
      if (!best || raw.length > best.length) best = raw;
    }
    return best;
  }

  /* These paths are a section of a site, not one page. Never block them bare. */
  const BARE_SECTIONS = new Set(["/watch", "/search", "/results", "/playlist", "/embed"]);
  /* The param that identifies one video, playlist, or search. First match wins. */
  const IDENT_PARAMS = ["v", "list", "q", "query", "search_query", "search", "p"];

  /* Stack Exchange, Google, and wiki language editions keep the full host.
   * Other mixed-use sites stay on the registrable domain. www is already stripped. */
  function scopeLabel(host) {
    const h = bareHost(host);
    const reg = registrableDomain(h) || h;
    if (reg === "stackexchange.com" || reg === "google.com" || reg === "wikipedia.org" ||
        reg === "wiktionary.org" || reg === "wikibooks.org") return h;
    return reg;
  }

  /* One page on a mixed-use site. youtube.com/watch?v=9 is not youtube.com/watch.
   * A bare /watch or /search is not a page, so the key is null. */
  /* Web apps change their address on every pan, zoom or view. One app is one
   * page for verdicts, so Maps is checked once, not on every @lat,lng change.
   * A Maps search keeps its own key so a new search is still judged. */
  function appScopeKey(url) {
    let u;
    try { u = new URL(url); } catch (e) { return null; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const host = bareHost(u.hostname);
    const path = (u.pathname || "/").toLowerCase();
    if ((host === "google.com" && (path === "/maps" || path.indexOf("/maps/") === 0)) || host === "maps.google.com") {
      const m = /^\/maps\/search\/([^/@]+)/.exec(path);
      if (m) {
        let term = m[1];
        try { term = decodeURIComponent(term.replace(/\+/g, " ")); } catch (e) { /* keep raw */ }
        term = term.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 120);
        if (term) return "google.com/maps/search/" + term;
      }
      const q = (u.searchParams.get("q") || "").trim().toLowerCase().replace(/\s+/g, " ").slice(0, 120);
      return q ? "google.com/maps/search/" + q : "google.com/maps";
    }
    if (host === "calendar.google.com") return "calendar.google.com";
    if (host === "docs.google.com") {
      const d = /^\/(document|spreadsheets|presentation|forms)\/d\/([^/]+)/.exec(u.pathname || "");
      if (d) return "docs.google.com/" + d[1] + "/d/" + d[2];
    }
    return null;
  }

  function pageScopeKey(url) {
    let u;
    const app = appScopeKey(url);
    if (app) return app;
    try { u = new URL(url); } catch (e) { return null; }
    const host = bareHost(u.hostname);
    const reg = scopeLabel(host);
    if (!reg) return null;
    let path = (u.pathname || "/").toLowerCase();
    if (path.length > 1) path = path.replace(/\/+$/, "");
    let ident = null;
    for (let i = 0; i < IDENT_PARAMS.length; i++) {
      const name = IDENT_PARAMS[i];
      const val = u.searchParams.get(name);
      if (val && String(val).trim()) {
        ident = name + "=" + String(val).trim().toLowerCase().slice(0, 180);
        break;
      }
    }
    if (ident) return reg + (path === "/" ? "" : path) + "?" + ident;
    if (!host || path === "/" || BARE_SECTIONS.has(path)) return null;
    return reg + path;
  }

  /* The current key, plus the older registrable-domain form so stored entries still match. */
  function pageScopeKeys(url) {
    const full = pageScopeKey(url);
    if (!full) return [];
    const host = bareHost(hostOf(url));
    const reg = registrableDomain(host);
    const keys = [full];
    if (host && reg && host !== reg && full.indexOf(host) === 0) {
      const legacy = reg + full.slice(host.length);
      if (legacy !== full) keys.push(legacy);
    }
    return keys;
  }

  /* x.com and twitter.com are a blanket distraction. Other mixed-use hosts are one page. */
  const BLANKET_HOSTS = new Set(["x.com", "twitter.com"]);

  function pageScopedHost(host) {
    const h = bareHost(host);
    const reg = registrableDomain(h);
    if (BLANKET_HOSTS.has(h) || BLANKET_HOSTS.has(reg)) return false;
    return MULTI_PURPOSE.has(h) || MULTI_PURPOSE.has(reg);
  }

  function markKey(url) {
    const host = hostOf(url);
    if (!host || isAuthHost(host)) return null;
    const reg = registrableDomain(host) || host;
    if (BLANKET_HOSTS.has(host) || BLANKET_HOSTS.has(reg)) return reg;
    if (pageScopedHost(host)) return pageScopeKey(url);
    return host;
  }

  function markKeys(url) {
    const key = markKey(url);
    if (!key) return [];
    if (key === "x.com" || key === "twitter.com") return ["x.com", "twitter.com"];
    return [key];
  }

  /* Per-page cache on mixed-use and always-allowed hosts. Other hosts stay per host. */
  function verdictScope(url, suffixes) {
    const app = appScopeKey(url);
    if (app) return app;
    const host = bareHost(hostOf(url));
    const reg = registrableDomain(host);
    if (MULTI_PURPOSE.has(reg) || MULTI_PURPOSE.has(host) || domainAllowlisted(host, suffixes)
        || looksLikeSearchResults(url))
      return pageScopeKey(url) || url;
    return host || url;
  }

  /* One close blocks only that page or URL, never the rest of the site.
   * A later tab on the same host is judged on its own merits. Bare /watch or
   * /search without an identifying query is not a page, so it is not widened. */
  function sessionScope(url, patterns, opts) {
    opts = opts || {};
    let u;
    try { u = new URL(url); } catch (e) { return null; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const host = bareHost(u.hostname);
    if (!host || isAuthHost(host)) return null;
    return pageScopeKey(url);
  }

  function noteSessionBlock(st, key) {
    if (!st || !key) return st;
    const raw = String(key).toLowerCase().replace(/^www\./, "");
    let entry = raw;
    if (raw.indexOf("/") < 0 && raw.indexOf("?") < 0) {
      entry = registrableDomain(raw);
      if (!entry) return st;
    }
    const cur = st.sessionBlocked || [];
    if (cur.indexOf(entry) !== -1) return st;
    return Object.assign({}, st, { sessionBlocked: cur.concat([entry]) });
  }

  /* Session block for this watch only. Sign-in hosts and exceptions stay open.
   * A path entry covers that path. A domain entry covers the registrable domain.
   * The caller also refuses the always-allowed list. */
  function sessionCovers(url, st) {
    if (!st || !st.sessionBlocked || !st.sessionBlocked.length) return false;
    let u;
    try { u = new URL(url); } catch (e) { return false; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (isAuthHost(u.hostname)) return false;
    if (exceptionCovers(url, st.exceptions)) return false;
    const host = bareHost(u.hostname);
    const reg = registrableDomain(host);
    for (const entry of st.sessionBlocked) {
      const raw = String(entry || "");
      if (!raw) continue;
      if (raw.indexOf("?") >= 0) {
        if (pageScopeKeys(url).indexOf(raw) !== -1) return true;
      } else if (raw.indexOf("/") >= 0) {
        if (listedUrl(url, [raw])) return true;
      } else if (isKnownSearchEngineHost(raw) || isKnownSearchEngineHost(reg)) {
        continue; /* bare search-engine session blocks must not close every query */
      } else if (reg && raw === reg) return true;
    }
    return false;
  }

  function opinionHits(url, entry) {
    const raw = String(entry || "").toLowerCase().replace(/^www\./, "");
    if (!raw) return false;
    if (raw.indexOf("?") >= 0) return pageScopeKeys(url).indexOf(raw) !== -1;
    if (raw.indexOf("/") >= 0) return listedUrl(url, [raw]);
    const host = bareHost(hostOf(url));
    const reg = registrableDomain(host);
    return raw === host || raw === reg || (!!host && (host === raw || host.endsWith("." + raw)));
  }

  /* ---- Lumi's Choice (the opinion list): one entry per site ----
   * A site that is not mixed-use is stored once, as its registrable domain, never per page.
   * Mixed-use sites (Wikipedia, YouTube, Reddit, Google...) keep a page-level entry, but never an
   * id: a numeric id, a UUID or a session token ends the path, so only a stable prefix is kept. */
  const OPINION_MIXED_EXTRA = new Set(["reddit.com", "discord.com", "linkedin.com", "quora.com", "tumblr.com",
    "pinterest.com", "facebook.com", "substack.com", "fandom.com", "instagram.com"]);
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function idLike(seg) {
    const t = String(seg || "");
    if (!t) return false;
    if (/^\d+$/.test(t)) return true;
    if (UUID_RE.test(t)) return true;
    if (/^[0-9a-f]{8,}$/i.test(t)) return true;
    if (t.length >= 12 && /\d/.test(t) && /^[\w.~-]+$/.test(t)) return true;
    if (t.length >= 24 && /^[\w-]+$/.test(t)) return true;
    return false;
  }
  function opinionMixed(host) {
    const h = bareHost(host);
    const reg = registrableDomain(h) || h;
    if (BLANKET_HOSTS.has(h) || BLANKET_HOSTS.has(reg)) return false;
    return MULTI_PURPOSE.has(h) || MULTI_PURPOSE.has(reg) || OPINION_MIXED_EXTRA.has(reg);
  }
  function stablePrefix(path) {
    const out = [];
    for (const seg of String(path || "").split("/")) {
      if (!seg) continue;
      if (idLike(seg)) break;
      out.push(seg);
      if (out.length >= 2) break;
    }
    return out;
  }
  /* The entry to remember for a closed page, or null when only an id would identify it. */
  function opinionKey(url) {
    let u;
    try { u = new URL(url); } catch (e) { return null; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const host = bareHost(u.hostname);
    if (!host || isAuthHost(host)) return null;
    const reg = registrableDomain(host) || host;
    if (!opinionMixed(host)) return reg;
    const app = appScopeKey(url);
    if (app) return app;
    const full = pageScopeKey(url);
    if (full && full.indexOf("?") >= 0) {
      const val = full.slice(full.indexOf("?") + 1).split("=").slice(1).join("=");
      if (!idLike(val)) return full;
    }
    const segs = stablePrefix((u.pathname || "/").toLowerCase());
    if (!segs.length || (segs.length === 1 && BARE_SECTIONS.has("/" + segs[0]))) return null;
    return scopeLabel(host) + "/" + segs.join("/");
  }
  function normalizeOpinionEntry(entry) {
    const raw = String(entry || "").trim().toLowerCase().replace(/^www\./, "");
    if (!raw) return null;
    const cut = raw.search(/[\/?]/);
    if (cut < 0) return raw;
    const hostPart = raw.slice(0, cut);
    const reg = registrableDomain(hostPart) || hostPart;
    if (!opinionMixed(hostPart)) return reg;
    const q = raw.indexOf("?");
    const pathPart = q >= 0 ? raw.slice(cut, q) : raw.slice(cut);
    if (q >= 0) {
      const val = raw.slice(q + 1).split("=").slice(1).join("=");
      if (val && !idLike(val)) return raw;
    }
    const segs = stablePrefix(pathPart);
    if (!segs.length || (segs.length === 1 && BARE_SECTIONS.has("/" + segs[0]))) return null;
    return hostPart + "/" + segs.join("/");
  }
  /* Merge existing duplicates. counts is the number of stored entries (or closes) per resulting entry. */
  function migrateOpinion(list, counts) {
    const out = [];
    const acc = {};
    let changed = false;
    for (const e of list || []) {
      const key = normalizeOpinionEntry(e);
      if (!key) { changed = true; continue; }
      if (key !== e) changed = true;
      const own = counts && Object.prototype.hasOwnProperty.call(counts, e) ? Math.max(1, Number(counts[e]) || 1) : 1;
      if (Object.prototype.hasOwnProperty.call(acc, key)) changed = true;
      else out.push(key);
      acc[key] = (acc[key] || 0) + own;
    }
    return { list: out, counts: acc, changed };
  }
  /* Group the list by site for the Options page. */
  function groupOpinion(list, counts) {
    const groups = [];
    const byKey = new Map();
    for (const e of list || []) {
      const cut = String(e).search(/[\/?]/);
      const hostPart = cut < 0 ? String(e) : String(e).slice(0, cut);
      const site = registrableDomain(hostPart) || hostPart;
      let g = byKey.get(site);
      if (!g) { g = { site, entries: [], total: 0 }; byKey.set(site, g); groups.push(g); }
      const n = Number(counts && counts[e]) || 1;
      g.entries.push({ entry: e, count: n });
      g.total += n;
    }
    return groups;
  }

  /* ---- The allowed list (check-in Yes, and F in the sorter) ----
   * Yes on a check-in allows the site: its registrable domain goes into profile.focusSites, the same
   * record the sorter's F writes. Mixed-use sites (YouTube, Reddit, Wikipedia, Google, GitHub...) are never
   * allowed whole: they get a page or path entry (settings.allowedPages), never an id. A blanket host
   * (x.com) is never allowed at all. "I'm distracted" or No takes the allow back off. */
  function allowEntryFor(url) {
    let u;
    try { u = new URL(url); } catch (e) { return null; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const host = bareHost(u.hostname);
    if (!host || isAuthHost(host)) return null;
    const reg = registrableDomain(host) || host;
    if (BLANKET_HOSTS.has(host) || BLANKET_HOSTS.has(reg)) return null;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.indexOf(":") >= 0 || host === "localhost") return null;
    if (!opinionMixed(host)) return { kind: "site", entry: reg };
    const key = opinionKey(url);
    return key ? { kind: "page", entry: key } : null;
  }
  /* allowed = { sites: [...], pages: [...] } */
  function allowCovers(url, allowed) {
    let u;
    try { u = new URL(url); } catch (e) { return false; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = bareHost(u.hostname);
    if (!host) return false;
    const mixed = opinionMixed(host);
    if (!mixed) {
      for (const s of (allowed && allowed.sites) || []) {
        const e = String(s || "").toLowerCase().replace(/^www\./, "");
        if (e && (host === e || host.endsWith("." + e))) return true;
      }
      return false;
    }
    for (const p of (allowed && allowed.pages) || []) if (opinionHits(url, p)) return true;
    return false;
  }
  function allowAdd(allowed, url) {
    const ent = allowEntryFor(url);
    const cur = { sites: ((allowed && allowed.sites) || []).slice(), pages: ((allowed && allowed.pages) || []).slice() };
    if (!ent) return { allowed: cur, changed: false, entry: null };
    const list = ent.kind === "site" ? cur.sites : cur.pages;
    if (list.indexOf(ent.entry) >= 0) return { allowed: cur, changed: false, entry: ent };
    list.push(ent.entry);
    return { allowed: cur, changed: true, entry: ent };
  }
  /* The page or site this url belongs to leaves the list. */
  function allowRemoveFor(allowed, url) {
    const cur = { sites: ((allowed && allowed.sites) || []).slice(), pages: ((allowed && allowed.pages) || []).slice() };
    let u;
    try { u = new URL(url); } catch (e) { return { allowed: cur, changed: false }; }
    const host = bareHost(u.hostname);
    const before = cur.sites.length + cur.pages.length;
    if (!opinionMixed(host)) {
      cur.sites = cur.sites.filter(s => { const e = String(s).toLowerCase().replace(/^www\./, ""); return !(host === e || host.endsWith("." + e)); });
    } else {
      cur.pages = cur.pages.filter(p => !opinionHits(url, p));
    }
    return { allowed: cur, changed: cur.sites.length + cur.pages.length !== before };
  }
  /* Grouped by host for Options: one row per site, pages of a mixed site grouped under it. */
  function groupAllowed(allowed) {
    const groups = [];
    const by = new Map();
    const put = (hostPart, kind, entry) => {
      const site = registrableDomain(hostPart) || hostPart;
      let g = by.get(site);
      if (!g) { g = { site, entries: [] }; by.set(site, g); groups.push(g); }
      if (!g.entries.some(e => e.entry === entry && e.kind === kind)) g.entries.push({ kind, entry });
    };
    for (const s of (allowed && allowed.sites) || []) put(String(s), "site", String(s));
    for (const p of (allowed && allowed.pages) || []) { const cut = String(p).search(/[\/?]/); put(cut < 0 ? String(p) : String(p).slice(0, cut), "page", String(p)); }
    groups.sort((a, b) => (a.site < b.site ? -1 : 1));
    return groups;
  }

  function planExpire(st, now) {
    if (st && st.active && now >= st.endsAt) {
      const next = Object.assign({}, st, { active: false });
      delete next.sessionBlocked;
      return next;
    }
    if (st && !st.active && st.sessionBlocked) {
      const next = Object.assign({}, st);
      delete next.sessionBlocked;
      return next;
    }
    return st;
  }

  function progress(st, now) {
    if (!st || !st.endsAt || !(st.endsAt > st.startedAt)) return 0;
    return (now - st.startedAt) / (st.endsAt - st.startedAt);
  }

  function toolbarPhase(st, now) {
    if (!isActive(st, now)) return "resting";
    if ((st.closedCount || 0) === 0 && progress(st, now) >= HAPPY_FRACTION) return "happy";
    return "watching";
  }

  function toolbarTitle(phase) {
    if (phase === "happy") return "Watching — going wonderfully";
    if (phase === "watching") return "Watching";
    return "Resting";
  }

  function happyAt(st) {
    if (!st || !st.startedAt || !(st.endsAt > st.startedAt)) return null;
    return st.startedAt + HAPPY_FRACTION * (st.endsAt - st.startedAt);
  }

  function status(st, now) {
    const active = isActive(st, now);
    const left = active ? st.endsAt - now : 0;
    const phase = toolbarPhase(st, now);
    return {
      active,
      phase,
      toolbar: toolbarTitle(phase),
      startedAt: st && st.startedAt ? new Date(st.startedAt).toISOString() : null,
      endsAt: st && st.endsAt ? new Date(st.endsAt).toISOString() : null,
      endsAtMs: st && st.endsAt ? st.endsAt : null,
      minutesLeft: Math.round(left / 6000) / 10,
      patterns: st && st.patterns ? st.patterns.slice() : [],
      exceptions: st && st.exceptions ? st.exceptions.slice() : [],
      similar: !!(st && st.similar),
      closedCount: st && st.closedCount ? st.closedCount : 0,
      similarClosedCount: st && st.similarClosedCount ? st.similarClosedCount : 0,
      recent: st && st.recent ? st.recent.slice(-10) : [],
      pending: st && st.pending ? st.pending.map(p => Object.assign({}, p)) : []
    };
  }

  function growPatterns(st, patterns) {
    const { ok, bad } = normalizePatterns(patterns);
    if (bad.length) throw new Error("invalid site patterns: " + bad.join(", "));
    if (!st || !st.patterns) return { state: st, added: 0, hosts: ok };
    const merged = st.patterns.slice();
    for (const p of ok) if (!merged.includes(p)) merged.push(p);
    if (merged.length > MAX_PATTERNS) throw new Error("too many site patterns");
    return { state: Object.assign({}, st, { patterns: merged }), added: merged.length - st.patterns.length, hosts: ok };
  }

  function planExtendBy(st, now, addMinutes, patterns, opts) {
    if (!Number.isInteger(addMinutes) || addMinutes < MIN_MINUTES || addMinutes > MAX_MINUTES)
      throw new Error("minutes must be a whole number from 1 to 720");
    return planStart(st, now, addMinutes, patterns, opts);
  }

  function planHelpFocus(st, now, minutes, patterns, opts) {
    const m = Number.isInteger(minutes) ? minutes : DEFAULT_MINUTES;
    return planExtendBy(st, now, m, patterns, opts);
  }

  function withoutPending(st, pred) {
    if (!st || !st.pending) return st;
    const pending = st.pending.filter(p => !pred(p));
    const n = Object.assign({}, st, { pending });
    if (!pending.length) delete n.pending;
    return n;
  }

  function schedulePending(st, now, action, arg) {
    arg = arg || "";
    if (!st || !isActive(st, now)) {
      return { state: st, scheduled: false, reason: action === "stop" ? "no active watch" : "no active watch" };
    }
    if (action === "stop" && st.endsAt - now <= STOP_FLOOR_MS) {
      return { state: st, scheduled: false, reason: "already ends within 15 minutes" };
    }
    const dueAt = now + STOP_FLOOR_MS;
    const key = action + ":" + arg;
    const pending = (st.pending || []).map(p => Object.assign({}, p));
    const existing = pending.find(p => p.key === key);
    if (existing) {
      existing.pings = (existing.pings || 1) + 1;
      return { state: Object.assign({}, st, { pending }), scheduled: false, reason: "already waiting", dueAt: existing.dueAt };
    }
    pending.push({ key, action, arg, dueAt, pings: 1 });
    return { state: Object.assign({}, st, { pending }), scheduled: true, dueAt };
  }

  function requestLevel(prefs, watch, now, next) {
    if (!Object.prototype.hasOwnProperty.call(LEVELS, next)) throw new Error("unknown level");
    const cur = (prefs && prefs.level) || "balanced";
    const base = { defaultMinutes: DEFAULT_MINUTES, approvalMode: "wait", level: cur };
    const p = Object.assign(base, prefs || {});
    if (!isActive(watch, now) || LEVELS[next] >= LEVELS[cur]) {
      return { prefs: Object.assign({}, p, { level: next }), watch: withoutPending(watch, x => x.action === "level"), immediate: true };
    }
    const r = schedulePending(watch, now, "level", next);
    return { prefs: p, watch: r.state, immediate: false, dueAt: r.dueAt, scheduled: r.scheduled, reason: r.reason };
  }

  function applyDue(settings, watch, now) {
    settings = Object.assign({ sites: [], exceptions: [], similar: true }, settings || {});
    if (!watch || !watch.pending || !watch.pending.length) return { settings, watch, applied: [] };
    const applied = [];
    const keep = [];
    let w = watch;
    for (const p of watch.pending) {
      if (p.dueAt > now) { keep.push(p); continue; }
      if (p.action === "stop") {
        if (w && w.active) {
          w = Object.assign({}, w, { active: false, endsAt: now, stoppedEarly: true });
          delete w.sessionBlocked;
        }
        applied.push(Object.assign({}, p));
      } else if (p.action === "level") {
        applied.push(Object.assign({}, p));
      } else {
        const out = applyApproved(settings, w, { action: p.action, arg: p.arg }, now);
        settings = out.settings;
        if (out.watch) w = out.watch;
        applied.push(Object.assign({}, p));
      }
    }
    w = Object.assign({}, w, { pending: keep });
    if (!keep.length) delete w.pending;
    return { settings, watch: w, applied };
  }

  function parseDuration(input) {
    const raw = String(input == null ? "" : input).trim().toLowerCase();
    const empty = "Type a time, like 1:30 or 45.";
    const junk = "That doesn't look like a time. Try 1:30 or 45.";
    const short = "The shortest watch is one minute.";
    const capHint = "The longest watch is 12 hours, so we'll use that.";
    if (!raw) return { ok: false, hint: empty };
    let ms = null;
    let m;
    const num = s => Number(s);
    if (/^\d+$/.test(raw)) ms = num(raw) * 60000;
    else if ((m = /^(\d+)h(?:(\d+)m)?(?:(\d+)s)?$/.exec(raw) || /^(\d+)h(\d+)$/.exec(raw))) {
      const sec = m[3] != null ? num(m[3]) : 0;
      const min = m[2] != null ? num(m[2]) : 0;
      if (min >= 60 || sec >= 60) return { ok: false, hint: junk };
      ms = ((num(m[1]) * 60 + min) * 60 + sec) * 1000;
    } else if ((m = /^(\d+)m(\d+)s?$/.exec(raw) || /^(\d+)m$/.exec(raw))) {
      const sec = m[2] != null ? num(m[2]) : 0;
      if (sec >= 60) return { ok: false, hint: junk };
      ms = (num(m[1]) * 60 + sec) * 1000;
    } else if ((m = /^(\d+)s$/.exec(raw))) ms = num(m[1]) * 1000;
    else if ((m = /^(\d+):(\d+)s$/.exec(raw))) {
      if (num(m[2]) >= 60) return { ok: false, hint: junk };
      ms = (num(m[1]) * 60 + num(m[2])) * 1000;
    } else if ((m = /^(\d+):(\d+):(\d+)$/.exec(raw))) {
      if (num(m[2]) >= 60 || num(m[3]) >= 60) return { ok: false, hint: junk };
      ms = ((num(m[1]) * 60 + num(m[2])) * 60 + num(m[3])) * 1000;
    } else if ((m = /^(\d+):(\d+)$/.exec(raw))) {
      const a = num(m[1]), b = num(m[2]);
      if (b >= 60) return { ok: false, hint: junk };
      ms = a >= 60 ? (a * 60 + b) * 1000 : (a * 60 + b) * 60000;
    } else return { ok: false, hint: junk };
    if (!(ms >= 0)) return { ok: false, hint: junk };
    if (ms < 60000) return { ok: false, hint: short, ms };
    const max = MAX_MINUTES * 60000;
    const capped = ms > max;
    if (capped) ms = max;
    return {
      ok: true, ms, capped, minutes: Math.max(1, Math.round(ms / 60000)),
      hint: capped ? capHint : "", preview: describeMs(ms)
    };
  }

  function describeMs(ms) {
    const s = Math.round(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const bit = (n, one, many) => n + " " + (n === 1 ? one : many);
    const parts = [];
    if (h) parts.push(bit(h, "hour", "hours"));
    if (m) parts.push(bit(m, "minute", "minutes"));
    if (sec) parts.push(bit(sec, "second", "seconds"));
    return parts.join(" ") || "0 seconds";
  }

  const LONG_BLOCK_MS = 60 * 60 * 1000;

  /* 2h30m, 2h, 45m. Zero parts are left out. */
  function formatDurationShort(ms) {
    const total = Math.round(Number(ms) / 60000);
    if (!Number.isFinite(total) || total <= 0) return "0m";
    const h = Math.floor(total / 60);
    const m = total % 60;
    if (h && m) return h + "h" + m + "m";
    if (h) return h + "h";
    return m + "m";
  }

  function requestedDurationMs(msg) {
    if (msg && Number.isFinite(Number(msg.durationMs))) return Number(msg.durationMs);
    if (msg && Number.isFinite(Number(msg.minutes))) return Number(msg.minutes) * 60000;
    return null;
  }

  /* A session or extension strictly longer than 1h waits for a choice.
   * Exactly 1 hour does not.
   * totalMs is remaining plus the request when a session is already running.
   * drop: nothing changes. cap: the result is 1h from now. keep: the requested add. */
  function longBlockGate(ms, choice, opts) {
    opts = opts || {};
    const requested = Number(ms);
    const total = Number.isFinite(Number(opts.totalMs)) ? Number(opts.totalMs) : requested;
    const label = formatDurationShort(Number.isFinite(total) ? total : 0);
    if (!Number.isFinite(requested)) return { confirm: false, drop: false, ms: 0, label, totalMs: 0 };
    const remaining = Math.max(0, total - requested);
    if (!(total > LONG_BLOCK_MS)) return { confirm: false, drop: false, ms: requested, label, totalMs: total };
    if (choice === "drop" || choice === "ok") return { confirm: false, drop: true, ms: requested, label, totalMs: total };
    if (choice === "cap") {
      if (requested >= LONG_BLOCK_MS)
        return { confirm: false, drop: false, ms: LONG_BLOCK_MS, label, totalMs: total };
      const add = Math.max(0, LONG_BLOCK_MS - remaining);
      if (add <= 0) return { confirm: false, drop: true, ms: requested, label, totalMs: total };
      return { confirm: false, drop: false, ms: add, label, totalMs: total };
    }
    if (choice === "keep") return { confirm: false, drop: false, ms: requested, label, totalMs: total };
    return { confirm: true, drop: false, ms: requested, label, totalMs: total };
  }

  const BETA_CODES = ["exactly", "correct"];
  function knownBetaCode(identity) {
    const id = String(identity == null ? "" : identity).trim().toLowerCase();
    if (!id) return true;
    return BETA_CODES.indexOf(id) >= 0;
  }

  /* A blank code leaves the list alone. Unknown codes do too.
   * Light and Balanced never apply a code. The names stay out of the settings UI. */
  function applyBetaIdentity(identity, settings) {
    const id = String(identity == null ? "" : identity).trim().toLowerCase();
    const base = settings || { sites: [], exceptions: [], similar: true };
    if (id === "exactly")
      return { settings: Object.assign({}, base, { sites: [], similar: true, blankStart: true }), clearProfile: true, identity: id };
    if (id === "correct")
      return { settings: base, clearProfile: false, identity: id };
    return { settings: base, clearProfile: false, identity: id };
  }

  const CHECKIN_LEAD_MS = 20000;
  const CHECKIN_DEFAULT_MINUTES = 10;
  const CHECKIN_AWAY_MS = 5 * 60 * 1000;

  /* Dwell is per site, not per page. A different site, or an away gap, starts over.
   * A page change on the same site keeps the last verdict (it is about this
   * site a moment ago). info.sibling is the newest record for this site in
   * another tab: a new tab keeps that stay's start, so a comic read across
   * tabs still reaches the check-in, and a Yes there is not asked again. */
  function freshDwell(now, info) {
    return {
      since: now, site: info.site, page: info.page, host: info.host, url: info.url, title: info.title || "",
      lastSeen: now, askedAt: 0, askedPage: "", verdict: null, verdictPage: "", verdictAt: 0,
      shownAt: 0, answered: "", offTrack: 0, followSince: 0, followShown: false, chat: false
    };
  }
  function stepCheckInDwell(d, info) {
    info = info || {};
    const now = info.now;
    const site = info.site;
    const awayMs = info.awayMs != null ? info.awayMs : CHECKIN_AWAY_MS;
    const away = !!(d && d.lastSeen && now - d.lastSeen > awayMs);
    const siteChanged = !!(d && d.site !== site);
    if (!d || siteChanged || away) {
      const dwell = freshDwell(now, info);
      const sib = info.sibling;
      if (sib && sib.site === site && sib.since && sib.lastSeen && now - sib.lastSeen <= awayMs) {
        dwell.since = Math.min(sib.since, now);
        if (sib.answered === "yes") { dwell.answered = "yes"; dwell.shownAt = sib.shownAt || now; }
      }
      return { reset: !!d, dwell };
    }
    const next = Object.assign({}, d, {
      url: info.url, page: info.page, title: info.title || "", lastSeen: now, host: info.host || d.host
    });
    return { reset: false, dwell: next };
  }

  /* Kept for callers of 1.9.1.6: the plan below already re-asks when needed. */
  function freshVerdictAction(action) { return action; }

  /* Clearly work: only these keep a check-in away. Anything else (a close, an
   * unsure or low-confidence leave, a model error, no answer) gets the
   * check-in once the time is up. Better to over-do check-ins than miss one. */
  const CHECKIN_WORK_SOURCES = ["allowlist", "exception", "extension page"];
  const CHECKIN_WORK_CATEGORIES = [
    "school or course site", "science or math learning", "programming or documentation",
    "email, calendar or productivity"
  ];
  const CHECKIN_GRACE_MS = 30000;
  function checkInClearlyWork(v) {
    if (!v || v.decision !== "leave") return false;
    if (v.stale || v.moved || v.stillUnsure || v.fallback || v.gentle) return false;
    if (CHECKIN_WORK_SOURCES.indexOf(v.source) >= 0) return true;
    const c = String(v.category || "").trim().toLowerCase();
    if (!c || CHECKIN_WORK_CATEGORIES.indexOf(c) < 0) return false;
    const conf = Number(v.confidence);
    return Number.isFinite(conf) && conf >= 0.8;
  }
  /* Keyword and shorthand matches are certain even without a number. */
  function checkInConfidence(v) {
    if (!v) return null;
    if (v.source === "keyword" || v.source === "shorthand" || v.source === "exact") return 1;
    const c = Number(v.confidence);
    return Number.isFinite(c) ? c : null;
  }

  const AI_CHAT_DEFAULT_MINUTES = 5;
  const COVER_DEFAULT_SECONDS = 15;

  function clampCoverSeconds(raw) {
    if (typeof raw === "string") {
      const t = raw.trim();
      if (!t || !/^[-+]?\d+(?:\.\d+)?$/.test(t)) return COVER_DEFAULT_SECONDS;
      raw = Number(t);
    }
    if (typeof raw !== "number" || !Number.isFinite(raw)) return COVER_DEFAULT_SECONDS;
    const whole = Math.round(raw);
    if (whole < 5) return 5;
    if (whole > 30) return 30;
    return whole;
  }

  function clampChatMinutes(raw) {
    if (typeof raw === "string") {
      const t = raw.trim();
      if (!t || !/^[-+]?\d+(?:\.\d+)?$/.test(t)) return AI_CHAT_DEFAULT_MINUTES;
      raw = Number(t);
    }
    if (typeof raw !== "number" || !Number.isFinite(raw)) return AI_CHAT_DEFAULT_MINUTES;
    const whole = Math.round(raw);
    if (whole < 1) return 1;
    if (whole > 60) return 60;
    return whole;
  }

  function chatCheckOn(prefs) {
    return !prefs || prefs.aiChatCheckOn !== false;
  }

  /* A drifted chat is a close at the check-in bar. Local scores use distract. */
  function chatDrifted(verdict) {
    if (!verdict || verdict.decision !== "close") return false;
    const c = verdict.confidence != null ? Number(verdict.confidence) : Number(verdict.distract);
    return c >= 0.8;
  }

  /* Glance schedule only. It never closes anything. Off, or no session, stays idle. */
  function planChatScreen(entry, now, opts) {
    opts = opts || {};
    entry = entry || {};
    if (opts.enabled === false || !opts.session) return { action: "idle", entry };
    const gap = clampChatMinutes(opts.minutes == null ? AI_CHAT_DEFAULT_MINUTES : opts.minutes) * 60000;
    if (entry.showing) return { action: "waiting", entry };
    if (entry.since && now - entry.since < gap) return { action: "wait", entry };
    const next = { since: now, showing: false };
    if (chatDrifted(opts.verdict)) {
      next.showing = true;
      return { action: "checkin", entry: next };
    }
    return { action: "screen", entry: next };
  }

  /* The popup asks for page access at most once. Settings may ask again. */
  function noteAccessAsk(state, source) {
    state = state || {};
    if (source === "settings") return { ask: true, asked: true };
    if (state.asked) return { ask: false, asked: true };
    return { ask: true, asked: true };
  }

  function checkInEnabled(prefs) {
    if (!prefs || prefs.level !== "thorough") return false;
    if (prefs.checkInOn === false) return false;
    if (prefs.checkInOn !== true && !(Number(prefs.checkInMinutes) > 0)) return false;
    return true;
  }
  function checkInMinutesOf(prefs) {
    const m = Number(prefs && prefs.checkInMinutes);
    if (!(m > 0)) return CHECKIN_DEFAULT_MINUTES;
    return Math.min(240, m);
  }
  /* 0 means follow-up is off. A positive value is minutes until the next
   * prompt after No, or until a silent prompt counts as no answer. */
  function followUpMinutesOf(prefs) {
    const m = Number(prefs && prefs.followUpMinutes);
    if (!(m > 0)) return 0;
    return Math.min(240, m);
  }
  function longWorkLabels(totalMs) {
    const keep = "Work " + formatDurationShort(totalMs);
    const cap = "Work 1h";
    return { keep, cap, hideCap: keep === cap };
  }

  /* When to wake Gemma and when to show "Are you on track?".
   * Lead time is a measured latency, or 20s when we have not measured one. */
  /* What the 5 second check-in tick does next for the tab in front.
   * info.inFlight: a judgment for this page is already being asked.
   * A round is the first check-in (from since, checkInMinutes) or, when
   * follow-up minutes are above 0, a follow-up after No or no answer (from
   * followSince). 0 leaves the prompt up until Yes or No and does not ask
   * again. Near the end of a round the page is judged once; at the end the
   * check-in shows unless the
   * verdict says the page is clearly work. If the answer is late, the
   * check-in shows CHECKIN_GRACE_MS after the time is up. A lost answer is
   * asked again after retryMs. */
  function checkInPlan(now, dwell, prefs, info) {
    dwell = dwell || {};
    prefs = prefs || {};
    info = info || {};
    if (!checkInEnabled(prefs)) return { action: "idle" };
    const checkMs = checkInMinutesOf(prefs) * 60000;
    if (!dwell.since) return { action: "idle" };
    const lead = Math.min(60000, Math.max(5000, Number(prefs.gemmaLeadMs) > 0 ? Number(prefs.gemmaLeadMs) : CHECKIN_LEAD_MS));
    const followMs = followUpMinutesOf(prefs) * 60000;
    const retryMs = Number(info.retryMs) > 0 ? Number(info.retryMs) : 60000;
    if (dwell.shownAt && !dwell.answered) {
      if (!(followMs > 0)) return { action: "idle", reason: "no follow" };
      if (now - dwell.shownAt >= followMs) return { action: "ignored" };
      return { action: "idle" };
    }
    if (dwell.answered === "yes") return { action: "idle" };
    if (!(followMs > 0) && dwell.shownAt) return { action: "idle", reason: "no follow" };
    let which, base, windowMs;
    if (!dwell.shownAt) { which = "checkin"; base = dwell.since; windowMs = checkMs; }
    else if (!dwell.followShown) { which = "follow"; base = dwell.followSince || dwell.shownAt; windowMs = followMs; }
    else return { action: "idle" };
    const elapsed = now - base;
    if (elapsed < Math.max(0, windowMs - lead)) return { action: "idle" };
    const v = dwell.verdict;
    const fresh = !!(v && dwell.verdictPage === dwell.page && (dwell.verdictAt || 0) >= base - lead);
    const recent = !!(v && (dwell.verdictAt || 0) >= base - lead);
    const asked = dwell.askedPage === dwell.page && dwell.askedAt >= base - lead;
    const lost = asked && !info.inFlight && now - dwell.askedAt >= retryMs;
    if (elapsed >= windowMs) {
      if (fresh && checkInClearlyWork(v)) return { action: "idle", reason: "work" };
      if (fresh) return { action: "show", which, reason: v.decision === "close" ? "distraction" : "unsure" };
      /* An earlier page on this site that was not clearly work is enough. */
      if (recent && !checkInClearlyWork(v)) return { action: "show", which, reason: "site" };
      /* Asked, and no answer well past the time: check in anyway. */
      if (!recent && asked && now - Math.max(dwell.askedAt, base + windowMs - lead) >= lead + CHECKIN_GRACE_MS)
        return { action: "show", which, reason: "no answer" };
    }
    if (!fresh && !info.inFlight && (!asked || lost)) return { action: "prefetch", which, lead };
    if (elapsed < windowMs) return { action: "idle" };
    return { action: "idle", reason: "waiting" };      // the answer is on its way (or an earlier work page waits for this one)
  }

  /* 1.9.2.0 strike rule. A check-in counts as a strike the moment it is due,
   * even if the page does not open. Yes takes that strike back. No, and no
   * answer, leave it. The count is one number for the whole browser, kept in
   * storage, and only a session (started any way) sets it back to 0. Once
   * `limit` check-ins still count, the next one that comes due starts a
   * session and shows a quiet interrupt instead of Yes/No.
   * limit 0 means check-ins never start a session. */
  const STRIKE_DEFAULT = 2;
  const STRIKE_MAX = 20;
  function strikeLimitOf(prefs) {
    prefs = prefs || {};
    const v = prefs.strikeLimit;
    if (v !== undefined && v !== null && v !== "") {
      const n = Math.floor(Number(v));
      return Number.isFinite(n) ? Math.max(0, Math.min(STRIKE_MAX, n)) : STRIKE_DEFAULT;
    }
    /* Settings saved before 1.9.2.0: Auto lock on keeps its number. */
    if (prefs.autoLock === true)
      return prefs.autoLockWhen === "after" ? Math.max(1, Math.min(STRIKE_MAX, Math.floor(Number(prefs.autoLockAfter) || 1))) : 1;
    return STRIKE_DEFAULT;
  }
  /* set-checkin: an explicit strikeLimit wins; the old Auto lock fields still map. */
  function strikeLimitFromMessage(msg, current) {
    msg = msg || {};
    if (msg.strikeLimit !== undefined && msg.strikeLimit !== null && msg.strikeLimit !== "")
      return strikeLimitOf({ strikeLimit: msg.strikeLimit });
    if (msg.autoLock === true) return strikeLimitOf(msg);
    if (msg.autoLock === false) return 0;
    return strikeLimitOf({ strikeLimit: current });
  }
  /* The stored count, with a new session wiping it. watch is the current watch state. */
  function strikesNow(stored, watch, now) {
    const s = stored && typeof stored === "object" ? stored : {};
    let count = Math.max(0, Math.floor(Number(s.count) || 0));
    let session = Number(s.session) || 0;
    if (isActive(watch, now) && watch.startedAt && watch.startedAt !== session) {
      count = 0;
      session = watch.startedAt;
    }
    return { count, session };
  }
  /* A check-in is due: show Yes/No (and count it), or start a session. */
  /* 1.9.2.0: check-ins never fire during a work session (Lumi already
   * polices tabs then) and do not count strikes. */
  function checkInsPaused(watch, now) {
    return !!(watch && isActive(watch, now == null ? Date.now() : now));
  }
  function strikePlan(count, limit) {
    count = Math.max(0, Math.floor(Number(count) || 0));
    limit = Math.max(0, Math.floor(Number(limit) || 0));
    if (limit > 0 && count >= limit) return { action: "session", count: 0, left: 0 };
    const next = count + 1;
    return { action: "show", count: next, left: limit > 0 ? Math.max(0, limit - next) : null };
  }
  /* Yes: this check-in is on track, so it does not count. */
  function strikeAfterYes(count) {
    return Math.max(0, Math.floor(Number(count) || 0) - 1);
  }
  const STRIKE_TITLE = "A quiet moment";
  const STRIKE_TEXT = "Lumi started a focus session for you. Stand up, roll your shoulders, then pick one small next step.";

  const PRESETS = [5, 10, 15, 30, 60];
  function presetLabel(minutes, active) {
    const body = minutes === 60 ? "1 hour" : minutes + " min";
    return active ? "Add " + body : body;
  }
  function customButtonLabel(active) { return active ? "Add time" : "Start"; }
  function statusLine(phase) {
    if (phase === "happy") return "Watching — going wonderfully";
    if (phase === "watching") return "A watch is going.";
    return "Ready when you are.";
  }
  function distractedPrompt() {
    return { headline: "Site Watched! Start a Session?", primary: "Start a session", dismiss: "Not now" };
  }
  function markConfirmation() {
    return {
      badge: "ok", badgeColor: "#A3BE8C",
      title: "Noted. This page counts as distracting.", ms: 2600
    };
  }
  function blockingConfirmation() {
    return { badge: "ok", badgeColor: "#A3BE8C", title: "OK, blocking!", ms: 2600 };
  }
  function sparedSessionConfirmation(extended) {
    return {
      badge: "ok", badgeColor: "#A3BE8C",
      title: extended ? "Session extended. This page stays open." : "Session started. This page stays open.",
      ms: 2600
    };
  }
  function staysOpenConfirmation() {
    return { badge: "ok", badgeColor: "#A3BE8C", title: "This one stays open.", ms: 2600 };
  }
  function normalizeDefaultMinutes(n) {
    const v = Number(n);
    if (!Number.isInteger(v) || v < MIN_MINUTES || v > MAX_MINUTES) return DEFAULT_MINUTES;
    return v;
  }

  /* ---------- persistent settings + Lumi approvals (1.5.0) ----------
   * settings = { sites[], exceptions[], similar }  kept across windows.
   * Free: adding sites, turning similar on, extending a window.
   * Needs a request signed by Lumi: stop, remove a site, similar off, add an exception. */
  const PROTECTED = ["stop", "remove", "similar-off", "allow", "unallow"];
  const SEARCH_HOSTS = ["google.com", "bing.com", "duckduckgo.com", "kagi.com", "startpage.com"];

  function isKnownSearchEngineHost(host) {
    const h = String(host || "").toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    if (!h) return false;
    if (h === "search" || h.startsWith("search.")) return true;
    return SEARCH_HOSTS.some(s => h === s || h.endsWith("." + s));
  }

  /* Keep in step with similar-logic.js. A query plus a known engine, search. host, or /search|/results|/s. */
  function looksLikeSearchResults(url) {
    let u;
    try { u = new URL(url); } catch (e) { return false; }
    const host = (u.hostname || "").toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    if (!host) return false;
    const keys = ["q", "query", "search", "s", "search_query", "keywords", "tags", "work_search[query]", "p", "text", "wd"];
    let hasQ = false;
    for (let i = 0; i < keys.length; i++) {
      const v = u.searchParams.get(keys[i]);
      if (v && String(v).trim()) { hasQ = true; break; }
    }
    if (!hasQ) return false;
    if (host === "search" || host.startsWith("search.") || host.endsWith(".duckduckgo.com")) return true;
    if (SEARCH_HOSTS.some(s => host === s || host.endsWith("." + s))) return true;
    let path = (u.pathname || "/").toLowerCase();
    if (path.length > 1) path = path.replace(/\/+$/, "");
    return path === "/search" || path === "/results" || path === "/s" ||
      path.startsWith("/search/") || path.startsWith("/results/") || path.startsWith("/s/");
  }
  const UNDO_CLOSE_MS = 60 * 1000;

  /* A stored "duckduckgo.com" exception would skip every query. Drop only that whole host. */
  function dropWholeSearchExceptions(list) {
    if (!Array.isArray(list)) return list;
    const kept = [];
    let dropped = false;
    for (const raw of list) {
      const s = String(raw || "").trim().toLowerCase().replace(/^www\./, "");
      if (s && s.indexOf("/") < 0 && s.indexOf("?") < 0 && SEARCH_HOSTS.indexOf(s) !== -1) {
        dropped = true;
        continue;
      }
      kept.push(raw);
    }
    return dropped ? kept : list;
  }

  function planUndoClose(last, now) {
    if (!last || typeof last.url !== "string" || !/^https?:/i.test(last.url)) return { undo: false };
    if (!(Number(last.at) > 0) || now - last.at > UNDO_CLOSE_MS) return { undo: false };
    return { undo: true, url: last.url, title: last.title || "" };
  }

  function liftSessionBlock(st, url) {
    if (!st || !st.sessionBlocked || !st.sessionBlocked.length || !url) return st;
    const kept = st.sessionBlocked.filter(entry => !sessionCovers(url, { sessionBlocked: [entry], exceptions: [] }));
    if (kept.length === st.sessionBlocked.length) return st;
    const next = Object.assign({}, st);
    if (kept.length) next.sessionBlocked = kept;
    else delete next.sessionBlocked;
    return next;
  }
  const APPROVAL_TTL_MS = 15 * 60 * 1000;

  function mergeSettings(cur, patterns, exceptions, similar) {
    const first = !cur;
    const st = cur ? { sites: cur.sites.slice(), exceptions: cur.exceptions.slice(), similar: cur.similar }
                   : { sites: [], exceptions: [], similar: true };
    if (cur && Array.isArray(cur.lumiOpinion)) st.lumiOpinion = cur.lumiOpinion.slice();
    if (cur && cur.lumiOpinionOn === false) st.lumiOpinionOn = false;
    if (cur && cur.seeded17) st.seeded17 = true;
    if (cur && cur.blankStart) st.blankStart = true;
    if (cur && cur.betaApplied) st.betaApplied = cur.betaApplied;
    const p = normalizePatterns(patterns);
    if (p.bad.length) throw new Error("invalid site patterns: " + p.bad.join(", "));
    for (const x of p.ok) if (!st.sites.includes(x)) st.sites.push(x);
    if (st.sites.length > MAX_PATTERNS) throw new Error("too many site patterns");
    const e = normalizePatterns(exceptions);
    const needs = [];
    for (const x of e.ok) {
      if (st.exceptions.includes(x)) continue;
      if (first) st.exceptions.push(x); else needs.push({ action: "allow", arg: x });
    }
    if (similar === true) st.similar = true;
    if (similar === false) { if (first) st.similar = false; else if (st.similar) needs.push({ action: "similar-off", arg: "" }); }
    return { settings: st, needsApproval: needs };
  }

  function makePayload(action, arg, nonce, expiresAt) {
    if (!PROTECTED.includes(action)) throw new Error("not a protected action: " + action);
    if (action === "remove" || action === "allow" || action === "unallow") {
      const n = normalizePattern(arg);
      if (!n) throw new Error("invalid site: " + arg);
      arg = n;
    } else arg = "";
    if (!/^[0-9a-f]{32}$/.test(nonce)) throw new Error("bad nonce");
    return ["lumi-approve", "v1", action, arg, nonce, String(expiresAt)].join("|");
  }

  function parsePayload(p) {
    if (typeof p !== "string") return null;
    const f = p.split("|");
    if (f.length !== 6 || f[0] !== "lumi-approve" || f[1] !== "v1" || !PROTECTED.includes(f[2])) return null;
    if (!/^[0-9a-f]{32}$/.test(f[4]) || !/^\d+$/.test(f[5])) return null;
    return { action: f[2], arg: f[3], nonce: f[4], expiresAt: Number(f[5]) };
  }

  /* Apply an approved action. Returns { settings, watch, result }. */
  function applyApproved(settings, watch, req, now) {
    settings = Object.assign({ sites: [], exceptions: [], similar: true }, settings || {});
    let w = watch, result;
    if (req.action === "stop") {
      const s = planStop(watch, now);
      w = s.state; result = { shortened: s.changed, reason: s.reason };
    } else if (req.action === "remove") {
      settings = Object.assign({}, settings, { sites: settings.sites.filter(x => x !== req.arg) });
      if (w && w.patterns) w = Object.assign({}, w, { patterns: w.patterns.filter(x => x !== req.arg) });
      result = { removed: req.arg };
    } else if (req.action === "similar-off") {
      settings = Object.assign({}, settings, { similar: false });
      if (w) w = Object.assign({}, w, { similar: false });
      result = { similar: false };
    } else if (req.action === "allow") {
      const add = a => (a || []).includes(req.arg) ? (a || []) : (a || []).concat([req.arg]);
      settings = Object.assign({}, settings, { exceptions: add(settings.exceptions) });
      if (w) w = Object.assign({}, w, { exceptions: add(w.exceptions) });
      result = { allowed: req.arg };
    } else if (req.action === "unallow") {
      const arg = String(req.arg || "").toLowerCase().replace(/^www\./, "");
      const drop = x => {
        const s = String(x || "").toLowerCase().replace(/^www\./, "");
        return s === arg;
      };
      settings = Object.assign({}, settings, { exceptions: (settings.exceptions || []).filter(x => !drop(x)) });
      if (w && w.exceptions) w = Object.assign({}, w, { exceptions: w.exceptions.filter(x => !drop(x)) });
      result = { unallowed: arg };
    } else throw new Error("unknown action");
    return { settings, watch: w, result };
  }

  const SEED_17 = [
    "4chan.org", "boards.4chan.org", "instagram.com", "tiktok.com",
    "x.com", "twitter.com", "facebook.com", "youtube.com/shorts"
  ];
  function seedDefaults(settings, hosts) {
    if (settings && settings.seeded17 && Array.isArray(settings.sites) && settings.sites.length)
      return settings;
    const m = mergeSettings(settings, hosts || [], [], undefined);
    return Object.assign({}, settings || {}, m.settings, { seeded17: true });   // 2.1.0: keep allowedPages and other keys
  }

  /* ---------- Vacation mode (1.9.1) ----------
   * A vacation turns check-ins off for a while. It is capped at 12 hours,
   * a request over 1 hour asks first (like the long block), and it resets
   * silently at local midnight. Ending on its own shows a gentle interrupt. */
  const VACATION_MAX_MS = 12 * 60 * 60000;
  function nextMidnight(ms) {
    const d = new Date(ms);
    d.setHours(24, 0, 0, 0);
    return d.getTime();
  }
  function vacationActive(vac, now) {
    if (!vac || !(vac.endsAt > 0) || !(vac.startedAt > 0)) return false;
    return now < vac.endsAt && now < nextMidnight(vac.startedAt);
  }
  /* "none": not on vacation and nothing to report; "active"; "ended": ended on
   * its own (show the welcome-back interrupt); "midnight": reset silently. */
  function vacationEndKind(vac, now) {
    if (!vac || !(vac.endsAt > 0) || !(vac.startedAt > 0)) return "none";
    if (vacationActive(vac, now)) return "active";
    const midnight = nextMidnight(vac.startedAt);
    if (vac.endsAt >= midnight || now >= midnight) return "midnight";
    return "ended";
  }
  /* 2.1.9: what to write in the decision log when the saved vacation changes.
   * Compares the old and new saved value. Returns null when nothing should be logged.
   * reason (end only): "scheduled" it ran out, "midnight" the midnight reset, "early" it was ended. */
  function vacationLogEvent(oldVac, newVac, now) {
    const valid = v => !!v && v.endsAt > 0 && v.startedAt > 0;
    const was = valid(oldVac), is = valid(newVac);
    if (!was && is) return { action: "vacation start", durationSec: Math.max(0, Math.round((newVac.endsAt - newVac.startedAt) / 1000)), reason: "" };
    if (was && is) {
      if (newVac.startedAt === oldVac.startedAt && newVac.endsAt > oldVac.endsAt)
        return { action: "vacation extend", durationSec: Math.max(0, Math.round((newVac.endsAt - newVac.startedAt) / 1000)), reason: "" };
      if (newVac.startedAt !== oldVac.startedAt)
        return { action: "vacation start", durationSec: Math.max(0, Math.round((newVac.endsAt - newVac.startedAt) / 1000)), reason: "" };
      return null;
    }
    if (was && !is) {
      const kind = vacationEndKind(oldVac, now);
      const reason = kind === "ended" ? "scheduled" : kind === "midnight" ? "midnight" : "early";
      const stop = Math.min(now, oldVac.endsAt, nextMidnight(oldVac.startedAt));
      return { action: "vacation end", durationSec: Math.max(0, Math.round((stop - oldVac.startedAt) / 1000)), reason };
    }
    return null;
  }
  /* addMs extends a running vacation, or starts one. Never past 12h from now. */
  function planVacation(vac, addMs, now) {
    const add = Math.max(0, Number(addMs) || 0);
    if (!(add > 0)) return { vacation: vacationActive(vac, now) ? vac : null, started: false, extended: false, atCap: false };
    const on = vacationActive(vac, now);
    const base = on ? vac.endsAt : now;
    const cap = now + VACATION_MAX_MS;
    const want = base + add;
    const endsAt = Math.min(want, cap);
    if (on && endsAt <= vac.endsAt) return { vacation: vac, started: false, extended: false, atCap: true };
    const next = { startedAt: on ? vac.startedAt : now, endsAt };
    return { vacation: next, started: !on, extended: on, atCap: want > cap };
  }
  /* Same gate as the long block: strictly over 1h waits for a choice. */
  function vacationGate(addMs, choice, opts) {
    const g = longBlockGate(addMs, choice, opts);
    if (choice !== "cap" || g.drop || g.confirm) return g;
    // "Vacation 1h" means 1 hour from now, counting what is already left.
    const total = Number(g.totalMs) || 0;
    const remaining = Math.max(0, total - (Number(addMs) || 0));
    const ms = Math.max(0, LONG_BLOCK_MS - remaining);
    if (!(ms > 0)) return Object.assign({}, g, { drop: true, ms: 0 });
    return Object.assign({}, g, { ms });
  }
  function longVacationLabels(totalMs) {
    const keep = "Vacation " + formatDurationShort(Math.min(Number(totalMs) || 0, VACATION_MAX_MS));
    const cap = "Vacation 1h";
    return { title: "That's kind of a long vacation", drop: "Never mind", cap, keep, hideCap: keep === cap };
  }
  /* The "Take Vacation" row shows only when check-ins are on and no session runs. */
  function vacationRowVisible(prefs, watchActive, onVacation) {
    if (onVacation) return false;
    return checkInEnabled(prefs) && !watchActive;
  }
  const VACATION_DURING_SESSION = "This session is still going. End it first, then take a vacation.";
  function vacationStatus(vac, now) {
    const on = vacationActive(vac, now);
    return { active: on, endsAtMs: on ? vac.endsAt : null,
             minutesLeft: on ? Math.round((vac.endsAt - now) / 6000) / 10 : 0 };
  }
  const VACATION_END_COPY = {
    title: "Welcome back from vacation! Check-ins are back on.",
    subtext: "Take a slow breath and step away for a glass of water.",
    buttons: ["Close distractions", "Start a session", "OK"],
    done: "Done!"
  };

  const api = {
    PROTECTED, APPROVAL_TTL_MS, mergeSettings, makePayload, parsePayload, applyApproved, MIN_MINUTES, MAX_MINUTES, CHECKIN_AWAY_MS,
    DEFAULT_MINUTES, STOP_FLOOR_MS, HAPPY_FRACTION, LEVELS, PRESETS, normalizePattern, normalizePatterns,
    hostMatches, listedPage, listedUrl, isAuthHost, exceptionCovers, pageException, greylistException, urlMatches, hostOf, isLocalHost,
    semanticCandidate, recordClose, isActive, planStart, planStop,
    planExpire, status, toolbarPhase, toolbarTitle, happyAt, progress, growPatterns, planExtendBy, planHelpFocus,
    schedulePending, requestLevel, applyDue, parseDuration, describeMs, presetLabel, customButtonLabel, statusLine,
    LONG_BLOCK_MS, formatDurationShort, requestedDurationMs, longBlockGate,
    applyBetaIdentity, BETA_CODES, knownBetaCode, CHECKIN_LEAD_MS, CHECKIN_DEFAULT_MINUTES,
    CHECKIN_AWAY_MS, stepCheckInDwell, freshVerdictAction, noteAccessAsk,
    checkInClearlyWork, checkInConfidence, CHECKIN_GRACE_MS, appScopeKey,
    SEARCH_HOSTS, isKnownSearchEngineHost, looksLikeSearchResults, UNDO_CLOSE_MS, dropWholeSearchExceptions, planUndoClose, liftSessionBlock,
    AI_CHAT_DEFAULT_MINUTES, clampChatMinutes, COVER_DEFAULT_SECONDS, clampCoverSeconds, chatCheckOn, chatDrifted, planChatScreen,
    scopeLabel, pageScopeKeys, markKey, markKeys,
    checkInEnabled, checkInMinutesOf, followUpMinutesOf, checkInPlan, longWorkLabels, httpLeft,
    strikeLimitOf, strikeLimitFromMessage, strikesNow, strikePlan, strikeAfterYes, checkInsPaused, STRIKE_DEFAULT, STRIKE_TITLE, STRIKE_TEXT,
    distractedPrompt, markConfirmation, blockingConfirmation, sparedSessionConfirmation, staysOpenConfirmation,
    normalizeDefaultMinutes, registrableDomain, noteSessionBlock, sessionCovers, sessionScope,
    opinionHits, opinionKey, opinionMixed, allowEntryFor, allowCovers, allowAdd, allowRemoveFor, groupAllowed, normalizeOpinionEntry, migrateOpinion, groupOpinion, pageScopeKey, verdictScope, MULTI_PURPOSE, SEED_17, seedDefaults,
    VACATION_MAX_MS, nextMidnight, vacationActive, vacationEndKind, vacationLogEvent, planVacation, vacationGate,
    longVacationLabels, vacationRowVisible, vacationStatus, VACATION_END_COPY,
    VACATION_DURING_SESSION };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.WatchLogic = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
