# Handoff — Sat Nov 21, 2026, 10:03 PM PST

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
- **FODS: the stored login is on.** PR #130 deployed (Deploy jobs run 57, 9:38 PM PST); `FODS_USERNAME` /
  `FODS_PASSWORD` set on Trigger.dev Production by Kyle's PC chat (names checked 10:01 PM PST). Kyle chose "Prove it
  tonight": his PC chat deletes `FODS_COOKIE`, so the `hawks-cap` read at 11:39 PM PST must sign in with the login; a
  check at midnight PT reports the result. A refused login, a CAPTCHA or a 2-step code raises `fods-login-required`
  and one push.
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
- **Delete `FODS_COOKIE` on Trigger.dev (Production)** with the prompt for his PC chat, before 11:39 PM PST.
- **Topic and Essengue's team options** by Nov 30. **Ask the commissioner:** Dec 31 or Jan 15 trade deadline.
- Close PRs #72 and #85 with "Delete branch" on GitHub.

## Next
1. The first real pushes on the app (a worker push, not only the test); his next notes on the site from his phone.
2. Sunday: the 8:30 AM PT HypeSeason plan runs (Approve), and the `stale-data` closes.
3. **Later:** the FODS login's first sign-in (tonight's read, checked at midnight PT); the yahoo-cloud probe; Phase 6 offseason planners; D2 in late January; the
   holdout checks after Apr 20, 2027.
