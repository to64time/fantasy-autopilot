# Handoff — Mon Nov 23, 2026, 11:50 AM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4n). Kyle's decisions: `docs/DECISIONS.md`.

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
- **FODS itself serves My Team with 1 row of 13** (seen in Kyle's own Chrome, Mon 11:45 AM PST, three loads: the
  meters say 13/15 and 4/10, the active unit lists only Isaiah Jackson, then the page ends: no G-League unit, no
  picks, **no rookie-option controls**). So Sunday night's "partial read" was the page, not the reader. Until FODS
  serves it whole: the contracts board stays at 1 card, the Nov 30 reminders cannot be made, and **"Read from FODS
  now" was not tapped** (the deployed worker would accept the 1-row page again; no `kyle:site` request exists).
- **The rookie options are decided, not made** (Kyle: decline Topic $7,370,897, accept Essengue $6,286,920; his
  Nov 22 say-so stands for a PC chat). My Team has no controls to make them with. Due Mon Nov 30; undecided =
  accepted, which is wrong for Topic: **Kyle should ask the commissioner / FODS about the page, or how to decline.**
- **The My Team check (PR #145) is merged, not deployed.** The PC's checkout is on `784bca3` (pulled 11:43 AM PST
  through GitHub Desktop), but Session 4n could not run `pnpm install` / `pnpm run deploy`: computer use may only
  click in a terminal or VS Code, not type; the Cowork shell on the PC is a Linux sandbox without the Trigger.dev
  login or GitHub sign-in. Production stays `8a25430` (`20261123.1`). Once deployed, a 1-row page is refused
  (`fods-my-team-refused`) instead of rebuilding the board.
- **GitHub Actions minutes are used up until Dec 1.** Every workflow fails at its start, **Deploy jobs included**: a
  change that must go live before Dec 1 needs `pnpm run deploy` in `apps/worker` on Kyle's PC (SETUP §2). CI's new
  workflow (PR #143) is unseen on GitHub until then; #144 (docs only) started no run, as designed.
- The Oct 23 Hawks `set_lineup` to cancel; audit BUG-110 / 119 / 120 / 122 open,
  105 / 118 / 131 partial.

## Waiting on Kyle
- **Deploy from his PC, typed by him** (PowerShell): `cd $HOME\fantasy-autopilot; pnpm install; cd apps\worker;
  pnpm run deploy` (with `TRIGGER_PROJECT_REF` set, SETUP §2). A chat then confirms the version on Trigger.dev.
- **Ask the commissioner about My Team** (1 row, no option controls) and how to decline Topic before Nov 30.
- **Ask the commissioner:** Dec 31 or Jan 15 trade deadline.

## Next
1. When FODS's My Team is whole again (13 + 4 rows): a PC chat makes the two option choices in Kyle's Chrome (FODS
   is signed in there; the app's built-in browser is not), re-reads My Team, then taps "Read from FODS now" and checks
   the `kyle:site` read (about 17 contracts) and a 17-card `hawks-contracts` snapshot.
2. Confirm the deploy of `main` (#145) on Trigger.dev after Kyle runs it.
3. Dec 1: the first CI run on a code PR (expected about 7-8 min) and a push mid-run cancelling the older one.
- This repo's cloud sessions run on the **`fantasy-autopilot` environment** (package registries, MCP servers,
  en.wikipedia.org for `pnpm nba:drafts`, ESPN's two API hosts; Node's fetch needs `NODE_USE_ENV_PROXY=1`).
