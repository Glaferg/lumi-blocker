#!/usr/bin/env node
/* Run the add-on checks that do not need Firefox, a Mac, or Windows.
 * Node builtin tests plus Python stdlib tests. Same command on any OS. */
"use strict";
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const SKIP_JS = new Set([
  "mac_app.test.js",
  "uninstall.test.js",
  "install_flow.test.js"
]);
const PYTHON_TESTS = [
  "tests.test_similar",
  "tests.test_bridge",
  "tests.test_mcp",
  "tests.test_decision_log",
  "tests.test_shorthand",
  "guard.tests.test_guard"
];

function run(command, args) {
  const r = spawnSync(command, args, { cwd: ROOT, stdio: "inherit" });
  if (r.error && r.error.code === "ENOENT") {
    console.error("missing " + command);
    process.exit(1);
  }
  if (r.status !== 0) process.exit(r.status == null ? 1 : r.status);
}

function pythonBin() {
  for (const name of ["python3", "python"]) {
    const r = spawnSync(name, ["-c", "import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)"], { cwd: ROOT });
    if (!r.error && r.status === 0) return name;
  }
  console.error("python3 not found");
  process.exit(1);
}

const files = fs.readdirSync(path.join(ROOT, "tests"))
  .filter(n => n.endsWith(".test.js") && !SKIP_JS.has(n))
  .sort()
  .map(n => path.join("tests", n));
if (!files.length) {
  console.error("no extension tests found");
  process.exit(1);
}

run(process.execPath, ["--test", ...files]);
run(pythonBin(), ["-m", "unittest", ...PYTHON_TESTS]);
