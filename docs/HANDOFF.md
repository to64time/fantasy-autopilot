# Handoff — Thu Nov 19, 2026, 4:35 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d, 4e). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `8db2eea`** (PR #107, merged and deployed 3:35 PM PST): the November audit's first fixes
  (the two Highs, the silent failures, the Yahoo ledger states, the Hawks numbers), the watchdog, the stale-roster
  guard, push health, the Dec 31 trade deadline, NBA harness H0 and study D1 (failed; v1.4 stays).
- **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip, confirmed daily. NBA projection v1.4, dynasty
  `nba-dynasty-v1.4`. The nightly map, brainstorm, free agents, the hourly Slack read and the Monday digest run.
- **HypeSeason (Yahoo):** NFL forecast v1.2, decision layer v1.4; every lineup waits for Kyle's Approve.
- **Pushes:** the Slack DM only (ntfy off; the app built, dormant).

## Broken or waiting
- **Branch `claude/nice-noether-6x6tnq`: the audit's remaining findings, fixed and pushed, not merged, not deployed**
  (six commits `184db81` … `1a853fd`, Session 4e). Every Medium is now fixed, and all Lows but four. `pnpm check`
  clean: 162 files, 1,416 passed, 5 skipped. Live effects once deployed:
  - a busy Fantrax or dropped browser before a save keeps the Hawks lineup approved for the next pass (about 1
    Browserless unit a retry);
  - on a day whose first NBA tip-off is before 9:15 AM PT, one extra Hawks run 30 minutes before it;
  - a Fantrax save is refused before the execute on a period or team mismatch;
  - held pushes are claimed before sending.
- **Open from the audit:** BUG-110 (needs a real Yahoo page with an offer pending); BUG-119 / 120 / 122 (model
  changes: `data/raw/nba` and a pre-registered H0 run); partial: BUG-105, 118, 131 (the site does not show a partial
  map). Details: the session log, 4e.
- **The PC loop has been off since Mon Nov 2**: no Yahoo move is made; HypeSeason plans hold on the Nov 2 read and push
  "start an executor". No Yahoo lineup has ever been confirmed.
- **FODS signed out since Sat Oct 31** (`fods-login-required` open): salaries and cap checks are stale.
- **A stale Hawks row:** a `set_lineup` from Oct 23 still `awaiting_approval`; cancel it from the to-do.

## Waiting on Kyle
- **Ship the branch?** (PR, merge, deploy, as for PR #107.)
- **Ask the commissioner:** Fantrax's Dec 31 or the CBA's Jan 15 trade deadline (plans use Dec 31).
- **On his PC** (a chat started on his machine): restart the loop; export the Yahoo session; a fresh `FODS_COOKIE`;
  `pnpm vapid:keys` (SETUP §14), then Add to Home Screen; delete the 12 merged `claude/handoff-*`
  branches.

## Next
1. **Ship this branch** once Kyle says so, then watch the first Hawks runs after the deploy (no refused saves on the
   Oct-21-style preview; the matinee booking on the next early-tip day).
2. **D4, a traded player's first games (Kyle's pick, not started):** pre-register in `docs/NBA-MODEL.md` on H0's
   harness, commit, then run (needs `data/raw/nba`, so a session where the data is downloaded). Fold BUG-119's season
   roll into the same H0 ledger if Kyle wants it.
3. **After Apr 20, 2027:** score the holdout once (`pnpm backtest:nba:h0 --test 2027 --final-holdout`).
