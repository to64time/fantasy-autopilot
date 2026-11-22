# Handoff — Sat Nov 21, 2026, 6:40 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4h). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `3fb74a1`**: the redesign, all four steps (PRs #120-#122) and its handoff (#123), on top of
  PR #118 (the team pages, the Nov 30 calendar date). The site deploys from main through Vercel (production is not
  loaded from a cloud chat, whose network does not allow the site). The worker: **Deploy jobs** run 55 (12:52 PM PST).
- **Waiting to merge, branch `claude/exciting-hawking-boadf9`** (no PR yet; Kyle's "PR and merge" puts it live):
  `2f70ea4` the site fits any phone or tablet (Kyle's screenshot: the Hawks page cut off on the left;
  `docs/REDESIGN.md` step 5) and `17cdfb6` Next.js 16.4.6 + zod 4.6.7 (the security advisories). Site-only: no worker
  deploy.
- **The redesign** (`docs/REDESIGN.md`): dark, the team band, ticker, scorebug and tiles on every page; the team pages
  `/app/<league>` as the mockups. The app is not on Kyle's Home Screen yet.
- **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip; Sat's 9:00 save read back `confirmed`, the
  3:00 PM and 4:30 PM pre-tip runs needed no change (checked 5:50 PM PST). NBA projection v1.4; dynasty
  `nba-dynasty-v1.5`. The nightly map, brainstorm, free agents, the hourly Slack read and the Monday digest run.
- **The 4 AM planner** ran Fri and Sat at 4:13 AM PST with its heartbeat.
- **HypeSeason (Yahoo):** every lineup waits for Kyle's Approve. **Blocked since Sat 11:38 AM PST:** Yahoo showed the PC
  a sign-in page (`login-challenge` open again since 1:21 PM); the loop polls but runs nothing until `login` on the PC.
- **Pushes:** the Slack DM only (ntfy off; the app built, dormant).

## Broken or waiting
- **Sunday's lineup is at risk:** the open sign-in prompt holds the Sun Nov 22 8:30 AM PT HypeSeason plan (a "plan held"
  push instead of a lineup). Signing in lets the loop re-read the rosters and closes the Nov 2 `stale-data` too.
- **Rookie-scale team options are due Mon Nov 30** (the only Hawks deadline within 14 days): Nikola Topic and Noa
  Essengue undecided; undecided means auto-accepted. The reminder push goes Fri Nov 27.
- **Safari not reproduced:** Chromium fit the page at every width; the fix clips sideways overflow and scales the type
  so it holds under Safari's aA zoom too, but only Kyle's phone can confirm it.
- **Fantrax's playoff %** does not fit the records (the 32-3 leader at 54%): left off the pages; `@fa/connector-fantrax`
  `periods.ts` reads the column by its key, so the field may mean something else.
- **Two advisories left** under the worker's `@trigger.dev/sdk` 4.7.3 (`ws`, a DoS from a malicious websocket server;
  `systeminformation`, Windows-only): fixing them means upgrading the SDK and CLI together (4.8.8 is out).
- **A false `job-missed`** closes by itself Sun afternoon. **FODS signed out since Oct 31.** A stale Hawks `set_lineup`
  from Oct 23 waits to be cancelled on the to-do. **Veterans' later seasons run 8-11% high** in trade grades.
- **Open from the audit:** BUG-110; BUG-119 / 120 / 122 (each needs a pre-registered study); partial: BUG-105, 118, 131.

## Waiting on Kyle
- **"PR and merge"** for the fit-any-screen fix and the Next.js bump; then a look on his iPhone (and Safari's aA zoom
  back at 100% if it shows more).
- **On his PC, before Sun 8:30 AM PT:** `login`; while there `export-session`, a fresh `FODS_COOKIE`, `pnpm vapid:keys`.
- **Topic and Essengue's team options** by Nov 30. **Ask the commissioner:** Dec 31 or Jan 15 trade deadline.
- **Add the app to his iPhone's Home Screen.**

## Next
1. **Kyle's look at the merged fix on his phone and tablet:** fix what he finds.
2. Fantrax's playoff % column.
3. **Later:** the Trigger.dev SDK upgrade (the last two advisories); Phase 6 offseason planners; D2 in late January;
   the holdout checks after Apr 20, 2027 (`docs/NBA-MODEL.md`, `docs/NBA-DYNASTY.md`).
