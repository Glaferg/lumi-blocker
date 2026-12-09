"use strict";
/*
 * The history sorter. Reads Firefox history on this computer (with the person's permission),
 * shows the sites they use most one at a time, and turns their F / D / N / M answers into
 * a focus profile. No network: the page, its data and the small model are all in this add-on.
 */
(function () {
  const api = globalThis.browser || globalThis.chrome;
  const L = globalThis.SorterLogic, S = globalThis.SimilarLogic, DECK = globalThis.StarterDeck.DECK;
  const DAY = L.DAY;
  const $ = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const app = document.getElementById("app"), live = document.getElementById("live"), stage = document.getElementById("stage");
  const params = new URLSearchParams(location.search);
  const FROM = params.get("from") || "options";
  const SIZE_HINT = Number(params.get("size")) || 100;
  const SIZES = [50, 100, 200, 400];

  let DATA = null;
  let prefs = { shortcuts: true, hideTitles: false, keepTitles: true, practiced: false };
  let pages = [];            // raw history, kept in this page's memory only
  let usingHistory = false;
  let allCards = [];
  let queryCards = [];
  let totalScore = 0;
  let session = null;
  let siteEnd = 0;
  let vec = new Map();       // card id -> embedding
  let priors = [];
  let modelOn = true;
  let toastTimer = 0;
  let sizeChosen = 0;
  let state = null;          // from sorter-state
  let helpOn = false;
  let peek = false;
  let inQueries = false;
  let queriesAsked = false;
  let paused = false;

  const send = msg => api.runtime.sendMessage(msg);
  function say(t) { live.textContent = ""; setTimeout(() => { live.textContent = t; }, 30); }
  function clearApp() { app.textContent = ""; helpOn = false; paused = false; }
  function btn(label, cls, fn, id) { const b = $("button", "btn " + (cls || ""), label); b.type = "button"; if (id) b.id = id; b.addEventListener("click", fn); return b; }
  function lnk(label, fn, id) { const b = $("button", "link", label); b.type = "button"; if (id) b.id = id; b.addEventListener("click", fn); return b; }
  function row(...kids) { const r = $("div", "row"); kids.forEach(k => r.appendChild(k)); return r; }
  function lines(parent, list) { list.forEach((t, i) => { const p = $("p", "line" + (t.mute ? " mute" : ""), t.text || t); p.style.animationDelay = (i * 0.3) + "s"; parent.appendChild(p); }); }
  function focusStage() { try { stage.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  async function savePrefs() { try { await api.storage.local.set({ sorterPrefs: prefs }); } catch (e) { /* ignore */ } }

  /* ---------- start ---------- */
  async function init() {
    try { DATA = await (await fetch(api.runtime.getURL("profile.json"))).json(); } catch (e) { DATA = {}; }
    try { const r = await api.storage.local.get("sorterPrefs"); if (r.sorterPrefs) prefs = Object.assign(prefs, r.sorterPrefs); } catch (e) { /* defaults */ }
    try { state = await send({ cmd: "sorter-state" }); } catch (e) { state = null; }
    if (params.get("src") === "starter") return startStarter();
    showIntro();
  }

  function setEntry(on) {
    document.body.classList.toggle("entry", !!on);
    document.body.classList.toggle("sorting", !on);
    const el = document.getElementById("lumi");
    if (!el) return;
    if (on) {
      el.hidden = false;
      let img = el.querySelector("img");
      if (!img) { img = document.createElement("img"); img.alt = ""; el.appendChild(img); }
      img.src = "icons/lumi-happy.svg";
      img.width = 128; img.height = 128;
      el.classList.add("still");
    } else {
      el.hidden = true;
    }
  }
  function showIntro() {
    setEntry(true);
    clearApp();
    const h = $("h1", "", "Let's teach me what's distracting for you.");
    app.appendChild(h);
    lines(app, [
      "I can look at the sites you use most and learn from your choices.",
      "I read your Firefox history here, on this computer. Nothing is sent anywhere.",
      { text: "When we finish, I give the permission back.", mute: true }
    ]);
    app.appendChild(row(btn("Sort my history", "", askHistory, "hist"), btn("Use a starter list instead", "quiet", startStarter, "starter")));
    app.appendChild(row(lnk("Not now", leave, "later")));
    document.getElementById("hist").focus();
  }

  async function askHistory() {
    let ok = false;
    // Ask first, straight from the click. If the browser refuses to ask (already granted, or no live click), check what we have.
    try { ok = await api.permissions.request({ permissions: ["history"] }); }
    catch (e) { try { ok = await api.permissions.contains({ permissions: ["history"] }); } catch (e2) { ok = false; } }
    if (!ok) return declined();
    await loadHistory();
  }
  function declined() {
    setEntry(true);
    clearApp();
    app.appendChild($("h1", "", "That's okay."));
    lines(app, ["We can use a starter list of well-known sites instead."]);
    app.appendChild(row(btn("Use the starter list", "", startStarter, "starter"), btn("Not now", "quiet", leave, "later")));
  }

  async function loadHistory() {
    setEntry(true);
    clearApp();
    app.appendChild($("h1", "", "Looking at your sites…"));
    app.appendChild($("p", "sub", "This stays on this computer."));
    try {
      const now = Date.now();
      pages = await api.history.search({ text: "", startTime: now - 90 * DAY, maxResults: 50000 });
      const allow = host => !!S.allowReason(DATA, "https://" + host + "/");
      const prelim = L.buildCandidates(pages, null, now, { minVisits: 0.5, minDays: 1, allowFn: allow });
      const top = prelim.cards.slice(0, 1000);
      const byHost = new Map();
      for (const p of pages) { const k = L.siteKeyOfUrl(p.url); if (k) (byHost.get(k) || byHost.set(k, []).get(k)).push(p); }
      const urls = [];
      for (const c of top) {
        const ps = (byHost.get(c.host) || []).slice().sort((a, b) => (b.visitCount || 0) - (a.visitCount || 0)).slice(0, 6);
        for (const p of ps) urls.push(p.url);
      }
      const visitsByUrl = {};
      for (let i = 0; i < urls.length; i += 40) {
        await Promise.all(urls.slice(i, i + 40).map(async u => {
          try { visitsByUrl[u] = (await api.history.getVisits({ url: u })).map(v => ({ visitTime: v.visitTime, transition: v.transition })); } catch (e) { /* skip */ }
        }));
      }
      const r = L.buildCandidates(pages, visitsByUrl, now, { allowFn: allow });
      allCards = r.cards; totalScore = r.total;
      queryCards = L.extractQueries(pages, now, {});
      usingHistory = true;
      state && (state.autoWork = r.autoWork);
    } catch (e) {
      allCards = []; usingHistory = false;
    }
    topUpWithStarter();
    afterLoad();
  }
  function afterLoad() {
    const rec = state && state.sorter;
    allCards = L.unsorted(allCards, rec);
    queryCards = L.unsorted(queryCards, rec);
    if (!allCards.length) return nothingNew();
    showChoose();
  }
  function nothingNew() {
    setEntry(true);
    clearApp();
    app.appendChild($("h1", "", "Nothing new to sort."));
    lines(app, ["You've already sorted every site I found. I'll have more for you once you visit new places."]);
    app.appendChild(row(btn("Close", "", leave, "later")));
  }

  function deckCards(skip) {
    const out = [];
    DECK.forEach((d, i) => {
      if (skip.has(d.host)) return;
      out.push({ id: "s:" + d.host, kind: "site", host: d.host, titles: [d.title], visits: 0, days: 0, daysAgo: 0, score: 1 - i * 0.001, drill: [], starter: true, mixedHint: L.isMixedHost(d.host), sensitive: false });
    });
    return out;
  }
  function topUpWithStarter() {
    if (allCards.length >= 40) return;
    const have = new Set(allCards.map(c => c.host));
    const extra = L.unsorted(deckCards(have), state && state.sorter).slice(0, Math.max(0, 60 - allCards.length));
    allCards = allCards.concat(extra);
  }
  function startStarter() {
    usingHistory = false; pages = []; queryCards = [];
    allCards = L.unsorted(deckCards(new Set()), state && state.sorter);
    totalScore = allCards.length;
    if (!allCards.length) return nothingNew();
    showChoose();
  }

  /* ---------- choose ---------- */
  function coverageOf(n) {
    if (!usingHistory) return 0;
    const real = allCards.filter(c => !c.starter);
    const tot = real.reduce((a, c) => a + c.score, 0);
    if (!tot) return 0;
    return real.slice(0, n).reduce((a, c) => a + c.score, 0) / tot;
  }
  function showChoose() {
    setEntry(true);
    clearApp();
    app.appendChild($("h1", "", "Sort top…"));
    const n = allCards.length;
    const note = usingHistory
      ? "I found " + n + " sites you use. The first ones matter most."
      : "Here are " + n + " well-known sites. Tell me what each means for you.";
    app.appendChild($("p", "sub", note));
    const box = $("div", "sizes");
    const opts = SIZES.filter(s => s < n).concat([n]);
    for (const s of opts) {
      const everything = s === n && !SIZES.includes(n);
      const b = $("button", "size" + (s === Math.min(SIZE_HINT, n) || (everything && SIZE_HINT >= n) ? " rec" : ""));
      b.type = "button"; b.dataset.size = String(s);
      b.appendChild($("b", "", everything ? "All " + s : String(s)));
      b.appendChild($("span", "", "about " + L.estimateMinutes(s) + " min"));
      if (usingHistory && !allCards.slice(0, s).every(c => c.starter)) b.appendChild($("span", "", "covers ~" + Math.round(coverageOf(s) * 100) + "%"));
      if (b.classList.contains("rec")) b.appendChild($("i", "", "Suggested"));
      b.addEventListener("click", () => beginSorting(s));
      box.appendChild(b);
    }
    app.appendChild(box);
    const tg = $("div", "toggles");
    const mk = (key, text) => { const l = $("label"); const cb = $("input"); cb.type = "checkbox"; cb.id = "pref-" + key; cb.checked = !!prefs[key]; cb.addEventListener("change", () => { prefs[key] = cb.checked; savePrefs(); }); l.appendChild(cb); l.appendChild(document.createTextNode(" " + text)); return l; };
    tg.appendChild(mk("hideTitles", "Hide page titles"));
    tg.appendChild(mk("shortcuts", "Keyboard shortcuts"));
    tg.appendChild(mk("keepTitles", "Keep a few page titles on this computer"));
    app.appendChild(tg);
    app.appendChild(row(lnk("Not now", leave, "later")));
    const first = box.querySelector(".rec") || box.firstChild; if (first) first.focus();
  }

  /* ---------- practice and sorting ---------- */
  function beginSorting(size) {
    setEntry(false);
    sizeChosen = size;
    if (!prefs.practiced) return startPractice();
    startReal();
  }
  function startPractice() {
    session = L.newSession(L.PRACTICE, { practice: true, blind: 0 });
    renderCard();
  }
  function startReal() {
    const cards = allCards.slice(0, sizeChosen);
    session = L.newSession(cards, { blind: L.BLIND_CARDS });
    siteEnd = cards.length; inQueries = false; queriesAsked = false;
    vec = new Map(); priors = [];
    primeModel().then(() => prefetch());
    renderCard();
  }
  async function primeModel() {
    const cats = (DATA && DATA.categoryExemplars) || {};
    const texts = [].concat(cats.distract || [], cats.safe || []);
    try {
      const r = await send({ cmd: "sorter-embed", texts });
      modelOn = !!r.model;
      if (modelOn) {
        priors = [];
        (cats.distract || []).forEach((t, i) => { const v = r.vectors[i]; if (v) priors.push({ vec: v, label: "distract", w: 1 }); });
        (cats.safe || []).forEach((t, i) => { const v = r.vectors[(cats.distract || []).length + i]; if (v) priors.push({ vec: v, label: "work", w: 1 }); });
      }
    } catch (e) { modelOn = false; }
  }
  function cardText(c) {
    if (c.kind === "query") return c.text;
    if (c.kind === "page") return S.candidateText(c.url, c.title || "", null);
    return S.candidateText("https://" + c.host + "/", (c.titles && c.titles[0]) || "", null);
  }
  let prefetching = false;
  async function prefetch() {
    if (!modelOn || !session || session.practice || prefetching) return;
    prefetching = true;
    try {
      const need = session.cards.slice(session.pos, session.pos + 12).filter(c => !vec.has(c.id));
      if (need.length) {
        const r = await send({ cmd: "sorter-embed", texts: need.map(cardText) });
        need.forEach((c, i) => { if (r.vectors[i]) vec.set(c.id, r.vectors[i]); });
      }
    } catch (e) { /* guesses are optional */ }
    prefetching = false;
  }
  function labeledVecs(exceptId) {
    const out = [];
    for (const d of session.decisions) {
      if (d.id === exceptId || d.label === "none" || d.label === "mixed") continue;
      const v = vec.get(d.id); if (!v) continue;
      out.push({ vec: v, label: d.label, w: d.accepted ? 0.5 : 1 });
    }
    return out;
  }
  function guessFor(c) {
    if (!modelOn || session.practice) return null;
    const v = vec.get(c.id);
    if (!v || L.userLabelled(session) < 12) return null;
    const p = L.predict(v, labeledVecs(c.id), priors);
    L.setPrediction(session, c.id, { label: p.label, conf: p.conf });
    return p;
  }

  const TILE = ["#A3BE8C", "#6A8CAF", "#C9B28C", "#B79CC4", "#8FBCBB", "#C98C8C"];
  function tileColor(host) { let h = 0; for (const ch of host) h = (h * 31 + ch.charCodeAt(0)) | 0; return TILE[Math.abs(h) % TILE.length]; }
  function ago(d) { return d <= 0 ? "today" : d === 1 ? "yesterday" : d + " days ago"; }

  function renderCard() {
    clearApp();
    const c = L.current(session);
    if (!c) return afterCards();
    const total = session.cards.length;
    const prog = $("div", "progress"); const bar = $("div"); prog.appendChild(bar); app.appendChild(prog);
    const cov = (!session.practice && usingHistory) ? L.coverage(allCards.filter(c => !c.starter), session) : 0;
    const pct = session.pos / total;
    bar.style.width = Math.round(Math.min(1, pct) * 100) + "%";
    const pc = $("div", "pcount", session.practice ? "Practice " + (session.pos + 1) + " of " + total : (session.pos + 1) + " of " + total + (cov >= 0.01 ? " · so far these cover about " + Math.round(cov * 100) + "% of your browsing" : ""));
    app.appendChild(pc);
    if (session.practice) app.appendChild($("p", "sub", "F is work, D is a distraction, N skips, Z undoes. Nothing here is saved."));
    const card = $("div", "card" + (prefs.hideTitles || c.sensitive ? " blur" : "") + (peek ? " peek" : "")); card.id = "card";
    const tile = $("div", "tile", (c.kind === "query" ? "?" : (c.host[0] || "?").toUpperCase())); tile.style.background = tileColor(c.host || c.text || "");
    card.appendChild(tile);
    card.appendChild($("div", "host", c.kind === "query" ? "“" + c.text + "”" : c.kind === "page" ? c.host : c.host));
    let facts = "";
    if (c.kind === "site") facts = c.starter ? "A well-known site" : "Visited " + c.visits + " times on " + c.days + " days · last " + ago(c.daysAgo);
    else if (c.kind === "page") facts = "One page" + (c.path ? " · " + c.path : "");
    else facts = "Something you searched for";
    card.appendChild($("div", "facts", facts));
    const titles = $("div", "titles");
    const list = c.kind === "page" ? [c.title] : (c.titles || []).slice(0, peek ? 5 : 2);
    const hide = c.sensitive && !peek;
    (hide ? ["Titles hidden for this site"] : list).forEach(t => titles.appendChild($("p", "", t)));
    if (c.kind !== "query") card.appendChild(titles);
    const g = (!session.practice && modelOn) ? guessFor(c) : null;
    const shown = L.showGuess(session, c);
    if (shown) card.appendChild($("div", "guess", "I think: " + (shown.label === "work" ? "work" : "distraction") + ". Enter to agree."));
    const keys = $("div", "keys");
    const K = (cls, key, label, lab) => { const b = $("button", "key " + cls + (shown && ((cls === "work" && shown.label === "work") || (cls === "distract" && shown.label === "distract")) ? " hint" : "")); b.type = "button"; b.dataset.label = lab; b.appendChild($("kbd", "", key)); b.appendChild(document.createTextNode(label)); b.addEventListener("click", () => decide(lab)); keys.appendChild(b); };
    K("work", "F", "Work", "work"); K("distract", "D", "Distraction", "distract"); K("none", "N", "No tag", "none");
    if (c.kind === "site" && !session.practice && (c.mixedHint || (c.drill && c.drill.length >= 3))) K("mixed", "M", "Mixed", "mixed");
    card.appendChild(keys);
    app.appendChild(card);
    const bar2 = $("div", "bar");
    const undoB = $("button", "link", "Z  Undo"); undoB.type = "button"; undoB.id = "undo"; undoB.disabled = !session.decisions.length; undoB.addEventListener("click", doUndo);
    bar2.appendChild(undoB);
    if (c.kind !== "query") bar2.appendChild(lnk("P  Peek at more titles", () => { peek = !peek; renderCard(); }, "peek"));
    if (!session.practice) bar2.appendChild(lnk("Finish early", finishEarly, "finish-early"));
    bar2.appendChild(lnk("?  Keys", () => { helpOn = !helpOn; renderHelp(); }, "help"));
    app.appendChild(bar2);
    const toast = $("div", "toast"); toast.id = "toast"; app.appendChild(toast);
    if (!session.practice && L.fastEligible(session)) {
      app.appendChild(row(btn("I'm confident, let me confirm quickly", "quiet", () => { L.setFast(session, true); renderCard(); }, "fast-on")));
    }
    if (session.fast) app.appendChild(row(lnk("Turn Fast mode off", () => { session.fast = false; renderCard(); }, "fast-off")));
    if (session.fastOffNote) { toast.textContent = "I wasn't guessing well enough on the spot checks, so Fast mode is off."; session.fastOffNote = ""; }
    L.markShown(session, performance.now());
    say((session.practice ? "Practice " : "Site ") + (session.pos + 1) + " of " + total + ": " + (c.kind === "query" ? c.text : c.host) + ". F work, D distraction, N no tag.");
    prefetch();
    focusStage();
  }
  function renderHelp() {
    const old = document.getElementById("helpbox"); if (old) old.remove();
    if (!helpOn) return;
    const p = $("div", "panel"); p.id = "helpbox";
    for (const t of ["F or right arrow: work site", "D or left arrow: distraction", "N, S, Space or down arrow: no tag", "M: mixed use (sort a few of its pages)", "Z, Backspace or Ctrl/Cmd+Z: undo", "Enter: agree with my guess (Fast mode) or continue", "P: peek at more titles", "Esc: pause"]) p.appendChild($("p", "", t));
    app.appendChild(p);
  }

  function decide(label, accepted) {
    if (!session || paused) return;
    const c = L.current(session); if (!c) return;
    const now = performance.now();
    if (!L.guardOpen(session, now)) return;
    const ms = Math.round(now - session.shownAt);
    const r = L.answer(session, label, { ms, now: Date.now(), accepted: !!accepted });
    if (!r.ok) return;
    peek = false;
    const dec = session.decisions[session.decisions.length - 1];
    dec.url = c.url || "";
    const words = { work: "Work site", distract: "Distraction", none: "No tag", mixed: "Mixed" };
    let msg = (words[r.label] || "") + ". Z undoes.";
    if (r.note === "pages") msg = "That site has good and distracting pages. Let's sort a few of them.";
    else if (r.note === "nopages") msg = "I only saw one page there, so no tag. Z undoes.";
    else if (r.label === "distract" && c.kind === "site" && !session.practice) msg = "Distraction. This teaches me; you choose below whether to block it. Z undoes.";
    const n = session.decisions.length;
    if (!session.practice && !L.done(session) && n % 25 === 0 && L.current(session) && session.pos < siteEnd) return breather(n);
    renderCard();
    const t = document.getElementById("toast");
    if (t && !t.textContent) t.textContent = msg;
    if (session.speedWarn && !session._warned) { session._warned = true; if (t) t.textContent = "Quick! Want to slow down? Z undoes."; }
    say(msg);
  }
  function breather(n) {
    clearApp();
    app.appendChild($("h1", "", "Nice rhythm."));
    lines(app, [n + " down. Take a breath?"]);
    app.appendChild(row(btn("Keep going", "", renderCard, "continue")));
    document.getElementById("continue").focus();
    paused = false;
  }
  function doUndo() {
    if (!session || !session.decisions.length) return;
    const d = L.undo(session);
    if (d) { renderCard(); const t = document.getElementById("toast"); if (t) t.textContent = "Undone."; say("Undone."); }
  }
  function finishEarly() {
    afterCards(true);
  }

  /* ---------- after the site cards ---------- */
  function afterCards(early) {
    if (session.practice) return practiceDone();
    if (!inQueries && !early && usingHistory && queryCards.length >= 5 && !queriesAsked) return askQueries();
    startReview();
  }
  function practiceDone() {
    prefs.practiced = true; savePrefs();
    clearApp();
    app.appendChild($("h1", "", "Lovely. That's the whole idea."));
    lines(app, ["Now the real ones. Take your time."]);
    app.appendChild(row(btn("Start", "", startReal, "continue")));
    document.getElementById("continue").focus();
  }
  function askQueries() {
    queriesAsked = true;
    clearApp();
    app.appendChild($("h1", "", "Sort a few things you searched for."));
    lines(app, ["Searches show me what you're really after.", { text: "They stay on this computer. I only keep the ones you tag.", mute: true }]);
    app.appendChild(row(btn("Sure", "", () => {
      inQueries = true;
      const have = new Set(session.cards.map(c => c.id));
      session.cards.push(...queryCards.filter(c => !have.has(c.id)));
      renderCard();
    }, "queries-yes"), btn("Skip this", "quiet", () => startReview(), "queries-skip")));
    document.getElementById("queries-yes").focus();
  }

  /* ---------- double-check and preview ---------- */
  let doubts = [];
  function startReview() {
    doubts = [];
    if (modelOn && vec.size) {
      const labelled = session.decisions.filter(d => (d.label === "work" || d.label === "distract") && !d.accepted && vec.has(d.id));
      for (const d of labelled) {
        const p = L.predict(vec.get(d.id), labeledVecs(d.id), priors);
        if (p.label !== d.label && p.conf >= 0.9) doubts.push({ d, p });
      }
      doubts = doubts.slice(0, 8);
    }
    if (doubts.length) return showDoubt(0);
    showPreview();
  }
  function showDoubt(i) {
    if (i >= doubts.length) return showPreview();
    const { d, p } = doubts[i];
    clearApp();
    app.appendChild($("h1", "", "One more look?"));
    const name = d.kind === "page" ? d.host + " page" : d.host;
    lines(app, ["You said " + (d.label === "work" ? "work" : "distraction") + " for " + name + ".", "I'd have guessed " + (p.label === "work" ? "work" : "distraction") + ". Which is right?"]);
    app.appendChild(row(btn("Keep my choice", "", () => showDoubt(i + 1), "keep"), btn("Change it", "quiet", () => { d.label = p.label; showDoubt(i + 1); }, "change")));
    document.getElementById("keep").focus();
  }

  let offers = [];
  let ticked = new Set();
  async function showPreview() {
    clearApp();
    const cardsById = {}; for (const c of session.cards) cardsById[c.id] = c;
    const decisions = session.decisions;
    const sum = L.summarize(decisions, cardsById, { settings: state && state.settings, obviousFn: h => DECK.some(d => d.host === h && d.obvious) || !!(DATA.defaultSites || []).includes(h) });
    offers = sum.offers; ticked = new Set(offers.map(o => o.pattern));
    app.appendChild($("h1", "", "Here's what I learned."));
    const acc = L.accuracy(session);
    const stats = $("div");
    stats.appendChild($("p", "stat", sum.work.length + " work sites, " + sum.distract.length + " distractions, " + sum.mixed.length + " mixed, " + sum.none.length + " with no tag."));
    if (sum.pages) stats.appendChild($("p", "stat", sum.pages + " pages sorted on mixed sites."));
    if (sum.queries.work + sum.queries.distract) stats.appendChild($("p", "stat", (sum.queries.work + sum.queries.distract) + " searches sorted."));
    if (acc.n >= 10) stats.appendChild($("p", "stat", "My guesses matched yours " + acc.right + " of " + acc.n + " times."));
    stats.appendChild($("p", "sub", "These are guesses to learn from. Your choice always wins."));
    app.appendChild(stats);
    if (offers.length) {
      app.appendChild($("h2", "", "Want me to block any of these during a session?"));
      app.appendChild($("p", "sub", "Everything you marked as a distraction is ticked, so it closes during sessions. Untick any you'd rather keep."));
      const box = $("div", "panel"); box.id = "offers";
      for (const o of offers) {
        const l = $("label"); const cb = $("input"); cb.type = "checkbox"; cb.value = o.pattern; cb.checked = ticked.has(o.pattern);
        cb.addEventListener("change", () => { if (cb.checked) ticked.add(o.pattern); else ticked.delete(o.pattern); });
        l.appendChild(cb); l.appendChild(document.createTextNode(" " + o.pattern)); box.appendChild(l);
      }
      app.appendChild(box);
    }
    const dry = $("p", "stat mute"); dry.id = "dry"; app.appendChild(dry);
    app.appendChild(row(btn("Apply", "sage", () => apply(), "apply"), btn("Keep sorting", "quiet", keepSorting, "more"), btn("Cancel, save nothing", "quiet", cancel, "cancel")));
    document.getElementById("apply").focus();
    if (usingHistory && pages.length) dryRun(sum).catch(() => { dry.textContent = ""; });
  }
  function keepSorting() {
    if (L.done(session)) { clearApp(); app.appendChild($("h1", "", "That's all your sites.")); app.appendChild(row(btn("Back", "", showPreview))); return; }
    renderCard();
  }

  async function dryRun(sum) {
    const dry = document.getElementById("dry");
    if (!dry) return;
    dry.textContent = "Looking back over your week…";
    const now = Date.now();
    const weekPages = pages.filter(p => (Number(p.lastVisitTime) || 0) >= now - 7 * DAY && L.siteKeyOfUrl(p.url) && !L.isSearchEngineHost(new URL(p.url).hostname));
    const seen = new Map();
    for (const p of weekPages.sort((a, b) => (b.visitCount || 0) - (a.visitCount || 0))) {
      const k = L.siteKeyOfUrl(p.url) + "|" + (p.title || "");
      if (!seen.has(k)) seen.set(k, p);
      if (seen.size >= 100) break;
    }
    const sample = Array.from(seen.values());
    if (!sample.length) { dry.textContent = ""; return; }
    const cardsById = {}; for (const c of session.cards) cardsById[c.id] = c;
    const plan = L.planApply(session.decisions, cardsById, { settings: state && state.settings, profile: state && state.profile, data: DATA, now, keepTitles: prefs.keepTitles, watch: ticked, prior: state && state.sorter });
    const patterns = plan.settings.sites;
    let protos = null, vectors = [];
    if (modelOn && state && state.level !== "light") {
      const spec = S.exemplarSpec(DATA, patterns, plan.profile);
      const texts = spec.distract.map(x => x.text).concat(spec.safe.map(x => x.text));
      const r1 = await send({ cmd: "sorter-embed", texts });
      if (r1.model) {
        protos = { distract: [], safe: [] };
        spec.distract.forEach((x, i) => { if (r1.vectors[i]) protos.distract.push(r1.vectors[i]); });
        spec.safe.forEach((x, i) => { const v = r1.vectors[spec.distract.length + i]; if (v) protos.safe.push(v); });
        const r2 = await send({ cmd: "sorter-embed", texts: sample.map(p => S.candidateText(p.url, p.title || "", null)) });
        vectors = r2.vectors;
      }
    }
    let closed = 0; const hosts = new Set();
    sample.forEach((p, i) => {
      const input = { data: DATA, url: p.url, title: p.title || "", patterns, level: "balanced", learned: plan.profile, embedReady: !!protos && !!vectors[i], vector: vectors[i], protoVectors: protos };
      let v; try { v = S.judge(input); } catch (e) { return; }
      if (v && v.decision === "close") { closed++; hosts.add(L.siteKeyOfUrl(p.url)); }
    });
    if (document.getElementById("dry")) dry.textContent = "With this, in a session last week I would have closed " + closed + " of " + sample.length + " pages you visited" + (closed ? " (" + hosts.size + " sites)." : ".");
  }

  async function apply() {
    const b = document.getElementById("apply"); if (b) b.disabled = true;
    const cardsById = {}; for (const c of session.cards) cardsById[c.id] = c;
    const used = session.decisions.map(d => cardsById[d.id]).filter(Boolean);
    const decisions = session.decisions.map(d => ({ id: d.id, kind: d.kind, host: d.host, label: d.label, accepted: d.accepted, quick: d.quick, at: d.at, url: d.url || "" }));
    let r = null;
    try { r = await send({ cmd: "sorter-apply", decisions, cards: used, watch: Array.from(ticked), keepTitles: prefs.keepTitles }); } catch (e) { r = null; }
    await releaseHistory();
    clearApp();
    if (!r || !r.ok) { app.appendChild($("h1", "", "I couldn't save that just now.")); app.appendChild(row(btn("Try again", "", () => showPreview(), "again"))); return; }
    app.appendChild($("h1", "", "Lumi knows you a little better."));
    lines(app, ["You can sort more, or change anything, in Options."]);
    app.appendChild(row(btn("Continue", "", leave, "continue")));
    document.getElementById("continue").focus();
    globalThis.__sorterApplied = r;
  }
  async function cancel() { await releaseHistory(); leave(); }
  async function releaseHistory() { try { await api.permissions.remove({ permissions: ["history"] }); } catch (e) { /* required permission or already gone */ } }
  async function leave() {
    await releaseHistory();
    if (FROM === "onboarding") location.href = "onboarding.html#thorough";
    else { try { api.runtime.openOptionsPage(); } catch (e) { /* ignore */ } window.close(); }
  }

  /* ---------- keys: single letters act only while this page has focus and shortcuts are on ---------- */
  document.addEventListener("keydown", ev => {
    if (ev.isComposing || ev.altKey) return;
    const t = ev.target;
    if (t && (t.tagName === "SELECT" || (t.tagName === "INPUT" && t.type !== "checkbox"))) return;
    const k = ev.key;
    if ((ev.ctrlKey || ev.metaKey) && (k === "z" || k === "Z")) { if (session && document.getElementById("card")) { ev.preventDefault(); doUndo(); } return; }
    if (ev.ctrlKey || ev.metaKey) return;
    const onCard = !!document.getElementById("card");
    if (k === "Enter") {
      if (t && t.tagName === "BUTTON") return;
      if (onCard) {
        const c = L.current(session); const g = c && L.showGuess(session, c);
        if (g) { ev.preventDefault(); decide(g.label, true); }
        return;
      }
      const go = document.getElementById("continue") || document.getElementById("apply") || document.getElementById("keep");
      if (go) { ev.preventDefault(); go.click(); }
      return;
    }
    if (!onCard) return;
    if (k === "Escape") { ev.preventDefault(); return pauseMenu(); }
    if (k === "?") { helpOn = !helpOn; renderHelp(); return; }
    if (!prefs.shortcuts) return;
    const low = k.length === 1 ? k.toLowerCase() : k;
    let label = null;
    if (low === "f" || k === "ArrowRight") label = "work";
    else if (low === "d" || k === "ArrowLeft") label = "distract";
    else if (low === "n" || low === "s" || k === " " || k === "ArrowDown") label = "none";
    else if (low === "m") label = "mixed";
    else if (low === "z" || k === "Backspace") { ev.preventDefault(); return doUndo(); }
    else if (low === "p") { peek = !peek; renderCard(); return; }
    if (label) { ev.preventDefault(); if (label === "mixed" && !document.querySelector('.key.mixed')) return; decide(label); }
  });
  function pauseMenu() {
    paused = true;
    clearApp(); paused = true;
    app.appendChild($("h1", "", "Paused"));
    lines(app, ["Your answers so far are safe."]);
    app.appendChild(row(btn("Keep going", "", () => { paused = false; renderCard(); }, "resume"), btn("Finish early", "quiet", () => { paused = false; afterCards(true); }, "finish-early"), btn("Cancel, save nothing", "quiet", cancel, "cancel")));
    document.getElementById("resume").focus();
  }

  globalThis.__sorter = { get session() { return session; }, get cards() { return allCards; }, get usingHistory() { return usingHistory; } };
  init();
})();
