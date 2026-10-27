# Runbook — first live week: running by Monday Oct 19, 2026

Kyle's decision (Oct 14, 2026): skip the "two clean lineup weeks" rule, open pickups and waivers now, and have the
system running by Monday. Everything below happens on Kyle's PC in a session started from this repo (the desktop app
or `claude remote-control` in this folder). Nothing here is paid. Every move still needs a tap on Approve: the ladder
is at `recommend` for lineups and pickups, and trades are never sent by the system.

**Which week is which (checked against the code, Oct 16).** The system's week is the week of the next game that hasn't
kicked off (`apps/worker/src/lib/bookings.ts`). So this weekend is **NFL Week 6** everywhere: every run from now through
Monday night's WAS@SF game plans Week 6, with lineups and pickups behind Approve. The first **Week 7** run is the
waiver run on **Tuesday Oct 20 at 6:00 PM PT**. ("Week 7" in this file's name means the week the first waiver claims
are for.)

Estimated time: 60-90 minutes of Kyle's attention in total, spread over the week.

## Thursday / Friday — accounts and the first import (about an hour)
1. **SETUP §1-4** in `docs/SETUP.md`: Supabase (database), Trigger.dev (jobs), Vercel (site + approval links), ntfy
   (phone push). Slack (§5) is optional. Put the secrets in each platform's environment, never in the repo.
   **Trigger.dev must be deployed before Sunday 4:00 AM PT**, when the daily planner books Sunday's runs.
   Steps 1-2 can be done from any browser, phone included: "The website from a browser only" at the top of SETUP
   (two GitHub Actions run the seed and the Trigger.dev deploy).
2. `pnpm install`, then `DATABASE_URL=... pnpm db:seed` (or GitHub → Actions → Set up database). The seed writes the automation ladder from
   `leagues/leagues.json` → `automation` (`set_lineup`, `add`, `drop`, `add_drop`, `waiver_claim` = `recommend`) and
   the preferences (Caleb Williams protected, no QB pickups, declined trades). Check the printed "automation ladder"
   line. Re-run it (or the Action) whenever you pull code that adds a migration. The executor checks for the executor
   tables (migration 0002) and stops with "the database is missing the executor tables" until they exist.
3. **Executor login**: `pnpm --filter @fa/pc-executor start login`. A window opens on the league page; sign in to
   Yahoo once. If a CAPTCHA or 2FA appears, do it yourself in that window; the code never tries.
4. **First import**: `pnpm --filter @fa/pc-executor start read --week 6 --market-psv <ATMFL psv file>`.
   - Week 6 is Yahoo's current week until Monday night's game. Use `--week 7` only from Tuesday Oct 20, and never pass
     `--week` to `run`: the loop takes its week from the latest plan.
   - This writes all 12 rosters, the standings and the market snapshot.
   - Check the site's **System** page: Data freshness lists the roster import and the market with today's time
     (shown in UTC, 7 hours ahead of Pacific).
   - Home, Team and Matchup say "No plan recorded yet" until the first booked run: Sunday at 8:30 AM PT, a Week 6 plan
     against BootySlap.
5. **Three read-only page captures, before Sunday** (`docs/YAHOO-CONNECTOR.md` → "What is still needed" item 4).
   From the signed-in browser, with nothing submitted, save:
   - the available-players list;
   - the add confirmation page;
   - the drop confirmation page.

   Then run `pnpm yahoo:sanitize <file> --kind players|add|drop --week 6`, commit the fixtures, and run `pnpm test`.
   A Claude session fixes whatever the real-page suites report.
   - **Use `--week 6`.** The tests look for the `-w06` files. With `--week 7` they skip silently and check nothing.
   - **Sunday's pickup depends on this** (Kyle, Oct 16). Sunday's Week 6 plan may offer a pickup with Approve, likely
     "add the Kansas City Chiefs defense, drop CIN D/ST" (Cincinnati is on bye). One Approve covers every move in an
     alert, the lineup and the pickup together, so the fallback has to be set up in advance.
     - If the captures don't pass the tests by Saturday night, set `add`, `drop`, `add_drop` and `waiver_claim` to
       `observe` in `leagues/leagues.json` → `automation`, then re-run `pnpm db:seed` before Sunday 4:00 AM PT.
     - Sunday's pickup then arrives as a separate "(by hand)" alert. Make it on Yahoo and tap Done; the lineup alert
       still runs on Approve.
     - Set them back to `recommend` and re-seed once the captures pass.
   - Until the captures exist, the add/drop parsers have only been run on synthetic pages. The executor never acts on a
     page it cannot read.

**Before the first save: ATMFL goes read-only** (Kyle, Oct 16). ATMFL's scheduled scans on this PC (the daily scan,
`yahoo-ff-gameday-check` and the other game-day checks) still set the HypeSeason lineup on Yahoo. Two systems writing the
same lineup can undo each other's moves. For a one-week side-by-side comparison, keep ATMFL's scans and War Room
running, but turn off their Yahoo writes: in each scheduled task's prompt, change "set the lineup" / "execute" to
"report only". After Week 7, decide whether to retire them.

## Friday / Saturday — nothing to do
No run is booked on Friday or Saturday. The daily planner books only:
- late-scratch checks 90 minutes before kickoffs in the next 24 hours;
- the Sunday 8:30 plan;
- the waiver run.

So no alert arrives. The watched first save moves to Sunday morning (Kyle, Oct 16).

## Sunday Oct 18 — game day and the watched first save
6. **About 7:30 AM PT:** run `pnpm --filter @fa/pc-executor start read --week 6`. The loop does not re-import before a
   plan exists, so without this Sunday's plans would start from Thursday's import.
7. **8:30 AM PT:** the Sunday plan and the late-scratch check for the 10:00 games fire together. The same Week 6 moves
   can arrive in one alert or two; approve once.
8. **Then run once, with the browser window visible:** `pnpm --filter @fa/pc-executor start run`.
   - This is the watched first save, before the 10:00 AM kickoffs.
   - The row must read `confirmed` on the site's Activity page (re-read from Yahoo).
   - After a confirmed move, the executor re-reads all 12 rosters (added Oct 16). The later checks then plan from the
     saved lineup, not the 7:30 import.
   - If it reads `failed` or an exception is open, stop and bring the Activity page to a Claude session.
9. **Leave the loop running:** `pnpm --filter @fa/pc-executor start run --loop 300 --reimport-hours 6` in a terminal
   left open (or Task Scheduler).
   - It runs approved moves every 5 minutes and re-imports the plan's week every 6 hours.
   - It stops touching Yahoo as soon as an exception is open or the league is paused.
   - Only one executor command can open the browser profile. Stop the loop with Ctrl+C before running `read`, `run`,
     `login` or `export-session`, then start it again. A command started while the loop runs stops before any move and
     leaves your approvals as they are.
   - A move whose page Yahoo would not show (an error, block or rate-limit page) prints `held`: nothing was saved, it
     stays approved, and it is tried again 10 minutes later at the earliest (the site's Activity page shows the
     `held:` note). Held three times over an hour, it fails (Activity: "held for over an hour"); make it by
     hand if you still want it.
   - A pass that fails outright (Wi-Fi or the database gone for a moment) is logged and tried again 5 minutes later;
     the loop keeps running. Only a setup problem (a migration not run, `DATABASE_URL` missing) stops it, with what to do.
   - The later late-scratch checks (90 minutes before each kickoff with your players) arrive as ntfy alerts with
     Approve / Reject.

## Monday Oct 19 — still Week 6
10. There is a late-scratch check at 3:45 PM PT for WAS@SF (Mike Evans). Don't approve Week 6 moves after that game
    ends. Until Tuesday 6:00 AM a late-approved Week 6 move still runs. By then every played player is locked, so only
    a pure add, or a drop of an unlocked or bye-week player, would go through.

## Tuesday Oct 20 — the first Week 7 run
11. **6:00 AM PT:** the `grade-week` job posts the Week 6 scorecard and the trade-ideas snapshot. Nothing to do.
12. **6:00 PM PT: "Waiver claims tonight: N pickups"**, with your waiver priority. This is the first Week 7 plan.
    Tap Approve. The loop switches to Week 7 on its next pass, re-reads the Week 7 pages and runs the pickups:
    - a free agent is added at once;
    - a player on waivers is filed as a waiver claim (fixed Oct 16: before, it was refused) and confirmed from Yahoo's
      pending-claims list. The claim itself resolves when Yahoo runs waivers, and the next roster import shows the
      result. The Scorecard counts it as won, lost or pending from the imports. A claim already pending for the player
      is never filed twice, and the system won't drop a player a pending claim is waiting to drop;
    - a this-week K/DEF swap whose player is on waivers is refused without posting (Activity: failed, "not filed as a
      claim"). Make it by hand if you still want it;
    - a suggested player another team already took is refused ("owned by …");
    - a claim that would drop Caleb Williams is refused whatever the alert says;
    - a claim Yahoo took but the re-read could not confirm reads `failed` with an `unverified-write` exception, and the
      claims after it wait (that exception stops every move). Check Yahoo's pending claims and resolve the exception on
      the site before Yahoo runs waivers overnight; the loop then files the rest.
13. The waiver run records the Week 7 lineup without alerting it. Thursday Oct 22's late-scratch check (NE@CHI, Caleb
    Williams) alerts only if it finds a new move. Check Thursday's lineup on Yahoo yourself before 5:15 PM PT that day.

## How an alert reads
- **Approve / Reject**: a move the ladder lets the executor run (lineups and pickups at `recommend`). Approve puts it in
  the executor's queue; it runs on the next `run` and is confirmed from a re-read. An approved move is expired, never
  run, once its week is graded (Tuesday 6:00 AM PT) or once the next week's plan exists (Tuesday 6:00 PM PT).
- **Open Yahoo / Done / Skip**: a move the ladder does not allow the executor to make (a trade response, or anything
  while a type is still at `observe`). You make it by hand and tap Done; the next import confirms it from the page.
- A plan with both kinds sends two alerts, labelled "(approve to run)" and "(by hand)".

## What to watch the first week
- **Exceptions** on the site (`login-challenge`, `unverified-write`, `ladder`, `protected-player`, parse errors): any
  open exception stops every move and the plan alerts until it is resolved (a guardrail raised for one move only skips
  that move in the pass that raised it). Resolve them promptly from the site, or bring them to a session. After a
  sign-in prompt: Ctrl+C the loop, run `login` and sign in (it clears the `login-challenge` itself), then start the loop
  again.
- **Approval links** expire 6 hours after the alert. An expired tap does nothing, and the move stays
  `awaiting_approval` (`alerted` for a by-hand move). The Sunday 8:30 plan re-alerts it if it is still wanted. A
  late-scratch check re-alerts only when it finds a new move.
- **Never two submissions**: the ledger's idempotency key refuses a duplicate; if Yahoo shows a move the ledger does
  not, the next import marks the roster difference as a manual override, not a failure.

## Three things to read on Yahoo's league settings page (5 minutes, any day this week)
Each is an assumption in the code today, not a sourced rule. Read them off
`https://football.fantasysports.yahoo.com/f1/751011/settings` and tell any session. An answer that matches the
assumption is recorded with its source (item 1 in `leagues/leagues.json`, items 2-3 as ruleset provisions). An answer
that differs is a config change for item 1 if the alert stays on Tuesday or later, and a code change for items 2-3: a
ruleset field, the code that reads it, a test, and a dry run. The ATMFL repo has none of the three settings (checked Oct 15). `atmfl/model.py`
makes the same points-for guess and a fixed bracket. Its move log in `data/yahoo/league.json` has two waiver
observations, under item 1.
1. **Waiver processing time.** `leagues/leagues.json` → `waivers.alert` sends "Waiver claims tonight" on **Tue 18:00**,
   assuming claims process overnight Tuesday. ATMFL's move log suggests otherwise: a claim filed Mon Sep 28 "processes
   2026-09-30", and a claim was "processed 2:01am" on Tue Oct 6. That looks like a nightly run about 2 am, as each
   player's two days end. If so, players dropped on Sunday clear early Tuesday, before a Tuesday-evening alert, and the
   alert should move to Monday evening. The settings page decides. Moving the alert to Monday also needs a code change
   first. The Monday 4 AM run still computes Week 6, so a Monday waiver run would plan Week 6, and any unfiled claims
   would expire at Tuesday's grading. The waiver booking has to use the coming week.
2. **Playoff tiebreaker.** The playoff odds seed by wins, then points for (`packages/planner/src/playoffs.ts`).
3. **Playoff reseeding.** The two models disagree here. Our playoff odds reseed after week 15 (the 1 seed plays the
   lowest seed left). ATMFL's model uses a fixed bracket (1 plays the 4/5 winner, 2 plays the 3/6 winner). Week 15 and
   16 odds come out the same either way; week 17 and the title odds differ.

Settled without the settings page (Oct 17): **lineup lock.** Each player locks at his own game's kickoff, as the
planner assumes. Your saved Week 5 page (Saturday Oct 10) shows it: only Egbuka, whose Thursday game was final, had
lost his slot control; every Sunday and Monday player still had one. A league that locks at the week's first game would
have locked every row. The ruleset now cites that page (`yahoo-team-page-w05`), and the T-90 late-scratch swaps stand.

## Decided, or decided later
- Approval level: stays at `recommend` (a tap on every move) through NFL Week 7 (Monday Oct 26), and there is no auto
  level for waiver claims yet (Kyle, Oct 15). After Week 7's results, a session asks as a multiple-choice question
  whether any type moves to `auto`: lineups, the pickup types, waiver claims.
- The later-week rank (Kyle, Oct 16): switch on after **NFL Week 7** is graded on Tuesday Oct 27. Week 7 runs entirely on
  the current rule, and the first run on the new rank uses the Friday Oct 30 page. Say "switch on the later-week rank"
  in a session: it dry-runs on that Friday's page, shows what changes, and opens a one-line PR for you to merge.
- The depth study's level clause: settled Oct 14, when decision layer v1.4 shipped.
- **Decided Tue Oct 27, after Week 7 was graded (Kyle, multiple choice, the recommended option each time):**
  - Later-week rank: **switch on.** Dry run on the Friday Oct 30 page, shown to Kyle, then the one-line PR
    (`"laterRank": { "rule": "ros-order" }` in `fixtures/models/nfl-v1.json`) for him to merge; first live use: the
    Week 8 weekend runs.
  - NFL automation: **lineups to `auto` after the first confirmed Yahoo save.** Until a `set_lineup` reads `confirmed`
    on Yahoo, lineups stay on Approve; from then on they save themselves like the Hawks'. Pickups (add, drop, add_drop)
    and waiver claims go behind Approve (`recommend`, never `auto`) at the same moment (Kyle's Oct 24 choice). **Built
    Oct 27:** `automationAfterFirstSave` in `leagues/leagues.json`, applied from the ledger (`settingsInForce`), the NFL
    auto path in `plan-and-alert` (`submitAutoMoves`, an information push), the executor closing an older approved
    lineup unsent once a newer one of the week was submitted automatically. Live after the PR is merged, Set up database and Deploy jobs.
  - ATMFL's report-only scans: **retire them** (one system visiting Yahoo, the account being Kyle's main email). Done
    on his PC, so it needs a chat with his computer attached.
