# The Hawks' finish odds and lottery chances — deep dive

Kyle, Nov 30 2026 (multiple choice): **"Build the playoff-chance model"**, then **"Every finish zone"** (a top-6 seed, the
play-in, 3 lottery balls, a bottom-3 record with 2 balls, for every team) and **"also build it out for lottery
chances"** (where each pick can land). Same rule as every model (CLAUDE.md → Models): sources, evidence and a backtest
against the baselines before anything ships; the study's rules below were committed before it ran.

What is live before this: Fantrax's "% Playoffs", which in this league is the chance of **winning the division**
(`divisionOdds`, Session 4i), and the East race (`@fa/planner` `race.ts`: plain counting, no model). Nothing on the site
gives a chance of a seed or of a lottery tier.

## The format (sources)
- **82 games, regular season periods 1-62 (Oct 20 2026 - Wed Feb 10 2027).** The CBA (Pg. 4): 82 matchups, two-day,
  one-day on heavy days, doubleheaders if needed. Fantrax's rules page (`fixtures/hawks/fantrax/rules-2026-10-21.html`,
  Playoffs): "Playoffs will begin in this Scoring Period: 63 (Feb 11/27 - Feb 12/27) and last for 30 periods". The
  standings agree to the game: every team had 1 result after period 1, 2 more in each of periods 2-21 (the
  doubleheaders, both one-day and two-day periods), 1 in each since (43 after period 23, Nov 30 snapshot), so the 82nd is
  period 62. **Found Nov 30 2026; the calendar said Apr 11 until then.** Kyle: "Plan for Feb 10" (ruleset provision
  `schedule`; a question for Joey). 39 periods are left after period 23, one game each.
- **Points:** written before FO-1 ran, and **wrong**: "Fantrax's points-for is the points scored, once ... so a period's
  score is the points-for gained over its days." FO-1's run showed that a doubleheader counts the period's score
  **twice** in points-for (one per result): the gain was 1.9-2.1 × the roster forecast in every period 5-21 and 0.96 and
  0.93 × in periods 22-23, the first two single periods (see FO-1's results). So a period's score is the points-for
  gained ÷ the results it gave.
- **Seeding (CBA Pg. 4, `race.ts`):** per conference, by record; ties: division winner, head-to-head, fantasy points
  scored, coin flip. 1-6 are playoff seeds, 7-10 the play-in (7 v 8, 9 v 10, then the 7-8 loser v the 9-10 winner).
- **The lottery (CBA Pg. 10):** 16 teams. The 3 worst records (of the 10 teams outside the play-in, both conferences)
  get 2 balls and pick no lower than 12th; the other 7 get 3 balls; the 9th and 10th play-in seeds 2; the two 7 v 8
  losers 1. 6 + 21 + 8 + 2 = **37 balls**. "Full odds charts are available online and will be distributed to the league
  prior to the 2027 draft lottery." Rule (B) (no #1 twice running, no top 5 three years running) counts from 2027 on, so
  it binds nothing in this draft.

## What is not known, and how each is handled (never guessed into a number without saying so)
1. **Who plays whom in periods 24-62.** Fantrax's Matchups page has it; nothing reads it yet (provision `schedule`: "not
   parsed"). Until a read is captured and parsed, each simulated period pairs the 30 teams by a random perfect matching.
   The real schedule weights division and conference games; this ignores that. Said on the page.
2. **How a 3rd-worst tie is broken for the lottery** (the CBA is silent; `race.ts` reports it as on the line). The
   simulation splits such a tie at random and counts how often it happened (shown).
3. **How many picks the draw decides.** The CBA gives the balls and the floors (no lower than 12th for the 3 worst, 16th
   for the rest), and that the rest of the chart comes before the lottery. **P(#1 pick) = balls / 37 needs nothing
   more.** The rest of a pick's distribution assumes **every pick is drawn by the balls** (pick 1 from all 37, pick 2
   from the balls left, and so on), with a team of the 3 worst still undrawn placed when the picks left to 12th equal
   such teams left: "as low as 16th" for a 3-ball team only happens if every pick is drawn. Shown as resting on that
   reading until Joey answers; provision `lottery-draw`, `ask-commissioner`.
4. **Head-to-head records** between tied teams: not read; ties go from the division-winner step to points scored.
5. **The 7 v 8 play-in game** decides which of the two 7-8 teams gets 1 ball: simulated as a two-day game between their
   strengths.

## The model (a simulation; its one forecast layer is what is tested)
Each team's score in each remaining period is drawn from Normal(μ, σ); the higher score wins; the season is played
out 20,000 times (seeded); each run is seeded by the rules above, the zones read, the lottery drawn. **μ is the forecast
layer**, and the study picks it:
- **B0, all equal:** μ the same for every team (every game 50/50).
- **B1, the season's rate:** the team's points-for to date ÷ days played × the period's days.
- **M, the rosters:** for each day of the period, the team's best legal lineup (2 G, 2 F, C, FLEX; `optimizeDailyLineup`)
  on expected points, P(plays) × points per game from that night's projection (`hawks-league` `values`: every roster,
  every player's `perGame` and `pPlay`, the Hawks' own model `nba-daily`), counting only players whose NBA team plays
  that Eastern day (sportsdataverse's schedule) and not on IR or in the minors; summed over the period.
- **M2, the rosters with each manager's habit:** M × the team's own ratio of actual to M over the periods scored so far,
  shrunk to 1: r = 1 + n / (n + 4) × (Σ actual ÷ Σ M ÷ the league's ratio − 1), n the team's earlier scored periods.
  (Some managers leave players with no game in their lineups; M assumes the best lineup every day.)
- **The spread:** σ = c × μ, c the root-mean-square of (actual ÷ μ − 1) over the earlier periods (each candidate its
  own c; for B0, μ is the league's average per day of the earlier periods × the period's days).

### Study FO-1, pre-registered (Nov 30 2026, before the run)
- **Data:** the nightly `hawks-league` snapshots (Oct 28 - Nov 30 2026), standings and `values`, taken at 11:39 PM PT,
  after the day's games. A period's score and results are the change in points-for and wins between the snapshot the
  night before its first day and the one after its last. Periods 5-23 have both, except 11 and 12 (no snapshot after
  Nov 8): 17 periods, 510 team-periods. **Periods 5-7 are warm-up** (they set c, B1 and M2's first ratios; not scored);
  **periods 8-10 and 13-23, 14 periods (420 team-periods), are scored.** Every forecast uses only the snapshot the night
  before the period (no later data).
- **Unknown opponents:** the pairings were not stored, so each forecast is P(the team beats a random other team):
  p_i = mean over j ≠ i of Φ((μ_i − μ_j) / √(σ_i² + σ_j²)). A doubleheader's two results are two outcomes with the same p.
- **Primary metric:** the Brier score over results (Σ over results of (p − won)², ÷ results). **Secondary:** the RMSE of
  the period score (B1, M, M2; B0's is the spread of scores) and the share of scores inside each candidate's 80% range.
  Also reported, not gated: the paired Brier difference against B1 with a 90% interval from 2,000 bootstrap draws of
  periods (seeded).
- **Gate:** the simulation ships with the candidate of lowest Brier among M and M2, **if** it beats B1 and B0 on Brier
  and B1 on score RMSE (point estimates). If neither does, it ships with B1 if B1 beats B0, and the page says the rosters
  did not help. If B1 does not beat B0 either, nothing ships.
- **The season-long term (fitted here, not gated):** a team's errors persist (an injury lasts weeks), so independent
  draws per period would be too sure of the final table. Each simulated season multiplies a team's μ by its own
  factor ~ Normal(1, τ), τ² = the variance across teams of each team's mean of (actual ÷ μ) over the scored periods,
  minus the part the per-period spread explains (c² ÷ the periods scored), floored at 0; from the shipped candidate.
- **What the study cannot check:** the season's final standings (one season, not over until Feb 10). The finish odds
  are a decision aid built on the tested layer, not a fitted forecast of the table.

### FO-1. Results (Nov 30 2026; `pnpm backtest:nba:fo1 --record`, `docs/backtest/nba-fo1.json`)
| Candidate | Brier (780 results) | Score RMSE | Levelled RMSE | 80% range holds | c |
|---|---|---|---|---|---|
| B0 all equal | 0.2500 | 109.6 | 108.6 | (broken, below) | (broken) |
| B1 season's rate | **0.2299** | 99.1 | 103.2 | 86.4% | 0.556 |
| M rosters | 0.2308 | 122.9 | 75.8 | 80.0% | 1.028 |
| M2 rosters × habit | 0.2277 | 121.5 | 75.6 | 80.5% | 1.047 |

Paired against B1 (90% bootstrap over periods): M +0.0009 (−0.0055 to +0.0069), M2 −0.0022 (−0.0075 to +0.0027), B0
+0.0201 (+0.0147 to +0.0253). **The gate's verdict as recorded: B1** (M2 had the lowest Brier but failed the score RMSE
against B1; B1 beats B0 clearly).

**The run is flawed, found after it (not by the gate):** the score target double-counts the doubleheaders (above). In
periods 5-21 the actual "score" was about 2 × M's, so M's spread c came out about 1.03 (a forecast missing by half its
own size every period), which flattens M's and M2's win chances and costs them Brier; their raw RMSE carries the same
factor of 2 (levelled, M's RMSE is 75.8 against B1's 103.2). B1 hides the error, as its rate comes from the doubled
points-for itself, until periods 22-23, where it forecast 265 for actual 97 and 137. Also a harness slip: B0's first
warm-up period had no earlier level, so its c is meaningless (B0's Brier is 0.25 whatever c is). FO-1's verdict is kept
as the record and is not shipped: B1's c is built on the doubled target too.

### Study FO-1b, the corrected target, pre-registered (Nov 30 2026, after FO-1's run, before this one)
- **Forking paths, said up front:** written after seeing FO-1's numbers, including that M ranks teams better than B1
  (levelled RMSE). The only change is the data error FO-1 exposed, plus the definitions it forces; candidates, periods,
  metrics and the gate are FO-1's. **Because of that, the candidate FO-1b ships is confirmed once on fresh periods
  (FO-1c below) and goes back to B1 if it fails there.**
- **Target:** a team-period's score = points-for gained ÷ the results the period gave (1 or 2); its wins as in FO-1.
- **B1:** the team's points-for ÷ the league's average points-for (the doubleheaders were the same for every team, so the
  share is unaffected) × the league's average score per day over the earlier periods (corrected) × the period's days.
  In the first warm-up period, with no earlier period, the level is the league's average points-for ÷ 2 ÷ the days
  played (periods 2-4 were doubleheaders).
- **B0:** the same level for every team (B0's Brier is 0.25 whatever its level).
- **M, M2:** as in FO-1 (M2's ratios on the corrected target).
- **Spread, metrics, bootstrap, gate, τ:** as in FO-1 (the gate's RMSE on the corrected target).
- **FO-1c, the confirmation (pre-registered now, run once after Dec 15 2026):** periods 24-31 (Nov 30 - Dec 15, all
  single games, no data seen yet), each forecast from the nightly read before it, c and M2's ratios carried in from
  periods 5-23. The FO-1b winner stays if its Brier over those periods is below B1's; otherwise the odds go back to B1.

### FO-1b. Results and decision (Nov 30 2026; `pnpm backtest:nba:fo1 --study fo1b --record`, `docs/backtest/nba-fo1b.json`)
| Candidate | Brier (780 results) | Score RMSE | 80% range holds | c (last) |
|---|---|---|---|---|
| B0 all equal | 0.2500 | 49.4 | 87.1% | 0.536 |
| B1 season's rate | 0.2299 | 44.1 | 89.5% | 0.530 |
| M rosters | 0.2167 | 32.0 | 79.8% | 0.269 |
| **M2 rosters × habit** | **0.2147** | **31.7** | 79.0% | 0.276 |

Paired against B1 (90% bootstrap over periods): M −0.0132 (−0.0224 to −0.0033), **M2 −0.0152 (−0.0243 to −0.0060)**, B0
+0.0201 (+0.0147 to +0.0253). FO-1's run reproduces exactly with the same code (`--study fo1`), and B1's Brier is the
same in both runs, as it should be (a level common to all teams does not move a win chance).

**Decision (the gate): M2 ships** as `nba-finish-v1`: the lowest Brier of M and M2, below B1 and B0, and a score RMSE
below B1's. The fit (`fixtures/models/nba-finish-v1.json`): **c = 0.281** (M2's spread over the 420 scored
team-periods); **τ = 0** (the method of moments found no team-level error beyond the period noise once M2's ratios are
in; the runs therefore vary a team's strength only period by period, which is too sure over ten weeks if a star is hurt:
said on the page); each team's habit ratio seeded from periods 5-23 and extended nightly. **FO-1c** (periods 24-31,
fresh; B1 back if M2 did not beat it) ran Dec 21 2026: **M2 held** (below).

### FO-1c, amendment before the look (Tue Dec 15 2026; written and pushed before any of periods 24-31 was scored)
Only the data check was run (which periods have both reads, team-periods, results per team); no forecast, score or win
of periods 24-31 was looked at. Two things in the pre-registration above do not match the data:
- **The dates.** "Periods 24-31 (Nov 30 - Dec 15)" was a slip: Fantrax's period dates (the Oct 21 capture the harness
  reads) put periods 24-31 at Nov 30 - Dec 18 (24 Nov 30-Dec 1, 25 Dec 2, 26 Dec 3-6, 27 Dec 7-10, 28 Dec 11-13, 29 Dec
  14-15, 30 Dec 16, 31 Dec 17-18), and the nightly standings agree (44 results a team after Dec 1, 45 after Dec 2, 46
  after Dec 7, 47 after Dec 10, 48 after Dec 13). The periods named stand; the last read needed is the night of
  **Fri Dec 18** (the 11:39 PM PST read, Dec 19 UTC), not Dec 16.
- **Two periods have no read on one side.** The league map crashed the nights of Sun Dec 6 and Mon Dec 7
  (TASK_PROCESS_OOM_KILLED, fixed by PR #226), so period 26 has no read after it and period 27 none before it (the
  Tue Dec 8 7:22 AM PST refresh came after period 27's first day). Both are left out, as FO-1 left out 11 and 12: the
  gap comes from a crash, not from anything in the scores. **Scored: periods 24, 25, 28, 29, 30, 31** (6 periods, 180
  team-periods, 180 results). If one of 29-31 also misses a read, it is left out the same way; if fewer than 4 are left,
  the check waits for periods 32-33 in their place.
- **The rule is the one written above**, not FO-1's gate: **M2 stays if its Brier over the scored periods is below
  B1's; otherwise the odds go back to B1** (`fo1cDecision`; the tool records it for `--study fo1c`). M, B0, the score
  RMSE, the 80% range and the bootstrap against B1 are printed for information only. c and M2's ratios carry in from
  periods 5-23 and keep extending through the scored periods, each forecast using only the periods before it.
- The export the check uses (Dec 15, 49 reads Oct 28 - Dec 15) reproduces FO-1b's recorded table to the last digit.

### FO-1c. Results and decision (Mon Dec 21 2026; `pnpm backtest:nba:fo1 --study fo1c --record`, `docs/backtest/nba-fo1c.json`)
Run once, on the 54 nightly reads of Oct 28 - Dec 19 (UTC; the Fri Dec 18 read included), with the amendment above
pushed first (`1c17c9c`, Dec 15). The same export reproduces FO-1b's recorded table and bootstrap exactly. All six
scored periods had both reads (24, 25, 28, 29, 30, 31; 180 results).

| Candidate | Brier (180 results) | Score RMSE | 80% range holds | c (last) |
|---|---|---|---|---|
| B0 all equal | 0.2500 | 59.0 | 78.3% | 0.536 |
| B1 season's rate | 0.2137 | 52.2 | 82.8% | 0.521 |
| M rosters | 0.1855 | 35.0 | 80.6% | 0.275 |
| **M2 rosters × habit (live)** | **0.1843** | **33.5** | 81.7% | 0.278 |

Paired against B1 (90% bootstrap over periods, information only): M −0.0281 (−0.0398 to −0.0152), **M2 −0.0294
(−0.0409 to −0.0169)**, B0 +0.0363 (+0.0252 to +0.0482).

**Decision (FO-1c's rule): M2 stays.** Its Brier, 0.1843, is below B1's 0.2137, so `nba-finish-v1` and its fit are
unchanged. On fresh periods the rosters' edge over the season's rate is about twice FO-1b's (−0.029 against −0.015),
and the whole 90% interval is below zero. The spread holds up: the 80% range held 81.7% of the scores with the running
c (0.278), and c over these 180 team-periods comes to 0.294 against the live fit's 0.281, so nothing about the spread
calls for a refit (none was pre-registered; recorded for the next study). τ again 0. What this does not check is
unchanged: the season's final table (it ends Feb 10).

### Reproducing FO-1 / FO-1b, and running FO-1c
The inputs are gitignored exports of the production `snapshots` table (league `hawks`, kind `hawks-league`), saved as
JSON arrays in `data/raw/hawks/`, plus sportsdataverse's `nba_schedule_2027.csv` in `data/raw/nba/`:
- `standings-history.json`: `select fetched_at, payload->>'date' d, payload->'standings' st from snapshots where
  league_id='hawks' and kind='hawks-league' order by fetched_at;`
- `values-history.json`: `select s.fetched_at::text f, v.key team, p->>'id' id, p->'positions' pos, p->>'status' st,
  coalesce(p->>'nbaTeam', r->>'team') nba, (r->>'perGame')::float pg, (r->>'pPlay')::float pp from snapshots s,
  jsonb_each(s.payload->'values') v, jsonb_array_elements(v.value->'players') p left join lateral (select x r from
  jsonb_array_elements(v.value->'ros') x where x->>'id' = p->>'id' limit 1) rr on true where s.league_id='hawks' and
  s.kind='hawks-league' order by 1,2;`

`pnpm backtest:nba:fo1 --study fo1|fo1b|fo1c` prints the data checks; `--record` runs the comparison once and writes
`docs/backtest/nba-<study>.json`. FO-1c needs the read of the night of Fri Dec 18 (after period 31; see the
amendment above); it ran on Dec 21 with the 54 reads of Oct 28 - Dec 19 (UTC). Run on Nov 30 2026 with the 33 reads of Oct 28 - Nov 30 (inputs' hashes in the recorded files).

## In the trade grade (Kyle, Nov 30 2026: "build the lottery effect into trade grades")
The Hawks' Trades page plays the season out twice for any graded trade: with tonight's rosters and with the two teams'
rosters after it (`@fa/planner` `tradeFinishEffect`; each moved player keeps his projection and lands on the bench, each
team keeps its own manager's habit ratio, every other team keeps tonight's μ). Both runs use the same seed and the same
6,000 seasons, and every run draws the same random numbers in the same order whatever the μ, so the difference is the
trade's and not the draw's. A trade of picks only plays the season once. The nightly snapshot carries what this needs
(`inputs`: standings, every roster, the habit ratios, the periods left with their days, the NBA teams playing each day,
each team's μ; about 80 KB). Shown under the verdict, **beside it, not in it** (as with keeping half a salary, Kyle's
"Facts only" of Nov 30): both teams' expected wins, playoff, play-in, 3-ball and bottom-3 chances and #1-pick chance
before → after, and every 2027 first that is Kyle's now, that he sends or that he gets, by its own team's finish. The
verdict is unchanged: pricing a pick by these odds instead of its owner's rank would be a model change and needs a
study first. Poole for Ayton on the Nov 30 read: Hawks 24.7 → 22.6 wins, play-in 13% → 3%, bottom 3 6% → 19%, #1 8%
both ways; Indiana's playoffs 65% → 75%.

## In the offer alert (Kyle, Nov 30 2026: "build the lottery effect into offer alerts")
The hourly Slack read plays out the first version of every offer it pushes (at most 3 a run) on the latest
`hawks-finish-odds` (`apps/worker` `lib/hawks-offers.ts` `offerLotteryLines`) and adds a few lines to the push
(`@fa/planner` `lotteryAlertLines`): "Lottery effect of version 1: you 24.7 → 22.6 wins · play-in 13% → 3% · bottom 3
7% → 19% · #1 pick 8%.", "Indiana: playoffs 65% → 75%, 39.4 → 40.9 wins.", then each 2027 first that changes hands
and any of Kyle's own whose #1 chance moves a point or more. The trade view and the chance wording moved from the site
into `@fa/planner` (`tradeLotteryView`, `chance`, `moved`; the site re-exports them), so the page and the push say the
same thing. Without finish odds with inputs, the push goes out as before and the run's note says why.

## On the nightly trade ideas (Kyle, Nov 30 2026: "build the lottery effect into the trade ideas")
The nightly sweep now builds the finish odds first, before the ideas, and gives every League-tab idea and the expected
version of every Brainstorm idea its lottery effect (`apps/worker` `lib/hawks-finish.ts` `ideaLotteries`; `@fa/planner`
`finishReplayer`): the season without a trade is played once (every team's μ rebuilt from tonight's rosters, the way a
trade's are), then each idea plays only its own season, 2,000 runs on the same seed, so every difference is the idea's.
The same trade twice is played once; a trade of picks only gives the season back unchanged. A 60-second budget caps it
(an idea past it carries none, and the run's note counts them); on the Nov 30 data a night's 73 ideas took 33 s, and the
sweep's time limit went from 5 to 10 minutes. Shown as one line on each idea (`lotteryIdeaLine`: my wins, play-in,
bottom-3 and #1-pick chances, their playoff chance, the firsts that change hands), beside the grade and never in it;
ranking and verdicts are unchanged.

