# Handoff — Tue Nov 24, 2026, 6:30 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4o). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `8a25430`** (worker `20261123.1`): PRs #140 and #141. HypeSeason (Yahoo): every lineup waits
  for Kyle's Approve; the cloud backup is on. Hawks (Fantrax): lineups on `auto` at 9 AM / 3 PM PT and pre-tip; NBA
  projection v1.4, dynasty v1.6. FODS: the stored login signs in by itself. Slack: read hourly 6 AM-11 PM PT.

## Broken or waiting
- **The Nov 24 audit is fixed on branch `claude/kind-dirac-e6053b`, not merged** (`AUDIT-2026-11-24.md`: 75 bugs,
  BUG-159..233, all fixed with tests; Session 4o). Includes the High ones: the FODS login can no longer reach a note or
  log (#1); a held Yahoo lineup no longer replaces a newer approved one (#2); a blank injury-report row no longer hides
  Yahoo's Out / IR (#3); a failed ESPN read no longer 500s the Hawks page (#4). Local checks on the merged branch:
  typecheck clean; 183 test files, 1,763 passing, 5 skipped (the audit's baseline: 178 / 1,604).
- It brings **two migrations**: 0011 (an index) and 0012 (the ledger lifecycle enforced in the database: a confirm
  needs a platform ref). The code does not depend on them; apply them after the worker deploy.
- **Merged, not deployed:** PR #146 (the cap-table stand-in, the 2027 offseason planner). Production stays `8a25430`.
- **FODS serves My Team with 1 row of 13** (no picks, no rookie-option controls); the board is 1 card until the deploy.
- **The rookie options are decided, not made** (decline Topic $7,370,897; accept Essengue $6,286,920). Due **Mon Nov
  30**; undecided = accepted. If Topic's decline cannot be made, change `front-office.json` `offseason.decided`.
- Nothing reaches production before Dec 1 without Kyle's PC (no Actions minutes): he types the deploy himself.
- Open, deferred: BUG-119 / 120 / 122 (H0 backtest); audit needs-confirmation items left as reports (session log).

## Waiting on Kyle
- **Ask the commissioner:** how to decline Topic before Nov 30; Dec 31 or Jan 15 for the trade deadline; whether dead
  money and a declined option's cap hold count in next season's totals.
- **Say whether to open a PR** for `claude/kind-dirac-e6053b` and merge it (the web fixes go live with Vercel on merge).
- **Deploy `main` from his PC** (PowerShell, typed by him): `cd $HOME\fantasy-autopilot; git pull; pnpm install;
  cd apps\worker; pnpm run deploy` (with `TRIGGER_PROJECT_REF` set, SETUP §2); then the migrations, on the PC
  `$env:DATABASE_URL='<uri>'; pnpm db:seed` (or Actions → Set up database after Dec 1).

## Next
1. After the deploy: watch the first Hawks `auto` saves (Fantrax's preview is now checked player by player; a refused
   save sends nothing and fails the row) and run "Read from FODS now" to rebuild the board from the cap table.
2. A session with the raw downloads: `pnpm crosswalk:build` (folds 3 duplicate players, #61) and `pnpm backtest`
   (refreshes `meanRegret` after the always-fill optimizer, #58).
3. Dec 1: the first CI run on a code PR.
- This repo's cloud sessions run on the **`fantasy-autopilot` environment** (package registries, MCP servers,
  en.wikipedia.org, ESPN's two API hosts; Node's fetch needs `NODE_USE_ENV_PROXY=1`).
