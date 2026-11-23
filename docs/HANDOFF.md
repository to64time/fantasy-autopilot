# Handoff — Sun Nov 22, 2026, 8:30 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4l). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `8a25430`** (Deploy jobs run 62 green 6:34 PM PST, worker version `20261123.1`): PRs #140
  and #141. Before: #137 (salary weighed in the ideas, in **shadow**), #136 (FODS cap tables, the going rate), #135.
  - **#140:** the real NBA drafts (Wikipedia, 1,430 picks) and dynasty **`nba-dynasty-v1.6`**; the board dates each
    first-round option (`cap.rookieOptionsDue`: Nov 30 2026, then Oct 25); Nov 30 is a reminder deadline (to-do rows
    and pushes for Topic and Essengue from the next Hawks plan run, Mon 9 AM PT; a second push Fri Nov 27).
  - **#141:** real-NBA contract news on each card (Fantrax's lines; ESPN's headlines read nightly, ≈45 Browserless
    units a month); one push per declined option, waiver or move overseas, news over 3 days old marked without one.
- **HypeSeason (Yahoo):** every lineup waits for Kyle's Approve; the cloud backup is on (`YAHOO_CLOUD=run`).
- **FODS:** the stored login signs in by itself. **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip;
  NBA projection v1.4. **Slack:** read hourly 6 AM-11 PM PT (read-only token); posting only when Kyle says so.

## Broken or waiting
- **GitHub Actions minutes are used up until Dec 1** (November's 2,000, all on CI; the 7:08 PM PST CI run failed in
  3 s). Expect every workflow to fail at its start until then, **Deploy jobs included**: a change that must go live
  before Dec 1 needs `pnpm run deploy` in `apps/worker` on Kyle's PC (SETUP §2).
- **The CI-minutes PR** (branch `claude/amazing-mayer-vrhkqw`; Kyle: "open the PR when it's done"): CI on code PRs
  only, a new push cancels the PR's run, no second run on main, one typecheck pass, tests on two workers, test
  databases from a migrated copy. Verified locally (actionlint; the full suite, 1,574 passing); its own CI cannot run.
  Projected: a run 16 → about 7-8 min; November's ~1,959 minutes would have been about 400.
- **The rookie options are decided, not yet made** (Kyle: decline Topic, accept Essengue). A chat on his computer
  makes them on FODS (My Team → bottom right) and re-reads My Team. Due Mon Nov 30; undecided = accepted.
- **Not yet seen live:** v1.6 in a plan's values, the Nov 30 rows on the to-do, ESPN's first nightly news read.
- The talk rebuilds at Monday's first Slack read (about 6:42 AM PT); three G-Leaguers have no ESPN id; PRs #72 and #85
  to close; the Oct 23 Hawks `set_lineup` to cancel; audit BUG-110 / 119 / 120 / 122 open, 105 / 118 / 131 partial.

## Waiting on Kyle
- **Merge the CI-minutes PR** (or say which parts to drop). **Decline Topic on FODS by Nov 30** (a chat on his
  computer, or his own click). **Ask the commissioner:** Dec 31 or Jan 15 trade deadline. Close PRs #72 and #85.

## Next
1. Monday: the 9 AM PT plan (`nba-dynasty-v1.6`, the Nov 30 rows and push) and the night's `espn-athlete-news` save.
2. The two option choices on FODS (a PC chat), confirmed by re-reading My Team; then the calendar entry and the board.
3. Dec 1: the first CI run on a code PR shows the new workflow's time (expected about 7-8 min) and a push mid-run
   cancelling the older one; docs-only PRs show no check and merge without one (CLAUDE.md → Commands → CI).
- This repo's cloud sessions run on the **`fantasy-autopilot` environment** (package registries, MCP servers,
  en.wikipedia.org for `pnpm nba:drafts`, ESPN's two API hosts; Node's fetch needs `NODE_USE_ENV_PROXY=1`).
