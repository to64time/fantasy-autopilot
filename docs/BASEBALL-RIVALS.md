# The NL East rival tracker

Kyle, Dec 16 2026, on the project chat's card of four baseball builds: "lets start all of these". This one tracks the
Gwinnett Stripers' NL East rivals (Jacksonville, Lehigh Valley, Syracuse, Rochester): their rosters, payroll and
moves, and plans the counters for the 2027 race (his direction card of Dec 10: compete for the NL East; up to $20M over
the tax line, $30M since his card of Dec 16, 8:56 PM PST). It **reads only** what the GM desk stored and the model's values, and decides nothing: every bid, trade
and pitch stays where it was (Kyle's Approve, or his own hand on FODS).

## When it runs
- Once a morning, **after the GM desk's read**: the Hawks executor's pass (every 15 minutes, 9 AM-7 PM PT) starts the
  `baseball-rivals` task when today's `baseball-desk-read` is in and today's tracker is not (key
  `baseball-rivals-<Pacific day>`, a global idempotency key), so about 9 AM PT. No schedule of its own, no Browserless unit, no site, no
  secret, no migration. From 11 AM PT it starts without today's desk read, on the stored reads, and its note says which
  day's read it used (audit R-12).
- The deadline plan is the same run's second half. When it fails, the tracker stands, one non-blocking exception
  (`baseball-deadline-failed`) and one push say so, and the executor's pass starts the run again each hour for three
  hours (key `baseball-rivals-<day>-deadline-h<hour>`); that run builds only the plan (audit R-13).
- By hand: Trigger.dev → Tasks → `baseball-rivals` → Test with `{"force": true}` builds it again today (it compares
  with yesterday's, never with today's own).
- From a session, on any rosters file: `pnpm baseball:rivals --rosters <file> [--desk <file>] [--market <share>]
  [--json <out>]` (a stored `baseball-league-rosters` payload or the project file `aaa-rosters-<date>.json`; without
  `--desk`, a project file's players whose contracts ended at the rollover count as gone).

## What it reads
- **Rosters**: the newest `baseball-league-rosters` (all 30 teams, the desk's Sunday read). A division team missing
  from it (Lehigh Valley's page has answered 404 since FODS's Dec 12 rollover) is kept from an older read and marked
  carried. Gwinnett's own roster comes from the desk's daily read when it is newer.
- **The desk's newest read**: the transaction log (signings and releases since each team's roster read are applied;
  a trade waits for the next roster read), the pending bids (high bidder, points, years, AAV), the trade block.
- **The values**: `fixtures/models/mlb-values-2027.json` (`pnpm mlb:values`), the same file the Sunday report uses:
  each player's best-slot PAR, value and prospect value; the free agents by name.
- **Gwinnett's plan**: `leagues/baseball/offseason-moves.json` (the bids, the tenders) and the trade agent's offer
  sheet `leagues/baseball/trade-offers.json`.
- **Settings**: `leagues/baseball/rivals.json` (below) and `desk.json` (team, league, division).

## What it says
`@fa/planner` `mlb/rivals.ts` `buildRivalTracker`, saved as the `baseball-rivals` snapshot (league null, period key
the Pacific day) and shown on `/baseball/rivals`:

1. **The race.** Each division team's projected lineup strength (`mlb/strength.ts`, the report's and the planner's
   number: PAR of the best daily lineup; a pitcher the offseason plan's `bidStrategy.pitcherRoles` names (Nick Martinez:
   SP, Justin's answer 4 of Dec 29 2026: an SP or an RP, never both) fills only his role's slots (`strength.ts`
   `withPitcherRoles`, applied where the jobs read the values: `lib/baseball-report.ts` `mlbValues`)), its rank of 30,
   Gwinnett's gap, and Gwinnett with its bid plan signed. With Martinez an SP (Jan 1 2027, Dec 10 rosters): Gwinnett
   1,086 as it stands, 1,650 with the plan; Jacksonville 1,592, and 1,652 if it spends its room well (Yandy Diaz), 2
   ahead of the plan (the plan led by 15 while Martinez could relieve).
2. **Each rival's dossier.** Direction (compete / retool / rebuild, from `rivals.json` with its source, else the offer
   sheet's reading), strength and its top players, thin spots (a slot under `thinPar`), money (FODS's 2027 payroll,
   room under the line, the tenders it likely makes: TC players at the minimum, an arbitration player kept when his
   value covers `arbShare` of it, so the room after tenders), the 40-man count, the farm, who it lost, who it is
   shopping (trade block), its leading bids.
3. **The threat.** For each rival not rebuilding: its **best response** in free agency, the signings its room after
   tenders buys at the market's price (`marketFactor` 0.62 of the model's value: what the 2026 AAA winners paid), two
   greedy passes (by gain, by gain per dollar), at most `reachSignings`. The threat is the rival whose reach is
   highest; a rebuilding team counts as it stands. Its **bid ceiling** is the most it can bid on one player without
   going over the line (points at 1-5 years by FODS's multipliers).
4. **Counters.** The contested free agents (the threat's best adds that also help Gwinnett, top `contestedTop`), what
   the threat reaches **without** its first target (the value of taking him first), the 40-man notes (a rival with
   one open spot can add one player before it must clear room), and the **trade guard**: each trade-agent offer to a
   division team, what it adds to that team, and whether it would put the threat past Gwinnett's plan (held) or not
   (safe, summed up in one line).
5. **Moves.** Every division move since the last tracker: signings, releases, trades, bids led, block entries.

## Pushes
One a morning at most, group `intel`, kind `baseball-rivals`, `/baseball/rivals`. The first run is one summary
("NL East rival tracker is on"). Then only when something matters (`rivals.json` `push`): a rival's strength moving 20
PAR or more, a new division leader, a rival leading a bid on a player worth 20 PAR to it (or one in Gwinnett's plan or
the contested list), a rival trade, a rival move with a 20-PAR player, a 20-PAR player on a rival's block, a trade
pitch that would put a rival past the plan. A quiet day pushes nothing.

## Settings (`leagues/baseball/rivals.json`)
Every number has its source in the file: the 2027 tax line ($244M) and minimum ($780k), the market share (0.62), the
arbitration shares, how many signings a reach counts (6), how far over the line a rival goes (0: no rival's appetite
for tax is known), the thresholds, each rival's direction with its source, Kyle's own over-the-line allowance ($20M,
his card of Dec 10), FODS's bid multipliers. Change a direction when a team says otherwise.

## Limits
- The rosters move once a week (the desk's Sunday read); the log and the bids daily. A trade shows in the moves at
  once but in the strengths only after the next roster read.
- The market share is a reading of one season's bids. At the full market (1.0) a rival's room buys less: the
  tracker's numbers at 0.62 are the cautious reading (`pnpm baseball:rivals --market 1` gives the other).
- Directions are a reading, not a team's word, except where the source quotes one.
- The tenders are an estimate until FODS shows them; a rival's real tax appetite is unknown.
