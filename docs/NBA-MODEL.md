# NBA daily projection — deep dive (the Hawks, Fantrax H2H points)

The NFL model's evidence is in `docs/MODEL.md`; this is the NBA counterpart. Same rule (CLAUDE.md → Models): a layer
ships only after its sources, hypotheses, baselines and backtest are written down, and only if it beats what is live.

## G1 — the GTD factor from ESPN's comment (Dec 6, 2026; shipped on Kyle's OK, with a forward check pre-registered)
Kyle, Dec 6 2026: "start doing all hte changes", on the December model review's recommendation C1
(`docs/reviews/model-review-2026-12.md` → NBA → GTD study). Said up front, because it bends the usual order: this
study was **not** pre-registered. It is the first test the GTD factor could have (ESPN injury snapshots exist only
from Sep 2026, "Untestable" below), and it reads the 2027 season, the holdout. It scores who played, not the
projection, so the holdout's projection score at season's end is untouched; the ledger records the look anyway.

- **Data:** sportsdataverse's daily ESPN injury snapshots of the 2026-27 season through Dec 5 2026 (the file dated D is
  read about 07:00 UTC on D, before any game that day), joined to that day's ESPN box scores: played = a box row with
  minutes > 0. GTD player-days: 516. Script: `docs/reviews/model-review-2026-12/nba_gtd.py`.
- **Flat result:** GTD players played 53.3% (implied factor 0.505): the 0.5 is right on average.
- **By the cue word in ESPN's short comment** (checked doubtful → questionable → probable): probable 0.95 (n 87),
  questionable 0.56 (n 300), doubtful 0.03 (n 40), no clear cue 0.20 (n 65).
- **Walk-forward (the closest thing to a pre-registered test it could have):** cue rates learned on ISO weeks 43-45
  (Oct 19 – Nov 8, shrunk toward the flat rate with 10 pseudo-days), scored on weeks 46-49 (Nov 9 – Dec 5). Brier:
  flat 0.5 0.250, cue 0.200; difference −0.050, 90% CI [−0.061, −0.038] (paired bootstrap over days). The test weeks'
  rates were 0.96 / 0.61 / 0.00.
- **Shipped (code, not the fit; `GTD_CUE_FACTOR` in `packages/planner/src/nba/expected.ts`):** GTD + probable 0.95,
  questionable 0.56, doubtful 0.03. A GTD comment with no cue word keeps 0.5: the 0.20 there rests on 65 days and the
  words behind it ("re-evaluated", "won't play") are mixed, so it is not taken. Every other status keeps its factor.
  One table for today's expectation (both paths), the rest of season's next game and the matchup odds.
- **Effect on the Hawks:** small. 7 GTD player-days on the Hawks' roster in 44 days.
- **Forward check, pre-registered (written before the data exists):** on GTD player-days Dec 6 2026 – Jan 4 2027,
  the cue table's Brier must be below flat 0.5's. If it is not, the table is turned off (0.5 for every GTD) and the
  result is reported to Kyle. Either way the rates are re-learned monthly from every day so far and changed here, with
  the date and n, only when a rate moves by more than its 90% interval's half-width.
- **Recorded:** `docs/backtest/ledger.json` → 2027, listed as a look with 0 comparisons (a holdout look, like the
  November audit's), so the holdout's count stays 0 for its season-end score.

## F1 — the audit's two model fixes, pre-registered (Nov 30, 2026, before the run)
Written and committed before `pnpm backtest:nba:f1` runs; nothing below changes after the run. Kyle, Nov 30 2026: "fix
BUG-119, 120 and 122" (deferred on Nov 19 for the H0 backtest). BUG-120 is not here: production now measures the start
features at the checkpoint, which is what the dynasty start study fitted and scored (`seasonStartAtCheckpoints`), so it
ships without a new study.

- **Where they came from (forking paths, said up front):** the November audit read the code, not the test season.
  BUG-119 was reproduced on 2027 live data (Butler 27.82 projected vs 28.95 with the season rolled); BUG-122 is
  arithmetic. Neither has been scored on 2024-2026.
- **F1a, BUG-119, the season roll (`seasonRoll` in the fit's params):** before projecting, a player's state is rolled to
  the season being projected, as his first row of that season would roll it (last season becomes the prior, the 0.25
  carry applies). In the harness this moves every sample whose state has not folded a row of the sample's season yet:
  in practice each player's first sample of each season. v1.4 in the harness shrinks those toward the season before
  last; production's v1.4 toward the league's rate (it loads two seasons), for every player with no box row yet this
  season (injured inactive players are not in ESPN's box). The harness can only score the first kind.
- **F1b, BUG-122, 23 appearance flags (`appearanceHistory` 23):** round 6's offset by games since a 5+ game absence
  (+0.008 at 11-15) needs 3 flags before the gap + 5 + up to 15 since = 23; with 20 it can fire only 11-12 games since.
  23 is the least that lets every bucket fire as documented. Tonight's rules read their own windows (A1 the last 3,
  round 3 B the last 3 and 20, the returned rule and the ramp a trailing run after a 5+ gap) and are unchanged; only
  `rosRotation` reads the flags before the gap, so the rest-of-season P(plays) is the only number that moves. Every
  fitted value stays v1.4's (no refit).
- **Data (H0's harness):** 2023 as burn-in (folded, never scored), train 2024-2025 (reported), test 2026 (gated); 2027 is
  the holdout, scored once after its regular season.
- **F1a metrics:** the decision band (played, V0's mean of the last 15 at 15+, every variant projecting): bias, RMSE and
  the paired squared-error difference against v1.4, two-way clustered by day and player, on all band rows and on the rows
  where the two differ; league-like lineup points (4 leagues × 30 rosters of 15).
- **F1b metrics:** round 5's samples (`rosReturnSamples` over days built with 23 flags: realized played share over the
  team's next 20 games, 10 or more on record), v1.4's rule on the last 20 flags (L20, today's number) against the same
  rule on 23 (F23): MSE on all samples, the paired gain (L20's squared error − F23's) over all samples clustered by
  player, the samples where the two differ, and realized vs predicted by bucket of games since.
- **Gates on the test season (each fix on its own; 2 comparisons on 2026, 38 with D1 and D4's, so the ledger's bar is
  z 3.0):**
  - **F1a:** (a) band MSE below v1.4's (the paired difference's mean < 0 over all band rows), and (b) league-like lineup
    points not below v1.4's by more than one two-way SE.
  - **F1b:** the paired gain over all samples > 0 (F23's MSE below L20's).
  - Both are corrections of known code faults, not hypotheses picked from data, so each is gated on beating v1.4 (CLAUDE.md
    → Models) and not on the ledger's bar; its z against the bar is reported, and a pass under the bar is reported as
    "beats v1.4, not shown to matter", never as a finding.
- **Then:** a fix that passes goes to Kyle with the numbers and, with his OK, ships as `nba-daily-v1.5` (v1.4's params
  plus `seasonRoll: true` and/or `appearanceHistory: 23`; the production code reads both already). A fix that fails stays
  off (v1.4 unchanged) and is reported with its numbers. The 2027 holdout reports both beside v1.4 at season's end.
- **Recorded:** the run adds its 2 comparisons to `docs/backtest/ledger.json` before it scores; the report is
  `docs/backtest/nba-f1.json`.

### Results and decision of F1 (Nov 30, 2026, about 12:15 PM PST; `pnpm backtest:nba:f1`, `docs/backtest/nba-f1.json`)
**F1a fails (v1.4 keeps no season roll); F1b passes, under the bar, and goes to Kyle.** The ledger had 38 comparisons on
2026 with these two, so the bar was z 3.01.

**F1a, the season roll** (decision band; MSE vs v1.4 positive = worse):

| | Train 2024-2025 | Test 2026 |
| --- | --- | --- |
| All band rows | n 25,559; v1.4 bias +0.309, F1a +0.310; MSE +0.0089 ± 0.0063 | n 13,130; bias +0.231 both; MSE **+0.0019 ± 0.0096** (z −0.19) |
| Rows the roll changes | n 389; bias +2.71 → +2.77; MSE +0.59 ± 0.40 | n 212; bias +1.60 → +1.62; MSE +0.11 ± 0.66 |
| Team games 1-5 (described) | n 1,744; MSE +0.155 ± 0.095 | n 901; MSE −0.066 ± 0.126 |

League-like lineups vs v1.4 (test): +0.003 ± 0.002 per roster-night (75.70 both; oracle 81.47). Gate (a) fails (the band
MSE is not below v1.4's), gate (b) passes. The rows the harness can score are each player's first game of a season, and
there v1.4 already runs high (+1.6 to +2.7); shrinking toward last season with the 0.25 carry raises it a little, not
lowers it. What the harness cannot score is the production case the audit found (a player with no box row yet, whom
production's v1.4 shrinks toward the league's rate); it stays as it is, the code off (`seasonRoll` unset).

**F1b, 23 flags** (round 5's samples; L20 = v1.4's rule on the last 20 flags, today's number; F23 the same rule on 23):

| | Train 2024-2025 | Test 2026 |
| --- | --- | --- |
| Samples; where the two differ | 70,485; 1,069 (239 players) | 34,468; 504 (140 players) |
| MSE all, L20 → F23 | 0.065203 → 0.065146 | 0.067208 → 0.067165 |
| Paired gain (clustered by player) | 5.70e-5 ± 1.94e-5 (z 2.94) | **4.31e-5 ± 3.21e-5 (z 1.34)** |
| Rotation MSE (as 23 flags define it) | n 2,653: 0.07097 → 0.06980 | n 1,383: 0.06968 → 0.06830 |

Realized vs L20 vs F23 by games since the absence (test, rotation): 1 → 0.688, 0.659, 0.682 (n 140); 2 → 0.695, 0.674,
0.685 (134); 3-5 → 0.687, 0.688, 0.694 (382); 6-10 → 0.696, 0.678, 0.689 (500); 11-15 → 0.728, 0.678, 0.684 (227). The
gate passes (gain > 0), on train and test alike, but under the bar: **beats v1.4, not shown to matter.** It touches the
rest-of-season P(plays) of 1.5% of samples, by about +0.01 on average for a rotation player back from an absence, who
still runs low. With Kyle's OK it ships as `nba-daily-v1.5` (v1.4 + `appearanceHistory: 23`).

**Shipped** (Kyle, Nov 30 2026, multiple choice: "Ship v1.5"): `fixtures/models/nba-v1.json` = `nba-daily-v1.5`. The F1
tool rebuilds v1.4 from it (the two options removed), so its holdout run scores the same comparison; a dry run on the
shipped fixture reproduced every number of `nba-f1.json`.

## D4 — a team change, pre-registered (Nov 19, 2026, before the run)
Written and committed before `pnpm backtest:nba:d4 --record` runs; nothing below changes after the run.

- **Question:** does the live model (`nba-daily-v1.4`) over-project a player's first games for a new team, and does a
  level factor or a faster minutes window fix that without hurting his later games?
- **Where it came from (forking paths, said up front):** the November audit's exploratory look (AUDIT-2026-11.md §4.5,
  exploratory (d), live 2027 data) saw a summer mover's first game over-projected by +6.96 points (27.2 projected minutes
  vs 20.5 played) and +0.72 in games 2-5. D1's train fit (2024-2025) put movers' first ten team games 8-10% high
  (C3's factors 0.922 / 0.905 / 0.966). The test season 2026 has not been looked at for movers.
- **Hypothesis:** a player's minutes window carries his old role into the new team. His first game for it is projected
  from the old team's games alone, so only a level correction can move it; after that, the 3-game minutes half-life
  holds the old role for a few games more than it should.
- **Who is a mover:** a regular-season row whose team differs from the team of the player's previous row (any earlier
  row in the fold, 2023 included, played or not): a summer move or an in-season trade. `g` = the number of games he has
  played for the new team, this one included (1 = his first game played for it). A player with no earlier row (a
  rookie) is not a mover. Rows reported by `g` bucket: 1, 2-5, 6-10, and by kind (summer / in-season, descriptive only).
- **Data (H0's harness):** 2023 as burn-in (folded, never scored), train 2024-2025, test 2026; 2027 is the holdout,
  scored once after its regular season (its movers have not been looked at beyond the audit's first-game figure). Rows:
  the decision band (played, V0's mean of the last 15 at 15+, every variant projecting).
- **Baseline:** `nba-daily-v1.4` as shipped (`fixtures/models/nba-v1.json`).
- **Candidates (all fitted on train only):**
  - **R1, a level factor:** v1.4's E[points | plays] × f[b] for a mover's rows, b the bucket of `g` (1, 2-5, 6-10; 1
    otherwise): Σ actual ÷ Σ predicted on train band rows of that bucket, shrunk toward 1 with 100 pseudo-rows.
  - **R2, a faster minutes window:** for a mover's first `k` games played for the new team the minutes window folds with
    half-life `h` instead of 3 (`teamChange` in the fit's params, absent from the live fit); grid `h` ∈ {1, 1.5, 2} ×
    `k` ∈ {5, 10}, the pair with the lowest train band RMSE over movers' rows with `g` 2-10. R2 cannot move `g` = 1 (no
    game for the new team is folded yet); it is the "fix it in the state" alternative.
  - **R3:** R2's pair with R1's factors refitted on R2's train predictions (same buckets, same shrinkage).
- **Selection:** the candidate with the lowest train band RMSE over movers' rows with `g` 1-10.
- **Gates on the test season, for the selected candidate (all must pass):**
  - **P1:** v1.4's band bias over movers' rows with `g` 1-5 is positive with z ≥ the ledger's bar (2026 has served 33
    comparisons; D4 adds 3, so 36 and the bar is z 3.0), two-way clustered by day and player.
  - **P2:** the candidate's |band bias| on movers' `g` = 1 rows is at most half of v1.4's, and so is its |bias| over
    `g` 1-5.
  - **G1:** on movers' rows with `g` 2-10 the candidate's band MSE is not above v1.4's by more than one two-way SE
    (paired squared-error difference).
  - **G2:** over the whole test season, band MSE not above v1.4's by more than one two-way SE, and league-like lineup
    points (4 leagues × 30 rosters of 15, H0) not below v1.4's by more than one two-way SE.
- **Then:** a pass goes to Kyle with the numbers; nothing goes live without his OK, and then as a new fixture version
  with the production code (the team-change count in the live projection). A fail keeps v1.4, and the 2027 holdout
  reports every candidate beside it at season's end. Every candidate's numbers are reported either way.
- **Not tested here:** a traded player's P(plays) in his first games (travel, physicals; the band holds played rows
  only), and the rate (points per minute) on the new team apart from the level factor.
- **Recorded:** `--record` adds the 3 comparisons to `docs/backtest/ledger.json`; the report is
  `docs/backtest/nba-d4.json`.

### Results and decision of D4 (Nov 19, 2026, 6:08 PM PST; `pnpm backtest:nba:d4 --record`, `docs/backtest/nba-d4.json`)
**D4 fails; `nba-daily-v1.4` stays.** A mover's first game is clearly over-projected, on train and test alike, but the
pre-registered gates are on games 1-5, where the bias is too small to clear the bar. The factor fitted on train also
removes only a third of the first-game bias on test.

Fitted on train: R1's factors 0.911 / 0.942 / 0.945 for `g` 1 / 2-5 / 6-10. R2's best pair was half-life 1 for the
first 5 games. R3 (R2 with factors 0.911 / 0.949 / 0.942) was selected on train: band RMSE over movers' `g` 1-10 was
v1.4 9.613, R1 9.443, R2 9.588, R3 9.414.

| Band bias (predicted − actual), two-way SE | Train 2024-2025 | Test 2026 |
|---|---|---|
| v1.4, `g` 1 (n 105 / 64) | +3.68 ± 0.98 | **+5.84 ± 1.12** |
| v1.4, `g` 1, summer movers (66 / 47) | +4.89 ± 1.24 | +6.99 ± 1.30 |
| v1.4, `g` 1, in-season trades (39 / 17) | +1.63 ± 1.79 | +2.67 ± 2.98 |
| v1.4, `g` 2-5 | +1.48 ± 0.60 | +0.64 ± 0.61 |
| v1.4, `g` 6-10 | +1.39 ± 0.45 | +0.64 ± 0.42 |
| v1.4, `g` 1-5 | +1.95 ± 0.52 | +1.78 ± 0.69 |
| R3, `g` 1 | +1.80 ± 0.97 | +4.01 ± 1.14 |
| R3, `g` 1-5 | +0.59 ± 0.48 | +0.39 ± 0.64 |

| Gate (R3) | Result |
|---|---|
| P1: v1.4's bias over `g` 1-5 on test, z ≥ 3.0 | **fail**: +1.78 ± 0.69, z 2.60 |
| P2: \|bias\| halved on `g` 1 and on `g` 1-5 | **fail** on `g` 1: 4.01 vs half of 5.84 = 2.92 (`g` 1-5: 0.39 vs 0.89, passes) |
| G1: movers' `g` 2-10 band MSE not worse by 1 SE | pass: −0.07 ± 1.25 |
| G2: season band MSE and league-like lineups | pass: MSE −0.085 ± 0.067; lineups +0.020 ± 0.010 |

What it means:
- **The first game is the problem.** A summer mover's first game projects about 5-7 points high on both train and
  test. That matches the audit's +6.96 on 2027. Games 2-10 are 0.6-1.5 high: real on train, small on test.
- **R2, the faster window, does nearly nothing.** It cannot move game 1, and the 3-game half-life already adapts
  within a few games.
- **The shrunk factor under-corrects game 1 on test.** R1's 8.9% cut removed 1.85 points of the test bias. At that
  rate, halving the bias needed a cut of about 14%, and removing it about 28%. The two seasons disagree on the size,
  as D1 found for the early season.
- **The lineup effect is small:** at most +0.02 points a roster-night (R3, z 2.0). Movers' first games are a few
  dozen nights a season.
- **Not tested, and the obvious next question:** a summer mover's first-game factor alone, unshrunk or fitted on
  more seasons (2020-2023 as extra training). A new study would be another look on 2026 (the ledger is at 36), so the
  cleaner test is the 2027 holdout at season's end. The audit has already looked at 2027's first games, though, so
  2027 is not clean for game 1 either.
- **The 2027 holdout** reports v1.4 and R1-R3 side by side at the season's end.
- **Recorded:** the ledger now holds 36 comparisons on 2026.

## D1 — the early-season level, pre-registered (Nov 19, 2026, before the run)
Written and committed before `pnpm backtest:nba:d1 --record` runs; nothing below changes after the run.

- **Question:** does the live model (`nba-daily-v1.4`) over-project a season's first 20 team games, and does a
  correction remove that without hurting the rest of the season?
- **Where it came from (forking paths, said up front):** the November audit's exploratory look (AUDIT-2026-11.md §4.3)
  saw band bias +1.32 in 2027 so far (+1.81 in team games 0-5) and Octobers of +1.65 / +0.99 / +0.51 in earlier
  seasons, the test season 2026 included. The training seasons show it too, so it is not a test-only finding, but the
  test season was looked at; the ledger says so.
- **Hypothesis:** last season's level is held too long at a season's start. The season carry scales a player's weights,
  not his average, so his first game's projection is last season's closing average; the rate prior (100 pseudo-minutes
  toward last season's rate) holds the rate there for weeks. The bias falls with team games and is near 0 by game 20.
- **Data (H0's harness):** 2023 as burn-in (folded, never scored), train 2024-2025, test 2026; 2027 is the holdout,
  scored once after its regular season, where only team games 21+ are clean for D1 (its first weeks were looked at).
  Rows: the decision band (played, V0's mean of the last 15 at 15+, every variant projecting), bucketed by the team's
  game number that night: 1-5, 6-10, 11-20, 21+.
- **Baseline:** `nba-daily-v1.4` as shipped (`fixtures/models/nba-v1.json`).
- **Candidates (all fitted on train only):**
  - **C1:** a factor per bucket 1-5, 6-10, 11-20 (21+ is 1): Σ actual ÷ Σ predicted on train band rows, shrunk toward 1
    with 100 pseudo-rows, multiplied into E[points | plays].
  - **C2:** the season carry ∈ {0.05, 0.1, 0.15, 0.25} × the rate's pseudo-minutes ∈ {50, 100, 200}, the rest of v1.4
    fixed; the pair with the lowest train band RMSE in team games 1-20. (Carry 0 is left out: with 0 minutes pseudo-games
    it leaves a player's first game unprojected.) C2 cannot move a first game's projection (see the hypothesis), so it
    is the "fix it in the state" alternative, expected to help games 6-20 at most.
  - **C3:** C1's factors split by group: on the team he ended last season with ("stayed"), on another ("moved"), or
    with no last season ("new"); each of the nine shrunk toward its bucket's C1 factor with 100 pseudo-rows.
- **Selection:** the candidate with the lowest train band RMSE over team games 1-20 (C1 and C3 are scored in-sample on
  train; with thousands of rows a bucket the advantage is small, and the test gates are what decide).
- **Gates on the test season, for the selected candidate (all must pass):**
  - **P1:** v1.4's band bias over team games 1-20 is positive with z ≥ the ledger's bar (2026 has served 30
    comparisons; D1 adds 3, so the bar is z 3.0), two-way clustered by day and player. Without a real early bias on test
    there is nothing to correct.
  - **P2:** the candidate's |band bias| over team games 1-20 is at most half of v1.4's.
  - **G1:** band RMSE over the whole test season is no higher (mean paired squared-error difference ≤ 0).
  - **G2:** league-like lineup points (4 leagues × 30 rosters of 15, H0) are not worse than v1.4's by more than one
    two-way SE, over the early days (the day's median team game ≤ 20) and over the whole season.
- **Then:** a pass goes to Kyle with the numbers; nothing goes live without his OK, and then as a new fixture version
  with the production code for the team's game number. A fail keeps v1.4, and the 2027 holdout reports every candidate
  beside it at season's end. Every candidate's numbers are reported either way.
- **Recorded:** `--record` adds the 3 comparisons to `docs/backtest/ledger.json`; the report is
  `docs/backtest/nba-d1.json`.

### Results and decision of D1 (Nov 19, 2026, 3:12 PM PST; `pnpm backtest:nba:d1 --record`, `docs/backtest/nba-d1.json`)
**D1 fails; `nba-daily-v1.4` stays.** The early-season over-projection is real on the training seasons but not on the
test season, so there was nothing on 2026 to correct and every correction over-corrected.

Fitted on train: C1's factors 0.950 / 0.982 / 0.992 for team games 1-5 / 6-10 / 11-20; C3's split them by group, with
the movers lowest (0.922 / 0.905 / 0.966); C2's best pair was carry 0.15 with 200 pseudo-minutes. Selected on train:
**C3** (band RMSE in games 1-20: v1.4 9.602, C1 9.573, C2 9.590, C3 9.559).

| Band bias (predicted − actual), two-way SE | Train 2024-2025 | Test 2026 |
|---|---|---|
| v1.4, team games 1-5 | +1.21 ± 0.23 | +0.73 ± 0.40 |
| v1.4, team games 6-10 | +0.42 ± 0.17 | +0.04 ± 0.33 |
| v1.4, team games 11-20 | +0.19 ± 0.13 | −0.22 ± 0.27 |
| v1.4, team games 1-20 | +0.52 ± 0.10 | **+0.11 ± 0.20** |
| C3, team games 1-20 | +0.05 ± 0.09 | −0.39 ± 0.18 |
| C1, team games 1-20 | +0.03 ± 0.09 | −0.39 ± 0.18 |
| C2, team games 1-20 | +0.43 ± 0.10 | −0.03 ± 0.21 |

| Gate (C3) | Result |
|---|---|
| P1: v1.4's early bias on test, z ≥ 3.0 | **fail**: +0.106 ± 0.201, z 0.53 |
| P2: C3's \|bias\| at most half of v1.4's | **fail**: 0.388 vs 0.053 |
| G1: season band MSE not higher | pass: −0.047 ± 0.097 |
| G2: league-like lineups not worse by 1 SE | pass: early +0.046 ± 0.023, season +0.012 ± 0.006 |

What it means:
- **The bias moves from season to season.** On train it was +1.2 points in the first five team games. On 2026 it was
  +0.7 there and gone by game 6. So far in 2027 (the audit's live look) it is +1.8. A fixed factor fitted on two
  seasons cannot know which kind of season is coming.
- **The lineup effect is small whichever way it goes:** at most +0.09 points a roster-night over the early days (C2,
  z 2.3), on a +3.02 total.
- **Not tested here:** the movers. C3's train factors put a mover's first ten games about 8-10% lower, the largest
  split; D4 (a team change) is the study for that.
- **The 2027 holdout** reports v1.4 and C1-C3 side by side at the season's end. Only team games 21+ are clean there,
  so it cannot settle the early weeks.
- **Recorded:** the ledger now holds 33 comparisons on 2026.

## H0 — the harness after the November 2026 audit (Nov 19, 2026; `pnpm backtest:nba:h0`, `docs/backtest/nba-h0.json`)
No model change: the live `nba-daily-v1.4` and the layers it ships, scored again on a fixed harness so later studies
start from honest numbers (AUDIT-2026-11.md §4.2 and §4.5; `packages/backtest/src/nba-h0.ts`).

**What changed in the harness:**
- **The season boundary (BUG-099):** a season change empties every team's recent-games pool, so players who retired or
  left are no longer "did not play" samples in the new season's first ten games (about 1,100 a season).
- **First games (BUG-145):** a rookie's debut and a mover's first game for his new team are samples now, with what
  production has then (no flags for the team; a mover keeps his old team's state).
- **2023 as burn-in:** folded, never scored, so 2024 is no longer a cold start the live model never faces.
- **The holdout:** season 2027 (2026-27) is refused by every H0 tool until it is scored once, after its regular season
  (`guardHoldout`, `--final-holdout`).
- **League-like lineups (the primary lineup metric from now on):** each month, 4 leagues of 30 rosters of 15 (the
  ruleset's 6 starters + 9 bench) are snake-drafted from that month's players by V0's value with noise, each roster
  carrying 4 G, 4 F and 2 C at least. Each night only players with a game can start, and an empty slot scores 0.
  Positions are Fantrax-like: each player gets one draw of eligibility from his ESPN position's row of the league's own
  table (ESPN "G": 65% G, 27% G,F, 8% F; ESPN "F": 58% F, 22% F,C, 12% G,F, 6% C, 2% G; ESPN "C": 83% C, 15% F,C; from
  350 players read from Fantrax in November). The result: 7.2 players with a game per roster-night and 40.7% of
  roster-nights unable to fill all six slots. The real league reads 41%; with ESPN's single positions it would be 51%.
- **Standard errors two ways:** by game day and by player (band errors) or by roster (lineups), Cameron-Gelbach-Miller.
- **Per-season tables** for the band errors, Brier and the fitted constants.
- **The multiplicity ledger** (`docs/backtest/ledger.json`): 30 comparisons on 2026 so far; from 11 on, a new one
  needs z ≥ 3.

**Results (test 2026 unless said):**

| | 2024 (train) | 2025 (train) | 2026 (test) |
|---|---|---|---|
| Band rows | 12,844 | 12,715 | 13,130 |
| V0 bias / RMSE | +0.53 ± 0.09 / 10.084 | +0.65 ± 0.09 / 10.016 | +0.60 ± 0.08 / 9.922 |
| v1.4 bias / RMSE | +0.31 ± 0.08 / 9.862 | +0.31 ± 0.08 / 9.770 | +0.23 ± 0.09 / 9.650 |
| v1.4 MSE vs V0 | −4.42 ± 0.51 | −4.86 ± 0.53 | −5.31 ± 0.48 |

| Lineup points per roster-night vs V0 (test 2026) | League-like (H0) | The old 13-player rosters |
|---|---|---|
| v1.4 as shipped | **+3.02 ± 0.25** (75.70 vs 72.68; oracle 81.47) | +8.86 ± 0.35 |

The old rosters inflated the gain 2.9×; the direction never changes.

| Each shipped layer on league-like rosters (v1.4 with it − without it) | Gain | z |
|---|---|---|
| P(plays): A1 with the returned rule (v1, v1.3) | +2.19 ± 0.20 | 11 |
| The returned rule alone (v1.3) | +0.042 ± 0.011 | 3.8 |
| Context (v1) | +0.029 ± 0.021 | 1.4 (band RMSE 9.650 vs 9.710 without it) |
| The return ramp (v1.1) | +0.005 ± 0.006 | 0.8 |

Nothing is removed: each layer is harmless, and context still earns its place on band RMSE. The return ramp's lineup
value is about 0 on real-sized rosters; it stays, since it does no harm.

**Stability (each constant fitted on one season alone):**

| | Shipped | 2024 | 2025 | 2026 |
|---|---|---|---|---|
| Home / away | 1.0105 / 0.9895 | 1.012 / 0.988 | 1.008 / 0.992 | 1.010 / 0.990 |
| Back-to-back | 1.0168 | 1.024 | 1.014 | 1.037 |
| Opponent exponent | 0.9617 | 0.98 | 1.03 | 1.25 |
| Return ramp, games 1 / 2 / 3 back | 0.948 / 1.023 / 1.052 | 0.867 / 1.032 / 1.019 | 0.926 / 0.997 / 1.043 | 0.884 / 1.007 / 1.029 |

Home and away are stable. The opponent exponent drifts upward, as the audit saw. The first game back runs lower than
the shipped 0.948 in every season (0.87-0.93), a candidate for a later round, worth little in lineup points.

## Re-run after the audit's harness fixes (Nov 5, 2026)
The audit (`AUDIT-REPORT.md`, Nov 2-3) fixed how the studies are scored: appearance flags across long absences
(BUG-008), the next-20-games target (BUG-009), the lineup study's standard error now clustered by game day (BUG-010),
band RMSE on one common set of rows (BUG-035). Every round was re-run from the fit it started from
(`docs/backtest/audit-rerun-2026-11-05/`, its README has the commands). **Every decision stands; nothing changed in
`fixtures/models/nba-v1.json`.** The margins are smaller and the re-fitted parameters moved a little:

| Round | Shipped | Then | Re-run | Verdict |
|---|---|---|---|---|
| 1 | M3 + A1, half-lives 3 / 15 | best grid band RMSE 9.926 | M3 + A1 still best (+9.23 ± 0.36 lineup points vs V0); best grid now 5 / 30 at 9.918, the shipped 3 / 15 eighth of 1,152 at 9.931 (0.1% apart) | stands |
| 2 | v1.1 return ramp 0.948 / 1.023 / 1.052 | +0.012 ± 0.006 (z 2.1, SE not clustered) | +0.015 ± 0.005 clustered by day (z 2.9); band 9.646 vs 9.652 on common rows; re-fit 0.927 / 1.018 / 1.037 | passes |
| 3 B | v1.2 rest-of-season blend (half 3-game + half 20-game) | best of five | P5 blend MSE 0.0675 vs 0.0777 live A1, still best of five | stands |
| 3 C | no floor for the first night back | A1 stays | A1 stays | stands |
| 3 D | v1.3 returned rates 0 / 0.552 / 0.723 | returned Brier −0.024, lineup +0.118 ± 0.012 | returned Brier −0.021, lineup +0.083 ± 0.023 (day-clustered); re-fit 0 / 0.529 / 0.736 | passes |
| 4 | vacated minutes rejected | fails | fails (band 9.821 vs 9.648) | stands |
| 5 | no change | fails | fails (returned −9.7%, all higher) | stands |
| 6 | v1.4 rotation offsets 0.218 / 0.115 / 0.042 / 0.044 / 0.008 | rotation MSE −14.3%, z 5.0 | rotation MSE −11.1%, z 2.9; re-fit 0.221 / 0.123 / 0.039 / 0.046 / 0.013 | passes |

The re-fitted numbers are not swapped in: that would be a new version, and a model change ships only after beating
the live one on its own pre-registered comparison (CLAUDE.md → Models). Kyle's call whether that is worth a round.

## Where it stands (Dec 6, 2026) — read this first
Live: **`fixtures/models/nba-v1.json` = `nba-daily-v1.5`** (v1.4's rules with 23 appearance flags, study F1, Kyle's OK
Nov 30). Tonight's expectation = EW minutes (half-life 3; × 0.95 on
the first game back from a 5+ game absence) × EW points per minute (half-life 15, 100 pseudo-minutes toward last
season) × home/away × back-to-back × (opponent allowed ÷ league)^0.96, regular-season rows only. P(plays) tonight:
the injury factor (OUT/OFS 0, GTD 0.5, Kyle's choices; since G1 a GTD with "probable" / "questionable" /
"doubtful" in ESPN's comment 0.95 / 0.56 / 0.03) when ESPN lists him, else the 3-game appearance rate lifted to
0.55 / 0.72 one / two games into a return. Rest of season: half 3-game + half 20-game share; for a rotation player
(3+ games before the gap, played at 0.8 or more) back from a 5+ game absence, plus 0.218 / 0.115 / 0.042 / 0.044 /
0.008 at 1 / 2 / 3-5 / 6-10 / 11-15 team games since (round 6), capped at 1. 23 appearance flags are kept since v1.5
(3 before the gap + a 5-game gap + 15 since), so every bucket fires as written (audit BUG-122; F1: tonight's rules read
the same windows, the rest-of-season P(plays) beats v1.4's, under the bar). A player with no box row yet this season
is still shrunk toward the league's rate (BUG-119's season roll failed F1 and stays off). Matchup odds: the lineup's P(plays) and
projection (return rule, context, ramp; audit BUG-129), each player's own spread, independent draws.

| Round | Question | Result | Shipped |
| --- | --- | --- | --- |
| 1 | minutes × rate vs the baseline | +1.7 lineup pts/roster-day; A1 +7.4 more | v1 |
| 2 | start-aware / blowout / return-ramp minutes | first two worse, ramp +0.01 | v1.1 (ramp) |
| 3 A | matchup band and P(win) | Brier 0.178, coverage 79% | no change |
| 3 B | rest-of-season P(plays) | half 3-game + half 20-game best | v1.2 |
| 3 C | first night back | plays 13% vs A1's 16% | no floor |
| 3 D | second / third night back | 0.55 / 0.72, +0.12 lineup pts | v1.3 |
| 4 | vacated minutes | worse at every β | no change |
| 5 | rest of season after a return | lift −5% on the returned samples; starters −0.08 low | no change |
| 6 | starters back from an injury | offset by games since: rotation MSE −14.3%, z 5.0 | v1.4 |
| G1 | GTD by ESPN's comment cue | Brier 0.250 → 0.200 walk-forward (2027, not pre-registered) | cue table (code) |

The dynasty layer (later seasons and draft picks for the Hawks' trade grade, Oct 27-28 2026) has its own deep dive:
`docs/NBA-DYNASTY.md` (aging curve A2, draft-slot curve S1, `fixtures/models/nba-dynasty-v1.json`).

Untestable until a season of ESPN snapshots exists (archived daily by `hawks-daily` as `nba-injuries` / `nba-depth`
snapshots): the GTD factor, the depth-rank prior for players without games, a teammate's first-night absence from
his OUT tag (the GTD factor got its first test in G1). Everything below is the record, newest round last.

## What we are forecasting
One number per rostered player per day: his expected Fantrax points today, which `planDailyLineup` turns into the best
legal 2 G / 2 F / C / FLX lineup. The number factors as

    expected = P(has a game) × P(plays | game) × E[points | plays]

`P(has a game)` is the schedule (exact). The live v0 baseline (`packages/planner/src/nba/expected.ts`, Oct 21 2026)
sets `P(plays | game)` from ESPN's injury list alone (OUT/OFS 0, GTD 0.5, no tag 1) and `E[points | plays]` to the
plain mean of the last 15 games played. This study is about the last two factors.

## Sources available here
- sportsdataverse ESPN box scores, `player_box_<season>.csv`, seasons 2024, 2025, 2026 (= 2023-24 … 2025-26) and the
  current 2027 file (`docs/NBA-DATA-SOURCES.md`; `data/raw/nba/`, gitignored). One row per player on a game's active
  list: minutes and the box line, `starter`, `did_not_play` with a `reason`, home/away, team and opponent scores.
  Regular season: ~32.5k rows and ~26.3k played games per season; a DNP row is almost always "COACH'S DECISION"
  (5.2k of 6.0k in 2024). **Injured players who are inactive are mostly absent from the file altogether**, and ESPN's
  injury snapshots only exist from Sep 8 2026, so nothing in history says who was listed OUT or GTD on a given day.
- Scoring: the Hawks' ruleset (`leagues/hawks/ruleset.v1.json`, Fantrax's live values). Every box line is scored under
  it with `@fa/scoring`; the model never sees a stat it does not score.

What this rules out for now: **the injury factors (GTD 0.5) cannot be fitted or tested on history.** They stay Kyle's
documented choice until a season of ESPN snapshots exists. What the data does carry is the healthy-roster question —
of the players who were on a team's active list recently, who actually plays tonight, and for how many minutes.

## Samples
A sample is (player, game day D) where the player's team plays on D and the player appeared on that team's active list
(played or DNP) in at least one of the team's last 10 games before D. History is everything strictly before D, this
season and the previous one (box scores only, as in production). Regular-season games only.
- `played` = minutes > 0 on D. Not played = a DNP row **or no row at all** (the player was inactive, injured or cut).
- `points` = Fantrax points on D, defined when played.
Train: seasons 2024 and 2025. Test: 2026, never touched while choosing parameters. A third check on the current 2027
file is not possible yet (one game day).

## Candidates
E[points | plays]:
- **V0** (live): mean points over the last 15 games played, any season; no history → depth-rank prior (not testable
  here: ESPN depth-chart history also starts in Sep 2026; those players fall out of the samples).
- **M1 weighted points**: exponentially weighted mean of points per played game (half-life `h_p` games), shrunk toward
  the player's previous-season mean with `k_p` pseudo-games, and toward the league mean when he has no previous season.
  The control: it tells whether any gain comes from the weighting alone.
- **M2 minutes × rate**: EW minutes (half-life `h_m`, short: roles change in days) × EW points per minute (half-life
  `h_r`, long: skill is stable; shrunk toward the previous season's rate with `k_r` pseudo-minutes, then toward the
  league rate). The hypothesis of the whole exercise.
- **M3 = M2 + context**: home/away, a back-to-back (team played yesterday), and the opponent's allowed points per game
  relative to the league (EW over its last 20 games), each as a multiplicative factor fitted on the training seasons.

P(plays | game) for a player ESPN does not list (production has no tag for him):
- **A0** (live): 1.
- **A1 appearance rate**: his played share over the team's last `n_a` games, shrunk toward the league rate with `k_a`
  pseudo-games (a deep-bench player is a coach's-decision DNP most nights; a starter plays). Measured against what
  history can see: a historical absence includes injuries production would have seen as a tag, so A1's gain here is
  an upper bound and its calibration on untagged players is checked again once snapshots exist.

Parameters are chosen by grid search on the training seasons only (RMSE of points among played games with
`expected ≥ 15`, the band where a lineup decision lives), then frozen and scored once on the test season.

## Metrics (test season 2026)
1. RMSE and MAE of points among played games, overall and in the decision band (the model's own expected ≥ 15).
2. Spearman rank correlation per game day between expected and realized points, averaged over days.
3. **Lineup realized points**, the metric that matters: on every test game day, 300 synthetic Hawks-like rosters of 13
   players (seeded, drawn from the players in that day's samples with a position token G/F/C from ESPN's position),
   each model picks the starters with `planDailyLineup` (`expected = P(plays) × E[points | plays]`), and the lineup
   is scored on realized points (0 when he did not play). Reported as mean points per roster-day, paired against V0,
   with the hindsight-best legal lineup as the ceiling. `P(plays)` is A0 unless the variant says A1.
4. Brier score of P(plays) for A0 vs A1, and A1's calibration by decile.

## Hypotheses (written before running)
N1. M1 beats V0 on RMSE in the decision band: recent games carry more signal than a flat 15-game mean (role changes).
N2. M2 beats M1 on RMSE in the decision band **and** on lineup points: separating the volatile minutes from the stable
    rate lets the minutes react in a few games without the rate chasing noise. The fitted `h_m` comes out shorter
    than `h_r`.
N3. The previous-season shrinkage matters most in the first 10 games of a season: M2 with `k_r = 0` is worse than the
    fitted M2 in October-November and about equal from January on.
N4. Context (M3) is a small, real gain: home/away and back-to-back move the expectation by under 5% each, the opponent
    factor by under 10%, and together they lower RMSE by less than 2% but do lower it on the test season.
N5. A1 beats A0 on Brier by a wide margin (the live assumption says every untagged player plays), and A1 lifts lineup
    points over the same expectation with A0, because it stops starting the 10th man on a night the 9th plays.
N6. The lineup gain of the best model over V0 is between 1 and 3 points per roster-day (six starters at ~25 points
    each; the regret of V0 to the oracle is many times that, most of it irreducible nightly variance).

## Promotion rule
A candidate replaces v0 in `dailyExpectation` only if, on the 2026 test season, it beats V0 on (1) RMSE in the decision
band and (3) lineup realized points, with the win on (3) at least 0.5 points per roster-day. M2 ships over M1 only if
it beats M1 on both as well (otherwise the simpler M1 ships and N2 is rejected). M3's factors ship only if N4 holds.
A1 ships only if it wins both its Brier and the lineup comparison, and then only for players with no ESPN tag; the
injury factors stay as they are. Parameters become data in `fixtures/models/nba-v1.json` with the version and the
fitting date; `pnpm backtest:nba` reproduces every number below from `data/raw/nba/`.

## Results (Oct 21, 2026; `pnpm backtest:nba`, `docs/backtest/nba-v1.json`)
Data: 105,128 regular-season rows over 490 game days; 80,593 training samples (2024-2025), 40,283 test samples (2026).
League priors from the training seasons: 16.24 points and 22.6 minutes per game played, 0.718 points per minute,
64.1% of the pool plays on a given night.

**Grid (training seasons, RMSE in the decision band; 1,152 variants).** Best M1: half-life 10 games, 1 pseudo-game,
season carry 0.5 (9.985). Best M2: minutes half-life **3** games with no shrinkage, rate half-life **15** games shrunk
with 100 pseudo-minutes toward last season, season carry 0.25 (9.926). Both interior points after the grid was widened
once (the first grid's best M2 sat on its edges at 3 and 15; the wider grid confirmed them). Context factors on the
best M2: home 1.0105, away 0.9895, back-to-back 1.0168, opponent exponent 0.96 (the opponent factor's 5th-95th
percentile range in 2026 is 0.91-1.11, so under 10% for nine games in ten). Appearance: played share of the last **3**
team games with 1 pseudo-game (training Brier 0.139; 5 games 0.143, 10 games 0.155, 20 games 0.164).

**Test season 2026 (parameters frozen).** Played games only for the error columns; the lineup column is the mean
realized points of six starters over 49,200 roster-days (300 synthetic 13-man rosters × 164 days), paired against V0.

| Variant | RMSE | MAE | band n | band RMSE | band MAE | band bias | Brier P(plays) | Lineup pts | vs V0 | Spearman |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| V0 live (mean of last 15) | 8.972 | 6.970 | 13,002 | 9.919 | 7.858 | +0.56 | 0.350 | 117.58 | — | 0.658 |
| M1 weighted points (h10, k1, carry 0.5) | 8.823 | 6.889 | 12,762 | 9.804 | 7.747 | +0.10 | 0.350 | 117.97 | +0.39 ± 0.04 | 0.668 |
| M2 minutes × rate (hm3, hr15, kr100, carry 0.25) | 8.737 | 6.781 | 13,139 | 9.789 | 7.744 | +0.09 | 0.350 | 119.10 | +1.52 ± 0.05 | 0.679 |
| M3 = M2 + context | 8.686 | 6.742 | 13,174 | 9.743 | 7.709 | +0.15 | 0.350 | 119.26 | +1.68 ± 0.05 | 0.683 |
| M2 + A1 | 8.737 | 6.781 | 13,139 | 9.789 | 7.744 | +0.09 | **0.143** | 126.52 | +8.94 ± 0.09 | 0.629 |
| **M3 + A1 (ships)** | **8.686** | **6.742** | 13,174 | **9.743** | **7.709** | +0.15 | **0.143** | **126.66** | **+9.08 ± 0.09** | 0.633 |
| M2 without previous-season shrinkage | 8.767 | 6.788 | 13,055 | 9.797 | 7.755 | +0.26 | 0.350 | 119.06 | +1.48 ± 0.05 | 0.678 |

Hindsight-best lineup: 147.05 per roster-day. By month (V0 / M1 / M2 / M3 / M2+A1 / M3+A1 / M2 no shrink):
Oct 121.6 / 123.2 / 123.2 / 123.4 / 124.2 / 124.2 / 123.0 · Nov 119.9 / 120.7 / 122.1 / 122.1 / 130.2 / 130.3 / 122.0 ·
Dec 125.9 / 126.0 / 126.9 / 127.2 / 133.5 / 133.7 / 126.9 · Jan 119.6 / 119.9 / 120.9 / 120.8 / 127.5 / 127.5 / 120.9 ·
Feb 107.9 / 108.4 / 109.1 / 109.4 / 119.2 / 119.3 / 109.1 · Mar 114.8 / 115.0 / 116.7 / 116.9 / 124.3 / 124.6 / 116.6 ·
Apr 107.0 / 106.3 / 108.4 / 108.9 / 118.7 / 119.1 / 108.1.

A1 calibration on the test season (predicted → actual play rate): 0.16 → 0.15 (n 7,853), 0.41 → 0.46 (5,147),
0.66 → 0.64 (6,786), 0.85 → 0.80 (414), 0.91 → 0.90 (19,808). Slightly under-confident in the middle, otherwise flat.

- **N1 confirmed.** M1 beats V0 on band RMSE (9.804 vs 9.919) and lineup points (+0.39 ± 0.04). V0's +0.56 bias in
  the band (it over-rates players whose role has shrunk) is gone with recency weighting.
- **N2 confirmed.** M2 beats M1 on band RMSE (9.789 vs 9.804, a small gap) and clearly on lineup points (+1.13 over
  M1, paired). The fitted half-lives are 3 games for minutes and 15 for the rate, as predicted: the minutes react
  within a week to a role change while the rate barely moves.
- **N3 rejected.** The fitted shrinkage is light (none on minutes, 100 pseudo-minutes on the rate) and switching it
  off changes October by 0.2 points (123.2 vs 123.0) and the season by 0.04; its real effect is the band bias (+0.09
  vs +0.26). It stays because it is in the fitted parameters, not because it earned its keep.
- **N4 confirmed.** Home 1.01 and away 0.99, back-to-back 1.02 (a small *rise*: the players who travel and play the
  second night are the ones a coach relies on; the sample conditions on playing). Band RMSE falls 0.5%, lineup points
  +0.16 ± 0.03 over M2. Small and real on the test season, so the factors ship.
- **N5 confirmed, with the pre-registered caveat.** Brier 0.143 vs 0.350 and +7.4 lineup points over the same
  expectation with A0. The number is an upper bound: history cannot separate a coach's-decision DNP from an injury
  ESPN would have listed, so part of A1's gain in this study is information that production gets from the tag
  instead. The direction is not in doubt (the league's play rate is 64%, and V0 says 100% for everyone), and the
  calibration is flat.
- **N6 confirmed for the expectation.** M3 gains 1.68 points per roster-day over V0, inside the predicted 1-3. V0's
  regret to the oracle is 29.5, most of it nightly variance no projection removes.

### Decision
**NBA daily projection v1 ships** (`fixtures/models/nba-v1.json`, version `nba-daily-v1`, `method: "minutes-rate"`,
with the context and appearance blocks), read by `dailyExpectation` in `packages/planner/src/nba/expected.ts` when a
fit is passed; `apps/worker` (`hawks-daily`) and `pnpm hawks:today` pass it, `--baseline` or no fit gives v0 back.
Live rules:
- `E[points | plays]` = EW minutes (half-life 3) × EW points per minute (half-life 15, 100 pseudo-minutes toward last
  season's rate when he played 10+ games and 200+ minutes, else the league's 0.718) × home/away × back-to-back ×
  (opponent's allowed points ÷ league)^0.96. Last season's games enter the EW sums at a quarter weight.
- `P(plays | game)`: ESPN tag → the injury factor as before (OUT/OFS 0, GTD 0.5, Kyle's choice, still untestable);
  no tag → the appearance rate over his team's last 3 completed games (1 pseudo-game at 64%), from the schedule and
  his box rows (`nbaAppearances`); a player with no games on either count → 1.
- No games on record → the depth-rank prior in points (28 / 16 / 6 / 2 minutes × 0.718).
Known limits, in order of what to check first on real game days:
1. A player returning untagged from a long absence has an appearance rate near 0.16 for his first game back and
   about 0.6 after one game played; the alert's note shows "P(plays) 0.16 from 3 team games" so Kyle can see it.
   Options if it bites: trust the tag's removal (P = 1 when ESPN listed him in the last 7 days and no longer does), or
   a floor. Kyle's call; nothing changes until a case appears.
2. The GTD factor stays 0.5; a season of ESPN snapshots lets it be fitted next summer.
3. Rookies and new signings run on the depth prior; ESPN's depth charts have history only from Sep 2026 too.

## Round 2 — minutes signals in the box scores, pre-registered (Oct 21, 2026, before the run)
Why: v1's minutes are a 3-game weighted mean. Three things the box scores say about tonight's minutes that a mean
over recent games does not: whether the coach started him last time, whether those recent minutes came in a blowout,
and whether he just came back from a long absence (teams restrict minutes for the first games back).

Same samples, same training/test split, same metrics and lineup study as round 1. Every candidate is M3 + A1 (the
live fit) with one change to the minutes part; parameters chosen on the training seasons.
- **R1 start-aware minutes**: two EW minute averages, one over games he started and one over games he did not, and
  tonight's prediction takes the average of the bucket of his *last* game (pooled when that bucket has under 2 games).
- **R2 blowout-weighted minutes**: a game decided by `blowoutMargin` or more points enters the EW minutes with weight
  `blowoutWeight` instead of 1 (grid: margin {15, 20} × weight {0.25, 0.5}). The rate part is untouched.
- **R3 return ramp**: when his team-game history shows an absence of `absence` ≥ 5 games followed by a run of 0, 1 or 2
  games played, minutes are multiplied by a fitted factor for that run length (mean actual/projected minutes on the
  training seasons, shrunk toward 1 with 20 pseudo-games). Tonight's run length is read from the appearance flags that
  A1 already uses.
- **R4 = all three**, with each parameter at its round value.

Hypotheses:
- N7. R1 lowers band RMSE: a change in starting role is the clearest minutes signal and a 3-game mean lags it by a
  game. Expected gain small (under 1% of band RMSE) but positive on the test season.
- N8. R2 is at most a wash: blowouts cut starters' minutes and inflate the bench's, but the 3-game half-life already
  forgets a game in a week. If it helps, the fitted weight is 0.5, not 0.25.
- N9. R3's factors come out below 1 for the first game back (≈ 0.8) and near 1 by the third; it lowers band RMSE
  mostly through the bias on returning players, and lineup points by a little (returning players are rarely the
  marginal starter).
- N10. R4 beats M3 + A1 on both band RMSE and lineup points, but by less than the sum of the parts.

Promotion rule: a change ships only if, on the 2026 test season, it beats the live fit (M3 + A1) on band RMSE **and**
on lineup points by at least twice the paired standard error. Changes that pass ship together as `nba-daily-v1.1`;
a change that fails stays documented and off (parameters absent from the fixture).

### Results and decision of round 2 (Oct 21, 2026; `pnpm backtest:nba:round2`, `docs/backtest/nba-v1.1.json`)
Training grid for R2 (band RMSE): live 9.905; margin 15 × weight 0.5 9.898 (best), 20 × 0.5 9.899, 15 × 0.25 9.913,
20 × 0.25 9.906. Return-ramp factors on the training seasons (n in brackets): first game back **0.948** (1,329),
second 1.023 (757), third 1.052 (542).

Test season 2026, every variant = live fit + one change; lineup differences are paired against the live fit:

| Variant | RMSE | band RMSE | band MAE | band bias | Lineup pts | vs live | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| live M3 + A1 (nba-daily-v1) | 8.686 | 9.743 | 7.709 | +0.15 | 126.66 | — | |
| R1 start-aware minutes | 8.722 | 9.784 | 7.761 | +0.33 | 126.58 | −0.080 ± 0.026 | fails |
| R2 blowout m15 w0.5 | 8.701 | 9.747 | 7.714 | +0.48 | 126.66 | +0.004 ± 0.019 | fails |
| **R3 return ramp** | 8.684 | **9.742** | 7.706 | +0.15 | 126.67 | **+0.012 ± 0.006** | passes |
| R4 all three | 8.731 | 9.788 | 7.756 | +0.62 | 126.60 | −0.053 ± 0.029 | fails |

- **N7 rejected.** Predicting from the start-status bucket is *worse* (band RMSE +0.4%, lineup −0.08): the bucket is a
  smaller sample of the same recent games, and a player who just moved into the starting five has one or two starts
  to go on. The pooled 3-game mean already carries the role change.
- **N8 confirmed.** Blowout weighting is a wash (+0.004 ± 0.019) and adds bias (+0.48): the 3-game half-life forgets
  a blowout fast enough on its own. Off.
- **N9 rejected in size, confirmed in sign.** The first game back costs 5% of the projected minutes, not 20%: NBA
  teams restrict minutes less than assumed, or the 3-game mean before the absence already sits below full minutes
  (the games before a long absence are often short ones). Games two and three run slightly *above* projection
  (1.02, 1.05), the EW mean having decayed toward the pre-absence games.
- **N10 rejected.** The combination is worse than the live fit because R1 drags it down.

**Decision: `nba-daily-v1.1` = v1 + the return ramp**, exactly as the rule says: it lowers band RMSE (9.742 vs 9.743)
and gains 0.012 ± 0.006 lineup points per roster-day, twice its standard error. The gain is real and negligible: about
two points over a season of 164 days. It ships because the rule was written before the run and it passed; it would not
have been worth building for its own sake. R1 and R2 stay off (no `byStart`, no blowout parameters in the fixture).
Where it shows: a player untagged by ESPN whose team-game history has 5+ missed games then 0-2 played gets his minutes
× 0.95 / 1.02 / 1.05 and the note says "game N back from a 5+ game absence".

## Rest-of-season values and trade grading (Oct 21, 2026; a decision layer, not a fitted forecast)
`nbaRestOfSeason` (`packages/planner/src/nba/ros.ts`): today's projection without the day's context, summed over the
team's remaining regular-season games, times P(plays) per game. P(plays): the appearance rate for an untagged player
(held for the season, a strong assumption for a deep-bench player), and for tags the **assumptions** in
`ROS_INJURY_ASSUMPTIONS`: OUT misses the next 5 team games, GTD half of today, OFS the season. They are not fitted
(ESPN's snapshots begin Sep 2026) and are flagged in every note. `gradeNbaTrade` (`trade.ts`, `pnpm hawks:trade`):
a team's value is its top 6 players by ROS in full plus the rest at 0.3 (`NBA_TRADE_WEIGHTS`); accept at +40 points of
lineup-weighted ROS, reject at −40, consider between, with the other side's delta named (a trade they lose 40+ on is
flagged as unlikely). Heuristic weights, documented so a study can replace them once graded days exist; the cap, the
CBA's trade rules, contracts, picks and age are outside the number.

## Matchup odds (Oct 21, 2026; a decision layer, not a fitted forecast)
`matchupOdds` (`packages/planner/src/nba/matchup.ts`, `pnpm hawks:matchup --their <opponent capture> [--days 2]`): for
each day of the period both sides' best legal lineup on expectation (the opponent is assumed to set his), each starter
plays with his P(plays) and scores Normal(projection, spread) truncated at 0, independent across players; 10,000 seeded
draws give P(win), the expected totals and their p10/p90. The spread is the player's own EW standard deviation of points
over his games played (`nbaPointsSd`, half-life 15), scaled to the projection; 0.45 × projection when he has under 3
games. Not validated against outcomes yet: the graded days will show whether the p10-p90 band covers the Hawks' actual
totals about 80% of the time, and that check belongs in the first review after go-live.

## Round 3 — validating the decision layers, pre-registered (Oct 21, 2026, before the run)
Two layers shipped above on assumptions that the box-score history can check. Same data and split as rounds 1-2; the
projection is the live fit (M3 + A1 for the day, no day context where production uses none). `pnpm backtest:nba:layers`.

**Study A — the matchup band and P(win).** On every other game day D of the test season, 100 pairs of synthetic
13-man rosters (drawn as in the lineup study) play a two-day matchup (D, D+1) as production would compute it on D:
both lineups set on D's expectation for both days (today's values held), each starter's P(plays) = A1, spread = his
own EW sd of points scaled to the projection (`nbaPointsSd`, 0.45 × projection under 3 games), 2,000 draws. Realized:
the same lineups' actual points over the two days (0 for a starter who did not play).
- Metrics: Brier of P(win) and its calibration by decile; coverage of the p10-p90 band for my total (target 0.80);
  mean absolute error of the expected total.
- Variants of the spread: **S1** the live rule; **S2** live × 1.25; **S3** live × 1.5; **S4** a flat 0.45 × projection
  for everyone; **S5** S1 plus a shared team-level shock (every starter's draw shifts by one common Normal with sd 10%
  of the lineup's expectation: players on one fantasy roster are not independent when a game is a blowout or the
  schedule is thin).
- Hypotheses: N11 — S1's band is too narrow (coverage under 0.75): the sum of independent player draws understates
  the two-day total's spread, mostly because P(plays) and the number of games are the big uncertainties. N12 — P(win)
  is well calibrated in the middle deciles and overconfident at the ends (Brier near 0.20). N13 — S5 beats S1 on
  coverage without hurting the Brier; S3 reaches 0.80 coverage but by inflating every player alike.
- Promotion: the variant with coverage closest to 0.80 among those within 0.005 of the best Brier replaces the live
  spread rule (`DEFAULT_SD_RATIO` / the scaling, and the shock if S5), as parameters in the fit's `matchup` block.

**Study B — P(plays) for the rest of the season.** The rest-of-season value holds the 3-game appearance rate for the
whole season. For every pool sample on D in the test season, the realized played share over his team's next 20 games
(from the box scores: absent = did not play) is the target. Candidates: **P1** the live A1 rate (3 games, 1 pseudo);
**P2** the 10-game share (1 pseudo); **P3** the 20-game share (1 pseudo); **P4** the league rate 0.64 for everyone;
**P5** half P1 + half P3. Metric: mean squared error against the realized share, overall and for players with an A1
rate above 0.8 (the ones a roster relies on).
- Hypotheses: N14 — P1 is too reactive for a 20-game horizon: P3 or P5 beats it on MSE. N15 — for players above 0.8,
  every rule lands within 0.01 MSE of each other: the question only matters for the bench.
- Promotion: the best candidate on overall MSE becomes the rest-of-season P(plays) for untagged players (`ros.ts`),
  with the daily lineup's P(plays) unchanged (A1 won its own study for tonight).

### Results and decision of round 3 (Oct 21, 2026; `pnpm backtest:nba:layers`, `docs/backtest/nba-layers.json`)
**Study A** (4,000 two-day matchups on the test season, 50 pairs on every other game day, 1,000 draws each):

| Spread | Brier of P(win) | p10-p90 coverage | MAE of my total |
| --- | --- | --- | --- |
| **S1 live (own sd, ships)** | 0.1778 | **79.2%** | 28.0 |
| S2 own sd × 1.25 | 0.1781 | 84.8% | 28.0 |
| S3 own sd × 1.5 | 0.1792 | 88.9% | 28.0 |
| S4 flat 0.45 × projection | 0.1778 | 82.1% | 28.0 |
| S5 own sd + 10% team shock | 0.1776 | 83.5% | 28.0 |

S1 calibration (predicted → actual win rate, n): 0.05 → 0.06 (325), 0.15 → 0.18 (372), 0.25 → 0.27 (382), 0.35 → 0.34
(379), 0.45 → 0.44 (436), 0.55 → 0.54 (488), 0.65 → 0.69 (463), 0.75 → 0.73 (393), 0.85 → 0.85 (399), 0.95 → 0.92 (363).
- **N11 rejected.** The live band covers 79.2% of realized totals, as close to 80% as the study can tell; the sum of
  independent player draws is not too narrow at the two-day horizon.
- **N12 half right.** Brier 0.178 (better than the 0.20 guessed) and the calibration is flat across every decile; the
  ends are not overconfident (0.05 → 0.06, 0.95 → 0.92).
- **N13 rejected.** The shock and the inflations all widen the band past 80% with no Brier gain worth the name.
- **Decision: the live spread rule stays.** No `matchup` block in the fixture (the field exists, empty).

**Study B** (33,273 pool samples on the test season with 10+ team games ahead; target = played share over the next 20):

| Rule | MSE | bias | MSE, A1 > 0.8 (n 17,849) |
| --- | --- | --- | --- |
| P1 live A1 (3 games) | 0.0790 | +0.008 | 0.0587 |
| P2 10-game share | 0.0751 | +0.015 | 0.0604 |
| P3 20-game share | 0.0705 | +0.017 | 0.0607 |
| P4 league rate | 0.0899 | −0.032 | 0.0765 |
| **P5 half P1 + half P3 (ships)** | **0.0633** | +0.012 | **0.0520** |

- **N14 confirmed.** The 3-game rate is too reactive for a 20-game horizon; the 20-game share beats it, and the blend
  beats both (recent form and the longer role each carry something the other misses).
- **N15 confirmed in spirit.** Among players A1 rates above 0.8 the rules sit within 0.009 MSE of each other, except the
  league rate; the blend still wins there.
- **Decision: `nba-daily-v1.2`** = v1.1 + `rosPlay: { games: [3, 20], shrinkGames: 1, weights: [0.5, 0.5] }`, read by
  `rosPlayRate` in the rest-of-season layer only. Tonight's P(plays) stays A1, as pre-registered.

## Round 3 C — the first game back, pre-registered (Oct 22, 2026, before the run)
The known limit of A1: a player back from a long absence starts near P(plays) 0.16 for his first game. Study C asks
what history says. Samples: pool samples on the test season whose appearance flags end in an absence of 5+ team games
(`returnRun(flags, 5) === 0`: he is still on the team's recent active list and the team plays tonight), split by the
absence length (5-9, 10-19, 20+ games), and separately the samples with a run of 1 and 2 games back. Metric: realized
play rate against A1's mean prediction in each bucket. Caveat as for A1: history cannot separate the players ESPN
would have tagged OUT (production never asks A1 about them) from the untagged, so the realized rate here is a floor
for the untagged subset's true rate, not an estimate of it.
- N16. The realized first-game-back rate is well above A1's prediction (≥ 0.25 against ≈ 0.16): some of the players
  who resurface after a long absence are starters returning, and A1 cannot tell them from the deep bench.
- N17. The gap matters: 5-9 games (rest, minor injuries) return at a higher rate than 20+ (serious injuries, often
  still tagged in production).
- Promotion: if N16 holds (realized ≥ 0.25 and A1 under by ≥ 0.08), the untagged first-game-back P(plays) becomes
  `max(A1, floor)` with the floor = the realized rate rounded down to 0.05, as `fit.params.returnFloor`; it applies to
  tonight's lineup only and only to players ESPN does not list.

### Results and decision of round 3 C (Oct 22, 2026; `pnpm backtest:nba:layers --skip-matchups`, `docs/backtest/nba-layers.json` → studyC)

| Bucket (test season 2026) | n | realized play rate | A1's mean |
| --- | --- | --- | --- |
| first game back, all | 5,354 | **0.127** | 0.160 |
| first game back, absent 5-9 | 3,402 | 0.112 | 0.160 |
| first game back, absent 10-19 | 1,403 | 0.180 | 0.160 |
| first game back, absent 20+ | 549 | 0.082 | 0.160 |
| second game back | 676 | **0.615** | 0.410 |
| third game back | 414 | 0.708 | 0.660 |

- **N16 rejected.** A player who resurfaces on the active list after 5+ missed team games plays that night 12.7% of
  the time, *below* A1's 16%. The pool is mostly deep-bench players who were inactive and stay inactive; the returning
  starters are too few to lift the rate. No floor ships; A1's low first-night number is right on history.
- **N17 rejected in shape.** 10-19 games out return at the highest rate (0.18); 5-9 (0.11) and 20+ (0.08) lower. A
  short gap is more often a rotation player who fell out of it than a resting starter.
- **Not pre-registered, worth a study**: once he has played one game back, he plays the next at 0.62 against A1's 0.41
  (A1 still carries the absence in its 3-game window). A "returned" rule (one game played after a long gap → P(plays)
  from that game on) would be the candidate; it needs its own pre-registration and a lineup-points check, since those
  players are rarely the marginal starter.
- **Decision: no change.** The returning-player caveat is closed by data for the first night (A1 stands); the second
  night is the open follow-up.

## Round 3 D — the "returned" rule, pre-registered (Oct 22, 2026, before the run)
From C: a player who has played one game after an absence of 5+ team games plays the next at 0.62 while A1 says 0.41
(the absence still sits in its 3-game window). Candidate: for an untagged player whose flags show an absence of 5+
followed by `run` = 1 or 2 games played, tonight's P(plays) = max(A1, rate[run]) with rate[run] fitted on the training
seasons (realized play rate in that bucket, 10 pseudo-games toward A1's mean). Everyone else unchanged.
- Metrics (test season): Brier of P(plays) on the returned samples (run 1 and 2) and overall; the lineup study's
  realized points (300 rosters a day) for live A1 vs A1 + returned.
- N18. The fitted rates come out near 0.60 (run 1) and 0.70 (run 2) and the rule lowers the returned-sample Brier by
  at least 0.02 without moving the overall Brier by more than 0.001.
- N19. Lineup points do not change measurably (within 2 SE of zero): the returned players are rarely the marginal
  starter, so the rule is about the number being right, not about the lineup.
- Promotion: ships as `fit.params.returnedPlay` if the returned-sample Brier improves by ≥ 0.02 and lineup points are
  not worse by more than 2 SE. Tonight's lineup only; the rest-of-season rule (`rosPlay`) is unchanged.

### Results and decision of round 3 D (Oct 22, 2026; `pnpm backtest:nba:returned`, `docs/backtest/nba-returned.json`)
Training rates (realized, 10 pseudo-games toward A1's mean): second game back **0.552** (n 1,368), third **0.723**
(n 749). Test season, 1,090 returned samples:

| Variant | Brier, all | Brier, returned | Lineup pts | vs live |
| --- | --- | --- | --- | --- |
| live M3 + A1 | 0.1427 | 0.2523 | 126.67 | — |
| **M3 + A1 + returned (ships)** | 0.1420 | **0.2279** | 126.79 | **+0.118 ± 0.012** |

- **N18 confirmed.** Rates 0.55 / 0.72 against the guessed 0.60 / 0.70; the returned Brier falls by 0.024 (the 0.02
  bar) and the overall Brier by 0.0007.
- **N19 rejected, pleasantly.** Lineup points rise by 0.12 per roster-day, ten standard errors: a player one game into
  a return is more often the marginal starter than assumed, and A1 was benching him.
- **Decision: `nba-daily-v1.3`** = v1.2 + `returnedPlay: { absence: 5, rates: [0, 0.552, 0.723] }`, read by
  `tonightPlayRate` for untagged players in tonight's lineup (`dailyExpectation`), and by the backtest's returned
  variant. The rest-of-season rule and the first-night-back number are unchanged.

## Round 4 — vacated minutes, pre-registered (Oct 22, 2026, before the run)
When a rotation teammate is out, the others play more. v1.3's minutes know nothing about tonight's teammates. Candidate
**V**: minutes' = minutes × (1 + β × vacated / present), capped at 42, where for the player's team tonight
- a rotation player is one whose projected minutes (the same EW minutes the model uses) are 20 or more,
- `vacated` = the projected minutes of rotation teammates who **missed the team's previous game too** (their last
  appearance flag is false): known before tip-off from the box scores alone, so no hindsight. A teammate out for the
  first time tonight is not counted, even though production would often see his OUT tag; production adds the
  ESPN-tagged OUT rotation players on top (a superset, documented),
- `present` = the projected minutes of the rotation players not counted as vacated (himself included).
Grid on the training seasons: β ∈ {0.25, 0.5, 0.75, 1.0}; the rate part untouched; everything else = the live fit.
- N20. β fits between 0.5 and 1.0 (vacated minutes are mostly redistributed, not lost to deeper bench players) and the
  variant lowers band RMSE by at least 0.5%.
- N21. Lineup points rise by 0.2 or more per roster-day: the marginal starter is exactly the player whose minutes jump
  when a teammate sits.
- Promotion: ships (as `fit.params.vacated`, `nba-daily-v1.4`) if band RMSE improves and lineup points gain at least
  twice their standard error on the test season. Caveat on the record: the study counts only absences that are already
  one game old; production's tag-based superset is untested until a season of snapshots exists.

### Results and decision of round 4 (Oct 22, 2026; `pnpm backtest:nba:vacated`, `docs/backtest/nba-vacated.json`)
Training band RMSE: live 9.905; β = 0.25 → 9.956, 0.5 → 10.214, 0.75 → 10.513, 1.0 → 10.803. Every β is worse, and
monotonically so. Test season with the least-bad β = 0.25: band RMSE 9.830 vs 9.742, band bias +1.48 vs +0.15, lineup
126.79 vs 126.74 (+0.04 ± 0.03).
- **N20 rejected.** No β helps; the bias says why: the 3-game minutes mean already carries the redistribution. A
  teammate who missed the previous game left his minutes to the others *in that game*, and that game is the heaviest
  in the EW window, so the boost counts the same minutes twice.
- **N21 rejected.** Lineup points do not move.
- **Decision: no change.** `fit.params.vacated` stays absent; the model code accepts the block but nothing sets it. A
  version of this idea that could still work is the *first* absence (the teammate out tonight for the first time,
  known only from ESPN's OUT tag), which the 3-game mean cannot have seen; it needs a season of snapshots to test.

## Round 5 — the rest of the season after a return, pre-registered (Oct 29, 2026, before the run)
Kyle's pick (Oct 29): the queue's "second night back" was answered by round 3 D; its open half is the rest-of-season
layer, which round 3 D left unchanged. `rosPlayRate` (round 3 B: half the 3-game and half the 20-game played share)
reads the same 20 team-game flags as tonight's rule, so a player back from an absence carries the missed games in his
20-game share for up to 15 more games: his rest-of-season value (the trade grade, the league map, the free-agent
lists, the contracts board) is held down after he is back. Same seasons and split as rounds 1-4 (train 2024-2025,
test 2026), same samples and target as round 3 B. `pnpm backtest:nba:ros-return`.

- **Returned sample**: a pool sample whose 20 appearance flags hold a run of 5 or more missed team games (the latest
  such run) followed by `g` ≥ 1 team games (the first of them played, by construction; `g` ≤ 15). The first game back
  (`g` = 0) is not one: nothing says yet that he is back.
- **Target** (as 3 B): his realized played share over the team's next 20 games, tonight included; samples with 10 or
  more of them left.
- **Candidates** (all for returned samples only; everyone else keeps the live rule):
  - **L** the live rule: half A1 (3 games) + half the 20-game share, 1 pseudo-game each toward the league rate.
  - **R1 after the absence**: the same rule on the flags after the absence only (each part over at most its own
    window). No parameters.
  - **R2 fitted lift**: max(L, rate[b]) with `b` the bucket of `g` (1, 2, 3-5, 6-10, 11-15) and rate[b] the realized
    share in that bucket on the training seasons, shrunk with 10 pseudo-samples toward L's mean there.
  - **C\*** = R1 or R2, whichever has the lower returned-sample MSE on the training seasons; only C\* is scored on the
    test season against L.
- **Metrics** (test season): MSE and bias on the returned samples; MSE on all samples (the rule moves only the
  returned ones); MSE on the **returned rotation players**, the returned samples whose flags before the absence (3 or
  more of them) were played at 0.8 or more: the starters back from an injury, the ones a trade is about.
- Hypotheses:
  - N22. L runs low on returned samples by 0.08 or more (realized minus predicted), most at `g` = 1-2.
  - N23. R2 beats R1 on the training seasons: R1 overrates the deep-bench "returns" (one garbage-time game after a
    long run of DNPs reads as a 0.8 player).
  - N24. C\* lowers the returned-sample MSE by 15% or more on the test season, the rotation players most.
- **Promotion**: C\* ships as `fit.params.rosReturned` (`nba-daily-v1.4`), read by `rosPlayRate` only, if on the
  test season the returned-sample MSE falls by 10% or more against L, the all-sample MSE does not rise, and the
  rotation players' MSE does not rise. Tonight's P(plays) (A1 + the returned rule) is unchanged either way.
- Out of scope, on the record: a player still out. While he is tagged OUT his flags fill with misses, and after the
  assumed 5 missed games (`ROS_INJURY_ASSUMPTIONS`) the healthy rate is the depressed one; the tags have no history
  before Sep 2026, so that case waits for a season of snapshots.

### Results and decision of round 5 (Oct 29, 2026; `pnpm backtest:nba:ros-return`, `docs/backtest/nba-ros-return.json`)
Training seasons (75,565 samples, 14,003 returned, 3,101 of them rotation players): R2's rates 0.480 / 0.481 / 0.485 /
0.552 / 0.612 for 1 / 2 / 3-5 / 6-10 / 11-15 games since the absence.

| Training 2024-2025 | MSE, returned | bias, returned | MSE, rotation | bias, rotation | MSE, all |
| --- | --- | --- | --- | --- | --- |
| L live | **0.0693** | −0.024 | 0.0772 | −0.071 | **0.06332** |
| R1 after the absence | 0.1039 | +0.157 | 0.0799 | +0.085 | 0.06974 |
| R2 fitted lift (C\*) | 0.0817 | +0.067 | 0.0740 | −0.045 | 0.06561 |

Test season 2026 (33,273 samples, 6,488 returned, 1,603 rotation), C\* against L once:

| Test 2026 | MSE, returned | bias, returned | MSE, rotation | bias, rotation | MSE, all |
| --- | --- | --- | --- | --- | --- |
| **L live (stays)** | **0.0738** | −0.056 | 0.0726 | −0.079 | **0.06334** |
| C\* = R2 | 0.0776 | +0.017 | 0.0703 | −0.055 | 0.06408 |

By games since the absence (test; realized share, L, C\*): 1 → 0.542, 0.381, 0.487 (n 574); 2 → 0.544, 0.463, 0.527
(558); 3-5 → 0.547, 0.512, 0.583 (1,645); 6-10 → 0.614, 0.560, 0.635 (2,106); 11-15 → 0.669, 0.635, 0.699 (1,605).
- **N22 rejected overall, true in two places.** L runs low on returned samples by only 0.024 (train) / 0.056 (test),
  not 0.08. It is 0.11-0.16 low on the first game since the absence, and 0.07-0.08 low on the rotation players on both
  sample sets: the starters back from an injury are the ones it undervalues; the deep bench, most of the returned pool,
  it gets right.
- **N23 confirmed.** R1 overrates the returns badly (+0.157): one game after a long run of DNPs is not a rotation player.
- **N24 rejected.** C\* raises the returned-sample MSE by 5.1% on the test season (the bar was −10%) and the all-sample
  MSE with it; the max() lifts every low-rated player in a bucket to the bucket's mean, and most of them stay low. Only
  the rotation players improve (0.0726 → 0.0703, −3%).
- **Decision: no change.** `nba-daily-v1.3` stays; `fit.params.rosReturned` stays absent (the model code accepts the
  block, `lastAbsence` / `rosBlendRate` / `rosPlayRate`, but nothing sets it).
- **Not pre-registered, worth a study:** the rotation players' −0.08 held on both sample sets. A rule for them alone
  (returned, played 0.8 or more before the absence → the share before it, shrunk) would touch about 1 in 4 returned
  samples and none of the deep bench; it needs its own pre-registration, with the rotation MSE as the gate.

## Round 6 — the starters back from an injury, pre-registered (Oct 29, 2026, before the run)
Kyle's pick (Oct 29, "start round 6"): round 5's one finding that held on both sample sets. A **returned rotation
player** (round 5's subset, unchanged): a pool sample whose 20 appearance flags hold a run of 5 or more missed team
games (the latest such run, `lastAbsence`) followed by `g` ≥ 1 team games, with 3 or more flags before the run played
at 0.8 or more. The live rule L (half the 3-game + half the 20-game share) charges him the games he missed and runs
0.071 (train 2024-2025, n 3,101) and 0.079 (test 2026, n 1,603) low on them: a starter back from an injury is
undervalued in every rest-of-season number (the trade grade, the league map, the free-agent lists, the contracts
board). Round 5's rules touched every returned sample and lifted the deep bench with him; this round touches the
rotation subset only, about 1 in 4 returned samples, and no one else. Same seasons, split, samples and target as
round 5 (`rosReturnSamples`: realized played share over the team's next 20 games, tonight included, 10 or more of
them on record). `pnpm backtest:nba:ros-rotation`.

- **Candidates** (for returned rotation samples only; every other sample keeps L, so the all-sample and returned-sample
  MSE move only through this subset). `S` = the played share of his flags before the absence (3 or more of them, 0.8
  or more by the definition):
  - **B1 before-share blend**: (1 − w) × L + w × S, one weight w on the grid 0.05, 0.10, …, 1.00 fitted on the
    training seasons (lowest rotation MSE).
  - **B2 offset by games since**: min(1, L + δ[b]), `b` round 5's bucket of `g` (1, 2, 3-5, 6-10, 11-15) and δ[b] the
    training seasons' mean of realized − L in that bucket, shrunk with 10 pseudo-samples toward 0.
  - **B3 rotation lift**: max(L, rate[b]), round 5's R2 refitted on the rotation samples alone (the realized share in
    each bucket, 10 pseudo-samples toward L's mean there).
  - **C\*** = the candidate with the lowest rotation MSE on the training seasons; only C\* is scored on the test season
    against L, once.
- **Metrics** (test season): MSE and bias on the returned rotation samples; the paired gain (L's squared error minus
  C\*'s, per sample) with its standard error **clustered by player** (a player's samples on consecutive days are not
  independent; about 1,600 samples are far fewer returns); MSE on all returned samples and on all samples; realized
  share against L and C\* by bucket.
- Hypotheses:
  - N25. B1's weight lands between 0.3 and 0.7: the share before the absence carries his role, but an absence also
    predicts more of them, so S alone overshoots (as R1 did, +0.085 on the rotation).
  - N26. B1 is C\*: S separates the starter from the 0.8 fringe player, which neither bucket rule can see.
  - N27. C\* clears the gate below on the test season.
  - N28 (described, not gated). The realized share of the rotation samples is flat across the buckets (within 0.10 from
    1 to 11-15 games since): for a starter the return is real from the first game, unlike the deep bench's.
- **Promotion**: C\* ships as `fit.params.rosRotation` (`nba-daily-v1.4`), read by `rosPlayRate` only, if on the test
  season the rotation MSE falls by **5% or more** against L **and** the paired gain is more than **2 clustered
  standard errors** above zero (the returned and all-sample MSE then cannot rise, the rule touching only this subset;
  checked anyway). The bar is lower than round 5's 10% on purpose: L's bias alone is 0.079² ≈ 0.0062 of the rotation
  MSE 0.0726, so removing it entirely is worth about 8.6%; a rule that reaches 5% has removed most of it. Tonight's
  P(plays) (A1 + the returned rule) is unchanged either way, and `rosReturned` stays absent.
- Out of scope, as in round 5: a player still out (his tag, not his flags, sets his number until a season of ESPN
  snapshots exists) and the first game back (`g` = 0: nothing says yet that he is back).

### Results and decision of round 6 (Oct 29, 2026; `pnpm backtest:nba:ros-rotation`, `docs/backtest/nba-ros-rotation.json`)
Training seasons (75,565 samples, 3,101 returned rotation samples): B1's weight **0.25** (grid MSE 0.0741 at 0.05,
0.0686 at 0.25, 0.0767 at 0.5, 0.1430 at 1); B2's offsets **0.218 / 0.115 / 0.042 / 0.044 / 0.008** and B3's rates
0.694 / 0.691 / 0.694 / 0.699 / 0.709 for 1 / 2 / 3-5 / 6-10 / 11-15 games since the absence.

| Training 2024-2025 | MSE, rotation | bias, rotation | MSE, returned | MSE, all |
| --- | --- | --- | --- | --- |
| L live | 0.0772 | −0.071 | 0.0693 | 0.06332 |
| B1 before-share blend (w 0.25) | 0.0686 | +0.012 | 0.0674 | 0.06297 |
| **B2 offset by games since (C\*)** | **0.0685** | −0.001 | 0.0674 | 0.06296 |
| B3 rotation lift | 0.0758 | +0.029 | 0.0690 | 0.06326 |

Test season 2026 (33,273 samples, 6,488 returned, 1,603 rotation from 216 players), C\* against L once:

| Test 2026 | MSE, rotation | bias, rotation | MSE, returned | MSE, all |
| --- | --- | --- | --- | --- |
| L live | 0.0726 | −0.079 | 0.0738 | 0.06334 |
| **C\* = B2 (ships)** | **0.0623** | −0.011 | **0.0713** | **0.06285** |

Paired gain (L's squared error − C\*'s): **0.01036 ± 0.00206**, clustered by player (CR1, 216 players), **z 5.03**.
By games since the absence (test; realized share, L, C\*): 1 → 0.724, 0.475, 0.693 (n 176); 2 → 0.713, 0.579, 0.694
(179); 3-5 → 0.701, 0.654, 0.696 (556); 6-10 → 0.706, 0.656, 0.700 (607); 11-15 → 0.757, 0.721, 0.729 (85).
- **N25 rejected, narrowly.** B1's weight is 0.25, below the 0.3-0.7 guessed: the share before the absence (0.8 or
  more, most of them 1.0) says less about the next 20 games than expected; these players play about 0.70 of them.
- **N26 rejected by a hair.** B2 0.0685 against B1 0.0686 on the training seasons: the two are equal there, and the
  pre-registered rule (the lowest) picks B2. B1 was not scored on the test season, as pre-registered.
- **N27 confirmed.** The rotation MSE falls 14.3% (the bar was 5%), 5 clustered standard errors above zero; the
  returned-sample MSE falls 3.4% and the all-sample MSE 0.8%, through this subset alone.
- **N28 confirmed.** The realized share is flat by games since: 0.69-0.71 on the training seasons, 0.70-0.76 on the test
  season. A starter's return is real from his first game; the live rule had him at 0.48 then.
- **On the record:** the pre-registration put a bias-only fix at about 8.6% of the rotation MSE, from the overall bias.
  The bias sits mostly in the first two games back (0.22 and 0.12 on the training seasons), so a fix by bucket removes
  more squared error than the overall mean shows. That was an arithmetic slip in the reasoning for the bar, not a
  change to the gate, which stayed 5%.
- **Decision: `nba-daily-v1.4`** = v1.3 + `rosRotation: { absence: 5, minBefore: 3, share: 0.8, rule: "offset",
  buckets: [1, 2, 5, 10, 15], values: [0.218, 0.115, 0.042, 0.044, 0.008] }`, read by `rosPlayRate` only (with
  `returnedRotation`), so every rest-of-season value (the trade grades, the league map and its ideas, the free-agent
  lists) counts a starter back from an injury at about 0.69 of the remaining games, not 0.48. Tonight's P(plays) is
  unchanged; `rosReturned` stays absent. Re-running round 5 or 6 now uses v1.4 as the live rule.
