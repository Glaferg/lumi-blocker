"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const S = require("../extension/similar-logic.js");
const W = require("../extension/watch-logic.js");
const DATA = require("../extension/profile.json");

const FOCUS_KWS = [
  "art", "meme", "game", "fanart", "anime", "comic", "animated", "slime", "peach",
  "sex", "porn", "death stranding", "archive of our own", "steven universe",
  "five nights", "neon odyssey", "mario", "splatoon", "manga", "cartoon", "fanfic"
];

const empty = { version: 1,
  distract: { terms: {}, termHits: {}, weight: 0, count: 0, centroid: null },
  safe: { terms: {}, termHits: {}, weight: 0, count: 0, centroid: null },
  signals: [], focusSites: [] };

function parseFixture(file) {
  const rows = [];
  let cat = "";
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#")) {
      const t = line.slice(1).trim();
      if (t && !t.toLowerCase().startsWith("focus set") && !t.toLowerCase().startsWith("optional")
          && !t.toLowerCase().startsWith("unit tests") && !t.toLowerCase().startsWith("queries include"))
        cat = t;
      continue;
    }
    const parts = line.split("|").map(s => s.trim()).filter(Boolean);
    const query = parts[0];
    if (!query) continue;
    const flags = new Set(parts.slice(1).map(s => s.toLowerCase()));
    rows.push({ query, images: flags.has("images"), live: flags.has("live"), category: cat });
  }
  return rows;
}

const rows = parseFixture(path.join(__dirname, "fixtures/focus_queries.txt"));

test("FOCUS fixture has at least 150 on-task queries across the required fields", () => {
  assert.ok(rows.length >= 150, "got " + rows.length);
  const blob = rows.map(r => r.category + " " + r.query).join("\n").toLowerCase();
  for (const needle of [
    "math", "physics", "chemistry", "biology", "anatomy", "programming", "data science",
    "engineering", "statistics", "astronomy", "geology", "environmental", "nutrition",
    "economics", "finance", "psychology", "sociology", "political", "law",
    "history", "philosophy", "religion", "literature", "linguistics", "music",
    "art history", "film", "geography", "apa", "pepperdine"
  ]) {
    assert.ok(blob.includes(needle), "missing category coverage: " + needle);
  }
  const needed = [
    "integral of 2x^2", "math is fun", "electron orbitals", "atomic orbitals diagram",
    "atom structure", "art history renaissance", "meme theory Dawkins", "Steven's power law",
    "death rate statistics", "archive of primary sources", "night sky observation"
  ];
  const have = new Set(rows.map(r => r.query));
  for (const q of needed) assert.ok(have.has(q), "missing " + q);
  assert.ok(rows.filter(r => r.live).length >= 30, "need 30+ live-tagged queries");
  assert.ok(rows.some(r => r.images), "need image searches");
});

test("FOCUS queries are not exact-closed when the search engine is on the site list", () => {
  const sites = ["duckduckgo.com", "google.com", "bing.com"];
  for (const r of rows) {
    const q = encodeURIComponent(r.query);
    const ddg = "https://duckduckgo.com/?q=" + q + (r.images ? "&ia=images" : "");
    assert.ok(!W.urlMatches(ddg, sites), r.query);
  }
});

test("FOCUS queries are not keyword-closed, even if result text mentions blocked words", () => {
  const body = "Related: anime, fanart, memes, games, comics, peach, slime, cartoon.";
  const misses = [];
  for (const r of rows) {
    const url = "https://duckduckgo.com/?q=" + encodeURIComponent(r.query);
    if (S.keywordHits(url, r.query + " at DuckDuckGo", body, ["anime", "game"], FOCUS_KWS))
      misses.push(r.query);
  }
  assert.deepStrictEqual(misses, []);
});

test("judge leaves FOCUS queries (no exact, no keyword close)", () => {
  const closed = [];
  for (const r of rows) {
    const url = "https://duckduckgo.com/?q=" + encodeURIComponent(r.query);
    const v = S.judge({
      data: DATA, url, title: r.query + " at DuckDuckGo",
      patterns: ["duckduckgo.com"], keywords: FOCUS_KWS, level: "thorough",
      embedReady: true, vector: [0, 0, 0], protoVectors: { distract: [], safe: [] },
      learned: empty, text: "A study page about " + r.query
    });
    if (v.decision === "close" && (v.source === "exact" || v.source === "keyword"))
      closed.push(r.query + ":" + v.source);
  }
  assert.deepStrictEqual(closed, []);
});
