# Fantasy Autopilot

A personal system that runs Kyle's fantasy teams within each league's rules, at $0 a month:

- **HypeSeason**: Yahoo NFL redraft (league ATMFL2013).
- **Atlanta Hawks**: a 30-team NBA dynasty, The Dynasty Association, on Fantrax, with its salaries and G League on
  FODS.
- **Gwinnett Stripers**: a 30-team baseball dynasty, the Moneyball Dynasty AAA league, on FODS.

Every move goes through one ledger, each league's ladder of what may run by itself, Kyle's Approve where the rules ask
for it, and a re-read of the platform before anything is called confirmed.

## Where to read
- **What is live, what is broken, what is next:** [`docs/HANDOFF.md`](docs/HANDOFF.md) (one page).
- **The rules a session works by, the teams in scope and the repo layout:** [`CLAUDE.md`](CLAUDE.md).
- **Every package in detail:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
- **Kyle's decisions:** [`docs/DECISIONS.md`](docs/DECISIONS.md) · the plan's summary:
  [`docs/PLAN-SUMMARY.md`](docs/PLAN-SUMMARY.md) · the session log: [`docs/history/`](docs/history/).
- **Setting it up (accounts, secrets, the PC executor):** [`docs/SETUP.md`](docs/SETUP.md).

## Quick start
```bash
pnpm install
pnpm check      # typecheck, the test suite, and the Python model's tests when mlb/.venv exists
```
The baseball model is Python, in `mlb/` ([`mlb/README.md`](mlb/README.md)).

Box-score data: [nflverse](https://github.com/nflverse/nflverse-data) (CC-BY-4.0). Player ids:
[DynastyProcess](https://github.com/dynastyprocess/data).
