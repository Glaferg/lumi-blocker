# Lumi 1.9.1.9 dev round — Dec 1 2026 (PT). Box only; no signing/installing; never touch the Mac.

Branch v1919-dev (from 62bab47 = 136ec38 signed 1.9.1.8 + Windows zip fix).
Work dir: /workspace/lumi-1919-work (probe.mjs = extension-path Thorough probe, confirm_test.mjs = confirm-prompt unit probe).
Box Ollama: /workspace/ollama-box (serve-dec1.log), gemma3:4b CPU.

## Baseline (1.9.1.8 extension path, empty learned/history, patterns = defaultSites)
- focus 0/249 closed (real 15, unseen 60, fixture 174); distract 14/19 closed.
- Misses: infinity train book 3, touhou patchouli (fan-category close flipped by confirm "study"),
  spend elons money (general news), spla (1-token uncertain), death stran (uncertain -> confirm study -> leave, never reaches page text).

## Confirm-prompt experiments (65-item set, then 87-item expanded set)
- v0 (current): 8/65 fail (7 fun->study incl. infinity train, touhou, undertale sans, genshin, bluey).
- v1 (show field), v2 (boolean names_show): worse. v4 (first-pass hint): 4/65.
- v3 (current prompt + 8 held-out few-shot turns): 3/65 (starling law, meme theory Dawkins, hello world*). *hello world never reaches confirm (generic guard).
- Expanded-set batch v0/v3/v6/v7/v8 running.
- Expanded 87-item set: v0 10 fail (9 fun->study), v3 4 fail (starling law, meme theory Dawkins, murphy's law origin, hello world*), v6 6, v7 4.
- Chosen: v3 examples, but named-concept searches (law/theorem/theory/principle/equation/effect/paradox/constant/hypothesis/conjecture/syndrome/lemma; not "fan theory") keep the plain prompt (v0 got all of those right). On the 87 set that combination fails only hello world (never confirmed in production).

## Commits (v1919-dev)
- c49c3c5 confirm worked examples + named-concept fallback (host + extension, tests)
- 1b29de5 unsure pass 1 + confirm "study" -> still gets page-text pass (was: immediate leave)
- 66812be pass 2 prompt carries "The search engine corrected it to: X" (DDG/Bing correction line)

## Eval in progress
- new.jsonl = c49c3c5+1b29de5 extension path, REALTEXT=1 (pass-2 page text = live Bing result text cached in lumi-1919-work/pages; DDG html returns 202 to the box).
- Note: probe.mjs originally ignored confirmMessages; fixed before the counted run.

## Counted eval result (12:25 PM PT) — extension path, box gemma3:4b, REALTEXT pass 2
| set | 1.9.1.8 base | v1919 (c49c3c5+1b29de5) |
|---|---|---|
| focus_real 15 | 0 closed | 0 closed |
| focus_unseen 60 | 0 | 0 |
| focus_fixture 174 | 0 | 0 |
| distract 19 | 14 closed | **17 closed** (+infinity train book 3, touhou patchouli, death stran) |
- Remaining misses: spend elons money (general news), spla (1 token; seeded keyword catches it on his Mac).
- Cost: 17/249 focus searches now get the page-text pass (were left on the query alone); mean probe time 7.0 -> 10.1 s on box CPU (confounded: unit tests ran alongside part of the run).
- head.jsonl = 66812be (correction line) on the pass-2 rows + distract, running detached.

## 12:30–12:45 PM PT
- head.jsonl (66812be, correction line): identical decisions to new.jsonl on all 18 pass-2 rows + 19 distract. Bing pages for these queries had no correction line, so the line is untested live (unit-tested only).
- New site-page set (sites.json: 30 distract pages — webcomics, web fiction, fandom wikis, Tumblr/AO3/TV Tropes, toys; 30 focus pages — ProofWiki, Math is Fun, nLab, MDN, SO, Wikipedia Rorschach, SparkNotes Gatsby, 3Blue1Brown...). On 66812be: 29/30 distract closed (9 are on the default list anyway), 30/30 focus left. Only miss: neal.fun/spend (science or math learning 0.9).
- 0a7658d version bump to 1.9.1.9 + tools/package-1919.sh.
- Next commit: toy-site prompt line; full eval toy.jsonl (all 328 rows) running detached. Revert if any focus row closes.

## 12:45–1:05 PM PT
- toy.jsonl (57daed9 wording) stopped at 107 rows: fixed spend elons money + neal.fun, but REGRESSED xkcd and SMBC to science (webcomics are a core category) -> reworded.
- New commit: toy line without the science-sim clause + webcomic line. toy2.jsonl (all 328 rows) running detached; at 117 rows: distract 18/19, site_distract 30/30, site_focus 30/30, focus closes 0.

## 1:40 PM PT — toy2 counted eval (187ed85), all 328 rows
- distract 18/19 (only spla left), site_distract 30/30, focus_real 0/15, focus_unseen 0/60, focus_fixture 0/174, site_focus 0/30 closed.
- Next: package-1919.sh (units + tar + unsigned XPI), then headless-Firefox harness (e2e_similar, watch, feat26, features) vs 136ec38.

## 1:40–2:25 PM PT — package + headless Firefox harness
- tools/package-1919.sh at 9df374b (code = 187ed85): node 185/185, python 120 OK.
  - /workspace/lumi-builds/lumi-1.9.1.9-9df374b-unsigned.xpi sha256 18f28929bc28200b8f9c35a8b99ba5c2c41e1b9dbfee3287a5bd3b4e3f12a48a (29 installer files)
  - /workspace/lumi-builds/lumi-1.9.1.9-9df374b.tar.gz sha256 177725e5606b2e1555b94977c7bec8d737b2e350a854de575b149b6bf07f6a27
- Harness (nohook config, night profile, --e2e similar watch feat26 features): pass=253 fail=1 skip=3, 2283 s.
  e2e_similar 3x 43P/0F, e2e_watch 38P/0F, feat_r26 15P/0F, feat_e2e 6P, feat_r27 25P, r27_probe 7P, vacation 9P, ddg/streaming pass.
  feat_1917 15P/1F: "pre-session: switching to an old tab checks and closes it" — Cold Turkey consent tab (ctUserConsent.html; no CT desktop app on box) in the tab list. Rerunning feat_1917 x2 on 1.9.1.9 and x1 on 1.9.1.8 f9db3b0 (rerun1917.log) to tell flake from regression.
  feat_1911* skipped (plugins pinned to 1.9.1.2/1.9.1.5 version strings).

## 2:45–3:00 PM PT — feat_1917 flake check
- Rerun 1 on 1.9.1.9 9df374b: feat_1917 16P/0F (the pre-session check passed). The first rerun script hung because the harness's `sleep 10800` wall-clock guard kept the grep pipe open; reruns now write straight to files (rerun1917b.sh -> r1917-new2.log, r1917-old.log on 1.9.1.8 136ec38).
- One-hour block: longBlockGate unit tests already cover exactly 60 min (no prompt), 61 min (prompt), cap/keep/drop and extend totals; no change needed this round.
- Not a Distraction: reviewed cmdNotDistraction. It adds one exact exception and does not fold the page into the focus profile; folding would weaken detection, which by design needs the 15-minute wait, so left as is.
- Result: feat_1917 on 1.9.1.9 = 15/16 once, then 16/16 twice; on 1.9.1.8 136ec38 = 16/16. Verdict: flake (Cold Turkey consent tab in the box profile), not a regression.
- Round stopped ~3:15 PM PT. Box Ollama (/workspace/ollama-box, pid 38771) left running idle for the next round.

## Round 2 (from 3:10 PM PST)
- (2) Live DuckDuckGo check in headless Firefox (Marionette, ddg/ddg_live.py): the live page reads
  "Including results for gravity falls / Search only for "gravty" falls?" with no full stop, so
  correctedQuery grabbed ~200 chars of results. Fixed in 0bbad97 (stop at "Search only for"/"Did you mean",
  reject >80 chars or >8 words; host + extension; tests). Live check after fix: corrected = "gravity falls",
  pass 2 says movies or TV 0.9. DDG rate-limits the headless box after ~2 queries (nginx 404); Bing shows
  no correction line for these queries. Side finding: "steve univ" pass 2 on real DDG text says
  science 0.8 (pass 1 already closes it via confirm, so no live miss, but it's fragile).
- (3) Single-word typo ("spla"): confirm-on-single-token tested and REJECTED (29/60 study words judged fun,
  e.g. wolfram, desmos, canvas, chem, thermo). Shipped instead: typoPrefixHit, a tie-breaker that only
  fires when pass 2 (page text) says "other or unsure" and the one word (>=4 letters, >=half the word)
  starts the first word of a phrase he was caught on (e.g. caught "Splatoon Wiki" -> "spla"). Scan of all
  271 eval searches against a deliberately adversarial caught list (incl. "Physics memes", "Calculus memes",
  "Chemistry Cat meme"): 0 focus hits, 2 distraction hits (spla, fanar). Known limit: a real word can match
  ("star" after "Stardew"), and only the unsure-model gate stops it. Counted eval has empty history, so it
  can't move eval numbers there.
