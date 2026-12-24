# Baseball playing-time model v1 (`mlb/src/fa_mlb/pt.py`)

Session 6r, Wed Dec 16 2026. Kyle: "start building them all if you can" (the project chat's list; this is item 1,
"Playing-time model: this is the projection model's biggest weakness, since playing time causes most of its error").
The study's rules: `mlb/studies/PREREG-playing-time-v1.md` (committed and pushed before any fit, d787be3); the run:
`mlb/studies/results/playing-time-v1-2026-12-16.json`; the fit the tools read: `mlb/models/pt-v1.json`. The write-up for Kyle (Claude Doc):
https://claude.ai/artifact/LeEfrrrvjUwPV7nszXwgHX.

## Why
Phase 1 measured that knowing each player's exact playing time removes 61-71% of a Marcel-style projection's points
error; exact rates (luck included) 13-21%. Projection v0b used Marcel's playing time (PA = 0.5 last season's MLB PA +
0.1 the season before + 200; pitchers the same in innings with +25, or +60 for a starter). Two known faults: every
Triple-A player got 200 PA (or 25-60 IP) of MLB time, and a regular is always pulled toward 400-500. The values'
later seasons (2028-2031) moved every player halfway to a full role and then all the way (150 games, 30 starts, 62
relief outings), times an availability that falls with age: very optimistic for anyone short of a regular.

## What it knows (Dec 15 of the last season played, A)
- MLB and Triple-A PA (outs) in A, A-1, A-2; MLB games (and starts) in A; age; the MLB share of his recent time.
- Quality: projection v0b's points per PA (per out) for A+1 against the regulars' mean.
- The 30 clubs' 40-man rosters on the last day of A's regular season (active, short IL, 60-day IL, optioned) and on
  Dec 1 (a free agent who has not signed is not on one; neither is a released or outrighted player).
- MLB injured-list days in A (from transactions: retroactive dates, activations; the pre-2019 "disabled list" wording
  too) and an elbow flag (a placement naming the UCL or Tommy John).
- Catcher, DH only; for pitchers the start share.

Data: MLB Stats API summaries 2009-2026 (MLB and Triple-A lines, 40-man rosters on two dates a season, MLB
transactions), ~1,200 requests through the polite client, cached for good. The Stats API files the **Mexican League**
under Triple-A through 2019 (2009-2017, 2019): those rows are left out (`lines.affiliated`, opt-in so the studies
already run keep their inputs; the prospects model's 2010-2016 Triple-A seasons include them, a follow-up for it).

## The model
For each side (hitters PA, pitchers outs) and horizon (1, 2, 3 seasons ahead) a hurdle model: the chance of any MLB
time (logistic) times the expected time when he plays (least squares), on a fixed basis (hinges on the counts and
age, quality and quality x MLB share, every roster and injury flag). Boosted trees (scikit-learn, Poisson) were the
other arm; leave-one-season-out cross-validation on the build seasons picked the hurdle model on all six, by 1-5
PA or outs of RMSE. Its output is the **expected** time, the average over the chance he is in the minors, hurt or
released: what the values need. Clipped to 0-750.

Seasons: built on 2011-2019 and 2022-2024 targets (2020 and 2021 out: 60 games, no Triple-A season); tested once on
2025 and 2026. The tools' fit is refitted on every season through 2026 (pre-registration decision 4).

## Result (test seasons 2025 + 2026; RMSE; every projected MLB or Triple-A player, zeros included)

| | Marcel (M0) | share floor (M1) | **v1** | exact time |
| --- | --- | --- | --- | --- |
| Hitters, next season: PA | 200.8 | 139.4 | **105.3** | 0 |
| Hitters, next season: points | 110.6 | 89.8 | **73.0** | 22.7 |
| Pitchers, next season: outs | 130.9 | 89.4 | **73.7** | 0 |
| Pitchers, next season: points | 53.8 | 44.7 | **38.6** | 13.8 |
| Hitters, 2 seasons ahead: points | 163.5 | 139.2 | **80.7** | 24.2 |
| Hitters, 3 seasons ahead: points | 222.1 | 222.1 | **86.0** | 25.5 |
| Pitchers, 2 seasons ahead: points | 74.1 | 64.7 | **43.8** | 16.0 |
| Pitchers, 3 seasons ahead: points | 94.9 | 94.9 | **45.2** | 17.0 |

(Later seasons' M0 / M1 are `value.py`'s rule on top of them.) Bias next season: Marcel +152 PA and +95 outs a
player, v1 +1 and -2. It wins on both test seasons, in every MLB-share band and for regulars (400+ PA: 184.6 → 154.8
PA, points 132.0 → 117.5; 300+ outs: 206 → 169). The 90% bootstrap interval of every difference is below zero. On the
v0 backtest's population (players who did play in MLB) next-season points: hitters 118.1 → 105.0, pitchers 63.7 →
61.0. All six pre-registered decisions adopt v1.

Where it is not better: on the **median** view (MAE) for players with no MLB time at all, the share floor's 0 beats
v1's small expected time (hitters 18.3 vs 20.5 PA); v1 is an average, not "will he be up".

## What every tool reads now
- `pt.project(client, lines, people, season)` = projection v0b with v1's time (rates unchanged): `fa-mlb values`,
  `offseason`, `bids`, `trades`, `prospects` and `report.compute`. `FA_MLB_PT=off` gives Marcel's back.
- `value.py` `season_lines`: 2028 from h = 2, 2029 from h = 3, 2030-31 from h = 3 times the change in `availability`.
- `fa-mlb pt`: every player's Marcel, share-floor and v1 time (1-3 seasons) with what drives it, in
  `/mnt/project-files/mlb-playing-time/` (league and Gwinnett tables).
- `fixtures/models/mlb-values-2027.json` (the weekly report) rebuilt from the v1 values (its `model` names pt-v1).
- **Since model v5 (Dec 23 2026, `docs/BASEBALL-MODEL-V5.md`)**: with Double-A lines loaded (`pt.levels()`), the
  tools use `mlb/models/pt-aa-v1.json` (v1's arms with Double-A time, d0-d2), and from seven days before the season
  (2027: Mar 18) `mlb/models/pt-spring-v1.json` (the 40-man and injured list that day, `pt.load_spring`).
  `FA_MLB_AA=off` gives v1 back, `FA_MLB_SPRING=off` keeps the Double-A model through the spring. `fa-mlb pt` names
  the model it used and has a Double-A column (`aa_last`).

## What changed for Gwinnett (Dec 10 rosters, rule reading)
- Gwinnett's 2027 lineup: 715 PAR (Marcel 967), still 18th, 8th NL, 2nd in the NL East; Jacksonville 1,026 (1,243).
  Everyone's PAR falls (regulars' expected time is lower), so ranks are the comparison.
- Down most: the old regulars (Muncy 519 → 409 PA, Díaz 608 → 512, Semien 527 → 438, Cronenworth 464 → 404), Webb
  and Martinez; Woodruff (60-day IL, not on a 40-man Dec 1) 267 → 80 outs; Winker 208 → 10 PA; Triple-A depth to near 0.
  Up: Holliday (442 → 472), Marte holds (568 → 579). League-wide, young regulars rise (McGonigle, Chourio, Witt).
- The bid plan in force (Sale, Arozarena, Happ, Bednar, Bohm, Okert, $54.96M likely) scores 1,151 under v1 (6th, 1st
  NL East). `fa-mlb bids` under v1 picks Sale, Laureano, Happ, Arozarena, Bohm now and Bednar, King, Vesia on answer:
  $53.10M likely, 1,217 (5th, 1st NL East); walk-aways lower (Arozarena $15.48M vs $18.86M). The plan file
  (`leagues/baseball/offseason-moves.json`) is unchanged here: Kyle picks.
- Tenders under v1: Blanco to decline, McArthur to tender (depth); Kyle's own tender card stands.
- Trade finder: 4 fair gets (Marcel 5), the package -$30.5M of 2027 salary (was -$39.5M).

## Caveats
- The bid market factor (0.62 of full value) was read off the old values; v1 lowers free agents' values, so the
  likely prices fall with them. The auction is open (Gwinnett sees the price and can raise to its walk-away), so the
  walk-aways, which are v1's own value, matter more than the opening bid.
- Free agents unsigned on Dec 1 are discounted the way history discounts them: the 12 unsigned regulars (450+ PA in
  2026) average 407 PA under v1, the 164 signed ones 502 (Marcel gives both about 540). A star who signs in January
  plays like a regular, but the Dec 1 roster is what the 2027 projection reads, so a signing changes nothing until
  the next season's refit.
- It knows no depth chart: a club's signing at his position, or a trade, moves nothing until the next season's data.
- Expected time is the right input for season values; for a day's lineup the lineup autopilot reads posted orders.
- The spring roster plan (PR #257) scales Marcel's floor by MLB share itself (`spring.pt_scale`); on top of v1 that
  would cut twice, so it must skip projections whose `pt_model` is `pt-v1` once both are merged.

## Rerun
`cd mlb && uv pip install --python .venv/bin/python -e '.[fit]'`, then `.venv/bin/python studies/playing_time_v1.py
--write-model` (about 2 minutes on a warm cache; first pull ~25 minutes). After each season: the same study with the
new season as test is a new pre-registration (decision 3); the refit alone (`--write-model`) needs no new study.
