# Gwinnett's pitching plan in season

Kyle, Dec 16 2026 (7:14 PM PST), on the coordinator's list of six baseball builds: "lets do all of them. take your
time and build them correct". Item 3: "Plan pitching starts in season. Find two-start weeks and streaming arms, built
on the new pitch data. It would plug into the lineups autopilot." Read only: the plan moves nothing. The lineup still
saves itself (tier auto, `docs/BASEBALL-LINEUPS.md`) and a pickup is still an `fa_bid` row for his Approve.

## What the league makes of a "two-start week"
The AAA league plays one- and two-day matchups, not weeks: Mon/Tue, Wed/Thu, Fri, Sat, Sun (CBA "Regular Season
Schedule"), daily lineups with SP and RP slots (the CBA says 2 SP; FODS's Lineup page footnote says 1: a question for
Justin, the plan uses the page's number), six starters at most on the 26-man, every pitcher listed at SP counted,
SP/RP too (the commissioner, Dec 29 2026; `countsAsSp`).
So what matters is the SP slot-days: each day, are there starts to fill the SP slots, and are good starts left on
the bench. The plan shows the Mon-Sun week's two-start pitchers too, because that is how MLB's rotations read.

In-season free agency is one-year deals by a 48-hour auction, the commissioner adds a winner by the next first pitch,
and a release costs 75% of the season's salary (CBA "Free Agency", "Releasing Players"). Day-to-day streaming does not
exist here: a free-agent starter is worth what he adds to Gwinnett's slots over the rest of the season, and his first
start for Gwinnett is no sooner than 3 days after the bid (`firstDayOffset`).

## The day (rides the lineup run)
`apps/worker/src/lib/gwinnett.ts` (`runGwinnettLineup`) reads MLB in one `fetchJsonsInBrowser` connection; the plan
adds two public reads to it (no Browserless unit more):
- the 30 clubs' batting this season against left- and right-handed pitchers (`mlbTeamSplitsUrl`, every run): the
  opponent part of each start's value;
- the schedule from 21 days back to 8 ahead with probables and venues (`mlbStartsScheduleUrl`, mornings): the rotations
  and the week.
Each morning the plan is saved as the `gwinnett-pitching` snapshot (the site's Lineup tab, under the lineup); on the
pickups weekday (Monday, `pickups.weekday`) one info push lists the week by matchup period, the two-start pitchers,
the SP slots left empty and the best free-agent starter. The lineup's own start values carry the same matchup term
("probable starter at COL, matchup -1.2").

## The plan (`@fa/planner/mlb-pitching`)
- **A start's value**: the pitcher's points per start from the day rates (`leagues/baseball/day-rates-2027.json`)
  plus the matchup term when the study adopted one (`contextTerm`: Σ coefficient × feature, the features as the study
  built them). With no adopted term every start is worth the pitcher's own points per start, and the opponent and park
  are shown only.
- **The starts to come** (`projectStarts`): MLB's announced probables first (weighted by how often an announced
  probable started), then each club's rotation carried forward: its five most recent distinct starters within its
  last 15 games; the next game goes to the member whose last start is oldest, skipping one with fewer than 4 days of
  rest; a pitcher MLB has off an active roster (IL, minors: the call-ups' read) is never projected. A projected start
  is weighted by the rule's hit rate at that many days ahead (measured 2024-2026 in the study).
- **A reliever named as the starter** (an opener, a spot start): when MLB announces a pitcher whose rates are a
  reliever's, the week plan values that day as the day's lineup does: a start at the replacement starter's rate, never
  less than his bullpen day, with no matchup term. A start the plan only projected is never given to a reliever.
- **The slots** (`fillPitcherSlots`): SP-only pitchers ≤ the SP slots, RP-only ≤ the RP slots, all ≤ both: a
  transversal matroid, so taking players by value whenever the set still fits is exact (a property test checks it
  against every subset). A day's number is the expected points of the slots over which starts happen (`expectedDay`:
  every combination of the day's uncertain starts, ten at most).
- **The week** (`planPitchingWeek`): 8 days from today, by day and matchup period: each start's slot (SP, RP or bench),
  SP slots expected empty, starts expected on the bench, each starter's starts (two-start pitchers).
- **A pitcher's worth to Gwinnett** (`slotAwareGain`): the typical day's expected slot points with him less without
  him, times the days left. Room comes from the active pitcher whose loss costs least; a starter FODS would count as a
  seventh must replace one it counts. The Monday pickups (`pickupIdeas` `pitcherGain`) value pitchers this way instead
  of "points over the fifth starter". Only a free agent FODS lists at SP, with a start rate and at least three
  quarters of the weakest active starter's points, is priced against the slots (audit P-11); a weaker one adds nothing,
  a reliever goes by the fourth-reliever rule. The prices are made before the FODS browser opens, on the last stored
  Lineup page, and stand when the morning's page has the same pitchers.
- **Free-agent starters** (`streamerIdeas`): starters in the week not on Gwinnett and, once the desk has read all 30
  rosters, on no AAA roster (before that: the values file's free agents), ranked by the season's gain; their starts
  from the first day they could pitch for Gwinnett and what they add to the week's slots from then.

## The matchup study (pre-registered: `mlb/studies/PREREG-pitching-matchups-v1.md`, committed 07b297e before any run)
Every MLB regular-season start 2015-2026 from MLB's day lines (`fa-mlb matchups pull`, kept in
`/mnt/project-files/mlb-pitching/`, never git), joined to the pitch store (`docs/MLB-PITCHES.md`) for the game, the
opponent, home or away and the pitcher's hand. Points by FODS's rule reading. The context features, as of the start's
day: the opponent's wOBA and strikeout rate against the starter's hand (this season plus 0.3 of last, shrunk to the
league and the hand split to the club), the park's over the three seasons before (against its home club's road
games, shrunk), home or away. Arms: B0 (the pitcher's own shrunk points per start, E), M1 (+ park, home), M2
(+ opponent). Test seasons 2024, 2025, 2026, rolling origin. An arm is adopted only if pooled ΔMSE > 2 SE, RMSE lower
in 2 of 3 seasons and same-day picks better on average.

**Result (run Wed Dec 16 2026, about 8 PM PST; `mlb/studies/results/pitching-matchups-v1-2026-12-17.json`, dated in UTC): M2 adopted.** The checks
passed first: every start joined (100% each season, 55,244 starts), the pitch store's 2025 team PA, strikeouts and home
runs equal MLB's exactly, points equal `scoring.py`'s on 500 lines.

| Test season | B0 RMSE | M1 RMSE | M2 RMSE |
| --- | --- | --- | --- |
| 2024 | 7.365 | 7.337 | 7.297 |
| 2025 | 7.260 | 7.262 | 7.232 |
| 2026 | 7.076 | 7.059 | 7.054 |
| Pooled | 7.235 | 7.220 | 7.195 |

M2 against B0: pooled ΔMSE 0.568 (bootstrap SE 0.106, z 5.4), lower RMSE in all three seasons, and on days the two
order two starts differently M2's pick scored 0.58 points more (0.68 among starters below the day's median, the
streaming class); Spearman .285 → .301. M1 passed too (z 2.6, 2 of 3 seasons) but M2 comes first by the rule. The
calibration holds across the term's deciles (predicted 7.7 → 10.8, actual 8.2 → 10.8).

The refit on 2016-2026 (48,590 starts; `mlb/models/pitching-matchups.json`), points per unit of each centered feature:
park wOBA -12.86, park K +1.96, home +1.04 (so ±0.52 home or away), opponent wOBA -13.08, opponent K +3.13. In
points: Coors Field costs a starter about 0.9, T-Mobile Park adds about 0.9, an opponent 10% better than the league by
wOBA against his hand costs about 1.3. The term's spread is small next to a start's noise (SD 0.89 points; 5th-95th
percentile -1.4 to +1.5; a start's points have an SD of about 7.4): it orders close calls, it does not turn a bad
pitcher into a start.

**The rotation rule** (the planner's days past the announced probables): it names the starter of the club's next game
70% of the time, 68% for games 2-5 ahead, 53-54% for games 6-7; by days ahead 70% (today), 68% (2-5 days), 61%, 54%,
53% (6-8 days). An announced probable started 99.9% of the time, but that is MLB's final probable after the season,
not one announced days before. These rates weight the plan's starts.

**What it shows on a real week** (Gwinnett's roster as of Dec 11 on MLB's Jul 20-26 2026, the 2026 batting): six
starts (Martinez twice), from Webb vs LAA +2.0 to Roupp at KC -1.2. With the CBA's 2 SP slots a day, 8 of the 14 SP
slot-days have no start; with FODS's 1, 2 of 7. That is why a free-agent starter's season gain is large at 2 slots and
why Justin's answer on the SP count matters.

## The matchup file (`fixtures/models/mlb-matchups-2027.json`, `fa-mlb matchups file`)
What the worker reads (`leagues/baseball/lineups.json` `pitching.matchupsPath`): the adopted arm and its coefficients
(`mlb/models/pitching-matchups.json`, else arm "none"), last season's batting by club and pitcher hand and the
league's (the counts in the study's order), park features by MLB venue id over the three seasons before, pitchers'
throwing hands (MLB 2024-2026, Triple-A 2025-2026), and the rotation weights from the study. The TS features equal
the study's from the same counts (`fixtures/baseball/mlb/matchup-parity.json`, checked on both sides). Rebuild it in
March, after any new pull: `cd mlb && .venv/bin/fa-mlb matchups file --season 2027`, then a Deploy jobs (the worker
reads it from the bundle).

## Config (`leagues/baseball/lineups.json` `pitching`)
`matchupsPath`, `lookbackDays` 21 (games read back for the rotations), `horizonDays` 8, `firstDayOffset` 3,
`streamers` 5. Without the block, or when the file does not load, the lineup runs as before (a warning in the log).

## Not done here
- The day rates (`leagues/baseball/day-rates-2027.json`, Dec 11) predate the playing-time model v1 and pitcher rates
  v1: rerun `pnpm baseball:rates` once the values are rebuilt, before Opening Day.
- A probable's hit rate is measured from MLB's schedule as it stands after the season (the final probable), so it
  overstates how often a probable announced days ahead starts; the morning run reads the probables of that morning.
- No bid is ever sent from the plan: the Monday pickups propose it, Kyle approves it.

## Files
`packages/planner/src/mlb/pitching.ts` (the plan), `packages/ingest/src/mlb/team-stats.ts` (team splits),
`packages/ingest/src/mlb/schedule.ts` (`mlbStartsScheduleUrl`, `parseMlbGames`, a TeamDay's `starts`),
`apps/worker/src/lib/gwinnett-pitching.ts` (the worker's part), `apps/web/components/GwinnettPitching.tsx` (the site),
`mlb/src/fa_mlb/starts.py` (day lines and schedules), `mlb/src/fa_mlb/matchups.py` (features, E, the file),
`mlb/studies/pitching_matchups_v1.py` (the study), `mlb/studies/results/pitching-matchups-v1-*.json` (its result).
