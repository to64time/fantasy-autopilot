# Handoff — Thu Nov 19, 2026, 3:20 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`.
Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `86705c7`** (PR #106, ntfy off). Branch **`claude/hopeful-planck-4f0ypo`** holds the November
  audit (`AUDIT-2026-11.md`) and its first fixes (the two Highs incl. the watchdog, the Dec 31 deadline, the silent
  failures, the Yahoo executor's ledger states, the Hawks numbers), the NBA harness H0 and the D1 study: **pushed, no
  PR yet, not deployed.** Shipping it takes a PR, the merge, then **Deploy jobs** (no schema change). H0 and D1 change
  no live number.
- **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip, confirmed daily (30 confirmed saves, the latest
  today 9:00 AM). NBA projection v1.4 (on H0's league-like rosters: +3.02 ± 0.25 lineup points a night over the old
  baseline, not the +8.86 the old study showed), dynasty `nba-dynasty-v1.4`. Nightly league map, brainstorm and free agents (last
  Wed Nov 18 11:39 PM); hourly Slack read; Monday trade digest.
- **HypeSeason (Yahoo):** NFL forecast v1.2, decision layer v1.4, later-week rank on. Plans run (the newest Tue Nov 17
  6 PM, Week 11). Every lineup waits for Kyle's Approve.
- **Pushes:** the Slack DM only. ntfy off; the home-screen app is built but dormant (no VAPID keys, 0 phones).

## Broken or waiting
- **The PC loop has been off since Mon Nov 2, 3:35 PM PST**, so no Yahoo move is made and the last roster read is Nov 2
  2:28 PM. Plans still run on that old read. Once this branch is deployed, the 36-hour guard holds them and the push
  says to start an executor (BUG-083). Week 11's `set_lineup` sits `proposed`. No Yahoo lineup has ever been confirmed,
  so `automationAfterFirstSave` is not in force yet.
- **FODS signed out since Sat Oct 31** (`fods-login-required` open): the salaries, cap tables and the brainstorm's
  salary checks are stale.
- **A stale Hawks row:** a `set_lineup` from Oct 23 still `awaiting_approval` (from before `auto`). Cancel it from the
  to-do.
- **Audit findings still open:** the Mediums and Lows outside Kyle's four groups (`AUDIT-2026-11.md` §3). The NFL
  studies' re-run is still on hold.

## Waiting on Kyle
- **Ship the audit fixes:** say "PR and merge"; then Deploy jobs.
- **Ask the commissioner:** does Fantrax's Dec 31 trade deadline or the CBA's Jan 15 govern? Plans use Dec 31 until he
  answers.
- **On his PC** (a chat on his machine; the prompt from this session covers it): restart the loop with the latest
  code; export the Yahoo session for the cloud browser; a fresh `FODS_COOKIE`; `pnpm vapid:keys` (SETUP §14), then Add to
  Home Screen; delete the 12 merged `claude/handoff-*` branches.

## Next
1. **The next NBA study, Kyle's pick:** D4 (a mover's first games: D1's train fit puts them 8-10% high, the largest
   split), G1 (Fantrax's posted points against the ruleset, a test not a model), or D8 (P(plays) calibration on
   rostered players). Each is pre-registered and run on H0 (`docs/NBA-MODEL.md`; 2026 now needs z ≥ 3, ledger at 33).
2. **The rest of the audit's Mediums**, in the report's order, once Kyle picks.
3. **At the 2027 season's end (after Apr 20, 2027):** score the holdout once for every shipped version and D1's
   candidates (`--final-holdout`).

Done this session: the audit's four bug groups, the Dec 31 deadline, the handoff on one page, H0 (the harness and the
re-baseline) and D1 (pre-registered, run: **fails, v1.4 stays**: the early bias is real on 2024-2025, +0.52 over team
games 1-20, but +0.11 ± 0.20 on the test season, so the corrections over-corrected). Details: `docs/NBA-MODEL.md`.
