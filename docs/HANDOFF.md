# Handoff — Sun Nov 22, 2026, 11:25 AM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4i). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `6e5b94c`**: PR #127 (merged 8:19 PM PST, CI green): the **East race** on `/app/hawks` in
  place of Fantrax's division odds (Kyle: "East race"; `@fa/planner` `nba/race.ts`, `leagues/hawks/alignment.json`):
  on Nov 20's standings the Hawks are 11th in the East, 2 GB of the play-in (Miami, 10th), tied with four teams for the
  3rd-worst record outside the play-in, on the line between the 2-ball and 3-ball lottery tiers (a tie the CBA does not
  settle); site-only, no worker deploy. Before it, PR #125 (session 4i, merged 7:35 PM PST): Fantrax's "% Playoffs" read as
  `divisionOdds`; `ws` and `systeminformation` patched by overrides (`pnpm audit --prod` clean); a FODS read that gets
  in closes its sign-in exception; the app's push keys derived from APPROVAL_SECRET. Before it, #124 (session 4h,
  merged 6:46 PM PST): the site fits any phone or tablet (Kyle: "it fits now on my phone"), Next.js 16.4.6, zod
  4.6.7. Vercel's production deploy of `b55242e` succeeded; the worker: **Deploy jobs** run 56 (7:35 PM PST), success.
- **HypeSeason (Yahoo): unblocked.** `login` on the PC at 6:30 PM PST closed the sign-in exception; `export-session`
  stored the first sealed session for the cloud browser (6:30 PM); the loop runs again (`pc:DESKTOP-L652VNE:43452`,
  PowerShell window on the PC) and re-read the rosters at 6:31 PM. Sunday's 8:30 AM PT plan can run; the Nov 2
  `stale-data` closes at that run. Every lineup still waits for Kyle's Approve.
- **FODS: signed in again.** `FODS_COOKIE` refreshed 6:47 PM; `hawks-cap` run by hand at 6:48 PM read My Team ($199.447M,
  17 contracts), all 30 franchises and all 30 cap tables, and started the league map (today's idempotency key, so the
  10:40 PM run reads salaries but not the map again).
- **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip, saves confirmed. NBA projection v1.4; dynasty
  `nba-dynasty-v1.5`. **Pushes:** the Slack DM and the iPhone app (signed up 7:49 PM PST, test push delivered; Kyle:
  "phone nofitcations works"); ntfy off.

## Broken or waiting
- **Sun Nov 22's HypeSeason lineup was not saved.** Kyle approved at 9:30:25 AM PST; the PC loop had been off since
  Sat evening (its 6-hourly roster re-reads stopped after 6:31 PM; a new process, pid 45208, started at 10:11 AM) and
  its 10:11 pass found the slot locked and Kyle's own edits, so it left the lineup as he set it. The T-30 check ran at
  9:30:07, 18 s before the Approve. **The warnings are live** (Kyle: "Warn me right away"; PR #133 merged 11:09 AM
  PST, Deploy jobs run 58 green 11:09 AM): the T-30 push names an off PC loop, a final check 10 minutes before each lock
  (booked from the next 4 AM planner run on), and every Approve answer warns. **The cloud backup is on** (Kyle: "test
  the cloud backup next", "Yes, switch it on", "done, cloud backup is on"): his PC chat added `YAHOO_SESSION_KEY` (by
  clipboard) and `YAHOO_CLOUD` on Trigger.dev Production (names checked 11:24 AM PST); the probe (`yahoo-cloud` run,
  11:21 AM PST) read the team page: `browser_sessions.last_check` = `signed-in`; `YAHOO_CLOUD=run` set by his PC chat
  (its value is not visible from the cloud). Approved Yahoo moves now save within about 10 minutes with the PC off; the
  PC loop stays as the backup (one lease). Not yet seen: a real move saved by the cloud.
- **FODS: the stored login works.** PR #130 deployed (Deploy jobs run 57); `FODS_USERNAME` / `FODS_PASSWORD` on
  Trigger.dev Production, `FODS_COOKIE` deleted (Kyle's "Prove it tonight", names checked 10:16 PM PST). The
  `hawks-cap` read of Sat 11:39 PM PST had no cookie and got in: My Team $199.447M, 17 contracts, all 30 franchises,
  the contracts board (9 to sell); no `fods-login-required`. No more cookie refreshes; a refused login, a CAPTCHA or a
  2-step code would raise `fods-login-required` and one push.
- **The Oct 31 `fods-login-required`** closed at 7:52 PM PST (the first FODS read after #125).
- **Rookie-scale team options due Mon Nov 30:** Topic and Essengue undecided (auto-accepted); push Fri Nov 27.
- **The cloud Yahoo browser** has a session for the first time; its probe (SETUP §9.6) has never run and
  `YAHOO_CLOUD` is not checked. The PC loop is the executor.
- **Two old handoff PRs**, #72 and #85 (`claude/handoff-3u-push-test`, `claude/handoff-3y-3`), are the last of the 12
  branches; the cloud proxy refuses branch deletes. **A false `job-missed`** closes Sun afternoon; the Oct 23 Hawks
  `set_lineup` waits to be cancelled on the to-do; veterans' later seasons run 8-11% high; audit BUG-110 / 119 / 120 /
  122 open, 105 / 118 / 131 partial.

## Waiting on Kyle
- **Keep the PowerShell window with the loop open** (or restart `run --loop 300 --reimport-hours 6` after a reboot).
- **Topic and Essengue's team options** by Nov 30. **Ask the commissioner:** Dec 31 or Jan 15 trade deadline.
- Close PRs #72 and #85 with "Delete branch" on GitHub.

## Next
1. The first real pushes on the app (a worker push, not only the test); his next notes on the site from his phone.
2. Sunday: the 8:30 AM PT HypeSeason plan runs (Approve), and the `stale-data` closes.
3. **Later:** the yahoo-cloud probe; Phase 6 offseason planners; D2 in late January; the
   holdout checks after Apr 20, 2027.
