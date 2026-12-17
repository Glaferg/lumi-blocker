"""Phrase-only shorthand matching (no token-bag membership)."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "host"))
import scoring  # noqa: E402

LEARNED = {
    "distract": {"terms": {
        "pony": 7, "little": 0.5, "steve": 0.9, "univ": 0.9, "rick": 1, "mort": 0.8, "morty": 0.2,
        "my little pony": 8, "steve universe": 8, "rick and morty": 8,
    }},
    "safe": {"terms": {"university": 13, "pepperdine": 40, "python": 8, "github": 10}},
}
HISTORY = {
    "caught": {
        "ign.com": {"titles": ["ign.com/wikis/five-nights-at-freddys-security-breach/Ruin"]},
        "duckduckgo.com": {"titles": ["electron at DuckDuckGo"], "category": "entertainment, gaming or gadget news"},
        "example.com": {"titles": ["photo gallery"]},
    },
    "queries": ["electron", "steve univ", "integral of 2x^2"],
}

FOCUS_NEGATIVES = [
    "electron", "hello", "electron orbitals", "membrane potential",
    "quantum electrodynamics", "integral of 2x^2", "math is fun",
    "rorschach test", "mona lisa location", "leonardo da vinci inventions",
    "game theory nash equilibrium", "atom structure",
    "atomic orbitals diagram", "what is a photon", "how to train a random forest",
    "federalist papers faction madison", "treaty of westphalia sovereignty",
    "mishnah vs gemara difference", "frank starling law of the heart",
    "social capital putnam", "strict scrutiny vs rational basis",
    "miranda rights origin", "meme theory Dawkins", "archive of primary sources",
    "treaty of westphalia significance", "utilitarianism vs deontology",
    "reformation luther 95 theses", "what is a bildungsroman",
    "kuleshov effect film example", "popular mechanics magazine archive",
]


class ShorthandTests(unittest.TestCase):
    def test_hits_prefix_and_typo_phrases(self):
        self.assertTrue(scoring.shorthand_hits("steve univ", HISTORY, LEARNED))
        self.assertTrue(scoring.shorthand_hits("my little po", HISTORY, LEARNED))
        self.assertTrue(scoring.shorthand_hits("five nigh", HISTORY, LEARNED))
        self.assertTrue(scoring.shorthand_hits("rick and mort", HISTORY, LEARNED))
        self.assertTrue(scoring.shorthand_hits_url("https://duckduckgo.com/?q=steve+univ", HISTORY, LEARNED))

    def test_does_not_close_academic_or_science_typos(self):
        for q in FOCUS_NEGATIVES:
            self.assertFalse(scoring.shorthand_hits(q, HISTORY, LEARNED), q)

    def test_no_token_bag_membership(self):
        self.assertFalse(scoring.shorthand_hits("steve pony", HISTORY, LEARNED))
        self.assertFalse(scoring.shorthand_hits("rick univ", HISTORY, LEARNED))
        self.assertFalse(scoring.shorthand_hits("electron", HISTORY, LEARNED))
        # photon must not typo-match a "photo" title token
        self.assertFalse(scoring.shorthand_hits("what is a photon", HISTORY, LEARNED))


    def test_typo_prefix_single_word(self):
        h = {"caught": {"splatoonwiki.org": {"titles": ["Splatoon Wiki - Inkipedia", "stardew valley guide"]}}}
        self.assertTrue(scoring.typo_prefix_hit("spla", h, {}))
        self.assertTrue(scoring.typo_prefix_hit_url("https://duckduckgo.com/?q=spla", h, {}))
        for q in ["spl", "spla wiki", "1234", "electron", "physics", "calc"]:
            self.assertFalse(scoring.typo_prefix_hit(q, h, {}), q)
        self.assertFalse(scoring.typo_prefix_hit("spla", {}, {}))
        for q in FOCUS_NEGATIVES:
            self.assertFalse(scoring.typo_prefix_hit(q, HISTORY, LEARNED), q)

if __name__ == "__main__":
    unittest.main()
