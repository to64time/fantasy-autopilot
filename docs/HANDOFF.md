# Handoff — Fri Jan 1, 2027, about 6:00 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How each piece works is in its own doc; how we got
here is in `docs/history/` (the long handoff this replaced: `docs/history/handoff-2026-12-22.md`).

**DMs read through: Thu Dec 24, 7:48 AM PST** (the daily GM session's newest read). Start from the newest `gm-session`
snapshot's `session.readThrough` when it is later (`docs/GM-SESSION.md` → step 1).

## Live now
- **Jobs:** main `edea714` (PR 319), 20261229.3, deployed by itself Dec 28, 10:39 PM PST (Deploy jobs run 52465882702,
  passed), after PRs 316, 320 and 317 deployed the same way one at a time that evening. PR 318 deploys itself on its
  merge, the last of the Dec 27 audit's. Before them: `83292f1` (PR 315, Dec 27, 8:18 PM PST).
- **Deploys start by themselves** (PR 309, Dec 27): a merge to `main` that changes what the jobs run starts Deploy jobs
  on GitHub, free while the repo is public; markdown, tests and the site start nothing. The PC deploy (SETUP §2;
  `C:\Users\Stack\fa-deploy`) is the fallback.
- **Database:** migrations through 0023 (0022: a move can only be created as proposed; 0023: Undo a Done for 24 hours).
- **The first full morning on the audit's fixes (Dec 24) was clean:** the 4 AM planner, the Hawks' 9 AM plan, the baseball desk,
  moves and news all left their heartbeat; Browserless is counted.
- **Site:** builds itself from `main`. **PC:** the Yahoo loop runs `3fba538`; it was off from Dec 23, 11:12 PM until
  about 9:47 AM PST Dec 24 (the new "loop is not running" notice told Kyle) and passes again.
- **The Dec 22 audit** (`AUDIT.md`, 114 findings, its "Fix status" table is the source of truth): every batch is merged
  (PRs 291 to 297); what is left waits on Kyle's answers or on real site data.
- **The Dec 27 audit** (77 findings, BUG-001 to BUG-077; in the project files, `audit/AUDIT-2026-12-27.md`, not in git):
  fixing started Dec 28 on Kyle's "fix it all pleaase", section 6's batches split over four threads; a section 5
  question he has not answered is built on the audit's recommended option. Batches 1, 5 and 8: PR 316 (the test that
  broke Tue Dec 29, 10 AM PST; merged Dec 28, 9:55 PM PST) and the pull request after it, merged on his card "Merge all
  the fixes" (Dec 28, 9:54 PM PST) once its checks pass; then the other threads' PRs 317, 319 and 318, one at a time.
  Batch 4 (Gwinnett in season, 14 findings) is PR 317, merged next on that card; it deploys itself (no migration). Since
  it, the site shows Gwinnett's lineups as "Approve (until the ruleset is accepted and a game-day page is captured)"
  (BUG-032). Batches 2 and 3 are PR 319. Batches 6 and 7 (the Hawks' 2027 offseason, HypeSeason's next season, 25
  findings) are PR 318, merged last; no migration.
- **HypeSeason is off for the offseason** since Dec 27, 10:51 AM PST (Kyle: "my fantasy football season hypeseason is
  over"; his card "Pause it now"): a pause of everything in the league on `/l/hypeseason/settings`. It already stops the
  plan runs' asks, the lock checks and every Yahoo move. The rest (no bookings, no cloud reads, no PC-loop Yahoo reads,
  a quiet Tuesday grade, no Sunday-report section, no watchdog checks) is PR 310, live in the cloud since 20261227.1; the
  PC loop takes its part when `restart-loop.cmd` runs. **Unpause** there turns it back on, after the new NFL season
  checklist (`docs/RULES-IN-DETAIL.md` → HypeSeason, PR 318); an Unpause after 4 AM books that day's runs, scans stay
  off while it is paused, and the site's strip shows one grey "paused since" chip for it.
- **Hawks:** lineups on auto, tanking on purpose; G League and pickups on Approve; the trade push for Kuzma and the block
  runs to **Jan 15** (`docs/DEADLINE-PLAN.md`); pitches wait on his tap.
- **The baseball model:** batches 1 and 2 are merged (PRs 300 and 302, his cards "Merge it, keep the bid list" and "Merge,
  on for Opening Day"; `docs/BASEBALL-MODEL-V4.md`, `-V5.md`) and live, the worker part too; nothing in batch 2 acts
  before Mar 17 2027.
- **Gwinnett:** the desk, bids, bid watch, rivals, money, news, draft board and trade agent run each morning
  (`docs/BASEBALL-*.md`); bids up to the $274M ceiling, each on his Approve. The money plan on the new model (PR 303,
  his card "Merge now": Marte's extension off, Holliday about $14.4M from 2030) and the deadline plan on the Dec 24 model
  (PR 304) are live. Reject on a bid means "not at this price" (PR 305, audit U-07). Sale and Bohm were first asked
  Dec 28 (PR 301's list read found all 11 targets). **Qualifying offers** (Jan 1 2027): King, Sale and Arozarena carry
  one (46.30 points; a taxpayer's first QO signing costs its 2nd and 5th picks and $1M, a second its 3rd and 6th), so
  the bid plan now counts that cost (`docs/BASEBALL-FA-BIDS.md` → Qualifying offers). His card "Sale only" (Jan 1,
  5:53 PM PST): Arozarena and King off, Luzardo a primary (PR 327, merged on his card "Merge once CI passes", 6:14 PM
  PST; it deploys itself). A bid over a QO must be on FODS before Jan 21, 11:59 PM ET.
  Justin's Dec 29 answers: extensions are priced by FODS's calculator, not 150%; the plan priced on it (PR 326:
  Holliday now, 2030-37 at $5.67M, unconfirmed; rerun on the "Sale only" list: 2027 $270.7M, 2028 planned $237.6M, $6.4M
  under the line) waits on Kyle's merge. Until it merges, the live money page still counts Arozarena and King.
- **A second tap** ("Yes, send it") before a message as Kyle, a bid, an offer or a drop goes out (PR 306, audit U-09).
- **CI runs on every pull request again** (Kyle, Dec 27: the repo is public, so GitHub's standard runs are free): the
  typecheck and tests, not for markdown-only changes, a newer push cancelling the older run (`.github/workflows/ci.yml`).
  If the repo goes private again, a pull request's run is skipped at no cost. Sessions still run `pnpm check` before a
  merge (CI runs no lint). Nothing private goes in the repo (CLAUDE.md → Hard rules 8).

## Broken or waiting
- **FODS refused the stored login after about a day** (Dec 22, Dec 24): the sign-in was typed in a browser that still
  held the run-out session. The fix (a sign-in from a clean browser, PR 308) is live since Dec 27, 1:00 PM PST. The hold
  was cleared that morning (10:46 AM PST, his card "Yes, clear it now") and the 11:43 AM desk read signed in. Not yet
  seen: a sign-in more than a day after the last one. If it is refused again: **Resolved** on "FODS needs a sign-in" on
  `/exceptions`, then **Read from FODS now** on `/l/hawks/cap`.
- **Gwinnett's tender list never reached Kyle** when FODS opened the tenders (Dec 30, TC salary $780,000): the
  once-a-season push had fired Dec 12, when the rollover listed his TC players before the salary was set. Fixed in PR 323
  (merged Jan 1 2027, 5:53 PM PST, and deployed itself): the push waits for the TC salary, splits the calls
  as FODS's Team Control page holds them, and reminds once 3 days before the Jan 12 non-tender deadline. He tenders on
  FODS himself. (Gwinnett's bids: proposed since Dec 28, each on his Approve.)
- **The Hawks' Pick Ledger has had no good read since Mon Dec 21, 11:39 PM PST** (FODS reworded a protected pick's terms).
  The fix (PR 299) is live and has not met the site yet: the sign-in hold came first. The old read ran out on Dec 24 at
  11:39 PM; until the next good one, swap and protected-pick ideas stop and a pick already tied up in another deal can be
  suggested as if it were free.
- **The site's own "jobs have stopped" push is off** until `CRON_SECRET` is on Vercel (SETUP §18); the chip on each page
  works without it. It also needs a phone: **the app has had no phone signed up since Dec 17, 9:22 AM PST** (Apple
  dropped the iPhone's subscription), so every push goes by Slack only. Once the batch 1 fixes are live, a to-do item
  "The app has no phone signed up" stays open (one Slack push) until a phone signs up again (SETUP §14 and §18).
- **Never run against Trigger.dev yet:** the 4 AM planner's restart and the run expiry (audit R-04, R-21).
- **ATMFL's three Yahoo scheduled tasks are paused** (they set lineups outside the ledger); resume only on his word.
- **Hawks market values** (MV-c): tested, not used; 5 of the 10 new trades were in the feed by Dec 29, score it at 10
  (`docs/NBA-MARKET-VALUES.md`). The ask caps (live since Dec 27) missed absorbs: taking a bad contract still asked
  1sts; capped like the summer plan's on the Dec 29 branch `claude/project-thread-wy9qxc`, for Kyle's merge.
- Yahoo's trade pages are refused until real pages are captured (next season).

## Waiting on Kyle
- Turn notifications on again in the app on his iPhone (SETUP §14): the site's alarm and the ringing pushes need it.
- HypeSeason's PC part (PR 310's and PR 318's: the season from the date, the league id from the database, no crosswalk
  needed while paused): `restart-loop.cmd` on his PC, or the loop's scheduled task turned off for the offseason.
- `CRON_SECRET` on Vercel: he pastes the value himself.
- The audit's open Hawks and Gwinnett questions (`AUDIT.md` → section 5).
- PR 289 (his Dec 31 extension call, "extend nobody") and Dependabot's PR 283: his merge.
- Gwinnett: accept the baseball ruleset; Justin answered questions 1-13 on Dec 29, not the five money ones (14-18), so
  the release of Woodruff, Cortes and Winker still waits (to cut 2027's bill it must come before bids land, about Jan 19).
- PR 326 (the money plan on FODS's extension price): his merge; any extension is his on FODS, by Mar 23.
- Hawks: Ben Simmons' disabled player exception ($2.695M, his request to Memphis, until Jan 15).

## Next
1. FODS: a sign-in more than a day after the last one gets in and `browser_sessions` (`fods`) renews itself; after the
   first good nightly read `fods-pick-ledger` has a `page`, and about 9:30 AM PST the morning after it
   `baseball-moves-plan` has bids.
2. The Jan 15 deadline: the Hawks' pitches and answers (once batch 2 is live, none is sent after Jan 15, 9 PM PT). Dec
   31: the last day for extensions.
3. After each merge that changes the jobs: check that its Deploy jobs run passed (Actions, `gh api`, free); after a merge
   of more than 300 files, that one started at all (BUG-075). A merge with a migration stops at the migration check:
   Set up database on Kyle's OK, then Run workflow.
4. After the batch 1, 5 and 8 merge: the first nightly FODS read (10:40 PM PST) leaves no `fods-nightly-read-failed`
   item, the Sunday reports leave a heartbeat (Jan 3), and "The app has no phone signed up" opens or, once he signs the
   iPhone up again, closes. Sessions opened after it load the Supabase guard for every Supabase tool.
5. After the batch 2 and 3 merge: the first Hawks 9 AM run's push (a lineup Fantrax already had says "already set"); a
   `hawks-execute` heartbeat each pass; the nightly G-League read still reads (a `GleaguePageChangedError` means FODS
   renamed something: add its words to `parseGleagueFaPage`; no "PERIOD CLOSED" page is captured yet). Since PR 318 the
   matchup's `matchupPlayers` also takes injury tags only since the roster read and a Fantrax "no game" day (BUG-007).
6. The morning after the tender fix merges (it deploys itself), about 9:30 AM PST: "Gwinnett: tenders are open on FODS"
   (9 tenders, 7 non-tenders); Sat Jan 9 the reminder if FODS still lists calls; none after Jan 12.
7. The Gwinnett offer sheet asOf 2027-01-02 (the commissioner's answer: a cover holds for 2027 only; seven gets) stops
   Jan 23: rerun `fa-mlb trades --today --offers` before then, or once FODS's rosters or block change, and merge it (the
   merge deploys it).
8. Mar 18 2027, the spring model's first day: rebuild the day rates (`fa-mlb values`, then `pnpm baseball:rates`, the 17
   pinned tests moved; a two-way player then gets a hitter's rate, audit BUG-052) and merge before Mar 24 (the merge
   deploys); `inSeason.on` is already true and acts from Mar 25. Mar 17-23: the spring mornings only say who would come
   up (BUG-042); the first call-ups for his Approve come on Mar 24.
9. Mar 25 2027 on, the first game day with a locked and an injured row: capture FODS's Lineup page into
   `fixtures/baseball/fods/`, pass the reader's test on it and set `lineups.json` `gameDayCapture` (audits X-04,
   BUG-039: the planner already holds a kept row's slot). Until then every Gwinnett lineup waits for his Approve.
10. The money file records its inputs since the Jan 1 run, and still prices a point at $157,555 against the values
   run's $157,683 (BUG-072): rerun `pnpm mlb:values` and `fa-mlb money --write-fixture` on the same day to find why.
11. Jul 1 2027: the Hawks' jobs plan season 2028 on an empty schedule and box scores and last season's rosters until its
   files exist (audit BUG-047); check the first summer night's plan, trade ideas and contracts board.
12. Aug 2027: the planner says once that HypeSeason is still paused. Before Unpause, a chat on this repo runs the **new
   NFL season checklist** (`docs/RULES-IN-DETAIL.md` → HypeSeason): the new Yahoo league id (`platformLeagueId`),
   ruleset, schedule and team names, the season's crosswalk, `SEASON` on Trigger.dev and a PC loop restart. Not yet run
   end to end on a real new season.
