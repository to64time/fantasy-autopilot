# The rookie draft board

Kyle, Dec 6 2026: "yes lets do #2 now" (the rookie draft board, from the autopilot brainstorm), then on the card
**"Picks now, prospect model next"**. The Hawks hold four 2027 firsts and are tanking 2026-27 for a bottom-3 finish
(Kyle, Dec 6). The board has two parts.

## Part 1: the picks (live once merged and the worker is deployed)
The **Draft** tab (`/l/hawks/draft`), from the nightly `hawks-finish-odds` snapshot's `board` (`@fa/planner`
`nba-draft-board`, built by `apps/worker` `lib/hawks-finish.ts` in the league sweep). No new model: every number comes
from two that passed their studies.

- **Where each pick lands** (both rounds): the finish odds (nba-finish-v1, `docs/NBA-FINISH-ODDS.md`) now keep the
  whole draft order of every run: the lottery's 16 as drawn, then the 14 other teams worst record first; the second
  round as CBA Pg. 10 (D) gives it (the lottery teams in the inverse of their first-round order, then the others in
  inverse order of record, read as worst first). The CBA gives no order for picks 17-30, so the NBA's is used
  (provision `draft-order-rest`, a reading). The new order uses its own seeded stream: every number the odds gave
  before is unchanged (checked against the old code on the same inputs).
- **What a slot is worth:** the dynasty fit's slot curve (`draftSlotValue`, nba-dynasty-v1.6, built from the real NBA
  picks, `docs/NBA-DYNASTY.md` → RD), over the rookie deal's four seasons (2027-28 to 2030-31; 2029-30 is the compete
  season). League pick n is valued as NBA pick n, as every pick in the system is.
- **What it costs:** a first at the league's rookie scale by slot (the newest class on the cap tables, CBA Pg. 11: the
  real scale at 120%, read from the `hawks-offseason` snapshot), a second $2.00M (CBA Pg. 11).
- **Bottom 3 or 4th-10th:** the Hawks' own first in the runs they finished bottom 3 beside the runs they had 3 balls.
  Bottom 3 has one ball fewer (CBA Pg. 10, "to incentivize winning") and never falls below 12th; 3 balls can fall to
  16th. On the every-pick-drawn reading (`lottery-draw`, asked of the commissioner) the averages are close: on a typical
  16-team field a bottom-3 team averages about pick 8.1 and a 3-ball team about 7.5 (top 5: 28% against 39%), while the
  3-ball team ends 13th-16th about 21% of the time and the bottom-3 team never does. The page shows both, as facts;
  Kyle's target stays bottom 3 (his call: the floor over the odds).

## Part 2: the class (next; nothing ranked until it passes)
The 2027 class is not ranked yet. ESPN's pre-draft order in sportsdataverse's `espn_nba_draft/draft_2027.csv` is the
2026 class reshuffled (54 of its 60 names are 2026 draftees), so it is no source. The free, licensed source is
sportsdataverse's **men's college basketball box scores** (`espn_mens_college_basketball_player_boxscores`, CC BY 4.0,
2008 to today, updated daily; the same terms as the NBA files already in use). Overseas and high-school prospects are
not in it. The prospect model is pre-registered in `docs/PROSPECT-RATING.md` before any outcome is read; until it
passes, the June board ranks the real draftees by NBA slot (`rankDraftClass`), the value the dynasty model gives a
rookie anyway.
