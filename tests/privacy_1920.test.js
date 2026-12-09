"use strict";
/* 1.9.2.0 privacy: accurate data-collection declaration, no bundled installers,
 * nothing stored from private windows. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const EXT = path.join(__dirname, "../extension");

test("manifest declares what Lumi reads and hands to local Gemma and the helper", () => {
  const m = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));
  const dc = m.browser_specific_settings.gecko.data_collection_permissions;
  assert.deepStrictEqual(dc.required.slice().sort(), ["browsingActivity", "searchTerms", "websiteContent"]);
  assert.ok(!dc.required.includes("none"));
  const taxonomy = ["personallyIdentifyingInfo", "healthInfo", "financialAndPaymentInfo", "authenticationInfo",
    "personalCommunications", "locationInfo", "browsingActivity", "websiteContent", "websiteActivity",
    "searchTerms", "bookmarksInfo"];
  for (const k of dc.required) assert.ok(taxonomy.includes(k), k);
  assert.ok(Number(m.browser_specific_settings.gecko.strict_min_version) >= 140, "built-in consent needs 140+");
  assert.strictEqual(m.version, "2.1.0.1");
  assert.strictEqual(m.incognito, undefined, "private windows: Lumi may run, but stores nothing (see background.js isPrivateTab)");
});

test("no installer or binary ships inside the add-on", () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const files = walk(EXT).map(f => path.relative(EXT, f));
  assert.ok(!files.some(f => f.startsWith("installer")), "installer/");
  assert.ok(!files.some(f => /\.(exe|bin|command|ps1|cmd|vbs|zip|dmg|pkg)$/i.test(f)), files.filter(f => /\.(exe|bin|command|ps1|cmd|vbs|zip)$/i.test(f)).join(","));
});

test("private tabs are guarded at every place Lumi judges, logs or saves", () => {
  const src = fs.readFileSync(path.join(EXT, "background.js"), "utf8");
  assert.match(src, /function isPrivateTab\(tab\) \{ return !!\(tab && tab\.incognito\); \}/);
  for (const fn of ["maybeSimilar", "labelIfStill", "vacationCloseDistractions", "tickCheckInOnce", "tickChatScreen",
                    "cmdMarkSignal", "cmdImDistracted", "cmdNotDistractionShortcut", "closeTabsForWatch", "vacationCheckSearches"]) {
    const at = src.indexOf("function " + fn + "(");
    assert.ok(at >= 0, fn);
    const body = src.slice(at, src.indexOf("\n}\n", at));
    assert.match(body, /isPrivateTab\(|\.incognito/, fn);
  }
});

test("transformers.js is the official 3.7.6 file; the background sets the no-network options before use", () => {
  const crypto = require("crypto");
  const buf = fs.readFileSync(path.join(EXT, "vendor/transformers.js"));
  assert.strictEqual(crypto.createHash("sha256").update(buf).digest("hex"),
    "1cdc25c725e046056c9aaa209fd0dd6c3b65b5f29baede0c7359ede5afd9b19d", "npm @huggingface/transformers@3.7.6 dist/transformers.js");
  const src = fs.readFileSync(path.join(EXT, "background.js"), "utf8");
  const at = src.indexOf("const { env, pipeline } = api;");
  assert.ok(at > 0);
  const block = src.slice(at, src.indexOf("pipeline(", at + 40));
  for (const re of [/env\.allowRemoteModels = false/, /env\.allowLocalModels = true/, /env\.useBrowserCache = false/,
                    /env\.localModelPath = browser\.runtime\.getURL\("models\/"\)/, /wasmPaths = browser\.runtime\.getURL\("vendor\/"\)/])
    assert.match(block, re);
  const m = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));
  assert.match(m.content_security_policy, /script-src 'self'/);
});
