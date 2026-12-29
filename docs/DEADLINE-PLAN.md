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
  ideas (`journalPitches(..., deadline)`), and the brainstorm no longer pitches a player the plan is selling, even on a
  night the board fails (the sell list is read from the plan file; a plan file that cannot be read means no brainstorm
  pitch that night: the Dec 27 audit, BUG-063). After **Jan 15, 11:59 PM ET** (9 PM PT) no trade pitch or trade reply
  is sent, approved or not (`hawksTradeDeadline`, BUG-062). Each is a
  `trade_pitch` at `approve`: a one-line DM ("Would you do X for Y?") waiting for Kyle's tap, sent from his Slack only
  after it.
- **The site:** `/l/hawks/deadline` (tab "Deadline").

## Repriced Dec 8 2026 (Kyle: "the trades you keep asking for are way to much")
No target asks for a first any more: in this league firsts went with LeBron, LaVine and Morant, and the Hawks'
sellers are none of them. Dumps (Achiuwa's, Cam Thomas's and Trent's later years) bring back expiring salary alone;
the others ask for players and at most a 2nd, the floor for the players alone. A pass (the owner's "pass" in his DM, a
dead conversation, Kyle's Reject of the pitch) sends that target to its floor at once, without the week's wait; with
no floor it is dead once its current ask was heard; two passes and it is dead. A pitch's key names the version
(`deadlineKey(player, team, price, get)`), so an ask the plan changes is a new pitch, never mistaken for the one
already heard.

## The trade block and Kuzma's kept salary (Dec 21 2026)
Kyle put every Hawk but Peterson and Ejiofor on FODS's trade block, and told #tradeblock he will keep up to half of
Kuzma's salary ($17.5M) for the right deal. The plan follows: Ejiofor joins Peterson on the hold list (and as
untouchable in the brainstorm, `front-office.json` `trades.untouchable`); players with no targets (Essengue, Simmons,
the G-League signings) are not pitched, but offers for them are answered. A sell entry may carry `deal` (said beside
his name in each pitch: "Kyle Kuzma ($35M expiring)") and `keepUpTo` (Kyle's word); a target's `keep` (never more)
is the year-1 salary kept: the CBA check judges it on the part that moves (the commissioner, Dec 7 2026), the pitch
says "with me keeping $17.5M of his salary", and the key names it. Kuzma's first targets now keep half: San Antonio
(Wiggins), Orlando (Steven Adams), Chicago (Olynyk), each an expiring deal with a 2nd at the ask and alone at the
floor; the full-salary targets follow.

## Dates
- **Dec 31**: the last day to sign an extension (Kyle, Dec 6 2026: not a trade deadline; Kuzma is not extended). No
  two-way switches this season (Kyle, Dec 7 2026). Memphis's post gives Jan 1 for extensions, two-ways and G-League
  free agency; the plan keeps Dec 31 to be safe.
- **Jan 15**: the trade deadline (commissioner, Dec 1; the CBA Pg. 10; Kyle, Dec 6).
