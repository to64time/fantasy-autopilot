# Handoff — Mon Dec 28, 2026, about 6:30 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How each piece works is in its own doc; how we got
here is in `docs/history/` (the long handoff this replaced: `docs/history/handoff-2026-12-22.md`).

**DMs read through: Thu Dec 24, 7:48 AM PST** (the daily GM session's newest read). Start from the newest `gm-session`
snapshot's `session.readThrough` when it is later (`docs/GM-SESSION.md` → step 1).

## Live now
- **Jobs:** from main `83292f1` (through PR 315), deployed by GitHub Actions by itself on that merge, Dec 27, about
  8:18 PM PST. It carries the FODS sign-in fix (PR 308), HypeSeason off (PR 310) and the no-read bid start (PR 311).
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
- **The Dec 27 audit** (77 findings, `/mnt/project-files/audit/AUDIT-2026-12-27.md`) is being fixed on Kyle's "fix it
  all pleaase" (Dec 28), section 5 on its recommended options (BUG-054 on his own answer): batches 1, 5, 8 (PR 316 and
  more), 4 (PR 317), 6 and 7 (PR 318), and 2 and 3 (branch `claude/project-thread-kutdgm`) each in their own thread.
- **HypeSeason is off for the offseason** since Dec 27, 10:51 AM PST (Kyle: "my fantasy football season hypeseason is
  over"; his card "Pause it now"): a pause of everything in the league on `/l/hypeseason/settings`. It already stops the
  plan runs' asks, the lock checks and every Yahoo move. The rest (no bookings, no cloud reads, no PC-loop Yahoo reads,
  a quiet Tuesday grade, no Sunday-report section, no watchdog checks) is PR 310, live in the cloud; the PC loop takes
  its part when `restart-loop.cmd` runs. **Unpause** there turns it back on (`docs/RULES-IN-DETAIL.md` → HypeSeason).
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
  held the run-out session. The fix (a sign-in from a clean browser, PR 308) is live since Dec 27; check that
  `browser_sessions` (`fods`) renews itself past a day. If the hold comes back: **Resolved** on "FODS needs a sign-in"
  on `/exceptions`, then **Read from FODS now** on `/l/hawks/cap`.
- **No Gwinnett bid was proposed on Dec 23 and 24:** FODS changed its empty pending-bids page and its name search found none
  of the 11 targets. Fixed in PR 301, live since Dec 24, 10:20 AM PST; the first plan (about 9 AM PST) after FODS lets the
  cloud in should show Sale and Bohm for his Approve and close the `baseball-market-unread` notice. Dec 27 had none either:
  the 11:10 AM start found no desk read (the hold) and spent the day's key, so the 11:43 AM read started nothing. The fix
  (a start without today's read has a key of its own, PR 311) is live; Dec 28 was its first morning.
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
- The Dec 27 audit's pull requests, batches 2 and 3 among them: his merge. No migration, no new secret or setting; the
  merge deploys itself. Whichever of PR 318 (batches 6 and 7, BUG-007) and batches 2 and 3 merges second takes one small merge
  in `apps/worker/src/lib/hawks.ts` `matchupPlayers` (keep that thread's version).
- The PC loop picks up HypeSeason's part when `restart-loop.cmd` runs, or the loop's scheduled task can be turned off
  for the offseason.
- `CRON_SECRET` on Vercel: he pastes the value himself.
- The Dec 22 audit's open Hawks and Gwinnett questions (`AUDIT.md` → section 5).
- PR 289 (his Dec 31 extension call, "extend nobody") and Dependabot's PR 283: his merge.
- Gwinnett: accept the baseball ruleset; Justin's answers (18 questions sent Dec 21), and with them the release of
  Woodruff, Cortes and Winker.
- Hawks: Ben Simmons' disabled player exception ($2.695M, his request to Memphis, until Jan 15).

## Next
1. After the first FODS read that gets in: `fods-pick-ledger` has a `page`, and about 9:30 AM PST the morning after it
   `baseball-moves-plan` has bids. `browser_sessions` (`fods`) renews itself past a day.
2. The Jan 15 deadline: the Hawks' pitches and answers (none is sent after Jan 15, 9 PM PT once batch 2 is live). Dec 31:
   the last day for extensions.
3. After batches 2 and 3 go live: the first Hawks 9 AM run's push (a lineup Fantrax already had says "already set");
   a `hawks-execute` heartbeat each pass; the nightly G-League read still reads (a `GleaguePageChangedError` means FODS
   renamed something: add its words to `parseGleagueFaPage`); the first "PERIOD CLOSED" page is uncaptured.
4. The Gwinnett offer sheet stops Jan 12: rerun `fa-mlb trades --today --offers` before then and deploy it.
5. Mar 18 2027, the spring model's first day: rebuild the day rates (`fa-mlb values`, then `pnpm baseball:rates`, the 17
   pinned tests moved) and deploy before Mar 24; `inSeason.on` is already true and acts from Mar 25.
6. Aug 2027: the planner says once that HypeSeason is still paused. Before Unpause, the new Yahoo season needs its league
   id, ruleset and schedule in `leagues/leagues.json` (a renewed Yahoo league usually gets a new id).
