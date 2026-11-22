# Handoff — Sun Nov 22, 2026, 1:05 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4j). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `5e8d594`**: PR #135 (merged 12:09 PM PST, CI green; Deploy jobs run 59 green 12:10 PM):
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
- **The cap-table reader and the going rate: PR open** (branch `claude/practical-goodall-d1b6r3`, merge when CI passes,
  Kyle's OK): `parseCapTablePage` reads FODS's real cap tables (checked on Nov 21's 30 pages; agrees with My Team on
  every contract, cells cut down to the $0.1M); the contracts board fits the league's going rate on their standard
  contracts. Needs Deploy jobs after the merge; the board shows the rate at the next salary read (10:40 PM PT).
- **Salary in trade ideas** (Kyle: "Weigh cost in trade ideas", "Every season, by weight", "The league's going rate"):
  not built. The plan: each season's salary change at the going rate off that season's points, our side only; run
  beside today's ranking (shadow) until Kyle switches it on.
- **Rookie-scale team options due Mon Nov 30:** Topic and Essengue undecided (auto-accepted); push Fri Nov 27.
- Two old handoff PRs, #72 and #85; the Oct 23 Hawks `set_lineup` waits to be cancelled on the to-do; veterans' later
  seasons run 8-11% high; audit BUG-110 / 119 / 120 / 122 open, 105 / 118 / 131 partial.

## Waiting on Kyle
- **Topic and Essengue's team options** by Nov 30. **Ask the commissioner:** Dec 31 or Jan 15 trade deadline.
- Close PRs #72 and #85 with "Delete branch" on GitHub.

## Next
1. Merge the cap-table PR, Deploy jobs; show Kyle Golden State's deals when the talk rebuilds.
2. Salary in trade ideas, in shadow beside today's ranking; Kyle switches it on.
3. The cloud backup's first real save; later: East-race ties by head-to-head, Phase 6 offseason planners.
