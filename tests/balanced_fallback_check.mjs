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
const cache = new Map();
async function embed(text) {
  const key = String(text || "");
  if (cache.has(key)) return cache.get(key);
  const out = await extractor(key.slice(0, 2000), { pooling: "mean", normalize: true });
  const vector = Array.from(out.data);
  cache.set(key, vector);
  return vector;
}

async function balanced(url, title, reason) {
  const learned = S.emptyProfile();
  const patterns = DATA.defaultSites;
  const vector = await embed(S.candidateText(url, title, null));
  const spec = S.exemplarSpec(DATA, patterns, learned);
  const proto = { distract: [], safe: [] };
  for (const side of ["distract", "safe"]) {
    for (const item of spec[side]) proto[side].push(await embed(item.text));
  }
  const judged = S.judge({
    data: DATA, url, title, patterns, level: "balanced", learned,
    embedReady: true, vector, protoVectors: proto
  });
  return S.asBalancedFallback(judged, reason);
}

const deadline = { decision: "leave", source: "timeout", reason: "timeout" };
const down = { decision: "leave", source: "error", reason: "ollama unavailable: connection refused" };
const uncertain = { decision: "uncertain", source: "model", confidence: 0.5, needText: true };
const clearNo = { decision: "leave", source: "model", confidence: 0.93 };
const gag = await balanced(
  "https://9gag.com/gag/1",
  "9GAG funny memes image macros jokes humor gifs",
  deadline.reason
);
const study = await balanced(
  "https://www.physicsclassroom.com/class/circuits",
  "The Physics Classroom circuits electricity voltage homework",
  deadline.reason
);
const offline = await balanced(
  "https://9gag.com/gag/1",
  "9GAG funny memes image macros jokes humor gifs",
  down.reason
);
const unsure = S.asBalancedFallback({ decision: "uncertain", source: "embedding" }, "timeout");
const out = {
  cutoffs: DATA.cutoffs.balanced,
  deadlineDistraction: S.thoroughFailed(deadline) ? gag.decision : "no-fallback",
  deadlineFocus: S.thoroughFailed(deadline) ? study.decision : "no-fallback",
  ollamaDown: S.thoroughFailed(down) ? offline.decision : "no-fallback",
  sources: {
    deadlineDistraction: gag.source,
    deadlineFocus: study.source,
    ollamaDown: offline.source
  },
  uncertainFallsBack: S.thoroughFailed(uncertain),
  clearNoFallsBack: S.thoroughFailed(clearNo),
  uncertainStays: unsure.decision,
  scores: { gag: gag.distract, study: study.distract, studySafe: study.safe }
};
process.stdout.write("RESULT " + JSON.stringify(out) + "\n");
process.release = release;
