# Free NBA data sources for Fantasy Autopilot (Atlanta Hawks / FODS)

**Kyle's decision (Oct 20 2026):** the recommended stack in section 3 (sportsdataverse CC BY releases + Sleeper
`players/nba`, projections from our own model), **plus ESPN's fantasy projections** as a second projection source
(section 2.4; needs a free ESPN fantasy league of Kyle's for the league id; grey under Disney's terms, Kyle accepted
that). **Oct 24 2026: ESPN's live injury list too** (`site.api.espn.com/.../nba/injuries`, the same grey terms,
Kyle accepted), read at every Hawks plan run through the Browserless browser (Trigger.dev's terms bar a direct
request), with Fantrax's own injury tags; the newer report wins (`newestInjury`). The daily sportsdataverse file
stays the fallback and the history. FODS's own `/nba/home/tonight-games` feed (docs/FODS-CONNECTOR.md) is the tie-breaker for who plays today.

Researched 2026-10-20 for a one-user, non-commercial, $0 automation running on Trigger.dev (Node 22, plain HTTPS
fetch, no browser). Needs, daily: (1) schedule — which teams play on each date, (2) injury status / expected
availability, (3) projections, or at least projected minutes and per-game rates for PTS REB AST STL BLK TOV FGM 3PM,
(4) box-score game logs for fitting and backtesting.

How things were verified: the cloud sandbox used for this research only allows outbound traffic to GitHub
(`raw.githubusercontent.com`, `github.com/.../releases/download/...`); every other API host answered 403 at the egress
proxy (`api.sleeper.app`, `api.sleeper.com`, `cdn.nba.com`, `data.nba.com`, `ak-static.cms.nba.com`,
`site.api.espn.com`, `api.balldontlie.io`, `v2.nba.api-sports.io`, `thesportsdb.com`, `basketball-data.billmill.org`).
So: GitHub-hosted files were **fetched and inspected** (schema, row counts, last-modified); the HTTP APIs are
documented from their official docs or from maintained client libraries' source, and are marked **"doc-verified"**
(pattern confirmed in docs/source, not executed here) or **"unverified"** (nobody's docs confirm the NBA variant).
Anything unverified must be exercised once from Trigger.dev before it is relied on, exactly like Sleeper and The Odds
API were for NFL.

## 1. Comparison table

**Oct 27 2026 (dynasty value, docs/NBA-DYNASTY.md), Kyle's choice:** the aging study reads each player-season's age
from sportsdataverse's **NBA-Stats** season files (`nba_stats_player_season_stats/player_season_stats_<season>.csv`,
2003-2026: CC BY redistribution, NBA.com's own terms bar fantasy use of its statistics, so **grey**); they are used
only to fit the curve, never by a live job. Live ages come from ESPN's roster files (`date_of_birth`), past seasons
from `espn_nba_player_boxscores/player_box_<season>.parquet`, and rookies' slots from `espn_nba_draft/draft_<year>.csv`
(all CC BY 4.0; `SOURCES.sdvNbaPlayerBoxParquet`, `SOURCES.sdvNbaDraft`).

**Drafts (Nov 22 2026): `espn_nba_draft` is not the draft.** Every file, 2003-2026, holds ESPN's pre-draft prospect
order: 2013 Noel 1 (Bennett went 1st), 2022 Holmgren 1 / Banchero 3, 2024 Topic 10 (12th), 2025 Essengue 9 (12th),
Coward 21 (11th), 2026 Peterson 1 / Dybantsa 2. Against the real picks it is 6.6 slots off on average, 182 of the
1,209 players in both sit in the other round, and about 220 real draftees are missing. The real picks come from
**Wikipedia** ("<year> NBA draft", CC BY-SA 4.0; a draft's picks are facts): `pnpm nba:drafts` reads every year in one
MediaWiki API request in a session (never from a cloud job), checks each draft (picks 1…n once each, 54-60 picks, 27-30
firsts; forfeited picks leave a round short, as in 2003-04 and 2022-25) and writes
`fixtures/ingest/nba/drafts-wikipedia.csv` (season, round, overall pick, name, drafting team, the page's revision id;
1,430 picks), which `parseNbaDraft` reads as it read ESPN's (`@fa/ingest` `parseWikipediaDraft`,
`SOURCES.wikipediaNbaDrafts`). Rebuild it after each June draft: a season whose last two drafts are not in the file stops the dynasty values with a
note. **Since Nov 22 the live values read it** (Kyle: "Real picks now"; the worker's `realDrafts`, today's curve at each
rookie's real slot), and **since `nba-dynasty-v1.6` the fits too** (S1, the round values, the pick ranks rebuilt on the
real picks: study RD, docs/NBA-DYNASTY.md; Kyle: "Ship v1.6"). The 12 picks ESPN's box scores spell apart carry ESPN's
spelling (`fixtures/ingest/nba/drafts-espn-names.csv`, applied by `pnpm nba:drafts`; a stale row stops it).

**ESPN's athlete overview (Nov 22 2026, Kyle: "Add ESPN nightly"):** `site.web.api.espn.com/apis/common/v3/sports/
basketball/nba/athletes/<id>/overview` carries ESPN's own headline news per player (full headline, description, link):
it had OKC declining Topic's 2027-28 option, which Fantrax's news lines and ESPN's fantasy feed missed. Read nightly for
Kyle's players only, in one Browserless connection (`SOURCES.espnNbaAthleteOverview`; the same terms as the live injury
list: undocumented, Disney's terms bar automated access, Kyle accepted that for his personal use).

**ESPN G League history (Dec 6 2026, Kyle: "ESPN, pulled once from your PC"):** the G League seasons for the rating
study (docs/GLEAGUE-RATING.md), league `nba-development` (ESPN league id 69), under the same grey terms, accepted for his
personal use. ESPN refuses cloud containers, so it runs only on his PC: `pnpm gleague:history`
(`tools/gleague-history-pull.ts`; one request at a time, at least 1.1 s apart, no cookies, every answer cached gzip in
`data/raw/gleague-espn/`, resumable, a 403 or 429 stops it) → `fixtures/ingest/nba/gleague-espn-player-seasons.csv`
and the json beside it (when, sha256, counts per season). Probed from the PC's built-in browser that evening:
- **No season totals for the G League:** core `seasons/<y>/types/2/athletes/<id>/statistics`, `athletes/<id>/statisticslog`,
  v3 `athletes/<id>/stats` and `gamelog`, and v3 `statistics/byathlete` all answer 404 or nothing. So a season is
  summed from box scores: the month scoreboard (`site.api.../nba-development/scoreboard?dates=YYYYMM&limit=1000`; a
  date range answers 400) lists the games, each game's `summary?event=` has every player's line (about 350 KB, the
  play-by-play included), and the league's athlete record (`sports.core.api.../leagues/nba-development/athletes/<id>`)
  has `dateOfBirth` and `height` (inches). A team's `roster?season=` answers empty for past seasons.
- **Seasons from 2018-19:** core `seasons` lists 2019 to 2027 only, and the January 2017 and 2018 scoreboards are empty.
- **Season types:** 1 preseason, 2 regular season, 3 postseason, 4 offseason, and from 2021-22 **5, the Showcase Cup**
  (ESPN: "Tip-Off Tournament", November to late December). The pull sums 2 and 5 (the old regular season ran
  November to March, so this keeps the seasons comparable) and leaves out pre- and postseason.
- **The athlete id is ESPN's one id for the person:** the same id answers under `leagues/nba` (4585610 Kenneth Lofton
  Jr., 4065673 Tony Bradley), so the G League rows join the sportsdataverse NBA box scores (`athlete_id`) directly.
- A box score's `active: false` does not mean he sat (Tony Bradley played 32 minutes with it), and `didNotPlay: false`
  does not mean he played: 296 of the first 682 games list someone with "--" minutes and zeros. A game counts when
  `didNotPlay` is not true and the row has minutes above 0 or any other cell not zero. A row can lack an athlete id
  (game 401164621, Nov 8 2019: "Nielsen", one name, benched); one that played without an id is left out and listed in
  the json, never matched by name.

Terms verdict: **allowed** = the source's own terms permit this exact use; **grey** = unofficial endpoint, or terms are
silent / only restrict abuse; **disallowed** = the terms forbid it or it costs money.

| Source | (1) Schedule | (2) Injuries | (3) Projections | (4) Game logs | Auth | Rate limit | Terms verdict |
|---|---|---|---|---|---|---|---|
| **sportsdataverse / hoopR NBA releases (GitHub)** — ESPN-derived | Yes: full season CSV/parquet, updated daily (2026-27 file dated today) | Yes: daily ESPN injury snapshot with history (`as_of_date`), fantasy status GTD/OUT/OFS, return date | No | Yes: player box scores 2002-present, CSV/parquet, daily 07:00 UTC in season | None | GitHub release downloads, no documented limit | **allowed** (data released under CC BY 4.0; code MIT). Upstream is ESPN, see grey note below |
| **sportsdataverse NBA Stats API releases (GitHub)** — stats.nba.com-derived | (via game logs) | No | No | Yes: `nba_stats_player_boxscores`, `nba_stats_player_season_stats` (2025-26 updated Oct 1) | None | none documented | **allowed** as a CC BY redistribution; upstream NBA.com terms ban fantasy use of NBA Statistics, so prefer the ESPN-derived files |
| **Sleeper API** (`api.sleeper.app/v1`) | Not documented for NBA; NFL-only undocumented `/schedule/nfl/...` | `players/<sport>` object carries `injury_status`, `status`, `practice_participation` (doc-verified for NFL fields; `<sport>` accepts `nba`) | NFL-only undocumented `/projections/nfl/<season>/<week>`; NBA variant **unverified** | NFL-only undocumented `/stats/nfl/player/<id>`; NBA variant **unverified** | None | "Stay under 1000 API calls per minute"; players endpoint "once per day at most" | **allowed** for `/v1/players/nba`, `/v1/state/nba`: "free to use for non-commercial purposes"; **grey** for the undocumented projections/stats paths |
| **balldontlie.io** | Yes, free tier: `GET /v1/games?dates[]=` | ALL-STAR tier only ($9.99/mo) | No | ALL-STAR tier only (`/v1/stats`); box scores GOAT ($39.99/mo) | API key (free sign-up) | Free: **5 req/min**, teams/players/games only | **allowed** (terms: "any lawful personal or commercial purpose", caching/storing allowed) but injuries and stats are paid, so free tier covers schedule only |
| **ESPN site API** (`site.api.espn.com`, `site.web.api.espn.com`, `sports.core.api.espn.com`) | Yes: `/scoreboard?dates=YYYYMMDD` | Yes: league-wide `/injuries`, team `/teams/{id}/injuries` | No (fantasy projections live on the separate fantasy API, needs a league id) | Yes: `common/v3/.../athletes/{id}/gamelog`, `summary?event=` box score | None | None published | **grey**: undocumented, unsupported; Disney Terms of Use (which cover ESPN) forbid "a robot, spider, scraper or other automated means" without written permission |
| **ESPN fantasy API** (`lm-api-reads.fantasy.espn.com/apis/v3/games/fba`) | No | `injuryStatus` per player | Yes: ESPN's own per-player projections (`stats[].id` prefix `10` = projected) incl. MPG/PPG/RPG... | Season splits only | Needs an ESPN fantasy league id (public league works without cookies) | None published | **grey** (same Disney terms; also needs an ESPN league Kyle doesn't have) |
| **NBA.com cdn.nba.com liveData / staticData** (`todaysScoreboard_00.json`, `scheduleLeagueV2*.json`, `boxscore_{gameId}.json`) | Yes | No (scoreboard only) | No | Yes (live box scores) | None, but browser-like headers needed | None published; intermittent "Access Denied" reported from cloud/VPN IPs | **disallowed** for this project: NBA.com Terms of Use §9 "(v) the NBA Statistics may not be used in connection with any fantasy game or other commercial product or service" |
| **stats.nba.com** (nba_api) | `scheduleleaguev2` | No | No | `leaguegamelog`, `playergamelogs` | None, but strict header spoofing (`Referer`, `Origin`, UA); cloud IPs frequently blocked | None published | **disallowed** (same §9 clause) |
| **NBA official injury report** (`ak-static.cms.nba.com/referee/injury/Injury-Report_<date>_<time>.pdf`) | No | Yes, authoritative: Out / Doubtful / Questionable / Probable / Available per game, several times a day | No | No | None | None | **grey**: an injury report is not "NBA Statistics" under §9, but NBA.com's general terms still say content is for "personal, noncommercial use" and nothing permits automated pulls; also PDF, filenames vary (`_03PM`, `_03_30PM`, `_12_00AM`) and must be discovered from the index page |
| **FantasyPros API** (`/nba/{season}/projections`) | No | news/injuries feed | Yes, NBA projections "across season periods" (not daily per-game) | No | Free key "for prototyping", non-production; Premium $8.99/mo for personal production use | "Generous daily call limit" (unspecified) | **grey → disallowed for production**: free key is explicitly "Non-production use"; production personal use is the paid tier |
| **Rotowire** (`api.rotowire.com/Basketball/NBA` dailyProjections, injuries) | No | Yes | Yes, daily | No | Paid data-feed key | n/a | **disallowed** at $0 (commercial feed; the website tables are HTML behind their own terms) |
| **Hashtag Basketball** (projections page) | No | No | Rest-of-season only, HTML/ASP.NET table, no export | No | None | n/a | **grey/disallowed**: HTML scraping; terms: "Redistribution or republication of any part of this site or its content is prohibited" |
| **DARKO** | No | No | Daily player projections exist, but only in a Shiny app / Patreon download; no public JSON/CSV endpoint found | No | n/a | n/a | not usable without a browser or subscription |
| **Basketball-Reference** | Yes (HTML) | No | No | Yes (HTML) | None | **20 requests/min** per site, "jail for up to a day" if exceeded | **grey**: terms allow personal use and data reuse but bar automated access "in a manner that adversely impacts site performance"; HTML scraping only, so out of scope |
| **API-NBA (api-sports)** `v2.nba.api-sports.io` | Yes `/games` | No | No | Yes `/players/statistics` | Key; free plan 100 req/day, 10/min | 100/day | **grey**: free plan is official, but its terms page was not reachable from here; no injuries, no projections |
| **sportsdata.io** | all | all | yes | yes | Trial only | n/a | **disallowed** at $0 (free trial only, no free tier) |
| **llimllib/nba_data** (`basketball-data.billmill.org` DuckDB/parquet) | games table | No | No | Yes, stats.nba.com game logs 2009-present, every 4 h | None | none | **grey**: third-party redistribution of NBA.com stats; single maintainer, data moving between hosts; use sportsdataverse instead |

## 2. Per-source details

### 2.1 sportsdataverse / hoopR NBA data (recommended backbone)

Release store: `https://github.com/sportsdataverse/sportsdataverse-data/releases/download/<tag>/<file>` (GitHub
release assets, same mechanism as the nflverse files already in `packages/ingest`). Produced daily by
`sportsdataverse/hoopR-nba-data` from ESPN (`daily_nba.yml`: "days 18-31 07:00 UTC in Oct; daily 07:00 UTC in
Nov-Dec; daily 07:00 UTC in Jan-Jun"). Season key = end year (`2027` = 2026-27). Each tag also has a
`timestamp.json` (`{"last_updated":"2026-10-20 13:50:17 EDT"}`) usable as the staleness check.

Fetched and inspected today:

| Need | URL (verified 200) | Shape |
|---|---|---|
| (1) schedule | `.../espn_nba_schedules/nba_schedule_2027.csv` (1.66 MB, Last-Modified 2026-10-20 11:32 UTC); `.parquet` and `.rds` also exist | 1,206 rows, 2026-10-20 → 2027-04-11, all `season_type=2` (regular season); columns include `id` (ESPN event id), `game_date`, `game_date_time` (ET with offset), `home_id`/`home_abbreviation`/`home_name`, `away_*`, `status_type_name` (`STATUS_SCHEDULED`), `status_type_completed`. Oct 21 slate reads SAC@LAC 22:30 ET, GS@LAL, PHX@POR, DAL@HOU, UTAH@MEM, ... (ESPN abbreviations: `GS`, `NO`, `NY`, `UTAH`, `WSH`, `SA` — need a team-code map, like the NFL `LA/LV/WAS` one) |
| (2) injuries | `.../espn_nba_injuries/injuries_2027.parquet` (parquet only; csv/rds 404); `timestamp.json` updated 2026-10-20 13:50 EDT | 3,631 rows = daily snapshots from 2026-09-08 to 2026-10-20 (42 `as_of_date` values; latest day 93 rows). Columns: `as_of_date, league, season, team_id, team_display_name, injury_id, athlete_id, athlete_display_name, athlete_position, status, injury_date, type_name, type_abbreviation, type_description, detail_type, detail_location, detail_detail, detail_side, detail_return_date, detail_fantasy_status, short_comment, long_comment, source_id`. Status vocabulary today: `status ∈ {Out, Day-To-Day}`, `detail_fantasy_status ∈ {OUT, GTD, OFS}` (out for season), `detail_return_date` (e.g. `2026-11-20`). The snapshot history is exactly what an NBA injury-persistence fit needs. |
| (2b) depth charts | `.../espn_nba_depthcharts/depthcharts_2027.parquet` (53 KB, updated 2026-10-20 17:53 UTC) | 41,990 rows of daily snapshots: `as_of_date, team_abbreviation, position_abbreviation (C/PF/SF/SG/PG), depth_rank, athlete_id, athlete_display_name, espn_timestamp`. A minutes model can use depth rank as the "starter / rotation" prior. |
| (4) game logs | `.../espn_nba_player_boxscores/player_box_2026.csv` (17.7 MB, 2025-26 incl. playoffs) and `player_box_<season>.{csv,parquet,rds}` for 2003-2026 (79 assets, 420 MB total; parquet ~0.6 MB/season). `player_box_2027.*` will appear after the first 2026-27 games. | Columns: `game_id, season, season_type, game_date, game_date_time, athlete_id, athlete_display_name, team_id, team_abbreviation, minutes, field_goals_made, field_goals_attempted, three_point_field_goals_made, three_point_field_goals_attempted, free_throws_made, free_throws_attempted, offensive_rebounds, defensive_rebounds, rebounds, assists, steals, blocks, turnovers, fouls, plus_minus, points, starter, ejected, did_not_play, reason, active, athlete_position_abbreviation, home_away, team_winner, team_score, opponent_team_id, opponent_team_abbreviation, opponent_team_score`. Every stat FODS points scoring needs (PTS REB AST STL BLK TOV FGM 3PM, plus FGA/FTM/FTA) and `did_not_play`/`reason` for availability labels. |
| rosters | `.../espn_nba_rosters/rosters_2027.csv` (updated 2026-10-20 11:33 UTC) | `season, team_abbreviation, athlete_id, full_name, position_abbreviation, age, experience_years, status_name (Active)...` — the ESPN-id player universe for a crosswalk. |
| season stats | `.../espn_nba_player_season_stats/player_season_stats_2026.csv`; NBA-Stats-derived `nba_stats_player_season_stats/player_season_stats_2026.parquet`, `nba_stats_player_boxscores/player_boxscores_2026.{csv,parquet}` (Last-Modified 2026-10-01) | second source for backtests; NBA ids (`1610612745` team ids, `00225xxxxx` game ids) |

Not found / caveats: the `nba_crosswalk` tag exists (timestamp.json present) but none of the guessed asset names
resolved; the GitHub API and release pages are blocked from this sandbox, so list its assets from Trigger.dev
(`https://api.github.com/repos/sportsdataverse/sportsdataverse-data/releases/tags/nba_crosswalk`) before relying on it.
`nba_stats_player_game_logs/player_game_logs_2026.csv` turned out to be **team** game logs despite the name.

Terms: `sportsdataverse-data` README badge: License CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/);
`hoopR-nba-data` LICENSE is MIT ("hoopR.nba authors", 2026). The upstream is ESPN's unofficial API, so the only grey
area is one step removed (sportsdataverse does the scraping; this project downloads a CC BY dataset from GitHub, the
same position as nflverse for NFL). Attribution to sportsdataverse in `SOURCES` satisfies CC BY.

Reliability: single volunteer project, but it has run for years, the NBA pipeline shows green status today, and the
2026-27 schedule/rosters/injuries/depth charts were all refreshed on 2026-10-20. The injuries/depth-chart tags are
produced by a different pipeline than the box scores (box scores last published 2026-10-12 for 2025-26 playoffs;
injuries at 13:50 EDT today). Fallbacks below cover a stale day.

### 2.2 Sleeper API

Docs: https://docs.sleeper.com/ (intro: "free to use for non-commercial purposes"; "reach out to us directly to
discuss licensing" for commercial use; no token; "Stay under 1000 API calls per minute" or risk an IP block; "be
mindful of the frequency of calls"). The `/v1/state/<sport>` section lists `<sport>` values "nfl, nba, lcs, etc...".

Documented, NBA-capable (doc-verified):
- `GET https://api.sleeper.app/v1/players/nba` — "intended only to be used once per day at most", ~5 MB; player object
  includes `status`, `injury_status`, `injury_start_date`, `team`, `position`, `fantasy_positions`,
  `depth_chart_position`, `depth_chart_order`, `practice_participation`, `player_id`, `first_name`, `last_name`,
  `years_exp`, and external ids (ESPN, Yahoo, Sportradar...). The ESPN id is the join key to the hoopR files.
- `GET https://api.sleeper.app/v1/state/nba` — current season / week / `season_start_date`.
- `GET https://api.sleeper.app/v1/players/nba/trending/{add|drop}?lookback_hours=24&limit=25` — attribution requested.

Undocumented, **NFL-verified only** (from `lum8rjack/sleeper-go` and the sleeper-fantasy MCP source):
`https://api.sleeper.app/projections/nfl/<season>/<week>?season_type=regular&position[]=QB`,
`https://api.sleeper.app/stats/nfl/player/<player id>?season_type=regular&season=<season>`,
`https://api.sleeper.app/schedule/nfl/regular/<year>`, `https://api.sleeper.app/players/nfl/<team>/depth_chart`.
No doc or library I could reach confirms an NBA form of these (NBA is daily, so the `<week>` segment would have to be
a date); the project's own `/projections/nfl/{season}/{week}` note cannot be assumed to carry over. Treat Sleeper NBA
projections/stats as **unverified**: test the obvious NBA substitutions from Trigger.dev (one call each, logged), and
if one answers, it is a "grey" undocumented endpoint, acceptable only as a secondary source.

Hosts blocked from the research sandbox: `api.sleeper.app`, `api.sleeper.com`, and WebFetch for `docs.sleeper.com`
could only be read through the search-result copy.

### 2.3 balldontlie.io

Docs: https://nba.balldontlie.io ; base `https://api.balldontlie.io/v1/...`; header `Authorization: <API key>`;
key from app.balldontlie.io. Tiers (quoted from docs): Free $0 — 5 req/min — Teams, Players, Games; ALL-STAR $9.99/mo
— 60 req/min — adds Game Player Stats, Active Players, Player Injuries; GOAT $39.99/mo — 600 req/min — adds Season
Averages, Box Scores, Advanced Stats, Standings, Leaders, Odds. "Paid tiers do not apply across sports."
"During the trial window, requests are capped at 5 req/min" (48 h GOAT trial).

Free-tier endpoints useful here: `GET /v1/games?dates[]=2026-10-21` (also `seasons[]`, `team_ids[]`, `start_date`,
`end_date`, `season_type`, `cursor`, `per_page` ≤ 100), `GET /v1/teams`, `GET /v1/players?search=`. Injuries
(`/v1/player_injuries` → `player`, `return_date`, `description`, `status` e.g. "Out") and per-game stats
(`/v1/stats?dates[]=`) are **paid**.

Terms (https://www.balldontlie.io/terms.html, "Last Updated: October 20, 2026"): §6 "You may use Data you lawfully
obtain for any lawful personal or commercial purpose, subject to these Terms." Copying, caching, storing, analyzing
allowed; "no fixed retention or deletion deadline"; only bar is building a competing data feed (§6) and evading
"rate limits or subscription restrictions" (§7(c)). Cleanest terms of any source — but at $0 it is a schedule
fallback only.

### 2.4 ESPN unofficial site/core APIs

Endpoint reference (community-maintained, with 2026-09/10 verification notes): `pseudo-r/Public-ESPN-API`
(`README.md`, `docs/sports/basketball.md`, fetched from raw.githubusercontent.com). NBA patterns:
- Schedule / scores: `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=20261021`
  (`dates=YYYYMM` for a month; date ranges return 400); team schedule `.../nba/teams/{id}/schedule`.
- Injuries: `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries` (league-wide) and
  `.../nba/teams/13/injuries` (the hoopR injuries parquet above is this feed, snapshotted daily).
- Rosters / depth: `.../nba/teams/{id}/roster`, `.../nba/teams/{id}/depthcharts`.
- Game logs: `https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/{id}/gamelog`
  ("NFL/NBA/MLB ✅"), `.../athletes/{id}/stats`, `.../athletes/{id}/overview`; box score
  `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event={id}`; core
  `https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/athletes?limit=100&active=true`,
  `.../athletes/{id}/statisticslog`.
- Standings: `https://site.api.espn.com/apis/v2/sports/basketball/nba/standings` (the `/apis/site/v2/` form is a stub).
No auth, no published rate limit, no support; "ESPN can modify or remove endpoints at any time without notice".

Terms: ESPN sites fall under the Disney Terms of Use ("The Disney Terms of Use apply to The Walt Disney Company family
of brands, such as Disney, ESPN, ABC" — https://disneytermsofuse.com/?p=3351). The Disney terms (Canada PDF copy,
https://disneytermsofuse.com/app/uploads/2020/04/Disney-Canada-Terms-of-Use-041420.pdf, §2.B(x)) prohibit "using a
robot, spider, scraper or other automated means or manual process without our express written permission", and limit
use to "your personal, noncommercial use only" (§2.A). The US English page (https://disneytermsofuse.com/english/)
could not be fetched from here; it is the version to quote in `SOURCES`. Verdict: **grey** — direct automated calls
are technically a breach; a personal one-user job is the lowest-risk form of it, but the project's own rule 5
("terms checked") argues for consuming ESPN data through sportsdataverse's CC BY releases rather than hitting ESPN.

ESPN fantasy API (`https://lm-api-reads.fantasy.espn.com/apis/v3/games/fba/seasons/{year}/segments/0/leagues/{league_id}?view=kona_player_info`,
header `x-fantasy-filter` JSON; from `cwendt94/espn-api` source): returns per-player `injuryStatus` and `stats[]`
splits whose `id` prefix `10` = ESPN projection, `00` = actual, `01/02/03` = last 7/15/30; stat keys 0 PTS, 1 BLK, 2
STL, 3 AST, 6 REB, 11 TO, 13 FGM, 17 3PM, 28 MPG, 29 PPG... This is the one free, machine-readable source of a
professional projection set, but it needs an ESPN fantasy league id (a free public league Kyle creates would do) and
sits under the same Disney terms; limit 50 players per request. Grey; optional.

### 2.5 NBA.com — cdn.nba.com, data.nba.com, stats.nba.com

Endpoints (from `swar/nba_api` docs/source, fetched): live `https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json`,
`https://cdn.nba.com/static/json/liveData/boxscore/boxscore_{game_id}.json`; static schedule
`https://cdn.nba.com/static/json/staticData/scheduleLeagueV2.json` (also `scheduleLeagueV2_1.json`; nba_api issue
#665 reports "Access Denied" from several VPN/cloud IPs and header spoofing as the fix); legacy
`https://data.nba.com/data/10s/v2015/json/mobile_teams/nba/{season_year}/league/00_full_schedule.json` (pbpstats);
stats `https://stats.nba.com/stats/scheduleleaguev2?LeagueID=00&Season=2026-27`,
`https://stats.nba.com/stats/leaguegamelog?...&PlayerOrTeam=P&Season=2026-27&SeasonType=Regular+Season`,
`https://stats.nba.com/stats/playergamelogs?...` — nba_api sends `Host: stats.nba.com`, a Chrome `User-Agent`,
`Referer: https://www.nba.com/` to get through.

Terms (https://www.nba.com/terms, "LAST UPDATED" July 13, 2026), §9 NBA Statistics, quoted in full: "By using such
NBA Statistics, you agree that: (i) any use, display, or publication of the NBA Statistics shall include a prominent
attribution to NBA.com ...; (ii) the NBA Statistics may only be used, displayed, or published for legitimate news
reporting or private, non-commercial purposes; (iii) ... not ... in connection with any sponsorship or commercial
identification; (iv) ... not ... in connection with any gambling activity (including legal gambling activity);
**(v) the NBA Statistics may not be used in connection with any fantasy game or other commercial product or
service;** (vi) ... not ... any product or service that presents a live, near-live, or other real-time or archived
play-by-play account ...; (vii) ... not ... any website, product, or service that features a database (in any medium
or format) of comprehensive, regularly updated statistics from NBA, WNBA or G-League games ... without the Operator's
express prior consent." "NBA Statistics" is defined broadly as statistics "relating to or arising out of the
performance of players". §1 limits downloads to "your personal, noncommercial use". Clause (v) names fantasy games
outright, (vii) describes this project's game-log store, so the earlier flag is **confirmed: disallowed**, regardless of
the private/non-commercial carve-out in (ii). Do not pull from NBA.com hosts.

### 2.6 NBA official injury report (PDF)

Files: `https://ak-static.cms.nba.com/referee/injury/Injury-Report_YYYY-MM-DD_HH_MMAM.pdf` — examples that exist:
`Injury-Report_2026-03-11_03_30PM.pdf`, `Injury-Report_2026-04-27_08_00PM.pdf`, `Injury-Report_2026-01-27_12_00AM.pdf`,
older `Injury-Report_2025-02-13_03PM.pdf`. Inspected 2026-03-11 03:30 PM: columns Game Date, Game Time (ET),
Matchup, Team, Player Name ("Allen, Jarrett"), Current Status ∈ {Out, Questionable, Doubtful, Probable, Available},
Reason ("Injury/Illness - Right Knee; Tendonitis", "G League - Two-Way"); teams not yet reported show
"NOT YET SUBMITTED". Several editions per day (reports are due by 5 PM ET the day before and updated hourly-ish on
game day). The current edition's link is on https://official.nba.com (page not fetched from here). It is the
authoritative game-day availability source, but: PDF parsing, filename guessing, no stats-free API, and NBA.com's
general "personal, noncommercial use" terms with no automated-access permission. Verdict grey; use only if the ESPN
injury snapshot proves too coarse for the T-minus-hours lineup lock, and parse with a PDF library, not a browser.

### 2.7 Projection publishers

- **FantasyPros** (https://www.fantasypros.com/api-data/): API with `GET /nba/{season}/projections` ("NBA player
  projections across season periods" — season/ROS style, not per game). Free key = "Non-production use", "for
  prototyping"; Premium $8.99/mo "Personal & non-commercial apps"; Commercial custom. So a free key is fine for a
  one-off comparison study, not for the daily job. The NBA projections HTML pages are the only other access.
- **Rotowire**: `https://api.rotowire.com/Basketball/NBA` with `dailyProjections(date)`, `injuries`, `newsInjuries`,
  `weeklyProjections` (from the `rotowire-api-client` npm docs) — requires a key from Rotowire's paid data feed
  ("acquired for my project from Rotowire"). Disallowed at $0.
- **Hashtag Basketball** (https://hashtagbasketball.com/fantasy-basketball-projections-early.aspx): rest-of-season
  per-game projections (POINTS, REB, AST, STL, BLK, TO, FG%, FT%, 3PM, MIN GP) in an ASP.NET HTML table; no export;
  terms (https://hashtagbasketball.com/terms-conditions): "Redistribution or republication of any part of this site
  or its content is prohibited". Scraping only; not daily; skip.
- **DARKO** (Kostya Medvedovsky): daily projections published through a Shiny app and Patreon downloads; no public
  endpoint surfaced in search. Skip.
- **CBS**: HTML only, not evaluated further (same scraping position as Hashtag).
- **Basketball-Reference**: no projections; game logs by HTML only. Bot policy
  (https://www.sports-reference.com/bot-traffic.html): "more often than twenty requests in a minute" → "jail for up
  to a day"; Terms §5 bar automated means only "in a manner that adversely impacts site performance", and welcome
  data reuse "whether for commercial or non-commercial purposes" — fine for a human, not a daily job.

### 2.8 Other free JSON APIs

- **API-NBA (api-sports)**: base `https://v2.nba.api-sports.io`, header `x-apisports-key`; free plan "100 requests per
  day", 10/min, "access to every endpoint": `/games`, `/games/statistics`, `/players`, `/players/statistics`,
  `/teams`, `/standings`. No injuries, no projections. Terms page not reachable from the sandbox — check
  https://api-sports.io terms before use. Viable schedule + box-score fallback within 100 calls/day (≈15 games/day).
- **sportsdata.io**: free trial only ("[API Free Trial]"), no free tier. Out.
- **TheSportsDB**: not evaluated (host blocked); its free key is for non-commercial use and NBA event lists exist, but
  player box scores are premium. Low priority.
- **llimllib/nba_data**: `ATTACH 'https://basketball-data.billmill.org/nba/nba.duckdb'` or per-season parquet
  (`.../nba/stats/games/season=2026/data.parquet`): stats.nba.com game logs 2009-10 on, updated every 4 h, NBA ids.
  Grey (NBA.com-derived) and a one-person host; sportsdataverse's NBA-Stats releases cover the same ground.

## 3. Recommended $0 stack (terms-clean)

| Need | Primary | Fallback | Notes |
|---|---|---|---|
| (1) Schedule | sportsdataverse `espn_nba_schedules/nba_schedule_<season>.csv` (daily; today's file already has the full 2026-27 slate with ET tip-offs and ESPN team ids/abbreviations) | balldontlie free `GET /v1/games?dates[]=YYYY-MM-DD` (5 req/min, key) | Add an NBA team-code table (ESPN `GS/NO/NY/SA/UTAH/WSH` ↔ FODS codes) in `@fa/players`, like the NFL one. |
| (2) Injuries / availability | sportsdataverse `espn_nba_injuries/injuries_<season>.parquet` (daily snapshot with history; `status`, `detail_fantasy_status` GTD/OUT/OFS, `detail_return_date`, comments) + `espn_nba_depthcharts` for rotation rank | Sleeper `GET /v1/players/nba` once a day (`injury_status`, `status`, `depth_chart_order`) — documented and allowed | The snapshot history (42 days already) is the training set for an NBA `fitPersistence`. The official PDF report is the game-day tie-breaker if ever needed (grey). |
| (3) Projections | **Own model** in `@fa/models`, fit on the hoopR box scores: minutes projection (depth rank, recent minutes, injury status) × per-minute rates (PTS REB AST STL BLK TOV FGM 3PM), with the same deep-dive/backtest gate as the NFL layers | Sleeper NBA projections **if** the NBA variant of `/projections/...` answers from Trigger.dev (grey, undocumented); FantasyPros free key only for an offline comparison study (non-production) | No free, terms-clean, daily per-game projection feed exists. ESPN's fantasy projections are reachable but need an ESPN league and sit under Disney's no-automation clause. |
| (4) Game logs | sportsdataverse `espn_nba_player_boxscores/player_box_<season>.{csv,parquet}` 2003-present (parquet ≈ 0.6 MB/season; needs a Node parquet reader or use the CSV) | sportsdataverse `nba_stats_player_boxscores/player_boxscores_<season>.csv` as the second-source check (CC BY redistribution; do not fetch stats.nba.com directly) | Mirror `data/raw/` conventions: cache by sha256, record `timestamp.json`, `SOURCES` entry with the CC BY 4.0 link and the hoopR-nba-data repo. |
| Player ids | Sleeper `players/nba` (carries ESPN ids) + sportsdataverse `espn_nba_rosters` | `nba_crosswalk` release (asset names to be listed from Trigger.dev) | FODS ids must be mapped by name from Kyle's browser-read roster pages. |

Why this is on the allowed side: everything in the primary column is either a CC BY 4.0 dataset downloaded from
GitHub releases (attribution in `SOURCES`) or Sleeper's documented API used within its stated "non-commercial" and
once-a-day limits. Nothing touches NBA.com (whose §9(v) bans fantasy use outright) and the only ESPN contact is
indirect, through sportsdataverse's published files, the same relationship this project already has with nflverse.

## 4. Open items to verify from Trigger.dev (the sandbox could not reach these hosts)

1. `GET https://api.sleeper.app/v1/players/nba` — confirm the NBA object fields (`injury_status`, `team`,
   `espn_id`) and size.
2. Try the NBA forms of Sleeper's undocumented projections/stats endpoints once each (date in place of week); record
   the exact pattern that answers, if any, in `docs/` and `SOURCES`.
3. List the `nba_crosswalk` release assets via the GitHub API, and confirm `player_box_2027.*` appears after the
   first 2026-27 games (the pipeline runs 07:00 UTC daily from Oct 18).
4. If a schedule fallback is wanted, create a free balldontlie key and confirm 5 req/min is enough for one call/day.
5. Read https://disneytermsofuse.com/english/ (US text) and https://www.sports-reference.com/data_use.html for the
   `SOURCES` citations; both were blocked from this session.

## 5. Source links

- Sleeper API docs: https://docs.sleeper.com/ ; sleeper-go endpoint list: https://pkg.go.dev/github.com/lum8rjack/sleeper-go
- balldontlie docs: https://nba.balldontlie.io ; pricing: https://www.balldontlie.io ; terms: https://www.balldontlie.io/terms.html
- ESPN endpoints: https://github.com/pseudo-r/Public-ESPN-API (README + `docs/sports/basketball.md`); overview: https://sportsapis.dev/espn-api
- ESPN fantasy API client: https://github.com/cwendt94/espn-api (`espn_api/requests/constant.py`, `espn_api/basketball/`)
- Disney/ESPN terms: https://disneytermsofuse.com/?p=3351 ; https://disneytermsofuse.com/app/uploads/2020/04/Disney-Canada-Terms-of-Use-041420.pdf
- NBA.com terms: https://www.nba.com/terms ; nba_api docs: https://github.com/swar/nba_api (`docs/nba_api/...`); schedule blocking thread: https://github.com/swar/nba_api/issues/665
- NBA injury report PDFs: https://ak-static.cms.nba.com/referee/injury/Injury-Report_2026-03-11_03_30PM.pdf (pattern), https://ak-static.cms.nba.com/referee/injury/Injury-Report_2026-04-27_08_00PM.pdf
- sportsdataverse releases: https://github.com/sportsdataverse/sportsdataverse-data (README, CC BY 4.0 badge); producer: https://github.com/sportsdataverse/hoopR-nba-data ; loader URL patterns: https://github.com/sportsdataverse/hoopR/blob/main/R/load_nba.R
- FantasyPros API: https://www.fantasypros.com/api-data/
- Rotowire client docs: https://npmjs.org/package/rotowire-api-client ; https://unpkg.com/rotowire-api-client@1.0.1/docs/classes/index.RotowireNbaApi.DefaultRotowireNbaApiService.html
- Hashtag Basketball: https://hashtagbasketball.com/fantasy-basketball-projections-early.aspx ; terms https://hashtagbasketball.com/terms-conditions
- Sports Reference bot policy: https://www.sports-reference.com/bot-traffic.html ; terms (mirror): https://tostracker.app/document/sports-reference
- API-NBA guide: https://www.api-football.com/news/post/how-to-get-started-with-api-nba-the-complete-beginners-guide
- sportsdata.io: https://sportsdata.io/nba-api
- llimllib/nba_data: https://github.com/llimllib/nba_data
