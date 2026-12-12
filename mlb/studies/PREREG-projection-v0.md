# Pre-registration: projection v0 against simple baselines, and the regression target for Triple-A players

Written Fri Dec 11 2026, committed before `studies/backtest_v0.py` is run for the first time. Nothing below is changed
after the run; any change is a new file with a new date.

## Why
The player values (`value.py`) are built on projection v0 (`project.py`). Two questions before they are used:
1. Does v0 beat the naive projections a league owner would use anyway (last season's points; a weighted average of
   the last three)?
2. v0 regresses every player's rates to the **MLB** average. A player known only from Triple-A is then pulled up to an
   average MLB hitter or pitcher, which looked too generous in the first valuation run (30-year-old Triple-A
   regulars valued near young MLB starters). The alternative, **v0b**, regresses toward a blend: the MLB average for
   the player's MLB share of his weighted playing time, and the Triple-A average translated by the MLE factors for
   the rest. Everything else is the same.

## Data
MLB and Triple-A season summaries from the Stats API (the policy-gated client, summary kind only, no bulk pull),
2022-2026. Point in time as in `project.py`: a projection for season T reads seasons T-3..T-1 only.

## Targets
Actual MLB fantasy points in **2025** (projected from 2022-24) and **2026** (from 2023-25), scored by
`leagues/baseball/ruleset.v1.json` with `scoring.py`:
- primary: the "rule" reading; secondary: the "observed" reading;
- **quality starts left out of both sides** (the season summaries have no QS; v0's QS comes from a separate model).

## Population
Every player with an MLB line in the target season (at least 1 PA or 1 out) who has a projection (any MLB or Triple-A
line in T-3..T-1). Hitters and pitchers are scored and reported separately (a two-way player counts in both).
Players who reached MLB with no line in T-3..T-1 have no projection and are left out (the same for every model).

## Models
- **v0**: `project.py` as committed (regression to the MLB average).
- **v0b**: the same with the blended regression target above.
- **B1 last season**: the player's actual MLB points in T-1 (0 if none).
- **B3 weighted**: actual MLB points in T-1, T-2, T-3 weighted 5/4/3 (hitters) or 3/2/1 (pitchers), divided by the
  weights of all three seasons (a missing season counts 0).

## Metrics
- Primary: **RMSE of season points**, all players in the population, pooled over 2025 and 2026, hitters and pitchers
  each and both together.
- Secondary: Spearman rank correlation of points; the same on the top 450 players by actual points (the league's
  starters: 30 teams x 15 slots); RMSE of **points per opportunity** (per PA, per out) for players with at least 100 PA
  or 60 outs in the target season, split into "had MLB playing time in T-1..T-3" and "Triple-A only".

## Decisions fixed in advance
1. v0b replaces v0 in the valuation only if its pooled RMSE (both groups together, primary reading) is lower than
   v0's. Otherwise v0 stays and the valuation keeps its first run.
2. Whichever v0 wins is reported against B1 and B3 as measured. If it does not beat B3 on the pooled RMSE, the
   write-up says so plainly and the values are labelled as resting on a projection no better than a three-year
   average.
3. No parameter (weights, regression amounts, MLE weight, age curve) is tuned on these two seasons.
