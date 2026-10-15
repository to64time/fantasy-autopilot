# Runbook — waivers live this week, running by Monday Oct 19, 2026

Kyle's decision (Oct 14, 2026): skip the "two clean lineup weeks" rule and open the waiver rung in Week 7, with the
system running by Monday. Everything below happens on Kyle's PC in a session started from this repo (the desktop app
or `claude remote-control` in this folder). Nothing here is paid. Every move still needs a tap on Approve: the
ladder is at `recommend` for lineups and pickups, trades are never sent by the system.

Estimated time: 60-90 minutes of Kyle's attention in total, spread over the week.

## Wednesday / Thursday — accounts and the first import (about an hour)
1. **SETUP §1-4** in `docs/SETUP.md`: Supabase (database), Trigger.dev (jobs), Vercel (site + approval links), ntfy
   (phone push). Slack (§5) is optional. Put the secrets in each platform's environment, never in the repo.
2. `pnpm install`, then `DATABASE_URL=... pnpm db:seed`. The seed now writes the automation ladder from
   `leagues/leagues.json` → `automation` (`set_lineup`, `add`, `drop`, `add_drop`, `waiver_claim` = `recommend`) and
   the preferences (Caleb Williams protected, no QB pickups, declined trades). Check the printed "automation ladder"
   line.
3. **Executor login**: `pnpm --filter @fa/pc-executor start login`. A window opens on the league page; sign in to
   Yahoo once. If a CAPTCHA or 2FA appears, do it yourself in that window; the code never tries.
4. **First import**: `pnpm --filter @fa/pc-executor start read --week 7 --market-psv <ATMFL psv file>`. This writes
   all 12 rosters, the standings and the market snapshot into the database. Open the site: Home, Team and Matchup
   should show your roster, the plan and playoff odds. The Week 7 plan is a dry run until Trigger.dev books the first
   scheduled run (4 AM Pacific daily).
5. **Three read-only page captures** (`docs/YAHOO-CONNECTOR.md` → "What is still needed" item 4), from the signed-in
   browser, nothing submitted: the available-players list, the add confirmation page, the drop confirmation page.
   `pnpm yahoo:sanitize <file> --kind players|add|drop --week 7`, commit the fixtures, `pnpm test`. A Claude session
   fixes whatever the real-page suites report. **This step is what makes the waiver code trustworthy**: until the
   fixtures exist the add/drop parsers have only been run on synthetic pages, and the executor's first claim may stop
   with a parse exception instead of acting (it never acts on a page it cannot read).

## Friday / Saturday — the first real lineup save (10 minutes, watched)
6. Tap Approve on the Friday or Saturday lineup alert (or a bench-to-bench swap you make deliberately through the
   plan), then `pnpm --filter @fa/pc-executor start run` once with the window visible. The ledger row must read
   `confirmed` (re-read from Yahoo) in Activity. If it reads `failed` or an exception is open, stop and bring the
   Activity page to a Claude session.

## Sunday Oct 18 — game day
7. `pnpm --filter @fa/pc-executor start run --loop 300 --reimport-hours 6` in a terminal left open (or Task
   Scheduler). It runs approved moves every 5 minutes, re-imports rosters every 6 hours, and stops touching Yahoo as
   soon as an exception is open or the league is paused. The Sunday 8:30 plan and the T-90 late-scratch checks arrive
   as ntfy alerts with Approve / Reject.

## Monday Oct 19 — running
8. Players dropped after Sunday's games sit on waivers for 2 days (league rule, no FAAB). The planner's waiver run
   fires on the evening in `leagues.json` → `waivers.alert` (currently **Tue 18:00**: confirm Yahoo's processing time
   on the league settings page, item 1 at the bottom) as "Waiver claims tonight: N pickups" with your
   waiver priority. Tap Approve; the executor (loop running, or `run` once) files the claims and confirms each from the
   pending-claims block. A claim that would drop Caleb Williams is refused by the executor whatever the alert says.
9. Tuesday: the `grade-week` job posts the scorecard and the trade-ideas snapshot; nothing to do.

## How an alert reads
- **Approve / Reject**: a move the ladder lets the executor run (lineups and pickups at `recommend`). Approve puts it in
  the executor's queue; it runs on the next `run` and is confirmed from a re-read. An approved move whose week has
  ended is expired, never run against the next week's roster.
- **Open Yahoo / Done / Skip**: a move the ladder does not allow the executor to make (a trade response, or anything
  while a type is still at `observe`). You make it by hand and tap Done; the next import confirms it from the page.
- A plan with both kinds sends two alerts, labelled "(approve to run)" and "(by hand)".

## What to watch the first week
- **Exceptions** on the site (`login-challenge`, `ladder`, `protected-player`, parse errors): each one pauses
  execution for that move; the loop keeps running the others. Clear them from the site or bring them to a session.
- **Approval links** expire 6 hours after the alert; an expired tap does nothing, the move stays
  `alerted` and the next run re-alerts if it is still wanted.
- **Never two submissions**: the ledger's idempotency key refuses a duplicate; if Yahoo shows a move the ledger does
  not, the next import marks the roster difference as a manual override, not a failure.

## Four things to read on Yahoo's league settings page (5 minutes, any day this week)
Each is an assumption in the code today, not a sourced rule. Read them off
`https://football.fantasysports.yahoo.com/f1/751011/settings` and tell any session; it updates the file named and the
ruleset's source. The ATMFL repo does not record any of them (checked Oct 15: `data/yahoo/league.json` has only the
summary lines, and `atmfl/model.py` assumes the same points-for tiebreak).
1. **Waiver processing time.** `leagues/leagues.json` → `waivers.alert` sends "Waiver claims tonight" on **Tue 18:00**,
   assuming claims process overnight. If Yahoo processes at another time, the alert moves.
2. **Playoff tiebreaker.** The playoff odds seed by wins, then points for (`packages/planner/src/playoffs.ts`).
3. **Playoff reseeding.** The two models disagree here. Our playoff odds reseed after week 15 (the 1 seed plays the
   lowest seed left). ATMFL's model uses a fixed bracket (1 plays the 4/5 winner, 2 plays the 3/6 winner). Week 15 and
   16 odds come out the same either way; week 17 and the title odds differ.
4. **Lineup lock.** The ruleset assumes each player locks at his own game's kickoff (Yahoo's default; the
   `lock-timing` provision). The T-90 late-scratch swaps depend on it: if the league locks every lineup at the week's
   first game, those swaps are not legal, and a session changes the ruleset's `lineup.lock` and checks that they stop.

## Decided, or decided later
- Approval level: stays at `recommend` (a tap on every move) through Week 7. After Week 7 a session asks, as a
  multiple-choice question, whether lineups move to `auto`.
- The later-week rank: switch on after Week 7 settles (Friday Oct 23 or later). Say "switch on the later-week rank" in a
  session: it dry-runs on that Friday's page, shows what changes, and opens a one-line PR for you to merge.
- The depth study's level clause: settled Oct 14, when decision layer v1.4 shipped.
