const release = process.release;
try { delete process.release; } catch (e) {
  Object.defineProperty(process, "release", { value: undefined });
}
import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const orig = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : (input && input.url) || "";
  if (url.startsWith("file:") || url.startsWith("/")) {
    const p = url.startsWith("file:") ? fileURLToPath(url) : url.split("?")[0];
    const buf = fs.readFileSync(p);
    return new Response(buf);
  }
  return orig(input, init);
};

const S = require("./../extension/similar-logic.js");
const DATA = require("./../extension/profile.json");
const { env, pipeline } = await import(pathToFileURL(root + "/extension/vendor/transformers.js").href);
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = root + "/extension/models/";
if (env.backends && env.backends.onnx && env.backends.onnx.wasm) {
  env.backends.onnx.wasm.wasmPaths = pathToFileURL(root + "/extension/vendor/").href;
  env.backends.onnx.wasm.numThreads = 1;
}
const extractor = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", { dtype: "q8" });

async function embed(text) {
  const out = await extractor(String(text || "").slice(0, 2000), { pooling: "mean", normalize: true });
  return Array.from(out.data);
}

const learned = {
  version: 1,
  focusSites: ["ncatlab.org"],
  distract: { terms: {}, termHits: {}, weight: 0, count: 0, centroid: null },
  safe: {
    terms: {
      theorem: 4,
      "vector calculus proofs": 4,
      "vim editor": 4,
      "university course site": 4,
    },
    termHits: { theorem: 2 },
    weight: 4,
    count: 1,
    centroid: null,
  },
};
const sites = DATA.defaultSites.slice();
const others = sites.filter(h => h !== "fanfiction.net");
const empty = {
  version: 1,
  focusSites: [],
  distract: { terms: {} },
  safe: { terms: {} },
};

async function side(host, title, patterns, pageWords, profile) {
  const open = await S.focusKeepsOpen(host, title, profile || learned, patterns, pageWords || null, embed);
  return open ? "open" : "close";
}

const mathWords = S.tokenize(
  "The dot product of a vector with itself is the square of its length. Vector calculus proofs start from that identity.",
  DATA
).slice(0, 40);
const fandomWords = S.tokenize(
  "Jedi and sith fight with a lightsaber in this fandom timeline and the clone wars.",
  DATA
).slice(0, 40);
const vimWords = S.tokenize(
  "fandom character episode series fanfiction stories chapters kudos bookmarks comments wiki reader",
  DATA
).slice(0, 40);

const out = {
  margin: S.FOCUS_MARGIN,
  proofwiki: await side("proofwiki.org", "Dot Product of Vector with Itself", sites),
  tapasHome: await side("tapas.io", "Home | Spotlight", sites),
  notes: await side("notes.example", "University course site homework", sites),
  starwars: await side("starwars.fandom.com", "Dot Product of Vector with Itself", sites),
  aidungeon: await side("aidungeon.com", "AI Dungeon Aura Update | Release Notes", sites),
  fanfiction: await side("fanfiction.net", "Chapter 1 The Lost Heir", others),
  royalroad: await side("royalroad.com", "The Beginning After The End", sites),
  blooket: await side("play.blooket.com", "Game", sites),
  vim: await side("vimtricks.wiki", "Vim Tips and Tricks", sites),
  vimGenericTitle: await side("vimtricks.wiki", "wiki page reader game news chat thread article", sites),
  proofwikiPage: await side("proofwiki.org", "Dot Product of Vector with Itself", sites, mathWords),
  starwarsPage: await side("starwars.fandom.com", "Dot Product of Vector with Itself", sites, fandomWords),
  vimPage: await side("vimtricks.wiki", "Vim Tips and Tricks", sites, vimWords),
  redditSlime: await side("reddit.com", "WholesomeSlimeGirls", sites),
  itchSlime: await side("itch.io", "Top games tagged slimegirls", sites),
  emptyProfile: await side("proofwiki.org", "Dot Product of Vector with Itself", sites, null, empty),
  missingEmbedder: await S.focusKeepsOpen(
    "proofwiki.org", "Dot Product of Vector with Itself", learned, sites, null, async () => null
  ) ? "open" : "close",
};
process.stdout.write("RESULT " + JSON.stringify(out) + "\n");
process.release = release;
