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
| `bg-moods.js` | `gamerHistory`, `lastPeriod`, `gamerComboReset` | — | `LumiBus`, `LumiBreaks`, `LumiMoods` |
| `gamer-overlay-logic.js` | Pure hurry-up state machine | — | — |
| `gamer-overlay.js` | In-memory overlay phase | — | `LumiBus`, `LumiPrefs`, `LumiMoods`, `LumiMoodsGlue`, `LumiBreaks` |
| `background.js` | Host, profile, judging, vacation, popup routing | `self-report`, `beat-tick`, `page-judged` | All of the above |

`gamer-overlay-content.js` is injected into a normal http(s) tab only while the overlay is live. It is not a background script.

`LumiCheckInHost` is registered by `background.js` after every script has loaded. Check-ins call that interface for judging, profile, vacation, and starting a session. They do not call `background.js` functions by name.

## Events

One-way notices on `LumiBus`:

- `prefs-changed`
- `session-ended`
- `checkin-answered`
- `strike-added`
- `distraction-closed`
- `self-report`
- `page-judged`
- `break-started`
- `break-ended`
- `beat-tick`

A throwing subscriber is logged and skipped. The emitter keeps running.

### Hurry-up trigger

The overlay starts only when `LumiMoods.HURRY_UP_READY` is true, Gamer is on, and the Gamer setting **Hurry-up countdown** is on (default off). It then listens for an off-track landing that Lumi does not close outright:

- `checkin-answered` with `focused: false` (check-in No; the page comes back)
- `self-report` (`I'm distracted`)
- `page-judged` with `decision: "close"` and `kept: true` (judged off-task, tab still on the http page)

`distraction-closed` cancels a pending trigger. The overlay does not subscribe to check-in or blocking internals. Combo reset after a miss is `LumiMoodsGlue.resetCombo()`, a Gamer-only write of `gamerComboReset`.

## Dependency rules

- Check-ins and blocking must not mention moods, `gamerHistory`, or any `gamer-*` overlay file.
- Breaks and prefs must not mention the overlay files.
- Moods may subscribe to events and read `LumiBreaks`. They must not write check-in or watch keys, and must not call check-in or blocking internals.
- The overlay may read Gamer/moods state and `LumiBreaks`. It must not write check-in, strike, blocking, or session keys.
- Breaks must not score Gamer. If `bg-moods.js` is missing, status has no Gamer panel.
- Other modules read prefs through `LumiPrefs` / `loadPrefs`, not by opening the `prefs` or `settings` keys themselves.
- `watch-logic.js`, `similar-logic.js`, `moods-logic.js`, and `gamer-overlay-logic.js` stay pure rules.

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
node tools/run-module-tests.js overlay
node tools/run-module-tests.js smoke
```

## Still shared

Judging, covers, profile, and vacation still live in `background.js`. Check-ins reach judging and vacation through `LumiCheckInHost`. Breaks still read mood flags such as Zen through `LumiMoods.effective` when deciding whether breaks run. A kept close verdict is announced as `page-judged` so the overlay can react without calling blocking.
