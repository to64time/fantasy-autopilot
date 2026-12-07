# G League player rating — deep dive (pre-registered)

Kyle, Dec 6 2026: "i want you to create a model to rate each player", then on the card **"Full backtested model
first"**: no rating is shown or used until it beats a simple baseline on past G League classes. Same rule as every model
here (CLAUDE.md → Models): sources, outcome, baseline and gates are written down and committed before the run, and
nothing below changes after it.

## Why
`planGleague` ranks free agents by the dynasty model's compete-season value times a youth bonus. For most G League
players that value is close to zero (few or no NBA games), so the ranking is mostly age. The rating should say which
G League players are likely to become real NBA players, because those are the ones worth a two-way spot, Bird rights
and, in the top tier, the $25k must-have cap (`front-office.json` `gLeague.mustHave`).

## Question
Given what is known at the end of a G League season, which players have an NBA rotation season in the next three
seasons? Does a model that uses G League production beat age plus draft slot?

## Data (the source waits on Kyle's pick, Dec 6)
**Kyle's pick, Dec 6: "ESPN, pulled once from your PC"** (he accepts ESPN's terms for this personal use):
`pnpm gleague:history` → `fixtures/ingest/nba/gleague-espn-player-seasons.csv` and the json beside it
(docs/NBA-DATA-SOURCES.md → ESPN G League history). The rules below are unchanged by the pick.
- **G League seasons:** per player-season: games, minutes, points, rebounds, assists, steals, blocks, turnovers, field
  goals and free throws made and attempted, threes. Source options and terms: `docs/NBA-DATA-SOURCES.md`. NBA.com and
  stats.gleague.nba.com are out (their terms ban fantasy use). Sports Reference is out (its data-use page bars
  scrapers and "prompting, or instructing artificial intelligence models"). ESPN (`nba-development`) is grey, under the
  same Disney terms Kyle accepted for his personal use, and is refused from cloud containers.
- **NBA outcomes:** sportsdataverse `espn_nba_player_boxscores` (CC BY, already allowed), seasons 2015-16 to 2025-26 (those before 2018-19 only for the left-out rule below).
- **Draft slot:** `fixtures/ingest/nba/drafts-wikipedia.csv` (undrafted = no slot).
- **Age:** date of birth from the G League source; a player with none is left out and counted.
- **Matching:** the G League player to the NBA box scores by ESPN athlete id where the source has it, else by the
  unique same-name player whose games fall in the window; a namesake conflict is left out and counted, never guessed.

## Sample
- **Unit:** one G League player-season with at least 10 games, seasons 2018-19 to 2022-23 (2020-21 is the bubble season,
  kept and flagged). A player is in the sample for each such season.
- **Left out:** players who already had an NBA rotation season (defined below) before or in that season; they are not
  prospects.
- **Build seasons:** 2018-19 to 2020-21 (ESPN starts at 2018-19; changed Dec 6 before any data was read, the split picked on the card: "Learn 2018-21, test 2021-23"). **Test seasons:** 2021-22 and 2022-23 (their three-season windows close with
  2025-26). Nothing from the test seasons is used to choose anything.

## Outcome
- **Hit (primary):** in any of the three NBA seasons after the G League season, at least 40 games and at least 15
  minutes a game.
- **Reported, not gated:** the player's Hawks fantasy points (league scoring, `leagues/hawks/ruleset.v1.json`) summed
  over those three seasons.

## Arms
- **B, the baseline:** logistic regression on age at Dec 31 of the season, drafted (yes/no) and log draft slot.
- **R, the rating:** logistic regression with an L2 penalty on B's inputs plus G League per-36 points, rebounds,
  assists, steals, blocks and turnovers, true shooting %, minutes a game, and NBA games played before the season.
  Inputs standardized on the build seasons. The penalty is picked from {0.01, 0.03, 0.1, 0.3, 1, 3, 10} by
  leave-one-season-out log loss on the build seasons only.
- Both are refit on all build seasons and scored once on the test seasons. Deterministic (no random starts); the
  bootstrap uses seed 20261206.

## Gates (test seasons; all must pass)
- **G1:** R's log loss is below B's by more than one bootstrap SE of the paired difference (1,000 resamples of players).
- **G2:** R's AUC is at least B's.
- **G3:** in each test season, R's top 15 (by predicted chance) holds at least as many hits as B's top 15.
- Reported beside, not gated: calibration by decile of R's predicted chance with each decile's hit rate and mean
  Hawks points over the three seasons (the "tiers" before any tier exists), and the build seasons' cross-validated
  numbers.

## How it is computed (written Dec 6 with the code, before any data was read)
- Code: `@fa/backtest` `gleague-rating.ts` (`GR_STUDY`, `buildGrSamples`, `evaluateGr`), the tool
  `tools/backtest-gleague-rating.ts` (`pnpm backtest:gleague-rating`; without `--record` the data checks only: rows,
  each rule's left-out count, samples per season, no outcome read; `--record` is the one scored run, written to
  `docs/backtest/gleague-rating.json` and logged in `docs/backtest/ledger.json`).
- NBA seasons from sportsdataverse's ESPN box scores 2002-03 to 2025-26, the 30 teams' regular-season games with
  minutes; the G League athlete id is ESPN's NBA id, so the join is by id. Hawks points by `buildDynastySeason`.
- Drafted: a real pick (`drafts-wikipedia.csv`, ESPN spellings) of the same normalized name (accents, punctuation and
  Jr./II/III dropped) from a draft before the season; two such picks: left out and counted.
- Logistic fits by Newton's method from zero, the summed log loss plus (λ/2)·‖w‖², the intercept not penalized. B gets
  a ridge of 1e-6 only so the system stays solvable when a column is constant; inputs scaled on the rows each fit is
  trained on (the build seasons for the scored run; the other build seasons in each fold of the λ search).

## Then
- **Pass:** R is refit on every season through 2022-23 and goes to Kyle with the results before it is used. Once he
  OKs it, it is `gleague-rating-v1`: the planner ranks free agents by it (youth still breaks ties), the site shows each
  player's score (0-100 = the predicted chance) and tier, and the **must-have** tier is the largest group from the top
  (by predicted chance) whose hit rate in the build seasons stays at least 50% (worded "smallest" at first; clarified
  Dec 6 before any data was read). Must-have names go into `gLeague.mustHave` only with Kyle's OK.
- **Fail:** nothing changes (today's ranking and the $5k cap stay), and the failed gate goes to Kyle.
- **Forking paths:** this is the first look at these seasons; one comparison is logged. The clean check is the 2023-24
  class once 2026-27 ends.
