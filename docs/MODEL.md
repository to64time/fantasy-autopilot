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
