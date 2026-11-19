# Fantasy Autopilot

A personal system that runs Kyle's fantasy teams — HypeSeason (Yahoo NFL) and the Atlanta Hawks (Fantrax NBA dynasty) —
from one shared set of league rules, models and safety checks, at $0 a month.

- **Plan:** [Fantasy Autopilot Build Plan](https://claude.ai/artifact/5kFR52eRsZ2G9PzBDQWvbx) · decisions mirrored in
  [`docs/PLAN-SUMMARY.md`](docs/PLAN-SUMMARY.md)
- **Where we are / what's next:** [`docs/HANDOFF.md`](docs/HANDOFF.md) (one page) · Kyle's decisions:
  [`docs/DECISIONS.md`](docs/DECISIONS.md) · session log: [`docs/history/`](docs/history/)
- **Working on this with Claude:** [`CLAUDE.md`](CLAUDE.md)

## Quick start
```bash
pnpm install
pnpm check      # typecheck + tests (includes the Yahoo golden scoring test)
```

## What exists so far (Phase 0)
| Package | What it does |
| --- | --- |
| `@fa/core` | Shared types, action lifecycle, idempotency keys |
| `@fa/rules` | League ruleset format with cited sources, contradiction checks, version selection, lineup legality |
| `@fa/scoring` | Exact fantasy scoring for any points ruleset |
| `@fa/data-nflverse` | nflverse box scores → canonical stat lines |

HypeSeason's ruleset (`leagues/hypeseason/ruleset.v1.json`) reproduces Yahoo's posted points to the cent for 573
player-weeks of 2026 (`fixtures/hypeseason/golden-2026.json`).

Box-score data: [nflverse](https://github.com/nflverse/nflverse-data) (CC-BY-4.0). Player ids:
[DynastyProcess](https://github.com/dynastyprocess/data).
