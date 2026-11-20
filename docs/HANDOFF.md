# Handoff — Thu Nov 19, 2026, 6:15 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d, 4e). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `61e8b19`**: PR #109 (the audit's remaining findings) merged 6:06 PM PST. **Deploy jobs**
  run 53 put the worker on it, green at 6:08 PM PST; the site deploys from main through Vercel. No schema change. With
  PR #107 before it, every Medium of `AUDIT-2026-11.md` and all Lows but four are fixed. New with this deploy:
  - a busy Fantrax or dropped browser before a Hawks save keeps the lineup approved for the next pass;
  - a Fantrax save is refused before the execute on a period or team mismatch, or an id-less preview line;
  - on a day whose first NBA tip-off is before 9:15 AM PT, one extra Hawks run 30 minutes before it;
  - held pushes are claimed before sending, and a decision settled overnight does not ring at 7 AM.
- **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip. NBA projection v1.4 (D1 and D4 both failed
  their gates, so it stays), dynasty `nba-dynasty-v1.4`. The nightly map, brainstorm, free agents, the hourly Slack read
  and the Monday digest run.
- **HypeSeason (Yahoo):** NFL forecast v1.2, decision layer v1.4; every lineup waits for Kyle's Approve.
- **Pushes:** the Slack DM only (ntfy off; the app built, dormant).

## Broken or waiting
- **The PC loop has been off since Mon Nov 2**: no Yahoo move is made; HypeSeason plans hold on the Nov 2 read and push
  "start an executor". No Yahoo lineup has ever been confirmed.
- **FODS signed out since Sat Oct 31** (`fods-login-required` open): salaries and cap checks are stale.
- **A stale Hawks row:** a `set_lineup` from Oct 23 still `awaiting_approval`; cancel it from the to-do.
- **Open from the audit:** BUG-110 (needs a real Yahoo page with an offer pending); BUG-119 / 120 / 122 (model changes,
  each needs its own pre-registered H0 study); partial: BUG-105, 118, 131 (the site does not show a partial map).
- **To watch after this deploy:** the next Hawks runs save as before (no refused saves); the first early-tip day books
  its extra run (`daily-planner`'s bookings list shows it).

## Waiting on Kyle
- **D4's follow-up?** Movers' first game projects 5-7 points high (real on train and test), but D4's gates failed. Options:
  a new pre-registered study of a summer mover's first-game factor (another look on 2026), or wait for the 2027
  holdout.
- **Ask the commissioner:** Fantrax's Dec 31 or the CBA's Jan 15 trade deadline (plans use Dec 31).
- **On his PC** (a chat started on his machine): restart the loop; export the Yahoo session; a fresh `FODS_COOKIE`;
  `pnpm vapid:keys` (SETUP §14), then Add to Home Screen; delete the 12 merged `claude/handoff-*` branches.

## Next
1. **Kyle's pick on D4's follow-up** (above); otherwise the next study from the audit's plan (§4.5: D2 a teammate's
   first-night absence waits for 300+ events by late January; Y1 the aging curve's level is ready).
2. **The four open findings**, when their inputs exist (a Yahoo capture for BUG-110; H0 studies for 119 / 120 / 122).
3. **After Apr 20, 2027:** score the holdout once (`pnpm backtest:nba:h0 --test 2027 --final-holdout`, then D1's and
   D4's `--final-holdout` runs).
