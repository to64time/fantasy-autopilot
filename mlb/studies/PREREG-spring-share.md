# Pre-registration: a Triple-A player's MLB playing time for the Opening Day roster plan

Written Wed Dec 16 2026, committed before `studies/spring_share.py` is run for the first time. Nothing below is changed
after the run; any change is a new file with a new date.

## Why
The spring roster plan (`spring.py`, `fa-mlb spring`) picks Gwinnett's 26-man by the points each player adds to
the daily lineups over a simulated 2027. FODS scores MLB games only. Its inputs are projection v0b's seasons, whose
playing time is Marcel's: PA = 0.5 MLB PA(T-1) + 0.1 MLB PA(T-2) + **200**; outs = 3 x (0.5 MLB IP(T-1) + 0.1 MLB
IP(T-2) + **25**, or **60** for a starter). The added amount (the floor) is meant for a player in the majors. A
Triple-A regular with no MLB time gets it too: 200 PA or 25-60 IP of MLB time he may never get. In the first run of
the plan, five Triple-A players with almost no MLB time (Salazar, Garabito, Sammons, Walker, Musgrove) took 26-man
spots on that floor.

## Models
- **M0** (the baseline): Marcel's playing time as `project.py` computes it.
- **M1**: the floor scaled by the player's MLB share of his recent playing time. Share = (3 MLB(T-1) + 2 MLB(T-2) +
  1 MLB(T-3)) / (3 all(T-1) + 2 all(T-2) + 1 all(T-3)), where MLB(t) is his MLB PA (hitters) or outs (pitchers) in
  season t and all(t) his MLB plus Triple-A PA or outs. A player with no MLB or Triple-A line in T-3..T-1 has share
  1 (he has no projection anyway). The rest of Marcel's formula is unchanged: PA = 0.5 MLB PA(T-1) + 0.1 MLB
  PA(T-2) + 200 x share, and the same for outs.

Rates are not touched: points scale with playing time, so the test is on playing time.

## Data
MLB and Triple-A season summaries from the Stats API (the policy-gated client, `lines.load`, summary kind only),
2022-2026. Point in time: a projection for season T reads seasons T-3..T-1 only.

## Targets and population
Actual **MLB PA** (hitters) and **MLB outs** (pitchers) in **2025** (from 2022-24) and **2026** (from 2023-25).
Population: every player `project.py` projects for T (a hitter line, a pitcher line, or both), whether or not he
reached MLB in T (no MLB line counts 0). Hitters and pitchers are reported separately; a two-way player counts in
both.

## Metrics
- **Primary: mean absolute error of playing time** for the players the change touches: **share below 0.5**, pooled
  over 2025 and 2026, hitters (PA) and pitchers (outs) each.
- Secondary: MAE for all players; mean error (bias) for each group; the same split by share band (0, 0-0.25,
  0.25-0.5, 0.5-1, 1).

## Decision rule
The plan uses M1 for every player if, for **both** hitters and pitchers, M1's primary MAE is lower than M0's **and**
M1's all-player MAE is no more than 1% higher than M0's. Otherwise the plan keeps M0 and lists each Triple-A player
it puts on the 26-man as a judgment call for Kyle.

Either way this changes **only the roster plan's playing time**. Projection v0b and the player values (`project.py`,
`value.py`) stay as they are; the result goes to the projection thread for its own study.

## Output
`studies/results/spring-share-<date>.json`: each metric for M0 and M1 by group and season, and the decision.
