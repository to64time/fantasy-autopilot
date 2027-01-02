# Gwinnett's offseason autopilot (bids, the restructure, tenders)

Kyle, Dec 11 2026, picking the first of the baseball autopilots: "lets start with 1", which was **"Offseason
autopilot": place the planner's bids and tenders (and the restructure) on FODS for you, each one only after your
Approve.** His cards that day: **"Woodruff: $14.5M, 2027 to 2031"** (the restructure; Cole's contract already shows an
earlier one) and **"Merge, set up database"** (PR #247, the groundwork: Gwinnett registered as `gwinnett`, the move
types `fa_bid`, `tender`, `restructure`, `roster_move`). The plan it carries out is the offseason planner's (PR #243,
`docs/BASEBALL-OFFSEASON.md`), under his cards of Dec 10: compete for the NL East, up to $20M over the 2027 tax line (raised to $30M over by his card of Dec 16, 8:56 PM PST: "Go to $30M over ($274M)").

**Nothing goes on FODS without his tap.** Every bid, every raise after an outbid and the restructure is its own row on
his to-do with Approve / Reject (`leagues/autopilot.json` `gwinnett`: `offseason_bid` and `restructure` at approve;
`leagues.json` levels at `recommend`). Even at a level of `auto` the run puts each move behind Approve, because that is
what he asked for. Nothing is ever posted in the league's Slack.

## The plan file: `leagues/baseball/offseason-moves.json`
- `bids`: in order, each with `years` (FODS's form takes 1-5), the opening `aav`, the `walkAwayAav` (the most a raise
  may reach), a `role` and `open` (now, or answer: wait for another team's bid, answered a point over it, and open at
  the plan's price from `lateFrom` if nobody bids). Written by the free-agent bid strategy (`fa-mlb bids
  --write-plan`, `docs/BASEBALL-FA-BIDS.md`), which rewrites it whenever the list changes: **the targets, their prices
  and their timing are only in the file**, so read them there and never from this page (audit B-05: the list once
  written here went stale). The Dec 11 list is kept in `fixtures/baseball/offseason-moves-2026-12-11.json` for the
  worker's tests.
- `budget`: the 2027 tax line ($244M, FODS's Luxury Tax Limit) plus `overMax` ($30M since his card of Dec 16 2026, 8:56 PM PST; $20M before): a **$274M ceiling**.
- `restructure`: Woodruff, $14,500,000 from 2027 to 2031 (half of his 2027 $29,014,448 is $14,507,224; FODS takes
  $10,000 steps), `decided: true` on Kyle's card.
- `tenders`: the planner's calls (tender, non-tender, decline, match-or-decline) with the salary each tender is
  expected to cost; the list and its counts are in the file.
- `activeUntil`: the last offseason day, **2027-03-23** (MLB's 2027 season opens Wed Mar 24; the CBA allows
  restructures only in the offseason, and in-season free agency is one-year deals, which are the pickups' job). Move it
  when Justin sets the league's 2027 dates.

Change a number in the file and the next morning's run uses it. A wrong value (years outside 1-5, an aav under the
$760,000 minimum, a walk-away under the opening price, a bad uuid) stops the run with what is wrong.

## Each morning (`baseball-moves`)
- No schedule of its own. Each `hawks-execute` pass (every 15 minutes, 9 AM-7 PM PT) starts it once **today's desk
  read** (`baseball-desk-read`, after 8 AM PT) is in and today's run is not, with the key `baseball-moves-<Pacific
  date>` in Trigger.dev's **global** scope (a plain string from inside a task is scoped to that run in v4). So it runs
  once a day, about 9-9:30 AM PT, and not at all after `activeUntil`. Today's read counts only with Gwinnett's roster
  and its 2027 Total Payroll (audit R-02; the desk tries the roster again within its morning retry hours). From 11 AM
  PT it starts without it, on the newest read with the roster still inside the 30 hours, and the plan's `deskNote` and
  the log say so (audit R-12); with none it plans nothing and pushes once "Gwinnett: no bids planned yet today" (audit BUG-031: it names an open FODS sign-in hold as the cause and
  how to clear it, and says the moves run later today if the desk's read comes in, its last try in the 11 AM hour PT,
  where it used to say "tomorrow morning" alone). Such a
  start has its own key (`baseball-moves-<date>-nodesk`), so a desk read that comes in later the same day still starts
  the day's run (Dec 27 2026: the 11:10 AM start found no read, FODS's hold cleared at 10:46 and the desk read at 11:43,
  and the day's key was spent).
- The day's plan is saved first with `complete: false` and again with `complete: true` once the rows are recorded and
  the push attempted; only a complete plan counts as the day's run. A pass that stopped part way is started again (keys
  `-r1`, `-r2`), and it pushes the rows the earlier pass recorded and never pushed, each once (`baseball-moves-pushed`
  keeps the row ids; audit B-19).
- The run first expires Gwinnett's asks whose Approve ran out (`@fa/db` `expireLapsed`, audit B-02). A bid, raise or
  restructure that lapsed is asked again two days after the lapse; a bid whose ask ran out with its auction's end is
  asked again at once if the auction goes on (a bid moved its end; audit U-07).
- It uses the desk's read for FODS's 2027 Total Payroll, the roster's contracts, the restructure count ("Restructures
  0/1") and the team-control page: the newest desk read of the last 30 hours that has Gwinnett's roster with its
  2027 payroll, not merely the newest read (audit R-02; the bid watch's passes and the send's ceiling check too).
- Then one read-only Browserless browser: AAA's pending bids and the league's bid history (every team's bids: the
  rival bid watch, `docs/BASEBALL-BID-WATCH.md`), AAA's own free-agent list read once from the top for every target
  (FODS's pager links, `league_id=&page=&type=mlb`, by 2026 points, up to 4 pages of 50 and no further once every
  target is on it; FODS's player uuids differ by league), then for a target not on it the free-agent search (FODS's own
  form, `type=mlb&league_id=&q=&sort=points`, by his whole name and then his surname alone; the match is always the
  whole name and the plan's uuid) and the pending bids, and the page of each one found (his status, the high bid this
  offseason, his team; an earlier season's bids on his page are left out by `bid-watch.json` `offseasonFrom`). The
  sorted column's header carries an arrow, dropped; a list whose table has headers the reader does not know is an
  error, that target's `readError`, never "not a free agent" (Dec 22 2026). Why the list: from Dec 22 to 24 2026 the
  name search found none of the targets, every one of them on the list's first two pages; and the pending bids' empty
  page said "No MLB pending bids found." from Dec 23, which the reader did not know, so every target was a
  `readError` and no bid was proposed (fixed Dec 24: `docs/history/sessions-2026-12.md` → Session 7o).
- `planOffseasonMoves` (`@fa/planner/mlb-offseason-moves`) decides, and the plan is saved as `baseball-moves-plan`
  (league `gwinnett`):
  - Bids go **in the plan's order**. A primary keeps its place in the budget (its price, or its open bid's) until it
    is lost: signed by another team, or outbid past its walk-away. One Kyle turned down is not lost: he stays on the
    list, holding his place (below). The k-th backup is asked only after k primaries are lost.
  - A bid opens at the plan's price, or **one point over the high bid** when that is higher (CBA: a raise is at least
    a point), at the plan's years, and only while the price stays at or under `walkAwayAav`. Points = years × the AAV
    in millions × 2.0 / 1.8 / 1.6 / 1.4 / 1.2 for 1-5 years (FODS's own numbers), rounded to hundredths: 5 years at
    $18.27M is 5 × 18.27 × 1.2 = 109.62 (an example, not the plan's price).
  - Every bid must leave FODS's payroll, plus the tenders not yet in dollars, plus the bids already out, plus the bids
    ahead of it, under the $274M ceiling. Otherwise it waits.
  - An ask still waiting for his tap that another team's bid has passed since is withdrawn (cancelled by
    `planner:baseball-bid-watch`, not as his no) and a point over the new high is asked in its place; an approved one
    is never withdrawn (the send reads FODS first). While Jacksonville (a competing division rival) holds the high bid,
    a raise may go up to 20% past the walk-away, never past the race value or the ceiling (Kyle's card, Dec 16 2026:
    "Up to 20% past, vs Jacksonville"; `docs/BASEBALL-BID-WATCH.md`). When AAA's auctions close at one fixed time, an
    "answer" target nobody has bid on opens 36 hours before it.
  - An open row (awaiting his Approve, or approved and being sent) holds its place. Gwinnett holding the high bid
    means wait. A bid FODS confirmed but whose page no longer shows a high bid means wait (no second bid on a guess). An
    expired row keeps quiet 2 days, a failed one (not an outbid) 1 day.
  - **Kyle's Reject means "not at this price"** (his card of Dec 24 2026, 10:36 AM PST, on audit U-07: "The player
    stays on the list, and I ask again only if the price changes"). A target he turned down is read every morning and
    on every watch pass like the rest; the same years and AAV (to the $10,000 the ask shows) are not asked again, and
    the plan says so ("you turned down 5y $18.27M (...): asked again only if the price changes"); any other price is
    asked: a new high bid that moves the point over it, or a rewritten plan (`turnedDownAt`). An ask the planner
    withdrew (`planner:baseball-bid-watch`) is not his no. Before Dec 24 a Reject dropped the player for the offseason
    and opened the next backup.
  - The restructure is proposed when `decided` is true, no restructure row is open or confirmed, FODS shows one left,
    the from-year salary is there and the amount is no more than half of it, and his contract shows no earlier
    restructure (a negative year), unless `allowAfterEarlier` says the commissioner allowed it.
- Each move becomes a ledger row (`fa_bid` with `source: "offseason"`, or `restructure`), journaled by the autopilot
  (`offseason_bid`, `restructure`), on his to-do for **30 hours**, or until his auction ends if that comes first,
  with Approve / Reject. A bid's ask says when his auction ends (Pacific time) and what Reject means: "Reject means not
  at this price: he stays on the list, and you are asked again only if the price changes" (`REJECT_MEANS`, audit U-07,
  his card of Dec 24 2026). One push: a single move comes
  with its own Approve; two or more come as one summary ("Gwinnett: 2 offseason moves for your Approve") pointing to
  the to-do.
- **Tenders**: **Kyle sends them on FODS's Team Control page himself** (Accept = tender at the league's TC salary,
  Non-tender); no tender writer. The push goes out the morning the desk's read of that page shows the season's TC
  salary ("2027 TC salary: $780,000", set by the commissioner Dec 30 2026) and lists his players: the calls split as
  FODS holds them (tender and non-tender for the players on the page; a player in an arbitration year, ARB1-3 on
  FODS, is not on that page and is accepted or declined when his real-life figure comes in, the CBA's Arbitration;
  any TC player on the page the plan has no call on is named as his call). A reminder goes out once, `remindDays` (3)
  before the non-tender deadline (FODS's calendar, "Non-Tender Deadline for Team Control", else `tenders.deadline`:
  Tue Jan 12 2027), while the page still lists calls; a player off the page reads as done. Ids `tenders-open:<season>`
  and `tenders-remind:<season>`. Why (Jan 1 2027): the old once-a-season push (`tenders:<season>`) fired on Dec 12
  2026, when FODS's rollover listed his TC players before the TC salary was set, so the real opening on Dec 30 was
  quiet.

## On his Approve (the executor)
- Approve starts `hawks-execute-now`; each pass (also every 15 minutes, 9 AM-7 PM PT) sends every approved Gwinnett
  `fa_bid` and `restructure` row, the pickups' bids included (that thread proposes them; this one sends them).
- Before anything: no open exception for Gwinnett, the kind not paused, the level not `never`, an auto-submitted row
  only at `auto`, the approval not expired, the row still approved when re-read. An offseason bid must still fit the
  plan (the player listed, the plan's years, the aav at least $760,000 and at most his walk-away); a pickup bid must
  keep to 1-5 years and under its own `maxAav`. A row the watch stretched past the plan's walk-away must name a
  rival the stretch covers, stay within 20% of the walk-away, and is sent with `onlyOver` that rival: nothing is posted
  if anyone else holds the high bid by then.
- **A bid** (`submitBaseballBid`, `@fa/connector-fods`): his AAA page read first (the name, "Available" or "Pending
  Bid", the form's player id). Gwinnett already high: confirmed, nothing posted. Someone higher than this price: failed
  as an outbid, nothing posted (the next morning prices a raise). Otherwise FODS's own form, `POST /baseball/bid`
  (`player_id`, `years`, `aav`), sent from his page; **confirmed only when the re-read Bid History shows Gwinnett's row
  at those years and that AAV**. The push says the auction ends 48 hours after the last legal bid (CBA) or at FODS's
  clock.
- **The restructure** (`submitBaseballRestructure`): Gwinnett's roster page first (a restructure left, the player on
  it), then his page (the name, the form for this player and team, the two years offered, no earlier restructure, no
  more than half). FODS's form (`POST /baseball/restructure`, multipart: `player_id`, `team_id`, `from_year`,
  `to_year`, `amount`), then **confirmed only when his re-read contract shows the from-year down and the to-year up by
  the amount**. FODS's refusal with the contract unchanged is a clean failure.
- **FODS takes a restructure as a request the commissioner approves** (Dec 12 2026, the first one: Kyle approved
  Woodruff's at 9:18 AM PST, the post left his contract as it was, the roster's counter read "Restructures 1/1" with
  his name and the log said "to64time submitted a restructure request for Brandon Woodruff"). So a post that leaves the
  contract as it was but makes the counter name the player is **confirmed as a request** (`platformRef`
  `fods:restructure-request:...`, the push "requested on FODS"); his contract moves when the commissioner approves it,
  and the desk's morning read shows it. A counter that already names the player means the request is in: confirmed,
  nothing sent again. (That first row was marked failed with an `unverified-write` before this was known; the
  counter kept the next morning from proposing it again.)
- A send that FODS may have taken but the re-read does not show fails the row and raises an `unverified-write`
  exception (not blocking): check his page on FODS. Never sent twice: a stop before FODS answered (a sign-in, Browserless
  down) leaves the row approved for the next pass, which reads FODS again first.
- The cloud browser for these sends is opened with only `baseball-bid` and `baseball-restructure` writes allowed
  (`openFods({ writes })`). The write gate (`packages/connectors/fods/src/browser.ts`) allows exactly `/baseball/bid`
  and `/baseball/restructure`, and refuses `/baseball/extension`, `/baseball/real-life-extension`, `/admin/*` and every
  commissioner control. The minor-league bid form (`milb=1`) is never sent.

### The ceiling counts every bid out, and is checked again at the send (audit Batch 2, Dec 17 2026)
The payroll a bid is weighed against is FODS's Total Payroll, the tenders not on it, and **every** bid of Gwinnett's
that is out, whatever its place in the plan: a row waiting or approved, a high bid FODS shows as Gwinnett's, a
confirmed bid FODS does not show as beaten (`bidsOut`; a confirmed bid with no market read of him counts for 14 days,
`OTHER_BID_OUT_MS`). The pickups' bids are in the same sum, and the pickups take the offseason's bids off their room.
When an approved bid is about to be sent, the executor checks the ceiling again on the newest desk read and the ledger
as it stands (`bidOverCeilingNow`): over the ceiling fails the row with the reason and posts nothing; no payroll on a
desk read of the last 30 hours posts nothing and leaves the row approved until a read has it (audit R-02).

## Where to see it
- The to-do and the activity page for each row (`/l/gwinnett/activity/<id>`), the pushes (Slack DM and the app, tagged
  baseball), the autopilot's journal on `/autopilot`. The site's Gwinnett ladder can pause a kind or move it to
  `never` (Kyle makes the move himself, then Done).
- Snapshots: `baseball-moves-plan` (each morning: the bids, what waits and why, the restructure, the tenders, the
  market read), `baseball-moves-pushed` (what was pushed: the rows, and the tenders' opening push and reminder, once a season each).

## Cost
- About 1 Browserless unit a morning while no target is a free agent (the pending bids, the bid history and the
  searches), about 2 once they are (each found target's page too), plus about 1 per pass that sends an approved row:
  roughly 40-60 a month in the offseason, nothing after `activeUntil`. The bid watch's passes between mornings add about
  1 each, only while a target is in a live auction: at most 3 a day and 75 a month (`docs/BASEBALL-BID-WATCH.md`). No new schedule (the free plan's 10 are unchanged), no new secret, no
  Actions minutes (deploys aside).

## What FODS's forms looked like (read only, Kyle's browser pane, Dec 11 2026)
Recorded in `fixtures/baseball/fods/moves/` (scripts and styles cut, no token): a free agent's page with its bid form
(1-5 years, AAV from $760,000; a spring-training invite form, `st_invite=1`, 1 year at $780,000, where FODS shows it),
a page with a pending bid ("Current Bid: $46 by Houston Astros", the countdown, the Bid History table), AAA's pending
bids, a free-agent search, an empty My Bids page, and Cole's page with the restructure form (from/to years, amount in
$10,000 steps; FODS answers `{message}` or `{error}`).

## Open
- A tender writer (FODS's Team Control form: Accept / Non-tender per player) if Kyle wants the tenders sent for him; whether an
  earlier restructure blocks a contract for good (Cole's minus $18M in 2029; Woodruff was chosen instead).
- Bids over 5 years or with options (the CBA allows up to 8; FODS's form takes 1-5): a question for Justin.
