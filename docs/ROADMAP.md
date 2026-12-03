# Roadmap

v1 is the Firefox extension. It runs with no native host. v2 is a helper app that attaches to the same extension. The watch rules, the 15-minute wait, and the distraction profile stay in one place so the helper cannot bypass them.

## v1 — extension only

Shipped in this tree:

- Popup timer (5, 10, 15, 30 minutes, 1 hour, and a custom time), extend-only, 12-hour cap
- "I'm distracted", the page and toolbar item "Help me focus", and the three rebindable shortcuts
- Word check, and the quantized MiniLM model inside the extension (Transformers.js / ONNX WASM)
- Calm message screen, including "Not a distraction" for one exact page, and the same action on Ctrl+Alt+S
- Icons, including the happy drawing, from the 128×128 sources
- Local distraction profile (term weights and sightings, reset from settings). Embedding vectors are rebuilt on the device and are not stored.
- A listed host, `www`, every other subdomain, an imported distraction site, a Cold Turkey host, and "I'm distracted" close at once. Sign-in hosts and saved exceptions stay open.
- 15-minute wait, inside the extension, for stopping, removing, exceptions added the usual way, similar-off, and weakening detection during a watch. "Not a distraction" (the button and the shortcut) is immediate.

The extension does not download the model or any script at runtime.

## v2 — native helper

Already in the tree, and not required for v1:

- `host/firefox_ctl_host.py` and `bin/firefox-ctl` — local CLI. The host binds 127.0.0.1 with a per-session token.
- `guard/` — lock and uninstall wait. The guard's own 15-minute uninstall wait is unchanged. The watch's 15-minute wait lives in the extension.
- Thorough (strict) checks: the native host asks Ollama, default model `gemma3:4b`, any installed model, `ollama_url` in `~/.firefox-ctl/similar.json`. Close at confidence 0.8, clear-no at 0.7. A failed check runs the extension's Balanced check and records `balanced-fallback`. A Thorough uncertain or clear no does not fall back.
- `firefox-ctl mcp` — optional, off until launched. stdio for desktop clients, plus `--http` on 127.0.0.1 with a bearer token. Tools: start or extend a watch, status, list and add sites, list and add keywords, classify a URL, gentle message, request stop, request removal. Stop is `{ "action": "stop" }` and still waits 15 minutes.
- `tools/import-coldturkey.py` — read-only Cold Turkey import.

Not built yet: a guided graphical installer for the helper, the check-in below (including auto-start), and the onboarding and shared profiles below that. The shell installer is `install/install-native-host.sh`. Guard install remains `guard/install.sh` and is not run from here.

### Check-in (v2 only)

Optional, off by default, turned on from settings. Not part of v1, and not implemented in this tree.

When it is on, notice a stay of 30 minutes or more of active time. Active time is time the page is the one in front, not time a background tab sat open. A stay is the same page, or a page reached from it: another page on that site, or a chain of links followed outward. Typing a new address, or opening a page that was not linked from that chain, starts a new stay.

At 30 minutes, show a gentle break page. The first line is "Hey, are you on track?". That wording is editable in settings. Every further 30 minutes of the same stay, show the page again with "Hey, you've been here awhile", also editable. An optional setting, off by default, replaces the word "awhile" with the actual time spent. That time is a slightly brighter white than the cream sentence around it. The rest of the page stays cream.

The page uses the calm message screen: slate background `#1E222A`, cream text `#E5E9F0`, the same fade-in as the message screen, and no countdown, clock, or warning icon. Three buttons, with shortcuts while the page is focused:

| Button | Keys | Look | Effect |
|---|---|---|---|
| Yes | Y | a gentle, brighter gray | Train the focused-work profile: a positive signal that lowers distraction scores for similar pages. Store aggregated term weights and a centroid only, the same local rule as the distraction profile. |
| No | N | a gentle, dimmer gray | Do nothing. No profile update, no list change, no session. The auto-start setting below is the only case where a No later starts a session. |
| Distracted | D | soft blue `#6A8CAF` | Add the site to the block list (the list only grows) and start a session at the default duration. A watch that is already running is extended by that duration, and is not shortened. |

#### Auto-start a session (v2 only)

Optional, off by default. Not part of v1, and not implemented in this tree. Settings expose one toggle and nothing else.

When the toggle is on, start a session at the default duration if both of these are true:

- Check-in has measured one hour of active time on the same stay: the page in front, or a page reached from it (same site, or a chain of links followed outward). Background time does not count. A new address, or a page that was not linked from that chain, is a new stay and the hour starts over.
- The user answered No on the on-track prompt ("Hey, are you on track?"). A Yes, a Distracted, or no answer yet does not count. A No on a later "you've been here awhile" prompt does not count on its own.

The session uses the same start rules as everywhere else. The list does not grow. A watch that is already running is extended by the default duration, and is not shortened. This does not train the focused-work profile.

The one hour is fixed. It is not a setting, and it must not become one. An hour on that stay, after they already said they were not on track, is the point of no return: the stay has gone on long enough that another question will not help, so the session starts. A shorter line would turn the check-in into a nag. A longer one would let the stay run past the moment it was meant to catch. Only the on/off toggle is shown.

### Onboarding (v2 only)

Not part of v1, and not implemented in this tree.

The welcome screen uses the same look as the gentle reminder pages (the message screen and the check-in page). Slate background `#1E222A`, cream text `#E5E9F0`, sage `#A3BE8C` and soft blue `#6A8CAF` as the accents. The text fades in over 1.5 seconds. The type is a sans at weight 300, in a narrow column (about 32 characters). No countdown, clock, or warning icon.

The first-run screen shows the owner's message verbatim:

> Hello! I made this for myself, because I often get distracted. I trained Lumi on when I get distracted, and what it looks like when I'm focused. So you can start with my profile, or you can make your own.

Two choices:

- Start with the creator's profile. That profile ships with the app as an optional, reviewed preset. It is layered on top of the user's own profile, so it can be turned off or removed later. It is not downloaded.
- Start fresh. Only the user's own profile is on, named "Your profile".

### Distraction profiles (v2 only)

Not part of v1, and not implemented in this tree.

v1 already loads and exports one calibration file for "Your profile". See `docs/calibration-format.md`. Several profiles, layered on top of each other, are still v2 and are not implemented.

Settings lists every profile. The user's own default profile is named "Your profile". A profile can be exported to a file to share with a friend, and a file from someone else can be imported.

Imported profiles are additive by default. They sit on top of "Your profile" the way an extra block list does: their sites and their learned weights count while they are on, and they do not replace "Your profile". Each imported profile can be toggled or removed on its own.

Before an export, show a preview of what the file will contain. The file holds only aggregated term weights, embeddings, and site lists. It never holds raw page text or browsing history.

### Personal cutoff tuning (v2 only)

Not part of v1, and not implemented in this tree.

On import, tune the Light and Balanced lines on the device from the file's own sites, using a held-out split. Keep the bounds conservative, show the chosen lines in the preview, and fall back to the shipped lines in `extension/profile.json` when there is too little data. Nothing from that tuning leaves the device. v1 already accepts an optional `cutoffs` object in the calibration file, shows it in the preview, and leaves the lines a watch uses alone.

An optional later pass, also off unless chosen, gently re-tunes those lines about once a week from "Not a distraction" clicks. v1 does not do this. The shipped lines stay the named `cutoffs` in `extension/profile.json`, and the extension reads those. An eval can point `LUMI_CUTOFFS` at a small JSON file with the same `light`, `balanced`, and `thorough` blocks. The extension does not read that file.

## MCP clients

Claude Desktop, `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "firefox-ctl": {
      "command": "firefox-ctl",
      "args": ["mcp"]
    }
  }
}
```

Cursor, `.cursor/mcp.json` (or the MCP settings UI), same command and args. Use the full path to `bin/firefox-ctl` if it is not on PATH.

The HTTP listener is for a local process that can send a bearer token. It is not a browser API. Point a client at `http://127.0.0.1:<port>/mcp` with `Authorization: Bearer <token>` from `~/.firefox-ctl/mcp.json`.
