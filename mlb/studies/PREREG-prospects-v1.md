# Pre-registration: prospect values from a minor-league season, and the draft-slot curve

Written Fri Dec 11 2026, committed before `studies/prospects_v1.py` is run for the first time. Nothing below is changed
after the run; any change is a new file with a new date.

## Why
The player values (`value.py`) give $0 to every player without an MLB or Triple-A projection, so Gwinnett's farm, the
2026 draft class and every minor leaguer on a trade block are invisible to the offseason planner and the trade
finder (Kyle, Dec 10 2026: item 5, "Draft and prospect board. For the 6-round rookie draft and the thin farm."). Two
questions:
1. Does a minor-league season line (level, age against the level, fantasy points rate) rank prospects' future MLB
   value better than level and age alone?
2. What is a pick in the MLB draft worth in this league, by slot and by high school against college?

## Outcome (both questions)
A player's value after season t: **V = sum over k = 1..9 of 0.9^(k-1) x max(0, PAR$(t+k) - $0.78M)**, where PAR$ is his
MLB season's points above replacement x $177,858 (the league's price per point, 2027 rule reading), points scored by
`leagues/baseball/ruleset.v1.json` ("rule" reading, no quality starts: the season summaries have none), the 2027
replacement rates per slot (`value.replacement`), positions from games fielded that season (10+ games, plus UT),
pitchers per start when most outings are starts, else per appearance. 2020 is scaled by 162/60. MLB seasons 2009-2025
from the Stats API (summary kind only).

## Question 1: the population
Every player at Triple-A, Double-A, High-A or Single-A in a season t of **2010-2016**, at his highest level that
season with at least 150 PA (hitters) or 90 outs (pitchers); a two-way player gives a row for each. Left out: anyone
with more than 130 MLB at-bats or 150 MLB outs before season t (the CBA's MiLB free-agency line), counted over
2008..t-1.

Features: level; age on July 1 of t minus the level's PA- (or outs-) weighted mean age that season (age-rel); rate:
fantasy points per PA (hitters) or per out (pitchers) divided by the level's weighted mean that season (rate-rel).

## Question 1: models
- **B0**: the mean V of the training rows at the same level and role.
- **B1**: the mean V at the same level, role and age-rel bin (<= -2.5, -2.5..-1, -1..+0.5, > +0.5 years).
- **M1**: the mean V at the same level, role, age-rel bin and rate-rel quintile (quintile cut points from the training
  rows of that level and role), shrunk toward B1's cell with 20 pseudo-rows: (n x mean + 20 x B1) / (n + 20).

Train on **2010-2014**, test on **2015-2016** (outcomes through 2025).

## Question 1: metrics and decision
- Primary: **Spearman rank correlation** of predicted against actual V on the test rows, hitters and pitchers each.
- Secondary: the share of the test rows' total V held by the top 10% of rows by prediction; mean absolute error.
- **Decision:** M1 is used if its test Spearman beats B1's by at least 0.02 for hitters and for pitchers; otherwise B1
  is used. Either way the result is reported with all three models' numbers.

## Question 2: the draft curve
Every Rule 4 draft pick of **2008-2016** who appears in the minors or MLB (signed), V counted from the draft year
(k = 1 is the season after the draft). High school = age on the draft's July 1 under 19.5; else college. The curve is
the mean V by pick bucket (1-5, 6-10, 11-20, 21-30, 31-50, 51-75, 76-100, 101-150, 151-200, 201-300, 301+) and school
type, shrunk toward the bucket's mean with 10 pseudo-picks. Reported as is; no test (it is a lookup the board uses for
the 2026 class, whose pros have almost no pro line).
