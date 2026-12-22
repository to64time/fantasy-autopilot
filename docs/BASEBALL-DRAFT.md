# Gwinnett's draft and prospect board (`fa-mlb prospects`)

Kyle, Dec 10 2026: item 5, "Draft and prospect board. For the 6-round rookie draft and the thin farm." Session 6k.
Code `mlb/src/fa_mlb/prospects.py`; study `mlb/studies/prospects_v1.py`, pre-registered in
`mlb/studies/PREREG-prospects-v1.md` and its addendum (both committed before the first run), results in
`mlb/studies/results/prospects-v1-2026-12-11.json`. Tables in `/mnt/project-files/mlb-prospects/` (league data stays
out of git).

## What a prospect is worth
The player values (`value.py`) give $0 to anyone without an MLB or Triple-A projection. Here a prospect is valued by
what players like him went on to produce: **V = the next nine MLB seasons, each worth its PAR x $177,858 less the
$0.78M minimum (never below 0), discounted 0.9 a year**, scored by the league's ruleset (rule reading) against the
2027 replacement rates, starters with their expected quality starts (the addendum), 2020 scaled to 162 games.

**From a minor-league season (question 1).** Every 2010-2016 season at AAA, AA, A+ or A with 150 PA or 90 outs at the
player's highest level, players under the MiLB line (130 MLB at-bats, 150 outs) before it. Three binned models:
B0 level x role; B1 + age against the level (four bins); M1 + points rate against the level (quintiles), shrunk to B1
with 20 pseudo-rows. Trained on 2010-2014, tested on 2015-2016 (6,498 test rows):

| Test Spearman | B0 | B1 | M1 | Top-10% share of V, M1 |
|---|---|---|---|---|
| Hitters (3,092) | 0.101 | 0.349 | **0.403** | 53% (B1 37%) |
| Pitchers (3,406) | 0.066 | 0.270 | **0.299** | 45% (B1 36%) |

M1 beat B1 by 0.054 and 0.029, past the pre-registered 0.02 for both, so **M1 is in use** (refit on all 2010-2016
rows). The first file's reading without quality starts gives the same choice (+0.054, +0.027). Age against the level
carries most of the signal; the points rate adds to it. 85% of the rows end with V = 0: most prospects never beat
replacement in this league, and the model's values are averages over that.

**From the draft (question 2).** 9,777 signed Rule 4 picks of 2008-2016 (signed = in an MLB or minor-league list
within three years), V from the season after the draft, by pick bucket and school (high school = under 19.5 on July
1), shrunk to the bucket with 10 pseudo-picks:

| Pick | 1-5 | 6-10 | 11-20 | 21-30 | 31-50 | 51-75 | 76-100 | 101-150 | 151-200 | 201-300 |
|---|---|---|---|---|---|---|---|---|---|---|
| College $M | 57.4 | 33.7 | 24.1 | 10.8 | 8.7 | 8.9 | 7.6 | 4.8 | 2.6 | 2.6 |
| High school $M | 43.0 | 24.8 | 16.6 | 9.7 | 11.8 | 5.3 | 2.4 | 2.6 | 2.6 | 1.0 |
| Share with any value | 71% | 73% | 58% | 34% | 44% | 31% | 29% | 21% | 19% | 12% |

The board reads this curve made non-increasing (pool-adjacent violators) and joined in log(pick), so pick 85 is not
worth more than pick 55 by noise; the raw curve is in `draft-curve-2008-2016.csv`. **From pick 51 to 150 college beats
high school** by 1.7 to 3 times (picks 76-100: $7.6M against $2.4M); around pick 25 the two are even.

## The 2026 class (the next FYPD)
None of the 2026 draft is on a FODS roster yet (57 of the 2025 draft's top 60 are), so the next FYPD is the 2026
class: 565 signed picks (`fypd-2026-class.csv`, with each pick's real bonus, slot and value). The CBA: "Our FYPD will
consist of any player that was SELECTED and SIGNED in that given year FYPD." Six rounds; a bonus pool "based on draft
slot"; each pick's real signing bonus comes out of it; "Any draft selection that puts your bonus pool allotment in the
negative will be reversed with the loss of the draft pick in question."

Gwinnett won its division in 2026, so it picks in the 19-30 range ("Playoff teams are slotted 19-30"). Its six picks
(`fypd-2026-gwinnett-by-slot.csv`) are chosen to get the most value with every bonus inside the pool, assuming:
the same slot every round (the CBA names no snake), the league takes players in the real draft's order (at overall
pick N everyone the real draft took before N is gone), and the pool is the real draft's slot values at the same
overall numbers (about $8.0M at slot 25: $3.70M, $1.76M, $0.96M, $0.68M, $0.51M, $0.38M). At slot 25 the plan is one
first-rounder and five college players, about $39M of value for $6.6M, $1.3M left for MiLB free agency ("Any signing
bonus pool money left over from the FYPD can be used to sign prospects").

## The farm and the MiLB free agents
Every player under the MiLB line through 2026 is valued from his 2026 line (2025 if 2026 has no level with 150 PA or
90 outs: flagged), or, for a 2024-2025 pick without one, by the draft curve: 4,242 players, 1,726 on FODS rosters
(`prospects-2026-league.csv`). Gwinnett's 40 come to **$113M, 28th of 30** (`farm-by-team.csv`); its best are Aaron
Walton (CLE, AA, 22, $27.6M), Conor Essenburg (ATL, A, 19, $23.0M) and Lucas Spence (HOU, AAA, 23, $11.3M).
`milb-free-agents.csv`: prospects on no FODS roster (MiLB free agency is for "<130 at bats; <50 innings pitched").
A name FODS left unlinked that could be the player (same first initial, his last name among its words: Leodalis De
Vries for Leo De Vries) keeps him off that list.

## Limits
- The binned model ties players in tiers ($54.8M for every young AA hitter in the top rate quintile); it ranks better
  than age alone but does not tell two tier-mates apart. Scouting grades (FanGraphs, Pipeline) are not scraped.
- The 2026 class is valued only by where it was drafted; a pick's real bonus is its cost, not part of its value. A
  pre-registered study (fypd-v1, Dec 16 2026 PST) tested the bonus as a reading of value: on the 2017-2019 classes it
  ranked outcomes at Spearman 0.3345 against the pick's 0.3257, short of the +0.02 needed, so the pick stays
  (`docs/BASEBALL-DRAFT-DAY.md`, the live board on draft day).
- 2010-2016 outcomes under 2027 scoring and prices; the minor-league rate has no quality starts (none in the
  summaries), read against its own level.
- Open with Justin: Gwinnett's exact slot and the FYPD date, the bonus pool table, straight or snake, whether
  international signings join the FYPD.

## Run
```
cd mlb && .venv/bin/python studies/prospects_v1.py     # the study (about 300 requests the first time, then cached)
.venv/bin/fa-mlb prospects                              # the board: tables in /mnt/project-files/mlb-prospects/
```
