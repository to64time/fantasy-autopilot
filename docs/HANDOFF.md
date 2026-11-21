# Handoff — Sat Nov 21, 2026, 12:40 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4g). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `3586bd1`** (PR #117: the Saturday handoff and the watchdog test's clock fix, merged 12:31 PM
  PST). The worker runs `e0ca4da`'s code (**Deploy jobs** run 54, Thu 8:56 PM PST); the site deploys from main.
- **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip; every run since Thursday saved and read back
  `confirmed` (checked Sat 11:47 AM PST). NBA projection v1.4; dynasty `nba-dynasty-v1.5` in every plan since Fri.
  The nightly map, brainstorm, free agents, the hourly Slack read and the Monday digest run.
- **The 4 AM planner** ran Fri and Sat at 4:13 AM PST with its heartbeat.
- **HypeSeason (Yahoo):** every lineup waits for Kyle's Approve. **Blocked since Sat 11:38 AM PST:** Yahoo showed the PC
  a sign-in page (`login-challenge` open); the loop polls but runs nothing until `login` on the PC.
- **Pushes:** the Slack DM only (ntfy off; the app built, dormant).

## Built, not shipped
- **The app's team pages** (Kyle, Nov 21: "an app i can click on everyday and it show me my team and all the info";
  NOTIFICATIONS-APP.md → Step 4): `/app`, a tab per team (Hawks first, HypeSeason, Inbox), front office on top, then
  lineup and matchup, injuries and league news, standings. Rendered locally on a copy of production's data at iPhone
  size; tests and typecheck pass. Branch `claude/zealous-fermi-xcvhuz`; waits on Kyle's "PR and merge" (Vercel deploys
  main). Then he adds it to his Home Screen (it is not there yet).

## Broken or waiting
- **Sunday's lineup is at risk:** the open sign-in prompt holds the Sun Nov 22 8:30 AM PT HypeSeason plan (a "plan held"
  push instead of a lineup). Signing in lets the loop re-read the rosters and closes the Nov 2 `stale-data` too.
- **Rookie-scale team options are due Mon Nov 30** (the commissioner on Slack, Fri Nov 20): Nikola Topic and Noa
  Essengue are undecided; anything undecided is auto-accepted. Added to `leagues/hawks/calendar.json` on Kyle's word
  (ships with the app's PR; the reminders and the to-do pick it up after **Deploy jobs**).
- **Fantrax's playoff %** in the standings does not fit the records (the 32-3 leader at 54%, a 25-10 team at 0%): left
  off the new pages; the parser (`@fa/connector-fantrax` `periods.ts`) reads the column by its key, so the field may
  mean something else.
- **A false `job-missed`** (Thu's watchdog start) closes by itself Sun afternoon. **FODS signed out since Oct 31.** A
  stale Hawks `set_lineup` from Oct 23 waits to be cancelled on the to-do.
- **The veterans' later seasons run 8-11% high** in trade grades; Y1-L's binding check runs in the spring.
- **Open from the audit:** BUG-110; BUG-119 / 120 / 122 (each needs a pre-registered study); partial: BUG-105, 118, 131.
- **Next.js 16.4.2** printed a security advisory when the dev server started (npm's bulk advisory feed): not checked yet.

## Waiting on Kyle
- **Add the app to his iPhone's Home Screen** once it is live.
- **On his PC, before Sun 8:30 AM PT:** `login`; while there `export-session`, a fresh `FODS_COOKIE`, `pnpm vapid:keys`.
- **Topic and Essengue's team options** by Nov 30 (his call; the system never acts on contracts).
- **Ask the commissioner:** Fantrax's Dec 31 or the CBA's Jan 15 trade deadline (plans use Dec 31).

## Next
1. Ship the team pages and the Nov 30 date (Kyle: "PR and merge", "Add it + deploy"), then **Deploy jobs**.
2. Look into Fantrax's playoff % column, and the Next.js advisory.
3. **After Apr 20, 2027:** the holdout checks (`docs/NBA-MODEL.md`, `docs/NBA-DYNASTY.md`); D2 in late January.
