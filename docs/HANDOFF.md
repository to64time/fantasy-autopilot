# Handoff — Thu Nov 19, 2026, 3:45 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Session 4d). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `8db2eea`**: PR #107 merged 3:35 PM PST. It carries the November audit (`AUDIT-2026-11.md`),
  its fixes, the one-page handoff, and the NBA harness H0 and study D1. **Deploy jobs** run 52 put the worker on it
  (green, 3:35-3:36 PM PST). The site deploys from main through Vercel. No schema change.
- **Live with this deploy:**
  - **The watchdog:** a planner not finished by 5:30 AM PT, a booked plan run with no heartbeat, or no nightly league
    map in 30 hours raises a non-blocking `job-missed` exception and one push.
  - **The stale-roster guard:** a HypeSeason plan whose Yahoo roster read is over 36 hours old holds, and its push says
    to start an executor.
  - **Push health:** a push channel that fails while another delivers opens an exception and sends one warning.
  - **Hawks:** both of a period's opponents get odds; the Claxton and Holland aliases; the grade scores the saved lineup;
    no free agent replaces an IR player; the season is taken from the date.
  - **The trade deadline:** Fantrax's Dec 31 on the contracts board and calendar; the CBA's Jan 15 kept beside it.
- **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip, confirmed daily. NBA projection v1.4 is
  unchanged by H0 and D1: on league-like rosters it beats the old baseline by +3.02 ± 0.25 points a night. Dynasty
  `nba-dynasty-v1.4`. The nightly map, brainstorm, free agents, the hourly Slack read and the Monday digest all run.
- **HypeSeason (Yahoo):** NFL forecast v1.2, decision layer v1.4, later-week rank on; every lineup waits for Kyle's
  Approve.
- **Pushes:** the Slack DM only. ntfy is off; the home-screen app is built but dormant (no VAPID keys, 0 phones).

## Broken or waiting
- **The PC loop has been off since Mon Nov 2, 3:35 PM PST.** No Yahoo move is made, and the newest roster read is
  Nov 2, 2:28 PM. From this deploy on, HypeSeason plans **hold** on that old read and push "start an executor"; Week
  11's `set_lineup` sits `proposed`. No Yahoo lineup has ever been confirmed, so `automationAfterFirstSave` is not in
  force yet.
- **FODS signed out since Sat Oct 31** (`fods-login-required` open): salaries, cap tables and the brainstorm's salary
  checks are stale.
- **A stale Hawks row:** a `set_lineup` from Oct 23 is still `awaiting_approval` (from before `auto`); cancel it from the
  to-do.
- **The audit's other findings** (the Mediums and Lows outside Kyle's four groups, `AUDIT-2026-11.md` §3) are open.
  The NFL studies' re-run is still on hold.
- **To watch in the next day:** the first watchdog passes (no false `job-missed` at 5:30 AM PT Friday), the 4 AM
  planner's heartbeat, and the HypeSeason hold push.

## Waiting on Kyle
- **Ask the commissioner:** which trade deadline governs, Fantrax's Dec 31 or the CBA's Jan 15? Plans use Dec 31 until
  he answers.
- **On his PC** (a chat started on his machine):
  - restart the loop with the latest code;
  - export the Yahoo session for the cloud browser;
  - a fresh `FODS_COOKIE`;
  - `pnpm vapid:keys` (SETUP §14), then Add to Home Screen;
  - delete the 12 merged `claude/handoff-*` branches.

## Next
1. **D4, a traded player's first games (Kyle's pick, not started):** write the pre-registration in `docs/NBA-MODEL.md`
   on H0's harness and commit it before any run. D1's train fit had movers 8-10% high in their first 10 games, and the
   audit saw +6.96 points on a summer mover's first game. The audit's draft (§4.5 D4): R1 restart the minutes at his old
   EW × a fitted factor; R2 halve the minutes half-life for his first k games. The gate: movers' game-1 bias halves on
   test without raising their later RMSE. The ledger is at 33 on 2026, so a new comparison needs z ≥ 3.
2. **The rest of the audit's Mediums**, in the report's order, once Kyle picks.
3. **After Apr 20, 2027:** score the holdout once (`pnpm backtest:nba:h0 --test 2027 --final-holdout`,
   `pnpm backtest:nba:d1 --final-holdout --out docs/backtest/nba-d1-holdout.json`).
