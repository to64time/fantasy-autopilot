# Pre-registration: model v4, batch 1 (quality starts v2, parks and Triple-A leagues, aging by stat, upside)

Written Wed Dec 23 2026, about 1:30 PM PST, after the deep dive of the same day (Claude doc "Baseball model deep dive:
where it misses and how to improve it"; scripts and numbers in /mnt/project-files/mlb-model-deep-dive/) and before
`studies/model_v4.py` is written or run. Kyle's card the same day, "All of it, values first", asked for these four
fixes first. Nothing below changes after the run.

## What was already seen, and the unseen season
The deep dive scored today's build on 2024, 2025 and 2026 and looked at its misses by stat, team, Triple-A league, age
and projected PAR; that is where these four fixes come from. No design choice below is tuned on those numbers (every
fixed amount is a standard choice named as such, or is estimated inside the training seasons), but the test seasons
have been looked at. So, as in `PREREG-values-v3.md`, **2023 is added as a test season nobody has looked at end to end**
(the deep dive scored 2023 projections only at two and three seasons out, for 2024 and 2025), and every adoption needs
the new piece to win there.

## Baseline (B0): today's build
v0b's rates, playing-time v1 (M2a arms), pitcher rates v1, hitter rates v1, quality starts v1, replacement levels from
the two real seasons before (R1, `PREREG-values-v3.md`), values at the PAR of the projected line, floored at 0.

## Out of sample, for every projected season S
Projections are made for S in {2018, 2019, 2021, 2022, 2023, 2024, 2025, 2026} (2020 is never a target). For each S,
every fitted piece is refitted on what was known after S-1: the playing-time arms on the playing-time study's build rows
with targets through S-1 (values v3 used targets through 2024 for 2026; here it is S-1 for every S, so B0's 2026 numbers
differ a little from values v3's); the pitcher- and hitter-rate fits on target seasons 2017..S-1 except 2020; replacement
rates from the two seasons before S (2020 skipped); every new piece below likewise. Quality starts are MLB's day lines
(exact counts: one start that day, 18+ outs, 3 or fewer earned runs), read from the day-line store
(/mnt/project-files/mlb-pitching/day-lines) and checked against `qs.exact_counts` where both exist (2022-2026).

## Test seasons and metrics
Test seasons T = 2023, 2024, 2025, 2026. On every player B0 projects for T (the same rows for every candidate):
- **points RMSE** (season points, rule reading) and **PAR RMSE** (realized PAR exactly as values v2/v3: the season's
  own replacement from every MLB player), pooled over the four seasons and per season;
- by group, on the projection's role: hitters (H), starters (SP), relievers (RP); two-way players count in the pooled
  numbers only;
- two and three seasons ahead (points only, no replacement for later seasons): projections for S scored on S+1 (h = 2,
  T = 2023..2026, S = 2022..2025) and S+2 (h = 3, S = 2021..2024);
- secondary, reported and not deciding: bias, the projected top 450 (PAR RMSE, rank correlation), Rockies players,
  Pacific Coast League players.

## The gate, the same for each stage
A candidate is adopted when, against the build it would change:
1. pooled points RMSE is lower, and pooled PAR RMSE is lower;
2. PAR RMSE is lower in at least 3 of the 4 test seasons, **2023 among them**;
3. no group (H, SP, RP) has a pooled points RMSE or PAR RMSE more than 2% higher.

The stages run in this order, each on the build the stages before it left: 1 quality starts, 2 parks, 3 aging, 4
upside. A stage that fails leaves the build as it was.

## Stage 1: quality starts v2
v1 (`PREREG-qs-v1.md`) is share = ramp(IP/GS from 4 to 5) x logistic(b0 + b_era (ERA - 4)), fit on 2025 alone with each
pitcher's actual ERA and IP per start. Two candidates:
- **QS2a**: share = ramp(IP/GS from 4 to 5) x logistic(c0 + c1 (ERA - 4) + c2 (IP/GS - 5.5) + c3 E), where ERA and IP/GS
  are the **projection's** (27 x projected earned runs per out; projected IP per start), and E is the league's
  environment: logit of MLB's quality-start share (quality starts over single-start days) in the season before S, 2020
  skipped (S = 2021 reads 2019). Fit by maximum likelihood, each pitcher's quality starts binomial in his single-start
  days, on every pitcher with 5+ such days in a training season S' and a pitcher line in its projection, S' from 2018
  to S-1 except 2020 (for S = 2018 and 2019, which have fewer than two such seasons, v1 is used; they are training rows
  only, never test seasons). Projections for the training rows are the same build's, out of sample.
- **QS2b**: QS2a, and the depth each pitcher's IP per start is regressed toward (10 starts' weight, unchanged) is the
  league's IP per start of the season before S (2020 skipped) instead of the three seasons before pooled.
Both go through the gate against B0. If both pass, the one with the lower pooled points RMSE is adopted.

## Stage 2: parks and Triple-A leagues
Past lines are put in a neutral park before they are weighted, and the projection is put back in the player's park
for S.
- **Park factors**, for each stat in {singles, doubles, triples, home runs, unintentional walks, strikeouts, hit by
  pitch, runs} per plate appearance, from the pitch store (MLB 2015-2026, Triple-A 2022-2026): for each park and season,
  the rate in its games (both teams) over its home team's rate in road games (both teams), corrected for the home park
  missing from the road set (f = N x raw / (N - 1 + raw), N the parks its team's road games are spread over: MLB 30,
  PCL 10, IL 20). MLB parks are venues (MLB's game list), so a moved team starts a new park; Triple-A parks are home
  teams. A season's factor is the plate-appearance-weighted mean of log f over that season and the two before (2020
  skipped where another season is there), shrunk toward 0 by reliability r = var_true / (var_true + var_noise), with
  var_noise the binomial variance of log raw (home and road counts) and var_true the variance of single-season log f
  across parks less the mean var_noise, each estimated per stat and level on seasons before S (r between 0 and 1).
- **Triple-A leagues**: a Triple-A park's factor is its within-league factor times its league's factor (the league's
  rate over all of Triple-A's), so a Pacific Coast League line is neutral against Triple-A as a whole. Triple-A seasons
  before 2022 (no pitch store) use the league factor alone, from MLB's season summaries (each line's league), with the
  same three-season mean and no shrinkage.
- **Neutral lines**: each MLB or Triple-A season line's counts of those stats divided by the player's mix of parks that
  season (his plate appearances, or batters faced, at each park, from the pitch store) times the parks' factors; hits
  allowed by the hit types' factors weighted by the level's hit mix that season; runs scored, runs batted in and
  earned runs by the runs factor. A line with no park mix (a Triple-A season before 2022, or a player the pitch store
  does not have) is divided by its league's factor alone (Triple-A) or left as it is (MLB). Everything that reads lines for the rates (league averages, Triple-A translation factors, the projection, the rate
  fits' inputs and targets) reads the neutral lines. Playing time reads the lines as they were.
- **The park for S**: the player's team on MLB's 40-man rosters of Dec 1 before S; its park is the venue where it
  played most home games in S-1. The rate is multiplied by 0.5 x f_home + 0.5 x (30 - f_home) / 29. No team: neutral.
- Candidate **PK** (all of the above) goes through the gate against the build stage 1 left.

## Stage 3: aging, stat by stat
Today a flat rule (+0.6% a year under 29, -0.3% over, inverted for the bad stats) moves every rate to the player's age
in S, and value.py ages later seasons by the same rule.
- **Curves**: MLB season lines (MLB's season summaries) 2006..S-1, consecutive-season pairs (Y, Y+1) of the same
  player, neither 2020, both with 100+ PA (hitters) or 60+ outs (pitchers). For each aged stat (hitters: singles,
  doubles, triples, home runs, unintentional walks, hit by pitch, strikeouts, double plays, steals, caught stealing,
  runs, runs batted in; pitchers: strikeouts, unintentional and intentional walks, hit batters, home runs, earned runs,
  hits, wild pitches, balks) and each age a (age on July 1 of Y), the year's change is
  sum(w x rate in Y+1) / sum(w x rate in Y) over the pairs, w the harmonic mean of the two seasons' PA (outs). The log
  changes are smoothed over ages 20-41 with a Gaussian kernel (bandwidth 2 years, weights sum(w)); ages outside take
  the nearest end. The curve C(a) is the running product. The delta method's known survivor bias is not corrected.
- **Use**: the rate for S is multiplied by C(age in S) / C(the player's weighted mean age over the seasons in his
  rate, with the rate's own weights), in place of the flat rule; later seasons are aged by C(age) / C(age in S). Stats
  the flat rule leaves alone (fielding, sacrifices, intentional walks for hitters, relief items, complete games) stay
  unaged.
- Candidate **AG** passes when it passes the gate (h = 1) **and** its pooled points RMSE is lower at h = 2 and at h = 3.
  If h = 2 and h = 3 are lower but the gate at h = 1 fails, candidate **AG-later** (the curves for later seasons only,
  the season S as before) is adopted instead; by construction its h = 1 numbers are the build's.

## Stage 4: upside in the values
A player's value today is the PAR of his projected line, floored at 0, so a fringe player is worth 0 though some of
them have good seasons, and the PAR of a mid-range player is a little high.
- **Map**: for each group (H, SP, RP) x age (25 or under in S; 26 and over or unknown), an increasing (isotonic) fit of
  realized PAR on the projected margin m (the PAR of the projected line at its best slot before the floor at 0; two-way
  players add both halves), on the rows of training seasons S' from 2018 to S-1 except 2020 from the same build, out
  of sample. A group with fewer than 300 training rows uses its side's rows pooled over ages. Value PAR = the map at m.
  For S = 2018 and 2019 there is nothing to train on; they are not test seasons.
- Candidate **UP** is gated on PAR alone (points do not change): pooled PAR RMSE lower, lower in at least 3 of 4 test
  seasons with 2023 among them, no group's pooled PAR RMSE more than 2% higher.
- If adopted, the map for the values is fit on every out-of-sample row 2018-2026 (no 2020) and applied to every
  season's PAR (later seasons are not tested: there is no realized replacement for them; named as a limitation).

## What is written
`studies/results/model-v4-<date>.json`: every number above for every candidate, the decisions, and the checks (B0's
2024-2026 PAR RMSE beside values v3's, the day-line quality starts against `qs.exact_counts`). For each adopted stage,
its fit for 2027 (trained on everything through 2026 by the same rules) goes to `mlb/models/`, and the tools read it;
nothing in force (the bid list, the trade agent's offer sheet, the day rates) is rewritten by the study.

## Amendment, Dec 23 2026 12:55 PM PST (before stage 3 ran; the time is its commit's, 6e645ff, first written here as "about 2:15 PM" by mistake)
Stage 1 has run (quality starts v2 did not pass; v1 stays) and stage 2 is running; stage 3 has not run. A look at the
aging curves fit on 2006-2017 pairs only (no test season) showed every stat drifting at every age the same way the
league did (strikeouts up 1-2% a year at all ages for hitters, home runs allowed up 5-8% a year for pitchers in the
2015-2017 home-run surge): the year-to-year ratio of raw rates measures the league's change as well as the player's.
The standard delta method compares rates relative to each season's league. So, in stage 3, each rate in a pair is
divided by MLB's rate of that stat in its season (all MLB batting counts over all MLB PA; all pitching counts over all
MLB outs) before the ratio is taken. Nothing else in stage 3, and nothing in the gates, changes.
