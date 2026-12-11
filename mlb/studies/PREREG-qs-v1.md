# Pre-registration: quality-start model v1 (exact counts) against v0 (FODS-implied)

Written Fri Dec 11 2026 (Thu Dec 10, 7:20 PM PST), committed before `studies/qs_v1.py` is written or run. Nothing
below changes after the run.

## Why
A quality start is worth 7 points, the largest single item a starter scores. `qs.py` v0 was fit on quality starts
*implied* by FODS's 2026 totals, which are noisy (only 39% of the implied counts came out near a whole number). With
Kyle's answer to the data card (Dec 10 2026, "Pitch-level history too, private"), MLB's day-by-day lines can be read,
so quality starts can be counted exactly.

## Data
MLB pitching lines for each single day (`stats=byDateRange`, `startDate = endDate`, sportId 1) over the 2025 and 2026
regular seasons, through the policy-gated client (kind `backfill`). A start is a quality start when the pitcher's line
for that day has exactly 1 game started, at least 18 outs and at most 3 earned runs. A day with 2 games started (a
doubleheader) is left out of both the count and the starts for that pitcher.

## Models
Same form for both: QS share = ramp(IP/GS from 4 to 5) x logistic(b0 + b_era x (ERA - 4)).
- **v0**: `qs.py` `QS_V0` as committed (b0 -0.531, b_era -0.53).
- **v1**: b0 and b_era refit on **2025** by maximum likelihood (each pitcher's quality starts as binomial in his
  starts, with his 2025 season ERA and IP per start as inputs; pitchers with 5+ starts; grid b0 in [-2, 2], b_era in
  [-2, 0], step 0.005). The ramp is not refit.

## Test (2026, out of sample for v1)
Pitchers with 5+ starts in 2026. Inputs are point-in-time: the v0b projection for 2026 (from 2023-25: projected ERA,
projected IP per start). Predicted quality starts = actual 2026 starts x QS share(projected IP per start, projected
ERA), so the test isolates the rate. Metrics: RMSE of season quality starts (primary), and mean error (bias).

## Decision fixed in advance
v1 replaces v0 in `qs.py` only if its 2026 RMSE is lower than v0's. Either way the result and both fits are written to
`studies/results/qs-v1-2026-12-11.json`, and the player values are re-run with whichever model wins.
