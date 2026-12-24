# Baseball model v5, batch 2: in-season updates, Double-A, spring playing time (all three adopted)

Kyle, Dec 23 2026, in the thread "Improve the baseball projection model": the deep dive
(https://claude.ai/artifact/GpNSxDLRt8MaMoCoa3k1gH) and his card at 12:31 PM PST, "All of it, values first": batch 1
(fixes 1-4, `docs/BASEBALL-MODEL-V4.md`), then fixes 5-7 before Opening Day, each tested first. This is batch 2.

## The test

`mlb/studies/PREREG-model-v5.md`, committed before any of its code (574363e, Dec 23 1:35 PM PST). Baseline B1 = the
build batch 1 leaves (projection v0b, playing time v1, pitcher and hitter rates v1, quality starts v1, replacement from
realized seasons, the later-season aging curves). Seasons 2018-2026 without 2020, each made from what was known before
it; test seasons 2023-2026. The stages run in order, each against what the one before it left. Harness
`mlb/studies/model_v5.py` (`--stages 5,6,7`, cache `FA_MLB_V5_CACHE`, batch 1's cache read too); numbers
`mlb/studies/results/model-v5-2026-12-23.json`.

## Results

| Stage | Measure | Before | After | Seasons won | Decision |
|---|---|---|---|---|---|
| 5. Rest-of-season rates in season (ROS1) | ROS points RMSE, 22,869 player-checkpoints | 19.001 | 18.654 | 2023, 2025, 2026 | **adopted** |
| 6. Double-A, add only (AA1), vs B1 | pooled points / PAR RMSE, 18,797 player-seasons | 53.358 / 23.791 | 53.166 / 23.765 | all four | passed |
| 6. Double-A in every record (AA2), vs AA1 | the same | 53.166 / 23.765 | 53.135 / 23.753 | 2023-2025 | **adopted** |
| 7. Spring rosters and injured list (SP1), vs AA2 | the same | 53.135 / 23.753 | 52.085 / 23.605 | all four | **adopted** |

- **Stage 5.** On the 1st of May through September, each player's preseason rate (batting points per PA; pitchers'
  core points per out, no quality starts) is blended with his season so far: (p0·K + points so far) / (K + PA or outs
  so far). K walk-forward per season, then on all seasons: hitters 850 PA, starters 290 outs, relievers 110 outs
  (`mlb/models/ros-v1.json`). Hitters gain little (-0.3%), starters -3.9%, relievers -6.7%; the gain grows through the
  season (May -0.8%, August -3.6%). 2024 was a little worse (18.850 → 18.885), within the rule.
- **Stage 6.** A Double-A season counts at 0.36 of an MLB one, each stat times the chained Triple-A/Double-A and
  MLB/Triple-A ratios, regressed toward the translated Double-A average; playing time refitted with three more
  features (Double-A PA or outs one, two and three seasons back, each with its hinge); the two rate fits refitted on
  those records. The test population is B1's players plus the Double-A-only ones (B1 counts them at 0): 4,975
  added rows in the test seasons, 282 of whom reached MLB. AA1 beat B1 in every season and group, the later seasons
  1.3-1.6% better; AA2 beat AA1 again (later seasons 0.3-1.1% better, the 0.5% guard on them held). The gain is small:
  among the added players the ranking is weak (top 100 Spearman 0.24).
- **International players** (fix 6's second half) were not built: the Stats API has no NPB or KBO lines and NPB's
  terms forbid secondary use. The pre-registration says so.
- **Stage 7.** Seven days before the regular season: the 40-man rosters that day replace the Dec 1 ones, a spring
  UCL placement sets `elbow`, and two new features say whether the player is on the injured list then (any, 60-day).
  Every playing-time arm refitted walk-forward on AA2's rows. The largest gain of the batch: points -2.0%, every season
  and group better (starters -2.6%, relievers -3.2%). Each row reads the spring of the first season it projects (also
  for the 2- and 3-season arms); 2020's "spring" is its July camp, as the rule's date gives.

## What is live after the merge

- **Double-A, now.** `mlb/models/pt-aa-v1.json`, `pitcher-rates-aa.json`, `hitter-rates-aa.json` (written by
  `studies/model_v5.py --write-aa`). The tools load Double-A lines (`pt.levels()`, sport 12) and `pt.project` puts them
  in every record with these three files. `FA_MLB_AA=off` gives batch 1's build back. The values summary's
  `playing_time` says which ran (`pt-aa-v1`).
- **Spring, from Mar 18 2027.** `mlb/models/pt-spring-v1.json` (`--write-spring`). `pt.model_for` uses it once
  `pt.load_spring` finds the season's spring facts: MLB has the 2027 season starting Mar 24, so the facts are read on
  Mar 17 and used from Mar 18. Before that, Double-A's model. `FA_MLB_SPRING=off` keeps Double-A's.
- **In-season updates, on from Opening Day** (Kyle's card, Dec 24 2026: "Merge, on for Opening Day").
  `leagues/baseball/lineups.json` `inSeason` (`on: true`, `k` = ros-v1's). When on, Gwinnett's lineup run reads MLB's season stats (hitting and pitching, two more JSON reads
  in its one MLB connection) after Opening Day and moves each player's day rate by the blend
  (`@fa/planner/mlb-lineup` `inSeasonRates`); a failed read warns and the lineup saves on the preseason rates. It needs
  the preseason rate in the day-rates file (`preRate`, `preUnit`), which only a rebuilt file has: the day rates are rebuilt on Mar 18 2027 (the same card), the first day with the
  spring facts.
- **The values table** has five more columns (`bat_per_pa`, `core_per_out`, `pts_per_pa`, `pts_per_out`,
  `outs_per_start`), unrounded; a player the playing time leaves at 0 gets them from a nominal line, so a call-up has a
  rate. `pnpm baseball:rates` reads them.

## What it changes (2027, Dec 10 rosters; side-by-side tables in each tool's `model-v5/` folder)

- **Values** (`/mnt/project-files/mlb-model-v5/values-aa/`): 6,066 rows (5,150 before), $157,683 a PAR ($158,124).
  The new rows are unrostered Double-A players (298 with PAR above 0, Leo De Vries the highest at 24.7). Rostered
  prospects with Double-A time, listed before without a projection, move most: Cristofer Torin (Durham) 0 → 44.8 PAR, Jefferson Rojas 0 → 41.2, Jesus Baez 0 → 40.5, Jesus Made 0 → 37.1, Franklin Arias 42.2 → 67.2; Cooper Hjerpe
  23.1 → 0, Robby Snelling 48.3 → 31.3, Cole Carrigg 105.1 → 89.9. Gwinnett moves a few points: Holliday 118.6 → 121.2,
  Cole 79.8 → 75.1, Woodruff 15.5 → 21.6, Nunez 26.2 → 30.7, Spence 23.6 → 27.4.
- **Bids:** the same plan, prices about 1% lower (Sale 2y $14.10M → $13.96M a year, walk-away $21.01M → $20.76M).
  The bid list in force is not rewritten.
- **Money:** the same releases, extensions and restructures; Holliday's extension price $13.67M → $14.39M; Woodruff's
  release gives up $10.0M of value instead of $7.9M (it still saves $68.9M). Gwinnett 1,647.5 → 1,649.7 PAR in 2027,
  Jacksonville 1,580.1 → 1,592.2.
- **Roster plan** (`fa-mlb spring`): the planned 26 scores 5,632 → 5,651 points.
- **Trade finder:** the package changes (Webb to Columbus and Lukes with Spence to Norfolk in place of Musgrove and
  Winker); the offer sheet in force is not rewritten.
- **Prospect board:** nearly unchanged (its values come from the prospect model; Gwinnett's farm $130.2M → $129.9M,
  28th).
- **Day rates** (`/mnt/project-files/mlb-model-v5/day-rates-2027.json`, Gwinnett's side by side in
  `day-rates-gwinnett-compare.csv`): 4,899 players (3,520 in force, all but one kept), on today's playing time and
  rates. Aces lower per start (Webb 11.72 → 10.90, Cole 11.29 → 10.33, N. Martinez 10.65 → 8.57), most hitters' start
  shares lower than Marcel's were (Muncy .763 → .620, Diaz .894 → .757), Holliday 2.72 → 2.92 a start. The file in
  force (Dec 11, on Marcel's playing time) stays until Mar 18 2027, the first day with the spring facts, when it is
  rebuilt (Kyle's card, Dec 24 2026: "Merge, on for Opening Day") and deployed before Mar 24.

## After batch 2: reliever roles (RR1), Dec 24 2026, not adopted

Kyle's card of Dec 24 2026 (10:36 AM PST, "What should I build next?"): "Reliever roles", fix 8 of the deep dive
(saves were 12.8 of relievers' 23.8 points RMSE). Pre-registered in `mlb/studies/PREREG-reliever-roles.md` (b2e2f86,
before any code): four rates per relief appearance (saves, holds, blown saves, inherited runners stranded), each a
Poisson tree model on Marcel's rates, last season's rates (all of it and from Aug 1), the bullpen order on the 40-man
that names him on the as-of day, a move and free agency, fitted walk-forward on 2016-2026 (not 2020) and put in the
build's rates at the same playing time. Two frames, each decided on its own: winter (as-of Dec 1, against AA2) and
spring (the spring day, against SP1). The gate is stage 6's four rules.

| Points RMSE 2023-26 (PAR) | baseline | role rates | 2023 PAR | 2024 | 2025 | 2026 | relievers' PAR |
|---|---|---|---|---|---|---|---|
| Winter, RR1 vs AA2 | 53.135 (23.753) | 53.114 (23.738) | 25.634 -> 25.639 | 23.024 -> 23.007 | 22.083 -> 22.050 | 24.389 -> 24.374 | 8.562 -> 8.472 (-1.1%) |
| Spring, RR1s vs SP1 | 52.085 (23.605) | 52.062 (23.585) | 25.600 -> 25.608 | 22.678 -> 22.657 | 22.004 -> 21.959 | 24.262 -> 24.241 | 8.460 -> 8.334 (-1.5%) |

Both are better pooled, in three seasons of four, in every group and in the later seasons, but both lose 2023 (by
0.005 and 0.008 PAR), and rule 2 wants 2023 among the seasons won: **neither is adopted**. The one fallback is for a
frame that fails rule 4 alone, so it was not scored. The model in use is unchanged. Reported only (relievers, each
item's points at the real relief appearances): saves 4.65 -> 4.58 winter / 4.40 spring, holds 2.33 -> 2.20 / 2.16,
blown saves 1.46 -> 1.32 / 1.32, stranded runners 2.49 -> 2.31 / 2.31; the top 30 projected closers' saves still came
in under what they saved in 2023 (460 projected winter, 468 spring, against 575 and 568). A rerun from scratch gave the
same numbers. The study code stays in `mlb/studies/` (`relief_roles.py`, `reliever_roles.py`; nothing in `fa_mlb`
imports it), the results in `mlb/studies/results/reliever-roles-2026-12-24.json`. Any second try needs its own
pre-registration, and a fair test of one is a season the study has not seen (2027).

## Rerun

`cd mlb && .venv/bin/python studies/model_v5.py --stages 5,6,7 --json out.json` (about an hour the first time: 15
springs of 30 rosters; then minutes from the cache). `--write-aa` and `--write-spring` rewrite the three Double-A files
and the spring file from the same rows. The reliever roles study: `.venv/bin/python studies/reliever_roles.py --json
out.json` on batch 2's cache (`FA_MLB_V5_CACHE`; a few minutes once its builds are cached).
