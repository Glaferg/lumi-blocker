// Synthetic-persona eval for the history sorter (never real browsing history).
// node tests/sorter_persona_eval.mjs [--seeds 3]
// For each persona: sort the top N sites (5% label noise) and measure how well the resulting profile judges
// UNSEEN sites with the real Balanced pipeline (MiniLM + S.judge). N=0 is Lumi without the sorter.
const release = process.release;
try { delete process.release; } catch (e) { Object.defineProperty(process, "release", { value: undefined }); }
import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const orig = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : (input && input.url) || "";
  if (url.startsWith("file:") || url.startsWith("/")) { const p = url.startsWith("file:") ? fileURLToPath(url) : url.split("?")[0]; return new Response(fs.readFileSync(p)); }
  return orig(input, init);
};
const S = require("../extension/similar-logic.js");
const L = require("../extension/sorter-logic.js");
const DATA = require("../extension/profile.json");
const { env, pipeline } = await import(pathToFileURL(root + "/extension/vendor/transformers.js").href);
env.allowRemoteModels = false; env.allowLocalModels = true; env.localModelPath = root + "/extension/models/";
if (env.backends && env.backends.onnx && env.backends.onnx.wasm) { env.backends.onnx.wasm.wasmPaths = pathToFileURL(root + "/extension/vendor/").href; env.backends.onnx.wasm.numThreads = 1; }
const extractor = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", { dtype: "q8" });
const cache = new Map();
async function embed(t) { const k = String(t || ""); if (cache.has(k)) return cache.get(k); const o = await extractor(k.slice(0, 2000), { pooling: "mean", normalize: true }); const v = Array.from(o.data); cache.set(k, v); return v; }

const SEEDS = Number((process.argv.indexOf("--seeds") > 0 && process.argv[process.argv.indexOf("--seeds") + 1]) || 3);
function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

/* topics A are common, topics B are rarer, so held-out sites include things the person never sorted */
const CATS = {
  study: { A: ["calculus", "organic chemistry", "linear algebra", "world history", "cell biology", "statistics"], B: ["thermodynamics", "macroeconomics", "microbiology", "number theory", "constitutional law"], fmt: ["%t lecture notes", "%t practice problems", "Intro to %t | course page", "%t textbook chapter review", "%t study guide and exam prep"], names: ["learn", "course", "campus", "tutor", "academy", "lectures"] },
  coding: { A: ["python", "javascript", "rust", "sql", "docker", "git"], B: ["kubernetes", "typescript", "postgres", "graphql", "bash"], fmt: ["%t documentation", "How do I use %t? - developer Q&A", "%t API reference", "pull request review: %t refactor", "%t tutorial for developers"], names: ["devdocs", "codehub", "stackhelp", "snippets", "apiref", "gitplace"] },
  research: { A: ["protein folding", "climate models", "neural networks", "gene expression", "quantum optics"], B: ["graph theory", "soil chemistry", "bayesian inference", "cosmology"], fmt: ["Research paper: %t", "%t - journal article abstract", "A review of %t | preprint", "%t: methods and results"], names: ["papers", "journal", "preprints", "scholar", "lab"] },
  office: { A: ["inbox", "calendar", "shared document", "spreadsheet", "meeting notes"], B: ["project tracker", "expense report", "team wiki"], fmt: ["%t - workspace", "%t | team workspace", "Edit %t"], names: ["mailbox", "workdesk", "teamspace", "docsuite", "planner"] },
  news: { A: ["election results", "city council vote", "economy report", "weather alert", "supreme court ruling"], B: ["trade talks", "transit strike", "housing market"], fmt: ["Breaking: %t", "%t - latest news and analysis", "%t: what we know"], names: ["dailynews", "headlines", "newswire", "gazette", "tribune"] },
  video: { A: ["full movie", "season finale", "documentary", "stand-up special", "reality show"], B: ["anime episode", "sitcom marathon", "cooking competition"], fmt: ["Watch %t online free", "%t - stream now", "%t | episodes and clips"], names: ["streamflix", "watchbox", "cinemaplus", "tvnow", "movieden"] },
  shortvideo: { A: ["funny fails", "dance trend", "pranks", "satisfying clips", "viral challenge"], B: ["pet bloopers", "life hacks"], fmt: ["Trending: %t compilation", "%t - short videos for you", "You won't believe this %t"], names: ["clipfeed", "shorts", "vidloop", "scrollvid", "snapclips"] },
  social: { A: ["friends feed", "trending topics", "group chat", "photo updates", "who liked your post"], B: ["story replies", "event invites"], fmt: ["%t | Home", "%t - notifications", "See what's happening: %t"], names: ["friendnet", "chatter", "socialhub", "poster", "circles"] },
  memes: { A: ["funniest memes", "cat memes", "relatable jokes", "meme of the day", "dank templates"], B: ["wholesome memes", "dad jokes"], fmt: ["%t this week", "Top 50 %t", "%t - laugh now"], names: ["memedaily", "lolzone", "jokefeed", "giggles", "funnybone"] },
  gaming: { A: ["free online games", "esports highlights", "game walkthrough", "new game releases", "speedrun records"], B: ["retro arcade", "mod showcase"], fmt: ["Play %t", "%t - guides and news", "%t | community"], names: ["gamesrus", "playzone", "arcadia", "gamerhub", "joystick"] },
  sports: { A: ["live scores", "playoff highlights", "fantasy league", "transfer rumors", "game recap"], B: ["draft picks", "marathon results"], fmt: ["%t and standings", "%t - sports", "Tonight's %t"], names: ["sportsnow", "scorecenter", "fanzone", "gameday", "league"] },
  shopping: { A: ["deals of the day", "sneakers sale", "new arrivals", "gadget bargains", "wishlist"], B: ["home decor", "flash sale"], fmt: ["%t - shop now", "%t | free shipping", "Save big: %t"], names: ["shopmart", "dealhub", "buyit", "bargains", "cartly"] },
  gossip: { A: ["celebrity gossip", "red carpet looks", "star breakups", "royal family", "reality star drama"], B: ["influencer feuds"], fmt: ["%t latest", "Exclusive: %t", "%t - photos and rumors"], names: ["starbuzz", "celebfeed", "tabloidly", "glitterpost", "rumormill"] },
  fanfic: { A: ["slow burn", "coffee shop au", "hurt comfort", "enemies to lovers", "time travel fix-it"], B: ["found family", "crossover oneshot"], fmt: ["%t - fan fiction archive", "Chapter 12: %t | Fanfic reader", "%t stories, complete"], names: ["ficarchive", "storynest", "fanreads", "inkwell", "tales"] },
  webcomic: { A: ["daily strip", "slice of life", "fantasy adventure", "office humor", "superhero parody"], B: ["gag-a-day", "sci-fi saga"], fmt: ["%t webcomic - new page", "Read %t online", "%t | latest chapter"], names: ["comicstrip", "panelhub", "inkdrop", "comicverse", "toonreads"] },
  music: { A: ["lofi beats", "new album", "concert tickets", "guitar chords", "top charts"], B: ["jazz standards", "vinyl reissue"], fmt: ["%t - listen now", "%t | playlist", "%t and lyrics"], names: ["tunes", "audiohub", "beatbox", "songlist", "melody"] },
  health: { A: ["medication dosage", "patient care plan", "clinical guidelines", "wound care", "vital signs"], B: ["infection control", "pharmacology review"], fmt: ["%t - clinical reference", "%t | nursing resource", "Evidence summary: %t"], names: ["clinref", "caredesk", "medguide", "nursehub", "ward"] },
  cooking: { A: ["easy dinner", "sourdough bread", "meal prep", "vegan dessert", "weeknight pasta"], B: ["air fryer chicken", "pressure cooker stew"], fmt: ["%t recipe", "Best %t ideas", "%t - step by step"], names: ["kitchen", "recipebox", "tastebook", "mealmap", "pantry"] },
  travel: { A: ["cheap flights", "beach resorts", "city guide", "road trip planner", "hotel deals"], B: ["hiking trails", "train passes"], fmt: ["%t - book now", "Top 10 %t", "%t | travel guide"], names: ["tripfinder", "wanderly", "staycation", "voyage", "flyaway"] },
  finance: { A: ["stock market", "quarterly earnings", "interest rates", "portfolio tracker", "bond yields"], B: ["currency outlook", "commodities"], fmt: ["%t today", "%t - market analysis", "%t: what analysts say"], names: ["marketwatch", "fintrack", "tickers", "moneydesk", "ledger"] }
};
const PERSONAS = {
  gradStudent: ["study", "research", "coding", "office"],
  developer: ["coding", "office"],
  nurse: ["health", "study", "office", "research"],
  highSchooler: ["study", "research"],
  fanficWriter: ["fanfic", "webcomic", "research", "office"],
  analyst: ["finance", "news", "office", "research"]
};
const CAT_KEYS = Object.keys(CATS);
function makeSite(r, cat, useB) {
  const C = CATS[cat];
  const pool = useB ? C.B : C.A.concat(C.A, C.B);
  const topic = pool[Math.floor(r() * pool.length)];
  const host = C.names[Math.floor(r() * C.names.length)] + Math.floor(r() * 90 + 10) + "-" + cat + ".example";
  const titles = [];
  while (titles.length < 3) { const f = C.fmt[Math.floor(r() * C.fmt.length)]; const t = f.replace("%t", topic); if (!titles.includes(t)) titles.push(t); }
  return { host, cat, titles, url: "https://" + host + "/" + (cat === "news" ? "story/" : "page/") + Math.floor(r() * 900 + 100) };
}
function shuffle(r, a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

async function judgeAll(sites, plan, patterns) {
  const learned = plan ? plan.profile : S.emptyProfile();
  const spec = S.exemplarSpec(DATA, patterns, learned);
  const proto = { distract: [], safe: [] };
  for (const side of ["distract", "safe"]) for (const it of spec[side]) proto[side].push(it.vector || await embed(it.text));
  const out = [];
  for (const s of sites) {
    const title = s.titles[0];
    const vector = await embed(S.candidateText(s.url, title, null));
    const v = S.judge({ data: DATA, url: s.url, title, patterns, level: "balanced", learned, embedReady: true, vector, protoVectors: proto });
    out.push(v.decision === "close");
  }
  return out;
}

const SIZES = [0, 25, 50, 100];
const agg = {}; for (const n of SIZES) agg[n] = { acc: [], fc: [], rec: [] };
const fastStats = { eligibleAt: [], accAfter: [], accBlind: [] };
const perPersona = {};
for (const [pname, workCats] of Object.entries(PERSONAS)) {
  perPersona[pname] = {}; for (const n of SIZES) perPersona[pname][n] = { acc: [], fc: [], rec: [] };
  for (let seed = 1; seed <= SEEDS; seed++) {
    const r = rng(seed * 7919 + pname.length * 131);
    const truth = c => workCats.includes(c) ? "work" : "distract";
    // history: weighted toward the person's own work categories, with plenty of everything else
    const hist = [];
    const weights = CAT_KEYS.map(c => workCats.includes(c) ? 3 : 1.3);
    const wsum = weights.reduce((a, b) => a + b, 0);
    while (hist.length < 100) {
      let x = r() * wsum, i = 0; while (x > weights[i]) { x -= weights[i]; i++; }
      const s = makeSite(r, CAT_KEYS[i], r() < 0.3);
      if (!hist.some(h => h.host === s.host)) hist.push(s);
    }
    const hold = [];
    while (hold.length < 100) { const c = CAT_KEYS[Math.floor(r() * CAT_KEYS.length)]; const s = makeSite(r, c, r() < 0.5); if (!hist.some(h => h.host === s.host) && !hold.some(h => h.host === s.host)) hold.push(s); }
    const cards = hist.map((s, i) => ({ id: "s:" + s.host, kind: "site", host: s.host, titles: s.titles, visits: 100 - i, days: 10, daysAgo: 1, score: 100 - i, drill: [], sensitive: false }));
    const labels = hist.map(s => { let l = truth(s.cat); if (r() < 0.05) l = l === "work" ? "distract" : "work"; return l; });
    for (const n of SIZES) {
      let plan = null;
      const patterns = DATA.defaultSites.slice();
      if (n > 0) {
        const decisions = cards.slice(0, n).map((c, i) => ({ id: c.id, kind: "site", host: c.host, label: labels[i], accepted: false, quick: false, at: Date.now(), url: "" }));
        const byId = {}; cards.forEach(c => { byId[c.id] = c; });
        plan = L.planApply(decisions, byId, { settings: { sites: patterns.slice(), exceptions: [], similar: true, lumiOpinion: [] }, profile: S.emptyProfile(), data: DATA, now: Date.now(), keepTitles: true, watch: new Set(), prior: null });
      }
      const closed = await judgeAll(hold, plan, patterns);
      let tp = 0, fp = 0, W = 0, D = 0, right = 0;
      hold.forEach((s, i) => { const t = truth(s.cat); if (t === "work") { W++; if (closed[i]) fp++; else right++; } else { D++; if (closed[i]) { tp++; right++; } } });
      const m = { acc: right / hold.length, fc: fp / W, rec: tp / D };
      for (const k of Object.keys(m)) { agg[n][k].push(m[k]); perPersona[pname][n][k].push(m[k]); }
    }
    // silent-guess accuracy as the sorter would see it while the person sorts the first 100
    const st = L.newSession(cards, { blind: 25 });
    const priors = [];
    const cats = DATA.categoryExemplars;
    for (const t of cats.distract) priors.push({ vec: await embed(t), label: "distract", w: 1 });
    for (const t of cats.safe) priors.push({ vec: await embed(t), label: "work", w: 1 });
    const vecs = new Map(); let blindOk = 0, blindN = 0, firedAt = null, after = [0, 0];
    for (let i = 0; i < cards.length; i++) {
      const c = L.current(st);
      const v = await embed(S.candidateText("https://" + c.host + "/", c.titles[0], null)); vecs.set(c.id, v);
      if (L.userLabelled(st) >= 12) {
        const lab = st.decisions.filter(d => d.label === "work" || d.label === "distract").map(d => ({ vec: vecs.get(d.id), label: d.label, w: 1 }));
        const p = L.predict(v, lab, priors);
        L.setPrediction(st, c.id, { label: p.label, conf: p.conf });
        if (p.label === labels[i]) blindOk++; blindN++;
        if (firedAt !== null) { after[1]++; if (p.label === labels[i]) after[0]++; }
      }
      L.answer(st, labels[i], { ms: 900, now: Date.now() });
      if (firedAt === null && L.fastEligible(st)) firedAt = i + 1;
    }
    fastStats.eligibleAt.push(firedAt); if (blindN) fastStats.accBlind.push(blindOk / blindN); if (after[1]) fastStats.accAfter.push(after[0] / after[1]);
  }
  console.error("done " + pname);
}
const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN;
const pct = x => (100 * x).toFixed(1) + "%";
const lines = [];
lines.push("# Sorter persona eval (synthetic personas, " + SEEDS + " seeds each, 5% label noise, Balanced MiniLM pipeline)");
lines.push("");
lines.push("| sites sorted | accuracy on unseen sites | work pages wrongly closed | distractions caught |");
lines.push("|---|---|---|---|");
for (const n of SIZES) lines.push("| " + (n === 0 ? "0 (no sorter)" : n) + " | " + pct(mean(agg[n].acc)) + " | " + pct(mean(agg[n].fc)) + " | " + pct(mean(agg[n].rec)) + " |");
lines.push("");
lines.push("Per persona accuracy at 0 / 25 / 50 / 100:");
for (const p of Object.keys(PERSONAS)) lines.push("- " + p + ": " + SIZES.map(n => pct(mean(perPersona[p][n].acc))).join(" / ") + "  (false close " + SIZES.map(n => pct(mean(perPersona[p][n].fc))).join(" / ") + ")");
lines.push("");
lines.push("Silent guess accuracy while sorting (cards 13..100): " + pct(mean(fastStats.accBlind)));
const el = fastStats.eligibleAt.filter(x => x !== null);
lines.push("Fast mode became eligible in " + el.length + " of " + fastStats.eligibleAt.length + " runs" + (el.length ? ", after card " + Math.round(mean(el)) + " on average" : "") + "; guess accuracy after that: " + (fastStats.accAfter.length ? pct(mean(fastStats.accAfter)) : "n/a"));
const text = lines.join("\n");
console.log(text);
fs.writeFileSync("/workspace/lumi-201-eval/persona-eval.md", text + "\n");
process.exit(0);
