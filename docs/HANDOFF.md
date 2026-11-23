# Handoff — Sun Nov 22, 2026, 6:00 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4k). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `c6b162e`** (docs since): PR #137 (Deploy jobs run 61): salary weighed in the League tab's
  ideas and the Brainstorm's versions, in **shadow** (front-office.json `trades.salaryCost`). PR #136 (run 60): FODS's
  cap tables read for their real layout, the league's going rate from them (on the Cap tab after the 10:40 PM PT salary
  read). PR #135 (run 59): league talk reads every team's deals. Before: #133, #127, #124.
- **PR #140, open, merges when CI passes (Kyle: "Open and merge")**: the real NBA drafts and dynasty **v1.6**:
  - ESPN's `espn_nba_draft` files were its pre-draft order, not the picks (6.6 slots off on average). The real picks:
    `pnpm nba:drafts` → `fixtures/ingest/nba/drafts-wikipedia.csv` (Wikipedia, 1,430 picks 2003-2026, checked; 12
    ESPN spellings in `drafts-espn-names.csv`); the worker's `realDrafts` reads it (Kyle: "Real picks now").
  - **Study RD** (docs/NBA-DYNASTY.md → RD, rules pushed before the run): the draft values rebuilt on the real picks tie
    today's on accuracy (S1 1,818 → 1,822, ± 6.8), levels inside the gates; **`nba-dynasty-v1.6`** ships them (Kyle:
    "Ship v1.6"): `draft.years`, `draft.round`, `draft.byRank` (re-derived, same horizons, flatter). An unranked 2027
    first +1.4%, second +4.5%; Peterson 2027-28 1,378 (v1.5 at his real slot 1,343), Essengue 966 (920), Ejiofor 588 (563).
- **HypeSeason (Yahoo):** every lineup waits for Kyle's Approve; the cloud backup is on (`YAHOO_CLOUD=run`).
- **FODS:** the stored login signs in by itself. **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip;
  NBA projection v1.4; dynasty `nba-dynasty-v1.5` until #140 deploys, then v1.6.
- **Slack:** read hourly 6 AM-11 PM PT with Kyle's read-only token. **Posting** (Kyle: "Post when I say so").

## Broken or waiting
- **The rookie options are decided, not yet made** (Kyle, 4:25 PM PST: decline Topic, accept Essengue; DECISIONS Nov
  22). This chat has no browser; a chat on his computer makes the two choices on FODS (My Team → bottom right →
  exercise or decline) and re-reads My Team before calling them done. Due Mon Nov 30; undecided = accepted.
  `leagues/hawks/calendar.json` `rookie-team-options` still says "undecided".
- **The board's option dates are built, not merged** (Kyle: "start on the contracts board's option dates"): the
  commissioner's Nov 16 ruling in the ruleset (`cap.rookieOptionsDue`, provision `rookie-option-deadline`, source
  `slack-league-announcements`); each first-round option dated (`rookieOptionDue`: Nov 30 2026, then Oct 25); Nov 30 a
  reminder deadline (rows and pushes for Topic and Essengue). In PR #140 (commit 8c30df7). The board still cannot see
  real-NBA option news (OKC declined Topic's real 2027-28 option on Nov 1).
- **The talk has not rebuilt since the #135 deploy**: the first read Monday (about 6:42 AM PT) does. **Salary in the
  ideas** waits for tonight's going rate. Three G-Leaguers (Ishchenko, Lewis, Ngoy) have no ESPN id, so no value even
  with their real picks (56, 60, 57 in 2026).
- Two old handoff PRs, #72 and #85; the Oct 23 Hawks `set_lineup` waits to be cancelled on the to-do; veterans' later
  seasons run 8-11% high; audit BUG-110 / 119 / 120 / 122 open, 105 / 118 / 131 partial.

## Waiting on Kyle
- **Start a chat on his computer** named "decline Topic's option and accept Essengue's on FODS", or press the two
  buttons himself, by Nov 30. **Ask the commissioner:** Dec 31 or Jan 15 trade deadline. Close PRs #72 and #85.
- Builds next (his pick): real-NBA contract news on the board; the offseason planners.

## Next
1. Merge #140 when CI passes; check the deploy, the next plan's dynasty values (`nba-dynasty-v1.6`) and the board's
   Nov 30 rows for Topic and Essengue on the to-do.
2. The two option choices on FODS (a PC chat), confirmed by re-reading My Team; then the calendar entry and the board.
3. Mon 7:35 AM PT check-in (Session 4j's chat): Golden State's deals and the salary comparisons; Kyle's salary call.
- This repo's cloud sessions run on the **`fantasy-autopilot` environment** (Nov 22, Kyle's approval: package
  registries, MCP servers and en.wikipedia.org for `pnpm nba:drafts`; Node's fetch needs `NODE_USE_ENV_PROXY=1`).
