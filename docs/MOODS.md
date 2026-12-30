# Moods (preview, on autopilot-dev)

Moods replace the planned "Hardc0re Gamer Vibes" and "Show Session Statistics" checkboxes
(`moods-logic.js` moves those keys into `prefs.moods` once, only if `moods` is missing).

- **Gamer**: loud and playful. Nothing Gamer shows unless it is on. Needs a break mode
  (Autopilot or a steady rhythm); turning it on without one turns quiet Autopilot on with
  "Gamer runs on Lumi's breaks, so I'll keep a gentle rhythm going. You can always skip one."
- **Budget**: survey answer recorded only (`moods.budget`); no UI yet (`BUDGET_READY = false`).
- **Stats**: a calm end-of-period summary (focused minutes, breaks, distractions caught; no fp).
- **Zen**: pauses Gamer, Budget, Stats and Autopilot without changing saved choices;
  "Keep Autopilot" keeps breaks running.

## Gamer scoring (DDR-strict)
Nothing is handed out: no fp for showing up, no consolation fp, no grade lift for beating
a weak past.

**Beats.** Every work stretch has exactly five beats, each one fifth of the planned
stretch (25 min → 5 min beats, 60 min → 12 min beats). Each beat is judged only on its
own slice: the share of that beat's minutes that slipped (distraction dips, long still
spells). Minutes past the planned stretch count as slip inside the fifth beat, so a
stretch never grows extra beats:
- Perfect: 2% or less of that beat.
- Good: up to 10%.
- OK: up to 28%. Boo: above 28%.
- Perfect and Good keep the combo; OK and Boo break it. A Perfect at combo 3+ shows as streak.
- Points: Perfect/streak 1, Good 0.6, OK 0.2, Boo -0.25. Accuracy = points / beats, floored at 0.
- A slip to a known, flagged distraction site makes that beat a Boo.
- Self-reported drift ("I'm distracted", or No at a check-in): the beat is OK if that
  beat is still within the OK band (28% or less), and that OK overrides a flagged
  Boo in the same beat or the beat after. Past the band it is a Boo. A flagged
  distraction nobody owned stays a Boo.
- The slip share is internal only. No screen shows time or percent lost: only the
  judgment and the combo.

**Quiet beats (reading, paper work).** A beat whose still minutes (spells of 10 minutes
or less) are at least 60% of that beat is quiet. It takes the judgment of the next active beat in the same stretch, so
focused work after reading makes the reading Perfect too (S+ is possible). Several quiet
beats in a row all take that next beat's judgment. If the stretch ends or a break starts
first, it takes the last active beat's judgment, or Good if there was none. In the popup a
quiet beat shows as pending ("Quiet beat... your next beat decides it."). Quiet time past
the allowance (25% of the stretch) and up to 40% makes those quiet beats OK; past 40% they
are Boo. Spells over 10 minutes count as slipped (unchanged). The first active beat after
reading is judged only on its active minutes, so extra quiet time isn't counted twice. Quiet-time fp is unchanged from phase 1.

**Break screen callout (Gamer only).** When a break is offered and during the break: the
stretch's judgment in big type (PERFECT! / GOOD / OK / BOO!) and "COMBO xN" (or "COMBO
BROKEN"). Nothing else.

**Grades.** A fixed bar every grade must clear:
- S+ (the AAA): accuracy 0.98+ AND full combo (no OK, no Boo). Same bar for a first period.
- S: 0.90+ with at most one Boo. A: 0.76+. B: 0.62+. C: 0.48+. D: 0.30+. Else F.
- With 3+ past periods at the same length (rounded to 30 min, last 30 of them), a percentile
  grade against your own form is also taken (S top 10%, A 55%+, B 25%+, C 8%+, D 2%+), and
  the grade is the LOWER of the two. Your own history can hold a grade down, never lift it.

**Best-of line** (same length only, local storage only). The biggest record actually beaten:
NEW BEST EVER > THIS YEAR > THIS MONTH > THIS WEEK (Mon-Sun) > TODAY. A window with no
earlier period can't be beaten (no "best today" for the day's first period); a tie isn't a
best; a first-ever period at a length is "First 2h on the board." Otherwise the line names
the nearest record to chase, e.g. "Today's best at 2h: B. Chase it!"

**Breaks.** PERFECT break: taken at the first offer, after enough work to earn it, and at
most 1 minute of computer use during the break: +250 fp. More than 1 minute is not Perfect.
Only when every break was perfect: "ALL BREAKS PERFECT!!" and
+50 on top. A non-perfect break gets words only ("Break done. Not a PERFECT, no bonus. The
next one's yours."), no fp.

`node tools/gamer-sim.js` prints grade and beat distributions per simulated persona.

## Surfaces
Popup upper-right Gamer corner (Gamer only); long block warning (Auto-Break + fp estimate); break tab
Gamer line; `period-done.html` (Gamer -> Budget later -> Stats, one part revealed at a time);
Options "Moods and breaks". Survey: drive, tease, drift, breaks, rhythm questions.

Tests: `tests/moods.test.js`, `tests/autopilot_glue.test.js`; real browser:
`lumi-cover-repro/gamer_e2e.py`.

## Check-ins (base Lumi)
Before: a check-in counted as a strike the moment it came due, Yes took that strike back,
and once the strike limit stood, the next due check-in skipped the question and started a
session. After: "Are you on track?" always shows. A strike is added only for No or no
response (a silent prompt dismissed after the follow-up time). Once more strikes than the
limit stand, that No or no response starts the session with the quiet interrupt. Yes adds
nothing and never starts a session, even on a site that is actually on track.

## "Ready to start?" (pre-session screen)
Shown only when Gamer or Budget is on and Zen is off, before a new session starts (popup
start, long block warning choice, Help me focus). Never for adding time to a running session,
never in plain Lumi. It shows the work length ("50 minutes of focus, then a 10-minute break"),
three choices with the last choice preselected, and a big Start button. Palette only.

| choice | quiet judged by next beat | quiet OK up to | beyond: Boo | can reach S+ |
|---|---|---|---|---|
| Mostly on screen | 25% of the stretch | 40% | yes | yes |
| Screen and paper | 50% | 65% | yes | no (top is S) |
| Mostly paper or offline | 75% | 90% | yes | no (top is S) |

Best-of records and grade history compare only within the same length and the same work
type. If a session was declared "Mostly on screen" but more than 30% of it was quiet, the
Gamer end screen adds: "Lots of paper time! Try 'Screen and paper' next round."
Sessions started without the screen (plain Lumi, Zen) count as on screen.

## Popup (December 17)
The popup keeps the pre-Gamer layout: 360px wide, same spacing. Zen is no longer in the
popup; it lives only in Settings under Moods (same behavior, including "Keep Autopilot").
With Gamer on, the upper-right corner across from the header shows the current judgment in
its color, then the combo ("PERFECT! x14", "GOOD! x3", "OK"), or "Start a combo!" before any
beat is judged. With no combo only the judgment shows, never "x0". fp is on the row below.
While the beat in progress is a Boo, the whole corner (fp too) hides until the next beat
starts; if a self-report turns that beat into an OK, it comes back right away. The corner
uses only the popup palette: PERFECT! cream, GOOD! sage, OK blue.

## Show Gamer end screen after X minutes
Settings > Moods: "Show Gamer end screen after [X] minutes", default 20. Blocks shorter than
X (Gamer on) get no Ready to start?, no combo in the corner, no end screen or grade, and no
gamerHistory or best-of record. They still earn fp (added to the running total) and still
show beat judgments and fp in the corner. If the length isn't known up front, the session
counts as short until X minutes have passed, then full Gamer from there (no Ready to start?
for that session, last work type).

## Focus rating and export
Settings > Moods: "Rate my focus after sessions" (off by default; a personal build can
default it on). When on, the end screen asks "How focused did that feel?" with 1-5 pills;
the rating is optional and saved on that session. "Export sessions (CSV)" downloads the
sessions and a per-day summary. Local only.

## Breaks settings
"Autopilot" checkbox. Off: a fixed rhythm, "[x] minutes work, [y] minutes break", with grey
text giving Autopilot's suggestion: the overall learned rhythm over all history, or the
survey starting rhythm marked as a starting point. Autopilot off means a fixed rhythm.
A saved "I'll take my breaks myself" choice moves to quiet Autopilot. Gamer/Budget need
Autopilot or a fixed rhythm. "When a break starts": leave audio alone, or mute tabs.
Lumi unmutes only tabs it muted. Pause media isn't offered: it would need the
optional <all_urls> access on every site. When a fixed rhythm is due, Lumi says
"Your scheduled break is now!"; Autopilot keeps the suggestion wording.
