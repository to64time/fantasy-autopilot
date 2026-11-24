# Handoff — Mon Nov 23, 2026, 5:20 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4n). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `8a25430`** (Deploy jobs run 62 green Sun 6:34 PM PST, worker version `20261123.1`): PRs
  #140 (real NBA drafts, dynasty **`nba-dynasty-v1.6`**, the Nov 30 option deadline on the board) and #141 (contract
  news on each card; ESPN's headlines read nightly). Seen live Monday: the 9 AM PT plan on v1.6 (lineup saved +31.7,
  confirmed on a re-read; the Monday trade digest sent); the first `espn-athlete-news` (12 players, 171 items); the
  6:42 AM Slack read rebuilt the talk.
- **HypeSeason (Yahoo):** every lineup waits for Kyle's Approve; the cloud backup is on (`YAHOO_CLOUD=run`).
- **FODS:** the stored login signs in by itself. **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip;
  NBA projection v1.4. **Slack:** read hourly 6 AM-11 PM PT (read-only token); posting only when Kyle says so.

## Broken or waiting
- **FODS itself serves My Team with 1 row of 13** (Kyle's Chrome, Mon 11:45 AM PST: meters 13/15 and 4/10, only Isaiah
  Jackson listed, no G-League unit, no picks, **no rookie-option controls**). Production rebuilt the contracts board
  from it Sunday night: 1 card, no Nov 30 deadline, no reminders. Still so at 5:17 PM PST: no read requested from the
  site all day (Kyle's tap never arrived), the 3:00 / 3:30 PM plans changed nothing (lineup already best), no contract
  rows or pushes. Tonight's 10:40 PM read runs the old code and takes the 1-row page again.
- **Merged, not deployed** (PR #146; Kyle: "merge it when tests pass": 1,604 passing here): **the Hawks cap table stands in**
  when My Team does not check out (its 17 contracts under My Team's summary; picks carried from the last read that had
  them; the Cap tab says so), and **the 2027 offseason planner** (`docs/OFFSEASON-PLANNER.md`; Kyle: all four parts,
  flat and +7% lines, a Cap tab section). On Saturday's real board: the plan leaves $97.3M on 2027-28's books, **$67.6M
  of cap room before the picks** ($79.2M at +7%); 4 firsts in 2027 (slots 2, 3, 9, 28 by today's standings) and 5
  seconds. Production stays `8a25430` until the deploy.
- **The rookie options are decided, not made** (Kyle: decline Topic $7,370,897, accept Essengue $6,286,920). My Team
  has no controls to make them with. Due Mon Nov 30; undecided = accepted, which is wrong for Topic.
- **Nothing reaches production before Dec 1 without Kyle's PC** (no Actions minutes: Deploy jobs fail at start), and
  the PC chat cannot type in a terminal: Kyle types the deploy himself.
- The Oct 23 Hawks `set_lineup` to cancel; audit BUG-110 / 119 / 120 / 122 open, 105 / 118 / 131 partial.

## Waiting on Kyle
- **Ask the commissioner how to decline Topic before Nov 30** (FODS's My Team shows no option controls), and Dec 31
  or Jan 15 for the trade deadline.
- **Deploy `main` from his PC, typed by him** (PowerShell; #145 and #146, no migration): `cd $HOME\fantasy-autopilot;
  git pull; pnpm install; cd apps\worker; pnpm run deploy` (with `TRIGGER_PROJECT_REF` set, SETUP §2).

## Next
1. After the deploy: "Read from FODS now" (or the 10:40 PM read) rebuilds the board from the cap table (17 cards, the
   Nov 30 rows and push at the next Hawks run) and the first `hawks-offseason` with the going rate and the league's
   rookie scale and free agents; check both on the Cap tab.
2. When FODS's My Team is whole again: the two option choices in Kyle's Chrome, confirmed by re-reading My Team.
3. Dec 1: the first CI run on a code PR (expected about 7-8 min) and a push mid-run cancelling the older one.
- This repo's cloud sessions run on the **`fantasy-autopilot` environment** (package registries, MCP servers,
  en.wikipedia.org for `pnpm nba:drafts`, ESPN's two API hosts; Node's fetch needs `NODE_USE_ENV_PROXY=1`).
