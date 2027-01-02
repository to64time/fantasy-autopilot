# Hawks trade ideas: how to think (Kyle, Oct 31 2026)

Kyle's answers to four rounds of multiple-choice questions ("when i say brainstorm i meant you ask me ideas about how i
want you to think about trades and making them"), approved with "Build it". NBA only (the Hawks), by his word. The
rules are data in `leagues/hawks/front-office.json` → `trades`; changed only by Kyle's word, with the date.

## Strategy
1. **Timeline: stay the course.** Compete in 2029-30 (the charter's "three years from now"); sell vets for young
   players and picks, take no long salary unless the player fits 2029-30 or we are paid to take it.
2. **Sell first:** the expiring vets (Kuzma, Poole, Bogdanovic, Grant Williams, Cole Anthony: $101.5M off the books
   after 2026-27) by the trade deadline (Jan 15: the CBA and the commissioner's announcement of Dec 1 2026; Fantrax's Dec 31 was the working date from Nov 19 until then), and **Cam Thomas's contract** ($24.2M, through 2028-29), even at a cost.
3. **Untouchable:** Darryn Peterson.
4. **Picks back** (Kyle: "when doing trades i usually want to get more picks for now"): rebuilders' firsts, near
   firsts (2027-28) and far firsts (2029 on) all count; seconds are filler. A pick keeps the round's average slot as
   its value (the Oct 27 rule); a rebuilder's pick is preferred as a tie-break and a note, never a change to the number.
5. **Picks out:** freely when buying, as long as the Stepien rule holds on both sides.

## Judging a deal
6. **Seasons:** 0.5 / 0.7 / 0.9 / 1.0 / 1.0 for 2026-27 to 2030-31 (it was 1.0 / 0.9 / 0.81 / 0.73 / 0.66), **in every
   Hawks grade** (the Trades page, the League tab's nightly ideas, `pnpm hawks:trade`, the brainstorm), with today's
   ×0.9 grade shown beside it. A preference, not a forecast: the values themselves are unchanged.
7. **Salary in:** when a team pays us to take a bad contract (picks or young players attached; the teams over apron 2
   most of all), or for a player who fits 2029-30. The tax line is not a hard limit; the league fee is shown as a fact.
8. **Withholding** (Kyle: "i dont mind keeping half the players salary to make the other team more willing to do it.
   i like to get creative like that"): up to 50% of a player's year-1 salary (CBA Pg. 5), whenever it improves the
   return or the odds of a yes. Matching counts only the part that moves (the commissioner, Dec 7 2026; provision
   `withheld-salary`).
9. **Fairness: lean our way, no cap.** The Red Team names the 48-hour reversal of lopsided trades (CBA Pg. 6) when our
   edge is big; Kyle judges it.
10. **Shapes:** 1-for-1 up to 3-for-3, consolidating (2- or 3-for-1) or spreading out (1-for-2 or 3), picks either way.
11. **Partners:** every team, ranked by value; trade-block posters (Slack `#tradeblock` and shopping elsewhere), teams
    over apron 2 and contenders who need what our vets give are tagged, and the tag breaks ties.

## How Kyle sees them
12. **Each idea in three versions:** ask / expected / walk-away (the charter's Trade Desk), each graded (the compete
    weights, today's beside), with the CBA salary check, the contracts and league fee, and the Red Team's case against
    with the GM's rebuttal.
13. **Delivery:** a Brainstorm page on the Hawks site, rebuilt every night after the league map; a **weekly digest push
    on Monday about 9 AM PT** with the top 3 ideas per tag (trade block, apron 2, contenders for our vets).
14. **Reactions: thumbs + a reason.** A thumbs-up drafts the WordPress post and the Slack message to the other owner
    (Kyle sends and posts them himself); a thumbs-down asks one reason, and later ideas follow it: *gives too much*
    raises the price for that player, *wrong player* stops offering him for that target, *wrong team* ranks that team
    lower, *not now* hides the idea for 14 days.
15. **Nothing is sent for Kyle.** He posts on WordPress and makes the trade on Fantrax himself (CLAUDE.md).

## Build
- PR 1: the compete weights everywhere, today's grade beside (`trades.weights` → the plan's `dynasty.window.weights`,
  the League tab's `mePerGameToday`).
- PR 2: the generator (`@fa/planner` `nba/brainstorm.ts`), the nightly `hawks-brainstorm` snapshot
  (`apps/worker/src/lib/hawks-brainstorm.ts`), the Brainstorm tab with the reactions (`/l/hawks/brainstorm`), the
  Monday digest from the Hawks' daily run.

## How the generator reads the rules (the numbers are choices, change them by Kyle's word)
- **Versions.** Selling or absorbing (we receive): *expected* = the most for us that costs them nothing across their
  timeline's window; *ask* = more, at most 0.5 a game against them; *walk-away* = the least we take (our gain at the
  floor, 0 plus 0.25 a game per "gives too much"). Buying (we pay): *expected* = the cheapest that costs them nothing;
  *ask* = cheaper still, within 0.5 a game against them; *walk-away* = the most we pay while our gain stays at the floor.
- **Never a team's young core** (Kyle, Dec 22 2026, the trade push, after "the trades you keep asking for are way to
  much"): a team's two best rising young players by the compete season's value (`YOUNG_CORE`) are never asked for,
  neither as a sell's return, nor a dump's sweetener, nor the dump itself. The night of Dec 22 asked Cleveland for
  Paolo Banchero, Chicago for Franz Wagner and the Lakers for Scottie Barnes for an expiring Kuzma, and New Orleans
  for Cameron Boozer for Lonzo Ball: counting a young star's next contract as a cost on their side (fix 3, Dec 8) made
  him look like salary they would be glad to shed. The rest of their young players are still currency.
- **Their currency at the going rate, one first at most** (Kyle, Nov 5 2026, multiple choice: "Going rate + cap"). Their
  side is the trade without its currency by their timeline's window, plus what the currency adds by the league's ×0.9
  window, in their window's points a game; currency = picks and rising young players (25 or under, worth their 82-game
  pace in 2029-30), on either side. Before, a contender's ×0.5 window made its picks nearly free (a 2028 first counted
  0.25 / 0.125 / 0.06), and 19 of the Nov 4 night's 20 ideas asked contenders for two firsts, often for a role player.
  When we receive, the expected version and the walk-away take at most one of their firsts and the ask two
  (`MAX_FIRSTS_EXPECTED` / `MAX_FIRSTS_ASK`); our own firsts are never capped. On the Nov 4 night's data (rebuilt from the
  `hawks-league` snapshot, salary checks off): 22 ideas, 18 firsts asked in the expected versions (was 35 in 20), and the
  vets' buyers are rebuilders (17 of 22), which the model counts as wanting this season's points at full weight and
  every pick as a bench rookie at the round's average slot: both open questions for a later study. The rebuilders'
  sells carry no other tag, so every sell carries **"sells-for-picks"** (Kyle, Nov 5 2026: "Add 'sells for picks'"): the
  Brainstorm page and the Monday digest have a group "Our vets for picks", the best three a week; the tag adds nothing
  to the ranking (it is on every sell).
- **The Trades page counts their side the same way** (Kyle, Nov 5 2026: "Trades page matches brainstorm"): a
  version's "Grade" link shows the brainstorm's figure for them when tonight's league map has their timeline
  (`gradeNbaDynastyTrade` `theirs`); before, the page counted their side by Kyle's own weights.
- **The League tab's ideas too** (Kyle, Nov 5 2026, multiple choice: "League tab = brainstorm"): `leagueIdeas` takes
  `currency` (the nightly sweep passes `isCurrency` with tonight's ages and the compete season), so the three figures
  for the other side are one. Its ideas are player-for-player, so there the currency is their rising young players.
- **A rebuilder counts this season at half** (Kyle, Nov 5 2026, multiple choice: "Rebuilders' weight now", "0.5 this
  season"; the brainstorm study's Part A by his word until the league's trades can fit it): `timelineWeights` gives a
  rebuilder 0.5 / 0.9 / 0.81 / 0.729 / 0.656 (`TIMELINE_FIRST_SEASON`), in the brainstorm, the League tab's ideas and
  the Trades page alike. On the Nov 4 night's data (v1.4 pick values): still 23 ideas and 18 firsts asked; the
  buyers move from rebuilders (15 → 12) to the middle (4 → 7); Kuzma's best buyers become Philadelphia, Golden State
  and Toronto (a 2028 first and a second, +1.75 a game) instead of Chicago, Cleveland and Utah (+2.64).
- **Who.** Sold: every contract ending this season with a salary (FODS's years: options in, cap holds and qualifying
  offers out) and Cam Thomas by name. Bought: a player a team shops on Slack, 27 or younger, with value in 2029-30.
  Absorbed: a team over apron 2's two worst contracts of $10M or more per point of value.
- **What comes back** when selling: up to two of their picks, a young player (25 or under, value rising), a low-value
  contract for salary, in any mix up to 3 players. **What we send** when buying: up to two picks (or three firsts) and
  up to two of the players we sell, never Peterson.
- **Ranking:** the expected version's gain, +0.05 per tag, −0.5 per "wrong team"; the best three teams per player.

## What the market pays (Kyle, Dec 8 2026: "the trades you keep asking for are way to much")
His card "Apply all five fixes" after the diagnosis (the asks were even by our own model, not by what the other owner
values):
- **The pitch is the walk-away** (`trade-agent.ts` `pitchVersion`): the version that leaves them the most while we
  still gain; the expected only when there is no walk-away. The counter autopilot already sends the version that gives
  them the most.
- **No first for an expiring contract** (`sellFirstsCap`): a sell of a player whose deal ends this season takes none of
  their firsts in any version (ask, expected, walk-away, best for you, an inquiry's counter).
- **The market's line** (`market.ts` `firstsLine`, `marketLine`): the site's feed in #woj-bombs (every `*Trade*` line in
  the stored Slack reads, `lib/trade-market.ts`). For each side that sent a first, the best player it got back, when he
  is better than any player it sent, by `marketValueOf` (this season's 82-game pace and next season's value, averaged).
  The weakest of those sets the line; a sell of a player under it asks for no first. On Dec 8: LeBron James and Julian
  Champagnie (Minnesota's Sheppard + 1st swap) counted; LaVine and Morant did not (Indiana and Golden State sent a
  player our model rates higher). Every Hawks seller is under the line. With no trade read there is no line.
- **Their salary** (`THEIR_SALARY_WEIGHT` 1): the salary the other team takes on past this season, at the contracts
  board's going rate, by their timeline's weights, comes off their side (salary they send us past this season is room
  they gain). This season's money is the CBA check's. Counted whenever salaries are known, whatever my side's mode.
- **Passes** (`passKey`, `offerPasses`, `isPass`; `lib/trade-market.ts` `tradePasses`): an owner's "pass" after one of
  Kyle's offers (his last post turns it down, with no counter in it: "I'll pass", "not interested", "meh", "doesn't do
  much for me"…), a conversation closed as dead, and every `trade_propose` row Kyle rejected (sell and deadline: our
  player; buy and absorb: theirs). One lowers the least we take by `PRICE_STEP` (0.25 a game; it may go below 0 by our
  model, since our model overrates our vets); two (`PASSES_TO_STOP`) and that team gets no idea for him.

## Asks capped at what the league has paid, far picks counted (Kyle's card, Dec 22 2026: "Build them now")
After the market-value study failed its gates (`docs/NBA-MARKET-VALUES.md` → MV), the coordinator offered rules from
real deals ahead of the Jan 15 deadline; Kyle tapped "Build them now" on "Build the ask rules now, before the Jan 15
deadline?" ("Far-off picks count (×0.9 a year, never zero). Asks are capped: two 1sts only for a star, one for a
starter, a 2nd or less for bench vets. Every pitch still waits on your tap."). Rules from the league's trades, not a
tested model: MV-c scores the pick rule (its B1) on the next 10 trades.
- **Far-off picks** (`pick-ranks.ts` `tradePickValues`, in the worker's `pickValues`, so the ideas, the buyer screen,
  the counters, the pitches and the summer plan's absorbs): a pick after this season's draft is this draft's pick of
  its round, ×0.9 a year (`FAR_PICK_DECAY`), × its owner-rank ratio when it has one; this draft's picks unchanged. The
  window had cut a pick off where its rookie season fell past it: a 1st after 2030 worth nothing, a 2029 or 2030 1st
  nearly nothing, so asks piled far 1sts in and pitches threw ours away (a 2031 1st for Julian Reese). Protected picks
  follow (they are a share of the plain pick); swaps and a protection's linked next 1st stay on the slot model.
- **Firsts by what was paid** (`firstsPaidFor`, `sellFirstsCap` → `AskCap`): no more firsts than any trade here paid
  for a player of his market value or less: none under the line, one for a starter, two only at the value two bought
  (Fox, for two 2032 1sts, Aug 2026). The same cap holds our firsts on a buy. With no trade read, the old caps.
- **Bench vets** (`AskCap.bench`, `benchOk`): a player under the line who is not a rising young player brings back a
  2nd at most and no young player (filler for matching still), in every version and an inquiry's counters.
- When the cap leaves nothing that gains Kyle anything, the buyer screen says so (no longer "fails the salary check").
- **Absorbs too** (Dec 29 2026, the first nightly run after the caps went live: sells and buys kept them, but taking a
  team's bad contract still asked its 1sts: Curry with a 2031 1st, Ingram and Markkanen with a protected 1st, two
  Orlando 1sts with Clarkson): an absorb's picks are capped like the summer plan's (`dumpOk`, `marketMoves`): no more
  firsts and no more seconds than any side here has paid to move a player (a player and picks out, no better player
  and no pick back). A protected 1st and a 1st swap count as firsts. On the brainstorm's values of Dec 22 no team had
  paid any pick to move a player in the season's 12 trades (each dump brought back a player it valued more), so an
  absorb then asked a young player or nothing, and most drop out; each night's feed decides, and the idea's note says
  what it found (`dumpNote`). With no trade read, as before.

## Aimed by the GMs' scouting reports (Kyle, Dec 27 2026: "Hawks GM scouting reports")
The prices above stand. The trade agent orders tonight's brainstorm ideas by tank harm, then by the idea's score plus a
nudge from the team's scouting report (its aim clamped to ±2, ×0.25: at most half a point a game), and each pitch's push
carries the team's line ("Scouting (warm): They asked about … : lead there. Has paid a 1st for ~N pts."). The deadline
plan's targets keep their order. `docs/GM-SCOUTING.md`.

## Protected picks and swaps (Kyle, Dec 21 2026: "yes")
The commissioner's post of Sun Dec 20 2026 (#league-announcements, `leagues/hawks/sources/slack-2026-12-20-picks.txt`)
and FODS's new Pick Ledger (`/nba/pick-ledger`) let a trade carry a protected 1st or a pick swap: easier ways for the
other team to say yes. The rules are data (`leagues/hawks/ruleset.v1.json` `cap.picks.protections` / `swaps`,
provisions `pick-protections`, `pick-swaps`, `pick-lottery-limits`; open points in `pick-protection-open-points`,
ask-commissioner):
- **A protection** is top 1 to 11 on a 1st (top 12 through 15 barred on a newly traded pick, CBA Pg. 10 (C); deeper is
  not written, so never offered), and needs a backup: nothing, another protection on a later year, or 2nds / other 1st
  capital; every chain ends. A protected 2nd is not written either (never offered). `@fa/rules` `picks.ts`
  (`checkPickTerm`) checks each term; the CBA check (`checkTradeSalary` `givesTerms`) checks the trade: horizon, held,
  apron 2's frozen 1st, owned on every way, and the Stepien rule on every way the chain can resolve (broken on every
  way: illegal; on some: unclear, citing the open point).
- **A swap** gives the receiver the better of two picks of one draft and round (oldest first when stacked; a pick owned
  from another team can be swapped). The Stepien rule moves no pick, so a Stepien-locked 1st can still be swapped (CBA
  Pg. 5).
- **The ledger** is read each night with the salaries (`readHawksPickLedger`, snapshot `fods-pick-ledger`; about one more
  page in the same Browserless session). A pick FODS shows protected, in a swap stream, frozen or waiting on another
  pick's protection (`ledgerFlags`) is never offered plain and gets no new term; a ledger older than 72 hours, or none,
  means no terms that night (the plain ideas as before). The lottery's limits on a pick (Boston's 2027 1st, Utah's now:
  never #1 or top 5; Houston's, Golden State's now: never top 5) move the barred slots' chance to the next slot.
- **Values** (`@fa/planner` `nba/pick-terms.ts`; no new fit: the shipped dynasty fit nba-dynasty-v1 and tonight's finish
  odds). A pick's slot chances: this season's draft from the finish odds (`firstDist` / `secondDist`), next season's
  pulled toward even by the rank persistence the fit's own B2 ratios give (0.63), later drafts even. A protected pick =
  the plain pick's value for the part of the curve past the protection, plus the chance it lands inside times the
  backup's value (a backup 1st of the same team the next year drawn from the odds given the protection held). A swap =
  E[max(0, value of their slot − value of ours)], the two slots independent. On even picks a top-10 protection with
  nothing behind it is about half a 1st, top 5 about 70%; a swap of two even 1sts about a quarter of one.
- **Which terms** (`front-office.json` `trades.pickTerms`; his settings, the defaults the build's picks): each team's
  free 1sts of the next four drafts (2027-2030) at top 5 and top 10, with the best backup it can give on every way the
  Stepien rule allows (its next 1st, else up to two of its 2nds, else nothing; a version worth 97% of the plain pick or
  more tries the next backup); and its 1st of each draft against our weakest 1st that draft (by the odds) as a swap, the
  two worth most to us. Ours: our free 1sts protected, for a buy. Without tonight's odds, none on this draft or the next.
- **In the ideas** (`brainstorm.ts`): a sell's returns add each term alone, with a young player or filler, a protected
  1st with one of their 2nds, a swap with any of their picks; never two on one pick (`picksClash`). A swap counts as no
  first. A protected 1st counts as a first, so it shows only where a first is allowed: the market line keeps every
  Hawks sell from asking a first today (the section above), so the sells show swaps; **an expiring vet brings back a
  swap, never a protected 1st** (the coordinator's call of Dec 21 2026 on the recommendation, keeping the Dec 8 rule;
  `protectedForExpiring: true` lets a protected 1st back for an expiring deal). The counters (`inquiryCounters`), the
  grader (`gradeTrade`: a deadline target may name a term as the ideas write it) and the buyer screen take them too.
- **Ids and names.** A term keeps a `pick:` id with its terms after "~" (`pick:2028|1|PHI~top5~else:2029|1|PHI`,
  `pick:2028|1|PHI~swap:ATL`), so whatever sorts players from picks by the prefix still does; the lottery view never
  counts one as a 1st changing hands (`parseIdeaPick` `term`), the Trades page's Grade link leaves it off (the Brainstorm
  page marks the version "terms"). Names: "2028 1st (PHI) top-5 protected, else 2029 1st (PHI)", "2028 1st swap
  (better of PHI and ATL)"; a pitch says a swap as "a 2028 1st-round swap (I take the better of your PHI pick and my
  ATL pick)". A DM that offers a pick with a protection or a swap beside it is never priced as the plain pick: it is
  left for Kyle to read (`trade-offers.ts` `PICK_TERMS_WHY`).

## Salary weighed (Kyle, Nov 22 2026)
Kyle: "the main thing to thing think of is how much players contracts are", then (multiple choice) **"Weigh cost in
trade ideas"**, **"Every season, by weight"** and **"The league's going rate"**. In the League tab's ideas
(`@fa/planner` `leagueIdeas` `salaryCost`; the nightly sweep, `apps/worker/src/lib/hawks-league.ts`):
- **What a dollar costs:** the league's going rate on the contracts board (`docs/CONTRACTS-BOARD.md`: dollars per point
  of an 82-game season, fit on every team's standard contracts from the cap tables). A season's change in my salary
  (what I take on less what I send) costs that season's points at the rate, this season's at the share of its games
  left, weighted like the points (0.5 / 0.7 / 0.9 / 1.0 / 1.0) and put per game across the window: `salaryPerGame`,
  and my gain less it, `mePerGameNet`. Their side is unchanged.
- **What a contract commits** (`committedSalaries`): each season's salary, team and player options in; cap holds,
  free-agent years and qualifying offers out (no salary owed); a G-League or two-way contract nothing (off the cap).
  The Hawks' from My Team (to the dollar); every other team's from its cap table (monthly, each cell cut down to the
  $0.1M), else the one cap table naming him (traded since); a name matching two contracts or none is not known
  (`salaryUnknown`, counted as none), never guessed.
- **Shadow first** (front-office.json `trades.salaryCost: "shadow"`): the League tab's ideas are found and ranked as
  before and each carries its cost ("after salary" on the page); the ideas found and ranked by the net are saved beside
  (`hawks-league` `salaryIdeas`, with `salaryNote`: the rate, how many salaries were known). **"on"**, by Kyle's word,
  ranks the League tab by the net. Without a rate on the board that night, salary is not weighed and the note says so.
- **Its size:** at the full rate a player is worth taking on only for what he scores beyond what his salary would buy;
  in a lineup a bench player's points count × 0.3 while his salary counts in full, so most ideas taking on salary lose,
  and selling salary gains. The shadow ranking shows how far that moves the ideas before Kyle decides.
- **The Brainstorm too** (Kyle, Nov 22 2026: "add salary to the brainstorm too"; `@fa/planner` `brainstormTrades`
  `salaryCost`, the same lookup, rate and mode): each version carries `salaryPerGame`, `mePerGameNet` ("after
  salary" on the page) and `salaryBySeason`; a withheld share of a player we send stays on our books this season and
  is counted back. In "shadow" the versions and the ranking are tonight's and the ideas built and ranked by the net are
  saved beside (`hawks-brainstorm` `salaryIdeas`); "on" picks the ask / expected / walk-away versions and ranks by the
  net.

## The trade block and keeping half (Kyle, Nov 30 2026)
- **More to sell.** Kyle's #tradeblock post (draft capital back; up to 50% of this season's salary kept "if i get the
  right return") lists Thybulle, Jackson, Trent and Achiuwa beside the expiring vets and Thomas: they are in
  `trades.sell.names`, so the generator builds sell ideas for them and may use them as salary in a buy.
- **Keeping half: facts only** (multiple choice). No pricing rule: withholding is still tried only when a version fails
  on salary. Each sell idea carries `keepHalf` when the cap block, the buyer's payroll and the player's salary are
  known: the dollars kept (`withhold.maxShare`, to the $1,000 below), his salary to the buyer, the buyer's payroll and
  band after the expected version in full and with the share kept, and the league fees it saves them. The page shows
  it as one line; it is not in the grade or the ranking.
- **How a kept share counts** (provision `withheld-salary`, the league's books): the sender's dead money for that
  season only; the receiver carries the rest; later seasons go in full. Which figure the salary matching uses on each
  side is still the commissioner's to say, so a version that withholds stays `unclear`.
- **The amount kept** (Dec 3 2026, build A): the check's least to keep on one player, matching on the salaries that
  move, is tried first (`brainstormSalaryCheck` `keep`); it counts a band change (the Lakers' Achiuwa offer: $3.42M,
  where the excess over 110% asked $4.902M). The old excess on each player stays the fallback. The kept amount goes
  through the check's `withheld`, so the version is judged on both readings.

## Counters for inquiries (Kyle, Dec 1 2026)
When an owner's DM asks about one of Kyle's players without offering anything (the Knicks asking about Achiuwa,
Dec 1 2026), the same engine builds the counters with that team alone (`inquiryCounters`): the sell's ask / expected /
walk-away from the same returns and checks (the Stepien rule on their picks, withholding tried when salaries fail, his
reactions on that idea); when no version leaves them even, the best one for him that costs them at most 1 a game;
and the version built on the players of theirs they name in the DM, as named. Any of his players can be asked about,
not only the sell list; Peterson gets a note, no counter. One notification each, the drafted reply marked not sent
(Kyle: "Notify me, post nothing"). Details: `docs/SLACK-INTEL.md` → Trade inquiries.

## The buyer screen (Kyle, Dec 3 2026)
Build D, Kyle's four answers (multiple choice): **"Trades page section"**, **"Picks first"**, **"Sell list, nightly"**,
**"Page only"**. The nightly brainstorm already priced a sell to every team for each player on the sell list and kept
the best three; it now keeps every team as well (`brainstormTrades` → `buyers`, no extra candidate search):
- **Who:** each player the brainstorm sells (the contracts ending this season, `trades.sell.names`; never Peterson), a
  row per team. Kyle picks the player on the Trades page (`?sell=<id>#buyers`), the first on the list by default.
- **The deal:** the idea's expected version with that team (the version that costs them nothing); where none does, the
  best one for Kyle as an inquiry's counter finds it (`bestForYouOf`, shared with `inquiryCounters`: at most 1 a game
  against them, else the one that costs them least of those that gain him anything); else why there is none (nothing
  to send back, nothing that gains him anything, or every return fails the CBA's check, with the best one's note).
  Each deal links to its grade on the page (`counterPath`).
- **Picks first:** even deals, then the best-for-you rows, then no deal; within each, more firsts back, then the picks'
  value across his window by his trade weights, then his gain a game (after salary when salary is weighed).
- **Beside it:** both sides' grade a game (his after salary, theirs by their timeline as the brainstorm counts it), the
  salary check, their payroll after and its band; their needs on tonight's map and whether the player sold plays one;
  their timeline and band; the picks they can trade, each sent alone (a first that would leave them none in two drafts
  in a row is "locked alone", Stepien, CBA Pg. 5; two firsts together can still break it); their players whose salary
  alone passes the CBA's check for him (at most 5, expiring first, deal ends from the monthly cap tables); who they
  shop on Slack; his reactions on that idea (not now, wrong team, gives too much) as notes, the row never hidden.
- **Page only:** no push, no digest. Nothing is sent. About a second more a night and about 160 KB more on the
  `hawks-brainstorm` snapshot (pruned after 30 days).

## Exceptions in the ideas (Kyle, Dec 5 2026)
"Legal if MLE unused": the ideas, the brainstorm and the buyer screen may use another team's full mid-level as a trade
exception (CBA Pg. 9; below the tax line, never aggregated). FODS never shows us another team's MLE, so such a deal is
legal with its condition named first ("legal if <team>'s mid-level has at least $X unused"); Kyle confirms it with the
team before sending. A pitch, a counter reply or a GM reply resting on it says so in its push above Approve ("Before you
approve: this is legal only on a condition the system cannot see…", audit D-16). The Hawks' own MLE counts only as FODS's My Team reads it (the taxpayer MLE gives none), and an
approved Disabled Player Exception counts until Jan 15 ("Flag + use once approved"; the Cap tab's DPE card). The
48-hour reversal is on every check as a note, never in an idea's headline ("Note only").

## The DPE pickup list (Kyle, Dec 6 2026: "Add a DPE pickup list")
The ideas buy only young players a team shops (worth something in the compete season), so an approved DPE would
almost never show up in them. Once Kyle presses Approved by Memphis on the Cap tab, the nightly brainstorm also lists
(`dpePickups`, at most 10) every other team's player on a contract below the DPE that ends this season (or whose end the
cap tables have not read: `unclear`), that the CBA's check passes taken alone with nothing sent (Pg. 10), and that adds
at least 0.1 points a game to his lineup this season (rest of season, lineup-weighted: a rental counts this season
only). Known expiring deals first, then his gain. Their per-game figure is the Brainstorm's. Each row links to its grade
on the Trades page. **Page only**; the section hides as soon as the DPE is marked Used, cleared or past Jan 15, before
the next night's run. Nothing is priced for what the other team asks (a second, nothing): that is Kyle's to agree.

## Re-sign or walk (Kyle, Dec 3 2026)
A player's dynasty values run the whole five-season window whatever his contract, so an expiring player used to count in
every later season as if he re-signed for nothing (Kuzma and Poole end in 2026-27). Kyle's four answers (multiple
choice, build C; `@fa/planner` `nba/resign.ts`):
- **My side only.** Past the last salaried season of his deal (`dealThrough`: options in; cap holds and qualifying
  offers out), a player counts for me only if he re-signs. Their side counts every player as before: what the other
  team does with him is theirs to decide. Two-way and G-League deals (off the cap) and a contract not known are left as
  they were, never guessed.
- **Mine follow the contracts board's call:** keeper, extend and develop re-sign; sell by the deadline, let expire and
  sell high walk; a player not on the board yet re-signs, as he counted before.
- **A player I'd get walks** ("Walk"): he counts only through his contract unless switched to re-sign.
- **A re-sign costs, each later season, the league's going rate on his value that season** ("League rate": the board's
  "worth about $X a season", held inside the fit's lowest and highest salary), or **an agent's quote** for the seasons
  it covers. A re-sign at market adds little after salary, which is how a real re-sign works. The nightly ideas and
  the brainstorm add it to his committed salary in "after salary" (`salaryCost`).
- **Quotes: "Tell a chat."** When Kyle reports an agent's extension numbers, the chat records them in
  `leagues/hawks/front-office.json` `quotes` (name, `kind: "extension"`, each season's salary in dollars, the day, who
  quoted it, his wording); they count after the next Deploy jobs run. A bad entry stops the load with its index and
  name. Billy was asked about Kuzma on Dec 3; no reply yet.
- **Where** ("Trades page + ideas"): the Trades page shows, for each traded player whose deal ends inside the window,
  how he counts and why, the grade had he gone the other way, what a re-sign costs a season, and a link that switches
  him (`?rs=<id>:r` or `:w`); a * in the player table marks a season counted differently. The nightly League ideas,
  the Brainstorm and the inquiries' counters use the board's plan (`hawks-league` `resign`), with no switches.
