# Pre-registration: a draft pick's value from his signing bonus, or from where he was picked

Written Thu Dec 17 2026 (Wed Dec 16, about 8 PM PST), committed before `studies/fypd_v1.py` is run for the first time.
Nothing below is changed after the run; any change is a new file with a new date.

## Why
The rookie draft day board (Kyle, Dec 16 2026: "lets do all of them. take your time and build them correct", item 6:
"Rookie draft day. A live board that updates as picks are made and suggests trading up or down") picks Gwinnett's six
players inside a bonus pool, and the CBA takes each player's **real signing bonus** from that pool. The board in use
(`prospects.py`, PREREG-prospects-v1.md, question 2) values a 2026 pick only by **where he was picked** (the 2008-2016
draft curve by pick bucket and school type). The bonus is a second reading of the same player: a high-school player
taken in round 3 who signed for first-round money was priced by his club as a first-rounder, and a college senior
taken in round 5 for $20,000 was not. Because the pool is spent in bonus dollars, the two readings send the board to
different players (the pick reading makes every cheap under-slot signing look like a bargain). One question: **does
the bonus, read as the pick it would have bought, rank players' MLB value better than the pick itself?**

## Outcome
The prospects study's V, cut at the last season played: **V = sum over k = 1..K of 0.9^(k-1) x max(0, PAR$(t+k) -
$0.78M)**, t the draft year, K = min(9, 2026 - t) (2017: 9 seasons, 2018: 8, 2019: 7). PAR$ = the MLB season's points
above the 2027 replacement rates x the league's price per point, both from the values run in use on Dec 17 2026
(`values-2027-rule-summary.json`: playing time pt-v1, pitcher rates v1, $182,649 a point; the rates as that file gives
them), points by `leagues/baseball/ruleset.v1.json` ("rule" reading), starters with their expected quality starts (the
prospects addendum), 2020 scaled by 162/60. MLB seasons from the Stats API (summary kind only).

## Population
Every Rule 4 pick of **2017, 2018 and 2019** (the first drafts the Stats API gives signing bonuses for) with a bonus
above $0 who appears in an MLB or minor-league player list within three years of the draft (signed). 2020 (five rounds,
no minor-league season) and later drafts are left out: too few seasons to count.

## The two readings (no fitting on the test years)
The curve is the one the board reads (`prospects.smooth` over `prospects.draft_curve`): mean V of 2008-2016 picks by
pick bucket and school type (high school = under 19.5 on the draft's July 1), shrunk to the bucket with 10 pseudo-picks,
made non-increasing and joined in log(pick); rebuilt with the outcome above's replacement rates and price (2008-2016
picks counted through 2025, as in use).
- **C0 (in use):** the curve at the player's own pick number, his school type.
- **C1 (bonus):** the curve at his **bonus pick**, his school type. The bonus pick: the year's slot table is every pick
  in rounds 1-10 (with the competitive-balance rounds) that has a slot value above $0, made non-increasing in pick order
  (a running minimum); the bonus pick is the first pick in it whose slot value is at or below the bonus (1 when the
  bonus is at or above the first slot). A bonus below every slot in the table reads as the later of his own pick and
  the pick after the table's last.

## Metrics and decision
- Primary: **Spearman rank correlation** (ties averaged) of each reading against V over the signed picks that either
  reading puts in the first 300 (own pick or bonus pick 300 or earlier: the part of a class a 180-pick fantasy draft
  reaches), the three years pooled; and the same in each year.
- Secondary (reported, not used to decide): the same over every signed pick; the share of total V held by the top 10%
  of rows by each reading; Spearman of MLB Pipeline's pre-draft rank against V on the ranked picks only.
- **Decision:** C1 replaces C0 on the board if its pooled primary Spearman beats C0's by at least **0.02** and it is
  at least C0's in **two of the three years**; otherwise C0 stays. Either way both readings are reported.

## What the result changes
Only the value the draft day board gives each 2026 player (`fixtures/models/mlb-fypd-2026.json`). The cost side (his
bonus out of the pool) is the CBA's and does not change.
