# mlb/ — the MLB and Triple-A projection and decision model (Python)

Kyle's spec (Dec 8 2026) asks for a Python model of MLB and Triple-A, end to end, built in phases. The write-up of
Phase 1 (where the edge is) and Phase 2 (data) is the Claude doc https://claude.ai/artifact/7xT4i9mxJnRtAku51H1iKV.
Phase 4, player values for the AAA league (Kyle, Dec 10 2026: "lets start with 2"), is the doc
https://claude.ai/artifact/E3fjqTgkXTGqnZ6TYyH738. This folder is the code. League rules stay in TypeScript (`@fa/rules`, `@fa/scoring`); this package's
outputs use the canonical MLB stat keys of `packages/ingest/src/mlb/lines.ts` (`b_*` batting, `p_*` pitching), so
they score without a mapping. `scoring.py` scores them in Python from the same ruleset file;
`fixtures/mlb/scoring-golden.json` is checked on both sides so the two cannot drift.

## Run

```bash
cd mlb
uv venv .venv && uv pip install --python .venv/bin/python -e '.[dev]'
# or the pinned versions of uv.lock (the ones a refit should use): uv sync --extra dev [--extra fit]
.venv/bin/fa-mlb probe                            # which sources answer, and what the policy allows
.venv/bin/fa-mlb ids --seasons 2024,2025,2026    # the player id crosswalk into the lake, with coverage
.venv/bin/fa-mlb seed --date 2024-01-01           # the 30 clubs' 40-man rosters on a date (where state starts)
.venv/bin/fa-mlb txns --start 2024-01-01 --end 2025-12-31
.venv/bin/fa-mlb asof --at 2025-07-02T13:00:00-04:00 --team 113
.venv/bin/fa-mlb callups --season 2025
.venv/bin/fa-mlb pt                               # playing time (Marcel, share floor, model v1 h = 1-3): /mnt/project-files/mlb-playing-time/
.venv/bin/fa-mlb values                           # player values: tables in /mnt/project-files/mlb-valuation/
.venv/bin/fa-mlb offseason                        # Gwinnett's 2027 offseason plan: tables in /mnt/project-files/mlb-offseason/
.venv/bin/fa-mlb trades                           # Gwinnett's trade finder: tables in /mnt/project-files/mlb-trades/
.venv/bin/fa-mlb bids                             # Gwinnett's free-agent bids (--write-plan for the autopilot): /mnt/project-files/mlb-bids/
.venv/bin/fa-mlb prospects                        # draft and prospect board: tables in /mnt/project-files/mlb-prospects/
.venv/bin/fa-mlb spring                           # Gwinnett's Opening Day roster plan: tables in /mnt/project-files/mlb-spring/
.venv/bin/fa-mlb money [--write-fixture ../fixtures/models/mlb-money-2027.json]  # Gwinnett's payroll 2027-2031: /mnt/project-files/mlb-money/
.venv/bin/fa-mlb fypd --year 2026                 # the draft day board's class file: fixtures/models/mlb-fypd-2026.json
.venv/bin/fa-mlb pitches pull --minutes 600       # every MLB pitch since 2015 and Triple-A since 2022 (docs/MLB-PITCHES.md)
.venv/bin/fa-mlb pitches status | pack | build | verify   # what is kept; fold into the store; the season tables; a check
.venv/bin/fa-mlb matchups pull --seasons 2015-2026   # MLB's day-by-day pitching lines and schedules (the matchup study's starts)
.venv/bin/fa-mlb matchups file --season 2027      # the pitching plan's matchup file: fixtures/models/mlb-matchups-2027.json (docs/BASEBALL-PITCHING.md)
.venv/bin/python studies/pt_vs_rate.py            # Phase 1 evidence: playing time vs rate error
.venv/bin/python studies/backtest_v0.py           # projection v0/v0b vs last season and a 3-year average
.venv/bin/python studies/playing_time_v1.py       # playing-time model v1 vs Marcel (needs the fit extra: uv pip install -e '.[fit]')
.venv/bin/python studies/qs_v1.py                 # quality-start model v1 vs v0 (exact counts, ~400 day requests)
.venv/bin/python studies/prospects_v1.py          # prospect values: minor-league line vs level and age; the draft curve
.venv/bin/python studies/fods_points_check.py     # the ruleset against FODS's 2026 point totals
.venv/bin/python studies/spring_share.py          # the spring plan's MLB playing time: Marcel's floor vs the MLB share
.venv/bin/python studies/pitcher_rates_v1.py      # pitch-level features vs v0b's pitcher rates (PREREG-pitcher-rates-v1.md)
.venv/bin/python studies/fypd_v1.py               # a pick's real bonus vs its draft slot as its value (PREREG-fypd-v1.md)
.venv/bin/python studies/pitching_matchups_v1.py  # a start's opponent, park and home vs the pitcher alone (PREREG-pitching-matchups-v1.md)
.venv/bin/python studies/hitter_rates_v1.py       # batter features vs v0b's 14 batting rates (PREREG-hitter-rates-v1.md)
.venv/bin/python studies/values_v2.py             # the whole values pipeline out of sample, step by step (PREREG-values-v2.md)
.venv/bin/python studies/values_v3.py             # replacement from the seasons as they happened (PREREG-values-v3.md)
.venv/bin/python studies/values_v3.py --replacement 2028   # each new season: models/replacement-<season>.json
.venv/bin/python -m pytest
```

The lake and the HTTP cache live in `data/mlb/` at the repo root (gitignored; `FA_MLB_DATA` moves it). Everything in
it rebuilds from the cache or the sources.

## Rules this package enforces

- **Terms first** (CLAUDE.md hard rule 5). `sources.py` lists every source with its terms quote and the date it was
  read. `check_allowed` refuses any source whose terms forbid scripts (FanGraphs §17, Baseball Reference) and the
  bulk kinds of MLB's data (`mlb_statsapi` `backfill`, `savant` `pitch_level`) until `policy.json` says `allowed`,
  which needs Kyle's word. He gave it Dec 10 2026 ("Pitch-level history too, private"): both are `allowed`.
  Public projections come in as his export, never a scraper.
- **League data stays out of git**: FODS's rosters and the value tables live in `/mnt/project-files/mlb-valuation/`
  (`FA_MLB_ROSTERS` points at another roster file). The pitch-level history lives in `/mnt/project-files/mlb-pitches/`
  (Kyle's cards Dec 10 and Dec 16 2026: "Pitch-level history too, private", "Pull it from the cloud instead").
- **Studies are pre-registered**: a study that picks a model writes its rules in `studies/PREREG-*.md` and commits
  them before it runs; results go to `studies/results/`.
- **Polite**: an honest client name, a pause between requests per host (1-5 s), a disk cache (closed historical windows
  never refetched), retries only on 429 / 5xx / dropped connections, one line per request in
  `data/mlb/raw/fetch_log.jsonl` with the body's SHA-256.
- **Point-in-time**: every fact carries `known_at`, the moment it became knowable, and every model input is read
  through `known_at <= as_of`. A transaction is known from its announcement (`date`), never its `effectiveDate`
  (half of 2025's IL placements were retroactive); history we did not watch gets the end of the announcement day,
  Eastern, marked `inferred`. MLB's dated roster endpoint uses effective dates, so IL states come from transactions
  only. `pit.leak_check` counts rows an as-of read must not see.
- **Never guess an id**: the crosswalk links by ids first, records conflicts instead of picking, and name-matches
  only when the name is unique within the player's organization (or, with no team, among all players of that name and
  position group). Fantrax's three Ohtani entries carry a role (both / hitter / pitcher).

## Layout

| File | What |
| --- | --- |
| `src/fa_mlb/sources.py` | Source registry with terms, `check_allowed`, `policy.json` |
| `src/fa_mlb/http.py` | `PoliteClient`: cache, pauses, retries, fetch log, policy gate |
| `src/fa_mlb/statsapi.py` | Stats API: season and date-range summaries per level, players, teams, cross-reference ids, transactions by month, rosters on a date, schedules with lineups and probables |
| `src/fa_mlb/savant.py` | Savant per-player summaries for MLB and Triple-A; pitch-level behind the gate |
| `src/fa_mlb/pitches.py` | `fa-mlb pitches`: the pull of every pitch (one game day a request, stops on a refusal, resumable), the store in the project files, the season tables (`docs/MLB-PITCHES.md`) |
| `src/fa_mlb/pitch_features.py` | The pitch features for the pitcher projection and their ridge fit (`studies/PREREG-pitcher-rates-v1.md`); the adopted fit (v1, Dec 16 2026) in `mlb/models/pitcher-rates.json`, put on every projection last by `pt.project` (`project.apply_adopted_pitcher_model`; without the store's pitch tables it uses the no-pitch fit v1L) |
| `src/fa_mlb/pitch_features.py` (batter side) | The 11 batter features (`BATTER_FEATURES`) for hitter rates v1 (`studies/PREREG-hitter-rates-v1.md`, adopted Dec 16 2026 through `PREREG-values-v3.md`): the fit in `mlb/models/hitter-rates.json`, put on last by `pt.project` after the pitcher fit (`project.apply_adopted_hitter_model`; v1L without the store's batter table) |
| `src/fa_mlb/crosswalk.py`, `idmaps.py` | The crosswalk rules and its loaders (Chadwick, SFBB, Stats API people, Fantrax) |
| `src/fa_mlb/transactions.py` | Classify moves, parse retroactive dates, `known_at`, the roster state a move leaves |
| `src/fa_mlb/schema.sql`, `lake.py`, `pit.py` | The DuckDB lake (every table's grain, including later phases'), loaders, as-of reads |
| `src/fa_mlb/lines.py` | Stats API season lines per level as `b_*` / `p_*` / `f_*` counts (fielding, catching, pickoffs, inherited runners) |
| `src/fa_mlb/scoring.py` | The league's points ruleset in Python; readings `rule` and `observed` |
| `src/fa_mlb/qs.py` | Quality starts: the QS share model (v1 in use) and exact counts from day-by-day lines |
| `src/fa_mlb/project.py` | Projection v0b: Marcel-style rates for every scored stat, Triple-A by MLE factors, Marcel's playing time |
| `src/fa_mlb/pt.py` | Playing-time model v1: MLB PA / outs 1-3 seasons ahead from lines, 40-man rosters and injured-list moves; `project()` is what every tool reads; the fit in `mlb/models/pt-v1.json` (`docs/BASEBALL-PLAYING-TIME.md`) |
| `src/fa_mlb/fods.py` | FODS rosters and contracts, the FODS-to-MLBAM linker |
| `src/fa_mlb/value.py` | Replacement by slot, PAR, $ per PAR, contract surplus, the compete / retool / rebuild weights; `load_replacement` reads the season's realized replacement rates (`mlb/models/replacement-<season>.json`, `FA_MLB_REPL=projected` for the projections' own; `docs/BASEBALL-VALUES.md`) |
| `src/fa_mlb/report.py` | `fa-mlb values`: the league, Gwinnett and free-agent tables and a summary |
| `src/fa_mlb/league.py` | Each team's best daily lineup (exact assignment), what a player adds, the 30 teams' strength |
| `src/fa_mlb/money.py` | The AAA league's money: buy-in, luxury tax by band and offense, room (`leagues/baseball/offseason-2027.json`) |
| `src/fa_mlb/offseason.py` | `fa-mlb offseason`: tenders, free agents and the plan, QOs, extensions, the restructure, releases, money (`docs/BASEBALL-OFFSEASON.md`) |
| `src/fa_mlb/bids.py` | `fa-mlb bids`: each free agent priced against the other 29 teams' room and need, the likely and high prices, Gwinnett's walk-aways, now or answer, the autopilot's bid list (`--write-plan`; `docs/BASEBALL-FA-BIDS.md`) |
| `src/fa_mlb/trades.py` | `fa-mlb trades`: fair gets, salary moves, bad contracts, young talent, the package and its re-spend (`docs/BASEBALL-TRADES.md`) |
| `src/fa_mlb/prospects.py` | `fa-mlb prospects`: prospect values (M1), the draft curve, the 2026 class, Gwinnett's six picks in the bonus pool, farms, MiLB free agents (`docs/BASEBALL-DRAFT.md`) |
| `src/fa_mlb/payroll.py` | `fa-mlb money`: Gwinnett's payroll 2027-2031 against the line under three readings of it, when to dump salary (releases by league year), extensions, restructures, strength by season, the jobs' fixture (`docs/BASEBALL-MONEY.md`) |
| `src/fa_mlb/starts.py` | MLB's day-by-day pitching lines (one request a day) and season schedules with probables and venues, in `/mnt/project-files/mlb-pitching/` (`fa-mlb matchups pull`) |
| `src/fa_mlb/matchups.py` | A start's context as of its day (opponent against his hand, park, home), the pitcher's E, the study's arms, and the pitching plan's matchup file (`fa-mlb matchups file`; `docs/BASEBALL-PITCHING.md`) |
| `src/fa_mlb/fypd.py` | `fa-mlb fypd`: the FYPD class file for the draft day board (each signed pick's bonus, slot and value, the slot table) and the fypd-v1 study's rows (`docs/BASEBALL-DRAFT-DAY.md`) |
| `src/fa_mlb/spring.py` | `fa-mlb spring`: Opening Day's 26-man from a simulated season of daily lineups, the depth chart, options, the 40-man and limits, call-up timing, QOs (`docs/BASEBALL-SPRING.md`) |
| `studies/pt_vs_rate.py` | Descriptive: how much of a Marcel-style projection's error is playing time |
| `studies/backtest_v0.py`, `qs_v1.py`, `prospects_v1.py`, `spring_share.py`, `playing_time_v1.py`, `pitcher_rates_v1.py`, `hitter_rates_v1.py`, `values_v2.py`, `values_v3.py`, `pitching_matchups_v1.py`, `fypd_v1.py` | Pre-registered studies (`PREREG-*.md`), results in `studies/results/` |
| `studies/fods_points_check.py` | Descriptive: the ruleset's points against FODS's 2026 totals |
| `tests/` | pytest, no network |

## Measured (Dec 8 2026)

- Crosswalk: 12,742 people (all levels, 2024-26); Fantrax 9,081 of 9,936 mapped (97.4% of those on an MLB org).
- Roster state from 2024-25 transactions plus a Jan 1 2024 40-man seed: matches MLB's own dated 40-man rosters for
  93.1% / 94.8% / 91.6% of entries on May 1 / Jul 2 / Sep 1 2025 (all 30 clubs).
- Error decomposition (2022-25, Marcel-style): exact playing time would remove 61-71% of fantasy-points RMSE; exact
  rates, luck included, 13-21%.

## Measured (Dec 10-11 2026, player values)

- Projection backtest (2025-26, 2,880 player-seasons, QS left out): RMSE v0b 90.0, v0 91.1, last season 96.0, 3-year
  average 98.5; top 450: v0 113.2, v0b 116.1, last season 149.7, 3-year 170.0.
- Quality starts (exact): 35.9% of 4,629 starts in 2025; v1 2026 RMSE 3.36 a pitcher against v0's 3.42 (+0.48 bias).
- FODS's 2026 totals match the ruleset with no assist / double-play / triple-play points and an intentional walk at
  0.5 (median gap 0.0 over 456 hitters; the scoring page's way, -9.8).
- Values: $178K a point above replacement (slope over 257 market contracts); FODS link 3,349 of 3,392.

## Measured (Dec 16-17 2026, values v3; `docs/BASEBALL-VALUES.md`)

- Hitter rates v1 (tests 2024-26): points RMSE of the 14 batting rates v0b 37.70, v1L 35.91, v1 34.74.
- The pipeline end to end (tests 2025-26, points / PAR RMSE): v0b with Marcel time 86.73 / 28.92; with playing time
  v1 59.28 / 28.48; with pitcher rates v1 59.05 / 29.42; with hitter rates v1 58.87 / 30.10. Marcel's floor scaled by
  the MLB share (the spring plan's "M1") 71.22 / 28.71: playing time v1 stays.
- Replacement (tests 2024-26, 10,713 player-seasons): PAR RMSE 29.07 with the projections' replacement, 27.18 with the
  realized rates of the two seasons before, 26.89 with hitter rates v1 on top (adopted; bias -0.4, Spearman .52).
- 2027: replacement per start 8.84 to 7.12 points; $182,649 to $158,018 a point above replacement.
