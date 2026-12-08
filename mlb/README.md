# mlb/ — the MLB and Triple-A projection and decision model (Python)

Kyle's spec (Dec 8 2026) asks for a Python model of MLB and Triple-A, end to end, built in phases. The write-up of
Phase 1 (where the edge is) and Phase 2 (data) is the Claude doc https://claude.ai/artifact/7xT4i9mxJnRtAku51H1iKV.
This folder is the code. League rules and scoring stay in TypeScript (`@fa/rules`, `@fa/scoring`); this package's
outputs use the canonical MLB stat keys of `packages/ingest/src/mlb/lines.ts` (`b_*` batting, `p_*` pitching), so
they score without a mapping.

## Run

```bash
cd mlb
uv venv .venv && uv pip install --python .venv/bin/python -e '.[dev]'
.venv/bin/fa-mlb probe                            # which sources answer, and what the policy allows
.venv/bin/fa-mlb ids --seasons 2024,2025,2026    # the player id crosswalk into the lake, with coverage
.venv/bin/fa-mlb seed --date 2024-01-01           # the 30 clubs' 40-man rosters on a date (where state starts)
.venv/bin/fa-mlb txns --start 2024-01-01 --end 2025-12-31
.venv/bin/fa-mlb asof --at 2025-07-02T13:00:00-04:00 --team 113
.venv/bin/fa-mlb callups --season 2025
.venv/bin/python studies/pt_vs_rate.py            # Phase 1 evidence: playing time vs rate error
.venv/bin/python -m pytest
```

The lake and the HTTP cache live in `data/mlb/` at the repo root (gitignored; `FA_MLB_DATA` moves it). Everything in
it rebuilds from the cache or the sources.

## Rules this package enforces

- **Terms first** (CLAUDE.md hard rule 5). `sources.py` lists every source with its terms quote and the date it was
  read. `check_allowed` refuses any source whose terms forbid scripts (FanGraphs §17, Baseball Reference) and the
  bulk kinds of MLB's data (`mlb_statsapi` `backfill`, `savant` `pitch_level`) until `policy.json` says `allowed`,
  which needs Kyle's word. Public projections come in as his export, never a scraper.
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
| `src/fa_mlb/crosswalk.py`, `idmaps.py` | The crosswalk rules and its loaders (Chadwick, SFBB, Stats API people, Fantrax) |
| `src/fa_mlb/transactions.py` | Classify moves, parse retroactive dates, `known_at`, the roster state a move leaves |
| `src/fa_mlb/schema.sql`, `lake.py`, `pit.py` | The DuckDB lake (every table's grain, including later phases'), loaders, as-of reads |
| `studies/pt_vs_rate.py` | Descriptive: how much of a Marcel-style projection's error is playing time |
| `tests/` | pytest, no network |

## Measured (Dec 8 2026)

- Crosswalk: 12,742 people (all levels, 2024-26); Fantrax 9,081 of 9,936 mapped (97.4% of those on an MLB org).
- Roster state from 2024-25 transactions plus a Jan 1 2024 40-man seed: matches MLB's own dated 40-man rosters for
  93.1% / 94.8% / 91.6% of entries on May 1 / Jul 2 / Sep 1 2025 (all 30 clubs).
- Error decomposition (2022-25, Marcel-style): exact playing time would remove 61-71% of fantasy-points RMSE; exact
  rates, luck included, 13-21%.
