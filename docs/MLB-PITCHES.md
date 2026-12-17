# Pitch-level history (Statcast, MLB 2015 on, Triple-A 2022 on)

Every pitch Baseball Savant has for MLB since 2015 and for Triple-A since 2022, kept private, and the season tables the
baseball model reads from it. Code: `mlb/src/fa_mlb/pitches.py`, `fa-mlb pitches`. Thread "Pull the pitch-level
history" (Session 6r, Dec 16 2026).

## Kyle's words
- Dec 10 2026, the data card "Pull MLB's free data in bulk for your personal model?": **"Pitch-level history too,
  private"**: a one-time pull of every pitch over a few nights, then daily, private, accepting that it is bulk in
  MLBAM's wording ("individual, non-commercial, non-bulk use") and that an IP block is the risk. `mlb/policy.json`
  `savant_pitch_level: "allowed"`.
- Dec 16 2026, the card "Run the pitch history pull on your PC overnight?": **"Pull it from the cloud instead"** (over
  the recommended "Yes, nightly on my PC"): the thread pulls it while it works, over a few days, into the project's
  private files. His PC is not used.

## What it pulls
- One request per game day: Savant's search CSV for that date (`type=details`), MLB regular season and postseason
  (`hfGT=R|PO|`), Triple-A regular season (the minors search, `hfLevel=AAA|`). Days come from the Stats API season
  schedule (one request per level and season): a day is asked for only if a game was played (Final, Game Over,
  Completed Early, or suspended part-way), so no request is spent on an off day.
- About 3,110 game days: MLB 2015-2026 about 2,300, Triple-A 2022-2026 about 800. Measured Dec 16: about 9-10 seconds
  a day, 4,000-5,000 pitches, 2.6-3 MB of CSV; about 0.4 MB a day once packed. Whole pull: about 8-9 hours of
  requests, about 1.3 GB kept.
- Polite: one request at a time through `PoliteClient` (its honest client name, its pause, retries only on 429 / 5xx /
  a dropped connection, one fetch-log line per request with the body's SHA-256). The CSV itself is not cached
  (`store=False`): the rows are kept once, as Parquet.
- Stops instead of pushing: a 403, or a 429 after the client's backoff, stops the whole run (`refused`); three failed
  days in a row stop it too. A body that is not Savant's CSV (an error page) or that is cut off is a failed day, never a
  stored one, and the next run asks for it again. The header alone is an empty day (2023-10-02: game 716404,
  Completed Early, has no pitches on Savant).
- Columns: all 119 as Savant gives them, with fixed types (`pitches.TYPES`) so every day's file has the same schema.
  Each file's metadata carries the fetch id, URL, time, the CSV's SHA-256 and `known_at` (the morning after the game,
  9 AM Eastern, inferred).

## Where it lives
- Working folder (the session's own disk): `data/mlb/pitches/level=<L>/season=<S>/<day>.parquet` and `manifest.jsonl`
  (every attempt). Gitignored.
- The store (the project's private files): `/mnt/project-files/mlb-pitches/level=<L>/season=<S>/pitches.parquet`, one
  file per level and season, ordered by game and pitch; `manifest.jsonl` (only days that are in the store);
  `derived/` (below). Never in git. `pack` writes each season file beside its target and renames it over, so a reader
  never sees half a file; a day pulled again replaces its rows.
- The pull packs into the store every 30 minutes and when it ends, so a session that ends early loses at most the days
  since the last pack. A new session starts from the store's manifest and asks only for the days still missing.
- Resumable and one at a time per working folder: a lock file (`pull.lock`, stale after 12 hours or once its process
  is gone, as after a cloud session restarts). A day is done once its file was
  written from a closed day (3+ days old, when Savant's corrections have settled); a day pulled while open is pulled
  once more later. A closed day with no rows twice is a day Savant has nothing for (an untracked Triple-A park in 2022).

## Commands (in `mlb/`)
```bash
.venv/bin/fa-mlb pitches pull [--minutes 600] [--until 07:00] [--max-requests N] [--levels MLB,AAA] [--seasons 2015-2026] [--build]
.venv/bin/fa-mlb pitches pack        # fold the working folder's days into the store now
.venv/bin/fa-mlb pitches status      # per level and season: days done of days with games, pitches, MB; hours left
.venv/bin/fa-mlb pitches build       # the season tables in the store's derived/
.venv/bin/fa-mlb pitches verify --level MLB --season 2025   # pitches per pitcher against Savant's own summary; games
```
`--no-store` (or no `/mnt/project-files`) keeps everything in the working folder. Two runs can share the store, each
with its own `--root` and its own levels or seasons (the store's `pack.lock` keeps their packs apart): the first pull,
Dec 16-17 2026, ran `--seasons 2021-2026` beside `--root ../data/mlb/pitches-b --levels MLB --seasons 2015-2020`, about
5 hours in all. Don't run more than two at once: the pause is per run, so each one is another steady request stream. In season, a run picks up the new
days (two schedule requests and one request a day per level); nothing runs it on a schedule yet.

## The season tables (`derived/`)
- `pitcher_season.parquet`: per pitcher, level and season: pitches, plate appearances, strikeouts, walks, intentional
  walks, hit batters, hits, home runs, swings, whiffs (swinging strikes, blocked, missed bunts), called strikes, zone
  (1-9) and out-of-zone (11-14) pitches, chases, zone swings and whiffs, first pitches and first-pitch strikes, balls
  in play by type, batted balls with an exit velocity, hard-hit (95+), barrels, exit velocity, expected wOBA on
  contact, wOBA, run expectancy, games, four-seam and sinker velocity, four-seam induced vertical break, extension.
- `pitch_type_season.parquet`: per pitcher, level, season and pitch type: count, velocity, spin, movement, extension,
  arm angle, swings, whiffs, called strikes, run expectancy.
- `batter_season.parquet`: the same counts from the hitter's side, with bat speed (2024 on).
Intentional balls, pitchouts and automatic balls and strikes (the pitch clock) are not pitches here.

## What it is for: pitcher rates v1
`studies/PREREG-pitcher-rates-v1.md` (committed and pushed Dec 16 before the study ran on the pulled pitches):
13 features from the pitches (swinging strikes, called strikes plus whiffs, zone, chase, first-pitch strikes, zone
contact, ground balls, air balls, barrels, hard-hit, expected wOBA on contact, fastball velocity and its trend), each a
deviation from its level-season average, weighted 3/2/1 over the last three seasons with Triple-A at 0.6 and shrunk
toward average; a weighted ridge regression per rate (strikeouts, walks, hit batters, home runs, earned runs per out)
on v0b's rates, age and the features (v1), against the same regression without the features (v1L) and v0b itself.
Rolling-origin test on 2024, 2025 and 2026; the decision rule is fixed in the pre-registration. Code:
`mlb/src/fa_mlb/pitch_features.py`, `mlb/studies/pitcher_rates_v1.py`; results in `mlb/studies/results/`.

### Result (run Dec 16 2026, about 6:35 PM PST, on the whole pull)
The pull ended at about 6:20 PM PST: 3,116 game days, about 11.7 million pitches, 1.2 GB. Every level and season
(MLB 2015-2026, Triple-A 2022-2026) matches Savant's own per-pitcher pitch totals exactly, and every played game is in.
Two runs shared the store for about 5 hours; the cloud session restarted twice and nothing was lost.

Points RMSE of the five rates (rate x actual outs), 1,842 test pitcher-seasons:

| Test season | v0b | v1L (no pitch data) | v1 (pitch features) |
| --- | --- | --- | --- |
| 2024 | 21.59 | 18.53 | 18.13 |
| 2025 | 20.89 | 19.38 | 18.83 |
| 2026 | 21.66 | 19.95 | 18.93 |
| Pooled | 21.38 | 19.30 | 18.64 |

Spearman of those points .455 (v0b), .568 (v1L), .602 (v1). Every rate improves; the most in earned runs (per-out RMSE
.0534 to .0466) and home runs (.0187 to .0169). Pitchers with no MLB innings in the last three seasons: 23.1 to 15.0.
With quality starts added (secondary): 37.3 to 34.4. Bias +1.2 points (v0b -1.8). By the rule, **v1 is adopted**:
`mlb/models/pitcher-rates.json` (fit on 2017-2026 without 2020, 5,361 pitcher-seasons), every number in
`mlb/studies/results/pitcher-rates-v1-2026-12-17.json`.

Where it applies: `pt.project` (what every `fa-mlb` tool reads) puts it on last, after the playing-time model, whose
quality feature was fit on v0b's rates; the studies keep v0b (`pitcher_model=None`). It needs the store's
`derived/pitcher_season.parquet`; where that is missing (a PC checkout) it uses v1L and says so.

What it changes for 2027 (values re-run beside the live ones, `/mnt/project-files/mlb-valuation/pitcher-rates-v1/`):
v1 pulls pitchers toward average, so the aces lose points (Skenes 375 to 346, Skubal 382 to 363, Yamamoto 356 to 324)
and back-end starters gain; starters with 60+ innings lose 3.5 points on average. Gwinnett's pitcher PAR 244 to 222
(Webb 63 to 46, Cole 53 to 41, Nick Martinez 24 to 0; Peterson, Roupp, Blanco up), hitters unchanged. Bid targets:
Sale $25.7M to $22.6M of 2027 value, Michael King $9.9M to $8.2M, Bednar unchanged, Luzardo up; each bid's yearly
salary in the list in force stays below the player's 2027 value. That list is not rewritten without Kyle's word.

## The batter side: hitter rates v1 (Dec 16-17 2026)
`batter_season.parquet` feeds 11 batter features (`pitch_features.BATTER_FEATURES`: whiff, chase, zone swing and
contact, ground-ball / fly-ball / pop-up shares, barrels, hard-hit, exit velocity, xwOBA on contact), shrunk toward the
level mean like the pitcher features. `studies/PREREG-hitter-rates-v1.md`: points RMSE of v0b's 14 batting rates 37.70,
v1L 35.91, v1 34.74 (tests 2024-26). Adopted through the end-to-end test (`PREREG-values-v3.md`, with the realized
replacement levels): `mlb/models/hitter-rates.json`, put on after the pitcher fit in `pt.project`. The whole values
rebuild: `docs/BASEBALL-VALUES.md`.
