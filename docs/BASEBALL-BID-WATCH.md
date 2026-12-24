# The rival bid watch (Gwinnett, AAA free agency)

Kyle, Wed Dec 16 2026, 7:14 PM PST: **"lets do all of them. take your time and build them correct"**, on the project
chat's list of baseball builds; this one is item 2: *track who else bids in free agency and adjust Gwinnett's bids when
a rival moves on one of its targets*. His card the same evening (7:25 PM PST), on "Let Gwinnett bid past its walk-away
when Jacksonville is the high bidder?": **"Up to 20% past, vs Jacksonville"**. Every bid still waits for his Approve:
the watch places nothing.

## What it reads

FODS has two league pages that show every team's free-agent bids (read in the cloud browser, Dec 16 2026):

- **Pending bids** (`/baseball/bids/pending?league_id=<AAA>`): each live auction with its high bidder, points, terms and
  end (`data-end`).
- **Bid history** (`/baseball/bids/history?league_id=<AAA>&type=mlb`): every team's every major-league bid, the losing
  ones too (Player, League, Team, Bid Points, Years, AAV, Date in UTC with no zone), sorted by player, on one page
  (142 rows for all of 2026). The MLB tab also carries minor-league and international rows ($1,000 AAV at 1,000
  "points"); a row is kept only when its points are FODS's own (years × AAV × the length's multiplier, to the hundredth)
  and its AAV is at least $700,000 (`parseBaseballBidHistory`, fixture
  `fixtures/baseball/fods/moves/bids-history-aaa-2026-12-16.html`).

A player's own page keeps every bid ever made on him (Aaron Civale's shows El Paso's and Round Rock's of February 2026).
Only bids since FODS's 2027 rollover count as a bid now (`bid-watch.json` `offseasonFrom`, Dec 12 2026 2:25 AM PT): the
morning read, the watch and the executor's send all use it (`highBid(page, { since })`). **Next offseason, move
`offseasonFrom` to that rollover.**

## When it runs

- **Each morning** in the `baseball-moves` run (after the desk's read): the two pages beside the market read it already
  makes, in the same browser connection. The watch is built, saved (`baseball-bid-watch` snapshot, league `gwinnett`,
  period `<day> morning`) and its push sent.
- **Between mornings, only while a plan target (or a Gwinnett bid) is in a live auction**: a light pass reads the two
  pages again (about one Browserless unit) at 12:30 and 4:30 PM PT (started by the Hawks executor's pass,
  `startBidWatchIfDue`), and once 3 hours before the first live auction's end (a delayed run booked by the run before
  it, `endGameBooking`; skipped when a slot is within 90 minutes of it; one that falls before the day's morning run
  stands on the newest plan inside 30 hours, audit R-16). At most 3 a day and 75 a month (under 8% of
  the free plan's 1,000 units); no pass within 90 minutes of another. 2026's AAA wars ran over days with answers within
  minutes to hours (Michael Wacha: 6 bids in 23 hours, to 50.4 points), so two afternoon reads and one before the end
  answer most outbids the same day.

The settings are `leagues/baseball/bid-watch.json`; the team, league, division and each rival's direction come from
`desk.json` and `rivals.json`.

## What it does with them

`@fa/planner` `mlb/bid-watch.ts` (`watchBids`, pure):

- **Each auction**: the pending row with this offseason's bids on him; the high bid from the history's exact row. A
  player bid on who has left the pending page is a closed auction only once the end FODS showed for him has passed and
  the pending page read (audit X-09: a table that did not read, or a page read empty while his end is ahead, closes
  nobody and withdraws no ask; such a read is a missed page, and the day's later passes still run): the next morning's
  read of his page says who signed him (never counted as lost on the watch's word alone). The readers need every column
  they use and fail when a table's rows all fail to read; the pending page is empty only when it says "No pending bids".
- **Each target** of the bid plan (`offseason-moves.json`): no bids, yours, a rival high (with what a point over takes at
  the plan's length, and whether that is inside the walk-away, inside Kyle's stretch, or past both), or closed.
- **Each team bidding**: its bids this offseason, the auctions it leads and what they add to its 2027 payroll, its room
  under the line after its likely tenders (the rival tracker's estimate) and after those leads, and how many points it
  can bid at the plan's length without going over the line.
- **AAA's clock**: each live auction's end (still ahead) against its last bid. Every end 48 hours after the last bid is
  the CBA's rolling clock; two or more auctions sharing one end though their last bids were hours apart, none of them
  48 hours after its last bid (FODS's MLB league showed every pending bid ending Jan 4 11:59 PM in December 2026), is
  one fixed close at that shared end. One odd auction, or ends that fit neither rule, read unknown (audit D-15: one
  auction with a missing history row read as "fixed" and opened every "answer" target weeks early). With a fixed close,
  an "answer" target nobody has bid on opens 36 hours before it (`lastCallHours`), not after it, and never once it has
  passed.
- **The market**: the high bids as a share of the model's 2027 values, against the 0.62 the plans assume.
- **What is new** since the last watch, and what matters to Kyle: a rival's bid on a target (with what beating it takes
  and what the player adds to that rival), a target's auction closing, a competing division rival leading on a player
  worth 20 PAR or more to it, the clock read for the first time.

Then `planOffseasonMoves` runs again over the morning's market read with the newest pages laid over it
(`overlayMarket`):

- **An ask that another bid has passed** while it waited for Kyle's tap (proposed or awaiting approval) is withdrawn
  (cancelled by `planner:baseball-bid-watch`, never as Kyle's no, so the planner asks again) and a point over the new
  high goes on his to-do in its place, if the walk-away (or the stretch) allows. Its Approve push names the bid it
  answers and the ask it replaces. An ask Kyle approved meanwhile is never withdrawn: the send reads FODS first and
  fails clean if it is short, and that player gets no new ask until it has.
- **Kyle's stretch** (his card): while a division rival whose direction is compete (today Jacksonville) holds the high
  bid on a target, the walk-away may rise by the smaller of **20%** and the **race value**: the PAR the player adds to
  that rival's lineup at the model's price per PAR (its 2027 values over each player's best-slot PAR, about $182,650 on
  Dec 17 2026), spread over the contract's compete-weighted seasons (1.0, 0.6, 0.35, 0.2, 0.1). The ceiling in force still
  holds ($274M since his card of Dec 16 2026, "Go to $30M over ($274M)"). On the Dec 10 rosters and Dec 17 values, Sale adds about 101 points to Jacksonville: about $11.5M a year over
  his 2 years, so the 20% binds.
- The restructure and the tenders stay the morning's.

## The send

`executeBaseballSubmitted` (the Hawks executor, on Kyle's Approve): an offseason row may pass the plan's walk-away only
when it carries `stretch` naming a rival the settings cover, and only up to 20% past it (`bidPayloadProblem`); it is
sent with `onlyOver: <that rival>`, so `submitBaseballBid` posts nothing if anyone else holds the high bid by then.
Every bid reads FODS's page first and is confirmed only from the re-read (hard rules 3 and 4).

## Where it shows

- Pushes: the raise's own Approve push; one "Gwinnett bids: ..." push per read with what else matters (the first one
  says "the rival bid watch is on" with a summary). The NL East rival tracker's morning push may also name a
  Jacksonville lead on a plan player (its digest); the watch's push says what beating it takes.
- Site: `/baseball/bids` (the newest watch: your targets, live auctions, who is bidding, what is new, the market and the
  clock), linked from the Baseball page.

## Files

- `packages/connectors/fods/src/baseball-moves.ts`: `baseballBidHistoryUrl`, `parseBaseballBidHistory`,
  `readBaseballBidHistory`, `highBid(page, { since })`, `submitBaseballBid` `since` / `onlyOver`.
- `packages/planner/src/mlb/bid-watch.ts` (`@fa/planner/mlb-bid-watch`): the watch, the clock, the overlay, when a pass
  is due, the end-game booking, the push. `mlb/offseason-moves.ts`: `supersede`, `ended`, `stretch`, `closeAt`.
- `apps/worker/src/lib/baseball-bid-watch.ts` (settings, the read, storage, cancel, booking),
  `lib/baseball-bid-watch-pass.ts` (the passes), `lib/baseball-moves.ts` (the morning, `recordOffseasonMoves`, the
  executor), `trigger/baseball-bid-watch.ts` (the task, no schedule).
- `apps/web/app/baseball/bids/page.tsx`.
- Tests: `packages/planner/test/mlb-bid-watch.test.ts`, `mlb-offseason-moves.test.ts`, `packages/connectors/fods/test/
  baseball-moves.test.ts`, `apps/worker/test/baseball-bid-watch.test.ts`.

## After it deploys

The morning after the deploy (about 9-9:30 AM PT): a `baseball-bid-watch` snapshot (league `gwinnett`, period
`<day> morning`), the "rival bid watch is on" push, `/baseball/bids` live. While nothing is live in AAA, no pass runs
between mornings (as of Dec 17 2026 the pending list was empty). When a target's auction opens: the 12:30 and 4:30 PM
passes and one booked pass before its end; check `logger.info("bid watch pass")` in the runs.
