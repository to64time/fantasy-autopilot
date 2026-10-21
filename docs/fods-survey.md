# FODS survey — Front Office Dynasty Sports, the Hawks' league site

Surveyed Tue Oct 20, 2026 from Kyle's signed-in Chrome (Claude in Chrome). Every page was only read (GET); nothing
was saved, submitted or changed. The league rules come from `Dynasty Association CBA.pdf` (Kyle's Downloads, the
2026-27 edition), cited below as "CBA p.N".

## Decisions (Kyle, Oct 20, 2026)
- **FODS was built by someone else, and Kyle is not the commissioner.** The commissioner's office (CBA p.1): Memphis
  Grizzlies (commissioner); Brooklyn, Minnesota and Washington (assistants). The Hawks connect through the website as
  Kyle, the same pattern as Yahoo.
- **Scoring is head-to-head points**, not categories. The site says so ("HEAD-TO-HEAD POINTS · SEASON 2026" on
  Standings, an FP column in every game log), and Kyle confirmed it. CLAUDE.md and PLAN-SUMMARY said categories
  until this survey.
- **First job: daily lineups**, behind Approve at first (the `recommend` rung).
- **Commissioner-only controls are never touched.** Kyle's account sees them anyway (see "Controls the system must
  never use" below). The system only does what any team owner may do for the Hawks.

## The league (CBA)
- 30 teams named after the real NBA franchises: 2 conferences, 6 divisions of 5. Hawks: East, Southeast. GM `to64time`.
- **Lineup** (CBA p.4; the Lineup page agrees): G ×2, F ×2, C ×1, FLEX ×1 = 6 starters. Positions follow Fantrax
  eligibility.
- **Rosters** (CBA p.2): at most 15 active on the main roster (two-ways included), at least 10. IR is unlimited and
  doesn't count. G-League: at most 10 players, at most 3 of them two-way contracts.
- **Schedule** (CBA p.4): 82 "games". Each matchup lasts two days, with one-day matchups and doubleheaders where the NBA
  calendar needs them. Announced once the real NBA schedule is out.
- **Playoffs** (CBA p.4): NBA format, 6 seeds plus a 7-10 play-in per conference, 7-game series. Seeding tiebreakers:
  division winner, head-to-head, fantasy points scored, coin flip.
- **Matchup tiebreakers** (CBA p.4): bench fantasy points, then actual NBA points, then actual NBA assists, then a coin
  flip.
- **Scoring** (CBA p.4): "follows Fantrax's H2H system", linking the league's old Fantrax glossary
  (`fantrax.com/newui/fantasy/scoringCategoryGlossary.go?leagueId=vwi287f5lghx5nni`). That page needs a Fantrax
  sign-in. **The points per stat are not recorded yet.**
- **Trade deadline:** January 15 every season (CBA p.10).
- **Trades** (CBA p.5): based on the current season's salary. Stepien rule: at least one 1st-round pick in any two
  consecutive future drafts (also shown on My Team). Picks are tradeable up to seven years out.
- **Billing:** every salaried player is billed before the season; an unpaid roster scores no points (CBA p.3). My
  Team shows "NEED BILLING: YES" for 2026-27.
- The CBA also covers the cap, exceptions, aprons, bird rights, agents and free agency, buyouts and retirements. Those
  rules belong in `leagues/hawks/ruleset.v1.json` with page citations. Every irreversible cap move needs Kyle's approval
  (CLAUDE.md).

## Pages (all under `https://frontofficedynastysports.com`)
| Page | Address | What it shows |
| --- | --- | --- |
| Home | `/nba/home` | Season label, franchise card, recent activity |
| My Team | `/nba/my-team` | Cap space (soft cap, tax, aprons), MLE/BAE used and left, trade salary rule (125% + $100k), roster counts (15-man, two-way, G-League, IR), the 15-man and G-League units with 5-year salaries, 33 draft picks with Stepien status, extension-eligible players |
| Lineup | `/nba/lineup` | The day's lineup: 6 starter slots, bench, IR, minors; prev/next-day buttons |
| Cap table | `/nba/team/<team uuid>/cap-table` | 10-year salary table; CSV export |
| Player | `/nba/player/<player uuid>` | Bio, owner, last 10 games (MIN PTS REB AST STL BLK TO FG 3P FP) |
| Rosters | `/nba/league/rosters` | All 30 franchises by division, with salaries |
| Standings | `/nba/standings` | W L T PCT PF PA STRK (all 0 on Oct 20) |
| Matchups / Scoreboard | `/nba/matchups`, `/nba/scoreboard` | "No schedule yet" on Oct 20: the commissioner hasn't generated one |
| Calendar | `/nba/key-dates` | Empty on Oct 20 (no trade deadline, FA window or opening day entered) |
| Activity | `/nba/activity` | Every transaction, newest first (100 rows) |
| Free agents | `/nba/free-agents?q=&pos=&team=` | 1,173 free agents; status (UFA etc.), 2026 cap, "Interested"; agent-based signing (RACE, INTEL) |
| G-League FA | `/nba/gleague-fa` | Team budgets ($100k), bids, closing times |
| My Offers | `/nba/my-offers` | Outgoing FA offers and their status |
| Trades | `/nba/trades`, `/nba/trade-machine`, `/nba/trade-block` | Pending proposals, the two-team trade machine with live cap math |
| Waiver Wire | `/nba/waivers` | "MODULE PENDING DEPLOYMENT … ships in Slice 4 alongside trades" |

Team uuid for the Hawks: `11111111-1111-1111-1111-aaaaaaaa0011` (from the cap-table link). Players have uuids, not
NBA ids. The player page shows `NBA-<id>` in its bio line (Jordan Poole: `NBA-666848`), which can anchor a crosswalk.

## How changes are sent
- **Lineup:** the Save Lineup button runs page script that sends `POST /nba/lineup/submit` with a JSON body
  `{ team_id, date, slots }` (Content-Type `application/json`). There's no CSRF token in the request; the session
  cookie signs it in. **Read from the page script on Oct 20 (evening):** `slots` is `{ [playerUuid]: slot }` for every
  rostered player, slot ∈ `G F C FLX BENCH IR MINORS`; the page's `SLOT_CAPS` are G 2, F 2, C 1, FLX 1, BENCH 9,
  IR -1 (unlimited), MINORS 10, and eligibility is by position token (PG/SG/G → G, SF/PF/F → F, C → C, FLX any).
  The roster itself is a JSON literal in the same script (`id, name, position, slot, locked, on_il`). No watched
  save needed; `packages/connectors/fods` implements it (docs/FODS-CONNECTOR.md).
- **Tonight's games:** `GET /nba/home/tonight-games` returns JSON `{ games: [{ away_abbr, home_abbr, matchup, tipoff,
  status, away_score, home_score, period, your_players? }], refreshed }`: the day's NBA games with my players flagged.
- **G-League FA:** `POST /nba/gleague-fa/bid`, `/nba/gleague-fa/exclude`.
- **Trade machine:** `POST /nba/trade-machine/submit`.
- **Player page forms** (all POST under `/nba/player/<uuid>/`): `two-way`, `g-league`, `active` (main roster on or
  off), `trade-block`, `drop`. Activity rows such as "active-roster on/off" and "ir on" come from these.
- **Lock timing:** not shown anywhere yet. To learn from the first days of the season (does a slot lock at its
  player's tip-off?).

## Controls the system must never use
Kyle isn't the commissioner, but his account's player pages carry forms that look commissioner-only: `contract`
(edit `c_2026` … `c_2033`), `injury`, `acquisition` (`via`, `from_team_id`) and `/admin/nba-player-awards/add`. The
site also links `/admin/nba` ("COMMISSIONER"), and Calendar shows "COMMISH ACCESS" with an Add Date form. None of
these were opened or tried. The connector must never post to them (Kyle, Oct 20). Whether the server would accept
them from a non-commissioner is the site's business; Kyle may want to tell the league office.

## Next (the daily-lineup slice)
1. **Points per stat:** Kyle reads them off Fantrax (signed in) or FODS, or a session fits them exactly from FODS game
   logs (FP against MIN PTS REB AST STL BLK TO FG 3P) once games exist. Then `leagues/hawks/ruleset.v1.json`: lineup
   slots, roster limits, scoring, tiebreakers, each citing the CBA page; unclear items `ask-commissioner`.
2. ~~NBA data source~~ — researched and decided Oct 20 (evening): `docs/NBA-DATA-SOURCES.md`. Wiring is next.
3. ~~FODS read connector~~ — done Oct 20 (evening): `packages/connectors/fods`, fixtures in `fixtures/hawks/fods/`.
4. ~~Watched first save~~ — the body is known (above); `setLineup` is built. The first real save is Kyle's first
   Approve.
5. **Daily planner job** for the Hawks: the best 6 by projected points among players with a game, positions
   respected, as an Approve alert. Then the executor runs it, from the PC or a cloud browser.
