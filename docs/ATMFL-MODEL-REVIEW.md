# What ATMFL runs, and what this repo takes from it (Oct 13, 2026)

Kyle asked for a deep dive on `to64time/atmfl` (his earlier HypeSeason model, Python, ~3,400 lines, last run Oct 10)
to make this repo's model better. The repo was cloned and read in full: `atmfl/*.py`, every study script under
`scripts/`, `docs/ROADMAP.md`, the fitted parameters under `data/`, the study reports and the Oct 4 deep-dive note.
This note records what it does, how its numbers compare with ours, and the decision on each piece. The one piece that
could be tested from the cloud today (ESPN as a second projection source) was run as a pre-registered study; the result
is in `docs/MODEL.md` → "ESPN weekly projections as a second source" (gate failed, nothing ships, code kept).

## 1. The model ATMFL runs

**Weekly projection** (`atmfl/model.py`): the mean of Sleeper's and ESPN's weekly stat-line projections, each rescored
under the league's rules (`atmfl/scoring.py`, verified to the hundredth on 384 rostered player-weeks of 2026), with
Yahoo's own projected points as a third voice in the current week (2 : 1 against Yahoo when both sources exist). The
mean is calibrated per position on the full 2025 season (actual = a + b × projection; slopes QB 0.92, RB 0.96,
WR 0.93, TE 1.06, K 0.75, DEF 0.99) with a residual spread that grows with the mean (WR 1.8 + 0.46 × mean, RB 1.9 +
0.45 × mean, QB 7.3 + 0.12 × mean). An in-season level term per position learns the current scoring environment,
shrunk toward zero with a prior worth 200 starter-weeks. QB only: a linear correction on implied team total, spread,
opponent's implied total and trailing snap / target / carry / red-zone shares (fit 2024, test 2025: RMSE 8.95 →
8.75); the same features were tried and dropped for every other position.

**Availability** (`p_available`): this week, Questionable 0.85 and Doubtful 0.25; later weeks, a per-position curve of
P(unavailable k weeks ahead | healthy now) measured on 2025 (QB 11% at k = 1 to 35% at k = 14, RB 6% → 20%, WR 7% →
23%, TE 10% → 26% and extended with WR's slope). Injured players get a hand-kept `data/injuries.json` (out_through,
p_return) or a default per Yahoo status (IR: out 3 more weeks then 0.6; O: this week then 0.7), and after the first
return week a geometric 0.6 per week.

**Roster value**: a 200-draw Monte Carlo over availability with common random numbers (the same uniform per player
and week across every roster compared), the best legal lineup in each draw, summed over the remaining weeks with
playoff weeks 15-17 weighted ×3 (a back-of-envelope title-odds derivation gives ×5; ×3 chosen because those weeks are
far out). A #2 running back inherits 30% of his lead's projection in the draws where the lead sits (pooled 2024-25:
mean 0.375, median 0.22, 33 pairs). Bench depth is therefore worth exactly the starts it would make.

**Win probability**: Normal on the lineup's mean and variance. `atmfl/upside.py` searches 1- and 2-swap
neighbourhoods of the mean-optimal lineup for a higher P(win) using residual correlations measured on 2025 (same-team
QB-WR1 +0.36, QB-TE1 +0.37, QB vs the defense he faces −0.50; QB-RB and WR-WR ≈ 0) and keeps a swap only for a
≥ 0.5 pp lift (none in the weeks it ran).

**Season simulation**: 20,000 seasons from the real schedule, current records and points-for tiebreak, the 6-team
bracket (byes for seeds 1-2, no reseeding), reporting playoff / bye / final / title odds.

**Trades** (`atmfl/trades.py`): market value from Yahoo's preseason and current rank mapped onto our own
value-over-replacement curve, blended toward current rank as the season goes on (weight 0.7 by week 7); P(accept) a
logistic heuristic of the other side's market gain and lineup gain; buy-low / sell-high tags from 30-spot rank moves;
veto risk above a 35% market gap. Not calibrated: no accepted or declined proposal has been recorded yet.

**Scorecard** (`atmfl/scorecard.py`): each run logs the lineup, win probability, projections and recommendations;
Tuesday grading records starter MAE, bias, bench points left, a Brier score, and counterfactual value of each
recommendation. Two weeks graded (2026 weeks 3-4): starter MAE 3.9 and 4.9, bias +0.3 and +1.9, Brier 0.21 and 0.26.

**Alerts** (`atmfl/breakouts.py`): usage spikes vs the player's own prior 3 weeks (snap +20 pp, target +10 pp, carry
+20 pp, red-zone +20 pp with ≥ 2 looks) and vacated volume when a lead back goes out.

## 2. What ATMFL tested and rejected (do not redo)
From `docs/ROADMAP.md` and the study scripts, all 2024 → 2025 unless noted:
- Recent over/under-performance vs projection: zero predictive value (no hot-hand feature). Matches our round 1.
- Vegas + usage corrections at TE (gain vanishes on the consensus base), RB, WR, K, DEF: nothing. Matches our H3.
- A separate touchdown model (red-zone share, carries, targets, implied total): QB +0.18 but overlapping the QB Vegas
  model; WR +0.013; RB/TE ≈ 0. Not adopted.
- Empirical (bucketed residual) score shapes vs the Normal: tail Brier within ±0.3%, matchup Brier 0.2298 vs 0.2295;
  the correlation-aware Normal 0.2296. Not adopted. Our 10,000-draw simulation draws independent Normals; this says
  adding same-team correlation would not move matchup win probability measurably.
- CBS projections: the pages ignore the season/week in the URL and always serve the current week, so there is no
  history to test. Untestable, unused.
- Learned source weights vs the plain mean of Sleeper + ESPN: no better at any position.
- Lineup efficiency of the other 11 managers: 94-100% of their projected-optimal lineup; no edge there.

## 3. Side by side with this repo

| Layer | ATMFL | This repo (v1.2) | Verdict |
| --- | --- | --- | --- |
| Base projection | Sleeper + ESPN stat lines, mean, rescored | FantasyPros consensus rank → points curve, 25% trailing usage, implied-total term | Different inputs, same accuracy class. On the one season both can be compared (2025, our harness): ESPN alone RMSE QB 6.76 / RB 4.04 / WR 3.63 / TE 3.16; our M3 7.10 / 4.03 / 3.65 / 3.18. ATMFL's own 2025 numbers (Sleeper+ESPN, its sample) QB 8.78 / RB 5.38 / WR 4.69 / TE 4.54 are on a different sample (projection ≥ 3, players who played) and are not comparable across harnesses. |
| Second source | Yes (ESPN + Sleeper, +0.02..+0.13 RMSE) | Tested this session with ESPN: +0.02..+0.13 RMSE, a wash on regret, gate failed | Replicated in size. Ship when a point-in-time 2026 history passes the gate. |
| Calibration | Linear per position on the last season, SD grows with mean | Same form, fit on the last training season | Same. |
| In-season level term | Yes, shrunk (prior 200 starter-weeks) | No (round 2 item 3) | Worth a study: our QB bias is +0.9, K +1.4; needs a walk-forward test within a season. |
| Market (Vegas) | QB only, linear with usage | Multiplicative elasticity QB 0.6, RB/WR/TE 0.3, K 0.5 | Both found QB is where it matters. |
| This-week P(play) | Q 0.85 / D 0.25 flat | Tiered play rates from the final report (startable: Q 0.81, D 0.05, O 0; deep lower), fit 2021-2023 | Ours is fitted; keep. |
| Later-week availability | 2025 curve of P(unavailable k ahead \| healthy) + hand-kept injury file | Status × weeks-ahead curves (Q/D/O) and IR curves by games missed and designation, fit 2021-2024, Brier-tested | Ours covers the injured; ATMFL's covers the *healthy* too (a healthy WR is 23% to be unavailable 14 weeks out). We apply the healthy rate flat. See item A below. |
| Rest-of-season value | Monte Carlo over availability, common random numbers, bench counts | Sum of expected means (mean × P(play)) of the best lineup each week; playoff weeks weighted by my chance of playing them | Ours weights playoff weeks by a simulated probability instead of a fixed ×3 (better founded). Ours gives bench depth no value beyond filling a slot. See item A. |
| Handcuffs | #2 RB inherits 30% when the lead sits (33 pairs) | None | Small, data-backed, only matters inside an availability simulation. Part of item A. |
| Win probability | Normal; correlation-aware swap search, ≥ 0.5 pp | 10,000 draws, independent Normals, optimizer on expected points | ATMFL's own test says correlation does not move the Brier; low priority. |
| Playoff odds | 20k seasons, real schedule, bracket | Simulated seasons from schedule, standings and forecasts (`playoffOdds`) | Same idea. |
| Trade acceptance | Market value from Yahoo ranks, heuristic P(accept) | "Helps me, does not hurt them" one-for-ones; Kyle approves every send | ATMFL's market value is the useful bit (what the other manager thinks a player is worth); P(accept) is a guess until proposals are logged. Needs Yahoo's rank page scraped (`scripts/yahoo_market.js` does it). Item B. |
| Scorecard | Live Tuesday grading with counterfactuals | `grade-week` job (scorecard + trade-ideas snapshot) | Same idea; ATMFL's counterfactual value of declined moves is a good addition. Item C. |
| Breakout alerts | Usage spikes and vacated volume | None | Cheap from snap counts we already ingest; alerts only, no decision weight (usage adds nothing to the forecast). Item D. |
| Yahoo's projection as a source | Current week, blended | Parsed from the team page, not used in the forecast | ATMFL: Yahoo ≈ Sleeper on 2026 weeks 1-2 (r .53 vs .51). Only testable live; the Tuesday grader can score it against ours each week for free. Item E. |

## 4. What to take, in order — status after the Oct 13 session
Studied and decided the same day (MODEL.md → "Taking ATMFL's ideas further"): A-i hazard **passed** its own gate but
its ladder step (V1) failed, so it is not in the live forecast; A-ii roster value: the simulation alone **passed** the
re-registered follow-up (Oct 14) and is live as decision-layer v1.3 (every trade grade, proposal and stash; no handcuff
share, no ×3); F level term **failed**; D breakout rules all **failed** (pipe
live, thresholds null); E built, live study running; C built; B built (psv path; page parser awaits a capture); G
done earlier (ESPN, failed its gate). The list as written before the session:
A. **Availability-simulated rest-of-season value** (ATMFL's roster Monte Carlo, with our fitted curves instead of its
   2025-only ones, plus a healthy-player hazard by position and the 30% handcuff transfer). This is a decision-layer
   change, so it needs its own evaluation design before it ships: hold out 2024 and 2025, value every Week-6 roster
   both ways, and score which valuation better predicts the roster's actual best-lineup points over the rest of the
   season. Expected effect: bench RBs and handcuffs gain value, stars lose a little; trade verdicts change at the
   margin. Largest expected gain of the list because every trade grade and stash sits on this layer.
B. **Market value from Yahoo's ranks** for trade proposals (what they will accept), kept separate from our value
   (what it is worth). Needs the Yahoo rank page captured on Kyle's machine; the executor can read it.
C. **Counterfactual grading** of declined and taken moves in `grade-week`: added-player minus dropped-player points
   from the week of the recommendation on. Free, and the only way P(accept) and the waiver thresholds get calibrated.
D. **Breakout alerts** from snap counts and targets (we ingest both): a note on the Tuesday scorecard, never a move.
E. **Yahoo's projection scored live** by the grader beside ours, so that in a few weeks we know whether it is worth a
   third-voice blend in the current week.
F. **In-season level term** (round 2 item 3): a walk-forward study inside 2024 and 2025 of a shrunk per-position bias.
G. **Second projection source**: the ESPN study above; re-run on 2026 point-in-time lines; Sleeper the same way once
   `api.sleeper.app` is reachable from the worker.

Not taken: the fixed ×3 playoff weight (ours is the simulated chance of playing the week), the hand-kept injury file
(ours is fitted from nflverse reports and rosters), the ×0.6 geometric return after IR (ours is the IR curve), the
correlation search (no measurable gain by ATMFL's own test), CBS (untestable), the touchdown model (rejected there).

## 5. Data ATMFL holds that this repo can use
- `data/sources/espn_<season>_w<WW>.json`: ESPN projections 2024, 2025 and 2026 weeks 1-17 (fetched Sep-Oct 2026;
  the 2024-2025 files are after-the-fact pulls, see the caveat in MODEL.md). Copied to `data/raw/espn/` for the study.
- `data/yahoo/market_w3..5.psv`: Yahoo's preseason and current ranks, percent rostered, for every rostered player
  (the market-value input, item B). `data/yahoo/league.json` (not in the clone: gitignored there) holds the declined and
  pending trade lists `leagues/leagues.json` still needs from Kyle's machine.
- `data/calibration_cons.json`, `data/feature_model.json`, `data/availability_2025.json`, `data/handcuff_2025.json`:
  the fitted numbers quoted above, for cross-checks.
- `reports/log/*.json` and `reports/scorecard.json`: twelve logged runs and two graded weeks of 2026, the only live
  record of a model's error on this league so far.
