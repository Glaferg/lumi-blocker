"use strict";
const test = require("node:test");
const assert = require("node:assert");
const S = require("../extension/similar-logic.js");
const DATA = require("../extension/profile.json");

const KWS = ["five nights", "neon odyssey", "death stranding", "steven universe",
  "archive of our own", "meme", "fanart"];
const empty = { version: 1,
  distract: { terms: {}, termHits: {}, weight: 0, count: 0, centroid: null },
  safe: { terms: {}, termHits: {}, weight: 0, count: 0, centroid: null },
  signals: [], focusSites: [] };

test("typoNear catches add/drop/swap and truncations of a blocked keyword", () => {
  const hits = [
    ["steven univer", "steven universe"],
    ["steven uiverse", "steven universe"],
    ["five nigh", "five nights"],
    ["neon odyss", "neon odyssey"],
    ["death standing", "death stranding"],
    ["archive o our own", "archive of our own"],
    ["archive of our ow", "archive of our own"],
    ["memes", "meme"],
    ["fanar", "fanart"],
    ["fanrt", "fanart"]
  ];
  for (const [q, kw] of hits) assert.strictEqual(S.typoNear(q, kw), true, q);
  assert.strictEqual(S.typoNear("art", "fanart"), false);
  assert.strictEqual(S.typoNear("death", "death stranding"), false);
  assert.strictEqual(S.typoNear("steven", "steven universe"), false);
  assert.strictEqual(S.typoNear("spin angular momentum", "steven universe"), false);
  // One-edit matching starts at 5 letters, so a 4-letter transposition is not enough on its own.
  assert.strictEqual(S.typoNear("meem", "meme"), false);
});

test("correctedQuery reads a DDG including-results-for correction", () => {
  const html = "Including results for death stranding. Search instead for death standing.";
  assert.match(S.correctedQuery(html) || "", /death stranding/i);
});

test("keywordHits greps typo search queries and corrected result text, not on-task queries", () => {
  assert.ok(S.keywordHits("https://duckduckgo.com/?q=fanar", "fanar at DuckDuckGo", null, null, KWS));
  assert.ok(S.keywordHits("https://duckduckgo.com/?q=memes", "memes at DuckDuckGo", null, null, KWS));
  assert.ok(S.keywordHits("https://duckduckgo.com/?q=death+standing", "death standing at DuckDuckGo",
    "Including results for death stranding. Search instead for death standing.", null, KWS));
  assert.ok(!S.keywordHits("https://duckduckgo.com/?q=spin+angular+momentum",
    "spin angular momentum at DuckDuckGo", null, null, KWS));
});

test("Thorough with embeddings still closes a typo query from the keyword list", () => {
  const r = S.judge({
    data: DATA, url: "https://duckduckgo.com/?q=fanar", title: "fanar at DuckDuckGo",
    patterns: [], keywords: KWS, level: "thorough", embedReady: true,
    vector: [0, 0, 0], protoVectors: { distract: [], safe: [] }, learned: empty
  });
  assert.strictEqual(r.decision, "close");
  assert.strictEqual(r.source, "keyword");
  const on = S.judge({
    data: DATA, url: "https://duckduckgo.com/?q=spin+angular+momentum",
    title: "spin angular momentum at DuckDuckGo",
    patterns: [], keywords: KWS, level: "thorough", embedReady: true,
    vector: [0, 0, 0], protoVectors: { distract: [], safe: [] }, learned: empty
  });
  assert.notStrictEqual(on.source, "keyword");
  assert.notStrictEqual(on.decision, "close");
});

test("judgeLocal and Thorough classify pass CT keywords into the typo check", () => {
  const fs = require("fs");
  const path = require("path");
  const bg = fs.readFileSync(path.join(__dirname, "../extension/background.js"), "utf8");
  const host = fs.readFileSync(path.join(__dirname, "../host/similar.py"), "utf8");
  assert.match(bg, /keywords:\s*gemmaHist\.keywords/);
  assert.match(bg, /keywordHits\([\s\S]*gemmaHist\.keywords/);
  assert.match(bg, /CT keywords \(and typo\/truncation of them\) close before Gemma/);

  assert.match(host, /_keyword_close/);
  assert.match(host, /def classify_strict[\s\S]*_keyword_close/);
  assert.match(host, /keywords=self\._seed_keywords\(\)/);
});

const COLLISION_KWS = KWS.concat(["art", "game", "slime", "peach", "sex", "comic", "animated"]);

test("short keywords do not close a longer on-task query", () => {
  const leave = [
    "art history renaissance",
    "meme theory Dawkins",
    "Steven's power law",
    "death rate statistics",
    "archive of primary sources",
    "night sky observation",
    "game theory nash equilibrium",
    "slime mold life cycle",
    "sex chromosomes inheritance",
    "peach nutritional value per 100g",
    "integral of 2x^2",
    "electron orbitals",
    "cartesian coordinates",
    "particle decay",
    "partial derivative",
    "python numpy array"
  ];
  for (const q of leave) {
    const url = "https://duckduckgo.com/?q=" + encodeURIComponent(q);
    assert.ok(!S.keywordHits(url, q + " at DuckDuckGo", null, null, COLLISION_KWS), q);
    const body = "Top results include anime, fanart, games, memes and comics about " + q;
    assert.ok(!S.keywordHits(url, q + " at DuckDuckGo", body, ["anime", "fanart", "game"], COLLISION_KWS),
      "body must not close: " + q);
  }
});

test("one-edit matching ignores short keywords inside other words", () => {
  assert.ok(!S.typoNear("particle", "art"));
  assert.ok(!S.typoNear("cartesian", "art"));
  assert.ok(!S.typoNear("smart", "art"));
  assert.ok(!S.typoNear("parts", "art"));
  assert.ok(!S.typoNear("game theory", "game"));
  assert.ok(!S.typoNear("death rate statistics", "death stranding"));
  assert.ok(!S.typoNear("archive of primary sources", "archive of our own"));
});
