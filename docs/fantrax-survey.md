# Fantrax survey — The Dynasty Association, the Hawks' live league site

Surveyed Wed Oct 21 2026 from Kyle's signed-in Chrome (Claude in Chrome), read-only except one lineup change Kyle made
himself while a page hook recorded the request. League `42tulb4qmo1jpsta` (the CBA's old link named `vwi287f5lghx5nni`;
Kyle gave the current one). The CBA (`docs/CBA-DIGEST.md`) names Fantrax as the fantasy app; FODS is the league's new
site, not yet live (Kyle, Oct 21).

## Decisions (Kyle, Oct 21 2026)
- **Fantrax is where the lineup counts this season; FODS is not live yet.** The FODS connector stays for the move.
- **Build Fantrax automation**, same terms position as Yahoo: Fantrax's terms bar automated access; Kyle accepts that
  for reads and lineup writes from a session signed in as him, behind the ledger, the re-read and Approve.
- Executor: **cloud first** (a cookie-signed fetch; no browser needed). Alerts at **9 AM and 3 PM Pacific**. GTD
  players valued at **half** their usual until a real model exists.

## The API
Every page call is `POST https://www.fantrax.com/fxpa/req?leagueId=<id>` with `Content-Type: text/plain` and body
`{ "msgs": [{ "method", "data": { "leagueId", ... } }] }` (the page adds `uiv`, `refUrl`, `dt`, `at`, `tz`, `v`;
not needed). Reply: `{ "responses": [{ "data": ... } | { "pageError": { "code", "text" } }] }`. The session is the
browser's cookie; an unknown method answers `ERROR_INVALID_REQUEST "Unable to find API method 'x'"`.

| Method | Data | Returns |
| --- | --- | --- |
| `getFantasyLeagueInfo` | — | `fantasySettings` (league name, season `41n` "2026-27 Reg Season" Oct 20 2026 - Apr 11 2027, `headToHead: true`, `myDefaultTeamId` **`ey8ec4urmo1jpsti`** (Atlanta Hawks), `commissioner: false`), `positionMap` |
| `getTeamRosterInfo` | optional `view: "STATS" \| "FPTS" \| ...`, `reload: "1"`; `teamId` **unverified** (sent by `fetchTeamRoster`, trusted only if the response's `displayedFantasyTeamId` matches) | the roster table (below), `displayedSelections` (**`displayedPeriod` = the lineup period, daily: Oct 21 = 2**, `lineupChangeSystem: "EASY_CLICK"`), `miscData.statusTotals`, `applyToFuturePeriods: true`, `periodOppnentTeamIds`, `fantasyTeams` (all 30), `leagueNotices`, `draftPicksData` |
| `getStandings` | — | standings tables; `displayedLists.periods` = the 92 matchup periods as `{ object1: n, object2: "2 (Oct 22 - Oct 23)" \| "5 (Wed Oct 28)" }` (no year printed; `parseMatchupPeriods` counts it from the season's first calendar year) — read by `hawks-daily` for the matchup window |
| `getFantasyTeams` | — | the 30 teams |
| `getLeagueRulesOld` | — | `content`: the League Rules Summary as HTML (scoring table, roster limits, lineup lock, 92 custom periods) |
| `getPlayerProfile` | `playerId`, `teamId` | profile, game logs |
| **`confirmOrExecuteTeamRosterChanges`** | see below | the lineup change |

Fixtures: `fixtures/hawks/fantrax/` (league info, roster, FPTS view, standings, rules HTML, the recorded change).

## The roster table (`tables[0].rows`)
One row per player (`scorer`: `scorerId` e.g. `03e6u`, `name`, `teamShortName` `HOU` / `NO` / `GS` / `(N/A)` for a
free agent, `posShortNames` `"G,F"`, `posIds`, `minorsEligible`), with `posId`, `statusId`, `eligiblePosIds`,
`eligibleStatusIds`, `cells` (Age, **Opponent** `"@WAS<br/>Wed 4:00PM"` with `eventId`, then the stat columns of the
view) and `actions` (`[{ typeId: "4" }]` = the swap control; taken as "unlocked" until a game day shows otherwise).
The Opponent cell is found by the table's `header.cells` (`key: "opponent"`, shown "Opp"), never by position (audit
D-10, Dec 2026); a header without it leaves every cell empty and `opponentColumn: "missing"`.
Rows without a `scorer` are empty slots ("Reserve spot(s) available").

Ids: positions **300 PG, 301 SG, 302 G, 303 SF, 304 PF, 305 C, 306 F, 307 Flex**; statuses **1 Active, 2 Reserve,
3 Injured Reserve, 9 Minors**. Limits (statusTotals and the rules page): Active 6, Reserve 9, IR unlimited, Minors 10;
G 2, F 2, C 1, Flx 1.

## The lineup change
Kyle's own change on Oct 21, recorded: two calls to `confirmOrExecuteTeamRosterChanges` with
```
{ rosterLimitPeriod: 2, fantasyTeamId: "ey8ec4urmo1jpsti", daily: false, adminMode: false,
  applyToFuturePeriods: true, fieldMap: { "<scorerId>": { posId: "302", stId: "1" }, ... every rostered player } }
```
1. with `confirm: true` → `fantasyResponse { msgType: "CONFIRM", mainMsg: "Your changes will take effect in Period 2
   (Oct 21, 2026)...", lineupChanges: [{ scorerId, text: "Reserve to Active" | "Active to Reserve" | "Flex to Guard" }],
   scorerMap }` — the preview;
2. without `confirm` → `fantasyResponse { msgType: "CONFIRM", lineupChanges: [] }` — executed; the page then re-reads
   `getTeamRosterInfo` with `reload: "1"`.
No CSRF token; the cookie signs it in. A reserve's `posId` is cosmetic: the page sent Poole (G-only) as 306 and Fantrax
re-listed him at 302. `packages/connectors/fantrax` `setLineup` does preview → compare the listed moves with the wanted
ones → execute → re-read, and confirms only from the re-read (`docs/FODS-CONNECTOR.md` has the same shape for FODS).

## Rules read off the League Rules Summary (`getLeagueRulesOld`, Oct 21 2026)
- Scoring (Head-to-Head Points): AST 1, BLK 1.5, DREB 1, FG missed −0.75, FTM 0.5, FT missed −0.5, OREB 1.5, PF 0,
  PTS 1, STL 1.5, 3PTM 0.5, TO −1; FG%, FT%, MIN, 3PT% 0. Flex scored like any slot. 0-0 counts. Stat corrections for
  7 days. → `leagues/hawks/ruleset.v1.json` (encoded).
- Rosters: 10-15 players, Active 6, Reserve 9, IR unlimited, Minors 10; IR enforcement "make roster illegal" after 3
  lineup periods; IR and minors players outside the limits; suspended / bye players may not go to IR.
- Lineups: "Managers enter lineup changes", executed by custom period, **locked 0:01 before each game's scheduled
  start** → `lineup.lock: player-game-start` (encoded).
- 92 custom scoring periods, Oct 20 2026 - Apr 11 2027: two-day (1 = Oct 20-21, 2 = Oct 22-23 ...), one-day on heavy
  Wednesdays (5 = Oct 28, 9 = Nov 4 ...). Lineup periods are daily and numbered from Oct 20 = 1.
- Trades allowed, draft-pick trading allowed, claims/drops **not** allowed on Fantrax (`claimsDropsAllowed: false`:
  signings go through the agents and WordPress, CBA).

## Lock timing and the first real save
- Not yet observed on a game day: what a locked row looks like (no `actions`? a flag?). The preview call is the
  safety: Fantrax refuses a locked move before anything executes.
- **The answer comes from the archive (Oct 22 2026)**: every roster read the jobs make (`hawks-daily`'s plan read and
  opponent read, `hawks-execute`'s read before and after a change) is saved as a `fantrax-roster` snapshot (`payload.read`
  says which; `response` = `trimRosterInfo` of the raw response: the table with every row's `actions`, the displayed
  selections, the heading; the 30-team list, the period lists and the draft picks are dropped). Each plan also carries a
  `lockCheck`: the players whose ESPN tip-off had passed at plan time and whether Fantrax's row showed them locked
  (`verdict`: "no started games" / "rows agree" / "rows disagree"; the alert text and the Hawks page print it when there
  is something to say). The 9 AM and 3 PM PT runs happen before most tip-offs, so the first evidence will come from a
  weekend matinee or an execute read after 4 PM PT; the schedule lock wins either way.
- **A read that cannot be Fantrax's is not believed** (audit D-10, Dec 2026; `fantraxReadShape` in
  `apps/worker/src/lib/hawks.ts`): no Opponent column; no game shown for any of the Hawks whose teams play by ESPN's
  schedule (three or more); most rows locked before the day's first NBA tip-off (15 minutes before it). Such a run plans
  on ESPN's schedule alone (who plays, each player locked at his tip-off), puts a FANTRAX READ line in the plan's text and
  opens a `fantrax-shape` notice with one push; the notice closes itself once a run believes the read again. A move the
  fallback plans that Fantrax will not take is refused at the preview. Still open: settling what a locked row looks like
  from the archived game-day reads (`fantrax-roster` snapshots, `read` `execute-before` / `execute-after` after a tip-off).
- The first real save is Kyle's first Approve: the planner's moves go through `setLineup` with the cookie transport.

## Terms
Fantrax Terms of Use bar automated access (as Yahoo's do). Kyle's decision, Oct 21 2026: proceed as with Yahoo, his
account and risk, reads and lineup writes only, never a password stored, stop on any login prompt or CAPTCHA.
