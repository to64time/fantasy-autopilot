# Handoff — Thu Nov 19, 2026, 9:50 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d, 4e, 4f). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `e0ca4da`**: PR #114 (Y1-F and `nba-dynasty-v1.5`) merged 8:55 PM PST; **Deploy jobs** run 54
  green at 8:56 PM PST; the site deploys from main through Vercel. The worker code is PR #109's (the audit's findings)
  with the new dynasty fixture. With PR #107, every Medium of `AUDIT-2026-11.md` and all Lows but four are fixed.
- **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip (Nov 19: the 9:00 save confirmed; 15:00 and
  16:30 needed no change). NBA projection v1.4 (D1 and D4 failed their gates). **Dynasty `nba-dynasty-v1.5`** (Nov 19):
  pick values built from recent drafts (Y1-F): a coming first 999 / 1,031 / 1,055 / 1,034 / 1,029 by career year (was
  866 / 1,050 / 1,090 / 1,078 / 1,066), a coming second 229 / 361 / 382 / 536 / 470 (was 168 / 265 / 300 / 367 / 340);
  rookies by their slot rebuilt the same way; the aging curve unchanged. The nightly map, brainstorm, free agents, the
  hourly Slack read and the Monday digest run.
- **HypeSeason (Yahoo):** NFL forecast v1.2, decision layer v1.4; every lineup waits for Kyle's Approve. **The PC loop
  is back** (Nov 19): signed in again 4:38 PM PST, a roster read at 4:39 PM, Kyle's PC holding the lease since 5:36 PM.
  No Yahoo lineup has been confirmed yet; the Nov 2 `stale-data` exception closes at the next NFL plan run with a fresh
  read.
- **Pushes:** the Slack DM only (ntfy off; the app built, dormant).

## Broken or waiting
- **A false `job-missed` on the to-do** ("daily-planner did not finish on 2026-11-19"): the watchdog went live after the
  4 AM planner; every run it booked happened. It closes by itself after three days.
- **FODS signed out since Sat Oct 31** (`fods-login-required` open): salaries and cap checks are stale.
- **A stale Hawks row:** a `set_lineup` from Oct 23 still `awaiting_approval`; cancel it from the to-do.
- **The veterans' later seasons still run 8-11% high** (Y1: the live refit process too; no candidate fixed it without
  costing accuracy or rank), so against a first a veteran is favoured by about 6 points of value a later season (Y1-P,
  at the edge of the rule). The seconds' 44% shortfall is fixed in v1.5 (on drafts 2020-2025: −37% → −11%). **Y1-L**
  (one era-ratio factor, about −5.5% now) failed its provisional order gate by a negligible 0.00003 and removes only
  about 40% of the bias; nothing shipped. Its binding check on the 2027 diagonal still runs in the spring.
- **Open from the audit:** BUG-110 (needs a real Yahoo page with an offer pending); BUG-119 / 120 / 122 (model changes,
  each needs its own pre-registered H0 study); partial: BUG-105, 118, 131.
- **To watch:** tonight's league map (about 11:40 PM PT) and the 9 AM Hawks plan carry `nba-dynasty-v1.5` (the Trades
  page's pick table shows the new values); the next Hawks runs save as before; the Nov 20 planner records its first
  heartbeat (no new `job-missed` after 5:30 AM PT); the first early-tip day books its extra run.

## Waiting on Kyle
- **Ask the commissioner:** Fantrax's Dec 31 or the CBA's Jan 15 trade deadline (plans use Dec 31).
- **On his PC** (a chat started on his machine): keep the loop running; export the Yahoo session (none sealed yet); a
  fresh `FODS_COOKIE`; `pnpm vapid:keys` (SETUP §14), then Add to Home Screen; delete the 12 merged `claude/handoff-*`
  branches.

## Next
1. **The veterans' level:** Kyle had no preference after Y1-L, so nothing changes and the spring check runs. Still
   open until April, if he asks: register more candidates for the 2027 diagonal before its data exist (the era ratio
   explains only about 40%). D2 (a teammate's first missed game) waits for enough games, about late January.
2. **The four open findings**, when their inputs exist (a Yahoo capture for BUG-110; H0 studies for 119 / 120 / 122).
3. **After Apr 20, 2027:** score the holdout once (`pnpm backtest:nba:h0 --test 2027 --final-holdout`, then D1's and
   D4's `--final-holdout` runs, Y1's origin 2026 k = 1, `pnpm backtest:nba:y1:level --final-holdout`, and the 2026
   draft's first season for v1.5's pick values).
