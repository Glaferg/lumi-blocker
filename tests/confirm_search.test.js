"use strict";
const test = require("node:test");
const assert = require("node:assert");
const S = require("../extension/similar-logic.js");

const close = (category, source = "model") => ({ decision: "close", source, category, confidence: 0.9 });
const ddg = q => "https://duckduckgo.com/?q=" + encodeURIComponent(q);

test("confirm: only fan-category model closes on search pages are double-checked", () => {
  assert.ok(S.needsConfirm(ddg("frank starling law of the heart"), close("fanfiction or web fiction")));
  assert.ok(S.needsConfirm(ddg("x"), close("Memes or humor")));
  assert.ok(S.needsConfirm(ddg("sex chromosomes inheritance"), close("sexually explicit or adult content")));
  assert.ok(!S.needsConfirm(ddg("infinity train book 3"), close("entertainment, gaming or gadget news")));
  assert.ok(!S.needsConfirm(ddg("spla"), close("fanfiction or web fiction", "keyword")));
  assert.ok(!S.needsConfirm(ddg("five nigh"), close("fanfiction or web fiction", "shorthand")));
  assert.ok(!S.needsConfirm("https://archiveofourown.org/works/1", close("fanfiction or web fiction")));
  assert.ok(!S.needsConfirm(ddg("q"), { decision: "leave", source: "model", category: "fanfiction or web fiction" }));
  const uncertain = { decision: "uncertain", source: "model", category: "other or unsure" };
  assert.ok(S.needsConfirm(ddg("steve univ"), uncertain));
  assert.ok(S.needsConfirm(ddg("art"), uncertain));
  assert.ok(S.needsConfirm(ddg("my little po"), uncertain));
  assert.ok(S.needsConfirm(ddg("fanart"), uncertain));
  // 1.9.1.8: greetings and generic lookups of two words stay unconfirmed (hello world stays open).
  for (const q of ["hello world", "hi there", "weather today", "translate hello"])
    assert.ok(!S.needsConfirm(ddg(q), uncertain), q);
  assert.ok(S.needsConfirm(ddg("memes"), uncertain));
  assert.ok(S.needsConfirm(ddg("porn"), uncertain));
  for (const q of ["hello", "hi", "weather", "translate", "calculator", "news", "dictionary"]) {
    assert.ok(!S.needsConfirm(ddg(q), uncertain), q);
  }
});

test("confirm: study turns the close into leave, anything else keeps it", () => {
  const o = close("fanfiction or web fiction");
  assert.strictEqual(S.applyConfirm(o, '{"kind":"study"}').decision, "leave");
  assert.strictEqual(S.applyConfirm(o, '{"kind":"fun"}').decision, "close");
  assert.strictEqual(S.applyConfirm(o, "garbage").decision, "close");
  assert.strictEqual(S.applyConfirm(o, "").confirm, "unparsed");
  assert.strictEqual(o.decision, "close", "input not mutated");
});

test("confirm: user prompt carries only the query", () => {
  assert.strictEqual(S.confirmUser(ddg("unreliable narrator in the great gatsby")),
    'Search: "unreliable narrator in the great gatsby"');
});

test("confirm: prompt keeps class novels as study and show seasons called books as fun", () => {
  assert.match(S.CONFIRM_SYSTEM, /Great Gatsby/);
  assert.match(S.CONFIRM_SYSTEM, /Infinity Train book 3/);
  assert.match(S.CONFIRM_SYSTEM, /season, episode, or installment/);

  assert.match(S.CONFIRM_SYSTEM, /animated series/);
  assert.match(S.CONFIRM_SYSTEM, /only the word art/);
  assert.match(S.CONFIRM_SYSTEM, /the art of war/);
  assert.match(S.CONFIRM_SYSTEM, /generic practical lookup/);
  assert.match(S.CONFIRM_SYSTEM, /sex chromosomes/);
  assert.match(S.CONFIRM_SYSTEM, /adult tube or cam sites/);
  assert.ok(!/Steven Universe/.test(S.CONFIRM_SYSTEM));
});

test("confirm: fun on an uncertain search becomes a close", () => {
  const out = { decision: "uncertain", source: "model", category: "other or unsure" };
  const r = S.applyConfirm(out, '{"kind":"fun"}');
  assert.strictEqual(r.decision, "close");
  assert.strictEqual(r.confirm, "fun");
});

test("confirm: study on a fan-category close stays a leave", () => {
  const out = { decision: "close", source: "model", category: "fan art or image board" };
  const r = S.applyConfirm(out, '{"kind":"study"}');
  assert.strictEqual(r.decision, "leave");
  assert.strictEqual(r.confirm, "study");
});

test("confirm: fun on a fan-category close keeps the close", () => {
  const out = { decision: "close", source: "model", category: "fan art or image board" };
  const r = S.applyConfirm(out, '{"kind":"fun"}');
  assert.strictEqual(r.decision, "close");
  assert.strictEqual(r.confirm, "fun");
});

test("confirm 1.9.1.9: worked examples, except for named-concept searches", () => {
  const m = S.confirmMessages(ddg("touhou patchouli"));
  assert.strictEqual(m[0].role, "system");
  assert.strictEqual(m[0].content, S.CONFIRM_SYSTEM);
  assert.strictEqual(m.length, 2 + 2 * S.CONFIRM_EXAMPLES.length);
  assert.deepStrictEqual(m[m.length - 1], { role: "user", content: 'Search: "touhou patchouli"' });
  for (let i = 1; i < m.length - 1; i += 2) {
    assert.strictEqual(m[i].role, "user");
    assert.strictEqual(m[i + 1].role, "assistant");
    assert.match(m[i + 1].content, /^\{"kind": "(study|fun)"\}$/);
  }
  for (const q of ["frank starling law of the heart", "meme theory Dawkins", "Steven's power law", "murphy's law origin",
                   "coriolis effect", "bayes theorem example"]) {
    assert.ok(S.confirmNamedConcept(ddg(q)), q);
    assert.strictEqual(S.confirmMessages(ddg(q)).length, 2, q);
  }
  for (const q of ["gravity falls fan theory", "infinity train book 3", "undertale sans", "unreliable narrator in the great gatsby"])
    assert.ok(!S.confirmNamedConcept(ddg(q)), q);
  // Examples are held out: none appears in the eval or test query sets.
  for (const e of S.CONFIRM_EXAMPLES) assert.ok(!/touhou|infinity train|starling|gatsby|undertale/.test(e[0]));
});

test("confirm 1.9.1.9: an unsure pass 1 that reads as study keeps the page-text look", () => {
  const u1 = { decision: "uncertain", source: "model", category: "other or unsure", confidence: 0.8, pass: 1, needText: true };
  const a = S.applyConfirm(u1, '{"kind":"study"}');
  assert.strictEqual(a.decision, "uncertain");
  assert.strictEqual(a.needText, true);
  assert.strictEqual(a.confirm, "study");
  const u2 = Object.assign({}, u1, { pass: 2, needText: false });
  assert.strictEqual(S.applyConfirm(u2, '{"kind":"study"}').decision, "leave");
  assert.strictEqual(S.applyConfirm(u1, '{"kind":"fun"}').decision, "close");
});

test("1.9.1.9: pass 2 tells the model about a search-engine correction", () => {
  const url = ddg("steve univ");
  const text = "Including results for steven universe. Search only for steve univ. Steven Universe Wiki ...";
  const corr = S.correctedQuery(text);
  assert.strictEqual(corr, "steven universe");
  const u = S.thoroughUser({ url, title: "", patterns: [], words: ["steven", "universe"], head: "x", corrected: corr });
  assert.match(u, /NEW search: steve univ\nThe search engine corrected it to: steven universe\n/);
  assert.ok(!/corrected it to/.test(S.thoroughUser({ url, title: "", patterns: [], corrected: "Steve Univ" })));
  assert.ok(!/corrected it to/.test(S.thoroughUser({ url, title: "", patterns: [] })));
});

test("1.9.1.9: correction line from the live DuckDuckGo layout (no full stop before 'Search only for')", () => {
  const live = 'Safe search: moderate Any time Including results for gravity falls Search only for "gravty" falls? ' +
    "More Images Gravity Falls TV Series 2012–2016 Animation / Adventure 8.9 / 10 Twin siblings Dipper and Mabel Pines spend the summer";
  assert.strictEqual(S.correctedQuery(live), "gravity falls");
  assert.strictEqual(S.correctedQuery("Showing results for gravity falls Search instead for gravty falls"), "gravity falls");
  assert.strictEqual(S.correctedQuery("Including results for gravity falls. Do you want results only for gravty falls?"), "gravity falls");
  assert.strictEqual(S.correctedQuery('Including results for "owl house" Search only for owl hosue'), "owl house");
  assert.strictEqual(S.correctedQuery("Including results for " + "word ".repeat(20)), null);
});
