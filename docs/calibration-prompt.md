# Calibration prompt

Paste the prompt below into an agent on your own computer. It should read a copy of your Firefox history and write `lumi-calibration.json`. The wording is the whole prompt.

```
You're helping me calibrate Lumi Tab Bridge, a Firefox focus extension, for focus and distraction detection. Use only my local Firefox history, keep everything on my computer, and never send history anywhere.
1. Find my Firefox profile's places.sqlite (macOS: ~/Library/Application Support/Firefox/Profiles/*/places.sqlite; Windows: %APPDATA%\Mozilla\Firefox\Profiles\*\places.sqlite; Linux: ~/.mozilla/firefox/*/places.sqlite). Copy it (plus any -wal file) to a temp folder and read only the copy. Never modify the original.
2. Read moz_places joined with moz_historyvisits: url, title, visit times. Group by hostname.
3. For each hostname, work out visit count, total visits, late-night share (11pm to 5am), and how often it shows up in long uninterrupted chains of visits on the same or similar sites.
4. Sort each hostname into one category: focus (school, work, reference, docs, coding, research), distraction (social feeds, memes, fanfiction, webcomics, video binging, AI character chat, fan art, gaming news), neutral (banking, shopping, email, maps, utilities), or unsure. Judge by hostname and page titles. Search pages are judged by their query text.
5. Show me the top 40 distraction and top 40 focus hostnames, each with a one-line reason, and let me move any between lists before you write the file.
6. Build word-frequency profiles from page titles only, with common filler words removed: the top 150 weighted terms for distraction and the top 150 for focus.
7. Write lumi-calibration.json in the lumi-calibration/1 format, containing only the aggregated results, never full URLs, raw titles or timestamps.
8. Delete the temp copy of the history and tell me where the JSON was saved.
Be gentle in how you describe my habits: no judgment and no usage-time totals.
```

The file format is `docs/calibration-format.md`. In Lumi Focus, open settings and choose Load calibration file. You get a preview before anything is added.
