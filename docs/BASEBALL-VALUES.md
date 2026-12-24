# Baseball player values on the new models (values v3)

Kyle, Dec 16 2026, 7:14 PM PST, to the coordinator's list of six baseball builds: "lets do all of them. take your
time and build them correct". This one: rebuild the player values on the new models (the playing-time model v1, the
pitch-data pitcher projections, the Triple-A playing-time fix), test them against today's values, and see what moves
for Gwinnett's bids, trades and roster. Thread "Rebuild player values on the new models"; branch
`claude/project-thread-m6ksul`. The first values build (Dec 10) is the doc https://claude.ai/artifact/E3fjqTgkXTGqnZ6TYyH738.

## What every `fa-mlb` tool now values players with

1. Projection v0b's rates (`project.py`), Marcel-style, Triple-A through MLE factors.
2. Playing time from the playing-time model v1 (`pt.py`, `mlb/models/pt-v1.json`; `docs/BASEBALL-PLAYING-TIME.md`).
3. Pitcher rates v1 (`mlb/models/pitcher-rates.json`; `docs/MLB-PITCHES.md`).
4. **New: hitter rates v1** (`mlb/models/hitter-rates.json`): the 14 scored batting rates per plate appearance from
   v0b's rates, age and 11 batter features from the pitch store (whiff, chase, zone swing and contact, ground-ball,
   fly-ball and pop-up shares, barrels, hard-hit, exit velocity, xwOBA on contact), shrunk toward the level mean and
   fit by ridge. `pt.project` puts it on last, after the pitcher fit. Without the store's batter table (a PC checkout)
   it uses the no-feature fit v1L and says so.
5. **New: replacement levels from the seasons as they happened** (`mlb/models/replacement-2027.json`): each slot's
   replacement rate (points per game for hitters, per start or relief appearance for pitchers) is the average of what
   the replacement-level players actually scored in 2025 and 2026, instead of the rate of the players the projections
   leave over. `report.compute` reads it for the season; `FA_MLB_REPL=projected` gives the old way back. With no file
   for the season it says so and uses the projections' own.

6. **Since model v4 (Dec 23 2026): the seasons after the projected one are aged by stat-by-stat curves**
   (`mlb/models/aging-v1.json`, `aging.py`), not the flat rule; the projected season is unchanged.
   `FA_MLB_AGING=flat` gives the old rule back. The four fixes tested and the three not adopted:
   `docs/BASEBALL-MODEL-V4.md`.

Every tool reads values through `report.compute` (values, offseason, bids, trades, offers, prospects, spring), so all of
them move together. The summary names what ran: `playing_time`, `rate_models`, `replacement_source`, `later_aging`.

## The tests (pre-registered, each committed before its code or run)

- `mlb/studies/PREREG-hitter-rates-v1.md` (Dec 16, about 7:25 PM PST): v0b vs v1L vs v1 on the 14 batting rates,
  rolling refits, tests 2024-26. Points RMSE of the rates: v0b 37.70, v1L 35.91, **v1 34.74** (lower all three
  seasons; regulars per 600 PA 53.3 to 47.4). Adopted only if the end-to-end test agreed.
- `mlb/studies/PREREG-values-v2.md` (same commit): the whole pipeline refit out of sample, tests 2025 and 2026,
  points RMSE and PAR RMSE. P0 (v0b, Marcel time) 86.73 / 28.92; P0s (Marcel with the Triple-A share floor "M1")
  71.22 / 28.71; P1 (+ playing time v1) 59.28 / 28.48; P2 (+ pitcher rates v1, today's build) 59.05 / 29.42; P3
  (+ hitter rates v1) 58.87 / 30.10. Points kept falling with each model; PAR rose. The Triple-A floor fix stays
  out: playing time v1 beats it on both (it had already beaten it in its own study, every share band).
- Why PAR rose: projected points are shrunk means, so the players a projection leaves over look better than the
  ones a team really ends up playing. Projected replacement for a start was 8.2-9.4 points; the real one 6.9-7.4.
  That swallowed half of an ace's real PAR (Skubal 2025: 311 real, 127-160 projected), and sharper projections shrink
  more. So the third test fixed the yardstick rather than the forecasts.
- `mlb/studies/PREREG-values-v3.md` (about 7:50 PM PST): replacement from the projections (R0) against the realized
  rates of the two seasons before (R1), tests 2024 (unseen by any earlier study), 2025, 2026; 10,713 player-seasons.

| PAR RMSE (bias, Spearman) | pooled | 2024 | 2025 | 2026 |
|---|---|---|---|---|
| P2 + projections' replacement (today) | 29.07 (-5.6, .30) | 28.35 | 28.92 | 29.92 |
| P2 + realized replacement | 27.18 (-0.7, .50) | 26.95 | 26.55 | 28.04 |
| **P3 + realized replacement (adopted)** | **26.89 (-0.4, .52)** | **26.59** | **26.45** | **27.61** |

  Decision 1: realized replacement adopted (lower pooled and in all three seasons). Decision 2: under it, hitter rates
  v1 lowers points RMSE (59.58 to 59.38) and PAR RMSE (lower in all three seasons): adopted. Pitchers' PAR error
  24.0 to 20.9; hitters' 35.5 to 34.1. Secondary, top 450: 68.2 to 65.7, bias -19.8 to +3.5, Spearman .586 to .579
  (flat). Every number: `mlb/studies/results/values-v3-2026-12-17.json` (and `values-v2-`, `hitter-rates-v1-`).

Code: `mlb/studies/hitter_rates_v1.py`, `values_v2.py`, `values_v3.py`; `pitch_features.py` (batter features),
`project.py` (`apply_adopted_hitter_model`), `value.py` (`load_replacement`).

## What it changes for 2027 (Dec 16 rosters, rule reading)

Tables beside the live ones until the merge: `/mnt/project-files/mlb-valuation/values-v3/` and the same `values-v3/`
folder under `mlb-bids/`, `mlb-offseason/`, `mlb-trades/`, `mlb-spring/`, `mlb-prospects/`.

- Replacement: a start 8.84 to 7.12 points, a relief appearance 1.84 to 1.60, hitters 0.05-0.32 a game lower. More PAR
  everywhere, so a point above replacement is cheaper: $182,649 to $158,018 (observed reading $162,861).
- Starting pitchers gain the most: Gwinnett's Webb 46 to 85 PAR ($8.3M to $13.4M), Cole 41 to 80, Peterson 25 to 60,
  Roupp 20 to 58, Nick Martinez 0 to 36. Hitters move on the hitter fit: Holliday 306 to 323 points ($12.9M to
  $18.7M), Marte $38.9M to $33.9M, Muncy $20.0M to $18.6M, Díaz $18.4M to $15.9M.
- Team strength: Gwinnett 675 to 1,092 PAR (20th to 18th, 2nd in the NL East both ways); Jacksonville 1,062 (8th) to 1,580 (5th).
- Spring plan: the same 26-man and moves, 5,556 to 5,519 season points.
- Farm (against the Dec 11 board): $113M to $130M, still 28th.

## The bid list in force (not rewritten)

Kyle's list (`leagues/baseball/offseason-moves.json`, his cards "Rewrite it with v1" and, after pitcher rates v1,
"Keep the current list") scored on the new values: every bid and walk-away is below the player's new 2027 value
(Sale $15.10M, walk $23.48M, value $22.6M to $26.0M; Bohm $7.97M, value $14.3M to $19.3M; Michael King $5.38M, value
$8.2M to $14.0M). If its seven primaries land, Gwinnett is 1,602 PAR, 5th, **1st in the NL East** (Jacksonville
1,580). A rewrite on the new values (`fa-mlb bids`) would bid Sale and Bohm now, Arozarena, Happ, Stowers and Baker on
an answer, $50.11M likely, and reach 1,577: 6th, 2nd in the NL East. So the list stays as it is; the new market's likely
prices are higher (Bohm's $9.64M), and each of the list's walk-aways still covers them.

## Each new season

Once the two seasons before it are complete: `cd mlb && .venv/bin/python studies/values_v3.py --replacement 2028`
writes `mlb/models/replacement-2028.json` (commit it). Until it exists, a 2028 run says so and uses the projections'
replacement.
