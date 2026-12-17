"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const M = require("../extension/moods-logic.js");
const p50 = { work: 50, rest: 10 };
const at = new Date(2027, 2, 10, 14, 5).getTime();

test("ratings: sessions are stored with export fields, and a rating lands on that session only", () => {
  const sum = M.summarize({ stretches: [{ rec: { length: 50, selfReports: [20] }, plan: p50 }], breaks: [], fp: 900, minutes: 60, endedAt: at }, []);
  const h = M.addHistory([], sum);
  assert.strictEqual(h[0].fp, sum.total); assert.strictEqual(h[0].minutes, 60);
  assert.ok(h[0].counts && h[0].quietShare === 0 && h[0].selfReports === 1);
  const h2 = M.addHistory(h, Object.assign({}, sum, { at: at + 3600000 }));
  const rated = M.rateSession(h2, at, 4);
  assert.strictEqual(rated[0].rating, 4); assert.strictEqual(rated[1].rating, undefined);
  assert.strictEqual(M.rateSession(h2, at, 9)[0].rating, undefined, "only 1-5");
  assert.strictEqual(M.grade(sum, rated, 60, "screen").grade, M.grade(sum, h2, 60, "screen").grade, "ratings never change grades");
});

test("export: sessions CSV and per-day summary", () => {
  const hist = [
    { at, bucket: 60, minutes: 60, accuracy: 0.9, grade: "S", workType: "screen", fp: 1200, counts: { perfect: 2, streak: 8, good: 1, ok: 0, boo: 1 }, quietShare: 0.1, slipShare: 0.04, selfReports: 1, rating: 5 },
    { at: at + 7200000, bucket: 60, minutes: 55, accuracy: 0.7, grade: "B", workType: "paper", fp: 800, counts: { perfect: 5, streak: 0, good: 3, ok: 2, boo: 0 }, rating: 3 },
    { at: at + 86400000, bucket: 30, minutes: 30, accuracy: 0.5, grade: "C", workType: "screen" }
  ];
  const lines = M.sessionsCsv(hist).trim().split("\n");
  assert.strictEqual(lines[0], "date,time,minutes,work_type,grade,grade_score,accuracy,fp,perfect,good,ok,boo,quiet_pct,slip_pct,self_reports,focus_rating");
  assert.strictEqual(lines[1], "2027-03-10,14:05,60,screen,S,5,0.9,1200,10,1,0,1,10,4,1,5");
  assert.strictEqual(lines[2], "2027-03-10,16:05,55,paper,B,3,0.7,800,5,3,2,0,,,,3");
  const days = M.daysCsv(hist).trim().split("\n");
  assert.deepStrictEqual(days, ["date,sessions,avg_focus_rating,avg_grade_score", "2027-03-10,2,4,4", "2027-03-11,1,,2"]);
});

test("rating switch: off by default in code; the end screen asks warmly", () => {
  assert.match(fs.readFileSync(path.join(__dirname, "../extension/build-defaults.js"), "utf8"), /rateFocus: false/);
  const html = fs.readFileSync(path.join(__dirname, "../extension/period-done.html"), "utf8");
  assert.ok(html.includes("How focused did that feel?"));
  assert.ok(!/lost|%/i.test("How focused did that feel? Not really Very focused Thanks! Saved with this session."));
});
