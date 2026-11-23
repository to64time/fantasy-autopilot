# Handoff — Mon Nov 23, 2026, 9:40 AM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4m). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `8a25430`** (Deploy jobs run 62 green Sun 6:34 PM PST, worker version `20261123.1`): PRs
  #140 (real NBA drafts, dynasty **`nba-dynasty-v1.6`**, the Nov 30 option deadline on the board) and #141 (contract
  news on each card; ESPN's headlines read nightly). Seen live Monday: the 9 AM PT plan on v1.6 (lineup saved +31.7,
  confirmed on a re-read; the Monday trade digest sent); the first `espn-athlete-news` (12 players, 171 items; Cole
  Anthony, Cameron Thomas and the three G-Leaguers have no ESPN id); the 6:42 AM Slack read rebuilt the talk.
- **HypeSeason (Yahoo):** every lineup waits for Kyle's Approve; the cloud backup is on (`YAHOO_CLOUD=run`).
- **FODS:** the stored login signs in by itself. **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip;
  NBA projection v1.4. **Slack:** read hourly 6 AM-11 PM PT (read-only token); posting only when Kyle says so.

## Broken or waiting
- **The contracts board shows 1 card, and the Nov 30 reminders never went out.** Sunday's 11:39 PM PST FODS My Team
  read came back partial (1 contract row of 13, no G-League unit, no picks; same payroll total; the Rosters page a
  second later was whole). The parser accepted it, so the board lost the Nov 30 rookie-option and Jan 1 extension
  deadlines and Monday 9 AM made no rows or push. A whole read fixes the board: Kyle's **"Read from FODS now"** on
  `/l/hawks/cap` (then the 3 PM PT run adds the Nov 30 rows and push), or tonight's 10:40 PM read. Proposed fix, not
  built: refuse a My Team page that does not add up, reload once, keep its HTML (Session 4m).
- **GitHub Actions minutes are used up until Dec 1.** Every workflow fails at its start, **Deploy jobs included**: a
  change that must go live before Dec 1 needs `pnpm run deploy` in `apps/worker` on Kyle's PC (SETUP §2). CI's new
  workflow (PR #143) is unseen on GitHub until then; #144 (docs only) started no run, as designed.
- **The rookie options are decided, not yet made** (Kyle: decline Topic, accept Essengue). A chat on his computer
  makes them on FODS (My Team → bottom right) and re-reads My Team. Due Mon Nov 30; undecided = accepted.
- The Oct 23 Hawks `set_lineup` to cancel; audit BUG-110 / 119 / 120 / 122 open,
  105 / 118 / 131 partial.

## Waiting on Kyle
- **Tap "Read from FODS now"** on the Cap page (or say to wait for tonight's read), and whether to build the My Team
  check. **Decline Topic on FODS by Nov 30.** **Ask the commissioner:** Dec 31 or Jan 15 trade deadline.

## Next
1. A whole FODS read: the board back to 17 cards, then the Nov 30 rows and push at the next Hawks run.
2. The My Team check (if Kyle says so), deployed from his PC before Nov 30 or with the Dec 1 minutes; then the two
   option choices on FODS (a PC chat), confirmed by re-reading My Team.
3. Dec 1: the first CI run on a code PR (expected about 7-8 min) and a push mid-run cancelling the older one.
- This repo's cloud sessions run on the **`fantasy-autopilot` environment** (package registries, MCP servers,
  en.wikipedia.org for `pnpm nba:drafts`, ESPN's two API hosts; Node's fetch needs `NODE_USE_ENV_PROXY=1`).
