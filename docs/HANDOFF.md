# Handoff — Fri Jan 1, 2027, about 9:30 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How each piece works is in its own doc; how we got
here is in `docs/history/` (the long handoff this replaced: `docs/history/handoff-2026-12-22.md`).

**DMs read through: Fri Jan 1, 4:42 PM PST** (the Hawks Slack read; nothing new since the daily GM session's 8:15 AM
read). Start from the newest `gm-session` snapshot's `session.readThrough` when it is later (`docs/GM-SESSION.md` →
step 1). The AAA Slack (Justin's DM, #league-announcements, #transactions-feed) was read the same afternoon.

## Live now
- **Jobs:** main `fabc6bc` (PR 327, the QO bid costs), deployed by itself Jan 1, 6:30 PM PST (Deploy jobs run
  53236003424, passed); earlier that evening PR 323 (the tender fix, 5:55 PM) and PR 325 (the cover rule, 6:12 PM). A
  merge to `main` that changes what the jobs run deploys itself (PR 309); markdown, tests and the site start nothing.
  The PC deploy (SETUP §2; `C:\Users\Stack\fa-deploy`) is the fallback. **Database:** migrations through 0023.
- **FODS sign-in fixed and proven** (PR 308): Dec 28, 5:07 PM PST a run-out session signed in on the first try. The
  Hawks' Pick Ledger has read well each night since Dec 27 (PR 299). If a refusal returns: `fods-sign-in` in memory.
- **Both audits are merged and live:** Dec 22 (`AUDIT.md`, PRs 291-297) and Dec 27 (77 findings, batches 1-8 in PRs
  316-320, merged Dec 28 on his card "Merge all the fixes"; `audit/AUDIT-2026-12-27.md` in the project files). Open
  questions of either wait on Kyle.
- **HypeSeason is off for the offseason** (Dec 27; Unpause on `/l/hypeseason/settings` after the new NFL season
  checklist, `docs/RULES-IN-DETAIL.md` → HypeSeason).
- **Hawks:** lineups on auto, tanking on purpose; G League and pickups on Approve; the trade push for Kuzma and the block
  runs to **Jan 15** (`docs/DEADLINE-PLAN.md`), pitches on his tap, absorb asks capped at what the league has paid (PR
  321). **The GMs' scouting reports** (his pick Dec 27, `docs/GM-SCOUTING.md`; PR 314, merged on his "merge all", Jan 1,
  10:09 PM PST; live since its deploy at 10:10 PM PST): a page per owner under the League tab (`/l/hawks/league/gms`), a small nudge to the
  pitches' order and a line in each pitch's push to him, never in the owner's DM; prices unchanged; owners' words stay
  in the database. The first reports come with the next league sweep (about 10:40 PM PST): its summary says "scouting:
  29 teams, N league trades". **Extend nobody** (Dec 22) stands: extensions, G-League FA and two-ways close **tonight, 9:59:59 PM PT** (Memphis).
- **Gwinnett:** desk, bids, bid watch, rivals, money, news, draft board and trade agent each morning (`docs/BASEBALL-*.md`),
  bids up to the $274M ceiling on his Approve, proposed again since Dec 28 (PR 301). **Qualifying offers:** King, Sale
  and Arozarena carry one (Dec 31); a taxpayer's first QO signing costs its 2nd and 5th picks and $1M, a second its 3rd
  and 6th, and the bid plan now counts it (`docs/BASEBALL-FA-BIDS.md` → Qualifying offers). His card "Sale only" (Jan 1,
  5:53 PM PST): Arozarena and King off, Luzardo a primary (PR 327, live 6:30 PM PST). His card "Add Bryan Abreu"
  (7:08 PM PST): with Martinez counted as an SP only (Justin's answer 4), a reliever fills the $3.26M left (PR 329,
  merged 7:25 PM PST, live by itself). A bid over a QO must be on FODS before Jan 21,
  11:59 PM ET. FODS still stops bids at 5 years (Justin allows 8, will amend it).
- **Justin's answers (Dec 29, questions 1-13) are in the repo:** the intake and draft ruleset (39 of 50 answered, 90 of
  90 quotes; `docs/LEAGUE-INTAKE.md`) cite `leagues/baseball/sources/justin-2026-12-29.txt` and `slack-2026-12-30.txt`,
  both summaries, not his words. The draft board reads slot 24 (his sheet: no lottery odds, about 22 after the tax
  slides), a 4-hour clock frozen overnight, an empty queue skipping the pick (`docs/BASEBALL-DRAFT-DAY.md`).
- **The 2027 AAA calendar** (Justin, Dec 30; `intake.json` `calendar.keyDates`): Jan 12 draft lottery and non-tender
  deadline; Jan 15 40-man locks and Rule V; Jan 20 QO deadline and MiLB FA; Jan 21 MLB FA; Feb 1 IFA; Mar 23 extension
  and spring-invite deadline; Mar 24 Opening Day; Sep 27 IFA and MiLB FA close. No trade deadline listed. TC salary
  $780K.
- **CI** runs typecheck and tests on every pull request (the repo is public); sessions still run `pnpm check` (no lint
  in CI). Nothing private goes in the repo (CLAUDE.md → Hard rules 8).

## Broken or waiting
- **Justin left questions 14-18 unanswered** (the money follow-ups: the 2028 line, a release against rollover and the
  bill, arb extensions, the repeat-offender reset). Kyle's card Jan 1 "Don't send": no follow-up. Don't offer it again.
- **AAA moves to 1 SP and a rotation** (Justin; his tutorial is coming). The lineups and pitching plan still use the CBA's
  2 SP and 6 active SP (`intake.json` `roster.starters` is a doubt). The rebuild waits on the tutorial. A pitcher is SP
  or RP, never both: the spring plan, the call-ups and the pitching plan count every pitcher FODS lists at SP against
  the six (`spring-2027.json` `roster.spCount`, PR 328); the slot filling does not yet. Every other lineup count holds
  the pitchers `offseason-2027.json` `bidStrategy.pitcherRoles` names (Martinez: SP) to their role: the bid run (PR
  329), the deadline plan (PR 330), and, in the pull request after it, the jobs' shared values read (the rival
  tracker, the report, the bid watch) and the Python money plan, trade finder and offseason planner. The other eight
  RP,SP pitchers on rosters keep both slots there until the league sets their role (the spring count takes them as SP).
- **Options:** only TC and ARB players can be optioned; a guaranteed deal must clear waivers to go down. The spring plan
  goes by both answers: on the bid list in force (with Abreu, PR 329) it scores 5,507 (5,443 without him), Nick
  Martinez ($1.00M guaranteed) is a keep or waive in place of Roupp, and Pages waits in the minors as the second catcher
  (`docs/BASEBALL-SPRING.md`; tables in the project files' `mlb-spring`).
- **Extensions are priced by FODS's calculator**, not the CBA's 150% (the CBA is out of date; Justin will rewrite it).
  The money plan prices them that way since PR 326 (merged on Kyle's "merge", Jan 1 6:50 PM PST; it deploys itself),
  rerun on the "Sale only" list: Holliday now, 2030-37 at $5.67M, and Sogard at $760K, both unconfirmed (no word on
  extending TC or ARB players); 2027 $270.7M, 2028 planned $237.6M, $6.4M under the line (before Abreu's $2.58M).
- **Gwinnett's Rule V plan** (PR 333, merged on Kyle's "merge", Jan 1 9:29 PM PST; it deploys itself;
  `docs/BASEBALL-RULE5.md`): the desk reads FODS's eligible list each morning and `/baseball/rule5` shows the plan, first
  on Sat Jan 2's morning run. First read (554 in AAA, 13 Gwinnett's): protect no one (Tur, $5.7M, 47th of the 407 likely
  left); picks likely there at 24 are $7-9M prospects; any pick costs about $780K against $677K of room under $274M: his
  call. Justin has posted no Rule V rules (don't protect yet, Jan 1); 6 of the plan's 8 rules wait on him.
- **The deadline plan reads the Jan 1 bid list with Martinez an SP** (PR 330, merged on Kyle's card 8:23 PM PST, live
  8:24 PM as Trigger.dev 20270102.8; `docs/BASEBALL-DEADLINE.md` → First reads): $273.3M, $677K of room; Gwinnett
  1,650 on paper, Jacksonville 1,592; buys Adell (Norfolk), Nootbaar (Iowa) and the reliever Gusto (Syracuse), each
  about even on salary; Sale to El Paso if it came to selling. The first run with it is Sat Jan 2's morning.
- **The rival tracker with Martinez an SP** (the pull request after 330; Dec 10 rosters): the plan 1,650, and
  Jacksonville 1,652 if it spends its room well (Yandy Diaz +60), 2 ahead (it read 15 behind while Martinez could
  relieve). The money fixture (Jan 2) was built before the Python side held him to SP: its next rerun picks it up. The
  offer sheet was rerun on it the same evening (six gets: Max Meyer from Tacoma out).
- **Gwinnett's tender list never reached Kyle** when FODS opened the tenders (Dec 30): the once-a-season push had fired
  Dec 12, before the TC salary was set. Fixed in PR 323 (merged Jan 1, 5:54 PM PST; it deploys itself): the push waits
  for the TC salary, splits the calls as FODS's Team Control page holds them, and reminds once 3 days before the Jan 12
  non-tender deadline. He tenders on FODS himself.
- The site's "jobs have stopped" push waits on `CRON_SECRET` (SETUP §18), and **no phone has been signed up since Dec 17**:
  every push goes by Slack. ATMFL's Yahoo tasks stay paused. Never run against Trigger.dev: the 4 AM planner's restart,
  run expiry (R-04, R-21). Hawks market values (MV-c): 5 of 10 trades, next count Tue Jan 5.

## Waiting on Kyle
- **Gwinnett:** tenders and non-tenders on FODS by **Jan 12** (list in `offseason-moves.json`); the release of
  Woodruff, Cortes and Winker (his Dec 21 "wait to hear from Justin"; Justin never answered it): the 2027 part counts
  only if each clears waivers before MLB FA opens Jan 21, so decide by about **Jan 19**; the 2028-31 savings are the same
  any time before Dec 11 2027. Any extension (the plan's Holliday and Sogard) is his on FODS by Mar 23. Accept
  the baseball ruleset. Sale's and Bohm's bid asks run to 10:40 PM PT tonight; the next morning's
  plan asks on PR 327's list.
- iPhone notifications (SETUP §14), HypeSeason's PC part (`restart-loop.cmd`), `CRON_SECRET` on Vercel (he pastes it).
- Open pull requests: Dependabot's 283 and 322 (a session runs `pnpm check` first). On his "merge all" (Jan 1, 9:55 PM PST)
  314, 289, 313 and 307 were merged.
- Hawks: Ben Simmons' disabled player exception ($2.695M, his request to Memphis, until Jan 15).

## Next
1. Tonight 9:59 PM PT: the Hawks' extension window closes with no extension. The morning after PR 323's deploy, about
   9:30 AM PST: "Gwinnett: tenders are open on FODS" (9 tenders, 7 non-tenders); Sat Jan 9 the reminder if FODS still
   lists calls; none after Jan 12.
2. Jan 12: the AAA draft lottery (the board reads the room: set `draft.json` `order.slot` if it differs from 24) and
   the non-tender deadline. The offer sheet (asOf Jan 2, a cover holds for 2027 only, Martinez an SP; six gets) stops Jan 23: rerun
   `fa-mlb trades --today --offers` before then, or once FODS's rosters or block change, and merge it.
3. Jan 15: the Hawks' trade deadline (no pitch after 9 PM PT); AAA 40-man locks and Rule V (don't protect yet, Justin).
   When Justin posts Rule V rules or opens protection: set `leagues/baseball/rule5.json` (each rule's value, status,
   source; `protectOpen`) and merge; the morning plan pushes what changed.
4. Jan 19-21: the releases call; Jan 20 QO deadline and MiLB FA; Jan 21 MLB FA (Sale's bid over his QO in by 11:59 PM
   ET).
5. After each merge that changes the jobs: its Deploy jobs run passed (`gh api`, free). A migration stops at the
   migration check: Set up database on Kyle's OK, then Run workflow.
6. Justin's 1-SP tutorial: rebuild the lineup and pitching plans (their slot filling still lets an SP/RP pitcher take
   an RP slot), settle `roster.starters`. A fielding-points reading is still open (`scoring.rules`).
7. Mar 18 2027: rebuild the day rates (`fa-mlb values`, `pnpm baseball:rates`) and merge before Mar 24; Mar 17-23 the
   spring mornings only say who would come up (BUG-042). Mar 23: the AAA extension deadline.
8. Mar 25 on: capture FODS's Lineup page on the first game day with a locked and an injured row and set `lineups.json`
   `gameDayCapture` (X-04, BUG-039). Until then every Gwinnett lineup waits for his Approve.
9. The morning after PR 326's deploy: the `baseball-money` snapshot shows Holliday and Sogard, unconfirmed, and 2027
   $270.7M. The money file records its inputs since Jan 1 and still prices a point at $157,555 against the values run's
   $157,683 (BUG-072): rerun `pnpm mlb:values` and `fa-mlb money --write-fixture` the same day to find why.
10. Jul 1 2027: check the Hawks' first summer plan (BUG-047). Aug 2027: the new NFL season checklist before Unpause.
