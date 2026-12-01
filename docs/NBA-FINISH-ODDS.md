# The Hawks' finish odds and lottery chances — deep dive

Kyle, Dec 1 2026 (multiple choice): **"Build the playoff-chance model"**, then **"Every finish zone"** (a top-6 seed, the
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
  period 62. **Found Dec 1 2026; the calendar said Apr 11 until then.** Kyle: "Plan for Feb 10" (ruleset provision
  `schedule`; a question for Joey). 39 periods are left after period 23, one game each.
- **Points:** Fantrax's points-for is the points scored, once (the league's average rose about 125 a day through
  Nov 29 whether a period was a doubleheader or not), so a period's score is the points-for gained over its days.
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

### Study FO-1, pre-registered (Dec 1 2026, before the run)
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
