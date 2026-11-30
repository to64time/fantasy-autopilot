# Handoff — Mon Nov 30, 2026, 12:45 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4q). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **The worker runs `main` as of PR #149** (read from production data on Nov 30, not from Trigger.dev: Slack posts carry
  `offers`, FODS My Team reads in full). HypeSeason (Yahoo): every lineup waits for Kyle's Approve; the PC executor
  loops, the cloud session was re-sealed Nov 29. Hawks (Fantrax): lineups on `auto`, a confirmed save each morning
  Nov 27-30; NBA projection v1.4 until the deploy below. Slack read hourly; nightly sweep Nov 29.
- **The rookie options are made** (Nov 25): Topic's 2027-28 option declined, Essengue's exercised.
- No open exceptions, no pauses, 1 push subscription.

## Broken or waiting
- **Merged, not deployed: PRs #150, #151, #152** (one worker deploy covers all three):
  - #150: `hawks-grade` expires every Hawks lineup row of a finished day still open; the Oct 23 3 PM row
    (`awaiting_approval`, hidden on the site) goes at the first 6 AM grade after the deploy.
  - #151: the NFL crosswalk rebuilt (audit #61's three duplicates fold); the NFL backtest re-run, M3 still ships.
  - #152: the audit's deferred model bugs. **BUG-120 fixed** (live dynasty values: start features measured at the
    checkpoint, as study C fitted them). **Study F1** (pre-registered, `docs/NBA-MODEL.md` → F1): BUG-119's season roll
    **failed** (band MSE +0.002 ± 0.010 vs v1.4) and stays off; BUG-122's 23 flags **passed under the bar** (z 1.34),
    shipped as **`nba-daily-v1.5`** (Kyle: "Ship v1.5"). Only rest-of-season P(plays) moves, for ~1.5% of samples.
- **Migrations 0011 and 0012 are not applied** (11 of 13 in the database); the code does not depend on them.
- The HypeSeason w12 leftover row expires Tue Dec 1 at the weekly grade, as every week's does.
- Memphis's Fox offer (DM, Nov 24) is declined; one of its versions was "after 12/1".
- Open: audit needs-confirmation items left as reports (session log 4o). BUG-119's production case (a player with no
  box row yet is shrunk toward the league's rate) is unscored by the harness; no study planned.

## Waiting on Kyle
- **Deploy `main` from his PC** (PowerShell): `cd $HOME\fantasy-autopilot; git pull; pnpm install; cd apps\worker; pnpm
  run deploy` (with `TRIGGER_PROJECT_REF` set, SETUP §2).
- Dec 1 or later: Actions → **Set up database** (applies 0011 and 0012).
- **Ask the commissioner:** Dec 31 or Jan 15 for the trade deadline; whether dead money and a declined option's cap
  hold (Topic's) count in next season's totals.

## Next
1. After the deploy: the Hawks plan shows `projection nba-daily-v1.5`; the Oct 23 row expired at the 6 AM grade; the
   first trade-offer push when another owner sends one; the contracts board from the full FODS read.
2. Dec 1: the first CI run on a code PR; Actions → Set up database.
3. After Apr 20 2027: the holdout runs, once each (`pnpm backtest:nba:d1|d4|f1 --final-holdout`).
- This repo's cloud sessions run on the **`fantasy-autopilot` environment** (package registries, MCP servers,
  en.wikipedia.org, ESPN's two API hosts and GitHub release downloads for nflverse / sportsdataverse; Node's fetch
  needs `NODE_USE_ENV_PROXY=1`).
