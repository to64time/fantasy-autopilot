# Handoff — Sat Nov 21, 2026, 2:30 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4g). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `9e00b39`** (PR #118: the app's team pages and the Nov 30 calendar date, merged 12:51 PM
  PST; PR #117 before it). **Deploy jobs** run 55 green at 12:52 PM PST (the worker now carries the calendar date and
  the watchdog's clock fix); the site deploys from main through Vercel (PR #118's preview built Ready; production not
  loaded from the cloud chat, whose network does not allow the site).
- **The app's team pages** (Kyle, Nov 21; NOTIFICATIONS-APP.md → Step 4): `/app`, a tab per team (Hawks first,
  HypeSeason, Inbox), front office on top, then lineup and matchup, injuries and league news, standings; the
  home-screen app opens there. Not on Kyle's Home Screen yet.
- **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip; every run since Thursday saved and read back
  `confirmed` (checked Sat 11:47 AM PST). NBA projection v1.4; dynasty `nba-dynasty-v1.5` in every plan since Fri.
  The nightly map, brainstorm, free agents, the hourly Slack read and the Monday digest run.
- **The 4 AM planner** ran Fri and Sat at 4:13 AM PST with its heartbeat.
- **HypeSeason (Yahoo):** every lineup waits for Kyle's Approve. **Blocked since Sat 11:38 AM PST:** Yahoo showed the PC
  a sign-in page (`login-challenge` open); the loop polls but runs nothing until `login` on the PC.
- **Pushes:** the Slack DM only (ntfy off; the app built, dormant).

## Built, not shipped
- **The redesign, step 1** (`docs/REDESIGN.md`; Kyle: a sports-app feel, dark, Sleeper; "C with the A front office";
  "but i like the layout"): the whole site dark with the new type and colors, and the team pages laid out as the
  mockups (team band, ticker, needs-you strip, front office, scorebug, injury report, standings / playoff race; a
  trade idea opens the Trades page). Rendered locally on a copy of production's data at iPhone size; typecheck and the
  site's tests pass. PR #120 (Kyle: "PR and merge"), merging once CI is green; Vercel deploys main. The mockups: the
  Design canvas "Autopilot redesign concepts" (his Claude artifacts).
- **The redesign, step 2** (Kyle: "start step 2"): the league pages' header as the team band, the Hawks lineup as the
  mockup, the NFL lineup in rows, both matchup pages on the scorebug. Rendered locally; checks pass. Kyle: "yes pr and
  merge step 2": it ships in PR #120 with step 1.
- **The redesign, step 3** (Kyle: "start step 3"): tables, the Cap header, the League deadlines and idea cards, the NFL
  Trades idea cards, and no page wider than the phone. Rendered locally; checks pass. PR #121 (Kyle: "yes pr and merge
  step 3"), merging once CI is green.
- **The redesign, step 4** (Kyle: "start step 4"): Home and the inbox on the dark band with the team tabs, the to-do
  as cards with each league's badge, the league cards in team colors. Rendered locally; checks pass. Steps 1-3 merged
  (PRs #120, #121); step 4's PR on Kyle's "yes pr and merge step 4", merging once CI is green.

## Broken or waiting
- **Sunday's lineup is at risk:** the open sign-in prompt holds the Sun Nov 22 8:30 AM PT HypeSeason plan (a "plan held"
  push instead of a lineup). Signing in lets the loop re-read the rosters and closes the Nov 2 `stale-data` too.
- **Rookie-scale team options are due Mon Nov 30** (the commissioner on Slack, Fri Nov 20): Nikola Topic and Noa
  Essengue are undecided; anything undecided is auto-accepted. In `leagues/hawks/calendar.json` since run 55: the
  contract reminders (3 days out, Fri Nov 27) and the to-do carry it.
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
- **On his PC, before Sun 8:30 AM PT:** `login` (the cloud chat could not attach the PC: its one Remote Control
  folder, "PDS", is not offered to cloud sessions); while there `export-session`, a fresh `FODS_COOKIE`,
  `pnpm vapid:keys`.
- **Topic and Essengue's team options** by Nov 30 (his call; the system never acts on contracts).
- **Ask the commissioner:** Fantrax's Dec 31 or the CBA's Jan 15 trade deadline (plans use Dec 31).

## Next
1. **The redesign:** step 1 on Kyle's word, then steps 2-4 (lineup and matchup; trades, cap, league, brainstorm; home,
   inbox, to-do), each its own PR after he has looked at the last on his phone.
2. Look into Fantrax's playoff % column, and the Next.js 16.4.2 advisory.
3. **After Apr 20, 2027:** the holdout checks (`docs/NBA-MODEL.md`, `docs/NBA-DYNASTY.md`); D2 in late January.
