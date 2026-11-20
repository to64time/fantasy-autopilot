# Handoff — Thu Nov 19, 2026, 7:45 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d, 4e, 4f). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `61e8b19`** (worker code): PR #109 merged 6:06 PM PST, **Deploy jobs** run 53 green at
  6:08 PM PST; the site deploys from main through Vercel. Main has moved on with docs and studies only (PRs #110, #111);
  no deploy is needed for them. With PR #107, every Medium of `AUDIT-2026-11.md` and all Lows but four are fixed.
- **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip (Nov 19: the 9:00 save confirmed; 15:00 and
  16:30 needed no change). NBA projection v1.4 (D1 and D4 failed their gates). Dynasty `nba-dynasty-v1.4` (Y1 failed,
  below). The nightly map, brainstorm, free agents, the hourly Slack read and the Monday digest run.
- **HypeSeason (Yahoo):** NFL forecast v1.2, decision layer v1.4; every lineup waits for Kyle's Approve. **The PC loop
  is back** (Nov 19): signed in again 4:38 PM PST, a roster read at 4:39 PM, Kyle's PC holding the lease since 5:36 PM.
  No Yahoo lineup has been confirmed yet; the Nov 2 `stale-data` exception closes at the next NFL plan run with a fresh
  read.
- **Pushes:** the Slack DM only (ntfy off; the app built, dormant).

## Broken or waiting
- **A false `job-missed` on the to-do:** "daily-planner did not finish on 2026-11-19" came from the watchdog going live
  mid-afternoon, after the 4 AM planner had run without a heartbeat; every run it booked happened. It closes by itself
  after three days.
- **FODS signed out since Sat Oct 31** (`fods-login-required` open): salaries and cap checks are stale.
- **A stale Hawks row:** a `set_lineup` from Oct 23 still `awaiting_approval`; cancel it from the to-do.
- **The dynasty curve runs high (Y1, Nov 19):** the later seasons of every curve-valued player are 8-11% above what
  happened, for the live refit process too. Player-for-player verdicts barely move; against picks, veterans are
  favoured by up to that share. No candidate fixed it without costing accuracy or rank, so nothing changed
  (`docs/NBA-DYNASTY.md` → Y1).
- **Open from the audit:** BUG-110 (needs a real Yahoo page with an offer pending); BUG-119 / 120 / 122 (model changes,
  each needs its own pre-registered H0 study); partial: BUG-105, 118, 131.
- **To watch:** the next Hawks runs save as before (no refused saves); the Nov 20 planner records its first heartbeat
  (no new `job-missed` after 5:30 AM PT); the first early-tip day books its extra run.

## Waiting on Kyle
- **Ask the commissioner:** Fantrax's Dec 31 or the CBA's Jan 15 trade deadline (plans use Dec 31).
- **On his PC** (a chat started on his machine): keep the loop running; export the Yahoo session (none sealed yet); a
  fresh `FODS_COOKIE`; `pnpm vapid:keys` (SETUP §14), then Add to Home Screen; delete the 12 merged `claude/handoff-*`
  branches.
- **Y1's branch** (`claude/adoring-wright-hxycan`, the study and its record; nothing live): PR and merge when he says.

## Next
1. **What Y1 leaves open, when Kyle picks:** measure the picks' level the same way (S1 on rolling drafts), which says
   whether the veteran-over-pick tilt is real; or a level-only correction that keeps the baseline's ranking, which
   only later seasons can test (the idea came from Y1's test origins). D2 (a teammate's first missed game) waits for
   enough games, about late January.
2. **The four open findings**, when their inputs exist (a Yahoo capture for BUG-110; H0 studies for 119 / 120 / 122).
3. **After Apr 20, 2027:** score the holdout once (`pnpm backtest:nba:h0 --test 2027 --final-holdout`, then D1's and
   D4's `--final-holdout` runs, and Y1's origin 2026 k = 1).
