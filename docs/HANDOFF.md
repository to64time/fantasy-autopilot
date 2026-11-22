# Handoff — Sun Nov 22, 2026, 11:55 AM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4j). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **Production = `main` at `a8476fa`** (PR #134, docs). The worker: **Deploy jobs** run 58 (11:09 AM PST, PR #133: the
  PC-loop warnings at T-30, a final check 10 minutes before each lock, a warning in every Approve answer). The site:
  the East race (#127), phone and tablet fit (#124), Fantrax's division odds read as such (#125).
- **HypeSeason (Yahoo):** every lineup waits for Kyle's Approve. **The cloud backup is on** (Kyle: "Yes, switch it
  on"): `YAHOO_SESSION_KEY` and `YAHOO_CLOUD` on Trigger.dev Production, the probe at 11:21 AM PST read the team page
  (`signed-in`), `YAHOO_CLOUD=run`. Approved moves save within about 10 minutes with the PC off; the PC loop stays as
  the backup (one lease).
- **FODS:** the stored login signs in by itself (Sat 11:39 PM PST read: $199.447M, 17 contracts, all 30 franchises).
- **Hawks (Fantrax):** lineups on `auto` at 9 AM / 3 PM PT and pre-tip, saves confirmed. NBA projection v1.4; dynasty
  `nba-dynasty-v1.5`. **Pushes:** the Slack DM and the iPhone app; ntfy off.
- **Slack (league talk):** read hourly 6 AM-11 PM PT with Kyle's read-only token: 77 reads since Oct 30, the last
  10:42 AM PST today, no sign-in exception open; 210 posts in 30 days from 12 channels, every poster matched or a
  known league account. This chat also reads the workspace through Kyle's claude.ai Slack connector.

## Broken or waiting
- **League talk's deals: the fix is in PR #135** (Kyle: "Fix the deals"). Until it ships, a signing tagged `@owner`
  and every line of the site's feed (#woj-bombs, #rostertransactions) count for no team: Golden State shows no deals
  after the Ja Morant trade and three signings. #135 reads the feed's lines (`feedDeals`), the agents' owner tags, and
  counts a signing once. It waits for CI, the merge and **Deploy jobs** (the parser runs in the worker); the talk
  rebuilds at the next read with a new message, or the first read of the day. Then check the new `hawks-league-talk`
  snapshot: Golden State's deals should list the Morant trade and the Watford, McLaughlin and Wiseman signings.
- **Sun Nov 22's HypeSeason lineup was not saved** (approved 9:30 AM PST, the PC loop off since Sat evening; its
  10:11 AM pass found the slot locked and left Kyle's own lineup). Covered now by the warnings and the cloud backup;
  not yet seen: a real move saved by the cloud.
- **Rookie-scale team options due Mon Nov 30:** Topic and Essengue undecided (auto-accepted); push Fri Nov 27.
- **Two old handoff PRs**, #72 and #85, are the last of the 12 branches (the cloud proxy refuses branch deletes). The
  Oct 23 Hawks `set_lineup` waits to be cancelled on the to-do; veterans' later seasons run 8-11% high; audit
  BUG-110 / 119 / 120 / 122 open, 105 / 118 / 131 partial.

## Waiting on Kyle
- **Topic and Essengue's team options** by Nov 30. **Ask the commissioner:** Dec 31 or Jan 15 trade deadline.
- Close PRs #72 and #85 with "Delete branch" on GitHub.

## Next
1. Merge #135, run Deploy jobs, confirm Golden State's deals on the next talk snapshot.
2. The cloud backup's first real save, on the next approved Yahoo move.
3. **Later:** East-race ties by head-to-head; Phase 6 offseason planners; D2 in late January; the holdout checks after
   Apr 20, 2027.
