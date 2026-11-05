# Hawks free agents (Points & Lineups, Scouting)

Built Oct 28 2026 on Kyle's pick "A" (the build plan's free-agent suggestions). Two lists on the League tab every
night, each free agent's signing routes under the CBA with what is open, a push when one would start, and a thumbs-up
that drafts the post. **Nothing here signs anyone**: in-season signings go through the player's agent (a standard
contract or a two-way) or a G-League bid on WordPress, all made by Kyle (CBA Pg. 11-12; claims and drops are off on
Fantrax).

## Kyle's choices (Oct 28 2026, multiple choice; `leagues/hawks/front-office.json` → `freeAgents`)
1. **G-League claims are open anytime** during the season. The CBA (Pg. 4) says G-League free agency "opens at some
   point in August"; Kyle's reading of the league's practice is the source for in-season claims.
2. **Both lists, 10 each**: "Help now" and "Stash for 2029-30".
3. **A push when one would start**: at the 9 AM plan run, once per player.
4. **A thumbs-up drafts the post**: Operations drafts the agent offer or the G-League bid for WordPress, and "post
   it" goes on the to-do (Done / Skip).

## Where the free agents come from
- **Fantrax's own list**, read in the nightly league sweep's one Browserless session after the 30 rosters
  (`@fa/connector-fantrax` `fetchFreeAgents`: `getPlayerStats` with `statusOrTeamFilter: "ALL_AVAILABLE"`, up to 3
  pages of 100, best first by season score; a read on the connector's allow list). **Verified** on Fantrax's answer
  of Oct 28 2026 (`fixtures/hawks/fantrax/players-2026-10-29.json`: rows under `statsTable`, paging in
  `paginatedResultSet`, 743 available in 8 pages, `teamShortName` "(N/A)" for a player on no NBA team); the parser
  takes any rows carrying a `scorer`, the first page is still archived weekly as a `fantrax-players` snapshot, and
  every id on any of the 30 rosters read that night is dropped (a filter Fantrax ignored can never list a rostered
  player).
- **ESPN's rosters stand in** when Fantrax's list cannot be read, only when all 30 rosters were read (a team not read
  would make its players look free): ESPN's NBA players minus every rostered player matched to an ESPN id; ids
  `espn:<id>`, and the page says to check he is free on Fantrax.

## How they are valued and listed (`@fa/planner` `nba/free-agents.ts`, rules not fits)
- Each free agent is valued exactly as the Hawks' own players (`hawksTeamValues`: this season's rest of season with
  the newest injury report, the dynasty curve's later seasons), with one difference: **the namesake guard** (Oct 29
  2026). The first full sweep listed "Jalen Johnson" (Fantrax `067x0`, a guard on no NBA team) first on the stash
  list, valued at +23.1 a game from the Hawks star's ESPN record: the pool was matched to ESPN by name alone, and the
  star himself is on Washington's roster. Now every name match of a pool player goes through `@fa/planner`
  `NameGuard` (`resolveNbaIds` for ESPN's rosters, `dynastyPlayerInputs` for the past seasons' lines; the draft slot
  needs an ESPN id first): it may not land on an ESPN player a rostered player already resolves to
  (`heldAthletes`: the crosswalk, a unique current name, else a unique past-season name, over all 30 rosters), and a
  player Fantrax shows on no NBA team may not take one ESPN lists on a team. A refused player has no history, so he is
  never listed; the snapshot's `namesakes` names each with the reason, and the lists' notes say so. The crosswalk
  (`leagues/hawks/espn-ids.json`, checked by hand) is never refused. On the Oct 28 pool the second rule would have
  refused only the namesake: the other players on no NBA team (Blake Wesley, Kennedy Chandler, ...) are on no ESPN
  roster either and keep their past seasons.
- **Help now**: his rest-of-season points added to an open main-roster spot, lineup-weighted as the trade grades are
  (the best six in full, the rest × 0.3), per remaining team game; with the main roster full, in place of the weakest.
  "Would start" when his rest-of-season value beats the sixth best's. Ten, best first, only gains above zero.
- **Stash for 2029-30**: 25 or under (age on June 30 of this season's end year), by projected 2029-30 points, against
  that season's starter line (the (6 × teams read)th-best value in the league map) when known. Ten.
- Each pick also carries his gain across Kyle's five-season window, weighted 0.5 / 0.7 / 0.9 / 1.0 / 1.0 like every Hawks
  trade grade (Kyle, Nov 5 2026; it was × 0.9 a season), as the trade ideas count it.

## The routes (CBA Pg. 3-4, 7-8)
- **Two-way**: fewer than 82 NBA games, not drafted in this league, a two-way slot (3), announced by Jan 1; $1.50M /
  $2.00M / $2.00M cap hold, off the payroll and out of salary matching. Open is never certain here: whether he was
  drafted in this league is not known, so an eligible player is "check".
- **G-League claim**: the same eligibility, a G-League spot (10 in all, two-ways included), bids from $1k in $1k steps
  from the $100k budget, won after 24 hours on WordPress; rights for two seasons.
- **Standard contract through his agent**: a main-roster spot (15, two-ways included); over the soft cap the methods
  are the minimum exception (salary by tenure, the league office sheet, not read here), the BAE when FODS shows it
  eligible (2 years at 5%), what is left of the MLE; the league fee per $1M at the Hawks' payroll (`taxBill`) and the
  room under the luxury tax line (crossing it turns the MLE into the taxpayer MLE).
- NBA games: this season's box scores plus the three past seasons the dynasty values load; the count is the whole
  career only when ESPN's `experience_years` fits inside those seasons, else the two-way and G-League routes say to
  check his career total.
- The suggested route: Help now → a two-way if not closed, else standard; Stash → a G-League claim, else a two-way,
  else standard.

## Where it runs
- `apps/worker/src/lib/hawks-free-agents.ts`: `buildFreeAgents` (in `sweepHawksLeague` after the map; a failure never
  costs the map or the ideas) → the `hawks-free-agents` snapshot; `freeAgentPush` (each Hawks plan run, after the
  contract reminders): the would-starters of the latest list never pushed before (`hawks-fa-pushed` snapshot), one
  push that opens the League tab. A list built before the namesake guard (no `namesakes` field) never pushes.
- The site: the League tab's "Free agents" section (`components/FreeAgents.tsx`, `lib/free-agents.ts`): both lists,
  every route (green open, amber check, red closed), 👍 with a route picker → a by-hand `contract` row with the
  drafted post (`draftSigningPost`), shown under "Drafted posts" and on the to-do; a liked player shows "on your
  to-do". The contract reminders expire only their own deadline rows, never a drafted signing.
- Browserless: the pool is 1-3 more calls in the sweep's session (seconds; no new unit to speak of).

## Known limits
- Not caught by the namesake guard: two pool entries with one name, both shown on an NBA team by Fantrax, while the
  real player is a free agent too: both take his record and the list shows him twice (two such players in the NBA
  make ESPN's match ambiguous, and then neither is valued).
- The minimum salary by tenure is on the league office sheet, not read: the standard route gives the method and the
  fee rate, not the salary.
- Whether a player was drafted in this league is not known here: every two-way and G-League route stays a check.
- Without FODS's cap figures (`FODS_COOKIE`) the slots come from Fantrax's counts and the money is not shown.
