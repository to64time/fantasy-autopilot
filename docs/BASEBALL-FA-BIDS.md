# Gwinnett's free-agent bids (who to bid on, how much, and when)

Kyle, Dec 16 2026, on the project chat's card of four baseball builds: "lets start all of these". This build is the
free-agent bid strategy: time and price Gwinnett's bids on the 2027 free agents, weighed against the other 29 teams'
payroll room, inside his budget (his card of Dec 10 2026: "Up to $20M over if needed", a **$264M ceiling**). It writes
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
  $55.05M before those four).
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

## When
- **now**: Gwinnett's walk-away tops every rival's full most, or the player is **scarce** (fewer than two other free
  agents at his slots add 60% of what he adds to Gwinnett). An opening bid starts FODS's 48-hour clock; if nobody
  answers, he signs at the opening price.
- **answer**: rivals could reach the walk-away and there are substitutes. A rival that signs one of them fills its own
  hole and bids less for the rest, so Gwinnett waits, answers another team's bid a point over it (up to the
  walk-away), and opens at the plan's price from **`lateFrom` (Feb 1 2027)** if nobody bids. A waiting primary keeps
  its price in the budget.

## The plan (Dec 16 2026: Kyle's Sale swap, refit for his four depth tenders)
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
its walk-away, which the budget stops: a bid waits when it would pass $264M. With them Gwinnett's best 2027 lineup goes
from 967 to 1,429 points above replacement: **5th of 30, 3rd in the NL, 1st in the NL East** (from 18th, 8th and 2nd).
**Kyle's swap** (his card, Dec 16 1:01 PM PST, "Swap Sale in for Luzardo"): the model's own pick was Luzardo (29, five
years); Sale (38, two years) costs the same, adds more in 2027 and is Jacksonville's best buy, and his walk-away (88.7
points) is past what Jacksonville can bid for two years by the rival tracker's count (69). **The refit** (Kyle's card
"Tender all four", 1:32 PM PST, $3.12M less room): Bohm and Okert gave way to Hernandez and Civale (the Sale plan with
Bohm came to $54.96M, $3.0M past the new ceiling; 1,453 PAR then). The Dec 11 plan (Arozarena 5y $18.27M, Newcomb,
Happ $14.62M, Bednar, Ward) priced every target at full value and came to $267.2M with tenders, over the ceiling.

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

## Rerun
`cd mlb && .venv/bin/fa-mlb bids --write-plan ../leagues/baseball/offseason-moves.json`, review the diff, run the
planner tests, commit. The worker reads the plan file from its bundle, so a new plan goes live with **Deploy jobs**.
