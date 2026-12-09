# Lumi development notes

This is the longer developer guide for building, testing, and changing Lumi. For a short overview, see the [README](../README.md).


## Design principles

The primary goal for Lumi Blocker is to make it as light as possible: as simple and reliable as possible.

Firefox extension that closes distracting tabs during a watch you set, including sites similar to your list, and can show a calm message. Code written with thanks to Grok Bot.

Lumi Focus is donationware: it is free to use, and if it helps, a gift to the author is welcome.

Version 1.9.1.7. The public release (v1) is the extension by itself. A native helper (v2) plugs in for the lock, a larger local model, and an optional MCP server. See `docs/ROADMAP.md`.

## Run the popup here

The toolbar popup is a normal page when Firefox is not loaded. From the repo root:

```bash
python3 -m http.server 43123 --bind 127.0.0.1 --directory extension
```

Open [the popup](http://127.0.0.1:43123/popup.html). Presets, the custom time box, and "I'm distracted" work in that preview. Inside Firefox they talk to the background script instead.

## Install in Firefox

Temporary: `about:debugging#/runtime/this-firefox` → Load Temporary Add-on → `extension/manifest.json`.

`./build-xpi.py` writes `firefox-ctl.xpi` (about 21 MB compressed). Signing is a separate step and is not done in this repo. AMO notes are in `docs/amo-review.md`. Store text is in `docs/store-listing.txt`.

The native host is optional. v1 does not need it.

```bash
sh install/install-native-host.sh   # only if you want the CLI bridge or Thorough
```

Put `bin/firefox-ctl` on your PATH. `firefox-ctl ping` answers when Firefox is open and the host is connected.

## What a watch does

A watch lasts from 1 minute to 12 hours. For that window the extension closes a tab at once when its host is on the watch list, including a Cold Turkey import, an imported distraction site, or a host you marked with "I'm distracted". `www` counts as that same host, and so does any other subdomain: `old.reddit.com` closes when `reddit.com` is listed, and `music.youtube.com` closes when `youtube.com` is listed. A saved exception such as `!music.youtube.com` stays open. Listing a subdomain on its own also closes it at once. A path pattern such as `youtube.com/shorts` closes that path and its subdomains (`m.youtube.com/shorts`) and leaves the rest of the site alone.

When a page is closed during a session, other open tabs on that same distraction close too, and the block lasts until the session ends. The block is the whole registrable domain when the domain itself is the distraction. A path rule such as `youtube.com/shorts` blocks only that path, so a lecture at `youtube.com/watch` stays open. Mixed-use and always-allowed sites (youtube, google, medium, github, wikisource, and the same kind of host) block only the closed page. A video or a search is keyed by the identifying query (`v`, `q`, `list`, and the same kind of parameter), so one closed video does not block `/watch` or a different video. A bare `/watch` or `/search` is never stored as a block. A mixed-use homepage is not widened. Always-allowed hosts, sign-in hosts, and your exceptions still stay open, so `accounts.youtube.com` does not close because a YouTube page was flagged. The session block is cleared when the session ends. It is not written into the blocklist.

Sign-in and SSO hosts never close, and they are not sent to the check, even when the parent host is listed. That covers `accounts.youtube.com`, `accounts.google.com`, `accounts.firefox.com`, a host whose first label is `login`, `signin`, `auth`, `sso`, `duo`, and the Duo and Apple ID hosts. School and study pages, localhost, Cold Turkey, and extension pages are also never classified. If a check is unsure, the tab stays open.

The list only grows. Extending a running watch only moves the end later. Stopping, removing a site, turning similar-site checks off, adding an exception the usual way, or weakening detection during a watch waits 15 minutes. That wait cannot be shortened or cancelled. Making detection stronger is immediate. The quiet-moment page is the one exception that takes effect at once: **Not a distraction** brings that page back and remembers that exact host and path, so the same outlier is left alone for the rest of the watch and the next one. The note on that page is "If this one was fine, it can come back." The same action is the shortcut below. On the quiet-moment page it restores the closed pages. On an ordinary page it remembers that exact host and path and leaves the tab where it is. The optional Lumi signature path is off unless you set it:

```bash
firefox-ctl config approval-mode lumi
firefox-ctl config approval-mode wait    # the default
```

## Popup, menu, and shortcuts

Clicking the toolbar icon opens the popup. Buttons are 5, 10, 15, and 30 minutes, and 1 hour, plus a custom box. The box takes `1:30`, `1:30:00` when seconds are typed, a bare number of minutes, and `90:15` as minutes:seconds when the first field is 60 or more. A bad value gets a short hint. While a watch is running the same buttons add time. The popup has no countdown. The settings page shows the time left in the active session and updates it live.

"I'm distracted", the page menu item "Mark as distracting", and Ctrl+Alt+Period do the same thing. They add the current site to the blocklist and teach the profile that it is distracting. During a session they also close the tab and the icon shows a sage "ok" with the title "OK, blocking!". That does not extend the session. Outside a session the button asks "Site Watched! Start a Session?" and the shortcut shows "Noted. This page counts as distracting." The primary button on that prompt runs the same Help me focus action as the shortcut: it starts the session, adds the site, closes the tab, and shows "OK, blocking!".

"Help me focus" on the page menu, the toolbar menu, and Ctrl+Alt+Comma acts on the current tab in one step. It starts a session at the default length, or extends a running watch by it, adds the site to the blocklist, teaches the profile, closes the tab, and shows "OK, blocking!". The default is 15 minutes, on the settings page.

Always-allowed sites, sign-in hosts, and internal pages (`about:`, extension pages, the new tab) are left alone. Those actions do not blocklist them, teach them, or close them. Help me focus still starts or extends the session and says "Session started. This page stays open." or "Session extended. This page stays open."

Keyboard shortcuts, changeable at Add-ons → gear → Manage Extension Shortcuts:

| Action | Windows and Linux | Mac |
|---|---|---|
| Mark this page as distracting | Ctrl+Alt+Period | Control+Option+Period |
| Help me focus | Ctrl+Alt+Comma | Control+Option+Comma |
| Not a distraction | Ctrl+Alt+S | Control+Option+S |

Firefox's manifest accepts only a fixed list of shortcut keys. Slash is not on that list, and a Slash default stops the extension from installing. The default that installs is Ctrl+Alt+S. Change it under Add-ons → gear → Manage Extension Shortcuts if you want a different key.

## Icons

Active is soft blue `#6A8CAF`. Resting is soft red `#B5706C`. Both are round, with a thin darker rim and two white eye strokes. The happy drawing is the owner's, used as-is: a simpler starfield, closed eyes, and the same darker rim, shown when a watch has had no closes and 90% of the current window has passed. The tooltip is then "Watching — going wonderfully". A later close returns to the ordinary active icon, with no extra message.

Sources, all `viewBox="0 0 128 128"`:

- `extension/icons/lumi-active.svg`
- `extension/icons/lumi-resting.svg`
- `extension/icons/lumi-happy.svg`

`python3 tools/render-icons.py` writes the 16, 32, 48, 96, and 128 PNGs. It does not redraw the SVGs.

## Detection

Light is the word check only. Balanced, the default, runs a small embedding model inside the extension (Transformers.js and ONNX WASM, quantized all-MiniLM-L6-v2, q8, 384 dimensions). Thorough runs that same Balanced check first. A close is the decision. A leave is the decision when the safe score clears the close line by the margin, or the page has study wording. A low distraction score is not enough to skip the larger model, so a thin page still asks Ollama. While that model is deciding, the tab shows a soft cover: the smiling blue Lumi and the word "Checking...". The cover gives up after about 15 seconds and the Balanced result stands. The cover leaves if the page stays open. If the page cannot be covered in place, the tab navigates to the same checking screen and comes back when the page is kept. If the larger model cannot be reached, the tab returns to the original page once and the Balanced result stands. It does not flip back to the cover. If that error arrives before the cover page has finished loading, the tab is still sent back once the cover appears.

## Thorough (strict) setup

This is the level to use when the lighter checks are not enough.

1. Install [Ollama](https://ollama.com). The host talks only to `127.0.0.1`.
2. Pull a model. The default choice is `gemma3:4b` (about 4 GB while a watch runs). Any installed model is allowed.
   ```bash
   ollama pull gemma3:4b
   firefox-ctl setup --level thorough --model gemma3:4b
   ```
   `--pull` prints that `ollama pull` line and does not run it. Leave `--model` off to use the first installed of `gemma3:4b`, `llama3.2:3b`, `qwen2.5:1.5b`.
3. Install the native host so Firefox can reach it: `sh install/install-native-host.sh`. Pick Thorough in the popup or on the settings page, or run `firefox-ctl level thorough`. A small light sits next to Thorough: blue when Ollama is up and the model is installed, red when it is not. It hides for Light and Balanced.
4. Optional file `~/.firefox-ctl/similar.json` (mode 0600):

```json
{
  "level": "thorough",
  "model": "gemma3:4b",
  "ollama_url": "http://127.0.0.1:11434",
  "threshold": 0.8,
  "clear_no": 0.7
}
```

A Thorough watch loads the model in the background when it starts and keeps it loaded with `keep_alive`. Each check refreshes that timer. The model unloads 30 minutes after the last check and the end of the session, and right away when Firefox quits. Loading is its own request. A check that runs out of time does not cancel the load. That check, and any other Thorough check that fails open, is scored with the in-extension Balanced check instead.

A site closes only when the model calls it a distraction with confidence at least 0.8. A clear "not a distraction" at 0.7 or more leaves it. Anything in between stays open. An address with no title is not enough to close. A confident close stands unless the page is clearly closer to your focus examples than to your distraction examples. The extension makes that comparison with the same bundled MiniLM embeddings as Balanced, on the host and the title. On the second pass the page's word list joins the title. The margin is 0.05 at confidence 0.8 and grows with confidence, so 0.95 needs 0.125. A title made of navigation words (home, spotlight, menu, index, loading, and the like) is not evidence, and the model's close stands. A site you marked distracting, or that Lumi already closed, is not kept open by this check. Generic words (wiki, page, reader, game, news, chat, thread, article) are left out of both sides. If that embedding does not run, the model's close stands. The helper does not ship a second copy of the model and does not need Node. Below the 0.8 line the tab stays open for a second look, the same as before. If you grant the optional all-sites permission, an unsure tab gets one second pass: the host turns the page into a word-frequency list and asks again. The page text is not saved. Still unsure means the tab stays open. A deadline, an Ollama error or an unreachable Ollama, a disconnected helper, or a model that is still loading runs the same Balanced check the extension uses for that level: the bundled MiniLM model, the Balanced lines in `profile.json`, and the same profile examples and exceptions. The source is `balanced-fallback`, so a dry run shows it. An uncertain Balanced result stays open. A Thorough answer of uncertain or a clear no is not a failure, and it does not fall back. A fallback is not cached as a Thorough verdict, so the next check asks the model again. The close page and its wording stay the same. The 45 second cap is a wall clock from the moment the check is queued. It covers waiting behind another check, connecting, and reading the reply. A check that has already run out of time while waiting is dropped and then scored with Balanced. If Ollama is not installed, Thorough uses that same Balanced check.

A Cold Turkey block page and a Cloudflare "Just a moment..." challenge are skipped when the site is not on the list. They are not judged, not learned, and not cached, and the real page is checked when it loads. A listed site with that title still closes. Cold Turkey itself is never changed or bypassed. School and study sites, sign-in hosts, localhost, Cold Turkey, and extension pages are never sent to the model. A line starting with `!` in the sites file is an exception and is never closed. A host-only exception covers that host. A `host/path` exception covers that path only (the query is ignored, `www` is stripped, and a trailing slash is stripped). More hosts can be listed in `~/.firefox-ctl/similar-allow.txt`. Verdicts are cached per site and model in `~/.firefox-ctl/similar-cache.json` for 30 days. Catches are remembered in `similar-history.json` and shown to the model on later watches. Neither file stores page text. The Thorough prompt also sees focus sites and the strongest distraction and focus words from the profile. A title that is only Home, Welcome, or the site name, and a reply of "other or unsure", both ask for the page-text second pass instead of closing on the first look. A listed host still closes before that, so `reddit.com` titled "Home" still closes at once.

Nothing is downloaded for the small model. It is in `extension/models/`. Setup does not fetch it:

```bash
firefox-ctl setup --level balanced
firefox-ctl setup --level thorough --pull   # prints the ollama pull line; does not run it
firefox-ctl level
```

Measured on this machine with the q8 file (22,972,370 bytes): load about 127 ms, one embed about 5 ms, process RSS about 155 MB after load. Inside Firefox the same packaged files load on the background page; a headless run reported `embed: embedding`. The packed xpi is 22,120,096 bytes.

On the labeled set (realistic titles, the default 10-site list, no host hardcoded as a block):

| Level | What ran | Precision | Recall | Latency |
|---|---|---|---|---|
| Light | word check | 1 | 1 | in-process |
| Balanced | MiniLM q8 | 1 | 1 | load 127 ms, one embed 5 ms, RSS 155 MB |
| Thorough | live `gemma3:4b` | 0.889 | 1 | mean 3562 ms, max 9171 ms |

Light closed all nine distracting rows and left all eight calm rows. Balanced closed all nine and left all eight calm rows. mangadex scored 0.4865 against a safe score of 0.2977, which clears the 0.47 close line and the 0.04 margin, so it closes. `archiveofourown.org` is on the default list, so it closes as an exact match. The others that close on the score are fimfiction, spacebattles, scribblehub, 9gag, character.ai, janitorai, webtoons, and mangadex. the university site and arxiv are allowlisted. physicsclassroom, chase, apple, nytimes, ncatlab, and falstad score as leave. `node tools/eval_similar.mjs` reprints those two rows.

Thorough was scored with `python3 tools/eval_strict.py` on the same hosts, except `archiveofourown.org`, which is an exact list match and is not sent to the model. With Ollama `gemma3:4b` answering for real, all eight distraction rows closed. The calm rows stayed open, and closing `https://www.apple.com/iphone` in Thorough is accepted behavior: the model called that page "entertainment, gaming or gadget news" at confidence 0.9, which meets the 0.8 close line, so the tab closed. The 0.889 precision is the score against the original labeled set, which counted apple as a leave. The close line stays 0.8 and the clear-no line stays 0.7. Light and Balanced still leave that page on their scores. the university site and arxiv left on the allowlist before any model call. The first call includes model load, which is the 9171 ms max. A scripted run of the same path (no Ollama) still scores precision 1 and recall 1 in about a millisecond; set `STRICT_EVAL_SCRIPTED=1` for that loop.

This pass scored Light and Balanced again through `exemplarSpec`, the same list the extension embeds, on the new lines. Light stayed precision 1 and recall 1, with 0 false closes, and webtoons stayed at 0.1799. Balanced is precision 1 and recall 9 of 9, with 0 false closes. webtoons scored 0.542 against a safe score of 0.3155, still a close. mangadex scored 0.4865 against 0.2977 and now closes. A scripted Thorough run (no live model) stayed precision 1 and recall 1. Category descriptions (a webcomic reader, a fan fiction archive, an AI character chat, a video stream, a social feed, and the focus side: a university course site, a math or physics reference, programming docs) sit in that list beside the profile's multi-word examples. A single imported word is a weight, and it is left out of the example list. Learned words count after they have been seen more than once, and a page needs two of them. Generic title words such as Dashboard, Page, and Home are left out, so closing one "Dashboard" tab does not teach the next dashboard to close. Sign-in hosts never close, and that wins over a list match. A subdomain of a listed host closes at once again, which brings back instant closes for fandom wikis, itch.io creator pages, and tumblr blogs that live under a listed host, and it also closes `music.youtube.com` unless that host is a saved exception. The labeled set's catch hosts are the listed host or a different site, so those rows do not move because of the subdomain rule. A held-out tune of these Balanced lines (1× penalty, at most 2% focus closes) moved recall from 81 to 110 of 293 hosts. That history is not in this repo, so it was not re-run here. Closing `https://www.apple.com/iphone` in Thorough remains accepted when the model is confident.

The three lines live in `extension/profile.json` under `cutoffs`: Light close 0.14, leave 0.06, margin 0.06; Balanced close 0.47, leave 0.20, margin 0.04; Thorough close 0.8, clear-no 0.7. Light and Balanced inside the extension read that object. A calibration file may name the same `cutoffs` object. The preview shows it, and import leaves the lines a watch uses alone. An eval can point `LUMI_CUTOFFS` at a small JSON file with `light`, `balanced`, and `thorough` blocks; `node tools/eval_similar.mjs` and `python3 tools/eval_strict.py` read it. The extension does not read that file.

## Distraction profile

Marking a page (the shortcut, "I'm distracted", or a watch close) folds a word-frequency sample into a local profile. The profile stores term weights and how many times each word has been seen. Embedding vectors are rebuilt from the example texts while a watch runs, and they are not written to disk or sent to the helper. Page text is not stored. Both the word check and the embedding check use the profile. A close updates the local profile and does not send the whole file again; the helper receives it on connect, and again when a calibration file is added. Bringing a page back within 10 minutes of a close is a mild not-distracting signal (weight 0.35). Reset it from the settings page. The file stays under `~/.firefox-ctl/` (mode 0600) when the host is connected, and in extension storage otherwise.

Settings can load a calibration file and export the same file. The format is `lumi-calibration/1`, described in `docs/calibration-format.md`. An optional `status` of `draft` or `final` is shown in the preview and is not required. An optional `cutoffs` object is shown the same way and is not applied. An optional `lumiOpinion` list is Lumi's Opinion and is merged in. `docs/calibration-prompt.md` is a prompt for turning local Firefox history into that file on your own computer. The import shows a preview, then adds to the watch list and the focus profile. It stores embedding examples for the imported sites (the host turned into words) and leaves single words out. Balanced scores through those examples plus the category descriptions, the same list `exemplarSpec` builds for the eval. It does not change the calm list.

## CLI

Prints one JSON object. Exit 0 is ok, 1 is a command error, 2 is usage, 3 means the bridge is not running.

```bash
firefox-ctl watch --minutes 45
firefox-ctl watch --status
firefox-ctl watch --stop
firefox-ctl classify https://9gag.com --title "funny memes"
firefox-ctl sites list
firefox-ctl sites add example.com
firefox-ctl keywords add "fanfiction"
firefox-ctl mcp
firefox-ctl mcp --http
```

`sites remove` and `keywords remove` do not delete anything. They tell you the change waits 15 minutes. `mcp` is off until you run it. `--http` binds 127.0.0.1 only, writes a bearer token to `~/.firefox-ctl/mcp.json` (0600), and does not send `Access-Control-Allow-Origin`. Client setup is in `docs/ROADMAP.md`.

## Tests

GitHub Actions runs the add-on checks on Linux with no Mac or Windows tools. Same command locally:

```bash
node tools/run-extension-tests.js
```

That is the Node tests for the add-on (not the Mac/Windows installer) and the Python stdlib tests for the helper. Extra, slower loops:

```bash
python3 -m unittest tests.test_similar tests.test_bridge tests.test_mcp guard.tests.test_guard
node --test tests/watch_logic.test.js tests/focus_logic.test.js tests/calibration.test.js tests/regressions.test.js
node tools/eval_similar.mjs
python3 tools/eval_strict.py
```

`discover` on `tests/` also runs the Node rule file. Guard tests use a fake root. `tests/e2e_similar.py` and `tests/e2e_strict_live.py` were run headless against Firefox Dev Edition 159.0b5, which is what the `firefox-esr` command points at. Release Firefox 158 cannot sideload the unsigned xpi. `tests/e2e_watch.py` still stops at the signed-stop check because the Lumi private key is not in this tree. The popup was exercised in headless Chrome against the preview page, not inside Firefox. Windows was not tested.

## Message screen

Slate `#1E222A`, cream `#E5E9F0`, sage `#A3BE8C`. The default title is "A quiet moment". The default text is "Take a slow breath, close this tab, and step away for a glass of water." When the watch closed a page, the same screen offers **Not a distraction**. The note is "If this one was fine, it can come back." After it works, the note is "It's back, and it can stay." Keep later messages under about 25 words, with one concrete physical action, and without shame, time-spent wording, or words like override, lock, blocked, or warning.

## Decisions

- The longest watch is 12 hours. A custom time past that is capped, with a note.
- The Lumi Ed25519 approval plugin stays in the tree and is off by default (`approval-mode wait`).
- The default lines were tuned on a held-out history: Light close 0.14, leave 0.06, margin 0.06; Balanced close 0.47, leave 0.20, margin 0.04. Thorough stays 0.8 and 0.7. Balanced prefers catching a distraction over avoiding an occasional wrong close, because "Not a distraction" fixes one.
- Work assistants stay open: grok.com, claude.ai, chatgpt.com, chat.openai.com, gemini.google.com, perplexity.ai, copilot.microsoft.com, and the path x.com/i/grok. They are never closed or blocked. During a focus session, Lumi can glance at them on this computer and show a check-in if the chat has drifted. Settings turns that glance off. A title that is only the site name does not settle a Balanced close. A Fandom title such as "Modding API reference | Fandom" closes. Game databases (ProtonDB) and viral picture lists (Bored Panda) are distractions. Tabs already open when a watch starts are judged in place, with no checking cover, and that check waits for the model instead of the 15 second cover limit. Any cover returns to the original page within 20 seconds if no verdict arrives. "Not a distraction" reopens that page in the same tab. A session or extension of an hour or longer asks first: OK drops it, Work 1h caps it, and Work plus the chosen length keeps it. Settings offers Install Thorough Mode. On macOS that downloads `Install Lumi.zip` with `Install Lumi.app`, a slate setup window (JXA/AppKit, no compiling) that walks five steps and runs the bundled `Install Lumi.command` as its engine through `--gui EVENTS ANSWERS`. The same `.command` sits next to the app as a Terminal fallback. It installs Ollama and Gemma and registers only this helper. Details go to `~/Library/Logs/Lumi/install.log`.
- When Thorough fails open (deadline, Ollama error, helper disconnected, or the model still loading), the extension runs Balanced and records the source as `balanced-fallback`. The Thorough light is red until Ollama answers again, and it turns blue on its own when the model is back. The tab is sent back to the original page once. That verdict is not cached, and the same page is not covered again until its URL changes. A Thorough uncertain or clear no does not fall back. The Ollama deadline starts when the check is queued, and it does not cancel a model load. The model stays loaded for 30 minutes after the last Thorough check. Thorough asks the model only when Balanced is unsure. The focus comparison runs in the extension, with the bundled MiniLM model, including when only the title was available. A known reference host stays open even when Gemma names one distraction category: vimtricks, vimhelp, Kaggle, DevDocs, a docs.* host, Read the Docs, MDN, and the Python, NumPy, and pandas docs. A title or path that says vim, kaggle, docs, documentation, API, or reference also stays open when the label is fandom or an AI-chat miss. Games, idle and clicker pages, social or roleplay AI chat, anime and manga, and memes still close. The site name is not evidence, so a game on github.io still closes, and ProtonDB still closes. On a user-content host such as github.io, a Balanced leave is not final unless the page has study wording, so Thorough still asks Gemma. Social or roleplay AI chat (character.ai, AI Dungeon, Janitor, and the same kind of site) is a distraction. General or work AI assistants (Gemini, Grok, ChatGPT, Claude, Perplexity, Copilot, and AI tool docs) are not, and Kaggle is never labeled as character chat. The margin is 0.05 at confidence 0.8 and 0.125 at 0.95.
- A close during a session blocks the registrable domain until the session ends and closes other open tabs on that domain. On a mixed-use site the block is that video or search, not the whole `/watch` or `/search` section. Wikipedia, archive.org, Gutenberg, Open Library, Library Genesis, Stack Exchange, Notion sites, Hugging Face, Physics Forums, Mozilla, and the search engines Google, Bing, DuckDuckGo, Kagi, and Startpage are judged per page or per query. Their home pages stay open, and Wikipedia's main page and Special pages without a search stay open. Scholar and the kept Google work sites stay trusted. The hosts-file lock still refuses to block google.com and wikipedia.org domain-wide. Always-allowed hosts, sign-in hosts, and exceptions stay open.
- Lumi's Opinion, on by default, records a page when Thorough closes it at confidence 0.9 or more and the focus check did not overrule that close. A whole-site distraction is stored as the registrable domain. Mixed-use and always-allowed domains (youtube, google, medium, x.com, wikisource, and the same kind of host) are stored as that page, including the identifying query (`v`, `q`, `list`) when it has one. A bare `/watch` or `/search` is not stored, and a homepage of one of those sites is not stored. It is a separate list, visible and editable on the settings page. It is a strong lean in Light and Balanced, weaker than the user's blocklist, and it does not force-close. A page that then reaches a close uses the gentle interrupt screen. A page that already looks like study stays open. "Not a distraction" removes the matching entry. The list is an optional `lumiOpinion` section in a calibration file.
- The built-in list also includes 4chan.org, boards.4chan.org, instagram.com, tiktok.com, x.com, twitter.com, facebook.com, and the path `youtube.com/shorts`. Existing installs gain those once. The rest of youtube.com stays off the list. `help.x.com` still matches `x.com`. Sign-in hosts stay open.
- MCP is off by default. It cannot skip the 15-minute wait.
- The happy icon is the owner's drawing, not recolored to the popup palette.
- The embedding is the q8 ONNX file, not the fp32 weights. WASM is the threaded build, run with one thread, and the extension CSP allows `'wasm-unsafe-eval'`.
- There is no payment flow.
- v1 is the extension alone. v2 is the helper app.
