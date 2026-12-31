"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "extension/manifest.json"), "utf8"));

test("background modules load as plain scripts, with background.js last", () => {
  const scripts = manifest.background.scripts;
  for (const name of ["bg-bus.js", "bg-prefs.js", "bg-blocking.js", "bg-checkins.js", "autopilot.js", "bg-moods.js", "gamer-overlay.js", "background.js"]) {
    assert.ok(scripts.includes(name), name);
    assert.ok(fs.existsSync(path.join(ROOT, "extension", name)), name);
  }
  assert.ok(scripts.indexOf("bg-bus.js") < scripts.indexOf("bg-blocking.js"));
  assert.ok(scripts.indexOf("bg-blocking.js") < scripts.indexOf("bg-checkins.js"));
  assert.ok(scripts.indexOf("autopilot.js") < scripts.indexOf("bg-moods.js"));
  assert.ok(scripts.indexOf("bg-moods.js") < scripts.indexOf("gamer-overlay.js"));
  assert.strictEqual(scripts[scripts.length - 1], "background.js");
});

test("architecture notes list the background modules and event rules", () => {
  const src = fs.readFileSync(path.join(ROOT, "ARCHITECTURE.md"), "utf8");
  for (const name of ["bg-bus.js", "bg-prefs.js", "bg-blocking.js", "bg-checkins.js", "autopilot.js", "bg-moods.js", "gamer-overlay.js"]) {
    assert.ok(src.includes(name), name);
  }
  assert.match(src, /prefs-changed/);
  assert.match(src, /gamer-\*/);
});

test("module test runner lists check-ins, blocking, and a core smoke set", () => {
  const src = fs.readFileSync(path.join(ROOT, "tools/run-module-tests.js"), "utf8");
  assert.match(src, /checkins:/);
  assert.match(src, /blocking:/);
  assert.match(src, /smoke:/);
  assert.match(src, /overlay:/);
});
