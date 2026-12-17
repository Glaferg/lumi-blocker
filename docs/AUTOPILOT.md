# Lumi Autopilot: break timing and fp (design notes, prototype)

Status: prototype on branch `autopilot-dev`. Off by default, set in Options → Developer Settings → "Lumi Autopilot (preview)". Everything runs in the browser on this computer; nothing is sent anywhere.

Code: `extension/autopilot-logic.js` (pure rules), `extension/autopilot.js` (background glue), `extension/autopilot-break.*` (loud break tab), `extension/popup-autopilot.js` (quiet mode's pause card), `tools/autopilot-sim.js` (simulator), tests in `tests/autopilot*.test.js`.

## The algorithm in plain words

**Starting rhythm.** The setup question "How long before your mind starts to drift?" picks 25/5 (20–30 min), 50/10 (30–60 min) or 90/20 (an hour or more). Nothing moves until there are at least 10 finished stretches spread over at least 10 different days, which is about two weeks of use.

**What a fade is.** In a finished stretch, focus "faded" at the first point where two distraction attempts come close together. "Close" means within a quarter of that person's usual gap between attempts while focused, kept between 3 and 8 minutes. The fade is placed one gap before the first of the two attempts, because the slip starts before the attempts show it. Check-ins are ground truth. "Not on track" marks a fade at that minute, and "on track" cancels any earlier cluster. A stretch with no fade counts as "still fine up to here".

**Learning the rhythm.** Lumi takes the last 40 stretches plus the starting rhythm, which counts as 6 stretches spread from 0.8× to 1.25×. It then finds the minute by which 30% of stretches have faded, using a Kaplan–Meier estimate so that "still fine" stretches count correctly. The work target moves toward that minute by at most 8% per stretch, and stays between 15 and 120 minutes. If no fade is ever seen up to the target, it tries 10% later. That is how it finds people who can go longer. Each time of day (morning, afternoon, evening, night) gets its own target once it has 5 stretches, and leans on the overall target with a weight of 3. Rest stays at the starting rest/work ratio, from 5 to 20 minutes. A fixed rhythm (n on / y off) never adapts.

**When a break is suggested.**
- When the stretch reaches the work target ("due").
- Earlier, if attempts bunch up after at least 60% of the target and at least 15 minutes ("fading").
- After a skip, it asks again after max(10 min, 30% of the target), and at most three times per stretch.

**fp.**
- **Work:** 20 fp for each fully useful minute. The rate starts at 60% and climbs to 100% when the break is due. After that it tapers: 15% + 85% × e^(−overtime / (0.33 × work)).
- **Distractions:** an attempt drops the rate to 30%, and it recovers over 5 minutes.
- **Idle gaps:** short gaps of 10 minutes or less, with the person back afterwards (reading, writing on paper), earn half rate, and at most 25% of a stretch. Longer idle earns nothing and counts as a break.
- **Breaks:** a break earns 20 fp per minute away, capped at the planned rest. It earns only after at least half the work target. Away for at least 70% of the rest is a real break and resets the rhythm clock. A shorter one resets it partly, so the taper carries on.
- **Skips and check-ins:** skipping costs nothing directly, and check-in answers never change fp, so honesty is never punished.
- **Budget:** fp ÷ 20 = an estimate of the minutes of work actually done.

## Simulator results (5 seeds × 6 weeks per persona, synthetic people)

Personas:
- **steady:** drifts at about 70 min.
- **earlyDrift:** about 24 min.
- **grinder:** about 45 min, and skips most breaks.
- **mornEven:** 25 min in the morning, 65 in the evening.
- **inconsistent:** about 40 min, with a wide spread and irregular days.
- **pomodoro:** about 27 min.
- **paperReader:** about 55 min, with lots of short idle reading.
- **growing:** goes from 30 to 55 min over the weeks.

How to read the columns:
- **"own":** the persona's own habits, which means taking some breaks early and most once tired.
- **"always-break" / "never-break":** the same person with a different policy.
- **"too early":** a suggestion before 70% of that stretch's real drift point.
- **"late first":** the first suggestion came more than 10 minutes after the fade.
- **"fixed rhythm":** the same person with no adaptation.

| persona | fp/h own | fp/h always-break | fp/h never-break | useful min/h own / break / never | suggestions/h | too early | late first | fixed-rhythm too early / late | Budget estimate ÷ useful minutes |
|---|---|---|---|---|---|---|---|---|---|
| steady | 821 | 904 | 479 | 49.7 / 51.4 / 34.1 | 1.09 | 12.8% | 8.9% | 24.5% / 3.1% | 0.71 |
| earlyDrift | 815 | 864 | 415 | 47.6 / 48.2 / 28.8 | 1.74 | 2.0% | 22.6% | 0.0% / 73.2% | 0.71 |
| grinder | 467 | 889 | 389 | 28.1 / 46.3 / 23.6 | 0.98 | 2.5% | 40.2% | 0.0% / 90.6% | 0.78 |
| mornEven | 812 | 888 | 469 | 48.8 / 49.1 / 32.5 | 1.43 | 11.1% | 16.7% | 11.0% / 42.5% | 0.7 |
| inconsistent | 735 | 848 | 533 | 48.6 / 49.5 / 41 | 1.55 | 25.1% | 25.1% | 10.0% / 44.0% | 0.67 |
| pomodoro | 851 | 897 | 319 | 49.7 / 49.3 / 24.7 | 2.08 | 2.4% | 6.2% | 3.9% / 4.7% | 0.71 |
| paperReader | 610 | 637 | 396 | 49 / 50 / 33.9 | 0.92 | 3.3% | 28.0% | 6.3% / 15.6% | 0.54 |
| growing | 828 | 905 | 357 | 50.2 / 50.2 / 30.2 | 1.7 | 11.5% | 6.7% | 44.3% / 1.8% | 0.7 |

| persona | time of day | true drift | target wk1 | wk2 | wk4 | wk6 |
|---|---|---|---|---|---|---|
| steady | afternoon | 70 | 50 | 55.7 | 60.8 | 65.4 |
| earlyDrift | morning | 24 | 50 | 37.2 | 28.2 | 26.4 |
| earlyDrift | evening | 24 | 50 | 34.1 | 28.5 | 28.6 |
| grinder | evening | 45 | 90 | 71 | 41.4 | 43.9 |
| mornEven | morning | 25 | 50 | 38.3 | 29.5 | 29.6 |
| mornEven | evening | 65 | 50 | 46.9 | 51.3 | 53.6 |
| inconsistent | morning | 40 | 50 | 50 | 34.5 | 36 |
| inconsistent | afternoon | 40 | 50 | 49.3 | 31.7 | 31.5 |
| inconsistent | night | 40 | 50 | 48.6 | 38.5 | 36.4 |
| pomodoro | afternoon | 27 | 25 | 27.5 | 29 | 29.1 |
| paperReader | afternoon | 55 | 50 | 53.3 | 64.1 | 61.8 |
| growing | afternoon | 30→55 | 25 | 30.5 | 39.1 | 50.3 |

Adversaries (fp, work 50 / rest 10): {"idlerHour":0,"idleFarmHour":128,"breakFarmHour":381,"longBreak110min":996,"honestHour":996,"grindHour":957,"grind3h":1475,"rhythm3h":2988}

What this shows:
- **Rhythm beats grinding** for every persona. Always taking breaks earns 637–905 fp/h, against 319–548 fp/h for never breaking. The persona's own mix falls in between. fp also follows real usefulness: never breaking gives 24–41 useful minutes per hour, against 48–51 with breaks.
- **Adaptation converges.** Six weeks in, targets sit near 0.9× the real drift point (the goal is a break a little before the fade):
  - steady 65 (real 70)
  - earlyDrift 26–29 (24)
  - grinder 44 (45, starting from 90)
  - mornEven 30 morning / 54 evening (25 / 65)
  - pomodoro 29 (27)
  - paperReader 62 (55)
  - growing 50 (55 by the end; it trails a moving target)
- **Learning helps against a fixed rhythm.**
  - Late first suggestions drop from 73% to 23% (earlyDrift), 91% to 40% (grinder), 43% to 17% (mornEven) and 44% to 25% (inconsistent).
  - Too-early suggestions drop from 24.5% to 12.8% (steady) and 44% to 12% (growing).
  - The cost is that inconsistent gets more too-early suggestions (10% to 25%). With a 0.45 spread, no rhythm fits every stretch.
- **It doesn't nag.** It makes 0.9–2.1 suggestions per hour of study, and too-early suggestions stay at 2–13% for most personas.
- **It's hard to game** (work 50 / rest 10):
  - An idle hour earns 0 fp.
  - Farming idle credit (1 minute active, 9 idle) earns 128 fp/h.
  - Farming breaks (10 on / 10 off) earns 381 fp/h.
  - A 60-minute break earns the same as a 10-minute one.
  - An honest hour earns 996 fp, against 957 for one nonstop hour. Over three hours it's 2988 with a rhythm against 1475 nonstop.
- **With little data it stays put.** In week 1 every target equals the starting rhythm.
- **Budget's estimate** runs at 0.67–0.79 of the true useful minutes, because of the ramp and the distraction dips (0.54 for the paper reader). Budget should calibrate this ratio, or show "focused minutes" rather than raw minutes.

How the parameters were picked: I ran a grid search over the quantile, time-of-day weight, step size, cluster gap and fade lead, on separate seeds (11–13). The objective was: error from 0.9 × the real drift point, plus 1.5 × the too-early share, plus 0.5 × the late share. Requiring 3 attempts in a cluster was worse than 2. Bucket windows per time of day fixed an unstable evening estimate.

## Known limits and open questions
- Lumi sees only the browser. Paper study looks idle. It earns half rate in short gaps, and a long gap is treated as a break.
- A mouse jiggler looks like work. fp is a number people compete against themselves with, so this is accepted.
- In this prototype, blocking keeps running during a break.
- Idle detection uses `browser.idle` (60-second threshold). The Mac helper's system idle time isn't wired in yet.
- The simulated people are made up. Real data should retune `quantile`, `clusterGapFactor` and `fadeLead`.
