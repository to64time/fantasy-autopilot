# Pre-registration: pitcher rates v1 (pitch-level features) against v0b

Written Wed Dec 16 2026, about 2:10 PM PST, committed before `studies/pitcher_rates_v1.py` is run on the pulled
pitches. Nothing below changes after the run; anything learned goes into a new study.

## Why
Kyle's data card (Dec 10 2026, "Pitch-level history too, private") allowed the pull of every MLB pitch since 2015 and
every Triple-A pitch Savant has (2022 on); his card of Dec 16 2026 ("Pull it from the cloud instead") put it in the
project's private files (`docs/MLB-PITCHES.md`). The coordinator's brief: use it to sharpen the pitcher projections.

Projection v0b projects a pitcher's rates per out (strikeouts, walks, hit batters, home runs, earned runs) from his own
counts, Marcel-style. Swing-and-miss, called strikes, zone and chase rates, contact quality and fastball velocity are
known to settle faster than strikeouts, walks and earned runs, so they should carry information the counts do not.
This study asks whether they do, in this league's points, out of sample.

## Data
- Pitch tables: `fa-mlb pitches build` over the store (`derived/pitcher_season.parquet`): per pitcher, level (MLB,
  AAA) and season, the counts named below. Regular season and postseason for MLB, regular season for Triple-A.
- Season lines and v0b: `lines.load` (Stats API season summaries, MLB and Triple-A, 2014-2026) and
  `project.project_all(..., level_target=True)` exactly as committed.
- Targets: MLB pitching lines in season T, pitchers with at least 30 outs in T and a v0b pitcher projection for T.

## Pitch features (for season T, from seasons T-3..T-1 only)
Each is a rate's deviation from its level-season average (all pitchers at that level that season), averaged over the
seasons with year weights 3/2/1 (T-1, T-2, T-3) times a level weight (MLB 1.0, Triple-A 0.6, v0b's `AAA_WEIGHT`)
times the rate's own denominator, then shrunk toward 0 with the prior count in brackets:

| Feature | Rate | Prior |
| --- | --- | --- |
| swstr | whiffs / pitches | 400 pitches |
| csw | (called strikes + whiffs) / pitches | 400 pitches |
| zone | pitches in zones 1-9 / pitches | 400 pitches |
| chase | swings at zones 11-14 / pitches there | 200 |
| fstrike | first pitches called, swung at or put in play / first pitches | 100 |
| zcontact | (zone swings - zone whiffs) / zone swings | 150 |
| gb | ground balls / balls in play | 80 |
| air | (fly balls + popups) / balls in play | 80 |
| barrel | barrels / batted balls with an exit velocity | 80 |
| hardhit | exit velocity 95+ / batted balls with an exit velocity | 80 |
| xwcon | expected wOBA on contact (sum / count) | 80 |
| velo | four-seam and sinker velocity (weighted by fastballs) | 50 fastballs |
| velo_trend | velo in T-1 minus velo in T-2, same level, 100+ fastballs in each; else 0 | none |

A pitcher with no pitches in the window gets 0 on every feature (the level average).

## Models (one per rate: strikeouts, non-intentional walks, hit batters, home runs, earned runs, all per out)
- **v0b**: the committed projection's rate (`Projection.pit_rates`).
- **v1L** (control, no pitch data): weighted ridge regression of the season-T rate on v0b's six rates (`p_so`,
  `p_bbni`, `p_hbp`, `p_hr`, `p_er`, `p_h`) and (age - 28).
- **v1**: v1L's inputs plus the 13 pitch features.

Fit: features standardized on the training rows, weights = min(outs in T, 540) normalized to mean 1, ridge penalty
25 on the standardized coefficients (not the intercept), predictions floored at 0.

## Test: rolling origin
For each test season T in 2024, 2025, 2026, the models are fit on target seasons 2017..T-1 except 2020 (60 games),
then predict T. Inputs are point in time: v0b for T reads T-3..T-1 lines, the pitch features T-3..T-1 pitches.

## Metrics
- **Primary**: RMSE, over the test pitchers, of the points these five rates score in the AAA league's rule reading
  (strikeout +1, walk -0.5, hit batter -0.5, home run -1, earned run -1), predicted as rate x actual outs in T against
  the actual counts, so the test isolates the rates from playing time.
- Secondary (reported, not deciding): each rate's outs-weighted RMSE; the primary split by pitchers with and without
  MLB innings in T-3..T-1; the same points plus quality starts (7 each) predicted from the model's ERA with `qs.py`
  at v0b's innings per start times actual starts; Spearman of the primary points.

## Decision fixed in advance
- v1 replaces v0b's five rates in `project.py` if its pooled primary RMSE (2024-26) is lower than v0b's and it is lower
  in at least 2 of the 3 test seasons.
- If v1L's pooled primary RMSE is lower than v1's, the pitch features are not adopted, and v1L replaces v0b's rates
  instead if it meets the same rule.
- Otherwise v0b stays. Either way every fit and number goes to `studies/results/pitcher-rates-v1-<date>.json`, and if
  a model is adopted the player values are re-run with it.
