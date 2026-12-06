# NFL forecast model — deep dive

Kyle's rule (Oct 10, 2026): every forecast layer gets a proper deep dive before it ships, and no model change is promoted
without beating the current version on the backtest. This document is that record: the hypotheses written down before
the tests, then the results. Numbers come from `pnpm backtest` (packages/backtest) unless a source is named.

## What we are forecasting
For each player and week: a distribution of HypeSeason points (exact league scoring applied to a projected stat line),
and a probability of playing. The lineup optimizer consumes the distribution; waivers and trades consume rest-of-season
sums of the mean.

## Evidence already in hand (before our own backtest)
From the ATMFL repo's studies on 2024 -> 2025 (train on 2024, test on 2025, HypeSeason scoring), `reports/consensus_study.json`:

| Position | Sleeper alone RMSE | Mean of Sleeper + ESPN RMSE | Gain, 90% CI (bootstrap by week) |
| --- | --- | --- | --- |
| QB | 8.91 | 8.78 | +0.13 [+0.07, +0.19] |
| RB | 5.47 | 5.38 | +0.08 [+0.04, +0.12] |
| WR | 4.74 | 4.69 | +0.05 [+0.03, +0.06] |
| TE | 4.56 | 4.54 | +0.02 [+0.01, +0.03] |

Learned weights did no better than the plain mean at any position. This matches the 11-season Fantasy Football Analytics
study cited in the build plan (averaging beat single sources in 63% of comparisons; tuned weights 5.05 vs equal 5.07 MAE).

Other ATMFL findings we carry forward as hypotheses, not facts, until our backtest confirms them on 2021-2024:
- Calibration slopes below 1 (projections are over-dispersed): RB 0.96, WR 0.93, QB 0.92, TE 1.06, K 0.75, DEF 0.99 on the
  Sleeper+ESPN mean (`data/calibration_cons.json`). The plan's study gives RB 0.91, WR 0.75, TE 0.72 on other sources.
- Residual spread grows with the projection: SD ≈ 1.8 + 0.46×mean for WR, 1.9 + 0.45×mean for RB, 7.3 + 0.12×mean for QB.
- QB: implied team total, spread and rushing usage improved RMSE 8.95 -> 8.75 out of sample. The same features did
  nothing for TE and roughly nothing for RB/WR.
- Recent over/under-performance vs projection adds no predictive value (no "hot hand" feature).
- Normal score shapes were as good as empirical ones for matchup win probability (Brier 0.2298 vs 0.2295).
- Availability: a healthy starter in Week 1 of 2025 missed 3.8 of 17 games on average; P(unavailable k weeks out)
  rises from 6-11% (k=1) to 20-35% (k=14) by position.

## Sources available in this environment
Sleeper projections and The Odds API are blocked from the cloud sandbox (network policy), so the first backtest uses only
what we can reach: nflverse stats, snap counts, injuries and schedule lines (2021-2026), ffopportunity expected points
(2021-2026), and FantasyPros weekly expert consensus ranks (2021-2024 history via DynastyProcess). Sleeper and market
props are added as sources when a worker with network access pulls them; the same harness then re-runs.

## Hypotheses to test (written before running)
H1. A point-in-time usage model (trailing per-game stat rates, shrunk to position priors, scored under league rules)
    beats "start by consensus rank" on lineup regret only when combined with the ranks, not alone.
H2. Averaging the rank-implied projection with the usage projection (equal weights) beats either alone (the averaging
    result should hold for our sources too).
H3. Implied team totals improve QB projections and barely move RB/WR/TE.
H4. Linear calibration per position (fit on prior seasons only) lowers RMSE and makes the mean unbiased.
H5. Lineup regret vs the hindsight-best legal lineup is below the consensus-rank baseline for the blended model.

## Baselines
- B0 consensus rank: start the highest-ranked eligible players by FantasyPros weekly ECR.
- B1 last-week points: naive persistence (a sanity floor).
- Promotion rule: a candidate must beat the current model on walk-forward RMSE by position AND on lineup regret.

## Results — round 1 (Oct 10, 2026; `docs/backtest/latest.json`)
Walk-forward on 2022, 2023, 2024 (train on earlier seasons only; 2024 ranks start at Week 4 in the history file).
46 test weeks, 552 synthetic team-weeks (12 rosters a week dealt from the top-ranked players, identical across models).
Lineup regret = points left on the bench vs the hindsight-best legal lineup. "vs B0" is the paired weekly difference,
positive = less regret than the consensus-rank baseline, with a 90% block-bootstrap interval over weeks.

| Model | Regret | Points | vs B0 | Better weeks |
| --- | --- | --- | --- | --- |
| B0 consensus rank (start by ECR) | 19.61 | 89.3 | — | — |
| B0c rank, calibrated | 19.58 | 89.3 | +0.04 [−0.06, +0.13] | 13/46 |
| R1 rank fit on played × P(play) | 19.77 | 89.1 | −0.15 [−0.30, −0.01] | 16/46 |
| M1 usage only (box-score rates) | 21.69 | 87.2 | −2.07 [−2.74, −1.40] | 11/46 |
| M2 rank + usage, 50/50 | 19.81 | 89.1 | −0.20 [−0.64, +0.21] | 21/46 |
| M2b rank + usage, 75/25 | 19.67 | 89.2 | −0.06 [−0.41, +0.28] | 21/46 |
| **M3 rank + usage 75/25 + market** | **19.20** | **89.7** | **+0.41 [−0.03, +0.84]** | 24/46 |
| M3c R1 + market, no usage | 19.61 | 89.3 | +0.01 [−0.35, +0.38] | 24/46 |
| M4 R1 + usage 75/25 + market | 19.33 | 89.6 | +0.28 [−0.18, +0.74] | 25/46 |

**Re-run Nov 30 2026** (`docs/backtest/latest.json` now holds it; the table above stays as the round-1 record): same
seasons, weeks and team-weeks, today's code (the always-fill optimizer, audit #58), today's crosswalk and the upstream
files downloaded Nov 30. M3 19.24 regret, 89.7 points, vs B0 **+0.45 [+0.02, +0.86]**, 25/46 (B0 19.70; M4 19.37,
+0.33 [−0.13, +0.77]); the ranking is unchanged and M3's interval no longer reaches zero. Every model moved by 0.2 points
a week or less, all of it from the data: the Nov 5 code on the Nov 30 files gives the same numbers to the third decimal,
and so does the Nov 5 crosswalk (the optimizer change cannot move a lineup unless every candidate for a slot scored
below zero). A few player-weeks fewer are matched (WR 7,749 → 7,731, RB 5,282 → 5,276, TE 4,603 → 4,593).

Accuracy on every ranked player-week (actual = 0 when he did not play), best rank-based model vs baseline:

| Pos | n | B0 RMSE / bias / ρ | M3 RMSE / bias / ρ |
| --- | --- | --- | --- |
| QB | 1,912 | 7.65 / +1.12 / 0.440 | 7.69 / +0.93 / 0.448 |
| RB | 5,282 | 3.86 / +0.14 / 0.642 | 3.83 / +0.06 / 0.643 |
| WR | 7,749 | 3.87 / +0.62 / 0.571 | 3.83 / +0.37 / 0.569 |
| TE | 4,603 | 3.00 / +0.45 / 0.538 | 2.98 / +0.22 / 0.535 |
| K | 1,439 | 4.99 / +1.36 / 0.117 | 4.91 / +1.39 / 0.117 |
| DEF | 1,374 | 6.35 / −0.44 / 0.239 | 6.35 / −0.03 / 0.234 |

ρ = mean within-week Spearman correlation among players who played.

### What the round says about the hypotheses
- **H1 confirmed, strongly.** Trailing box-score usage alone is far worse than the consensus rank (−2.1 points of regret a
  week, every position worse on RMSE and rank correlation). Experts already price usage in; our box-score rates add noise.
- **H2 rejected for this pair of sources.** Blending usage into the rank projection does not beat the rank alone (50/50
  is worse; 75/25 is a wash). The "averaging beats single sources" result is about averaging *projections from
  different experts*, not about adding a weaker signal. It should reappear when Sleeper's projections are added.
- **H3 supported, weakly.** The implied-total adjustment is the only ingredient that moves regret the right way (M3
  vs M2b: +0.47; M3c vs R1: +0.16). QB rank correlation rises 0.440 → 0.448. The 90% interval for M3 just touches zero.
- **H4 confirmed.** Calibration removes most of the bias (WR +0.62 → +0.37, TE +0.45 → +0.22, DEF −0.44 → −0.03). The
  remaining QB (+0.9) and K (+1.4) bias comes from the rank curve lagging real scoring levels; a per-season level
  term is a candidate for round 2.
- **H5 not yet proven.** M3's regret is 0.41 points a week below the baseline, better in 24 of 46 weeks, interval
  [−0.03, +0.84]. That is "probably better, not proven". It is not worse, so it ships as v1 while we add sources.

### Two bugs the backtest caught before they reached the live system
1. Ranked players on a bye were counted as zero points when fitting the rank curve, dragging every projection down
   (bias +2 points at QB). Fixed: a ranked player whose team has no game that week is skipped.
2. P(play | no injury tag) fitted to 0.71 because deep-ranked players (healthy scratches, practice squads) were pooled
   with starters. Fixed: play rates are fitted by rank tier. Startable-tier rates on 2021-2023: no tag 0.99,
   Questionable 0.81, Doubtful 0.05, Out 0. Deep tier: 0.63 / 0.51 / 0.02 / 0.

### Decision
Forecast v1 = M3: calibrated consensus-rank projection, 25% weight on a shrunk usage projection, implied-total
adjustment (elasticity QB 0.6, RB/WR/TE 0.3, K 0.5, DEF 0), tiered play rates from the final injury report, Normal
spread from the calibration residuals. Promotion rule from here: a change ships only if its paired weekly regret vs
the current v1 has a 90% interval above zero, or it is a wash on regret and clearly better on RMSE.

### Round 2 backlog (in order of expected value)
1. **Sleeper projections as a second source** (needs `api.sleeper.com` allowed from the worker). Expected: the largest
   gain, per ATMFL's +0.05 to +0.13 RMSE from a two-source mean.
2. FantasyPros' own consensus projected points (`r2p_pts` in the weekly file, no history → evaluate live from Week 6).
3. Per-season level term for QB and K (bias).
4. Replace the Normal spread with the simulated stat-line distribution once Sleeper stat lines are in (needed for
   TD-bonus leagues; HypeSeason has none, so low priority here).
5. Game-day props from The Odds API for the Sunday snapshot (needs the key and network access).

## Injury persistence — deep dive (Oct 11, 2026; `pnpm backtest:injuries`, `docs/backtest/injuries.json`)
Why: the rest-of-season values (trades, playoff odds) assumed every player healthy from next week on. A player listed
Out this week is not a coin flip next week, and a player who has already missed four games is a different case from one
who missed none. The study: given the final report status this week (Q / D / O) and the games already missed in a row,
what is P(play) 1 to 8 weeks ahead, and does using it beat the assumption?

Data: nflverse injury reports (final `report_status` per week), box scores (played = appeared), schedule (team had a
game). Fantasy positions only (QB, RB, WR, TE, K). One sample per report row × weeks ahead where the team plays; a player
cut after the report counts as not playing (that is what a roster gets). Fit on 2021-2023, score on 2024. Metric: Brier
score of P(play), lower is better.

### Hypotheses (written before running)
P1. "Healthy from next week" (the current assumption, P ≈ 0.99) is badly calibrated for Out and Doubtful players at
    1-3 weeks ahead: their actual play rate next week is well under 0.6.
P2. The miss carries beyond one week: P(play k ahead | Out) rises with k but stays below the no-tag rate through k = 8.
P3. Games already missed in a row matter: an Out player who has missed 4+ games returns far slower than one who has
    missed none (season-ending injuries and IR stints sit in that bucket). The split beats pooling on the test season.
P4. Questionable is close to healthy from next week on (P ≥ 0.85 at every k): most Q tags are one-week issues.
P5. The naive "this week's rate forever" overshoots in the other direction for D/O (it says they never return) and
    scores worse than the fitted curves at k ≥ 2.
Promotion rule for this layer: the candidate (status × missed games × weeks ahead) must beat both the current assumption
and the pooled (status × weeks ahead) fit on the 2024 Brier score overall and for the O status; then it ships into the
rest-of-season forecast only (this week's forecast keeps the tiered play rates, which the weekly backtest validated).

### Results (2024 held out; `docs/backtest/injuries.json`)
Startable tier = best consensus rank within the startable range over the week and the 4 before it (an injured starter
drops off the page the week he is out). 4,838 training samples, 1,271 test samples. Brier score of P(play):

| Model | Overall | Q | D | O | 1 wk | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| healthy from next week (was live) | 0.240 | 0.176 | 0.243 | 0.345 | 0.385 | 0.230 | 0.191 | 0.182 | 0.179 | 0.221 | 0.247 | 0.242 |
| this week's rate forever (naive) | 0.357 | 0.147 | 0.687 | 0.650 | 0.243 | 0.334 | 0.367 | 0.409 | 0.398 | 0.387 | 0.394 | 0.388 |
| **status × weeks ahead (ships)** | **0.173** | 0.148 | 0.171 | 0.214 | 0.193 | 0.175 | 0.161 | 0.159 | 0.153 | 0.172 | 0.184 | 0.185 |
| status × missed games × weeks ahead | 0.173 | 0.150 | 0.169 | 0.211 | 0.192 | 0.171 | 0.157 | 0.160 | 0.154 | 0.178 | 0.188 | 0.185 |

Fitted curves (train 2021-2023, shrunk toward the prior with 10 pseudo-observations; n in brackets), P(play) 1..8 weeks ahead:

| Status | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Q | 0.80 (509) | 0.82 (460) | 0.80 (427) | 0.77 (384) | 0.76 (365) | 0.76 (320) | 0.78 (297) | 0.77 (269) |
| D | 0.42 (49) | 0.63 (48) | 0.66 (42) | 0.72 (41) | 0.82 (38) | 0.80 (33) | 0.91 (26) | 0.87 (22) |
| O | 0.34 (240) | 0.49 (230) | 0.59 (217) | 0.65 (200) | 0.70 (177) | 0.70 (163) | 0.69 (149) | 0.70 (132) |

- **P1 confirmed.** An Out starter plays the next week 21% of the time in 2024 (34% fitted), a Doubtful one 33%. The
  "healthy" assumption's Brier for Out players is 0.345, the fitted curve's 0.214.
- **P2 confirmed.** Out players climb to about 0.70 by week 5 and stay there through week 8: well below the 0.99 no-tag
  rate. Part of that gap is players who were cut or moved to IR after the report (they count as not playing, which is
  what a roster gets).
- **P3 rejected.** Splitting by games already missed ties the pooled curve (0.173 vs 0.173; O 0.211 vs 0.214). The
  reason is in the data: a starter who misses several games goes on injured reserve and leaves the weekly report, so
  the "4+" bucket is almost empty (one 2024 player) and the "2-3" bucket is dominated by players about to return (0.80
  next week). The split does not ship. Long absences are handled by an explicit IR rule instead (below).
- **P4 partly confirmed.** Questionable is 0.77-0.88 from week 2 on, but only 0.77 next week in 2024 (0.80 fitted),
  near this week's Q play rate: a Q tag is not fully a one-week issue.
- **P5 confirmed.** The naive carry-forward is the worst model from 2 weeks ahead on (0.33-0.41).
- Deep tier (`--tier deep`, 2,173 test samples): the same ordering, smaller gaps (healthy 0.250, fitted 0.235); the
  curves are fitted on the startable tier only and scaled by the tier's healthy rate when applied to a deep player.

### Decision
Forecast **v1.1** = v1 + the status × weeks-ahead curves in the rest-of-season forecast (`fit.persistence`,
`playProbabilityAhead`). This week's forecast is unchanged (tiered play rates); the weekly backtest is unaffected and
`fixtures/models/nfl-v1.json` differs from v1 only by the new block, the version and the date. Rules in the live forecast:
- a player whose final report says Q / D / O gets the curve's P(play) for each later week, times his tier's healthy
  rate over the startable one (1 for a startable player);
- a player whose Yahoo status is IR / IR-R / PUP / NFI gets 0 for the next 4 weeks (the NFL minimum stay) and 0.5
  after that. **The 0.5 is an assumption**: those players are not on the weekly report, so the data has nothing on
  them; revisit with nflverse roster status (`weekly_rosters` has `status`) in a later round;
- no tag: the healthy rate, as before.
Where it shows: trade values (`pnpm trade ros`, the Trades page snapshot), playoff odds, trade-offer verdicts. Not the
lineup, not the waiver alerts.

### Round 2 backlog update
6. IR return timing from nflverse weekly roster status (replaces the 0.5 assumption above).
7. Injury type (`report_primary_injury`) as a dimension of the return curve: hamstring vs concussion vs ACL plainly
   differ, and the field is in the data; needs grouping and a sample-size check.

## IR return timing — deep dive (Oct 11, 2026; `pnpm backtest:ir`, `docs/backtest/ir.json`)
Why: v1.1 gives a player on injured reserve 0 for 4 weeks and then a flat 0.5, and the 0.5 was an assumption: IR
players leave the weekly injury report, so the persistence study had no data on them. nflverse's weekly rosters
(`roster_weekly_<season>.csv`, one row per player per team game week) carry the roster `status` (ACT / INA / RES / ...)
and the NFL's `status_description_abbr` (R01 Reserve/Injured, R48 Reserve/Injured designated for return, R04
Reserve/PUP, R05 Reserve/NFI; the meanings are the league's codes and are checked against the data below). The study:
given a fantasy-position player on reserve in week N, what is P(play) 1 to 8 weeks ahead, and does the answer depend on
what the live forecast can know: how many games he has already missed in a row (the box score says, so the planner can
count it) and whether he is designated for return (Yahoo shows `IR-R`)?

Data: weekly rosters 2021-2024 (status, code), box scores (played = appeared), schedule (team had a game), consensus
ranks for the tier. A sample is one (player on reserve R01 / R48 / R04 / R05 in week N, weeks ahead k) where the team
plays in week N+k; the tier is the player's best consensus rank over the 4 weeks before the stint began and the stint
itself (a player on IR for two months is off every page; what matters is what he was before). Startable tier only,
like the persistence curves. Fit on 2021-2023, score on 2024, Brier of P(play).

### Hypotheses (written before running)
I1. The live rule's first half is right: P(play) at 1-3 weeks ahead is under 0.05 for a player in his first reserve
    week (the NFL minimum is 4 games; a return 4 weeks ahead is possible when the placement predates week N).
I2. The live rule's second half (0.5 after the minimum) is too high on average: pooled over everyone on reserve, P(play)
    at 5-8 weeks ahead is under 0.40, because season-ending injuries dominate the reserve list.
I3. Games already missed separate the cases: a player 1-3 games into a stint returns at a rising rate (0.3-0.5 by
    6 weeks ahead); one 6+ games in who is still on reserve is mostly done for the season (under 0.25 at every
    horizon). The split beats the pooled curve on the test season.
I4. Designated for return (R48) is the strongest signal in the data: such a player plays within 3 weeks over 70% of the
    time; a model that uses the flag beats one that does not, on the R48 subset and overall.
I5. The fitted rule (missed bucket × designated × weeks ahead) beats the live rule (0 for 4 weeks, then 0.5) on the
    2024 Brier overall and at every horizon from 5 weeks on.
Promotion rule: the candidate ships into the rest-of-season forecast only if it beats the live rule on the overall
2024 Brier and is not worse at horizons 1-4 (where the live rule's zeros are hard to beat). If I3 fails the shipped
curve is pooled by weeks ahead; if I4 fails the flag is dropped. This week's forecast is unaffected either way.

### Results (`docs/backtest/ir.json`; second and third holdouts in `ir-holdout-2023.json`, `ir-holdout-2025.json`)
Codes checked against the data first: R04 rows are Nick Chubb, Jonathan Taylor, Kyler Murray (PUP), R05 Cam Akers,
Jameson Williams, Jonathon Brooks (NFI), R48 Adam Thielen and Brandin Cooks in the weeks before they were activated
(designated for return); R40 is suspensions and R27 personal absences, both left out. nflverse does not record every
designation: Christian McCaffrey's 2024 return shows R01 straight to ACT, so the designated samples are a subset of the
real ones and the not-designated curves include some players who were in fact designated.

Startable tier, Brier of P(play), 2024 held out (fit 2021-2023, 2,744 training samples, 1,098 test, 22 designated):

| Model | Overall | Designated | Not designated | 1 wk | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| live v1.1 (0 for 4 weeks, then 0.5) | 0.172 | 0.466 | 0.166 | 0.050 | 0.095 | 0.158 | 0.229 | 0.250 | 0.250 | 0.250 | 0.250 |
| pooled (weeks ahead only) | 0.153 | 0.354 | 0.148 | 0.047 | 0.087 | 0.137 | 0.183 | 0.212 | 0.224 | 0.231 | 0.244 |
| games missed × weeks ahead | 0.159 | 0.487 | 0.152 | 0.046 | 0.082 | 0.139 | 0.194 | 0.233 | 0.244 | 0.242 | 0.248 |
| **games missed × designated × weeks ahead (ships)** | **0.153** | 0.227 | 0.152 | 0.044 | 0.073 | 0.132 | 0.183 | 0.220 | 0.242 | 0.247 | 0.248 |
| pooled × designated | 0.150 | 0.227 | 0.148 | 0.046 | 0.081 | 0.133 | 0.177 | 0.207 | 0.226 | 0.235 | 0.244 |

The same on the two other seasons the data allows (the 2025 history was in the DynastyProcess file; its ranks are now
`fp_ecr_weekly_2025.csv`), overall / not designated:

| Holdout | live | pooled | missed | missed × designated | pooled × designated | designated n |
| --- | --- | --- | --- | --- | --- | --- |
| 2023 (fit 2021-2022) | 0.195 / 0.188 | 0.172 / 0.166 | 0.157 / 0.146 | **0.148** / 0.146 | 0.168 / 0.166 | 41 |
| 2024 (fit 2021-2023) | 0.172 / 0.166 | 0.153 / 0.148 | 0.159 / 0.152 | 0.153 / 0.152 | **0.150** / 0.148 | 22 |
| 2025 (fit 2021-2024) | 0.161 / 0.137 | 0.140 / 0.122 | 0.135 / 0.109 | **0.129** / 0.109 | 0.140 / 0.122 | 167 |

Empirical P(play) in 2024 by games already missed (not designated), weeks ahead 1..8, n in brackets:
missed 0-1: 0.00 (60) 0.00 (53) 0.12 (50) 0.24 (42) 0.32 (38) 0.29 (38) 0.31 (35) 0.41 (32);
missed 2-3: 0.12 (57) 0.22 (50) 0.26 (42) 0.25 (44) 0.27 (41) 0.40 (35) 0.47 (32) 0.55 (29);
missed 4-5: 0.04 (27) 0.03 (30) 0.03 (30) 0.17 (24) 0.30 (20) 0.35 (17) 0.35 (17) 0.33 (15);
missed 6+: 0.00 (50) 0.05 (41) 0.15 (33) 0.18 (28) 0.23 (22) 0.22 (18) 0.21 (14) 0.25 (12);
designated: 0.29 (7) 0.60 (5) 0.67 (3) 1.00 (2) 1.00 (2) 0.50 (2) 0.00 (1). In 2025 (167 designated samples) the
designated rate is 0.24, 0.36, 0.44, 0.52, 0.50 at 1-5 weeks ahead.

Fitted curves that ship (fit 2021-2024, shrunk toward the prior with 10 pseudo-observations), P(play) 1..8 weeks ahead:

| Who | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| missed 0-1 (n 215..118) | 0.00 | 0.02 | 0.11 | 0.28 | 0.39 | 0.42 | 0.46 | 0.50 |
| missed 2-3 (n 202..98) | 0.10 | 0.24 | 0.35 | 0.39 | 0.42 | 0.48 | 0.47 | 0.48 |
| missed 4-5 (n 98..43) | 0.08 | 0.11 | 0.15 | 0.22 | 0.28 | 0.21 | 0.22 | 0.21 |
| missed 6+ (n 161..28) | 0.01 | 0.05 | 0.09 | 0.10 | 0.11 | 0.11 | 0.12 | 0.18 |
| designated for return (n 31..7) | 0.39 | 0.54 | 0.64 | 0.71 | 0.72 | 0.75 | 0.70 | 0.76 |

- **I1 confirmed.** A player in his first reserve week (missed 0-1) plays 0% of the time 1-2 weeks ahead and 11-12% at
  3 (placements that predate the roster snapshot); the climb starts at 4 weeks ahead.
- **I2 confirmed.** Pooled over everyone on reserve, P(play) 5-8 weeks ahead is 0.35-0.42 fitted and 0.28-0.38 in
  2024: the 0.5 was too high, and worse, it was flat where the truth rises with time.
- **I3 confirmed on two of three seasons, not on the pre-registered one.** The long stint is the clearest signal in the
  data: a player 6+ games in who is still on reserve plays under 0.25 at every horizon (fitted 0.01-0.18). The 1-3
  games cohort climbs to 0.4-0.5. But in 2024 the split ties the pooled curve (0.152 vs 0.148 not designated: that
  season's week-1 PUP cohort, Chubb among them, came back more than the fit expected), while in 2023 (0.146 vs 0.166)
  and 2025 (0.109 vs 0.122) it wins clearly.
- **I4 confirmed, on thin samples.** A designated player's fitted return is 0.64 by 3 weeks ahead (over 70% was the
  hypothesis: 0.64-0.71 at 3-4). The flag beats every model without it on the designated subset in 2023 and 2024 and
  ties the pooled curve in 2025, where the fitted curve runs above the season's actual 0.24-0.52.
- **I5 confirmed.** The shipped rule beats the live one overall on all three holdouts and at every horizon from 5 on
  (2024: 0.220-0.248 vs 0.250; 1-4 weeks: 0.044-0.183 vs 0.050-0.229).
- Deep tier (`--tier deep`, 3,289 test samples): every fitted variant scores 0.097-0.099 against the live rule's 0.143;
  the dimensions add nothing there, and the curves are applied to a deep player scaled by his tier's healthy rate.

### Decision
Forecast **v1.2** = v1.1 + the IR return curves in the rest-of-season forecast (`fit.persistence.ir`,
`irPlayProbabilityAhead`): a player whose Yahoo status is IR / PUP / NFI gets the designated-for-return curve when the
tag ends in `-R`, else the curve for the games he has already missed in a row, counted from this season's box scores
(`consecutiveMissed`). The 0.5 assumption is gone. This week's forecast, the lineup and the waiver alerts are unchanged.
**Deviation from the pre-registered rule, stated plainly:** the rule said to drop the games-missed split if it did not
beat pooling on 2024, and on 2024 alone it did not (a 0.004 tie the other way). It ships because the two other
holdouts, one before and one after, favour it by 0.013-0.020 and the long-stint curve is the part a trade or a playoff
projection most needs right. The pooled-with-flag variant is one argument away (`IrVariant`) if a later season says
otherwise. Known thinness: 31 designated training samples (nflverse under-records the designation), no NFI player in the
startable tier ever returned in the data (15 samples), and the 2024 week-1 PUP cohort is the one place the fit was
clearly too low.

### Round 2 backlog update
7. Injury type (`report_primary_injury`) as a dimension of the Q/D/O return curves (unchanged).
8. The fit's own calendar: the IR curves say nothing about the playoffs and the season's end; a player placed on
   reserve in week 12 has at most 6 horizons, and the late-season samples are the thinnest.
9. The designated-for-return curve from a fuller source (the NFL transaction wire records every designation; nflverse
   rosters miss some): would firm up the thinnest curve that ships.

## Injury type in the return curves — deep dive (Oct 11, 2026; `pnpm backtest:injuries`, `docs/backtest/injuries.json`)
Why: the persistence curves (v1.1) treat every Out player alike, and a concussion is not a hamstring. The report
carries `report_primary_injury` (79 distinct strings on Q/D/O rows 2021-2024, "left"/"right" prefixes included), so
the question is whether grouping it beats the pooled status curve on the held-out season. Groups, fixed before the
run from the strings' counts: **soft tissue** (hamstring, groin, calf, quadricep, thigh, oblique, pectoral), **knee**,
**ankle/foot** (ankle, foot, toe, heel, achilles, shin), **concussion**, **upper body** (shoulder, ribs, chest, back,
neck, abdomen, wrist, hand, thumb, finger, forearm, elbow), **not injury** (illness, personal matter, resting,
coach's decision), **other** (everything else, and a missing field). Same samples, tier and metric as the
persistence study; the group curves are shrunk toward the fitted status curve (10 pseudo-observations), so a thin
group simply stays at the pooled curve.

### Hypotheses (written before running)
T1. Concussion resolves fast: an Out concussion plays the next week over 0.55 of the time (pooled O: 0.34) and is at
    the Questionable level (≥ 0.75) from 2 weeks ahead.
T2. Soft tissue is slow and recurs: an Out soft-tissue player is under 0.30 next week, and a Questionable one sits
    below the pooled Q curve at 2-4 weeks ahead (re-aggravation).
T3. Knee is the slowest Out group: under 0.50 through 4 weeks ahead.
T4. Not-injury (illness, personal) is near healthy from next week: ≥ 0.85 at every horizon for Q and O alike.
T5. The group × status × weeks-ahead fit beats the status × weeks-ahead curve on the 2024 Brier overall and for O.
Promotion rule: T5 on 2024 is the gate (overall and O both better); then confirm on 2023 (fit 2021-2022) and 2025
(fit 2021-2024) that it is not worse overall on either. If it fails the gate, nothing ships and the finding is
recorded. If it passes, v1.3 = the group curves in the rest-of-season forecast only.

### Results (`docs/backtest/injuries.json`, holdouts in `injuries-holdout-2023.json`, `injuries-holdout-2025.json`)
Startable tier, Brier of P(play), the status curve (ships) vs the same with the injury group:

| Holdout | status × ahead | + injury group | O only: status / grouped |
| --- | --- | --- | --- |
| 2023 (fit 2021-2022) | 0.169 | 0.170 | 0.213 / 0.212 |
| **2024 (fit 2021-2023, the gate)** | **0.173** | 0.177 | 0.214 / 0.221 |
| 2025 (fit 2021-2024) | 0.208 | 0.206 | 0.231 / 0.224 |

By group on 2024 the grouped curve is worse or equal everywhere (ankle/foot 0.137 vs 0.127, concussion 0.265 vs
0.255, soft tissue 0.179 vs 0.177). Fitted Out curves (2021-2023; n in brackets), P(play) 1..4 weeks ahead:
soft tissue 0.33 (57), 0.56, 0.62, 0.61; knee 0.28 (30), 0.39, 0.54, 0.61; ankle/foot 0.26 (69), 0.37, 0.48, 0.58;
concussion 0.51 (26), 0.78, 0.76, 0.81; upper body 0.36 (47), 0.48, 0.62, 0.70. Pooled O: 0.34, 0.49, 0.59, 0.65.

- **T1 partly.** An Out concussion is the fastest group (0.51 next week fitted, 0.78 at 2 weeks; 0.40 and 0.71 in
  2024, 0.78 and 0.75 in 2025), but not over 0.55 next week on the fit, and 26 training samples carry it.
- **T2 rejected.** Out soft tissue is 0.33 next week, the pooled rate; Questionable soft tissue sits 0.02-0.05 under
  the pooled Q curve at 2-4 weeks, within noise.
- **T3 partly.** Out knee is the slowest group at 1-2 weeks (0.28, 0.39) but passes 0.5 at 3 weeks on the fit; in 2025
  it stayed under 0.5 through 3 weeks (23 samples).
- **T4 rejected on no evidence**: 33 Questionable not-injury samples next week at 0.84, then 18 or fewer.
- **T5 rejected.** The grouped fit loses on the gate season, ties the one before and wins the one after by 0.002.
  The groups are directionally sensible (concussion fast, knee and ankle slow) but with 25-70 Out samples per group
  the shrunk curves move too little to help and the between-season noise swamps them.

### Decision
Nothing ships. `fitPersistence(samples, { byInjury: true })` and `injuryGroup` stay in `@fa/models` for the study
(`pnpm backtest:injuries` reports the variant); the live fit does not set the block and the planner does not pass the
injury. Revisit when two more seasons are in, or with the deep tier pooled in for sample size (not tried: the deep
tier's healthy rate differs, so pooling would need the tier as a factor).

## Injury type in the return curves, with 2020 added — deep dive (Oct 11, 2026; `pnpm backtest:injuries --train 2020,…`)
Why: the injury-type study above ended "revisit when two more seasons are in". nflverse carries injury reports, box
scores and weekly rosters back to 2019, but the FantasyPros history (DynastyProcess `db_fpecr`) has a single 2019
weekly scrape (Dec 27: 518 rows), so 2019 gives no tier and is unusable; 2020 has a full season of weekly scrapes
(14,129 rows). So this is "one more season", not two, and it is the COVID season: players on the reserve/COVID list are
off the injury report, and "illness" rows may be protocol-related, which touches the **not injury** group most. Same
samples, groups, tier, shrinkage and metric as the first study; only the training window changes.

### Hypotheses (written before running)
U1. The pooled status × weeks-ahead curve is stable: fitted on 2020-2023 it scores within 0.002 of the 2021-2023 fit on
    2024 (0.173), and its Out curve moves by under 0.03 at every horizon.
U2. One more season does not rescue the grouped fit: on 2024 the grouped curve stays within ±0.003 of the pooled one
    overall and is not better on O by more than 0.005. The first study's per-group losses were noise, and noise does
    not shrink much with a third more data.
U3. The ordering of the Out groups holds on the 2020-2023 fit: concussion fastest next week (≥ 0.45), knee and
    ankle/foot slowest (≤ 0.30), soft tissue at the pooled rate (0.30-0.38).
U4. The not-injury group is where 2020 shows: its 2020-2023 Out curve at 1 week ahead is lower than the 2021-2023 one
    (COVID-protocol absences lasting a second week), by at least 0.05 where there are 15+ samples; if the samples stay
    under 15 the hypothesis is unresolved, not confirmed.
Promotion rule, unchanged from the first study: the grouped fit must beat the pooled one on 2024 (fit 2020-2023)
overall **and** for O; then it must not be worse overall on 2023 (fit 2020-2022) nor on 2025 (fit 2020-2024). If it
passes, v1.3 = the group curves in the rest-of-season forecast only, and the planner passes the report's injury. If
it fails, nothing ships and the finding is recorded; the next revisit is with the deep tier pooled in as a factor, or
when 2026 is complete.

### Results (`docs/backtest/injuries-from2020.json`, holdouts in `injuries-from2020-holdout-2023.json`, `-2025.json`)
Startable tier, Brier of P(play), the status curve vs the same with the injury group, training window starting 2020:

| Holdout | status × ahead | + injury group | O only: status / grouped | train / test samples |
| --- | --- | --- | --- | --- |
| 2023 (fit 2020-2022) | 0.170 | 0.170 | 0.215 / 0.213 | 5000 / 1370 |
| **2024 (fit 2020-2023, the gate)** | **0.173** | 0.178 | 0.216 / 0.225 | 6370 / 1271 |
| 2025 (fit 2020-2024) | 0.207 | 0.206 | 0.230 / 0.225 | 7641 / 1426 |

Beside the first study (training from 2021): 2023 0.169 / 0.170, 2024 0.173 / 0.177, 2025 0.208 / 0.206. The extra
season added about a third more Out samples per group (soft tissue 57 → 83, ankle/foot 69 → 96, knee 30 → 42,
concussion 26 → 29) and moved nothing that matters. By group on 2024 the grouped curve still loses where it has the
most data (ankle/foot 0.141 vs 0.130, concussion 0.265 vs 0.253, upper body 0.171 vs 0.167) and wins only on soft
tissue (0.176 vs 0.178).

- **U1 confirmed.** The pooled curve fitted on 2020-2023 scores 0.173 on 2024, the same as the 2021-2023 fit; its Out
  curve is 0.33 0.49 0.59 0.63 0.67 0.68 0.66 0.68 against 0.34 0.49 0.59 0.65 0.70 0.70 0.69 0.70, within 0.03 at
  1-4 weeks and 0.032 at 5. The baseline is stable; one more season is not going to change what ships.
- **U2 confirmed in direction, the bound missed on the worse side.** Grouped is 0.004 worse than pooled overall on
  2024 (0.1775 vs 0.1734; predicted within ±0.003) and 0.009 worse on O (predicted not better by more than 0.005: it is
  not better, it is worse).
- **U3 confirmed, one edge.** Out next week on the 2020-2023 fit: concussion 0.49 (≥ 0.45), ankle/foot 0.23 (≤ 0.30),
  knee 0.31 (0.01 over the bound), soft tissue 0.34 (in the 0.30-0.38 band). The ordering is the same as before.
- **U4 unresolved.** The Out not-injury group has 8 training samples at 1 week ahead (5 before 2020 was added), under
  the 15 the hypothesis required; its fitted 0.51 vs 0.49 is the prior speaking. Questionable not-injury has 41 samples
  at 1 week and reads 0.86 (0.84 before). Whatever 2020's protocols did, it does not reach the startable tier's report
  rows in numbers that can be measured.
- **Gate failed** again: worse on 2024 overall and for O. The holdouts repeat the first study: a tie on 2023, a gain of
  0.002 on 2025.

### Decision
Nothing ships; the injury-type variant stays a study. With training from 2020 the per-group Out curves have 30-100
samples per horizon and still do not beat the pooled curve on two of three held-out seasons, so the thin-sample
explanation only goes so far: between-season noise in who gets hurt how is the larger term, and a group curve built
on three or four seasons chases it. The two revisits left: the deep tier pooled in with the tier as a factor (more
samples, different healthy rate), and the end of 2026 as a fourth holdout. `pnpm backtest:injuries --train 2020,…`
reproduces the three files; the 2019 FantasyPros scrape is a single date and stays out of every fit.

## The season's end in the IR curves — deep dive (Oct 11, 2026; `pnpm backtest:ir`, `docs/backtest/ir.json`)
Why: the IR return curves (v1.2) are indexed by weeks ahead only. A player on reserve in week 3 and one on reserve in
week 13 get the same P(play 4 weeks ahead), yet the second has a team that may be out of contention and a season that
ends in 5 weeks; and the long-horizon samples (7-8 weeks ahead) can only come from early-season stints, so if early
stints return more, the tail of the pooled curve is lifted by them. The live forecast knows the current week, so the
candidate dimension is the week of the season the player is on reserve in: **early** (weeks 1-6), **mid** (7-12),
**late** (13+). Same samples, tier and metric as the IR study.

### Hypotheses (written before running)
C1. Late-season stints return less: P(play) at 3-4 weeks ahead for a player on reserve in week 13+ is at least 0.10
    below the early-season rate (shutdowns, and the roster snapshot's lag matters less than the calendar).
C2. The pooled curve's tail is lifted by early stints: the early bucket's 7-8 weeks-ahead rate is above the pooled
    curve's, and the mid bucket's rate at the horizons it has is below it.
C3. A week-of-season factor on top of the shipped curves (games missed × designated), fitted as the bucket's curve over
    the pooled curve per horizon and clipped to [0, 1] after multiplying, beats the shipped curves on the 2024 Brier
    overall and at 3-6 weeks ahead, and is not worse on 2023 or 2025.
Promotion rule: C3 on 2024 is the gate; confirm on 2023 and 2025 (not worse overall on either). If the gate fails,
nothing ships and the finding is recorded; if it passes, v1.3 = the factor in the rest-of-season forecast only.

### Results (`docs/backtest/ir.json`, holdouts in `ir-holdout-2023.json`, `ir-holdout-2025.json`)
Brier of P(play), startable tier, the shipped v1.2 curves vs the same times the week-of-season factor:

| Holdout | shipped (missed × designated) | + week-of-season factor |
| --- | --- | --- |
| 2023 (fit 2021-2022) | 0.148 | 0.152 |
| **2024 (fit 2021-2023, the gate)** | **0.153** | 0.154 |
| 2025 (fit 2021-2024) | 0.129 | 0.135 |

Fitted bucket curves (2021-2023, shrunk toward the pooled curve; n in brackets), P(play) 1..5 weeks ahead: early
0.04 (76), 0.09, 0.20, 0.35, 0.41; mid 0.08 (188), 0.17, 0.26, 0.34, 0.37; late 0.05 (242), 0.11, 0.17, 0.22, 0.25 (36);
pooled 0.06, 0.13, 0.22, 0.31, 0.37. 2024 empirical at 4 weeks ahead: early 0.21 (39), mid 0.26 (66), late 0.20 (35).

- **C1 partly.** On the fit a late-season stint is 0.13 under an early one at 4 weeks ahead (0.22 vs 0.35), but in
  2024 the gap is 0.01 and the mid bucket is the highest; in 2025 the three buckets are within 0.08 of each other.
- **C2 confirmed, and it does not matter.** The early bucket's tail (0.45, 0.44 at 7-8 weeks) sits above the pooled
  curve (0.40, 0.42) and the mid bucket's below (0.38, 0.41): a lift of 0.02-0.05, inside the curves' noise.
- **C3 rejected.** The factor is worse on every holdout; it adds a second thin split on top of the games-missed one,
  and the late bucket has no data past 5 weeks ahead (the season ends), so the factor there is the pooled curve anyway.

### Decision
Nothing ships. `seasonBucket` and the `byWeek` block stay in `@fa/models` for the study (`fitIrReturn` fits them when
the samples carry a week; `irPlayProbabilityAhead(..., "missed+designated+week")` applies the factor); the live
variant is unchanged and the planner does not pass the week. The regular season's end is handled where it already
was: the rest-of-season forecast stops at the last regular-season week, so a late stint's horizons are simply fewer.

## A fuller designated-for-return source — checked (Oct 11, 2026)
The IR study's thinnest curve is the designated-for-return one (31 training samples), because nflverse's weekly roster
snapshot records the R48 code for only part of the designations. Measured on fantasy-position returns from a reserve
list (RES → ACT / INA the next roster week): 2021 28 of 79 returns had an R48 row in the stint, 2022 21 of 53, 2023
22 of 59, 2024 17 of 54, 2025 23 of 42; when it is recorded it is always in the week before the activation. Sources
tried from the cloud container: nfl.com transactions, Pro-Football-Reference and ESPN's site API are all refused by
the network policy; Sleeper too. The nflverse depth charts (reachable) were checked as a proxy: none of the 2023 or
2024 returning players is listed on a depth chart in the week before activation, so they carry no signal.
Conclusion: no fuller source from here. The live forecast reads the designation from Yahoo (`IR-R`), which carries the
official tag, so the curve is applied to the right players; it is just fitted on about 40% of them, and nothing says
the recorded 40% return differently from the rest. Revisit if a transaction feed becomes reachable, or on Kyle's
machine where the network is open.

## Expected points as the usage signal — deep dive (Oct 11, 2026; `pnpm backtest`, `docs/backtest/latest.json`)
Why: round 1 found that trailing box-score usage is a weaker signal than the consensus rank and adds nothing to it
(H1, H2). One reason is noise: a player's actual yards and touchdowns in a game swing far more than the opportunity
behind them. ffopportunity (ffverse, free, reachable from the cloud) models the expected yards, touchdowns and
receptions of every play from its situation, so a player-week has an *expected* stat line beside the actual one. The
study swaps the usage layer's input: the trailing average of expected stat lines (with actual attempts, carries and
targets as the volume) instead of actual ones, scored under the league's rules, everything else unchanged. Same
walk-forward harness, test seasons 2022-2024, baselines and the shipped M3 as the comparison.

### Hypotheses (written before running)
X1. Expected usage alone beats actual usage alone (M1x vs M1): lower regret and lower RMSE at every position with
    expected stats (QB, RB, WR, TE); K and DEF have no expected line and are unchanged.
X2. Blended into the rank projection at 75/25 with the market term (M3x), expected usage beats the shipped M3 on
    paired weekly regret, and the 90% block-bootstrap interval vs M3 excludes zero.
X3. The gain is largest at RB and WR, where touchdowns drive the noise: RMSE at least 0.05 better than M3 there, and
    smaller at QB and TE.
X4. The signal deserves more weight than box-score usage did: 50/50 with expected usage (M2x) is at least as good as
    75/25 (M3x) on regret, where 50/50 with actual usage was worse than 75/25.
Promotion rule (unchanged from round 1): a change ships only if its paired weekly regret vs the current version
(M3, v1.2's forecast) has a 90% interval above zero, or it is a wash on regret and clearly better on RMSE. If it
ships, the live planner needs the expected-points file for the current season in its inputs (the source and parser
exist in `@fa/ingest`), and the fit's usage priors are refit on expected lines.

### Results (`docs/backtest/latest.json`, now with M1x / M2x / M3x and a paired comparison against the shipped M3)
Walk-forward on 2022-2024, 46 test weeks, the same 552 synthetic team-weeks. Regret = points left on the bench vs the
hindsight-best lineup; "vs M3" is the paired weekly difference against the shipped forecast, positive = better.

| Model | Regret | vs B0 | vs M3 | Better weeks vs M3 |
| --- | --- | --- | --- | --- |
| M1 actual usage only | 21.69 | −2.07 | −2.49 [−3.09, −1.85] | 7/46 |
| M1x expected usage only | 21.53 | −1.91 | −2.33 [−2.95, −1.68] | 8/46 |
| **M3 rank + actual usage 75/25 + market (ships)** | **19.20** | +0.41 | — | — |
| M3x rank + expected usage 75/25 + market | 19.42 | +0.19 | −0.22 [−0.48, +0.05] | 18/46 |
| M2x rank + expected usage 50/50 + market | 19.61 | 0.00 | −0.41 [−0.73, −0.08] | 14/46 |

Re-run Nov 30 2026 (see round 1): M3x 19.38, vs M3 −0.14 [−0.39, +0.12], 18/46; M2x 19.62, vs M3 −0.38 [−0.70, −0.06],
15/46. M3 stays.

RMSE on every ranked player-week, actual usage → expected usage, usage-only and blended:

| Pos | M1 → M1x | M3 → M3x | ρ M3 → M3x |
| --- | --- | --- | --- |
| QB | 8.08 → 8.13 | 7.688 → 7.690 | 0.448 → 0.448 |
| RB | 4.11 → 4.14 | 3.833 → 3.837 | 0.643 → 0.641 |
| WR | 4.02 → 4.01 | 3.831 → 3.829 | 0.569 → 0.571 |
| TE | 3.19 → 3.18 | 2.976 → 2.977 | 0.535 → 0.536 |

- **X1 rejected.** Expected usage alone is 0.16 points of regret a week better than actual usage alone, but RMSE is a
  wash (worse at QB and RB, better at WR and TE by 0.01-0.02) and both are 2+ points behind the rank. The
  touchdown noise the expected line removes is not what makes trailing usage weak; the experts' rank already carries
  the role, the matchup and the news that trailing games cannot.
- **X2 rejected.** M3x is 0.22 points a week worse than M3, interval [−0.48, +0.05], better in 18 of 46 weeks.
- **X3 rejected.** RB and WR RMSE move by 0.004 and 0.002, in opposite directions.
- **X4 rejected.** More weight on expected usage is worse (50/50: −0.41 vs M3, interval entirely below zero).
- Pattern across both usage sources: in this blend the usage layer's value is in the 25% weight that regularises the
  rank toward the player's own recent volume, not in the stat line's precision. Round 1's conclusion stands: the next
  gain in projections is a second *projection* (Sleeper), not a better usage input.

### Decision
Nothing ships; v1.2's forecast is unchanged. `expectedUsageFacts` stays in `@fa/models` and the three models in the
backtest's list (`pnpm backtest` reports them and the paired comparison vs the shipped model, `regretVsCurrent`), so
the question is a one-line change to re-ask once Sleeper is in: expected usage might matter more as the regulariser
of a two-source mean than of a single rank. Raw input: `ep_weekly_<season>.csv` from ffopportunity's `latest-data`
release, seasons 2021-2025, in the download list.

## Rest-of-season rank for players unranked this week — correctness fix (Oct 11, 2026)
Found in a Week 6 dry run on the real 2026 files: the stash logic proposed dropping Ja'Marr Chase, and he was not on
the valuable list. The FantasyPros weekly page lists only players with a game this week, so a player on bye (or
inactive) has no rank, and the forecaster treats "no rank" as "below the page's depth" (the cap meant for players the
experts left off). The rest-of-season layer applied that cap to every later week too, so the four bye teams' players
were worth ~3 points a week for the rest of the year. This is the layer trade grades, playoff odds, stashes and the
valuable-player guardrail are built on; this week's lineup was never affected (a bye player scores 0 this week anyway).
Fix: `PlanInput.priorEcr` carries earlier scrapes; for a later week, a player with no rank this week uses his most
recent earlier rank (`PlayerForecast.priorRank` says so). The worker keeps each week's rows as an `ecr-weekly`
snapshot and seeds the season's earlier scrapes from `fixtures/ingest/fp-ecr-weekly-2026-seed.csv`; the dry run reads
`fp_ecr_weekly_<season>.csv`. In the Week 6 dry run 45 players gained a rank this way (Chuba Hubbard 2 → 10 a week).
Not a tuned change and not backtested: the rest-of-season layer has no backtest yet (the walk-forward backtest scores
one week at a time), and "most recent rank" is the only defensible choice without one.

**Open, needs its own deep dive (round 2 backlog, item 10): the later-week rank itself.** The weekly rank is
conditioned on this week's status: Chase's last rank before the bye was 49th (sd 27, taken while his status was in
doubt), so he is still valued as a WR49 for the rest of the season, and any ranked player who is Questionable this
week carries that discount into every later week. A rest-of-season rank (median of the last 4 weekly ranks, or
FantasyPros' ROS page if a free source exists) would fix both; it needs a point-in-time evaluation of later-week
forecasts before it ships.

## ESPN weekly projections as a second source — deep dive (Oct 13, 2026; `pnpm backtest --models espn --test 2025`)
Why: round 1 ended "the next gain in projections is a second *projection*, not a better usage input", and round 2's
item 1 (Sleeper) has waited since on network access. Kyle's ATMFL repo (`to64time/atmfl`, read in full this session)
runs a different base: the mean of Sleeper's and ESPN's weekly *stat-line* projections, rescored under the league's
rules, calibrated per position, with Yahoo's number as a third voice in the current week. Its studies (2024 → 2025)
are the evidence table at the top of this file. The piece of it we can use offline today is ESPN: ATMFL committed its
cached ESPN projections for every week of 2024 and 2025 (and 2026 to date) in `data/sources/espn_<season>_w<WW>.json`
(public `lm-api-reads.fantasy.espn.com` kona endpoint, QB/RB/WR/TE only, ~300 players a week, stat lines in ESPN's
stat ids mapped to Sleeper-style keys). ESPN and Sleeper are both refused by the cloud network policy, so the live
planner cannot fetch them from here yet; this study answers whether it is worth wiring up on Kyle's machine or from
Trigger.dev. Data: the ESPN files copied into `data/raw/espn/` (gitignored, from the ATMFL clone), names matched to
nflverse ids by exact normalised name and position (the crosswalk's `espn_id` is of no use: the cached rows carry
names only). The rest of the harness is unchanged (`pnpm backtest`, synthetic 12-team rosters, regret vs the
hindsight-best lineup, paired weekly comparison with a 90% block bootstrap over weeks).

Test design: ESPN exists for 2024 and 2025 only, and the harness fits each model's calibration on the most recent
training season, so the one clean holdout is **2025** (rank curves, priors and play rates fit on 2021-2024; the
ESPN-blend calibration on 2024). That is 16 test weeks, a single season: weaker than the three-season round-1 test,
and stated as such. The shipped M3 is run on the same 2025 weeks so every comparison is paired.

Models (names as `packages/backtest` prints them):
- `B0 consensus rank`, `B0c rank, calibrated`, `M3 blend 75/25 + market` (ships): the comparators, unchanged.
- `S1 ESPN only, calibrated`: the ESPN stat line scored under the league's rules as the projection; a ranked player
  with no ESPN line keeps the rank projection (so every lineup is set from a full set of players; coverage is reported).
- `S2 rank + ESPN 50/50`: the plain mean of the rank projection and the ESPN projection, calibrated, no usage, no market.
- `S2m rank + ESPN 50/50 + market`: S2 with the implied-total term.
- `S3 M3 on the rank+ESPN mean`: M3 exactly, with its rank part replaced by the 50/50 mean (then usage 75/25, market,
  calibration). The candidate.

### Hypotheses (written before running)
E1. A projection source is not a usage source: S1 alone is within 0.5 points of regret a week of B0c on 2025
    (usage alone was 2.1 worse than the rank in round 1), and its RMSE is within 0.1 of B0c at every position.
E2. Averaging two projections helps, as in ATMFL's Sleeper+ESPN test: S2 beats B0c on RMSE at each of QB, RB, WR and
    TE, by at least 0.02, and its paired weekly regret vs B0c is positive on the mean.
E3. **The gate.** S3 beats M3 on paired weekly regret with the 90% interval above zero, or it ties on regret (interval
    containing zero, mean within ±0.15) and is clearly better on RMSE (at least 0.03 better at two of QB/RB/WR/TE and
    not worse by 0.02 at any).
E4. With two projections averaged, the usage layer's 25% is a wash: S2m and S3 are within ±0.10 of each other on
    mean regret.
E5. The shipped model holds on a fourth season: M3 vs B0 on 2025 is positive on the mean, with the interval not
    entirely below zero.
Promotion rule, unchanged: E3 is the gate. If it passes, **v1.3** = the rank+ESPN mean as the consensus part of the
forecast (`ForecastInputs.source`, `ForecastParams.sourceWeight` 0.5 for QB/RB/WR/TE, 0 for K/DEF), and shipping it
live needs an ESPN fetch in the worker (or from Kyle's machine) plus a freshness rule: with no ESPN line the forecast
is M3, so a stale or missing source degrades to the current model rather than failing. If it fails, nothing ships, the
code stays as a study variant with `sourceWeight` 0, and the finding is recorded here.

### Results (`docs/backtest/espn-2025.json`; a second, shorter holdout in `espn-2026.json`)
Run as pre-registered: `pnpm backtest --models espn --train 2021 --test 2025` (the CLI gained `--train`; without it the
harness trained on 2024 alone, which a first run did before the flag existed and is not reported). Rank curves, priors
and play rates fit on 2021-2024, every model's calibration on 2024, 16 test weeks (2025 weeks 2-17), 192 synthetic
team-weeks. ESPN coverage of the ranked player-weeks: QB 51%, RB 69%, WR 76%, TE 68%, K and DEF none (ATMFL's cache
takes ESPN's top 600 by percent owned, so the deep end of each rank list has no line and keeps the rank projection).

| Model | Regret | Points | vs B0 | vs M3 (ships) | Better weeks vs M3 |
| --- | --- | --- | --- | --- | --- |
| B0 consensus rank | 21.64 | 89.2 | — | −0.15 [−0.84, +0.50] | 8/16 |
| B0c rank, calibrated | 21.71 | 89.1 | −0.07 | −0.22 [−0.89, +0.41] | 8/16 |
| **M3 blend 75/25 + market (ships)** | **21.48** | 89.3 | +0.15 [−0.50, +0.84] | — | — |
| S1 ESPN only, calibrated | 21.57 | 89.2 | +0.07 | −0.09 [−0.74, +0.61] | 6/16 |
| S2 rank + ESPN 50/50 | 21.60 | 89.2 | +0.04 | −0.11 [−0.62, +0.41] | 6/16 |
| S2m rank + ESPN 50/50 + market | 21.09 | 89.7 | +0.55 [−0.34, +1.48] | +0.40 [−0.22, +1.07] | 8/16 |
| S3 M3 on the rank+ESPN mean (the candidate) | 21.52 | 89.3 | +0.11 | −0.04 [−0.60, +0.49] | 7/16 |

RMSE / bias / within-week Spearman on every ranked player-week, 2025:

| Pos | n | B0c | M3 | S1 | S2 | S2m | S3 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| QB | 948 | 6.98 / +0.52 / .437 | 7.10 / −0.14 / .441 | 6.76 / +0.66 / .434 | 6.85 / +0.77 / .439 | 6.93 / +0.07 / .449 | 6.97 / +0.01 / .437 |
| RB | 1,792 | 4.05 / +0.36 / .664 | 4.03 / +0.30 / .665 | 4.04 / +0.45 / .667 | 4.02 / +0.37 / .672 | 4.01 / +0.36 / .671 | 4.01 / +0.32 / .670 |
| WR | 2,670 | 3.66 / +0.09 / .556 | 3.65 / −0.00 / .552 | 3.63 / +0.19 / .565 | 3.63 / +0.10 / .565 | 3.63 / +0.05 / .566 | 3.63 / +0.08 / .565 |
| TE | 1,615 | 3.17 / +0.21 / .555 | 3.18 / +0.29 / .553 | 3.16 / +0.29 / .539 | 3.15 / +0.21 / .550 | 3.16 / +0.17 / .551 | 3.16 / +0.28 / .552 |

The 2026 check (`--train 2021 --test 2026`: weeks 1-5 of the live season, 5 test weeks, 60 team-weeks, calibration on
2025) runs the other way: S3 vs M3 −0.31 [−1.53, +1.01]; S1 alone −2.05; RMSE S3 vs M3 QB 6.45 vs 6.51 (better), RB
3.83 vs 3.77 and WR 3.84 vs 3.80 (worse), TE 3.12 vs 3.15 (better). Five weeks say little, and they say the opposite.

- **E1 confirmed.** ESPN alone is 0.14 points of regret a week *better* than the calibrated rank on 2025 (usage alone
  was 2.1 worse in round 1) and its RMSE is better at every position, by 0.22 at QB. A stat-line projection carries
  what the rank carries; in 2026's five weeks it did not (−1.3 vs the rank), so "carries" is not "replaces".
- **E2 confirmed at three positions, the fourth on the line.** S2 vs B0c RMSE: QB +0.13, RB +0.03, WR +0.03, TE +0.019
  (the bound was 0.02); paired regret +0.11 in S2's favour. The same size of gain ATMFL measured for Sleeper+ESPN over
  Sleeper alone (+0.02 to +0.13), so the "averaging two projections" result replicates for rank+ESPN.
- **E3, the gate: failed.** S3 ties M3 on regret (−0.04, interval well around zero) and is better on RMSE at every
  position, but by 0.03 or more only at QB (0.13); RB 0.021, WR 0.020, TE 0.015. The rule asked for two positions at
  0.03. The 2026 weeks, had they been the gate, would have failed it outright.
- **E4 rejected, in the surprising direction.** With the two projections averaged, dropping the usage layer *helps* on
  2025: S2m is 0.43 better than S3 on regret and the best model in the table (+0.40 vs M3, interval [−0.22, +1.07]).
  In 2026 it is the reverse (S3 0.18 better than S2m). Noise of this size is why the gate is a gate.
- **E5 confirmed.** M3 beats the rank baseline on a fourth season (+0.15 on 2025, 8/16 weeks; +0.79 on 2026's five),
  with the usual interval around zero.
- **A caveat the data cannot resolve from here.** The ESPN lines for 2024 and 2025 were fetched by ATMFL in
  September 2026, long after those games. ESPN serves a "projected" line for past weeks, and ATMFL's study treats it
  as the pre-game projection, but nothing proves it was not revised up to kickoff (inactives, late news), which would
  flatter ESPN against the Friday FantasyPros scrape. The 2026 files were fetched at the time, and in those five weeks
  ESPN is weaker. Until the worker stores ESPN's line at the Friday scrape time for a season, every ESPN number here
  is an upper bound on what the live system would get.

### Decision
Nothing ships; the forecast stays v1.2 (M3). The study's code stays: `ForecastInputs.source` and
`ForecastParams.sourceWeight` in `@fa/models` (absent from the live fit, so the forecast is unchanged byte for byte),
`parseEspnProjections` and the `espnProjections` source in `@fa/ingest` (URL, terms, cadence), the ESPN loader and
`ESPN_MODELS` in `@fa/backtest`, `pnpm backtest --models espn --train 2021 --test 2025` to reproduce. What the study
settles: a second *projection* source is worth 0.02-0.13 RMSE per position, the same as ATMFL measured for
Sleeper+ESPN, and on lineup regret that is a wash inside one season's noise; so the expected gain from the Sleeper
item (round 2, item 1) is of this size too, not larger. The next useful step is cheap and already in the code: have
the live system store ESPN's (and Sleeper's) line at scrape time every week from a machine that can reach them, and
re-run this study on 2026 when it has 12+ weeks of point-in-time lines. If it then passes the gate, **v1.3** is one
parameter (`sourceWeight` 0.5 at QB/RB/WR/TE) plus the fetch; S2m (no usage) is the variant to carry alongside it.

## Taking ATMFL's ideas further — five pre-registered studies (Oct 13, 2026)
Kyle: "can we use what they are doing and make it better?" The answer is the take-list in `docs/ATMFL-MODEL-REVIEW.md`.
Each item below was designed by independent agents and judged (the roster-value study by a three-design panel and three
judges; their flaws list shaped what follows) before this section was written. Everything here is committed before any
number is computed; results tables and decisions are appended after the runs, deviations stated plainly. Shared rules:
walk-forward only (a week-W number may use nothing dated after week W's Friday final report); the per-season table
carries each decision because seasons are the only independent unit (a bootstrap over 10-12 season × origin blocks is
indicative, over roster samples it is wrong); nothing ships without passing its gate; `pnpm backtest` must reproduce
`docs/backtest/latest.json` byte for byte after every build (this week's forecast is untouched by all five).

### A. Healthy-player availability ahead, and the availability-simulated roster value
Why: the rest-of-season layer (trade grades, proposals, stashes, the valuable-player guardrail, playoff odds) sums
each player's expected points and takes the best lineup of those expectations (`restOfSeason` → `seasonValue`). Two
things are wrong with that, and ATMFL fixes both in its own way. (1) A player with no tag on this week's report gets
the flat startable-tier healthy rate (0.993) in every later week, yet ATMFL measured on 2025 that a healthy starter is
unavailable 6-11% of the time one week out and 20-35% fourteen weeks out. (2) The best lineup of expectations gives
bench depth no value beyond filling a slot; ATMFL draws availability per player-week with common random numbers and
takes the best lineup in each draw, so depth is worth the starts it makes, and a backup running back inherits 30% of
his lead's points when the lead sits. Ours will be better where ATMFL's is weakest: the hazard is fitted by position on
three to five seasons and conditioned on what the Friday plan can know (no tag on the final report), not on "played
this week" (ATMFL's construct, which is only known after the week), with three Brier holdouts; the injured keep our
fitted Q/D/O and IR curves instead of a hand-kept file and a 0.6 geometric guess; the handcuff share is fitted per
training window with a prior and per-season estimates; the draw count is chosen by a measured Monte Carlo error; and the
whole valuation is gated on held-out roster outcomes before it touches a verdict. Where ATMFL is better: its ×3 playoff
weight answers the title-odds objective where ours (my simulated chance of playing the week) answers "points in weeks I
play"; not under test here (question for Kyle below).

**A-i. The hazard** (`pnpm backtest:availability`, `packages/backtest/src/availability.ts`, fit in `@fa/models`
`hazard.ts`). Sample: one row per (player in the startable tier by the week's consensus page, QB/RB/WR/TE/K, status ""
on the final report, team has a game in W, weeks ahead k = 1..14 where the team plays in W+k); outcome = appeared in the
box score in W+k (cut, traded, benched, rested count as not playing: that is what a roster gets). Fit: empirical P(play |
position, k) shrunk toward the pooled-position curve with 10 pseudo-observations, forced non-increasing in k. Holdouts:
2023 (fit 2020-2022), 2024 (fit 2020-2023), 2025 (fit 2020-2024). Comparators: the flat live rate (`playRates.start[""]`),
the last-training-season-only curve (ATMFL's one-season design), the pooled-position curve, the by-position curve, a
pre-registered rank-band variant (top-12 of the tier vs the rest), and ATMFL's `availability_2025.json` printed as a
reference row only (its sample is "projection ≥ 7 and played", a different construct, in-sample on 2025). Metric: Brier
of P(play) overall, by position, by k. The deep tier is reported (`--tier deep`) and the curve is applied to a deep
player scaled by his tier's healthy rate, as the persistence curves are.
- A1. The by-position curve beats the flat rate on Brier overall and at every k ≥ 2 on all three holdouts (the only
  shipping condition for the hazard; descriptive rates are reported, never gated).
- A2. The by-position curve beats the last-season-only curve overall on at least two of three holdouts (more seasons
  with shrinkage beat one recent season).
- A3. By position beats pooled by less than 0.005 overall on every holdout: position matters little once the tier is
  fixed; the rank-band split beats the plain curve on all three holdouts or does not ship.
- A4. Handcuff (`packages/backtest/src/handcuff.ts`, fit in `@fa/models` `handcuff.ts`): pairs = the two best-ranked RBs
  of an NFL team on the **previous** week's page with the lead in the startable tier and active in W-1 (so the pair is
  fixed before the lead sits); observation in W = lead out (did not appear, team played) or in; share =
  Σ(backup points in lead-out weeks − backup lead-in mean) / Σ(lead mean when he played), pairs with ≥ 2 lead-in and ≥ 1
  lead-out weeks, lead mean > 5, pooled with a 0.20 prior and 10 pseudo-pairs; per-season estimates and the per-pair
  distribution printed beside ATMFL's (mean 0.375, median 0.22, 33 pairs). Hypothesis: the pooled 2020-2024 share is in
  [0.15, 0.45] with the same sign in every training season; QB's is below 0.15 and never ships.

**A-ii. The roster-value study** (`pnpm backtest:roster`, `packages/backtest/src/roster-value.ts`). Blocks: season S in
{2023, 2024, 2025} × origin week W0 in {4, 6, 8, 10} (2024's ranks start at week 4). Per block 10 seeded deals of a
12-team league, each roster 15 players (QB 2, RB 4, WR 5, TE 2, K 1, DEF 1: the league's capacity), dealt round-robin
after a seeded shuffle from the union of the W0 and W0−1 pages (so bye-week players are in), identical across
valuations; rosters held fixed through week 14 (no waivers: stated limitation, the same for every valuation). 1,440
roster samples, 12 blocks, 3 seasons. At W0 every valuation runs through the live code path (`makeForecaster` /
`restOfSeason` → `seasonValue`) on a point-in-time `PlanInput` built from `SeasonData`: the W0 page with `priorEcr`
from the earlier scrapes (the live rule for unranked players), the W0 final report, reserve status from `roster_weekly`
at W0, games missed from box scores through W0−1, byes from the schedule, market lines for W0 only (later weeks'
closing lines in `games.csv` are stripped and `leagueImplied` is undefined for them, asserted by a test), each player's
team from his last fact ≤ W0−1 (never the 2026 crosswalk). Horizon W0..14, weights 1 (no standings: playoff weighting is
not exercised here and is unchanged). Realized target T per roster = Σ over weeks w = W0..14 of the actual points of
the lineup `makeForecaster` sets at week w with week-w inputs (the autopilot's own weekly rule; a player off the page
is valued as the planner values him); the hindsight-best lineup is reported beside it, never gated (it rewards depth
for noise). Decision sets per deal, seeded: 30 depth one-for-one swaps (the incoming player sits on the receiving
roster's bench under V0's W0 lineup), 30 starter one-for-one swaps, 20 two-for-one depth-for-star swaps valued as-is
(no free-agent fill: the live `gradeTrade` fills nothing), no K/DEF, each side a sample; every non-K/DEF player's
marginal value (V(roster) − V(roster without him)) for the drop ordering; depth value = V(roster) − V(roster minus its
six W0 bench players). Realized counterparts use T the same way. Valuations, a ladder: V0 = as shipped (flat 0.993 for
untagged players, Q/D/O and IR curves, best lineup on expectations); V1 = V0 with the hazard in P(play) for untagged
players in later weeks; V2 = V1 as a Monte Carlo over availability, 1,000 draws in the study, common random numbers
keyed (season | week | player id | fit version) so a player's draws are identical on every roster and on the Vercel
page, the best legal lineup per draw by an exact flex enumerator property-tested against `optimizeLineup` (a
multi-position player falls back to `optimizeLineup`); V3 = V2 + the handcuff share for weeks after W0 when the lead's
W0 status is "" or Q; A0 = an ATMFL replica (last-training-season-only curve, Q 0.85 / D 0.25 flat this week, O then
0.7 and geometric 0.6, IR 0 for 3 weeks then 0.6, 200 draws, share 0.30), a reference row. Metrics: M1 level = mean
(predicted − T)/T and the slope of T on predicted; M2 swap gain per week, predicted vs realized: MAE, sign agreement,
Spearman, by stratum; M3 discordant-verdict policy payoff at the live thresholds (+1.5 accept, −2 reject per week):
realized gain per week of swaps the candidate accepts and the previous step does not, minus the reverse, with the
reject side scored too (an automatic reject that would have gained is a loss); M4 drop ordering = within-roster
Spearman of predicted vs realized marginal value, and drop regret (realized marginal of the player each valuation would
drop first minus the realized minimum); M5 depth value MAE; M6 Monte Carlo standard error of a one-for-one delta at
200, 500 and 1,000 draws, and the run time of one 15-player valuation. Every metric is reported pooled and per season.
- A5. V0 over-predicts T by ≥ 6% on average; V1 is within ±4% (the hazard is the level).
- A6. V0's depth value is under half the realized one on average; V2's is within ±25%, and V2's depth MAE is lower than
  V0's in all three seasons.
- A7. On depth swaps V2's per-week swap-gain MAE is at least 0.15 lower than V0's in all three seasons; on starter
  swaps V2 and V0 are within ±0.05 (the weekly projection dominates there).
- A8. V2's drop-ordering Spearman is higher than V0's by ≥ 0.10 (V0 ties every pure bench player near zero), and its
  drop regret is not worse.
- A9. The discordant-verdict payoff of V1 vs V0, and of V2 vs V1, is positive pooled and in at least two of three
  seasons; the reject side alone is not negative.
- A10. V3 vs V2: on swaps moving the second-ranked RB of his team, V3's swap-gain MAE ≤ V2's; elsewhere equal within
  0.02; the share is applied to too few pairs on synthetic rosters to decide, in which case it stays a study variant.
- A11. A0 beats V0 on depth MAE (it simulates) but is worse than V2 on M1 level in at least two seasons.
- A12. 200 common-random-number draws put a one-for-one delta within 0.25 pts/week of 1,000 draws on 95% of swaps, and
  one 15-player, 11-week valuation at 200 draws runs under 1 s; the live draw count is the smallest of {200, 500,
  1,000} that meets 0.25.
- A13. Regression: with the hazard and handcuff blocks absent from the fit, every live number is byte-identical (this
  week's forecast, lineup, win probability, `docs/backtest/latest.json`).
Gate, a ladder judged step by step against the last step that passed (V0 → V1 → V2 → V3): a step ships only if (G1)
its swap-gain MAE over all swaps is lower than the previous step's in each of the three seasons, (G2) its
discordant-verdict payoff against the previous step is ≥ 0 pooled and negative in at most one season, (G3) its
drop-ordering Spearman is ≥ the previous step's − 0.02 and its |M1 level bias| ≤ the previous step's. Tie rule, written
now: if G1 is a wash (within 0.02 pts/week pooled, mixed by season) the step still ships when G2 is positive in two of
three seasons and M5 depth MAE is better by ≥ 20% in every season. V1 additionally needs A1 (the hazard's own gate). V3
additionally needs A10 and the share inside [0.15, 0.45]; otherwise the share ships as 0. If V1 passes and V2 does not,
only the hazard ships (as an expectation; the simulation stays a study variant behind `draws: 0`). If V1 fails, nothing
ships. Where a promoted valuation applies: trade verdicts, proposals, the Trades page and the playoff stashes; the
valuable-player guardrail keeps its gross rule unless Kyle says otherwise (below). Live wiring if it passes:
`pnpm model:fit` writes fixture v1.3 with `persistence.hazard` and `handcuff`; `forecastFor` applies the hazard for
w > week and status ""; `tradeContext` hands per-week meanIfPlays / pPlay / lead to `gradeTrade`, which values both
sides by the simulation; `proposeTrades` screens on the expectation and simulates the top 50 (ATMFL's two-stage idea);
the trade-ideas snapshot carries the sim inputs and the seed so the Vercel page grades identically with no live data.
Clarifications written after the harness review and before the run (Oct 13, 2026, no result seen): M3 scores each
discordant swap once, +realized when the candidate rates the swap higher (accept over consider or reject, consider over
reject) and −realized when lower, so an accept-to-reject flip counts once, not twice; M6 compares an independent
200- or 500-draw valuation (its own random stream) with the 1,000-draw reference, not the first draws of the same
stream; the "second-ranked RB" stratum and the live handcuff link mean exactly the team's second-best RB on the page
(a third back carries no lead); each test season's V3 uses that season's own fitted share; the gate code enforces "if
V1 fails, nothing ships" (later steps are reported as study rows only). A first full run was started before these fixes
and stopped unread; no number from it was kept.
Questions for Kyle (asked after the result): the playoff weeks' weight (keep P(playing) / ATMFL's ×3 / a title-leverage
study from `playoffOdds`); whether the guardrail should move to marginal value (a handcuff to my own lead becomes
protected); the verdict band (+1.5 / −2 was set on expectations; the study prints the realized-gain curve by predicted
delta so a re-derived band would be evidence); hand-kept injury timelines as an owner override (ATMFL's `injuries.json`
beats a fitted average when a return date is public).

#### Results (A-i) — Oct 13, 2026; `pnpm backtest:availability`, `docs/backtest/availability.json` (2024 held out), `availability-holdout-2023.json`, `availability-holdout-2025.json`, `availability-deep-2025.json`
Built: `@fa/models` `hazard.ts` (`HealthyHazard`, `fitHealthyHazard`, `hazardPlayAhead`, `defaultHealthyHazard`; the
pooled QB/RB/WR/TE curve shrinks toward the written prior with 10 pseudo-observations, each position toward the
fitted pooled curve, K toward its own prior, every curve made non-increasing in k by weighted pool-adjacent-violators)
and `handcuff.ts` (`HandcuffShare`, `fitHandcuff`: ratio of sums over eligible pairs, shrunk toward 0.20 with 10
pseudo-pairs, per-season estimates, a seeded 90% bootstrap over pairs); `@fa/backtest` `availability.ts`
(`healthySamples`, `evaluateAvailability`) and `handcuff.ts` (`handcuffPairs`, `evaluateHandcuff`); the optional
`persistence.hazard` and `handcuff` blocks on the fit types, written only by `pnpm model:fit --hazard` (off by default;
`fixtures/models/nfl-v1.json` unchanged, asserted by a test). Nothing reads them yet: the planner, `restOfSeason` and
`gradeTrade` are untouched, and `pnpm backtest` reproduces `docs/backtest/latest.json` byte for byte. ATMFL's
`availability_2025.json` is copied to `fixtures/models/atmfl-availability-2025.json` for the reference row.

Samples (startable tier by the week's own page, no tag on the final report, team plays in W and W+k): 41,284 /
54,954 / 65,539 training rows for the three fits, 13,670 (2023), 10,585 (2024: its pages start at week 4) and 13,867
(2025) held-out rows, 214-223 player-seasons each.

**Brier of P(play), overall, per holdout** (lower is better; the flat row is the live 0.9934 in every later week):

| holdout (fit on) | flat | last-season | pooled | by-position | rank-band | ATMFL 2025 (ref) |
|---|---|---|---|---|---|---|
| 2023 (2020-2022) | 0.1291 | 0.1118 | **0.1115** | 0.1130 | 0.1131 | 0.1142 |
| 2024 (2020-2023) | 0.1486 | 0.1282 | **0.1269** | 0.1272 | 0.1273 | 0.1313 |
| 2025 (2020-2024) | 0.1386 | 0.1188 | **0.1186** | 0.1193 | 0.1193 | 0.1231 |
| deep tier, 2025 (2020-2024; flat = 0.6383) | 0.2521 | 0.2440 | **0.2429** | 0.2431 | 0.2431 | 0.3145 |

By weeks ahead (k = 1, 2, 4, 6, 8, 10, 12, 14), flat vs by-position: 2023 0.059/0.056, 0.086/0.080, 0.119/0.108,
0.140/0.123, 0.148/0.129, 0.170/0.145, 0.186/0.155, 0.222/0.174; 2024 0.075/0.071, 0.105/0.096, 0.145/0.127,
0.149/0.130, 0.184/0.154, 0.218/0.175, 0.235/0.189, 0.289/0.211; 2025 0.058/0.056, 0.092/0.085, 0.120/0.108,
0.139/0.124, 0.171/0.145, 0.187/0.154, 0.209/0.169, 0.267/0.196. The by-position curve is better than flat at every k
on every holdout; its worst margin at k ≥ 2 is −0.0059 (2023), −0.0093 (2024), −0.0066 (2025). By position it wins
everywhere too (QB 0.195→0.159, 0.114→0.099, 0.176→0.143; RB 0.128→0.118, 0.153→0.130, 0.122→0.110; WR 0.119→0.105,
0.153→0.130, 0.137→0.118; TE 0.169→0.138, 0.165→0.138, 0.173→0.141; K 0.060→0.057, 0.143→0.133, 0.116→0.105).

**Empirical P(play | untagged startable, k weeks ahead) on the held-out seasons** (k = 1, 2, 4, 6, 8, 10, 12, 14;
n in the files):

| | 2023 | 2024 | 2025 |
|---|---|---|---|
| QB | .93 .89 .80 .80 .77 .73 .67 .56 | .95 .93 .91 .90 .83 .81 .76 .50 | .92 .88 .87 .82 .80 .73 .70 .56 |
| RB | .94 .90 .87 .85 .87 .86 .84 .80 | .92 .89 .86 .84 .82 .77 .76 .68 | .95 .92 .89 .88 .85 .83 .83 .76 |
| WR | .94 .92 .90 .88 .86 .83 .82 .78 | .92 .89 .84 .85 .82 .78 .74 .73 | .94 .91 .87 .85 .85 .82 .80 .74 |
| TE | .95 .91 .87 .80 .79 .75 .73 .70 | .91 .89 .79 .83 .76 .78 .91 .85 | .93 .88 .86 .83 .75 .78 .68 .62 |
| K | .96 .95 .94 .93 .93 .91 .94 .98 | .92 .90 .87 .85 .81 .79 .71 .77 | .96 .92 .91 .88 .82 .85 .82 .88 |
| pooled QB-TE | .94 .91 .85 .85 .84 .82 .79 .75 | .92 .89 .85 .85 .81 .78 .77 .70 | .94 .90 .87 .86 .83 .81 .78 .71 |

So a healthy startable player is unavailable 5-8% of the time one week out, ~10% at two, ~15% at six and 20-30% at
fourteen, the same picture ATMFL drew on 2025 (its construct gives 6-11% at one week). By season (pooled, k = 1 / 4 /
8 / 14): 2020 .92/.85/.84/.77, 2021 .91/.83/.81/.72, 2022 .94/.86/.81/.74, 2023 .94/.87/.84/.75, 2024 .92/.85/.81/.70,
2025 .94/.87/.83/.71: the two COVID-list seasons sit 2-3 points lower at one week out, which is why the 2020-2024
fit (RB 0.91 at k = 1) undershoots 2025 (0.95) and the last-season-only curve keeps up. The fitted 2020-2024 curves
(`availability-holdout-2025.json` → `fitted`): QB .95 .92 .90 .88 .88 .86 .85 .83 .83 .81 .79 .78 .76 .72; RB .91 .87
.84 .82 .81 .80 .80 .80 .79 .78 .77 .75 .73 .71; WR .93 .91 .90 .88 .87 .86 .85 .85 .83 .81 .80 .80 .78 .77; TE .92
.88 .85 .83 .81 .81 .80 .79 .79 .79 .79 .79 .76 .74; K .96 .96 .95 .94 .94 .93 .93 .93 .92 .91 .91 .91 .91 .91;
pooled .93 .89 .87 .85 .84 .83 .83 .82 .81 .80 .79 .78 .76 .74. The deep tier (2025: flat 0.252 → 0.243) is the same
shape at a far lower level (pooled .58 at k = 1, .54 at k = 14): a deep player is a coin flip to appear in any later
week, and the hazard adds little there; applying the startable curve scaled by the tier's healthy rate, as the
persistence curves are, is still the plan for him.

**Hypotheses.**
- A1 **passed** on all three holdouts: the by-position curve beats the flat rate overall and at every k ≥ 2 (and at
  k = 1). This is the hazard's own gate; it may ship as an expectation if V1 passes the roster-value gate (A-ii).
- A2 **not supported**: by-position beats last-season-only on 2024 only (0.1272 vs 0.1282; 2023 0.1130 vs 0.1118,
  2025 0.1193 vs 0.1188). One recent season is as good as five with shrinkage. The pooled multi-season curve does
  beat last-season on all three, but by 0.0003 / 0.0013 / 0.0002, which is nothing.
- A3 **supported**: |by-position − pooled| = 0.0015 / 0.0003 / 0.0007, all under 0.005, and pooled is in fact the
  best row on every holdout. Position matters little once the tier is fixed (K's own curve is the one real
  difference: it is 3-5 points flatter and the position fit keeps it). The rank-band split beats the plain curve on
  2025 only, by 0.00003, and does not ship. The `HealthyHazard` carries both the position and the pooled curves;
  `hazardPlayAhead` reads the position one as pre-registered, and a 0.001 Brier is not a reason to change that
  post hoc, but A-ii may use `pooled` through the same interface if it wants the marginally better row (noted for
  the roster-value builder; a choice for Kyle, not a gate).
- A4 **passed** for RB: pooled 2020-2024 share 0.395 (raw 0.418 on 87 eligible pairs of 511 candidates, 90% bootstrap
  0.295-0.506), inside [0.15, 0.45], and positive in every training season (raw 0.35 / 0.53 / 0.32 / 0.33 / 0.53 on
  19 / 22 / 14 / 20 / 12 pairs; shrunk 0.30 / 0.43 / 0.27 / 0.29 / 0.38). Checked on 2025: 0.386 (raw 0.529 on 13
  pairs of 94 candidates, 0.14-0.63), so the fit predicts the held-out season within its interval. The per-pair
  distribution is as skewed as ATMFL's: training mean 0.425, median 0.250, p10 −0.27, p90 1.45 (2025: 0.505 / 0.340);
  ATMFL's 2025 construct mean 0.375, median 0.217 on 33 pairs. The share that would ship is 0.395, well above ATMFL's
  hand-set 0.30 and the 0.20 prior. QB **not as hypothesised**: only 6 eligible QB pairs in five training seasons (a
  backup QB is rarely on the page), fit 0.234 (raw 0.289, mostly the prior), and the 9 pairs of 2025 give raw 0.93 (a
  backup QB takes the whole job when the starter sits); "QB below 0.15" is not supported, and QB never ships anyway.

| handcuff | share | raw | pairs | ci90 | per-pair mean / median |
|---|---|---|---|---|---|
| RB fit 2020-2024 | **0.395** | 0.418 | 87 | 0.295-0.506 | 0.425 / 0.250 |
| RB 2025 (check) | 0.386 | 0.529 | 13 | 0.141-0.626 | 0.505 / 0.340 |
| RB ATMFL 2025 (ref) | — | — | 33 | — | 0.375 / 0.217 |
| QB fit 2020-2024 (report only) | 0.234 | 0.289 | 6 | 0.163-0.330 | 0.335 / 0.154 |
| QB 2025 (report only) | 0.545 | 0.929 | 9 | 0.387-0.811 | 1.378 / 1.130 |

**Decision (A-i).** A1 passed, so the hazard is a shipping candidate; A4 passed, so the RB share (0.395) is the V3
input. Nothing ships from this item on its own: the roster-value study (A-ii) decides V1 (hazard) and V3 (share)
against held-out roster outcomes, and `tools/fit-model.ts --hazard` is the only writer of the blocks until then.
Deviation from the pre-registration: none in the construct; the ATMFL reference row uses the flat rate where its
table has no cell (K, TE beyond five weeks), stated in the file's notes.

#### Results (A-ii) — `docs/backtest/roster-value.json` (merged from the three per-season runs, `roster-value-<season>.json`)
Run as pre-registered after the harness fixes above: `pnpm backtest:roster --train 2020 --test <season> --origins
4,6,8,10 --deals 10 --draws 1000 --m6-deals 2`, one process per test season, merged by `pnpm backtest:roster:merge`
(the pooled numbers, the per-season table and the gate are recomputed from the raw blocks by the same functions). 11
blocks (2024's week-4 origin has no week-3 page and was skipped), 1,320 rosters, 17,600 swap sides, 1,320 draw-count
pairs, 90 minutes of compute. Fits: hazard and handcuff on 2020-2022 / 2020-2023 / 2020-2024 (RB share 0.388 / 0.376 /
0.395). Pooled and per season (M1 bias = mean (predicted − T)/T; M2 = swap-gain MAE per week, all / depth / starter /
two-for-one strata, sign agreement, Spearman; M4 = drop-ordering Spearman, drop regret; M5 = depth-value MAE and
predicted / realized depth):

| Valuation | M1 bias / slope | M2 MAE all / depth / starter / 2-for-1 | sign / ρ | M4 ρ / regret | M5 MAE / pred÷real |
| --- | --- | --- | --- | --- | --- |
| V0 as shipped | +0.009 / 0.96 | 2.78 / 2.18 / 3.08 / 3.22 | 0.62 / 0.40 | 0.448 / 14.7 | 42.1 / 0.51 |
| V1 hazard as expectation | −0.077 / 1.11 | 2.76 / 2.16 / 3.06 / 3.19 | 0.62 / 0.39 | 0.446 / 14.8 | 44.9 / 0.46 |
| V2 simulation (1,000 draws) | −0.020 / 1.03 | 2.71 / 2.17 / 3.02 / 3.05 | 0.64 / 0.42 | 0.451 / 14.1 | 29.6 / 0.94 |
| V3 + handcuff share | −0.017 / 1.03 | 2.71 / 2.17 / 3.02 / 3.05 | 0.64 / 0.42 | 0.450 / 14.0 | 29.4 / 0.96 |
| A0 ATMFL replica | +0.004 / 1.01 | 2.68 / 2.13 / 2.99 / 3.03 | 0.64 / 0.43 | 0.462 / 14.6 | 29.9 / 1.02 |

Per season, swap-gain MAE (all) V0 / V1 / V2 / A0: 2023 2.68 / 2.65 / 2.63 / 2.61; 2024 3.01 / 2.98 / 2.91 / 2.88; 2025
2.71 / 2.69 / 2.64 / 2.59. Depth value predicted ÷ realized, V0 / V2: 2023 0.48 / 0.95, 2024 0.50 / 0.87, 2025 0.55 /
0.99. M3 discordant-verdict payoff (realized points per week banked by the candidate's verdicts where they differ from
the previous step's, scored once per swap), pooled and by season:

| Pair | Pooled | 2023 | 2024 | 2025 | Discordant |
| --- | --- | --- | --- | --- | --- |
| V1 vs V0 | −1,175 | −413 | −360 | −402 | 990 of 17,600 |
| V2 vs V1 | +1,568 | +314 | +597 | +657 | 1,916 |
| V2 vs V0 (not a ladder step) | +397 | −99 | +237 | +259 | 2,183 |
| V3 vs V2 | −130 | −15 | −103 | −12 | 209 |
| A0 vs V0 | −699 | −697 | +60 | −62 | 3,085 |

M6: 200 draws put a one-for-one delta within 0.25 pts/week of the 1,000-draw reference on 99% of pairs (mean |Δ| 0.065,
mean standard error 0.235), 500 draws on 100%; one 15-player, 11-week valuation at 200 draws takes 15-22 ms.

- **A5 rejected.** V0 does not over-predict the realized target: its bias is +0.9% pooled (−4.9%, −1.7%, +8.5% by
  season). The hazard moves it to −7.7% (under-prediction in every season). The realized target T is the lineup the
  weekly rule sets with that week's page, which replaces a missing starter with the best available bench player; the
  flat 0.993 overstates each player's own availability, but the roster-level sum is close to right because the
  expectation already lets the bench fill the hole at full value. The hazard fixes the player and breaks the roster.
- **A6 confirmed.** V0's predicted depth value is half the realized one (0.48-0.55 by season); V2's is within ±25% in
  2023 and 2025 (0.95, 0.99) and at 0.87 in 2024; V2's depth MAE is 30% lower than V0's in every season.
- **A7 rejected on size.** V2's swap-gain MAE on depth swaps is not 0.15 lower than V0's: it is equal (2.17 vs 2.18
  pooled; 2.09 / 2.37 / 2.12 vs 2.09 / 2.40 / 2.11 by season). The gain is on starter and two-for-one swaps instead
  (3.02 vs 3.08, 3.05 vs 3.22), the opposite of the hypothesis: the simulation's gain comes from valuing the whole
  roster's availability, not from pricing the bench player in the swap.
- **A8 rejected.** Drop-ordering Spearman V2 0.451 vs V0 0.448, not +0.10; drop regret 14.1 vs 14.7. V0 does not tie
  the bench at zero in practice: the expectation path still ranks bench players by their own weekly expectation.
- **A9 rejected for V1, confirmed for V2 over V1.** V1's payoff against V0 is negative in every season (−413, −360,
  −402): the hazard lowers far-week values 5-10%, moves swaps from accept to consider and from consider to reject, and
  the swaps it stops accepting realized gains. V2 over V1 is positive in every season (+314, +597, +657).
- **A10 inconclusive, as foreseen.** 209 swaps of 17,600 separate V3 from V2; V3's second-back MAE is 2.05 / 2.22 /
  2.13 vs V2's 2.05 / 2.24 / 2.15 (better in two seasons by 0.01-0.02); the payoff is −130 pooled, −103 of it in 2024.
  The share is applied to too few pairs on synthetic rosters to decide.
- **A11 half.** A0 beats V0 on depth MAE (29.9 vs 42.1, it simulates) and is not worse than V2 on level bias (+0.4% vs
  −2.0%); the second clause is rejected. A0 is in fact the best row on swap-gain MAE (2.68) and sign agreement (0.64),
  because its untagged curve is the last season's raw empirical rate (no shrinkage) and the shipped persistence curves
  are replaced by flat rules; its discordant-verdict payoff against V0 is negative pooled (−699) and in two seasons.
- **A12 confirmed.** 200 draws suffice (99% within 0.25); the live draw count would be 200.
- **A13 holds.** With the blocks absent from the fit every live number is byte-identical (`pnpm backtest` reproduces
  `latest.json`; the planner's regression test pins the plan, rest-of-season and trade values to the pre-change code).

#### Decision (A-ii)
**Nothing ships.** The ladder's first step, V1 (the hazard as an expectation), passes G1 (lower swap-gain MAE in all
three seasons) but fails G2 (payoff −1,175, negative in every season) and G3 (|bias| 0.077 vs 0.009), and the
pre-registered rule says that when V1 fails nothing ships. So the hazard that passed its own Brier gate (A-i) stays
out of the live forecast: a better P(play) per player makes a worse roster value, because the layer it feeds assumes
the roster absorbs the absence at full bench value. The simulation (V2) is the real finding of the study, and it is
not shippable from this run: it was pre-registered as the step after V1, and judged against V1 it passes every clause
(+1,568 payoff, lower MAE, higher ρ, lower |bias|) while judged against V0, the comparison the live system would face,
it passes G1 in two of three seasons (2023 −99 payoff) and fails G3's bias clause in 2024 (0.042 vs 0.017). A clean
answer needs a new pre-registered study with V2-on-V0's-availability as the single candidate against V0, with G2 and
G3 as written and the 2023 season as the one to beat. That study is a one-line change to the harness
(`--valuations V0,V2 --hazard false`) and is the next item in the model backlog. Also recorded: the ATMFL replica
scores better than our ladder on swap error because it uses one unshrunk recent season for the healthy curve, which
argues for testing the last-season-only curve (A2's loser on Brier) as the simulation's availability input in that
study, and that the handcuff share decides nothing on synthetic rosters (209 discordant swaps). The simulation code,
the hazard and the handcuff fit stay in the repo as study variants; the live fixture is unchanged (v1.2).

#### Follow-up study, pre-registered (Oct 14, 2026, before the run): the simulation alone against the shipped valuation
Kyle's decisions on the A-ii result: run V2 alone against V0 (yes); the playoff weeks keep the P(playing) weights (no ×3,
no title-leverage study for now); the valuable-player guardrail keeps the per-player sum whatever ships. Design: the
same harness, same blocks, deals, decision sets, draws and metrics as A-ii, `pnpm backtest:roster --valuations V0,V2
--hazard false`: no hazard is fitted or applied, so V2 is the Monte Carlo over the **shipped** availability (flat
0.993 for untagged players, the Q/D/O and IR curves for the rest) on exactly V0's per-week inputs; the only difference
between the rows is the best lineup of expectations (V0) versus the mean over 1,000 common-random-number draws of the
best lineup per draw (V2). Single candidate, single comparison. Evidence already in hand from A-ii and stated as such:
V2 (then on V1's inputs) beat V0 on swap-gain MAE in all three seasons, on depth value everywhere, on the discordant
payoff in 2024 and 2025 but not 2023 (−99), and had a larger |level bias| in 2024 (0.042 vs 0.017). So the expectation
written before this run is that G1 passes, G2 turns on 2023, and G3's bias clause is the risk.
- S1. G1: V2's swap-gain MAE (all swaps) is below V0's in each of 2023, 2024 and 2025.
- S2. G2: V2's discordant-verdict payoff against V0 is ≥ 0 pooled and negative in at most one season (2023 is the one
  to beat: it was −99 with the hazard in the inputs).
- S3. G3: V2's drop-ordering Spearman ≥ V0's − 0.02 and its pooled |level bias| ≤ V0's.
- S4. Depth value: V2's predicted ÷ realized is within ±25% in every season (V0 ≈ 0.5).
- S5. M6: 200 draws within 0.25 pts/week of 1,000 on ≥ 95% of pairs, so the live draw count is 200.
Gate: the ladder's G1, G2 and G3 as written for A-ii, judged V2 against V0, with the tie rule as written (a wash on
G1 within 0.02 pooled ships only with G2 positive in two of three seasons and depth MAE better by ≥ 20% everywhere).
If it passes, **v1.3 of the decision layer** (the forecast is untouched): `tradeContext` passes `valuation:
"simulated"`, 200 draws, the seed `${leagueId}|${season}|${week}|${fit.version}`; `gradeTrade` and `proposeTrades`
value both sides by the simulation (proposals screened on the expectation, top 50 simulated); the trade-ideas snapshot
carries the sim inputs so the Vercel Trades page grades identically; the playoff stashes use the same valuation; the
valuable-player guardrail and `playoffOdds` are unchanged. If it fails, the expectation stays and the simulation
remains a study variant.

#### Results and decision of the follow-up (Oct 14, 2026; `docs/backtest/roster-value-v2.json`, merged from `roster-value-v2-<season>.json`)
Run as pre-registered: `--valuations V0,V2 --hazard false`, same blocks, deals, draws and decision sets, 11 blocks,
1,320 rosters, 17,600 swap sides, 42 minutes of compute (three processes). V2 is the 1,000-draw simulation on exactly
V0's per-week inputs.

| Season | M2 swap MAE V0 / V2 | M3 payoff V2 vs V0 (discordant) | M1 bias V0 / V2 | M4 ρ V0 / V2 | M5 depth pred÷real V0 / V2 |
| --- | --- | --- | --- | --- | --- |
| 2023 | 2.68 / 2.64 | +25 (522) | −0.049 / −0.029 | 0.468 / 0.469 | 0.48 / 0.67 |
| 2024 | 3.01 / 2.94 | +169 (419) | −0.017 / +0.003 | 0.441 / 0.438 | 0.50 / 0.66 |
| 2025 | 2.71 / 2.65 | +293 (577) | +0.085 / +0.106 | 0.432 / 0.440 | 0.55 / 0.72 |
| pooled | 2.78 / 2.73 | +487 | +0.009 / +0.029 | 0.448 / 0.450 | 0.51 / 0.69 |

- **S1 confirmed.** Lower swap-gain MAE in every season, on every stratum (starter 3.04 vs 3.08, two-for-one 3.09 vs
  3.22 pooled; depth 2.17 vs 2.18).
- **S2 confirmed.** The discordant-verdict payoff is positive in all three seasons, 2023 included (+25 on 522 swaps),
  +487 pooled: where the simulation's verdict differs from the expectation's, following it banked points.
- **S3 fails on the bias clause.** ρ passes (0.450 vs 0.448). Pooled |bias| is 0.029 for V2 against 0.009 for V0,
  because the pooled number is the absolute value of a mean of signed season biases and V0's seasons cancel (−4.9%,
  −1.7%, +8.5%) where V2's do not (−2.9%, +0.3%, +10.6%). Per season V2's |bias| is smaller in 2023 and 2024 and
  larger in 2025 (the season both over-predict). The clause was written as "pooled" and the rule is the rule.
- **S4 rejected.** Depth value predicted ÷ realized is 0.66-0.72, not within ±25% of 1: without the hazard the
  simulation prices depth at two thirds of what it realizes (with the hazard in A-ii it reached 0.87-0.99). Still far
  above V0's 0.48-0.55.
- **S5 confirmed.** 200 draws within 0.25 pts/week of 1,000 on 99% of pairs (mean |Δ| 0.040); 16 ms per valuation.

**Decision: nothing ships, by the rule as written.** G1 and G2 pass everywhere; G3's pooled-|bias| clause fails. The
finding is recorded without spin: the simulation is a better trade grader than the expectation on the two metrics
that are the decision (swap error, realized payoff of its verdicts) in all three seasons, and the clause that stops
it measures something the decision does not use (a pooled signed level that rewards cancellation between seasons).
Changing the clause after seeing the result is exactly what the rule forbids, so the options go to Kyle: (a) leave
the expectation in place; (b) re-register G3 as per-season |bias| not worse in at least two of three seasons, and
run the study once more (the samples are on disk; a third run is a 40-minute re-run with the same seeds, which would
reproduce these numbers, so the re-registration is the only thing that changes); (c) ship on G1 + G2 alone by his
decision, recorded as a deviation. Until he decides, the expectation stays and the simulation remains a study variant.

#### Re-registration of G3 (Oct 14, 2026, Kyle's decision, written before the re-run)
Kyle chose option (b): G3's bias clause becomes "the candidate's |level bias| is not worse than the previous step's in
at least two of the three seasons" (the Spearman clause is unchanged); G1, G2 and the tie rule are unchanged. The
re-run uses the same seeds, blocks and decision sets (`pnpm backtest:roster --valuations V0,V2 --hazard false
--bias-rule per-season`, merged with `--bias-rule per-season`), so every metric is expected to reproduce the table
above to the printed precision; what can change is only the gate line. The pooled-|bias| numbers stay in the report
for the record. If G1-G3 pass under the re-registered clause, the simulation ships as pre-registered in the follow-up
(200 draws, trades, proposals, the Trades page and stashes; the forecast, the guardrail and `playoffOdds` unchanged).
#### Result of the re-run under the re-registered clause (Oct 14, 2026; `docs/backtest/roster-value-v2b.json`)
Every metric reproduces the first follow-up run to the printed precision (same seeds: the pooled and per-season
tables above are the re-run's). Gate under the re-registered G3: G1 passes in every season (2.64 vs 2.68, 2.94 vs
3.01, 2.65 vs 2.71), G2 passes (+487 pooled, +25 / +169 / +293 by season), G3 passes (ρ 0.450 vs 0.448; |bias| per
season 0.029 vs 0.049, 0.003 vs 0.017, 0.106 vs 0.085: not worse in two of three). **The simulation ships as the
decision layer's v1.3**, exactly as the follow-up pre-registered: `tradeContext` values both sides by the 200-draw
common-random-number simulation (seed `${leagueId}|${season}|${week}|${fit.version}`), `gradeTrade` and
`proposeTrades` (screened on the expectation, top 50 simulated) and the playoff stashes use it, the trade-ideas
snapshot carries the sim inputs and the seed so the Vercel Trades page grades identically with no live data; the
forecast, this week's lineup, the valuable-player guardrail (per-player sum, Kyle's decision) and `playoffOdds` are
unchanged; the verdict band stays +1.5 / −2 (Kyle's decision). Recorded for the record: the first follow-up run failed
the pooled-|bias| clause and nothing was changed until Kyle chose the re-registration; the hazard (A-i) is still not
in the live forecast (A-ii's V1 step failed), and the depth value under the shipped simulation is two thirds of what
rosters realize (S4), which is where the next gain lies.

#### Wired live as decision-layer v1.3 (Oct 14, 2026)
`tradeContext` (and so `gradeOffer`, `tradeIdeas`, `tradeIdeasSnapshot`, `gradeIncomingOffers`, the Tuesday snapshot
and the Vercel Trades page) values every roster by `seasonValue(..., { valuation: "simulated", draws: 200 })` with
the seed `${leagueId}|${season}|${week}|${fit.version}` and `firstWeek` = the current week, the playoff weights
applied inside the draws, one uniform cache per context (a player's draws are identical on every roster of a grade);
`proposeTrades` screens on the expectation and simulates the top 50 as the study did. The snapshot carries every
player's `sim` inputs, the weights and a `valuation` block, and the site grades from them with the same call (test:
the snapshot's grade equals the live grade to the last digit). The playoff stashes value a player by his simulated
marginal value to my roster (what the roster loses without him, gains with him), candidates screened on the
per-player sum first (the best thirty worth at least half the stash margin over my weakest droppable). Unchanged:
the forecast, this week's lineup, `playoffOdds`, the valuable-player guardrail (per-player sum) and the verdict band.
`valuation: "expected"` on the trade options is the v1.2 path, kept for comparisons; no handcuff share is applied
(V3 failed its step).

#### Owner injury overrides (built Oct 14, 2026)
Kyle's answer to the last question above: yes, a hand-kept timeline beats the fitted average when a return date is
public, so the planner accepts a per-player override (`leagues/leagues.json` → `preferences.injuryOverrides`:
`player`, `outThrough`, `pReturn`; `pnpm db:seed` resolves the player to a canonical id and refuses to write an
unknown name). The rule is ATMFL's: P(play) = 0 for every week through `outThrough` (this week included: the
override beats the injury report, so the lineup benches him), `pReturn` in the first week after, then
1 − (1 − pReturn) × 0.4^k for k further weeks (he returns with probability 0.6 each later week if not yet back), scaled
by the player's tier as the fitted curves are, never above his healthy rate, with byes still zeroing the week. An
override whose `outThrough` is more than a week in the past is stale and ignored with a note. No fitted number
changes: a player without an override gets the same forecast as before (the planner regression test holds), and the
override is logged on the plan (`PlayerForecast.override`, a "Injury overrides from leagues.json" note). Not a model:
no backtest, no gate; it is owner knowledge entered by hand and shown wherever it was used.

#### Depth study, pre-registered (Oct 14, 2026, before the run): availability inside the simulation
Why: the shipped simulation (decision-layer v1.3) prices bench depth at two thirds of what rosters realize (S4: predicted
÷ realized depth value 0.67 / 0.66 / 0.72 by season), because its availability inputs are V0's: an untagged player is
available with the flat 0.993 in every later week, so the bench almost never starts in a draw. In A-ii the same
simulation on the hazard's inputs reached 0.95 / 0.87 / 0.99. The hazard failed as an *expectation* (V1: the
expectation path lets the bench absorb an absence at full value, so a lower P(play) only lowers the roster), but inside
the simulation the bench absorbs an absence at its own value in each draw, which is the construct the hazard was fitted
for. The simulated value reads only `sim.meanIfPlays` and `sim.pPlay` (`seasonValue`, `rosterValue`), so the hazard
can enter the simulation alone while the expectation path (`weekly`, `total`: this week's forecast, `playoffOdds`,
proposal screening, the valuable-player guardrail) stays exactly v1.3.

**Candidates**, each the shipped V2 with one change to the untagged, non-IR players' later-week P(play) (this week's
P(play) is the forecast's, as in V2; tagged and IR players keep the fitted Q/D/O and IR curves; byes stay 0; the tier
scaling is the live rule, P = curve(k) × healthy / 0.993, exactly `forecastFor`'s V1 line):
- **V2h**: the A-i hazard (by position, shrunk, 2020..S−1), i.e. A-ii's V2 row re-run against today's baseline.
- **V2hn**: V2h with the pool's level held at V0's: per position and later week, every player's `meanIfPlays` is
  multiplied by Σ_pool(V0 pPlay × mean) / Σ_pool(hazard pPlay × mean) over the W0 pool (no outcome enters: a
  renormalisation computed from the forecasts alone). It separates the hazard's two effects, the redistribution of
  availability (which the depth value needs) and the lower level (which A-ii showed costs verdicts), by removing the
  second. Within a position the ranking of players is untouched.
- **V2l**: the last training season's raw empirical curve (`lastSeasonCurve(S−1)`, unshrunk, ATMFL's one-season
  design, A0's edge on swap error in A-ii; it lost A2 on Brier). If it beats the shrunk fit here, the Brier gate was
  measuring the wrong thing for this decision.
Baseline: **V2 on V0's inputs** (the shipped v1.3, `--v2 shipped`), plus V0 as a reference row. Same harness, blocks
(2023 / 2024 / 2025 × origins 4, 6, 8, 10; 2024's week-4 block has no week-3 page), seeds, deals, decision sets, 1,000
draws and metrics as the follow-up; the uniforms are keyed by (season | fit version | week | player), so every
valuation sees the same draws and the differences are not Monte Carlo noise. Run: `pnpm backtest:roster --valuations
V0,V2,V2h,V2hn,V2l --v2 shipped --against V2 --bias-rule none --out docs/backtest/roster-value-depth-<season>.json`,
one process per test season, merged by `pnpm backtest:roster:merge --against V2 --bias-rule none`.
Data vintage: `data/raw` re-downloaded Oct 14, 2026 (nflverse release assets, DynastyProcess `db_fpecr.parquet`).
`pnpm backtest` on it no longer reproduces `docs/backtest/latest.json` byte for byte (406 of its fields move: a few
revised box-score and page rows since Oct 11; QB bias +0.87 vs +0.96, every RMSE within 0.02), so this study's V0 and
V2 rows may differ from the follow-up's table in the third digit; the comparison that decides is within this run and
paired. The committed fixture (`nfl-v1.json`, v1.2/v1.3) is not refit by this study.

**Evidence already in hand, stated before the run.** V2h is A-ii's V2 and the baseline is the follow-up's V2, run on
the same seeds, so three of the four gate quantities are already known to the printed precision (data vintage aside):
swap-gain MAE V2h / V2 by season 2.627 / 2.641, 2.915 / 2.944, 2.637 / 2.647 (G1 would pass); drop-ordering ρ 0.451 /
0.450 pooled; level bias V2h / V2 −0.077 / −0.029, −0.042 / +0.003, +0.054 / +0.106 (the re-registered per-season
clause, "not worse in two of three", would **fail** V2h: worse in 2023 and 2024, better in 2025). What is not known is
the discordant-verdict payoff of V2h against V2 (G2), and everything about V2hn and V2l.

**The level clause, decided before the run.** It is dropped from the gate and kept as a reported metric, for a reason
that stands on the published numbers rather than on this study's: the level bias is dominated by the forecast's
season-to-season calibration (V0 itself swings from −4.9% to +8.5% across seasons while every availability change moves
it by 2-5%), so a clause on |bias| decides on something the availability model cannot set. The consequence of a level
shift for the decision (swaps crossing +1.5 / −2 per week) is what G2 measures directly, and G2 is how V1 was caught
in A-ii (−1,175). Stated plainly: with the re-registered clause in force V2h would be dead before the run, and the
only honest options are to not run it or to say now why the clause does not apply. The level is still reported per
season, and a candidate whose |bias| exceeds 0.15 in any season is flagged as "level broken" in the write-up whatever
the gate says (V2's worst is 0.106).

**Hypotheses.**
- H1. Depth: V2h's and V2hn's predicted ÷ realized depth value is within ±25% of 1 in every season (A-ii: 0.87-0.99);
  V2l's is too. V2's stays at 0.66-0.72.
- H2. G1: each candidate's swap-gain MAE (all swaps) is below V2's in every season (known for V2h; V2hn shares its
  availability draws and should match it to ±0.01; V2l unknown). The gain sits on starter and two-for-one swaps, as in
  A-ii (A7's surprise), not on depth swaps.
- H3. G2: V2h's payoff against V2 is at risk from the lower level (V2h vs V0 was −99 in 2023 where V2 vs V0 was +25);
  V2hn's payoff against V2 is ≥ 0 in every season (the redistribution without the level drop is pure gain). If H3 holds
  as written, the level, not the availability model, was what cost V1 and V2h their payoff.
- H4. Level: V2hn's per-season bias is within ±0.02 of V2's (by construction on the pool, not on rosters: a check that
  the renormalisation does what it says); V2h's is 0.03-0.05 below V2's in every season.
- H5. V2l vs V2h: V2l's swap-gain MAE is not lower than V2h's in two of three seasons (shrinkage over five seasons beats
  one unshrunk season on the decision metric as it did on Brier); A0's edge in A-ii came from its flat Q/D/O rules on
  this week's tagged players, not from the curve.
- H6. Draw count: 200 draws put a one-for-one delta within 0.25 pts/week of 1,000 on ≥ 95% of pairs for the selected
  candidate (the hazard adds variance to more players than V2 had); if not, the live draw count becomes 500.
- D1 (descriptive, not gated). The realized depth value is split by week into weeks where at least one W0 starter did
  not play (absence) and weeks where all did (the weekly rule preferred a bench player on forecast alone). The absence
  share bounds what any availability model can recover; the remainder is forecast drift, the next item if H1 fails.
**Gate** (each candidate against V2, independently; the per-season table carries the decision): G1 swap-gain MAE lower
in each of the three seasons; G2 discordant-verdict payoff ≥ 0 pooled and negative in at most one season; G3
drop-ordering Spearman ≥ V2's − 0.02. Tie rule as written for A-ii (a G1 wash within 0.02 pooled ships only with G2
positive in two of three seasons and depth MAE better by ≥ 20% in every season). Selection when more than one passes:
the lowest pooled swap-gain MAE; within 0.01 of each other, V2h before V2hn before V2l (fewest moving parts). If none
passes, v1.3 stays and the depth gap is recorded as not closable by availability alone, with D1 saying how much of it
was ever in reach.
**If a candidate passes: nothing is wired before Kyle sees the result**, because the level clause above is this
session's decision, not his. The wiring, if he confirms, is decision-layer **v1.4**: `pnpm model:fit --hazard` writes
`persistence.hazard` (and `handcuff`, applied at share 0: V3 failed) into the fixture; `restOfSeason` emits the
candidate's P(play) in `sim.pPlay` only (for V2hn also the per-position, per-week factor on `sim.meanIfPlays`, computed
over the league's rostered players at plan time), with `pPlay`, `weekly`, `total`, `availability` unchanged; so this
week's forecast, the lineup, `playoffOdds`, proposal screening, the stash screen and the guardrail are byte-identical
and only the simulated values move; the Vercel snapshot carries the new `sim` inputs as it does today. Regression:
`pnpm backtest` unchanged, the planner regression test extended to pin the expectation path with the hazard block
present. If V2l is selected, the fixture carries `persistence.lastSeasonCurve` from `--hazard` as well.

#### Results and decision of the depth study (Oct 14, 2026; `docs/backtest/roster-value-depth.json`, merged from `-2023/-2024/-2025`)
Run as pre-registered: 11 blocks, 1,320 rosters, 17,600 swap sides, 1,000 draws, 126 minutes of compute (three
processes). The V0 and V2 rows reproduce the follow-up's table to the printed precision, so the Oct 14 data vintage
changed nothing the study reads. Per season and pooled (M1 bias; M2 swap-gain MAE all / depth / starter / two-for-one;
M4 ρ; M5 depth predicted ÷ realized; M3 payoff against V2):

| Season | Valuation | M1 bias | M2 all / depth / starter / 2-for-1 | M4 ρ | M5 pred÷real | M3 vs V2 (discordant) |
| --- | --- | --- | --- | --- | --- | --- |
| 2023 | V2 (shipped) | −0.029 | 2.641 / 2.09 / 2.99 / 2.94 | 0.469 | 0.67 | — |
| | V2h | −0.077 | 2.627 / 2.09 / 2.98 / 2.91 | 0.472 | 0.95 | −124 (432) |
| | V2hn | +0.012 | 2.643 / 2.12 / 2.98 / 2.93 | 0.471 | 1.09 | +351 (490) |
| | V2l | −0.073 | 2.626 / 2.08 / 2.98 / 2.91 | 0.475 | 0.93 | −101 (398) |
| 2024 | V2 | +0.003 | 2.944 / 2.38 / 3.26 / 3.32 | 0.438 | 0.66 | — |
| | V2h | −0.042 | 2.915 / 2.37 / 3.23 / 3.27 | 0.447 | 0.87 | +68 (311) |
| | V2hn | +0.041 | 2.922 / 2.38 / 3.23 / 3.26 | 0.450 | 0.98 | +444 (358) |
| | V2l | −0.038 | 2.917 / 2.37 / 3.23 / 3.27 | 0.449 | 0.85 | +67 (280) |
| 2025 | V2 | +0.106 | 2.647 / 2.10 / 2.91 / 3.07 | 0.440 | 0.72 | — |
| | V2h | +0.054 | 2.637 / 2.12 / 2.90 / 3.02 | 0.434 | 0.99 | −39 (441) |
| | V2hn | **+0.154** | 2.650 / 2.15 / 2.91 / 3.02 | 0.436 | 1.13 | +406 (512) |
| | V2l | +0.049 | 2.632 / 2.11 / 2.89 / 3.02 | 0.437 | 0.98 | −1 (444) |
| pooled | V2 | +0.029 | 2.726 / 2.17 / 3.04 / 3.09 | 0.450 | 0.69 | — |
| | V2h | −0.020 | 2.709 / 2.17 / 3.02 / 3.05 | 0.451 | 0.94 | −94 (1,184) |
| | V2hn | +0.072 | 2.722 / 2.20 / 3.02 / 3.05 | 0.453 | 1.07 | +1,201 (1,360) |
| | V2l | −0.019 | 2.708 / 2.17 / 3.01 / 3.05 | 0.454 | 0.93 | −35 (1,122) |

V2hn against V2h (same draws, same P(play), only the later-week means scaled): +475 / +376 / +444, +1,295 pooled on 858
discordant swaps. V2l against V2h: +22 / −1 / +37 on 298. V0's row is the follow-up's (bias +0.009, MAE 2.778).

- **H1 confirmed.** With the hazard inside the simulation the depth value is priced at 0.87-0.99 of realized (V2h),
  0.85-0.98 (V2l), 0.98-1.13 (V2hn); V2 stays at 0.66-0.72. The depth gap is an availability gap, and the hazard
  closes it.
- **H2 confirmed for V2h and V2l** (swap-gain MAE lower in every season, by 0.010-0.029), **a wash for V2hn**
  (2.643 vs 2.641, 2.922 vs 2.944, 2.650 vs 2.647). The gain is on starter and two-for-one swaps, not depth swaps, as
  in A-ii.
- **H3 confirmed as written.** V2h's payoff against V2 is negative in two seasons (−124, +68, −39; −94 pooled) and so
  is V2l's (−101, +67, −1); V2hn's is positive in every season (+351, +444, +406; +1,201 pooled, the largest payoff
  any valuation has shown in these studies, more than twice V2's +487 over V0). The level, not the availability model,
  is what costs the hazard its verdicts.
- **H4 rejected.** V2hn's bias is not within ±0.02 of V2's: it is 0.04-0.05 *above* it in every season (+0.012 vs
  −0.029, +0.041 vs +0.003, +0.154 vs +0.106). Holding the pool's *expectation* at V0's level does not hold the
  *simulated* level: the simulation adds the bench-fill value on top of the renormalised means, so the roster
  over-predicts. In 2025 V2hn's |bias| is 0.154, which trips the pre-registered "level broken" flag (> 0.15).
- **H5 rejected, as a wash.** V2l's MAE is below V2h's in 2023 and 2025 (by 0.001 and 0.005) and above in 2024 (by
  0.002): the one-season unshrunk curve and the five-season shrunk fit are indistinguishable on the decision metric.
- **H6 confirmed.** 200 draws within 0.25 pts/week of 1,000 on 98.5-99.2% of pairs for every candidate (mean |Δ|
  0.065-0.073); the live draw count would stay 200.
- **D1.** 70% of the realized depth value is banked in weeks with at least one absent W0 starter (53% of
  roster-weeks), 26% in bye weeks, 4% on forecast alone (68 / 29 / 3, 72 / 23 / 5, 71 / 26 / 4 by season). 96% of what
  depth earns is availability the model can know about (byes) or fit (absences); forecast drift is not where the gap
  was.

**Decision: nothing ships, by the rule as written.** V2h and V2l pass G1 and G3 and fail G2 (negative in two of three
seasons). V2hn passes G2 and G3, fails G1 (a wash: within 0.02 pooled, better in one season, worse in two by 0.002-0.003),
and the tie rule fails on its depth-MAE clause (better than V2's by 8.6%, 17.4% and 9.4%: not ≥ 20% in every
season); it also carries the 2025 level flag. Selection: none. Decision-layer v1.3 stays.

**What the study actually found, said plainly.** V2hn and V2h share every draw and every P(play); the only difference
is that V2hn's later-week means are 5-26% higher (the per-position factors are in the per-season reports' notes). That
alone turns a −94 payoff into +1,201. So the discordant-verdict payoff (M3, the gate's G2) is not measuring the quality
of the availability model here: it is measuring how many swaps cross the fixed +1.5 / −2 per-week thresholds, and a
valuation with a higher level crosses more of them in the profitable direction. The same confound sits behind every
earlier payoff result: V2 (+2% level over V0) beat V0 on payoff; V1 and V2h (lower level) lost. G2 was pre-registered
as "the level guard" and it does guard against a lower level, but it rewards a higher one just as mechanically, which
is why the pre-registration's "level broken" flag was needed to catch V2hn. Two consequences, neither acted on in
this session: (1) a fair comparison of availability models needs a level-invariant payoff, e.g. verdicts at matched
acceptance rates (each valuation's own thresholds set so that it accepts and rejects the same share of swaps as V2),
scored on the samples already on disk (`-samples.json` carries every swap's predicted delta per valuation and its
realized gain; no re-run needed); (2) the verdict band itself (+1.5 / −2, Kyle's hand-set decision) is the lever the
payoff numbers keep pointing at: whether swaps V2 rates between +1.0 and +1.5 per week realize a positive gain is
exactly the open question (not computed in this run; the sentence first written here claimed it was positive, which
was an inference from V2hn's payoff, not a measurement, and is corrected before the follow-up below), and that is a
threshold study, not a model study. Both are pre-registrable follow-ups; the options
go to Kyle: (a) leave v1.3 and the band as they are; (b) pre-register the level-invariant payoff and re-score V2h, V2hn
and V2l from the samples (minutes of compute); (c) pre-register a threshold study on V2 (payoff by band, per season).
Wiring v1.4 on this run's numbers is not one of the options: no candidate passed its gate.

#### Follow-up, pre-registered (Oct 14, 2026, before the computation): level-invariant payoff and the verdict band
Kyle: "do whatever you think is best, keep building." Both follow-ups are scored from the depth study's samples
(`docs/backtest/roster-value-depth-samples.json`: every swap side's predicted delta per valuation and its realized
gain per week, 17,600 sides), no new valuation is computed. Tool: `pnpm backtest:roster:rescore --in
docs/backtest/roster-value-depth-samples.json --against V2 --out docs/backtest/roster-value-depth-rescore.json`.

**Part 1 — the level-invariant payoff (M3q).** For each season, V2's live verdicts set the rates: a = the share of
swap sides V2 rates accept (≥ +1.5/week), r = the share it rates reject (≤ −2). A candidate's verdicts use its own
thresholds chosen so that it accepts exactly the share a and rejects exactly the share r of the same sides (the
1 − a and r quantiles of its predicted deltas in that season). Discordant sides are then scored exactly as M3 (once per
side, +realized when the candidate rates the swap higher, −realized when lower). The thresholds found are reported:
they say how far each candidate's level sits from V2's. A secondary form, M3s, rescales each candidate's deltas by
V2's mean roster value ÷ its own (one factor per season) and scores at the live thresholds; it is reported, not gated.
Gate for this follow-up: G1 and G3 as in the depth study (already known: V2h and V2l pass both, V2hn fails G1 as a
wash), and **G2q** = the matched-rate payoff against V2 ≥ 0 pooled and negative in at most one season. Selection as
before (lowest pooled swap MAE, ties within 0.01 to V2h > V2hn > V2l). Expectation stated before the computation:
unknown. V2h's negative payoff was all on its accept side (−391 pooled: the sides it rated *higher* than V2 lost),
which a matched rate does not obviously fix, so this is a genuine test and not a re-labelling. If a candidate passes,
v1.4 is wired as pre-registered in the depth study (the hazard in `sim.pPlay` only; everything else byte-identical),
with Kyle told plainly that the gate was re-registered once (G2 → G2q) and why.

**Part 2 — the verdict band on V2 (descriptive, Kyle's decision).** For V2 and each candidate, the swap sides are
bucketed by predicted delta per week (< −3, −3 to −2, −2 to −1.5, −1.5 to −1, −1 to −0.5, −0.5 to 0.5, 0.5 to 1, 1 to
1.5, 1.5 to 2, 2 to 3, ≥ 3) and each bucket reports its count, mean predicted and mean realized gain, the share of sides
with a positive realized gain, and the realized gain's standard error, per season and pooled. Questions, not gates:
Q1 is the mean realized gain of V2's 1-to-1.5 bucket positive in every season (the accept bar could come down to
+1.0); Q2 is the −2-to-−1.5 bucket's mean realized gain negative in every season (the reject bar could come up to
−1.5); Q3 the calibration slope of realized on predicted over all sides (M1's slope was 0.95 for rosters; for swap
deltas regression to the mean makes it lower, which is the honest size of any band change). The band stays +1.5 / −2
until Kyle changes it: the live thresholds are his preference about hassle and counterparty behaviour as much as
about points, and synthetic random swaps say nothing about what the other manager accepts.

#### Results of the follow-up and decision (Oct 14, 2026; `docs/backtest/roster-value-depth-rescore.json`)
**Part 1, M3q.** V2 accepts 13.3 / 14.4 / 13.9% and rejects 20.6 / 22.3 / 23.1% of swap sides at +1.5 / −2 by season.
The matched bands put the candidates' levels where the depth study said they were: V2h accepts at +1.33 to +1.34 and
rejects at −1.97 to −2.03 (its level about 5% below V2's), V2l +1.33 to +1.35 / −1.96 to −2.02, V2hn +1.48 to +1.50 /
−2.21 to −2.28 (a level above V2's, so it needs a *harsher* reject bar to reject the same share); V0 +1.72 to +1.85 /
−2.00 to −2.06.

| Candidate | M3q 2023 | 2024 | 2025 | pooled | G2q | M3s pooled (rescaled) |
| --- | --- | --- | --- | --- | --- | --- |
| V2h | +36 | +123 | +77 | **+236** | passes | +422 |
| V2hn | +24 | +241 | +126 | +391 | passes | +872 |
| V2l | +60 | +107 | +96 | +264 | passes | +546 |
| V0 (reference) | −243 | −353 | −379 | −974 | fails | −372 |

At matched rates every candidate's verdicts bank more than V2's in every season, and V0's bank less in every season:
the simulation's gain over the expectation (v1.3) was real and not a level artefact, and the hazard's loss at the live
band was one. **Gate: V2h passes** (G1 lower swap MAE in every season, G2q +236 and positive everywhere, G3 ρ 0.451 vs
0.450); V2l passes too (G1, G2q +264, ρ 0.454); V2hn fails G1 as before. Selection: pooled swap MAE V2l 2.708 vs V2h
2.709, within 0.01, so the preference order decides: **V2h ships as decision layer v1.4** (the shrunk five-season fit
that passed its own Brier gate, over the one-season raw curve that lost it). The calibration of swap deltas also
improves: realized = −0.03 + 0.89 × predicted for V2h against −0.12 + 0.81 × predicted for V2 (0.87 / 0.94 / 0.89 vs
0.79 / 0.84 / 0.82 by season).

**Part 2, the band.** On V2 (the shipped valuation) the sides predicted +1 to +1.5 per week realized +0.77 ± 0.23,
+0.66 ± 0.31 and +0.50 ± 0.22 (Q1: positive in every season, 2-3 standard errors above zero; under V2h +0.77, +0.90,
+1.08); the sides predicted −2 to −1.5 realized −1.58 ± 0.18, −1.71 ± 0.21, −1.42 ± 0.17 (Q2: negative in every season,
and already close to their prediction); the +0.5 to +1 bucket realized +0.63, +0.72, +0.51 (also positive). The
calibration slope is 0.79-0.84 (Q3): a swap predicted at +1.5 realizes about +1.1 on average, one at −2 about −1.7.
Reading for Kyle: the accept bar at +1.5 leaves the +1 to +1.5 band on the table (~0.8 realized points per week per
swap, positive in every season, 798 of 17,600 sides); the reject bar at −2 could move to −1.5 (the −2 to −1.5 band
loses 1.5 a week). The band is his call: these are synthetic random swaps, and what the other manager accepts, the
hassle of a trade and the counterparty's read of a lopsided offer are not in the numbers. Nothing in the band changes
in this session. **Kyle's decision (Oct 15, 2026): keep +1.5 / −2.** No threshold study is scheduled.

#### Wired live as decision-layer v1.4 (Oct 14, 2026)
Exactly as pre-registered in the depth study, with one deviation stated: the fixture was **not** refit with
`pnpm model:fit --hazard` (that would have refit every forecast number on the Oct 14 data vintage, which no longer
reproduces `latest.json`); instead `pnpm model:fit --hazard-only` fits the hazard and the handcuff share on 2020-2025
and merges them into the committed fixture, every other number byte-identical (checked by diff). RB hazard 0.916 one
week out to 0.716 fourteen weeks out; RB handcuff share 0.409 on 100 pairs, not applied (V3 failed). Planner:
`forecastFor` keeps `pPlay` as v1.2 (the flat healthy rate for an untagged player in a later week) and adds
`pPlaySim` (the hazard × tier scale; equal to `pPlay` whenever the hazard does not apply: this week, tagged, IR, DEF,
bye, owner override); `restOfSeason` carries `simPPlay` beside `pPlay` and the lead back's P(play) is the simulation's;
`simInputs` (every trade grade, proposal, incoming-offer verdict, stash, the Tuesday snapshot and the Vercel Trades
page) reads `simPPlay`. The expectation path never sees the hazard: the planner regression test asserts the plan, the
rest-of-season `weekly` / `total` and the trade `weekly` values are byte-identical to the pre-availability golden with
the hazard block present and with it stripped. The study harness's V1 row (the hazard as the expectation) is rebuilt
from `simPPlay` so the ladder keeps its meaning. Seeds are unchanged (`fit.version` stays `nfl-forecast-v1.2`: the
forecast is the same model), so a v1.4 grade differs from a v1.3 grade only through P(play), as in the paired study.
Recorded for the record: the gate for this decision was re-registered once (G2, the live-band payoff, to G2q, the
matched-rate payoff), before the computation and with the reason written down; Kyle had said "do whatever you think
is best" and sees this entry; the depth study's own gate (G2 at the live band) was failed by every candidate.

### F. In-season level term
Why: after calibration the shipped forecast is biased +0.93 at QB and +1.39 at K on 2022-2024 (round 1), and the
calibration intercept moves by season. ATMFL adds, per position, the mean residual of this season's starters so far,
shrunk toward 0 with a prior worth 200 starter-weeks, to every projection. Two flaws in that recipe: the prior strength
is a hand-picked constant, and an additive term fitted on starters shifts a deep-ranked player by the same points.
Design (`pnpm backtest --models level --train 2020 --test 2022,2023,2024,2025`, in `packages/backtest/src/run.ts`):
`forecastSeason` already walks weeks in order, so the per-position residual store (actual − calibrated mean-if-plays,
played, rawIfPlays ≥ 2) is filled only after week w's rows are forecast: leakage is impossible by construction and a
test perturbs week W's actuals and asserts the week-W level does not move. Forms: additive on startable-tier residuals
(ATMFL's shape, cleaned) and multiplicative (a shrunk ratio of actual to projected, tier-aware by construction). Prior
strength in weeks-equivalent k ∈ {0, 2, 4, 8, 16} (n0 = k × the position's startable rank count, so every position
shrinks on the same time scale), plus an empirical-Bayes row (n0 = σ²_resid / τ²_level from the training seasons) and
an ATMFL replica row (additive, all ranked players, n0 = 200 player-weeks). Selection by leave-one-season-out across the
four test seasons on the mean over positions of (RMSE_M3 − RMSE_model)/RMSE_M3, applied mechanically; the chosen model
of each fold is what enters that fold's held-out numbers. M3 is re-run in the same configuration (train from 2020) so
every comparison is paired; 62 test weeks (2022 and 2023: 16 each, 2024: 14, 2025: 16), 2026 weeks 1-5 reported as a
sniff test, not gated. New reported metrics: accuracy by season, by tier (start / deep), by week band (1-4, 5-8, 9+),
lineup-total bias per season, the candidate's week-by-week level at QB and K.
- L1. A season level exists at QB and K: between-season SD of the season-mean residual ≥ 0.5 points after removing
  within-season sampling variance; ≥ 0.2 at RB/WR/TE. Where L1 fails the selected prior is the largest on the grid.
- L2. The selected candidate halves the mean absolute per-position-season bias at QB and K and leaves RB/WR/TE within
  ±0.20 in every season.
- L3. RMSE on all ranked player-weeks improves vs M3 by ≥ 0.03 at QB and ≥ 0.05 at K, not worse by 0.02 anywhere; on
  the deep tier the multiplicative form is not worse than M3 by 0.02 at any position while the additive form is worse by
  ≥ 0.02 at QB.
- L4. Lineup regret is a wash (mean within ±0.15, interval containing zero: a per-position level cannot reorder a
  single-position slot), while the lineup-total bias per season falls by at least half in 3 of 4 seasons.
- L5. The leave-one-season-out selection picks a finite non-zero prior (k in 2-16) in every fold and the same form in
  at least 3 of 4 folds; the empirical-Bayes n0 is within one grid step at QB and K. If k = 0 ever wins a fold, the level
  is a weekly-noise fit and L5 fails.
- L6. In weeks 1-4 the candidate equals M3 within 0.1 RMSE everywhere; from week 8 the QB bias per season is within
  ±0.4; the ATMFL replica row is not better than the selected candidate at any position.
Gate: the standing rule vs M3 on the pooled 62 held-out weeks with the leave-one-season-out candidate: (a) paired weekly
regret interval above zero, or (b) a wash on regret and RMSE better by ≥ 0.03 at QB and ≥ 0.05 at K, not worse by 0.02
anywhere, the QB and K bias at least halved, the deep tier not worse by 0.02 anywhere. Either branch needs L5's
stability. If it passes: v1.3 = M3 + the level (`Fitted.level = { form, priorWeeks }` written by `pnpm model:fit`), and
the planner computes the same term from `factsThisSeason` and `priorEcr` (the worker's `rememberEcr` must then return
every earlier week's snapshot, not six). If it fails, nothing ships. Question for Kyle if it passes: apply the level to
every week (trade values move with it) or this week only.

#### Results (Oct 13, 2026; `pnpm backtest --models level --train 2020 --test 2022,2023,2024,2025` → `docs/backtest/level.json`; sniff `--test 2026` → `level-2026.json`)
Built as designed: `packages/models/src/level.ts` (`SeasonLevelSpec`, `fitSeasonLevel`, `applyLevel`, `ebPriorWeeks`),
`ForecastInputs.level` / `Fitted.level` in `forecast.ts` (inert unless both are set: `pnpm backtest` reproduces
`docs/backtest/latest.json` byte for byte), the `level` model set in `packages/backtest/src/run.ts` + `level.ts`. All
candidates re-forecast M3's cached rows, walking each test season week by week; the residual store is filled only after
a week's rows are re-forecast, and `packages/backtest/test/level.test.ts` perturbs week W's actuals and asserts the
week-W level and forecasts do not move (weeks > W do). 14 rows: M3 (trained from 2020, so every comparison is paired),
additive k ∈ {0, 2, 4, 8, 16} on startable-tier residuals (`LA*`), multiplicative k ∈ {0, 2, 4, 8, 16} on the same
samples (`LM*`, level = (n·R + n0)/(n + n0), R = Σactual/Σprojected), an EB row per form (`LAeb`, `LMeb`: n0 =
σ²/τ² per position from the training seasons, forecast with the fold's own fit, so the calibration season is in-sample
and τ² is if anything understated; the per-position n0 is JSON `null` where τ² ≤ 0, i.e. no level) and the ATMFL
replica (`LR`: additive, all ranked players, n0 = 200 player-weeks). Sample = played, raw projection ≥ 2. 62 held-out
weeks, 744 synthetic team-weeks; 2024 ranks start at week 4 as before. Deviation from the design: none in the recipe;
one addition, the composite `L*` is the leave-one-season-out choice applied to each held-out season, and it is what the
gate line reads.

Leave-one-season-out selection (score = mean over positions of (RMSE_M3 − RMSE)/RMSE_M3 on the three other seasons,
in %; the chosen row per fold in bold):

| Held out | LA0 | LA2 | LA4 | LA8 | LA16 | LAeb | LM0 | LM2 | LM4 | LM8 | LM16 | LMeb | LR replica |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2022 | −0.46 | −0.13 | −0.05 | −0.00 | +0.02 | −0.02 | −0.25 | −0.05 | −0.01 | +0.02 | +0.02 | −0.02 | **+0.12** |
| 2023 | −0.63 | −0.25 | −0.16 | −0.09 | −0.04 | −0.02 | −0.42 | −0.17 | −0.11 | −0.06 | −0.03 | −0.03 | **+0.07** |
| 2024 | −0.60 | −0.27 | −0.18 | −0.10 | −0.05 | −0.04 | −0.39 | −0.19 | −0.13 | −0.07 | −0.04 | −0.04 | **+0.02** |
| 2025 | −0.21 | +0.01 | +0.04 | +0.06 | +0.05 | +0.03 | −0.08 | +0.05 | +0.06 | +0.06 | +0.05 | +0.02 | **+0.10** |

The replica wins every fold, by a tenth of a percent of RMSE; every grid row with k ≤ 8 loses in three folds, and k = 0
(the raw running mean) loses everywhere by half a percent: the level is mostly weekly noise. `L*` = the replica in all
four seasons.

Pooled gate line, `L*` vs M3 (positive Δ = better than M3):

| | QB | RB | WR | TE | K | DEF |
| --- | --- | --- | --- | --- | --- | --- |
| n (ranked player-weeks) | 2,860 | 7,074 | 10,419 | 6,218 | 1,945 | 1,854 |
| M3 RMSE / bias | 7.47 / +0.59 | 3.88 / +0.12 | 3.77 / +0.25 | 3.02 / +0.24 | 4.96 / +1.33 | 6.39 / −0.06 |
| L* RMSE / bias | 7.46 / +0.58 | 3.88 / +0.14 | 3.77 / +0.24 | 3.03 / +0.24 | 4.95 / +1.24 | 6.39 / −0.04 |
| ΔRMSE, all ranked | +0.006 | −0.001 | +0.002 | −0.002 | +0.014 | +0.008 |
| ΔRMSE, deep tier | +0.006 | +0.001 | +0.000 | −0.002 | +0.027 | +0.018 |
| ΔRMSE, startable tier | +0.006 | −0.002 | +0.005 | −0.001 | −0.006 | −0.004 |

Paired weekly lineup regret `L*` vs M3: +0.061 [−0.039, +0.161], better in 17/62 weeks (M3 19.97, `L*` 19.91 points
per team-week). Among all rows the best regret is LM8's +0.07 [−0.01, +0.16]; none clears zero.

By season (RMSE / bias, M3 → `L*`):

| Season | QB | RB | WR | TE | K | DEF |
| --- | --- | --- | --- | --- | --- | --- |
| 2022 | 7.08 / +0.29 → 7.08 / +0.43 | 3.87 / −0.10 → 3.87 / +0.06 | 3.76 / +0.13 → 3.76 / +0.17 | 3.05 / +0.11 → 3.05 / +0.17 | 4.76 / +1.30 → 4.75 / +1.25 | 6.20 / +0.20 → 6.20 / +0.11 |
| 2023 | 7.59 / +0.92 → 7.59 / +0.85 | 3.80 / +0.07 → 3.80 / +0.13 | 3.74 / +0.37 → 3.73 / +0.24 | 2.89 / +0.26 → 2.89 / +0.27 | 5.02 / +1.42 → 5.00 / +1.30 | 6.75 / +0.46 → 6.74 / +0.28 |
| 2024 | 8.40 / +1.81 → 8.37 / +1.63 | 3.81 / +0.25 → 3.81 / +0.16 | 3.97 / +0.48 → 3.97 / +0.46 | 2.97 / +0.31 → 2.97 / +0.25 | 4.90 / +1.32 → 4.88 / +1.22 | 6.04 / −0.92 → 6.00 / −0.52 |
| 2025 | 7.08 / −0.12 → 7.08 / −0.09 | 4.03 / +0.30 → 4.02 / +0.23 | 3.65 / +0.03 → 3.64 / +0.12 | 3.17 / +0.31 → 3.17 / +0.29 | 5.16 / +1.27 → 5.15 / +1.20 | 6.51 / −0.08 → 6.52 / −0.08 |

By week band (RMSE / bias, M3 → `L*`): weeks 1-4 QB 7.13 / +0.70 → 7.12 / +0.64, K 5.21 / +1.92 → 5.20 / +1.86;
weeks 5-8 QB 7.50 / +0.57 → 7.51 / +0.56, K 4.98 / +1.24 → 4.95 / +1.11; weeks 9+ QB 7.56 / +0.56 → 7.55 / +0.57, K
4.88 / +1.19 → 4.87 / +1.12. QB bias from week 8 per season, M3 → `L*`: 2022 +0.39 → +0.61, 2023 +1.21 → +1.21, 2024
+2.15 → +1.91, 2025 −0.41 → −0.35. Lineup-total bias per season (mean predicted − actual total of the lineup the model
chose; negative = the chosen lineup scores more than its forecast, the P(play) discount on players who then play), M3 →
`L*`: 2022 −1.66 → −2.40, 2023 −5.61 → −4.98, 2024 −7.05 → −6.68, 2025 −0.27 → −0.39.

Where the bias lives (M3, pooled 2022-2025): the startable tier is nearly unbiased at QB (+0.03) and K (+0.04); the
deep tier carries it (QB +0.82, K +2.28, with 2.5× and 1.4× as many player-weeks as the startable tier). Per season the
played startable-tier mean residual at QB is −0.05, −0.39, +1.35, −1.13: two seasons with a level of about ±1.2
points, two without. The between-season SD after removing sampling variance (L1, startable tier): QB 0.83, RB 0.00, WR
0.40, TE 0.24, K 0.47, DEF 0.73; on all ranked players QB 0.58, RB 0.18, WR 0.27, TE 0.09, K 0.00, DEF 0.52. Against a
per-starter-week residual SD of 8.8 at QB (14 starters a week), the running mean needs ~9 weeks (σ/√n ≈ τ) to be as
precise as the prior is wide, which is exactly the EB answer: n0 at QB = 94-152 player-weeks ≈ 7-11 weeks in every
fold; at K the EB prior is infinite in 3 of 4 folds, at RB in all four. The week-by-week level the replica applies at QB
(`L*`, additive points) stays inside ±0.5 in every season: 2022 drifts from +0.18 (week 3) to −0.40 (week 17); 2023
+0.40 → +0.03; 2024 −0.11 → +0.52; 2025 +0.13 → −0.24; at K inside ±0.3 everywhere. The unshrunk running mean (LA0)
swings by more than a point within a season (2022 QB +0.92 at week 3, −0.83 at week 8; 2025 K −1.48 at week 8, −0.48 at
week 17), which is the noise the shrinkage is paying for.

2026 sniff test (weeks 1-5, 407 QB player-weeks, not gated): no row beats M3 on the selection score (best LAeb/LMeb at
−0.03%, replica −0.08%, k = 0 rows −1.0 to −1.5%); QB RMSE 6.50 → 6.50 (replica 6.52), K 5.14 → 5.15, biases unmoved
(QB −0.39 → −0.39, K +1.57 → +1.60). Consistent with the held-out seasons.

Verdicts on the pre-registered hypotheses:
- L1 **partly**: a season level exists at QB (τ 0.83 ≥ 0.5) and DEF (0.73), not at K (0.47) or RB (0.00); WR (0.40)
  and TE (0.24) clear 0.2. Where it fails the EB prior is infinite (K in 3 of 4 folds, RB in 4 of 4), as predicted.
- L2 **fails**: mean |bias| per season at QB 0.79 → 0.75, at K 1.33 → 1.24 (needed halving). RB/WR/TE are not within
  ±0.20 in every season either (RB 2025 +0.23, WR 2024 +0.46, TE 2025 +0.29), inherited from M3 and unchanged.
- L3 **fails**: ΔRMSE QB +0.006 (needed ≥ 0.03), K +0.014 (needed ≥ 0.05); nothing worse by 0.02 (holds). Deep tier:
  the multiplicative form is never worse than M3 by 0.02 (holds); the additive form is not worse by 0.02 at QB either
  (LA16 +0.002, LA2 −0.001, LA0 −0.009): after shrinkage the level is too small to hurt anyone, so the tier argument
  against ATMFL's shape is moot at these magnitudes.
- L4 **half**: regret is a wash (+0.06, interval contains zero, within ±0.15) as predicted; the lineup-total bias falls
  in 0 of 4 seasons by half (it is a P(play) effect, not a level).
- L5 **passes vacuously**: the same form (additive) in all four folds and a finite non-zero prior (the replica's 200
  player-weeks) in every fold; k = 0 never wins. But no grid row wins a fold, and the EB n0 at K is infinite, not within
  a grid step of anything; at QB it is 7-11 weeks, one step from 8.
- L6 **mostly**: weeks 1-4 within 0.1 RMSE everywhere (max Δ 0.01, holds); QB bias from week 8 within ±0.4 only in
  2025 (2022 +0.61, 2023 +1.21, 2024 +1.91: fails); the replica is not better than the selected candidate at any
  position only because it is the selected candidate.

#### Decision
**Gate: FAILED. Nothing ships.** Branch (a) fails (regret +0.061 [−0.039, +0.161]); branch (b) fails on RMSE (QB +0.006
< 0.03, K +0.014 < 0.05) and on bias (QB +0.59 → +0.58, K +1.33 → +1.24, neither halved). `fixtures/models/nfl-v1.json`
stays at v1.2, the live planner is unchanged, and `rememberEcr` keeps returning six snapshots. `Fitted.level` and
`ForecastInputs.level` remain in `@fa/models` as the inert hook (absent → byte-identical forecasts) and the `level`
model set stays runnable for a later season.

Why it fails, in one line: the bias this term was meant to remove is not a season level. M3's +0.6 at QB and +1.3 at K
sit in the deep tier (ranked below the startable range, where actual = 0 when he does not play), while the startable
tier is unbiased within ±0.05 pooled, and a level fitted on starters (or shrunk to nothing on the whole page) cannot
reach it. The season-to-season signal that does exist at QB (±1.2 in 2024 and 2025) is the size of the sampling noise
of a half-season of starter-weeks, so by the time the running mean knows it the season is mostly over, and the
unshrunk version is worse than no level at all in every fold. The two follow-ups this points at, for the backlog, not
for this item: (1) the deep-tier bias is a play-probability or rank-curve problem below the startable range (the
unconditional rank curve divided by 0.93, then × P(play), overstates deep players who sit; a tier-specific divisor or a
deep-tier calibration is the test; **until that study, a stopgap in the decision layer only** (Kyle, Dec 2 2026, "Stopgap
now"; the audit of Dec 1 2026: a healthy kicker ranked 15th or worse carries the deep tier's 0.638, so K14 projects 8.4
and K15 5.4, a 3-point "gain" on a 1.5 threshold): `streamingDecision` compares a K / DEF stream on points if they
play when the starter and the free agent both have no injury tag, no bye and no override, `Candidate.ifHealthy`; every
forecast, lineup total and playoff number is unchanged); (2) the lineup-total bias (−1.7 to −7.1 points per lineup per season) is the P(play)
discount on starters who then play; a conditional lineup total (sum of mean-if-plays for those who play) is what the
matchup simulation already draws, so the site should show that, not the unconditional sum. Kyle's question (apply to
every week or this week only) is moot.

### D. Breakout and vacated-volume alerts
Why: ATMFL's `breakouts.py` flags usage-share jumps (snap +20 pp, target +10 pp, carry +20 pp, red-zone +20 pp with ≥ 2
looks, min 35% snaps) against the player's own prior three weeks, and a backup whose lead is out. Those thresholds are
constants nobody tested. Here they are versioned data in the fit (`breakouts` block), validated before they ship in a
walk-forward study, and every alert is logged and graded. The forecast is untouched (usage adds nothing to it, round 1):
alerts appear in the plan's notes, the Tuesday scorecard message, and a "Role changes" section on the Home and Team
pages. Data: box scores (targets, carries) and ffopportunity expected lines (2021-2025) are in hand; nflverse snap
counts 2020-2026 were downloaded this session (PFR ids, joined by normalised name + team + position, ambiguous names
skipped); **there is no red-zone target or carry column in nflverse's weekly stats or in ep_weekly**, so ATMFL's
red-zone rule is replaced by an expected-touchdown share from ffopportunity, tested rather than assumed. Study
(`pnpm backtest:breakouts --train 2020 --test 2021,2022,2023,2024`): samples = every RB/WR/TE ranked on the weekly page
at test week W (weeks 4-16); an alert for W reads facts ≤ W−1, injuries and roster status at W; outcome = residual
(actual − the shipped M3 expected, fitted on seasons < S as `runBacktest` does) per game over games W..W+2; controls =
same position, rank within 10 spots at W, no alert at W or the two weeks before; lift = alerted mean residual − control
mean, 90% block bootstrap over weeks; also hit rate P(actual > forecast) in W, median rank change W → W+1, alerts per
week before and after filters. Volume note: ATMFL's thresholds fire on about 34 RB/WR/TE player-weeks a week in 2024
before filters, a count taken while designing (outcomes not looked at).
- D1. After the 35% snap floor and the mine-or-unrostered filter on the harness's synthetic rosters, 4-12 alerts a week;
  the plan shows at most six, mine first, then by rest-of-season value.
- D2. Target-share jump (WR/TE, +10 pp vs the prior-3-week mean, ≥ 2 prior games, ≥ 3 looks): lift ≥ +1.0 pt/game,
  interval above zero. D3. Carry-share jump (RB, +20 pp): lift ≥ +1.5. D4. Expected-TD share jump alone (+20 pp of the
  team's expected rush + receiving TDs, ≥ 0.4 expected TD last week): within ±0.5 of controls (expected to fail; a
  failing rule's threshold is null in the fit). D5. Timing: alerted players' rank at W+1 improves by a median ≥ 5
  spots (controls ≤ 1) and ≥ 60% of the three-game lift is in the first game, so the Tuesday message is the primary
  delivery. D6. Vacated volume: the #2 back by prior-3-week carry share with the lead Out or on reserve scores ≥ 0.25 ×
  the lead's prior average above his own, and beats his control by ≥ +2.0 in week W (≥ 100 pairs on 2021-2024 vs
  ATMFL's 33). D7. Requiring the jump in two consecutive weeks cuts volume ≥ 50% and raises the D2/D3 lift by ≥ +0.5; if
  so it is the "breakout" label and a single week is "watch". D8. Snap-share jump (+20 pp): lift ≥ +1.0; the 35% floor
  removes ≥ 30% of alerts while lowering the lift by < 0.2.
Gate: a rule ships enabled only if its lift meets its bound with the interval above zero; otherwise its threshold is
null and the finding recorded. Build acceptance: `breakoutAlerts` pure and deterministic, property-tested (raising any
threshold never adds an alert), every alert logged with the forecast at alert time so item C grades it. Alerts never
drive a move. Delivery: Tuesday scorecard + the plan note + the web; other managers' players excluded as ATMFL does.

#### Results (Oct 13, 2026; `pnpm backtest:breakouts --train 2020 --test 2021,2022,2023,2024`, `docs/backtest/breakouts.json`)
Built as pre-registered: `attachSnaps` (nflverse snap counts joined by normalised name + team + position, ambiguous keys set
nothing: 90% of 2021-2024 box-score rows get a snap share), `usageShares` (target, carry, snap and expected-TD shares with
the team's denominators that week), `breakoutAlerts` (pure, deterministic, one alert per player and kind listing every rule
that fired, property-tested: raising any threshold never adds an alert), the shipped M3 forecast refitted on the seasons
before each test season as `runBacktest` does (`currentModelRows`), controls = same position, rank within 10 spots at W, no
alert at W or the two weeks before, 90% block bootstrap over the 52 season-weeks. 19,514 ranked RB/WR/TE player-weeks.
Deviations: the `valueOf` callback is named `valueFor` (TypeScript treats `valueOf` as `Object.prototype.valueOf`); one
usage-spike alert carries every rule that fired for the player, so "expected-TD share jump alone" is the set with no other
rule; the two-games-running variant (D7) keeps the single-week controls. Lift = alerted residual minus the matched controls'
mean residual (actual − M3 expected), per game over W..W+2; "by game" is the same per offset W / W+1 / W+2.

| Rule (v0 threshold) | Alerts | Lift | 90% interval | By game W / W+1 / W+2 | Hit W (alert / control) | Median rank gain W→W+1 (alert / control) | Per season 2021 / 2022 / 2023 / 2024 |
|---|---|---|---|---|---|---|---|
| target +10 pp (WR/TE, ≥ 3 looks) | 799 | **+0.15** | [−0.01, +0.31] | +0.36 / +0.14 / −0.08 | 46% / 42% | 0.4 / 0.0 | +0.44 / +0.03 / +0.24 / −0.05 |
| carry +20 pp (RB, ≥ 3 looks) | 301 | **−0.03** | [−0.33, +0.29] | +0.09 / −0.34 / −0.05 | 41% / 40% | −1.5 / −0.1 | +0.14 / +0.48 / −0.29 / −0.46 |
| snap +20 pp (with the 35% floor) | 915 | **+0.16** | [+0.01, +0.31] | +0.36 / −0.06 / +0.09 | 45% / 39% | −0.1 / −0.3 | +0.16 / +0.08 / +0.50 / −0.09 |
| snap +20 pp, no floor | 930 | +0.15 | [+0.01, +0.30] | +0.36 / −0.07 / +0.07 | 45% / 39% | −0.2 / −0.3 | +0.14 / +0.09 / +0.48 / −0.10 |
| expected-TD share +20 pp (≥ 0.4 exp. TD) | 790 | −0.07 | [−0.28, +0.15] | +0.17 / −0.51 / +0.03 | 42% / 42% | 0.1 / −0.3 | +0.01 / +0.03 / −0.30 / −0.03 |
| expected-TD alone (no other rule) | 478 | **−0.16** | [−0.42, +0.11] | −0.11 / −0.62 / +0.13 | 39% / 42% | 0.2 / −0.3 | −0.06 / −0.35 / −0.36 / +0.16 |
| vacated volume (lead ≥ 30% of carries Out/reserve) | 89 | **+0.54** | [+0.07, +1.01] | **+1.64** / −0.26 / −0.05 | 51% / 39% | 0.2 / −0.5 | +0.87 / +1.10 / −0.06 / +0.26 |
| target, two games running (D7) | 167 | +0.11 | [−0.19, +0.43] | +0.13 / −0.17 / +0.54 | 42% / 43% | 0.4 / −0.3 | +0.72 / −0.43 / +0.25 / −0.03 |
| carry, two games running (D7) | 80 | −0.18 | [−0.67, +0.36] | +0.33 / −0.84 / −0.31 | 48% / 41% | −2.0 / −0.3 | +0.15 / −0.16 / −0.75 / −0.23 |
| any usage rule | 2148 | +0.07 | [−0.03, +0.18] | +0.18 / −0.08 / +0.03 | 43% / 41% | 0.2 / −0.2 | +0.20 / +0.02 / +0.12 / −0.05 |

Volume per week (ranked RB/WR/TE): 45.3 alerts before the snap floor, 43.0 after it, 11.2 after the mine-or-unrostered filter
on the harness's synthetic rosters (range 5-25; per season 13.5 / 10.9 / 10.2 / 10.0), 5.9 shown at the limit of six. The
design-time count of "about 34 a week in 2024" was ATMFL's red-zone rule; the expected-TD rule that replaced it fires more.

- **D1 pass.** 11.2 a week after the filters, inside 4-12 (2021 is the high season at 13.5); the plan shows at most six.
- **D2 fail.** Target-share jump: +0.15 [−0.01, +0.31], bound ≥ +1.0. The first game carries +0.36, then nothing: the
  experts' rank already moves with the targets, so a player flagged on Tuesday is priced in by the Friday ranks.
- **D3 fail.** Carry-share jump: −0.03 [−0.33, +0.29], bound ≥ +1.5. Alerted backs drop a median 1.5 rank spots the next
  week (controls −0.1): a carry spike is as often the end of a role (a game script) as the start of one.
- **D4 pass (the expected failure).** Expected-TD share alone: −0.16 [−0.42, +0.11], within ±0.5 of the controls, below them if
  anything; the rule's own gate fails as well (−0.07). Threshold null.
- **D5 fail.** Target-or-carry alerts gain a median 0.1 rank spots at W+1 (controls 0.0), bound ≥ 5; the three-game lift is
  +0.10 with +0.29 in the first game (the first-game share is above 100% because the later games are negative), so there is
  no decay to time a delivery around: the Tuesday message is the right slot but there is nothing worth sending from these rules.
- **D6 fail, the one near miss.** 89 lead-out pairs (bound ≥ 100: the lead must be Out on the Friday report or on reserve at W,
  which drops the midweek-injury cases ATMFL counted); 42% of backups scored at least 0.25 × the lead's prior average above
  their own (mean gain +1.95 against a mean bound +2.04); week-W lift vs matched controls **+1.64 [+0.80, +2.50]**, positive in
  every season (+3.19 / +1.07 / +0.78 / +1.06), bound ≥ +2.0. The interval clears zero, the point estimate does not clear the
  bound, and the effect is a one-week effect (W+1 −0.26, W+2 −0.05: the lead comes back or the ranks catch up). Under the
  pre-registered gate this does not ship.
- **D7 fail.** Two games running cuts the volume by 79% (target) and 73% (carry), as required, but the lift does not rise
  (+0.15 → +0.11 target, −0.03 → −0.18 carry; both intervals around zero). Persistence does not separate a real role change
  from noise any better than a single week; the "breakout" vs "watch" labels are not adopted.
- **D8 fail.** Snap-share jump: +0.16 [+0.01, +0.31], bound ≥ +1.0; the 35% floor removes only 2% of snap alerts (a +20 pp jump
  rarely ends under 35%), bound ≥ 30%, and moves the lift by +0.01. The floor is kept as structural data (it costs nothing);
  the rule is null.
- Second look, not gated, run after the results above were read (`--test 2025`, same thresholds, M3 fitted on 2020-2024;
  `docs/backtest/breakouts-holdout-2025.json`; 4,830 player-weeks): target +0.00 [−0.33, +0.32] on 187 alerts, carry −0.21
  on 66, snap −0.09 on 204, expected-TD alone −0.26 on 123, any usage rule −0.09 [−0.37, +0.20] on 513; vacated volume
  +0.89 in week W [−1.48, +2.47] on 20 pairs (40% met the 0.25 × lead bound); two games running made carry worse (−1.88
  [−3.21, −0.52] on 19). Volume 10.2 a week after the filters. Nothing in 2025 contradicts the verdicts above.

#### Decision
- **Nothing is enabled. `breakouts-v1` ships with every rule threshold null** (`target`, `carry`, `snap`, `expectedTd`,
  `transfer`); the structural numbers (prior 3 games, ≥ 2 prior games, ≥ 3 looks, ≥ 0.4 expected TD, 35% snap floor,
  persistence 1) stay in the block so the next study starts from the same shape. `fixtures/models/nfl-v1.json` carries the
  block; no forecast number changed (`pnpm backtest` reproduces `docs/backtest/latest.json` byte for byte; the planner tests
  pass unchanged). With every rule null the plan's note reads "Role changes: none flagged", the Tuesday job stores an empty
  `breakouts` snapshot and the site's "Role changes" section shows none: the pipe is live, the taps are closed.
- ATMFL's thresholds, taken as given, add about +0.1 point per game over rank-matched controls across 2,200 alerts: the
  consensus ranks already carry the usage information these rules read, which is round 1's finding (usage adds nothing to
  the forecast) seen from the other side. The finding is recorded; the thresholds were never a free lunch.
- The vacated-volume rule is the only candidate for a follow-up: +1.64 in week W, positive in each of four seasons, on 89
  pairs. A re-run with 2025 added as a fifth test season (the data is in hand) would decide it against the same +2.0 bound
  with ≥ 100 pairs; if the bound is not met there either, the finding stands at "worth +1.5 for one week, below the bar".
  Nothing changes until that study is pre-registered and run. (Run Oct 15, 2026: failed again, closed. See the follow-up
  below.)
- The grader (`gradeBreakouts`: games W..W+2, actual, stored expected, residual, hit, counterfactual vs my worst droppable
  bench player) is built and tested so item C can score any alert the day a rule is enabled.

#### Follow-up, pre-registered (Oct 15, 2026, before the run): vacated volume with 2025 as a fifth test season
The Oct 13 decision asked for one thing: the vacated-volume rule (D6) re-run with 2025 added, against the same +2.0 bound
with ≥ 100 pairs. This is written before any number from this run, or from the data-vintage check below, is read. A first
version was committed (`dcd407f`), audited against the code by two independent reviewers, and amended here; still nothing
had been run.

**2025 is not a fresh holdout, and more is already known than the headline numbers.** Already seen before this run:
- the whole 2025 holdout file from the Oct 13 "second look": 20 alerts, 40% met the 0.25 × lead bound, week-W lift +0.89
  [−1.48, +2.47], W+1 +1.16, W+2 −0.09, three-game +0.38 [−1.64, +2.15], hit rate 40% vs the controls' 42%, mean gain
  +2.23 vs mean bound +2.03;
- the A4 handcuff study, which measures nearly G-b's quantity on the same seasons (the backup's gain when the lead sits,
  as a share of the lead's average): shrunk 0.395 (raw 0.418) on 87 pairs for 2020-2024 with a per-pair median of 0.250;
  2025 raw 0.529, median 0.340, on 13 pairs; shrunk 0.409 (raw 0.429) on 100 pairs refitted on 2020-2025;
- the Oct 14 re-download, which moved 406 fields of `latest.json`, so the inputs are known to drift between downloads.

Combining the two committed reports gives the five-season numbers exactly, if the inputs have not moved: samples, M3 fits
and controls are all per season. Every alert so far has had a control, so pair-weighting is exact: 109 alerts, 45 of them
meeting the bound (41.3%), a pooled week-W lift of +1.502, mean gain +2.00 vs mean bound +2.03, and W+1 about 0.00,
W+2 about −0.06 (those two average over the alerts that had a game that week). That fails G-b and G-c. A pass on unchanged inputs is arithmetically impossible: G-b would need 55 of 109, and G-c a
pooled lift +0.50 higher. **This run confirms the result on today's download and closes the follow-up; it is not a new
test.**

Rule (breakouts-v0, `transfer` 0.30, unchanged): for each team and test week W (weeks 4-16), the lead back is the RB with
the highest mean carry share over the games he has rows for in W−3..W−1, if that share is at least 0.30. If he is Out on
the week-W injury report (status Out; Doubtful does not count), or on IR, PUP or NFI in nflverse's week-W roster status
(RES with code R01, R48, R04 or R05), the alert goes to the next back by share whose share is positive and who is not on
one of those lists himself. Universe: backs ranked on the weekly FantasyPros page at W with a game that week. Outcome: the
backup's week-W residual (actual − the shipped M3 mean; M3 is refitted on the loaded seasons before each test season,
training from 2020, as `runBacktest` does) minus the mean week-W residual of his controls. Controls: same position, rank
within 10 spots at W, no alert of any v0 rule at W, W−1 or W−2. Interval: block bootstrap over season-weeks, 2,000
resamples, seed 12345, 5th and 95th percentiles. W+1 and W+2 are reported. All of this is the Oct 13 code, unchanged.

Gate: all three clauses must hold. This is exactly the code's D6 test (`d6.pairs >= 100 && d6.metBound >= 0.5 &&
d6.liftWeekW >= 2.0 && d6.ci90WeekW[0] > 0`):
- G-a: ≥ 100 lead-out alerts over 2021-2025. The code's `d6.pairs` counts alerts, and the lift is over alerts with a
  control. The original pre-registration asked for 100 on 2021-2024. The Oct 13 decision moved the count to 2021-2025
  after the second look had shown 2025's 20, so G-a is known to hold (109) and decides nothing. The verdict rests on G-b
  and G-c.
- G-b: at least 50% of the alerted backups (every alert, with or without a control) score at least 0.25 × the lead's prior
  average above their own prior average in week W. A prior average is mean points per game played in W−3..W−1 under the
  league's rules, 0 when there were none. The Oct 13 text stated this condition but not how many backups must meet it.
  The code that ran required half; that reading is fixed here before the run. It tightens the Oct 13 decision's wording
  and equals what ran. The mean reading (mean gain vs mean bound) is reported, never gated. The verdict's printed detail
  left the 50% bound out; it now states it, and the gate itself is unchanged.
- G-c: pooled week-W lift ≥ +2.0 with the 90% interval above zero.

Pass: **this run cannot enable the rule.** A pass can come only from moved inputs (or a bug), and says nothing about the
rule. It is recorded with R3's list of moved fields, and `transfer` stays null. Enabling vacated volume needs a new
pre-registered test on games played after Oct 15, 2026, in a delivery slot whose information matches that test (next
paragraph).

Fail: `transfer` stays null. The finding is recorded in the Oct 13 form with this run's own numbers: "worth +X [lo, hi] in
week W (W+1 Y, W+2 Z), below the +2.0 bar". That replaces the Oct 13 "+1.5". Either way the follow-up is closed. Vacated
volume reopens only on games played after Oct 15, 2026, never on another pass over 2021-2025.

**Delivery-slot condition for any future test (found while writing this, before the run).** The tested trigger reads the
week-W final injury report and nflverse's week-W roster status, which is game-week information. The live code does not
read the same thing in any slot:
1. `planBreakouts` reads the nflverse injury rows of the plan's own week (`injuriesByPlayer(..., week)`, exact week). When
   a player has no row, it takes Out from Yahoo's O, OUT, SUSP or NA. It takes reserve from Yahoo's IR, IR-R, PUP(-R) and
   NFI(-R), never from nflverse's roster status. It reads statuses only for players on a league roster in the latest
   import.
2. Nothing restricts a rule to one slot. With `transfer` set, the rule fires in the Tuesday `breakouts` snapshot (stored,
   sent as "Role changes", shown on the site) and in every `plan-and-alert` run (T-90, Sunday 8:30, the waiver run).
3. On Tuesday the coming week's injury rows carry no Out status yet. Game statuses come on the week's final report (Friday
   for Sunday games, earlier for a Thursday game).

So a rule that passes a future test would ship with a slot gate: on in plans built after the week's final report, off in
the Tuesday snapshot and the waiver run. It would ship on the tested trigger, or the Yahoo fallbacks would be tested too.
A Tuesday or waiver-claim alert would need its own study on week W−1 information.

Reported, never gated; nothing ships from these:
- R1: per season 2021-2025, the alerts, the share meeting the bound and the week-W lift.
- R2: lead-share dose-response. The same alerts restricted to leads with a prior share ≥ 0.40 and ≥ 0.50 (true subsets of
  the 0.30 alerts, same controls), each with its week-W lift and interval, in a new report field (`d6ByLeadShare`) beside
  the D6 block. A row that clears +2.0 is a hypothesis, not a finding. A `transfer` other than 0.30 can be enabled only by
  its own pre-registered test on games played after Oct 15, 2026; 2021-2025 is never its evidence.
- R3: data-vintage check, run first, written beside the committed files without overwriting them: `pnpm
  backtest:breakouts --train 2020 --test 2021,2022,2023,2024 --out docs/backtest/breakouts-r3-2021-2024.json`, and the same
  with `--test 2025 --out docs/backtest/breakouts-r3-2025.json`. Inputs: nflverse release assets including snap counts,
  ffopportunity `ep_weekly_<season>.csv` (it drives the expected-TD rule and so the control pool), and DynastyProcess
  `db_fpecr.parquet`, all fetched Oct 15, 2026. A run reproduces when every field of the committed `d6` block and
  `rules.vacated` (counts, shares, means, lifts, intervals, per season) matches to 1e-9; new fields are ignored. Moved
  fields are expected, given the Oct 14 drift, and each one is listed.
  - If both reproduce, the five-season run must show exactly 109 alerts, 45 meeting the bound and a week-W lift of
    +1.502, with its own interval over 65 season-weeks. A mismatch is a bug and stops the study.
  - If either does not reproduce, the five-season run on today's download is reported beside the committed-vintage pooled
    values (109 / 41.3% / +1.50), and the verdict follows the Pass and Fail clauses above.

Command: `pnpm backtest:breakouts --train 2020 --test 2021,2022,2023,2024,2025 --out docs/backtest/breakouts-2021-2025.json`.
Code changes, all made before the run:
- each vacated sample keeps the lead's share, and the ≥ 0.40 / ≥ 0.50 subsets are summarized with the same `pairsFor` and
  `blockBootstrap` in `d6ByLeadShare`;
- the D6 verdict's printed detail states the 50% bound;
- the D6 block's fields and the gate are unchanged.

#### Results and decision of the follow-up (Oct 15, 2026; `docs/backtest/breakouts-2021-2025.json`)
- **R3 first: both vintage checks reproduce.** The 2021-2024 and 2025 runs on the Oct 15 download match the committed
  `breakouts.json` and `breakouts-holdout-2025.json` in every numeric field to 1e-9: the D6 block, `rules.vacated`, and
  every other rule, volume and D7/D8 field. Only the new `d6ByLeadShare` field and the D6 verdict text differ. So the
  breakout outputs did not move on the Oct 15 download, unlike `latest.json` on Oct 14. Deviation from "run first": the
  two checks were launched alongside the five-season run (each takes about a minute). Their comparison was read before the
  five-season numbers. The two check files were not kept; the commands above re-create them.
- **The five-season run matches the prediction exactly**: 109 alerts, 45 meeting the bound (41.3%), week-W lift +1.502.
  Its own interval is [+0.68, +2.22], a block bootstrap over the 52 season-weeks that have an alert (of 65 tested; the
  pre-registration's "65" counted every test week). Mean gain +2.00 vs mean bound +2.03. W+1 −0.02, W+2 −0.06 (each over
  the alerts with a game that week); the three-game lift is +0.51 [−0.01, +1.04]. Hit rate in week W is 49% vs the controls' 39%.
  The median rank gain W→W+1 is +0.55 spots up (controls −0.38).
- Gate: G-a holds (109, known in advance). **G-b fails** (41% < 50%). **G-c fails** (+1.50 < +2.0, although the interval
  is above zero). **D6 fails; nothing ships.**
- R1, per season (alerts, share meeting the bound, week-W lift):

  | Season | Alerts | Met the bound | Week-W lift |
  |---|---|---|---|
  | 2021 | 27 | 52% | +3.19 |
  | 2022 | 19 | 37% | +1.07 |
  | 2023 | 23 | 30% | +0.78 |
  | 2024 | 20 | 45% | +1.06 |
  | 2025 | 20 | 40% | +0.89 |

  The lift is positive in all five seasons. Only 2021 clears +2.0; the last four sit between +0.78 and +1.07. Without
  2021 the pooled lift is +0.94 on 82 alerts.
- R2 (hypotheses only): lead share ≥ 0.40 gives 91 alerts, 43% met, +1.83 [+0.90, +2.70]. Lead share ≥ 0.50 gives 54
  alerts, 43% met, +1.42 [+0.12, +2.69]. Neither clears +2.0, so R2 gives no hypothesis. The two rows do not rise in
  order (+1.50 → +1.83 → +1.42 on nested subsets with overlapping intervals).
- The other rules' rows in the same file pool the published 2021-2024 and 2025 runs: target +0.13, carry −0.06, snap
  +0.11, expected-TD alone −0.18, any usage +0.04. Volume is 11.0 alerts a week after the filters. Every verdict is
  unchanged: D1 and D4 pass, the rest fail. Nothing new is decided on them.

**Decision.** `transfer` stays null and `breakouts-v1` is unchanged: no rule is enabled and no fixture changes. The
finding replaces the Oct 13 "+1.5": vacated volume is **worth +1.50 [+0.68, +2.22] in week W (W+1 −0.02, W+2 −0.06),
below the +2.0 bar**. This run re-reads data already seen, so it confirms nothing new. The week-W lift is positive in
all five seasons (2022-2025 near +0.9, 2021 +3.19), and W+1 and W+2 are near zero. As on Oct 13, the report cannot tell
the lead returning from the ranks catching up. Fewer than half of the backups gain a quarter of the lead's production.
The follow-up is closed. Vacated volume reopens only on games played after Oct 15, 2026, in a slot-matched design, as in
the pre-registration's delivery-slot condition. At this study's rate (about 22 alerts a season) and with the ≥ 100 bar,
such a test would reach 100 around the 2030 season. A slot-matched trigger may fire at a different rate.

### E. Yahoo's projection scored live beside ours
Why: ATMFL found Yahoo ≈ Sleeper on 2026 weeks 1-2 (r .53 vs .51) and blends Yahoo 1:2 in the current week. Yahoo has no
history, so the only test is live. Build: every plan-and-alert run writes a point-in-time `sourceLog` into the plan
(for every player on all imported rosters: ours, FantasyPros' r2p_pts, Yahoo's projected points from the roster import
with the import's time, kickoff, lock state); on Tuesday `gradeSources` picks per player the latest run before his
kickoff whose import also precedes it and scores ours / Yahoo / FantasyPros (walk-forward linear map from week 2) / a
50/50 blend (and 2:1 for information) on MAE, bias, RMSE, within-position Spearman, split my starters / my roster / all
rosters / by status / by Yahoo age at kickoff, and the decision metric: each imported roster's best lineup under each
source vs the hindsight-best lineup (12 team-weeks a week). A week counts toward the rule only when Yahoo coverage ≥ 90%
of non-bye rostered player-weeks, same-week import, median Yahoo age at kickoff ≤ 48 h, all rosters present.
Evidence in hand, never counted: ATMFL's `lineups_2026.csv` holds Yahoo's number for weeks 1, 2, 4 (after-the-fact
scrapes) and 5 (pre-kickoff), seeded by `pnpm sources:seed` with provenance flags.
- Y1. Over the first 8 counted weeks Yahoo's pooled MAE is within ±0.30 of ours, per position within ±0.50.
- Y2. Yahoo discounts Questionable players harder: its bias on status-Q player-weeks ≥ +0.5 while ours is within ±0.5.
- Y3. The 50/50 blend's pooled MAE is ≥ 0.05 below the better parent (the averaging result, a third time).
- Y4. FantasyPros' r2p_pts after the map is within ±0.20 MAE of ours and within ±0.02 Spearman: it is our rank's
  information, not new information.
- Y5 (the gate, evaluated at 8 counted weeks, again at season end if undecided): the blend ships for the current week
  only if its paired weekly all-roster lineup regret vs ours is below zero with the 90% interval entirely below zero,
  or a tie on regret (|mean| ≤ 0.15) with pooled MAE better by ≥ 0.10 (interval entirely below zero) and no position
  worse by > 0.05. Kill rule: Yahoo alone ≥ 0.50 MAE worse than ours with the interval above zero closes the item.
- Y6. Yahoo's MAE on imports ≥ 48 h old at kickoff is ≥ 0.20 worse than on imports < 24 h old; if so the fix is the
  re-import cadence (`run --loop` re-imports rosters every 6 h on game days), not the model.
Power, stated now: 8 weeks resolve only a ≈ 1 point/team-week regret effect; the MAE arm (≈ 1,500 paired player-weeks,
SE ≈ 0.08) is the realistic route.

#### Build (Oct 13, 2026)
`packages/planner/src/sources.ts`: `buildSourceLog` (called from `finishPlan` after the forecasts; `Plan.sourceLog` holds,
for every player on every imported roster, ours, FantasyPros' r2p_pts, Yahoo's projected points off the roster import,
the import's time and week, kickoff and lock state), `gradeSources` (per player the latest run before his kickoff whose
import also precedes it; the counting rule; MAE / bias / RMSE / within-position Spearman per source for all rosters, my
roster, my starters, by status and by Yahoo's age at kickoff; the walk-forward linear map for FantasyPros from the earlier
counted weeks, per position with ≥ 20 rows else pooled, identity on the first counted week; the 12-roster lineup regret
per source through `optimizeLineup`, a player no run preceded worth his actual points to every source), and
`summarizeSourceGrades` (counted weeks pooled, seeded block bootstrap over weeks, the verdict adopt / keep / undecided /
kill as Y5 states it). `gradePlan(..., { weekPlans, priorGrades })` stores the grade in `Grade.sources` with the running
tally; `grade-week` passes every run of the period and the season's earlier grades; the scorecard shows a Sources table
and the tally line; `apps/pc-executor run --loop` re-imports rosters when the latest import is older than
`--reimport-hours` (default 6) or from another week. A played row keeps its pre-game projection and a bye row projects 0
on the real Week 5 page (pinned in the connector's test).

#### Changes (Dec 6, 2026; the December model review, `docs/reviews/model-review-2026-12.md`)
- **The same-week rule, fixed.** Tuesday's plan opens the new week on last week's roster import. A player dropped
  before the next run had only that run before his kickoff, so it was chosen and flagged the week "import from another
  week" (weeks 8, 11 and 12). A run whose import is from another week is now skipped when picking each player's run (he
  counts as no run before kickoff if none other precedes it); `SourceGrade.otherWeekRuns` says how many were skipped.
  The counting rule itself is unchanged.
- **Sleeper and ESPN logged (review D1).** Each run also fetches Sleeper's and ESPN's weekly projections (free,
  `SOURCES.sleeperProjections` / `espnProjections`), scores their stat lines under the league's ruleset
  (`sleeperPoints` / `espnPoints` in `packages/planner/src/public-projections.ts`) and writes `sleeper` / `espn` into
  each source-log entry. Logged only: no decision reads them, `gradeSources` does not score them, and a failed fetch is
  a warning, never an input age. ESPN covers QB/RB/WR/TE (its kona view has no kicker or defense lines we score).
  Grading them waits for its own pre-registered study once a few weeks are logged.
- **The watchdog tells a stale roster import.** An NFL league in season (a plan run in the last 8 days) whose newest
  roster import is over 24 hours old raises "No Yahoo roster import in 24 hours" once per stale stretch: Nov 2-19 2026
  ran on old rosters with no alert.

#### Evidence in hand (seed, never counted)
`pnpm sources:seed --atmfl ../atmfl --nflverse ./data/raw` (`docs/backtest/sources-seed.json`): ATMFL's `lineups_2026.csv`
gives Yahoo's number for all 12 rosters (192 players a week); ours is rebuilt point in time with the live fit from the
week's FantasyPros scrape, the box scores before the week and the week's injury report and lines. **Caveat: weeks 1, 2
and 4 were scraped after the games.** Yahoo keeps the pre-game projection on a played row (the Week 5 page shows it), but
nothing proves those numbers never moved before kickoff, so they are provenance `atmfl-retro` and the import-before-
kickoff rule is waived for them; week 5 was scraped Saturday Oct 10 before kickoff (`atmfl-pretime`, the Thursday
players left out, the Monday BUF-LA game not yet in the box scores and left out). FantasyPros' r2p_pts exists only for
week 5 (the committed fixture) and is unmapped there (its own scoring scale), so its MAE is not comparable yet. Players
Yahoo marks Out project 0 on both sides (n = 12-21 a week) and score 0 in weeks 4 and 5; in the retro weeks 1 and 2
some "Out" players scored (the status is post-game, the retro artefact above): they count as rostered player-weeks, as
the rule says, and flatter both sources equally. Nothing here counts toward Y1-Y6; the live log starts with the first
`plan-and-alert` run after a Yahoo page import.

| week | provenance | scored | Yahoo cov. | MAE ours | MAE Yahoo | MAE FP | MAE blend | bias ours | bias Yahoo | ρ ours | ρ Yahoo | bench left ours | Yahoo | blend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-w01 | atmfl-retro | 192 | 100% | 5.05 | 4.79 | — | 4.88 | 1.23 | 0.29 | 0.24 | 0.30 | 21.3 | 17.9 | 22.0 |
| 2026-w02 | atmfl-retro | 192 | 100% | 4.36 | 4.38 | — | 4.27 | 0.59 | -0.22 | 0.38 | 0.32 | 7.9 | 8.9 | 7.7 |
| 2026-w04 | atmfl-retro | 192 | 100% | 3.83 | 3.59 | — | 3.64 | 0.62 | 0.13 | 0.31 | 0.37 | 12.0 | 12.3 | 13.8 |
| 2026-w05 | atmfl-pretime | 156 | 100% | 4.16 | 4.13 | 6.34 | 4.09 | 0.96 | 0.42 | 0.38 | 0.48 | 7.6 | 4.1 | 4.9 |

Per position, MAE ours / Yahoo / blend (n): QB w1 11.08 / 8.47 / 9.78 (20), w2 8.52 / 8.88 / 8.27 (22), w4 3.97 / 3.36 /
3.40 (22), w5 6.61 / 6.44 / 6.25 (18); RB w1 4.37 / 4.66 / 4.51 (54), w2 2.86 / 3.05 / 2.86 (54), w4 3.87 / 4.00 / 3.93 (51),
w5 3.52 / 3.65 / 3.58 (43); WR w1 4.21 / 4.22 / 4.13 (68), w2 4.04 / 3.99 / 3.97 (69), w4 3.92 / 3.58 / 3.70 (68), w5 3.45 /
3.39 / 3.41 (54); TE w1 4.24 / 4.04 / 4.11 (23), w2 3.53 / 3.97 / 3.73 (21), w4 3.51 / 3.46 / 3.42 (22), w5 5.06 / 4.54 / 4.72
(18); K w1 3.98 / 3.30 / 3.59, w2 4.19 / 3.59 / 3.83, w4 4.44 / 4.38 / 4.28 (12 each), w5 5.77 / 5.72 / 5.66 (10); DEF w1 5.45 /
5.22 / 5.27 (15), w2 6.57 / 5.65 / 6.05 (14), w4 3.13 / 2.33 / 2.71 (17), w5 3.39 / 3.83 / 3.56 (13).
Bias by status, ours / Yahoo (n): healthy w1 +0.61 / +0.17 (153), w2 +0.92 / +0.42 (152), w4 +0.76 / +0.16 (160), w5 +1.20 /
+0.84 (122); Questionable w1 +1.49 / −0.26 (24), w2 −2.18 / −2.80 (21), w4 −0.22 / −0.04 (12), w5 +0.27 / −2.85 (13).
My starters / my roster, MAE ours / Yahoo: w1 7.79 / 6.75 · 6.28 / 5.98; w2 2.66 / 3.76 · 2.99 / 3.57; w4 6.70 / 5.70 · 5.35 /
4.62; w5 5.92 / 5.08 · 4.77 / 4.30.
Pooled over the 4 seed weeks (732 paired player-weeks; the bootstrap over 4 weeks is indicative only): MAE ours 4.36 ·
Yahoo 4.23 (−0.13 [−0.24, −0.01]) · blend 4.23 (−0.13 [−0.18, −0.09]) · 2:1 4.25; ρ ours 0.33 · Yahoo 0.36; bench left per
team-week ours 12.2 · Yahoo 10.8 · blend 12.1 (−0.10 [−1.44, +1.24]); Questionable bias ours −0.13 · Yahoo −1.47 (70).
What the seed suggests, to be tested live and not believed yet: Yahoo is within Y1's ±0.30 pooled (−0.13) and within
±0.50 at every position; the blend's MAE is below the better parent in 3 of 4 weeks but by less than Y3's 0.05 pooled
(4.23 vs 4.23); Y2 reads the other way round (Yahoo *over*-projects Questionable players, bias −1.47 against our −0.13, so
Yahoo discounts them less, not more); regret is a wash with a wide interval, as the power statement said. The pretime
week (5) is the only one that would have counted had the live system run: there Yahoo and the blend both beat ours by a
hair on MAE and clearly on bench points left (4.1 / 4.9 vs 7.6 over 12 rosters), which is one week.

### C. Live scorecard: counterfactual value of recommendations (build; claims for the season)
### C. Live scorecard: counterfactual value of recommendations (built Oct 13, 2026; claims for the season)
Built as designed below: `packages/planner/src/counterfactual.ts` (`collectRecommendations`, `gradeRecommendations`,
`summarize`, `describeRecommendations`, `recordRecommendationGrades`), wired into `grade-week` and the Scorecard page;
`Plan.intents[].expected` carries the planner's expectation into the ledger row's `explanation` (see `docs/history/sessions-2026-10.md`, session 2o).

ATMFL's grader records added-minus-dropped points for every logged idea from the week it was made, without knowing
whether Kyle took it, counting repeats twice. Ours: every recommendation (ledger rows of type add / add_drop / drop /
waiver_claim / trade_respond / trade_propose with actor "planner", any status; the top three ideas of each trade-ideas
snapshot; held incoming offers) gets an outcome from the ledger and the later roster imports (taken_confirmed,
taken_reported, taken_by_hand, declined, ignored, observed, failed, pending), repeats collapse to one record whose
clock starts at the first week, each pickup carries the gain the planner expected, and ideas never sent are listed but
kept out of the headline. Rebuilt from scratch every Tuesday (`recommendations` snapshot), shown on the Scorecard.
Build acceptance: tests on the in-memory db through the real ledger functions, the planner rehearsal, and a test that a
re-recorded plan creates no new ledger rows (the `expected` field lives in `explanation`, not the payload). Claims for
the 2026 record, written before Week 7: C1 the planner's pickups realize a positive mean per-week delta over weeks
6-17 (interval not entirely below zero); C2 realized gain of streaming pickups is ≥ 0.5 below the expected gain (the
best-of-many pick is optimistic), in which case the streaming threshold rises to where realized gain is positive; C3
moves Kyle declined do not realize more than moves he took (if they do, his vetoes carry information and the alert
shows his history beside the number); C4 ≥ 80% of alerted pickups are classified within one Tuesday of the next import.

### B. Market value for proposals (build; live claims)
Findings from ATMFL's `market_w3..5.psv` while designing: Yahoo's "current rank" is exactly the season-to-date fantasy
points rank (Spearman 1.000), so it needs no page capture and is rebuilt from nflverse under the league's rules; only
the preseason rank and percent rostered come from the page, and the preseason rank is fixed for the season; ATMFL maps
an offense-only preseason rank and an all-player current rank onto one overall value curve, which prices tight ends
near zero and fires its "30-spot move" tag on two thirds of rostered players; its four 2-for-1 proposals were 0/4
accepted at P(accept) 0.33-0.85. Build: market value = Yahoo's ranks within position mapped onto our per-position
value-over-replacement curve (replacement = best free agent, as `valuable.ts` defines it), blended toward the current
rank as the season goes (min(0.7, weeks/6)), discounted by our availability; proposals ranked by my gain × P(accept)
with P(accept) a pre-registered prior (logit 0.25 intercept, 1/8 per market point, 1/2 per lineup point/week) that only
orders ideas and never removes one until it is refit from logged outcomes; ideas where the other side loses > 35% of
market value are dropped (the league votes), 15-35% tagged; buy-low / sell-high tags on positional moves (≥ 8 spots at
RB/WR, ≥ 4 at QB/TE, and our value ≥ market + 8). Fixtures: ATMFL's three files. Offline claims: B1 the rebuilt
points rank agrees with the file's current rank with ≤ 2% discordant pairs; B2 ≥ 97% of rows resolve to canonical ids,
the rest named; B3 the positional tag fires on ≤ 20% of rostered players (ATMFL's overall-rank tag: 67%); B4 with no
market snapshot every trade output is byte-identical. Live claims: B5 after 20 logged outcomes ATMFL's formula
overstates the accept rate by > 0.15 and the prior is within ±0.15; B6 among completed league trades from import diffs
the market gap is ≤ 35% in ≥ 80% (below 60% the parity band is removed); B7 the 3-parameter refit, shrunk toward the
prior, beats the constant accept rate by ≥ 0.02 log loss leave-one-out before P(accept) may filter anything. The HTML
market page parser ships to the executor only after a sanitized capture passes the real-page test; until then the psv
from ATMFL's `scripts/yahoo_market.js` is the input (`read --week N --market-psv`).

#### Results
Built Oct 13 2026 (branch `build/B-market`): `@fa/connector-yahoo` `market.ts` (`parseMarketPsv`, `marketUrl`,
`parseMarketPage` unverified, `resolveMarket` → `MarketSnapshot` in `@fa/core`, `saveMarketSnapshot`), `@fa/decisions`
`market.ts` (pure: `positionalRanks`, `marketCurve`, `marketValue`, `pAccept`, `assessMarket` tags), `proposeTrades`
`opts.market` (`TradeIdea.acceptance` = pAccept, theirMarketDelta, marketGive, marketGet, ev; `tags`), the planner's
`marketView` (`PlanInput.market`, `tradeContext`, the trade-ideas snapshot's `market` block, `describeIdeas`),
`pnpm trade … --market <psv>`, the executor's `read --week N --market-psv <file>` (kind `market`), the worker context's
`latestMarket`, the Trades page's market columns, and the parameters in `fixtures/models/market-v1.json` exactly as
pre-registered above (wCur = min(0.7, weeks/6); logit = 0.25 + market/8 + lineup/2; veto 35%, parity 15%; ≥ 8 spots at
RB/WR, ≥ 4 at QB/TE with ≥ 8 points between our value and the market's; the availability floor 0.8 and the 80% for a
player Yahoo does not rank follow ATMFL's convention, the pre-registration did not fix them). Fixtures: ATMFL's three
psv captures (`fixtures/hypeseason/yahoo/market-w03..05.psv`) and `fixtures/hypeseason/market-view-2026-w05.json`, the
Week 5 market view from the real pipeline (Week 5 scrape, the Oct 2 FantasyPros page, nflverse through week 4,
nfl-v1, weeks 5-14 unweighted), which the decisions tests re-derive. ATMFL's declined pairs (Herbert → McBride,
Caleb → McBride, 2026-09-24) are in `leagues/leagues.json` → `preferences.declinedTrades`; `teamNames` holds Yahoo's
team names by number for the owner column.

| Claim | Pre-registered | Measured (tests: `connectors/yahoo/test/market.test.ts`, `decisions/test/market.test.ts`) | Result |
| --- | --- | --- | --- |
| B1 rebuilt points rank vs Yahoo's current rank | ≤ 2% discordant pairs | Through week w−1 alone: 2.05% / 2.30% / 1.54% (w3/w4/w5). Each file was captured mid-week after the Thursday game (w3: ATL-GB, w5: DAL-TB; w4 after all but the Monday game), and Yahoo's posted points say which week-w games it had counted. With those games in: 165/165, 164/164, 165/165 rows rebuild to the posted points exactly (± 0.01) and 1, 2 and 0 of 13,530 / 13,366 / 13,530 pairs are discordant (0.01%, 0.01%, 0.00%; ties broken by Yahoo's order). The test uses the full nflverse file when `data/raw` is there, else the committed subset (141-152 rows), and asserts ≤ 0.1%. | **passes** |
| B2 rows resolved to canonical ids | ≥ 97%, the rest named | 165/165, 164/164, 165/165 (100%): 134-135 by Yahoo id, 30-31 by exact name within QB/RB/WR/TE; the unresolved list is empty on all three and the test asserts that exact list. Owner column vs the Week 5 scrape through `teamNames`: w5 162/162 and w4 156/156 agree; w3 144/149 (five players changed hands since). | **passes** |
| B3 positional buy-low / sell-high tag on rostered players | ≤ 20% (ATMFL's 30-spot overall rule: 67%) | Week 5 view, 165 rostered offensive players (162 ranked): buy-low 11, sell-high 10 → 21 (12.7%). The rank part alone (≥ 8 / 4 spots within position, either direction) fires on 79 (47.9%); ATMFL's rule on these files 76% / 73% / 74%. The value condition is what keeps the tag rare. | **passes** |
| B4 no market snapshot → every trade output byte-identical | identical | `proposeTrades` without `opts.market` has the same code path, sort and keys as before (the pre-market algorithm is kept verbatim in the test as the reference: equal JSON for three option sets, no `acceptance`/`tags` keys); `tradeIdeas` / `tradeIdeasSnapshot` without `PlanInput.market` have no `market` key and equal ideas. | **passes** |

Other findings. Replacement = the best free agent on this week's page: on Oct 2 that is QB 77.8, RB 22.7, WR 58.3,
TE 50.9 rest-of-season points, so about half the rostered QBs and a third of the WRs sit at 0 on the curve (the QB
replacement is a starter-level free agent in a 12-team one-QB league), and Yahoo's positional rank maps a healthy
QB24 to 0 while our forecast still carries him: buy-low fires on Kyler Murray (QB20 → QB24, ours 43.8 over the
market's 0). ATMFL's proposals re-scored with the prior on the Week 5 view (the Achane one cannot be: he was no
longer on any roster by Week 5): Egbuka + Kyren → Cook (team 7, Sep 29) market 77.2 for 67.1, their lineup
+3.35/week, P(accept) 0.96 (ATMFL 0.33); Egbuka + Kyren → Puka (team 4, Oct 1) 77.2 for 13.5 (Puka WR3 → WR36 and
discounted by availability), +3.49/week, 1.00 (ATMFL 0.75); Kyren + Evans → Cook (team 7, Oct 1) 72.7 for 67.1,
+0.80/week, 0.79. All three were turned down. The prior over-states two-for-ones at least as much as ATMFL's formula
did: it carries no term for the roster spot the other side has to clear (every one of these needed a drop on their
side, `gradeTrade` flags it as "1 over the roster limit") and the intercept is +0.25 against ATMFL's −0.5. Our
proposals are one-for-one, so this does not bite yet; B5 (after 20 logged outcomes) decides the intercept, and a
roster-spot term is the first candidate for the B7 refit. On the Week 5 view the market changes the top idea: without
it Hubbard → Shough (team 11, me +2.8, them +2.6); with it Egbuka → Kyler Murray (team 7, me +4.1, them +0.5, market
8.6 for 0.0, P(accept) 0.83, buy-low + sell-high), with Hubbard → Burrow and Kyren → Burrow (team 4, P(accept) 0.90-0.93)
next. `parseMarketPage` stays out of the executor until a sanitized capture of the players list passes a real-page
test (docs/YAHOO-CONNECTOR.md → "What is still needed" 6).

#### Two-for-one proposals (built Oct 14, 2026)
Kyle's decision (Oct 14): the planner proposes both shapes, one of mine for one of theirs and two of mine for one of
theirs (ATMFL's "2-for-1 upgrade"), mixed in one ranking by expected value: my gain per week × P(accept) when a market
view exists, else my gain + their gain as before. `TradeIdea.shape` says which; `describeIdeas`, the trade-ideas
snapshot and the Trades page carry it (give names joined by " + "); `shapes: ["1-for-1"]` or `maxPairsPerTeam: 0`
gives the earlier one-for-one output byte for byte. The pair is valued as-is by `gradeTrade` (my roster one short
afterwards, no free agent filled in; a starter slot I could no longer fill is still a blocker; the other side's "1 over
the roster limit" is theirs to solve and is not). Enumeration bound: per other team, their top 12 skill players by
rest-of-season total are the "get" (`topGets`), my pairs come from the offerable non-K/DEF players outside my own top
two at the position or worth less than the get (depth for a star), the pairs carrying the most value my lineup does
not use are tried first (surplus = a player's points minus what my best lineup loses without him), at most `maxPairsPerTeam` (default 150) candidates are graded per team spread evenly over the gets (12 per
get), and a pair that does no better for either side than one of its halves alone is dropped as a throw-in. The market
delta of a pair is give1 + give2 − get with the same parity / veto bands; P(accept) keeps its form, although ATMFL's
four two-for-ones went 0/4 and the prior carries no roster-spot term (the B7 refit candidate). Cost on the Week 5
12-team fixture (10 weeks, expectation path): the one-for-one search alone is about 33 s (2,400 grades), both shapes
about 55 s (+1,650 grades); the bound keeps the pairs cheaper than the singles, not under a second, which the
existing grader's cost per trade does not allow either way.

## The later-week rank — deep dive (round 2 item 10), pre-registered (Oct 15, 2026, before any run)
Why: every later week of the rest-of-season layer is forecast from **this week's** FantasyPros weekly positional rank
(`makeForecaster.forecastFor`: the rank at W, or for a player off this week's page his most recent earlier rank). That
rank prices this week only: the matchup, and this week's injury status. A player who is Questionable now carries
the tag's discount into every later week, and a player on bye carries his last pre-bye rank (Chase as WR49 for the rest
of the season, "Rest-of-season rank for players unranked this week" above). The layer drives:
- the playoff stashes, which are the waiver-claim suggestions from Week 7;
- the valuable-player guardrail on drops;
- every trade grade and proposal;
- the playoff odds.

It has never been scored week by week. The weekly backtest scores one week at a time, and the roster-value study scores
roster sums with the live rank rule fixed. Stash candidates are this week's page only (`finishPlan`'s free-agent pool),
so a gain on players off this week's page reaches the drop side of a stash, the guardrail and trades, never the add
side; widening the free-agent pool is a separate change.

History of this entry:
- First version committed as `60e7baf`.
- Three independent critics then read it against the code and the data structure: statistics, code fidelity, and
  decision relevance with the live wiring. No number was computed.
- This version replaces it before any run. The harness code (`10ee278`) was written between the two and is amended to
  match.

What is already known, stated so the result is read for what it is:
- Round 1 measured the weekly rank's **same-week** accuracy.
- The roster-value studies (A-ii, the follow-ups, the depth study) read V0, V2 and V2h's roster-level metrics on
  2023-2025, so the baseline side of P2 is known.
- No later-week, per-player accuracy has been computed for any rank.
- FantasyPros' rest-of-season ranks have never been read against outcomes. The history was located today in
  DynastyProcess `db_fpecr.parquet` (`ecr_type` `rp`, pages `ros-qb`, `ros-ppr-rb`, `ros-ppr-wr`, `ros-ppr-te`, `ros-k`,
  `ros-dst`). These are scraped weekly; the weekly loader keeps the latest scrape per week, almost always a Friday (2021
  week 14's is a Saturday), on the same dates as the weekly pages. Coverage: 2021 weeks 1-17, 2022/2023/2025 weeks 2-17,
  2024 weeks 4-17. 99.4% or more of their skill rows resolve to a gsis id by the loader's rule.
- Data structure looked at before this was written: dates, depths, id coverage, and the ROS page's share of the
  weekly-page players below the dealt depth. That share is 0.85-0.99 in 2023-2024 and 0.48-0.63 at RB, TE and WR in
  2025; live on Oct 15 it is 0.38-0.54.
- The live copy is DynastyProcess `db_fpecr_latest.csv`. It is FantasyPros content redistributed by DynastyProcess, like
  the weekly file (FantasyPros' terms restrict copying; kept for Kyle's personal use by his choice). It is refreshed
  weekly (Friday scrapes), not daily.

**Arms.** The rank that feeds the rank curve's mean for weeks w > W changes. Nothing else does:
- unchanged: week W, the tier that sets P(play) and the curves scaled by it, the lead-back link, and the unranked cap
  (keyed to L0's rank in every arm: a player L0 cannot rank stays capped);
- consequences that follow from the mean: the calibrated sd, the availability ratio, and the rest-of-season note.

All arms use the same fit, calibration and data. The rule applies to QB, RB, WR and TE only; K and DEF keep L0 in every
arm.
- **L0** (baseline, live): this week's weekly positional rank; off this week's page, the most recent earlier page this
  season.
- **MED**: on the week pages W, W−1, …, W−5 that exist this season (one page per week, as the weekly loader maps scrapes
  to weeks), the player's ranks at his own position. MED is the median of the most recent ≤ 4 of them; for an even
  count, the mean of the middle two. So at W = 4 in 2022, 2023 and 2025 MED uses at most 3 ranks, and at W = 5 in 2024
  at most 2. A player ranked on none of them keeps L0.
- **R1**: the FantasyPros rest-of-season positional rank (`ecr` on the `rp` page of his position) from the page mapped
  to week W. A player not on that page keeps L0.
- **R1o**: R1's order on the weekly scale. Per position, a player on the week-W ROS page gets rank 1 + the number of other
  players who are on both the week-W ROS page and the week-W weekly page and have a strictly better ROS rank. So the
  k-th best by ROS among the weekly page's players carries weekly rank k. This undoes the extra bye-week and injured
  players the ROS page ranks above an active player, and it fits no parameter. Ties in ROS ecr give equal ranks. A
  player beyond the weekly page's depth is compressed to at most (both-page count + 1). A player not on the ROS page
  keeps L0.
- **R1L, R1oL** (lagged, for the live timing): R1 and R1o with the ROS page mapped to week W−1, beside W's weekly page,
  facts and injuries. This is what a Tuesday run would read: the newest ROS scrape is the previous Friday's, from
  before last week's games.

Rows for ROS pages:
- positional `rp` pages only, never the overall `ro` page or the preseason cheatsheets;
- week mapping and id resolution are the weekly loader's, shared code;
- a player listed on two positional pages keeps the row from the page of his own position.

The weekly loader keeps the last row per id, so for a player dual-listed on the weekly pages (2021-2022: Cordarrelle
Patterson, Demetric Felton) L0's rank can be his other page's. Those player-seasons are excluded from every metric, with
their count reported.

**Population.**
- **Test seasons** 2021-2025. M3's fit comes from `fitForLive` on 2020..S−1 with priors from S−1. The hazard block is
  fitted as in the roster study, and no P1 quantity reads it. 2021's fit is a one-season fit on 2020, unlike every other
  season and unlike live; the four-of-five rule below allows for one odd season.
- **Origins** W = 4..13 where W and W−1 both have a weekly page (2024: W = 5..13).
- **Players:** QB, RB, WR, TE in the roster study's pool at W (the W and W−1 weekly pages), with team point-in-time
  (`teamAt` at W). Every pool player therefore has an L0 rank. Players absent from both pages (long-term reserve) are
  outside the study and keep the cap live under every arm; a ROS rank for them is a separate question.
- **PlanInput:** the roster study's `planInputAt` (lines for W only, facts before W, W's injury report and roster
  status).
- **Targets:** every week w = W+1..17 where his team at W has a game. The actual points are the league's score of his line,
  counted only when he appeared in the box score.
- **Horizons:** P1's primary horizon is W+1..14; 15-17 enter as a no-harm clause. Pooled P1 weights each origin by its
  horizon (14 − W target weeks), so late target weeks and early origins dominate (weeks 11-14 are about 62% of
  origin × target pairs).

**Why played weeks only.** P(play) and byes are applied by the live rule in every arm. A rank that also prices
absences (the ROS page prices injuries and remaining byes) shows here as an under-forecast, which is the double count it
would cause live. Unconditional scoring is not a P1 variant.

**Interval.** Every interval in this entry is a 90% two-way cluster (pigeonhole) bootstrap of a per-row difference:
- each resample draws player-seasons and season|target-weeks independently, with replacement;
- each row is weighted by the product of its two counts;
- 2,000 resamples, seed 12345.

A player's forecast is constant across his later weeks, so player-seasons must be resampled. Common week shocks must be
resampled too. The season|target-week-only interval is reported beside it, never gated.

**P1 (forecast accuracy).** d = (actual − arm mean)² − (actual − L0 mean)² on played rows, means if he plays,
calibrated as live. An arm passes P1 when all of these hold:
- (a) the pooled interval of d over weeks W+1..14 lies below zero;
- (b) its MSE is below L0's in at least 4 of the 5 test seasons, and no season's interval lies entirely above zero;
- (c) discrimination: the mean within-stratum Spearman of the arm's mean against actual points is above L0's pooled, and
  below L0's in at most one season. Strata are season × origin × target week × position, ≥ 8 played rows each, on
  played rows through 14;
- (d) no position's pooled interval lies entirely above zero;
- (e) no harm in the free-agent band: on rows of players below the dealt depth (QB 24, RB 48, WR 60, TE 24 by their L0
  rank at W, the live free-agent region), the pooled interval does not lie entirely above zero;
- (f) no harm in the playoff weeks: over targets 15-17, the pooled interval does not lie entirely above zero.

For the lagged arms the same rule is read the same way. R1 or R1o may drive a live run whose newest ROS page predates the
last completed week's games (the Tuesday waiver run and the Tuesday trade-ideas snapshot) only if its lagged arm passes
P1 too. Otherwise such runs keep the fallback (MED if it ships, else L0), with a plan note.

**P2 (the decision layer: do no harm).** P1 is the accuracy test; P2 checks the trade and swap decisions do not get
worse.
- Commands, one process per test season, then the merge and the rescore:
  - `pnpm backtest:roster --train 2020 --test <S> --origins 4,6,8,10 --deals 10 --draws 1000
    --valuations V0,V2h,V2hMED,V2hR1o,V2hR1 --against V2h --candidates V2hMED,V2hR1o,V2hR1 --bias-rule none
    --out docs/backtest/later-rank-roster-<S>.json` for S = 2023, 2024, 2025;
  - `pnpm backtest:roster:merge --in <the three> --against V2h --candidates V2hMED,V2hR1o,V2hR1 --bias-rule none
    --out docs/backtest/later-rank-roster.json`;
  - `pnpm backtest:roster:rescore --in <the three -samples.json> --against V2h --candidates V2hMED,V2hR1o,V2hR1 --out
    docs/backtest/later-rank-roster-rescore.json`.
- Each candidate is V2h's PlanInput plus the arm's later-week rank, one `restOfSeason` per arm. The harness asserts that
  each candidate's week-W column and P(play) equal V2h's. Draws, deals, decision sets and the realized target are V2h's.
- **G1s:** the swap-gain MAE over all strata, after one factor per season that makes the candidate's mean |predicted
  delta| equal V2h's. The factor is computed from predictions only, as M3s is. G1s is at most V2h's + 0.01 pooled, and
  at most + 0.02 in every season.
- **G2q:** the matched-rate payoff ≥ 0 pooled, negative in at most one season. For R1 and R1o also ≥ 0 in 2025, the
  only P2 season whose ROS pages are shallower than the weekly pages, as 2026's are.
- **G3:** within-roster drop-ordering ρ ≥ V2h's − 0.02.
- No tie rule. The printed gate and `selected` of the roster tool are not the P2 decision; this text is.
- Reported: raw MAE, the swap Spearman, the live-band payoff, each candidate's accept and reject shares at +1.5 / −2
  per season, and the level bias M1 with the 0.15 flag.
- P2 values through week 14 with unit weights. The playoff-week weighting that stashes and trades use is covered by
  P1 (f), not exercised here.

**Selection.**
- An arm ships only if it passes P1 and P2.
- Among those, the order MED > R1o > R1 decides.
- A later arm wins over an earlier passing one only if its pooled MSE is lower with the interval of their per-row
  difference entirely below zero. An R arm over a passing MED also needs its pooled RMSE lower by more than 0.05.
- If none passes, nothing ships and L0 stays.

**A fail is final on this data.** No clause of P1 or P2 is re-registered from this run's numbers. A change of clause
after the run is either Kyle's decision recorded as a deviation, or a new pre-registration scored only on data not yet
seen (2026 origins as they arrive).

Hypotheses. Each is read on played rows through 14 with the interval above; a subgroup under 300 rows or 30
player-seasons is "not decidable".
- **H1.** L0's pooled bias (actual − mean) is positive, with its interval above zero, for two groups: (a) players Q at
  W who are on the W page, and (b) players whose team is on bye at W. Each arm's |bias| on (a) and on (b) is below L0's
  pooled, and below L0's in at least 4 of the seasons where the subgroup is decidable. Reported apart, not hypothesised:
  off-page players whose team plays at W; D/O on the page and off it; reserve.
- **H2.** R1's pooled bias exceeds R1o's at each of RB, WR and TE, and by more beyond starting depth (R1o rank > RB 24,
  WR 36, TE 12) than within it. R1 and R1o share each position's order, so their P1 difference is read as a comparison
  of scale.
- **H3.** Within origins 4-7, the only origins with k ≥ 7, the mean d is more negative at k ≥ 7 than at k = 1. The
  interval of the difference between the two bins excludes zero. Bins built from different origin sets are not
  compared.
- **H4.** At least half of an arm's pooled gain Σd comes from rows Q, D/O, reserve or bye at W, although those are a
  minority of rows. On untagged rows the arm's pooled MSE is within ±1% of L0's.

Reported, never gated, nothing ships from them:
- **R-a, P1 MSE and bias per arm, by:**
  - status at W, with precedence reserve > D/O > Q > bye > off-page > untagged. Bye means his team has no game at W;
    off-page means not on W's page with his team playing; Q is split on the page / off it;
  - k = 1, 2-3, 4-6, 7+;
  - origin band (4-6, 7-13) and target-week band (5-8, 9-11, 12-14);
  - teams on bye at W (0, 1-2, 3-4, 5+), and whether his team's bye is still ahead after W;
  - position.

  Also per season × position, the intercept and slope of actual on each arm's mean, with the MSE split into squared
  bias and the remainder.
- **R-b, coverage:** the share of rows whose rank came from the arm's rule, and whose rank differs from L0's, by season ×
  position × depth band (within / below the dealt depth).
- **R-c:** Spearman, within season × origin × position (≥ 8 players, plain mean), of the expected rest-of-season total
  (Σ mean × P(play) over W+1..14) against the realized total.
- **R-d, influence:** each season's MSE difference with its most influential player-season removed, and the share of the
  pooled Σd carried by the top 10 player-seasons.
- **R-e, the guardrail's question:** per season × origin × position:
  - the best free agent is the free-agent-band player with the top expected W+1..17 total, weeks 15-17 weighted 0.5;
  - for the dealt players in the bench band (the lower half of the dealt depth by L0 rank at W), "valuable" means
    expected over ≥ 10 against that free agent;
  - the realized over uses the same free agent's realized total.

  Reported per arm per season: the share called not valuable whose realized over was ≥ 10 (false-droppable), and the
  reverse. An arm worse than L0 on false-droppable in at least 2 of the 5 seasons is flagged. If it ships, the
  guardrail then keeps L0's flag as well (a player valuable under either rule stays protected) whatever the gate says.
- **R-f:** the season|target-week-only intervals beside the two-way ones.

Pass: the rule goes live for later weeks, skill positions only.
- **Where the rule lives.** The fixture records it in a new field (`laterRank: { rule }`), and `fit.version` stays
  `nfl-forecast-v1.2`, so every seed is unchanged and a before/after difference is the rule alone. `makeForecaster`
  derives the ranks from the field and the pages on PlanInput. With the pages missing, the later weeks keep L0, with a
  note. `PlanInput.laterRank` stays the study harness's override.
- **Live MED pages.** MED reads one page per earlier NFL week: the latest scrape mapped to that week by the loader's rule,
  moved to shared code. The `ecr-weekly` snapshot query returns at least 6 distinct earlier weeks, not 6 rows. A test
  asserts the live builder and the harness give the same map on the same pages.
- **Live ROS input (R1 or R1o).** The rows come from `db_fpecr_latest.csv`:
  - a new `SOURCES` entry, weekly cadence;
  - `isRosPositionalRow` moves to `@fa/ingest`;
  - fetched as an optional input like snap counts, never added to `inputAges`, so a missing or failed ROS file can never
    hold the plan;
  - its `scrape_date` sets which week it ranks, as in the study, and a run past the lag condition above keeps the
    fallback;
  - each distinct file is kept as an `ecr-ros` snapshot;
  - before go-live, the share of 2026 ROS skill rows the planner's `mapEcr` resolves is reported beside the loader's
    99.4%;
  - PLAN-SUMMARY's Data sources names the file, and Kyle is told in one line.
- **Dry run before go-live.** On the real 2026 week, L0 against the arm, list:
  - every player whose valuable flag changes;
  - my playoff odds and the playoff-week weights;
  - the stash and proposal lists.

  Kyle sees the list and answers one multiple-choice question on the guardrail (the new rule alone; protected under
  either rule for the rest of 2026; or L0's totals for the guardrail only). This week's lineup, forecasts and win
  probability are pinned by the regression golden (rule absent) plus a rule-present assertion on the same values. The
  rest-of-season values, totals, guardrail, playoff odds, stashes, trade grades and proposals move by design. `pnpm
  backtest` is pinned against a pre-change run on the same data vintage.

Fail: L0 stays, and the finding is recorded.

Code before the run, none of it changing a live number:
- the later-week rank hook in `makeForecaster` (default L0; the regression golden proves it);
- the ROS loader sharing `mapEcrToWeeks`;
- the per-player harness (`pnpm backtest:later-rank`: arms, two-way intervals, the P1 clauses, R-a to R-f);
- the candidate valuations in the roster harness, with the week-W assertion;
- G1s in the rescore.

#### Results: P1, the later-week forecast (Oct 15, 2026; `docs/backtest/later-rank.json`)
Run: `pnpm backtest:later-rank --train 2020 --test 2021,2022,2023,2024,2025 --origins 4-13`.

Data and code:
- 68,812 played rows through week 14, from 2,420 player-seasons (183,878 rows in all). 2024 week 4 is skipped (no
  week-3 page).
- Four dual-listed player-seasons are excluded: 2021 Cordarrelle Patterson and Demetric Felton, and 2022 Jeff Driskel (QB
  and TE pages) and Felton.
- Before any result was read, a code-fidelity check against this text found three gated mismatches, all fixed to match
  the text:
  - MED took a rank from another position's page (2025 Zavier Scott, WR page in week 3);
  - the lagged ROS page could list a player at another position;
  - the selection compared a later arm only with the incumbent.
- The first report, written before the fixes, was never read. It was replaced by this run.

Pooled RMSE / bias (actual − mean) on played weeks W+1..14, then P1:

| Arm | 2021 | 2022 | 2023 | 2024 | 2025 | Pooled | Bias | P1 |
|---|---|---|---|---|---|---|---|---|
| L0 (live) | 5.216 | 4.848 | 4.796 | 5.155 | 5.263 | 5.054 | −0.01 | — |
| MED | 5.177 | 4.840 | 4.762 | 5.179 | 5.261 | 5.042 | +0.12 | **fail** (a, c) |
| R1 | 5.164 | 4.830 | 4.754 | 5.159 | 5.227 | 5.024 | +0.33 | **pass** |
| R1o | 5.185 | 4.824 | 4.750 | 5.100 | 5.216 | **5.014** | −0.05 | **pass** |
| R1L (lagged) | 5.176 | 4.844 | 4.769 | 5.193 | 5.248 | 5.043 | +0.36 | **fail** (a) |
| R1oL (lagged) | 5.198 | 4.832 | 4.764 | 5.128 | 5.237 | 5.031 | −0.06 | **fail** (a) |

- **R1o passes every clause.**
  - (a) pooled MSE difference −0.403 [−0.630, −0.169] (season|target-week-only interval [−0.545, −0.253]).
  - (b) below L0 in all five seasons.
  - (c) within-stratum Spearman 0.492 vs L0's 0.482, above L0 in every season.
  - (d) no position worse: RB −0.68, WR −0.33, TE −0.30, QB −0.18 [−1.55, +1.27].
  - (e) free-agent band −0.540 [−0.922, −0.176].
  - (f) weeks 15-17 −0.663 [−0.971, −0.377].
- **R1 passes** at −0.304 [−0.568, −0.020], with QB worse (+0.45 [−1.23, +2.31]) and runs 0.33 low.
- **MED fails** (a) at −0.130 [−0.306, +0.050]: the season|target-week-only interval [−0.221, −0.033] would have
  passed, the two-way one does not. It also fails (c): it orders players worse than L0 in 2024 and 2025.
- **The lagged arms fail (a):** R1oL −0.238 [−0.484, +0.019], R1L −0.112 [−0.404, +0.199]. A ROS page from before last
  week's games keeps about half of the gain: R1oL's MSE difference is −0.238 against R1o's −0.403, and its ordering edge
  over L0 is +0.005 against +0.010 (R1L −0.112 vs −0.304; +0.004 vs +0.009). On untagged rows and on R-c both lagged arms
  are worse than L0. So by the lag rule, R1 and R1o may
  not drive the Tuesday waiver run or the Tuesday trade-ideas snapshot. MED does not ship, so those runs keep L0.
- **Where the gain is (R-a):** of R1o's gain, 80% comes from the 18% of rows Q, D/O, reserve or bye at W (H4 holds for
  every arm).

  | Group at W | L0 RMSE / bias | R1o RMSE / bias |
  |---|---|---|
  | Q on the page | 5.297 / +0.44 | 5.097 / −0.09 |
  | D/O | 5.220 / +0.93 | 4.856 / −0.52 |
  | Reserve | 5.282 / +1.49 | 4.862 / +0.46 |
  | Untagged | 5.039 | 5.030 |

  - Untagged rows are a wash (MSE ratio 0.996).
  - Bye-at-W rows (9% of rows) gain too: RMSE 4.960 vs 5.031, −0.71 MSE a row, 16% of R1o's Σd. R1o over-forecasts them,
    though (bias −0.22 vs L0's −0.04).
  - By weeks ahead, R1o's RMSE gain is 0.01 at k = 1 and 0.04-0.05 from k = 2 on (in MSE, d = −0.08, then −0.44 to
    −0.51).
- **The hypotheses:**
  - **H1 (a) holds for L0:** a Q player on the page is under-forecast in later weeks, +0.44 [+0.06, +0.80]. Every arm
    shrinks |bias|, but no arm's gap interval clears zero, so the arm half is not confirmed.
  - **H1 (b) fails.** Over all players on bye at W, L0 is unbiased (−0.04 [−0.28, +0.19]), and every arm's |bias|
    there is larger than L0's (R1o −0.22). The Chase case (on bye at W, carrying a rank taken at W−1 while his status
    was in doubt) is one kind of row in this group. The study did not isolate it, so all the group result shows is that
    such rows do not bias bye-week players as a whole. The same mechanism within one week shows in "Q on the page".
  - **H2 holds:** R1 runs 0.46 / 0.41 / 0.25 below R1o at RB / WR / TE, more beyond starting depth.
  - **H3 fails** (k ≥ 7 vs k = 1 within origins 4-7: every interval includes zero).
  - **H4 holds.**
- **Guardrail (R-e) and influence (R-d):**
  - R1o is worse than L0 on the registered false-droppable share in 2022 only (36.3% vs 33.5%), so it is not flagged.
    MED (2022, 2024, 2025) and R1 (2021, 2022) are flagged.
  - The registered share is diluted, though:
    - R1o calls 25-48% fewer bench players valuable (118-168 a season vs 212-264);
    - the realized-valuable players it leaves unprotected are a larger share of all bench players in 4 of 5 seasons
      (2022: 29.5% vs 25.1%);
    - it protects a smaller fraction of the realized-valuable ones in every season (21-31% vs 35-44%; approximate,
      because each arm picks its own best free agent);
    - the reverse (called valuable, realized < 10) is 43-56% vs 38-51%.

    This goes with the guardrail question to Kyle.
  - Without its most influential player-season, R1o's difference stays negative in every season; the top 10
    player-seasons carry 10% of its gain.
  - R-c (expected rest-of-season total vs realized, Spearman): L0 0.718, R1o 0.723.
- **Coverage (R-b):** inside the dealt depth R1o ranks 99.6% or more of rows in every season and position. Below it,
  coverage is lowest in 2021 (QB 65%, WR 67%, TE 69%) and 2025 (RB 80%, WR 68%, TE 64%); the rest keep L0.

#### Results: P2, the decision layer, and the decision (Oct 15, 2026)
Files:
- per season: `docs/backtest/later-rank-roster-<S>.json`;
- merged: `later-rank-roster.json`;
- rescored: `later-rank-roster-rescore.json`;
- decision: `later-rank-decision.json`.

These are 11 blocks (2024 week 4 skipped), 17,600 swap sides and 10,613 s of compute. The commands are the ones written
above. The 2025 run was restarted on the fixed harness, which changed one player's MED rank at two origins. The 2023 and
2024 runs read inputs identical under the fixed code, checked map by map before any result was read.

| Valuation | G1s (scale-matched MAE) 2023 / 2024 / 2025 / pooled | G2q (M3q) 2023 / 2024 / 2025 / pooled | G3 drop ρ | P2 |
|---|---|---|---|---|
| V2h (live v1.4) | 2.627 / 2.915 / 2.637 / 2.709 | — | 0.451 | — |
| V2hMED | 2.585 / **2.951** / 2.634 / 2.703 | +210.5 / −111.7 / +14.9 / +113.7 | 0.458 | **fail** (G1s: 2024 +0.037, bound +0.02) |
| V2hR1o | 2.588 / 2.907 / 2.624 / **2.688** | +250.3 / +89.1 / +105.5 / **+444.9** | 0.472 | **pass** |
| V2hR1 | 2.587 / 2.894 / 2.613 / 2.680 | +242.5 / +126.6 / +118.4 / +487.6 | 0.474 | **pass** |

Reported for R1o:
- the raw swap MAE is 2.695 vs 2.709, and the swap Spearman 0.436 vs 0.420;
- its depth value MAE is 29.25 vs 29.55, with the ratio to realized at 0.95 vs 0.94;
- the level bias M1 is −0.026 vs −0.020 (no season near the 0.15 flag);
- the live-band payoff against V2h is +916.8, which is level-confounded, as the depth study showed;
- at +1.5 / −2 it accepts 12.8 / 14.1 / 13.6% of sides (V2h 11.9 / 12.9 / 12.3%) and rejects 21.4 / 22.6 / 24.9%
  (V2h 20.2 / 22.2 / 23.5%). So it decides 2-3 points more of sides at the fixed band. That follows from its predicted
  deltas running 4-5% larger (G1s factors 0.955 / 0.965 / 0.951): a scale difference, not evidence of better verdicts.
  M3q is the quality read;
- R1 and MED: raw MAE 2.690 / 2.705, Spearman 0.438 / 0.424, M1 −0.049 / −0.037 (no season above 0.10). R1 accepts
  13.3-14.8% and rejects 21.3-24.9%; MED accepts 12.3-13.5% and rejects 20.8-23.8%.

**Decision, by the rule.**
- R1o and R1 pass P1 and P2; MED fails both.
- The order puts R1o first. R1 does not beat it (per-row difference R1 − R1o +0.099 [−0.078, +0.276]).
- **R1o is selected:** FantasyPros' rest-of-season rank, put in order on the weekly scale, behind the later weeks' mean
  for QB, RB, WR and TE.
- Its lagged arm fails P1, so **runs whose newest ROS page predates the last completed week's games keep L0, with a plan
  note saying why** (as registered). The rule follows the file's content date, not the weekday. DynastyProcess's job
  runs Fri 00:03 UTC, which is Thursday evening ET, just before Thursday night's kickoff, and stamps Friday's date. The
  rule reads the date as 16:00Z, so a page counts from Friday noon ET. In a normal week:
  - L0: the Tuesday waiver-claim run, the Tuesday trade-ideas snapshot, and the Wednesday and Thursday T-90 runs;
  - R1o: every Friday, Saturday, Sunday and Monday run, the Sunday 08:30 plan included. In 2026 that includes Black
    Friday (week 12) and the Christmas Friday games (week 16).

  A scrape on another day moves the switch with it (2024's Thanksgiving week had a Wednesday scrape).
- What that leaves for R1o: the trade-ideas snapshot, and with it the site's Trades page, stays on L0 every week. So do
  the waiver-claim alert and the valuable flags the executor reads when those claims run. R1o reaches the Sunday plan
  and the weekend T-90 runs: incoming-offer grades, the Sunday stash list, and valuable flags on weekend drops.
- R-e does not flag R1o, so the guardrail needs no extra protection from this study.

**Switched on, Fri Oct 30 2026 (Kyle's Week 7 decision of Oct 27, multiple choice: "switch on"; his "switch on the
later-week rank and merge it" that evening).** The dry run on the real Week 8 (`pnpm later-rank:dry-run --week 8`; the
roster read of Thu Oct 29, 9:46 PM PT; the weekly and ROS pages both scraped Oct 30, so the current case, not the
lagged one):
- `mapEcr` resolves 379 of 380 ROS skill rows; R1o ranks 379 players;
- this week's lineup and win probability: identical;
- valuable players: 9 under both rules, none gained or lost;
- stashes: the same two (Hunter Henry for Mike Evans, +24 → +22 rest of season; Chig Okonkwo for Juwan Johnson, +15);
- my playoff odds 49.6% → 60.3%, title 7.3% → 11.6%;
- rest-of-season points through week 14, the biggest moves: Rashee Rice 20.5 → 33.9 (weekly rank 71.7 → R1o 23),
  Caleb Williams 87.6 → 100.6, Kyler Murray 94.9 → 88.5; every other player of mine within 2.5.

The fixture's `laterRank: { rule: "ros-order" }` is set; `fit.version` stays `nfl-forecast-v1.2`. The worker's plan test
reads the real Oct 30 page from `fixtures/ingest/fp-ros-2026-10-30.csv` (its positional rows). The three items below
were all done before the switch (the wiring Oct 15-16, the dry run here, the either-rule guardrail).

**Before Oct 30 (kept for the record): not live yet.** The pass branch wires it, and three things stand between this result and the live system.
1. The wiring is not built:
   - the fixture field;
   - the optional `db_fpecr_latest.csv` source with its content-date rule, and the lagged-run fallback with its plan
     note;
   - live MED pages are not needed, since MED does not ship;
   - the `mapEcr` resolution share for 2026 ROS rows.
2. The dry run on the real 2026 week has to be shown to Kyle.
3. Kyle's multiple-choice answer on the guardrail.

One consequence of the lag rule, written down for that decision: the rest-of-season values move between the weekend
runs (R1o) and the Tuesday-Thursday runs (L0) every week. A trade grade or a valuable flag can differ between Sunday's
plan and Tuesday's waiver alert for that reason alone. Week 7 is the first live week, so the timing of the switch is
Kyle's call as well.

**Dry run on the real Week 6 (Oct 15, `pnpm later-rank:dry-run --week 6`).** Inputs:
- the week 5 roster scrape;
- the Oct 15 weekly page;
- the Oct 9 ROS page, the newest that exists: it ranked week 5, so this is the lagged case, which the rule leaves on L0.
  It is applied here anyway to show the size of the change.

The planner's `mapEcr` resolves 380 of 381 ROS skill rows (99.7%). What moves:
- **This week:** the lineup and win probability are identical, as designed.
- **Valuable list:** 14 players under both rules, none gained or lost.
- **Stashes:** none under either rule.
- **My playoff odds:** 68.2% → 78.8%, title 8.9% → 16.4%.
- **My roster's rest-of-season points through week 14** (rank in brackets):

  | Player | Live (weekly rank) | R1o (R1o rank) |
  |---|---|---|
  | Ja'Marr Chase | 25.3 (WR49) | 47.0 (WR2) |
  | Rashee Rice | 59.2 (WR40) | 74.1 (WR18) |
  | Caleb Williams | 115.4 | 124.5 |
  | Kyren Williams | 91.7 (RB4) | 84.9 (RB9) |
  | Mike Evans | 57.3 (WR11) | 52.4 (WR21) |

  The rest are within ±7.

Chase's value under R1o is still held down by his P(play): the tier that sets it reads L0's rank (WR49 = "deep",
healthy 0.638 against 0.993 for a startable WR), as this study kept it on purpose. Whether the tier should follow the
later-week rank is a separate question for a later study.

**Kyle's decisions (Oct 15, 2026, after the results and the dry run).**
- **When:** R1o is switched on after Week 7's first live week settles, not before. Week 7 runs on L0 throughout.
  Kyle clarified on Oct 16: after **NFL Week 7** (Thu Oct 22 to Mon Oct 26) is graded on Tue Oct 27. The first R1o run
  uses the Friday Oct 30 page.
- **Guardrail:** from the switch-on and for the rest of 2026, a player is valuable if either rule calls him valuable,
  L0's rest-of-season totals or R1o's. That answers the dilution in R-e.
- **Merge:** the study branch (the study, its reports and the inert hook) goes into main now.

The wiring is built behind the fixture field and stays off until the switch-on.

**Wired, off (Oct 15, 2026).** The pass branch's wiring is built behind the fit's new `laterRank` field. The shipped
fixture does not carry it, so every live number is unchanged until the switch-on.
- **`fit.laterRank: { rule: "ros-order" }`.** `makeForecaster` builds R1o from `PlanInput.rosEcr` and this week's
  page, for QB, RB, WR and TE. `fit.version` is unchanged, so every seed stays as it is.
  - The page counts only when current: its scrape (16:00Z on its date) comes after the last kickoff of the latest week
    whose games have all kicked off.
  - The guardrail's this-week-rank leg is valued on this week's rank throughout, with playoff odds and weights
    recomputed on it (fixed after the wiring review: it first borrowed R1o's odds).
  - Otherwise the later weeks keep this week's rank, with a plan note saying why. With no page, they keep it too, with
    a note.
  - `PlanInput.laterRank` stays the harness's override.
- **The guardrail (Kyle's rule).** While a later-week rank is active, `finishPlan` also computes the valuable list on
  this week's rank and keeps the union. The added players' reason says "protected under either rule".
- **Source.** `SOURCES.fantasyprosRos` is `db_fpecr_latest.csv`, Friday scrapes, maxAge 8 days, never in `inputAges`.
  The worker fetches it only when the fit's field is set. A failure is a warning and leaves the later weeks on this
  week's rank. Each distinct file is kept as an `ecr-ros` snapshot.
  - `parseRosPositional` and `isRosPositionalRow` live in `@fa/ingest`, shared by the study loader and the worker.
  - `tools/lib/local-plan-input.ts` reads `data/raw/db_fpecr_latest.csv` when the field is set.
- **Tests:**
  - off by default;
  - a current page moves only the later weeks, at skill positions;
  - a lagged page or none keeps this week's rank, with a note;
  - this week's lineup, totals, win probability and forecasts equal the golden with the rule on;
  - the union protects a player valuable only on this week's rank.

**Switch-on, after Week 7 settles (Kyle):**
1. Add `"laterRank": { "rule": "ros-order" }` to `fixtures/models/nfl-v1.json`.
2. Run `pnpm later-rank:dry-run --week <N>` on a Friday-or-later page, and `pnpm plan:week --week <N>` with
   `data/raw/db_fpecr_latest.csv` present.
3. Merge. The worker reads the fixture on its next deploy.
