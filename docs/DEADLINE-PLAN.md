# The Jan 15 deadline plan

Kyle, Dec 6 2026: build "a week-by-week sell plan for Kuzma, Achiuwa, Grant Williams and the rest, with targets for
each". The Hawks are tanking 2026-27 for a bottom-three finish (Kyle, Dec 6: "being bottom 3 is good"); the sales bring
back picks, young players and salary that ends this season, keeping summer 2027's room. Peterson is untouchable and
stays in the G League; G-League cash is never an asset.

## Where it lives
- **The plan:** `leagues/hawks/deadline-plan.json`: the price phases (ask from Dec 7, floor from Dec 21, last call from
  Jan 4), the six weeks with their focus, the sell list in priority order (each player's goal and targets: team, the
  day it opens, the ask, the floor, why), and the holds. The targets are the system's picks from the Dec 5-6 reads
  (FODS payrolls, the buyer screen, the Slack talk), each checked legal by the CBA validators then; Kyle changes them by
  telling a chat.
- **The board:** `@fa/planner` `deadline.ts` (`deadlineBoard`): per player, sold (not on FODS's My Team), in talks (an
  open conversation), or his next target; per target, due tonight, later (its day, the player's 3-day wait for an
  answer, the floor a week after the ask), pitched, busy (that team is in an open conversation), dead, blocked (the CBA
  check is not `legal`), gone (one of their pieces is no longer theirs) or queued (tonight's limit). At most one pitch
  per player and per team a night; nothing new on Jan 15 itself.
- **The worker:** `apps/worker` `lib/hawks-deadline.ts`, run in the nightly league sweep (`hawks-league.ts`) on the
  brainstorm's reads: tonight's books and picks, `brainstormSalaryCheck` on each version, the open offers list
  (`offerState`). Saved as the `hawks-deadline` snapshot. Its due targets go to the trade agent ahead of the brainstorm's
  ideas (`journalPitches(..., deadline)`), and the brainstorm no longer pitches a player the plan is selling. Each is a
  `trade_pitch` at `approve`: a one-line DM ("Would you do X for Y?") waiting for Kyle's tap, sent from his Slack only
  after it.
- **The site:** `/l/hawks/deadline` (tab "Deadline").

## Dates
- **Dec 31**: Fantrax's own trade close as read Oct 21 (8:59 PM PST; audit BUG-081): a deal agreed later may need
  Memphis to process it, so the big sales aim to be done by then. Also the last day to sign an extension (Kuzma is not
  extended) and for two-way switches.
- **Jan 15**: the trade deadline (commissioner, Dec 1; the CBA Pg. 10; Kyle, Dec 6).
