# Handoff — Sun Nov 22, 2026, 6:45 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4l). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `8a25430`** (Deploy jobs run 62 green 6:34 PM PST, worker version `20261123.1`; Kyle: "Deploy after #141"): PRs #140 and #141.
  Before: #137 (run 61, salary weighed in the ideas, in **shadow**), #136 (FODS cap tables, the going rate), #135.
  - **#140:** the real NBA drafts (`fixtures/ingest/nba/drafts-wikipedia.csv`, Wikipedia, 1,430 picks 2003-2026; the
    worker's `realDrafts`) and dynasty **`nba-dynasty-v1.6`** (study RD: a tie on accuracy, inside the gates; Peterson
    2027-28 1,378, Essengue 966, Ejiofor 588). The board dates each first-round option by the commissioner's ruling
    (`cap.rookieOptionsDue`: Nov 30 2026, then Oct 25); Nov 30 is a reminder deadline (to-do rows and pushes for Topic
    and Essengue from the next Hawks plan run, Mon 9 AM PT; a second push Fri Nov 27).
  - **#141:** real-NBA contract news on each card: Fantrax's news lines (`contractNewsFromReads`) and ESPN's headline
    news read nightly in one Browserless connection (`readEspnPlayerNews`, ≈45 units a month; first read tonight's
    sweep); one push per declined option, waiver or move overseas (Kyle: "Bad news only"), news over 3 days old marked
    without a push.
- **HypeSeason (Yahoo):** every lineup waits for Kyle's Approve; the cloud backup is on (`YAHOO_CLOUD=run`).
- **FODS:** the stored login signs in by itself. **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip;
  NBA projection v1.4. **Slack:** read hourly 6 AM-11 PM PT (read-only token); posting only when Kyle says so.

## Broken or waiting
- **The rookie options are decided, not yet made** (Kyle, Nov 22: decline Topic, accept Essengue; DECISIONS Nov 22).
  A chat on his computer makes them on FODS (My Team → bottom right) and re-reads My Team before calling them done.
  Due Mon Nov 30; undecided = accepted. `leagues/hawks/calendar.json` `rookie-team-options` still says "undecided".
- **Not yet seen live:** v1.6 in a plan's values, the Nov 30 rows on the to-do, ESPN's first nightly news read
  (Topic's Nov 1 decline is over 3 days old, so it shows on his card without a push).
- **The talk has not rebuilt since the #135 deploy**: the first Slack read Monday (about 6:42 AM PT) does. **Salary in
  the ideas** waits for tonight's going rate. Three G-Leaguers (Ishchenko, Lewis, Ngoy) have no ESPN id, so no value.
- Two old handoff PRs, #72 and #85; the Oct 23 Hawks `set_lineup` waits to be cancelled on the to-do; veterans' later
  seasons run 8-11% high; audit BUG-110 / 119 / 120 / 122 open, 105 / 118 / 131 partial.

## Waiting on Kyle
- **Start a chat on his computer** named "decline Topic's option and accept Essengue's on FODS", or press Decline on
  Topic himself, by Nov 30. **Ask the commissioner:** Dec 31 or Jan 15 trade deadline. Close PRs #72 and #85.
- Builds next: the offseason planners. ESPN's two API hosts on the cloud environment can go (the nightly read doesn't
  need them) if he says so.

## Next
1. Monday: check the 9 AM PT plan (`nba-dynasty-v1.6` values, the Nov 30 rows and push for Topic and Essengue) and the
   night's `espn-athlete-news` save (Topic's decline on his card).
2. The two option choices on FODS (a PC chat), confirmed by re-reading My Team; then the calendar entry and the board.
3. Mon 7:35 AM PT check-in (Session 4j's chat): Golden State's deals and the salary comparisons; Kyle's salary call.
- This repo's cloud sessions run on the **`fantasy-autopilot` environment** (package registries, MCP servers,
  en.wikipedia.org for `pnpm nba:drafts`, ESPN's two API hosts from the check; Node's fetch needs `NODE_USE_ENV_PROXY=1`).
