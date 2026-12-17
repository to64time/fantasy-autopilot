# Pre-registration: pitching matchups v1 (a start's opponent, park and home or away)

Written Wed Dec 16 2026, about 7:30 PM PST, committed and pushed before `studies/pitching_matchups_v1.py` is run on
any test season. Nothing below changes after the run; anything learned goes into a new study.

## Why
Kyle (Dec 16 2026, on the coordinator's list of six baseball builds): "lets do all of them. take your time and build
them correct". Item 3: "Plan pitching starts in season. Find two-start weeks and streaming arms, built on the new pitch
data. It would plug into the lineups autopilot." The coordinator's brief: backtest the matchup adjustment before
relying on it.

The AAA league plays one- and two-day matchups (Mon/Tue, Wed/Thu, Fri, Sat, Sun: CBA "Regular Season Schedule") with
daily lineups of two SP (one on FODS's Lineup page, a question for Justin) and four RP slots, so the in-season planner
decides which starts fill each day's slots and which free-agent starters add starts. Today the lineup values a start
at the pitcher's projected points per start, whoever the opponent and wherever the game. This study asks whether a
start's context changes what it scores in this league's points, out of sample, enough to plan on.

## Data
- **Starts**: every MLB regular-season start 2015-2026, from MLB's day lines (Stats API `byDateRange` for one day, every
  pitcher, the fields in `starts.DAY_FIELDS`; the "backfill" kind Kyle's data card of Dec 10 2026 allowed): a pitcher
  with `gamesStarted` 1 on a day. Joined to the pitch store (`/mnt/project-files/mlb-pitches`, docs/MLB-PITCHES.md):
  the start's game is the one in which he threw his side's first pitch that day; that gives the game, the opponent,
  home or away and his hand. A start with no such game, or two on one day, is dropped and counted. Venue: MLB's
  season schedule (one request a season, `starts.season_games`), by game.
- **Points**: FODS's rule reading (`leagues/baseball/ruleset.v1.json`, `scoring.py`) of the start's line: innings
  (outs / 3), strikeouts, quality start (18+ outs and 3 or fewer earned runs), game started, complete game, shutout,
  no-hitter (complete game, no hits), perfect game (complete game, batters faced = outs), pickoffs, hit batters,
  walks (MLB's count, intentional ones included), wild pitches, balks, earned runs, home runs; saves, holds, blown
  saves and inherited runners stranded as the line has them (zero for nearly every start).
- **Target seasons**: 2016-2019 and 2021-2026 (2020's 60 games are not a target; its starts and plate appearances do
  count in the inputs of 2021). **Test seasons**: 2024, 2025, 2026, rolling origin: each is predicted by models fit
  on the target seasons before it (2016-2019 and 2021 up to the season before).

## The pitcher's own expectation E (all arms share it)
As of the start's day (starts before that day only). For the pitcher: n_c starts this season with mean points m_c;
n_1, m_1 last season; n_2, m_2 the season before. μ = the mean points of every start last season.

    E = (n_c m_c + a_1 n_1 m_1 + a_2 n_2 m_2 + k μ) / (n_c + a_1 n_1 + a_2 n_2 + k)

and, for a pitcher with no start in the three seasons, μ_new = the mean points of such starts in the training
seasons. a_1 ∈ {0.4, 0.6, 0.8, 1.0}, a_2 ∈ {0, 0.2, 0.4}, k ∈ {4, 8, 12, 16, 24}: the combination with the lowest RMSE
of E on the fold's training starts. E stands in for the projection's points per start that the planner uses; the
study measures what the context adds on top of a pitcher estimate, not the estimate itself.

## Context features (as of the start's day: plate appearances before that day only)
Plate appearances are the pitch store's rows with a plate-appearance event (`truncated_pa` left out), counted as PA,
K (`strikeout`, `strikeout_double_play`), uBB (`walk`), IBB (`intent_walk`), HBP (`hit_by_pitch`), 1B, 2B, 3B, HR,
SF (`sac_fly`, `sac_fly_double_play`), SH (`sac_bunt`, `sac_bunt_double_play`), CI (`catcher_interf`). Two
statistics, with fixed weights so the planner can compute them from MLB's team totals in season:

    wOBA = (0.69 uBB + 0.72 HBP + 0.88 1B + 1.25 2B + 1.58 3B + 2.03 HR) / (PA - IBB - SH - CI)
    K    = K / PA

- **Opponent offense against the starter's hand** (the batting club T, pitchers throwing h), for s in {wOBA, K}:
  counts = T's plate appearances this season before the day + 0.3 × last season's. The league's rates L_s and L_s,h
  come from the same windows over every club. With n the weighted denominator:
  `r_all = (n · rate_T / L_s + k_s) / (n + k_s)`, k_wOBA = 1,500, k_K = 800;
  `r_h = (n_h · rate_T,h / L_s,h + 600 · r_all) / (n_h + 600)`; feature `opp_s = r_h - 1`.
- **Park** (the game's venue), for s in {wOBA, K}: over the three seasons before (S-3 to S-1), every plate
  appearance at the venue against those of its main home club's road games in the same seasons (the main home club:
  the club with the most home games there that season); `raw = rate_venue / rate_road`;
  `pf = 1 + (raw - 1) · n / (n + 12,000)` with n the plate appearances at the venue; a venue with no games in the
  window is 1. Feature `park_s = pf - 1`.
- **Home**: 1 when the pitcher's club is the home side, else 0, entered as `home - 0.5`.

## Arms (ordinary least squares on the fold's training starts, y = the start's points)
- **B0**: `y = α + β E`
- **M1**: B0 + `park_wOBA`, `park_K`, `home - 0.5`
- **M2**: M1 + `opp_wOBA`, `opp_K`

## Metrics (each test season and pooled)
- **Primary**: RMSE of the start's points.
- **Paired**: ΔMSE = MSE(B0) - MSE(arm), its standard error by a bootstrap over days (1,000 resamples, seed 20261217).
- **Secondary**: MAE; Spearman of prediction and points; calibration (mean predicted and actual points by decile of
  the arm's context term, arm - B0); **same-day picks**: on each day, every pair of starts that the arm and B0 order
  differently: the points of the arm's pick less B0's, averaged over such pairs; the same over pairs where both
  starters' E is below that day's median (the streaming class).

## Decision rule
- **M2** is adopted when, against B0: pooled ΔMSE > 2 SE, RMSE lower in at least 2 of the 3 test seasons, and the
  pooled same-day picks average above 0.
- Else **M1**, by the same three conditions.
- Else **no context term**: the planner shows each start's opponent and park, and values every start at the
  pitcher's own points per start.
- An adopted arm is refit on every target season 2016-2026 (without 2020) for use (`mlb/models/pitching-matchups.json`,
  exported to the planner's fixture). The planner adds the arm's context terms (γ · x, the features centered as
  above) to the projection's points per start; α and β stay with the study's stand-in E.

## Secondary measurement (no decision): projected starts
The planner fills the days past MLB's announced probables with a rotation projection. For each test season, each club
and each day, from the starts before that day: the rotation is the club's five most recent distinct starters (within
its last 15 games); its next games go in turn to the member whose last start is oldest, skipping a member for a game
less than 4 days after his last start (he moves up to the next game); a doubleheader's games count as two. Measured:
the share of projected starts that happen, by games ahead (1-10) and days ahead (1-8); and, from MLB's season schedule
as it stands now, the share of games whose announced probable threw his side's first pitch. The planner weights a
projected start by the hit rate at its days ahead (2024-2026), and an announced one by the probable's rate.

## Checks before the test is read
- At least 99% of the day lines' starts join to a game in the pitch store, each season.
- Each club's 2025 plate appearances, strikeouts and home runs in the pitch store are within 1% of MLB's own team
  totals (Stats API team hitting, 2025).
- The points scored here equal `scoring.py`'s for the same line (`fixtures/mlb/scoring-golden.json` keeps it equal to
  `@fa/scoring`).
