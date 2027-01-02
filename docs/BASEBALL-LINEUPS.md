# Gwinnett's lineups, pickups and IL moves

Kyle's card, Fri Dec 11 2026, 8:19 AM PST, on "How should Gwinnett's daily lineups and pickups run once the 2027
season starts?": **"Lineups auto, pickups on Approve"** ("Each game day the best lineup is saved on FODS by itself and
the push lists what changed; every bid, claim, call-up or IL move waits for your one tap"). In force from MLB's 2027
opening day (Mar 24); nothing runs before it. The ledger: `set_lineup` at `auto`, `fa_bid`, `waiver_claim` and
`roster_move` at Approve (`leagues/leagues.json` and `leagues/autopilot.json` → `gwinnett`). **While the ruleset is a draft** (Kyle's card, Dec 17 2026: "Ask me until it's accepted"; audit B-10) each lineup the autopilot would save by itself waits for his Approve instead; the saves start by themselves once `leagues/baseball/ruleset.v1.json` is accepted. **Nor until a game day's page has
been seen** (audit X-04, Dec 22 2026): the only real Lineup page (Dec 11 2026) was an off day with no locked or injured
row, so every save also waits for Approve while `lineups.json` `gameDayCapture` is null. A session sets it to a recorded
game-day page (a locked row and an injured row) once the reader's test passes on it. The site says the same (audit
BUG-032; its recommended reading, Kyle's "fix it all", Dec 28 2026): the Autopilot page shows Gwinnett's lineups as
"Approve (until the ruleset is accepted and a game-day page is captured)", not a green Auto, and the Lineup card before
the first run says each save waits for his Approve; both read the same two files as the worker's gate (`@fa/autopilot`
`gwinnettLineupHolds`). A newer lineup for the day, waiting on him or saved by itself, closes the older one still waiting
(audit BUG-017: approving the older one hours later saved its stale lineup over the newer plan).

## The day

| When (PT) | What | Browserless |
| --- | --- | --- |
| 4 AM | `daily-planner` books the morning run on a regular-season day (`leagues/baseball/lineups.json` `regularSeason`), and on each of the 7 days before it (`spring`) | none |
| 8:30 AM, Mar 17-23 | `gwinnett-lineup` (spring roster check, no lineup): FODS's roster page, where MLB has each player and MLB's season dates; who would come up on Opening Day, none proposed before it (audit BUG-042, `docs/BASEBALL-SPRING.md`) | about 2 |
| 40 min before a game of Gwinnett's clubs that starts before 9:10 AM PT | `gwinnett-lineup` (early, audit D-21): booked the day before by the morning run (on Opening Day's eve by the spring check) from tomorrow's schedule, read in the same MLB connection; it saves the lineup as a later-slate run does, and the 8:30 run still comes | about 2, on those few days |
| 8:30 AM | `gwinnett-lineup` (morning): MLB's schedule, yesterday's and today's roster moves and where MLB has each player (one connection), FODS's Lineup page; saves the best lineup; IL moves; call-ups; on Mondays the pickups; books the later runs | about 2 |
| 40 min before each later slate (at most 2) | `gwinnett-lineup` (follow-up): MLB's schedule again (the batting orders posted since) and where MLB has each player (the same connection); FODS only when the best lineup differs from the one saved | about 1, 2 with FODS |
| every 15 min, 9 AM-7 PM, and on Approve | `hawks-execute` runs approved roster moves and any approved lineup left for today | about 1 per approved row |

**When players lock** is still a question for Justin (audit D-21; `leagues/baseball/intake.json` `lineup.lock`, status
doubt): the design assumes each player locks at his own game's first pitch. If the whole lineup locks at the day's first
pitch, the later-slate runs cannot save anything and one save before the first pitch is all there is; that change waits
for his answer.

A slate is the games starting within two hours of the first one; the morning run looks at the clubs of Gwinnett's
active players. With more later slates than runs, the runs go to the slates with the most of Gwinnett's players, a tie
to the later one (audit D-19, Dec 22 2026: the two earliest used to take both, so the evening slate, where most games
are, was often never rechecked). About 3-4 units a game day, ~110 a month in season (CLAUDE.md → Commands → the Browserless budget).
An off day (no regular-season game, the All-Star break) costs one short MLB read and opens no FODS browser.

**When a run stops** (audit R-02, Dec 17 2026): the later slates are booked as soon as MLB's schedule is read, and again
from the stopped run (the clubs of the last stored Lineup page, else every club playing); a morning run that set no
lineup is tried again 30 minutes on, twice at most; a planner started after 8:30 AM PT books the morning run for now
when no morning run of the day (or its retry) left a heartbeat (until 8 PM PT; audit BUG-069: the early run before an
11 AM Eastern game is a later slate's, and its heartbeat used to keep the morning's IL moves, call-ups and pickups from
being booked). The push says whether the lineup was saved before the
stop and the time of the next booked try. A start time MLB has not set (`startTimeTBD`) is no first pitch: the club
takes the slate's earliest known start. **Held** (audit R-03): with Stop on, a pause or an open blocking exception for
Gwinnett the save posts nothing and says so once a day (`gwinnett-lineup-held`). **Made again** (audit B-05): a lineup
whose row failed, expired or was cancelled by policy is recorded again as its next revision when the page read by this
run (newer than the row's end) still differs; never one Kyle rejected. The roster page failing after the save leaves
the lineup's result as it is and says the IL moves, call-ups and pickups were not looked at (`gwinnett-moves-not-read`).
A pitcher who is MLB's probable starter is valued as a starter that day whatever his role rating. **The watchdog**
(audit R-04) follows each booked run by its heartbeat (`lib/watchdog.ts`).

## The lineup (`@fa/planner/mlb-lineup`)

Each player's expected FODS points today, from the projection model's 2027 values (`leagues/baseball/day-rates-2027.json`,
made by `pnpm baseball:rates <values-league.csv> <values-free-agents.csv>` from the thread "Build the baseball
projection model"'s files):

- **Hitter**: points per start (season points over plate appearances / 4.2) × his starts today. A posted batting order
  decides it (in = a start, out = none); before it is posted, his share of the club's games (starts / 162). A
  doubleheader counts each game on its own (audit BUG-011): in one posted order of two is one start, and a game not
  posted yet counts at his share. A two-way player (FODS's TWP) counts as a hitter only (audit BUG-052; its recommended
  reading, Kyle's "fix it all", Dec 28 2026: FODS lists him at UT); the rates file gets his row at the Mar 18 rebuild.
- **Starting pitcher**: points per start when MLB lists him as a probable starter today; nothing otherwise (a starter
  who does not pitch scores nothing); a fifth of a start when his club has not named its starter yet.
- **Reliever**: points per appearance (innings / 1.0) × his share of the club's games.
- **No game** (off day, postponed): 0. A player the rates file does not have gets a replacement-level line and the
  plan says so.
- **Not with his club** (audit D-18, Dec 22 2026): 0 while MLB has him on its injured list, in the minors or without a
  club (the Stats API's roster entries, read in every run's MLB connection), since FODS's own IL shows only once Kyle
  approves the IL move. A move MLB made today wins over that read (placed, optioned, designated, released: out;
  activated, called up: back), and a player in today's posted order or listed as a probable starter always counts.

The lineup itself is `@fa/decisions` `optimizeLineup` (exact) over the slots FODS offers each player (its own
eligibility) and the smaller of FODS's footnote and the CBA per slot. **FODS's Lineup page says 1 SP, the CBA 2
SP** (a question for Justin): the lineup uses 1 until it is settled, and every plan says so. It always fills a slot
when anyone can play it (Kyle's rule from the Hawks, Nov 24 2026). Rows past first pitch keep their slot; IL and
minors rows are never moved. **A row the lineup cannot move that sits at a starting slot holds that slot** (audit
BUG-039): the plan fills only what is left of it and says who was kept where (it used to plan a full set beside him, and
the save was refused as one too many at the slot). A property test checks that no plan from a parsed page breaks FODS's
counts. **The reader fails closed** (audit X-04): a row is locked on any lock sign (a `locked`
class on it or anything in it, as the page's legend dot is drawn, a lock icon, a disabled select, a slot sent from a
hidden input, `data-locked`), injured on any injury sign (an IL or IR tag or class, the IL or IR slot: the legend says
"MINORS / IR"), and held where it is when its selected slot is one the reader does not know. A page that lets nothing
move says so in the plan's notes. The save is FODS's own form (`/baseball/lineup/submit`), read before, confirmed only from
the re-read (`@fa/connector-fods` `setBaseballLineup`). The CBA counts benching a star as tanking: the lineup only ever
sits a player for a reason the push gives (no game, not in the posted order, not today's starter).

**An approved lineup** (audit D-20, Dec 22 2026) is saved by `hawks-execute` when Kyle taps, often hours after the
plan. When it can no longer go as approved on the page read then (a player in it locked since, or gone), it is not
refused whole: the lineup is re-planned on that page by the values the approved plan gave each player (kept on the row,
`explanation.values`), the locked rows where they are, and the push lists every move left out or changed from what he
approved.

The push after a save: "Gwinnett lineup saved: N changes", the biggest starts first ("In SP: Logan Webb (probable
starter)"), then who sits and why, and the projected points. The site's **Lineup** tab under `/l/gwinnett` shows the
newest run.

## In season: the rest-of-season blend (built Dec 23 2026, on from Opening Day)

The model study's stage 5 (`mlb/studies/PREREG-model-v5.md`, `docs/BASEBALL-MODEL-V5.md`) adopted a blend of each
player's preseason rate with his season so far: rate = (p0·K + points so far) / (K + PA or outs so far), K = 850 PA
for hitters, 290 outs for starters, 110 for relievers (`mlb/models/ros-v1.json`; the same in
`leagues/baseball/lineups.json` `inSeason.k`, a test ties them). The blended part is batting points (no fielding) and
pitchers' core points (no quality starts, no-hitters or perfect games); the rest of the day rate stays as preseason.
With `inSeason.on` true, each lineup run after the regular season's first day reads MLB's season stats (hitting and
pitching, two JSON reads in the run's one MLB connection: `@fa/ingest` `mlbSeasonStatsUrl`) and moves every rate by
`inSeasonRates` before the plan; a failed read warns and the run saves on the preseason rates. It needs `preRate` and
`preUnit` in the rates file, which only a file made from the Dec 23 values tables has (an older file reads the same as
before). On since Kyle's card of Dec 24 2026 ("Merge, on for Opening Day"): it acts from Mar 25 2027, on the day
rates rebuilt on Mar 18.

## IL moves (`@fa/planner/mlb-pickups` `ilMoveIdeas`)

Each season morning, the IL as it stands (`@fa/ingest` `ilStandings`, audit R-12, Dec 22 2026): where MLB's roster has
each player now (an MLB club's D7/D10/D15/D60 = on its IL, with that length; its active roster = off), with yesterday's
and today's transactions (`parseMlbRosterEvents`) winning only when dated today (the roster read can lag them). So a
player placed before Opening Day, in the All-Star break or on a morning the run failed is still seen the next morning:

- **A Gwinnett active player on MLB's IL**: FODS's IL (10 days for a hitter, 15 for a pitcher, 60 for MLB's 60; the
  7-day concussion list → 10) and the best call-up for his spot: a 40-man player in the minors who plays his position,
  else one of his role; a player off the 40-man only when the 40-man has a spot (a 60-day IL move opens one). Only one
  MLB has on an active roster comes up (audit BUG-006: one MLB has in the minors scores nothing, and the 3-day hold kept
  him up for days); with nobody who fits up, the IL move goes alone and the push says a pickup may fill the spot.
  A call-up from off the 40-man is two steps, the 40-man then the 26-man (FODS's `40man` move alone leaves him in the
  40-man's minors; fixed Dec 16 2026).
- **A Gwinnett player on FODS's IL whom MLB activated**: back on the 26-man, after optioning the least projected
  optionable active player of his role when the 26-man is full. FODS warns that a refused activation leaves the whole
  lineup scoring 0 until fixed, so an activation without both rooms is never tried: the push says what Kyle must clear.

One `roster_move` row per event, its steps in order, one tap for all of them; the executor stops at the first step FODS
refuses (and opens an exception when a step before it went through). A FODS sign-in or a Browserless browser that does
not open before the first step leaves the row approved for the next pass and says the sign-in once (audit BUG-012: the
connector used to return it as a failed move, so the row failed, no sign-in hold opened and the player was left alone 3
days); after a step went through, such a stop fails the row behind an exception like any stop part way.


## Call-ups (`@fa/planner/mlb-pickups` `callUpIdeas`; `docs/BASEBALL-SPRING.md`)

Each season morning (the week before Opening Day only says who would come up: `docs/BASEBALL-SPRING.md`, audit
BUG-042), where MLB has every Gwinnett player (the Stats API's
people with their roster entries, `@fa/ingest` `parseMlbPeople`): a minor leaguer MLB has on an active roster comes up
for the active player of his side who scores least now (one MLB has in the minors or without a club first; never one
of the last two catchers for a non-catcher), when the
season left times the difference is 15 points or more (`callUps`); option, 40-man and call-up in one `roster_move` row
for Kyle's Approve. Someone who cannot be optioned is his DFA or release: the push says so and the row has no steps.
Starters count against the six as the commissioner counts them (Dec 29 2026): every pitcher listed at SP, one listed
at SP and RP too (`fodsSpCounts`; `spring-2027.json` `roster.spCount`).
## Pickups (`pickupIdeas`, Mondays)

What a player adds to Gwinnett's projected points for the rest of the season, against the man he would replace: a
hitter, the best season lineup with him less without him; a pitcher, what he adds to Gwinnett's SP and RP slot-days
over the days left, with the six starters FODS counts kept (`slotAwareGain`, the pitching plan:
`docs/BASEBALL-PITCHING.md`; without the plan's matchup file: his points less the fifth-best active starter's or the
fourth-best active reliever's). Two ideas at most, each worth 15 points or more. Candidates: the
rates file's players not on an AAA roster (the desk's Monday read of all 30, `baseball-league-rosters`) and the
waiver wire (the desk's read). Each free agent is checked on FODS's Player Database first (the model's free-agent list
is not FODS's: on Dec 11 some of its top names were not in AAA's pool at all); one that is not there is skipped.

- **Free agent**: an `fa_bid` row for Kyle's Approve, a one-year bid at the league minimum ($780,000 in 2027: in-season
  deals are one year, CBA "Free Agency"; 1.56 bid points), walking away at 2× (a gain of 40+) or 4× (80+), inside the
  money Kyle allowed (up to $30M over the 2027 tax line since his card of Dec 16 2026; $20M before). The offseason autopilot's bid writer sends it (payload
  `{ player, fodsId, years: 1, aav, points, maxAav, source: "pickups" }`).
- **Waiver claim**: told only (`alerted`): FODS's claim button has not been read yet, so Kyle claims him himself.
- **Roster room**: a full 40-man (40/40 on Dec 10) means a release or DFA first, Kyle's own move (the write gate
  refuses both); the push names the least projected 40-man player. A full 26-man: who goes down.

## The season's dates (audit R-23)

`leagues/baseball/lineups.json` holds one season (2027, `regularSeason` from MLB's Stats API): no run is booked
outside it. So that a moved or finished season is never quiet, the news watch's morning read (`baseball-news`, every
morning of the year) checks the dates in its one MLB connection (no unit more), from Feb 1:

- From Feb 1 of the season's year to Opening Day's eve, MLB's dates for that season (`/api/v1/seasons/<year>`): if
  Opening Day or the last day moved, Kyle is told (the spring check of the 7 days before Opening Day still does the
  same).
- From Feb 1 of any later year, the config has run out: Kyle is told that no lineup run, spring check or call-up will
  happen that year, with MLB's new dates when they read, until a chat on the repo moves `season`, `regularSeason`,
  `ratesPath` and `pitching.matchupsPath` (with that season's day rates and matchup file).

- Before Opening Day (from Feb 1, and in the spring check), the day rates against the player values (audit H-17):
  rates made before `fixtures/models/mlb-values-<season>.json`'s `modelDate` mean the lineups, call-ups and pickups
  would run on older projections than the report, rivals, deadline and money pages; a chat reruns
  `pnpm baseball:rates` on the values' tables.

Each is a non-blocking exception `gwinnett-season-dates` and one push to the lineup page; while it stands open, or
for a week after it is closed, it is not told again. The rates, values and matchup files are read by their shape
(`parseDayRatesFile`, `parseMlbValuesFile`, `parseMatchupFile`): a file of the wrong shape fails the run, naming the
field, where a type cast let it run on as missing numbers.

## What is not done (yet)

- **In-season form**: built (above), on from Opening Day.
- **The rates are still the Dec 11 values** (audit H-17, Dec 23 2026): 17 tests pin the Dec 11 numbers. A rebuilt
  file on the batch 2 model is side by side in `/mnt/project-files/mlb-model-v5/day-rates-2027.json` (4,899 players,
  every in-force player but one: a player the playing time leaves at 0 now keeps his rate at a start rate of 0, so the
  94 rostered players the Dec 17 refit dropped are back), Gwinnett's beside the file in force in
  `day-rates-gwinnett-compare.csv`. The best day to rebuild is Mar 18 2027, the first day with the spring facts
  (`docs/BASEBALL-MODEL-V5.md`). Kyle's card of Dec 24 2026 ("Merge, on for Opening Day") says rebuild it then: `fa-mlb values` on Mar 18, then
  `pnpm baseball:rates`, the 17 tests moved to the new numbers, and a jobs deploy before Mar 24; the check above
  tells him from Feb 1 until it is done.
- **Platoons** (a hitter against a left- or right-handed starter) are not in the day value. A start's matchup
  (opponent against his hand, park, home) is, when the pitching plan's study adopted it (`docs/BASEBALL-PITCHING.md`).
- **Waiver claims** need FODS's claim form captured once the wire has a player.
- **The SP count** (1 or 2) waits on Justin. The values count six starters, the season's count (the CBA's six on the
  26-man), beside the ruleset's daily hitters and four relievers; tests tie that copy, the Python model's
  (`mlb/src/fa_mlb/league.py`), the writer's slots and the site's slot order to `ruleset.v1.json` (audit H-10). If
  Justin answers 1, the values overrate starters: the value files and the bid list are rerun then.
- **Two-way players** count as hitters only (audit BUG-052, above); no starter's value on his start days.
- **A real game-day Lineup page** (audit X-04, BUG-039): the planner now holds a kept row's slot, but the page with a
  locked and an injured row can only be captured on a game day (Mar 25 2027 on); `gameDayCapture` stays null until then.

## Files

`leagues/baseball/lineups.json` (the config), `leagues/baseball/day-rates-2027.json` (the rates), `tools/baseball-rates.ts`,
`packages/ingest/src/mlb/schedule.ts` and `transactions.ts` (MLB's Stats API, through Browserless like ESPN's),
`packages/connectors/fods/src/baseball-lineup.ts`, `baseball-roster-moves.ts`, `baseball-players.ts` (FODS's pages; write
gate kinds `baseball-lineup` and `baseball-roster-move`), `packages/planner/src/mlb/lineup.ts` and `pickups.ts`,
`apps/worker/src/lib/gwinnett.ts`, `apps/worker/src/trigger/gwinnett-lineup.ts`, the site's
`apps/web/components/GwinnettLineup.tsx`. The pitching plan in the same run: `docs/BASEBALL-PITCHING.md`
(`packages/planner/src/mlb/pitching.ts`, `apps/worker/src/lib/gwinnett-pitching.ts`, `apps/web/components/GwinnettPitching.tsx`).
