# NBA daily projection — deep dive (the Hawks, Fantrax H2H points)

The NFL model's evidence is in `docs/MODEL.md`; this is the NBA counterpart. Same rule (CLAUDE.md → Models): a layer
ships only after its sources, hypotheses, baselines and backtest are written down, and only if it beats what is live.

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
