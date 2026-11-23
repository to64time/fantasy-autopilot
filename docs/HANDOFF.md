# Handoff — Mon Nov 23, 2026, 10:45 AM PST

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
  `/l/hawks/cap` (he chose to tap it; not run by 10:30 AM PST), then the 3 PM PT run adds the Nov 30 rows and push.
- **The My Team check (PR #145) is merged, not deployed** (Kyle: "Merge now, deploy from PC"; Session 4m): each
  roster meter against the rows read, one reload, then the read is refused and the page kept
  (`fods-my-team-refused`), the last good board standing. Typecheck and the full suite passed here (1,581); its CI
  could not start (no minutes). Production stays `8a25430` until a PC chat deploys `main`.
- **GitHub Actions minutes are used up until Dec 1.** Every workflow fails at its start, **Deploy jobs included**: a
  change that must go live before Dec 1 needs `pnpm run deploy` in `apps/worker` on Kyle's PC (SETUP §2). CI's new
  workflow (PR #143) is unseen on GitHub until then; #144 (docs only) started no run, as designed.
- **The rookie options are decided, not yet made** (Kyle: decline Topic, accept Essengue). A chat on his computer
  makes them on FODS (My Team → bottom right) and re-reads My Team. Due Mon Nov 30; undecided = accepted.
- The Oct 23 Hawks `set_lineup` to cancel; audit BUG-110 / 119 / 120 / 122 open,
  105 / 118 / 131 partial.

## Waiting on Kyle
- **Tap "Read from FODS now"** on the Cap page. **Deploy `main` from his PC** (a chat there runs `pnpm run deploy`
  in `apps/worker`; no migration). **Decline Topic on FODS by Nov 30.** **Ask the commissioner:** Dec 31 or
  Jan 15 trade deadline.

## Next
1. A whole FODS read: the board back to 17 cards, then the Nov 30 rows and push at the next Hawks run.
2. A PC chat: deploy `main` (#145), make the two option choices on FODS and confirm them by re-reading My Team
   (which the new check reads), before Mon Nov 30.
3. Dec 1: the first CI run on a code PR (expected about 7-8 min) and a push mid-run cancelling the older one.
- This repo's cloud sessions run on the **`fantasy-autopilot` environment** (package registries, MCP servers,
  en.wikipedia.org for `pnpm nba:drafts`, ESPN's two API hosts; Node's fetch needs `NODE_USE_ENV_PROXY=1`).
