# Gwinnett's money beyond 2027

Kyle, Wed Dec 16 2026, 7:14 PM PST, in the project chat: "lets do all of them. take your time and build them correct",
to the coordinator's list whose item 4 is "Plan money beyond 2027. Map the payroll for 2028 to 2031, with extensions,
when to dump salary and how much tax room is left." Built on his standing calls: compete for the NL East in 2027 (his
card, Dec 10 2026), his 2027 ceiling over the tax line (the line plus `offseason-2027.json` budget.overMax, read at
each run: $20M over, $264M, from his card of Dec 10 2026, 8:32 PM PST; $30M over, $274M, from his card of Dec 16 2026,
8:56 PM PST, in force since PR #270 merged Mon Dec 21 2026), the Woodruff restructure (his card, Dec 11 2026), the bid list and tender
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
| Its inputs | the summary and the fixture record the run's playing time, rate models, later aging and replacement source as the values summary does (`report.model_inputs`; the fixture's `source` and `inputs`), so two runs priced apart show which input differed (audit BUG-072). The Dec 24 fixture predates this: its $157,555 against the values run's $157,683 (0.08%) has no recorded cause until `fa-mlb money --write-fixture` runs again on the data, and `pnpm mlb:values` says so each time |

## The plan on Jan 1 2027 (the $274M bid list with Kyle's "Sale only" of Jan 1, PR 327: Arozarena and King off, Luzardo a primary, $58.67M of AAV; the baseball model's batches 1 and 2: aging by stat-by-stat curves after 2027, `mlb/models/aging-v1.json`, Double-A lines and playing time `pt-aa-v1`, $157,555 a point; FODS's payroll read Dec 16 6:42 PM PST, unchanged since; extensions priced by FODS's calculator, Justin's answer of Dec 29)

| Season | As it stands | With the plan's moves | Room under $244M | Owners' line | Players' line | Gwinnett PAR (rank, NL East) |
| --- | --- | --- | --- | --- | --- | --- |
| 2027 | $270.7M | $261.8M | -$17.8M ($12.2M under Kyle's $274M) | $244M | $244M | 1,640 (5th, 1st; Jacksonville 1,592) |
| 2028 | $256.3M | $237.6M | $6.4M | $5.2M | $59.5M | 1,254 (6th, 1st; Jacksonville 1,233) |
| 2029 | $117.2M | $98.5M | $145.5M | $161.3M | $216.7M | 648 (17th, 2nd; Jacksonville 1,063) |
| 2030 | $124.4M | $111.4M | $132.6M | $146.8M | $217.1M | 548 (12th, 2nd; Jacksonville 771) |
| 2031 | $122.9M | $103.4M | $140.6M | $154.8M | $242.4M | 423 (10th, 2nd; Jacksonville 647) |

"As it stands" = FODS's Total Payroll + the bid list's primaries at their AAV + the tender list (2027) and the control
years the plan keeps. "With the plan's moves" adds the three releases and the extensions of Holliday and Sogard (both
unconfirmed: see Extensions). Cole's minus $18M in 2029 is real (Justin, Dec 29 2026: an old restructure moved it into
2026), so 2029 counts it as FODS does.

What it says:
1. **2027 is over the line, as Kyle chose.** The bid list and tenders put it at $270.7M, $3.3M under Kyle's ceiling
   ($12.2M under if the three releases come before 2027's bill after free agency). It is Gwinnett's second straight
   season over (2026 was), so repeat-offender rates; real dollars stay small ($120-132 of buy-in and tax), the other costs are $1M of international pool money (and the first pick back 10 slots past $40M
   over, which the ceiling rules out).
2. **2028 needs the releases.** As it stands it is $256.3M, $12.3M over: a third straight season over, about $25 of
   tax at third-offense rates ($2 per $1M over) and the international pool cut. With the three releases it is $237.6M,
   $6.4M under: little slack (a $6.4M raise, a control year kept or a signing costing more than its AAV puts it back
   over), and only $5.2M under on the owners' line. Staying under all of 2028 resets the
   repeat-offender count (the CBA: "If a team goes a full season without crossing the tax threshold, they are
   no longer considered a repeat offender"), so a later season over is a first offense again.
3. **2029 is the reload, and it has to be.** Marte ($15.2M), Semien ($37.5M), Cole ($36M), Webb ($18M) and Sale
   ($14.74M) all come off after 2028: payroll falls to about $98M, $145.5M of room. On the aging curves the roster
   still under contract ages fast: 648 PAR in 2029 (17th, 2nd in the NL East, 414 behind Jacksonville), 548 in 2030 and
   423 in 2031 (2B and SP holes). 2028 is close already (1,254 vs Jacksonville's 1,233). That winter's room buys the
   gap back; the plan does not spend it.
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
| Brandon Woodruff | Sat Dec 11 2027 | $68.9M (2027 $3.6M, 2028-30 $14.5M each, 2031 $21.8M) | $10.0M | $76.2M over 2027-31 |
| Nestor Cortes | Sat Dec 11 2027 | $27.3M (2027 $2.1M, then $4.2M a season to 2033) | $1.4M | $31.5M over 2027-33 |
| Jesse Winker | Sat Dec 11 2027 | $3.25M (2027 only) | $90K | $9.75M in 2027 |

**Kyle's call waits on Justin** (Dec 21 2026, 5:27 PM PST, in the project chat after the releases card: "i dont wnat to
do anythign yet lets wait to hear from justin"): nobody is released; the plan keeps the three as its suggestion until
Justin answers the billing question (question 3 below).

- **The date** is the day before FODS rolls into the next league year (it rolled into 2027 on Sat Dec 12 2026 at 2:25
  AM PT): after it, the next season is charged 75%, not 50% (Woodruff: $7.25M more of 2028).
- **The 2027 part counts only before 2027's next bill.** The CBA bills "on the first day of the league year, after
  acquiring players via free agency, after acquiring players via trade, and after the draft" and "You will not be issued
  a refund for decreasing your payroll amount during the season." Released before the bids land, the three cut 2027's
  billed payroll by $8.98M (room under the ceiling $3.3M → $12.2M, which the deadline plan's buys could use); released
  after, they save only 2028 and later (Winker then saves nothing). A question for Justin (below).
- **Waivers** run 48 hours; a team that claims him "assumes the full contract", which saves all of it.
- Woodruff is 34, unsigned in real life since he declined his mutual option, and the CBA does not void a contract if he
  retires ("You DO NOT get to void a contract if a player retires"). His 2028-31 money ($130.6M) is the biggest drag on
  the plan; the restructure Kyle approved Dec 11 moved $14.5M of 2027 into 2031, which raised 2031's dead money too.
- Not on the plan: Peterson ($14.5M to 2032) saves $32.6M released by Dec 11 2028 but gives up $17.0M (52%); Cole saves
  $27.0M released by Dec 11 2027 but gives up $19.5M (72%); Stephenson nets $2.7M after 2030 but gives up 78%; Semien
  and Musgrove net under $2M; Cronenworth, Webb, Marte and the rest give up more than they save. A trade beats a
  release when a partner takes him: the salary Gwinnett covers (up to 50%, the CBA's Trades) holds for the current
  season only, never later years (Justin, Dec 29 2026), so a trade moves every later season whole, where a release
  still pays half. Finding that partner is the trade agent's job.

## Extensions

The CBA: two a year, offseason only, at least one year left, not team-control or arbitration players (an arbitration
player once his final arbitration year is decided), up to 8 added years. **The price is FODS's calculator**, not the
CBA's 150% of the highest paid year: Justin's answer of Tue Dec 29 2026 (question 7; the CBA is out of date and he will
rewrite it). The calculator (`offseason-2027.json` extension.fods): a 3-year WAR total x a rate for his role ($2.84M a
WAR for hitters, $3.38M for starters, $5.01M for relievers) x a discount for length (1.0 for one year down to 0.667 for
seven or eight), at least $760K. Hitters count Baseball-Reference oWAR over their last three seasons with 400+ PA (one
such season x3, two x1.5); pitchers FanGraphs WAR. Extensions are open now, to Tue Mar 23 2027 (the AAA calendar).

How the plan prices it (`money-plan.json` extension):
- Each offseason from now to his contract's last, the price at his 3-year WAR then. Plate appearances and innings are
  MLB's own (statsapi.mlb.com, read Jan 1 2027); WAR is entered by hand, with its source, only where a page shows it
  (neither site is read by a script). A winter whose three seasons are not all played yet is not priced, and so is a
  winter whose WAR is not entered: the row then shows the most 3-year WAR at which it would still pay, and counts
  nothing.
- The length with the most surplus (a lost season floored at half its AAV), the priced winter worth most (ties to the
  latest), two a winter at most, on the plan when worth $1M or more.
- **A team-control or arbitration player is marked unconfirmed:** whether FODS lets him be extended, and from when, is
  question 4 below (Justin has not answered it). The plan counts his added seasons after his last control year, as the
  CBA reads.

Length (the build's pick): up to 8 added seasons when he is under 30 the first added season, else the life-like caps the
planner uses for free agents (3 at 33-35, 2 at 36+). Seasons past 2031 are worth the 2031 value carried forward: the
same at 29 or younger, 10% less a year at 30-33, 20% less from 34.

| Extension | Winter | Adds | AAV | Surplus on the model | Pays while his 3-year WAR is at most |
| --- | --- | --- | --- | --- | --- |
| Jackson Holliday (unconfirmed) | now (2027 offseason, to Mar 23) | 2030-2037 | $5.67M (2025's 1.0 WAR x 3) | $100.0M | 9.9 |
| Nick Sogard (unconfirmed) | now | 2031-2033 | $760K (no season of 400+ PA, so FODS's minimum) | $1.5M | 0.4 |

Holliday: 2025 is his only 2024-26 season of 400+ PA (649; 208 in 2024, 354 in 2026), so FODS counts it three times.
Baseball-Reference shows 1.0 WAR for it (ESPN's stats page), FanGraphs 1.3; the plan uses the 1.0 as a stand-in for the
oWAR FODS asks for. It pays up to a 3-year total of 9.9, so his 2025 oWAR would have to be above 3.3 to change the call.
At the CBA's price it was the 2029 winter at about $14.4M ($31.4M of surplus). Waiting is the risk on FODS's price: if
he hits, 2027-28 put real WAR into the 2029 winter's count and the price climbs. If FODS started his extension right away
instead of after 2029, 2027 would carry $5.67M in place of his $780K: about $266.7M with the releases' 2027 part, but
$275.6M without it, $1.6M past Kyle's $274M.

Not priced (no WAR entered), with the most 3-year WAR at which each would pay: Marte 7.8 for 2029 (400+ PA all three years;
ESPN's Baseball-Reference table shows a 4.4 season and FanGraphs 2.5 for his down 2026: off, as at the CBA's price
since the aging curves), Webb 2.1 (about
3.1 in 2026 alone: off), Semien 1.2, Cole 0.8, Cronenworth, Roupp and Musgrove 0.7, Stephenson 0.5, Nunez and Hall 0.4. The
rest (Lukes, Schneemann, Peterson, Martinez, Alexander) do not pay even at FODS's minimum. A regular's three years clear
those marks; Nunez (2026 his only season of 400+ PA, x3) and Hall (a reliever's innings) are the two a number could
still flip.

Holliday: FODS labels him ARB1-ARB3 for 2027-2029 and a free agent in 2030, a year ahead of real life (he is not in MLB
Trade Rumors' 2027 arbitration class), so the plan prices 2028 as a first arbitration year and 2029 as a second
(`money-plan.json` control.realLife).

## Restructures

The CBA: one a year, offseason only, up to 50% of one year's salary moved to another year of the same contract as a
lump sum, once per contract (Woodruff's and Cole's are used). The plan restructures only to bring a season from 2028
on under the line without putting another over: none is needed. If every bid lands at its walk-away instead (2027
$288.1M with the releases' 2027 part, $14.1M past Kyle's ceiling and over $40M past the line, which moves the first pick
back 10 slots), 2028 runs $20.0M over even with the releases, and the 2028 winter's one restructure (Luzardo's, $9.1M of
2028 into 2029) brings it only to $10.9M over: then control years let go or salary traded would have to close the rest.
The bid list's walk-aways are a ceiling on each bid, not the expected price ($58.67M likely).

## Control years

2027 follows the tender list in force. Later years: kept when his value that season covers the cost (team control = the
minimum; arbitration = the values model's share of his value, ARB1 30%, ARB2 45%, ARB3 60%, never below the year before
or the minimum); team control also kept for the depth the tender list keeps. Let go once, gone. 2028: ten kept for
$15.8M (Pages goes after 2027); 2029: seven for $17.1M (Blanco, Lange and Mangum go); 2030: four for $6.3M (Loftin and
Young go); 2031: two for $2.7M.

## Questions for Justin (`money-plan.json` questions)

Sent to Justin in a Slack DM on Mon Dec 21 2026, 5:20 PM PST (Kyle pressed Send on the questions card). His answers of
Dec 29 covered the earlier questions (1-13: extensions priced by FODS's calculator, Cole's credit real, trade coverage
for the current season only, fees about $100 at Gwinnett's payroll, in line with the plan's buy-in), not these five.

1. Our 2028 line and minimum: MLB's 2027 numbers won't exist until the lockout ends, and MLB's owners want a cap with a
   floor from 2028. What will ours be, and would we copy a cap or a floor?
2. A release after the season ends but before FODS rolls over: is the 75% charged to the season just played and only
   50% to the next one?
3. A release before the free-agent signings land: is the bill after free agency on the lower payroll, and does a
   release after that bill save nothing for 2027?
4. Can a team-control or arbitration player like Holliday be extended, and from when? (The price is FODS's calculator.)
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
changes, the commissioner answers a question (answer 4 of Dec 29 2026: `payroll.build` holds each pitcher
`bidStrategy.pitcherRoles` names to his one role, `league.apply_pitcher_roles`, since Jan 1 2027; the fixture of Jan 2
predates it, so its PAR counts Martinez relieving until the next rerun), or MLB's deal sets the line:
`cd mlb && .venv/bin/fa-mlb money --write-fixture ../fixtures/models/mlb-money-2027.json`, commit, deploy.

## Limits

- The values model runs to 2031; later seasons are carried by age. Arbitration salaries are estimates until MLB Trade
  Rumors publishes each class.
- Strength counts only players under contract: every team falls after 2028 as contracts end, so read the gap and the
  room, not the totals. The 2029 market is unknown; at the 2026 market's price ($98K a point) $142.8M of room buys
  about 1,460 points, more than the 439-point gap to Jacksonville.
- The plan never trades: salary moved by trade is the trade agent's (each pitch on Kyle's Approve) and the deadline plan's.
