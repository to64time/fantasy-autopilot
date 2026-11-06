# The brainstorm's open questions — study plan (drafted Nov 5 2026, before any run)

Kyle picked this study in the Nov 5 chat (multiple choice: "Brainstorm study"), then (multiple choice): part A
"Learn it from real trades", the trade log "check #woj-bombs", part B "Both, B1 first". Nothing ships from it until its gate
passes and Kyle says so (CLAUDE.md → Models). This file is the plan; the numbers go in a Results section once run.

## Why
The Nov 5 dry run of the brainstorm (`docs/TRADE-BRAINSTORM.md` → "Their currency at the going rate") left two things
the model assumes and nobody has tested:
1. **A rebuilder counts this season's points at full weight.** Their window is ×0.9 a season starting at 1, so a
   rebuilder "gains" from a 31-year-old's 2026-27 points almost as much as a contender. On the Nov 4 night's data the
   vets' buyers were rebuilders (17 of 22 ideas): the model sells Kuzma to the teams least likely to want him.
2. **Every pick is a bench rookie at its round's average slot.** A future pick's value is the S1 curve's mean value at
   the round's mean slot (`docs/NBA-DYNASTY.md` → B), then counted in the lineup like a player. Two problems:
   - **The mean understates a pick in a lineup.** A team's value counts its top 6 in full and the rest × 0.3. The mean
     outcome of a slot is usually a bench player, but a slot's outcomes are spread: a top-10 pick is sometimes a
     starter (full weight) and often nothing (0). The lineup value of the mean outcome is less than the mean lineup
     value of the outcomes (the lineup count is convex), so every pick is undervalued, most of all the early ones.
   - **The slot is always the round's mean.** A rebuilder's 2027 first is likely a lottery pick, a contender's late;
     today that is only a note beside the pick (`pickTimelineNote`).

## Part A — how much each timeline values each season (a decision rule)
**Interim, by Kyle's word (Nov 5 2026, multiple choice: "Rebuilders' weight now", "0.5 this season"):** the trade feed
holds only 3 trades, so A-fit waits for FODS's full log; meanwhile a rebuilder counts this season at 0.5, later seasons
× 0.9 as before (`@fa/planner` `timelineWeights`, `TIMELINE_FIRST_SEASON`). A-fit, when it runs, tests this W-Kyle
beside W0-W3.

The timeline windows (contender ×0.5, middle ×0.8, rebuilder ×0.9 a season, all starting at 1) are heuristic, chosen
Oct 27, not fitted (`@fa/planner` `league.ts` `TIMELINE_DECAY`). Two ways to change them:
- **A-word: by Kyle's word.** For example a rebuilder counts this season at 0.25 and later seasons as now. No study:
  a decision-layer number, recorded with the date, as the trade weights were (Oct 31).
- **A-fit: from the league's own trades (revealed preference).** Every completed trade was accepted by both teams, so a
  good rule says both sides gain (or lose little). Pre-registered:
  - *Data:* every completed trade in the league with its date, both sides' players and picks. **Not in any file we
    read:** the Slack `#finalized-officialdeals-agentspostonly` channel (81 posts since Aug 2 2026) holds signings
    and extensions, not trades. **Kyle (Nov 5): "check #woj-bombs".** FODS's feed there posts each trade
    (":left_right_arrow: *Trade* — Denver Nuggets send … to Los Angeles Lakers for … /nba/trades"), but the Slack reader
    keeps 90 days, and they hold **3 trades** (Aug 4, Aug 6, Aug 20 2026), all offseason. Each post links FODS's
    `/nba/trades` page, likely the whole log: read it with the cloud FODS browser (a GET, as the Rosters page) once
    `FODS_COOKIE` is fresh (signed out since Oct 31); a Slack search before the 90 days, if the workspace keeps them, is
    the second route. The parser for the feed's line is simple (sender, pieces, receiver, pieces, picks as
    "2027 2nd (MIN)"). Point-in-time values: the shipped models run as of the trade's
    date (box scores up to that day, the dynasty curves A2 / C2 / S1); each team's timeline from its lineup-value rank
    that day (the map's rule: top 10 contenders, bottom 10 rebuilders).
  - *Candidates:* W0 = today's windows; W1 = a rebuilder's first season at 0.25, the rest unchanged; W2 = at 0; W3 =
    each timeline's first-season weight fitted on the train trades (grid 0, 0.1, … 1).
  - *Metric:* for each real trade, the smaller of the two sides' per-game changes (`min(Δ_A, Δ_B)`); against each real
    trade, 20 placebo trades built from the same two rosters (same number of pieces a side, total value within 10%).
    AUC of `min(Δ)` separating real from placebo trades; the share of real trades with `min(Δ) ≥ −0.25` a game.
  - *Split:* the older half of the trades to fit W3, the newer half to test; clustered bootstrap by week.
  - *Rule:* a candidate replaces W0 if its test AUC beats W0's with the 90% interval of the difference above 0.
  - *Feasibility:* with fewer than about 60 trades the interval will not clear, and A-word is the honest choice.

## Part B — what a pick is worth in a lineup (a forecast layer: backtest required)
Data: ESPN's draft files and box scores, drafts 2003-2025 (`data/raw/nba/history/`, as the S1 study; the same train
2003-2014 / test 2015-2025 split and the same matching of picks to players, so the S1 baseline is reproduced first).

**B1 — the outcome spread.** Candidates for a pick at overall slot `n`, career year `y`:
- *P0 (live):* the lineup value of S1's mean `P̂_y(n)`.
- *P1:* the mean lineup value over the slot's outcomes: the train picks within ±3 slots of `n` (career year `y`), each
  outcome put in the roster in turn, the lineup gains averaged.
- *Truth (test):* the lineup gain of the pick's real outcome `P_y`.
- *Rosters:* the 30 rosters of the league on the newest `hawks-league` snapshot, each season's values from its
  `values` (the map's own inputs), so the lineup cut is the league's real one. Every test pick is put on every roster.
- *Metric:* RMSE of predicted vs true lineup gain, per career year, summary `Σ_y 0.9^{y−1} RMSE_y` (the S1 summary's
  form); also the error by slot band (1-5, 6-14, 15-30, 31-60).
- *Rule:* P1 ships if its test summary beats P0's and a paired bootstrap by draft year (1,000 draws, seeded) puts the
  90% interval of the difference below 0. Else P0 stays.

**B1, fixed before the first run (Nov 5 2026, 1:23 PM PST, commit 0fa34f7, 2bce191 once the branch was rebuilt on main):**
- *The lineup gain.* With the lineup count (top 6 in full, the rest × 0.3; `NBA_TRADE_WEIGHTS`), a player worth `x`
  added to a roster whose 6th-best value is `v6` adds `g(x, v6) = max(0.3·x, x − 0.7·v6)`, so each roster is its
  `v6` in each later season: `fixtures/hawks/league/lineup-sixth-2026-11-04.json` (the Nov 4 night's map, 30 rosters,
  2027-28 … 2030-31). Career year `y` is put on the rosters' season `min(y, 4)` of that list (y = 1 → 2027-28;
  y = 4 and 5 → 2030-31). A test checks `g` against `teamValue` on random rosters.
- *Two levels.* **B1-round decides the live rule**, since every live pick's slot is unknown: P0 = `g` of the S1 round
  value (`roundPickValue`, the mean of the round's 30 slot values, train fit); P1 = the mean of `g` over every train
  outcome of the round (career year `y`). **B1-slot** is reported for B2 (a pick with a projected slot): P0 = `g` of
  S1 at slot `n`; P1 = the mean of `g` over the train picks within ±3 overall slots of `n`.
- *Samples, split, matching:* the S1 study's own (`buildDraftSamples`, drafts 2003-2014 train with `d + y ≤ 2017`,
  2015-2025 test with `d + y ≤ 2026`, unmatched picks dropped or zero as there).
- *Metric:* over every (test pick, roster) pair with an outcome, RMSE of the predicted gain against `g(P_y, v6)`, per
  `y`; summary `Σ_y 0.9^{y−1} RMSE_y`. Also the mean error (bias) per `y` and per slot band (1-5, 6-14, 15-30, 31-60).
- *Rule:* P1 replaces P0 (at that level) if its test summary is lower and the 90% interval of `summary(P1) −
  summary(P0)` over 1,000 bootstrap draws of the test draft years (seed 20261105) is below 0. Else P0 stays.
- *Then:* if B1-round passes, the change is the round value in `pickWindowValues` (a pick's season value becomes the
  value whose lineup gain on a typical roster equals the outcome spread's) — that mapping is its own step, shown to Kyle
  before it ships, since the study scores gains, not the stored number.

**B2 — the slot.** Candidates for a pick in draft `Y` from a team with a lineup-value rank `r` today:
- *R0 (live):* the round's mean slot.
- *R1:* the expected slot from `r` through the CBA's lottery (Pg. 10: 3-2-1 for the 16 non-playoff teams, relegated
  teams no lower than 12th, others no lower than 16th), with the rank regressed toward the middle by the years to `Y`;
  the regression per year ahead fitted on train.
- *Truth:* the slot that team's pick landed at. The league's own draft history is in no file, so the persistence is
  fitted and tested on the NBA itself (a team's win rank in season `t` against its draft slot in `t+1 … t+3`, NBA
  lottery odds of each era), and only the lottery mapping is the league's. Stated as an assumption: fantasy rosters
  persist like NBA rosters.
- *Metric:* RMSE of the slot's S1 value (not the slot number), per years ahead (0-3). *Rule:* per horizon, R1 replaces
  R0 where its test RMSE beats R0's with the bootstrap interval below 0. The CBA's lottery has open points (the
  relegation rule's detail; the "no top-5 three years running" rule from 2027); any one the odds depend on goes to
  `ask-commissioner` first, never guessed.

**B2, fixed before the first run (Kyle: "start B2", Nov 5 2026; committed 3:05 PM PST, `1e02cb8`).** Two facts set the design: ESPN's draft
files name the team that made each pick, not its original owner, so a team's own slot cannot be read from them; and
the league's lottery is not the NBA's, so the NBA's own slots are the wrong truth anyway. So the NBA gives only the
**persistence** (how a team's strength now carries to its final rank `k` seasons on), and the league's lottery maps
a final rank to a slot.
- *Data:* ESPN box scores 2005-2026 (30 teams), regular season. Per team (ESPN `team_id`, which follows franchises)
  and season `t`: `s(i,t)` = point differential per game over its first 10 games (about where the league stands on
  Nov 5); `r(i,t)` its rank by `s` (1 = best). Final rank `f(i,t)` by win share, ties by point differential.
- *Why 10 games:* the league's rank is the map's lineup-value rank, a projection on current rosters, so it predicts the
  final rank at least as well as ten games of results; the NBA analog is the pessimistic one. Reported beside it: the
  prior season's final rank as the strength (`r'`).
- *Value of a final rank:* `V(f)` = the expected window value of the team's own first, `E[W(slot) | f]`, under the
  league's lottery read as below, 200,000 seeded draws; `W(n) = Σ_{y=1..4} 0.9^{y−1} · S1_y(n)` with S1 the live fit's
  slot curve (nba-dynasty-v1.2's `draft.years`).
- *The lottery as read for this study only* (CBA Pg. 10-11; nothing here is live): the 16 non-playoff teams by overall
  record (conferences not modelled); the 3 worst get 2 balls each and cannot fall below 12th; the next 7 get 3 balls;
  the next 4 (the 9th and 10th play-in seeds) 2 balls; the next 2 (the 7-v-8 losers, taken as the 15th and 16th
  worst) 1 ball. All 16 lottery slots are drawn one by one by balls without replacement; when the relegated teams
  still undrawn equal the slots left through 12th, they take them, worst first. The 14 playoff teams pick 17th-30th in
  inverse record order. Rule (B) (no 1st twice running, no top 5 three years running) and (F) (the commissioner's
  tanking powers) are not modelled.
- *Candidates, per horizon `k` = 0 (this season's draft) to 3:* **R0** (live): the round's mean slot value, the mean of
  `W(1..30)`. **R1**: the mean of `V(f(i, t+k))` over train pairs whose `r(i,t)` is in the same bucket of five ranks
  (1-5, …, 26-30).
- *Truth:* `V(f(i, t+k))` (the lottery's own draw is noise for both rules, so it is integrated out).
- *Split:* train pairs with `t + k ≤ 2017` (origins from 2005), test origins `t ≥ 2018` with `t + k ≤ 2026`.
- *Metric and rule:* per `k`, RMSE of prediction − truth on test. R1 replaces R0 at that horizon if its RMSE is lower
  and the 90% interval of the difference (1,000 bootstrap draws of the test origin seasons, seed 20261105) is below 0.
  Reported beside: buckets of ten, and `r'` as the strength.
- *Questions for the commissioner before anything goes live* (the study's reading is not a ruling): how many lottery
  slots are drawn and how the 12th-pick floor is applied; whether play-in seeds are by conference; whether the 7-v-8
  losers are out of the playoffs (the CBA lists them among the 16 non-playoff teams); the odds chart promised before
  the 2027 lottery.

## What changes if a part passes
The pick values on the brainstorm, the Trades page, the League tab's map and the free agents (one function,
`@fa/planner` `nba/dynasty.ts` `pickWindowValues`), versioned (`nba-dynasty-v1.2`), with the old and new grades of the
newest brainstorm side by side for Kyle before it goes live. Part A changes `TIMELINE_DECAY` (or a per-timeline
first-season weight) in the brainstorm, the League tab's ideas and the Trades page's their-side window together.

## Order and cost
B1 first (the data is on hand, an evening's run), then B2, then A once the trade history's source is known. All of
it is local runs from the cloud: no Browserless, no paid service.

## Results

### B1 (run Nov 5 2026, 1:25 PM PST; `pnpm backtest:nba:picks`, `docs/backtest/brainstorm-b1.json`)
Data: sportsdataverse box scores 2003-2026 and drafts 2003-2025, downloaded Nov 5 2026. **The S1 study reproduced
exactly** (test summary R0 2293, S1 2116, as the Nov 5 re-run): 1,380 picks, 1,353 samples (train 696, test 657).
Rosters: the 30 of the Nov 4 night's map. Units: lineup points a season (82-game scale), per roster.

| Level | Summary P0 (live) | Summary P1 | P1 − P0, 90% interval | Decision |
|---|---|---|---|---|
| **Round** (every live pick) | 1590.4 | 1565.0 | −25.6 [−46.8, −4.6] | **P1 passes** |
| Slot (for B2) | 1447.4 | 1439.9 | −8.0 [−22.0, +7.7] | P0 stays |

Bias (predicted − true gain), by career year 1-5: round level P0 −63 / −84 / −72 / −100 / −98, P1 −27 / −11 / +15 /
−12 / +2; slot level P0 −54 / −53 / −37 / −77 / −70, P1 −28 / −12 / +13 / −13 / +1. By slot band at the round level,
P0 / P1: picks 1-5 −503 / −366, 6-14 −149 / −12, 15-30 +67 / +204, 31-60 −71 / −61 (a round value is one number for
the whole round, so it is low for the top of the round and high for the end either way).

**What it means.** Valued at the round's mean outcome, a pick's lineup gain is too low by 60-100 points a season on
the league's rosters (about one point a game in each season it plays), because the mean outcome usually sits on the
bench while the real outcomes are sometimes starters. Valuing it by the spread of its round's outcomes removes that
bias and passes the pre-registered rule at the round level, the level every live pick is valued at. At a known slot
the S1 curve is already close enough (the interval crosses 0), so slot-level values stay as they are.

**Not live.** The next step, per the plan, is the mapping into `pickWindowValues` (the stored number has to become
the value whose lineup gain matches the spread's, and that depends on the roster: one number per round and season on
a typical roster, or the outcomes carried into the grade itself). It is shown to Kyle with the newest brainstorm's
grades before and after, then versioned (`nba-dynasty-v1.2`).

**Shipped (Kyle, Nov 5 2026, multiple choice: "one number per round", then "Ship one number (v1.2)"):**
`nba-dynasty-v1.2`, the fit's `draft.round` (docs/NBA-DYNASTY.md → "Picks by their round's outcome spread"). Before
it shipped, the Nov 4 brainstorm was re-scored at fixed compositions (the 20 expected versions: +2.68 a game for us on
average, 15 of 20 then costing the other side) and rebuilt with the live rule (22 ideas either way, 18 firsts asked;
the asks move to later firsts).

### B2 (run Nov 5 2026, 3:07 PM PST; `pnpm backtest:nba:slots`, `docs/backtest/brainstorm-b2.json`)
Data: ESPN box scores 2005-2026, 30 teams every season (2012: 66 games, 2020: 64-75, 2021: 72). `W(n)` on v1.2's S1
curve: 1st 5155, 8th 3626, 16th 2446, 30th 1268; R0 (the round's mean slot value) 2753. Under the study's lottery
reading the 16 lottery teams' expected slots are 7.4-11.7 (the 3-2-1 lottery is nearly flat: the 3-ball teams
7.5, the relegated 7.9-8.3, the 9/10 seeds 9.1, the 7-v-8 losers 11.7), so `V` is about 3650-3820 for the 10 worst,
3540 for the next 4, 3120 for the next 2, then 2331 down to 1268 for the playoff teams.

| Horizon `k` | RMSE R0 | RMSE R1 | R1 − R0, 90% interval | Decision | R1 by early rank, best bucket first |
|---|---|---|---|---|---|
| 0 (this season's draft) | 984.2 | 791.7 | −191.7 [−265.1, −121.0] | **R1** | 1701 / 2252 / 2719 / 2943 / 3285 / 3621 |
| 1 | 984.2 | 923.7 | −61.0 [−99.6, −25.2] | **R1** | 1944 / 2432 / 2883 / 3003 / 2898 / 3361 |
| 2 | 984.2 | 995.2 | +11.1 [−21.4, +46.8] | R0 | 2206 / 2570 / 2905 / 2757 / 2902 / 3181 |
| 3 | 984.2 | 987.7 | +4.3 [−23.9, +31.3] | R0 | 2393 / 2721 / 2921 / 2881 / 2766 / 2838 |

Beside it: buckets of ten pass at k = 0 and 1 too (−146.2 [−220.2, −77.4]; −39.8 [−75.1, −4.8]), fail at 2 and 3;
the prior season's final rank as the strength passes at k = 0 (−132.8 [−178.7, −88.1]), not at 1 (−21.1 [−53.9,
+8.5]) or 2, and at 3 by a hair (−18.4 [−33.2, −3.8]: noise, its table is not monotone).

**What it means.** A team's own first this season is worth about 0.6 of the round's average slot value when it is a
top-5 team now and 1.3 when it is a bottom-5 team; next season's, about 0.7 and 1.2. Two seasons out and beyond, NBA
strength has mixed enough that the round's average is as good. The NBA analog is the pessimistic one (ten games of
point differential), so the league's own lineup-value rank should do at least as well.

**The NBA's own draw (Kyle, Nov 5 2026, ~3:15 PM PST: "dont ask the commish ask me. but its the same way the nba does it so
study the nba rules").** The NBA's 3-2-1 lottery (approved 29-1 by the Board of Governors for the 2027 draft): 16
teams, 37 balls, all 16 picks drawn; the 3 worst 2 balls and no lower than 12th, the 4th-10th worst 3 balls, the 9th
and 10th seeds of each conference 2, the losers of each 7-v-8 play-in game 1 (kept even if they win the 8th seed);
no 1st in consecutive drafts, no top 5 three drafts running; the league may cut odds for tanking. Published odds (Ira
Winderman, Sun Sentinel): bottom three 5.4% for No. 1, 16% top 3, 28% top 5, 61% top 10, average No. 8; the 4th-10th
worst 8.1% / 24% / 39% / 73%, average 7; the 9/10 seeds 5.4% / 16% / 59% top 10, average 9; the 7-v-8 losers 2.7% /
35% top 10, average 12. The study's pre-registered floor (relegated teams forced into the last slots through 12th)
gives the bottom three 66% top 10; drawing all 16 freely and then moving a relegated team that fell below 12th up to
12th (`LotteryFloor` "nba") reproduces the published chart (5.4% / 17% / 60%, average 8.1; the other groups match), so
that is the NBA's mechanism, and B2 was re-run with it (`--floor nba`, `docs/backtest/brainstorm-b2-nba.json`):
**the same decisions** (k = 0: −191.7 [−264.9, −120.8]; k = 1: −61.0 [−99.7, −25.0]; k = 2: +11.1; k = 3: +4.2),
tables within 3 points of the pre-registered run. Still not modelled: conferences (overall record stands in), the
"no 1st twice / no top 5 three times" rule, the tanking penalties.

**Not live yet.** Kyle (multiple choice): the lottery is the NBA's (no commissioner question), and **"Scale by ratio"**:
a team's own first this season and next = v1.2's round value × `table / R0` for its rank bucket, shown before/after
first. Second-round picks (order (D), not in this study) stay at the round value.

**Shipped (Kyle, Nov 5 2026, ~3:25 PM PST, multiple choice: "Build it, PR, merge, deploy"):** `nba-dynasty-v1.3`, the
fit's `draft.byRank` (docs/NBA-DYNASTY.md → "A team's own first by its rank now"), ratios refit on every season's
pairs under the NBA's draw. Before it shipped, the Nov 4 brainstorm was rebuilt with it: 23 ideas (was 22), 18 firsts
asked; the buys spend the Clippers' 2027 first.

### B2-2nd, fixed before the first run (Kyle: "keep building", Nov 5 2026)
A team's own **second** by its strength now, B2's design unchanged except the value: the second's slot follows the
NBA's 3-2-1 order (the league's CBA rule (D)): the first 16 picks of the second round go in inverse lottery order (the
lottery's 1st picks 46th, its 16th picks 31st), then the playoff teams 47th-60th worst record first
(`secondRoundSlot`). `V2(f) = E[W(secondRoundSlot(first slot)) | f]` under the NBA's draw (`LotteryFloor` "nba",
Kyle's ruling), `W` on the live fit's S1 curve over career years 1-4; R0 = the mean of `W(31..60)`; R1 = the train mean
of `V2` per bucket of five early ranks; horizons 0-3, the same split, the same rule (RMSE lower and the 90% bootstrap
interval of the difference below 0, 1,000 draws by origin season, seed 20261105 + k). `pnpm backtest:nba:slots
--floor nba --round 2 --out docs/backtest/brainstorm-b2-second.json`. Expected shape, from the rule alone: a lottery
team's second is worth more than the round's average (the 7-v-8 losers' most: their average first-round slot, 11.6,
puts their second near 35th), a playoff team's less; the question is whether the strength now predicts it.

### B2-2nd (run Nov 5 2026, 3:54 PM PST, after the rules' commit `1b42a27` at 3:53; `docs/backtest/brainstorm-b2-second.json`)
R0 (the second round's mean slot value) 712; `V2` under the NBA's draw: the 10 worst about 857-876, the 9/10 seeds 920,
the 7-v-8 losers 1025, the playoff teams 624 down to 402.

| Horizon `k` | RMSE R0 | RMSE R1 | R1 − R0, 90% interval | Decision | R1 by early rank, best bucket first |
|---|---|---|---|---|---|
| 0 | 206.6 | 175.5 | −30.9 [−43.1, −18.1] | **R1** | 496 / 627 / 721 / 753 / 824 / 854 |
| 1 | 206.6 | 197.2 | −9.5 [−15.7, −2.8] | **R1** | 542 / 655 / 737 / 768 / 756 / 816 |
| 2 | 206.6 | 208.2 | +1.6 [−6.1, +10.2] | R0 | 591 / 693 / 749 / 715 / 735 / 791 |
| 3 | 206.6 | 206.5 | +0.1 [−6.5, +6.7] | R0 | 642 / 706 / 742 / 756 / 709 / 719 |

Beside it: buckets of ten and the prior season's rank pass at k = 0 and 1 too, fail at 2 and 3. **Ratios (every
season's pairs):** k = 0: 0.697 / 0.915 / 0.998 / 1.047 / 1.143 / 1.201; k = 1: 0.811 / 0.922 / 1.007 / 1.051 / 1.049 /
1.16. The same shape as the firsts', a little flatter. Not live: shipping adds a second-round row to the fit's
`draft.byRank` (`round: 2`), Kyle's call. **Shipped (Kyle, Nov 5 2026, ~4 PM PST: "Yes, add it to the PR"):** `nba-dynasty-v1.4`.

### B1-roster, fixed before the first run (Kyle: "keep building", Nov 5 2026)
Is the exact pick value per roster (the round's outcome spread priced on the roster it lands on: B1's P1) worth
building over v1.2's one number per round (the same spread priced on the median roster, then applied to every
roster)? On B1's test pairs (drafts 2015-2025 × the 30 rosters of the Nov 4 map), round level, per career year:
*one number* = the gain of `roundSpreadValues` fitted on train at the median roster; *per roster* = the mean gain of
the round's train outcomes on that roster; truth = the real outcome's gain. Metric: B1's summary `Σ_y 0.9^{y−1}
RMSE_y`. **Rule:** per roster replaces the one number if its summary is lower and the 90% interval of (per roster −
one number) over 1,000 bootstrap draws of the test drafts (seed 20261105) is below 0; else the one number stays and
the exact version is not built. `pnpm backtest:nba:picks` (the B1 run, unchanged) prints it as "B1-roster".

**B1-roster result (run Nov 5 2026, 4:38 PM PST, after the rules' commit `dc1f7ff` at 4:37):** B1 reproduced unchanged
(P0 1590.4, P1 1565.0). One number 1576.5, per roster 1565.0; per roster − one number −11.4 [−13.9, −8.9] → **per
roster passes**. By career year 1-5 (RMSE one number / per roster): 247 / 247, 353 / 349, 404 / 401, 488 / 484, 502 /
498. Consistent but small: v1.2's one number already takes about 55% of the round-level gain (P0 → one number: 13.9 of
25.4 summary points); the exact version adds the rest. Building it is Kyle's call (it changes how every grade places a
pick on a roster). **Kyle (multiple choice, Nov 5 2026): "Skip it"**: v1.2's one number stays; the exact version is
not built.

