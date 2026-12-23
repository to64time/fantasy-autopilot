# Pre-registration: model v5, batch 2 (in-season updates, Double-A, spring playing time)

Written Wed Dec 23 2026, about 1:35 PM PST (its commit is the time), before `studies/model_v5.py` or any batch 2 code
is written or run. Kyle's card the same day, "All of it, values first", asked for batch 1 (`PREREG-model-v4.md`, PR
300) and then "in-season updates, Double-A and spring time before Mar 24. Each tested first." Nothing below changes
after the run; anything that has to change is an amendment, dated and committed before the stage it touches runs.

## What was already seen
- The deep dive (Claude doc "Baseball model deep dive: where it misses and how to improve it"; scripts in
  /mnt/project-files/mlb-model-deep-dive/, `analyze.py` section 9) blended preseason and first-half points per
  opportunity for the second halves of **2025 and 2026**, in sample, and found the best amounts there (hitters about
  400 PA, pitchers about 150 outs with quality starts left out). Those numbers are not used below: the amounts are
  fitted on training seasons only, walk-forward.
- The same deep dive counted the players today's build does not project (2024-2026): 138 with positive realized PAR,
  102 of them coming from Double-A. No Double-A projection was made or scored.
- Spring playing time has not been looked at.
So, as in batch 1, every stage needs its win in **2023**, the season nobody has looked at in season or for Double-A.

## Baseline (B1): today's build after batch 1
B0 of `PREREG-model-v4.md` (v0b rates, playing-time v1 M2a arms, pitcher rates v1, hitter rates v1, quality starts v1,
replacement R1) with the later seasons' aging curves (stage 3 there). In the first projected season B1 is B0. The
harness, seasons and out-of-sample rules are batch 1's (`studies/model_v4.py`): projections for S in {2018, 2019, 2021,
2022, 2023, 2024, 2025, 2026}, every fitted piece refitted on what was known after S-1, 2020 never a target. Test
seasons T = 2023, 2024, 2025, 2026.

## Stage 5: rest-of-season rates in season (ROS1)
Today the tools use the preseason projection all season. ROS1 blends it with what the player has done so far.

**Checkpoints.** The 1st of May, June, July, August and September of each season. Year to date (YTD) = regular-season
games from the season's first date through the day before the checkpoint; rest of season (ROS) = the checkpoint through
the regular season's last date (dates from MLB's Stats API seasons endpoint).

**Sources.** Hitters: MLB's Stats API `byDateRange` hitting rows, regular season (`gameType=R`), MLB only, one request
per window (summary kind), mapped with `lines.BAT_MAP`. Pitchers: MLB's day lines in the day-line store
(/mnt/project-files/mlb-pitching/day-lines), summed over each window. Fielding has no by-date rows in the Stats API, so
it is left out of what is blended and of what is scored.

**What is scored** (the rule reading). Hitters: *batting points*, every scored hitting stat in `BAT_MAP` (fielding,
cycles and pick-offs left out). Pitchers: *core points*, every scored pitching stat except quality starts (and no-hitters
and perfect games, which the day lines do not hold): innings, strikeouts, games started, complete games, shutouts,
saves, holds, blown saves, inherited runners stranded, pick-offs, walks, hit batters, wild pitches, balks, earned runs,
home runs. Quality starts are per start and the lineup run cannot read them year to date (MLB's season stats do not
carry them), so they stay at the projection.

**Preseason rate.** p0 = the B1 projection's batting points per PA (hitters) or core points per out (pitchers), from
its line for S (rates do not depend on its playing time).

**The blend.** rate = (p0 x K + y x n) / (K + n), with y the YTD points per PA (out) and n the YTD PA (outs). One K
per group: hitters (H, PA), starters (SP, outs), relievers (RP, outs), the group being the preseason projection's role
(a two-way player's hitting side is H, his pitching side SP or RP by projected start share, as batch 1).

**Rows.** Every player x checkpoint with a B1 projection of that side and 1+ ROS PA (out) in MLB. YTD may be empty
(then both builds predict the same). Prediction = rate x actual ROS PA (outs); B1's prediction = p0 x actual ROS PA
(outs); actual = ROS batting (core) points.

**Fitting K, walk-forward.** For test season S, each group's K minimizes the pooled ROS points RMSE over the
checkpoints of the training seasons before S in {2018, 2019, 2021, 2022, ...} (for 2023: 2018, 2019, 2021, 2022), on a
grid: H 25 to 4,000 PA in steps of 25; SP and RP 10 to 3,000 outs in steps of 10. The amounts that go in a model file
are fitted the same way on every season 2018-2026 (2020 left out).

**Metrics.** ROS points RMSE, pooled over the four test seasons and five checkpoints, per test season, per group, per
checkpoint (reported, not deciding); bias; and, reported only, "YTD only" (rate = y when n > 0).

**Gate.** Against B1: (1) pooled ROS points RMSE lower; (2) lower in at least 3 of the 4 test seasons, 2023 among them;
(3) no group (H, SP, RP) more than 2% higher. PAR is not scored: this stage changes rates in season, not playing time,
and the rest of season has no replacement level of its own.

**If adopted.** `mlb/models/ros-v1.json` (the three amounts, the seasons fitted, a checksum), a Python helper that
blends a projection with YTD lines for an as-of date, and the lineup run's in-season form in TypeScript: each day
rate's batting (hitters) or core (pitchers) share rescaled by rate / p0, YTD read from MLB's season stats in the
lineup run's MLB connection. That form needs each player's p0 in the day-rates file, so it goes live with the day-rates
rebuild below, on Kyle's card.

**The day-rates rebuild** (`leagues/baseball/day-rates-2027.json`) is not a model change and has no test of its own:
the file in force was made on Dec 11 from values tables that came before playing-time v1, pitcher rates v1, hitter
rates v1 and replacement R1, each of which passed its own pre-registered test. The rebuilt file is made from today's
values tables, shown beside the one in force (Gwinnett's players and the biggest movers) and goes in only on Kyle's
card.

## Stage 6: Double-A
Today a player with no MLB or Triple-A line in S-3..S-1 has no projection (value 0).

**Data.** MLB's Stats API season lines for Double-A (sportId 12; its leagues are all affiliated), the same requests as
the other levels (summary kind), every season the harness and the playing-time rows read.

**Translation, chained.** Each Double-A stat x (Triple-A / Double-A ratio) x (MLB / Triple-A ratio): the first ratio
from players with both a Double-A and a Triple-A line in one season, the second v0b's own, both by `mle_factors`' method
(weighted by the smaller sample, 60 PA / 45 outs at least) over the seasons v0b reads for S.

**Weight and target.** Double-A seasons count at 0.36 of an MLB season (v0b's Triple-A weight, 0.6, taken once more for
the level below; fixed, not tuned). The Double-A part of a record regresses toward the Double-A average translated to
MLB terms, as v0b does for Triple-A.

**Playing time, PT-AA.** Playing-time v1's M2a arms refitted with three more features, d0, d1, d2 (Double-A PA or outs
in A, A-1, A-2; in the basis as each plus its hinge, like a0..a2), on the playing-time rows plus the rows of players
with only Double-A time (same as-of seasons, same targets, same walk-forward: targets through S-1).

**Candidates.**
- **AA1, add only.** Every player with a Double-A line in S-3..S-1 and no MLB or Triple-A line there gets a projection
  from his Double-A record, with PT-AA's time. Every player B1 projects keeps B1's projection exactly.
- **AA2.** AA1, and Double-A lines also enter the record of the players B1 projects (weight 0.36, chained factors), with
  PT-AA's time for everyone.

**Population.** U = the players B1 projects plus the players AA1 adds; B1 counts the added ones at 0 points and 0 PAR.
Realized PAR as batch 1 (the season's own replacement from every MLB player, so it does not depend on who is projected).
The pitch-store rate fits apply to the added players as to any player without store rows.

**Gate.** Batch 1's three rules on U (pooled points and PAR RMSE lower; PAR lower in 3+ of 4 seasons with 2023; no group
more than 2% worse), and a fourth, because Double-A players matter most in later seasons: (4) points RMSE two and three
seasons ahead on U not more than 0.5% higher. AA1 is tested against B1; AA2 against the build AA1 leaves (AA1 if
adopted, else B1). Reported, not deciding: the added players alone (RMSE against 0, rank correlation of the top 100 by
projected points).

**International players** are not built: no allowed source has their stats. MLB's Stats API holds no Japanese or Korean
league stats (checked Dec 23 2026: sportIds 31 and 32 return nothing, and player histories show no such seasons), NPB's
own site forbids secondary use of what it posts, and FanGraphs and Baseball Reference are never scraped. Such a player
stays unprojected, as today.

## Stage 7: spring playing time (SP1)
Today's playing time reads what was known on Dec 1 (40-man rosters) and Dec 15 (injured-list announcements) of the
season before, all winter and spring.

**As-of date.** Seven days before the regular season's first date (the first morning of the spring roster check).

**New information.** The 30 clubs' 40-man rosters on that date; MLB transactions announced from Jan 1 of S through that
date (known at the announcement, as today).

**SP1.** The build stage 6 leaves, with every playing-time arm it uses refitted on the same rows with: `on40_dec` read on
the spring as-of date of the target season instead of Dec 1 of A; `elbow` also set by an injured-list placement naming
the UCL or Tommy John announced in that window; two new features, `il_spr` (any injured-list placement announced in the
window and not reversed by the as-of date) and `il60_spr` (the same, 60-day), in the basis as they are. Walk-forward as
batch 1: the arms for S are fitted on rows with targets through S-1. Rows whose target season had no spring (2020) are
left out as today.

**Gate.** Batch 1's three rules on the first projected season, against the build stage 6 leaves, on that build's
population.

**If adopted.** A spring model file beside `models/pt-v1.json`, used by every tool from the spring as-of date until the
season starts (before it, the Dec 1 model as today); `fa-mlb spring` reads it on the mornings before Opening Day.

## Order, results, merge
Stages run 5, 6, 7 (5 does not touch the others). A stage that fails leaves the build as it was. Results go to
`studies/results/model-v5-<date>.json` and docs/BASEBALL-MODEL-V5.md; side-by-side tables (values, bids, money, day
rates) to /mnt/project-files/ under `model-v5/`. One pull request and one merge card for the batch; nothing in force
(the bid list, the offer sheet, the day rates, the money and dynasty fixtures) changes without Kyle's word.
