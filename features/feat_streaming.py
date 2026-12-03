#!/usr/bin/env python3
"""Movies and TV streaming is its own distraction category."""
import os
import subprocess
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "host"))
import similar  # noqa: E402

CAT = "movies or TV streaming"


class StreamingCategoryTest(unittest.TestCase):
    def test_category_is_a_short_distraction_and_closes(self):
        self.assertLessEqual(len(CAT), 40)
        self.assertIn(CAT, similar.DISTRACT_CATEGORIES)
        self.assertIn(CAT, similar.SCHEMA["properties"]["category"]["enum"])
        script = r"""
const S = require("./extension/similar-logic.js");
const cat = "movies or TV streaming";
if (!S.THOROUGH_DISTRACT.includes(cat) || cat.length > 40) process.exit(2);
const v = S.parseModelVerdict({ category: cat, confidence: 0.91 });
for (const url of ["https://1shows.org/watch/1", "https://www.netflix.com/title/1", "https://www.hulu.com/series/1"]) {
  const d = S.thoroughFromVerdict(url, "Free TV episodes", v, 2);
  if (d.decision !== "close") process.exit(3);
}
console.log("stream-ok");
"""
        out = subprocess.check_output(["node", "-e", script], cwd=ROOT, text=True)
        self.assertIn("stream-ok", out)


if __name__ == "__main__":
    unittest.main()
