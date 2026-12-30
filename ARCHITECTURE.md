# Lumi background architecture

The Firefox background page loads plain scripts in manifest order. There is no bundler. `background.js` stays last and wires the modules together.

## Modules

| Script | Owns | Emits | Reads |
|---|---|---|---|
| `bg-bus.js` | In-process event list | — | — |
| `bg-prefs.js` | `prefs`, `settings` | `prefs-changed` | `WatchLogic` |
| `bg-blocking.js` | `watch`, session closes, exceptions, Not-a-Distraction, long-block gate | `session-ended`, `distraction-closed` (via the orchestrator today) | `LumiPrefs`, `WatchLogic` |
| `bg-checkins.js` | `checkinStrikes`, `checkinDwell`, `checkin:*`, `checkinOrphans` | `checkin-answered`, `strike-added` | `LumiBus`, `LumiBlocking`, `LumiCheckInHost`, `WatchLogic`, `SimilarLogic` |
| `autopilot.js` | `autopilot`, `autopilotMutedTabs` | `break-started`, `break-ended` | `LumiBus`, `LumiBlocking`, `LumiPrefs` |
| `bg-moods.js` | `gamerHistory`, `lastPeriod` | — | `LumiBus`, `LumiBreaks`, `LumiMoods` |
| `background.js` | Host, profile, judging, vacation, popup routing | `self-report`, `beat-tick` | All of the above |

`LumiCheckInHost` is registered by `background.js` after every script has loaded. Check-ins call that interface for judging, profile, vacation, and starting a session. They do not call `background.js` functions by name.

## Events

One-way notices on `LumiBus`:

- `prefs-changed`
- `session-ended`
- `checkin-answered`
- `strike-added`
- `distraction-closed`
- `self-report`
- `break-started`
- `break-ended`
- `beat-tick`

A throwing subscriber is logged and skipped. The emitter keeps running.

## Dependency rules

- Check-ins and blocking must not mention moods, `gamerHistory`, or any `gamer-*` overlay file.
- Moods may subscribe to events and read `LumiBreaks`. They must not write check-in or watch keys, and must not call check-in or blocking internals.
- Breaks must not score Gamer. If `bg-moods.js` is missing, status has no Gamer panel.
- Other modules read prefs through `LumiPrefs` / `loadPrefs`, not by opening the `prefs` or `settings` keys themselves.
- `watch-logic.js`, `similar-logic.js`, and `moods-logic.js` stay pure rules.

## Adding a feature

A new overlay, for example a Gamer flourish, should be its own script loaded before `background.js`:

1. Subscribe on `LumiBus` (`session-ended`, `break-ended`, `checkin-answered`, `beat-tick`).
2. Keep its own storage keys.
3. Do not call `tickCheckIn`, `loadWatch`, `saveWatch`, or write `watch` / `checkin*` keys.
4. Add a boundary test that the new file does not mention those keys, and that check-ins and blocking do not mention the new file.

## Tests

```bash
node tools/run-extension-tests.js
node tools/run-module-tests.js checkins
node tools/run-module-tests.js blocking
node tools/run-module-tests.js breaks
node tools/run-module-tests.js moods
node tools/run-module-tests.js smoke
```

## Still shared

Judging, covers, profile, and vacation still live in `background.js`. Check-ins reach judging and vacation through `LumiCheckInHost`. Breaks still read mood flags such as Zen through `LumiMoods.effective` when deciding whether breaks run.
