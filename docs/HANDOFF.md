# Handoff — Sat Nov 21, 2026, 11:55 AM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4g). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `724e73d`** (PR #116, docs only, merged Thu 10:01 PM PST). The worker runs `e0ca4da`'s code
  (**Deploy jobs** run 54, Thu 8:56 PM PST); the site deploys from main through Vercel.
- **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip. Checked Sat 11:47 AM PST: every run happened
  and every save read back `confirmed` (Fri 9:00 and 15:00 saved, the 15:30 pre-tip no change; Sat 9:00 saved, the 9:30
  pre-tip no change). NBA projection v1.4. **Dynasty `nba-dynasty-v1.5`** (pick values from recent drafts, Y1-F) is in
  every plan since Fri: a coming first 999 / 1,031 / 1,055 / 1,034 / 1,029 by career year, a second 229 / 361 / 382 /
  536 / 470. The nightly map, brainstorm, free agents, the hourly Slack read and the Monday digest run.
- **The 4 AM planner** ran Fri and Sat at 4:13 AM PST with its heartbeat; every run booked.
- **HypeSeason (Yahoo):** NFL forecast v1.2, decision layer v1.4; every lineup waits for Kyle's Approve. **Blocked
  since Sat 11:38 AM PST:** Yahoo showed the PC a sign-in page (`login-challenge` open). The PC loop still polls (last
  pass 11:43 AM) but nothing runs, and only `login` (or `export-session`) on the PC clears it.
- **Pushes:** the Slack DM only (ntfy off; the app built, dormant).

## Broken or waiting
- **Sunday's lineup is at risk:** while the sign-in prompt is open, the Sun Nov 22 8:30 AM PT HypeSeason plan (it
  stands in for the 10:00 kickoffs' T-90) is held and pushes "plan held" instead of a lineup. Signing in lets the loop
  re-read the rosters, which also closes the Nov 2 `stale-data` exception.
- **A false `job-missed`** ("daily-planner did not finish on 2026-11-19"; the watchdog went live after that planner
  ran): it closes by itself Sun afternoon.
- **FODS signed out since Sat Oct 31** (`fods-login-required` open): salaries and cap checks are stale.
- **A stale Hawks row:** a `set_lineup` from Oct 23 still `awaiting_approval`; cancel it from the to-do.
- **The veterans' later seasons run 8-11% high** in trade grades (Y1), so against a first a veteran is favoured by
  about 6 points of value a later season (Y1-P). Y1-L (an era factor, about −5.5%) failed its order gate by 0.00003 and
  removes only about 40% of the bias; nothing shipped; its binding check runs in the spring.
- **Open from the audit:** BUG-110 (needs a real Yahoo page with an offer pending); BUG-119 / 120 / 122 (each needs its
  own pre-registered H0 study); partial: BUG-105, 118, 131.
- **Not yet seen:** the extra early run on a day whose first tip-off is before 9:15 AM PT (no such day so far).

## Waiting on Kyle
- **On his PC, before Sun 8:30 AM PT:** `login` so the loop runs again. While there: `export-session` (none sealed yet),
  a fresh `FODS_COOKIE`, `pnpm vapid:keys` (SETUP §14) then Add to Home Screen, delete the 12 merged `claude/handoff-*`
  branches.
- **Ask the commissioner:** Fantrax's Dec 31 or the CBA's Jan 15 trade deadline (plans use Dec 31).
- **Cancel** the Oct 23 Hawks lineup row from the to-do.

## Next
1. **The veterans' level:** no preference from Kyle, so nothing changes and the spring check runs. Open until April
   if he asks: register more candidates for the 2027 diagonal before its data exist. D2 (a teammate's first missed
   game) waits for enough games, about late January.
2. **The four open findings**, when their inputs exist (a Yahoo capture for BUG-110; H0 studies for 119 / 120 / 122).
3. **After Apr 20, 2027:** score the holdout once (`pnpm backtest:nba:h0 --test 2027 --final-holdout`, then D1's and
   D4's `--final-holdout` runs, Y1's origin 2026 k = 1, `pnpm backtest:nba:y1:level --final-holdout`, and the 2026
   draft's first season for v1.5's pick values).
