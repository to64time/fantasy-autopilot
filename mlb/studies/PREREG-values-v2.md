# Pre-registration: player values v2, the new models end to end

Written Wed Dec 16 2026, about 7:30 PM PST, committed with `PREREG-hitter-rates-v1.md` before
`studies/values_v2.py` is written or run. Nothing below changes after the run; anything learned goes into a new study.

## Why
Kyle, Dec 16 2026 (project chat), on "1. Rebuild player values on the new models. Combine the playing-time model, the
new pitcher projections and the fix for Triple-A playing time, then test them against today's values": "lets do all of
them. take your time and build them correct".

Each new piece was tested alone, on its own target: playing-time model v1 on playing time and on points at v0b's rates
(`PREREG-playing-time-v1.md`, which also tested the spring study's Triple-A fix, the share-scaled floor M1, and beat
it), and pitcher rates v1 on five rates at actual outs (`PREREG-pitcher-rates-v1.md`). The tools now run them
together: `pt.project` = v0b's rates, playing time v1 (h = 1, 2, 3), then the pitcher fit put on last. Nobody has
tested that combination, or what the values are made of (season points, and points above replacement at the league's
slots), against the values it replaced. This study does, out of sample, and also tests the one piece still on the old
way (hitters' rates; `PREREG-hitter-rates-v1.md`) and the Triple-A fix once more, end to end.

## Pipelines (each projects season T from what was known after season T-1)
- **P0**, the values of Dec 11: v0b's rates; Marcel's playing time; `value.py`'s rule for the later seasons.
- **P0s**, the Triple-A fix: P0 with Marcel's floor scaled by the MLB share (`pt.marcel_share`, the spring study's M1)
  at h = 1; the rule on top of it later.
- **P1**, Dec 16 about 4 PM: v0b's rates; playing-time model v1 for h = 1, 2, 3.
- **P2**, the values today (since Dec 16 about 7 PM): P1, then pitcher rates v1 put on last.
- **P3**, the candidate: P2, then the hitter-rates model that `PREREG-hitter-rates-v1.md` adopts (v1 or v1L) put on
  last. Not run if that study adopts neither.

Out of sample, nothing fitted on a test season: the playing-time arms (M2a, hurdle-linear, for every side and horizon,
as the playing-time study picked) are refitted on that study's build rows (targets 2024 or earlier), exactly as it
split them; the pitcher-rate and hitter-rate fits are refitted for each projected season S on target seasons 2017..S-1
except 2020 (their studies' rolling origin). The committed model files (fitted through 2026) are not used. As a check
that the refits are the studies' own, the same code refitted on every season must give back the committed
`pt-v1.json` and `pitcher-rates.json` coefficients.

## Population and targets
- Test seasons: T = 2025 and 2026 for h = 1 (projections of 2025 from data through 2024, of 2026 through 2025).
- Rows: every player v0b projects for T (an MLB or Triple-A line in T-3..T-1); the same rows for every pipeline.
  Players with an MLB line in T and no projection (from Double-A or lower, or from abroad) are reported (how many,
  their realized points above replacement), not scored: no pipeline sees them.
- **Points**: the rule reading, whole lines: batting and fielding for a projected hitter, pitching with quality starts
  (7 each) for a projected pitcher, both for a two-way player; a side the projection does not have is not counted on
  either side (a position player's mop-up innings). Actual quality starts are counted from MLB's day lines
  (`qs.exact_counts`); the projection's are its own (`p_qs`).
- **Points above replacement (PAR)** for T, with `value.py`'s machinery for one season and no FODS rosters (history
  has none): projected, `value.build(projections, [], ruleset, years=[T])`, eligibility from the projection,
  `value.replacement` on the pipeline's own projections, `value.par_of`. Realized, the same on the actual lines:
  actual points as above, games played, starts, relief appearances and start-equivalents at the actual innings per
  start, eligibility from the projection (positions) and the actual start share (starter or reliever), and
  `value.replacement` on every MLB player of T (the unprojected ones by their T line: a hitter by `project.py`'s rule,
  positions with 10+ games, a starter at half his outs in starts or more).

## Metrics
- **Primary 1**: RMSE of season points, h = 1, all rows, 2025 and 2026 pooled.
- **Primary 2**: RMSE of PAR, h = 1, all rows, pooled. Dollars are PAR times one price, so this is the values' error.
- Secondary (reported, not deciding): each season alone; hitter-only and pitcher-only rows; MAE and mean error;
  Spearman of PAR over rows with projected or realized PAR above 0; the top 450 by projected PAR (15 starters x 30
  teams): points RMSE and Spearman; the MLB-share bands of the playing-time study (0, under 0.5, 0.5 to under 1, 1),
  for the Triple-A question; h = 2 and h = 3 points RMSE (h = 2 from as-of 2023 and 2024, h = 3 from 2022 and 2023,
  targets 2025 and 2026 as in the playing-time study) with each pipeline's later seasons as `value.season_lines`
  builds them (rates aged, time from playing-time v1's h = 2, 3 or the rule); a paired bootstrap by player (1,000
  resamples, seed 2027, both seasons of a player together) of each primary difference, 90% intervals.

## Decisions fixed in advance
1. **The live build's steps**: P1 stands against P0, and P2 against P1, unless it is worse on both primaries; a step
   worse on both is taken out of the values (the tools go back to the step before it). A step worse on one primary and
   better on the other stays, and the write-up says so.
2. **The Triple-A fix**: P0s replaces playing-time v1 at h = 1 only if it is lower than P1 on both primaries.
3. **Hitter rates**: the model `PREREG-hitter-rates-v1.md` adopts goes into the tools only if P3 is lower than P2 on
   both primaries. Then it is refitted on every target season 2017-2026 except 2020 (`mlb/models/hitter-rates.json`)
   and `pt.project` puts it on last.
4. Nothing is tuned on the test seasons. The results, with every number above, go to
   `studies/results/values-v2-<date>.json`.

## After
If anything changes in the tools: rerun `fa-mlb values` (both readings) into `/mnt/project-files/mlb-valuation/`,
`pnpm mlb:values` for the report's fixture, and the offseason, trade, bid and spring tables beside the live ones; report
how Gwinnett's values and the free-agent bid targets move. The bid list in force (`leagues/baseball/offseason-moves.json`)
changes only on Kyle's word.
