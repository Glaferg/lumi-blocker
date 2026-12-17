"use strict";
const test = require("node:test");
const assert = require("node:assert");
const S = require("../extension/similar-logic.js");

const learned = {
  distract: { terms: {
    pony: 7, little: 0.5, steve: 0.9, univ: 0.9, rick: 1, mort: 0.8, morty: 0.2,
    "my little pony": 8, "steve universe": 8, "rick and morty": 8
  } },
  safe: { terms: { university: 13, pepperdine: 40, python: 8, github: 10 } }
};
const history = {
  caught: {
    "ign.com": { titles: ["ign.com/wikis/five-nights-at-freddys-security-breach/Ruin"] },
    "duckduckgo.com": { titles: ["electron at DuckDuckGo"], category: "entertainment, gaming or gadget news" },
    "example.com": { titles: ["photo gallery"] }
  },
  queries: ["electron", "steve univ", "integral of 2x^2"]
};

test("shorthand hits typo and prefix distraction queries against whole phrases", () => {
  assert.strictEqual(S.shorthandHits("steve univ", history, learned), true);
  assert.strictEqual(S.shorthandHits("my little po", history, learned), true);
  assert.strictEqual(S.shorthandHits("five nigh", history, learned), true);
  assert.strictEqual(S.shorthandHits("rick and mort", history, learned), true);
  assert.strictEqual(S.shorthandHitsUrl("https://duckduckgo.com/?q=steve+univ", history, learned), true);
  assert.strictEqual(S.shorthandHitsUrl("https://www.google.com/search?q=five+nigh", history, learned), true);
});

test("shorthand does not close academic queries or typo-match science words", () => {
  for (const q of [
    "electron", "hello", "electron orbitals", "membrane potential",
    "quantum electrodynamics", "integral of 2x^2", "math is fun",
    "rorschach test", "mona lisa location", "leonardo da vinci inventions",
    "game theory nash equilibrium", "atom structure",
    "atomic orbitals diagram", "what is a photon", "how to train a random forest",
    "federalist papers faction madison", "treaty of westphalia sovereignty",
    "mishnah vs gemara difference", "frank starling law of the heart",
    "social capital putnam", "strict scrutiny vs rational basis",
    "miranda rights origin", "meme theory Dawkins", "archive of primary sources",
    "treaty of westphalia significance", "utilitarianism vs deontology",
    "reformation luther 95 theses", "what is a bildungsroman",
    "kuleshov effect film example", "popular mechanics magazine archive"
  ]) {
    assert.strictEqual(S.shorthandHits(q, history, learned), false, q);
  }
});

test("shorthand does not fire on token-bag membership or one-token queries", () => {
  // These words appear in the learned terms separately, but not as a phrase.
  assert.strictEqual(S.shorthandHits("steve pony", history, learned), false);
  assert.strictEqual(S.shorthandHits("rick univ", history, learned), false);
  assert.strictEqual(S.shorthandHits("electron", history, learned), false);
});

test("thoroughUser asks about the search, not the engine host, and treats study queries as schoolwork", () => {
  const user = S.thoroughUser({
    url: "https://duckduckgo.com/?q=electron",
    title: "electron at DuckDuckGo",
    patterns: ["reddit.com", "duckduckgo.com"],
    history: "Previously caught: duckduckgo.com (entertainment, gaming or gadget news)"
  });
  assert.match(user, /NEW search: electron/);
  assert.match(user, /Which category is this search\?/);
  assert.match(user, /scholarly, historical, legal, medical, or religious-studies/);
  assert.ok(!/NEW site: duckduckgo\.com/.test(user));
  const hist = S.historySummary({
    caught: {
      "duckduckgo.com": { count: 49, last: 2, category: "entertainment, gaming or gadget news" },
      "reddit.com": { count: 9, last: 1, category: "forum" }
    },
    topics: {},
    queries: [],
    keywords: []
  });
  assert.ok(!/Previously caught:.*duckduckgo\.com/.test(hist), hist);
  assert.match(hist, /reddit\.com/);
});

test("1.9.1.9 one cut-off word after a caught phrase (tie-breaker only)", () => {
  const h = { caught: { "splatoonwiki.org": { titles: ["Splatoon Wiki - Inkipedia", "stardew valley guide"] } } };
  assert.strictEqual(S.typoPrefixHit("spla", h, {}), true);
  assert.strictEqual(S.typoPrefixHit("splato", h, {}), true);
  assert.strictEqual(S.typoPrefixHitUrl("https://duckduckgo.com/?q=spla", h, {}), true);
  // Too short, under half the word, a whole word, two words, a number: no.
  for (const q of ["spl", "spla wiki", "1234", "electron", "physics", "calc"])
    assert.strictEqual(S.typoPrefixHit(q, h, {}), false, q);
  assert.strictEqual(S.typoPrefixHit("spla", {}, {}), false);
  // A real word can still match ("star" / stardew); only the unsure page-text pass lets it close.
  assert.strictEqual(S.typoPrefixHit("star", h, {}), true);
  assert.strictEqual(S.typoPrefixHit("steve", history, learned), false);
  const bg = require("fs").readFileSync(require("path").join(__dirname, "../extension/background.js"), "utf8");
  assert.match(bg, /pass === 2 && out\.decision !== "close" && out\.category === "other or unsure" &&\s*S\.typoPrefixHitUrl/);
});
