# Handoff — Mon Nov 30, 2026, 3:45 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4q). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **The worker runs `main` as of PR #149** (read from production data on Nov 30: the 9 AM Hawks plan still says
  `nba-daily-v1.4`). HypeSeason (Yahoo): every lineup waits for Kyle's Approve; the PC executor loops, the cloud session
  was re-sealed Nov 29. Hawks (Fantrax): lineups on `auto`, a confirmed save each morning Nov 27-30. Slack read hourly.
- **The rookie options are made** (Nov 25): Topic's 2027-28 option declined, Essengue's exercised.
- No open exceptions, no pauses, 1 push subscription.

## Broken or waiting
- **Merged, not deployed: PRs #150-#152**; the audit leftovers' PR (below) the same once merged. One worker deploy
  covers them all: #150 the Hawks' finished days' open rows expire; #151 the NFL crosswalk rebuilt, the backtest
  re-run; #152 BUG-120 fixed, study F1 (`nba-daily-v1.5`, 23 appearance flags; the season roll failed and is off).
- **The Nov 24 audit's leftovers, fixed on branch `claude/festive-hopper-y7f5x3`** (`docs/ARCHITECTURE.md` → "leftovers"):
  the dispatcher's backoff, `grade-week`'s week choice, Slack's tapper check, FODS's inline sign-in and IR / two-way
  rows, two-ways toward the 15 (flagged) and Stepien after the draft (unknown), `firstLegal`, NBA name folding and two
  draft names, the watchdog in the quiet hours, the raced Approve. Checks: typecheck clean, 186 files, 1,823 passed.
- **Migrations 0011 and 0012 are not applied** (11 of 13); the code does not depend on them.
- Still open, needing a capture from Kyle's PC: BUG-110 (a Yahoo trade offer's page) and the seven skipped real-page
  tests in `packages/connectors/yahoo/test/real-page.test.ts`.

## Waiting on Kyle
- **Deploy `main` from his PC** (PowerShell): `cd $HOME\fantasy-autopilot; git pull; pnpm install; cd apps\worker; pnpm
  run deploy`. Dec 1 or later: Actions → **Set up database** (0011, 0012).
- **Vercel: `SLACK_CHANNEL`** (the same member id as on Trigger.dev) turns on the Slack tapper check (SETUP §5); a chat
  with his computer attached does it.
- **Ask the commissioner:** Dec 31 or Jan 15 for the trade deadline; dead money and Topic's cap hold in next season's
  totals; whether two-way contracts count toward the 15-man roster (provision `two-ways-main-roster`).

## Next
1. After the deploy: the Hawks plan shows `projection nba-daily-v1.5`; the Oct 23 row expired at the 6 AM grade; the
   first trade-offer push when another owner sends one; the contracts board from the full FODS read.
2. Dec 1: the first CI run on a code PR; Actions → Set up database.
3. After Apr 20 2027: the holdout runs, once each (`pnpm backtest:nba:d1|d4|f1 --final-holdout`).
- This repo's cloud sessions run on the **`fantasy-autopilot` environment** (package registries, MCP servers,
  en.wikipedia.org, ESPN's two API hosts and GitHub release downloads for nflverse / sportsdataverse; Node's fetch
  needs `NODE_USE_ENV_PROXY=1`).
