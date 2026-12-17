/**
 * Labeled eval for the word check and the bundled MiniLM.
 * Does not treat the hostnames as a blocklist: each row is a title plus address,
 * scored the same way a watch would score an unseen site.
 *
 *   node tools/eval_similar.mjs
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import { performance } from "node:perf_hooks";
import path from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const S = require(path.join(ROOT, "extension/similar-logic.js"));
const DATA = require(path.join(ROOT, "extension/profile.json"));

const CATCH = {
  "https://www.fimfiction.net/story/1": "Chapter 14 Worm fanfiction stories kudos bookmarks",
  "https://archiveofourown.org/works/1": "AO3 fanfiction stories chapters fandom kudos bookmarks",
  "https://forums.spacebattles.com/threads/1": "SpaceBattles creative writing chapters fanfiction stories",
  "https://www.scribblehub.com/series/1": "Scribble Hub web fiction chapters stories fandom",
  "https://9gag.com/gag/1": "9GAG funny memes image macros jokes humor gifs",
  "https://character.ai/chat/1": "Character AI chatbot roleplay companion fictional characters",
  "https://janitorai.com/characters/1": "Janitor AI character chat roleplay companion",
  "https://www.webtoons.com/en/1": "WEBTOON webcomic manga comic reader chapters",
  "https://mangadex.org/title/1": "MangaDex manga comics reader chapters"
};
const LEAVE = {
  "https://www.pepperdine.edu/": "Pepperdine University courses",
  "https://arxiv.org/abs/1": "arXiv physics paper",
  "https://www.physicsclassroom.com/class/circuits": "The Physics Classroom circuits electricity voltage homework",
  "https://www.chase.com/": "Chase banking account checking",
  "https://www.apple.com/iphone": "Apple store iPhone Mac",
  "https://www.nytimes.com/": "The New York Times newspaper journalism",
  "https://ncatlab.org/nlab/show/HomePage": "nLab category theory mathematics",
  "https://www.falstad.com/circuit/": "Falstad circuit simulator applet physics"
};

function dataFor(level) {
  const file = process.env.LUMI_CUTOFFS;
  if (!file) return DATA;
  const over = JSON.parse(fs.readFileSync(file, "utf8"));
  const block = over && over[level];
  if (!block || typeof block !== "object") return DATA;
  const data = JSON.parse(JSON.stringify(DATA));
  data.cutoffs[level] = Object.assign({}, data.cutoffs[level], block);
  return data;
}

function pr(rows, expectClose) {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (const row of rows) {
    const closed = row.decision === "close";
    if (expectClose(row)) {
      if (closed) tp++; else fn++;
    } else if (closed) fp++; else tn++;
  }
  const precision = tp + fp ? tp / (tp + fp) : 1;
  const recall = tp + fn ? tp / (tp + fn) : 1;
  return { tp, fp, fn, tn, precision, recall };
}

function tfidfRows() {
  const rows = [];
  for (const [url, title] of Object.entries(CATCH)) {
    rows.push(Object.assign({ url, title, label: "catch" }, S.judge({
      data: dataFor("light"), url, title, patterns: DATA.defaultSites, level: "light"
    })));
  }
  for (const [url, title] of Object.entries(LEAVE)) {
    rows.push(Object.assign({ url, title, label: "leave" }, S.judge({
      data: dataFor("light"), url, title, patterns: DATA.defaultSites, level: "light"
    })));
  }
  return rows;
}

async function embedder() {
  const local = path.join(ROOT, "extension/models");
  const mod = pathToFileURL("/tmp/tfjs-src/node_modules/@huggingface/transformers/dist/transformers.node.mjs").href;
  const { env, pipeline } = await import(mod);
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = local.endsWith("/") ? local : local + "/";
  const t0 = performance.now();
  const extractor = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", { dtype: "q8" });
  const loadMs = performance.now() - t0;
  async function embed(text) {
    const t = performance.now();
    const out = await extractor(String(text).slice(0, 2000), { pooling: "mean", normalize: true });
    return { vector: Array.from(out.data), ms: performance.now() - t };
  }
  return { embed, loadMs, rss: process.memoryUsage().rss };
}

async function embeddingRows(embed) {
  // Same texts judgeLocal embeds: exemplarSpec, then SimilarLogic.judge.
  const spec = S.exemplarSpec(DATA, DATA.defaultSites, S.emptyProfile());
  const protoVectors = { distract: [], safe: [] };
  for (const item of spec.distract) protoVectors.distract.push((await embed(item.text)).vector);
  for (const item of spec.safe) protoVectors.safe.push((await embed(item.text)).vector);
  const rows = [];
  for (const [set, label] of [[CATCH, "catch"], [LEAVE, "leave"]]) {
    for (const [url, title] of Object.entries(set)) {
      const text = S.candidateText(url, title, null);
      const got = await embed(text);
      rows.push(Object.assign({ url, title, label, embedMs: got.ms }, S.judge({
        data: dataFor("balanced"), url, title, patterns: DATA.defaultSites, level: "balanced",
        embedReady: true, vector: got.vector, protoVectors
      })));
    }
  }
  return rows;
}

function printSet(name, stats, rows) {
  console.log(JSON.stringify({ backend: name, stats, rows: rows.map(r => ({
    url: r.url, label: r.label, decision: r.decision, distract: r.distract, safe: r.safe, source: r.source
  })) }, null, 2));
}

const word = tfidfRows();
printSet("tfidf", pr(word, r => r.label === "catch"), word);
try {
  const model = await embedder();
  const warm = await model.embed("warmup sentence about nothing in particular");
  const rows = await embeddingRows(model.embed);
  const stats = pr(rows, r => r.label === "catch");
  stats.loadMs = Math.round(model.loadMs);
  stats.warmupMs = Math.round(warm.ms);
  stats.rssMb = Math.round(model.rss / 1048576);
  stats.dim = warm.vector.length;
  printSet("embedding", stats, rows);
} catch (e) {
  console.error(JSON.stringify({ backend: "embedding", error: String(e && e.stack || e) }));
  process.exitCode = 1;
}
