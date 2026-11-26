# Handoff — Thu Nov 26, 2026, 9:10 AM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4p). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `8a25430`** (worker `20261123.1`): PRs #140 and #141. HypeSeason (Yahoo): every lineup waits
  for Kyle's Approve; the cloud backup is on. Hawks (Fantrax): lineups on `auto` at 9 AM / 3 PM PT and pre-tip; NBA
  projection v1.4, dynasty v1.6. FODS: the stored login signs in by itself. Slack: read hourly 6 AM-11 PM PT.

## Broken or waiting
- **Merged, not deployed:** PR #146 (the cap-table stand-in, the 2027 offseason planner), #148 (the Nov 24 audit: 75
  bugs, BUG-159..233, all fixed with tests; `AUDIT-2026-11-24.md`, Session 4o) and #149 (trade offers from Slack:
  one push per offer post, never for one Kyle has answered or one over a day old; the Trades page shows the offer,
  every contract and pick, his books by season, the grade and the case against; Session 4p). The site's part goes live
  with Vercel's deploy of `main`; the worker's waits for the deploy below. Local checks on `main`: typecheck clean;
  186 test files, 1,802 passing, 5 skipped.
- #148 brings **two migrations**: 0011 (an index) and 0012 (the ledger lifecycle enforced in the database: a confirm
  needs a platform ref). The code does not depend on them; apply them after the worker deploy.
- **FODS serves My Team with 1 row of 13** (no picks, no rookie-option controls); the board is 1 card until the deploy.
- **The rookie options are decided, not made** (decline Topic $7,370,897; accept Essengue $6,286,920). Due **Mon Nov
  30**; undecided = accepted. If Topic's decline cannot be made, change `front-office.json` `offseason.decided`.
- Memphis's Fox offer (DM, Nov 24) is declined (Kyle, Nov 25); it will show on the Trades page, answered, and never push.
- Nothing reaches production before Dec 1 without Kyle's PC (no Actions minutes): he types the deploy himself.
- Open, deferred: BUG-119 / 120 / 122 (H0 backtest); audit needs-confirmation items left as reports (session log 4o).

## Waiting on Kyle
- **Ask the commissioner:** how to decline Topic before Nov 30; Dec 31 or Jan 15 for the trade deadline; whether dead
  money and a declined option's cap hold count in next season's totals.
- **Deploy `main` from his PC** (PowerShell, typed by him): `cd $HOME\fantasy-autopilot; git pull; pnpm install;
  cd apps\worker; pnpm run deploy` (with `TRIGGER_PROJECT_REF` set, SETUP §2); then the migrations, on the PC
  `$env:DATABASE_URL='<uri>'; pnpm db:seed` (or Actions → Set up database after Dec 1).

## Next
1. After the deploy: watch the first Hawks `auto` saves (Fantrax's preview is checked player by player; a refused save
   sends nothing and fails the row), run "Read from FODS now" to rebuild the board, and check the first trade-offer
   push when another owner sends one.
2. A session with the raw downloads: `pnpm crosswalk:build` (folds 3 duplicate players, #61) and `pnpm backtest`
   (refreshes `meanRegret` after the always-fill optimizer, #58).
3. Dec 1: the first CI run on a code PR.
- This repo's cloud sessions run on the **`fantasy-autopilot` environment** (package registries, MCP servers,
  en.wikipedia.org, ESPN's two API hosts; Node's fetch needs `NODE_USE_ENV_PROXY=1`).
