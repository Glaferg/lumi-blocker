"use strict";
/* Concatenate the background scripts the manifest loads, so source checks
 * still see a function after it moves out of background.js. */
const fs = require("fs");
const path = require("path");
const EXT = path.join(__dirname, "..", "extension");

function backgroundSource() {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));
  return manifest.background.scripts.map(s => fs.readFileSync(path.join(EXT, s), "utf8")).join("\n");
}

module.exports = { backgroundSource, EXT };
