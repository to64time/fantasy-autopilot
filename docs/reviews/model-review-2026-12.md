# Model review, December 2026 (NFL HypeSeason first, then NBA Hawks)

Written Sun Dec 6 2026 for Kyle. Read-only review: no code, config, fixture, ledger or database row was changed; nothing
was done on Yahoo, Fantrax, FODS or Sleeper; the Yahoo scheduled task and the executor loop were left alone. Throwaway
analysis scripts and their outputs are in `scratch/model-review/` (untracked; nothing is committed or pushed). Free data
only: the live system's own Supabase snapshots (read with SELECT only), the ATMFL repo as it sits on this PC, and two
sportsdataverse files (CC BY 4.0). No lookahead: every projection scored below was made before the game it forecasts
(the live logs keep the latest run before each kickoff or tip), and the one new study (NBA GTD) uses the 07:00 UTC
injury snapshot of the game day and learns its rates on earlier weeks only.

**The short version.** Both forecast models are in good shape and I recommend keeping them as they are. Nothing about
the projection math cleared your bar for a change. The gains I did find are in the inputs around the models:

1. NFL: a second automation (ATMFL's three Claude scheduled tasks) is setting your Yahoo lineup on its own, outside the
   ledger and the Approve rule. It changed your lineup on Dec 5. This is the most important finding, and it's your call.
2. NFL: Yahoo's projection only got a fair test in 4 of the 6 live weeks, because the PC executor didn't import rosters
   from Nov 2 to Nov 19. Only 1 week counted toward the pre-registered gate, so the study can't finish this season as
   built. When Yahoo's numbers were fresh, they were slightly better than ours.
3. NBA: the GTD factor of 0.5 is right on average (GTD players played 53% of the time). But ESPN's comment says
   "probable", "questionable" or "doubtful" in about 80% of GTD rows, and those groups play 95%, 56% and 3% of the
   time. Using them cut the Brier score from 0.250 to 0.200 out of sample, and the gain is clear and consistent. For
   your roster the lineup effect is small (7 GTD player-days in 44 days).
4. Public projections: Yahoo and FantasyPros are logged for NFL. ESPN and Sleeper aren't logged for either sport, and
   neither are Fantrax's own NBA projections. Logging them is cheap and free.

---

## Where your notes and the code disagree

| Your note | What the code and data say |
| --- | --- |
| The HypeSeason NFL model is in `to64time/atmfl`. | The **live** NFL model is fantasy-autopilot's `nfl-forecast-v1.2` (`packages/models`, `fixtures/models/nfl-v1.json`, TypeScript), with decision layer v1.4 (`packages/decisions`). ATMFL is the older Python system. This repo takes ATMFL's league data and settings and some of its ideas (`docs/ATMFL-MODEL-REVIEW.md`), but not its model. |
| ATMFL is a reference repo / its scans are retired (CLAUDE.md says "ATMFL's report-only scans are retired"). | **ATMFL is running again and writing to Yahoo.** Three enabled Claude scheduled tasks run it: `yahoo-ff-daily-scan` (daily at 8:09 AM, "set optimal lineup, recommend add/drops"), `yahoo-ff-gameday-check` (Sun 8:35 and 11:35 AM, "swap in the best eligible bench player") and `yahoo-ff-primetime-check` (Sun/Mon/Thu 3:45 PM). ATMFL commit `e61f072` (Dec 5): "Lineup: Allgeier into W/R for Egbuka (verified on Yahoo)". Its heartbeat shows runs today at 10:40 AM and 11:48 AM. Those writes skip the ledger, the Approve rule ("every HypeSeason lineup waits for Kyle's Approve") and the idempotency keys. They also use a different projection (ATMFL's Sleeper+ESPN mean), so the two systems can undo each other's lineups. |
| NFL moves run from the Windows task "Fantasy Autopilot - Yahoo executor loop", with Trigger.dev's cloud browser as backup. | Agrees: the task exists and shows Running (checked read-only with `schtasks /query`). The loop wasn't importing rosters from **Nov 2 to Nov 19** (no `roster-import` snapshots in that window), which is what made Yahoo's numbers stale in weeks 9 and 10. |
| NFL: no FAAB. | Agrees: the ruleset's `no-faab` rule says "a 2-day rolling priority list with no add limits". |
| NBA data stack: sportsdataverse, Sleeper and ESPN fantasy projections. | **Only part of that is true.** The NBA model uses sportsdataverse ESPN box scores (history and the current season), ESPN's injury list (the sportsdataverse snapshot plus ESPN's live endpoint), ESPN depth charts, and ESPN athlete news. **Sleeper isn't used** (it's only described in `docs/NBA-DATA-SOURCES.md`). **ESPN fantasy projections aren't used or logged.** Rosters come from Fantrax, and salaries from FODS (read nightly). |
| GTD players are valued at half as a placeholder until there's an injury model. | Agrees: `AVAILABILITY_FACTOR` in `packages/planner/src/nba/expected.ts` sets GTD 0.5, OUT/OFS 0, and "unknown" 0.75. The rest-of-season value uses the same table. The model doc calls it untestable until a season of snapshots exists. Six weeks of 2026-27 snapshots now make it testable (NBA section 4 below). |
| The league runs on Fantrax this season; FODS automation is kept for later. | Agrees for lineups (Fantrax `auto`, the FODS lineup connector kept for the move). Note that FODS **salary reads are already live** every night. |
| The league CBA, Oct 2026 edition, is the rulebook. | Agrees: `leagues/hawks/cba/Dynasty-Association-CBA-2026-27-2026-10-09.pdf`, digested in `docs/CBA-DIGEST.md`. |
| (Backlog) "a model check after Dec 15". | HANDOFF's item is **FO-1c after Dec 15**. That's the NBA *finish-odds / lottery* re-check (`docs/NBA-FINISH-ODDS.md`), not a projection check. This review covers the projection side. FO-1c is still open. |

---

## NFL — HypeSeason (Yahoo, ATMFL2013)

### How it works today
- **Projections** (`packages/models/src/forecast.ts`, `nfl-forecast-v1.2`, fit 2021-2024):
  1. Start from the FantasyPros weekly expert consensus rank, turned into points with a rank curve per position (fit
     on earlier seasons).
  2. Blend that 75/25 with a usage projection: trailing stat rates (half-life 4 games, shrunk toward the position
     average) scored under HypeSeason's exact rules.
  3. Multiply by a Vegas implied-total factor (elasticity QB 0.6, RB/WR/TE 0.3, K 0.5, DEF 0).
  4. Calibrate linearly per position, with a Normal spread whose SD grows with the mean.
  5. P(play) comes from the final injury report, by rank tier (startable: no tag 0.97 to 0.99, Q about 0.8, D about
     0.05, O 0).
  6. Later weeks use the rest-of-season rank (`laterRank: ros-order`), the status-by-weeks-ahead availability curves
     and the IR return curves.
- **Start/sit** (`packages/decisions/src/lineup.ts`): an exact search over slot assignments that maximizes expected
  points (mean × P(play)). It always fills every slot, and locked players stay where they are. `@fa/rules` validates
  the result, and every lineup waits for your Approve. The planner runs again before each kickoff window (Thursday,
  Sunday 8:30, 11:35/11:55, 3:50 PM, Monday), so late inactives are picked up.
- **Waivers / free agents** (decision layer v1.4): each move is valued by the simulated rest-of-season roster value
  (availability drawn inside the simulation, playoff weeks weighted by your chance of playing them). K/DEF streaming
  has its own one-week rule (`streaming.ts`). With no FAAB, a pickup is just a priority-list claim.
- **Injuries:** this week, play rates by tier from the final report. Later weeks: Q/D/O × weeks-ahead curves and IR
  curves by games missed (all fitted and Brier-tested in `docs/MODEL.md`), plus your own injury overrides.

### Lens 1 — code and logic audit
- **Scoring matches the league.** Two independent checks: ATMFL's `scoring.py` reproduces Yahoo's posted points on
  all 384 rostered player-weeks of weeks 1-2 to the hundredth. This repo's rescoring rebuilds Yahoo's posted points
  exactly (± 0.01) on 165/165, 164/164 and 165/165 rows (MODEL.md, the B1 check).
- **Roster and playoff rules match.** The ruleset has 6 playoff teams in weeks 15-17 (source: Yahoo settings), no
  FAAB, and a 2-day rolling waiver.
- **Logic:** no new bugs found in the forecast, optimizer or calibration code I read. Two documented approximations
  remain, both known and small:
  - A defense's points-allowed bracket is scored at its projected mean, not as an expectation over the spread
    (`projectedStats` comment, BUG-074).
  - Questionable players get one flat tier rate, with no late-game option value. The optimizer uses expected points
    and doesn't explicitly value starting a Q player in a late game while holding a later-kicking backup. The pre-game
    re-runs cover most of that.
- **Operational issues (outside the model, but they decide outcomes):**
  - The ATMFL scheduled tasks above write lineups outside the ledger.
  - The Nov 2-19 import gap.
  - The live source study's counting rule rejected 5 of 6 weeks. Weeks 9 and 10 failed for real (Yahoo's numbers
    were 140 and 308 hours old). Weeks 8, 11 and 12 had fresh Yahoo numbers (median age 1.7 to 15 hours) but still
    failed "same-week import". That looks like the rule being stricter than intended (probably the Thursday game's
    players taking an import from before the Tuesday roll), not a real problem with the data.

### Lens 2 — this season, replayed point in time
The live system logs, for every player on all 12 rosters, the projection it made before his kickoff. Next to it are
Yahoo's projection (from the latest roster import before kickoff) and FantasyPros' projected points. Tuesday's
`grade-week` scores them. Weeks 7-12 (1,045 player-weeks; `scratch/model-review/nfl_live.py` pools the Supabase `grade`
snapshots):

| Source | Pooled MAE | Mean within-position Spearman | Bias |
| --- | --- | --- | --- |
| **Ours (v1.2)** | **4.23** | **0.38** | −0.29 … +0.61 by week |
| Yahoo | 4.47 (inflated by weeks 9-10's stale numbers) | 0.35 | −1.10 … −0.11 |
| 50/50 blend | 4.30 | 0.38 | |
| 2:1 ours:Yahoo | 4.26 | | |
| FantasyPros (mapped) | 5.05 | | |

On the 527 rows where Yahoo's number was under 24 hours old: ours **4.39**, Yahoo **4.32**, blend **4.31**, a 0.07
point edge for Yahoo and the blend. The seed weeks rebuilt from ATMFL (weeks 1, 2, 4, 5) said the same thing: Yahoo
was 0.13 better pooled, the blend 0.13 better, and Yahoo's rank correlation was a little higher.

Calibration: our bias is within ±0.6 every week. On Questionable player-weeks (n = 46) the bias averages +0.3, inside
the ±0.5 the Y2 claim allows. Weeks 1-6 had no live log from this system. ATMFL graded its own weeks 3-4 (starter MAE
3.9 and 4.9).

The multi-season walk-forward record (2022-2024, re-run Nov 30) still holds. v1.2's M3 beats the consensus-rank
baseline by +0.45 [+0.02, +0.86] points of regret per team-week. In that run, every later candidate (the level term,
ESPN as a second source, breakout rules, MED/R1 later ranks except the one shipped) failed its gate or shipped.

### Lens 3 — points left on the bench
- **Your team, weeks 7-12:** 521.1 points scored against a hindsight best of 578.7, so **90.1% captured**, 9.6 points a
  week left on the bench. By week: 1.8, 18.9, 15.0, 2.4, 3.1 and 16.3. Your saved lineup was the plan's lineup in
  every week with an import (week-review snapshots), so "model vs you" is 0.
- **All 12 rosters, each source's best lineup against the hindsight best** (team-week regret):

| Source | Mean regret | vs ours (negative = better) | Weeks better |
| --- | --- | --- | --- |
| Ours | 9.31 | — | — |
| 2:1 ours:Yahoo | 8.82 | −0.49 ± 0.44 (SE, 6 weeks) | 4 of 6 |
| 50/50 blend | 9.14 | −0.17 ± 0.51 | 3 of 6 |
| FantasyPros | 9.46 | +0.15 ± 0.63 | 3 of 6 |
| Yahoo | 10.36 | +1.05 ± 1.29 | 2 of 6 |

In the 4 weeks with fresh Yahoo numbers, the 2:1 blend's edge is −0.68 ± 0.61. **None of these is distinguishable
from zero.** The design note predicted this: 8 weeks can only detect about a 1-point effect.

### Lens 4 — public projections
- **Yahoo:** logged live, results above. It's about even with ours, slightly better when fresh, and much worse when
  stale.
- **FantasyPros projected points:** logged. After the walk-forward map it's clearly worse (MAE 5.05) and adds no
  information beyond the rank we already use. This is the Y4 claim, confirmed.
- **ESPN:** ATMFL's `data/sources/espn_2026_wNN.json` files exist, but each daily scan overwrites them, and ATMFL
  didn't run from Oct 14 to Dec 5. So no pre-game ESPN numbers survive for weeks 7-12. The 2025 study (MODEL.md): ESPN
  alone is about even with ours, and adding it failed the gate.
- **Sleeper:** not logged anywhere this season.

### Recommendations (ranked)
1. **Decide which system owns the HypeSeason lineup before the playoffs (week 15 kicks off Dec 17).** The evidence is
   the scheduled-task list, ATMFL commit `e61f072`, and today's heartbeat.
   - Expected gain: it removes the risk of a lineup flip-flop or a move that bypasses your Approve. Neither model beats
     the other on the 2025 evidence, so the cost of one system undoing the other is all downside.
   - Effort: minutes. Risk: none to the model.
   - **Ship before playoffs.** Options: pause the three ATMFL tasks (they're yours to pause; I didn't touch them), or
     make them read-only (report but don't save).
2. **Keep the PC executor importing (and alarm on a gap).** The Nov 2-19 gap cost two weeks of the Yahoo study and
   left the planner on old rosters.
   - Gain: data quality, not points directly. Effort: small (a watchdog alert when the newest `roster-import` is more
     than 24 hours old in season). Risk: low.
   - **Ship before playoffs** if the watchdog doesn't already push on it.
3. **Fix the live source study's "same-week import" rule** so that weeks with fresh Yahoo numbers (8, 11, 12) count.
   - Gain: the Yahoo-blend question can be answered (at best 6 counted weeks this season, so the season-end re-check
     is the realistic decision point). Effort: small (`gradeSources` in `packages/planner/src/sources.ts`). Risk: none
     to decisions (grading only).

### Keep as is
- **The v1.2 forecast** (rank curve + 25% usage + Vegas + calibration). It's best on pooled MAE this season (4.23) and
  well calibrated, and it beat the baseline on three held-out seasons. There's no measurable room left with the
  sources we can test. Plainly: it's about as good as these inputs allow.
- **The lineup optimizer.** It's exact, legal, and re-runs before every kickoff window. 90% capture over weeks 7-12 is
  normal for weekly NFL variance, since most of the 9.6 points left per week couldn't be known in advance.
- **This-week P(play) tiers and the availability/IR curves.** They're fitted and Brier-tested, and the live Q bias is
  +0.3.
- **The decision-layer roster value (v1.4).** It passed its re-registered studies, and nothing this season contradicts
  it.

### Considered, not recommended
- **The 2:1 or 50/50 Yahoo blend for the current week.** It's directionally better when Yahoo is fresh (MAE −0.07,
  regret −0.5 to −0.7 per team-week), but on 4 usable weeks the interval easily includes zero, and Y5's gate needs 8
  counted weeks. It doesn't clear the bar. Revisit at season's end, together with recommendation 3.
- **An in-season level term.** It failed in October (MODEL.md F), and this season's bias is small (within ±0.6).
- **Correlation-aware (stacking) lineups.** ATMFL's own test found no measurable win-probability gain.
- **Changing the skill-player pickup threshold.** Your 3 taken or alerted skill pickups realized −0.4 to −0.7 per week
  against +1.5 to +2.1 expected. Streaming K/DEF realized +6.9 per week against +4.7 expected (7 moves). That's far
  too few moves to recalibrate anything. The C1/C2 claims are scheduled for weeks 6-17.
- **Trade-idea quality.** Some ideas ("give DEN D/ST for Amon-Ra St. Brown") are unrealistic offers. The trade
  deadline has passed (Nov 28), so it's moot until next season. I noted it for the market-value layer.

### Data gaps that limited the NFL review
- Weeks 1-6 have no live log in this system, and ATMFL's are retro scrapes for weeks 1, 2 and 4.
- Yahoo's numbers were stale in weeks 9-10 (the import gap).
- No pre-game ESPN or Sleeper projections were saved for weeks 7-12.
- Per-row data isn't stored in the grades (only aggregates). That made week-level bootstraps the finest unit
  available. This was fine for a decision but limits per-position detail.
- Week 13 is in progress and isn't scored.

---

## NBA — Atlanta Hawks (Fantrax H2H points, The Dynasty Association)

### How it works today
- **Projection** (`fixtures/models/nba-v1.json` = `nba-daily-v1.5`, `packages/models/src/nba/projection.ts`):
  1. Exponentially weighted minutes (half-life 3 games; × 0.95 on the first game back from a 5+ game absence).
  2. × EW points per minute (half-life 15; 100 pseudo-minutes toward last season, then toward the league rate).
  3. × home/away × back-to-back × (opponent allowed ÷ league)^0.96. Scored with the league's live Fantrax values.
- **P(plays) tonight:** ESPN's tag when he's listed (OUT/OFS 0, **GTD 0.5**, unknown 0.75). Otherwise the 3-game
  appearance rate, lifted to 0.55 / 0.72 one or two games into a return.
- **Rest of season:** half 3-game and half 20-game share, plus the round-6 offsets after an absence.
- **Lineup:** `planDailyLineup` picks the best legal 2 G / 2 F / C / FLEX by expected points, saved on `auto` at 9 AM,
  3 PM and 30 minutes before the first tip.
- **Free agents / waivers** (`packages/planner/src/nba/free-agents.ts`): two lists, by your choice of Oct 28:
  - "Help now": this season's lineup points per remaining team game.
  - "Stash for 2029-30": age 25 or under, by the dynasty curve's value in the compete season.
  - Each pick carries the CBA routes (two-way, G-League claim, standard contract with the exception and fee math).
  - Nothing signs anyone.
- **Dynasty value** (`docs/NBA-DYNASTY.md`): the aging curve A2 / Y1 and the draft-slot curve S1, weighted by season
  0.5 / 0.7 / 0.9 / 1.0 / 1.0 in trade grades.

### Lens 1 — code and logic audit
- **Scoring** matches the ruleset (Fantrax's live values: PTS, AST, DREB, OREB, STL, BLK, 3PM, FTM, FG miss, FT miss,
  TOV), and every rule cites its source. My scratch scorer mapped all 11 rules with no unmapped stat.
- **Roster rules:** 2 G / 2 F / C / FLX daily, a 15-man main roster, IR outside the 15, two-way and G-League routes per
  CBA pages 3-4. These are encoded with page citations.
- **No new code bugs found.** The audits (H0, F1) already fixed the season-boundary and appearance-history bugs. One
  oddity checked and not a bug: several graded days show 0 projected and 0 played for all 14 players (Nov 3, 5, 24, 26
  and Dec 5). Those were light slates (0 to 6 NBA teams playing; Nov 26 was Thanksgiving), and none of the players then
  on your roster had a game. I checked this against the 2026-27 box scores (Ayton's Nov 24 game came before he joined
  the Hawks).
- **The 2027 season is a frozen holdout** (`guardHoldout`). I did not replay the projection through the harness on
  2026-27, because that would burn the pre-registered holdout. The in-season numbers below come from the live grades
  instead.

### Lens 2 — this season (live grades, point in time)
From the `hawks-grade` snapshots (200 Hawks player-days with expected > 0, Oct 23-Dec 5;
`scratch/model-review/hawks_live.py`):
- **MAE 6.37, RMSE 7.96.** Within-day Spearman 0.57 (26 days with 4+ players).
- **Bias +1.77** (actual above expected), or +2.46 on games played. It's consistent across halves (+2.3 then +2.6)
  and across 8 of 10 regular players. Biggest: Poole +5.4, Peterson +3.9, Kuzma +3.9, Ejiofor +3.6.
- **DNP rate** among players we expected to play: 13%.

The positive bias is roster-specific so far. Young or improving players are pulled toward last season's rate or the
league's, and the D1 early-season level study failed on history. A uniform bias doesn't change which players start
(lineups rank by relative value). It does make your matchup odds a bit pessimistic. It's worth watching, but it's not
a change yet (see "Considered").

### Lens 3 — points left on the bench
44 graded days: the recommended lineups scored **2,338.5 of a hindsight best of 2,432.0 (96.2%)**, 2.1 points a day
left on the bench. 10 days had any gap, and the largest were Nov 15 (−33.3), Nov 4 (−17.5) and Dec 2 (−13.5). From Nov
20 to Dec 5 (lineups on `auto`), the saved lineup was the recommended one every day. The lineup as it stood at plan
time would have scored 360.5 points against 847.5 saved over those 14 days, although part of that baseline is just
yesterday's lineup carried over.

### Lens 4 — public projections
**No public NBA projection was saved this season, so a comparison isn't possible.** ESPN fantasy projections and
Sleeper aren't read, and Fantrax shows its own projected FPts on the lineup page we already read, but they aren't
stored. Recommendation 2 below starts that log.

### Lens 4b — the GTD half-value rule (new study; `scratch/model-review/nba_gtd.py`, output `nba_gtd.json`)
Data: sportsdataverse's daily ESPN injury snapshots (07:00 UTC, before the day's games) and 2026-27 box scores through
Dec 5. That's 43 snapshot days and 516 GTD player-days where the team had a game. Played = minutes > 0.

| Tag | n | Played | Rate (95% CI) |
| --- | --- | --- | --- |
| OUT | 1,480 | 2 | 0.001 |
| OFS | 67 | 0 | 0.00 |
| **GTD (all)** | 516 | 275 | **0.533 (0.49-0.58)** |
| GTD, comment says "probable" | 87 | 83 | **0.95** (0.91-1.00) |
| GTD, "questionable" | 300 | 168 | **0.56** (0.50-0.62) |
| GTD, "doubtful" | 40 | 1 | **0.03** |
| GTD, no cue | 65 | 13 | 0.20 |

When a GTD player does play, he scores 0.947 of his own season average. So the implied flat factor is 0.533 × 0.947 =
**0.505, and the 0.5 placeholder is right on average.**

**Walk-forward** (rates learned on ISO weeks 43-45, scored on weeks 46-49, n = 271):
- Brier: flat 0.5 gives 0.250, the learned flat rate 0.254, the comment cue **0.200**.
- The difference is **−0.050, 90% CI [−0.061, −0.038]** (day-block bootstrap).
- The test-period rates repeat the training ones: probable 0.96 (47), questionable 0.61 (172), doubtful 0.00 (17).

This clears the bar on calibration. The decision effect for your roster is small: 7 Hawks GTD player-days with a game
in 44 days. One lineup choice would have flipped (Poole as "probable" on Nov 4), and it was worth about 0 in realized
points.

**Caveats:** the snapshot is the morning one, and the live list at lock may have moved by then. The comment cue is
text matching on ESPN's writer comments, which the live feed already carries (`comment` in `@fa/ingest` NBA
injuries).

### Recommendations (ranked)
1. **Replace GTD 0.5 with the comment cue**: probable about 0.95, questionable about 0.56, doubtful about 0.03, no cue
   about 0.2. Keep 0.5 when the comment can't be read, and re-learn the rates each month on the season so far. It
   applies to tonight's lineup, the matchup odds, and the rest-of-season next game.
   - Evidence: the walk-forward above (−0.050 Brier, consistent across weeks).
   - Expected gain: better P(plays) on every GTD row. For Hawks lineups, about one better start/sit call a month.
   - Effort: small. The comment is already parsed; this is one table and a regex in `expected.ts` /
     `availabilityFactor`, plus a pre-registered entry in the ledger.
   - Risk: low. A missed cue falls back to 0.5, today's value.
2. **Log public projections next to ours, starting now** (both sports): Fantrax's projected FPts from the lineup read
   (NBA), and ESPN and Sleeper weekly projections into the NFL `sourceLog`.
   - Gain: it makes lens 4 possible next season, and it's the only route to a second-source blend.
   - Effort: small to medium. Cost: $0 (pages already read, or free public endpoints). Risk: none to decisions.

### Keep as is
- **The v1.5 projection.** It's well tested (rounds 1-6, H0, F1), and the live within-day rank correlation is 0.57.
  The bias doesn't change lineups, and the 2027 holdout decides it in April as planned.
- **The daily lineup optimizer and `auto` saves.** 96% captured, 2.1 points a day left on the bench, and most of that
  is unknowable variance.
- **OUT/OFS = 0.** Confirmed: 2 of 1,480 OUT players played.
- **The dynasty curves and season weights.** They were tested in their own studies (Y1, RD, S1), and nothing this
  season bears on them yet.

### Considered, not recommended
- **A 2026-27 level correction for the +1.8 bias.** It's seen on your roster only (n = 200, a handful of players) and
  could be young players improving. The early-season level study D1 failed on history, and a league-wide check means
  opening the frozen holdout. Re-check in April with the holdout (H0 `--final-holdout`).
- **One combined free-agent score** (win-now plus dynasty, using the trade grades' 0.5/0.7/0.9/1.0/1.0 weights) instead
  of two lists. It would make the trade-off explicit, as you asked, but there's no history of free-agent pools to test
  it on. It's a design choice for you, not an evidence-backed change.
- **A "days on the GTD list" factor.** Repeat-day GTDs play more (0.66 vs 0.48), but the comment cue mostly covers it.
  Adding both is fitting noise at n = 516.

### Data gaps that limited the NBA review
- No public projection was saved, so lens 4 isn't possible.
- The live grade has only 200 Hawks player-days, because so many Hawks are OUT.
- The injury snapshot is a morning one, not the one at lineup lock (the live `nba-injuries-live` snapshots are in
  Supabase and could tighten this).
- I didn't run a league-wide 2026-27 projection replay, out of respect for the frozen holdout.

---

## What's next
- Your picks on the questions in the thread decide what gets built. Each build follows the repo's rule: a
  pre-registered entry, a backtest re-run, then ship.
- FO-1c (NBA finish odds) is still due after Dec 15, separately from this review.
- At NFL season's end: re-run the Yahoo-blend gate with whatever weeks the fixed counting rule admits.
- April 2027: the NBA holdout (H0 / F1), including the bias question above.
