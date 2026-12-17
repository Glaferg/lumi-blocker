"use strict";
/*
 * Pure rules for the history sorter (no browser APIs, so it can be unit-tested).
 *  - rank the sites a person really uses (frequency, regular days, recency)
 *  - run a sorting session: one card at a time, multi-level undo, mixed-use drill-down
 *  - guess what the person will say (nearest sorted sites), measure how often the guess is right
 *  - turn the sorted cards into additive, previewable profile changes
 * Raw history never leaves the page that read it. Only labels, host names and up to
 * three short titles per sorted site are kept, and only when the person applies.
 */
(function (root) {
  const W = (typeof module !== "undefined" && module.exports) ? require("./watch-logic.js") : root.WatchLogic;
  const S = (typeof module !== "undefined" && module.exports) ? require("./similar-logic.js") : root.SimilarLogic;

  const DAY = 24 * 60 * 60 * 1000;
  const LABELS = ["work", "distract", "none", "mixed"];
  const GUARD_MS = 250;
  const BLIND_CARDS = 25;
  const FAST_MIN_SAMPLES = 20;
  const FAST_MIN_ACCURACY = 0.9;
  const FAST_MIN_CONFIDENCE = 0.8;
  const SPOT_EVERY = 8;
  const MAX_EXEMPLARS = 300;
  const MAX_TITLES = 3;
  const APP_HOSTS = new Set([
    "docs.google.com", "mail.google.com", "drive.google.com", "calendar.google.com", "scholar.google.com",
    "classroom.google.com", "meet.google.com", "sheets.google.com", "slides.google.com",
    "outlook.office.com", "outlook.live.com"
  ]);
  /* Hosts that ask for the M key even though Lumi does not call them mixed-use elsewhere. */
  const EXTRA_MIXED = new Set(["reddit.com", "discord.com", "linkedin.com", "quora.com"]);
  const SEARCH_ENGINES = ["google.com", "bing.com", "duckduckgo.com", "kagi.com", "startpage.com", "search.brave.com", "ecosia.org", "yahoo.com"];
  const SENSITIVE = /(porn|xxx|sex|adult|escort|bank|health|clinic|hospital|pharm|insur|therap|medic|dating|tax|loan|credit|legal|church|gambl|casino|bet)/i;
  const TRANSITION = {
    typed: 1.5, auto_bookmark: 1.5, keyword: 1.2, keyword_generated: 1.2, generated: 1.2,
    form_submit: 1, link: 1, auto_toplevel: 1, reload: 0.3,
    auto_subframe: 0, manual_subframe: 0, framed_link: 0, redirect_permanent: 0, redirect_temporary: 0, download: 0, embed: 0
  };

  function bare(host) {
    return String(host || "").toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  }
  function isIp(h) { return /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.indexOf(":") >= 0; }

  function siteKeyOfHost(host) {
    const h = bare(host);
    if (!h || isIp(h) || h.indexOf(".") < 0) return null;
    if (/\.(local|localhost|internal|lan|home)$/.test(h)) return null;
    if (/coldturkey|getcoldturkey/.test(h)) return null;
    if (APP_HOSTS.has(h)) return h;
    return W.registrableDomain(h) || null;
  }
  function isSearchEngineHost(host) {
    const h = bare(host);
    if (!h) return false;
    if (h.startsWith("search.") || h === "search") return true;
    return SEARCH_ENGINES.some(s => h === s || h.endsWith("." + s));
  }
  function parseUrl(url) {
    try {
      const u = new URL(url);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      return u;
    } catch (e) { return null; }
  }
  function siteKeyOfUrl(url) {
    const u = parseUrl(url);
    return u ? siteKeyOfHost(u.hostname) : null;
  }
  function isMixedHost(key) {
    const k = bare(key);
    if (APP_HOSTS.has(k)) return false;
    return !!(W.MULTI_PURPOSE.has(k) || EXTRA_MIXED.has(k)) && k !== "x.com" && k !== "twitter.com";
  }
  function dayOf(t) { return Math.floor(t / DAY); }

  function visitWeight(transition) {
    return Object.prototype.hasOwnProperty.call(TRANSITION, transition) ? TRANSITION[transition] : 1;
  }

  /* frequency x regularity x recency; a dead site fades. */
  function scoreSite(v, days, daysSinceLast) {
    if (!(v > 0)) return 0;
    return Math.log(1 + v) * (1 + Math.min(days, 30) / 30) * Math.pow(0.5, Math.max(0, daysSinceLast) / 45);
  }

  function pathLabel(url) {
    const u = parseUrl(url);
    if (!u) return "";
    let p = u.pathname || "/";
    if (p.length > 40) p = p.slice(0, 40) + "…";
    return p === "/" ? "" : p;
  }
  function hostWords(host) { return bare(host).replace(/[.\-]+/g, " "); }

  function titleOk(t) {
    const s = String(t || "").trim();
    return s.length > 2 && !/^(https?:|about:|moz-extension:)/i.test(s) && !/^[\w.-]+\.[a-z]{2,}(\/.*)?$/i.test(s);
  }

  function sensitiveSite(key, titles) {
    return SENSITIVE.test(bare(key)) || (titles || []).some(t => /(porn|xxx|nsfw|escort)/i.test(t));
  }

  /*
   * pages: [{ url, title, lastVisitTime, visitCount }] from history.search.
   * visitsByUrl: { url: [{ visitTime, transition }] } for the busiest URLs (optional).
   * allowFn(host): true when Lumi already treats the host as work (schools, sign-in).
   */
  function buildCandidates(pages, visitsByUrl, now, opts) {
    opts = opts || {};
    const windowMs = (opts.windowDays || 90) * DAY;
    const minVisits = opts.minVisits == null ? 3 : opts.minVisits;
    const minDays = opts.minDays == null ? 2 : opts.minDays;
    const sites = new Map();
    let skipped = 0;
    for (const p of pages || []) {
      const u = p && parseUrl(p.url);
      if (!u) { skipped++; continue; }
      const key = siteKeyOfHost(u.hostname);
      if (!key || isSearchEngineHost(u.hostname)) { skipped++; continue; }
      const last = Number(p.lastVisitTime) || 0;
      if (last && now - last > windowMs) continue;
      let s = sites.get(key);
      if (!s) { s = { key, pages: [], v: 0, daySet: new Set(), lastVisit: 0, rawVisits: 0 }; sites.set(key, s); }
      s.pages.push(p);
      const vs = visitsByUrl && visitsByUrl[p.url];
      if (vs && vs.length) {
        for (const x of vs) {
          const t = Number(x.visitTime) || 0;
          if (!t || now - t > windowMs) continue;
          const w = visitWeight(x.transition);
          if (w <= 0) continue;
          s.v += w; s.rawVisits += 1; s.daySet.add(dayOf(t));
          if (t > s.lastVisit) s.lastVisit = t;
        }
      } else {
        const c = Math.min(Number(p.visitCount) || 1, 2);
        s.v += c * 0.5; s.rawVisits += c;
        if (last) { s.daySet.add(dayOf(last)); if (last > s.lastVisit) s.lastVisit = last; }
      }
    }
    const cards = [];
    const autoWork = [];
    let total = 0;
    for (const s of sites.values()) {
      const days = s.daySet.size;
      if (s.v < minVisits || days < minDays) continue;
      if (opts.allowFn && opts.allowFn(s.key)) { autoWork.push(s.key); continue; }
      const sinceLast = s.lastVisit ? (now - s.lastVisit) / DAY : 90;
      const score = scoreSite(s.v, days, sinceLast);
      const byRecent = s.pages.slice().sort((a, b) => (Number(b.lastVisitTime) || 0) - (Number(a.lastVisitTime) || 0));
      const titles = [];
      for (const p of byRecent) {
        const t = String(p.title || "").trim().replace(/\s+/g, " ").slice(0, 90);
        if (titleOk(t) && titles.indexOf(t) < 0) titles.push(t);
        if (titles.length >= 5) break;
      }
      const drill = [];
      const seenT = new Set();
      for (const p of byRecent) {
        const t = String(p.title || "").trim().replace(/\s+/g, " ").slice(0, 90);
        if (!titleOk(t) || seenT.has(t.toLowerCase())) continue;
        seenT.add(t.toLowerCase());
        drill.push({ url: p.url, title: t, path: pathLabel(p.url) });
        if (drill.length >= 8) break;
      }
      const card = {
        id: "s:" + s.key, kind: "site", host: s.key, titles, visits: Math.round(s.rawVisits), days,
        daysAgo: Math.max(0, Math.round(sinceLast)), score, mixedHint: isMixedHost(s.key),
        drill, sensitive: sensitiveSite(s.key, titles)
      };
      cards.push(card);
      total += score;
    }
    cards.sort((a, b) => b.score - a.score || (a.host < b.host ? -1 : 1));
    return { cards, autoWork, total, skipped, siteCount: sites.size };
  }

  function extractQueries(pages, now, opts) {
    opts = opts || {};
    const max = opts.max || 20;
    const windowMs = (opts.windowDays || 90) * DAY;
    const map = new Map();
    for (const p of pages || []) {
      const u = p && parseUrl(p.url);
      if (!u || !isSearchEngineHost(u.hostname)) continue;
      const q = S.searchQuery ? S.searchQuery(p.url) : u.searchParams.get("q");
      if (!q) continue;
      const text = q.replace(/\s+/g, " ").trim().slice(0, 80);
      if (text.length < 3) continue;
      const last = Number(p.lastVisitTime) || 0;
      if (last && now - last > windowMs) continue;
      const k = text.toLowerCase();
      const e = map.get(k) || { text, count: 0, last: 0 };
      e.count += Math.max(1, Math.min(Number(p.visitCount) || 1, 3));
      if (last > e.last) e.last = last;
      map.set(k, e);
    }
    return Array.from(map.values())
      .sort((a, b) => b.count - a.count || b.last - a.last)
      .slice(0, max)
      .map(e => ({ id: "q:" + e.text.toLowerCase(), kind: "query", host: "", text: e.text, titles: [], visits: e.count }));
  }

  /* ---------- session ---------- */

  function newSession(cards, opts) {
    opts = opts || {};
    return {
      cards: cards.map(c => Object.assign({}, c)),
      pos: 0,
      decisions: [],
      preds: {},
      fast: false,
      fastOffered: false,
      speedWarn: false,
      blind: opts.blind == null ? BLIND_CARDS : opts.blind,
      shownAt: 0,
      practice: !!opts.practice
    };
  }
  function current(state) { return state.cards[state.pos] || null; }
  function done(state) { return state.pos >= state.cards.length; }
  function count(state) { return { done: state.decisions.length, total: state.cards.length }; }

  function guardOpen(state, now) { return now - (state.shownAt || 0) >= GUARD_MS; }
  function markShown(state, now) { state.shownAt = now; }

  function setPrediction(state, id, pred) {
    if (pred && (pred.label === "work" || pred.label === "distract")) state.preds[id] = pred;
  }

  /* Whether this card carries a pre-highlighted guess (Fast mode only; every 8th card stays blind). */
  function showGuess(state, card) {
    if (!state.fast || !card) return null;
    const p = state.preds[card.id];
    if (!p || p.conf < FAST_MIN_CONFIDENCE) return null;
    if ((state.pos + 1) % SPOT_EVERY === 0) return null;
    if (card.kind === "page") return null;
    return p;
  }

  function answer(state, label, info) {
    info = info || {};
    const card = current(state);
    if (!card || LABELS.indexOf(label) < 0) return { ok: false };
    let use = label;
    let note = "";
    let inserted = 0;
    if (card.kind === "site" && card.drill && (use === "mixed" || ((use === "work" || use === "distract") && isMixedHost(card.host) && !state.practice))) {
      if (card.drill.length >= 2) {
        if (use !== "mixed") note = "pages";
        use = "mixed";
        const pages = card.drill.map((d, i) => ({
          id: "p:" + card.host + ":" + i, kind: "page", host: card.host, url: d.url, path: d.path, title: d.title, titles: [d.title], parent: card.id
        }));
        state.cards.splice(state.pos + 1, 0, ...pages);
        inserted = pages.length;
      } else {
        use = "none";
        note = "nopages";
      }
    } else if (use === "mixed") {
      use = "none";
    }
    const guess = state.preds[card.id] || null;
    const shown = showGuess(state, card);
    const accepted = !!(info.accepted && shown && shown.label === use);
    const rec = {
      id: card.id, kind: card.kind, host: card.host, label: use, pos: state.pos, inserted,
      ms: info.ms == null ? null : info.ms, at: info.now || 0,
      guess: guess ? { label: guess.label, conf: guess.conf } : null,
      accepted, blind: !shown, quick: false, fastOn: state.fast
    };
    state.decisions.push(rec);
    state.pos += 1;
    // speed check
    const last = state.decisions.slice(-10);
    if (last.length >= 10 && last.filter(d => d.ms != null && d.ms < 400).length / last.length > 0.4) {
      for (const d of last) if (d.ms != null && d.ms < 400) d.quick = true;
      state.speedWarn = true;
    }
    // Fast mode checks itself on blind spot cards
    if (state.fast) {
      const spots = state.decisions.filter(d => d.fastOn && d.blind && d.guess && (d.label === "work" || d.label === "distract")).slice(-8);
      if (spots.length >= 4 && spots.filter(d => d.guess.label === d.label).length / spots.length < 0.75) {
        state.fast = false;
        state.fastOffNote = "off";
      }
    }
    return { ok: true, label: use, note, inserted, card };
  }

  function undo(state) {
    const d = state.decisions.pop();
    if (!d) return null;
    if (d.inserted) state.cards.splice(d.pos + 1, d.inserted);
    state.pos = d.pos;
    return d;
  }

  /* Accuracy of the silent guesses against what the person actually chose. */
  function accuracy(state, lastN) {
    let list = state.decisions.filter(d => d.guess && !d.accepted && !d.fastOn && (d.label === "work" || d.label === "distract") && d.kind !== "page");
    if (lastN) list = list.slice(-lastN);
    if (!list.length) return { n: 0, right: 0, rate: 0 };
    const right = list.filter(d => d.guess.label === d.label).length;
    return { n: list.length, right, rate: right / list.length };
  }
  function userLabelled(state) {
    return state.decisions.filter(d => !d.accepted && (d.label === "work" || d.label === "distract")).length;
  }
  function fastEligible(state) {
    if (state.fast) return false;
    if (userLabelled(state) < state.blind) return false;
    const a = accuracy(state, 40);
    return a.n >= FAST_MIN_SAMPLES && a.rate >= FAST_MIN_ACCURACY;
  }
  function setFast(state, on) {
    if (on && !fastEligible(state)) return false;
    state.fast = !!on;
    state.fastOffNote = "";
    return true;
  }

  /* ---------- prediction ---------- */

  function cosine(a, b) {
    let d = 0, na = 0, nb = 0;
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
    return na && nb ? d / Math.sqrt(na * nb) : 0;
  }

  /*
   * labeled: [{ vec, label: "work"|"distract", w }]. priors: the same with the built-in
   * example phrases. Nearest neighbours vote, closer ones louder.
   */
  function predict(vec, labeled, priors, opts) {
    opts = opts || {};
    const k = opts.k || 7;
    const sharp = opts.sharp || 12;
    const all = [];
    for (const it of labeled || []) all.push({ s: cosine(vec, it.vec), label: it.label, w: it.w == null ? 1 : it.w });
    for (const it of priors || []) all.push({ s: cosine(vec, it.vec), label: it.label, w: (it.w == null ? 1 : it.w) * (opts.priorWeight == null ? 0.35 : opts.priorWeight) });
    all.sort((a, b) => b.s - a.s);
    let d = 0, f = 0;
    for (const x of all.slice(0, k)) {
      const v = x.w * Math.exp(sharp * (x.s - 1));
      if (x.label === "distract") d += v; else f += v;
    }
    const total = d + f;
    if (!total) return { label: "work", conf: 0.5, pDistract: 0.5 };
    const p = d / total;
    return { label: p >= 0.5 ? "distract" : "work", conf: Math.max(p, 1 - p), pDistract: p };
  }

  /* ---------- apply ---------- */

  const BLOCKED_AS_HOST = new Set();

  function exemplarText(host, title) {
    return S.candidateText("https://" + host + "/", title || "", null).slice(0, 120);
  }

  function weightOf(d) {
    let w = d.accepted ? 0.5 : 1;
    if (d.quick) w *= 0.5;
    return w;
  }

  function firstSegment(url) {
    const u = parseUrl(url);
    if (!u) return "";
    const seg = (u.pathname || "/").split("/").filter(Boolean)[0];
    return seg && seg.length <= 30 && /^[a-z0-9_\-]+$/i.test(seg) ? seg.toLowerCase() : "";
  }

  /*
   * What Apply will do, for the preview. deckMap: id -> card (for titles). obviousFn(host).
   * Returns the lists the person can read and the watch-list offers.
   */
  function summarize(decisions, cardsById, ctx) {
    ctx = ctx || {};
    const out = { work: [], distract: [], mixed: [], none: [], pages: 0, queries: { work: 0, distract: 0 }, offers: [], notes: [] };
    const pagesByHost = {};
    for (const d of decisions) {
      if (d.kind === "page") {
        (pagesByHost[d.host] = pagesByHost[d.host] || []).push(d);
        out.pages++;
        continue;
      }
      if (d.kind === "query") {
        if (d.label === "work") out.queries.work++;
        if (d.label === "distract") out.queries.distract++;
        continue;
      }
      if (d.label === "work") out.work.push(d.host);
      else if (d.label === "distract") out.distract.push(d.host);
      else if (d.label === "mixed") out.mixed.push(d.host);
      else out.none.push(d.host);
    }
    const listed = new Set(((ctx.settings && ctx.settings.sites) || []).map(x => String(x).toLowerCase()));
    for (const host of out.distract) {
      const have = listed.has(host) || Array.from(listed).some(x => host === x || host.endsWith("." + x));
      if (have) continue;
      const obvious = ctx.obviousFn ? !!ctx.obviousFn(host) : false;
      out.offers.push({ pattern: host, host, kind: "host", obvious, preselected: obvious });
    }
    for (const host of Object.keys(pagesByHost)) {
      const ds = pagesByHost[host].filter(d => d.label === "distract");
      const fs = pagesByHost[host].filter(d => d.label === "work");
      const segs = {};
      for (const d of ds) { const s = firstSegment(d.url); if (s) segs[s] = (segs[s] || 0) + 1; }
      for (const s of Object.keys(segs)) {
        if (segs[s] < 2) continue;
        if (fs.some(d => firstSegment(d.url) === s)) continue;
        const pattern = host + "/" + s;
        if (listed.has(pattern)) continue;
        out.offers.push({ pattern, host, kind: "path", obvious: false, preselected: false });
      }
    }
    return out;
  }

  function trimExemplars(list) {
    if (list.length <= MAX_EXEMPLARS) return list;
    const keep = list.filter(x => x.kind !== "sorter");
    const mine = list.filter(x => x.kind === "sorter").sort((a, b) => (b.weight || 0) - (a.weight || 0));
    return keep.concat(mine.slice(0, Math.max(0, MAX_EXEMPLARS - keep.length)));
  }

  function mapDelta(before, after) {
    const out = {};
    for (const k of Object.keys(after || {})) {
      const d = (after[k] || 0) - ((before && before[k]) || 0);
      if (d > 1e-9) out[k] = Math.round(d * 10000) / 10000;
    }
    return out;
  }

  /*
   * One transaction: returns new settings, profile and the sorter record. Nothing is stored here.
   * decisions are the session's decisions; cardsById gives titles; ctx: { settings, profile, data,
   * now, keepTitles, watch: Set of patterns the person ticked, prior: previous record }.
   */
  function planApply(decisions, cardsById, ctx) {
    const now = ctx.now || Date.now();
    const keepTitles = ctx.keepTitles !== false;
    const prior = ctx.prior || { decisions: [], seen: [], titles: {}, addedSites: [], addedFocus: [], termDeltas: { distract: {}, safe: {} }, exemplars: [] };
    let profile = ctx.profile ? JSON.parse(JSON.stringify(ctx.profile)) : S.emptyProfile();
    if (!profile.exemplars) profile.exemplars = { distract: [], safe: [] };
    if (!profile.exemplars.distract) profile.exemplars.distract = [];
    if (!profile.exemplars.safe) profile.exemplars.safe = [];
    if (!Array.isArray(profile.focusSites)) profile.focusSites = [];
    const settings = Object.assign({ sites: [], exceptions: [], similar: true, lumiOpinion: [] }, ctx.settings || {});
    settings.sites = (settings.sites || []).slice();
    const record = {
      version: 1, appliedAt: now, keepTitles,
      decisions: prior.decisions.slice(), seen: prior.seen.slice(), titles: Object.assign({}, prior.titles),
      addedSites: prior.addedSites.slice(), addedFocus: prior.addedFocus.slice(),
      termDeltas: { distract: Object.assign({}, prior.termDeltas.distract), safe: Object.assign({}, prior.termDeltas.safe) },
      exemplars: prior.exemplars.slice()
    };
    const had = new Set(record.decisions.map(d => d.id));
    const queryCap = 20;
    let queriesSeen = 0;
    const skippedAllow = [];
    const addEx = (side, text, w) => {
      const t = String(text || "").replace(/\s+/g, " ").trim();
      if (!t || t.indexOf(" ") < 0) return;
      const list = profile.exemplars[side];
      if (list.some(x => String(x.text).toLowerCase() === t.toLowerCase())) return;
      list.push({ text: t, weight: 1.5 * w, kind: "sorter" });
      record.exemplars.push({ side, text: t });
    };
    const foldTerms = (polarity, text, w, host) => {
      const side = polarity === "safe" ? "safe" : "distract";
      const before = profile[side] ? JSON.parse(JSON.stringify(profile[side].terms || {})) : {};
      const next = S.fold(profile, { polarity: side, text, weight: 1.5 * w, host, now, data: ctx.data });
      // A person's own label is trusted: one sorted site is enough for its terms to count.
      const sd = next[side];
      for (const t of Object.keys(mapDelta(before, sd.terms))) sd.termHits[t] = Math.max(sd.termHits[t] || 0, 2);
      const delta = mapDelta(before, sd.terms);
      for (const t of Object.keys(delta)) record.termDeltas[side][t] = Math.round(((record.termDeltas[side][t] || 0) + delta[t]) * 10000) / 10000;
      profile = next;
    };
    for (const d of decisions) {
      if (had.has(d.id)) continue;
      const card = cardsById[d.id] || {};
      const w = weightOf(d);
      const titles = (card.titles || []).slice(0, MAX_TITLES);
      const useTitles = keepTitles && !card.sensitive;
      record.decisions.push({ id: d.id, kind: d.kind, host: d.host, label: d.label, w, at: d.at || now, ...(d.kind === "query" ? { text: card.text } : {}), ...(d.kind === "page" ? { path: card.path } : {}) });
      if (d.kind === "site") {
        record.seen.push(hashOf(d.host));
        if (useTitles && titles.length && (d.label === "work" || d.label === "distract")) record.titles[d.host] = titles;
        const mixed = isMixedHost(d.host);
        if (d.label === "work" && !mixed) {
          if (!profile.focusSites.includes(d.host)) { profile.focusSites.push(d.host); record.addedFocus.push(d.host); }
          addEx("safe", exemplarText(d.host, useTitles ? titles[0] : ""), w);
          foldTerms("safe", [hostWords(d.host)].concat(useTitles ? titles : []).join(" "), w, d.host);
        } else if (d.label === "distract" && !mixed) {
          addEx("distract", exemplarText(d.host, useTitles ? titles[0] : ""), w);
          foldTerms("distract", [hostWords(d.host)].concat(useTitles ? titles : []).join(" "), w, d.host);
        }
      } else if (d.kind === "page") {
        const t = String(card.title || "");
        if (d.label === "work") { addEx("safe", exemplarText(d.host, t), w); foldTerms("safe", t, w, ""); }
        if (d.label === "distract") { addEx("distract", exemplarText(d.host, t), w); foldTerms("distract", t, w, ""); }
      } else if (d.kind === "query") {
        if (queriesSeen++ >= queryCap) continue;
        const t = String(card.text || "");
        if (d.label === "work") { addEx("safe", t, w); foldTerms("safe", t, w, ""); }
        if (d.label === "distract") { addEx("distract", t, w); foldTerms("distract", t, w, ""); }
      }
    }
    profile.exemplars.distract = trimExemplars(profile.exemplars.distract);
    profile.exemplars.safe = trimExemplars(profile.exemplars.safe);
    // watch list: only what the person ticked
    const watch = ctx.watch instanceof Set ? ctx.watch : new Set(ctx.watch || []);
    const addedNow = [];
    for (const pat of watch) {
      const p = String(pat || "").toLowerCase();
      if (!p) continue;
      const host = p.split("/")[0];
      if (ctx.data && S.allowReason(ctx.data, "https://" + host + "/")) { skippedAllow.push(p); continue; }
      if (settings.sites.map(x => String(x).toLowerCase()).includes(p)) continue;
      settings.sites.push(p);
      record.addedSites.push(p);
      addedNow.push(p);
    }
    return { settings, profile, record, addedNow, skippedAllow };
  }


  /* Re-sorting shows only new material: drop cards the person already sorted. */
  function unsorted(cards, rec) {
    if (!rec || !Array.isArray(cards)) return cards || [];
    const ids = new Set((rec.decisions || []).map(d => d.id));
    const hosts = new Set((rec.decisions || []).filter(d => d.kind === "site").map(d => d.host));
    const seen = new Set(rec.seen || []);
    return cards.filter(c => {
      if (!c || ids.has(c.id)) return false;
      if ((c.kind === "site" || !c.kind) && (hosts.has(c.host) || seen.has(hashOf(c.host)))) return false;
      return true;
    });
  }

  function hashOf(s) {
    let h = 5381;
    const str = String(s);
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  /* "Forget everything I sorted": removes only what the sorter added. */
  function planForget(record, ctx) {
    const rec = record || { addedSites: [], addedFocus: [], termDeltas: { distract: {}, safe: {} }, exemplars: [] };
    const profile = ctx.profile ? JSON.parse(JSON.stringify(ctx.profile)) : S.emptyProfile();
    const settings = Object.assign({}, ctx.settings || {});
    settings.sites = (settings.sites || []).filter(x => rec.addedSites.indexOf(String(x).toLowerCase()) < 0);
    profile.focusSites = (profile.focusSites || []).filter(h => rec.addedFocus.indexOf(h) < 0);
    for (const side of ["distract", "safe"]) {
      const s = profile[side];
      if (s) {
        const delta = (rec.termDeltas && rec.termDeltas[side]) || {};
        for (const t of Object.keys(delta)) {
          const v = (s.terms[t] || 0) - delta[t];
          if (v > 1e-6) s.terms[t] = v; else { delete s.terms[t]; if (s.termHits) delete s.termHits[t]; }
        }
        s.centroid = null;
      }
      const texts = new Set((rec.exemplars || []).filter(x => x.side === side).map(x => x.text));
      if (profile.exemplars && profile.exemplars[side]) profile.exemplars[side] = profile.exemplars[side].filter(x => !(x.kind === "sorter" && texts.has(x.text)));
    }
    return { settings, profile };
  }

  /* One-line facts for the Apply screen (counts, honest time, coverage). */
  function coverage(cards, state) {
    let total = 0, got = 0;
    const done = new Set(state.decisions.map(d => d.id));
    for (const c of cards) {
      if (c.kind !== "site") continue;
      total += c.score || 0;
      if (done.has(c.id)) got += c.score || 0;
    }
    return total ? got / total : 0;
  }

  /* Time shown on the Sort top... buttons (about 2 seconds per card, plus the fixed steps). */
  function estimateMinutes(n) {
    const secs = 120 + n * 2.4 + (n >= 50 ? 100 : 60);
    return Math.max(5, Math.round(secs / 60));
  }

  const PRACTICE = [
    { id: "pr:1", kind: "site", host: "wikipedia.org", titles: ["Wikipedia, the free encyclopedia"], visits: 12, days: 5, daysAgo: 1, drill: [], practice: true },
    { id: "pr:2", kind: "site", host: "calculator.net", titles: ["Free Online Calculators"], visits: 6, days: 3, daysAgo: 2, drill: [], practice: true },
    { id: "pr:3", kind: "site", host: "memes-and-more.example", titles: ["Funniest memes this week"], visits: 9, days: 4, daysAgo: 0, drill: [], practice: true },
    { id: "pr:4", kind: "site", host: "weather.example", titles: ["Seven day forecast"], visits: 4, days: 4, daysAgo: 0, drill: [], practice: true },
    { id: "pr:5", kind: "site", host: "lectures.example", titles: ["Intro to Calculus, Lecture 3"], visits: 8, days: 3, daysAgo: 1, drill: [], practice: true }
  ];

  const api = {
    DAY, LABELS, GUARD_MS, BLIND_CARDS, FAST_MIN_SAMPLES, FAST_MIN_ACCURACY, FAST_MIN_CONFIDENCE, SPOT_EVERY, MAX_EXEMPLARS, MAX_TITLES,
    siteKeyOfHost, siteKeyOfUrl, isSearchEngineHost, isMixedHost, visitWeight, scoreSite, sensitiveSite,
    buildCandidates, extractQueries, newSession, current, done, count, guardOpen, markShown, setPrediction,
    showGuess, answer, undo, accuracy, userLabelled, fastEligible, setFast, cosine, predict,
    exemplarText, hostWords, summarize, planApply, planForget, coverage, estimateMinutes, hashOf, unsorted, PRACTICE
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SorterLogic = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
