"use strict";
/* 2.1.2 regression: background.js calls W.looksLikeSearchResults, but watch-logic.js never exported it (since 1.9.1.6).
 * Load the background scripts in manifest order, the way Firefox does, and check that
 * every member of every logic module that background.js uses actually exists. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const DIR = path.join(__dirname, "..", "extension");
const manifest = JSON.parse(fs.readFileSync(path.join(DIR, "manifest.json"), "utf8"));
const bg = fs.readFileSync(path.join(DIR, "background.js"), "utf8");

function loadLogic() {
  const ctx = { console, URL, URLSearchParams, TextEncoder, TextDecoder, setTimeout, clearTimeout, Promise, Math, Date, JSON, Map, Set, Array, Object, String, Number, RegExp, Symbol, Intl,
    browser: { runtime: { getURL: p => "moz-extension://x/" + p, getManifest: () => manifest, onMessage: { addListener() {} } } } };
  ctx.globalThis = ctx; ctx.self = ctx; ctx.window = ctx;
  vm.createContext(ctx);
  for (const s of manifest.background.scripts) {
    if (s === "background.js") continue;
    vm.runInContext(fs.readFileSync(path.join(DIR, s), "utf8"), ctx, { filename: s });
  }
  return ctx;
}

test("manifest lists background.js last and every other script exists", () => {
  const scripts = manifest.background.scripts;
  assert.strictEqual(scripts[scripts.length - 1], "background.js");
  for (const s of scripts) assert.ok(fs.existsSync(path.join(DIR, s)), s);
});

test("every W.*, S.*, F.* member that background.js uses exists on the loaded module", () => {
  const ctx = loadLogic();
  const alias = {};
  for (const m of bg.matchAll(/^const (\w+) = globalThis\.(\w+);/gm)) alias[m[1]] = m[2];
  assert.ok(alias.W && alias.S && alias.F, "aliases found: " + JSON.stringify(alias));
  const missing = [];
  for (const [a, g] of Object.entries(alias)) {
    const api = ctx[g];
    if (!api) { missing.push(g + " (module not loaded)"); continue; }
    const used = new Set([...bg.matchAll(new RegExp("\\b" + a + "\\.([A-Za-z_$][\\w$]*)", "g"))].map(m => m[1]));
    for (const n of used) if (!(n in api)) missing.push(a + "." + n);
  }
  assert.deepStrictEqual(missing, []);
});

test("isSearchDecisionUrl never throws and labels search pages", () => {
  const ctx = loadLogic();
  const src = bg.match(/function isSearchDecisionUrl\(url\) \{[\s\S]*?\n\}\n/);
  assert.ok(src, "isSearchDecisionUrl found");
  const make = (W, S) => new Function("W", "S", src[0] + "; return isSearchDecisionUrl;")(W, S);
  const real = make(ctx.WatchLogic, ctx.SimilarLogic);
  assert.strictEqual(real("https://duckduckgo.com/?q=bluey"), true);
  assert.strictEqual(real("https://example.com/search?q=bluey"), true);     // the case that threw: query, not a known engine
  assert.strictEqual(real("https://bluey.tv/watch"), false);
  assert.strictEqual(real("https://example.com/watch?v=1"), false);
  assert.strictEqual(real(""), false);
  // A missing or throwing helper must not escape.
  const noLooks = Object.assign({}, ctx.WatchLogic); delete noLooks.looksLikeSearchResults;
  assert.doesNotThrow(() => make(noLooks, ctx.SimilarLogic)("https://example.com/search?q=x"));
  assert.strictEqual(make(noLooks, ctx.SimilarLogic)("https://example.com/search?q=x"), true);   // falls back to SimilarLogic
  const boom = Object.assign({}, ctx.WatchLogic, { looksLikeSearchResults() { throw new TypeError("boom"); } });
  assert.strictEqual(make(boom, ctx.SimilarLogic)("https://example.com/search?q=x"), false);
  assert.strictEqual(make({}, {})("https://example.com/search?q=x"), false);
});

test("watch-logic and similar-logic agree on what a search results page is", () => {
  const ctx = loadLogic();
  for (const u of ["https://example.com/search?q=a", "https://example.com/results?query=a", "https://example.com/s?s=a", "https://search.example.org/?q=a", "https://example.com/watch?v=1", "https://bluey.tv/watch", "not a url"])
    assert.strictEqual(ctx.WatchLogic.looksLikeSearchResults(u), ctx.SimilarLogic.looksLikeSearchResults(u), u);
});
