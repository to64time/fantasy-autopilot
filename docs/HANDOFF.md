# Handoff — Sun Nov 22, 2026, 5:15 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4k). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `c6b162e`** (docs since): PR #137 (merged 2:32 PM PST; Deploy jobs run 61 green 2:34 PM):
  salary weighed in the League tab's ideas and the Brainstorm's versions, in **shadow** (front-office.json
  `trades.salaryCost`): tonight's rankings stay, "after salary" shown, the net-ranked ideas saved beside
  (`hawks-league` / `hawks-brainstorm` `salaryIdeas`, `salaryNote`). PR #136 (Deploy jobs run 60): FODS's cap tables
  read for their real layout and the league's going rate fit from their standard contracts (on the Cap tab after the
  10:40 PM PT salary read). PR #135 (Deploy jobs run 59): league talk reads every team's deals from the site's feed
  and the agents' owner tags. Before it: the PC-loop warnings (#133), the East race (#127), phone and tablet fit (#124).
- **HypeSeason (Yahoo):** every lineup waits for Kyle's Approve. **The cloud backup is on** (`YAHOO_CLOUD=run`):
  approved moves save within about 10 minutes with the PC off; the PC loop is the backup.
- **FODS:** the stored login signs in by itself (Sat 11:39 PM PST read: $199.447M, 17 contracts, all 30 franchises).
- **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip. NBA projection v1.4; dynasty `nba-dynasty-v1.5`.
- **Slack:** read hourly 6 AM-11 PM PT with Kyle's read-only token. **Posting** (Kyle: "Post when I say so").

## Broken or waiting
- **The rookie options are decided, not yet made** (Kyle, 4:25 PM PST: decline Topic, accept Essengue; DECISIONS Nov
  22). This chat has no browser; a chat on his computer makes the two choices on FODS (My Team → bottom right →
  exercise or decline, the commissioner's Nov 16 post) and re-reads My Team before calling them done. Due Mon Nov 30;
  undecided = accepted. `leagues/hawks/calendar.json` `rookie-team-options` still says "undecided".
- **ESPN's NBA draft files are not the drafts** (found Nov 22): every `espn_nba_draft` file, 2003-2026, is ESPN's
  pre-draft prospect order (6.6 slots off on average; 182 of 1,209 players in the other round; ~220 real draftees
  missing; 2026: Peterson 1, the real 1st was Dybantsa). The live rookie values (`basis: "draft"`) and every draft-slot
  fit (S1, the round values, the pick ranks) used them. **The real drafts are built** (branch
  `claude/peaceful-hypatia-lxznnn`, not merged): `pnpm nba:drafts` → `fixtures/ingest/nba/drafts-wikipedia.csv`
  (Wikipedia, 1,430 picks, checked; docs/NBA-DATA-SOURCES.md → Drafts). At the real slots
  the current curve gives Peterson 1,572 in 2029-30 (was 1,668), Essengue 876 (1,017), Ejiofor 545 (487). Kyle:
  "Real picks now" (the worker's `realDrafts` reads the file; live after this PR's deploy) and "Re-run next".
- **The contracts board's option text is stale**: it says 2027-28 options are decided "in the 2027 offseason (the CBA
  gives no date)"; the commissioner's Nov 16 ruling: rookie-scale options by Nov 30 this season, Oct 25 after. It also
  cannot see real-NBA option news (OKC declined Topic's real 2027-28 option on Nov 1).
- **The talk has not rebuilt since the #135 deploy** (no new Slack message since 10:42 AM PST): the first read Monday
  (about 6:42 AM PT) rebuilds it. **Salary in the ideas** waits for tonight's going rate; Kyle switches it "on"
  (front-office.json `trades.salaryCost`) after the comparisons.
- Two old handoff PRs, #72 and #85; the Oct 23 Hawks `set_lineup` waits to be cancelled on the to-do; veterans' later
  seasons run 8-11% high; audit BUG-110 / 119 / 120 / 122 open, 105 / 118 / 131 partial.

## Waiting on Kyle
- **Start a chat on his computer** (desktop app with Computer use on, or + → Devices on claude.ai) named "decline
  Topic's option and accept Essengue's on FODS", or press the two buttons himself, by Nov 30.
- **Ask the commissioner:** Dec 31 or Jan 15 trade deadline. Close PRs #72 and #85.
- Builds after the draft re-run: the board's option dates and real-NBA contract news; the offseason planners.

## Next
1. The two option choices on FODS (a PC chat), confirmed by re-reading My Team; then the calendar entry and the board.
2. Mon 7:35 AM PT check-in (booked in Session 4j's chat): Golden State's deals from the rebuilt talk and the shadow
   comparisons (`salaryIdeas` against `ideas`); Kyle's call on salary: "on", a weaker rate, or shadow.
3. **RD passed** (docs/NBA-DYNASTY.md → RD: the refit on the real picks ties today's on accuracy, levels inside the
   gates; byRank re-derived, same horizons, flatter): Kyle's call on shipping it as `nba-dynasty-v1.6`
   (`pnpm backtest:nba:real-drafts --write-fit fixtures/models/nba-dynasty-v1.json --version nba-dynasty-v1.6`, then
   `pnpm backtest:nba:slots --floor nba [--round 2] --write-fit … --version nba-dynasty-v1.6` for byRank). PR #140
   carries the real drafts, the live switch, RD's rules and results; it merges when CI passes.
- This repo's cloud sessions run on the **`fantasy-autopilot` environment** (created Nov 22 with Kyle's approval:
  package registries, MCP servers and en.wikipedia.org, for `pnpm nba:drafts`; Node's fetch needs `NODE_USE_ENV_PROXY=1`).
