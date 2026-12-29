# Handoff — Mon Dec 28, 2026, about 6:15 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How each piece works is in its own doc; how we got
here is in `docs/history/` (the long handoff this replaced: `docs/history/handoff-2026-12-22.md`).

**DMs read through: Thu Dec 24, 7:48 AM PST** (the daily GM session's newest read). Start from the newest `gm-session`
snapshot's `session.readThrough` when it is later (`docs/GM-SESSION.md` → step 1).

## Live now
- **Jobs:** Trigger.dev production from main `83292f1` (PR 315, the Gwinnett report's renamed team), deployed by itself
  Dec 27, 8:18 PM PST (Deploy jobs run 52223104675, on the merge); before it main `88dff11` (PR 311) the same way at
  1:10 PM PST, and 20261227.1 from main `8bafa20` (PRs 308, 310, 312, 309) by hand at 1:00 PM PST.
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
- **The Dec 27 audit** (77 findings, BUG-001 to 077; kept in the project files, not in this public repo) is being fixed
  on Kyle's "fix it all pleaase" (Dec 28, 5:03 PM PST), each section 5 question on the audit's recommended option
  (`docs/DECISIONS.md`, Dec 28). In review: PR 316 (BUG-035, the Undo Done test), PR 317 (batch 4, Gwinnett in season)
  and the pull request for batches 6 and 7 (the Hawks' 2027 offseason, then HypeSeason's next season); batches 2 and 3
  (Hawks trades and lineups) have their own thread.
- **HypeSeason is off for the offseason** since Dec 27, 10:51 AM PST (Kyle: "my fantasy football season hypeseason is
  over"; his card "Pause it now"): a pause of everything in the league on `/l/hypeseason/settings`. It already stops the
  plan runs' asks, the lock checks and every Yahoo move. The rest (no bookings, no cloud reads, no PC-loop Yahoo reads,
  a quiet Tuesday grade, no Sunday-report section, no watchdog checks) is PR 310, live in the cloud since 20261227.1; the
  PC loop takes its part when `restart-loop.cmd` runs. **Unpause** there turns it back on, after the new NFL season
  checklist (`docs/RULES-IN-DETAIL.md` → HypeSeason; batch 7's pull request writes it and makes the code follow it).
- **Hawks:** lineups on auto, tanking on purpose; G League and pickups on Approve; the trade push for Kuzma and the block
  runs to **Jan 15** (`docs/DEADLINE-PLAN.md`); pitches wait on his tap.
- **The baseball model:** batches 1 and 2 are merged (PRs 300 and 302, his cards "Merge it, keep the bid list" and "Merge,
  on for Opening Day"; `docs/BASEBALL-MODEL-V4.md`, `-V5.md`) and live, the worker part too; nothing in batch 2 acts
  before Mar 17 2027.
- **Gwinnett:** the desk, bids, bid watch, rivals, money, news, draft board and trade agent run each morning
  (`docs/BASEBALL-*.md`); bids up to the $274M ceiling, each on his Approve. The money plan on the new model (PR 303,
  his card "Merge now": Marte's extension off, Holliday about $14.4M from 2030) and the deadline plan on the Dec 24 model
  (PR 304) are live. Reject on a bid means "not at this price" (PR 305, audit U-07).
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
- **No Gwinnett bid was proposed on Dec 23 and 24:** FODS changed its empty pending-bids page and its name search found none
  of the 11 targets. Fixed in PR 301, live since Dec 24, 10:20 AM PST; the first plan (about 9 AM PST) after FODS lets the
  cloud in should show Sale and Bohm for his Approve and close the `baseball-market-unread` notice.
- **The Hawks' Pick Ledger has had no good read since Mon Dec 21, 11:39 PM PST** (FODS reworded a protected pick's terms).
  The fix (PR 299) is live and has not met the site yet: the sign-in hold came first. The old read ran out on Dec 24 at
  11:39 PM; until the next good one, swap and protected-pick ideas stop and a pick already tied up in another deal can be
  suggested as if it were free.
- **The site's own "jobs have stopped" push is off** until `CRON_SECRET` is on Vercel (SETUP §18); the chip on each page
  works without it.
- **Never run against Trigger.dev yet:** the 4 AM planner's restart and the run expiry (audit R-04, R-21).
- **ATMFL's three Yahoo scheduled tasks are paused** (they set lineups outside the ledger); resume only on his word.
- **Hawks market values** (MV-c): tested, not used; score it when 10 more trades are in the feed
  (`docs/NBA-MARKET-VALUES.md`).
- Yahoo's trade pages are refused until real pages are captured (next season).

## Waiting on Kyle
- The Dec 27 audit's pull requests: his merge (each merge that changes the jobs deploys itself; none has a migration).
- HypeSeason's PC part (PR 310's, and batch 7's: the season from the date, the league id from the database, no crosswalk
  needed while paused): `restart-loop.cmd` on his PC once batch 7 is merged, or the loop's scheduled task turned off for
  the offseason.
- `CRON_SECRET` on Vercel: he pastes the value himself.
- The Dec 27 audit's section 5 questions: answered by the recommended options unless he picks another.
- PR 289 (his Dec 31 extension call, "extend nobody") and Dependabot's PR 283: his merge.
- Gwinnett: accept the baseball ruleset; Justin's answers (18 questions sent Dec 21), and with them the release of
  Woodruff, Cortes and Winker.
- Hawks: Ben Simmons' disabled player exception ($2.695M, his request to Memphis, until Jan 15).

## Next
1. FODS: a sign-in more than a day after the last one gets in and `browser_sessions` (`fods`) renews itself; after the
   first good nightly read `fods-pick-ledger` has a `page`, and about 9:30 AM PST the morning after it
   `baseball-moves-plan` has bids.
2. The Jan 15 deadline: the Hawks' pitches and answers. Dec 31: the last day for extensions.
3. After each merge that changes the jobs: check that its Deploy jobs run passed (Actions, `gh api`, free). A merge with
   a migration stops at the migration check: Set up database on Kyle's OK, then Run workflow.
4. The Gwinnett offer sheet stops Jan 12: rerun `fa-mlb trades --today --offers` before then and merge it (the merge
   deploys it).
5. Mar 18 2027, the spring model's first day: rebuild the day rates (`fa-mlb values`, then `pnpm baseball:rates`, the 17
   pinned tests moved) and merge before Mar 24 (the merge deploys); `inSeason.on` is already true and acts from Mar 25.
6. Jul 1 2027: the Hawks' jobs plan season 2028 on an empty schedule and box scores and last season's rosters until its
   files exist (audit BUG-047); check the first summer night's plan, trade ideas and contracts board.
7. Aug 2027: the planner says once that HypeSeason is still paused. Before Unpause, a chat on this repo runs the **new
   NFL season checklist** (`docs/RULES-IN-DETAIL.md` → HypeSeason): the new Yahoo league id (`platformLeagueId`), ruleset,
   schedule and team names, the season's crosswalk, `SEASON` on Trigger.dev and a PC loop restart. Not yet run end to
   end on a real new season.
