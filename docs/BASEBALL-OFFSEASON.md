# Gwinnett's 2027 offseason and contract planner (AAA on FODS)

Kyle, Dec 10 2026, on the project chat's list: "start with 3 then work your way down. do deep dives on each one of
these". Item 3 was "Offseason and contract planner. Who to keep, extend or cut, and how to use the $26.6M of room."
His direction, the same evening (his card, 8:11 PM PST): **"Compete for the NL East"** in 2027. The planner is built for
compete; retool and rebuild stay in the tables for comparison. The write-up for Kyle is a Claude doc (linked from
`docs/HANDOFF.md`). **Nothing here is a move**: every call is Kyle's, made on FODS himself.

## Run

```bash
cd mlb && .venv/bin/fa-mlb offseason            # --variant rule|observed, --out DIR (default /mnt/project-files/mlb-offseason/)
```

About 25 s with a warm cache. It computes the player values (`report.compute`, the projection thread's model), then
`offseason.build` and `offseason.write`. League data stays out of git: the tables go to `/mnt/project-files/mlb-offseason/`.

## Inputs, each with its source

`leagues/baseball/offseason-2027.json`: the tax line and minimum salary, FODS's buy-in ($0.40 per $1M up to the line)
and the CBA's luxury-tax bands and repeat-offender rates, the release and outright rules (FODS's DFA dialog), team
control, the real-life arbitration projections (MLB Trade Rumors, Oct 2 2026) and non-tenders (Nov 20 2026), the
qualifying offer ($23.15M, AP Nov 2 2026) and who is eligible, the free-agent bid multipliers and auction rules, the
life-like length caps, the 2026 market (FODS bid history, `/mnt/project-files/mlb-offseason/aaa-mlb-bids-2026.csv`),
the extension calculator (read off a FODS player page), the restructure form, the divisions, the direction. Where FODS
and the CBA disagree, or a rule is unclear, the file says so in an `openQuestion` and the planner shows both readings.

## The pieces (`mlb/src/fa_mlb/`)

- `money.py`: buy-in, tax by band and offense (it reproduces FODS's 2026 bill for Gwinnett, $107.94), room, the
  offense streak.
- `league.py`: each team's best daily lineup (C, 1B, 2B, SS, 3B, 3 OF, UT, 6 SP, 4 RP) by points above replacement,
  assigned exactly (the Hungarian method); what a player adds to a team; all 30 teams' 2027 strength.
- `offseason.py`:
  1. **Room**: FODS's 2027 payroll leaves the 26 team-control and arbitration players at $0 until tendered.
  2. **Tender calls**: keep a player when his 2027 value beats his cost or his later controlled years are worth it;
     a near-minimum depth tender only when he is one of the 26 the active roster needs. Real-life figures first:
     a player non-tendered in real life is "match or decline".
  3. **Free agents**: every pending free agent and the best unrostered players. Bid points = years x AAV x a
     multiplier (1 year 2.0x ... 5 years 1.2x). The market's bid is the most points a team paying `factor` x the
     player's league value can offer at a life-like length; the planner prices the AAV that tops it by a point at each
     length, and the **walk-away** (the AAV where every salary year is paid for, a dead year floored at the 50% release
     cost). FODS's auctions are open, so Kyle sees the price; the walk-away is the most to go to.
  4. **The plan**: greedy by score per dollar of 2027 room, re-priced against Gwinnett's lineup after each signing.
     The score counts 2027 salary as free inside the room (unused room only saves $0.40 a $1M) and every later salary
     at par. Three budgets (under the line; with the one restructure; restructure plus up to $20M over) and two
     markets (1.0 = a team paying full value; 0.6 = how the 2026 market bid).
  5. **Qualifying offers**, 6. **extensions** (the break-even 3-year WAR for FODS's calculator, and the CBA's 150%
     rule), 7. **the restructure** (every legal move of 50% of a year), 8. **releases** (under both readings of
     which season is current), 9. **the 40-man**, 10. **money** by season for each plan (real dollars and the CBA's
     other penalties: $1M of the international pool when over, the first pick back 10 slots at $40M+ over).

## What it found (Dec 11 2026 run, rule reading)

- Room: $26.63M on FODS, **$20.55M after $6.08M of tenders** (Holliday, Hall, Roupp, Sogard, Nunez, Loftin at about
  the minimum, Blanco $1.4M). Decline McKinstry, Houck, Stewart, McArthur, Wright, K. Thompson; non-tender 11
  team-control players; Gil and Raley (non-tendered in real life): match only a cheap real deal. 18 40-man spots open.
- Gwinnett's 2027 lineup today: 967 points above replacement, **18th of 30, 8th in the NL, 2nd in the NL East**
  (Jacksonville 1,244; Lehigh Valley 746, Syracuse 658, Rochester 166). Holes: 3B, all three OF, a 6th SP, RP.
- The lever: **restructure Cole, $18M from 2027 into 2028** (no real cost; 2028 has $62M of room) = $38.5M of 2027 room.
- Compete plans (full market): under the line, Arozarena only, 2nd in the division; with the restructure,
  Arozarena + Newcomb + Bednar + Laureano, 1,191, still 2nd, 6th NL; restructure + up to $20M over adds Happ and
  Ward, 1,309, **1st in the NL East**, about $25 more real money and $1M off the international pool. At the 2026
  market's prices the restructure alone reaches 1st (Arozarena, Happ, Bednar, Luzardo).
- Releases: Woodruff (5 years, $145M owed) and Musgrove ($20M expiring) cost more to keep than they add, but a release
  saves only 25-50% of a season: the trade finder comes first.
- Muncy: QO only if FODS counts him eligible (FODS did not track 2026). Marte: extension break-even ~12.6-14.1 3-year
  WAR on FODS's calculator; positive under the CBA's 150% rule.

## Rerun on the audit's code (Mon Dec 21 2026, PST)

On values v3 and the Dec 10 rosters, after the audit (H-02: the allowance over the line is `budget.overMax`, $30M since
Kyle's card of Dec 16; B-65: the restructure in exact dollars). Only the plans "restructure, up to $20M over" (the
label stays; trades.py finds the plan by it) moved; every other table is the same. Compete, full market: Bednar,
Arozarena, Luzardo, Happ, Bauers, $273.9M, 1,487 PAR (9th, 5th in the NL, 2nd in the NL East); at the 2026 market's
prices (0.6): Bednar, Arozarena, Luzardo, Happ, Stowers, King, Bohm, Newcomb, $270.8M, 1,687 PAR (4th, 1st in the NL
East).

Two of its inputs are older than Kyle's decisions, so **the bid list and the money plan are the numbers in force**
(`docs/BASEBALL-FA-BIDS.md`, `docs/BASEBALL-MONEY.md`): the planner still restructures Cole ($18M 2027 into 2028),
though Cole was restructured once already and Gwinnett's one restructure went to Woodruff (Kyle's card of Dec 11, on
FODS since Dec 16: "Restructures 1/1"), and it makes its own tender calls ($13.36M; Kyle's list is $9.2M). Its 2027
budget comes out close by chance ($61.3M against the bid list's $61.9M under $274M); its 2028-31 payrolls do not.

## Questions for Justin (in the Claude doc)
Which season is "current" for a release or restructure now (75% of 2026 or of 2027); can a restructure move money
into 2026; FODS's extension calculator or the CBA's 150%; team options in bid points; whether the 1-5 year calculator
caps bids though the CBA allows 8; TC salary for 2027; Muncy's and Dubon's QO eligibility.
