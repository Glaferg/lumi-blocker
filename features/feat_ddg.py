#!/usr/bin/env python3
"""DuckDuckGo per-query screening and the whole-site exception migration."""
import os
import subprocess
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "host"))
import scoring  # noqa: E402
import similar  # noqa: E402


JS = r"""
const W = require("./extension/watch-logic.js");
const S = require("./extension/similar-logic.js");
const DATA = require("./extension/profile.json");
const off = "https://duckduckgo.com/?q=tv+show+episode+recap&ia=images&iax=images";
const lite = "https://lite.duckduckgo.com/lite/?q=tv+show";
const html = "https://html.duckduckgo.com/html/?q=spin+angular+momentum";
const checks = {
  images: S.allowReason(DATA, off),
  lite: S.allowReason(DATA, lite),
  html: S.allowReason(DATA, html),
  home: S.allowReason(DATA, "https://duckduckgo.com/"),
  htmlHome: S.allowReason(DATA, "https://html.duckduckgo.com/html/"),
  scholar: S.allowReason(DATA, "https://scholar.google.com/scholar?q=spin"),
  migrated: W.dropWholeSearchExceptions(["duckduckgo.com", "duckduckgo.com?q=spin", "notes.test"])
};
if (checks.images !== null || checks.lite !== null || checks.html !== null) process.exit(2);
if (checks.home !== "search home" || checks.htmlHome !== "search home") process.exit(3);
if (checks.scholar !== "allowlist") process.exit(4);
if (JSON.stringify(checks.migrated) !== JSON.stringify(["duckduckgo.com?q=spin", "notes.test"])) process.exit(5);
const a = W.pageScopeKey(off);
const b = W.pageScopeKey("https://duckduckgo.com/?q=spin+angular+momentum&ia=images");
if (!a || a === b) process.exit(6);
console.log("ddg-ok");
"""


class DuckDuckGoFeatureTest(unittest.TestCase):
    def test_effective_title_uses_query_until_title_catches_up(self):
        url = "https://duckduckgo.com/?q=steven+universe+fanart&ia=images"
        self.assertEqual(similar.effective_title(url, "Search"), "steven universe fanart")
        self.assertEqual(similar.effective_title(url, "steven universe fanart - Images - Search"),
                         "steven universe fanart - Images - Search")
        self.assertEqual(similar.effective_title("https://duckduckgo.com/", "DuckDuckGo"), "DuckDuckGo")
        live = "http://duckduckgo.com:18961/search?q=steven+universe+fanart&ia=images"
        address = "duckduckgo.com:18961/search?q=steven+universe+fanart&ia=images"
        self.assertTrue(scoring.title_is_address(live, address))
        self.assertEqual(similar.effective_title(live, address), "steven universe fanart")
        self.assertEqual(similar.effective_title(live, live), "steven universe fanart")

    def test_python_endpoints_and_migration_marker(self):
        self.assertIsNone(scoring.allow_reason("https://duckduckgo.com/?q=tv+show&ia=images&iax=images"))
        self.assertIsNone(scoring.allow_reason("https://lite.duckduckgo.com/lite/?q=tv+show"))
        self.assertIsNone(scoring.allow_reason("https://html.duckduckgo.com/html/?q=spin"))
        self.assertEqual(scoring.allow_reason("https://duckduckgo.com/"), "search home")
        self.assertEqual(scoring.allow_reason("https://html.duckduckgo.com/html/"), "search home")
        self.assertEqual(scoring.allow_reason("https://scholar.google.com/scholar?q=spin"), "allowlist")

    def test_js_query_keys_and_upgrade_drop(self):
        out = subprocess.check_output(["node", "-e", JS], cwd=ROOT, text=True)
        self.assertIn("ddg-ok", out)

    def test_search_results_toggle_defaults_on(self):
        ddg = "https://duckduckgo.com/?q=steven+universe+fanart&ia=images"
        self.assertIsNone(scoring.allow_reason(ddg))
        prev = scoring.DATA.get("searchResultsCheckOn", True)
        try:
            scoring.DATA["searchResultsCheckOn"] = False
            self.assertEqual(scoring.allow_reason(ddg), "search results")
            self.assertEqual(scoring.allow_reason("https://duckduckgo.com/"), "search home")
        finally:
            scoring.DATA["searchResultsCheckOn"] = prev

    def test_unknown_engines_detected_site_internal_query_is_not(self):
        self.assertIsNone(scoring.allow_reason("https://search.brave.com/search?q=spin"))
        self.assertIsNone(scoring.allow_reason("https://www.ecosia.org/search?q=fanart"))
        self.assertTrue(scoring.looks_like_search_results("https://search.brave.com/search?q=spin"))
        self.assertFalse(scoring.looks_like_search_results("https://ptable.com/?q=Fe"))
        self.assertFalse(scoring.looks_like_search_results("https://mynoise.net/?q=rain"))
        self.assertFalse(scoring.looks_like_search_results("https://example.com/about?ref=1"))
        self.assertIsNone(scoring.allow_reason("https://ptable.com/?q=Fe"))
        self.assertEqual(scoring.allow_reason("https://scholar.google.com/scholar?q=spin"), "allowlist")


class NotADistractionFeatureTest(unittest.TestCase):
    def test_undo_window_and_session_block_lift(self):
        script = r"""
const W = require("./extension/watch-logic.js");
const now = 1000000;
if (!W.planUndoClose({ url: "https://noise.test/rain", at: now - 1000 }, now).undo) process.exit(2);
if (W.planUndoClose({ url: "https://noise.test/rain", at: now - 61000 }, now).undo) process.exit(3);
const lifted = W.liftSessionBlock({ sessionBlocked: ["noise.test"], exceptions: [] }, "https://noise.test/rain");
if (lifted.sessionBlocked) process.exit(4);
console.log("nad-ok");
"""
        out = subprocess.check_output(["node", "-e", script], cwd=ROOT, text=True)
        self.assertIn("nad-ok", out)


if __name__ == "__main__":
    unittest.main()
