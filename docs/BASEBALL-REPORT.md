# The weekly Gwinnett report

Kyle, Dec 11 2026, on the project chat's list of Gwinnett builds (the offseason autopilot, the trade agent, the lineups
autopilot and this report): "all of them if you can". The report is a Sunday summary for the Gwinnett Stripers (AAA on
FODS): the NL East race, money against the 2027 tax line, the farm, the open moves and the league's week. It is built
like the Hawks' weekly GM report (`docs/ARCHITECTURE.md` → the weekly GM report): one short push, a line a section, and
the whole report on a page. It **reads only** what the jobs stored and decides nothing: every move is Kyle's own, on FODS.

## When it runs
- Sundays at **6:00 PM Pacific**, a delayed `baseball-report` run that the 4 AM `daily-planner` books
  (`baseballReportBooking`, the same time as the Hawks' report, keyed `baseball-report|<date>`). No schedule of its
  own, no Browserless unit, no new secret, no migration.
- That morning's GM desk read (after 8 AM PT) also reads **all 30 AAA rosters**: the desk's roster day moved from Monday
  to Sunday for this report (`leagues/baseball/desk.json` `rostersWeekday` 0), so the race and the farm use same-day
  rosters. Gwinnett's own roster is read every morning, and the report uses the newer of the two. A team whose roster
  page failed that morning (the desk's `missed`; Lehigh Valley's answered 404 on Dec 13) keeps its roster from the read
  before, and the race says so, so the ranks stay out of 30 and the division whole (a team the desk itself carried,
  `carriedFrom`, is named the same way).
- Each division team is known by its FODS team id too (`leagues/baseball/report.json` `teamIds`), so a team FODS
  renames keeps its division and its week's change: Scranton's RailRiders became the Highlanders by Dec 27 2026.
- By hand: Trigger.dev → Tasks → `baseball-report` → Test (empty payload) builds it now.

## What it says
`@fa/planner` `mlb/weekly-report.ts` `buildGwinnettReport`, five sections, each with one push line:

1. **NL East race.** In the offseason it is the model's projected lineup strength (`mlb/strength.ts`): the points above
   replacement (PAR) of each team's best daily lineup (C, 1B, 2B, SS, 3B, three OF, UT; six SP, the active roster's cap;
   four RP), the slots filled by an exact assignment; a pitcher the offseason plan's `bidStrategy.pitcherRoles` names
   (Nick Martinez: SP, Justin's answer 4 of Dec 29 2026: an SP or an RP, never both) fills only his role's slots
   (`strength.ts` `withPitcherRoles`, applied where the jobs read the values: `lib/baseball-report.ts` `mlbValues`). It
   is the offseason planner's own number (`mlb/src/fa_mlb/league.py` `best_lineup`): on the Dec 10 rosters this copy
   gives every team within 0.3 PAR of the planner's table (Gwinnett 967.3, 18th; Jacksonville 1,243.4, 9th). It lists
   the division in order with each team's rank of 30 and its change since the last roster read, Gwinnett's gap to the
   leader, its NL rank and the playoff line by projection (the CBA's six per league: three division winners, then three
   wild cards), the lineup's thin spots (a starting slot under 15 PAR, or none above replacement), and who joined or
   left each NL East roster with what he is worth at his best slot (players signed for 2027 only: a contract that ended
   at FODS's rollover is in the league's week, not a loss).
2. **Money: 2027 against the tax line.** FODS's own 2027 payroll and line (Gwinnett's roster page, read each morning),
   the change over the week, Kyle's ceiling (the line plus $30M: his card of Dec 16 2026, 8:56 PM PST, "Go to $30M over ($274M)", raising
   Dec 10's "Up to $20M over if needed"), the real dollars at this payroll and at the ceiling (FODS's buy-in of $0.40 per $1M up to the line, plus
   the CBA's luxury tax by band; Gwinnett paid tax in 2026, so a 2027 over is a second straight season at the
   repeat-offender rates), the CBA's penalties for going over, 2028's commitments, and each NL East rival's room under
   the line.
3. **Farm and prospects.** The prospect board's values (`fa-mlb prospects`) of the players on each roster: Gwinnett's
   total, rank of 30 and top five, the prospects in or out since the last read, and the NL East farms.
4. **Open moves.** What waits on Kyle's Approve in the ledger for the baseball league and what settled in the week
   (none until the autopilot acts for the league), Gwinnett's leading free-agent bids, each offseason window that lists
   a Gwinnett player or changed in the week, the league dates in the next 45 days, and the week's DMs and posts about
   him in the league's Slack.
5. **AAA this week.** The transaction log's last seven days: the count, every trade, Gwinnett's moves and the NL East
   rivals' moves; the trade block and what the NL East is shopping.

A part with nothing on record says so ("no projection this week: …") rather than guessing. The settings are in
`leagues/baseball/report.json` (divisions, playoff format, the money rules with their sources, the 45 days, the thin
line); the team and league come from `leagues/baseball/desk.json`.

## The player values
The model runs in Python (`mlb/`, the thread "Build the baseball projection model"). `pnpm mlb:values`
(`tools/build-mlb-values.ts`) turns three of its tables (`values-2027-rule-league.csv`, its summary and
`prospects-2026-league.csv`, from the project's files by default) into `fixtures/models/mlb-values-2027.json`, which the
jobs ship with. It reads the prospect board's own `summary.json` beside its CSV and refuses a board priced apart from
the values run (audit BUG-023: the Dec 24 file carried the Dec 17 board at $158,018 a point against $157,683, fixed by a
rebuild on Dec 28 2026; `--allow-price-gap` writes it anyway, said), and keeps both prices in the file (`prices`). It
also says when the money plan's file is priced apart (BUG-072). Per player:
- each rostered player by FODS id: eligibility, a hitter's projected points and games (his PAR at any slot is points −
  games × the slot's replacement rate, the model's formula), a pitcher's PAR, a two-way player's PAR at UT, the 2027
  value, the prospect board's value, level and club;
- players on no AAA roster at the model's run (free agents with PAR, prospects worth $1M or more) by name, so a signing
  after the run counts at once; a name two of them share is left out, and a player rostered at the run is never
  matched by name;
- the replacement rates.

Rerun it, and commit the file, whenever the model's values or the prospect board change. The report names the
values' date. A player the file does not know counts as replacement (0 PAR).

## What it stores and shows
- `baseball-weekly-report` snapshot (league null, period key the Sunday): the sections, the push and the numbers
  (every team's strength and farm, the payroll and line) for the site.
- The push: titled "Gwinnett Stripers weekly report, <date>", group `report`, kind `baseball-report`, opens
  `/baseball/report`; it rings like the Hawks' report (asked for by Kyle; 6 PM is outside the quiet hours). The
  inbox row's id is the week's, so a retry sends nothing twice.
- The site: `/baseball/report`, linked from the Baseball page and the Hawks' `/report`.

## Not yet
- In season, the race should lead with the AAA standings. The desk does not read FODS's standings page yet; add that
  read before opening day, and the race section takes the standings first and keeps the projection for the rest of
  the season.
- The offseason plan's own projection (the planner's "plan in force" total, Python only) is not in the report.
