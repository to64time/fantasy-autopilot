# Gwinnett's free-agent bids (who to bid on, how much, and when)

Kyle, Dec 16 2026, on the project chat's card of four baseball builds: "lets start all of these". This build is the
free-agent bid strategy: time and price Gwinnett's bids on the 2027 free agents, weighed against the other 29 teams'
payroll room, inside his budget (his card of Dec 10 2026: "Up to $20M over if needed", a $264M ceiling; raised by his card of Dec 16
2026, 8:56 PM PST: "Go to $30M over ($274M)", a **$274M ceiling**). It writes
the bid list the offseason autopilot carries out (`leagues/baseball/offseason-moves.json`;
`docs/BASEBALL-OFFSEASON-AUTOPILOT.md`), where **every bid still waits for Kyle's Approve**.

- Code: `mlb/src/fa_mlb/bids.py`, `fa-mlb bids [--write-plan ../leagues/baseball/offseason-moves.json]` (about 20 s);
  settings in `leagues/baseball/offseason-2027.json` `bidStrategy`; tests `mlb/tests/test_bids.py`.
- Tables: `/mnt/project-files/mlb-bids/bids-2027-rule-{rivals,targets,plan}.csv` and `-summary.json`.
- The autopilot's side: `open` and `lateFrom` in `packages/planner/src/mlb/offseason-moves.ts`.

## The market on Dec 16 2026 (read from the cloud)
- AAA free agency is **open**: the 2027 rollover (Dec 12, 2:25 AM PT) released 189 expired contracts, and FODS's AAA
  "MLB Free Agents" list shows every target "Available" with a "View / Bid" button (Arozarena, Sale, Yandy Diaz,
  Luzardo, Happ, Bohm, Ward, Springer, Hernandez, Bednar, Baker, ...). Arozarena's page carries the bid form.
- **Nobody has bid yet**: AAA's pending bids are empty and the Bid History's last row is from Aug 2026.
- Gwinnett's 2027 Total Payroll is **$202,873,067** with Woodruff's restructure applied ($14.5M moved to 2031;
  "Restructures 1/1"). Plus **$9.2M of tenders** (the planner's seven and the four Kyle added for depth on Dec 16,
  his card "Tender all four": Pages, Lange, Mangum, Young): **$51.93M for bids** under the $264M ceiling (it was
  $55.05M before those four; **$61.93M** under $274M since Kyle's card of 8:56 PM PST).
- **AAA's pool**: the list's six pages hold 546 players (read Dec 16, 2:08 PM PST). Six unrostered players the model
  values are not on it (Kyle Leahy, Charlie Blackmon, Jonathan Bowlan, Julian Garcia, Luis Ortiz, José Suarez); the
  autopilot finds a bid on that list, so a bid for one would wait forever and hold its price in the budget.
  `bidStrategy.notInPool` keeps them out.
- The autopilot never found a target because FODS's free-agent list gained a "2026 Pts" column; the reader expected
  the Dec 11 layout and read every list as empty ("not a free agent in AAA on FODS yet"). Fixed here: columns are
  found by their headers (`parseBaseballFreeAgents`, fixture `free-agents-aaa-2026-12-16.html`).

## How a rival bids (each of the other 29 teams, for each free agent)
1. **Room**: FODS's 2027 Total Payroll plus its team-control and arbitration starters (the values model's estimate)
   under the $244M line. A team that went over the 2026 line may go over again by as much (Louisville, Round Rock,
   Las Vegas, Reno, Columbus, Sugar Land); one that stayed under is held to the line.
2. **Need**: what the player adds to that team's own best 2027 lineup (points above replacement × $177,858 a point),
   then his league value in later seasons, weighted by the team's direction (the trade finder's: what it said, else
   its strength rank, 1-10 compete, 11-20 retool, 21-30 rebuild).
3. **Its most**: the bid points at the life-like length where its fair AAV bids the most, the AAV held to its room.

The **likely price** is the top rival's most × 0.62 (FODS's 2026 winning bids were a median 0.62 of full value); the
**high price** is its full most. Gwinnett opens a point over the likely price at its own best length (the best
compete-weighted value per 2027 dollar) and goes no higher than its **walk-away**, the compete-weighted fair AAV at
that length (the offseason planner's).

The walk-away prices 2027 at the player's worth to Gwinnett and the later years at his league value, so a long deal's
total can sit well above the 2027 worth a bid's reason names (Ramon Laureano: worth $1.7M to Gwinnett in 2027, 5 years
at up to $2.40M). Every ask for Kyle's Approve therefore shows the whole commitment beside the AAV, for the bid and
for the walk-away ("5y $2.03M, $10.15M in all"; audit D-28, `commitmentText`). Whether a walk-away may sit above the
2027 worth at all is Kyle's call (the audit's question); until he answers, the prices stay as the plan has them.

## When
- **now**: Gwinnett's walk-away tops every rival's full most, or the player is **scarce** (fewer than two other free
  agents at his slots add 60% of what he adds to Gwinnett). An opening bid starts FODS's 48-hour clock; if nobody
  answers, he signs at the opening price.
- **answer**: rivals could reach the walk-away and there are substitutes. A rival that signs one of them fills its own
  hole and bids less for the rest, so Gwinnett waits, answers another team's bid a point over it (up to the
  walk-away), and opens at the plan's price from **`lateFrom` (Feb 1 2027)** if nobody bids. A waiting primary keeps
  its price in the budget.

## The plan (Dec 16 2026, 8:56 PM PST: values v3, the ceiling raised to $274M)
The qualifying offers changed three of its rows on Jan 1 2027: see "Qualifying offers" below.

Kyle kept the v1 list's seven over a reprice on the pitcher-rates model (his card "Keep the current list", 7:15 PM
PST). On values v3 (`docs/BASEBALL-VALUES.md`, PR #269) the same seven no longer fit under $264M at the likely
prices (King dropped out: 1,566 PAR, 2nd in the NL East to Jacksonville's 1,580), so he raised the ceiling (his card
"Go to $30M over ($274M)" on "Raise the 2027 payroll ceiling so Gwinnett stays ahead of Jacksonville?"). The seven
are `bidStrategy.must`, in their order; the planner added the eighth.

| | Player | Open | Years | Opening AAV (pts) | Walk-away AAV (pts) | Top rival's most |
|---|---|---|---|---|---|---|
| 1 | Chris Sale, SP | now (Kyle's pick) | 2 | $14.74M (53.0) | $21.95M (79.0) | Columbus 83.9 |
| 2 | Ramon Laureano, OF | answer | 5 | $2.03M (12.2) | $2.40M (14.4) | Columbus 18.0 |
| 3 | Ian Happ, OF | answer | 5 | $7.02M (42.1) | $11.09M (66.6) | Columbus 66.3 |
| 4 | Randy Arozarena, OF | answer | 5 | $9.10M (54.6) | $14.28M (85.7) | Columbus 86.4 |
| 5 | Alec Bohm, 3B | now (scarce) | 5 | $9.64M (57.8) | $14.45M (86.7) | Omaha 91.6 |
| 6 | David Bednar, RP | answer | 5 | $4.90M (29.4) | $7.16M (43.0) | Oklahoma City 45.7 |
| 7 | Michael King, SP | answer | 5 | $7.19M (43.1) | $9.87M (59.2) | Oklahoma City 67.9 |
| 8 | Kyle Stowers, 1B/DH/OF | answer | 5 | $6.77M (40.6) | $9.76M (58.6) | Columbus 63.9 |
| b1 | Jesus Luzardo, SP | now | 5 | $13.57M | $18.20M | Oklahoma City 129.6 |
| b2 | Sean Newcomb, RP/SP | answer | 3 | $4.24M | $5.20M | Oklahoma City 31.2 |
| b3 | Aroldis Chapman, RP | now | 2 | $6.04M | $7.72M | Oklahoma City 33.5 |

The eight primaries cost **$61.39M at the likely prices** of the $61.93M under $274M ($91.00M at the walk-aways; the
budget stops a bid that would pass $274M). Gwinnett's best 2027 lineup goes from 1,092 to **1,659 points above
replacement: 5th of 30, 3rd in the NL, 1st in the NL East** (Jacksonville 1,580 before it spends; the rival tracker
puts its best reply at 1,673 with Brandon Lowe, 1,653 with Yandy Diaz and Iglesias). At $283M (just under the $40M-over
pick penalty) Yandy Diaz would fit too: 1,695. The real cost at $274M: $39.00 of luxury tax (a second straight season
over) against $25.00 at $264M. Every target is on AAA's free-agent list (the Dec 16 read). The market factor stays
0.62: redone on the 2026 bids with v3 values it does not reproduce (16 rated winners, ratios 0.3 to over 4), so it is
measured again from this winter's bids once about ten valued ones land (the rival bid watch logs them).

### The v1 list before it (Dec 16 2026: Kyle's card "Rewrite it with v1"; kept at 7:15 PM, replaced at 8:56 PM PST)
| | Player | Open | Years | Opening AAV (pts) | Walk-away AAV (pts) | Top rival's most |
|---|---|---|---|---|---|---|
| 1 | Chris Sale, SP | now (Kyle's pick: `bidStrategy.must`) | 2 | $15.10M (54.3) | $23.48M (84.5) | Oklahoma City 86.0 |
| 2 | Ramon Laureano, OF | now (no rival tops the walk-away) | 5 | $1.52M (9.1) | $2.59M (15.6) | Columbus 13.0 |
| 3 | Ian Happ, OF | now (no rival tops the walk-away) | 5 | $6.79M (40.7) | $11.29M (67.8) | Indianapolis 64.1 |
| 4 | Randy Arozarena, OF | now (scarce) | 5 | $9.70M (58.2) | $15.47M (92.9) | Indianapolis 92.2 |
| 5 | Alec Bohm, 3B | now (scarce) | 5 | $7.97M (47.8) | $12.28M (73.7) | Toledo 75.5 |
| 6 | David Bednar, RP | answer | 5 | $4.28M (25.6) | $6.57M (39.4) | Toledo 39.7 |
| 7 | Michael King, SP | answer | 5 | $5.38M (32.3) | $7.53M (45.2) | Oklahoma City 50.4 |
| b1 | Jesus Luzardo, SP | now | 5 | $11.01M | $16.06M | Oklahoma City 104.9 |
| b2 | Sean Newcomb, RP/SP | answer | 3 | $4.41M | $6.36M | El Paso 32.5 |
| b3 | Alex Vesia, RP | answer | 5 | $2.36M | $3.17M | El Paso 21.2 |

The seven primaries cost **$50.74M at the likely prices**, $79.25M at the walk-aways (the budget stops a bid that
would pass $264M). On v1's playing time Gwinnett's best 2027 lineup goes from 715 to 1,199 points above replacement:
**5th of 30, 3rd in the NL, 1st in the NL East**. The refit's list below scores 1,119 on v1 (6th, 4th in the NL, 1st
in the NL East) for $0.71M more. v1 (`docs/BASEBALL-PLAYING-TIME.md`) gives older regulars less time than Marcel's
rule, so values and prices fall for veterans and the same room buys more players. Drew Sommers (RP), the model's pick
for the eighth spot, is not on AAA's free-agent list and is in `notInPool`. Caveat: the 0.62 market factor was set on
Marcel-era values and the other teams do not price with v1, so the walk-aways matter more than before.

### The refit before it (Dec 16 2026: Kyle's Sale swap, refit for his four depth tenders; replaced the same day)
| | Player | Open | Years | Opening AAV (pts) | Walk-away AAV (pts) | Top rival's most |
|---|---|---|---|---|---|---|
| 1 | Chris Sale, SP | now (Kyle's pick: `bidStrategy.must`) | 2 | $16.53M (59.5) | $24.64M (88.7) | Oklahoma City 94.3 |
| 2 | Randy Arozarena, OF | now (no rival tops the walk-away) | 5 | $11.69M (70.1) | $18.86M (113.2) | Columbus 111.5 |
| 3 | Ian Happ, OF | answer | 5 | $9.37M (56.2) | $14.86M (89.2) | Columbus 89.0 |
| 4 | David Bednar, RP | answer | 5 | $4.53M (27.2) | $6.85M (41.1) | Salt Lake 42.2 |
| 5 | Teoscar Hernandez, OF | answer | 3 | $7.14M (34.3) | $10.61M (50.9) | Columbus 53.7 |
| 6 | Aaron Civale, RP | answer | 5 | $2.19M (13.1) | $2.84M (17.0) | Oklahoma City 19.5 |
| b1 | Alec Bohm, 3B | answer | 5 | $11.24M | $16.87M | Buffalo 107.1 |
| b2 | J.P. Crawford, 3B/SS | answer | 5 | $9.87M | $14.20M | Rochester 93.9 |
| b3 | Yandy Diaz, 1B/DH | now | 3 | $12.30M | $18.23M | Buffalo 93.6 |

The six primaries cost **$51.45M at the likely prices** (FODS's $10,000 steps counted), $78.7M if every one went to
its walk-away, which the budget stops: a bid waits when it would pass $264M. With them (on Marcel's playing time)
Gwinnett's best 2027 lineup goes from 967 to 1,429 points above replacement: **5th of 30, 3rd in the NL, 1st in the NL East** (from 18th, 8th and 2nd).
**Kyle's swap** (his card, Dec 16 1:01 PM PST, "Swap Sale in for Luzardo"): the model's own pick was Luzardo (29, five
years); Sale (38, two years) costs the same, adds more in 2027 and is Jacksonville's best buy, and his walk-away (88.7
points) is past what Jacksonville can bid for two years by the rival tracker's count (69). **The refit** (Kyle's card
"Tender all four", 1:32 PM PST, $3.12M less room): Bohm and Okert gave way to Hernandez and Civale (the Sale plan with
Bohm came to $54.96M, $3.0M past the new ceiling; 1,453 PAR then). The Dec 11 plan (Arozarena 5y $18.27M, Newcomb,
Happ $14.62M, Bednar, Ward) priced every target at full value and came to $267.2M with tenders, over the ceiling.

## Qualifying offers (Jan 1 2027)
Kyle's card of Fri Jan 1 2027, 4:50 PM PST, in the thread "Catch up on Slack and Justin's answers": **"Yes, reprice
those three first"**. Their asks lapsed that night; Bohm's was not affected.

- **Who:** Worcester gave Michael King a qualifying offer, Indianapolis gave Chris Sale and Randy Arozarena theirs
  (FODS's AAA pending bids, the desk's read of Jan 1, 8:42 AM PST; #transactions-feed). A QO is that team's bid of 1 year
  at $23,150,000, **46.30 points**. FODS's QO page: "Decide by Jan 20. Unchallenged QOs re-sign Jan 21 at 11:59 PM ET."
  So a bid on one has to be a point over 46.30 and on FODS before then.
- **What signing one costs:** FODS's QO page shows no pick cost, so the CBA's table stands (Justin says the CBA is out
  of date; this is the written rule until he rewrites it). Gwinnett paid tax in 2026 ($256,391,119 over the $241M
  line), so the **first** QO signing forfeits its **2nd and 5th round picks and $1,000,000 of international pool money**,
  a **second** its **3rd and 6th**. The table has no third row, so the plan takes no third. `qualifyingOffer.signing`
  in `leagues/baseball/offseason-2027.json`.
- **What the picks are worth:** the draft board's plan (`fixtures/models/mlb-fypd-2026.json`, `prospects.plan_picks`)
  at slot 24 (Justin's sheet puts Gwinnett about 22nd to 24th; slots 22 to 26 give about the same), a forfeited pick's
  slot money leaving the pool. All six picks are worth $37.77M; without the 2nd and 5th, $11.97M less; then without the
  3rd and 6th, $9.69M less. Pool money counts dollar for dollar. So the first signing costs **$12.97M**, the second
  **$9.69M**, once, off the player's compete-weighted surplus (`bidStrategy.qoCost`): his walk-away AAV drops by about
  the cost over 2.25, the compete weights' sum. The picks are counted at full value, since a drafted prospect can be
  traded after the World Series; a QO player in `qoCost.kept` is Kyle taking the cost himself.
- **What the model says** (the values in force, Jacksonville at 1,592 PAR before it spends): at full pick value none
  of the three is worth his price on his own. Sale's surplus over his 50.2-point price is about $10.9M, under $12.97M;
  Arozarena's (about $10.1M) clears only as a second signing; King's (about $2.6M) never. A full rerun without them
  picks Laureano, Happ, Bohm, Bednar, Stowers, Luzardo, Bauers and Rogers: 1,599 PAR, 1st in the NL East by 7. So the
  question was how much the NL East lead is worth: the options on the approved list, backups moving up inside the
  budget.

| Keep | What changes | PAR | NL East |
|---|---|---|---|
| All three (the list before) | nothing | 1,662 | 1st by 70 |
| **Sale only** | Arozarena and King off; Luzardo a primary, asked now | 1,651 | 1st by 59 |
| None of them | all three off; Luzardo, Newcomb and Chapman primaries | 1,587 | 2nd, 5 behind |
| Sale and Arozarena | King off; Newcomb a primary | 1,639 | 1st by 47 |

- **Kyle's answer:** his card of Fri Jan 1 2027, 5:53 PM PST, **"Sale only"** on "Which qualifying-offer players
  should Gwinnett still bid on?" (recommended: a 59-PAR lead for two mid-round picks on a 2-year deal; adding Arozarena
  costs two more and gains nothing). Arozarena and King are in `bidStrategy.skip`; Sale is in `qoCost.kept`.
- **The list since:** Sale 2y $14.74M (now; his QO's cost Kyle's, `qoCost.kept`), Laureano, Happ, Bohm (now), Bednar,
  Stowers and Luzardo 5y $13.57M (now, moved up from backup), at the prices Kyle approved. The seven cost $58.67M at the
  likely prices of the $61.93M ($85.01M at the walk-aways); Newcomb ($4.24M) and Chapman ($6.04M) stay backups, too
  dear for the $3.26M left.
- **How it was written:** `fa-mlb bids --write-plan ../leagues/baseball/offseason-moves.json --only "Michael
  King,Randy Arozarena"`. With `--only`, only the named players' rows change (Kyle's Dec 24 card "Merge it, keep the bid
  list": the others keep the prices he approved, where a full rerun would reprice every row); a named primary the run
  drops leaves the list, and the backups move up in order while the budget holds. `lateFrom` and the note stay.
  `bidStrategy.skip` keeps a player Kyle took off out of every later run; `bidStrategy.must` still refuses a plan
  without a player it names.

## A reliever for the room left (Jan 1 2027)
The spring plan's rerun on Justin's answer 4 of Dec 29 (a pitcher is an SP or an RP, never both: Nick Martinez counts
as an SP) left Bednar and Hall the only relievers on the 26-man, so two of the four daily relief slots go unused. The
bid run now reads the same answer (`bidStrategy.pitcherRoles`: Martinez fills SP slots only). On it the "Sale only"
list is worth 1,626 PAR, not 1,651 (Jacksonville 1,592), and $3.26M of the $61.93M is left. The best arms that fit:
Bryan Abreu 5y $2.58M (walk-away $3.36M, about 24 PAR), Bryan Baker and Kyle Hart about the same, Jordan Hicks a
little less; Chapman (about 56 PAR) costs $5.77M and does not fit.

- **Kyle's answer:** his card of Fri Jan 1 2027, 7:08 PM PST, **"Add Bryan Abreu"** on "Use the $3.26M left on
  Gwinnett's bid list for a cheap reliever?" (Abreu is on FODS's AAA free-agent list). He is the eighth of `must`, written
  with `--only "Bryan Abreu"` (a named player the list lacks joins after its primaries when he fits the budget). He opens
  on "answer": he is bid only to top a rival's bid, or at the plan's price from `lateFrom`. The eight cost $61.25M.

## Rivals with room (2027, under the line plus any 2026 overage)
Rebuilding teams hold the most room (Scranton $211M, Rochester $210M, Albuquerque $200M, Memphis $182M, Syracuse
$160M, Durham $160M) but bid less for veterans. The compete teams with room are **Oklahoma City ($191M)**, El Paso
($100M), Indianapolis ($100M), Salt Lake ($69M), Worcester ($56M) and Jacksonville ($38M, Gwinnett's NL East rival).
Louisville and Sugar Land have none; Round Rock $9M, Toledo $9M, Nashville $16M.

## Limits
- Rival rosters and payrolls are the Dec 10 read (Sunday reads refresh them); rival directions are the model's guess
  except where a team said so in Slack.
- Nearly every free agent fills some team's hole, so most targets count 20+ possible bidders at full value: the
  timing rests on scarcity, not on the bidder count. FODS's 2026 market was a late, thin one (107 bids, most with one
  bidder, the top at 50.4 points), so 0.62 is a guess for an offseason market; `bidStrategy.marketFactor` changes it.
- The walk-aways are Gwinnett's own fair values; Kyle's tap is still needed for the opening bid and for every raise.
- `lateFrom` (Feb 1) is a placeholder until Justin sets the league's 2027 dates.
- The QO cost is the 2024-25 CBA's table, which Justin calls out of date. If FODS or his rewrite names other picks,
  change `qualifyingOffer.signing.forfeits` and rerun with `--only` for the QO players. FODS may also cap bids at 5
  years until he lets them run 8 (his answer of Dec 29); the plan stays at 5 until FODS takes more.

## Rerun
`cd mlb && .venv/bin/fa-mlb bids --write-plan ../leagues/baseball/offseason-moves.json`, review the diff, run the
planner tests, commit. To change only some rows and keep the rest at the prices Kyle approved, add `--only "Name,Name"`
(a bid run prints each QO player's cost and says why one it did not take is out). The worker reads the plan file from its bundle, so a new plan goes live with **Deploy jobs**.
