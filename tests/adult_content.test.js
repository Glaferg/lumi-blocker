"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const S = require("../extension/similar-logic.js");
const DATA = require("../extension/profile.json");

const CAT = "sexually explicit or adult content";
const empty = { version: 1,
  distract: { terms: {}, termHits: {}, weight: 0, count: 0, centroid: null },
  safe: { terms: {}, termHits: {}, weight: 0, count: 0, centroid: null },
  signals: [], focusSites: [] };
const ddg = q => "https://duckduckgo.com/?q=" + encodeURIComponent(q);

test("adult content is a thorough distraction category and stays under 40 characters", () => {
  assert.ok(S.THOROUGH_DISTRACT.includes(CAT));
  assert.ok(!S.THOROUGH_SAFE.includes(CAT));
  assert.ok(CAT.length <= 40);
  assert.ok(S.CONFIRM_CATEGORIES.includes(CAT));
});

test("a model label of adult content closes even with an empty learned list", () => {
  const v = S.parseModelVerdict(JSON.stringify({ category: CAT, confidence: 0.92 }));
  assert.strictEqual(v.similar, true);
  assert.strictEqual(v.category, CAT);
  const out = S.thoroughFromVerdict("https://www.pornhub.com/", "Pornhub", v, 1);
  assert.strictEqual(out.decision, "close");
  assert.strictEqual(out.category, CAT);
  const search = S.thoroughFromVerdict(ddg("pornhub"), "pornhub at DuckDuckGo", v, 1);
  assert.strictEqual(search.decision, "close");
});

test("health, biology, and education labels stay a leave", () => {
  for (const cat of ["health or government", "science or math learning", "school or course site", "general news"]) {
    const v = S.parseModelVerdict(JSON.stringify({ category: cat, confidence: 0.94 }));
    assert.strictEqual(v.similar, false, cat);
    const out = S.thoroughFromVerdict("https://www.mayoclinic.org/sti", "Sexually transmitted infections - Mayo Clinic", v, 1);
    assert.strictEqual(out.decision, "leave", cat);
  }
});

test("adult content is a hard distraction: vim or docs in the title does not save it", () => {
  assert.strictEqual(S.strongDistraction(CAT), true);
  assert.strictEqual(S.hardDistraction(CAT), true);
  assert.strictEqual(S.hardDistraction("health or government"), false);
  assert.strictEqual(S.strongDistraction("science or math learning"), false);
  assert.strictEqual(S.hasTechnicalReference("https://www.pornhub.com/", "Pornhub docs", ["linux", "github"], CAT), false);
  assert.strictEqual(S.hasTechnicalReference(
    "https://www.plannedparenthood.org/learn/std", "STDs & Safer Sex - Planned Parenthood", null, "health or government"
  ), false);
});

test("a search mislabelled as adult content is double-checked; study leaves, fun keeps the close", () => {
  const close = { decision: "close", source: "model", category: CAT, confidence: 0.9 };
  assert.ok(S.needsConfirm(ddg("sex chromosomes inheritance"), close));
  assert.ok(S.needsConfirm(ddg("pornhub"), close));
  assert.ok(!S.needsConfirm("https://www.pornhub.com/", close), "non-search page is not confirmed");
  assert.strictEqual(S.applyConfirm(close, '{"kind":"study"}').decision, "leave");
  assert.strictEqual(S.applyConfirm(close, '{"kind":"fun"}').decision, "close");
  const uncertain = { decision: "uncertain", source: "model", category: "other or unsure" };
  assert.ok(S.needsConfirm(ddg("porn"), uncertain));
  assert.ok(S.needsConfirm(ddg("nsfw"), uncertain));
  assert.ok(S.needsConfirm(ddg("xxx"), uncertain));
  assert.ok(!S.needsConfirm(ddg("sex"), uncertain), "bare sex is not forced closed");
});

test("the thorough and confirm prompts distinguish adult content from health and biology", () => {
  assert.match(S.THOROUGH_SYSTEM, /sexually explicit or adult content/);
  assert.match(S.THOROUGH_SYSTEM, /even if the site is not on the student's list/);
  assert.match(S.THOROUGH_SYSTEM, /Sex education, reproductive health/);
  assert.match(S.THOROUGH_SYSTEM, /Planned Parenthood/);
  assert.match(S.THOROUGH_SYSTEM, /sex chromosomes/);
  assert.match(S.CONFIRM_SYSTEM, /sex chromosomes/);
  assert.match(S.CONFIRM_SYSTEM, /adult tube or cam sites/);
  assert.match(S.CONFIRM_SYSTEM, /health, education, or science is study/);
  const kinds = Object.fromEntries(S.CONFIRM_EXAMPLES);
  assert.strictEqual(kinds["human sex chromosome aneuploidy"], "study");
  assert.strictEqual(kinds.chaturbate, "fun");
});

test("short keyword sex still does not close biology or clinic searches", () => {
  const kws = ["sex", "porn", "nsfw"];
  const leave = [
    "sex chromosomes inheritance",
    "sex education curriculum high school",
    "STI symptoms Mayo Clinic",
    "Planned Parenthood birth control",
    "sexual reproduction in flowering plants"
  ];
  for (const q of leave) {
    const url = ddg(q);
    assert.ok(!S.keywordHits(url, q + " at DuckDuckGo", null, null, kws), q);
    const v = S.judge({
      data: DATA, url, title: q + " at DuckDuckGo",
      patterns: [], keywords: kws, level: "thorough",
      embedReady: true, vector: [0, 0, 0], protoVectors: { distract: [], safe: [] },
      learned: empty, text: "A study page about " + q
    });
    assert.notStrictEqual(v.source, "keyword", q);
    assert.notStrictEqual(v.decision, "close", q + " " + v.source);
  }
});

test("2.1.0: check-in settings are the typed entry form with Save check-in", () => {
  const html = fs.readFileSync(path.join(__dirname, "../extension/options.html"), "utf8");
  const js = fs.readFileSync(path.join(__dirname, "../extension/options.js"), "utf8");
  assert.match(html, /<input id="checkin-minutes" type="number"/);
  assert.match(html, /<input id="follow-minutes" type="number"/);
  assert.match(html, /<input id="strike-limit" type="number"/);
  assert.match(html, /id="save-checkin"/);
  assert.match(js, /getElementById\("checkin"\)\.addEventListener\("submit"/);
  assert.match(js, /cmd: "set-checkin"/);
});
