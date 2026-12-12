# Addendum to PREREG-prospects-v1: quality starts and five clarifications

Written Fri Dec 11 2026, committed before `studies/prospects_v1.py` is run for the first time (the data is being
downloaded, nothing has been scored). It changes one thing and pins down five readings the first file left open.

## The change: starters' seasons count expected quality starts
The first file scores MLB seasons "no quality starts: the season summaries have none". But the 2027 replacement
rates it compares against (`value.replacement`) come from projections that do score quality starts (7 points each,
`qs.py`). Scored without them, every starter's season sits about 2-3 points a start below his own replacement line,
so a good starter's V comes out near zero and the draft curve would undervalue pitchers against hitters.

So: a season with 5 or more starts adds **7 x starts x `qs.qs_rate(IP per start, ERA)`** (the v1 fit in use), where
the innings per start are the season's outs less 3.3 outs for each relief appearance, over 3 x starts. The first
file's reading (no quality starts) is also computed and reported beside it, for the record. The models, metrics,
splits and the decision rule are unchanged; the decision is taken on the reading with quality starts.

## Clarifications (no change of substance)
1. **Positions:** the outfield is one position: LF, CF, RF and OF games are added up for the 10-game line.
2. **Pitchers who bat:** a season's hitting side counts only with 50 or more PA or when the player has no pitching
   line that season (NL pitchers' at-bats before 2022 are not a hitter's season).
3. **Signed (question 2):** a pick is signed if he appears in a player list of MLB or any minor level (sportIds 1,
   11-16) from his draft year through three years after it.
4. **The board:** after the test, the chosen model is refit on all 2010-2016 rows to value today's prospects; their
   rows are built from 2026 lines the same way (2025 if no 2026 level reaches 150 PA or 90 outs, flagged).
5. **Age on July 1:** whole years, as `lines.season_age` computes it; the HS/college line (19.5) uses the exact age
   in days / 365.25 on the draft year's July 1.
