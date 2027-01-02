# Gwinnett's 2027 trade deadline plan

Kyle, Dec 16 2026: "start building them all if you can" (the coordinator's list, item 3: "In-season trade deadline plan
for Gwinnett: buy and sell rules for the 2027 deadline, using the rival tracker"). Built on his standing calls: compete
for the NL East in 2027 (his card, Dec 10 2026), up to $20M over the 2027 tax line (his card, Dec 10 2026, 8:32 PM PST; raised to $30M over by his card of Dec 16 2026, 8:56 PM PST, "Go to $30M over ($274M)"),
asks the other GM can accept (Dec 6 and Dec 8 2026: "asking for too much", "way too much"), every pitch on his Approve
(his card, Dec 11 2026: "Slack DM as you"), nothing posted to the league.

What it is: each morning, from stored reads only (no Browserless unit), the plan says when the deadline is, whether
Gwinnett buys, holds or sells, how much money it can move, and which deals both teams should take. In the deal and
last-call phases the trade agent pitches the posture's list first, each a DM from Kyle only after his tap. A yes is his
to make on FODS.

## Where it lives

| Part | File |
| --- | --- |
| The rules, each with its source | `leagues/baseball/deadline-2027.json` |
| The planner (posture, offers, sections, push) | `packages/planner/src/mlb/deadline.ts` (`@fa/planner/mlb-deadline`) |
| The model's dynasty readings for the jobs | `fixtures/models/mlb-dynasty-2027.json` (`pnpm mlb:dynasty`, from `fa-mlb values`' tables) |
| FODS's standings reader | `packages/connectors/fods/src/baseball.ts` `parseBaseballStandings`, read by the desk March-October |
| The morning run | `apps/worker/src/lib/baseball-deadline.ts`, in the `baseball-rivals` task after the tracker |
| The trade agent's feed | `apps/worker/src/lib/baseball-trades.ts` `planBaseballPitches` (`withDeadlinePitches`) |
| The site | `/baseball/deadline` (linked from the Baseball page) |
| From a session | `pnpm baseball:deadline --rosters <file> [--desk <file>] [--standings <file>] [--payroll <$>] [--as-of YYYY-MM-DD]` |

## The deadline and its phases

The CBA (Trades): "The trade deadline occurs roughly two months before our regular season ends. Dates will be announced
at the beginning of each league year." FODS's 2026 calendar had **Wed Jul 15** (the day after the All-Star Game); MLB's
2027 schedule (statsapi `/seasons/2027`) has the season Mar 24 - Sep 26 and the All-Star Game Jul 13, so the working date
is **Wed Jul 14 2027**. FODS's 2027 calendar reads "No dates set for 2027 yet"; the desk reads it every morning and the
first "Trade Deadline" row for 2027 replaces the working date (one push says so).

| Phase | When (working dates) | What the plan does |
| --- | --- | --- |
| preview | until Opening Day | Gwinnett read with the bid plan's primaries signed and its money; Kyle's direction (buy) |
| early | Opening Day - 45 days before | lists only; no standings worth reading yet |
| scout | from May 30 | posture and lists each morning, no pitch |
| deal | from Jun 16 (28 days before) | the posture's list goes to the trade agent first |
| last call | from Jul 7 (the final week) | the same, one push for the week |
| closed / over | after the deadline / after Sep 26 | nothing |

After the deadline: the 28-man roster and the postseason 40-man about 30 days before the season ends (Aug 27 by the
working dates): a question for Justin.

## Buy, hold or sell

No fitted model (CLAUDE.md: a forecast layer needs its deep dive and backtest first): a plain luck rule on FODS's
standings. Over `left` games a gap moves by luck about `sqrt(left / 2)` games (two teams' coin flips). For each team, the
nearest way in is the division or the last wildcard (3 division winners and 3 wildcards a league, the CBA):

- **buy** when that gap is within 1 luck-width;
- **sell** when the gap is beyond 2 luck-widths on every route and 75 or fewer games are left;
- **hold** between (no rental bought, nobody sold; the trade finder's own offers only), and before 50 games.

Other teams get the same rule in season (buyer, seller, between); before the standings count, their direction (the
finder's reading, the rival tracker's) or their projected rank (1-10 buy, 21-30 sell). A tie counts half a win. **FODS's
2026 standings counted 858 matchups as 15 wins, 15 losses and the rest ties**: a table with more ties than decided games
is read as no race, and Kyle's direction stands (the plan says so).

The model's lineup strength is shown beside the race, never used for the posture.

## Money

- The CBA pays salaries per game: a player traded with 40% of the season left moves 40% of his salary. "You will only
  be charged to increase your payroll", no refund for decreasing.
- Kyle's ceiling: the $244M line + $30M = **$274M** (his card of Dec 16 2026, 8:56 PM PST; $20M before); never at or past $40M over (the CBA: the first pick moves back 10).
- **With the bid plan signed, Gwinnett reaches the deadline at $273.3M: $677K of room** (the bid list of Jan 1 2027,
  $61.25M of primaries, and the $9.2M of tenders; $537K with the Dec 16 list, $1.2M with the $264M list, $87K with the
  first plan). So every buy sends back about the salary it takes on. The search tries Gwinnett's 25 best-value pieces plus the 8 salaried ones that cost it least to send
  (salary of at least $0.5M left).
- No salary dumps: Gwinnett never sends a player whose seasons after 2027 the partner reads as a cost (Cole's and
  Semien's deals stay). The salary that goes back is this season's.

With no Total Payroll on the roster read, the plan says so and makes no offers that day, buy or sell (audit B-55): a
missing payroll is never read as room.

## The deals

Every reading is the model's (`fa-mlb values`, the model of Dec 24 2026, `docs/BASEBALL-MODEL-V5.md`: $157,683 a point of PAR, `value.pricePerPar`; the direction weights compete
1.0/0.6/0.35/0.2/0.1, retool 0.7/0.8/0.7/0.5/0.3, rebuild 0.3/0.6/0.9/1.0/0.8):

- **The rest of 2027** counts the lineup PAR a deal adds or costs over the games left, at the team's weight for this
  season (Gwinnett buying: 1.0; Gwinnett selling: 0.3, the season is lost). Salary for the rest of 2027 is a budget,
  not a value.
- **After 2027**: the model's dynasty reading less its 2027 part; a prospect at the prospect board's value times its
  direction's mean weight on 2029-2031 (compete 0.22, retool 0.5, rebuild 0.9: the build's reading, not a study).
- **Buy**: a seller's player (any) or an in-between team's rental who adds at least 12 PAR to Gwinnett's best lineup over
  a full season, for one or two of Gwinnett's pieces; the package read exactly must still add 12. Rentals first.
- **Sell**: a rental, or a player 31 or older with at most one season left, to a buyer who gains at least 12, for one or
  two of its young players (26 or younger, or a prospect); nothing signed past 2027 goes to an NL East team.
- **Realism** (the trade finder's, round 2): both gain at least $1M by their own readings and the partner 10% of what it
  gives; the partner gets at least 80% of the talent it sends (salary aside, years under control only); no more than
  $10M apart on a neutral reading (the CBA reverses a lopsided trade); of the packages that pass, the one that splits the
  gain most evenly.
- **Never offered**: Gwinnett's six best by the compete reading (a rental never counts), anyone 26 or younger with three
  seasons of control worth $5M to a retooling team, the farm's top three, and anyone Kyle names (`core.named`) or keeps (`offseason-2027.json`'s keep list, the trade agent's own: audit B-14). Another
  team's core is its young players and farm's best, and a buyer's best six too.
- Each offer says what Gwinnett's roster must open (a 26-man or 40-man spot: the CBA reverses a trade over the limits)
  and whether the player would otherwise help a division buyer.
- **A pitcher is an SP or an RP, never both** (the commissioner, Slack DM to Kyle, Dec 29 2026, answer 4): a pitcher the
  bid run's `bidStrategy.pitcherRoles` names (Nick Martinez: SP) fills only his role's slots in every team's lineup here
  (`withPitcherRoles`, read from `offseason-2027.json` by the job and the preview alike; since Jan 1 2027 the jobs'
  shared values read, `lib/baseball-report.ts` `mlbValues`, applies it for every page: the rival tracker, the report
  and the bid watch too). FODS still lists eight other
  rostered pitchers as RP,SP; they keep both until the league sets their role. His PAR stays the model's; only his slot
  changes.
- Regular picks never move (the CBA); ISBP and a 50% salary cover are Kyle's to add by hand. A cover holds for the
  current season only, never later years (Justin's answer 9, Dec 29 2026): at the deadline it could touch only the rest
  of 2027, and a player's later seasons always move in full.

## The trade agent

In deal and last call, the posture's list (buy or sell; none on hold) goes ahead of the finder's sheet
(`withDeadlinePitches`): same picker, same caps (two a day, one talk a team, owners from `trade-agent.json`), each on
Kyle's Approve. A stale finder sheet stops only its own offers. The push says the offer came from "the deadline
plan", and its why line (`pitchWhy`, PR #254) gives the rest-of-season lineup points, the 2027 salary change and, for the
other GM, the value by their own reading and the talent they get over the talent they send (`partnerTalentRatio`, the
realism floor's reading). `fills2027` stays empty: a deadline offer is read on the whole lineup, not one position.

## Pushes

One when the plan starts ("Gwinnett deadline plan is on"), then only when FODS sets or moves the deadline, a phase
from scout on begins, the posture changes in season, or a new best pitch leads in deal or last call. Group `intel`, kind
`baseball-deadline`, path `/baseball/deadline`.

## Keeping it right

- After the model's values change: `pnpm mlb:values` and `pnpm mlb:dynasty`, commit both, deploy. Until the model reruns,
  a player signed this winter is read with no years after 2027 (his new deal is not in the readings).
- The first season's standings: check the desk's `standings` on Opening Day week (ties, the W-L-T columns).
- Questions for Justin (in the plan and the rules file): the 2027 deadline date; whether the per-game rule also sets the
  luxury-tax count; the 28-man and postseason 40-man date. All three are still open: his Dec 29 answers did not take
  them up, and the 2027 calendar he posted Dec 30 lists no trade deadline (the working date stands).
- AAA is moving to one SP slot a day and a rotation (Justin's answer 4; his tutorial is to come). The lineup here still
  counts six starters over a season (`strength.ts` `SP_SLOTS`): when the tutorial says how the rotation counts, the
  value files and the bid list are rerun, then this plan.

## First reads (Jan 2 2027, Dec 10 rosters, payroll $202,873,067 + the bid plan)

On the model of Dec 24 2026 (`fixtures/models/mlb-dynasty-2027.json` and `mlb-values-2027.json` from `values-2027-rule`,
$157,683 per PAR; rebuilt Jan 2 to check, unchanged) and the bid list of Jan 1 2027 (Kyle's cards "Sale only", 5:53 PM
PST, and "Add Bryan Abreu", 7:08 PM PST: Sale, Bohm and Luzardo bid now; Laureano, Happ, Bednar, Stowers and Abreu as
answers; Newcomb and Chapman backups), with Nick Martinez held to SP: deadline Wed Jul 14 (working); scout May 30, deal
Jun 16, last call Jul 7; buy (Kyle's direction); $273.3M with the plan, $677K under the $274M ceiling. On paper
Gwinnett 1,650 lineup PAR with the plan (1,667 with Martinez free to relieve), Jacksonville 1,592. Three buys, each
about even on salary or less:
1. Norfolk's Jo Adell (rental) for Wilfredo Lara + Joe Musgrove: +19 lineup PAR over the rest of the season, payroll
   down $4.8M.
2. Iowa's Lars Nootbaar (rental) for Alexander Albertus + Joe Musgrove: +11, payroll down $5.6M.
3. Syracuse's Ryan Gusto (a reliever signed past 2027) for Wilfredo Lara + Jared Young: +6, payroll even. He comes back
   because Martinez no longer fills a relief slot.

With Arozarena off the list, three outfielders sign (Laureano, Happ, Stowers) and the outfield rentals add enough again.
If it came to selling: Chris Sale to El Paso for Melvin Hernandez + Harrison Bodendorf (prospects). Earlier reads: the
Dec 16 list on the Dec 24 model ($537K of room) had one buy, Gusto, and the same Sale sale; values v3 (Dec 21) had Avinson
Pinto and Sebastian Gongora in them; the $264M list on v3 had Adell and Nootbaar ($1.2M of room); the Marcel-era values
and the first bid plan had Rasmussen, Contreras and Rutschman. The lists change with every roster read; in July they will
be read on July's rosters and standings.
