"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const M = require("../extension/moods-logic.js");
const ext = f => fs.readFileSync(path.join(__dirname, "../extension", f), "utf8");
const p50 = { work: 50, rest: 10 };

test("corner: a clean beat in progress is not a Boo", () => {
  assert.strictEqual(M.liveBeatBoo({ rec: { length: 7 }, plan: p50 }, {}), false);
});
test("corner: a flagged distraction mid-beat makes the beat in progress a Boo", () => {
  assert.strictEqual(M.liveBeatBoo({ rec: { length: 7, attempts: [6] }, plan: p50 }, {}), true);
  assert.strictEqual(M.liveBeatBoo({ rec: { length: 12, attempts: [2] }, plan: p50 }, {}), false, "earlier beat's slip doesn't hide the new beat");
});
test("corner: live beat boundaries follow one fifth of the planned stretch", () => {
  assert.strictEqual(M.beatLenOf(p50), 10);
  assert.strictEqual(M.liveBeatBoo({ rec: { length: 11, attempts: [10] }, plan: p50 }, {}), true, "minute 10 starts the second 10-minute beat");
  assert.strictEqual(M.liveBeatBoo({ rec: { length: 11, attempts: [2] }, plan: p50 }, {}), false);
  const p60 = { work: 60, rest: 10 };
  assert.strictEqual(M.beatLenOf(p60), 12);
  assert.strictEqual(M.liveBeatBoo({ rec: { length: 13, attempts: [12] }, plan: p60 }, {}), true);
  assert.strictEqual(M.liveBeatBoo({ rec: { length: 13, attempts: [2] }, plan: p60 }, {}), false);
});
test("corner: a self-report that gets back within the OK band turns it back (shown again)", () => {
  assert.strictEqual(M.liveBeatBoo({ rec: { length: 7, attempts: [6], selfReports: [6] }, plan: p50 }, {}), false);
});
test("corner: being on a flagged distraction right now counts", () => {
  assert.strictEqual(M.liveBeatBoo({ rec: { length: 7 }, plan: p50 }, { current: true }), true);
});

test("popup: Zen is gone from the popup; the Gamer corner sits in the header", () => {
  const h = ext("popup.html");
  assert.ok(!/zen/i.test(h), "no Zen in the popup");
  assert.match(h, /<\/header>\s*<div id="gamer-panel"/, "two reserved rows right below the header");
  assert.ok(!/mood-row/.test(ext("popup-autopilot.js")));
  assert.match(ext("options.html"), /id="mood-zen"/);
});
test("popup: keeps the pre-Gamer width and layout rules", () => {
  const css = ext("popup.css");
  assert.match(css, /html, body \{[^}]*width: 360px;/);
  assert.deepStrictEqual(css.match(/min-width:[^;]*/g), ["min-width: 0"]);
});
test("popup: corner hides entirely while the beat in progress is a Boo; no x0; combo only on full sessions", () => {
  const j = ext("popup-autopilot.js");
  assert.match(j, /gp\.hidden = !g;/);
  assert.match(j, /classList\.toggle\("boo-hide"/);
  assert.match(ext("popup.css"), /\.gamer-corner\.boo-hide \{ visibility: hidden; \}/);
  assert.match(j, /if \(g\.combo && g\.full !== false\)/);
  assert.match(j, /Start a combo!/);
});
test("settings: Gamer end screen after X minutes (default 20), Breaks autopilot switch, suggestion, mute", () => {
  const o = ext("options.html");
  assert.match(o, /Show Gamer end screen after <input id="gamer-min"/);
  assert.match(o, /id="autopilot-on"/);
  assert.match(o, /id="rhythm-suggest"/);
  assert.match(o, /<option value="mute">mute tabs<\/option>/);
  assert.match(o, /min="1"/);
  assert.ok(!/breaks-self|I'll take my breaks myself/.test(o));
  assert.match(require("./bg-source").backgroundSource(), /: 20,/);
});
test("popup refreshes Autopilot and Gamer while it stays open", () => {
  assert.match(ext("popup-autopilot.js"), /setInterval\(\(\) => \{ render\(\); renderMoods\(\); \}, 1000\)/);
});
test("break muting: only tabs Lumi muted are unmuted", () => {
  const a = ext("autopilot.js");
  assert.match(a, /if \(!t\.audible \|\| \(t\.mutedInfo && t\.mutedInfo\.muted\)\) continue;/);
  assert.match(a, /t\.mutedInfo\.reason === "extension"/);
});
