# Baseball model v4, batch 1: four fixes tested, one adopted

Kyle, Dec 23 2026, 11:19 AM PT, in the thread "Improve the baseball projection model": "please do a deep dive on the
model and lets find ways to improve it". The deep dive (the Claude Doc https://claude.ai/artifact/GpNSxDLRt8MaMoCoa3k1gH)
ranked nine fixes; his card at 12:31 PM PST, "All of it, values first": fixes 1-4 now (quality starts, ballparks,
aging, young-player upside), then fixes 5-7 before Opening Day (in-season updates and day rates, Double-A and
international players, spring playing time), each tested first. Branch `claude/project-thread-vcb0e3`.

## The test

`mlb/studies/PREREG-model-v4.md`, committed before any code (72a78ab, f1a55d4) with one amendment before stage 3 ran
(6e645ff). Every season S from 2018 to 2026 (no 2020) is projected from data through S-1 only, by the full build every
tool uses today (projection v0b, playing time v1, pitcher and hitter rates v1, quality starts v1, replacement levels
from the seasons as they happened). Test seasons: 2023 (never looked at before), 2024, 2025, 2026; 13,822
player-seasons. A fix is adopted only if pooled points RMSE and pooled PAR RMSE both go down, PAR RMSE goes down in at
least 3 of the 4 seasons with 2023 among them, and no group (hitters, starters, relievers) gets more than 2% worse.
The stages run in order, each against the build the one before it left. Harness: `mlb/studies/model_v4.py`; numbers:
`mlb/studies/results/model-v4-2026-12-23.json`.

## Results

| Stage | Pooled points RMSE | Pooled PAR RMSE | PAR seasons won | Decision |
|---|---|---|---|---|
| Today's build (B0) | 60.422 | 27.471 | | |
| 1. Quality starts v2 (league environment, depth) | 60.439 | 27.506 | 2025, 2026 | not adopted |
| 1b. v2 plus the league's IP per start | 60.436 | 27.506 | 2025, 2026 | not adopted |
| 2. Park and Triple-A league factors | 60.375 | 27.498 | 2023, 2024, 2026 | not adopted |
| 3. Stat-by-stat aging, next season | 60.476 | 27.479 | 2026 | not adopted |
| 3. Stat-by-stat aging, the seasons after | h=2 69.117 → 69.064, h=3 73.481 → 73.064 | | | **adopted (AG-later)** |
| 4. Upside map on values | 60.422 | 28.039 | 2026 | not adopted |

- **Quality starts v2** took out most of v1's bias (the league's quality-start share fell from .501 in 2015 to .325 in
  2026) but the per-pitcher error did not fall: the fit's extra terms add noise about as fast as they remove bias.
  v1 stays.
- **Parks** lowered the points error a little and helped the few players moving to or from Coors (16 to Colorado: PAR
  RMSE 46.5 → 43.5; 9 leaving: 38.9 → 34.3), but the value error rose a little (27.471 → 27.498). The neutral-park
  step and the target-park step cancel for the large majority who stay with their team. Not adopted.
- **Aging** for the projected season did not pass (the flat rule already does as well one year out). For two and three
  seasons out, the curves beat the flat rule in every test season at h=3 and in 3 of 4 at h=2, so they are used for
  the later seasons only (contract and dynasty values). The curves are relative to each season's league (the
  amendment: raw ratios read the league's own drift, like the 2015-17 home-run surge, as aging).
- **Upside** brought the fringe players' bias toward zero, but the fitted map made the stars' values noisier (top-450
  PAR RMSE 66.3 → 68.6); hitters and starters got about 2% worse. Not adopted.

## What is live after the merge

- `mlb/models/aging-v1.json`: the curves fit on every MLB pair 2006-2026 (6,296 hitter pairs, 6,493 pitcher pairs),
  with a checksum (`studies/model_v4.py --write-aging` rewrites it). `pt.project` names them on each projection
  (`later_aging`), and `value.season_lines` ages the seasons after the projected one by them. The projected season
  itself is unchanged. `FA_MLB_AGING=flat` gives the old rule back; the values summary says which ran
  (`later_aging`).
- A fix found on the way: `qs.exact_counts` stopped at Oct 2, cutting the end of the 2022 season (94 starts) and 2021's
  last day; it now runs to Oct 10 (regular season only). The replacement file in force (2025 and 2026) is unaffected.
- `parks.py` and the quality-start v2 code stay in the package for the study's reproducibility; nothing live calls them.

## What it changes (2027, Dec 10 rosters; tables beside the live ones in each tool's `model-v4/` folder)

- 2027 PAR and 2027 value: unchanged for every player.
- Dynasty values (2027-2031): young hitters up a little (+$0.5M on average for 24 and under), older players down
  (30-33: about -$1.0M to -$1.3M; Ohtani at 32 $12.2M → $1.2M as both halves age), most players within $0.5M.
- The free-agent bid planner, rerun: the same players in the same order, every price 4-22% lower (Sale 2 years
  $14.74M → $14.10M, walk-away $21.97M → $21.02M; Bohm $9.64M → $8.96M). **The bid list in force is not rewritten**
  (`leagues/baseball/offseason-moves.json`): that is Kyle's call.
- The money plan, rerun: Ketel Marte's 2029-30 extension stops paying (surplus $4.6M → -$0.6M), so the plan drops it;
  four control-year extensions under $1M drop too. `fixtures/models/mlb-money-2027.json` and
  `mlb-dynasty-2027.json` are not rebuilt here (their threads rerun them after the merge).

## Limits

- The delta method's survivor bias is not corrected (players who fall off leave the pairs), so the curves read every
  age a little worse than it is; the test is what says they still forecast better two and three years out.
- Later seasons have no realized replacement to test PAR against; only their points were tested.

## Next (batch 2, before Mar 24)

In-season rest-of-season updates and the day rates rebuild, Double-A and international players, the spring
playing-time refresh: a new pre-registration first, as here.
