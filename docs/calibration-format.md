# Calibration file (`lumi-calibration/1`)

Settings → **Load calibration file** reads a JSON file. **Export profile** writes the same format. The import shows a preview and does not change anything until you choose **Add to your profile**.

```json
{
  "format": "lumi-calibration/1",
  "name": "Your profile",
  "created": "2026-10-23T18:00:00.000Z",
  "status": "draft",
  "cutoffs": {
    "light": { "close": 0.14, "leave": 0.06, "margin": 0.06 },
    "balanced": { "close": 0.47, "leave": 0.2, "margin": 0.04 },
    "thorough": { "close": 0.8, "clearNo": 0.7 }
  },
  "distractionSites": ["9gag.com"],
  "focusSites": ["notes.example"],
  "exceptions": ["music.youtube.com"],
  "distractionTerms": { "zither": 8, "quilting": 8 },
  "focusTerms": { "lecture": 6, "homework": 6 },
  "lumiOpinion": ["letterboxd.com"]
}
```

`docs/calibration-prompt.md` is a prompt you can give your own agent so it builds this file from a local copy of Firefox history. The file holds hosts and word weights only. It does not hold full URLs, page titles, or visit times.

## Fields

| Field | Meaning |
|---|---|
| `format` | Must be exactly `lumi-calibration/1`. Any other version is rejected. |
| `name` | A short label, shown in the preview. Export always writes `Your profile`. |
| `created` | An ISO-8601 date, such as `2026-10-23T18:00:00.000Z`. |
| `status` | Optional. `draft` or `final`. The preview shows it. A missing status is fine. Export does not write it. |
| `cutoffs` | Optional. `light` and `balanced` each take `close`, `leave`, and `margin`. `thorough` takes `close` and `clearNo`. Numbers are greater than 0 and at most 1. The preview says import does not change the lines a watch uses. Export does not write it. |
| `distractionSites` | Hostnames to add to the watch list. |
| `focusSites` | Hostnames that train the focused-work profile. |
| `exceptions` | Hostnames a session should not close. |
| `distractionTerms` | Lowercase word → positive weight, added to the distraction profile. |
| `focusTerms` | Lowercase word → positive weight, added to the focused-work profile. |
| `lumiOpinion` | Optional. Hostnames Lumi has called distracting. A schemeless `host/path` such as `youtube.com/watch` is kept. A full URL is reduced to its host. An empty list is valid and does not clear hosts already stored. Hosts on the calm list are skipped and named in the preview. |

Every field except `status`, `cutoffs`, and `lumiOpinion` is required. `status`, when present, is only `draft` or `final`. `cutoffs`, when present, uses only the keys above. `lumiOpinion`, when present, is a list of hostnames. Any other unknown field is rejected. Lists are hostnames (a full URL is reduced to its host, and `www.` is removed). A value that is not a hostname is rejected. Word keys are lowercase tokens of 2 to 40 letters or digits. Weights are numbers greater than 0 and at most 1000. The checker stores the stemmed form (`stories` becomes `story`, a trailing `s` is dropped). Filler words from the built-in stop list are ignored.

At most 500 hosts per list, and 400 words per side.

## What the import does

The merge only adds.

- Distraction sites join the watch list. A session that is already running learns those sites immediately. A site already on the list stays once.
- Focus sites are remembered on the focused-work profile. The words in the hostname are folded in as focus weights. While that host is not on the watch list, the similarity check treats it as focus (the safe score is at least 0.5). A clearly distracting title can still close. If the same host is also a distraction site, the watch list wins and the tab can close.
- Focus words and distraction words are added to the weights already learned. They are not a replacement. An imported word counts as confirmed. A page still needs two of those words before the learned bag can close it, and a generic title word is skipped. A focus word on the same page pulls the other way, and a close still needs the distraction score ahead by the usual margin.
- The import stores short embedding examples for each site name (dots and hyphens become spaces). A single word is not stored as its own example. It does not store page text, and it does not store embedding vectors. Balanced compares a new page with those site phrases plus the category descriptions in `profile.json`. Light uses the word weights directly.
- A `cutoffs` block is shown in the preview and is not copied onto the profile. The lines a watch uses stay the named constants in `extension/profile.json`.
- `lumiOpinion` hosts are added to Lumi's Opinion. A host already there stays once. A host on the calm list is skipped. An empty list adds nothing and does not clear the list you already have.
- Exceptions are saved for the next session. A session that is already running keeps the exceptions it started with, so the current window does not shrink. The quiet-moment page can still keep one exact page immediately. See the README.

Nothing is removed. Reset distraction profile clears the learned weights and focus sites. It does not clear the watch list.

## The calm list

School, reference, localhost, and the other built-in calm hosts live in `extension/profile.json` under `allowSuffixes`. The import does not add to that list, remove from it, or rewrite the file.

A distraction site that is already on the calm list is skipped. The preview names it and says the calm list itself is not changed. Putting that host in `exceptions` or `focusSites` does not edit the calm list either.

## Export

Export writes the watch list, the saved exceptions, the focus hosts, the learned word weights, and `lumiOpinion` (an empty list when there are no entries). It uses the name `Your profile` and the time of export. It does not write the calm list, centroids, raw page text, or browsing history.
