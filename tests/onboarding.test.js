"use strict";
const test = require("node:test");
const assert = require("node:assert");
const O = require("../extension/onboarding-logic.js");

const base = {
  purpose: "school", wander: ["video"], why: "hard", often: "now", after: "back",
  groove: "25", return: "own", reminders: "unsure", popup: "gone", rabbit: "yes", catch: "yes", winding: "keep"
};

test("every screen line is gentle: no banned words, no line over 25 words", () => {
  for (const purpose of ["school", "work", "project", "other"]) {
    for (const line of O.allCopy({ purpose })) {
      const p = O.lintLine(line);
      assert.deepStrictEqual(p, [], line + " -> " + p);
    }
  }
  const cards = O.reviewCards(Object.assign({}, base, {
    return: "hard", reminders: "help", wander: ["video", "social", "games"]
  }));
  for (const c of cards) for (const l of c.lines) assert.deepStrictEqual(O.lintLine(l), [], l);
});

test("questions are short (14 words) and every option has a warm reply", () => {
  for (const q of O.QUESTIONS) {
    assert.ok(q.prompt.split(/\s+/).length <= 14, q.prompt);
    for (const o of q.options) if (q.kind === "single") assert.ok(o.reply && o.reply.length > 2, q.id + "/" + o.id);
  }
});

test("the interview never asks about a setting by name", () => {
  const text = O.QUESTIONS.map(q => [q.prompt, q.sub || "", ...q.options.map(o => o.label)].join(" ")).join("\n");
  assert.doesNotMatch(text, /session to last|start a session|timer is done|check-in|auto-lock|May I look|how would you like me to help|search engine|soft.?cover|check before|before I visit/i);
  for (const id of ["stretch", "close", "checkin", "checkmin", "strike", "search", "ending"]) {
    assert.ok(!O.questionById(id), "removed direct settings question: " + id);
  }
  for (const id of ["purpose", "wander", "why", "often", "after", "groove", "return", "reminders", "popup", "tabs", "rabbit", "catch", "winding"]) {
    assert.ok(O.questionById(id), "habit question present: " + id);
  }
});

test("lint catches the words Lumi never says", () => {
  assert.ok(O.lintLine("You lost hours today").length);
  assert.ok(O.lintLine("You should try harder").length); assert.deepStrictEqual(O.lintLine("What should I call you?"), []);
  assert.ok(O.lintLine("Uses 4GB of memory").length);
  assert.deepStrictEqual(O.lintLine("Take a slow breath."), []);
});

test("questions are a single open path; every habit is asked", () => {
  const ids = a => O.visibleQuestions(a).map(q => q.id);
  assert.deepStrictEqual(ids({}), ["purpose", "wander", "why", "often", "after", "groove", "return", "reminders", "popup", "tabs", "rabbit", "catch", "winding", "drive", "drift", "breaks"]);
  assert.strictEqual(O.nextQuestionId({}, null), "purpose");
  assert.strictEqual(O.nextQuestionId({}, "winding"), "drive");
  assert.strictEqual(O.nextQuestionId({}, "breaks"), null);
  assert.strictEqual(O.prevQuestionId({}, "groove"), "after");
  assert.strictEqual(O.nextQuestionId({}, "reminders"), "popup");
});

test("answers become settings", () => {
  const s = O.settingsFor(base);
  assert.strictEqual(s.defaultMinutes, 25);
  assert.strictEqual(s.blockingStrictness, "close");
  assert.strictEqual(s.checkInOn, false);
  assert.strictEqual(s.checkInMinutes, 0);
  assert.strictEqual(s.strikeLimit, 2);
  assert.strictEqual(s.searchResultsCheckOn, true);
  assert.strictEqual(s.checkBeforeVisit, true);
  assert.strictEqual(s.timerDoneInterrupt, true);
  const g = O.settingsFor(Object.assign({}, base, {
    groove: "varies", popup: "pause", return: "remind", reminders: "sometimes", rabbit: "no", catch: "no", winding: "getup"
  }));
  assert.deepStrictEqual(
    [g.defaultMinutes, g.blockingStrictness, g.checkInOn, g.checkInMinutes, g.strikeLimit, g.searchResultsCheckOn, g.checkBeforeVisit, g.timerDoneInterrupt],
    [15, "gentle", true, 20, 2, false, false, false]
  );
  assert.strictEqual(O.settingsFor(Object.assign({}, base, { reminders: "help", return: "own" })).strikeLimit, 0);
  assert.strictEqual(O.settingsFor(Object.assign({}, base, { reminders: "help", return: "hard" })).strikeLimit, 1);
  assert.strictEqual(O.settingsFor({}).defaultMinutes, 15);
  assert.strictEqual(O.settingsFor({}).timerDoneInterrupt, false);
  assert.strictEqual(O.settingsFor({}).searchResultsCheckOn, true);
  assert.strictEqual(O.settingsFor({}).checkBeforeVisit, true);
});

test("support level and the Thorough suggestion", () => {
  assert.strictEqual(O.tierOf(base), "A");
  assert.strictEqual(O.thoroughOffer(base), "none");
  const maybe = Object.assign({}, base, { reminders: "sometimes", why: "pulled", often: "few", return: "remind" });
  assert.strictEqual(O.tierOf(maybe), "B");
  assert.strictEqual(O.thoroughOffer(maybe), "mention");
  const yes = Object.assign({}, base, { reminders: "help", return: "hard" });
  assert.strictEqual(O.thoroughOffer(yes), "recommend", "hard to stop plus wanting a reminder gets the offer");
  const severe = Object.assign({}, base, { why: "barely", often: "again", after: "another", return: "hard", reminders: "annoy" });
  assert.strictEqual(O.tierOf(severe), "C");
  assert.strictEqual(O.thoroughOffer(severe), "recommend");
  assert.strictEqual(O.settingsFor(severe).checkInOn, false, "respect that reminders annoy, even in a hard week");
  assert.strictEqual(O.settingsFor(severe).sorterDefault, 100);
  assert.strictEqual(O.settingsFor(base).sorterDefault, 50);
  assert.strictEqual(O.thoroughOffer({}), "none");
});

test("personas land where they should", () => {
  const personas = [
    { name: "steady student", a: base, tier: "A", offer: "none" },
    { name: "drifts and wants a nudge", a: Object.assign({}, base, { why: "restless", often: "few", return: "remind", reminders: "sometimes" }), tier: "B", offer: "mention" },
    { name: "needs more support", a: Object.assign({}, base, { why: "barely", often: "again", after: "again", return: "hard", reminders: "help", wander: ["video", "social", "games", "fan"] }), tier: "C", offer: "recommend" }
  ];
  for (const p of personas) {
    assert.strictEqual(O.tierOf(p.a), p.tier, p.name);
    assert.strictEqual(O.thoroughOffer(p.a), p.offer, p.name);
  }
});

test("starter sites follow the chosen places and skip what is already listed", () => {
  const s = O.starterSites({ wander: ["video", "aichat"] }, ["netflix.com"]);
  assert.ok(!s.some(x => x.host === "netflix.com"));
  assert.ok(s.some(x => x.host === "hulu.com") && s.some(x => x.host === "character.ai"));
  const pre = s.filter(x => x.preselected).map(x => x.host);
  assert.ok(pre.includes("hulu.com") && !pre.includes("max.com"), "only obvious distraction hosts start ticked");
  assert.deepStrictEqual(O.starterSites({ wander: ["unsure"] }, []), []);
  for (const h of Object.values(O.PACKS).flat()) assert.ok(!/(youtube|reddit|github|wikipedia|google)\./.test(h), "no mixed-use host in a pack: " + h);
});

test("review cards read the person's own answers and give a why", () => {
  const a = Object.assign({}, base, {
    return: "remind", reminders: "help", wander: ["video", "social"], popup: "pause"
  });
  const cards = O.reviewCards(a);
  const text = cards.map(c => c.lines.join(" ")).join("\n");
  assert.match(text, /Your sessions: 25 minutes/);
  assert.match(text, /good groove often lasts about this long/);
  assert.match(text, /videos and streaming and social feeds/);
  assert.match(text, /Untick anything you use for schoolwork/);
  assert.match(text, /show a gentle note first/);
  assert.match(text, /moment to choose helps more/);
  assert.match(text, /After 20 minutes on a site/);
  assert.match(text, /little reminder helps you come back/);
  assert.match(text, /asked twice/);
  assert.match(text, /kind starting point/);
  assert.match(text, /searching can pull you into a rabbit hole/);
  assert.match(text, /pause a page for a moment/);
  assert.match(text, /short pause helps you catch yourself/);
  assert.match(text, /stay at the screen/);
  const off = O.reviewCards(base).map(c => c.lines.join(" ")).join("\n");
  assert.match(off, /No check-ins for now/);
  assert.match(off, /come back on your own/);
  assert.ok(!cards.find(c => c.id === "sites") === false);
  assert.ok(!O.reviewCards(Object.assign({}, base, { wander: ["unsure"] })).find(c => c.id === "sites"));
  for (const c of cards) {
    assert.ok(c.lines.length >= 2, c.id + " has a why line");
    for (const l of c.lines) assert.deepStrictEqual(O.lintLine(l), [], l);
  }
});

test("session length, auto-start after check-ins, and the timer-done nudge are inferred, not asked", () => {
  const groove = O.questionById("groove");
  const reminders = O.questionById("reminders");
  const winding = O.questionById("winding");
  assert.match(groove.prompt, /good groove/);
  assert.doesNotMatch(groove.prompt, /session/);
  assert.strictEqual(O.optionOf(groove, "15").minutes, 15);
  assert.match(reminders.prompt, /gentle reminder/);
  assert.doesNotMatch(reminders.prompt, /start a session|check-in|auto-lock/i);
  assert.match(winding.prompt, /stretch of work ends/);
  assert.doesNotMatch(winding.prompt, /timer|nudge/i);
  assert.strictEqual(O.settingsFor(Object.assign({}, base, { groove: "15" })).defaultMinutes, 15);
  const hard = O.settingsFor(Object.assign({}, base, { reminders: "help", return: "hard" }));
  assert.strictEqual(hard.checkInOn, true);
  assert.strictEqual(hard.strikeLimit, 1);
  assert.strictEqual(hard.checkInMinutes, 10);
  const barely = O.settingsFor(Object.assign({}, base, { reminders: "help", return: "unnoticed", why: "barely", often: "again" }));
  assert.strictEqual(barely.checkInMinutes, 5);
  assert.strictEqual(O.settingsFor(Object.assign({}, base, { winding: "keep", reminders: "unsure" })).timerDoneInterrupt, true);
  assert.strictEqual(O.settingsFor(Object.assign({}, base, { winding: "getup" })).timerDoneInterrupt, false);
  assert.strictEqual(O.settingsFor(Object.assign({}, base, { winding: "keep", reminders: "annoy" })).timerDoneInterrupt, false);
  const rabbit = O.questionById("rabbit");
  const catchQ = O.questionById("catch");
  assert.match(rabbit.prompt, /searching sometimes pull you/);
  assert.doesNotMatch(rabbit.prompt + rabbit.options.map(o => o.label).join(" "), /search engine|May I look|check search/i);
  assert.match(catchQ.prompt, /brief pause help you catch yourself/);
  assert.doesNotMatch(catchQ.prompt + catchQ.options.map(o => o.label).join(" "), /cover|check before|before I visit/i);
  assert.strictEqual(O.settingsFor(Object.assign({}, base, { rabbit: "yes" })).searchResultsCheckOn, true);
  assert.strictEqual(O.settingsFor(Object.assign({}, base, { rabbit: "no" })).searchResultsCheckOn, false);
  assert.strictEqual(O.settingsFor(Object.assign({}, base, { catch: "yes" })).checkBeforeVisit, true);
  assert.strictEqual(O.settingsFor(Object.assign({}, base, { catch: "sometimes" })).checkBeforeVisit, true);
  assert.strictEqual(O.settingsFor(Object.assign({}, base, { catch: "no" })).checkBeforeVisit, false);
  const extras = O.reviewCards(Object.assign({}, base, { rabbit: "no", catch: "no" })).find(c => c.id === "extras");
  assert.match(extras.lines.join(" "), /leave your searches alone/);
  assert.match(extras.lines.join(" "), /isn't usually how you wander/);
  assert.match(extras.lines.join(" "), /won't pause a page/);
  assert.match(extras.lines.join(" "), /rather keep going/);
  const card = O.reviewCards(Object.assign({}, base, { groove: "15" })).find(c => c.id === "sessions");
  assert.match(card.lines[0], /15 minutes/);
  assert.match(card.lines[1], /good groove/);
  const check = O.reviewCards(Object.assign({}, base, { reminders: "help", return: "hard" })).find(c => c.id === "checkin");
  assert.match(check.lines.join(" "), /asked once/);
  assert.match(check.lines.join(" "), /hard to stop/);
});


test("the Thorough recommend page leads into the installer and offers No thanks", () => {
  const rec = O.COPY.thorough.recommend;
  assert.ok(rec.includes("You can always change this later."));
  assert.ok(O.COPY.thorough.mention.includes("You can always change this later."));
  assert.strictEqual(O.COPY.thoroughYes, "Yes");
  assert.strictEqual(O.COPY.thoroughNo, "No thanks");
  assert.doesNotMatch(rec.join(" "), /Tell me more|Maybe later|how would you like/i);
  for (const line of rec.concat([O.COPY.thoroughYes, O.COPY.thoroughNo, "You can always change this later."])) {
    assert.deepStrictEqual(O.lintLine(line), [], line);
  }
});


const fs = require("fs");
const path = require("path");
test("the survey and sorter entry reuse the Thorough installer styles", () => {
  const root = path.join(__dirname, "..", "extension");
  const onb = fs.readFileSync(path.join(root, "onboarding.html"), "utf8");
  const sor = fs.readFileSync(path.join(root, "sorter.html"), "utf8");
  const inst = fs.readFileSync(path.join(root, "install.html"), "utf8");
  assert.match(onb, /href="install\.css"/);
  assert.match(sor, /href="install\.css"/);
  assert.match(inst, /href="install\.css"/);
  assert.match(onb, /class="flow"/);
  assert.match(sor, /class="entry"/);
});


test("survey and installer buttons use the extension's filled and outlined pills", () => {
  const fs = require("fs");
  const path = require("path");
  const root = path.join(__dirname, "..", "extension");
  const css = fs.readFileSync(path.join(root, "install.css"), "utf8");
  const buttons = fs.readFileSync(path.join(root, "lumi-buttons.css"), "utf8");
  const onb = fs.readFileSync(path.join(root, "onboarding.html"), "utf8");
  const inst = fs.readFileSync(path.join(root, "install.html"), "utf8");
  assert.match(onb, /href="lumi-buttons\.css"/);
  assert.match(inst, /href="lumi-buttons\.css"/);
  assert.match(buttons, /border-radius:\s*999px/);
  assert.match(css, /body\.flow \.btn[^{]*\{[^}]*background:\s*var\(--blue\)/);
  assert.match(css, /body\.flow \.btn[^{]*\{[^}]*border-radius:\s*999px/);
  assert.match(css, /\.btn\.quiet[^]*background:\s*transparent/);
  assert.match(css, /\.btn\.quiet[^]*border:\s*1px solid var\(--blue\)/);
  assert.match(css, /#go[^]*background:\s*var\(--blue\)/);
});

test("2.1.9 tabs question: Close is the default, save keeps them for later, cover hides with a gentle why", () => {
  const none = O.settingsFor(Object.assign({}, base));
  assert.strictEqual(none.distractingTabAction, "close");
  assert.strictEqual(none.cacheDistractions, false);
  const close = O.settingsFor(Object.assign({}, base, { tabs: "close" }));
  assert.strictEqual(close.distractingTabAction, "close");
  assert.strictEqual(close.cacheDistractions, false);
  const save = O.settingsFor(Object.assign({}, base, { tabs: "save" }));
  assert.strictEqual(save.distractingTabAction, "close");
  assert.strictEqual(save.cacheDistractions, true);
  const cover = O.settingsFor(Object.assign({}, base, { tabs: "cover", popup: "pause" }));
  assert.strictEqual(cover.distractingTabAction, "soft");
  assert.strictEqual(cover.blockingStrictness, "gentle", "Gentle interrupt mapping is unchanged");
  const q = O.questionById("tabs");
  assert.strictEqual(q.options[0].id, "close", "Close is listed first");
  const reply = O.optionOf(q, "cover").reply;
  assert.match(reply, /wandering mind/);
  assert.deepStrictEqual(O.lintLine(reply), []);
  for (const a of [close, save, cover]) {
    const cards = O.reviewCards(Object.assign({}, base, { tabs: a === save ? "save" : a === cover ? "cover" : "close" }), a);
    const tabs = cards.find(c => c.id === "tabs");
    assert.ok(tabs, "tabs card present");
    for (const l of tabs.lines) assert.deepStrictEqual(O.lintLine(l), [], l);
    assert.strictEqual(!!cards.find(c => c.id === "close"), a !== cover, "Close tab / Gentle card only under Close");
  }
  const coverCard = O.reviewCards(Object.assign({}, base, { tabs: "cover" }), cover).find(c => c.id === "tabs");
  assert.match(coverCard.lines.join(" "), /wandering mind/);
  for (const o of q.options) assert.doesNotMatch(o.label + " " + o.reply, /(add|adhd|lost|wasted|hours)/i);
});

test("moods and breaks questions: S1-S4b map to Gamer, Budget, drift and break style", () => {
  const ids = a => O.visibleQuestions(a).map(q => q.id);
  assert.ok(ids({ drive: "gamer" }).includes("tease") && !ids({ drive: "calm" }).includes("tease"));
  assert.ok(ids({ breaks: "rhythm" }).includes("rhythm") && !ids({ breaks: "autopilot" }).includes("rhythm"));
  const s1 = O.settingsFor({ drive: "both", tease: "fun", drift: "short", breaks: "autopilot" });
  assert.deepStrictEqual([s1.moodGamer, s1.moodBudget, s1.breakStyle, s1.autopilotMode, s1.rhythmWork, s1.rhythmRest], [true, true, "autopilot", "loud", 25, 5]);
  const kind = O.settingsFor({ drive: "gamer", tease: "kind", breaks: "autopilot" });
  assert.strictEqual(kind.moodGamer, false, "teasing declined: Gamer stays off");
  assert.strictEqual(kind.autopilotMode, "quiet");
  const kept = O.settingsFor({ drive: "budget", breaks: "self", drift: "long" });
  assert.strictEqual(kept.breakStyle, "autopilot", "legacy self maps to Autopilot");
  assert.strictEqual(kept.breaksKept, true);
  assert.deepStrictEqual([kept.rhythmWork, kept.rhythmRest], [90, 20]);
  const picked = O.settingsFor({ breaks: "rhythm", rhythm: "pick", drift: "medium" });
  assert.deepStrictEqual([picked.breakStyle, picked.rhythmWork, picked.rhythmRest, picked.autopilotMode], ["rhythm", 50, 10, "quiet"]);
  assert.strictEqual(O.settingsFor({ breaks: "rhythm", rhythm: "90" }).rhythmWork, 90);
  assert.strictEqual(O.settingsFor({}).autopilotMode, "off", "not answered: nothing new turns on");
  for (const a of [{ drive: "both", tease: "fun", breaks: "autopilot", drift: "short" }, { drive: "budget", breaks: "autopilot" }, { breaks: "rhythm", rhythm: "50" }]) {
    for (const c of O.reviewCards(a)) for (const l of c.lines) assert.deepStrictEqual(O.lintLine(l), [], l);
  }
  assert.ok(O.reviewCards({ drive: "gamer", tease: "fun", breaks: "autopilot" }).some(c => c.id === "gamer"));
  assert.ok(!O.reviewCards({ drive: "calm", breaks: "autopilot" }).some(c => c.id === "gamer"), "no Gamer card unless Gamer is on");
  assert.ok(!O.QUESTIONS.find(q => q.id === "breaks").options.some(o => o.id === "self"), "I'll take them myself is gone");
});
