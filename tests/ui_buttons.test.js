"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const EXT = path.join(__dirname, "..", "extension");
const read = f => fs.readFileSync(path.join(EXT, f), "utf8");

test("timer-done OK and the popup's I'm distracted share one button class", () => {
  const css = read("lumi-buttons.css");
  assert.match(css, /\.lumi-outline\s*\{/);
  assert.match(css, /background:\s*transparent/);
  assert.match(css, /border:\s*1px solid var\(--blue/);
  const popup = read("popup.html"), timer = read("timer-done.html");
  assert.match(popup, /lumi-buttons\.css/);
  assert.match(timer, /lumi-buttons\.css/);
  assert.match(popup, /id="distracted"[^>]*class="[^"]*lumi-outline/);
  assert.match(timer, /id="ok"[^>]*class="[^"]*lumi-outline/);
  assert.ok(!/#4C525C|grey/i.test(read("timer-done.css")), "the flat grey pill is gone");
});
