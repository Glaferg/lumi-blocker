#!/usr/bin/env node
/* Run one background module's tests, or the fast core smoke set.
 *   node tools/run-module-tests.js checkins
 *   node tools/run-module-tests.js blocking
 *   node tools/run-module-tests.js breaks
 *   node tools/run-module-tests.js moods
 *   node tools/run-module-tests.js overlay
 *   node tools/run-module-tests.js smoke
 */
"use strict";
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const SETS = {
  checkins: ["tests/checkin_audit.test.js", "tests/bg_boundary.test.js", "tests/bg_bus.test.js"],
  blocking: ["tests/watch_logic.test.js", "tests/maybe_similar.test.js", "tests/soft_cover.test.js", "tests/bg_boundary.test.js"],
  breaks: ["tests/autopilot.test.js", "tests/autopilot_glue.test.js", "tests/break_now.test.js"],
  moods: ["tests/moods.test.js", "tests/gamer_corner.test.js", "tests/ready.test.js", "tests/bg_boundary.test.js"],
  overlay: ["tests/gamer_overlay.test.js", "tests/bg_boundary.test.js", "tests/bg_modules.test.js"],
  smoke: ["tests/bg_bus.test.js", "tests/bg_boundary.test.js", "tests/watch_logic.test.js", "tests/checkin_audit.test.js", "tests/api_exports.test.js"]
};

const name = process.argv[2] || "smoke";
const files = SETS[name];
if (!files) {
  console.error("unknown set " + name + "; use " + Object.keys(SETS).join(", "));
  process.exit(1);
}
const r = spawnSync(process.execPath, ["--test", ...files], { cwd: ROOT, stdio: "inherit" });
process.exit(r.status == null ? 1 : r.status);
