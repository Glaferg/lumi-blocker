"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "extension/options.html"), "utf8");
const js = fs.readFileSync(path.join(ROOT, "extension/options.js"), "utf8");
const css = fs.readFileSync(path.join(ROOT, "extension/options.css"), "utf8");

test("mindful pauses holds every slow-down setting", () => {
  const pauses = html.slice(html.indexOf("Mindful pauses"));
  assert.match(html, /<h2>Mindful pauses<\/h2>/);
  assert.match(pauses, /When I've been on the same page a long time/);
  assert.match(pauses, /After the timer is done/);
  assert.match(pauses, /Before a distracting page/);
  assert.match(pauses, /Before search engine results/);
  assert.match(pauses, /On distracting AI chats/);
  assert.match(pauses, /Time on site before check-in/);
  assert.equal((pauses.match(/class="fold"/g) || []).length, 5, "each pause folds");
  assert.match(pauses, /<select id="cover-pause">/);
  assert.match(pauses, /<select id="ai-chat-minutes">/);
  assert.doesNotMatch(html, /<h2>Before you visit<\/h2>/);
  assert.doesNotMatch(html, /<h2>When a session ends<\/h2>/);
  assert.doesNotMatch(html, /<h2>Search<\/h2>/);
  assert.doesNotMatch(html, /<h2>AI chats<\/h2>/);
  assert.doesNotMatch(html, /<h2>Check-in<\/h2>/);
});

test("shadow mode and beta test mode are gone from settings", () => {
  assert.doesNotMatch(html, /Shadow mode/);
  assert.doesNotMatch(html, /Beta Test Mode/);
  assert.doesNotMatch(html, /id="shadow-mode-on"/);
  assert.doesNotMatch(html, /id="beta-on"/);
  assert.doesNotMatch(js, /set-shadow-mode/);
  assert.doesNotMatch(js, /set-beta/);
});

test("allowed sites is minimized the same way as Lumi's Opinion", () => {
  assert.match(html, /<h2>Allowed sites<\/h2>/);
  assert.match(html, /id="allowed-list" hidden/);
  assert.match(html, /id="opinion-list" hidden/);
  assert.match(html, /id="allowed-show"/);
  assert.match(html, /id="allowed-clear"[^>]*class="quiet"/);
});

test("Sort More Sites! is a green pill next to the distraction profile", () => {
  const block = html.slice(html.indexOf("heading-row"), html.indexOf("Calibration"));
  assert.match(block, /<h2>Distraction profile<\/h2>/);
  assert.match(block, /<button id="sort-history" type="button">Sort More Sites!<\/button>/);
  assert.match(block, /id="reset"[^>]*class="lumi-outline"/);
  assert.match(block, /Reset distraction profile/);
  assert.match(js, /sort-history"\)\.addEventListener\("click"/);
  assert.match(js, /sorter\.html/);
  assert.match(css, /\.heading-row/);
});

test("Retake onboarding survey and Delete all settings and lists", () => {
  assert.match(html, /id="retake-survey"[^>]*class="lumi-fill"/);
  assert.match(html, /id="delete-all"[^>]*class="danger"/);
  assert.match(html, /id="delete-confirm"[^>]*hidden/);
  assert.ok(html.indexOf("delete-all") > html.indexOf("Shortcuts"), "delete is at the very bottom");
  assert.match(js, /cmd: "delete-all"/);
});

test("2.1.0: every id on the settings page is unique", () => {
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepStrictEqual(dup, []);
});
