# The Hawks' 2027 offseason planner (Contracts & Development, Capologist)

Built Nov 23 2026 on Kyle's picks (multiple choice; `docs/DECISIONS.md` Nov 23): all four parts (my books and
decisions, my 2027 draft picks, the 2027 free-agent class, trades vs next summer), next season's lines both flat and
grown 7%, shown on the Cap tab under the contracts board with a line in the app's front office. **Nothing on it is a
move**: every option, QO, renouncement, re-signing, signing and trade is Kyle's to make and post on WordPress, through
the player's agent where the CBA says so (CLAUDE.md; the charter's "Operations drafts, Kyle posts").

## What it reads (no new source, no new read)
- **Kyle's contracts:** FODS's latest My Team read (`fods-my-team`; its cap table's rows when My Team does not check
  out, Nov 23 2026), every unit, with FODS's colours for each season's kind (option, QO, cap hold). A cap table cuts
  each amount down to the $0.1M (up to $99,999 under): then **FODS's books take FODS's own exact 2027-28 total** for the
  active unit (My Team's Total row, else the table's Year Total when no dead money is owed that season), and a note says
  how far under the plan and most room may be; without that total, the note gives the bound ($99,999 an amount; audit
  BUG-221).
- **The contracts board** (`hawks-contracts`): each card's kind, values by season, keeper flag against the 2029-30
  starter line, worth at the league's going rate, and the going rate itself (`docs/CONTRACTS-BOARD.md`).
- **The league map** (`hawks-league`): the Hawks' picks (Fantrax), each pick's original team and that team's rank
  today, and every team's players' values.
- **Every team's cap table** (`fods-cap-tables`, monthly): the league's contracts by season, for the free-agent class
  and the rookie scale.
- **The ruleset's cap block** (`leagues/hawks/ruleset.v1.json`, CBA Pg. 1) and **FODS's MLE and BAE** (My Team).

## The rules (each with its page; what the CBA leaves open is said, never guessed)
- **Next season** is 2027-28. Its cap lines are not announced: the plan measures room against **this season's lines**
  and against **lines grown 7%**, both labelled as assumptions (the league's lines are the NBA's; the NBA's CBA caps
  growth at 10% a season).
- **Each contract's 2027-28 status** from FODS: under contract; team option; player option (the player's call, counted);
  cap hold (a UFA: his last salary stays on the books until re-signed or renounced, CBA Pg. 8); qualifying offer (an
  RFA, Pg. 8-9); nothing (gone).
- **The call** (rules, in this order): a choice Kyle already made (`front-office.json` `offseason.decided`) stands; a team
  option is exercised for a keeper or when his worth next season at the going rate is at least the option, else
  declined (a rookie deal without a rate: exercised, cheap control), **except a first-round rookie option past its due
  date** (`rookieOptionDue`, the commissioner's ruling: Nov 30 2026 for the 2027-28 options): left undecided it was
  accepted, so it is counted as exercised in every scenario, most room included (audit BUG-180); a cap hold is
  **re-signed with Bird rights** for a
  keeper (priced at his worth: the agent sets the real price) and **renounced** otherwise (renouncing ends Bird rights,
  Pg. 8); a QO is **made** for a keeper and not made otherwise; guaranteed salary is kept (selling is a trade: the
  board's sell calls stay on the board). The G-League unit is shown apart (outside FODS's payroll, ruleset provision
  `g-league-salaries`). A **two-way** contract stays in the list but is off the payroll (cost 0, in no scenario), except
  its third-year cap hold, which counts against the cap (CBA Pg. 3) and is planned like any hold; the board's
  next-season books count the same hold (audit BUG-171).
- **Three scenarios:** FODS's books as listed (every hold, option and QO), **the plan** (the calls above) and **most room**
  (every team option still open declined, every hold renounced, no QOs: the most cap room, giving up every Bird right).
- **Draft picks:** the Hawks' 2027 picks from the league map; a pick's projected slot is its original team's place in
  today's standings, worst first (31 − rank in round 1; the lottery is not modelled). A 1st-rounder's 2027-28 salary is
  the league's own rookie scale at that slot: the 2026 first-round class's 2026-27 salaries from every team's cap table
  (rookie-scale deals whose QO season is 2030-31), highest first (CBA Pg. 11: the real scale at 120%), grown with the
  lines in the grown case. A 2nd-rounder is $2.00M (Pg. 11). Whether an unsigned pick holds cap room is unclear (draftees
  may be signed over the cap, Pg. 7): room is shown before the picks and the payroll after them.
- **Exceptions** by band after the picks: no MLE within apron #2; the taxpayer MLE in the tax or apron #1 (amount not in
  FODS: unknown); else the full MLE (FODS's this season, grown with the lines); the BAE when not used this season and
  below apron #1 (every other season, Pg. 7-9).
- **The free-agent class:** every other team's main-roster contract whose 2027-28 is a cap hold (UFA, his team holds
  Bird rights) or a QO (RFA, his team may match within 48 hours, Pg. 8-9), matched by name to the league map's values;
  his price is his worth next season at the going rate; **fits** when that price is under the plan's room (flat lines),
  else under the MLE, else not. Sorted by next season's value. A class from fewer teams than the league has (a
  partial league map, a cap table missing) says so in the notes, with both counts (audit BUG-233).
- **Trades vs next summer:** each trade idea already carries the salary it adds in each season (`salaryBySeason`,
  committed: options in, holds and QOs out); the League tab and the Brainstorm show its 2027-28 dollars and the plan's
  cap room after it.

## Where it runs
- `@fa/planner` `nba/offseason.ts` (`offseasonPlan`, `rookieScale`, `grownCap`, `roomAfterTrade`; subpath
  `@fa/planner/nba-offseason` for the site). Tests: `packages/planner/test/nba-offseason.test.ts`.
- The worker builds it with the contracts board (`refreshContractBoard`) and saves `hawks-offseason`.
- The site: the Cap tab's "2027 offseason" section (`components/OffseasonPlan.tsx`), the app's front office line, the
  2027-28 line on League-tab and Brainstorm ideas.

## Summer 2027 in order (build F; Kyle, Dec 5 2026)
Kyle's four answers (`docs/DECISIONS.md`, Dec 5): **"Graded by window"**, **"End by 2028-29"**, **"Switch per player"**,
**"Cap tab + pushes"**.
- **Every use of next summer's room is graded as trades are** (`@fa/planner` `nba/summer.ts` `summerUses`, nightly in
  the league sweep, saved as `hawks-summer`): his values over 2026-31 weighted 0.5 / 0.7 / 0.9 / 1.0 / 1.0, lineup-
  weighted as the brainstorm does (`seasonDeltas`), after the salary at the going rate (the contracts board's fit),
  this season left out (nothing changes on the books before the summer). Three kinds:
  - **A contract taken for picks** (absorb): an overpaid contract (next season's salary above his worth at the going
    rate) of at least $2M on another team that ends by 2028-29 (Kyle's limit: 2029-30, the compete season, keeps its
    room), with up to two of the team's picks from 2028 on (a 2027 pick is drafted before the summer's trades; firsts
    only as many as a team here has paid to move a player, see the realism check below), never a pick its Stepien
    check needs. The best version for Kyle where the other team comes out even or better: their side
    is his value by their timeline, the picks by the league's pick decay and the salary they shed at the same rate.
    The league fee it saves them next season is shown (their committed salary against this season's lines).
  - **A free agent** (a contract ending this season, on another team), signed as the league signs them (Dec 8 2026,
    ruleset `cap.contracts`, the league office tab and CBA Pg. 9-10): year 1 at his worth at the going rate on next
    season's value (since Dec 22 2026 the larger of that and what the league pays players of his value, see below), held to his max (25% / 30% / 35% of the soft cap by tenure: ESPN's seasons when given, else his age
    less 20) and raised to his minimum, then four seasons with 5% raises of year 1 (two from age 38; he walks after),
    his re-sign-or-walk choice gone (he would be signed). Before Dec 8 each season was priced at his worth that season,
    so only the going rate's base was left and every free agent graded the same (-5.39 a game on Dec 7); a fixed deal
    makes a riser cheap later and a decliner dear. Each carries **"gains up to"** (`SummerUse.most`): the most year 1,
    same raises and length, at which he still gains (for the agent talk), and an **RFA** mark with his QO
    (`SummerUse.restricted`, from the offseason plan's `restricted`: his team may match an offer sheet within 48
    hours, which runs four seasons at most, Pg. 9).
  - **One of Kyle's holds re-signed**: at his agent's quote when recorded, else priced as a free agent's contract.
  - **One of Kyle's holds signed and traded** (Kyle, Dec 5 2026: "Checker + summer plan"; CBA Pg. 5-6): at the same
    re-sign price, to the team that gives the most of its picks (up to two from 2028 on, at most two firsts,
    Stepien-checked) while coming out even by its timeline after his salary, among the teams that take him into their
    room next summer and end below apron #1 (their committed books next season against this season's lines). Graded
    against him walking; nothing comes back to Kyle's books. A partner that sends salary back is checked on the Trades
    page (the checker's sign-and-trade fields).
- **The realism check** (Dec 22 2026; Kyle's "ok lets start getting it all done" on a list that said the plan "still
  assumes teams will dump stars like Jokic on you"). Until then the room went to two star dumps (Jokic from Houston,
  $57.7M, and Murray from Sacramento, $36.3M, each with two firsts). The cause: the going rate is a straight line
  (r² 0.34 on Dec 22) that prices stars under what this league pays them (a 2,451-point player: $35.3M on the line,
  $43.6M paid), so every max star read as overpaid and his team as gaining by shedding him with picks; yet in the
  league's 12 trades this season every first bought a better player, and no team paid any pick to move a player. Now
  (`SummerUses.realism`, a note on the Cap tab):
  - an absorb is never a player worth at least the market's line for a first on his next two seasons (`marketLine`:
    the least a first has bought here, Isaiah Joe 1,078 on Dec 22), nor one a first has bought here (Ja Morant):
    his team would sell him (`realism.stars`);
  - only from a team **over the luxury tax line** next season on its committed books (`SUMMER_DUMP_LINE`, this season's
    lines): under it, moving a contract saves a few dollars of fee (Houston: $27 for Jokic), no reason to pay picks
    (`realism.noReason`);
  - its firsts are capped at the most a team here has paid to move a player (`paidToMove` in `nba/market.ts`: a side
    that sent picks with a player and got no pick and no better player back): none so far, so **seconds only**; with no
    league trades read, no absorb at all;
  - a free agent's year 1 is the larger of the line and **what the league pays players of his value**
    (`GoingRate.pay` from `leaguePay`: the league's standard contracts in 12 blocks by value, each block's medians,
    pooled so pay never falls with value; `payAt` between blocks, the end block's pay past the ends;
    `SummerContract.leaguePay`): Luka Doncic $43.6M, not $36.9M;
  - **the free-agency plan does not count on an RFA** (`SummerFill.restricted`): his team may match an offer sheet within
    48 hours and at his worth would (Pg. 9); he stays graded for an offer sheet, and step 4 passes him with that reason.
  On the Dec 22 nightly numbers the plan takes Derrick White (Memphis, $27.5M), Jalen Suggs (Milwaukee, $31.2M) and
  Santi Aldama (Golden State, $25.9M), with $24.5M of $109.1M left; Wembanyama (an RFA) is not counted on; left out as
  stars: Jokic, Towns, Edwards, Maxey, Murray, Mitchell and 23 more.
- **My roster next summer has my picks in the coming draft on it** (Dec 8 2026; `BrainstormInput.me.draftees`, every
  2027 pick, Stepien-locked ones too, valued by the draft board's four career years when the board has them,
  `lib/hawks-summer.ts` `drafteesOnBoard`): a signing who would sit behind a lottery rookie counts as bench.
- **The salary's charge** (Dec 8 2026; `SummerCharge`, front-office.json `summer.charge`, Kyle's card): `compete` (his pick,
  Dec 8 2026: "Free until 2029-30") charges nothing before the compete season (room unused in 2027-28 and 2028-29 is lost, and
  under the soft cap salary costs no league fee, CBA Pg. 1) and what the money buys from 2029-30 on (salary less the
  going rate's base, at its price a point); `surplus` charges what the money buys every season (a deal at the going
  rate grades 0 before the player it benches, so few signings gain); `rate` the whole salary at the price a point, as
  trades are (every signing at the going rate grades the base below 0). The other team's side of an absorb or a
  sign-and-trade is never on Kyle's compete season: `compete` counts as `surplus` there.
- **The free-agency plan** (Dec 8 2026; `SummerUses.fill`): with the room under the soft cap before step 4 (the steps
  so far by Kyle's switches, `roomBeforeUses`), the best use first, then each other use re-graded on the roster with
  the ones before it signed (a second starter at a full lineup gains less), while it fits; one contract per team for
  picks; up to eight steps; the best ones that gained but did not fit are kept (`passed`). Step 4 on the Cap tab follows
  this order, then the rest by their own grade, each while it fits the room on today's switches.
- **The QO calendar** (Dec 8 2026; `nba/offseason.ts` `qualifyingOfferCalendar`, `OffseasonPlan.qualifyingOffers`, the
  Cap tab's "Qualifying offers"): every QO on the Hawks' deals in the window (main roster, two-way, G League), with
  FODS's amount, the summer it is due, the call (make it when a keeper or worth it at the going rate on that season's
  value, a player with no value never; Kyle's `offseason.decided` wins) and the most to match an offer sheet (his worth,
  at most the lowest max). On Dec 8: none due in summer 2027 (every expiring Hawks deal is a cap hold); Essengue, Zuby
  Ejiofor and three 2nd-rounders in summer 2029, Peterson in 2030.
- **The 2027 picks** take the draft board's expected slot and first-year salary (the finish odds and the lottery,
  `hawks-finish-odds` `.board`, docs/DRAFT-BOARD.md) when it has the pick (`OffseasonInput.board`), else today's
  standings.
- **Keep / Renounce / Sign-and-trade on each cap hold** (the Cap tab; `leagues.settings.holdChoices` through `@fa/db`
  `recordHoldChoice`, one record per player, "Board's call" removes it; each row shows tonight's best sign-and-trade,
  whatever the switch): the default is Kyle's earlier call
  (`front-office.json` `offseason.decided`), else the contracts board's (a keeper re-signs). A switch also sets build
  C's re-sign-or-walk for that player in the trade ideas from the next nightly run.
- **The steps in order** (`nba/summer-plan.ts` `summerPlan`, run on each view of the Cap tab with the switches in
  force, so a switch moves the room at once): 1. options and QOs as the plan calls them; 2. re-sign first each kept
  hold whose new deal is below his hold (signing replaces the hold, so it frees room); 3. renounce on WordPress each
  hold switched to Renounce (CBA Pg. 8; a draft of the post for each, Kyle posts it); 3b. sign-and-trade each hold
  switched to it, to tonight's best partner (his hold comes off; with no partner it stays); 4. use the room, best first:
  contracts for picks and free agents that gain, each while it fits under the soft cap (one contract per team); 5.
  re-sign last each kept hold above his hold (Bird rights go over the cap, Pg. 9); 6. the draft picks (draftees may be
  signed over the cap, Pg. 7; whether an unsigned pick holds room is not written, so they come after the room); 7. what
  is left (the exceptions by band, minimums, the floor). Each step shows the payroll and the room after it, on this
  season's lines and the +7% ones. The section says when a switch changed after the night's grades (the room follows
  at once, the grades at the next run).
- **A push when a step's date is announced on Slack** (`nba/summer-dates.ts`; the hourly Slack read): a new post in the
  league's channels (announcements, #general, the commissioner's help and payroll channels; never a DM, the trade
  block, the agents, the feeds or Kyle's own) that names a step (options / QO, renounce / cap hold, sign-and-trade /
  S&T, free agency / RFA /
  UFA, re-sign / Bird rights, the rookie draft / lottery, offseason / summer) and a date ("June 28", "6/28"), once per
  post, at most two a read, group "intel" (kind `summer-date`, to the Cap tab's #summer): the step of his plan it dates
  and the room after it. A step word without a date, or a date without one, pushes nothing.
- **Where it runs:** `@fa/planner` `nba/summer.ts`, `nba/summer-plan.ts`, `nba/summer-dates.ts` (subpaths
  `@fa/planner/nba-summer`, `@fa/planner/nba-summer-plan`); the worker's sweep (`lib/hawks-summer.ts`
  `refreshSummerUses`, after the brainstorm) and Slack read (`lib/hawks-slack.ts`); the site's Cap tab
  (`components/SummerPlan.tsx`, `lib/summer.ts`, the `saveHoldChoice` form). Tests:
  `packages/planner/test/nba-summer.test.ts`, `nba-summer-contracts.test.ts`, `nba-summer-dates.test.ts`,
  `apps/worker/test/hawks-summer.test.ts`, `apps/web/test/summer.test.ts`,
  `packages/db/test/site-settings.test.ts`, `apps/worker/test/hawks-slack.test.ts`.
- **What it does not know:** next season's lines (not announced: this season's and +7%), the summer's dates (the push
  reads them as they are posted), whether an unsigned pick holds room, the league's offseason trade rules beyond the
  CBA's, and the agents' prices (a quote counts once recorded; a room signing's length is not written, four is the
  MLE's and an offer sheet's). Players' tenure is estimated from age unless ESPN's is passed (it moves only the max
  and the minimum, which the going rate rarely reaches). Under one going rate on both sides a contract for picks is
  close to even; the gain comes from the timelines' different weights and the lineup fit. Nothing here is a move.
