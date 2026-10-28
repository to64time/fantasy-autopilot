# Dynasty value for the Hawks — deep dive (aging curve, draft slots)

The daily projection's evidence is in `docs/NBA-MODEL.md`; this is the dynasty layer: what a player (or a draft pick)
is worth over the next five seasons, so a Hawks trade grade is not only about this season. Same rule (CLAUDE.md →
Models): sources, hypotheses, baselines and the promotion rule are written down before the run, and a layer ships only
if it beats what is live.

## Kyle's decisions (Oct 27, 2026, multiple choice)
- **Window: 5 seasons, each later one worth 0.9 of the one before** (the current season 1, then 0.9, 0.81, 0.729,
  0.6561). The Hawks trade verdict moves to this weighted value; this season's number stays beside it.
- **Contracts are facts beside the grade** (salary per year, years left, options / QO, the trade's change to the
  league-fee bill at today's tiers); the verdict stays on fantasy value. Seasons after a contract ends count as if he
  were re-signed (Bird rights, CBA Pg. 9); the contract column says when it ends.
- **Ages from sportsdataverse's NBA-Stats season files**, used only to fit the curve (CC BY redistribution; NBA.com's
  own terms bar fantasy use of its statistics: grey, Kyle's choice). Live ages come from ESPN's roster files (date of
  birth, CC BY).
- **Picks valued from draft history** (ESPN's draft files 2003-2026); a future pick uses the average slot of its round.

## What is live before this study
`gradeNbaTrade` (`packages/planner/src/nba/trade.ts`) grades this season only: lineup-weighted rest-of-season value
(top 6 in full, the rest × 0.3), accept at +40, reject at −40. Any season after this one is implicitly worth what
this one is (no aging, no growth): that is the baseline **B0** below.

## Sources (all downloaded to `data/raw/nba/history/`, gitignored)
- `player_box_<2003-2026>.parquet`: sportsdataverse `espn_nba_player_boxscores` (CC BY 4.0). Regular season
  (`season_type` 2), rows of the 30 NBA teams only (`ESPN_TEAM_IDS`; All-Star and exhibition teams dropped).
- `nba_stats_season_<2003-2026>.csv`: sportsdataverse `nba_stats_player_season_stats`, rows `season_type =
  regular-season`, `measure_type = base`: `player_name`, `age`. **`age` is the age on June 30 of the season's end
  year**: against ESPN's dates of birth it agrees for 100% of matched players in 2012, 2016 and 2020 and 99.6-99.8% in
  2025-2026 (Oct 1, Jan 1, Feb 1 and Mar 1 agree for 26-67%). Live ages use the same date.
- `draft_<2003-2026>.csv`: sportsdataverse `espn_nba_draft` (CC BY 4.0): season, round, overall pick, name. The
  draft's athlete ids are not the box scores' ids; picks are matched by name.
- `rosters_<2025-2027>.csv`: sportsdataverse `espn_nba_rosters` (CC BY 4.0): ESPN id, `date_of_birth`.

Data checks made before writing this (structure only, no outcomes): the NBA-Stats names match ESPN's box-score names
uniquely for 99.0-100% of player-seasons per season (normalized names, `normalizeNbaName`); 44-57 of each draft's 60
picks match a player with box-score rows (the rest never played in the NBA, or their names differ).

## Units
- `P_s`: a player's Fantrax points (the Hawks' ruleset, `@fa/scoring`) in the regular season `s`, scaled to an
  82-game season: `points × 82 / L_s`, where `L_s` is the median game count of the 30 teams (66 in 2012, ~72 in 2020
  and 2021). 0 when he played no game in `s` (injured all year, out of the league, retired).
- Season keys are end years (2026 = 2025-26), as in every sportsdataverse file.

## A. Veterans: the aging curve
**Samples.** Origin season `t` (the last completed season), a player who played in `t` or `t − 1` and whose age in `t`
is known (`a = age_t`). Outcome `P_{t+k}`, `k = 1..5`, for every `t + k ≤ 2026`. Features: `P_t, P_{t−1}, P_{t−2}`
(0 where he did not play or the season is before 2003). Origins from 2005 (so `t − 2` exists).

**Split.** Train: every pair with `t + k ≤ 2017` (origins 2005-2016). Test: origins 2018-2025, `t + k ≤ 2026`. No
training pair's outcome season reaches a test origin's outcomes.

**Candidates** (one model per horizon `k`, predictions floored at 0):
- **B0 persistence**: `P̂ = P_t`. What is live today, implicitly.
- **B1 regression, no age**: `P̂ = α + β P_t + γ P_{t−1} + δ P_{t−2}`, OLS on train.
- **A1 regression with age**: each of B1's four terms times `(1, x, x²)`, `x = clip(a, 19, 39) − 27`: 12 parameters per
  `k`, OLS on train.
- **A2**: A1 plus the per-game rate `R_t = 82 × points_t / games_t` (0 when he did not play in `t`), times
  `(1, x, x²)`: 15 parameters per `k`.

**Choosing between A1 and A2 on train only:** leave-one-origin-season-out cross-validation on the training pairs
(RMSE summed over `k` with weights `0.9^{k−1}`); the lower one is **A\***. The test seasons are scored once for all
four and reported, but only A\* can ship.

**Metrics (test).**
1. RMSE of `P_{t+k}` per `k` on the **rosterable slice**: each origin season's top 450 by `P_t` (30 teams × 15).
   Also reported for every sample. Summary: `Σ_k 0.9^{k−1} RMSE_k`.
2. **Dynasty-value rank**: `DV = Σ_{k=1..5} 0.9^{k−1} P_{t+k}`, origins 2018-2021 (all five outcomes observed);
   Spearman ρ between predicted and realized DV within each origin's rosterable slice, averaged over origins.
3. **Young vs old at a similar level** (the trade question): pairs in the rosterable slice of one origin with `P_t`
   within 10% of each other and ages 4+ years apart; share of pairs whose realized DV order the model gets right
   (B0 has no order there: its ties count as half).

**Hypotheses (before the run).** H1: B1 beats B0 on metric 1 at every `k` (regression to the mean). H2: A\* beats B1 on
metric 1's summary and on metric 2 (age carries information beyond the level). H3: A\* gets more than 60% of metric
3's pairs right; younger players at the same level hold value longer.

**Promotion rule.** A\* ships if it beats both B0 and B1 on metric 1's summary and on metric 2, and is at least B1 on
metric 3. If A\* fails and B1 beats B0 on metric 1's summary and metric 2, B1 ships (no age). If neither beats B0, the
window carries this season's value forward unchanged (B0), and the age column is shown as information only.

## B. Rookies and picks: the draft-slot curve
**Samples.** Drafts 2003-2025, overall picks 1-60. The pick's player: the unique ESPN player with the same normalized
name whose first NBA regular-season game is in seasons `d + 1 … d + 3` (draft year `d`); none → he never played (0 in
every year; the counts of matched and unmatched picks are reported, since a name that differs also lands here).
Outcome: `P` in career year `y = 1..5` (season `d + y`), for `d + y ≤ 2026`.

**Split.** Train: drafts 2003-2014 with `d + y ≤ 2017`. Test: drafts 2015-2025, `d + y ≤ 2026`.

**Candidates** (per career year `y`):
- **R0 round mean**: the mean `P_y` of the pick's round (1 or 2).
- **S1 slot curve**: `P̂_y(n) = c_y + b_y · exp(−λ_y (n − 1))` for overall pick `n`, least squares on train
  (λ on a grid 0.01 … 0.30, `b`, `c` by OLS at each λ).

**Metric (test).** RMSE of `P_y` over test picks, per `y`, summary `Σ_y 0.9^{y−1} RMSE_y`. **Rule:** S1 ships if its
summary beats R0's; else R0 ships.

**How it is used (assumptions, not testable here: the league's own draft history is not in any file).**
- A league rookie-draft pick `n` (round 1 = picks 1-30, round 2 = 31-60, CBA Pg. 10-11) is worth an NBA slot-`n`
  draftee. A future pick whose slot is unknown is worth the mean of its round's 30 slots (Kyle's choice).
- A pick in draft `Y` yields career year 1 in season `Y + 1`; it counts in the window's seasons only.
- A player without a completed NBA season (this season's rookies) is valued in later seasons from his own NBA draft
  slot (career years 2-5); an undrafted one from slot 60.

## The grade with the window (a decision layer, heuristic; not fitted)
For each season `s` of the window: a player's value is this season's rest of season (today's projection, live) for
the current season, and the shipped curve's `P̂` for the later ones. A team's value in `s` is lineup-weighted as today
(top 6 in full, the rest × 0.3). The dynasty value is `Σ_s 0.9^{s−c} · team_s`. The verdict compares my change per
team game across the window — `Δ / Σ_s 0.9^{s−c} G_s` with `G_s` the games left this season and 82 later — against
**±0.5 points a game**, the same strength as today's ±40 over ~75 games left. Each season's change is listed.
