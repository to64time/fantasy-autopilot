# Handoff — Mon Nov 30, 2026, 11:45 AM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4q). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **`main` at `3ddacee`** (PRs #146, #148, #149 merged; no open PRs). **The worker runs that code**, read from the
  production data on Nov 30 (not from Trigger.dev): Slack posts carry the `offers` field (#149) and FODS My Team reads
  in full (every unit, 5 seasons, the picks). HypeSeason (Yahoo): every lineup waits for Kyle's Approve; the PC
  executor is looping (last pass Nov 30, 10:38 AM PST), the cloud session was re-sealed Nov 29, 3:36 PM PST. Hawks
  (Fantrax): lineups on `auto`, a confirmed save each morning Nov 27-30. Slack read hourly; nightly sweep Nov 29.
- **The rookie options are made** (WOJ Bombs in #rostertransactions, Wed Nov 25, 2:11-2:13 PM PST): Topic's 2027-28
  option declined, Essengue's exercised. Nothing left for the Nov 30 deadline.
- No open exceptions, no pauses, 1 push subscription.

## Broken or waiting
- **Migrations 0011 and 0012 are not applied** (the database has 11 of 13; no lifecycle trigger on `actions`). The
  code does not depend on them. From Dec 1: Actions → Set up database.
- **Merged, not deployed (PR #150):** `hawks-grade` now expires every Hawks lineup row of a finished day that is still
  open (`expirePastLineups`). Nothing had closed one: the 3 PM row of Oct 23 sits `awaiting_approval` (hidden on the
  site, its Approve ran out). It expires at the first 6 AM grade after the deploy. The HypeSeason w12 row (`proposed`
  Nov 24) is not a bug: `grade-week` expires each week's leftovers on Tuesday, as it did for weeks 7-11.
- Memphis's Fox offer (DM, Nov 24) is declined (Kyle, Nov 25); one of its versions was "after 12/1".
- **On branch `claude/festive-hopper-y7f5x3`:** the crosswalk rebuilt from the Nov 30 downloads (Dontae McMillan,
  Squirrel White and Le'Veon Moss now one record each, audit #61) and the NFL backtest re-run after the always-fill
  optimizer (#58): every model within 0.2 points a week, all of it from data revisions; M3 still ships, vs B0 now
  +0.45 [+0.02, +0.86] (`docs/MODEL.md` → Re-run Nov 30).
- Open, deferred: BUG-119 / 120 / 122 (H0 backtest); audit needs-confirmation items left as reports (session log 4o).

## Waiting on Kyle
- **Ask the commissioner:** Dec 31 or Jan 15 for the trade deadline; whether dead money and a declined option's cap
  hold (Topic's, now real) count in next season's totals.
- Dec 1 or later: Actions → **Set up database** (applies 0011 and 0012).
- **Deploy `main` from his PC** (PR #150): `cd $HOME\fantasy-autopilot; git pull; pnpm install; cd apps\worker; pnpm run
  deploy` (with `TRIGGER_PROJECT_REF` set, SETUP §2).

## Next
1. Deploy `main` from Kyle's PC (PRs #150, #151), then check that the Oct 23 row expired at the next 6 AM grade; check
   the first trade-offer push when another owner sends one, and the contracts board built from the full FODS read.
2. Dec 1: the first CI run on a code PR; Actions → Set up database.
3. Open, deferred: BUG-119 / 120 / 122 (the H0 backtest).
- This repo's cloud sessions run on the **`fantasy-autopilot` environment** (package registries, MCP servers,
  en.wikipedia.org, ESPN's two API hosts; Node's fetch needs `NODE_USE_ENV_PROXY=1`).
