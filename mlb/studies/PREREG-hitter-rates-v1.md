# Pre-registration: hitter rates v1 (the batter side of the pitch data) against v0b

Written Wed Dec 16 2026, about 7:25 PM PST, committed before `studies/hitter_rates_v1.py` is written or run. Nothing
below changes after the run; anything learned goes into a new study.

## Why
Kyle, Dec 16 2026 (project chat), on the coordinator's list of baseball builds ("1. Rebuild player values on the new
models ... Every bid, trade and roster tool would get sharper from this"): "lets do all of them. take your time and
build them correct". The values now take playing time from playing-time model v1 (`PREREG-playing-time-v1.md`) and
pitcher rates from the pitch-level fit (`PREREG-pitcher-rates-v1.md`, adopted Dec 16). Hitters' rates are still
v0b's: Marcel-style counts. The pitch store (`docs/MLB-PITCHES.md`) also holds every batter's side
(`derived/batter_season.parquet`: MLB 2015-2026, Triple-A 2022-2026). Swing decisions, contact and batted-ball quality
settle faster than hits, walks and home runs, so they should carry information the counts do not. This study asks
whether they do, in this league's points, out of sample, the same way the pitcher study did.

## Data
- Batter tables: `derived/batter_season.parquet` in the store (per batter, level and season; MLB regular season and
  postseason, Triple-A regular season).
- Season lines and v0b: `lines.load` (Stats API summaries, 2014-2026, MLB and Triple-A, as the pitcher study read
  them) and `project.project_all(..., level_target=True, pitcher_model=None)` exactly as committed.
- Targets: MLB batting lines in season T, players with at least 50 PA in T and a v0b hitter projection for T.

## Batter features (for season T, from seasons T-3..T-1 only)
Built exactly as the pitcher features are (`pitch_features.py`): each rate's deviation from its level-season average
(all batters at that level that season), summed over the seasons with year weights 3/2/1 (T-1, T-2, T-3) times a level
weight (MLB 1.0, Triple-A 0.6) times the rate's own denominator, then divided by (that weighted denominator + the
prior count), which shrinks it toward 0:

| Feature | Rate | Prior |
| --- | --- | --- |
| whiff | whiffs / swings | 150 swings |
| chase | swings at zones 11-14 / pitches there | 200 |
| zswing | swings at zones 1-9 / pitches there | 200 |
| zcontact | (zone swings - zone whiffs) / zone swings | 150 |
| gb | ground balls / balls in play | 80 |
| fb | fly balls / balls in play | 80 |
| pu | popups / balls in play | 80 |
| barrel | barrels / batted balls with an exit velocity | 80 |
| hardhit | exit velocity 95+ / batted balls with an exit velocity | 80 |
| ev | mean exit velocity (sum / batted balls with one) | 80 |
| xwcon | expected wOBA on contact (sum / count) | 80 |

A batter with no pitches in the window gets 0 on every feature (the level average). Bat speed is left out (MLB 2023 on
only).

## Models (one per rate per PA: singles, doubles, triples, home runs, non-intentional walks, intentional walks, hit by
pitch, strikeouts, sacrifice flies, double plays grounded into, stolen bases, caught stealing, runs, RBI: the 14
batting stats the league scores that a season line holds)
- **v0b**: the committed projection's rate (`Projection.hit_rates`).
- **v1L** (control, no pitch data): weighted ridge regression of the season-T rate on v0b's 15 hitting rates
  (`project.HIT_RATES`, sacrifice bunts included) and (age - 28).
- **v1**: v1L's inputs plus the 11 batter features.

Fit: columns standardized on the training rows, weights = min(PA in T, 600) normalized to mean 1, ridge penalty 25 on
the standardized coefficients (not the intercept), predictions floored at 0. The same as the pitcher study's, with
PA in place of outs (600 PA is about a full season, as 540 outs is for a starter).

## Test: rolling origin
For each test season T in 2024, 2025, 2026, the models are fit on target seasons 2017..T-1 except 2020 (60 games),
then predict T. Inputs are point in time: v0b for T reads T-3..T-1 lines, the features T-3..T-1 pitches.

## Metrics
- **Primary**: RMSE, over the test hitters, of the batting points these 14 rates score in the AAA league's rule reading
  (single +1, double +2, triple +3, home run +4, walk +1, intentional walk +1.5 (a walk and +0.5), hit by pitch +1,
  strikeout -0.5, sacrifice fly +0.5, double play -1, stolen base +1, caught stealing -1, run +1, RBI +1), predicted as
  rate x actual PA in T against the actual counts, so the test isolates the rates from playing time.
- Secondary (reported, not deciding): each rate's PA-weighted RMSE; the primary split by hitters with and without MLB
  PA in T-3..T-1; Spearman of the primary points; the primary per 600 PA for regulars (400+ PA in T).

## Decision fixed in advance
- v1 replaces v0b's 14 rates in the projection if its pooled primary RMSE (2024-26) is lower than v0b's and it is
  lower in at least 2 of the 3 test seasons.
- If v1L's pooled primary RMSE is lower than v1's, the batter features are not adopted, and v1L replaces v0b's rates
  instead if it meets the same rule.
- Otherwise v0b stays.
- An adopted model also has to pass the end-to-end check of `PREREG-values-v2.md` (decision 3) before the tools use
  it. Then it is refitted on every target season 2017-2026 except 2020, written to `mlb/models/hitter-rates.json`, and
  put on by `pt.project` last, after the playing-time model (whose quality feature was fit on v0b's rates), as the
  pitcher fit is. Every fit and number goes to `studies/results/hitter-rates-v1-<date>.json` either way.
