# Fantasy Autopilot: full audit of Dec 22, 2026

Read-only audit of `to64time/fantasy-autopilot` at `main` **`16d0e2d`** ("Merge pull request #290"), run Tue Dec 22, 2026, about 5:15-6:30 PM PST. Nothing in the repo was changed except this file. Nothing was run against Yahoo, Fantrax, FODS or Slack; no job, executor or alert was started; the production database was only read.

This file replaces the Dec 17, 2026 audit that had this name (175 findings, nearly all fixed). That report is in git history (`git show 16d0e2d:AUDIT.md`) and in the project files (`audit/AUDIT-2026-12-17.md`). Its findings are not repeated here. **The IDs below are a new series**: where an old finding is meant it is written "Dec 17 B-01". Line numbers are for `16d0e2d`: re-open a file before editing it.

How it was made: 12 reviewers each read one area and wrote 120 raw findings. Six separate verifiers, none of whom wrote the findings they checked, then tried to disprove each one: they re-read the code and its callers, looked for a guard elsewhere and for a recorded decision of Kyle's, and re-ran the reviewers' scratch scripts (pure functions on made-up data, an in-memory database). None was disproved outright; 2 were merged as duplicates, 20 had their severity changed (19 lowered, 1 raised) and about 25 had facts corrected. I then merged 4 more duplicates across areas, which leaves 114. Scratch scripts lived in `/tmp/audit/scratch/` in the audit session and are gone; each finding says what they showed, so a fix session writes its own test.

On severity: your rule was "anything that could cause a wrong or missed move on a live league is at least high". The verifiers held to that where the scenario is realistic today. Where a wrong move needs an outside site to change first, sits behind your Approve with the move spelled out, or is in code that does not run yet, they rated it lower and said why in the finding. If you would rather have all of those at high, the "Affects" and "In practice" lines show which they are.

## Fix status

Stage 2 began Dec 22, 2026 on your "yes lets fix it all". One commit per finding, each with its ID, on branch `claude/project-thread-85s77t`; nothing was run against Yahoo, Fantrax, FODS or Slack to test a fix (unit tests and pure functions only). A finding's own block below carries a line on what changed. Every batch is merged (the combined code passed `pnpm check`: 3,666 tests). All of it is live: batches 1 and 4 since Dec 22, 8:41 PM PST, the rest since your deploy of Dec 23, 11:28 AM PST (main `3fba538`), with the HypeSeason loop on the same code.

| Batch | Findings | State |
|---|---|---|
| 1. HypeSeason playoffs | X-01, R-06, R-07, X-02, D-01, O-01, D-06, D-07, X-06, R-20, R-13 | Fixed Dec 22 (D-01, X-02, D-06 partly: see each); PR 291, merged Dec 22 on your "yes merge and deploy" |
| 2. Knowing when something is dead | R-03, R-04, R-01, R-05, R-11, R-18, R-19, R-10, R-21 | Fixed Dec 22 (R-05, R-21 partly: see each); PR 296, merged Dec 23 on your "yes merge" |
| 3. Hawks lineup | B-02, D-13, D-02, D-10, H-01, B-03, R-08, O-03, D-12, R-14, X-07, U-05, B-04 (D-11 closed Dec 24 on your answer: nothing to build) | Fixed Dec 22 by its thread: PR 293, merged Dec 23 on your "yes merge" |
| 4. G League and pickups, plus X-08 | D-03, D-04, X-15, B-01, H-07, X-03, D-25, H-09, X-10, R-09, U-06, D-14, D-24, X-08 | Fixed Dec 22 by its thread: PR 292, merged Dec 22 on your "yes merge and deploy" (291 and 292 checked together first: 3,443 tests pass) |
| 5. Gwinnett bids | D-05, R-02, X-09, D-15, X-16, R-16, U-07, B-05, S-01, B-07 | Fixed Dec 22 by its thread: PR 294, merged Dec 23 on your "yes merge"; the rest of U-07 is in PR 305, merged and live Dec 24 |
| 6. Security | S-02, S-03, S-07, S-06, S-08, S-05, B-06, H-03, H-04, H-06, S-04 | Fixed Dec 22 by its thread: PR 297 (with batch 7), merged Dec 23 on your "yes merge"; it adds migrations 0022 and 0023 |
| 7. Messages and Approve screens | U-01, U-02, X-11, X-12, D-16, D-17, D-26, X-17, R-22, H-05, U-08 | Fixed Dec 22 by its thread: PR 297, merged Dec 23 on your "yes merge"; U-09 built on your answer in PR 306, merged and live Dec 24 |
| 8. Before the baseball season | X-04, D-18, D-19, R-12, D-20, D-21, X-13, H-16, H-17, R-23, H-10, D-28 | Fixed Dec 22 by its thread (H-17 partly): PR 295, merged Dec 23 on your "yes merge" |
| 9. Cleanup | Done: D-22, R-17, H-02, H-12, D-23, H-11, O-04; partly: D-08, X-14, H-13, H-15; R-15 covered by R-01; not built: D-09, D-27, X-05, P-01, U-03, O-02, U-04, H-08, H-14 (see each; the HypeSeason ones dropped on your Dec 23 word, "dont worry about hype season") | Fixed Dec 22 (O-04 Dec 23); in PR 296, merged Dec 23 on your "yes merge" |

Left open in batch 1, on purpose:
- **D-01:** still no source of game-day inactives of its own; the second read relies on Yahoo's page showing an inactive player as Out (the open question in section 5), and it is booked only when the cloud browser may read Yahoo.
- **X-02:** a lineup with one locked change is still refused whole. Saving only the unlocked part changes what an Approve means, so it waits for your word.
- **D-06:** an unranked player's value is unchanged (a model change needs a backtest first); the plan now names him.
- **R-20:** an elimination before the last playoff week is not detected.

Left open in batch 2, on purpose:
- **R-03:** the site's push needs one setting from you, `CRON_SECRET` on Vercel (SETUP §18). It rings the app's phones only; the site holds no Slack key.
- **R-05:** past 90% nothing is switched off by itself. Which reads to drop first is your choice. The meter is the jobs' own count from the deploy on; Browserless's dashboard is the exact figure.
- **R-21:** the Hawks' pre-tip run keeps no expiry.
- **R-04, R-21:** starting the planner from the dispatcher and the run expiry were read from Trigger.dev's SDK and docs, never run against Trigger.dev (no cloud job was triggered for a test).

Found while fixing, not fixed (outside the approved findings):
- **Batch 4 thread:** the money counted as won since a read is taken from a G-League page budget that may be read later than My Team.
- **Batch 5 thread:** `baseballDeskFailed` skips `noteFodsSignIn`, so a refused FODS login during the desk read does not open the sign-in hold.

## 1. Summary

**Overall health.** The spine is sound. The type check and linter are clean and all 3,382 tests pass (3 skipped: the Yahoo trade pages never captured). No path was found that executes an Approve-tier move without your tap, sends a Slack message twice or with other words than you approved, reaches a commissioner control, or sends a request straight from the cloud to a league site. The FODS write gate refused 31 hostile addresses and 6 hostile field sets. The lease keeps the PC loop and the cloud backup apart, and overlapping runs cannot record the same move twice. Scoring for the Hawks matches Fantrax's rules page exactly. Tanking does not touch the lineup. Daylight-saving and Pacific-day math held for Mar 14 and Nov 7, 2027. No secret was found in the tracked files or the visible history.

The weak points are at the edges: what the system does when an input is missing or stale, what happens after a write that could not be confirmed, and whether you hear about it when something stops. The most urgent one is not in the code at all: **your PC, which makes nearly all of HypeSeason's Yahoo moves, is running code from Dec 6**, on a session branch, and its restart script cannot update it.

**Counts** (114 findings)

| Category | Critical | High | Medium | Low | Total |
|---|---|---|---|---|---|
| D: Decision correctness | 0 | 5 | 16 | 7 | 28 |
| X: Execution safety | 0 | 4 | 9 | 4 | 17 |
| R: Scheduling and reliability | 0 | 5 | 7 | 11 | 23 |
| B: Bugs | 0 | 0 | 1 | 6 | 7 |
| S: Security | 0 | 0 | 3 | 5 | 8 |
| P: Performance problems | 0 | 0 | 0 | 1 | 1 |
| O: Performance and other improvements | 0 | 0 | 1 | 3 | 4 |
| H: Code health | 0 | 0 | 0 | 17 | 17 |
| U: UX | 0 | 0 | 2 | 7 | 9 |
| **All** | 0 | 14 | 39 | 61 | 114 |

Performance is short because the Dec 17 audit's 21 performance items were fixed and held; this pass found little new that is slow.

**The five things to fix first**

1. **X-01 (high): the PC loop runs Dec 6 code, in the playoffs.** The checkout at `C:\Users\Stack\fantasy-autopilot` is on branch `claude/project-thread-a5wow7` at `29e4c207`, not main. The loop was alive at 5:27 PM PST today. None of the Dec 17 audit's Yahoo fixes are in the code that saves your lineups, and `restart-loop.cmd` cannot pull main from that branch (R-06). The fix is one step on your PC; nothing needs to be written.
2. **D-01 (high): the last check before kickoff cannot see game-day inactives.** Its newest status is the Yahoo read 105 minutes before lock plus a once-a-day file. A Questionable starter who is ruled out 90 minutes before the game is never flagged, and the lock check only asks whether a lineup is saved.
3. **X-02 (high): a late Approve can miss the lock when the PC is off.** The cloud backup looks every 10 minutes, the last lock check pushes 10 minutes before lock, and one locked player refuses the whole save. Production shows 4 of your last 9 HypeSeason lineup asks expired unapproved, so late taps are real. O-01 is the other half: on Thursday, Friday and Saturday game days (Christmas Day is one) the first ask comes only 90 minutes before kickoff.
4. **R-03 and R-04 (high): if Trigger.dev stops, or the 4 AM planner fails, nothing outside it tells you.** The watchdog runs on the platform it watches. A failed planner books no lineup runs, lock checks or waiver run for the day and waits for you to restart it by hand. R-05 belongs with these: nothing counts Browserless units, and the repo's own tally is 775-945 of 1,000 a month before the uses it leaves out.
5. **D-03 (high): after a failed G-League auto-drop, the next hourly run drops the second-weakest player by itself.** This is the one place found where a move you did not approve and did not intend can go out. With it: D-04 (one failed raise turns auto-raise off for 3 days, longer than a 24-hour auction, and the push says a bid waits for you when none does) and X-10 (an auto raise or drop decided while Stop is on goes out after Resume).

Next after those: D-02 (a Hawks player ESPN's files cannot place is benched at 0 with no alert, in a lineup that saves itself) and R-01 (a Browserless outage is told once, then every skipped lineup run is silent).

## 2. Brief and invariants (as confirmed Dec 22, 2026)

You chose "Everything that is live" (dormant parts get a lighter pass), said HypeSeason is in the playoffs, and said yes to reading the PC's restart script, replacing this file, and read-only lookups on the database. You sent no corrections to the brief.

**What it is.** A personal system that runs three teams inside each league's rules: HypeSeason (Yahoo NFL redraft, playoffs now), the Atlanta Hawks (NBA dynasty: lineups on Fantrax; salaries, G League and free-agent offers on FODS) and the Gwinnett Stripers (MLB dynasty, FODS only). The repo has grown past "Yahoo, Fantrax, FODS kept ready": FODS is live for the Hawks' money moves and all of Gwinnett, and the system sends Slack DMs as you on your Approve.

**How a decision flows.**
- *HypeSeason:* the PC loop imports rosters from Yahoo; the 4 AM planner books the week's runs; the NFL forecast (v1.2) and the optimizer build the lineup under the ATMFL ruleset; a push asks for Approve; the PC loop, or the cloud browser as backup, saves on Yahoo, re-reads, and marks it confirmed only if the re-read matches. Pickups come as by-hand alerts or behind Approve; trades are refused in code.
- *Hawks on Fantrax:* at 9 AM, 3 PM and 30 minutes before first tip a cloud browser reads the roster, ESPN injuries and the schedule; the NBA projection (v1.5) picks 2 G, 2 F, C, FLEX; it saves by itself, re-reads, and pushes what changed.
- *Hawks and Gwinnett on FODS:* nightly and morning reads feed bids, offers, drops and restructures; each waits for Approve (two G-League steps may go by themselves: a raise after an outbid, and a drop after a win fills the unit), goes through FODS's own form behind a write gate, and is confirmed from a re-read.
- Every move is a ledger row with a unique key and a status that only moves forward.

**What runs where.** Trigger.dev: 8 schedules in Pacific time; timed work is booked as delayed runs by the 4 AM planner. Your PC: the Windows task "Fantasy Autopilot - Yahoo executor loop", every 5 minutes with a 15-second wake after an Approve. PC against cloud: one 15-minute lease per league on the database's clock. Also the site on Vercel, Supabase, Browserless, pushes by Slack DM and the phone app (one phone is signed up), and a daily GM session at about 9:15 AM.

**What must always be true.**
1. A lineup is always set before lock, and never left with an empty slot, a player on bye, or a player ruled out when a healthy option exists.
2. A move is never made twice, and the PC loop and cloud backup never both act on the same thing.
3. Nothing is dropped or added that breaks league rules or your roster limits.
4. Moves that need your approval never execute without it, and an Approve covers only the exact move or message shown.
5. The system never uses commissioner-only controls on any site.
6. If anything fails, you find out; it never fails silently.
7. The whole thing stays on free tiers.
8. Nothing is marked confirmed without a re-read of the site.
9. Nothing is posted as you except the approved kinds, one send per tap.
10. A sign-in prompt, CAPTCHA or 2-step code stops the run and alerts you; no password is stored except the FODS login.
11. No cloud request goes straight to Yahoo, Fantrax or FODS.
12. Spending limits hold (G League $15k a player and $100k a season, baseball $274M, NBA apron 1) and protected players (Peterson, rookies, Caleb Williams, DL Hall) are never dropped or offered.
13. Stop halts every automatic write.
14. Only you can reach the site.
15. No tank-hurting move goes through without Approve.

How they held: 2, 5, 8, 9, 11 and 14 held everywhere checked. 1 and 6 are where most findings are. 4 holds for every Approve tier; the exceptions are the two automatic G-League steps (D-03, X-10). 12 has one soft spot (X-03). 13 has one (X-10). 7 is unmeasured (R-05).

**Live, off, unfinished.** *Live:* Hawks auto lineups; FODS reads; G League bids and drops; free-agent offers; hourly Slack reads and the approved sends; HypeSeason lineups on Approve; Gwinnett's desk, offseason bids, bid watch, rivals, money, news, report and trade agent. *Built but off:* Gwinnett's in-season lineups, pickups, call-ups and pitching plan (from Mar 24, 2027); the draft room's live reads; the Hawks' FODS lineup writer; Yahoo trades; two-way switches; ntfy. *Unfinished:* Yahoo trade and waiver pages never checked against real pages; the market trade values study; open questions with Justin and Memphis.

**Production facts read during the audit (Dec 22, 5:35 PM PST).** The stored ladder agrees with `leagues/leagues.json` type by type. No open exception, Stop is off, no row is stuck in `submitted`. The PC loop held the HypeSeason lease last at 5:27 PM PST. In 30 days: Hawks lineups 21 confirmed; HypeSeason lineups 5 confirmed, 4 expired; Gwinnett has no bid yet. Database 73 MB of 500 (snapshots 59 MB).

## 3. Findings by category

Most severe first inside each category. "Dormant" means the code is built but does not run today.

### D: Decision correctness

#### D-01: The T-90 "late-scratch check" cannot see game-day inactives, and a Questionable starter is never flagged
- **Partly fixed (Dec 22, commit c66f9b4):** the T-90 now pushes each Questionable starter of its kickoff with the bench player who would replace him, and, when the cloud browser may read Yahoo (`YAHOO_CLOUD` read or run), books one more Yahoo read and plan run 50 minutes before kickoff that alerts only on a new swap. Without the cloud read no second run is booked and the push says to check by hand. Still open: whether Yahoo's team page shows an inactive player as Out at that point (the question below); there is still no inactives source of its own. Tests in `apps/worker/test/inactives.test.ts`.
- **Severity:** high
- **Confidence:** Verified in code; one site fact open — read bookings.ts (T-90, Yahoo read 15 minutes before it), sources.ts (injury file daily, 48 h allowed), the planner's status and scratch code, `shouldAlertRun`; re-ran `b.mts`: a Questionable starter gives `scratches []`. No inactives source exists in the worker, ingest or the Yahoo connector (grep).
- **Affects:** HypeSeason; cloud plan runs and lock checks; live
- **Where:** apps/worker/src/lib/bookings.ts:31, :158-173; packages/ingest/src/sources.ts:55-60; packages/planner/src/index.ts:379, :683; apps/worker/src/trigger/plan-and-alert.ts:203-206; apps/worker/src/lib/lock-check.ts
- **What's wrong:** NFL teams name inactives about 90 minutes before kickoff. The system's last look at any player's status is the Yahoo read 105 minutes before kickoff plus an injury file uploaded once a day. A Questionable starter keeps 80% (50% in the deep tier) and stays in. Nothing re-reads him after that, and no push says "these starters are Questionable, here is the swap". docs/PLAN-SUMMARY.md:17 and :53 promised both ("availability ... set at inactives"; late scratches alerted "with the exact swap").
- **In practice:** a game-time-decision starter is made inactive at 11:30 AM for a 1:00 PM semifinal game. The lineup was approved at 8:30, the T-90 found nothing new, the lock checks are quiet because the lineup is saved. He scores 0 with a playable bench player sitting.
- **Suggested fix:** for a kickoff slot where a starter is Questionable, book one more read and plan 45-60 minutes before kickoff, and have the T-90 push name each Questionable starter with the bench player who would replace him.
- **Effort:** medium
- **Fix risk:** about one more Browserless unit per affected slot and a second alert close to lock.
- **Needs my confirmation:** on a game day, does Yahoo's team page change a player's tag to O (or anything) once he is declared inactive? One saved page from a Sunday morning answers it.

#### D-02: A player the ESPN files cannot place is worth 0 and benched, even when Fantrax shows his game, with no alert
- **Fixed (Dec 22, PR 293, merged Dec 23 in PR 296; reported by the batch 3 thread):** a player's game comes from his Fantrax team (ESPN's only when Fantrax has none); a rostered player no ESPN name matches is pushed once.
- **Severity:** high
- **Confidence:** Verified — read `planHawksDay` and `resolveNbaIds`; `leagues/hawks/espn-ids.json` holds 12 ids, so the rest of the roster is matched by name every run; grep of the worker found no push or exception for an unmatched player (the only traces are a line in the plan text and a note on the site's lineup page, `apps/web/app/l/[league]/lineup/page.tsx:268`).
- **Affects:** Hawks; Fantrax; cloud; live
- **Where:** `apps/worker/src/lib/hawks.ts:715-719,734-735,781`; `packages/planner/src/nba/ids.ts:42-57`; `packages/planner/src/nba/expected.ts:137`
- **What's wrong:** Whether a player has a game today comes only from ESPN's side. Fantrax's own game cell is used in one direction (Fantrax blank overrules ESPN), never the other. When ESPN's side says nothing (the name does not match uniquely, or ESPN's roster file still has him on his old NBA team after a real trade), he is "no game today", expected 0, whatever Fantrax shows. Nothing pushes.
- **In practice:** Kyle trades for a player before Jan 15 whose Fantrax name differs from ESPN's. The system never starts him, silently, for as long as the name is unmatched. Around the real NBA deadline a traded player's new team's games are missed until the roster file catches up.
- **Suggested fix:** When Fantrax's row shows a game and ESPN has no tip-off for him, count him as playing (the Fantrax row lock decides the lock) and say so in the plan. Push once for any main-roster player left unmatched, naming the alias file to fix.
- **Effort:** small
- **Fix risk:** A Fantrax cell that is non-empty for a postponed game would count as a game; keep ESPN's postponed status as a veto.

#### D-03: After the weakest signing's drop fails, the next hourly plan drops the second weakest by itself
- **Fixed (Dec 22, PR 292, merged Dec 22; reported by the batch 4 thread):** after a failed G-League drop, that player stays the one to drop and nobody else goes until My Team is read again.
- **Severity:** high
- **Confidence:** Verified — re-ran `swap.ts` (unit 11 of 10: nothing pending → drops `A Weak`; A's name in the pending set → drops `B Second`). Read `pendingPlayers` (a failed G-League row of any type keeps its player out for 3 days), `dropsInFlight` (a failed row is not counted), and the executor's drop branch.
- **Affects:** Hawks; FODS; cloud; live (`gLeague.autoSwap` is true in `front-office.json`); the one drop that goes without Approve
- **Where:** `packages/planner/src/nba/gleague.ts:587-590,688-693`, `apps/worker/src/lib/hawks-gleague.ts:72,205-211,240-268,583-616`
- **What's wrong:** A player whose drop just failed is taken out of the list of players the plan may drop, but the unit still counts as one over. So an hour later "the weakest bid signing" is the next one up, and his drop is recorded and sent with no Approve, with a reason that still calls him the weakest. One guard exists and it is partial: when a waive was sent but could not be confirmed, a blocking exception holds the executor, but the second drop row is still recorded and goes as soon as Kyle clears the exception (it is good for 24 hours).
- **In practice:** A win makes it 11 of 10. The drop of A fails with nothing posted (the waive page names him differently, shows no form, or My Team is over two days old). At the next hourly plan B is waived by itself. If the cause is general (My Team too old), each hour fails one more player's drop and sends one more "not made" push. If A's waive did go through unconfirmed and Kyle clears the exception the same day, B goes too: two players gone for one win.
- **Suggested fix:** Keep a player with a failed or unconfirmed drop in the list, and plan no automatic drop at all until My Team has been read again after that failure; tell Kyle once to name one.
- **Effort:** small
- **Fix risk:** The unit can sit at 11 until Kyle acts or My Team is re-read; new bids already stop in that state.

#### D-04: One failed raise turns the auto-raise off for that player for 3 days, longer than any auction
- **Fixed (Dec 22, PR 292, merged Dec 22; reported by the batch 4 thread):** a raise refused because the price moved is answered on the next hourly run.
- **Severity:** high
- **Confidence:** Verified — re-ran `swap.ts` (Hawks $2,000, Celtics $5,000: raise $7,000; with the player in the pending set: no bid, note "let go: a bid on him already waits for Kyle"). Read `pendingPlayers` (`FAILED_QUIET_MS` 3 days; an auction window is 24 hours) and `placeGleagueBid`'s "the minimum is ... over the approved" refusal.
- **Affects:** Hawks; FODS; cloud; live (`autoRaise` true). Stakes: one G-League player per case, inside the $15,000 cap.
- **Where:** `packages/planner/src/nba/gleague.ts:617`, `apps/worker/src/lib/hawks-gleague.ts:72,240-268,578-580,467`; the file header at `:16-17` says "the next plan proposes afresh", which is not what happens
- **What's wrong:** The raise amount comes from the Slack feed's high bid, read hourly. If another team bids again before the executor opens the page, the executor rightly refuses ("the minimum is $X, over the approved $Y", nothing posted). That failed row then keeps the player out of every plan for 3 days, so no further raise is tried although the cap is far off. The push that follows says a bid "already waits for Kyle", which is not true.
- **In practice:** Hawks lead at $2,000; Boston bids $5,000, then $7,000 inside the hour. The plan raises to $7,000 from the stale feed, the executor refuses, Kyle gets "bid not made" and then "Outbid ...; let go: a bid on him already waits for Kyle". Nothing waits and nothing more is tried; the player goes to Boston with $8,000 of his cap unused.
- **Suggested fix:** Do not apply the 3-day quiet to a raise that failed because the price moved while the auction is still open; plan the next step from the high bid the executor saw. Give the refusal its own true wording.
- **Effort:** small
- **Fix risk:** A raise can follow a failed raise each hour up to the cap, which is Kyle's stated rule; keep the quiet for "already been won" and for his Reject.

#### D-05: A target that has left the free-agent pool keeps holding its plan price for ever, and backups never open
- **Fixed (Dec 22, PR 294, merged Dec 23 in PR 296; reported by the batch 5 thread):** a target off the free-agent list is read from his player page: signed with Gwinnett holds nothing, signed elsewhere is lost, a mismatch is a read error.
- **Severity:** high
- **Confidence:** Likely — re-ran `a.ts` on the live plan file (Sale won and on the roster, Bohm gone): `wait Chris Sale | not a free agent in AAA on FODS yet | holds 14.74`, the same for Bohm at 9.64, then Bednar, King and Stowers "over the $274.00M ceiling", and the three backups still waiting. Read `readOffseasonMarket` (no match in the pool or the pending bids → `found: false`; his page is not opened although his id is in the plan), `findLeagueFreeAgent`, and the planner (`!m?.found` holds a primary's price; "lost" needs `fantasyTeam`, which only an opened player page sets). Not confirmed: that a signed player leaves FODS's free-agent search; the connector's own comment assumes it. No bid has been made yet (the lead's database read shows no Gwinnett bid rows), so this is ahead, not behind.
- **Affects:** Gwinnett; FODS; cloud (`baseball-moves` morning run and the watch's passes); live
- **Where:** `apps/worker/src/lib/baseball-moves.ts:217-221`, `packages/connectors/fods/src/baseball-moves.ts:449-459`, `packages/planner/src/mlb/offseason-moves.ts:361-365,371,380-388,389-396,410-413`
- **What's wrong:** Once an auction is over the player is on a roster, so the search and the pending list no longer return him. The plan reads that as "not a free agent yet" and keeps his plan price reserved. A player Gwinnett won is then counted twice (his contract is on FODS's payroll, and his price is held on top). A player a rival signed is never counted as lost, so no backup is ever asked. The plan's own line "the morning's read of his page confirms who signed him" never comes true, because the morning read does not open his page.
- **In practice:** Kyle wins Sale and loses Bohm. From then on Bednar, King and Stowers wait as "over the $274M ceiling" although about $24M is really free, and Luzardo is never bid on. The site says "not a free agent in AAA on FODS yet" for two players whose auctions are over. No push says anything is wrong.
- **Suggested fix:** When a target is not in the pool or the pending list and the plan has his id, open his player page anyway and use the team it shows. Treat a target with a 2027 salary on Gwinnett's roster page as signed (holds nothing). Add planner tests for "won" and "lost after the auction closed".
- **Effort:** small to medium
- **Fix risk:** One more page per closed target each morning; a wrong "lost" would open a backup early, so key it on the player page's team only.

#### D-06: A rostered player with no row on this week's rank page is valued as a deep scrub and benched, and no note names him
- **Partly fixed (Dec 22, commit 209d0d0):** the plan (and so the alert) now names a current starter, or a player an earlier page ranked, who has a game and no row on this week's rank page, with where he is and his last rank. His value is not changed: using his earlier rank this week is a model change that needs a backtest first (the repo's rule), so that half is left for a study. Tests in `packages/planner/test/unranked-note.test.ts`.
- **Severity:** medium
- **Confidence:** Verified — read `forecastFor` and `playProbability`; re-ran `a.mts` V1: Gibbs with his row removed reads `rank undefined pPlay 0.638 ifPlays 3.77 exp 2.41 slot BN`, the intent is "Set lineup: Jahmyr Gibbs RB→BN, ...", and the only note is about two other players' later weeks.
- **Affects:** HypeSeason; Yahoo lineups (cloud plan runs, on Approve); live
- **Where:** packages/planner/src/index.ts:367-370, :386-387, :423-426, :581-587; packages/models/src/availability.ts:46-48; packages/planner/src/index.ts:1097-1110 (`mapEcr`)
- **What's wrong:** this week's value takes the rank from this week's FantasyPros page only. A player with no row gets no rank, a capped usage-only number and the deep tier's 64% chance of playing. "The experts left him off" and "we failed to match his row" are treated the same, and the plan says nothing about it. Valuing an unranked player below the page is a deliberate model rule (docs/MODEL.md:560); the missing warning is the defect.
- **In practice:** a star just back from IR, or a week when the page is last week's (finding 2), shows up in the alert as "Set lineup: <star> RB→BN" with no reason. Kyle has to notice it himself before tapping Approve.
- **Suggested fix:** when a rostered player has a game this week and no row on this week's page, value him from his most recent earlier rank (already loaded) and add a note naming him. Keep Out and reserve tags ahead of that fallback.
- **Effort:** small
- **Fix risk:** a player dropped from the page because he will not play, but with no tag yet, would be valued from an old rank.
- Why lower: the row matching has three fallbacks (FantasyPros id, roster name, exact name), so a miss on a starter is rare, and every HypeSeason lineup waits for Approve with the bench move spelled out.

#### D-07: Nothing checks which NFL week the weekly rank page is for; a Monday scrape passes the freshness gate through Thursday afternoon
- **Fixed (Dec 22, commit 62e1ff4):** the parser keeps each row's kickoff time, and a lineup run holds with the stale-data push when fewer than half of the page's timed rows fall among this week's games. The waiver run goes ahead with a note; Tuesday's trade ideas and the scans keep the age rule alone, since they plan the coming week while the page can still be last week's. Tests in `packages/ingest/test/freshness.test.ts` and `apps/worker/test/context.test.ts`.
- **Severity:** medium
- **Confidence:** Likely — verified in code that `parseWeeklyEcr` keeps `scrape_date` and drops `player_game_kickoff_ts` / `player_opponent` (both in the file's header, fixtures/ingest/fp-weekly-2026-10-10.csv), and that no caller compares the page with the week. Re-ran `a.mts` V2: a page scraped 2026-12-21 is fresh at Thu Dec 24 3:45 PM PST and stale at 4:10 PM. Not verified: how often DynastyProcess's file really lags (no network in this audit; the repo's history records no such incident).
- **Affects:** HypeSeason; cloud plan runs for Thursday / Saturday games and the Tuesday waiver run; live
- **Where:** packages/ingest/src/fantasypros.ts:25-49; packages/ingest/src/freshness.ts:43-47; packages/ingest/src/sources.ts:81-84; apps/worker/src/lib/context.ts:168, :218
- **What's wrong:** the gate measures only the page's age (3 days from the end of the scrape day, so up to 4 days). The file is "the latest weekly page", for whatever week FantasyPros showed when it was scraped. If the upstream scrape stalls for two or three days, last week's ranks drive this week's lineup and K / DEF streams and are stored as this week's page.
- **In practice:** the scrape stalls from Monday Dec 21. The Thursday Dec 24 run ranks everyone by week 15's matchups, and anyone who sat out week 15 is missing (finding 1). The alert looks normal.
- **Suggested fix:** keep the kickoff time (or opponent) from the file and hold the run with the stale-data push when most rows are not this week's games.
- **Effort:** small
- **Fix risk:** a plan held on a week when the upstream page really is late; Thursday rows of a Saturday scrape must still count as this week.
- Why lower: it needs an upstream failure nobody has observed, and the result is still an Approve request.

#### D-08: A lineup Kyle set himself keeps a Doubtful starter, with no move and no alert
- **Partly fixed (Dec 22, commit f701227; batch 9, merged Dec 23 in PR 296):** a Doubtful starter in a lineup you set yourself is now named with the bench player who can take his slot, in the plan and in the T-90 push. Nothing is swapped: which of the three choices you want is still open.
- **Severity:** medium
- **Confidence:** Verified behaviour — re-ran `b.mts`: held lineup, Breece Hall Doubtful: stays at RB, `intents []`, while the same plan's scratch list says "start Zach Charbonnet". `shouldAlertRun` returns false for any run with no rows. docs/DECISIONS.md has no wording from Kyle on Doubtful in a held lineup.
- **Affects:** HypeSeason; weeks when Kyle saved his own lineup on the site; live
- **Where:** packages/planner/src/index.ts:937, :943 (held path: only P(play) 0, bye or Out), against :683 (the plan's own scratch list counts Doubtful); :692-697; apps/worker/src/trigger/plan-and-alert.ts:203-206
- **What's wrong:** in a held lineup only a starter who is Out, on bye or at 0% is swapped. Doubtful is 4.5% in the model, so he stays, no row is made and no alert goes out, although the plan itself knows the swap.
- **In practice:** Kyle sets his lineup Wednesday; a starter turns Doubtful Friday; the system knows a swap worth about 8 points and stays silent through lock.
- **Suggested fix:** whichever Kyle picks, make the run alert when a held lineup has a Doubtful starter.
- **Effort:** small
- **Fix risk:** if Doubtful is treated as out, his own pick is overridden on a player who then plays (about 1 in 20).
- **Needs my confirmation:** in a lineup you set yourself, should a Doubtful starter be (a) swapped like an Out player, (b) kept, with an Approve alert offering the swap, or (c) left as now?

#### D-09: The deep tier's 64% "healthy" play rate still decides flex spots; the Dec 2 stopgap covers only K / DEF streams between two untagged players
- **Not built (Dec 22; batch 9):** a decision-layer change with no backtest; waits on your answer (extend the Dec 2 stopgap to flex spots, or wait for the play-rate study).
- **Severity:** medium
- **Confidence:** Verified — re-ran `a.mts` V5: healthy WR ranked 43 `ifPlays 6.27 exp 4.00`, healthy RB ranked 36 `ifPlays 5.07 exp 5.04`; the optimizer maximises `expected`. `streamingDecision` uses points-if-plays only when the current starter is untagged and ranked.
- **Affects:** HypeSeason; lineups (W/T, W/R), some streams, projected totals; live
- **Where:** packages/models/src/availability.ts:20-24, :46-48; packages/planner/src/index.ts:386-387, :600-604, :1047-1052; packages/decisions/src/streaming.ts:41-42
- **What's wrong:** an untagged player ranked just past the "startable" line (RB37+, WR43+, QB / TE / K15+) is multiplied by 0.64; one rank better gets 0.99. Across positions this flips flex choices that points-if-he-plays would not. Kyle chose "Stopgap now" on Dec 2 (docs/DECISIONS.md:221-223) for the kicker case only, "no forecast changes"; the flex effect was not part of that question.
- **In practice:** a flex call between a WR ranked 44 and an RB ranked 35 goes to the RB by about a point that is a model artefact.
- **Suggested fix:** extend the same stopgap to the lineup optimizer for untagged players on this week's page, and in streams use points-if-plays for each side that has it.
- **Effort:** small
- **Fix risk:** a decision-layer change without a backtest, against the repo's rule; hence Kyle's word.
- **Needs my confirmation:** extend the Dec 2 stopgap to flex spots now, or wait for the play-rate study?

#### D-10: A change in Fantrax's roster answer freezes the lineup at "No moves" and nobody is told
- **Fixed (Dec 22, PR 293, merged Dec 23 in PR 296; reported by the batch 3 thread):** the roster parser finds Fantrax's Opponent column by its header and checks the game cells and lock marks before the plan believes them; a doubtful read raises one notice. Not built: checking a locked row against the archived read.
- **Severity:** medium
- **Confidence:** Verified for the mechanics (read the code; re-ran both scratch scripts: with every row locked before any tip-off the plan has 0 moves and the lock check prints nothing: `verdict: no started games | lockedBeforeTipoff: 17 | text: undefined`). Likely for the trigger: it needs Fantrax to change its answer, which has not happened (21 confirmed saves in 30 days).
- **Affects:** Hawks; Fantrax; cloud (`hawks-daily` at 9 AM, 3 PM and pre-tip); live
- **Where:** `packages/connectors/fantrax/src/roster.ts:208,222` (opponent read as the second cell, by position), `:225` (locked = the row has no `actions`); `apps/worker/src/lib/hawks.ts:716-718` (Fantrax showing no game beats ESPN's schedule), `:298-316` (the lock check), `:753-754`; `packages/planner/src/nba/daily.ts:73-86`; `apps/worker/src/trigger/hawks-daily.ts:345-351`; `docs/fantrax-survey.md:72-82` (what a locked row looks like is still "not yet observed")
- **What's wrong:** Two things are read from Fantrax by guesswork. "Has a game today" is the second cell of each row, never found by its column name. "Locked" is "the row has no swap control", which the code itself calls unverified. If either changes shape, every player reads as no-game (worth 0) or as locked, the best lineup equals the current one, and the run ends with "No moves" and no push. The lock check built to catch this says nothing until a game has started. The stale-data check looks only at the ESPN files, and the watchdog sees a normal run.
- **In practice:** Fantrax ships a roster-page change. From then on every run says "No moves" while an injured or idle player sits in a starting slot. The site shows a normal plan. Kyle finds out from a box score.
- **Suggested fix:** Find the opponent column by its header and stop with one push if it is missing. Treat "Fantrax shows no game for anyone while ESPN has games" and "most rows locked well before the first tip-off" as a data problem that pushes once, and fall back to ESPN's schedule for those runs. Settle the locked-row question once from the archived game-day reads and update the survey.
- **Effort:** small
- **Fix risk:** A false alarm on a real league-wide postponement day; a move planned on the fallback could be refused by Fantrax's preview, which is a safe failure.

#### D-11: A run with no fresh injury data still saves by itself, and can undo a bench move Kyle just made
- **Closed, nothing built (Dec 24):** your card, "Keep it automatic": when the injury news is out of date, an automatic save may still bring a benched player back. The behaviour below stays, on purpose.
- **Severity:** medium
- **Confidence:** Verified for the path (read `hawks-daily.ts:236-249,389-400` and `sourceProblems`); Likely for the scenario. Lowered because three things must coincide (ESPN's live read fails, the daily file misses him, Fantrax has not tagged him yet), Fantrax's tag is still read live on every run, and both halves are recorded choices: "the plan still goes out" on stale sources, and `auto` saving "even over his own edits" (CLAUDE.md, DECISIONS.md:47).
- **Affects:** Hawks; Fantrax; cloud; live
- **Where:** `apps/worker/src/trigger/hawks-daily.ts:236-249` (live read fails, the daily file stands, problems raised non-blocking), `:389-400`; `apps/worker/src/lib/hawks.ts:353-371` (the daily file can be about 60 hours old before it is even a problem)
- **What's wrong:** The injury inputs degrade in steps (live list, then an older daily file, then nothing) and at each step the run still saves a lineup by itself. A stale-sources notice never changes what `auto` does. Because `auto` overrides Kyle's edits, a degraded run can put back a player he benched on fresher news.
- **In practice:** 2:40 PM PT a starter is ruled out and Kyle benches him. At 3:00 PM ESPN's live read is refused, the morning file does not list him and Fantrax has not tagged him. The run moves him back in and the push says "lineup changed (+35.0)", with the injury-source line far down the body.
- **Suggested fix:** When the live list was not read, still allow moves out of a slot, but do not bring in a player whose "healthy" rests only on the older file if Kyle's lineup changed since the last confirmed save: ask on Approve or skip with a push. At minimum put the injury source's age in the push title.
- **Effort:** medium
- **Fix risk:** Fewer automatic saves on days ESPN refuses the browser.
- **Needs my confirmation:** When injury data is stale, should an automatic save still be allowed to bring a player back into the lineup, or should that one wait for your Approve?

#### D-12: A healed player left on Fantrax's IR is never started and never mentioned
- **Fixed (Dec 22, PR 293, merged Dec 23 in PR 296; reported by the batch 3 thread):** a player in an IR slot with no tag and no injury report whose team is playing is pushed once every 14 days. Nothing moves him.
- **Severity:** medium
- **Confidence:** Verified in code that IR is never touched or flagged (grep found no "healthy and still on IR" notice anywhere in the worker or planner); what Fantrax does to an "illegal" roster here is not in the repo.
- **Affects:** Hawks; Fantrax; cloud; live
- **Where:** `packages/planner/src/nba/daily.ts:73,150`; `packages/planner/src/nba/expected.ts:138`; `packages/connectors/fantrax/src/lineup.ts:170-173`; `docs/fantrax-survey.md:63`
- **What's wrong:** By design the lineup never moves anyone on or off IR. But nothing notices a player in an IR slot who is no longer injured. He is valued 0 every day and no push says he is healthy. The league's Fantrax setting makes a roster illegal three lineup periods after a player on IR loses his injury tag.
- **In practice:** A Hawks player returns on Jan 4. The system keeps setting the best six without him for weeks, and Fantrax marks the roster illegal on about Jan 7.
- **Suggested fix:** One push, once per player, when someone in an IR slot has no injury report on either site and has a game or has played since. The activation stays Kyle's.
- **Effort:** small
- **Fix risk:** A false push for a player ESPN dropped from its list while still out.
- **Needs my confirmation:** What does Fantrax do in this league when the roster goes "illegal" for a healthy player on IR (block lineup changes, zero the score, nothing)? And would the commissioner treat a healthy player parked on IR as tanking?

#### D-13: When ESPN and Fantrax disagree on an injury, Fantrax wins against any ESPN entry older than two days, and a Fantrax "Doubtful" counts as 50%
- **Fixed (Dec 22, PR 293, merged Dec 23 in PR 296; reported by the batch 3 thread):** between ESPN's report and Fantrax's tag the newer one wins; the stricter one only when the tag's age is unknown.
- **Severity:** medium
- **Confidence:** Verified for the logic (re-ran the scratch: ESPN "Out" updated Dec 19 against a Fantrax day-to-day tag gives `Fantrax GTD 0.5`; a Fantrax-only "Knee - Doubtful" gives `0.5`). Likely for how often: the Fantrax labels seen so far are "Game-time decision", "Out Indefinitely" and "Inactive"; when both sites list the player as game-time, ESPN's row and its cue word are used, so the gap is only when ESPN is silent or disagrees.
- **Affects:** Hawks; Fantrax; cloud; live
- **Where:** `apps/worker/src/lib/hawks.ts:123-133` (`newestInjury`; the Fantrax row carries no comment), `:195-203` (tag age looked up over only the last 2 days); `packages/connectors/fantrax/src/roster.ts:66-83`; `packages/planner/src/nba/expected.ts:28-34,43`
- **What's wrong:** (a) A Fantrax tag's age is measured inside a two-day window, so a two-week-old tag looks at most two days old. ESPN's entry carries its true time. When they disagree and ESPN's entry is older than two days, Fantrax always counts as newer, even when it is the staler one. (b) The studied rates (probable 0.95, questionable 0.56, doubtful 0.03) are read only from ESPN's comment. A status that comes from Fantrax's tag has no comment, so a Fantrax "Doubtful" is a flat 0.5.
- **In practice:** ESPN has a player Out since Friday; Fantrax still shows day-to-day. He is carried at half his projection and can be started over a healthy bench player, then sits out.
- **Suggested fix:** Pass Fantrax's label through as the comment so the cue word is read. When the Fantrax tag's true start is unknown (it reaches the edge of the window), let the stricter status win, as the code already does when neither side has a time.
- **Effort:** small
- **Fix risk:** More players held at 0 on a stale Fantrax "Out" tag; the plan text already says which side decided.

#### D-14: Pickups: an offer still waiting on Approve does not count as open, so a second offer is proposed past the limit of one
- **Fixed (Dec 22, PR 292, merged Dec 22; reported by the batch 4 thread):** an offer waiting on Approve counts as open; the send checks My Offers' open count.
- **Severity:** medium
- **Confidence:** Verified by reading `offerRows` (only `submitted` rows add to `open`; a waiting row only blocks its own player), `planPickupRun` (`openOffers = max(rows.open, open on FODS)`), `planPickups` (`maxOpenOffers - openOffers`) and the executor (re-checks `maxSalary` only). `maxOpenOffers` is 1. Not run on PGlite. The lead's database read shows one `fa_offer` waiting on Approve now.
- **Affects:** Hawks; FODS; cloud; `fa_offer` on Approve; live
- **Where:** `apps/worker/src/lib/hawks-pickups.ts:43,157-160,215`, `packages/planner/src/nba/pickups.ts:185-188`, `apps/worker/src/lib/hawks-pickups.ts:378-386`
- **What's wrong:** An ask is good for 30 hours and the plan runs nightly. On night two the first ask is still waiting, counts as zero open offers, and a second offer is proposed for the same last roster spot and the same payroll. Nothing at the send checks how many offers are out, the roster room or the payroll.
- **In practice:** 14 of 15 on the roster; Kyle taps both asks; two minimum offers are with agencies although his rule is one at a time, and the apron check was made for each alone.
- **Suggested fix:** Count rows waiting on Approve as open, and have the executor check My Offers' open count (it already reads that page) before posting.
- **Effort:** small
- **Fix risk:** Fewer offers proposed while one sits untapped; it lapses in 30 hours.

#### D-15: One auction with a missing history row flips AAA's clock to "fixed close", which opens every "answer" target at once
- **Fixed (Dec 22, PR 294, merged Dec 23 in PR 296; reported by the batch 5 thread):** the clock is read from live auctions only; "fixed" needs two or more sharing one end and none at 48 hours.
- **Severity:** medium
- **Confidence:** Likely — re-ran `c.ts`: one rolling auction reads `rolling`; add a second whose newest bid is missing from the history and it reads `fixed`, with the close taken from the first auction's end 20 hours away. Read `readClock` (`hours.some((h) => h > 72)` → fixed, `closeAt` = the earliest end of any auction) and the planner's `lastCall`. Not known: whether FODS ever shows such a row. Every resulting ask still waits for Approve.
- **Affects:** Gwinnett; FODS; cloud (morning run and passes); live
- **Where:** `packages/planner/src/mlb/bid-watch.ts:254-268`, `packages/planner/src/mlb/offseason-moves.ts:336-337,434,466-469`
- **What's wrong:** "Fixed close" is concluded from a single odd auction, and the close is then the earliest end of any auction, including ones plainly on the 48-hour clock. "Within 36 hours of the close" is then already true, so every wait-and-answer target is proposed at the plan's price with a reason that is not true. Nothing checks that the close is still ahead.
- **In practice:** Kyle gets "6 offseason moves for your Approve" (Laureano, Happ, Arozarena, Bednar, King, Stowers: about $37M a year), each saying AAA closes within 36 hours. If he taps them, the wait-and-answer strategy he chose on Dec 16 is given up weeks before Feb 1.
- **Suggested fix:** Call the clock fixed only when two or more auctions share one end and none fits 48 hours; use that shared end; ignore it once past; say "unknown" on mixed evidence.
- **Effort:** small
- **Fix risk:** A real fixed close with one live auction would read "unknown" and the last-call opening would wait for Feb 1; acceptable while each ask is on Approve.

#### D-16: A pitch counts as "legal" on the assumption that the other team's whole mid-level is unused, and the push drops the condition
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** the mid-level condition is carried to pitches, counters and GM replies, and printed above Approve.
- **Severity:** medium
- **Confidence:** Verified by reading the chain: another team's mid-level is assumed full and unused (`mleUnread`), the cap check returns "legal" with the condition only as a note, the trade agent and the counter autopilot look only at the word "legal", and the Hawks' push body is the message plus the tank line. `docs/DECISIONS.md:341-343` records Kyle's choice "Legal if MLE unused" with "Kyle confirms with the other team before sending": the code follows the first half and gives him no way to do the second.
- **Affects:** Hawks; nightly trade agent, the pitch Kyle approves, the counter autopilot's accept; cloud; live
- **Where:** `packages/planner/src/nba/league.ts:587-588`, `:616-619`; `packages/rules/src/cap.ts:321-338`, `:476-486`; `apps/worker/src/lib/trade-agent.ts:87`; `packages/planner/src/nba/counter-reply.ts:113-114`; `apps/worker/src/lib/pitch-send.ts:197-201`
- **What's wrong:** Some trades are only legal if the other team still has its mid-level exception unused, which the system cannot see. Kyle agreed such trades may be shown as legal with the condition stated so he can check first. The automatic pitches and accepts drop the condition: the push he approves does not mention it.
- **In practice:** Late December, most teams have spent their mid-level. Kyle approves a pitch, the owner says yes, and the trade turns out not to be allowed. A wasted pitch and a public misstep; no move is made on the platform.
- **Suggested fix:** Carry the cap check's note into the row and print it in the push above the Approve button; or keep such ideas for the Brainstorm page only and do not pitch or auto-accept them.
- **Effort:** small
- **Fix risk:** Fewer pitches to teams over the cap.

#### D-17: "legal" is judged on the newest FODS salary reads whatever their age
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** FODS salary reads over 72 hours old check nothing (marked unchecked), and the notes say why.
- **Severity:** medium
- **Confidence:** Verified by reading that there is no age limit: `latestPayload` returns the newest read and none of the callers for `fods-my-team`, `fods-rosters` or `fods-cap-tables` look at its date, while the Pick Ledger has a 72-hour limit (`hawks-brainstorm.ts:25`, `:137`). Likely for the scenario: it needs the nightly FODS read to be down for days, and Kyle is alerted when a FODS sign-in fails; how often that has happened was not checked.
- **Affects:** Hawks; nightly brainstorm, deadline board, pitches, counter replies, GM grades; cloud; live
- **Where:** `apps/worker/src/lib/hawks-league.ts:143-146`, `:450-466`; `apps/worker/src/lib/hawks-deadline.ts:115-122`
- **What's wrong:** Trade legality is checked against the last stored payrolls and rosters from FODS, however old they are. If the nightly read stops, the checks keep answering "legal" on old numbers with nothing in the pitch saying so.
- **In practice:** The FODS sign-in breaks on a Friday; two teams trade over the weekend and one goes over the apron; Monday's pitch to that team is still "legal" on Thursday's payroll.
- **Suggested fix:** Apply the Pick Ledger's rule: a salary read older than about 72 hours makes the check "unchecked", which already keeps an idea from being pitched, and say so in the run's note.
- **Effort:** small
- **Fix risk:** No pitches while FODS reads are down; the page should say why.

#### D-18: The baseball lineup ignores MLB's injured list
- **Fixed (Dec 22, PR 295, merged Dec 23 in PR 296; reported by the batch 8 thread):** nobody MLB has on its injured list, in the minors or without a club is scored.
- **Severity:** medium
- **Confidence:** Verified — `planBaseballLineup`'s inputs are the page, ruleset, rates, schedule and start adjust (`packages/planner/src/mlb/lineup.ts:314-325`); `runGwinnettDay` reads MLB's transactions and levels (`apps/worker/src/lib/gwinnett.ts:450,462-466`) and passes neither to the plan (`:512`).
- **Affects:** Gwinnett; FODS; cloud; dormant until Mar 24 2027
- **Where:** `packages/planner/src/mlb/lineup.ts:248-290`, `:343`; `apps/worker/src/lib/gwinnett.ts:512`
- **What's wrong:** A player counts as injured only when FODS's page shows him on its IL, which happens only after Kyle approves the roster move. Until then a hitter is valued at his normal rate until his club posts a batting order, and a reliever at his normal rate always.
- **In practice:** A reliever goes on MLB's 15-day IL. He keeps an RP slot over a healthy one for as long as the IL move waits for a tap.
- **Suggested fix:** Pass the morning's level read and IL events to the plan and value a player MLB has on the IL, in the minors or without a club at 0, with the reason shown.
- **Effort:** small
- **Fix risk:** A stale read would bench a player activated that morning.

#### D-19: The two follow-up lineup runs go to the two earliest slates, so evening games are often never rechecked
- **Fixed (Dec 22, PR 295, merged Dec 23 in PR 296; reported by the batch 8 thread):** later runs go to the slates with the most Gwinnett players.
- **Severity:** medium
- **Confidence:** Verified — read `gwinnettFollowUps` (`apps/worker/src/lib/gwinnett.ts:242-255`): starts ascending, a slate covers 2 hours, stops at `followUps`; `leagues/baseball/lineups.json` has `followUps: 2`. `docs/BASEBALL-LINEUPS.md:16` states "at most 2", so the cap is the design; which slates get them is the problem.
- **Affects:** Gwinnett; FODS; cloud; dormant until Mar 24 2027
- **Where:** `apps/worker/src/lib/gwinnett.ts:245-250`; `leagues/baseball/lineups.json`
- **What's wrong:** On a day with a late-morning and an early-afternoon slate, both follow-ups are used before the evening slate, where most games are. Players in those games are judged at 8:30 AM PT on season averages, before any batting order is posted.
- **In practice:** A Saturday with starts at 10:05 AM, 1:05 PM, 4:15 PM and 6:40 PM PT gets runs at 9:25 AM and 12:25 PM. A regular rested in a 6:40 game stays in the lineup.
- **Suggested fix:** Choose slates by how many of Gwinnett's active players are in them, or always include the last large slate, or allow 3-4 follow-ups.
- **Effort:** small
- **Fix risk:** About 30 more Browserless units a month for each extra daily run (see R-health-perf-2).

#### D-20: An approved Gwinnett lineup is saved exactly as planned hours earlier, and one locked player stops all of it
- **Fixed (Dec 22, PR 295, merged Dec 23 in PR 296; reported by the batch 8 thread):** an approved lineup with a player locked since saves the rest, re-planned; the push says what was left out.
- **Severity:** medium
- **Confidence:** Verified — `executeGwinnettSubmitted` passes the stored payload's lineup to `runLineupRow` with no re-plan (`apps/worker/src/lib/gwinnett.ts:1075-1083`); `baseballLineupProblems` returns a problem for any wanted move of a locked row (`packages/connectors/fods/src/baseball-lineup.ts:226`) and the save then posts nothing; while the ruleset is a draft every lineup is an ask (Kyle's card of Dec 17 2026, "Ask me until it's accepted").
- **Affects:** Gwinnett; FODS; cloud (`hawks-execute`); dormant until Mar 24 2027, and only while lineups wait for Approve
- **Where:** `apps/worker/src/lib/gwinnett.ts:1075-1083`; `packages/connectors/fods/src/baseball-lineup.ts:226`
- **What's wrong:** The lineup asked at 8:30 AM PT is saved whenever Kyle taps, without a fresh plan. If one player it moves has locked by then, the whole save is refused, including moves for later games that were still possible.
- **In practice:** Kyle approves at 11 AM; a 10:05 AM starter in the plan is locked; push "lineup not saved"; his evening players stay where they were.
- **Suggested fix:** At execution, re-read and re-plan, or drop the moves of locked rows and save the rest, listing what was dropped.
- **Effort:** small
- **Fix risk:** A partial save differs from what Kyle approved; the push must list both.

#### D-21: When players lock is an open question for the commissioner, and the design assumes the lenient answer
- **Fixed (Dec 22, PR 295, merged Dec 23 in PR 296; reported by the batch 8 thread):** a run 40 minutes before a game earlier than the 8:30 run, booked the day before. A whole-lineup lock waits on Justin.
- **Severity:** medium
- **Confidence:** Likely — `leagues/baseball/intake.json:1061-1079`: `lineup.lock` has status "doubt", answer `player-game-start`, with the question for the commissioner; `gwinnettMorningBooking` is fixed at 8:30 AM PT (`apps/worker/src/lib/gwinnett.ts:171-174`, `lineups.json` `morningPT`); `daily-planner.ts:131-147` books no earlier run for baseball (the Hawks have one). Related to the Dec 17 audit's B-10, whose gate (asks while the ruleset is a draft) is in place; the lock question itself is still open.
- **Affects:** Gwinnett; FODS; cloud; dormant until Mar 24 2027
- **Where:** `leagues/baseball/intake.json:1061-1079`; `apps/worker/src/lib/gwinnett.ts:171-174`, `:242-255`
- **What's wrong:** If the whole lineup locks at the day's first pitch, every follow-up save fails and the morning-plus-later-slates design saves the wrong thing daily. Even with per-player locks, players in a game before 8:30 AM PT are locked before the only run.
- **In practice:** A day with an 8:05 AM PT game: those players cannot be set at all.
- **Suggested fix:** Get the answer before Opening Day; book the morning run 40 minutes before the day's first pitch when that is earlier than 8:30; under the strict answer, drop the follow-ups and make one save before the first pitch.
- **Effort:** small (booking), medium (strict answer)
- **Fix risk:** An earlier run sees fewer posted batting orders.
- **Needs my confirmation:** Ask Justin: does each player lock at his own game's first pitch, or the whole lineup at the day's first pitch?

#### D-22: A Yahoo status word the planner does not know reads as healthy, with no note
- **Fixed (Dec 22, commit 9df4498; batch 9, merged Dec 23 in PR 296):** a Yahoo status word outside the planner's list is read as Questionable, never as healthy, and the plan names it for each of your players. Probable stays no tag.
- **Severity:** low
- **Confidence:** Verified for the code path — re-ran `a.mts` V7: `DTD`, `GTD`, `INA`, `IR-NR` and others → status `""`, 99%, no note. Whether Yahoo's NFL pages ever show a word outside the list is not known from the repo.
- **Affects:** HypeSeason; every plan; live
- **Where:** packages/planner/src/index.ts:1053-1061 (`normalizeStatus`), :326-331 (the unknown-word note covers only the nflverse file); packages/connectors/yahoo/src/team-page.ts:247
- **What's wrong:** the old audit's R-28 added a note for an unknown word in the injury file. Yahoo's tag, the fresher of the two sources, has a fixed list and anything else silently means healthy.
- **In practice:** Yahoo shows a tag outside the list for a player who will not play; the plan starts him at 99% with no warning.
- **Suggested fix:** give any non-empty Yahoo tag outside the list the same note as R-28 and treat it at least as Questionable.
- **Effort:** small
- **Fix risk:** a harmless new tag lowers a healthy player to 80% until it is listed.
- Why lower: the list already holds every NFL tag recorded in the repo's captures (Q, D, O, IR, IR-R, PUP, NFI, SUSP, NA); the words tested are guesses.

#### D-23: Yahoo's listed positions never reach the lineup; the crosswalk's single position is used
- **Fixed (Dec 22, commit a70a94e; batch 9, merged Dec 23 in PR 296):** Yahoo's own position list decides which slots a player may take; a list without the player file's position follows Yahoo and is named in the plan. Projections stay at the file's position.
- **Severity:** low
- **Confidence:** Likely — read both lines; no rostered player checked against a real page.
- **Affects:** HypeSeason; lineups; live but rare
- **Where:** packages/connectors/yahoo/src/roster.ts:43; packages/connectors/manual/src/roster.ts:147
- **What's wrong:** the team page's position text is cut to its first entry and used only to find the player. The optimizer and the legality check see the crosswalk's one position.
- **In practice:** a player Yahoo lists at two positions is never tried at the second; one whose Yahoo position differs from the crosswalk's is put in a slot Yahoo refuses, and the save fails near lock.
- **Suggested fix:** carry Yahoo's full list as the player's positions and warn when it does not contain the crosswalk's.
- **Effort:** small
- **Fix risk:** forecasts stay single-position.

#### D-24: A free-agent offer sends the form's default yearly raise, which Kyle never saw
- **Fixed (Dec 22, PR 292, merged Dec 22; reported by the batch 4 thread):** the offer raise is `pickups.raisePct` (5, today's figure). It is stored, shown and sent, and the form's default is never used.
- **Severity:** low
- **Confidence:** Verified by reading `fa-offer.ts` (`input.raisePct ?? form.raisePct ?? 0`; the executor passes no raise) and the row's payload and push (years, option, the minimum only); `docs/PICKUPS.md` does not mention a raise.
- **Affects:** Hawks; FODS; `fa_offer`; live
- **Where:** `packages/connectors/fods/src/fa-offer.ts:142,280-290`, `apps/worker/src/lib/hawks-pickups.ts:253,386`
- **What's wrong:** The second-year salary of a 2-year minimum deal depends on whatever default FODS's form shows when the offer is sent. The payroll check and the fee line cover year one only.
- **In practice:** FODS's default is 8%, or changes: the offer Kyle approved as "the minimum, 2 years, team option" carries a raise he was not shown. Small money.
- **Suggested fix:** Put the raise in `front-office.json`, store it in the row and show it in the ask; refuse when the form has no such field.
- **Effort:** small
- **Fix risk:** FODS may refuse a raise under its own minimum; the send then fails with FODS's message and nothing is sent.

#### D-25: "Spent this season" assumes FODS's "Budget" figure falls after a win
- **Fixed (Dec 22, PR 292, merged Dec 22; reported by the batch 4 thread):** the amount left to bid is Available plus Committed, capped at Budget. It does not depend on Q11.
- **Severity:** low
- **Confidence:** Likely — read `rosterFrom` (FODS's "Budget" is taken first) and the planner (`spent = season budget - budget`). Both recorded pages (Dec 6) show Budget $100,000 before any signing; no page after a signing is in the repo.
- **Affects:** Hawks; FODS; the plan's money line and the autopilot's season backstop; live
- **Where:** `apps/worker/src/lib/hawks-gleague.ts:139,396-398`, `packages/planner/src/nba/gleague.ts:576-578`
- **What's wrong:** If "Budget" is the season's allotment and stays at $100,000, "spent" is always $0, so the plan's "left to bid" and the season limit never bind. Overspending is still stopped at the send (FODS's "Available" is checked) and by FODS; the effect is asks that then fail and a wrong money line.
- **In practice:** Late in the season the push says "$100,000 left to bid" with $70,000 gone.
- **Suggested fix:** If "Budget" does not fall, use Available plus Committed as what is left.
- **Effort:** small
- **Fix risk:** None.
- **Needs my confirmation:** On FODS's G-League page now, after the Dec 7 wins, does "Budget" still read $100,000 or has it gone down by what the wins cost? (One capture of `/nba/gleague-fa` settles it.)

#### D-26: The nightly brainstorm pitches ignore open conversations; the per-owner limits count only the agent's own confirmed pitches
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** pitches skip teams in open talks; the last message counts replies, maybe-sent ones and Kyle's own DM posts.
- **Severity:** low
- **Confidence:** Verified by reading: `ownerStates` skips every row that is a reply, a GM reply, an Ask Memphis DM or has `replyTo`, and counts only rows that are waiting, approved or confirmed. `busyTeams` (teams with an open conversation) is used only by the deadline plan (`hawks-deadline.ts:56-102`, `deadline.ts:286`); grep finds no use on the brainstorm path.
- **Affects:** Hawks; nightly trade agent; cloud; live
- **Where:** `apps/worker/src/lib/trade-agent.ts:140-161`, `:196-204`; `leagues/autopilot.json` (`pitchesPerOwnerPerDay`, `followUpQuietHours`)
- **What's wrong:** "One pitch per owner per day, 48 quiet hours after the last message" is measured only against the trade agent's own pitches. A counter reply or GM reply sent to that owner an hour ago, Kyle's own DMs, and a pitch whose send ended "maybe sent" count as nothing. A brainstorm idea is also not held back because talks with that team are open.
- **In practice:** Kyle is three messages into talks with Phoenix. The next morning he gets "Trade pitch to Phoenix: approve to send" for a different deal.
- **Suggested fix:** Give the nightly pitch step the same "open conversation" list the deadline plan uses and leave those teams out; take "last message to this owner" from Kyle's newest post in that DM, whoever drafted it.
- **Effort:** small
- **Fix risk:** Fewer pitches while talks are open, which is the intent of the limit.

#### D-27: The defaults behind the asks (listed for Kyle, not a bug)
- **Not built (Dec 22; batch 9):** waits on your answer (list the dials on the Autopilot page, and whether any should change).
- **Severity:** low
- **Confidence:** Verified that the constants exist with the values listed (spot-checked: `tradeValueFloor: 0` at `leagues/autopilot.json:50,110`; `ASK_SLACK 0.5`, `MAX_FIRSTS_EXPECTED 1`, `MAX_FIRSTS_ASK 2`, `PRICE_STEP 0.25`, `THEIR_SALARY_WEIGHT 1`, `DEFAULT_COMPETE_SEASON 2030`, `BEST_FOR_YOU_SLACK 1` in `packages/planner/src/nba/brainstorm.ts:36-53,868`; `GM_REALISTIC_SLACK 1` in `gm-session.ts:32`; `NBA_DYNASTY_PER_GAME 0.5` in `trade.ts:147`; `minGainM 1`, `lopsidedM 10` in `leagues/baseball/trade-agent.json:6-7`). Whether each is what he wants is his call.
- **Affects:** Hawks and Gwinnett; what gets pitched, countered and accepted; live
- **Where:** as listed above, plus `apps/worker/src/lib/trade-agent.ts:86-87`
- **What's wrong:** Nothing is broken. These fixed numbers, not the model, decide how far an ask sits from an even trade, and they are spread across several files with no one place to see them.
- **In practice:** If asks feel too high or too low, these are the dials.
- **Suggested fix:** Show them on the Autopilot page as one list with where each came from, so a change is one edit on his word.
- **Effort:** small
- **Fix risk:** None.
- **Needs my confirmation:** Do you want these dials listed on the Autopilot page, and do any of them (above all the "any gain at all passes" floor of 0) need changing?

#### D-28: Bid walk-away prices mix a player's 2027 worth to Gwinnett with his league-wide value in later years
- **Fixed (Dec 22, PR 295, merged Dec 23 in PR 296; reported by the batch 8 thread):** every bid ask shows the whole commitment for the bid and the walk-away; the cap waits on your answer.
- **Severity:** low
- **Confidence:** Verified — `mlb/src/fa_mlb/bids.py:216` (`gv = [fa.gw_2027] + fa.league_values[1:]`) and `:221`; `leagues/baseball/offseason-moves.json:20`: Ramon Laureano "worth $1.7M to Gwinnett in 2027", 5 years, walk-away $2.40M a year; `:23` Alec Bohm worth $13.3M, walk-away $14.45M. `docs/BASEBALL-FA-BIDS.md:37` states this as the design, so it is a modelling choice, not a coding error.
- **Affects:** Gwinnett; FODS; the live bid list; each bid waits for Approve
- **Where:** `mlb/src/fa_mlb/bids.py:213-234`; `leagues/baseball/offseason-moves.json:20-29`
- **What's wrong:** Years 2-5 are valued as if the player fills an average team's hole, though the plan says he adds much less to Gwinnett now. A walk-away can therefore sit above what he is worth to Gwinnett in 2027, and the push shows "worth $1.7M" next to a five-year commitment of about $10M with no explanation.
- **In practice:** Kyle approves a five-year bid on a 32-year-old because the price looks close to his worth, without seeing the total.
- **Suggested fix:** If Kyle says a walk-away should not exceed the 2027 worth, cap it or shorten the length; either way show the total commitment in the push.
- **Effort:** small
- **Fix risk:** Fewer targets clear the price.
- **Needs my confirmation:** May a walk-away price be higher than what the player is worth to Gwinnett in 2027?

### X: Execution safety

#### X-01: The PC loop runs Dec 6 code, so none of the Dec 17 audit's Yahoo fixes apply to the moves it makes, and it makes nearly all of them
- **Fixed (Dec 22; PC updated 7:18 PM PT, commit a49cabf):** the PC was moved to main `16d0e2d` and its loop restarted. The loop now records the commit it runs at each start and every 6 hours, with how many commits to the executor's code on main it lacks; the watchdog pushes once per commit when that is above zero and the System page shows the code beside the lease. Tests in `apps/pc-executor/test/version.test.ts` and `apps/worker/test/watchdog.test.ts`.
- **Severity:** high
- **Confidence:** Verified that the PC lacks the fixes (they all landed Dec 17 and Dec 22; the PC's commit is Dec 6 and its tree has no Yahoo changes); Verified that the PC is the executor acting (production: the only lease holder is `pc:DESKTOP-L652VNE`, last pass Dec 22 5:28 PM PST; it wakes within 15 s of an Approve, the cloud dispatches every 10 minutes). Likely that the PC's Yahoo code equals `8c4914a` line for line. Spot-checked in the diff: the real-page gate, `trustPendingClaims`, the week guards, sign-in recovery, Pacific console stamps.
- **Affects:** HypeSeason; Yahoo; PC loop (the cloud runs current code and answers differently for the same move); live
- Where (current main; the PC has the code before each): packages/connectors/yahoo/src/verified.ts:27-30; execute.ts:491, :514-547; transactions.ts:171, :316-318; lineup.ts:63, :104; executor.ts:91-106; roster.ts:95; apps/pc-executor/src/args.ts; docs/HANDOFF.md:544
- **Where:** 
- **What's wrong:** the handoff says the audit's Yahoo batch is fixed. That is true of main and the cloud worker, not of the program on Kyle's PC that actually saves his lineups. The differences that matter today: after a Yahoo sign-in prompt the old loop never clears its own blocking exception, so every HypeSeason move and plan alert is held until someone stops the loop and runs `login`; the old week guards let a save go out when the page's week cannot be read; the old code confirms a waiver claim from page markup nobody has captured. The lease, the ledger and the statuses are unchanged between the versions, so the old code does not corrupt anything.
- **In practice:** Yahoo asks the PC to sign in during a playoff week. Kyle signs in in the loop's window and assumes it resumed. The exception stays open and Thursday's T-90 arrives as "Held" instead of a lineup with Approve.
- **Suggested fix:** get the PC onto main (finding 2), then record the checkout's commit with each pass and have the watchdog or System page say when it is behind the deployed worker. Do not write "fixed" for an executor change until the PC has it.
- **Effort:** small (the pull), medium (the version stamp)
- **Fix risk:** the pull needs a `pnpm install` on the PC; a version check must warn, not stop the loop on game day. Updating the PC also turns on finding 4's behaviour there.

#### X-02: With the PC loop off, an Approve close to kickoff can miss the lock in the cloud, and the lock check does not warn of it
- **Partly fixed (Dec 22, commit f548826):** with `YAHOO_CLOUD=run` and a usable stored session, an Approve on a Yahoo move starts the cloud run at once (new task `yahoo-execute-now`, armed by the plan alerts and the lock-check pushes). The lock check now says when the PC loop is off and the cloud session cannot act, and the final check says the cloud save takes a few minutes. Not changed: a lineup with one locked change is still refused whole (saving the unlocked part changes what Approve means and needs your word). Tests in `apps/worker/test/yahoo-wake.test.ts`.
- **Severity:** high
- **Confidence:** Verified by reading — every `armWakeup` call in the worker names the Hawks' executor (none for Yahoo); `executorOffLine` returns "" whenever the cloud flag is set, without looking at the cloud session's state; `dispatchDecision` starts nothing while the session's last check is `login-page`; `mergeApprovedLineup` returns no lineup at all when any wanted change is locked. Likely for the timing (added up from the code, not measured).
- **Affects:** HypeSeason; Yahoo; cloud path and lock-check pushes; live only while the PC loop is off (it is running now)
- **Where:** apps/worker/src/trigger/yahoo-cloud.ts:89-131; apps/worker/src/lib/dispatch.ts:34-46; apps/web/lib/wake.ts:21-56; apps/worker/src/lib/lock-check.ts:76-82, :103-111; packages/connectors/yahoo/src/lineup-merge.ts:82-85
- **What's wrong:** with the PC off, an approved Yahoo move waits for the next 10-minute cloud dispatch, then a run start and possibly a 12-roster re-read before the save. The final lock check pushes "N minutes to lock: still waiting for your Approve" 10 minutes before kickoff and never mentions that the PC is off or that the cloud session is unusable. A save that lands after kickoff is refused whole, including the changes for players who play later.
- **In practice:** the PC is asleep on a playoff Sunday. Kyle taps Approve at 9:52 for a 10:00 lock; the cloud saves at about 10:02 and gets "game has started"; his Monday-night swap in the same lineup is not made either. Production shows 4 of 9 recent lineup requests expired unapproved, so late taps are normal for him.
- **Suggested fix:** arm a wake for the Yahoo cloud run on Yahoo alerts and lock-check pushes, as the Hawks' alerts do, so an Approve starts a run at once. Make the lock-check push say when the PC is off and when the cloud session cannot act.
- **Effort:** medium
- **Fix risk:** the cloud and the PC start together more often; the lease already covers that. Saving only the unlocked part of a lineup changes what Approve means and needs Kyle's word.

#### X-03: "Never a rookie" rests on a tag the cap-table stand-in does not carry
- **Fixed (Dec 22, PR 292, merged Dec 22; reported by the batch 4 thread):** when My Team comes from the cap-table stand-in, no player it cannot vouch for is dropped or switched; the executor checks again before a switch.
- **Severity:** high
- **Confidence:** Verified for the guard failing open — re-ran `tags.ts`: My Team's fixture gives Ngoy, Essengue, Lewis, Ishchenko `["UP/DOWN ELIG"]`, `neverDropped: true`; the cap-table fixture gives the same four `["GL"]`, `neverDropped: false`. Read `cap-read.ts`, `hawks-reads.ts:233`, `rosterFrom`, `dropBlocked`, `dropTarget`, the planner's swap pool. Nothing reads the snapshot's `from` for G-League decisions (grep: only `hawks-offseason.ts` and `hawks-offers.ts` use it). Not checked: whether production's newest My Team snapshot is a stand-in today.
- **Affects:** Hawks; FODS; cloud (hourly G-League plan, `hawks-execute`); live
- **Where:** `packages/connectors/fods/src/cap-page.ts:425`, `packages/connectors/fods/src/cap-read.ts:66-80,118`, `apps/worker/src/lib/hawks-reads.ts:233`, `apps/worker/src/lib/hawks-gleague.ts:130-142,662-674`, `packages/planner/src/nba/gleague.ts:435-437,544,587-590`, `apps/worker/src/lib/hawks-gleague-drops.ts:72`
- **What's wrong:** Every rookie protection looks for the tag "UP/DOWN" or "ROOKIE" on the player (plus Peterson by name). When FODS serves My Team short, the system saves the team's cap table in its place, and that page tags the league-drafted G-League players only "GL". From then on the four rookies read as ordinary bid signings to the planner, to the check made at the moment a drop is sent, to a named drop, and to the two-way switch. The waive page's own checks (off the cap, $0 every year) would probably not stop it either: FODS says the same of any G-League contract.
- **In practice:** The most likely result is quieter than the reviewer's worst case. The rookies are on Fantrax rosters, so the free-agent lists carry no value for them; the plan then says "Swaps wait for a value on Noa Essengue ..." and makes no swap bid and no automatic drop for as long as the stand-in is the newest read. That note is false and nothing pushes it. A rookie going out by itself needs him to carry a free-agent value as well, which is unlikely. A drop Kyle names for a league-drafted player would be put on his to-do instead of refused.
- **Suggested fix:** Treat a stand-in read as "tags not known": carry each player's tags forward from the newest real My Team read (with its date), and refuse every drop and two-way switch for a player whose tags come only from the cap table. Add a test that runs the drop check on the cap-table fixture.
- **Effort:** small
- **Fix risk:** While FODS keeps serving My Team short and no earlier real read is on hand, no drop goes by itself; that is the safe side.

#### X-04: The baseball lineup reader's "locked" and "injured" signals were never seen on a real page
- **Fixed (Dec 22, PR 295, merged Dec 23 in PR 296; reported by the batch 8 thread):** the lineup reader fails closed (several lock and injury signs; an unknown slot is never posted), and saves wait for Approve until a game-day page is captured (`lineups.json` `gameDayCapture`).
- **Severity:** high
- **Confidence:** Verified — read `packages/connectors/fods/src/baseball-lineup.ts:126-157,222-228`; the only real capture (`fixtures/baseball/fods/lineup-2026-12-11.html`) has no locked row, no IL row, no disabled select, and its options are slot names, BENCH and MINORS only; its legend reads `<span class="dot locked">` and "MINORS / IR". Re-ran the reviewer's script: a player marked with the legend's dot parses as not locked and is moved BENCH → 2B; a player on a selected "IR" option parses as not injured and is moved IR → UT; the connector reports no problems. What FODS's real markup is cannot be known before a game day.
- **Affects:** Gwinnett; FODS; cloud (`gwinnett-lineup`, `hawks-execute`); dormant until Mar 24 2027, and on the Approve path too
- **Where:** `packages/connectors/fods/src/baseball-lineup.ts:134-157`, `:225-226`; `packages/planner/src/mlb/lineup.ts:335`
- **What's wrong:** The reader decides "locked" from a row class and "injured" from an `.il-tag` or a slot called IL. Those were guesses. The page's own legend points to a dot marker and the word IR. If FODS marks rows that way, the planner treats a locked or injured player as free and the connector's safety check passes the lineup.
- **In practice:** On the first game day a follow-up run posts a lineup that moves a player whose game has started, or puts an injured player in a scoring slot. FODS refuses or ignores it and every run reports an unconfirmed save; what FODS does with an injured row is unknown.
- **Suggested fix:** Do not let the baseball lineup save run by itself until a real game-day page with a locked row and an injured row is captured and in a test. Until then fail closed: an unknown selected slot, any `locked` class inside the row, a disabled select, or "IR" makes the row immovable.
- **Effort:** small, plus one capture on a game day
- **Fix risk:** A too-strict reader marks every row immovable and saves nothing; the push should say so.

#### X-05: An approved waiver claim ends `failed` with a league-wide block, and the system then loses track of the claim
- **Not built (Dec 22; batch 9):** waits on your answer (waiver claims by hand until a real page is captured, or keep posting on Approve with the block).
- **Severity:** medium
- **Confidence:** Verified by reading — `REAL_PAGE_VERIFIED.pendingClaims` is `false` and the only non-test caller passes it straight through (execute.ts:491); all three readers of a placed claim (`recentClaims`, apps/web/lib/claims.ts:20, counterfactual.ts:269) look only at `confirmed` events.
- **Affects:** HypeSeason; Yahoo; cloud path now, the PC as soon as it is updated (its old code still confirms claims); waiver claims and adds of a player on waivers. Production: no waiver claim in the last 30 days.
- **Where:** packages/connectors/yahoo/src/verified.ts:27-30; transactions.ts:171, :201-207, :316-318; execute.ts:478-491, :543-547, :581-589; apps/web/lib/claims.ts:20; packages/planner/src/counterfactual.ts:269
- **What's wrong:** part 1, "a claim ends failed and blocks the league until Kyle checks Yahoo", is how the old audit closed R-07 and AUDIT.md's fix table says so (line 23); it is deliberate. Part 2 is new: because no claim row is ever `confirmed`, the guards "dropping this player would void a pending claim" and "another move already claimed him" never fire, and the site's and the grader's won / lost tracking never sees the claim.
- **In practice:** Kyle approves a waiver pickup Tuesday, clears the "could not be confirmed" exception, and on Wednesday approves an add/drop that drops the player the claim depended on. Nothing stops it.
- **Suggested fix:** give a posted claim its own recorded state that the claim guards and the tracking count, or send claims as by-hand alerts until a team page with a pending claim is captured.
- **Effort:** small for the setting, medium for the separate state
- **Fix risk:** a by-hand setting means Kyle files claims himself; a softer exception relaxes a block that was chosen on purpose.
- **Needs my confirmation:** until a real page is captured, should waiver claims go back to by-hand alerts, or keep posting on Approve with the block?

#### X-06: One failed re-read after a save freezes the league; the read is never tried a second time
- **Fixed (Dec 22, commit fd1d5cf):** the proof read after a lineup save, add/drop, waiver claim or trade post is tried up to three times, 3 seconds apart, before the write is called unverified. Only the read is repeated, never the save; a sign-in page stops at once. Tests in `packages/connectors/yahoo/test/yahoo.test.ts`.
- **Severity:** medium
- **Confidence:** Verified by reading — one `fetchTeamPage` call after each post in lineup.ts and transactions.ts; no retry in the page browsers; any failure becomes `failed` plus a blocking `unverified-write`; `confirmFromReadback` only confirms rows in `alerted` or `reported_done`. Not in AUDIT.md's fix table.
- **Affects:** HypeSeason; Yahoo; PC loop and cloud; live
- **Where:** packages/connectors/yahoo/src/lineup.ts:121-127; transactions.ts:302-307; execute.ts:543-547; roster.ts:70-77, :151-164; apps/worker/src/lib/cloud-browser.ts:18
- **What's wrong:** after a save, a single load of the team page is the proof. If that one load times out or returns an error page, the move is marked failed and every later move and alert is held, although the save most likely went through. Reading again sends nothing twice.
- **In practice:** a slow Yahoo page at 9:40 AM Sunday turns a saved lineup into "a save could not be confirmed; moves and alerts are paused", and the next lineup for a later kickoff is held until Kyle resolves it by hand.
- **Suggested fix:** try the re-read up to three times with a short wait before calling the write unverified. Never repeat the save itself.
- **Effort:** small
- **Fix risk:** two more page loads in the bad case; in the cloud they must fit inside the run's time limit.

#### X-07: A save whose answer is lost or refused is never re-read, and it stops every later Hawks lineup until Kyle resolves it
- **Fixed (Dec 22, PR 293, merged Dec 23 in PR 296; reported by the batch 3 thread):** a save whose answer is lost, refused or for another period is settled by a re-read: all of it shown is confirmed with a warning, none of it is "not saved" with no hold, part of it or a failed re-read is the hold as before.
- **Severity:** medium
- **Confidence:** Verified — read `setLineup` and the executor; re-ran the scratch (Fantrax applies the change, the answer is dropped): `outcome failed, posted true ... calls: getTeamRosterInfo > preview > execute`, no re-read.
- **Affects:** Hawks; Fantrax; cloud (`hawks-execute`, `hawks-execute-now`, then every `hawks-daily`); live
- **Where:** `packages/connectors/fantrax/src/lineup.ts:254-264` (the execute call threw), `:265-266` (Fantrax refused the execute), `:269-272` (another period named); `apps/worker/src/trigger/hawks-execute.ts:217-223` (blocking exception); `apps/worker/src/trigger/hawks-daily.ts:111-118`; `packages/connectors/fantrax/src/browser-transport.ts:133-148` (a failed call keeps the same page)
- **What's wrong:** In three cases the save step returns "failed, posted" without the harmless re-read that would settle it: the connection dropped or timed out during the save, Fantrax answered the save with an error, or the answer named another period. Each raises a blocking exception, so every plan run is skipped until Kyle presses Resolve. Also, the re-read's one retry reuses the same dead browser page, so it tends to fail twice.
- **In practice:** The 3 PM save's answer is lost. Fantrax has the new lineup. Kyle gets "lineup not confirmed ... the re-read did not show it" (no re-read ran). The pre-tip run 30 minutes later is skipped, and so is tomorrow's, until he resolves it on the site.
- **Suggested fix:** After a save that threw, was refused or named another period, do the same re-read on a fresh connection: wanted lineup shown means confirmed; old lineup shown means failed with no block; only a re-read that also fails stays blocking. Drop the browser page after any failed call.
- **Effort:** small
- **Fix risk:** A re-read a moment before a slow write lands would say "not saved" and the next run would save again; that costs one extra push, since each run reads first.

#### X-08: An unconfirmed FODS write (G-League bid, drop, two-way, free-agent offer) also stops the Fantrax lineup saves
- **Fixed (Dec 22, PR 292 commit 4be5ad3, merged Dec 22; reported by the batch 4 thread):** built on the recommended answer to question 7, in its own commit that can be dropped: an exception on a FODS move's row holds only FODS moves, not the lineups.
- **Severity:** medium
- **Confidence:** Verified — read `openExceptions` (filters by league and blocking only, not by site) and the four raises.
- **Affects:** Hawks; Fantrax and FODS; cloud; live
- **Where:** `apps/worker/src/lib/hawks-gleague.ts:580,615,640`; `apps/worker/src/lib/hawks-pickups.ts:409`; `packages/db/src/exceptions.ts:77-83`; `apps/worker/src/trigger/hawks-daily.ts:111-118`; `apps/worker/src/trigger/hawks-execute.ts:82,94-98`
- **What's wrong:** The lineup planner and executor stop for any open blocking exception on the Hawks. An approved FODS move whose re-read did not confirm raises one. It has nothing to do with the Fantrax lineup, yet every lineup run is skipped until Kyle resolves it. The messages do say "before anything else runs", so this looks intended as a blanket safety stop rather than an accident.
- **In practice:** An approved G-League drop is not confirmed at 10 AM. The 3 PM and pre-tip lineup runs are held. If Kyle reads the push as a FODS matter for later, tonight's lineup is not set.
- **Suggested fix:** Scope the hold: lineup runs stop only for Fantrax or lineup problems, FODS problems hold only FODS moves. Keep unknown kinds blocking by default.
- **Effort:** medium
- **Fix risk:** A list that is too narrow could let a lineup through a stop meant to hold it.
- **Needs my confirmation:** Should an unconfirmed FODS move keep stopping your Fantrax lineups (today's behaviour), or hold only other FODS moves?

#### X-09: The pending-bids reader drops rows it cannot read without an error, so a live auction reads as closed
- **Fixed (Dec 22, PR 294, merged Dec 23 in PR 296; reported by the batch 5 thread):** the bid tables must have their columns and unreadable rows are an error; an auction is closed only after its end; a failed pending read keeps the last live list.
- **Severity:** medium
- **Confidence:** Verified — re-ran `b.ts` on the recorded page: a renamed AAV header, an AAV cell written "$1.2M" and a renamed Player header each give 0 rows with no error; with an empty pending list and one rival bid in the history the overlay marks Sale `ended: true` and the planner withdraws the waiting ask ("his auction closed with Columbus Clippers high at 60.00 points: the ask is moot").
- **Affects:** Gwinnett; FODS; cloud (the watch's passes most, the morning run too); live, but only after FODS changes that table
- **Where:** `packages/connectors/fods/src/baseball-moves.ts:299-326,350-371,191-200`, `packages/planner/src/mlb/bid-watch.ts:241-245,289`, `packages/planner/src/mlb/offseason-moves.ts:389-396`, `apps/worker/src/lib/baseball-bid-watch-pass.ts:149-153`
- **What's wrong:** PR #284 made an unknown table an error, but only for finding the table. Inside it, a renamed column or a new money format still gives zero rows, which is also FODS's honest "no pending bids". The watch then takes every auction as closed: an ask waiting for Kyle's tap is cancelled with a push saying the auction closed, no raise is planned, and no further pass runs. What is withdrawn is an ask, never a bid already on FODS.
- **In practice:** FODS shows AAV as "$16.67M" one day. The 12:30 pass withdraws Kyle's untapped raise on Sale while the auction has 30 hours left; nothing asks again until someone notices.
- **Suggested fix:** Require every column the reader uses and fail when the table has player rows but none could be read. Never mark a target closed unless the pending page read properly and his end time has passed, or his page confirms it.
- **Effort:** small
- **Fix risk:** A genuinely odd row must stay readable: fail only when every row is skipped.

#### X-10: A G-League auto raise or auto drop decided while Stop is on goes out by itself after Resume
- **Fixed (Dec 22, PR 292, merged Dec 22; reported by the batch 4 thread):** Stop and blocking exceptions hold the auto raise and auto drop before they are recorded; moves that do go are journaled.
- **Severity:** medium
- **Confidence:** Verified — read `record()` and the executor; grep shows the only pause check in the file is the executor's; the reviewer's scratch check 2 re-run: with Stop on the row was recorded `submitted`, and after Resume it was still `submitted`.
- **Affects:** Hawks; FODS (G-League bids and waives); cloud (`hawks-slack` hourly 6 AM-11 PM, `hawks-read` nightly, then `hawks-execute`); live (`autoRaise` and `autoSwap` are both true, one G-League bid was confirmed this month)
- **Where:** `apps/worker/src/lib/hawks-gleague.ts:364-386` (no pause or exception check before the automatic step), `:393-416` (bids and swap drops), `:530` (the executor's pause check), `leagues/hawks/front-office.json:40-41`
- **What's wrong:** Every other part that can act by itself asks "is Stop on?" before it records a move. The G-League plan does not. While Stop is on it still records an auto raise (answering an outbid) or an auto drop (after a win past the cap) as already approved. The executor holds it during the stop, but the row stays approved for up to 20 hours (a bid) or 24 hours (a drop), so the first pass after Resume sends it. These automatic ones are also missing from the autopilot's journal.
- **In practice:** Kyle taps Stop at 6 PM because a FODS page looks wrong. At 7 PM the hourly run records a raise or a waive of the weakest signing. He taps Resume at 8 AM; the next pass posts last night's decision with no new plan and no tap. A waive cannot be taken back.
- **Suggested fix:** In the G-League plan, when the move kind is paused or a blocking exception is open, record nothing for an auto raise or auto drop and write a "held" line to the journal; the first run after Resume plans again from a fresh read. Journal the automatic ones when they do go.
- **Effort:** small
- **Fix risk:** A raise held by a stop can miss its auction's close; the push should say a raise was not placed.

#### X-11: Who a Hawks pitch goes to is the newest name-matched DM, ahead of Kyle's own owners list, and the push never names the person
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** a pitch goes to the listed owner, never a former one; the push names him.
- **Severity:** medium
- **Confidence:** Verified: re-ran the reviewer's script (with one DM matched to the team it returns that DM, with two the newer, and Kyle's listed owner only when there is no DM at all). Read `league-talk.ts:691`: a DM's team is taken from the other member's Slack name with no check that the member is still active (the `deleted` filter at `:751` covers only the owner-id list). No Hawks row sets `toName`, so the push says "to <team>'s owner". Note the DM-first order is the documented design (`pitch-send.ts:91-96`); the gap is the former-owner case and the unnamed recipient.
- **Affects:** Hawks; trade agent pitches, sent from Kyle's Slack on his Approve; cloud; live
- **Where:** `apps/worker/src/lib/pitch-send.ts:97-107`, `:201`; `packages/planner/src/nba/league-talk.ts:691`, `:751`; `leagues/hawks/slack.json` (`ownersNote`)
- **What's wrong:** A pitch goes to whichever one-to-one DM from the last 30 days has a Slack name matching the team, before Kyle's own list of owners is consulted. If a team changed hands and the previous owner's Slack name still carries the team, a recent DM with him wins. The Approve push does not say which person the message goes to.
- **In practice:** Kyle approves "Trade pitch to Denver" and it lands in his old DM with the man who gave up the team; the real owner never sees it and Denver counts as pitched for a week.
- **Suggested fix:** Use Kyle's owners list first when it names someone for the team, skip DMs with a member who is deleted or no longer matched as that team's owner, and put the recipient's Slack name in the push.
- **Effort:** small
- **Fix risk:** A pitch that used to continue an existing DM with a co-owner would go to the listed owner instead.

#### X-12: Nothing is checked again between the draft and the send, and a drafted reply is never withdrawn when the conversation moves on
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** just before a send, it is refused if a player has left that roster or the owner has posted since the draft.
- **Severity:** medium
- **Confidence:** Verified by reading `sendSubmittedPitches`: before sending it checks pause, quiet hours, expiry, Kyle's Approve and the "sending" claim. The only freshness check is the optional `check` hook at `:279`, and the Hawks' call passes none (`hawks-execute.ts:453`); Gwinnett passes one only for draft-pick pitches. An Approve is good for 24 hours (`pitch-send.ts:122`). `rosterMaxAgeDays` is 9 in `leagues/baseball/trade-agent.json:13`.
- **Affects:** Hawks and Gwinnett; the cloud sender, Kyle's Slack; live
- **Where:** `apps/worker/src/lib/pitch-send.ts:215-232`, `:279`; `apps/worker/src/trigger/hawks-execute.ts:453`; `leagues/baseball/trade-agent.json:13`
- **What's wrong:** A message's wording is fixed when it is drafted, and Kyle's Approve stays usable for 24 hours. When he taps, nothing checks whether the players are still on those rosters, whether the trade is still legal, or whether he or the other owner has written in that DM since.
- **In practice:** Denver trades a player at noon; at 6 PM Kyle clears his to-do and approves the morning's pitch for that player; it goes out as him. Or he answers a counter by hand, later taps the old Approve, and a second, contradicting message is sent.
- **Suggested fix:** Give the Hawks' sender a last check from the newest stored reads: do not send (close as expired) when a named player has left the side that gives him, or when anyone has posted in that DM after the draft was made. Only a definite "gone" or "answered" should stop a send; "not known" should still send.
- **Effort:** medium
- **Fix risk:** A check built on a failed or old read could wrongly expire good messages.

#### X-13: The Hawks' FODS lineup writer is not wired in; after the league moves, saves would still go to Fantrax and report success
- **Fixed (Dec 22, PR 295, merged Dec 23 in PR 296; reported by the batch 8 thread):** with the Hawks off Fantrax in the registry, lineups fail unsent with one non-blocking `lineup-platform` alert; the FODS writer waits on Memphis's date.
- **Severity:** medium
- **Confidence:** Verified — the only `setLineup` caller outside the connectors is `apps/worker/src/trigger/hawks-execute.ts:15,180`, imported from the Fantrax connector; `leagues/leagues.json:467` has the Hawks on platform `fantrax`; nothing branches on platform; `docs/FODS-CONNECTOR.md:5` calls the FODS writer "kept, tested and ready for the day the league moves"; the Hawks' calendar has no item for the move.
- **Affects:** Hawks; Fantrax now, FODS after the move; cloud; dormant until the league moves lineups
- **Where:** `apps/worker/src/trigger/hawks-execute.ts:15`, `:180`; `packages/connectors/fods/src/lineup.ts`
- **What's wrong:** The switch is a code change, not a setting. Until a session makes it, the three daily runs keep saving on Fantrax, and while Fantrax still answers, the re-read confirms and the push says saved. Nothing tells Kyle the lineup that counts is on another site. The FODS NBA lineup page was last checked against a capture of Oct 20 2026.
- **In practice:** For the first days after the move, the Hawks' real lineup is whatever was last set by hand on FODS.
- **Suggested fix:** Put the move date on the Hawks' calendar as a blocking item once known; make the executor pick the writer from the league's platform; re-capture FODS's NBA lineup page before the date.
- **Effort:** medium
- **Fix risk:** The plan's player ids are Fantrax ids; the FODS writer needs FODS ids, a crosswalk step.
- **Needs my confirmation:** Has Memphis given a date for lineups moving to FODS?

#### X-14: The Fantrax requests carry marks a site could use to spot automation
- **Partly fixed (Dec 22, commit 7844f50; batch 9, merged Dec 23 in PR 296):** one notice that holds nothing when `FANTRAX_USER_AGENT` is not set, closed by itself once it is. Not changed: the requests' referrer and the exact 9:00 and 3:00 starts, which would change live requests no test here can check.
- **Severity:** low
- **Confidence:** Likely — read from the code (requests come from a page at `/robots.txt`, runs start at exactly 9:00:00 and 3:00:00 PM PT); what Fantrax screens for is unknown, and 21 saves went through in the last 30 days. Automation on Fantrax at his own risk is Kyle's recorded decision (Oct 21 2026).
- **Affects:** Hawks; Fantrax; cloud; live
- **Where:** `packages/connectors/fantrax/src/browser-transport.ts:29-31,133-140`; `apps/worker/src/lib/env.ts:141`; `apps/worker/src/lib/bookings.ts:183-190`
- **What's wrong:** Every request goes out with `robots.txt` as the page it came from and without the extra fields the real web app adds. If `FANTRAX_USER_AGENT` is not set the browser presents itself as headless Chrome, and nothing warns that it is unset.
- **In practice:** If Fantrax ever screens for automation, these are the first things it would match, and the account at risk is Kyle's.
- **Suggested fix:** Send the league's roster page as the referrer, raise a one-time notice when the user agent is unset, and add a few minutes of jitter to the 9 AM and 3 PM runs.
- **Effort:** small
- **Fix risk:** Push times move by a few minutes.
- **Needs my confirmation:** Is `FANTRAX_USER_AGENT` set on Trigger.dev (Production)?

#### X-15: A bid is posted over the Hawks' own lead when the approved amount is above it
- **Fixed (Dec 22, PR 292, merged Dec 22; reported by the batch 4 thread):** no bid is posted over the Hawks' own lead; a leading row is confirmed without a post.
- **Severity:** low
- **Confidence:** Verified by reading `placeGleagueBid`: "nothing to do" only when the Hawks lead at or above the amount; leading at less, the bid is posted.
- **Affects:** Hawks; FODS; cloud executor; live
- **Where:** `packages/connectors/fods/src/gleague.ts:192-205`
- **What's wrong:** A raise is planned as the other team's bid plus $2,000. If the Hawks are already on top at a lower figure when the executor reads the page, it outbids the Hawks themselves and restarts the 24-hour clock.
- **In practice:** Boston leads at $5,000; a $7,000 raise is recorded; Kyle bids $6,000 by hand; the executor posts $7,000: $1,000 wasted and the window restarts.
- **Suggested fix:** When the Hawks already lead at any amount, confirm with nothing posted.
- **Effort:** small
- **Fix risk:** None today; "push higher while leading" is not a feature.

#### X-16: The planner and the sender disagree on what beats a rounded figure, so such a raise fails at the send every time
- **Fixed (Dec 22, PR 294, merged Dec 23 in PR 296; reported by the batch 5 thread):** one `pointsToBeat` rule in `@fa/rules`; a rounded high bid is beaten past the next whole point.
- **Severity:** low
- **Confidence:** Verified by reading: the market entry drops the high bid's `exact` flag (`baseball-moves.ts:223-230`); the planner asks for the high plus one point; the sender asks for the next whole number plus one when the figure is not exact (`baseball-moves.ts` connector `:541`); a failed row whose note says "holds N points" is proposed again at once. `b.ts` shows the page header's "46" for a 46.30 bid.
- **Affects:** Gwinnett; FODS; cloud; only when a player's Bid History table does not read
- **Where:** `apps/worker/src/lib/baseball-moves.ts:223,230`, `packages/planner/src/mlb/offseason-moves.ts:430,441,461`, `packages/connectors/fods/src/baseball-moves.ts:541`
- **What's wrong:** On that degraded path the plan asks for 47.00 points over a "46" header while the sender demands 48.00, fails the approved row, and the next run proposes 47.00 again.
- **In practice:** Kyle approves the same raise each day and each one fails with "a new bid needs 48.00".
- **Suggested fix:** Carry the `exact` flag on the market entry and use one shared rule in both places.
- **Effort:** small
- **Fix risk:** A raise one point dearer than needed when the header was already exact.

#### X-17: A GM-session `dm_reply` can accept another owner's offer in words, ungraded and past the untouchable check
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** a plain GM reply that agrees while an offer is open is refused; reply pushes say when an offer is open.
- **Severity:** low
- **Confidence:** Verified: re-ran the reviewer's script; against a post offering a trade for Darryn Peterson, the replies "Sounds good, let's do it. Send it over.", "Yes, I'm in. Send it over and I'll hit accept on my end." and "That works for me, we have an agreement." all pass as a plain reply with no reasons; only "Deal. Send it over." is refused.
- **Affects:** Hawks; the daily GM session's drafted replies, sent from Kyle's Slack on his Approve; live
- **Where:** `packages/planner/src/nba/gm-session.ts:127` (`TRADE_WORDS`), `:175` (`namesATrade`), `:201` (`checkGmReply`)
- **What's wrong:** The rule is that an acceptance must go through the graded "accept" path, where the trade is checked against the cap and the untouchable list. The word check that enforces this only catches a reply that names a player or uses a few fixed phrases. A reply that agrees without naming anyone ("sounds good, send it over") passes as an ordinary reply with no grade and no warning.
- **In practice:** An owner offers a trade for Peterson; the session drafts "Sounds good, send it over"; Kyle gets a normal reply push with no grade line. If he taps without recalling what the offer was, he has agreed in writing to a trade the system would have refused.
- **Suggested fix:** Refuse a plain reply that reads as agreement when the post it answers (or a recent post in that DM) was read as an offer, and say in every reply push whether the post answered was an offer and who it asks for.
- **Effort:** small
- **Fix risk:** A harmless "sounds good" in a DM that also holds an old offer would be refused and left for Kyle to answer himself.

### R: Scheduling and reliability

#### R-01: When Browserless is unavailable Kyle is told once, then skipped runs are silent for as long as that notice stays open
- **Fixed (Dec 22, commit b596f85; batch 2, merged Dec 23 in PR 296):** a Hawks plan run skipped for Browserless pushes on the first skip of each Pacific day and on a pre-tip run's last try, books one retry five minutes later (about one unit when it connects) and leaves a not-OK heartbeat. The notice is one per outage and closes when a Fantrax read or save goes through. The executor's skip, silent until now, raises the same non-blocking notice with one push.
- **Severity:** high
- **Confidence:** Verified — read `raiseException` (no new row or push while an open one has the same message), grep: nothing closes `browser-unavailable` (unlike `stale-sources`); the skip is recorded as a normal heartbeat so the watchdog is quiet; a returned skip is not retried. Not exercised live. The estimates in CLAUDE.md put Browserless use near 745-775 of 1,000 units a month, so running out is realistic.
- **Affects:** Hawks; Fantrax; cloud (`hawks-daily`, and the executor); live
- **Where:** `apps/worker/src/trigger/hawks-daily.ts:191-197`; `packages/db/src/exceptions.ts:38-57`; `apps/worker/src/lib/watchdog.ts:320-325`; `apps/worker/src/trigger/hawks-execute.ts:181-186` (the executor skips with no push and no exception)
- **What's wrong:** A skipped plan run raises a non-blocking notice and pushes only when the notice is new. The notice is never closed by a later good run and its text is the same for the same cause, so the next skip finds it open and sends nothing. "The next scheduled run tries again" means 3 PM for a 9 AM skip and nothing for a pre-tip skip.
- **In practice:** Browserless runs out of units on the 24th. Kyle gets one push that day. Every plan run for the rest of the month is skipped in silence while the System page shows green.
- **Suggested fix:** Close the notice when a Fantrax read succeeds, so each new outage pushes once. Push again on a second skipped run in a row or once a day. Book one retry a few minutes later when a pre-tip run is skipped. Mark the heartbeat as not OK for this skip.
- **Effort:** small
- **Fix risk:** One or two extra pushes on a bad day; a retry costs about one Browserless unit.

#### R-02: A desk read stored without Gwinnett's roster stops the day's bids, the watch and every approved send, and nobody is told
- **Fixed (Dec 22, PR 294, merged Dec 23 in PR 296; reported by the batch 5 thread):** a desk read without Gwinnett's roster is never used; the newest read with the roster inside 30 hours is used instead, else one "no bids planned today" push. An approved send waits instead of failing.
- **Severity:** high
- **Confidence:** Verified by reading every caller: the desk stores the read when any one of roster, log or window pages read (`baseball-desk.ts:292-297`); `latestDeskRead` takes the newest read whatever it holds; `runBaseballMoves` returns "skipped" with no plan saved when it has no `myTeam`; the day's start key is then spent; the watch's passes need today's plan; `bidOverCeilingNow` fails an approved bid when the newest read has no roster. Re-ran `b.ts`: the roster parser returns an empty result with no error on a page that is not a roster, and `payroll 2027 undefined players 0` with sort arrows in the headers.
- **Affects:** Gwinnett; FODS; cloud (`baseball-desk`, `baseball-moves`, `baseball-bid-watch`, the send in `hawks-execute`); live
- **Where:** `apps/worker/src/lib/baseball-desk.ts:160-167,292-297,86-103`, `apps/worker/src/lib/baseball-moves.ts:82-85,129-144,411-412,590-593,668-671`, `apps/worker/src/lib/baseball-bid-watch-pass.ts:102-107`, `packages/connectors/fods/src/baseball.ts:168-281`
- **What's wrong:** The roster page is the one page the money needs, but a morning on which only it fails is stored as today's read. The moves run then skips, although yesterday's good read is still inside the 30-hour limit, and it does not run again that day. Worse, a bid Kyle already approved is marked failed at the send instead of waiting. The run's heartbeat is a normal "skipped", so the watchdog is quiet; "Not read: my roster" is a line on the site, not a push.
- **In practice:** A rival outbids Kyle on Sale overnight; the roster page times out at 8 AM. No raise is asked all day, the 12:30 and 4:30 passes skip, and a bid he approved the evening before is marked failed. On a 48-hour clock a lost day is half the auction.
- **Suggested fix:** Use the newest read that has the roster with a 2027 Total Payroll, inside the 30 hours, for the run and for the send's check. Count a read without the roster as failed for the desk's retry rule. Make the roster parser fail loudly when it finds no team, no money table or no player. Push once when the moves run skips for this reason.
- **Effort:** small
- **Fix risk:** A day-old roster is used for the ceiling check (already allowed up to 30 hours); a stricter parser turns a quiet wrong read into a loud missed page.

#### R-03: Nothing outside Trigger.dev tells Kyle when Trigger.dev itself has stopped
- **Fixed (Dec 22, commit 6727ab6; batch 2, merged Dec 23 in PR 296):** `scans-dispatch` leaves a heartbeat every 15 minutes and the site, which runs on Vercel, reads it: an amber chip on every page after 45 minutes without one and a red one after an hour, and `/api/cron/jobs-alive` (six daily Vercel crons) opens one non-blocking notice a day and rings the phones signed up to the app. The dispatcher closes the notice when it runs again. The push needs `CRON_SECRET` set on Vercel (SETUP §18); without it only the chip works. The push reaches the app's phones only: the site holds no Slack key.
- **Severity:** high
- **Confidence:** Verified — read `apps/worker/src/trigger/scans.ts:76-160` (the watchdog and the database-down push both run inside `scans-dispatch`); grep of `apps/web` for "heartbeat" found nothing; `apps/web/vercel.json` has no cron; the four workflows are all hand-started. The daily GM session runs outside Trigger.dev but does not check the jobs.
- **Affects:** all three leagues; cloud; live
- **Where:** `apps/worker/src/trigger/scans.ts:76-160`, `apps/worker/src/lib/watchdog.ts:150-180`, `apps/web/vercel.json`
- **What's wrong:** Every check that could notice a dead system runs on the system that would be dead. If Trigger.dev has an outage, a deploy breaks the jobs, a setting is lost or the free monthly credit runs out, every job stops and no push is sent. The site shows no "jobs have not run since ..." warning.
- **In practice:** Trigger.dev stops at 2 AM. No planner, no lineup asks, no Hawks 9:00 / 3:00 saves, no watchdog. Kyle's phone is silent, which looks the same as "nothing to do". HypeSeason gets no Approve ask in a playoff week.
- **Suggested fix:** Have `scans-dispatch` write a small heartbeat each pass, and have something off Trigger.dev read it: a red banner on the site's home page when it is older than about 45 minutes, and one free daily Vercel cron (or the page itself) that sends the push when it is over an hour old.
- **Effort:** small to medium
- **Fix risk:** A false "jobs are dead" when the database is slow; keep the threshold generous.

#### R-04: The 4 AM planner does not heal itself; a failed morning books nothing until Kyle restarts it
- **Fixed (Dec 22, commit 871b31a; batch 2, merged Dec 23 in PR 296):** `scans-dispatch` starts `daily-planner` again when it has not run by 5:15 AM PT or its newest run finished with errors: every 30 minutes, six tries a day at most, each with its own idempotency key. One push says when the day is whole again, and the watchdog's two planner warnings now say it is being retried. Starting a scheduled task by `tasks.trigger` was read from the SDK's source, not run against Trigger.dev.
- **Severity:** high
- **Confidence:** Verified — read `apps/worker/src/trigger/daily-planner.ts:31-34, 150-160`, `apps/worker/src/lib/watchdog.ts:147, 160-178`, `apps/worker/trigger.config.ts:12`; grep found no other starter of `daily-planner`. Scratch re-run: a warning at 5:30 AM on a weekday is held to 7:00 AM.
- **Affects:** HypeSeason (T-90 ask, Sunday plan, lock checks, waiver run), Hawks (9:00 / 3:00 runs) if the run never starts, Gwinnett in season; cloud; live
- **Where:** as above
- **What's wrong:** All the day's timed work is booked by one run. Correction to the raw finding: a schedule-download failure is caught inside the run, so the run "succeeds" with the error noted and the platform's second attempt never happens; the only retry is the download's own. That league's plans and lock checks are then not booked for the day. Nothing starts the planner again: the watchdog sends one push asking Kyle to restart it on Trigger.dev, and on any day but Sunday that push waits until 7 AM. A re-run is safe (it books nothing twice); it is just never made. Asking Kyle to press Run on a console also goes against his standing instruction.
- **In practice:** The NFL schedule source is down for a minute at 4 AM on a playoff game day. At 7:00 AM Kyle gets "The 4 AM planner hit an error". If he does not restart it, there is no lineup ask and no lock check that day.
- **Suggested fix:** Let `scans-dispatch` start the planner again when today's planner heartbeat is missing after about 5:15 AM or its newest one carries errors, every 30-60 minutes with a daily cap. Keep the push, worded as "retrying", and say when it recovered.
- **Effort:** small
- **Fix risk:** A permanent error (wrong season setting) would be retried all day; cap the tries and keep one push per gap.

#### R-05: Nothing counts Browserless units or warns before the 1,000 a month run out
- **Partly fixed (Dec 22, commit 4a84c67; batch 2, merged Dec 23 in PR 296):** every connection opened through `connectBrowserless` is recorded when it closes (site, seconds, units), the calendar month's sum by site is on the System page, and the dispatcher pushes once at 70% and once at 90%. CLAUDE.md's tally now says what it leaves out. Not done: skipping optional reads past 90% (which reads to drop is your choice), and the meter has not been compared with Browserless's dashboard. It counts from the deploy on, by calendar month in UTC, and misses a connection whose job died before closing it.
- **Severity:** high
- **Confidence:** Likely — grep of `apps/worker/src` and `packages` found no code that sums connections or units per month (only `baseball-bid-watch` caps its own passes, `baseball-bid-watch.ts:94`); `connectBrowserless` (`browserless.ts:15-23`) rethrows any connect error with no special case for an exhausted plan. The arithmetic is CLAUDE.md's own. Real usage is only on Browserless's dashboard.
- **Affects:** Hawks (Fantrax lineup saves, FODS reads and sends), Gwinnett (FODS), HypeSeason's cloud backup (Yahoo); cloud; live
- **Where:** CLAUDE.md "Browserless free plan: 1,000 units a month" paragraph; `apps/worker/src/lib/browserless.ts:15-23`; `docs/GLEAGUE.md:119-120`
- **What's wrong:** The repo's own tally for an offseason month is about 775 units, plus 100-170 in draft week. It counts same-day refreshes at 60-80 though their cap is 210, and it leaves out the G-League nightly read (1-2 a night), every approved send, the extra connection a FODS sign-in costs, and all of Yahoo in the cloud. Nothing measures the real figure or warns. December is worse than the tally: the Dec 17 audit (B-01) found the baseball desk had run about 15 times a day instead of once from Dec 11 to 17, which by the repo's own per-read figure is roughly 200-300 units not in any estimate.
- **In practice:** Units run out late in a month. Every Hawks plan run and lineup save then fails to open a browser until the 1st. Kyle gets a failure push per run, but nothing warned him beforehand, and HypeSeason's cloud backup stops in the same playoff week.
- **Suggested fix:** Record each connection (task, seconds) where the connect helpers already count them, show the month's sum on the system page, push once at 70% and 90%, and past 90% skip the optional reads so lineup saves keep what is left. Correct CLAUDE.md's tally.
- **Effort:** medium
- **Fix risk:** A meter that over-counts would skip reads too early; lineup saves must never be among the skipped.
- Measure: Browserless's dashboard figure for a month against the meter's sum; target within 10%.
- **Needs my confirmation:** What does the Browserless dashboard show for units used in December so far?

#### R-06: `restart-loop.cmd` cannot update the PC, so every restart puts the old code back
- **Fixed, untested on Windows (Dec 22, commit 6112fb4):** `apps/pc-executor/restart-loop.cmd` is in the repo: it stops the loop, refuses to go on with local changes to tracked files, switches to main, fast-forwards, installs, prints the commit and starts the loop through the Windows task (the one launcher; a capped restart in its own window when no task exists). It could not be run from the cloud session: its first run on the PC is the test. The old untracked script in the repo's root was patched on the PC the same evening (it now checks out main first) and can be deleted.
- **Severity:** medium
- **Confidence:** Verified for the script (the lead read it on the PC: kill node, `git stash`, `git pull --ff-only origin main`, `pnpm install`, start the loop, `pause`) and for git's rule; Likely for "fails every time" (29e4c207 is not in main's history as far as this clone shows, so a fast-forward to main is impossible).
- **Affects:** HypeSeason; Yahoo; PC loop; live
- **Where:** `C:\Users\Stack\fantasy-autopilot\restart-loop.cmd` (untracked, not in the repo); docs/SETUP.md:216-234; nothing in apps/pc-executor starts, restarts or updates the loop
- **What's wrong:** the script pulls main while a session branch with its own local commit is checked out, so the pull fails and the branch stays where it is. `git stash` runs first and is never undone. The loop then starts on the old code with nothing saying so. After the loop exits, the window waits at `pause`; nothing restarts it. Correction to the raw file: the "128 behind" and "29 behind" entries are not evidence the script failed; on Dec 1 the PC was on `main` (docs/history/sessions-2026-12.md:2333), where the script works. The checkout moved to the session branch on Dec 6 for the G-League rating study, and the script has been unable to update since.
- **In practice:** Kyle double-clicks the script after a merge that fixes a Yahoo bug, sees the loop start and believes the PC is current.
- **Suggested fix:** put the script in the repo. It should check out main, stop with a clear message if the tree is not clean or the pull fails, print the commit it is about to run, and restart the loop after an exit with a short wait. Pick one launcher (this script or the Windows task).
- **Effort:** small
- **Fix risk:** an auto-restart that spins on a permanent error; cap the restarts.
- Why lower: by itself it causes no wrong move; its harm is counted in finding 1. Fix the two together.

#### R-07: No push tells Kyle that the PC loop is dead or stuck while the cloud setting is `run`
- **Fixed (Dec 22, commit d856ed7):** the watchdog raises one warning per quiet stretch when no executor pass is on record for three hours on a day the planner booked a plan run or lock check for the league, whatever the cloud setting, with the code the loop last said it runs. Tests in `apps/worker/test/watchdog.test.ts`.
- **Severity:** medium
- **Confidence:** Verified by reading — the watchdog's only PC-related check is "no roster import in 24 hours", which the cloud's reads satisfy; `executorOffLine` is silenced by the cloud flag; the PC pushes only move outcomes. Added: the site's System page does show the last pass time (apps/web/app/system/page.tsx), so the gap is the missing push, not missing data.
- **Affects:** HypeSeason; PC loop; watchdog and lock check; live
- **Where:** apps/pc-executor/src/main.ts:134-145; apps/worker/src/lib/lock-check.ts:76-82; apps/worker/src/lib/watchdog.ts:269-290
- **What's wrong:** a loop that exited, cannot open its browser, or meets a Yahoo block page on every pass is silent outside its own console window. With the cloud on, the two places that would mention a stale PC stay quiet by design. The cloud is slower (finding 3) and spends Browserless units on every save.
- **In practice:** the PC reboots for a Windows update Saturday night. Sunday's saves go through the cloud up to 10 minutes late, or not at all near a lock, and nobody knows why.
- **Suggested fix:** a watchdog check on the lease's last pass time for Yahoo leagues during the NFL season: no PC pass for some hours on a game day is one warning push, whatever the cloud setting. Add the PC's commit to it (finding 1).
- **Effort:** small
- **Fix risk:** a false warning when Kyle turns the PC off on purpose; send it once per stretch.

#### R-08: The lineup run dies if any one of six data files fails to download, including two it barely needs
- **Fixed (Dec 22, PR 293, merged Dec 23 in PR 296; reported by the batch 3 thread):** a failed download of the NBA schedule or rosters no longer ends the run: the database's newest copy (kept 3 days) stands in, and is named in the plan and on the stale-sources notice. Box scores, and having no injury data at all, still stop the run.
- **Severity:** medium
- **Confidence:** Verified — read `loadHawksSources` (six downloads in a row, no try around any) and `fetchBytes` (no retry, no stored copy); the cache is the run's own temporary disk.
- **Affects:** Hawks; cloud; live
- **Where:** `apps/worker/src/lib/hawks.ts:494-509`; `packages/ingest/src/nba/parquet.ts:71-85`; `apps/worker/src/trigger/hawks-daily.ts:228`
- **What's wrong:** The schedule, rosters, two box-score files, the daily injury file and the depth chart are fetched one after another, and one failure ends the run. The depth chart is only a fallback for players with no games, and the daily injury file is replaced by ESPN's live list a few lines later, yet either being down stops the plan. The failure comes after the Fantrax read, so a Browserless unit is already spent, and the retry spends another.
- **In practice:** The file host has a bad afternoon. The 3 PM and pre-tip runs both fail. Kyle gets the watchdog's "did not finish" alert instead of a lineup, and the 9 AM lineup stands.
- **Suggested fix:** Make the depth chart and the daily injury file optional with a note, keep the last good schedule and rosters in the database as a fallback, and download the files before opening the Fantrax browser.
- **Effort:** medium
- **Fix risk:** Planning on an older schedule copy on the rare day a game moved; show the copy's age.

#### R-09: The pickups and G-League bid plans use My Team's last read whatever its age
- **Fixed (Dec 22, PR 292, merged Dec 22; reported by the batch 4 thread):** if My Team is over 2 days old, no new bid, swap, drop, switch or pickup offer is planned; raises on approved bids still go.
- **Severity:** medium
- **Confidence:** Verified by reading: `planPickupRun` checks the age of the pool read only; `planGleagueRun` takes the newest My Team with no limit; only the drop check has the 48-hour limit.
- **Affects:** Hawks; FODS; cloud; `fa_offer` (roster spots, payroll under apron #1) and new `gleague_bid` rows; live; each behind Approve
- **Where:** `apps/worker/src/lib/hawks-pickups.ts:204-210`, `apps/worker/src/lib/hawks-gleague.ts:317-320`
- **What's wrong:** "A full roster means no offer" and "under apron #1" are judged on a My Team snapshot that may be days old; a short My Team keeps the last good read by design, so a fresh pool beside an old My Team is a normal state. Nothing in the ask says how old the roster is.
- **In practice:** Kyle makes a trade on Monday that fills the roster; My Team's reads fail Tuesday and Wednesday; Wednesday night's offer is planned on Sunday's 14 of 15 and Sunday's payroll and reaches his to-do as legal.
- **Suggested fix:** Plan no offer and no new G-League bid when My Team is older than about 36-48 hours, with the reason in the log and one push, as the drop check does.
- **Effort:** small
- **Fix risk:** No offers during a FODS read outage, which is the intent.

#### R-10: A morning that proposes nothing because FODS could not be read looks exactly like a quiet morning
- **Fixed (Dec 22, commit 20f6970; batch 2, merged Dec 23 in PR 296):** the moves run judges its own market read: every target unread, more than half unread, the pending-bids page missed, or no target found three mornings in a row while AAA has live auctions raises one non-blocking notice with one push a day, closed by a later good read. More than half unread leaves the plan incomplete, so the day's two retries run (2-4 Browserless units on a bad morning). `baseball-rivals` and `baseball-bid-watch` are still not watched feeds.
- **Severity:** medium
- **Confidence:** Verified — grep: `readError` is set at `baseball-moves.ts:235` and used nowhere else in the worker or the site outside the planner's waiting line; the plan is saved `complete: true` whatever the market read held; the watchdog's feed list has `baseball-desk`, `baseball-moves`, `baseball-news`, `baseball-slack` and not `baseball-rivals` or `baseball-bid-watch`.
- **Affects:** Gwinnett; FODS; cloud; the site; live
- **Where:** `apps/worker/src/lib/baseball-moves.ts:204-239,470-518`, `packages/planner/src/mlb/offseason-moves.ts:406-413`, `apps/worker/src/lib/watchdog.ts:53-57`
- **What's wrong:** When every target comes back unread or not found, the run ends "done", the heartbeat is healthy, and there is no push and no exception. Only the site's waiting list says "FODS could not be read for him today". A complete plan also ends the day's retries. The Dec 16-22 outage (no target found for six days) was silent for this reason and still would be.
- **In practice:** FODS's free-agent search changes again; for days the targets marked "now" get no bid, and Kyle sees no push, as on any quiet morning.
- **Suggested fix:** Raise one non-blocking exception with a push when all targets fail to read, when the pending page was missed, or when no target has been found for several mornings while AAA has live auctions. Leave the plan incomplete when more than half the targets failed, so the retries run.
- **Effort:** small
- **Fix risk:** One or two more Browserless units on a bad morning; a false alarm before free agency opens unless it is keyed on live auctions.

#### R-11: The Hawks executor's scheduled fallback only runs 9:00 AM-7:45 PM
- **Fixed (Dec 22, commit 5a0c402; batch 2, merged Dec 23 in PR 296):** `scans-dispatch` starts the Hawks executor's own pass for a Hawks or Gwinnett move that has been approved for five minutes before 9 AM or after 8 PM PT, once per quarter hour. Slack sends are left to their own quiet hours; FODS bids and offers you approved in the evening now go out that evening.
- **Severity:** medium
- **Confidence:** Verified — `apps/worker/src/trigger/hawks-execute.ts:505` (`*/15 9-19`), `apps/worker/src/lib/auto.ts:31-40` (a failed start is only a warning), `scans.ts:133-141` (the round-the-clock sweep restarts waiting reads only). Scratch re-run: on Dec 25 2026 with a 9:00 AM tip the early run is booked for 8:30 AM. `hawks-slack` runs 6 AM-11 PM and can record an auto raise outside the executor's hours.
- **Affects:** Hawks (Fantrax lineup saves, FODS G-League bids and offers), Gwinnett (FODS bids, pitches); cloud; live
- **Where:** as above, plus `apps/web/lib/wake.ts`
- **What's wrong:** When the "run it now" start fails, the code relies on the next scheduled pass. Before 9 AM and after 7:45 PM there is none. Two real cases: an early tip-off day (the 8:30 AM plan submits the lineup, the start fails, the first pass is after 9:00 when the early game is locked), and an evening Approve whose wake-up fails (the move waits until 9 AM).
- **In practice:** Christmas morning, Trigger.dev hiccups once at 8:30 AM. The Hawks' lineup for the early game is not saved and nothing says so until after the tip.
- **Suggested fix:** In `scans-dispatch`, start the executor when a Hawks or Gwinnett row has been approved for more than a few minutes and no executor run is in flight. Or widen the schedule to about 6 AM-11 PM on the smallest machine.
- **Effort:** small
- **Fix risk:** FODS and Slack sends could then go out late at night; check each section honours the quiet hours first.

#### R-12: MLB injured-list moves are seen only in a two-day window on game-day mornings
- **Fixed (Dec 22, PR 295, merged Dec 23 in PR 296; reported by the batch 8 thread):** IL moves come from where MLB has each player (60-day from D60), not a two-day window.
- **Severity:** medium
- **Confidence:** Verified — the transactions URL is yesterday-to-today (`apps/worker/src/lib/gwinnett.ts:436,450`); the run returns before using them on a day with no games (`:458`); `proposeIlMoves` runs only `if (counts && events.length)` with `ilStates(events)` (`:559`); the level read feeds call-ups only (`:560`).
- **Affects:** Gwinnett; FODS; cloud; dormant until Mar 24 2027
- **Where:** `apps/worker/src/lib/gwinnett.ts:436-463`, `:559`; `packages/planner/src/mlb/pickups.ts:268-285`
- **What's wrong:** An IL placement is proposed only if it appears in yesterday's or today's MLB transactions on a morning whose run got that far. Placements before Opening Day, during the All-Star break, or on a morning the run failed are never picked up later.
- **In practice:** A player who opens the season on the IL is never offered for FODS's IL and holds a 26-man spot until Kyle notices.
- **Suggested fix:** Work out the standing state each morning from where MLB has each player (on the IL but active on FODS → IL move; the reverse → activation), using transactions only for the IL length.
- **Effort:** small to medium
- **Fix risk:** The IL length is not in the level read; a default must be stated in the push.

#### R-13: A T-90 that fires late starts at the same moment as the Yahoo read meant to precede it
- **Fixed (Dec 22, commit aadb851):** the planner starts the cloud reads before the plan runs, and a late plan run starts four minutes after its read (never within 20 minutes of the kickoff; at once when the cloud may not read). Tests in `apps/worker/test/bookings.test.ts`.
- **Severity:** low
- **Confidence:** Verified by reading — a late booking has `at = now`; the read's time is `max(now, at − 15 min) = now`; the planner triggers plans first and reads last, neither delayed.
- **Affects:** HypeSeason; cloud; only days when the 4 AM planner runs after a T-90 was due
- **Where:** apps/worker/src/lib/bookings.ts:103-106, :166-173; apps/worker/src/trigger/daily-planner.ts:193-219
- **What's wrong:** the one plan run with no time to spare uses the roster read from before.
- **In practice:** an early kickoff's plan runs on rosters up to 36 hours old.
- **Suggested fix:** for a late booking, trigger the read first and delay the plan a few minutes.
- **Effort:** small
- **Fix risk:** a few minutes less for Kyle to approve.

#### R-14: The single pre-tip run can be timed off a player who cannot start
- **Fixed (Dec 22, PR 293, merged Dec 23 in PR 296; reported by the batch 3 thread):** the pre-tip run is timed off the first player who could start, and the day's one booking is rebooked under the same key, never a second run. Not built: the optional second late check.
- **Severity:** low
- **Confidence:** Verified — read `hawksPreTipBooking` and its caller; `day.players` includes IR and ruled-out players, each with a tip-off.
- **Affects:** Hawks; Fantrax; cloud; live
- **Where:** `apps/worker/src/lib/bookings.ts:203-212`; `apps/worker/src/trigger/hawks-daily.ts:309`
- **What's wrong:** The one extra run is booked 30 minutes before the first tip-off among all of his non-G-League players, including players on IR and players ruled out. So it can be spent before a game nobody startable is in, and the games of the players who can start get no late check.
- **In practice:** An IR player's team tips at 12:30 PM PT. The pre-tip run fires at noon. His real starters tip at 4:00 PM and only the 3:00 PM run looks at them; a 3:40 PM scratch is missed.
- **Suggested fix:** Take the first tip-off among players who could start (not on IR, not ruled out).
- **Effort:** small
- **Fix risk:** None beyond moving the run's time.
- **Needs my confirmation:** Do you want a second late check (about 10-20 Browserless units a month) on nights when a starter is questionable and plays in a late game? Today a 7:30 PM PT starter is decided on the 3:30 PM picture.

#### R-15: The plan run opens its browser outside the one-at-a-time slot the other jobs share
- **Covered by R-01 (Dec 22; batch 2):** a plan run whose browser connection is refused now runs again after 5 minutes and says so, which is this finding's fix by another route. The plan run stays outside the shared slot.
- **Severity:** low
- **Confidence:** Likely — verified by reading that `hawks-daily` has no concurrency setting while the reads, the desk and the executor share one slot and `yahoo-cloud` has its own; `connectBrowserless` has no retry. How many browsers the Browserless free plan allows at once is not in the repo (a code comment says two). Keeping the plan run out of the slot looks deliberate, so it starts on time.
- **Affects:** Hawks; Fantrax; cloud
- **Where:** `apps/worker/src/trigger/hawks-daily.ts:526-533`, `:147`, `:236`; `apps/worker/src/trigger/hawks-execute.ts:276`; `apps/worker/src/trigger/yahoo-cloud.ts:43`
- **What's wrong:** At 9:00 AM PT the plan run can open a browser while the baseball desk or a long read holds one and a Yahoo cloud pass holds another. A refused connection skips the plan run, with the quiet behaviour of R-fantrax-exec-2.
- **In practice:** A 9 AM plan lost to a collision, next try at 3 PM.
- **Suggested fix:** Retry the first connect once after a short wait. Do not move the plan run into the shared slot, or it would queue behind long reads.
- **Effort:** small
- **Fix risk:** A few seconds' wait in the plan run.
- **Needs my confirmation:** How many browsers at once does your Browserless plan allow (the account page shows it)?

#### R-16: The end-game pass is skipped whenever it falls before that day's morning run
- **Fixed (Dec 22, PR 294, merged Dec 23 in PR 296; reported by the batch 5 thread):** an end-game pass before the morning run uses the newest plan inside 30 hours.
- **Severity:** low
- **Confidence:** Verified by reading: every pass, a booked end-game pass included, returns "the morning's moves run comes first" when today's plan is not saved; the booking is at the first end minus the set hours, at any hour of the day.
- **Affects:** Gwinnett; FODS; cloud (`baseball-bid-watch` booked run); live
- **Where:** `apps/worker/src/lib/baseball-bid-watch-pass.ts:102-103`, `packages/planner/src/mlb/bid-watch.ts:588-598`
- **What's wrong:** An auction that ends in the morning has its last look between midnight and about 9:15 AM, before the day's plan exists, so the pass skips. On the 48-hour clock a rival's bid restarts the clock and the morning run still sees it; with a fixed close in the morning it would not.
- **In practice:** A late bid on a target whose auction ends at 9 AM PT is not answered.
- **Suggested fix:** Let an end-game pass use the newest plan inside 30 hours (yesterday's), as the send's ceiling check already does.
- **Effort:** small
- **Fix risk:** A pass on yesterday's market; the pending page it reads is fresh either way.

#### R-17: Nothing compares the ladder in the database with `leagues/leagues.json`
- **Fixed (Dec 22, commit db184e5; batch 9, merged Dec 23 in PR 296):** each morning the planner compares the move levels in `leagues/leagues.json` with the stored ones (a level set on the site is skipped) and raises one notice that holds nothing, closed by itself; `pnpm db:seed --check` prints the same and writes nothing.
- **Severity:** low
- **Confidence:** Verified — read `tools/db-seed.ts:52-71`, `packages/db/src/preferences.ts:160-185`; grep found no job, tool or page that compares file and database; production's stored ladder compared with the file line by line.
- **Affects:** all three leagues; cloud jobs, PC loop and site; live mechanism, no drift today
- **Where:** `tools/db-seed.ts:52, 66-71`, `packages/db/src/preferences.ts:172-176`, `apps/web/lib/decide.ts:47`
- **What's wrong:** The executors obey the ladder stored in the database. The file only reaches it when Set up database or the seed tool runs. If a merge changes a level and that step is skipped, the feature quietly falls back to "by hand" and the Approve button answers "not on the ladder"; nothing says the file and the database differ. The other direction: a move kind removed from the file keeps its stored level. It happened once (hawks `league_message`, recorded in the handoff) and is in step now.
- **In practice:** A new feature is merged and deployed but the seed is not run. Kyle's pushes arrive as by-hand to-dos while the handoff says the feature is live.
- **Suggested fix:** Have the daily planner compare each league's two ladder blocks in the file with the stored ones (skipping site-edited kinds) and raise one non-blocking warning naming each kind and both levels. Add a check-only mode to the seed tool.
- **Effort:** small
- **Fix risk:** Site-edited levels differ on purpose; the check must skip them or it rings daily.

#### R-18: A push that every channel refuses is recorded and never sent again
- **Fixed (Dec 22, commit 5061030; batch 2, merged Dec 23 in PR 296):** the 15-minute sweep that releases held pushes also takes a ring-now push that was recorded with an error and never sent, from 5 minutes to 3 hours old, with the same claim and the same check that a decision is still open. The Slack DM gets one retry when its request got no answer at all (never after a timeout).
- **Severity:** low
- **Confidence:** Verified — `packages/db/src/notifications.ts:245-262` (the error is noted and thrown), `:273-280` (only held rows are retried), `packages/notify/src/slack.ts:76-104` (one retry, for a rate limit only), `packages/notify/src/push.ts:70` (it throws only when no channel delivered); production has 1 push subscription.
- **Affects:** all leagues; cloud; live
- **Where:** as above
- **What's wrong:** A push held for the quiet hours is retried every 15 minutes for two days. A push meant to ring now gets one try. If every channel fails in that minute, nothing looks at it again; it stays in the site's inbox only. With two channels this needs both to fail at once.
- **In practice:** Slack and Apple's push service both have trouble at 9:02 AM. The "Approve this G-League bid" push does not ring; the ask is on the to-do but the auction ends that evening.
- **Suggested fix:** Extend the 15-minute sweep to ring-now pushes from the last few hours that were never sent, with the same claim and the same "already decided" check. Give the Slack send one retry on a network error.
- **Effort:** small
- **Fix risk:** A double ring if a send worked but its note failed; the held-push pattern already handles that.

#### R-19: The lock check, HypeSeason's pre-lock reminder, is itself unwatched
- **Fixed (Dec 22, commit d69eb50; batch 2, merged Dec 23 in PR 296):** the lock check records a heartbeat under its booking's name and is a watched run with a five-minute grace, so one that did not finish is told at the next quarter hour, before the kickoff. The scheduled `hawks-execute` pass still leaves no heartbeat; `scans-dispatch` does (R-03). On the day of the deploy a check booked by the old code may be reported once as not finished.
- **Severity:** low
- **Confidence:** Verified — `apps/worker/src/lib/watchdog.ts:36` (the watched list has `plan-and-alert`, `hawks-daily`, `gwinnett-lineup` only), `apps/worker/src/trigger/lock-check.ts:28-31` (no heartbeat, two attempts).
- **Affects:** HypeSeason; cloud; live
- **Where:** as above
- **What's wrong:** The checks at 30 and 10 minutes before kickoff re-ask Kyle when the first ask was missed. They report a database outage themselves, but any other failure is told to nobody. The scheduled `hawks-execute` pass and `scans-dispatch` leave no heartbeat either.
- **In practice:** The T-90 ask goes out while Kyle is busy; both lock checks fail on a bad deploy. No reminder, and the lineup locks unapproved.
- **Suggested fix:** Record a heartbeat in the lock check and add it to the watched list with its own short grace, so the warning lands before kickoff.
- **Effort:** small
- **Fix risk:** The watchdog's 30-minute grace is longer than the lock check's lead; it needs a shorter one.

#### R-20: NFL bookings do not stop when the fantasy season ends
- **Fixed (Dec 22, commit c9d13cd):** the planner reads the last playoff week from the league's ruleset, books nothing once the NFL week is past it and tells you once that the season is over. A ruleset without playoff weeks books as before. An elimination before the last playoff week is not detected. Tests in `apps/worker/test/bookings.test.ts`.
- **Severity:** low
- **Confidence:** Verified — scratch re-run: a "Waiver run" is booked for Tue Jan 5 2027 and a Sunday plan and T-90 for Jan 10, all for week 18; `leagues/hypeseason/ruleset.v1.json:123-126` says the playoffs are weeks 15-17; `apps/worker/src/lib/bookings.ts:37-41` reads only the NFL schedule.
- **Affects:** HypeSeason; cloud; live from Jan 5 2027
- **Where:** as above
- **What's wrong:** After the championship week (or an elimination) the planner keeps booking plan runs, lock checks and the waiver run through NFL week 18. The asks still go out with Approve buttons.
- **In practice:** Jan 5 2027: "Waiver claims tonight" with Approve, a week after the title game.
- **Suggested fix:** Skip NFL bookings when the upcoming week is past the ruleset's last playoff week, and say once that the season is over.
- **Effort:** small
- **Fix risk:** A league whose ruleset has no playoff weeks must keep today's behaviour.

#### R-21: Time-critical delayed runs carry no expiry, so one that starts late acts as if on time
- **Partly fixed (Dec 22, commit 4745177; batch 2, merged Dec 23 in PR 296):** the planner gives each T-90 run and lock check a Trigger.dev `ttl` that ends at its kickoff (the ttl counts from the end of the delay, per Trigger.dev's docs; not run against Trigger.dev), and a lock check that starts after the lock returns quietly. The Hawks' pre-tip run and the 8:30 plans keep no expiry: started late, they still help the later games.
- **Severity:** low
- **Confidence:** Likely — grep found no `ttl` on any booking in `daily-planner.ts` or `hawks-daily.ts`; `apps/worker/src/lib/lock-check.ts:92` floors the minutes at 1. Not run against Trigger.dev. One thing that limits the harm: the lock check's buttons expire at the lock (`apps/worker/src/trigger/lock-check.ts:64-65`), and the executors refuse started games, so a late run misleads but saves nothing wrong.
- **Affects:** HypeSeason, Hawks; cloud; live
- **Where:** as above
- **What's wrong:** After a platform delay, a T-90, lock check or pre-tip run fires whenever it can. A final lock check that starts after kickoff says "1 minutes to lock: still waiting for your Approve" for a slot that has locked.
- **In practice:** A 40-minute platform delay on a Sunday; at 10:20 AM Kyle gets "1 minutes to lock" for the 10:00 games.
- **Suggested fix:** Give each delayed run an expiry at its event, and have the lock check say "the slot has locked" or stay quiet once the lock has passed.
- **Effort:** small
- **Fix risk:** An expired run leaves no heartbeat, so the watchdog reports "did not finish", which is the right message.

#### R-22: A time-out before the post closes the row for good as "Slack refused it"
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** the DM is opened before the send is claimed.
- **Severity:** low
- **Confidence:** Verified by reading: opening the DM (`conversations.open`) is outside the "no answer" handling that protects the post itself, so a time-out or a "slow down" answer there lands in the catch that closes the row as failed. The note "nothing sent" is true; the cost is that the approval is spent.
- **Affects:** Gwinnett above all (every pitch opens the DM by user id), Hawks when the recipient is a user id; cloud sender; live
- **Where:** `packages/connectors/slack/src/sender.ts:143-146`, `:104`; `apps/worker/src/lib/pitch-send.ts:302-307`
- **What's wrong:** If Slack is slow at the step that only opens the DM, nothing has been posted and trying again would be safe, but the move is closed as failed for good.
- **In practice:** A 20-second Slack hiccup at the moment of Kyle's tap costs the pitch; he is told, but has to send it by hand, and for Gwinnett that offer is not tried again.
- **Suggested fix:** Open the DM before the "sending" claim is written; on no answer or a "slow down" reply leave the row approved for the next pass. Keep never-retry for the post itself.
- **Effort:** small
- **Fix risk:** None for duplicates as long as the claim is still written before the post.

#### R-23: The baseball season dates are one hard-coded year and nothing says when they run out
- **Fixed (Dec 22, PR 295, merged Dec 23 in PR 296; reported by the batch 8 thread):** from Feb 1 the news watch's morning read checks MLB's season dates (moved, or the config run out); one push, at most weekly.
- **Severity:** low
- **Confidence:** Likely — `leagues/baseball/lineups.json` has season 2027 and Mar 24 to Sep 26 2027; `gwinnettMorningBooking` returns nothing outside those dates with no log (`apps/worker/src/lib/gwinnett.ts:171-174`); grep found no reminder tied to the end date. Related to the Dec 17 audit's H-02 (the Python side's 2027 constants), which was left partly open.
- **Affects:** Gwinnett; cloud; dormant
- **Where:** `leagues/baseball/lineups.json`; `apps/worker/src/lib/gwinnett.ts:136-144`, `:171-174`
- **What's wrong:** After Sep 26 2027 nothing runs, which is right, but in 2028 nothing runs either and nothing says so. The Opening Day check only runs in the 7 days before the configured date, so a date moved by more than a week is never noticed.
- **In practice:** Opening Day 2028 passes with no lineup run and no alert.
- **Suggested fix:** A calendar item or watchdog line from Feb 1 once today is past the configured end; run the Opening Day comparison in the desk's morning read from Feb 1.
- **Effort:** small
- **Fix risk:** None.

### B: Bugs

#### B-01: A G-League bid whose post got no answer is reported as "FODS refused the bid", nothing sent
- **Fixed (Dec 22, PR 292, merged Dec 22; reported by the batch 4 thread):** a bid post with no answer is marked sent but unverified (an exception, never re-sent), not "refused".
- **Severity:** medium
- **Confidence:** Verified by reading `placeGleagueBid`: a thrown post becomes `{"error":"no answer: ..."}`, the reason becomes "FODS refused the bid: no answer: ...", and `posted` is false. The worker raises its "sent but not confirmed" exception only when `posted` is true. Not run (needs a browser stub).
- **Affects:** Hawks; FODS; cloud executor; pushes; live
- **Where:** `packages/connectors/fods/src/gleague.ts:203-224`, `apps/worker/src/lib/hawks-gleague.ts:578-580,680`
- **What's wrong:** The code's own comment says the bid "may have left". If the re-read then does not show the Hawks leading at exactly that amount (outbid meanwhile, the re-read failed, FODS slow), the result says FODS refused and that nothing changed. The waive, the offer and the two-way switch all report this case as "sent, unverified"; the bid is the odd one out.
- **In practice:** The 15-second timeout fires while FODS did take the bid. Kyle reads "bid not made. Nothing was changed on FODS", while money is committed there. The row says failed, no exception points him to FODS, and finding 3's quiet then stops raises on that player.
- **Suggested fix:** Mark a post with no answer as sent and unverified, as the waive does, and let the worker raise its non-blocking exception. Only FODS's own error message is a refusal.
- **Effort:** small
- **Fix risk:** One more exception row on a real timeout.

#### B-02: Every plan and push says "(GTD at half)" but that is no longer the rule
- **Fixed (Dec 22, PR 293, merged Dec 23 in PR 296; reported by the batch 3 thread):** the plan's line for a tagged player gives his real chance to play and its source, not "GTD at half".
- **Severity:** low
- **Confidence:** Verified — read `apps/worker/src/lib/hawks.ts:787` against `packages/planner/src/nba/expected.ts:28-43`.
- **Affects:** Hawks; pushes and the site's plan text; live
- **Where:** `apps/worker/src/lib/hawks.ts:787`, `:121` (the comment "GTD half")
- **What's wrong:** The text Kyle reads to judge a save states a rule the code replaced. A "questionable" player is counted at 0.56 and a "doubtful" one at 0.03, both described as half.
- **In practice:** Kyle sees a game-time starter benched for a much weaker player and "(GTD at half)" does not explain it.
- **Suggested fix:** Print the factor used in the player's note and drop the fixed phrase.
- **Effort:** small
- **Fix risk:** None.

#### B-03: If Fantrax answers the roster read with another team, the run still plans and records moves from that team's roster
- **Fixed (Dec 22, PR 293, merged Dec 23 in PR 296; reported by the batch 3 thread):** a plan read that answers another team stops the run before anything is planned or recorded, with one notice; the next right read closes it.
- **Severity:** low
- **Confidence:** Verified — read `hawks-daily.ts:166-175` (only the opponents are corrected) and `:256` (the plan uses the read as is). No bad write is possible: the executor passes the registered team and `setLineup` refuses another team's read (`lineup.ts:155-161`).
- **Affects:** Hawks; Fantrax; cloud and site
- **Where:** `apps/worker/src/trigger/hawks-daily.ts:166-175,256,307,356-375`
- **What's wrong:** The run detects the wrong team but only fixes the opponent lookup. The plan, the recorded moves and the site's Hawks card are still built from the wrong team. The executor then fails the row, and each later run reopens and fails it again.
- **In practice:** Kyle gets a "lineup not saved" push per run and a Hawks page showing someone else's players, instead of one clear stop.
- **Suggested fix:** When the read is not the registered team, stop before planning, raise one notice with a push and record nothing.
- **Effort:** small
- **Fix risk:** None on Fantrax.

#### B-04: An unexpected error in the lineup step aborts everything else the executor pass does
- **Fixed (Dec 22, PR 293, merged Dec 23 in PR 296; reported by the batch 3 thread):** an unexpected error in the executor's lineup step is logged and said once, and the other steps still run; a `FANTRAX_COOKIE` with no `name=value` pair is the sign-in stop, worded for a bad paste.
- **Severity:** low
- **Confidence:** Verified — read `hawks-execute.ts:309` (the lineup step is the only section without its own try/catch; the G-League, pickup, Gwinnett and Slack sections each have one), `:187-188` (unknown errors are rethrown) and `browser-transport.ts:121-122` (a cookie that parses to nothing throws a plain error).
- **Affects:** Hawks and Gwinnett; cloud (`hawks-execute`)
- **Where:** `apps/worker/src/trigger/hawks-execute.ts:309`, `:179-189`; `packages/connectors/fantrax/src/browser-transport.ts:121-122`
- **What's wrong:** While a Hawks lineup is approved and waiting, an unexpected error (a database error, a badly pasted cookie) ends the pass before the G-League moves, pickups, Gwinnett's moves and approved Slack sends. The row stays approved, so each 15-minute pass fails at the same place until the day ends.
- **In practice:** A bad cookie paste while a lineup waits stops approved bids and pitches for the rest of the day, with only failed runs in Trigger.dev to show for it.
- **Suggested fix:** Wrap the lineup step like the others (log, raise one notice, carry on), and treat an unparseable cookie as a missing cookie so it raises the sign-in stop.
- **Effort:** small
- **Fix risk:** A swallowed error must still be told; raise the notice in the catch.

#### B-05: The offseason autopilot's doc describes a bid list and tender counts that are no longer the plan
- **Fixed (Dec 22, PR 294, merged Dec 23 in PR 296; reported by the batch 5 thread):** the doc points at `offseason-moves.json`; the stretch note names the $274M ceiling.
- **Severity:** low
- **Confidence:** Verified — `docs/BASEBALL-OFFSEASON-AUTOPILOT.md:20,26,63` ("Sale 2y $16.53M and Arozarena 5y $11.69M now; Happ, Bednar, Hernandez and Civale ..."; "tender 7, non-tender 11"; "5 × 18.27 × 1.2 = 109.62") against `leagues/baseball/offseason-moves.json` (Sale 2y $14.74M; Arozarena an "answer" at $9.10M; Bohm a primary; no Hernandez or Civale; 11 tenders, 7 non-tenders). `bid-watch.json`'s `decided` quotes the card's "$264M" beside a note that says $274M; the code uses $274M.
- **Affects:** docs only
- **Where:** `docs/BASEBALL-OFFSEASON-AUTOPILOT.md:20,26,63`, `leagues/baseball/bid-watch.json:16-18`
- **What's wrong:** A new chat reading the doc would describe the wrong targets and prices to Kyle.
- **In practice:** A wrong answer in chat, never a wrong bid.
- **Suggested fix:** Have the doc point at the file for the list instead of repeating it.
- **Effort:** small
- **Fix risk:** None.

#### B-06: The database's lifecycle guard covers updates only; a row can be inserted in any status
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** migration 0022: the database refuses a move inserted in any status but proposed, or with a platform reference.
- **Severity:** low
- **Confidence:** Verified — both triggers on `actions` are `BEFORE UPDATE` (`packages/db/drizzle/0001_append_only_events.sql:24-26`, `0012_ledger_lifecycle_guard.sql:34-36`); the only INSERT trigger is on `action_events` (`0012:57`). Scratch check 1 re-run: a direct insert as `confirmed` with no platform reference was accepted.
- **Affects:** every league; only hand-typed SQL (the code always inserts `proposed`)
- **Where:** as above
- **What's wrong:** The guard that stops a status from skipping steps, and stops "confirmed" without what the platform showed, works when a row is changed, not when one is created. No code creates a row in a later status. Since Dec 21 a session asks Kyle before any write statement, which lowers the chance further.
- **In practice:** A repair statement typed during an incident inserts a row as confirmed, leaving a confirmed move with no platform reference and no history.
- **Suggested fix:** Add an insert guard in a new migration: a new row must be `proposed` with no platform reference.
- **Effort:** small
- **Fix risk:** Test fixtures that insert rows in a later status would have to go through the ledger functions.

#### B-07: Gwinnett's Settings ladder cannot be saved: every change is refused as "not on the ladder"
- **Fixed (Dec 22, PR 294, merged Dec 23 in PR 296; reported by the batch 5 thread):** `updateLadder` saves the league's own list (`ladderTypesFor`), read under the row lock, still up to Approve.
- **Severity:** low
- **Confidence:** Verified by reading: the Settings page shows `fa_bid`, `tender`, `restructure` for a baseball league (`ladderTypes("mlb")`), and `updateLadder` refuses any type outside the six NFL ones before it touches the database. The only test checks the list shown, not a save. Pause on the same page does not go through this check, so it works.
- **Affects:** Gwinnett; the site's Settings page; live (offseason bids are running)
- **Where:** `apps/web/lib/ladder-form.ts:12-17`, `apps/web/app/l/[league]/settings/actions.ts:53-63`, `packages/db/src/site-settings.ts:19`, `:68-73`
- **What's wrong:** The page offers Kyle three baseball move types to turn off or back to Approve, but the layer that saves them only knows the football list, so every save is refused.
- **In practice:** Kyle sets "Free-agent bid" to off, taps Save, and reads "fa bid is not on the ladder: trades and cap moves are always yours". Nothing changed.
- **Suggested fix:** Let the save accept the league's own list for its sport, with a test that saves one baseball type; or remove the three selects and point to Pause.
- **Effort:** small
- **Fix risk:** The wider list must keep the rule that the site can never raise a type to automatic.

### S: Security

#### S-01: The draft-room read opens FODS with the stored login but without the sign-in hold or the kept session
- **Fixed (Dec 22, PR 294, merged Dec 23 in PR 296; reported by the batch 5 thread):** the draft read uses `fodsSessionState`, and a sign-in stop goes through `noteFodsSignIn`: one exception, one push, never typed again.
- **Severity:** medium
- **Confidence:** Verified — grep of every `openFods(` call in `apps/worker/src`: all pass the session state except `trigger/baseball-draft.ts:37`. Read `openFods` (no state: the kept session is not loaded, the login is always handed to the browser, nothing is saved) and `runBaseballDraft`'s catch (a failure is stored as a snapshot; it never goes through `noteFodsSignIn`; it pushes only when the room was open).
- **Affects:** Kyle's one stored password (FODS, both leagues); cloud; `baseball-draft` live reads (one an evening now; hourly, and every 15 minutes near his pick, once the room opens). Partial hold of audit R-05 / O-04.
- **Where:** `apps/worker/src/trigger/baseball-draft.ts:37`, `apps/worker/src/lib/hawks-reads.ts:48-60`, `apps/worker/src/lib/baseball-draft.ts:236-256`
- **What's wrong:** The rule "typed once per run, a refused login remembered" does not hold for this one task. With a stale cookie it types the stored login on every read, because the session the other jobs kept is not used. After FODS has refused the login and every other job has stopped typing it, this one still does.
- **In practice:** Draft week after a changed FODS password: up to about 24 sign-in attempts a day from cloud addresses against the one site with a stored password, the lockout risk R-05 was fixed to remove. Kyle sees only "the draft room could not be read", or nothing while the room is closed.
- **Suggested fix:** Pass the same session state the other callers pass, and send a sign-in error through `noteFodsSignIn`.
- **Effort:** small
- **Fix risk:** The draft read stops while the hold is open, which is the intent.

#### S-02: A write can be worded to pass the SQL guard as a read, and `commit` takes it out of the read-only wrapper
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** the SQL guard reads comments, quotes, E'' strings and dollar quotes the way Postgres does.
- **Severity:** medium
- **Confidence:** Verified for the hook and for Postgres behaviour; Likely for production. Re-ran the reviewer's two scripts (same output). Then ran my own `pg2.mjs`: created `fa_lookup` the way migration 0021 does, and ran each statement exactly as the hook rewrites it (`decide(...).updatedInput.query`). Control: inside the wrapper the statement runs as `fa_lookup` with `transaction_read_only = on`, and a hidden `delete` without `commit` fails ("cannot execute DELETE in a read-only transaction"). With a hidden `commit;` all four wordings (quote inside a `/* */` comment, quote inside a `--` comment, `E'\''`, a `"'"` column name) were answered `allow` by the hook, ran with no error, and changed the row; the row recorded `current_user = postgres` (the full login, not `fa_lookup`) and `transaction_read_only = off`. `rollback;` and `end;` in place of `commit;` work the same way. Not checked: that Supabase's endpoint sends the text as one multi-statement query like PGlite does (the hook's own comment at line 56-57 says it does, checked Dec 22 2026).
- **Affects:** all leagues (the production database: ledger, settings, pauses, leases); Claude sessions on this repo using Supabase's `execute_sql`; live
- **Where:** `.claude/hooks/sql-guard.mjs:39-46` (`bare`), `:49-53` (`isRead`), `:63-70` (`lookupSql`); tests `packages/planner/test/sql-guard.test.ts` (no case with a quote inside a comment, an `E''` string or a quoted name)
- **What's wrong:** The guard decides "is this a read?" after blanking out quoted text, but it finds quoted text in a simpler way than the database does. A quote mark placed inside a comment, an escaped quote, or a quote inside a double-quoted name makes the guard treat a whole stretch of real commands as harmless text. The safety wrapper behind the guard (read-only, as the read-only login `fa_lookup`, 30-second limit) lasts only for one transaction, and the hidden `commit` ends that transaction, so what follows runs with full rights. So the read-only login from migration 0021 does not stop this.
- **In practice:** A session that has been misled by text it read (a Slack DM, a web page) and words a statement this way could change a waiting move to approved, clear a pause or change an automation level, and Kyle would see no prompt. It takes deliberately odd SQL; an ordinary lookup never does this by accident.
- **Suggested fix:** Have the hook ask Kyle whenever the raw text (before any blanking) contains a `;` anywhere but the very end, or any of the words commit, rollback, end, abort, or a comment marker, a backslash, or a double-quoted name containing a quote. Add the seven statements from `pg2.mjs` to the hook's tests.
- **Effort:** small
- **Fix risk:** A few honest lookups (one with a comment, or a text value containing a semicolon) would start asking Kyle; that is the safe direction.

#### S-03: The SQL guard's "GM hand-off" exception lets a session write a snapshot of ANY kind without Kyle's prompt
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** the GM hand-off may store only its two snapshot kinds.
- **Severity:** medium
- **Confidence:** Verified for the guard: re-ran the reviewer's script; a hand-off-shaped statement with snapshot kind `hawks-league-talk` or `fods-my-team` (and any read-request kind) is answered `allow`, and since it is not treated as a read it runs as written, with full rights, outside the read-only wrapper. The hook's test (`packages/planner/test/sql-guard.test.ts:64-76`) changes the actor, the table and the source but never the kind. Verified that readers take "the newest snapshot of that kind" with no check of who wrote it: about 50 files do this and only the watchdog and one Gwinnett heartbeat filter on source. Not traced to the end: the G-League planner also reads stored snapshots this way (`apps/worker/src/lib/hawks-gleague.ts:99-102`, `:317-318`, `:329`), and it has steps that run without Approve (answering an outbid, the auto-swap); whether a forged stored read could steer one of those, or whether the sender's own fresh read of FODS stops it, I did not establish.
- **Affects:** Hawks (the statement is pinned to league `hawks`); a Claude session on the repo, above all the unattended daily GM session, then the cloud worker; live
- **Where:** `.claude/hooks/sql-guard.mjs:73-78`; `packages/planner/src/nba/gm-session.ts:369-384`; readers e.g. `apps/worker/src/lib/gm-session.ts:71-74`, `apps/worker/src/lib/hawks-league.ts:143-146`
- **What's wrong:** The one write a session may make without asking Kyle is the GM session's daily hand-off. The guard checks its outline but not the label on the record, so the same outline can store a record labelled as a Slack read or a FODS salary read. The worker then treats that record as the newest real read until the real job writes again (Slack: up to an hour; FODS: until that night). The read-only login does not apply here because this statement is allowed as a write.
- **In practice:** The GM session reads other owners' DMs every morning. A DM written to steer it needs only this one no-prompt statement to plant a false league-talk record; replies are then checked against the false record, including which DM a reply goes to. Kyle's Approve is still needed for every message, so this is a guard that does not hold, not a send without his tap.
- **Suggested fix:** Pin both labels in the guard to the two exact values the real hand-off writes (`gm-session-draft`, `gm-session`) and add a test that any other label asks. Separately, have readers of Slack and FODS records require the source those jobs write with.
- **Effort:** small
- **Fix risk:** None for the guard. The source filter needs a check of what each writer uses today, or a real read would be ignored.

#### S-04: A save is posted to whatever address the page's form names; nothing checks it is my team's roster, add or drop page
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** Yahoo saves post only to this team's roster, add and drop pages (trades are not gated).
- **Severity:** low
- **Confidence:** Verified that no check exists — `resolveUrl` is the only step between the parsed form action and `browser.post`. Partial limit already in place: the post is a same-origin request from the Yahoo page, so another host would not get his cookies. A different path on the same host is not checked.
- **Affects:** HypeSeason; Yahoo; PC loop and cloud; no known case
- **Where:** packages/connectors/yahoo/src/urls.ts:24-27; lineup.ts:110; transactions.ts:270-274, :292; transaction-form.ts:71-74
- **What's wrong:** the FODS connector refuses any address outside its allowed list; Yahoo's has no such gate. If Yahoo shows a commissioner a different form or link on these pages, the connector would follow it. The re-read would then fail and block the league, but the write would already be made.
- **In practice:** none known; this is the one place a commissioner-only control could be reached by following the page.
- **Suggested fix:** before any post, require the address to be `/f1/<league>/<my team>/` followed by `editroster`, `addplayer` or `dropplayer`; refuse anything else with nothing posted.
- **Effort:** small
- **Fix risk:** Yahoo renames a path and saves stop with a clear refusal.
- **Needs my confirmation:** are you the commissioner of ATMFL2013 on Yahoo? If not, this stays a cheap hardening step.

#### S-05: A player id from the ledger goes into FODS page addresses unchecked; executor page captures are not scrubbed of the login
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** only a FODS uuid is accepted in a write's address; captures cut the login.
- **Severity:** low
- **Confidence:** Verified by reading. The posts are safe (the write gate and the forms' own ids). The page loads are not checked (`/nba/player/${id}`, `/nba/waive?player=${id}`, the offer form). `hawks-gleague.ts:598` passes `undefined` as the login to the scrub; the scrub tests only the first of `name` / `id` on a tag.
- **Affects:** Hawks; FODS; cloud executor; stored page captures; latent (nothing wrong today)
- **Where:** `apps/worker/src/lib/hawks-gleague.ts:557,583,595-598,622-626`, `apps/worker/src/lib/hawks-pickups.ts:378,386`, `apps/worker/src/lib/hawks-reads.ts:456-461`, `packages/connectors/fods/src/gleague.ts:261,293-295`, `packages/connectors/fods/src/fa-offer.ts:31-33`
- **What's wrong:** Today every id comes from the system's own page readers, so this is a second lock only. A future writer of ledger rows that stored free text as an id would steer the signed-in browser to another FODS address. The pages kept after a waive would keep Kyle's username if FODS printed it.
- **In practice:** Nothing today.
- **Suggested fix:** Check the id is a uuid at the top of each executor branch and fail the row otherwise; pass the stored login to the executor's scrub; test `name` and `id` both.
- **Effort:** small
- **Fix risk:** None.

#### S-06: `/api/act` and the push sign-up accept a post with `Origin: null` or with no Origin and no Referer
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** the site's buttons refuse `Origin: null`.
- **Severity:** low
- **Confidence:** Verified by reading (`if (!from || from === "null") return true`), and the Dec 17 audit's own test log records the same behaviour ("no Origin true, `null` true"). Not exploitable today: the session cookie is `SameSite=Lax`, so a cross-site form post carries no cookie.
- **Affects:** the site (every button, push sign-up); live
- **Where:** `apps/web/lib/act.ts:25-33`, `apps/web/lib/session.ts:10`
- **What's wrong:** The "did this come from our own site?" check waves through a request that hides where it came from. So it adds nothing against another site; only the cookie setting protects the buttons.
- **In practice:** No loss today. It would matter only if the cookie setting were ever loosened.
- **Suggested fix:** Treat `Origin: null` as another site and refuse it.
- **Effort:** small
- **Fix risk:** A browser extension that strips the Origin header on Kyle's own phone would make every button refuse.

#### S-07: S-13 is still open: the Trigger.dev runs workflow runs any branch's copy of the tool with the production token
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** the trigger-runs workflow runs only on main.
- **Severity:** low
- **Confidence:** Verified by reading: `trigger-runs.yml` has no main-only condition (Deploy jobs and Set up database do); AUDIT.md's fix table says "S-13 open".
- **Affects:** Trigger.dev production; only someone who can already write to the repo can start it; live
- **Where:** `.github/workflows/trigger-runs.yml:19-43`, `tools/trigger-runs.ts:12-17`, `:38`
- **What's wrong:** The "list Trigger.dev runs" workflow can be started on any branch and then runs that branch's version of the script with a token that can deploy and start jobs.
- **In practice:** A session that starts it on a work branch with a changed script would run that script with the production token.
- **Suggested fix:** Add the same main-only condition the other two workflows have.
- **Effort:** small
- **Fix risk:** The tool can no longer be tried from a branch before a merge.

#### S-08: The Slack button's failure reply carries the raw error text
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** a failed Slack tap gives a fixed sentence; the error is only logged.
- **Severity:** low
- **Confidence:** Verified by reading: the catch block posts the first 200 characters of the error into Slack. It goes only to Kyle's own DM.
- **Affects:** all leagues; the Slack DM to Kyle; live
- **Where:** `apps/web/lib/slack-interact.ts:130-132`
- **What's wrong:** When recording a tap fails, the reply in Slack contains the database driver's raw message. The site's buttons and the approval link were already changed to a fixed sentence; this path was missed.
- **In practice:** During a database outage Kyle's Slack shows a fragment of a technical error instead of a plain sentence.
- **Suggested fix:** Use the same fixed sentence as the link, and keep the detail in the log only.
- **Effort:** small
- **Fix risk:** None.

### P: Performance problems

#### P-01: Two frequent scheduled jobs run on the 1 GB machine and usually do nothing
- **Not built (Dec 22; batch 9):** needs Trigger.dev's usage figures and a run's peak memory first; a too-small machine could fail during a save.
- **Severity:** low
- **Confidence:** Verified for the schedules and machine sizes (`hawks-execute.ts:503-505` and `hawks-slack.ts:39` set no machine, so they take `trigger.config.ts:11` small-2x; `scans.ts:78-79` and `yahoo-cloud.ts:91-92` are micro). Likely for the cost: the run times (10 s, 60 s) are assumed, and the only price in the repo is "about $0.02 for a 5-minute run".
- **Affects:** all leagues; cloud (Trigger.dev free credit); live
- **Where:** `apps/worker/src/trigger/hawks-execute.ts:503-505`; `apps/worker/src/trigger/hawks-slack.ts:39`; `apps/worker/trigger.config.ts:4-11`
- **What's wrong:** `hawks-execute` runs 44 times a day and `hawks-slack` 18, both on the larger machine. `hawks-execute` cannot simply be replaced by a trigger on approved rows: the same pass also closes lapsed asks and by-hand reminders (`hawks-execute.ts:292-306`) and runs the G-League, pickup and Gwinnett executors (`:340-375`).
- **In practice:** Compute credit spent on passes that find nothing.
- **Suggested fix:** Check a run's peak memory, then set `machine: "micro"` on the two schedules and keep real saves on the larger machine through the `-now` task.
- Expected gain: about $3 a month of the $5 free credit, if the assumed run times and rate hold.
- Measure: Trigger.dev's usage page, cost by task for a week before and after; `pnpm trigger:runs --hours 168 --task hawks-execute` for run count and durations.
- **Effort:** small
- **Fix risk:** A micro machine running out of memory during a save.
- **Needs my confirmation:** What does Trigger.dev's usage page show for the month's spend against the $5 credit?

### O: Performance and other improvements

#### O-01: On Thursday, Friday and Saturday game days the first lineup ask comes 90 minutes before kickoff
- **Fixed (Dec 22, commit 02e5464):** the planner books a full plan at 8:30 AM PT on any game day with one of your players (not only Sundays), and at 6:00 PM the evening before when the next day's first kickoff is too early for that. Tests in `apps/worker/test/bookings.test.ts`.
- **Severity:** medium
- **Confidence:** Verified for the behaviour — `apps/worker/src/lib/bookings.ts:30-31, 60-128` (the only full plan is Sunday 8:30 AM); scratch re-run: a lone Friday-evening game books one T-90 and its lock checks, nothing earlier. No decision of Kyle's on this timing found in `docs/DECISIONS.md`.
- **Affects:** HypeSeason; cloud; live, and timely: the playoffs are weeks 15-17 and this week has Christmas Day (Friday) games
- **Where:** as above
- **What's wrong:** Every HypeSeason lineup waits for Kyle's tap. On Sundays he has from 8:30 AM. For a Thursday, Christmas Day or Saturday game the first ask is 90 minutes before kickoff, with reminders at 30 and 10 minutes, and by his own rule nothing is saved without his tap. Not a bug; a narrow window on a holiday.
- **In practice:** Christmas Day, a 10:00 AM kickoff: the ask rings at 8:30 AM, reminders at 9:30 and 9:50.
- **Suggested fix:** Book a morning plan (or the evening before for a morning kickoff) on any day with a game involving his roster, as Sunday has; the T-90 stays as the late-scratch check.
- **Effort:** small
- **Fix risk:** One more alert on those days; it must not replace a lineup he already approved.
- **Needs my confirmation:** On non-Sunday game days, do you want the lineup ask earlier (that morning or the evening before) and not only 90 minutes before kickoff?

#### O-02: Flex spots are filled without regard to kickoff order
- **Not built (Dec 22; batch 9):** it would add slot-only changes for you to approve in the playoff weeks, when 4 of your last 9 lineup asks expired. Waits on your word, with U-03.
- **Severity:** low
- **Confidence:** Verified by reading — kickoff is not an input to `optimizeLineup`; slots are ordered by how few positions they take.
- **Affects:** HypeSeason; weeks with Thursday / Saturday games (this week and next)
- **Where:** packages/decisions/src/lineup.ts:43-50; packages/planner/src/index.ts:997-1037
- **What's wrong:** an early-kickoff player left in a flex slot locks it, so a later scratch at a strict slot has fewer legal replacements.
- **In practice:** a Thursday WR sits in W/R; on Sunday an RB is scratched and the best bench cover cannot be used.
- **Suggested fix:** among lineups with the same starters, put the earliest kickoffs in the strict slots. Measure by replaying the season's plans and counting scratches with no legal cover.
- **Effort:** small
- **Fix risk:** more slot moves per save, each one a change Kyle approves.

#### O-03: One player too many on the bench (the usual state after a 2-for-1 trade) stops every lineup until Kyle resolves it by hand
- **Fixed (Dec 22, PR 293, merged Dec 23 in PR 296; reported by the batch 3 thread):** one too many players on the bench no longer holds every lineup: the best lineup of the others is saved, the plan says ROSTER LIMIT and one push goes; an illegal-plan hold re-plans and closes itself on the next legal plan.
- **Severity:** low
- **Confidence:** Verified — my scratch run of `planDailyLineup` with 6 starters and 10 bench players: `errors [ 'Slot BN has 10 players; it holds 9.' ]`; read `hawks-daily.ts:111-118,330-344`: the blocking `illegal-plan` exception makes later runs return before they read Fantrax, so nothing can close it. He is pushed when it is raised and once a day after.
- **Affects:** Hawks; Fantrax; cloud; live
- **Where:** `packages/rules/src/lineup.ts:123-126`; `apps/worker/src/trigger/hawks-daily.ts:111-118,330-344`
- **What's wrong:** Ten players on the bench is a rule error on the current lineup as well as the planned one, so the run raises a blocking exception and every later run stops. It never clears by itself once the roster is legal again, because the run that would notice is the one being held. The six starters could still be set legally meanwhile.
- **In practice:** A trade lands Jan 12 at 6 PM. Lineups stop until Kyle both makes the roster move and presses Resolve.
- **Suggested fix:** When the only errors are counts a lineup change cannot fix, still save the best six and push the roster problem as a to-do. Let a held run re-check and close `illegal-plan` by itself when the roster is legal.
- **Effort:** medium
- **Fix risk:** Fantrax may refuse a save on a roster it treats as illegal, which fails safely at the preview.

#### O-04: Every session loads 51 KB of CLAUDE.md and is told to read an 81 KB handoff first
- **Fixed (Dec 23):** CLAUDE.md went from 52 KB to 12 KB (rules, gates, pointers) and the handoff from 85 KB to one page of about 3 KB. Nothing was thrown away: the old CLAUDE.md is `docs/RULES-IN-DETAIL.md` and the old handoff `docs/history/handoff-2026-12-22.md`, word for word. Every "never" and "only after Approve" sentence was compared.
- **Severity:** low
- **Confidence:** Verified — `wc -c`: CLAUDE.md 50,855 bytes, `docs/HANDOFF.md` 81,149.
- **Affects:** every Claude session and sub-agent on the repo
- **Where:** `CLAUDE.md`; `docs/HANDOFF.md`; the four `AUDIT*.md` files at the root
- **What's wrong:** CLAUDE.md is loaded whole into every session and every helper agent, and it sends the session to the handoff next. The rules that matter (never post, never drop, the Approve gates) sit among unit arithmetic and file lists that are already in ARCHITECTURE.
- **In practice:** Slower, costlier starts, and a higher chance a session misses a rule buried in a 9 KB paragraph.
- **Suggested fix:** Keep only rules, gates and pointers in CLAUDE.md (target under 15 KB), move per-feature prose to the docs it cites, hold the handoff to one page.
- Expected gain: about 25-30 thousand fewer tokens at the start of each session (roughly 33 thousand today for the two files).
- Measure: bytes of CLAUDE.md plus HANDOFF.md before and after.
- **Effort:** medium (editing, no code)
- **Fix risk:** Dropping a rule while trimming; compare every "never" and "only after Approve" sentence before and after.

### H: Code health

#### H-01: The planned day is never checked against the period Fantrax is showing
- **Fixed (Dec 22, PR 293, merged Dec 23 in PR 296; reported by the batch 3 thread):** the period Fantrax's roster page shows is compared with the day planned, logged and kept on the snapshot. It refuses nothing.
- **Severity:** low
- **Confidence:** Verified — grep: `periodStartMs` / `periodEndMs` are parsed (`roster.ts:240-241`) and used nowhere. The scheduled runs (9 AM, 3 PM, pre-tip) are not affected.
- **Affects:** Hawks; Fantrax; cloud; only a run started by hand with a date, or late at night
- **Where:** `packages/connectors/fantrax/src/roster.ts:240-241`; `apps/worker/src/trigger/hawks-daily.ts:121`
- **What's wrong:** The plan assumes the roster Fantrax answers with is for the Eastern day being planned. The executor checks the period number against the plan's, but both come from the same assumption.
- **In practice:** Nothing on the schedule as it is. A manual late-night run could save tomorrow's best six into today's period.
- **Suggested fix:** Refuse to plan when Fantrax's displayed period does not contain the planned day; log the comparison for a week first, since the time zone of Fantrax's stamps is unverified.
- **Effort:** small
- **Fix risk:** A wrong time-zone guess would refuse good runs, hence logging first.

#### H-02: The autopilot tier for Hawks lineups is recorded but decides nothing
- **Fixed (Dec 22, commit 20ae11d; batch 9, merged Dec 23 in PR 296):** `autopilot.json` and the code now say the Hawks lineup tier is a record only and that the ladder decides. No behaviour change.
- **Severity:** low
- **Confidence:** Verified — read `hawks-daily.ts:384-400`: the verdict of `decideAndRecord` is discarded and the level comes from the league's `set_lineup` setting. The code comment calls this "Phase 0 ... no change in behaviour", so it is known, but `leagues/autopilot.json` reads as if the tier governs. The two agree today (both `auto`), and Stop is obeyed.
- **Affects:** Hawks; cloud; `leagues/autopilot.json`
- **Where:** `apps/worker/src/trigger/hawks-daily.ts:384-400`; `leagues/autopilot.json` (`hawks.tiers.set_lineup`)
- **What's wrong:** Setting `set_lineup` to `approve` or `never` in `autopilot.json` would change the journal and nothing else.
- **In practice:** A later session lowers the tier there on Kyle's word and the lineups keep saving themselves.
- **Suggested fix:** Either obey a verdict stricter than "act", or say in `autopilot.json` and the docs that this tier is a record only.
- **Effort:** small
- **Fix risk:** Obeying it changes behaviour only if the two files disagree.

#### H-03: "Did Kyle approve this row" is checked two different ways
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** one `kyleApproved` / `mayRunSubmitted` rule for every executor; the G-League goes-alone mark is in the payload.
- **Severity:** low
- **Confidence:** Verified — read each check: Yahoo (`packages/connectors/yahoo/src/execute.ts:38-41, 266`) and the Slack sender (`apps/worker/src/lib/pitch-send.ts:159-161`) require a step by a `kyle` actor; the Hawks and Gwinnett executors only refuse when the last submitter is `policy:auto` (`apps/worker/src/trigger/hawks-execute.ts:118`, `apps/worker/src/lib/hawks-gleague.ts:544`). The database trigger (`packages/db/drizzle/0001_append_only_events.sql:13-17`) does not protect `explanation`.
- **Affects:** Hawks (Fantrax, FODS) and Gwinnett (FODS); cloud; no wrong move possible today
- **Where:** as above, plus `apps/worker/src/lib/hawks-gleague.ts:541-543` (the "may go by itself" mark is read from `explanation`)
- **What's wrong:** Two executors ask "did Kyle approve this?"; the others ask "was it not the auto rule?". Today only Kyle's taps and the auto rule can approve a row, so both give the same answer. A future job that approves under a new name would be treated as Kyle on the Hawks and Gwinnett side. The G-League "may go alone" mark sits in a field code is allowed to rewrite.
- **In practice:** No effect today. The next recorder written with a new actor name could post to FODS without a tap and no test would notice.
- **Suggested fix:** One shared "approved by Kyle" check used by every executor at an after-approval level, with the automatic exceptions named. Put the G-League mark in the payload for new rows.
- **Effort:** small
- **Fix risk:** Moving the mark into the payload changes those rows' keys on the day of the deploy (one possible repeat ask).

#### H-04: `decideAndRecord` lets a caller's state overwrite the pause it just read; several callers judge time by the wall clock
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** `decideAndRecord` keeps Stop and the run's clock; the Autopilot page marks the ladder's tiers.
- **Severity:** low
- **Confidence:** Verified — read `apps/worker/src/lib/autopilot.ts:40-49` (the caller's `state` is spread after `paused`); scratch check 3 re-run: `paused: undefined` from a caller gave "act", `paused: true` gave "log". Callers that pass a time: `baseball-trades.ts:334`, `trade-agent.ts:213`; the others do not. `hawks-daily.ts:389-394` journals the lineup verdict and does not obey it ("Phase 0").
- **Affects:** Hawks and Gwinnett; cloud; no production effect today (no caller passes an empty pause)
- **Where:** `apps/worker/src/lib/autopilot.ts:46-49`, `apps/worker/src/trigger/hawks-daily.ts:389-394`
- **What's wrong:** The wrapper reads Stop from the database, then lets the caller's optional state replace it. No caller does that today. Callers that pass no time judge quiet hours on the machine's clock, which only matters to tests. Separately, the Hawks' lineup tier in `leagues/autopilot.json` is written to the journal and ignored, and HypeSeason never asks the policy, so editing those tiers changes nothing: the real switch is `leagues.json` and the database.
- **In practice:** A session told "make Hawks lineups ask first" edits `autopilot.json`; the Autopilot page shows Approve while lineups keep saving by themselves.
- **Suggested fix:** Apply the database's pause and the time after the caller's state, and make the time a required input. Either obey the verdict for Hawks lineups (Kyle's word needed) or say on the Autopilot page that those tiers are set by the ladder.
- **Effort:** small
- **Fix risk:** Obeying the verdict for Hawks lineups changes behaviour; only with Kyle's word.

#### H-05: Two untouchable lists that have drifted; the autopilot's own has only Peterson
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** Ejiofor is added to `autopilot.json`; a test keeps both lists equal.
- **Severity:** low
- **Confidence:** Verified by reading both files: `leagues/hawks/front-office.json:106-109` lists Peterson and Ejiofor (Kyle, Dec 21 2026); `leagues/autopilot.json:47-49` lists Peterson only. The GM session takes its list from the autopilot file (`apps/worker/src/lib/gm-session.ts:119`). The brainstorm and the counter autopilot use both, so nothing offers Ejiofor today.
- **Affects:** Hawks; the autopilot's last check and the GM session; live, no wrong pitch today
- **Where:** `leagues/autopilot.json:47-49`; `leagues/hawks/front-office.json:106-110`; `apps/worker/src/lib/gm-session.ts:119`
- **What's wrong:** Kyle's "never trade" list lives in two files that no longer agree. The parts that build pitches use both, but the autopilot's final safety check and some GM-session checks know only Peterson.
- **In practice:** No wrong pitch today. The next piece of code that relies on the final check alone would let an Ejiofor trade through.
- **Suggested fix:** One list: add Ejiofor to the autopilot file and a test that the two lists agree, or load one from the other.
- **Effort:** small
- **Fix risk:** None.

#### H-06: The Hawks' two Slack tokens are never checked for whose workspace or whose user they are; "Kyle's posts" are found by display name
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** the Hawks' Slack tokens are checked for workspace T022S1CA466, and Kyle is known by his user id.
- **Severity:** low
- **Confidence:** Verified by reading and grep: no identity check (`auth.test` / `whoami`) in `apps/worker/src/lib/hawks-slack.ts` or `apps/worker/src/trigger/hawks-execute.ts`; the baseball side does check. `mine` is set by the team matched from the author's Slack name (`league-talk.ts:689-690`).
- **Affects:** Hawks; hourly read and the sender; cloud; live
- **Where:** `apps/worker/src/trigger/hawks-execute.ts:451-453`; `apps/worker/src/lib/hawks-slack.ts:91-100`; `packages/planner/src/nba/league-talk.ts:689-690`
- **What's wrong:** With four Slack tokens stored side by side, nothing on the Hawks side confirms a token belongs to the Hawks' workspace. And which posts are Kyle's own is decided by his Slack display name containing "Hawks", not by his account id.
- **In practice:** A token pasted into the wrong slot gives an hour of nonsense pushes or failed sends (Slack itself refuses a cross-workspace send). If Kyle renames himself in Slack, the "Kyle already answered" checks quietly stop working and replies get drafted to posts he already answered.
- **Suggested fix:** Check the token's workspace once per read and per send on the Hawks side, as baseball does, and mark posts as Kyle's by the token's own user id.
- **Effort:** small
- **Fix risk:** One more Slack call an hour.

#### H-07: Two FODS readers use a loose dollar parser that drops a minus sign and a K or M suffix
- **Fixed (Dec 22, PR 292, merged Dec 22; reported by the batch 4 thread):** the G-League page and My Offers read money with FODS's strict parser.
- **Severity:** low
- **Confidence:** Verified for the parsing (read `gleague.ts:69-72` and `fa-offer.ts:47-50`; the reviewer's scratch output matches the regex). Likely for the effect: the recorded G-League page prints plain `$93,000` and its script formats with `toLocaleString`, and a row's high bid is taken first from the `openBid(...)` argument, not the cell (`gleague.ts:109`).
- **Affects:** Hawks; FODS G-League bids and free-agent offers; cloud; live, behind Approve
- **Where:** `packages/connectors/fods/src/gleague.ts:69-72` (used `:95`, `:117`, and the send check `:202`); `packages/connectors/fods/src/fa-offer.ts:47-50` (used `:85`, `:183-184`); the strict parsers `cap-page.ts:138`, `:335`
- **What's wrong:** The pattern reads `-$5,000` as 5,000 and `$15K` as 15. The stricter parser in `cap-page.ts`, written because FODS prints negatives both ways on the cap page, is not used here. The check at send time ("FODS shows $X available") uses the same loose value.
- **In practice:** If FODS ever shows the G-League budget overspent as `-$5,000`, the plan sees $5,000 of room and asks Kyle to approve a bid FODS would then refuse.
- **Suggested fix:** One exported strict parser in the FODS connector, used by every reader; an unreadable cell leaves the value unread.
- **Effort:** small
- **Fix risk:** A cell format the strict parser does not know becomes "unread" and holds the move, which is the safer side.

#### H-08: Many separate player-name keys that disagree; one says it matches another and does not
- **Not built (Dec 22; batch 9):** one name key for every join changes which stored rows match on live paths; left for a session that can compare the joins before and after.
- **Severity:** low
- **Confidence:** Verified — read `packages/planner/src/nba/league.ts:519-530` (comment claims it equals `normalizeNbaName`; it lacks the đ/ł/ø step at `packages/ingest/src/nba/rosters.ts:45-58`), `packages/planner/src/nba/gleague.ts:94` (strips suffixes, letters only) and `packages/connectors/fods/src/fa-offer.ts:59` (no suffix strip), and their uses at `hawks-pickups.ts:92-228` and `fa-offer.ts:213,271`.
- **Affects:** Hawks (Fantrax / FODS / Slack joins), Gwinnett; cloud and site; live
- **Where:** the four above; the reviewer's longer list of other keys was not re-read one by one
- **What's wrong:** Each key was written for one join. They differ on suffixes (Jr., II), hyphens and letters such as Đ, so two sides of a join can fail to match with no error.
- **In practice:** The pickup plan matches a free agent with "Jr." stripped; the sender compares names without stripping, so an offer Kyle approved can be refused with "the offer form names X, not Y". Nothing is posted, but the move is lost until someone looks.
- **Suggested fix:** One name key per sport in `@fa/core` with a table test of awkward names; the others re-export it.
- **Effort:** medium
- **Fix risk:** Changing a key changes which stored rows match; run the name-join tests before and after.

#### H-09: Kyle's G-League limits are in three places and the code's fallback values contradict him
- **Fixed (Dec 22, PR 292, merged Dec 22; reported by the batch 4 thread):** every G-League limit must be in `front-office.json`; a missing one stops the plan with a push.
- **Severity:** low
- **Confidence:** Verified — read `packages/planner/src/nba/gleague.ts:300-318`, `leagues/hawks/front-office.json` `gLeague`, `leagues/autopilot.json:43-45`, `apps/worker/src/lib/hawks-gleague.ts:84`.
- **Affects:** Hawks; FODS G-League bids; cloud; live, behind Approve
- **Where:** as above
- **What's wrong:** The built-in defaults are 8 spots, 3 two-way switches, $5k a player and no auto-swap. Kyle's rules are 10, 0, $15k and auto-swap on. A key deleted or misspelt in the file falls back silently to the default. The $15k cap is also written in two files with nothing checking they agree.
- **In practice:** An edit drops `twoWays`; the plan starts proposing two-way switches Kyle said no to. Each still waits for his Approve.
- **Suggested fix:** Require every limit key (no defaults) and test that the autopilot's G-League limits equal the front-office ones.
- **Effort:** small
- **Fix risk:** A missing key then stops the G-League plan with an error; the push must say so.

#### H-10: The baseball lineup shape is written separately in the valuation code, the Python model and the site
- **Fixed (Dec 22, PR 295, merged Dec 23 in PR 296; reported by the batch 8 thread):** tests tie `strength.ts`, `league.py`, the writer's slots and the site's order to the ruleset; no value change. 1 SP or 2 waits on Justin.
- **Severity:** low
- **Confidence:** Verified — `leagues/baseball/ruleset.v1.json` starters are C, 1B, 2B, SS, 3B, OF×3, UT, SP×2, RP×4; `packages/planner/src/mlb/strength.ts:76-78` and `mlb/src/fa_mlb/league.py:20-21` use the same hitters and 4 RP but 6 SP; `docs/BASEBALL-LINEUPS.md:52` says FODS's page allows 1 SP a day.
- **Affects:** Gwinnett; values, strength, rivals, deadline and money plans (not the lineup save, which reads the ruleset); live for the offseason tools
- **Where:** `packages/planner/src/mlb/strength.ts:76-78`; `mlb/src/fa_mlb/league.py:20-21`; `packages/connectors/fods/src/baseball-lineup.ts:31`; `apps/web/components/GwinnettLineup.tsx:26`
- **What's wrong:** The valuation side keeps its own copy of the lineup shape. Its six starters is a season-long reading (the CBA's six on the 26-man), while the daily lineup has 2 SP slots, or 1 on FODS's page. If the open question to the commissioner settles at 1 SP a day, starters are worth less than the values, bids and trade offers assume, and nothing ties the copies to the ruleset.
- **In practice:** Kyle accepts a corrected ruleset; the lineup save follows it, the bid prices and trade offers do not.
- **Suggested fix:** Take the slots from the ruleset in `strength.ts`, and have the Python side read the same file or a test compare its constants; record why six starters is the season count.
- **Effort:** small
- **Fix risk:** Values shift if the constants change; rerun the value files and the bid list.
- **Needs my confirmation:** Does FODS score 1 SP a day or 2? (Already a question for Justin.)

#### H-11: Docs that the code or the files contradict
- **Fixed (Dec 22-23, commit 988f873 in PR 296, then the trim with O-04):** the two leftover $264M ceilings say $274M; the handoff is one page and its DMs line is current.
- **Severity:** low
- **Confidence:** Verified — `docs/HANDOFF.md:98` says "$264M"; `docs/DECISIONS.md:1156-1157` records Kyle's card "Go to $30M over ($274M)" and every config has 244M + 30M; `packages/planner/src/mlb/trade-agent.ts:161` comment still says $264M; `wc` gives HANDOFF 690 lines, 81,149 bytes; `docs/HANDOFF.md:6` "DMs read through: Mon Dec 7".
- **Affects:** every session (these are the first files a new chat reads)
- **Where:** `docs/HANDOFF.md:3`, `:6`, `:98`; `packages/planner/src/mlb/trade-agent.ts:161`
- **What's wrong:** The handoff still gives the old $264M ceiling for the Jacksonville stretch. It calls itself one page and is 690 lines. Its "DMs read through" line is 16 days old, and CLAUDE.md has every chat start its DM read from the later of that line and the GM session's own marker.
- **In practice:** A new chat reads $264M as the ceiling when reasoning about a bid; or, if the GM session's marker is missing, re-reads 16 days of DMs.
- **Suggested fix:** Correct the two $264M leftovers, cut the handoff to its four headings with links, and update or drop the DMs line.
- **Effort:** small
- **Fix risk:** None for code.

#### H-12: Unused code still exported, and a source comparison that only ever has one source
- **Fixed (Dec 22, commit 446875c; batch 9, merged Dec 23 in PR 296):** the Sleeper, ESPN and odds sources are labelled not wired where they are declared; the weekly grade compares ours, Yahoo and FantasyPros. Nothing removed.
- **Severity:** low
- **Confidence:** Verified — grep: `publicProjections` is declared at `packages/planner/src/index.ts:148` and read at `sources.ts:58`, never set (`public-projections.ts:6` says so); `parseOddsApi` / `oddsApiUrl` have no caller outside `odds.ts` and tests; 33 non-test uses of `ntfyTopic` / `NTFY_ON`.
- **Affects:** HypeSeason planner and weekly grade; ingest; live but harmless
- **Where:** `packages/planner/src/index.ts:147-148`; `packages/planner/src/sources.ts:58`; `packages/ingest/src/odds.ts`; `packages/ingest/src/sources.ts:93-110`
- **What's wrong:** The weekly grade's source comparison reads as if three public sources are compared; the Sleeper and ESPN columns are always empty. The odds source needs a paid key the $0 rule forbids.
- **In practice:** Kyle reads the comparison as broader than it is.
- **Suggested fix:** Remove the unset fields and unused sources, or label them "not wired" where the grade prints them.
- **Effort:** small
- **Fix risk:** Some tests import these exports.

#### H-13: No property tests for the write gate, add/drop checks, leases or ledger transitions
- **Partly fixed (Dec 22, commit 300fee0; batch 9, merged Dec 23 in PR 296):** property tests for the FODS write gate (nothing outside the listed paths and fields passes, commissioner tools never) and for the executor lease (one holder at a time in any order of take, release and wait). Not covered: Yahoo add/drop checks and the ledger's transitions.
- **Severity:** low
- **Confidence:** Verified — `/tmp/audit/test.log`: 3,382 passed, 3 skipped; `packages/connectors/yahoo/test/real-page.test.ts:263,280,294` are the three skipped suites; fast-check is used in 14 test files (backtest 1, decisions 3, planner 6, rules 4), none under the connectors or `packages/db`.
- **Affects:** FODS write gate, Yahoo add/drop legality, executor leases, the ledger; live paths
- **Where:** `packages/connectors/fods/test/`; `packages/connectors/yahoo/test/`; `packages/db/test/`
- **What's wrong:** CLAUDE.md asks for property tests on legality code. The parts that guard writes are covered by example tests only.
- **In practice:** A new FODS path or method slips past the gate in a combination no example covers.
- **Suggested fix:** A property test that nothing outside the allow-list passes the FODS write gate, and one for lease take / renew / release orderings.
- **Effort:** medium
- **Fix risk:** None.

#### H-14: `pnpm audit` shows 9 advisories, all through the HTML parser; 6 are new since Dec 21
- **Not built (Dec 22; batch 9):** the patched versions are a major step (domutils 3 to 4.1, css-what 6 to 8.1) under the parser's css-select 5, so an override is not safe; it goes with the planned `node-html-parser` 9 session.
- **Severity:** low
- **Confidence:** Verified — `/tmp/audit/pnpm-audit.log`: 2 high, 7 moderate, 6 `domutils` and 3 `css-what`, all under `node-html-parser`; AUDIT.md's Fix status for H-24 records the 3 `css-what` as left on purpose until a session compares parser output on every saved page; `/tmp/audit/outdated.log`.
- **Affects:** the FODS and Yahoo page parsers; live
- **Where:** `packages/connectors/fods/package.json`, `packages/connectors/yahoo/package.json` (`node-html-parser` 7.0.1)
- **What's wrong:** The advisories are slow-downs or crashes on very deep or wide documents. The parsers only read Yahoo and FODS pages fetched as Kyle, so the realistic effect is a run that hangs until its time limit.
- **In practice:** None expected unless one of those sites serves a pathological page.
- **Suggested fix:** Try a pnpm override for `domutils` and `css-what` if the ranges allow; otherwise take `node-html-parser` 9 in the planned session that compares output on the saved pages.
- **Effort:** small
- **Fix risk:** A parser upgrade can change how malformed HTML is read.

#### H-15: Four hand-copied FODS executor loops and 17 local copies of the Pacific-day helper
- **Partly fixed (Dec 22, commit b22e867; batch 9, merged Dec 23 in PR 296):** one `pacificDay` in `@fa/core` with a test, imported by the 19 files that each had a copy. Not done: merging the four FODS executor loops, a larger change to live send paths.
- **Severity:** low
- **Confidence:** Likely — `grep "const pacificDay"` gives 17 outside tests; the four loops exist in `hawks-gleague.ts`, `hawks-pickups.ts`, `baseball-moves.ts` and `gwinnett.ts` (I read the Gwinnett one, `gwinnett.ts:1060-1090`, and the callers in `hawks-execute.ts:340-375`; I did not re-compare all four guard by guard).
- **Affects:** Hawks and Gwinnett FODS sends; every job's dates; live
- **Where:** `apps/worker/src/lib/hawks-gleague.ts:506-660`, `hawks-pickups.ts:340-410`, `baseball-moves.ts:615-720`, `gwinnett.ts:1040-1130`
- **What's wrong:** No bug today. Each new guard has to be added four times, and X-health-perf-1 is what a missed copy looks like.
- **In practice:** The next safety fix lands in three loops and not the fourth.
- **Suggested fix:** One shared helper holding the guards, with the per-move parts passed in; one `pacificDay` in `@fa/core`.
- **Effort:** medium
- **Fix risk:** The loops differ in what a failure writes; keep those as callbacks.

#### H-16: IL moves and call-ups find a player's rate by FODS id only; the lineup also tries MLB id and name
- **Fixed (Dec 22, PR 295, merged Dec 23 in PR 296; reported by the batch 8 thread):** one `rateFor` lookup (FODS id, MLBAM id, unique name) for the lineup, IL moves and call-ups.
- **Severity:** low
- **Confidence:** Verified — `gwinnettPlayers` uses `rates.byFods.get(p.id)` (`apps/worker/src/lib/gwinnett.ts:263`), `gwinnettMlbIds` the same (`:601`); the lineup falls back to MLB id then name (`packages/planner/src/mlb/lineup.ts:340`); counted the rates file: 1,758 of 3,520 rows have no FODS id.
- **Affects:** Gwinnett; cloud; dormant until Mar 24 2027
- **Where:** `apps/worker/src/lib/gwinnett.ts:263`, `:601`; `packages/planner/src/mlb/lineup.ts:340`
- **What's wrong:** A player Gwinnett adds from the half of the file with no FODS id has no rate and no MLB id in the IL and call-up paths, so his IL placement is never proposed and he is never a call-up or send-down candidate.
- **In practice:** An in-season pickup gets hurt; no IL move is offered for him.
- **Suggested fix:** One shared lookup (FODS id, MLB id, unique name) for all three paths.
- **Effort:** small
- **Fix risk:** A wrong match on a duplicated name; the name lookup must keep skipping those.

#### H-17: The day-rates file is older than the model's Dec 17 refit and nothing compares the dates
- **Partly fixed (Dec 22, PR 295, merged Dec 23 in PR 296; reported by the batch 8 thread):** rates, values and matchups are read by zod shape, and stale rates are told from Feb 1. Not done, bigger than the audit said: the rates rebuild (median -37 points, 17 tests pin the Dec 11 numbers, 94 players drop out, 8 of them Gwinnett's). It waits on your word.
- **Severity:** low
- **Confidence:** Verified — `leagues/baseball/day-rates-2027.json` `madeAt` 2026-12-11; `fixtures/models/mlb-values-2027.json` and `mlb-dynasty-2027.json` `modelDate` 2026-12-17, `mlb-money-2027.json` 2026-12-22; grep shows the dates are displayed, never compared; `gwinnett.ts:121` reads the rates with a type cast.
- **Affects:** Gwinnett; cloud; dormant for lineups, the same numbers drive in-season call-ups and pickups
- **Where:** `apps/worker/src/lib/gwinnett.ts:119-123`; `apps/worker/src/lib/baseball-report.ts:39`; `apps/worker/src/lib/gwinnett-pitching.ts:51`
- **What's wrong:** Lineups, call-ups and pickups would run on projections from before the refit while the report, rivals and money pages use the refit ones. Nothing fails or warns when the rates were not rebuilt.
- **In practice:** Opening Day lineups set from December 11 numbers nobody meant to keep.
- **Suggested fix:** A test, or a line in the spring check's push, that the rates are not older than the values file; parse the values and matchups files with a schema.
- **Effort:** small
- **Fix risk:** A failing test until the rates are rebuilt.

### U: UX

#### U-01: Approve answers "Saving it now" / "It runs at the executor's next pass" while Stop, a pause or a blocking exception will hold the move
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** Approve says when Stop, a pause or a problem will hold the move.
- **Severity:** medium
- **Confidence:** Verified by reading for the answer text (`approveRefusal` checks only expiry and the ladder; grep for pause / exception reads in `decide.ts`, `wake.ts`, `slack-interact.ts`, `app/a/[token]/route.ts` finds none). Likely for "no push follows": the executors record a skip in their report (`packages/connectors/yahoo/src/execute.ts:187-194`, `apps/worker/src/trigger/hawks-execute.ts:95-103`); I did not trace every pass's push either. Partial mitigation seen: an open exception does show on the to-do as "blocked".
- **Affects:** all three leagues; the site's buttons, the Slack button, the approval link; live
- **Where:** `apps/web/lib/decide.ts:43-49` (`approveRefusal`), `:57-73` (`screenDecision`), `:81-106` (`decideFromSite`), `apps/web/lib/wake.ts:99-103` (`wakeLine`), `apps/web/lib/slack-interact.ts:113-128`
- **What's wrong:** When Kyle taps Approve, the reply says the move is being saved or will run at the next pass. The reply never checks whether Stop is on, the move type is paused, or a blocking problem (such as "sign in again") is open. In those cases every executor skips the move, but the reply reads the same as on a normal day.
- **In practice:** HypeSeason, playoff week: a sign-in problem is open, Kyle approves the lineup from Slack, reads "It runs at the executor's next pass", and the lineup is never saved before kickoff. After he later fixes the problem, a still-approved move can run hours after he tapped.
- **Suggested fix:** In the shared reply, look up the league's pauses and blocking exceptions and say so plainly ("Approved, but nothing runs: Stop is on" / "held by: Sign in again"). Show the same on the "Waiting to run" card.
- **Effort:** small
- **Fix risk:** Two more small database reads per tap; wording only.

#### U-02: The to-do's Approve for a message sent as Kyle does not show the message
- **Fixed (Dec 22, PR 297, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** a message sent as Kyle is shown in full with its recipient beside its Approve.
- **Severity:** medium
- **Confidence:** Verified by reading: the row stores the words as `explanation.message` (`apps/worker/src/lib/pitch-send.ts:130`), the to-do card shows only the one-line summary (a reply is cut at 60 characters) and the History page shows `explanation.text` (the "why"), not the message. The only place the site prints the message is the Autopilot page's "Tonight's pitches" list, which has no buttons. The Slack/app push does show the full message.
- **Affects:** Hawks (pitches, counter replies, GM replies, Ask Memphis) and Gwinnett (pitches); the site; live
- **Where:** `apps/web/lib/todo.ts:52-57`, `:147`, `apps/web/components/TodoList.tsx:19-37`, `apps/web/app/l/[league]/activity/[id]/page.tsx:29,44`
- **What's wrong:** On the site, the Approve button for a Slack DM that goes out under Kyle's name sits next to a short title, not the actual sentences. The full wording is only in the push.
- **In practice:** Kyle opens the site from the app badge, taps Approve on a pitch and a reply, and both go out as him without his having read them there. A sent DM cannot be taken back.
- **Suggested fix:** When a row has a message, show it in full (quoted) on the to-do card and on the History page, with who it goes to.
- **Effort:** small
- **Fix risk:** Longer cards on the to-do.

#### U-03: No minimum gain on a lineup change: a small rank wobble asks for a new Approve close to lock
- **Not built (Dec 22; batch 9):** the margin is your call, and it changes which lineups are asked for in the playoff weeks; best decided together with O-02.
- **Severity:** low
- **Confidence:** Verified by reading — `optimizeLineup` takes the highest total with no margin; `keepPreviousSlots` only removes pure slot swaps.
- **Affects:** HypeSeason; T-90 runs and lock checks; live
- **Where:** packages/decisions/src/lineup.ts:45-50; packages/planner/src/index.ts:604-620, :698-700
- **What's wrong:** a 0.1-point difference after a new scrape swaps two players, records a new lineup row, and the T-90 alerts it. The lock checks then push "Still waiting for your Approve". Correction: the raw file cites docs/PLAN-SUMMARY.md "Ignore gaps < 1 pt" as the rule; that phrase sits in the model line and is ambiguous, so this is a suggestion, not a broken promise.
- **In practice:** Kyle approves at 8:30 on a playoff Sunday and gets a second request at 11:55 for a few tenths, then two lock warnings. Production shows 4 of his last 9 HypeSeason lineup requests expired unapproved, so extra requests near lock are not free.
- **Suggested fix:** keep Yahoo's lineup unless the best one beats it by a set margin or a starter is ruled out.
- **Effort:** small
- **Fix risk:** a real but small edge stays on the bench.

#### U-04: In the playoffs the plan has no opponent, so no win chance, and it never learns who is still alive
- **Not built (Dec 22; batch 9):** needs a real Yahoo playoff page to build the reader on, or the bracket entered by hand each week.
- **Severity:** low
- **Confidence:** Verified — `leagues/leagues.json` hypeseason `schedule` holds weeks 1-14 only; nothing supplies `playoffAlive`; `c.mts` week 16: `win undefined`, `aliveUnknown true`. My `p.mts`: the lineup and this week's weight are unaffected.
- **Affects:** HypeSeason; weeks 15-17: alerts, the matchup page, stashes; live now
- **Where:** apps/worker/src/lib/context.ts:207-208; packages/planner/src/index.ts:726, :829-832, :848
- **What's wrong:** the opponent comes from the regular-season schedule in the config; the bracket is not read from Yahoo. The lineup still maximises points, but alerts show no opponent or win chance and stashes are off after round 1.
- **In practice:** this week's alert reads "Projected 112.3 (95-130)" with no opponent.
- **Suggested fix:** read the week's opponent from the team page the connector already loads, or add weeks 15-17 by hand.
- **Effort:** medium
- **Fix risk:** a page parser to check on a real playoff page.

#### U-05: Two pushes say something other than what happened
- **Fixed (Dec 22, PR 293, merged Dec 23 in PR 296; reported by the batch 3 thread):** a CAPTCHA, bot check or 403 says the cookie may be fine and not to refresh it yet (still a stop); the unconfirmed-save push says it was sent and could not be confirmed, and why.
- **Severity:** low
- **Confidence:** Verified — read `fantraxSignInStop` (`hawks.ts:463-470`: one fixed body, "the Fantrax session cookie is stale"), `browser-transport.ts:87-92` and `api.ts:124` (a bot check or any 403 becomes the same sign-in stop), and `outcomePush` (`hawks-execute.ts:238`).
- **Affects:** Hawks; Fantrax; pushes
- **Where:** `apps/worker/src/lib/hawks.ts:463-470`; `packages/connectors/fantrax/src/browser-transport.ts:87-92,165-169`; `apps/worker/src/trigger/hawks-execute.ts:238`
- **What's wrong:** (a) A CAPTCHA or bot check is pushed as "the session cookie is stale, refresh it". (b) Every "sent but not confirmed" result is pushed as "the re-read did not show it", also when no re-read ran or Fantrax plainly refused the save.
- **In practice:** Kyle refreshes a cookie that was fine and the block comes back; or he reads "re-read did not show it" for a save Fantrax actually has.
- **Suggested fix:** Carry the real reason into the push (for a bot check: "do not refresh the cookie yet"), and word the unconfirmed push from the result's own reason.
- **Effort:** small
- **Fix risk:** None.

#### U-06: The G-League push says "to approve ... nothing is placed without it" for a raise that goes by itself
- **Fixed (Dec 22, PR 292, merged Dec 22; reported by the batch 4 thread):** the push lists auto raises on their own and counts only the rest "to approve".
- **Severity:** low
- **Confidence:** Verified by reading `gleaguePlanPush` (the title and the line are built whenever the plan has a bid) and `planGleagueRun` (an auto raise is submitted and started at once, then the same push is sent). The reviewer's second point (the "let go" push while a row is open) follows from finding 3's wording at `gleague.ts:617` and `hawks-gleague.ts:463-467`.
- **Affects:** Hawks; pushes; live
- **Where:** `packages/planner/src/nba/gleague.ts:722-737`, `apps/worker/src/lib/hawks-gleague.ts:377,405-408,424`
- **What's wrong:** The push tells Kyle a raise waits for his tap and that nothing is placed without it, while the raise is already on its way.
- **In practice:** Kyle reads "1 bid to approve", finds nothing to tap, then gets "bid placed".
- **Suggested fix:** Tell the push which bids go by themselves ("Raising to $X by itself: your rule") and count only the others as "to approve".
- **Effort:** small
- **Fix risk:** None.

#### U-07: A bid's Approve push does not say when the auction ends, and Reject quietly drops the target for the whole offseason
- **Partly fixed (Dec 22, PR 294, merged Dec 23 in PR 296; reported by the batch 5 thread):** each ask names its auction end in PT and expires by it, is asked again with no 2-day quiet, and says what Reject does.
- **The rest built (Dec 24, PR 305; live since Dec 24, 11:33 AM PST; reported by the "Plan Gwinnett's free-agent bids" thread):** your card, "Not at this price": a rejected target stays on the list, the same years and price are not asked again, any other price is.
- **Severity:** low
- **Confidence:** Verified by reading the planner (`:375-378`: "you turned a bid on him down: not asked again", counted as lost so a backup opens) and the proposed bid's fields (no end time, though the market entry has one).
- **Affects:** Gwinnett; pushes and the to-do; live
- **Where:** `apps/worker/src/lib/baseball-moves.ts:326-332,376`, `packages/planner/src/mlb/offseason-moves.ts:194-208,296,375-378`
- **What's wrong:** The ask is good for 30 hours whatever the auction's clock says and names no end, so Kyle cannot tell a raise that must be tapped tonight from one that can wait. Reject on one price is read as "never this player": no later raise, and the next backup is asked instead. That is written in the doc but not on the ask.
- **In practice:** Kyle rejects a Sale raise meaning "not at that price"; next morning he is asked to bid $13.57M a year on Luzardo and Sale never comes back.
- **Suggested fix:** Put "auction ends <time PT>" in the ask and end the ask no later than the auction. Say on the ask that Reject drops the target.
- **Effort:** small
- **Fix risk:** None for the text.
- **Needs my confirmation:** Should Reject on a bid mean "drop this player for the offseason" (today's behaviour) or "not at this price, ask again if it changes"?

#### U-08: A mistaken Done cannot be undone and blocks that exact move for the rest of the period
- **Fixed (Dec 22, PR 297 commit ba3367f, merged Dec 23 in PR 296; reported by the batches 6 and 7 thread):** built the way you picked on the card "Undo for 24 hours": a Done you tapped yourself can be undone on the site for 24 hours, and the move goes back on your to-do. It adds migration 0023, which goes in the same Set up database run as 0022, before the jobs deploy.
- **Severity:** low
- **Confidence:** Verified for the mechanism — `packages/core/src/index.ts:99` (`reported_done` can only go to `confirmed`), `packages/planner/src/record.ts:79-87`, `apps/web/lib/own-moves.ts:79-81`. Likely for who is affected: production shows 5 confirmed HypeSeason lineups (so the after-first-save ladder should be in force) and Hawks `contract` rows alerted 9, reported done 3. Not checked: how many taps Done takes, and what a mistaken Done hides on a contract reminder.
- **Affects:** by-hand rows of every league (Hawks contract reminders today; HypeSeason pickups only if the ladder falls back to observe); site and alert links
- **Where:** as above
- **What's wrong:** Done means "I made it myself", unverified. There is no step back. For a pickup or trade the planner never proposes that same move again that week and the site refuses to queue it. Nothing notices that the platform does not show the move.
- **In practice:** Kyle taps Done on the wrong by-hand card. The reminder is gone and the move was never made.
- **Suggested fix:** When a newer full roster read does not show a move marked done, say so once and let the planner and the site treat it as not made. Skip waiver claims until waivers have run.
- **Effort:** medium
- **Fix risk:** A claim marked done does not show on the roster until waivers run; the check must wait for that.

#### U-09: One tap approves in Slack and on the site, with Reject beside it and no confirm
- **Fixed (Dec 24, PR 306; live since Dec 24, 11:33 AM PST; reported by the batches 6 and 7 thread):** built the way you picked on the card "Add a second tap". Approve on a message sent as you, a trade answer, a bid, a free-agent offer or a drop now asks "Yes, send it" first. On the site the step is checked by the server, so a page opened before the deploy cannot send in one tap. The approval link's page asks it too, and Slack's Approve shows Slack's own confirm box. Lineups, IR and roster moves, two-way switches, tenders and the restructure stay one tap, and Reject, Done and Skip never ask twice. The list is `@fa/core` `SECOND_TAP_TYPES`. It goes live with your merge and one jobs deploy, with no migration or secret. Slack messages sent before the deploy keep one tap until they expire. Reject was not moved away from Approve: on the site it now sits outside the second step.
- **Severity:** low
- **Confidence:** Verified by reading: Slack buttons carry no confirm step (`packages/notify/src/slack.ts:26-44`), the site's Approve and Reject are side by side in one form (`apps/web/components/DecisionButtons.tsx:28-34`), and an Approve wakes the executor at once (`apps/web/lib/decide.ts:99-102`). `docs/DECISIONS.md` records Kyle choosing one tap several times ("One tap per pitch" :421, "One tap each, sent as you" :851, "Send on my Approve" :831).
- **Affects:** all leagues; Slack DM buttons and every page with the buttons; live
- **Where:** as above
- **What's wrong:** Nothing separates an accidental thumb tap from a decision, and for the Hawks and Gwinnett the send starts immediately. This is how Kyle asked for it to work, so it is not a bug; the open point is only whether he wants protection against a mis-tap on things that cannot be undone.
- **In practice:** Scrolling the to-do on a phone, a thumb lands on Approve for a bid or a DM as Kyle; it goes out within a minute.
- **Suggested fix:** If he wants it: a second "Yes, send it" step only for moves that cannot be undone (DMs as him, bids, offers, drops), lineups staying one tap; and move Reject away from Approve.
- **Effort:** small
- **Fix risk:** One more tap on moves with a deadline.
- **Needs my confirmation:** Do you want a second tap before a message as you, a bid, an offer or a drop goes out, or keep one tap everywhere?

## 4. Performance improvements, ranked by payoff for effort

Quick wins first.

1. **O-01 An earlier lineup ask on non-Sunday game days** (small). Gain: hours instead of 90 minutes to approve, on the days when 4 of 9 asks have lapsed. Measure: share of HypeSeason lineup asks approved before lock, before and after.
2. **R-05 Count Browserless units** (small to medium). Not faster, but the only way to know how close the 1,000 are. Gain: a warning at 80% instead of a silent stop. Measure: the dashboard's monthly figure against the counted one.
3. **P-01 Smaller machine for the two jobs that usually do nothing** (small). Gain: about $3 a month of Trigger.dev's $5 free credit, if the assumed run times hold. Measure: cost by task on the usage page for a week before and after; check peak memory first.
4. **O-03 Save the best six when the only roster fault is a count** (small). Gain: no held lineup after a 2-for-1 trade. Measure: count of `illegal-plan` holds a month.
5. **O-02 Fill strict slots with the earliest kickoffs** (small). Gain: more legal cover for a late scratch. Measure: replay the season's plans and count scratches with no legal swap.

Bigger changes.

6. **O-04 Shrink CLAUDE.md and the handoff** (medium). Gain: about 25-30 thousand fewer tokens at the start of every session. Measure: bytes of the two files before and after.
7. **H-15 One shared FODS executor loop and one Pacific-day helper** (large). No speed gain; fewer places for the next fix to be missed.

Browser run time: the reviewers found no long fixed waits left in the Fantrax, FODS or Yahoo automation after the Dec 17 fixes. Site page load was not measured (the dev server was not started).

## 5. Needs my confirmation

Each of these depends on a league rule, a live setting or a site's behaviour that the repo cannot settle.

- **D-01** (The T-90 "late-scratch check" cannot see game-day inactives, and a Questionable starter is never flagged): on a game day, does Yahoo's team page change a player's tag to O (or anything) once he is declared inactive? One saved page from a Sunday morning answers it.
- **D-08** (A lineup Kyle set himself keeps a Doubtful starter, with no move and no alert): in a lineup you set yourself, should a Doubtful starter be (a) swapped like an Out player, (b) kept, with an Approve alert offering the swap, or (c) left as now?
- **D-09** (The deep tier's 64% "healthy" play rate still decides flex spots; the Dec 2 stopgap covers only K / DEF streams between two untagged players): extend the Dec 2 stopgap to flex spots now, or wait for the play-rate study?
- **Answered Dec 24, "Keep it automatic": D-11** (A run with no fresh injury data still saves by itself, and can undo a bench move Kyle just made): When injury data is stale, should an automatic save still be allowed to bring a player back into the lineup, or should that one wait for your Approve?
- **D-12** (A healed player left on Fantrax's IR is never started and never mentioned): What does Fantrax do in this league when the roster goes "illegal" for a healthy player on IR (block lineup changes, zero the score, nothing)? And would the commissioner treat a healthy player parked on IR as tanking?
- **D-21** (When players lock is an open question for the commissioner, and the design assumes the lenient answer): Ask Justin: does each player lock at his own game's first pitch, or the whole lineup at the day's first pitch?
- **D-25** ("Spent this season" assumes FODS's "Budget" figure falls after a win): On FODS's G-League page now, after the Dec 7 wins, does "Budget" still read $100,000 or has it gone down by what the wins cost? (One capture of `/nba/gleague-fa` settles it.)
- **D-27** (The defaults behind the asks (listed for Kyle, not a bug)): Do you want these dials listed on the Autopilot page, and do any of them (above all the "any gain at all passes" floor of 0) need changing?
- **D-28** (Bid walk-away prices mix a player's 2027 worth to Gwinnett with his league-wide value in later years): May a walk-away price be higher than what the player is worth to Gwinnett in 2027?
- **X-05** (An approved waiver claim ends `failed` with a league-wide block, and the system then loses track of the claim): until a real page is captured, should waiver claims go back to by-hand alerts, or keep posting on Approve with the block?
- **X-08** (An unconfirmed FODS write (G-League bid, drop, two-way, free-agent offer) also stops the Fantrax lineup saves): Should an unconfirmed FODS move keep stopping your Fantrax lineups (today's behaviour), or hold only other FODS moves?
- **X-13** (The Hawks' FODS lineup writer is not wired in; after the league moves, saves would still go to Fantrax and report success): Has Memphis given a date for lineups moving to FODS?
- **X-14** (The Fantrax requests carry marks a site could use to spot automation): Is `FANTRAX_USER_AGENT` set on Trigger.dev (Production)?
- **R-05** (Nothing counts Browserless units or warns before the 1,000 a month run out): What does the Browserless dashboard show for units used in December so far?
- **R-14** (The single pre-tip run can be timed off a player who cannot start): Do you want a second late check (about 10-20 Browserless units a month) on nights when a starter is questionable and plays in a late game? Today a 7:30 PM PT starter is decided on the 3:30 PM picture.
- **R-15** (The plan run opens its browser outside the one-at-a-time slot the other jobs share): How many browsers at once does your Browserless plan allow (the account page shows it)?
- **S-04** (A save is posted to whatever address the page's form names; nothing checks it is my team's roster, add or drop page): are you the commissioner of ATMFL2013 on Yahoo? If not, this stays a cheap hardening step.
- **P-01** (Two frequent scheduled jobs run on the 1 GB machine and usually do nothing): What does Trigger.dev's usage page show for the month's spend against the $5 credit?
- **O-01** (On Thursday, Friday and Saturday game days the first lineup ask comes 90 minutes before kickoff): On non-Sunday game days, do you want the lineup ask earlier (that morning or the evening before) and not only 90 minutes before kickoff?
- **H-10** (The baseball lineup shape is written separately in the valuation code, the Python model and the site): Does FODS score 1 SP a day or 2? (Already a question for Justin.)
- **Answered Dec 24, "Not at this price" (PR 305): U-07** (A bid's Approve push does not say when the auction ends, and Reject quietly drops the target for the whole offseason): Should Reject on a bid mean "drop this player for the offseason" (today's behaviour) or "not at this price, ask again if it changes"?
- **Answered Dec 24, "Add a second tap" (PR 306): U-09** (One tap approves in Slack and on the site, with Reject beside it and no confirm): Do you want a second tap before a message as you, a bid, an offer or a drop goes out, or keep one tap everywhere?

## 6. Suggested fix order

**Batch 1: HypeSeason's playoff weeks.** Do first: the playoffs end with NFL week 17. The first step is yours on the PC (put the loop on main), the rest is code.
X-01, R-06, R-07, X-02, D-01, O-01, D-06, D-07, X-06, R-20, R-13

**Batch 2: Knowing when it is dead.** So a stopped system, a failed morning or a spent free plan reaches you the same day.
R-03, R-04, R-01, R-05, R-11, R-18, R-19, R-10, R-21

**Batch 3: The Hawks' automatic lineup.** These saves go out with no approval, so wrong inputs go straight to Fantrax.
D-02, D-10, D-11, R-08, D-13, D-12, X-07, X-08, B-02, R-14, O-03, B-03, B-04, U-05, H-01

**Batch 4: G League and pickups.** The only FODS steps that can go without your tap, and the checks around them.
D-03, D-04, X-03, X-10, B-01, D-14, R-09, U-06, X-15, D-24, H-09, H-07, D-25

**Batch 5: Gwinnett's bids.** Before the first real bid is approved.
D-05, R-02, X-09, D-15, X-16, R-16, U-07, B-05, S-01, B-07

**Batch 6: The database guard and other security.** One fix with new tests for the two guard holes, then the small hardening items.
S-02, S-03, S-07, S-06, S-08, S-05, B-06, H-03, H-04, H-06, S-04

**Batch 7: Messages as you and the Approve screens.** What you see before you tap, and who a message goes to.
U-01, U-02, X-11, X-12, D-16, D-17, D-26, X-17, R-22, H-05, U-08, U-09

**Batch 8: Before the baseball season (by early March).** All dormant today; they bite when Gwinnett's lineups switch on Mar 24, or when the Hawks' lineups move to FODS.
X-04, D-18, D-19, R-12, D-20, D-21, X-13, H-16, H-17, R-23, H-10, D-28

**Batch 9: cleanup and small items.** Low severity, no live risk; any order.
D-08, D-09, D-22, D-23, D-27, X-05, X-14, R-15, R-17, P-01, O-02, O-04, H-02, H-08, H-11, H-12, H-13, H-14, H-15, U-03, U-04

Batch 1's first item is not a code change: on the PC, stop the loop, switch the checkout to `main`, pull, and start the loop again, then change `restart-loop.cmd` so it cannot land on another branch. Say the word and I will give the exact steps. Fixing X-01 also switches on X-05 on the PC (an approved waiver claim then ends `failed` with a block), so answer its question first.

## 7. Not checked, and why

- **The Windows scheduled task's definition** (trigger, restart on failure, wake from sleep, run after a missed start). The PC was reachable only as a read-only folder, which cannot run `schtasks`. What a sleep, reboot or Windows update does to the loop is therefore judged from `restart-loop.cmd` and the loop's code only: the script ends in `pause`, has no restart on a crash, and nothing pushes when the loop is dead while the cloud is on (R-07).
- **The PC's exact commit.** `29e4c207` is not in the cloud clone, so what the PC lacks comes from the commits that changed the Yahoo code after Dec 6 (`bcf2502`, `e961b2d`), not a direct diff.
- **Live site behaviour:** what a locked Fantrax row looks like, whether Yahoo flips a tag at inactives, FODS's pending-bids paging and its G-League "Budget" figure, real answers after a waive or an offer. No live site was touched, by your rule.
- **Service dashboards:** real Browserless units, Trigger.dev spend, the Browserless concurrency limit, Vercel's settings, the Slack tokens' real scopes, whether `FANTRAX_USER_AGENT` and `YAHOO_CLOUD` are set as the docs say.
- **Git history before Dec 3, 2026.** The clone is shallow (477 commits). The secret scan covers Dec 3-22 and every tracked file; earlier history was scanned by the earlier audits.
- **Real concurrency.** Races were judged from the SQL; the test database is single-connection.
- **The Python model's tests** (no `mlb/.venv` in the audit container) and the model tables in the project files. The model was skimmed for seeds, point-in-time filters and plan validation only.
- **Lighter by your choice:** Gwinnett's in-season code, the draft board, the rivals, deadline, money, news and report runs past their start rules, trade grading and market values for the NFL (no trade can happen in weeks 16-17), and `cap.ts` line by line (sampled).
- **Phone rendering and page speed** of the site.

## 8. Commands run and results

| Command | Result |
|---|---|
| `pnpm install --frozen-lockfile` | Done, no tracked file changed |
| `pnpm typecheck` | exit 0 |
| `pnpm lint` | exit 0 |
| `pnpm test` | 328 files, 3,382 passed, 3 skipped, 353 s |
| `pnpm audit` | 9 advisories (2 high, 7 moderate), all through `node-html-parser` (`css-what`, `domutils`): slow parsing of deeply nested HTML, no data exposure (H-14) |
| `pnpm outdated -r` | 13 packages behind, among them `web-push` 3.6.7 → 4.0.0 and the three held back on purpose (`playwright`, `node-html-parser`, `hyparquet`) |
| `git status` after the audit | Only `AUDIT.md` changed |
| Reviewers' scratch scripts (`npx tsx`, pure functions, in-memory PGlite) | About 20 scripts; each result is quoted in its finding and was re-run by a verifier |
| Single test files run by reviewers | None failed |
| One read-only query on production (ladder, leases, open exceptions, pauses, 30-day action counts, sizes) | Results in section 2 |
| Read-only listing of the PC's repo folder and `restart-loop.cmd` (no `.env` value read) | Branch, commit and script as in X-01 and R-06 |

Not run: any executor, loop, `pnpm yahoo:*`, `hawks:*`, `baseball:*`, `trigger:*`, `db:*`, deploy, or anything that fetches from a league site.
