# Gwinnett's money beyond 2027

Kyle, Wed Dec 16 2026, 7:14 PM PST, in the project chat: "lets do all of them. take your time and build them correct",
to the coordinator's list whose item 4 is "Plan money beyond 2027. Map the payroll for 2028 to 2031, with extensions,
when to dump salary and how much tax room is left." Built on his standing calls: compete for the NL East in 2027 (his
card, Dec 10 2026), his 2027 ceiling over the tax line (the line plus `offseason-2027.json` budget.overMax, read at
each run: $20M over, $264M, from his card of Dec 10 2026, 8:32 PM PST; $30M over, $274M, from his card of Dec 16 2026,
8:56 PM PST, once the PR that sets it merges), the Woodruff restructure (his card, Dec 11 2026), the bid list and tender
list in force (`leagues/baseball/offseason-moves.json`).

What it is: the payroll 2027-2031 season by season against the tax line, and the money moves that shape it (when to
dump salary, which extensions, which restructure), each with its date. Nothing here is a move: a release, an extension
or a restructure is Kyle's to make on FODS.

## Where it lives

| Part | File |
| --- | --- |
| The inputs, each with its source | `leagues/baseball/money-plan.json` (lines, control, release rule, questions; the ceiling from `offseason-2027.json` budget.overMax) |
| The model | `mlb/src/fa_mlb/payroll.py`, `cd mlb && .venv/bin/fa-mlb money [--write-fixture ../fixtures/models/mlb-money-2027.json]` |
| Its tables | `/mnt/project-files/mlb-money/` (years, book, releases, extensions, restructures, strength, calendar, rivals, summary) |
| The plan for the jobs | `fixtures/models/mlb-money-2027.json` (rerun with `--write-fixture` and commit when an input changes) |
| The morning read | `packages/planner/src/mlb/money.ts` (`@fa/planner/mlb-money`), `apps/worker/src/lib/baseball-money.ts`, in the `baseball-rivals` task after the deadline plan |
| The site | `/baseball/money` (linked from the Baseball page) |
| Tests | `mlb/tests/test_payroll.py`, `packages/planner/test/mlb-money.test.ts` |

## The plan on Dec 17 2026 (values v3: playing time v1, pitcher and hitter rates v1, replacement levels from 2025-26 as they happened, $158,018 a point; FODS's read Dec 16 6:42 PM PST)

| Season | As it stands | With the plan's moves | Room under $244M | Owners' line | Players' line | Gwinnett PAR (rank, NL East) |
| --- | --- | --- | --- | --- | --- | --- |
| 2027 | $262.8M | $253.8M | -$9.8M ($10.2M under Kyle's $264M) | $244M | $244M | 1,591 (5th, 1st; Jacksonville 1,580) |
| 2028 | $248.5M | $229.8M | $14.2M | $13.0M | $65.9M | 1,328 (6th, 1st; Jacksonville 1,243) |
| 2029 | $111.4M | $115.5M | $128.5M | $142.1M | $199.2M | 885 (13th, 2nd; Jacksonville 1,103) |
| 2030 | $121.0M | $138.2M | $105.8M | $119.6M | $193.8M | 816 (4th, 1st; Jacksonville 780) |
| 2031 | $116.9M | $104.0M | $140.0M | $154.1M | $241.6M | 548 (6th, 2nd; Jacksonville 602) |

"As it stands" = FODS's Total Payroll + the bid list's primaries at their AAV + the tender list (2027) and the control
years the plan keeps. "With the plan's moves" adds the three releases, Marte's and Holliday's extensions.

What it says:
1. **2027 is over the line, as Kyle chose.** The bid list and tenders put it at $262.8M, $1.2M under Kyle's ceiling.
   It is Gwinnett's second straight season over (2026 was), so repeat-offender rates; real dollars stay small ($110-121
   of buy-in and tax), the other costs are $1M of international pool money (and the first pick back 10 slots past $40M
   over, which the ceiling rules out).
2. **2028 needs the releases.** As it stands it is $248.5M, $4.5M over: a third straight season over, $9.0M of tax at
   third-offense rates. With the three releases it is $229.8M, $14.2M under. Staying under all of 2028 resets the
   repeat-offender count (the CBA: "If a team goes a full season without crossing the tax threshold, they are
   no longer considered a repeat offender"), so a later season over is a first offense again.
3. **2029 is the reload.** Marte ($15.2M), Semien ($37.5M), Cole ($36M), Webb ($18M) and Sale ($15.1M) all come off
   after 2028: payroll falls to about $115M with Marte extended, $128.5M of room. Gwinnett slips to 2nd in the NL East
   (885 PAR vs Jacksonville's 1,103): that winter's room buys the gap back.
4. **The line after 2027 is not set.** AAA's runs a year behind MLB's and MLB's 2027-31 deal is not made (lockout since
   Dec 2 2026). The owners' proposal ($258.2M cap from 2028, $1M minimum) barely moves Gwinnett's room; the players'
   ($300M in 2027 rising $15M a year, $1.5M minimum) would add about $50-100M a season. Neither changes a move.

## When to dump salary

Rule (the build's pick, `money-plan.json` dump): for each guaranteed contract, what a release in each league year saves
(the CBA: "The current season is 75% guaranteed, while future seasons are only 50% guaranteed", so a quarter of that
season and half of each later one) against the production it gives up (the values model's dollars; seasons past 2031
carried from 2031 by age). On the plan when the best league year nets $2M or more AND gives up at most a quarter of what
it saves: a release never trades real production for room.

| Release | By | Saves | Gives up | Dead money left |
| --- | --- | --- | --- | --- |
| Brandon Woodruff | Sat Dec 11 2027 | $68.9M (2027 $3.6M, 2028-30 $14.5M each, 2031 $21.8M) | $13.2M | $76.2M over 2027-31 |
| Nestor Cortes | Sat Dec 11 2027 | $27.3M (2027 $2.1M, then $4.2M a season to 2033) | $3.7M | $31.5M over 2027-33 |
| Jesse Winker | Sat Dec 11 2027 | $3.25M (2027 only) | $170K | $9.75M in 2027 |

- **The date** is the day before FODS rolls into the next league year (it rolled into 2027 on Sat Dec 12 2026 at 2:25
  AM PT): after it, the next season is charged 75%, not 50% (Woodruff: $7.25M more of 2028).
- **The 2027 part counts only before 2027's next bill.** The CBA bills "on the first day of the league year, after
  acquiring players via free agency, after acquiring players via trade, and after the draft" and "You will not be issued
  a refund for decreasing your payroll amount during the season." Released before the bids land, the three cut 2027's
  billed payroll by $8.98M (room under the ceiling $1.2M → $10.2M, which the deadline plan's buys could use); released
  after, they save only 2028 and later (Winker then saves nothing). A question for Justin (below).
- **Waivers** run 48 hours; a team that claims him "assumes the full contract", which saves all of it.
- Woodruff is 34, unsigned in real life since he declined his mutual option, and the CBA does not void a contract if he
  retires ("You DO NOT get to void a contract if a player retires"). His 2028-31 money ($130.6M) is the biggest drag on
  the plan; the restructure Kyle approved Dec 11 moved $14.5M of 2027 into 2031, which raised 2031's dead money too.
- Not on the plan: Cole saves $27.0M released by Dec 11 2027 but gives up $23.0M of production (85%); Peterson ($14.5M
  to 2032) saves $25.4M released after 2029 but gives up $22.2M; Musgrove nets $1.4M; Semien, Stephenson, Webb,
  Cronenworth, Marte and the rest give up more than they save. A trade
  that covers up to 50% (the CBA's Trades) moves more of the current season than a release, but only if a partner wants
  him: the trade agent's job.

## Extensions

The CBA: two a year, offseason only, at least one year left, not team-control or arbitration players (an arbitration
player once his final arbitration year is decided), 150% of the highest paid year, up to 8 added years. FODS's own
calculator (3-year WAR x a base rate x a length decay) can price far lower: which applies is a question for Justin
already; the plan counts the CBA's price and shows FODS's break-even WAR beside.

Length (the build's pick): up to 8 added seasons when he is under 30 the first added season, else the life-like caps the
planner uses for free agents (3 at 33-35, 2 at 36+). Seasons past 2031 are worth the 2031 value carried forward: the
same at 29 or younger, 10% less a year at 30-33, 20% less from 34. The plan takes the length with the most surplus
(a lost season floored at half its AAV), and the latest window (the same price, a season more to watch him).

| Extension | Winter | Adds | AAV | Surplus on the model |
| --- | --- | --- | --- | --- |
| Ketel Marte | 2028 (Dec 2027 - Opening Day 2028) | 2029-2030 | $22.8M (150% of $15.2M) | $4.6M |
| Jackson Holliday | 2029 (once his 2029 arbitration salary is set) | 2030-2036 | about $13.1M (150% of an estimated $8.71M) | $28.5M |

Marte's third added season (2031, at 36) is worth less than $22.8M on the model, so the plan stops at two.

Holliday: FODS labels him ARB1-ARB3 for 2027-2029 and a free agent in 2030, a year ahead of real life (he is not in MLB
Trade Rumors' 2027 arbitration class), so the plan prices 2028 as a first arbitration year and 2029 as a second
(`money-plan.json` control.realLife). His real 2029 salary sets the price; the estimate is the values model's share.

## Restructures

The CBA: one a year, offseason only, up to 50% of one year's salary moved to another year of the same contract as a
lump sum, once per contract (Woodruff's and Cole's are used). The plan restructures only to bring a season from 2028
on under the line without putting another over: none is needed. If every bid lands at its walk-away instead (2027
$282.3M, $18.3M past Kyle's ceiling), 2028 runs $14.3M over even with the releases, and the 2028 winter's one
restructure (Arozarena's, $7.74M of 2028 into 2029) brings it only to $6.5M over: then a control year let go or a
salary traded would have to close the rest.

## Control years

2027 follows the tender list in force. Later years: kept when his value that season covers the cost (team control = the
minimum; arbitration = the values model's share of his value, ARB1 30%, ARB2 45%, ARB3 60%, never below the year before
or the minimum); team control also kept for the depth the tender list keeps. Let go once, gone. Holliday, Roupp,
Hall, Sogard, Nunez, Blanco, Young, Loftin and Mangum carry on (2028: ten kept for $15.9M; 2029: nine for $19.6M);
Pages goes after 2027, Lange after 2028.

## Questions for Justin (`money-plan.json` questions)

1. Our 2028 line and minimum: MLB's 2027 numbers won't exist until the lockout ends, and MLB's owners want a cap with a
   floor from 2028. What will ours be, and would we copy a cap or a floor?
2. A release after the season ends but before FODS rolls over: is the 75% charged to the season just played and only
   50% to the next one?
3. A release before the free-agent signings land: is the bill after free agency on the lower payroll, and does a
   release after that bill save nothing for 2027?
4. Can an arbitration player like Holliday be extended once his last arbitration year is set, at 150% of that salary?
5. Over in 2027 (second straight) and under all of 2028: a first-time payer again in 2029?

## Each morning (the jobs)

`buildMoneyPlan` (pure) reads the desk's newest read of Gwinnett's roster: FODS's Total Payroll row each season, plus the
bid list's signings not on the roster yet (by FODS id or name), plus the control years the plan keeps that FODS shows no
salary for (a tendered salary FODS shows is in its total); then the plan's moves not made yet (a release counts as made
once he is off the roster). Room under each reading (with that reading's own minimum), Kyle's 2027 ceiling (taken
at each run from `offseason-2027.json`, the file every job reads it from, over the model's copy), the offense
a season over would be. One push at most (group intel, kind `baseball-money`, `/baseball/money`, notice id
`baseball-money-<day>`): the first build a summary; then a release coming due (30 and 7 days), a release made, a
signing landing, a season crossing the line, 2027 past the ceiling, FODS's later payroll moving $1M or more.

## Rerun the model when

The bid list or the tender list changes (`fa-mlb bids --write-plan`, the spring thread's tender list), a signing lands or
a primary is lost, a trade or a release changes Gwinnett's contracts (update `money-plan.json` gwinnettRead: the
check stops the run when Gwinnett's guaranteed money differs from FODS's Total Payroll by more than $1), the values model
changes, the commissioner answers a question, or MLB's deal sets the line:
`cd mlb && .venv/bin/fa-mlb money --write-fixture ../fixtures/models/mlb-money-2027.json`, commit, deploy.

## Limits

- The values model runs to 2031; later seasons are carried by age. Arbitration salaries are estimates until MLB Trade
  Rumors publishes each class.
- Strength counts only players under contract: every team falls after 2028 as contracts end, so read the gap and the
  room, not the totals. The 2029 market is unknown; at the 2026 market's price ($98K a point on values v3) $128.5M of
  room buys far more than the 218-point gap to Jacksonville.
- The plan never trades: salary moved by trade is the trade agent's (each pitch on Kyle's Approve) and the deadline plan's.
