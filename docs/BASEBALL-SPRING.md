# Gwinnett's spring roster plan and call-ups

Kyle, Dec 16 2026: "lets start all of these" (the project chat's four baseball builds; this one: the depth chart,
prospect call-up timing, and the 40-man and AAA roster limits for Opening Day on Mar 24 2027, all under the CBA).
Direction: his card of Dec 10 2026, "Compete for the NL East". Two parts:

1. **The plan** (`mlb/src/fa_mlb/spring.py`, `fa-mlb spring`): Opening Day's 26-man, the depth chart, who can be
   optioned, the 40-man after the offseason plan's tenders and signings, every roster limit at each step, prospect
   call-up timing and the qualifying-offer watch. Tables only: it moves nothing.
2. **The call-ups** (the lineups autopilot, `apps/worker/src/lib/gwinnett.ts`, `@fa/planner/mlb-pickups`
   `callUpIdeas`): each season morning, a minor leaguer MLB has on an active roster comes up for one who scores less, as
   a `roster_move` row for Kyle's Approve (his card Dec 11 2026, "Lineups auto, pickups on Approve": every call-up waits
   for his tap). The mornings of the week before Opening Day only say who would come up (audit BUG-042, below).

The league's roster rules, each with its source, are in `leagues/baseball/spring-2027.json`.

## The rules it keeps (AAA CBA "Rosters" and "Options", FODS's roster header)
- 26-man: at most 26 (28 from 30 days before the season ends); at least 20 by the CBA, 22 by FODS (the plan keeps 22).
  At most **6 starting pitchers**, every pitcher FODS lists at SP counted, one listed at SP and RP too: the
  commissioner's answer of Dec 29 2026 (a pitcher is an SP or an RP, never both; Nick Martinez counts as an SP until
  he moves to a real-life bullpen, `spring-2027.json` `roster.spCount`). Such a pitcher fills SP slots only. It is the
  stricter count: FODS's own counter showed 5/6 on Dec 16 with Martinez left out. Still open: whether the six stay
  once AAA moves to one SP slot and a rotation (the same answer; a tutorial to come).
- 40-man: 40, counting the 26-man, the DFA'd, the 10/15-day IL and anyone optioned; the 60-day IL does not count.
- Minors: the CBA caps the minors off the 40-man at 100; FODS counts every minor leaguer against 125. Both checked.
- Options: three option years for team-control and arbitration players, one used on the first send-down of a season,
  five send-downs a season; none in the last arbitration year once it is settled; none on a guaranteed contract (the
  commissioner, Dec 29 2026: only team-control and arbitration players are optioned, a veteran's contract goes down
  only through waivers). An optioned hitter stays down 10 days, a pitcher 15. A player on the 26-man today who cannot
  be optioned and is not in the best 26 is Kyle's call ("keep or waive"): keeping him sends down the weakest on his
  side, a starter when he counts as one and the six are full, one who can be optioned first.
- A free agent signed needs room within 24 hours. FODS's QO: on the 26-man for games 1-162 (an option breaks it).

## How the plan picks the 26-man
- Each player's 2027 season comes from the player values (projection v0b, `report.compute`), scored under FODS's
  rules (`--variant rule|observed`).
- **MLB playing time only.** FODS scores MLB games; Marcel's playing time adds 200 PA (25 or 60 IP) to everyone,
  Triple-A regulars included. The plan scales that floor by the player's MLB share of his MLB + Triple-A time over
  three seasons (weights 3/2/1). Chosen by a pre-registered test (`mlb/studies/PREREG-spring-share.md`, results in
  `mlb/studies/results/spring-share-2026-12-16.json`): for players under a 0.5 share, 2025-26 pooled, the error in MLB
  PA fell from 190 to 42 for hitters and in outs from 108 to 22 for pitchers. Projection v0b and the values are
  unchanged (the projection thread's call). A player MLB lists as inactive (released, retired) gets no time. A
  projection already timed by the fitted playing-time model (`pt.py`, `pt_model` "pt-v1", PR #261) is not scaled
  again: the scale applies only to Marcel's playing time (`FA_MLB_PT=off`).
- **A simulated season of daily lineups**, the way the autopilot sets them: each of the 187 days a hitter is in his
  club's lineup with his share of games, a starter is a probable with his, a reliever counts his expected points on a
  day his club plays; FODS's 15 slots (C, 1B, 2B, SS, 3B, 3 OF, UT, 2 SP, 4 RP) are filled by the best that day
  (Hungarian assignment). Ten seasons, seeded (2027), each player's days from his own random stream (common random
  numbers), so a roster's total changes only when who is on it changes.
- **Greedy under the caps**: the player who adds the most next, until 26, never a seventh FODS starter, a minor
  leaguer off the 40-man only while the 40-man has a spot (he takes one).
- Four scenarios: `today` (FODS now, everyone tendered, no signings), `tenders` (the tender calls in force: the tender
  list Kyle sends, `leagues/baseball/offseason-moves.json` `tenders` with his own calls in it, `tender_list`; a player
  not on it takes the offseason planner's call of the day), `plan` (those calls and the signings: the primaries of the
  bid list in force, the same file's `bids`, written by `fa-mlb bids`; on Dec 16 evening Sale, Laureano, Happ,
  Arozarena, Bohm, Bednar, King; without a bid list, the offseason planner's plan in force), and `keep` (the plan with
  the team-control players the planner non-tenders back in the pool: the ones the best 26 takes are worth tendering
  for depth). `--signings "A;B"` replaces the signings. Rerun `fa-mlb spring` whenever either list changes.

## The tables (`/mnt/project-files/mlb-spring/spring-2027-rule-*`)
- `roster`: every player, his contract, the planner's call, options, where MLB has him (the 30 clubs' 40-man rosters
  and his current team: a 40-man, a farm club and level, winter ball, a real-life free agent, inactive), his
  projected and MLB-time points, his place in each scenario, what he adds and what counts.
- `depth`: each lineup slot's starter and the next two (the 26-man first, then the 40-man's minors, then the rest),
  the rotation and the bullpen.
- `moves`: from FODS today to Opening Day in an order that keeps every count legal: who leaves (Kyle's tender pages;
  with what keeping him would add), who is optioned (or, if he cannot be, Kyle's keep-or-DFA), who joins the 40-man,
  who comes up, who signs.
- `limits`: the 26-man, the starters, the 40-man and both minors caps at each step.
- `prospects`: each minor leaguer with value, his level, where he is now, his points once up against the 26-man's
  weakest of his role (never one of the last two catchers), when he can come up, and what to do until then.
- `qualifying-offers`: pending free agents after 2027 against the $23.15M QO.
- `summary.json`: the totals, the depth-tender suggestion, the open questions.

Run: `cd mlb && .venv/bin/fa-mlb spring [--season 2027] [--variant rule] [--roster <desk roster JSON>]` (about 80
seconds; the Stats API reads go through the policy-gated client and its cache). Tests: `mlb/tests/test_spring.py`.

## The call-ups in the autopilot
- **Where MLB has each player**: the Stats API's people with their roster entries (`@fa/ingest` `mlbPeopleUrl`,
  `parseMlbPeople`): an MLB club's entry decides (A = active roster, D10/D15/D60 = IL, MIN/RM = minors); else a farm or
  winter club = minors; no entry or inactive = no club. **In spring "A" is not the 26-man:** until clubs set their
  Opening Day rosters it means on the 40-man and not optioned, and a non-roster invitee shows as no club or minors
  (audit BUG-042).
- **`callUpIdeas`**: a Gwinnett minor leaguer (40-man or not) MLB has on an active roster, best projected first, comes up
  for the Gwinnett active player of his side (hitter for hitter, pitcher for pitcher; a FODS starter for a FODS starter
  when the six are full) who scores least now: one MLB has in the minors or without a club scores nothing, so he goes
  first. A catcher never goes down for a non-catcher when that would leave fewer than two on the 26-man (Kyle tendered
  Pedro Pages as the backup catcher, Dec 16 2026; the same guard on an IL activation). Worth it at 15 points or more for the season left (`callUps.minGain`), three ideas a morning at most. Steps
  in one tap: option the one going down (only if he can be: anyone else is Kyle's DFA or release, said as a need, and
  the idea has no steps), the 40-man for a minor leaguer off it (only with a spot open), the call-up. The executor
  makes each step from FODS's own form, confirmed from the roster page's re-read, and stops at the first FODS refuses.
- **Spring mornings** (`spring.windowDays` 7: Mar 17-23): `daily-planner` books `gwinnett-lineup` at 8:30 AM PT as on a
  season day; with no games it reads FODS's roster page, where MLB has each player and MLB's season dates, and tells
  Kyle once (exception `gwinnett-season-dates`) if MLB's Opening Day is no longer the config's
  (`leagues/baseball/lineups.json` `regularSeason`; the lockout of Dec 2026 can move it: then a chat moves the dates).
  **No call-up is proposed before Opening Day** (audit BUG-042; its recommended reading, Kyle's "fix it all", Dec 28
  2026): MLB's spring "A" is the 40-man, so a minor leaguer who looked up could be sent down a week later and the 3-day
  hold kept him on Gwinnett's 26-man scoring nothing. The morning only says who would come up (`callUpIdeas` with
  `spring`: "on his club's 40-man and not optioned"): one info push "Gwinnett: N would come up on Opening Day" when the
  list differs from the last morning's, and `wouldCallUp` in the snapshot (`callUps` stays empty). The first season
  morning proposes them, each for his Approve, on the rosters clubs have set. Snapshot `gwinnett-roster-check`. About 2
  Browserless units a morning, 14 in all.
- **Season mornings**: the people request rides in the schedule's connection (no unit more), for the players on the
  last read's Lineup page; the call-ups follow the IL moves, which they never touch.
- Also fixed: an IL call-up of a minor leaguer off the 40-man is now two steps, the 40-man then the 26-man (FODS's
  `40man` move puts him on the 40-man's minors, not the 26-man).

## Not done here
Tenders, signings, releases, DFAs and trades stay Kyle's (the offseason autopilot and his own FODS taps). The plan does
not bid: the depth-tender suggestion is a question for him.
