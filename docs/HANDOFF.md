# Handoff — Sun Nov 22, 2026, 2:35 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4j). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `c6b162e`**: PR #137 (merged 2:32 PM PST; Deploy jobs run 61 green 2:34 PM): salary weighed in
  the League tab's ideas and the Brainstorm's versions, in **shadow** (front-office.json `trades.salaryCost`): each
  season's salary change at the going rate off that season's points, our side only; tonight's rankings stay, "after
  salary" shown, the net-ranked ideas saved beside (`hawks-league` / `hawks-brainstorm` `salaryIdeas`, `salaryNote`).
  PR #136 (merged 1:17 PM PST; Deploy jobs run 60 green 1:18 PM): FODS's cap
  tables read for their real layout (checked on Nov 21's 30 pages, agreeing with My Team on every contract) and the
  league's going rate fit from their standard contracts (on the Cap tab after the 10:40 PM PT salary read). PR #135
  (merged 12:09 PM PST, Deploy jobs run 59):
  league talk reads every team's deals from the site's feed (#woj-bombs, #rostertransactions: `feedDeals`) and the
  agents' owner tags, once each (Kyle: "Fix the deals"). Before it: the PC-loop warnings (#133, Deploy jobs run 58),
  the East race (#127), phone and tablet fit (#124).
- **HypeSeason (Yahoo):** every lineup waits for Kyle's Approve. **The cloud backup is on** (`YAHOO_CLOUD=run`, the
  probe `signed-in` at 11:21 AM PST): approved moves save within about 10 minutes with the PC off; the PC loop is the
  backup.
- **FODS:** the stored login signs in by itself (Sat 11:39 PM PST read: $199.447M, 17 contracts, all 30 franchises).
- **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip. NBA projection v1.4; dynasty `nba-dynasty-v1.5`.
- **Slack:** read hourly 6 AM-11 PM PT with Kyle's read-only token (77 reads since Oct 30). **Posting** (Kyle: "Post
  when I say so"): a chat posts a specific message as him through his claude.ai connector when he tells it to.

## Broken or waiting
- **The talk has not rebuilt since the deploy**: it rebuilds at a read with a new Slack message (none at 11:42 or 12:42
  PM PST) or the first read of the day. Kyle asked to see Golden State's deals once it does (the Morant trade, the
  Watford, McLaughlin and Wiseman signings); a check-in is booked for 1:51 PM PST.
- **Salary in the ideas waits for its first night**: the going rate comes from the contracts board, rebuilt at the
  10:40 PM PT salary read; the league sweep after it saves both comparisons. Kyle switches it "on" (front-office.json
  `trades.salaryCost`) after seeing them; at the full rate the cost is large (taking on $20M a season costs about a
  starter's points), so a weaker setting may be his call.
- **Rookie-scale team options due Mon Nov 30:** Topic and Essengue undecided (auto-accepted); push Fri Nov 27.
- Two old handoff PRs, #72 and #85; the Oct 23 Hawks `set_lineup` waits to be cancelled on the to-do; veterans' later
  seasons run 8-11% high; audit BUG-110 / 119 / 120 / 122 open, 105 / 118 / 131 partial.

## Waiting on Kyle
- **Topic and Essengue's team options** by Nov 30. **Ask the commissioner:** Dec 31 or Jan 15 trade deadline.
- Close PRs #72 and #85 with "Delete branch" on GitHub.

## Next
1. Mon 7:35 AM PT check-in: show Kyle Golden State's deals from the rebuilt talk (expected: the Morant trade, the
   Watford, McLaughlin and Wiseman signings) and the shadow comparisons (`salaryIdeas` against `ideas`).
2. Kyle's call on salary: "on", a weaker rate, or leave it in shadow.
3. The cloud backup's first real save; later: East-race ties by head-to-head, Phase 6 offseason planners.
