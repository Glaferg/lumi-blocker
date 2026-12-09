"use strict";
const test = require("node:test");
const assert = require("node:assert");
const L = require("../extension/sorter-logic.js");
const S = require("../extension/similar-logic.js");
const DATA = require("../extension/profile.json");

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
const DAY = L.DAY;
function page(url, title, daysAgo, visitCount) {
  return { url, title, lastVisitTime: NOW - daysAgo * DAY, visitCount: visitCount || 1 };
}
function visits(daysList, transition) {
  return daysList.map(d => ({ visitTime: NOW - d * DAY, transition: transition || "link" }));
}

test("site keys: registrable domain, app subdomains stay separate, search engines and local hosts are not sites", () => {
  assert.strictEqual(L.siteKeyOfUrl("https://www.bbc.co.uk/news"), "bbc.co.uk");
  assert.strictEqual(L.siteKeyOfUrl("https://en.wikipedia.org/wiki/X"), "wikipedia.org");
  assert.strictEqual(L.siteKeyOfUrl("https://docs.google.com/document/d/1"), "docs.google.com");
  assert.strictEqual(L.siteKeyOfUrl("https://mail.google.com/mail"), "mail.google.com");
  assert.strictEqual(L.siteKeyOfUrl("https://someone.github.io/a"), "someone.github.io");
  assert.strictEqual(L.siteKeyOfUrl("http://127.0.0.1:8080/"), null);
  assert.strictEqual(L.siteKeyOfUrl("http://localhost/"), null);
  assert.strictEqual(L.siteKeyOfUrl("http://printer.local/"), null);
  assert.strictEqual(L.siteKeyOfUrl("about:preferences"), null);
  assert.strictEqual(L.siteKeyOfUrl("moz-extension://abc/options.html"), null);
  assert.ok(L.isSearchEngineHost("www.google.com") && L.isSearchEngineHost("duckduckgo.com") && !L.isSearchEngineHost("khanacademy.org"));
});

test("ranking: regular use beats a one-day binge, a dead site fades, one-offs are not cards", () => {
  const pages = [
    page("https://steady.test/a", "Steady", 2, 40), page("https://binge.test/a", "Binge", 1, 200),
    page("https://old.test/a", "Old", 80, 40), page("https://once.test/a", "Once", 3, 1)
  ];
  const vis = {
    "https://steady.test/a": visits(Array.from({ length: 20 }, (_, i) => i * 2 + 1)),
    "https://binge.test/a": visits(Array.from({ length: 40 }, () => 1)),
    "https://old.test/a": visits(Array.from({ length: 20 }, (_, i) => 70 + (i % 10))),
    "https://once.test/a": visits([3])
  };
  const r = L.buildCandidates(pages, vis, NOW, {});
  const hosts = r.cards.map(c => c.host);
  assert.strictEqual(hosts[0], "steady.test");
  assert.ok(!hosts.includes("once.test"), "a single visit is never a card");
  assert.ok(!hosts.includes("binge.test"), "a one-day binge has one active day, below the minimum of two");
  assert.ok(hosts.includes("old.test") && hosts.indexOf("old.test") > hosts.indexOf("steady.test"));
});

test("ranking: reloads count little, typed visits count more, subframe and redirect visits count nothing", () => {
  assert.ok(L.visitWeight("typed") > L.visitWeight("link"));
  assert.ok(L.visitWeight("reload") < 0.5);
  assert.strictEqual(L.visitWeight("auto_subframe"), 0);
  assert.strictEqual(L.visitWeight("redirect_temporary"), 0);
  assert.strictEqual(L.visitWeight("something_new"), 1);
  const pages = [page("https://reloader.test/", "R", 1, 50), page("https://typer.test/", "T", 1, 50)];
  const vis = {
    "https://reloader.test/": visits([1, 2, 3, 4, 5, 6, 7, 8], "reload"),
    "https://typer.test/": visits([1, 2, 3], "typed")
  };
  const r = L.buildCandidates(pages, vis, NOW, {});
  assert.deepStrictEqual(r.cards.map(c => c.host), ["typer.test"]);
});

test("ranking: search engines, localhost, extension and work-allowlisted hosts never become cards", () => {
  const mk = (u, t) => [page(u, t, 1, 10), page(u + "x", t, 3, 10)];
  const pages = [].concat(
    mk("https://www.google.com/search?q=cats", "cats - Google Search"),
    mk("http://localhost:3000/", "dev"), mk("https://www.stateu.edu/a", "State U"), mk("https://www.stateu.edu/b", "State U"),
    mk("https://game.test/a", "Game"), [page("https://game.test/b", "Game", 5, 10)]);
  const r = L.buildCandidates(pages, null, NOW, { allowFn: h => !!S.allowReason(DATA, "https://" + h + "/") });
  assert.deepStrictEqual(r.cards.map(c => c.host), ["game.test"]);
  assert.ok(r.autoWork.includes("stateu.edu"));
});

test("ranking: only the window counts, titles are deduped and addresses are not titles", () => {
  const pages = [
    page("https://a.test/1", "Page One", 1, 5), page("https://a.test/2", "Page One", 2, 5),
    page("https://a.test/3", "https://a.test/3", 3, 5), page("https://a.test/4", "Page Two", 4, 5),
    page("https://stale.test/1", "Stale", 200, 50), page("https://stale.test/2", "Stale", 190, 50)
  ];
  const r = L.buildCandidates(pages, null, NOW, {});
  assert.deepStrictEqual(r.cards.map(c => c.host), ["a.test"]);
  assert.deepStrictEqual(r.cards[0].titles, ["Page One", "Page Two"]);
});

test("queries: top distinct searches from search-engine history, newest wins ties", () => {
  const pages = [
    page("https://www.google.com/search?q=linear+algebra+notes", "x", 1, 3),
    page("https://duckduckgo.com/?q=Linear+Algebra+notes", "x", 2, 1),
    page("https://www.bing.com/search?q=funny+cat+videos", "x", 1, 1),
    page("https://example.test/?q=not-an-engine", "x", 1, 1),
    page("https://www.google.com/search?q=ab", "x", 1, 5)
  ];
  const q = L.extractQueries(pages, NOW, {});
  assert.deepStrictEqual(q.map(c => c.text.toLowerCase()), ["linear algebra notes", "funny cat videos"]);
  assert.strictEqual(q[0].kind, "query");
});

function deck(n) {
  return Array.from({ length: n }, (_, i) => ({ id: "s:site" + i + ".test", kind: "site", host: "site" + i + ".test", titles: ["Site " + i], visits: 5, days: 3, score: 10 - i * 0.1, drill: [] }));
}

test("session: answers advance, undo is multi-level and exact", () => {
  const st = L.newSession(deck(6));
  L.answer(st, "work", { ms: 900, now: 1 });
  L.answer(st, "distract", { ms: 900, now: 2 });
  L.answer(st, "none", { ms: 900, now: 3 });
  assert.strictEqual(st.pos, 3);
  assert.strictEqual(L.undo(st).label, "none");
  assert.strictEqual(L.undo(st).label, "distract");
  assert.strictEqual(L.undo(st).label, "work");
  assert.strictEqual(L.undo(st), null);
  assert.strictEqual(st.pos, 0);
  assert.strictEqual(st.decisions.length, 0);
  L.answer(st, "distract", { ms: 900, now: 4 });
  assert.strictEqual(L.current(st).host, "site1.test");
});

test("session: M opens page-level cards and undo removes them again", () => {
  const cards = deck(3);
  cards[1].drill = [{ url: "https://x.test/a", title: "A", path: "/a" }, { url: "https://x.test/b", title: "B", path: "/b" }];
  const st = L.newSession(cards);
  L.answer(st, "work");
  const r = L.answer(st, "mixed");
  assert.strictEqual(r.label, "mixed");
  assert.strictEqual(r.inserted, 2);
  assert.strictEqual(L.current(st).kind, "page");
  assert.strictEqual(st.cards.length, 5);
  L.answer(st, "distract");
  L.answer(st, "work");
  assert.strictEqual(L.current(st).host, "site2.test");
  L.undo(st); L.undo(st); L.undo(st);
  assert.strictEqual(st.cards.length, 3);
  assert.strictEqual(st.pos, 1);
});

test("session: M on a site with fewer than two pages is recorded as no tag", () => {
  const st = L.newSession(deck(2));
  const r = L.answer(st, "mixed");
  assert.strictEqual(r.label, "none");
  assert.strictEqual(r.note, "nopages");
});

test("session: D or F on a mixed-use host goes to its pages, never a host rule", () => {
  const c = { id: "s:youtube.com", kind: "site", host: "youtube.com", titles: ["a", "b"], visits: 30, days: 9, score: 9, drill: [{ url: "https://youtube.com/watch?v=1", title: "Lecture", path: "/watch" }, { url: "https://youtube.com/shorts/2", title: "Funny short", path: "/shorts/2" }] };
  const st = L.newSession([c]);
  const r = L.answer(st, "distract");
  assert.strictEqual(r.label, "mixed");
  assert.strictEqual(r.note, "pages");
  assert.strictEqual(st.decisions[0].label, "mixed");
  assert.ok(L.isMixedHost("youtube.com") && L.isMixedHost("reddit.com") && L.isMixedHost("github.com"));
  assert.ok(!L.isMixedHost("x.com") && !L.isMixedHost("tiktok.com") && !L.isMixedHost("docs.google.com"));
});

test("input guard: keys inside 250 ms of a card appearing are ignored", () => {
  const st = L.newSession(deck(2));
  L.markShown(st, 1000);
  assert.strictEqual(L.guardOpen(st, 1100), false);
  assert.strictEqual(L.guardOpen(st, 1250), true);
});

test("speed check: a streak of very quick answers halves those labels' weight", () => {
  const st = L.newSession(deck(14));
  for (let i = 0; i < 10; i++) L.answer(st, i % 2 ? "work" : "distract", { ms: 200, now: i });
  assert.strictEqual(st.speedWarn, true);
  assert.ok(st.decisions.slice(-10).every(d => d.quick));
  const slow = L.newSession(deck(14));
  for (let i = 0; i < 10; i++) L.answer(slow, "work", { ms: 1500, now: i });
  assert.strictEqual(slow.speedWarn, false);
});

function vecs() {
  // two tiny clusters in 3-d
  return {
    w: [[1, 0, 0], [0.95, 0.1, 0], [0.9, 0.05, 0.05]].map(v => ({ vec: v, label: "work", w: 1 })),
    d: [[0, 1, 0], [0.05, 0.95, 0], [0, 0.9, 0.1]].map(v => ({ vec: v, label: "distract", w: 1 }))
  };
}
test("predict: nearest sorted sites vote, prior phrases only nudge", () => {
  const v = vecs();
  const labeled = v.w.concat(v.d);
  assert.strictEqual(L.predict([0.97, 0.05, 0], labeled, []).label, "work");
  assert.strictEqual(L.predict([0.02, 0.98, 0], labeled, []).label, "distract");
  const p = L.predict([0.97, 0.05, 0], labeled, [{ vec: [0.97, 0.05, 0], label: "distract", w: 1 }]);
  assert.strictEqual(p.label, "work", "one prior phrase cannot outvote three sorted sites");
  assert.ok(p.conf >= 0.5 && p.conf <= 1);
  assert.strictEqual(L.predict([1, 0, 0], [], []).conf, 0.5);
});

test("fast mode: never offered before 25 user labels or without 90% measured accuracy; spot cards stay blind", () => {
  const st = L.newSession(deck(80));
  for (let i = 0; i < 24; i++) { L.setPrediction(st, st.cards[i].id, { label: "work", conf: 0.9 }); L.answer(st, "work", { ms: 800 }); }
  assert.strictEqual(L.fastEligible(st), false, "24 labels is not enough");
  for (let i = 24; i < 50; i++) { L.setPrediction(st, st.cards[i].id, { label: "work", conf: 0.9 }); L.answer(st, "work", { ms: 800 }); }
  assert.strictEqual(L.fastEligible(st), true);
  assert.strictEqual(L.setFast(st, true), true);
  // the card at every 8th position stays blind
  L.setPrediction(st, st.cards[st.pos].id, { label: "work", conf: 0.95 });
  const blind = (st.pos + 1) % L.SPOT_EVERY === 0;
  assert.strictEqual(!!L.showGuess(st, L.current(st)), !blind);
  // low-confidence guesses are never highlighted
  const st2 = L.newSession(deck(5)); st2.fast = true;
  L.setPrediction(st2, st2.cards[0].id, { label: "work", conf: 0.6 });
  assert.strictEqual(L.showGuess(st2, st2.cards[0]), null);
  const bad = L.newSession(deck(60));
  for (let i = 0; i < 40; i++) { L.setPrediction(bad, bad.cards[i].id, { label: "distract", conf: 0.9 }); L.answer(bad, "work", { ms: 800 }); }
  assert.strictEqual(L.fastEligible(bad), false, "a 0% hit rate never unlocks Fast mode");
  assert.strictEqual(L.setFast(bad, true), false);
});

test("fast mode: accepted guesses count half, and a failing spot check turns Fast mode off", () => {
  const st = L.newSession(deck(120));
  for (let i = 0; i < 45; i++) { L.setPrediction(st, st.cards[i].id, { label: "work", conf: 0.9 }); L.answer(st, "work", { ms: 800 }); }
  assert.ok(L.setFast(st, true));
  let guard = 0;
  while (!st.fastOffNote && guard++ < 60 && !L.done(st)) {
    const c = L.current(st);
    const blind = (st.pos + 1) % L.SPOT_EVERY === 0;
    L.setPrediction(st, c.id, { label: "work", conf: 0.95 });
    // the person disagrees on every blind spot card
    L.answer(st, blind ? "distract" : "work", { ms: 800, accepted: !blind });
  }
  assert.strictEqual(st.fast, false, "Fast mode switched itself off");
  const accepted = st.decisions.filter(d => d.accepted);
  assert.ok(accepted.length > 0);
  assert.ok(accepted.every(d => !d.blind));
});

test("apply: work sites become focus examples with titles, nothing is a host rule, watch list only gets ticked hosts", () => {
  const cards = [
    { id: "s:khanacademy.org", kind: "site", host: "khanacademy.org", titles: ["Khan Academy | Calculus lessons"], visits: 40, days: 10 },
    { id: "s:tiktok.com", kind: "site", host: "tiktok.com", titles: ["TikTok - Make Your Day"], visits: 90, days: 20 },
    { id: "s:somegame.test", kind: "site", host: "somegame.test", titles: ["Some Game - play now"], visits: 20, days: 6 },
    { id: "s:boring.test", kind: "site", host: "boring.test", titles: ["Boring"], visits: 5, days: 3 }
  ];
  const byId = Object.fromEntries(cards.map(c => [c.id, c]));
  const decisions = [
    { id: "s:khanacademy.org", kind: "site", host: "khanacademy.org", label: "work" },
    { id: "s:tiktok.com", kind: "site", host: "tiktok.com", label: "distract" },
    { id: "s:somegame.test", kind: "site", host: "somegame.test", label: "distract" },
    { id: "s:boring.test", kind: "site", host: "boring.test", label: "none" }
  ];
  const sum = L.summarize(decisions, byId, { settings: { sites: ["tiktok.com"] }, obviousFn: h => h === "somegame.test" });
  assert.deepStrictEqual(sum.offers.map(o => o.pattern), ["somegame.test"], "tiktok is already on the list");
  assert.strictEqual(sum.offers[0].preselected, true);
  const none = L.planApply(decisions, byId, { settings: { sites: ["tiktok.com"], exceptions: [], similar: true }, profile: S.emptyProfile(), data: DATA, now: NOW, watch: new Set() });
  assert.deepStrictEqual(none.settings.sites, ["tiktok.com"], "D alone only teaches the model");
  assert.ok(none.profile.focusSites.includes("khanacademy.org"));
  assert.ok(!none.profile.focusSites.includes("tiktok.com"));
  const safeEx = none.profile.exemplars.safe.map(e => e.text);
  const disEx = none.profile.exemplars.distract.map(e => e.text);
  assert.ok(safeEx.some(t => /khanacademy org/.test(t) && /Calculus/.test(t)), safeEx.join("|"));
  assert.ok(disEx.some(t => /somegame test/.test(t)));
  assert.ok(none.profile.exemplars.safe.every(e => e.text.indexOf(" ") > 0 && e.kind === "sorter"));
  assert.ok(none.profile.safe.terms.lesson > 0 && Object.keys(none.profile.distract.terms).length > 0);
  assert.ok(!none.record.seen.includes("boring.test"), "hosts are hashed, never listed");
  const ticked = L.planApply(decisions, byId, { settings: { sites: ["tiktok.com"] }, profile: S.emptyProfile(), data: DATA, now: NOW, watch: new Set(["somegame.test"]) });
  assert.deepStrictEqual(ticked.settings.sites, ["tiktok.com", "somegame.test"]);
  assert.deepStrictEqual(ticked.record.addedSites, ["somegame.test"]);
});

test("apply: a school or sign-in host can never be put on the watch list", () => {
  const out = L.planApply([], {}, { settings: { sites: [] }, profile: S.emptyProfile(), data: DATA, now: NOW, watch: new Set(["stateu.edu"]) });
  assert.deepStrictEqual(out.settings.sites, []);
  assert.deepStrictEqual(out.skippedAllow, ["stateu.edu"]);
});

test("apply: mixed-use pages become page examples; a D path offer needs two pages and no work page on it", () => {
  const cards = [
    { id: "s:youtube.com", kind: "site", host: "youtube.com", titles: ["x"], visits: 50, days: 20 },
    { id: "p:youtube.com:0", kind: "page", host: "youtube.com", url: "https://youtube.com/shorts/1", path: "/shorts/1", title: "Cat does a funny jump" },
    { id: "p:youtube.com:1", kind: "page", host: "youtube.com", url: "https://youtube.com/shorts/2", path: "/shorts/2", title: "Dog fails at stairs" },
    { id: "p:youtube.com:2", kind: "page", host: "youtube.com", url: "https://youtube.com/watch?v=9", title: "Linear algebra lecture 4" }
  ];
  const byId = Object.fromEntries(cards.map(c => [c.id, c]));
  const decisions = [
    { id: "s:youtube.com", kind: "site", host: "youtube.com", label: "mixed" },
    { id: "p:youtube.com:0", kind: "page", host: "youtube.com", url: "https://youtube.com/shorts/1", label: "distract" },
    { id: "p:youtube.com:1", kind: "page", host: "youtube.com", url: "https://youtube.com/shorts/2", label: "distract" },
    { id: "p:youtube.com:2", kind: "page", host: "youtube.com", url: "https://youtube.com/watch?v=9", label: "work" }
  ];
  const sum = L.summarize(decisions, byId, { settings: { sites: [] } });
  assert.deepStrictEqual(sum.offers.map(o => o.pattern), ["youtube.com/shorts"]);
  assert.strictEqual(sum.offers[0].preselected, false);
  const out = L.planApply(decisions, byId, { settings: { sites: [] }, profile: S.emptyProfile(), data: DATA, now: NOW, watch: new Set() });
  assert.deepStrictEqual(out.settings.sites, []);
  assert.ok(!out.profile.focusSites.includes("youtube.com"));
  assert.ok(out.profile.exemplars.distract.some(e => /Cat does a funny jump/.test(e.text)));
  assert.ok(out.profile.exemplars.safe.some(e => /Linear algebra lecture/.test(e.text)));
  // one D page on a path does not make a rule; a work page on the same path blocks it
  const one = L.summarize(decisions.slice(0, 2), byId, { settings: { sites: [] } });
  assert.deepStrictEqual(one.offers, []);
});

test("apply: queries teach both sides; keepTitles=false and sensitive sites keep no titles", () => {
  const cards = [
    { id: "q:sex chromosomes inheritance", kind: "query", text: "sex chromosomes inheritance" },
    { id: "q:funny cat videos", kind: "query", text: "funny cat videos" },
    { id: "s:mybank.test", kind: "site", host: "mybank.test", titles: ["Account summary for J. Smith"], sensitive: true },
    { id: "s:blog.test", kind: "site", host: "blog.test", titles: ["Notes on gardening"] }
  ];
  const byId = Object.fromEntries(cards.map(c => [c.id, c]));
  const decisions = [
    { id: cards[0].id, kind: "query", host: "", label: "work" }, { id: cards[1].id, kind: "query", host: "", label: "distract" },
    { id: cards[2].id, kind: "site", host: "mybank.test", label: "work" }, { id: cards[3].id, kind: "site", host: "blog.test", label: "work" }
  ];
  const kept = L.planApply(decisions, byId, { settings: {}, profile: S.emptyProfile(), data: DATA, now: NOW, keepTitles: true });
  assert.ok(kept.profile.exemplars.safe.some(e => e.text === "sex chromosomes inheritance"));
  assert.ok(kept.profile.exemplars.distract.some(e => e.text === "funny cat videos"));
  assert.deepStrictEqual(kept.record.titles["blog.test"], ["Notes on gardening"]);
  assert.ok(!kept.record.titles["mybank.test"], "sensitive hosts never keep titles");
  assert.ok(!JSON.stringify(kept.profile).includes("J. Smith"));
  const none = L.planApply(decisions, byId, { settings: {}, profile: S.emptyProfile(), data: DATA, now: NOW, keepTitles: false });
  assert.deepStrictEqual(none.record.titles, {});
  assert.ok(!JSON.stringify(none.profile).includes("gardening"));
});

test("apply: raw history never lands in the record (no URLs, no timestamps beyond the label time)", () => {
  const cards = [{ id: "s:a.test", kind: "site", host: "a.test", titles: ["Alpha"], visits: 33, days: 11, drill: [{ url: "https://a.test/secret/path?token=abc", title: "T", path: "/secret/path" }] }];
  const out = L.planApply([{ id: "s:a.test", kind: "site", host: "a.test", label: "work", at: NOW }], { "s:a.test": cards[0] }, { settings: {}, profile: S.emptyProfile(), data: DATA, now: NOW });
  const blob = JSON.stringify(out.record);
  assert.ok(!/secret|token|https?:\/\//.test(blob), blob);
});

test("forget: removes exactly what the sorter added and leaves everything else", () => {
  const base = S.fold(S.emptyProfile(), { polarity: "distract", text: "gacha banner rolls", weight: 1, host: "own.test", now: 1, data: DATA });
  base.focusSites = ["mine.test"];
  const settings = { sites: ["reddit.com", "own.test"], exceptions: [], similar: true };
  const cards = [{ id: "s:khanacademy.org", kind: "site", host: "khanacademy.org", titles: ["Khan Academy calculus"] }, { id: "s:fun.test", kind: "site", host: "fun.test", titles: ["Fun game arcade"] }];
  const byId = Object.fromEntries(cards.map(c => [c.id, c]));
  const decisions = [{ id: cards[0].id, kind: "site", host: "khanacademy.org", label: "work" }, { id: cards[1].id, kind: "site", host: "fun.test", label: "distract" }];
  const a = L.planApply(decisions, byId, { settings, profile: base, data: DATA, now: NOW, watch: new Set(["fun.test"]) });
  assert.ok(a.settings.sites.includes("fun.test"));
  const f = L.planForget(a.record, { settings: a.settings, profile: a.profile });
  assert.deepStrictEqual(f.settings.sites, ["reddit.com", "own.test"]);
  assert.deepStrictEqual(f.profile.focusSites, ["mine.test"]);
  assert.strictEqual((f.profile.exemplars.safe || []).filter(e => e.kind === "sorter").length, 0);
  assert.strictEqual((f.profile.exemplars.distract || []).filter(e => e.kind === "sorter").length, 0);
  assert.deepStrictEqual(Object.keys(f.profile.distract.terms).sort(), Object.keys(base.distract.terms).sort());
  for (const t of Object.keys(base.distract.terms)) assert.ok(Math.abs(f.profile.distract.terms[t] - base.distract.terms[t]) < 1e-3, t);
  assert.deepStrictEqual(f.profile.safe.terms, {});
});

test("apply: sorting more later is additive and never repeats a site", () => {
  const c = { id: "s:a.test", kind: "site", host: "a.test", titles: ["Alpha tool"] };
  const d = [{ id: c.id, kind: "site", host: "a.test", label: "work" }];
  const one = L.planApply(d, { [c.id]: c }, { settings: {}, profile: S.emptyProfile(), data: DATA, now: NOW });
  const two = L.planApply(d, { [c.id]: c }, { settings: {}, profile: one.profile, data: DATA, now: NOW, prior: one.record });
  assert.strictEqual(two.record.decisions.length, 1);
  assert.strictEqual(two.profile.exemplars.safe.length, one.profile.exemplars.safe.length);
});

test("apply: exemplars stay under the 300 cap, keeping the heaviest sorter ones", () => {
  const cards = [], decisions = [];
  for (let i = 0; i < 320; i++) {
    const c = { id: "s:h" + i + ".test", kind: "site", host: "h" + i + ".test", titles: ["Title number " + i] };
    cards.push(c); decisions.push({ id: c.id, kind: "site", host: c.host, label: "distract", accepted: i % 2 === 0 });
  }
  const out = L.planApply(decisions, Object.fromEntries(cards.map(c => [c.id, c])), { settings: {}, profile: S.emptyProfile(), data: DATA, now: NOW });
  assert.ok(out.profile.exemplars.distract.length <= L.MAX_EXEMPLARS);
});

test("time estimates: shortest path about 5 to 6 minutes and growing with the number of sites", () => {
  const e = [50, 100, 200, 400].map(L.estimateMinutes);
  assert.ok(e[0] >= 5 && e[0] <= 7, e.join());
  assert.ok(e[0] < e[1] && e[1] < e[2] && e[2] < e[3]);
});

test("practice cards never use a real host", () => {
  assert.strictEqual(L.PRACTICE.length, 5);
  for (const c of L.PRACTICE) assert.ok(c.practice);
});

test("2.1.0: Sort More Sites! only shows sites that were not sorted before", () => {
  const rec = { decisions: [{ id: "h:youtube.com", kind: "site", host: "youtube.com", label: "distract" }, { id: "p:reddit.com/r/x", kind: "page", host: "reddit.com", label: "work" }], seen: [L.hashOf("news.test")] };
  const cards = [
    { id: "h:youtube.com", kind: "site", host: "youtube.com" },
    { id: "s:youtube.com", kind: "site", host: "youtube.com" },
    { id: "h:news.test", kind: "site", host: "news.test" },
    { id: "p:reddit.com/r/x", kind: "page", host: "reddit.com" },
    { id: "h:new.test", kind: "site", host: "new.test" }
  ];
  assert.deepStrictEqual(L.unsorted(cards, rec).map(c => c.id), ["h:new.test"]);
  assert.strictEqual(L.unsorted(cards, null).length, 5);
});
