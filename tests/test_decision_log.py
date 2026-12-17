"""Decision log path, rotation cap, and record shape (temp home only)."""
import json
import os
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "host"))
import decision_log as D  # noqa: E402
import scoring  # noqa: E402
import similar  # noqa: E402


class DecisionLogTests(unittest.TestCase):
    def test_append_and_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            now = datetime(2026, 11, 12, 13, 15, 0).astimezone()
            path = D.append_decision({
                "action": "left open",
                "pageType": "search",
                "query": "electron",
                "host": "duckduckgo.com",
                "rule": "model",
                "pass": 1,
                "confidence": 0.9,
                "category": "science or math learning",
                "version": "1.9.1.6",
                "shadow": False,
            }, home=tmp, when=now)
            self.assertIsNotNone(path)
            self.assertEqual(path.name, "decisions-2026-11-12.jsonl")
            self.assertTrue(str(path).endswith("Library/Logs/Lumi/decisions-2026-11-12.jsonl"))
            row = json.loads(path.read_text().splitlines()[0])
            for key in ("time", "pageType", "query", "host", "rule", "pass", "confidence", "action", "version"):
                self.assertIn(key, row)
            self.assertEqual(row["action"], "left open")
            self.assertEqual(row["pageType"], "search")
            self.assertEqual(row["query"], "electron")
            self.assertEqual(row["pass"], 1)
            self.assertEqual(row["version"], "1.9.1.6")

    def test_rejects_bad_action(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertIsNone(D.append_decision({"action": "launch missiles"}, home=tmp))

    def test_ctrl_alt_s_action(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = D.append_decision({
                "action": "user said not a distraction",
                "pageType": "search",
                "query": "cats",
                "host": "duckduckgo.com",
                "rule": "ctrl+alt+s",
                "exception": "duckduckgo.com?q=cats",
                "version": "1.9.1.6",
            }, home=tmp)
            row = json.loads(path.read_text().splitlines()[0])
            self.assertEqual(row["action"], "user said not a distraction")
            self.assertEqual(row["exception"], "duckduckgo.com?q=cats")

    def test_search_prompt_and_history_filter(self):
        msgs = similar.build_messages(
            "duckduckgo.com", "https://duckduckgo.com/?q=electron", "electron",
            ["reddit.com", "duckduckgo.com"],
            "Previously caught: reddit.com (forum)", None, {})
        user = msgs[1]["content"]
        self.assertIn("NEW search: electron", user)
        self.assertIn("Which category is this search?", user)
        self.assertNotIn("NEW site: duckduckgo.com", user)
        self.assertNotIn("Distraction examples: duckduckgo.com", user)

    def test_exception_covers_query_only(self):
        self.assertTrue(scoring.exception_covers(
            "https://duckduckgo.com/?q=cats", ["duckduckgo.com?q=cats"]))
        self.assertFalse(scoring.exception_covers(
            "https://duckduckgo.com/?q=dogs", ["duckduckgo.com?q=cats"]))
        self.assertFalse(scoring.exception_covers(
            "https://duckduckgo.com/?q=dogs", ["duckduckgo.com"]))
        self.assertFalse(scoring.exception_covers(
            "https://www.google.com/search?q=orbitals", ["google.com"]))



class CheckInActions(unittest.TestCase):
    def test_checkin_and_vacation_actions_are_kept(self):
        import decision_log as dl
        for action in ("checkin verdict", "checkin shown", "checkin answer yes", "checkin answer no",
                       "checkin ignored", "vacation label"):
            row = dl.normalize_record({"action": action, "url": "https://comic.test/1", "host": "comic.test",
                                       "rule": "checkin:distraction", "confidence": 1})
            self.assertIsNotNone(row, action)
            self.assertEqual(row["action"], action)
            self.assertEqual(row["pageType"], "site")
        self.assertIsNone(dl.normalize_record({"action": "made up"}))

    def test_vacation_rows_keep_duration_and_reason(self):
        import decision_log as dl
        for action in ("vacation start", "vacation extend", "vacation end"):
            row = dl.normalize_record({"action": action, "durationSec": 1800, "rule": "scheduled", "pageType": "site"})
            self.assertEqual(row["action"], action)
            self.assertEqual(row["durationSec"], 1800)
            self.assertEqual(row["rule"], "scheduled")
        self.assertNotIn("durationSec", dl.normalize_record({"action": "closed", "host": "a.test"}))
        self.assertEqual(dl.normalize_record({"action": "vacation end", "durationSec": "90"})["durationSec"], 90)
        self.assertEqual(dl.normalize_record({"action": "vacation end", "durationSec": -5})["durationSec"], 0)
        self.assertNotIn("durationSec", dl.normalize_record({"action": "vacation end", "durationSec": "abc"}))

if __name__ == "__main__":
    unittest.main()
