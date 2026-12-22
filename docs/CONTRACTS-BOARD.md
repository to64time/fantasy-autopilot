# The contracts board (Contracts & Development)

Built Oct 28 2026 on Kyle's pick "A" (docs/HAWKS-FRONT-OFFICE.md, Agent 6). Every Hawks contract with its call, its
next decision and date, against the league's going rate and the 2029-30 starter line; the reminders before each
deadline. **Nothing on it is a move**: every extension, option, QO, renouncement and trade is Kyle's to make, through the
player's agent where the CBA says so, and to post on WordPress (CLAUDE.md; the charter's "Operations drafts, Kyle posts").

## Kyle's choices (Oct 28 2026, multiple choice; `leagues/hawks/front-office.json`)
1. **Compete season 2029-30** (the charter's "three years from now"). A **keeper** is projected at or above the starter
   line that season; a player below it is sold (or developed, on a rookie deal).
2. **The league's going rate**: dollars per point of value across all 30 teams, from FODS's Rosters page and the
   nightly league map; until that page is read, no rate (not a stand-in from his own roster).
3. **An expiring vet below the line: sell by the trade deadline (Jan 15: the commissioner's announcement of Dec 1 2026, as the CBA says; Kyle, Dec 1: "Plan for Jan 15"; it was Fantrax's Dec 31 from Nov 19 until then)**; the trade ideas lead with him; if unsold,
   let him expire and renounce his cap hold in the offseason for room.
4. **Reminders: push + to-do**, 14 and 3 days before each deadline.

## What each part reads and how (all rules, none fitted)
- **Contracts**: FODS's latest My Team read (`fods-my-team`), every unit. A contract's **type** comes from FODS's
  colours: a QO year with the CBA's 2nd-round salaries ($2.00M / $2.25M / $2.75M TO / $3.50M, Pg. 11) is a 2nd-round
  deal; any other QO year is a 1st-round rookie-scale deal; no QO is a standard contract; FODS's two-way unit is a
  two-way. The deal runs through its last salaried season that is not a cap hold or a QO; what follows is a UFA (a
  cap-hold year: Bird rights) or an RFA (a QO year). **A declined rookie option** (Dec 22 2026): FODS then shows the
  deal ending with a cap hold and no QO year, as a standard one would, so front-office.json
  `offseason.declinedRookieOptions` names it (Nikola Topic: his 2027-28 option declined Nov 25 2026) and the board reads
  it as a rookie deal (`boardKind`): no Dec 31 extension (a rookie deal is extended only in the offseason, Pg. 11), a
  keeper re-signed with Bird rights in the offseason, one below the line sold by the deadline like any expiring deal.
- **Decisions** (CBA Pg. 8-11):
  - standard and 2nd-round deals: an extension only in the final season, from the offseason's start to **Dec 31** (Kyle, Dec 6 2026; the CBA says "to January 1st"; the calendar's `final-year-extensions`)
    (`final-year-extensions` in `leagues/hawks/calendar.json`); after it he is a UFA with Bird rights. Whether a
    2nd-round deal's final season is its option year or its QO year is **unclear** (read as the option year; ask the
    commissioner).
  - rookie scale: extension only in the offseason after year 3 (accepting the year-4 option and the QO early) or after
    year 4 (accepting the QO), from the offseason's start to the season's.
  - team options: **a first-round rookie-scale option is dated by the commissioner's ruling** (#league-announcements,
    Nov 16 2026; ruleset `cap.rookieOptionsDue`, provision `rookie-option-deadline`): next season's option is accepted
    or declined on FODS (My Team, exercise or decline) by **Nov 30 in 2026-27** (the 2027-28 options) and **Oct 25** every
    season after; left undecided it is accepted (`rookieOptionDue`). Other team options (2nd-round and standard deals):
    in the offseason before that season (the CBA gives no date). A declined option keeps Bird rights and leaves a cap
    hold until renounced. Player options: the agent's.
  - QOs: by the date the league announces on Slack (undated); they keep the right to match.
- **Values**: this season's pace (rest-of-season points per remaining team game × 82, `@fa/planner` ros) and the
  dynasty curve's later seasons (A2 aging / S1 draft slot, docs/NBA-DYNASTY.md), on the 82-game scale. Matched to FODS
  by name (`nbaNameKey`); a name matching two players, or none, gets no value and no call.
- **Starter line**: the value of the (6 × teams read)th-best player in the compete season across tonight's league map
  (180 with all 30 teams: 2 G, 2 F, C, FLEX each).
- **Going rate**: least squares of this season's salary on this season's pace over every **standard** main-roster
  contract in the league with a value (rookie, 2nd-round and two-way deals are set by the CBA, not the market); none
  under 30 contracts or without a rising line; a price is held inside the fit's lowest and highest salary. "Worth" on
  the board is this season's value at that rate (next season's for an extension). While FODS's Rosters parser is
  unverified, the rate says so.
- **The call** (in this order): two-way (no call); no value or no line → no call, with why; **keeper** (at or above the
  line); **extend** (a keeper in the final season of a standard or 2nd-round deal: by Dec 31, or re-sign with Bird rights);
  below the line: **develop** (a rookie deal), **sell by the deadline** (a standard deal ending this season; Kyle's
  default), **sell-high** (a standard deal past this season: it fades or ends before 2029-30). A starter-level player
  whose deal ends before 2029-30 is a keeper to extend, not a sell-high (Kyle confirmed, Oct 28 2026: "A"). The sale's
  date is the calendar's `trade-deadline` entry (Jan 15, the commissioner's; the separate `cba-trade-deadline` entry is gone since Dec 1 2026),
  in the card and the header alike, never a date in the code. **After a date passes the call follows it** (audit
  BUG-178 / BUG-221): after the trade deadline an unsold vet's call is **let expire** (and he leaves the sell list);
  after Dec 31 a keeper whose deal ends this season is a **keeper** to re-sign with Bird rights (the extension window
  closed).
- **Next season's books**: next season's salaries by kind (under contract, team options, cap holds, QOs) for the
  main roster (and a two-way's third-year cap hold, which counts against the cap, CBA Pg. 3), checked against FODS's own total for the active unit (they agreed to the dollar on the Oct 20 page:
  $206,235,374), and the room under this season's lines if every hold is renounced (next season's lines are not
  announced); the G-League unit apart (ruleset provision g-league-salaries).

## Where it runs
- `@fa/planner` `nba/contracts.ts` (`contractBoard`, `contractKind`, `goingRate`, `rateSamples`, `starterLine`;
  subpath `@fa/planner/nba-contracts` for the site). Tests on the Oct 20 page: `packages/planner/test/nba-contracts.test.ts`.
- The worker (`apps/worker/src/lib/hawks-contracts.ts`): `refreshContractBoard` saves a `hawks-contracts` snapshot
  inside the nightly league sweep (tonight's values; its **sell list** goes to `leagueIdeas`, which keeps each team's
  best idea selling one beyond the three and lists those first, `sells` on the idea) and after every salary read (the
  newest league map's values, else the newest plan's). No FODS read, no board.
- **Reminders** (`contractReminders`, at the start of each Hawks plan run, 9 AM PT first): from 14 days before a
  deadline, one by-hand `contract` row per decision (`alerted`: Done / Skip on the to-do; actor
  `operations:contracts`) and one push opening the Cap tab; from 3 days before, one more push for the rows still open
  (a "3-day reminder" ledger note makes it once); after the date, open rows expire; a row whose player left the
  deadline's list (traded, extended, the call changed) is cancelled. The deadlines: Dec 31 (final-year extensions; Jan 1 until Kyle's Dec 6 2026: every
  final-season standard or 2nd-round deal), Jan 15 (the trade deadline, the commissioner's announcement of Dec 1 2026: every sell)
  and **the rookie-scale options' day** (a calendar entry whose id starts `rookie-team-options`: Nov 30 2026, every
  first-round option due that day, one row each: "Decide <name>'s <season> team option ($) by Nov 30 on FODS; left
  undecided it is accepted"). Later seasons' Oct 25 shows on each card; it reminds once that season's calendar lists it.
- The site: the Cap tab's board (`components/ContractsBoard.tsx`, `lib/contracts.ts`), "Trade ideas with him" →
  the League tab's **Gives** filter (`fgive`: a player or "a player to sell"), the `sells` tag on an idea.

## Real-NBA contract news (Nov 22 2026; Kyle: "start on the real-NBA contract news")
A real team's move changes what a league contract is worth (OKC declined Topic's real 2027-28 option on Nov 1 while
his league option was still open), so each card shows the contract moves Fantrax reported for him.
- **Source:** the news line Fantrax puts on each player of a roster read (`@fa/connector-fantrax` `fantraxNews`: icon
  types 8 / 9 / 14, "Oct 20, 11:47 AM: The Bulls exercised Essengue's team..."), already kept on every archived
  `fantrax-roster` read (Kyle's plan and executor reads, opponents, trade partners). No new source, no new request.
- **Read:** `archivedFantraxNews` (the worker, one SQL query over the last 180 days of reads, `NBA_NEWS_DAYS`), then
  `@fa/planner` `contractNewsFromReads`: each note once, dated from Fantrax's stamp, newest first;
  `classifyContractNote` keeps option declined / exercised (or "option" when the line is cut before the verb), waived,
  two-way, extension, overseas, signed (a waiver claim, an Exhibit 10 too) and traded, and leaves out injuries, games
  and G-League assignments. Checked on every contract-worded line in the archive (Oct 23-Nov 22 2026).
- **Shown:** the card's `nbaNews` (at most three), "Real NBA, Oct 20: The Bulls exercised Essengue's team..." under the
  player on the Cap tab; a declined option, a waiver or a move overseas in the warning colour. No value, call or
  reminder reads it.
- **Pushed: bad news only** (Kyle, Nov 22 2026): at each Hawks plan run, right after its Fantrax read is archived,
  `nbaNewsPushes` sends one push (group `intel`, kind `nba-contract-news`, opening the Cap tab) for each line on his
  roster that reports a declined option, a waiver or a move overseas, once per line (`hawks-nba-news-pushed`); a line
  dated more than 3 days back is marked without a push, and a push that fails is tried at the next read.
- **What Fantrax cannot see:** one line per player, cut short, and only the newest: a note replaced between two reads
  is missed, and a move Fantrax never posts is not there. **Topic's declined option is one**: his line stayed on an
  injury note from Oct 27 to Nov 3. ESPN's fantasy feed (`apis/fantasy/v2/games/fba/news/players`) did not have it
  either (checked Nov 22).
- **ESPN's headline news, nightly** (Kyle, Nov 22 2026: "Check ESPN first", then "Add ESPN nightly"): ESPN's athlete
  overview (`SOURCES.espnNbaAthleteOverview`, `@fa/ingest` `parseEspnAthleteNews`) carries ESPN's own news desk's
  items with full headline and description: it had **"Thunder decline option for oft-injured ex-lottery pick Nikola
  Topic"** (Nov 1, 6:34 PM PT). The nightly league sweep reads it for each of Kyle's players with an ESPN id
  (`resolveNbaIds`: the crosswalk, then unique names) in **one Browserless connection** (`fetchJsonsInBrowser`, about 1-2
  units a night), saves `espn-athlete-news` (each player's items or his error), and pushes its bad news through the
  same once-only list. `contractNewsFromEspn` keeps an item only when it names the player (his last name in the
  headline or description) and its headline (else description) reads as a contract move; the board merges ESPN's with
  Fantrax's (`mergeContractNews`), "(ESPN)" and the story's link on the card.

## Next summer
The 2027 offseason plan (Kyle, Nov 23 2026) builds on the board's cards: each contract's 2027-28 call and what it
leaves under the lines, the 2027 picks' rookie salaries and the league's free-agent class (`docs/OFFSEASON-PLANNER.md`).

## Known limits
- The first FODS read in the cloud was Fri Oct 30 2026, 10:13 PM PT: the board has run in production since.
- **The league rate comes from the cap tables** (Nov 22 2026). FODS's Rosters page (its League Index) shows each
  player's salary for this season only, without the contract type, so rookie-scale and 2nd-round deals cannot be left
  out there. Every team's cap table (`fods-cap-tables`, once a month) shows each contract's years and kind; its reader
  was checked on the real pages of Nov 21 2026 (`parseCapTablePage`), and with at least 20 tables that check out the
  rate is fit on their standard contracts (the Hawks' from My Team) against tonight's values. A cap table cuts each
  cell down to the $0.1M (a salary is up to $99,999 under), and it is up to a month old: a player traded since is
  matched to no value on his old team and left out. Without the tables, the Rosters page's old rule stands (no rate).
- The rate is a straight line on this season's value: early in a season the pace is mostly the projection's prior.
- Extension prices are the agents' (CBA Pg. 11-12): the board gives the going rate, never an ask.
