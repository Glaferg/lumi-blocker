"use strict";
const test = require("node:test");
const assert = require("node:assert");
const C = require("../extension/calibration-logic.js");
const S = require("../extension/similar-logic.js");
const DATA = require("../extension/profile.json");

const NOW = Date.UTC(2026, 9, 23, 18, 0, 0);
const CREATED = "2026-10-23T18:00:00.000Z";

function file(over) {
  return Object.assign({
    format: "lumi-calibration/1",
    name: "Your profile",
    created: CREATED,
    distractionSites: ["9gag.com"],
    focusSites: ["notes.example"],
    exceptions: ["music.youtube.com"],
    distractionTerms: { zither: 8, quilting: 8 },
    focusTerms: { lecture: 6, homework: 6 }
  }, over || {});
}

function ctx(extra) {
  return Object.assign({
    data: DATA,
    settings: { sites: ["reddit.com"], exceptions: [], similar: true },
    profile: S.emptyProfile(),
    watch: null,
    now: NOW
  }, extra || {});
}

test("strict schema rejects unknown versions, fields, and bad values", () => {
  assert.strictEqual(C.parse(file()).ok, true);
  assert.match(C.parse(file({ format: "lumi-calibration/2" })).error, /version isn't supported/);
  assert.match(C.parse(file({ format: "other" })).error, /isn't a lumi-calibration\/1 file/);
  assert.match(C.parse(file({ notes: "hi" })).error, /doesn't use/);
  assert.match(C.parse(file({ created: "yesterday" })).error, /ISO date/);
  assert.match(C.parse(file({ created: "2026-13-01T00:00:00Z" })).error, /ISO date/);
  assert.match(C.parse(file({ name: "" })).error, /name/);
  assert.match(C.parse(file({ distractionSites: ["not a host"] })).error, /hostname/);
  assert.match(C.parse(file({ distractionTerms: { Hello: 1 } })).error, /lowercase/);
  assert.match(C.parse(file({ focusTerms: { lecture: -1 } })).error, /positive number/);
  assert.match(C.parse(file({ focusTerms: { lecture: "6" } })).error, /positive number/);
  assert.match(C.parse(file({ exceptions: [3] })).error, /only site names/);
  const missing = file();
  delete missing.focusSites;
  assert.match(C.parse(missing).error, /missing focusSites/);
  const hosts = C.parse(file({ distractionSites: ["https://www.9gag.com/gag/1", "9gag.com"] }));
  assert.deepStrictEqual(hosts.file.distractionSites, ["9gag.com"]);
  assert.strictEqual(C.parse(file({ distractionTerms: { stories: 2 } })).file.distractionTerms.story, 2);
});

test("preview does not apply, and apply merges without touching the calm list", () => {
  const allow = DATA.allowSuffixes.slice();
  const settings = { sites: ["reddit.com"], exceptions: [], similar: true };
  const before = JSON.stringify(settings);
  const raw = file({ distractionSites: ["arxiv.org", "9gag.com", "reddit.com"] });
  const view = C.preview(raw, ctx({ settings }));
  assert.strictEqual(view.ok, true);
  assert.deepStrictEqual(view.addSites, ["9gag.com"]);
  assert.deepStrictEqual(view.skippedAllow, ["arxiv.org"]);
  assert.match(view.lines.join("\n"), /calm list itself is not changed/);
  assert.strictEqual(JSON.stringify(settings), before);
  assert.deepStrictEqual(DATA.allowSuffixes, allow);

  const out = C.apply(raw, ctx({ settings }));
  assert.strictEqual(out.ok, true);
  assert.ok(out.settings.sites.includes("reddit.com"));
  assert.ok(out.settings.sites.includes("9gag.com"));
  assert.ok(!out.settings.sites.includes("arxiv.org"));
  assert.deepStrictEqual(out.settings.exceptions, ["music.youtube.com"]);
  assert.ok(out.profile.focusSites.includes("notes.example"));
  assert.ok(out.profile.distract.terms.zither >= 8);
  assert.ok(out.profile.safe.terms.lecture >= 6);
  assert.deepStrictEqual(DATA.allowSuffixes, allow);
  assert.strictEqual(JSON.stringify(out.profile).includes("Chapter 3"), false);
});

test("an active watch grows its site list and keeps its current exceptions", () => {
  const watch = {
    active: true, startedAt: NOW - 60000, endsAt: NOW + 30 * 60000,
    patterns: ["reddit.com"], exceptions: ["keep.example"], similar: true
  };
  const out = C.apply(file(), ctx({ watch }));
  assert.ok(out.watch.patterns.includes("9gag.com"));
  assert.deepStrictEqual(out.watch.exceptions, ["keep.example"]);
  assert.ok(out.settings.exceptions.includes("music.youtube.com"));
  assert.match(out.lines.join("\n"), /next time/);
});

test("focus sites and terms move the score, and the watch list still wins", () => {
  const url = "https://unseen-zither.example/a";
  const title = "zither quilting recital";
  const before = S.judge({ data: DATA, url, title, patterns: ["reddit.com"], level: "light", learned: S.emptyProfile() });
  const out = C.apply(file({ focusSites: [], exceptions: [], distractionSites: [] }), ctx());
  const after = S.judge({ data: DATA, url, title, patterns: ["reddit.com"], level: "light", learned: out.profile });
  assert.ok(after.distract > before.distract, JSON.stringify({ before, after }));

  const focusUrl = "https://notes.example/doc";
  const focusBefore = S.judge({ data: DATA, url: focusUrl, title: "hello", patterns: ["reddit.com"], level: "light", learned: S.emptyProfile() });
  const focused = C.apply(file({ distractionSites: [], distractionTerms: {}, exceptions: [] }), ctx());
  const focusAfter = S.judge({ data: DATA, url: focusUrl, title: "hello", patterns: ["reddit.com"], level: "light", learned: focused.profile });
  assert.ok(focusAfter.safe >= 0.5);
  assert.ok(focusAfter.safe > focusBefore.safe);
  const listed = S.judge({ data: DATA, url: focusUrl, title: "hello", patterns: ["notes.example"], level: "light", learned: focused.profile });
  assert.strictEqual(listed.source, "exact");
});

test("status is optional, draft or final, and the preview names it", () => {
  assert.strictEqual(C.parse(file()).file.status, undefined);
  const draft = C.parse(file({ status: "draft" }));
  assert.strictEqual(draft.ok, true);
  assert.strictEqual(draft.file.status, "draft");
  assert.match(C.preview(file({ status: "draft" }), ctx()).lines.join("\n"), /Draft/);
  const fin = C.parse(file({ status: "final" }));
  assert.strictEqual(fin.file.status, "final");
  assert.match(C.preview(file({ status: "final" }), ctx()).lines.join("\n"), /Final/);
  assert.match(C.parse(file({ status: "wip" })).error, /draft or final/);
  assert.match(C.parse(file({ notes: "hi" })).error, /doesn't use/);
  const exported = C.exportProfile({
    data: DATA, settings: { sites: ["reddit.com"], exceptions: [] }, profile: S.emptyProfile(), now: NOW
  });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(exported, "status"), false);
  const cuts = {
    light: { close: 0.01, leave: 0.001, margin: 0.001 },
    balanced: { close: 0.01, leave: 0.001, margin: 0.001 },
    thorough: { close: 0.5, clearNo: 0.4 }
  };
  const named = C.parse(file({ cutoffs: cuts }));
  assert.strictEqual(named.ok, true);
  assert.deepStrictEqual(named.file.cutoffs.light.close, 0.01);
  assert.match(C.preview(file({ cutoffs: cuts }), ctx()).lines.join("\n"), /does not change the lines/);
  const applied = C.apply(file({ cutoffs: cuts, distractionSites: [], focusSites: [], exceptions: [], distractionTerms: {}, focusTerms: {} }), ctx());
  assert.ok(!applied.profile.cutoffs);
  const shipped = S.judge({
    data: DATA, url: "https://www.webtoons.com/en/1",
    title: "WEBTOON webcomic manga comic reader chapters",
    patterns: DATA.defaultSites, level: "light", learned: applied.profile
  });
  assert.strictEqual(shipped.decision, "close");
  const heldData = JSON.parse(JSON.stringify(DATA));
  heldData.cutoffs.light = { close: 0.99, leave: 0.5, margin: 0.5 };
  const loose = S.judge({
    data: heldData, url: "https://www.webtoons.com/en/1",
    title: "WEBTOON webcomic manga comic reader chapters",
    patterns: DATA.defaultSites, level: "light"
  });
  assert.notStrictEqual(loose.decision, "close");
  const exportedCuts = C.exportProfile({
    data: DATA, settings: { sites: ["reddit.com"], exceptions: [] }, profile: applied.profile, now: NOW
  });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(exportedCuts, "cutoffs"), false);
  assert.match(C.parse(file({ cutoffs: { light: { close: 2, leave: 0.1, margin: 0.1 } } })).error, /0 to 1/);
});

test("import builds site phrases, and one word does not close on its own", () => {
  const out = C.apply(file(), ctx());
  const distract = out.profile.exemplars.distract.map(item => item.text);
  const safe = out.profile.exemplars.safe.map(item => item.text);
  assert.ok(!distract.includes("zither"), distract);
  assert.ok(!safe.includes("lecture"), safe);
  assert.ok(distract.some(text => text.indexOf("9gag") !== -1), distract);
  assert.ok(safe.some(text => text.indexOf("notes") !== -1), safe);
  assert.ok(distract.every(text => text.indexOf(" ") !== -1), distract);

  const only = C.apply(file({
    distractionSites: [], focusSites: [], exceptions: [],
    distractionTerms: { zither: 8 }, focusTerms: {}
  }), ctx());
  const hit = S.judge({
    data: DATA, url: "https://unseen.example/a", title: "zither recital",
    patterns: ["reddit.com"], level: "light", learned: only.profile
  });
  assert.notStrictEqual(hit.decision, "close", JSON.stringify(hit));
  const pair = C.apply(file({
    distractionSites: [], focusSites: [], exceptions: [],
    distractionTerms: { zither: 8, quilting: 8 }, focusTerms: {}
  }), ctx());
  const both = S.judge({
    data: DATA, url: "https://unseen.example/a", title: "zither quilting recital",
    patterns: ["reddit.com"], level: "light", learned: pair.profile
  });
  assert.ok(both.distract >= 0.17, JSON.stringify(both));
  assert.strictEqual(both.decision, "close", JSON.stringify(both));

  const opposed = C.apply(file({
    distractionSites: [], focusSites: [], exceptions: [],
    distractionTerms: { zither: 8 }, focusTerms: { lecture: 8, homework: 8 }
  }), ctx());
  const mixed = S.judge({
    data: DATA, url: "https://unseen.example/a", title: "lecture homework zither",
    patterns: ["reddit.com"], level: "light", learned: opposed.profile
  });
  assert.notStrictEqual(mixed.decision, "close", JSON.stringify(mixed));
});

test("Lumi's Opinion is its own optional section", () => {
  assert.strictEqual(C.parse(file()).ok, true);
  const withOpinion = C.parse(file({ lumiOpinion: ["tapas.io", "https://www.letterboxd.com/film"] }));
  assert.strictEqual(withOpinion.ok, true);
  assert.deepStrictEqual(withOpinion.file.lumiOpinion, ["tapas.io", "letterboxd.com"]);
  const applied = C.apply(file({ lumiOpinion: ["tapas.io", "arxiv.org"] }), ctx());
  assert.ok(applied.settings.lumiOpinion.includes("tapas.io"));
  assert.ok(!applied.settings.lumiOpinion.includes("arxiv.org"));
  assert.match(applied.lines.join("\n"), /Lumi's Opinion/);
  const exported = C.exportProfile({
    data: DATA, settings: applied.settings, profile: applied.profile, now: NOW
  });
  assert.ok(exported.lumiOpinion.includes("tapas.io"));
  assert.strictEqual(C.parse(exported).ok, true);
  const cleared = C.apply(file({ lumiOpinion: [] }), ctx({ settings: applied.settings }));
  assert.ok(cleared.settings.lumiOpinion.includes("tapas.io"));
});

test("export uses the same format and can be read back", () => {
  const out = C.apply(file(), ctx());
  const exported = C.exportProfile({
    data: DATA, settings: out.settings, profile: out.profile, now: NOW
  });
  const parsed = C.parse(exported);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.file.format, "lumi-calibration/1");
  assert.strictEqual(parsed.file.name, "Your profile");
  assert.ok(parsed.file.distractionSites.includes("9gag.com"));
  assert.ok(parsed.file.focusSites.includes("notes.example"));
  assert.ok(parsed.file.exceptions.includes("music.youtube.com"));
  assert.ok(!parsed.file.distractionSites.includes("arxiv.org"));
  assert.strictEqual(JSON.stringify(exported).includes("http://"), false);
  const again = C.apply(exported, ctx({ settings: out.settings, profile: S.emptyProfile() }));
  assert.strictEqual(again.ok, true);
});
