"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const M = require("../extension/moods-logic.js");
const p50 = { work: 50, rest: 10 };
const gaps = []; for (let f = 0; f < 50; f += 10) gaps.push({ from: f, to: f + 9 });
const heavy = { length: 50, idle: gaps };

test("ready: work types give progressively more generous quiet cutoffs", () => {
  assert.deepStrictEqual([M.WORK_TYPES.screen.quiet, M.WORK_TYPES.screen.quietOk], [0.25, 0.4]);
  assert.ok(M.WORK_TYPES.mixed.quiet > 0.25 && M.WORK_TYPES.paper.quiet > M.WORK_TYPES.mixed.quiet);
  const c = wt => M.judgeSession([{ rec: heavy, plan: p50 }], { workType: wt });
  assert.ok(c("screen").accuracy < c("mixed").accuracy && c("mixed").accuracy < c("paper").accuracy,
    JSON.stringify([c("screen").counts, c("mixed").counts, c("paper").counts]));
  assert.ok(c("paper").counts.boo === 0, "mostly paper: lots of reading is fine");
  const clean = wt => M.summarize({ stretches: [{ rec: { length: 50 }, plan: p50 }], minutes: 60, workType: wt }, []);
  assert.strictEqual(clean("screen").grade, "S+");
  assert.strictEqual(clean("mixed").grade, "S", "only on-screen sessions reach S+");
  assert.strictEqual(clean("paper").grade, "S");
  assert.ok(c("paper").counts.perfect + c("paper").counts.streak > 0, "paper sessions can still earn Perfect beats");
});

test("ready: best-of records are kept separately by work type as well as length", () => {
  const at = new Date(2027, 2, 10, 12).getTime();
  const hist = [{ at: at - 86400000, bucket: 60, accuracy: 0.99, grade: "S+", workType: "screen" }];
  const paper = M.summarize({ stretches: [{ rec: { length: 50 }, plan: p50 }], minutes: 60, workType: "paper", endedAt: at }, hist);
  assert.strictEqual(paper.bestLine, "First 1h, paper on the board.");
  const screen = M.summarize({ stretches: [{ rec: { length: 50, attempts: [5] }, plan: p50 }], minutes: 60, workType: "screen", endedAt: at }, hist);
  assert.ok(/Chase it/.test(screen.bestLine), screen.bestLine);
  const h2 = M.addHistory(hist, paper);
  assert.strictEqual(h2[1].workType, "paper");
});

test("ready: an on-screen session with lots of quiet time gets a gentle hint, with no lost-time wording", () => {
  const s = M.summarize({ stretches: [{ rec: heavy, plan: p50 }], minutes: 60, workType: "screen" }, []);
  assert.strictEqual(s.paperHint, "Lots of paper time! Try 'Screen and paper' next round.");
  assert.ok(!/lost|%|wasted/i.test(s.paperHint));
  assert.strictEqual(M.summarize({ stretches: [{ rec: heavy, plan: p50 }], minutes: 60, workType: "mixed" }, []).paperHint, "");
  assert.strictEqual(M.summarize({ stretches: [{ rec: { length: 50 }, plan: p50 }], minutes: 60, workType: "screen" }, []).paperHint, "");
});

test("ready: the screen has the three choices and a Start button, in the palette", () => {
  const html = fs.readFileSync(path.join(__dirname, "../extension/ready.html"), "utf8");
  for (const t of ["Ready to start?", "Mostly on screen", "Screen and paper", "Mostly paper or offline", ">Start<"]) assert.ok(html.includes(t), t);
  const css = fs.readFileSync(path.join(__dirname, "../extension/ready.css"), "utf8").toLowerCase();
  for (const c of new Set(css.match(/#[0-9a-f]{3,8}\b/g))) assert.ok(["#1e222a", "#e5e9f0", "#a3be8c", "#6a8caf"].includes(c), c);
  const bg = fs.readFileSync(path.join(__dirname, "../extension/background.js"), "utf8");
  assert.match(bg, /e\.gamer \|\| e\.budget\) && !e\.zen/, "only Gamer or Budget, never Zen");
});
