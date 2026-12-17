"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const S = require("../extension/similar-logic.js");
const DATA = require("../extension/profile.json");

const URL = "https://unseen.example/recital";
const TITLE = "zither recital";

function learnedWithZither() {
  const learned = S.emptyProfile();
  learned.distract.terms.zither = 8;
  learned.distract.weight = 8;
  return learned;
}

test("only a failed thorough check falls back to balanced", () => {
  assert.equal(S.thoroughFailed({ decision: "leave", source: "timeout", reason: "timeout" }), true);
  assert.equal(S.thoroughFailed({ decision: "leave", source: "error", reason: "ollama deadline exceeded (45.0s)" }), true);
  assert.equal(S.thoroughFailed({ decision: "leave", source: "error", reason: "host not connected" }), true);
  assert.equal(S.thoroughFailed({ decision: "leave", source: "error", reason: "ollama unavailable: no small model" }), true);
  assert.equal(S.thoroughFailed({ decision: "uncertain", source: "model", needText: true }), false);
  assert.equal(S.thoroughFailed({ decision: "leave", source: "model", confidence: 0.93 }), false);
  assert.equal(S.thoroughFailed({ decision: "close", source: "cache" }), false);
  const open = S.asBalancedFallback({ decision: "uncertain", source: "embedding" }, "timeout");
  assert.equal(open.decision, "leave");
  assert.equal(open.stillUnsure, true);
  assert.equal(open.source, "balanced-fallback");
  const shut = S.asBalancedFallback({ decision: "close", source: "embedding", model: "gemma3:4b" });
  assert.equal(shut.decision, "close");
  assert.equal(shut.source, "balanced-fallback");
  assert.equal(shut.model, undefined);
  const bg = fs.readFileSync(path.join(__dirname, "../extension/background.js"), "utf8");
  assert.match(bg, /thoroughFailed/);
  assert.match(bg, /asBalancedFallback/);
  assert.match(bg, /source !== "balanced-fallback"/);
});

test("generic evidence words are stripped before the focus comparison", () => {
  const vocab = S.evidenceVocab(["vim editor", "reddit.com", "fanfiction.net"]);
  assert.strictEqual(S.evidencePhrase("wiki page reader game news chat thread article", vocab), "");
  assert.strictEqual(S.evidencePhrase("vimtricks.wiki", vocab), "vim tricks");
  assert.ok(!S.evidencePhrase("vimtricks.wiki", vocab).split(" ").includes("wiki"));
  assert.strictEqual(S.evidencePhrase("fanfiction.net", vocab), "fanfiction net");
  assert.strictEqual(S.FOCUS_MARGIN, 0.05);
});

test("a confident close is compared in the extension", () => {
  const bg = fs.readFileSync(path.join(__dirname, "../extension/background.js"), "utf8");
  const host = fs.readFileSync(path.join(__dirname, "../host/similar.py"), "utf8");
  assert.match(bg, /focusKeepsOpen/);
  assert.match(bg, /focusMargin/);
  assert.doesNotMatch(host, /import minilm/);
  assert.doesNotMatch(host, /closer_to_focus/);
  assert.equal(fs.existsSync(path.join(__dirname, "../host/minilm.py")), false);
});

test("the extension judge builds exemplar vectors before it scores", () => {
  const bg = fs.readFileSync(path.join(__dirname, "../extension/background.js"), "utf8");
  assert.match(bg, /exemplarSpec\(data, patterns, learned\)/);
  assert.match(bg, /protoVectors/);
  assert.match(bg, /cmdNotDistraction/);
  assert.match(bg, /cmd === "not-distraction"/);
  assert.match(bg, /not-a-distraction/);
  assert.match(bg, /send:\s*false/);
  assert.match(bg, /invalidateHostCache/);
  assert.match(bg, /profileSyncError/);
  assert.match(bg, /if \(r && r\.needText\)/);
  assert.match(bg, /extractText/);
});

test("category descriptions are compared, and a single word is not an exemplar", () => {
  const spec = S.exemplarSpec(DATA, DATA.defaultSites, S.emptyProfile());
  assert.ok(spec.distract.some(item => item.text === "webcomic reader"));
  assert.ok(spec.distract.some(item => item.text === "fan fiction archive"));
  assert.ok(spec.safe.some(item => item.text === "math physics reference"));
  assert.ok(spec.safe.some(item => item.text === "university course site"));
  assert.ok(spec.distract.every(item => item.text.indexOf(" ") !== -1));
  const learned = learnedWithZither();
  learned.exemplars = { distract: [{ text: "zither", weight: 8 }], safe: [] };
  const withTerm = S.exemplarSpec(DATA, ["reddit.com"], learned);
  assert.ok(withTerm.distract.every(item => item.text !== "zither"));
});

test("a generic closed-tab word does not close the next dashboard", () => {
  let profile = S.fold(S.emptyProfile(), {
    polarity: "distract", text: "Dashboard", weight: 1, host: "tumblr.com", data: DATA
  });
  assert.ok(!profile.distract.terms.dashboard);
  const next = S.judge({
    data: DATA, url: "https://25live.example/", title: "Dashboard - 25Live",
    patterns: ["reddit.com"], level: "light", learned: profile
  });
  assert.notStrictEqual(next.decision, "close", JSON.stringify(next));
});

test("one confirmed word does not close, and an unsure score asks for page text", () => {
  const one = learnedWithZither();
  one.distract.termHits = { zither: 2 };
  const alone = S.judge({
    data: DATA, url: URL, title: TITLE, patterns: ["reddit.com"], level: "light", learned: one
  });
  assert.notStrictEqual(alone.decision, "close", JSON.stringify(alone));
  const play = S.emptyProfile();
  play.distract.terms.play = 1.2;
  play.distract.termHits.play = 2;
  play.distract.weight = 1.2;
  const blooket = S.judge({
    data: DATA, url: "https://blooket.com/play", title: "Play homework",
    patterns: ["reddit.com"], level: "light", learned: play
  });
  assert.notStrictEqual(blooket.decision, "close", JSON.stringify(blooket));
  const raised = JSON.parse(JSON.stringify(DATA));
  raised.cutoffs = JSON.parse(JSON.stringify(DATA.cutoffs));
  raised.cutoffs.light = { close: 0.5, leave: 0.05, margin: 0.02 };
  const mid = S.judge({
    data: raised, url: "https://www.webtoons.com/en/1",
    title: "WEBTOON webcomic manga comic reader chapters",
    patterns: DATA.defaultSites, level: "light"
  });
  assert.strictEqual(mid.decision, "uncertain", JSON.stringify(mid));
  assert.strictEqual(mid.needText, true);
});

test("the three cutoff lines are named in one place", () => {
  const file = JSON.parse(fs.readFileSync(path.join(__dirname, "../extension/profile.json"), "utf8"));
  assert.deepStrictEqual(DATA.cutoffs, file.cutoffs);
  for (const level of ["light", "balanced"]) {
    for (const key of ["close", "leave", "margin"]) {
      assert.ok(file.cutoffs[level][key] > 0 && file.cutoffs[level][key] <= 1);
    }
  }
  assert.ok(file.cutoffs.thorough.close > 0 && file.cutoffs.thorough.close <= 1);
  assert.ok(file.cutoffs.thorough.clearNo > 0 && file.cutoffs.thorough.clearNo <= 1);
  assert.strictEqual(DATA.thresholds, undefined);
});

test("a changed cutoff changes the in-browser decision", () => {
  const bg = fs.readFileSync(path.join(__dirname, "../extension/background.js"), "utf8");
  const logic = fs.readFileSync(path.join(__dirname, "../extension/similar-logic.js"), "utf8");
  assert.doesNotMatch(bg, /LUMI_CUTOFFS/);
  assert.doesNotMatch(logic, /LUMI_CUTOFFS/);
  assert.match(bg, /data, url, title, words, patterns, level, learned/);
  const url = "https://www.webtoons.com/en/1";
  const title = "WEBTOON webcomic manga comic reader chapters";
  const closed = S.judge({
    data: DATA, url, title, patterns: DATA.defaultSites, level: "light"
  });
  assert.strictEqual(closed.decision, "close", JSON.stringify(closed));
  const light = JSON.parse(JSON.stringify(DATA));
  light.cutoffs = JSON.parse(JSON.stringify(DATA.cutoffs));
  light.cutoffs.light = { close: 0.99, leave: 0.5, margin: 0.5 };
  const held = S.judge({
    data: light, url, title, patterns: DATA.defaultSites, level: "light"
  });
  assert.notStrictEqual(held.decision, "close", JSON.stringify(held));
  const aligned = {
    data: DATA, url, title, patterns: ["reddit.com"], level: "balanced",
    learned: S.emptyProfile(), embedReady: true,
    vector: [1, 0], protoVectors: { distract: [[1, 1]], safe: [[0, 1]] }
  };
  assert.strictEqual(S.judge(aligned).decision, "close");
  const balanced = JSON.parse(JSON.stringify(DATA));
  balanced.cutoffs = JSON.parse(JSON.stringify(DATA.cutoffs));
  balanced.cutoffs.balanced = { close: 0.99, leave: 0.5, margin: 0.5 };
  assert.notStrictEqual(S.judge(Object.assign({}, aligned, { data: balanced })).decision, "close");
});

test("balanced with an empty exemplar list does not close an imported term", () => {
  const learned = learnedWithZither();
  const text = S.candidateText(URL, TITLE, null);
  const vector = S.hashEmbed(text, DATA);
  const empty = S.judge({
    data: DATA, url: URL, title: TITLE, patterns: ["reddit.com"], level: "balanced", learned,
    embedReady: true, vector, protoVectors: { distract: [], safe: [] }
  });
  assert.notStrictEqual(empty.decision, "close", JSON.stringify(empty));

  const spec = S.exemplarSpec(DATA, ["reddit.com"], learned);
  const protoVectors = {
    distract: spec.distract.map(item => item.vector || S.hashEmbed(item.text, DATA)),
    safe: spec.safe.map(item => item.vector || S.hashEmbed(item.text, DATA))
  };
  const withProto = S.judge({
    data: DATA, url: URL, title: TITLE, patterns: ["reddit.com"], level: "balanced", learned,
    embedReady: true, vector, protoVectors
  });
  assert.ok(withProto.distract > empty.distract, JSON.stringify({ empty, withProto }));

  const aligned = S.judge({
    data: DATA, url: URL, title: TITLE, patterns: ["reddit.com"], level: "balanced",
    learned: S.emptyProfile(), embedReady: true,
    vector: [1, 0, 0], protoVectors: { distract: [[1, 0, 0]], safe: [] }
  });
  assert.strictEqual(aligned.decision, "close", JSON.stringify(aligned));
  assert.ok(aligned.distract >= DATA.cutoffs.balanced.close, JSON.stringify(aligned));
});
