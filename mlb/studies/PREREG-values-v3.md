# Pre-registration: player values v3, replacement levels as seasons play out

Written Wed Dec 16 2026, about 7:50 PM PST, after `PREREG-values-v2.md` ran (results
`studies/results/values-v2-2026-12-17.json`) and before `studies/values_v3.py` is written or run. Nothing below
changes after the run.

## Why, and what was already seen
Values v2 tested the new models end to end on 2025 and 2026. Its secondary numbers showed something the forecasts do
not fix: the values' points above replacement (PAR) sit well under the PAR the season then gives, most of all for
pitchers. The replacement rates the values take from the projections (`value.replacement`: the 10 players left over
after every team's starters, ranked by projected points) are higher than the same rates computed on the season as it
happened: a starter's points per start 8.2-9.4 projected against 6.9-7.3 realized; hitters' slots about 0.1-0.4 a game
higher. A projection is a mean, so the players just below the starters look better on paper than the ones who end up
there; every starter's PAR is then cut by the difference times his games or starts. Mean PAR of the projected players
was 2.9-4.8 projected against 8.0-8.6 realized for pitchers, 12-16 against 21-24 for hitters. Sharper forecasts (the
pitcher and hitter rate fits) pull the projections closer together still, which is why they raised v2's PAR error
while lowering its points error.

So this study tests a replacement level taken from seasons as they happened instead of from the projections. These
numbers on 2025 and 2026 were seen before this was written; to keep the test honest, **2024 is added as a test season
nobody has looked at end to end**, and the decision needs the new way to win there and over the three seasons.

## Candidates (both on today's build, P2 of v2: v0b's rates, playing-time v1, pitcher rates v1)
- **R0**, today: `value.replacement` on the projections (as v2's P2).
- **R1**: each slot's replacement rate (C, SS, 2B, 3B, 1B, OF, UT, SP, RP: points per game, per start-equivalent, per
  appearance) is the mean of the realized rates of the two seasons before the projected one, 2020 skipped (for T = 2024:
  2023 and 2022; 2025: 2024 and 2023; 2026: 2025 and 2024). A season's realized rates are `value.replacement` on every
  player with an MLB line that season, as v2 computed them: actual points in the rule reading with quality starts
  counted from MLB's day lines, games, starts, relief appearances, start-equivalents at the actual innings per start; a
  hitter by `project.py`'s rule, positions with 10+ games, a starter at half his outs in starts or more. PAR for each
  player is then `value.par_of` with those rates. Nothing else changes.

## Out of sample
For each test season T the projections are built as in v2 from what was known after T-1: playing-time v1's arms (M2a)
refitted on the playing-time study's build rows with targets through T-1 (2023 for T = 2024; 2024 for 2025 and 2026,
exactly v2's fits), the pitcher-rate fit on target seasons 2017..T-1 except 2020. R1 reads only seasons before T.

## Metrics (realized PAR exactly as in v2)
- **Primary**: RMSE of PAR, h = 1, every player v0b projects for T, 2024-2026 pooled; and each season's.
- Secondary (reported, not deciding): PAR mean error; Spearman of PAR over rows with projected or realized PAR above
  0; hitters and pitchers apart; the top 450 by projected PAR; the price of a point it implies is not tested (history
  has no FODS contracts).

## Decisions fixed in advance
1. R1 replaces R0 in the values (`value.py`; the tools and the report's fixture read the rates from the values run)
   if its pooled PAR RMSE over 2024-2026 is lower than R0's and it is lower in at least 2 of the 3 seasons, 2024
   being one of them.
2. Only if R1 is adopted: hitter rates v1 (`PREREG-hitter-rates-v1.md`, rejected by v2's decision 3 under R0) is
   tested once more, under R1: P3 (P2 with hitter rates v1, fitted on target seasons 2017..T-1 except 2020) goes into
   the tools if, pooled over 2024-2026, both its points RMSE and its PAR RMSE are lower than P2's (both under R1), and
   its PAR RMSE is lower in at least 2 of the 3 seasons. This is a second look at a rejected model, named as such; the
   added season and the stricter rule are the price of it.
3. For the 2027 values (if 1 passes), R1's two seasons are 2026 and 2025, written once to
   `mlb/models/replacement-2027.json` (rates per slot, the seasons, their quality-start source) by the study, so a
   values run needs no day lines.
4. Nothing is tuned on any test season. Results, with every number above, to `studies/results/values-v3-<date>.json`.
