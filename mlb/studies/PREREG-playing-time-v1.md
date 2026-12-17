# Pre-registration: playing-time model v1 (MLB playing time one, two and three seasons ahead)

Written Wed Dec 16 2026, committed before `studies/playing_time_v1.py` is run for the first time and before any
model below is fitted. Nothing below is changed after the run; any change is a new file with a new date.

## Why
Phase 1 (`studies/pt_vs_rate.py`) measured that knowing each player's exact playing time removes 61-71% of a
Marcel-style projection's fantasy-points RMSE; knowing his exact rates removes 13-21%. Projection v0b (`project.py`)
still uses Marcel's playing time: PA = 0.5 MLB PA(T-1) + 0.1 MLB PA(T-2) + 200; outs = 3 x (0.5 MLB IP(T-1) + 0.1 MLB
IP(T-2) + 25, or 60 for a starter). The values' later seasons (`value.py` `season_lines`) move every player halfway to
a full role in the next season and all the way after it (150 games, 30 starts or 62 relief outings), times an
availability that falls with age. The spring study (`PREREG-spring-share.md`, Dec 16) showed that scaling Marcel's
floor by the player's MLB share cuts the playing-time error of Triple-A players by about three quarters. This study
fits a playing-time model on past seasons and tests it once on 2025 and 2026 against all of these.

## Question
The expected MLB plate appearances (hitters) and MLB outs (pitchers) of a player in season A+h, h = 1, 2, 3, from what
is known on **Dec 15 of season A** (the day the tools run in the offseason).

## Data (the policy-gated client; summary and daily kinds)
- MLB and Triple-A season lines 2009-2026 (`lines.load`, `affiliated_only=True`: the Mexican League rows that the
  Stats API files under Triple-A through 2019 are left out; none exist from 2021 on).
- The 30 clubs' 40-man rosters (`statsapi.roster`, `40Man`, with status codes) on the last day of A's regular season
  (`seasons/{A}` `regularSeasonEndDate`) and on Dec 1 of A.
- MLB transactions of A (`statsapi.transactions`, sportId 1): injured / disabled list placements, transfers and
  activations, with their injury text.

Point in time: features read seasons A-2..A, the two roster snapshots and transactions announced by Dec 15 of A.
The roster endpoint answers a past date from effective dates; at a season's last day and on Dec 1 a move effective by
then but announced after Dec 15 is possible only in rare corrections, accepted and named here.

## Population and targets
Every player `project.py` (v0b) projects for A+1 (any MLB or Triple-A line in A-2..A), on the hitter side if the
projection has a hitter line and on the pitcher side if it has a pitcher line (a two-way player is on both). The same
players are used for h = 2 and 3. Target: his MLB PA (hitters) or MLB outs (pitchers) in A+h; no MLB line counts 0.

## Seasons
- An as-of season A is usable if A is not 2020 or 2021 (2020: 60 MLB games and no Triple-A season; 2021: 2020 is
  its A-1). 2020 is never a target. A 2020 line read as A-2 (A = 2022) has its MLB counts scaled by 162/60.
- **Test**: targets 2025 and 2026 (h = 1: A = 2024, 2025; h = 2: A = 2023, 2024; h = 3: A = 2022, 2023).
- **Build**: every usable A from 2011 whose target A+h is 2024 or earlier.

## Features (fixed now; the same for every fitted arm)
Hitter side: MLB PA in A, A-1, A-2; Triple-A PA in A, A-1, A-2; MLB games in A; age on Jul 1 of A+1; quality = v0b's
projected points per PA for A+1 (rule reading) minus the mean of that over hitters with 300+ MLB PA in A; catcher
(v0b's main position C); DH only (main position DH); on a 40-man at the end of A's regular season, and there active,
on a short injured list (7/10/15-day) or on the 60-day list; on a 40-man on Dec 1 of A; MLB injured-list days in A's
regular season (placements, retroactive dates included, to activation or the season's end); MLB share (the spring
study's: 3/2/1-weighted MLB PA over MLB + Triple-A PA).

Pitcher side: MLB outs in A, A-1, A-2; Triple-A outs in A, A-1, A-2; MLB games and starts in A; v0b's start share;
age; quality = v0b's projected points per out for A+1 (rule reading, quality starts in) minus the mean over pitchers
with 150+ MLB outs in A; the same roster, injured-list and MLB-share features (outs); elbow = an injured-list
placement in A whose text names the ulnar collateral ligament, "UCL" or Tommy John.

## Models
- **M0**: today's tools. h = 1: Marcel's playing time as `project.py` computes it. h = 2, 3: `value.py`'s rule on top
  of it (h = 2 is its next season, h = 3 its season after).
- **M1**: the spring study's: Marcel with the floor scaled by MLB share; h = 2, 3: `value.py`'s rule on top of it.
- **M2**, the candidate: two arms, fitted on the build seasons, for each side (hitters, pitchers) and horizon:
  - **M2a, hurdle-linear**: P(any MLB time) by logistic regression times E[time | some] by least squares on the
    players with some. Basis: each MLB count in A and A-1 with hinges at 100 / 300 / 500 PA (60 / 180 / 450 outs);
    MLB count in A-2 and the Triple-A counts linear plus one hinge at 200 PA (150 outs); age with hinges at 27, 31,
    35; quality and quality x MLB share; MLB games (and starts) in A; every 0/1 feature; injured-list days; MLB share;
    for pitchers elbow x on the 60-day list at the season's end. Columns standardized, ridge penalty 1.0 on both parts
    (intercepts free), the logistic part by Newton steps (50 at most).
  - **M2b, boosted trees**: scikit-learn's HistGradientBoostingRegressor on the raw features, Poisson loss, learning
    rate 0.05, 400 iterations, 15 leaves, 40 players a leaf at least, L2 1.0, no early stopping, random_state 2027,
    increasing in the MLB count of A, in quality and in the Dec 1 40-man. Stored as JSON and evaluated in numpy, so
    the tools need no scikit-learn.
  - Each prediction is clipped to 0..750 PA (0..750 outs).
  - **Which arm**: for each side and horizon, the arm with the lower RMSE in leave-one-as-of-season-out
    cross-validation over the build seasons (pooled over the held-out seasons). The test seasons are not used.

## Metrics (test seasons 2025 and 2026 pooled; each side and horizon)
- **Primary: RMSE of playing time** (PA or outs), the whole population, zeros included. The values need expected
  points, and the mean is what squared error rewards.
- **Points: RMSE of fantasy points** (rule reading), quality starts left out of both sides as in the v0 backtest:
  v0b's projected points per PA or per out for A+1 (for h = 2, 3 aged by `value.py`'s `_aged`) times each model's
  playing time, against actual MLB points in A+h (0 if none).
- Secondary: MAE and mean error; the same by MLB-share band (0, under 0.5, 0.5 to under 1, 1) and for regulars (400+
  MLB PA or 300+ MLB outs in A); h = 1 points RMSE on the v0 backtest's population (players with an MLB line in the
  target season) next to its 90.0; the oracle (exact playing time) points RMSE for scale; a paired bootstrap by player
  (1,000 resamples, seed 2027) of each RMSE difference, 90% intervals. The intervals are reported, not part of a rule.

## Decisions fixed in advance
1. **h = 1 (the projection itself, every tool)**: for each side, M2 replaces Marcel's playing time in `project.py` if,
   on the test seasons, its playing-time RMSE and its points RMSE are both lower than M0's and M1's. A side that fails
   takes M1 if M1 is lower than M0 on both, else keeps M0.
2. **h = 2 and 3 (the values' 2028 and 2029-2031)**: for each side and horizon, M2 replaces `value.py`'s rule if its
   playing-time RMSE and points RMSE are lower than the rule's on top of M0 and on top of whatever decision 1 picked.
   Seasons four and five ahead (2030, 2031) take h = 3's time times the change in `value.py`'s availability between
   the ages (no test season reaches that far).
3. No knot, penalty, feature or tree setting is tuned on the test seasons; the cross-validation picks only the arm.
4. An adopted model is refitted on every usable season with a target through 2026 (build and test) for the tools'
   2027 projection; the fit, its seasons and its checksum go to `mlb/models/pt-v1.json`. The test result above is the
   evidence for it.
5. If M2 loses, the write-up says so and names what it lost on; nothing in the tools changes beyond what decision 1
   picks.

## Output
`studies/results/playing-time-v1-<date>.json`: every metric for each model by side, horizon, season and group; the
arm picked and its cross-validation numbers; the decisions.
