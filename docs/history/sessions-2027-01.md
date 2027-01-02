# Session log — January 2027

Add-only history of the work sessions, newest first. Never required reading: the current state is in
`docs/HANDOFF.md` (one page), Kyle's decisions in `docs/DECISIONS.md`. Add each session's entry at the top; leave older
entries as they were written.

---

## Gwinnett's Rule V draft plan (Plan Gwinnett's Rule V draft) — Fri Jan 1, 2027, about 8:30-9:30 PM PST: the branch `claude/project-thread-harsry`, from main 9da6e35, main e9ba5bb merged in
- Kyle's tap "Gwinnett Rule V draft plan" (8:27 PM PST): who he could lose, who deserves a 40-man spot, the best players
  to take; protect and pick calls stay his. Justin (Jan 1): Rule V is coming to AAA, don't protect yet; no rules posted.
  No message to Justin (Kyle's Jan 1 "Don't send").
- His card "Read it now" (8:35 PM PST): one `fods-page` read request for `/baseball/rule5/eligible`, done 8:52 PM PST
  (HTTP 200, 541 KB). FODS's words: every owned minor leaguer not on a 26-man or 40-man with a Rule V year of 2027 or
  earlier; 554 in AAA, 13 Gwinnett's, Rule V years 2022-2026 only; an Offer-backs page beside it. So the 40-man protects
  (rule `protect` now `fods`) and the roster pages' R5 mark is the Rule V year (the 2027 marks are not on the list; the
  first reading took them as eligible and was corrected).
- Built: `leagues/baseball/rule5.json`, `@fa/planner` `mlb/rule5.ts`, `lib/baseball-rule5.ts` in the `baseball-rivals`
  run after the money plan, `/baseball/rule5`, the desk's quiet window `rule5-eligible`, a recorded list page (four rows).
  The other owners' protections are guessed from their open 40-man spots (Dec 27 counts) because the list holds every
  owner's best prospects until protection opens: 147 of 554 likely protected.
- First read: protect no one (Tur $5.7M 47th of 407 left, Parks, Horvath, Albertus lower); picks likely there at 24 are
  $7-9M prospects (Juarez, Alejandro Nunez, Osorio, Jose Escobar, Figueroa); every pick costs about $780K against $677K
  of room under $274M (the deadline plan on the Jan 1 bid list with Abreu; the trial read the morning's $537K, on the
  list before him). The run is in the project files' `mlb-rule5/first-plan-2027-01-02.md`.
- Tests: the planner (15, with a fast-check property), the worker run on the recorded page (2), the desk (quiet window,
  12-name cap). FODS renamed Scranton's team (RailRiders to Highlanders) after `desk.json` was written: the list keeps
  the name FODS shows; `desk.json` is unchanged.

## The offer sheet with Martinez an SP (Find Gwinnett's next trades) — Fri Jan 1, 2027, about 8:50-9:15 PM PST: the branch `claude/project-thread-t93sre`, from main e9ba5bb
- The deadline plan thread's note: PR 331 (live 20270102.9) makes `trades.find` hold each pitcher in
  `bidStrategy.pitcherRoles` to one role (Martinez SP); the sheet merged at 6:11 PM PST was built before it.
- `fa-mlb trades --today --offers` again (same rosters, values and block): six gets. Max Meyer from Tacoma drops out
  (Gwinnett +$0.7M, under the $1M floor; +12.7 lineup points in 2027, was 20.3); Heliot Ramos moves up to second. The
  seven-get tables kept in `/mnt/project-files/mlb-trades/today-2027-01-02/`.
- Docs: `BASEBALL-TRADES.md`, `BASEBALL-TRADE-AGENT.md`, `HANDOFF.md`.

## Martinez an SP in the rival tracker, the report, the bid watch and the Python plans (Plan Gwinnett's 2027 trade deadline) — Fri Jan 1, 2027, about 8:25-9:00 PM PST: the branch `claude/project-thread-l8csee`, from main 9da6e35
- PR 330 merged on Kyle's card "Merge now" (8:23 PM PST, main 9da6e35), live 8:24 PM PST (Deploy jobs run
  53247717384, Trigger.dev 20270102.8). The project chat then asked to match the rival tracker, and any other place a
  pitcher still filled both roles, outside the lineup and pitching rebuild that waits on Justin's one-SP tutorial;
  Kyle wrote "merge it" on that (8:26 PM PST). The rival tracker's thread had no open work (no open pull request).
- TypeScript: `strength.ts` `parsePitcherRoles`; the worker's shared values read (`lib/baseball-report.ts`
  `mlbValues`) applies `bidStrategy.pitcherRoles` for every job that reads the values (rival tracker, report, bid
  watch, deadline plan, draft board; no plan file for the season, FODS's lists; a broken list throws); the rival
  preview tool the same. Python: `league.apply_pitcher_roles`, called by `payroll.build`, `trades.find` and
  `offseason.build` (the bid run already did it). `par_of` values a pitcher the same at either label, so only slots
  change. Not touched: the spring plan (its own count takes every SP-listed pitcher as SP), the in-season lineup and
  pitching slot filling (the tutorial rebuild).
- The rival preview (Dec 10 rosters): Gwinnett 1,106 -> 1,086 as it stands; the plan 1,667 -> 1,650; Sale +140 -> +133,
  Luzardo +128 -> +127, Bednar +48 -> +51, Abreu +15 -> +24. Jacksonville's best reply (Yandy Diaz +60, 1,652) now leads
  the plan by 2 (the plan led by 15). The money fixture and the offer sheet (both Jan 2) predate the Python change;
  their next reruns pick it up.
- Tests: the worker's values read (roles from the repo, none without a plan file, a broken list throws), the Python
  helper (Martinez relieves when listed SP,RP and sits held to SP; a bad role raises).

## The deadline plan on the Jan 1 bid list, Martinez an SP only (Plan Gwinnett's 2027 trade deadline) — Fri Jan 1, 2027, about 8:00-8:45 PM PST: the branch `claude/project-thread-l8csee`, from main c762b2b
- Kyle's yes (8:02 PM PST, through the project chat) to rerun the deadline plan on the new bid list (PR 327's "Sale
  only", PR 329's Abreu) and check it against Justin's Dec 29 answers; the rerun only.
- The preview on main (Dec 10 rosters, payroll $202,873,067): $273.3M with the plan, $677K of room (it was $273.5M and
  $537K on the Dec 16 list); Gwinnett 1,667 on paper, Jacksonville 1,592; buys Adell (Norfolk, for Lara + Musgrove) and
  Nootbaar (Iowa, for Albertus + Musgrove): with Arozarena off, three outfielders sign and the outfield rentals pass
  again; Sale to El Paso if it came to selling. The live job reads the same list from the morning of Jan 2 (the Jan 1
  snapshot still had the old list: 1,661, $536,933).
- Justin's answer 4 (an SP or an RP, never both): the plan's lineups let Nick Martinez (FODS RP,SP) fill a relief
  slot. `parseDeadlineConfig` now takes `offseason-2027.json` `bidStrategy.pitcherRoles` (the bid run's list) and
  `buildDeadlinePlan` applies it to the values for every team (`strength.ts` `withPitcherRoles`: his slot only, his PAR
  stays the model's). The preview tool now passes the offseason plan as the job does (it left Kyle's keep list out too).
  With Martinez an SP: 1,650, and Syracuse's reliever Ryan Gusto (for Lara + Jared Young, payroll even) joins as a third
  buy. The other eight RP,SP pitchers on rosters keep both until the league sets their role (none is in an offer).
- Justin's answer 9 (a cover holds for the current season only): `coverSource` and the plan's rules line cite it; the
  plan still uses no cover.
- The three questions for Justin stay open (the Dec 30 calendar lists no trade deadline). The value tables are still in
  step: `pnpm mlb:dynasty` to a scratch file matches the fixture (Dec 24, $157,683).
- Docs: `BASEBALL-DEADLINE.md` (money, the roles, the cover, the one-SP note, First reads of Jan 2), `ARCHITECTURE.md`,
  the handoff's deadline and Abreu lines. Tests: the role helper, the config and a plan-level lineup.

## Count SP/RP pitchers as starters, PR 328 (Plan Gwinnett's Opening Day roster) — Fri Jan 1, 2027, about 6:35-7:30 PM PST: the branch `claude/project-thread-pwpjhd`, from main fabc6bc (main 74bb538 merged in)
- The bid list changed on Kyle's card "Sale only" (Jan 1, 5:53 PM PST; PR 327): Arozarena and King off, Luzardo a
  primary at 5y $13.57M. `fa-mlb spring` on main: the plan 5,597 (it was 5,651 on Dec 24), 40-man 34/40; Luzardo and
  Sale head the rotation; with Arozarena gone Lucas Spence (Houston's 40-man, 117 points if up) joins the 40-man and
  the 26-man, Raley comes up and Pages stays in the 40-man's minors.
- The commissioner's answers of Dec 29 2026 (answer 4: a pitcher is an SP or an RP, never both, Nick Martinez an SP
  until he moves to a real-life bullpen; answer 5: only team-control and arbitration players are optioned, a veteran's
  contract goes down only through waivers). Answer 4 settles who counts against the CBA's six starters: every pitcher
  FODS lists at SP, one listed at SP and RP too, and he fills SP slots only. FODS's own counter left Martinez out on
  Dec 16, so it is the stricter count. `spring.py` `sp_tag` / `rp_only`, `spring-2027.json` `roster.spCount`
  ("sp-listed", its source), `@fa/planner` `fodsSpCounts` (call-ups, IL activations) and the pitching plan's
  `countsAsSp` (`pitching.ts`, `lib/gwinnett-pitching.ts`) all count them the same way. The pitching plan's slot
  filling (`fillPitcherSlots`) and the lineup optimizer still let an SP/RP pitcher fill an RP slot: their rebuild
  waits on the one-SP rotation tutorial (the intake's note).
- On that count seven starters no longer fit six: the plan 5,443, Martinez ($1.00M, guaranteed, no options) out of the
  26 as "keep or waive". `moves` now names who goes down if Kyle keeps such a player: a starter when he counts as one
  and the six are full, one who can be optioned first (Roupp: keeping Martinez and optioning Roupp scores 5,443 too, so
  no waivers are needed). Still open: whether the six stay once AAA moves to one SP slot and a rotation.
- Answer 5 is recorded as settled (`spring-2027.json` `options.answer`); the plan's summary now lists only the open
  questions (the six SP after the rotation change, Rule V: Justin said Jan 1 not to protect anyone yet). With Martinez
  an SP, Bednar and Hall are the only relievers and two of the four relief slots go unused each day: the next relievers
  (31 to 45 points) add less than the last bench bat (Raley, 49), so a reliever worth about 50 points or more would add
  to the plan (told the bids thread). The bids thread added Bryan Abreu (RP, 5y up to $2.58M, a primary; PR 329, live
  about 7:27 PM PST), merged in here: the plan 5,507, 17 H / 9 P, 40-man 35/40, Abreu in the bullpen and Pages back to
  the 40-man's minors (one catcher on the 26-man; Pages and Salazar next up). The plan doc (Claude Doc) and the project
  files' `mlb-spring` tables are refreshed; the old-count run is kept in `mlb-spring/before-sp-ruling-2027-01-02/`.
- Tests: `mlb/tests/test_spring.py` (the count, the keep-or-waive swap), `packages/planner/test/mlb-pickups.test.ts`.
  `pnpm check` passed (3,807 tests, 3 skipped, and the Python suite) before main was merged in, and again after each
  merge of main (PRs 324 and 326, then 329).

## A reliever for the room left (Plan Gwinnett's free-agent bids) — Fri Jan 1, 2027, about 7:00-7:30 PM PST: the branch `claude/project-thread-fw7vcs`, from main 74bb538
- After PR 327 went live (6:30 PM PST), the spring thread's rerun on Justin's answer 4 (no SP/RP dual: Nick Martinez
  an SP) found only Bednar and Hall as relievers, two of four daily relief slots unused, and asked whether the bid list
  should change. The bid run now reads the same answer (`bidStrategy.pitcherRoles`, `Strategy.apply_roles`): the
  "Sale only" list is 1,626 PAR, not 1,651 (Jacksonville 1,592), with $3.26M left of $61.93M. Arms that fit: Abreu 5y
  $2.58M (about 24 PAR), Baker, Hart, Hicks; Chapman (56 PAR, $5.77M) does not fit. Abreu is on FODS's AAA list (the
  recorded page 2 of Dec 16).
- Card to Kyle, "Add Bryan Abreu" recommended; he chose it at 7:08 PM PST. `--only` can now add a named player the list
  lacks, after its primaries, when he fits the budget; Abreu is `must`'s eighth. The eight cost $61.25M.
- Also: PR 327 was merged on his "Merge once CI passes" at 6:29 PM PST (main fabc6bc; Deploy jobs run 53236003424 =
  Trigger.dev 20270102.3, 6:30 PM PST). Rival and spring threads told.

## Session 6y, continued (Gwinnett's extensions on FODS's calculator) — Fri Jan 1, 2027, about 4:50-6 PM PST: the branch `claude/project-thread-iawaib`, restarted from main 1121c20
- Justin answered questions 1-13 on Dec 29 (memory `mlb-justin-answers.md`), not the money ones (14-18). What touches the
  money plan: extensions are priced by FODS's calculator, not the CBA's 150% (question 7); Cole's minus $18M in 2029 is
  real; trade coverage holds for the current season only; fees about $100 at Gwinnett's payroll (the plan's buy-in is
  $97.60). Only the first changes a call. The coordinator's call (Jan 1): rebuild now, mark young players unconfirmed.
- `payroll.py`: `fods_aav`, `fods_war3`, a new `extension_options` (each winter priced from the 3-year WAR in
  `money-plan.json` extension.war; a winter not played or without WAR shows the most WAR at which it pays and counts
  nothing; team-control and arbitration players unconfirmed) and `pick_extensions` (the best priced winter). PA and
  innings from statsapi.mlb.com (a traded player's total row; the first read double-counted Peterson's 2026); WAR only
  where a page shows it: Holliday's 2025, 1.0 (Baseball-Reference via ESPN; FanGraphs 1.3). Searches for the others'
  oWAR gave unlabeled or partial rows, so they are left unpriced with their thresholds.
- Result: Holliday now (2027 offseason, to Mar 23) for 2030-37 at $5.67M, $100.0M of surplus, pays up to a 3-year WAR of
  9.9 (was the 2029 winter at about $14.4M); Sogard now for 2031-33 at FODS's $760K minimum (no 400-PA season), $1.5M;
  both unconfirmed. Marte stays off. 2030 planned $114.1M (was $122.8M), 2031 $106.1M (was $114.0M); 2027-29 the same.
- The fixture now records its inputs (the money file's `inputs`); the $157,555 against $157,683 gap stays (BUG-072).
- Planner: the extension schema takes `war3` and `unconfirmed`; the extension lines name FODS's calculator and the WAR
  mark. Tests: `test_payroll.py` four new extension tests; `mlb-money.test.ts` one.
- Later that evening main gained PR 323 (the tender push) and PR 327 (Kyle's "Sale only": Arozarena and King off the
  bid list, Luzardo a primary, $58.67M of AAV); merged in both times, both sides of the handoff and this log kept. The
  bid list is an input, so the plan was rerun on it: moves the same (the three releases, Holliday and Sogard); 2027 as it
  stands $270.7M ($3.3M under the $274M ceiling; $12.2M with the releases' 2027 part); 2028 planned $237.6M ($6.4M
  under the line, was $3.6M); 2029-31 planned $98.5M / $111.4M / $103.4M; PAR 1,640 / 1,254 / 648 / 548 / 423. At the
  walk-aways the one 2028 restructure is now Luzardo's ($9.1M into 2029), leaving 2028 $10.9M over.

## Catch up on Slack and Justin's answers — Fri Jan 1, 2027, about 4:40-5:30 PM PST: the branch `claude/project-thread-4fylq5`, from main 1121c20
- Kyle (4:40 PM PST): get up to date on everything in Slack, baseball first; Justin answered his questions. Read: the AAA
  Slack from his PC's built-in browser (Justin's DM, #league-announcements, #transactions-feed, Dec 29 to Jan 1), the
  stored `baseball-slack-messages` and `slack-messages` snapshots, the Hawks DMs through 4:42 PM PST (nothing new since
  the GM session's 8:15 AM read), and the live ledger (reads only).
- **Justin answered questions 1-13** (DM, Tue Dec 29, 4:51 PM PST), not 14-18, the money follow-ups. Kyle thanked him
  as if all were answered. Kyle's card "Don't send" (4:49 PM PST): no follow-up to Justin.
- What the answers settle, summarized in `leagues/baseball/sources/justin-2026-12-29.txt` (never his words; the repo is
  public): fees about $100 at Gwinnett's payroll; Cole's 2029 -$18M is real; IBB 1.5 in all (fielding points still open);
  AAA moves to 1 SP and a rotation, tutorial to come; a pitcher is SP or RP; options only for TC and ARB players;
  extensions at FODS's calculator price; bids up to 8 years; a trade covers salary for the current season only; the
  2024-25 CBA is not current; the draft is straight, in the FODS room, a 4-hour clock frozen overnight, an empty queue
  skips the pick. His text put Gwinnett among the top lottery odds, but his own sheet lists it with the 12 playoff teams
  (24th, about 22 after five teams' tax slides); the build follows the sheet. Gwinnett holds no CB pick.
- His league posts (Dec 30-Jan 1, `sources/slack-2026-12-30.txt`): the 2027 calendar, TC salary $780K, extensions and
  restructures open Dec 31, real-life extensions at Spotrac payroll numbers, a new #transactions-feed, QOs on King
  (Worcester), Sale and Arozarena (Indianapolis), the league full again (Lehigh).
- Kyle's card "Yes, reprice those three first" (4:50 PM PST): a QO signing's pick cost is counted before King, Sale and
  Arozarena are bid on; their asks lapse. Handed to the thread "Plan Gwinnett's free-agent bids". The trade finder's
  covered-salary fix went to "Find Gwinnett's next trades", the tender push to "Build Gwinnett's offseason autopilot",
  the money facts to "Plan Gwinnett's money beyond 2027".
- Built: `intake.json` (two sources, fees and the calendar answered, `roster.starters` a doubt for the 1-SP change, six
  new provisions: the CBA out of date, one role per pitcher, current-season trade cover, 8-year bids, the TC salary, the
  draft room and clock), the re-promoted `ruleset.v1.json` (still a draft), `draft.json` (slot 24, plans 22-24, three
  questions left), their tests, `docs/LEAGUE-INTAKE.md`, `docs/BASEBALL-DRAFT-DAY.md`, the handoff, the decisions.
- Hawks: the extension, G-League FA and two-way window closes Jan 1, 9:59:59 PM PT (Memphis, Dec 31); "extend nobody"
  stands.

## Reprice the QO players (Plan Gwinnett's free-agent bids) — Fri Jan 1, 2027, about 4:50-6:05 PM PST: the branch `claude/project-thread-fw7vcs`, from main 1121c20
- Kyle's card (4:50 PM PST, in "Catch up on Slack and Justin's answers"): "Yes, reprice those three first". King
  (Worcester), Sale and Arozarena (Indianapolis) carry qualifying offers: FODS's pending bids (desk read 8:42 AM PST)
  show each at 1y $23,150,000, 46.30 points; the QO page names no pick cost ("Decide by Jan 20. Unchallenged QOs re-sign
  Jan 21 at 11:59 PM ET"), so the CBA's taxpayer row stands: 2nd + 5th and $1M ISBP, then 3rd + 6th.
- The ledger that afternoon: asks for King 5y $7.89M (an answer to Worcester's QO bid), Sale 2y $14.74M, Bohm 5y $9.64M
  and Arozarena 5y $9.10M awaiting his Approve; the three QO asks left to lapse, as his card said.
- `bids.py`: `qo_signings` prices each signing's picks on the draft board's plan (slot 24: $11.97M, then $9.69M; $1M
  of pool money on the first); a QO player's bid starts a point over the QO; the cost comes off his surplus
  (`fair_aav_less`); a third signing and `bidStrategy.skip` players are never targets; `qoCost.kept` is a QO player
  whose cost Kyle takes. `--only` rewrites only the named rows (his Dec 24 "keep the bid list"), moving backups up inside
  the budget; `must` still refuses a plan without its players (it refused the first write, rightly).
- Finding: at full pick value none of the three is worth his price alone (Sale's surplus about $10.9M, Arozarena's
  $10.1M, King's $2.6M). Options on the approved list: all three 1,662 PAR, Sale only 1,651 (1st by 59), none 1,587 (2nd,
  5 behind Jacksonville's 1,592), Sale and Arozarena 1,639. Card to Kyle, "Sale only" recommended; PR 327 opened on it
  (pnpm check 3,801 and the Python suite; CI passed). Kyle chose **"Sale only"** at 5:53 PM PST, then "Merge once CI passes" at 6:14 PM PST; main (PRs 323 and 325) merged in
  twice, both sides kept, pnpm check 3,807 and the Python suite passed on the result.
- The offseason autopilot thread noted "now" bids can reach his Approve before Jan 21 and `lateFrom` is Feb 1; both
  stay (a bid over a QO has to be in before Jan 21, 11:59 PM ET, and "now" does that).

## Why no tender push reached Kyle (Build Gwinnett's offseason autopilot) — Fri Jan 1, 2027, about 4:50-6:00 PM PST: the branch `claude/project-thread-s4tii7`, from main 1121c205
- Asked after Kyle's "get up to date with everything ... justin answered all my questions": FODS opened the tenders on
  Dec 30 (the commissioner set the 2027 TC salary, $780,000; the non-tender deadline is Tue Jan 12), and no tender push
  reached him.
- Cause (read-only SQL on the live snapshots): the push was once a season, id `tenders:2027`, and "open" meant the
  Team Control page mentions a plan name. FODS's rollover (Dec 12, 2:25 AM PST) listed his TC players while the page
  still said the commissioner hadn't set the TC salary, so the push fired that morning (9:01 AM PST), before tenders
  could be sent; every `baseball-moves-pushed` since carries the id, so the real opening on Dec 30 was quiet.
- Also found: FODS's Team Control page (desk read Jan 1, 8:42 AM PST) lists 16 players; the plan's tender list has 11,
  two of them (Holliday, Blanco) in arbitration years on FODS (ARB1) and not on that page. The other 9 tenders and the 7
  non-tenders are exactly the 16.
- Built: `tenderNotice` opens only once the page shows the season's TC salary and lists players; splits the calls by the
  page's table and FODS's contract words (ARB years: accept or decline when the real-life figure comes in, CBA
  Arbitration); names a page player the plan has no call on; reads a call off the page as done. The deadline comes from
  FODS's calendar ("Non-Tender Deadline for Team Control", `tenderDeadlineFrom`), else the plan's `tenders.deadline`
  (2027-01-12). The worker pushes `tenders-open:<season>` once (the old id no longer counts) and `tenders-remind:<season>`
  once, `remindDays` (3) before the deadline, while calls are left. Kyle still sends them on FODS himself.
- Checked the offseason autopilot's other dates against the 2027 calendar (Justin, Dec 30): `activeUntil` Mar 23 is the
  extension and spring-invite deadline, the day before Opening Day; the restructure is used (1/1, Woodruff); `lateFrom`
  Feb 1 and bids before MLB free agency opens (Jan 21) were passed to the bids thread, which is repricing the QO'd
  targets.

## Covers for the current season only (Find Gwinnett's next trades) — Fri Jan 1, 2027, about 4:45-5:15 PM PST: the branch `claude/project-thread-t93sre`, from main 1121c20
- Kyle (Jan 1, 4:40 PM PST, project chat): Justin answered his questions. Q9, the commissioner in a Slack DM to Kyle,
  Dec 29 2026: covered salary counts for the current season only; future years can't be covered. The trade finder had
  held a cover for every year of the contract.
- `mlb/src/fa_mlb/trades.py`: `Realism.cover_seasons` from `offseason-2027.json` `trades.rules.coverSeasons` (1, with
  its source; replaces `coverOpenQuestion`); `Side.gain`, `surplus_view`, `receive_view` and `neutral_balance` hold the
  cover only for seasons before it. Test: a two-year contract half covered costs its receiver half in 2027 and all in
  2028, on both sides and in the neutral balance.
- The desk's trade block of Jan 1 (snapshot `baseball-desk-read`, read 8:42 AM PST) recorded as
  `fixtures/baseball/fods/trade-block-aaa-2027-01-01.json` (39 players, 14 teams; checked against the snapshot).
- Reruns (Dec 10 rosters, values v5): the sheet (asOf 2027-01-02, pitchable to Jan 23) has seven gets, was four,
  Reynolds first. The same seven come out under the old rule: the covered gets send Musgrove or Lukes, whose contracts
  end after 2027. The answer removes five covered salary moves (Cole, Webb) and Peterson's from the plan's package.
- The ledger (read only): no Gwinnett pitch is waiting or sent. Two expired, untapped pitches carried a cover: Peterson
  at 50% + Mazur to Columbus (Dec 23, Dec 30), which Columbus would now read at -$19.7M, and Roupp + Musgrove at 50% to
  Lehigh Valley (Dec 27), unchanged.
- Docs: `BASEBALL-TRADES.md` (the rule, the rerun), `BASEBALL-TRADE-AGENT.md`, `ARCHITECTURE.md`, `HANDOFF.md`,
  `DECISIONS.md`.
- PR 325 merged on Kyle's card "Merge it" (Fri Jan 1, 5:53 PM PST), after main's PR 323 was merged into it.
