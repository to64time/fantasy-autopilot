# Gwinnett's news watch

Kyle, Dec 16 2026 (7:14 PM PST, the project chat), on the coordinator's list of what is left for baseball, item 5
"Watch injuries and news. Get a push when a Gwinnett player or a target gets hurt, changes role or gets called up":
**"lets do all of them. take your time and build them correct"**. His card the same evening (7:25 PM PST), "Add ESPN's
injury notes to Gwinnett's news watch?": **"Yes, add ESPN's notes"**.

The watch tells; it never moves anyone. Its pushes say what happened and, where there is a fixed thing to say, what it
means for Gwinnett (the lineup run will propose the FODS IL move, the call-up check will weigh him, he is on the bid
list, he is in a trade offer the agent may pitch).

## Who is watched
- Every player on Gwinnett's FODS roster, from the desk's newest read (`baseball-desk-read` → `myTeam`): the 26-man,
  the 40-man in the minors and the minors.
- The bid list in force (`leagues/baseball/offseason-moves.json` `bids`, primaries and backups).
- The players the trade agent's offers would get (`leagues/baseball/trade-offers.json`, while the sheet is fresh:
  `asOf` + `maxAgeDays`) and the deadline plan's pitches (the newest `baseball-deadline` snapshot's `pitch`).
- Pickups waiting on Kyle's Approve (open `fa_bid` rows of the lineups autopilot; an offseason bid row adds the note "A
  bid for him waits on your Approve" to his items).
- Names Kyle adds: `leagues/baseball/news.json` `extra` (`{ name, mlbam, note }`; the id when the name is shared).

Each is linked to MLB's id by the day rates (`leagues/baseball/day-rates-2027.json`, FODS id → MLBAM id), else by a
name search on MLB's Stats API (at most 5 a read; kept in the snapshot's `resolved`): one hit, else the one active hit,
else the one in the organization FODS shows him with. A name the search cannot settle is listed on the page as not
watched (Dec 16: Zander Mueth, no hit).

## What counts as news
By the day MLB **announced** it (a transaction's `date`; its `effectiveDate` can be earlier, a retroactive IL
placement, or later, a 60-day transfer):

| Kind | From | 26-man / IL | 40-man, minors | Minors | Targets |
|---|---|---|---|---|---|
| Injured list on, moved to the 60-day | MLB | 4 | 3 | 2 | 3 |
| Off the IL | MLB | 3 | 2 | 2 | 2 |
| Called up, contract selected | MLB | 3 | **4** | 3 | 2 |
| Optioned, outright, DFA, waivers, released, traded, claimed | MLB | 4 | 2-3 | 1-3 | 3 |
| Signed (a real-life signing, a minor-league deal, abroad) | MLB | 3 | 3 | 2 | 3 |
| Rehab assignment, the minors' IL, a farm promotion | MLB | 2 | 2 | 1-2 | 1-2 |
| A move across a level (DSL Reds → DSL Rojos), outside affiliated ball (winter leagues, Mexico, the independents) | MLB | 1 | 1 | 1 | 1 |
| On ESPN's injury list, his status or return date moving | ESPN | 4 | 3 | 2 | 3 |
| A new ESPN note with the same status, off the list | ESPN | 2 | 2 | 1 | 2 |
| A hitter's role (everyday, part-time, bench) changing | box scores | 3 | 3 | 2 | 3 |
| An everyday hitter out of the lineup 3 straight games, no IL move | box scores | 3 | 2 | 1 | 2 |
| A starter to the bullpen or back, a closer change, a skipped start | box scores | 2 | 2 | 1-2 | 2 |
| A club change MLB's rosters show with no transaction (a safety net) | rosters | 3 | 3 | 2 | 3 |

4 and 3 ring; 2 rides along in a push something louder rings and stays on the page; 1 is the page only
(`pushMinPriority` 3). A number change, an All-Star roster and an activation with no list named are not news.

Each item once (its key in the snapshot's `seen` for 30 days). MLB re-posts a move now and then (Nick Kurtz's IL
placement on Jul 10 2026 and again on Jul 11 "retroactive to July 10"; Kai-Wei Teng's rehab assignment twice on Jul 10):
the same kind of move at the same club within 3 days, nothing between, is one item. An ESPN note on a player MLB put on
the IL in the same read joins MLB's line instead of making its own. ESPN's list is read against the last read: the
first read is the baseline (its players are listed under "Hurt now", not pushed).

## The reads
- `baseball-news` (no schedule): the Hawks executor's pass starts the **morning** read once today's desk read is in, or
  from 11 AM PT without it (from 8:30 AM at the earliest), and in MLB's regular season (`leagues/baseball/lineups.json`
  `regularSeason`) an **afternoon** read from 3:30 PM PT; each with a key for the day and slot in the global scope and a
  guard on the stored snapshot (`periodKey` `<day>-<slot>`). By hand: Trigger.dev → Tasks → baseball-news → Test with
  `{ "force": true, "slot": "morning" }`.
- One Browserless connection a read (`fetchJsonsInBrowser`, never a request straight from Trigger.dev): MLB's
  transactions at every level for the last 7 days (3 in season; the first read 7), MLB's clubs and their levels (once a
  week), where MLB has each watched player (`rosterEntries`, morning only), ESPN's MLB injury list (its other address in
  a second connection only when the first fails), the name searches, and in the season's mornings the last 21 days of
  games with their posted lineups and the watched pitchers' game logs; from Feb 1, MLB's season dates for the lineup
  config's season check (audit R-23, `docs/BASEBALL-LINEUPS.md` → The season's dates). About 1 unit a read: about 30 a month in the
  offseason, 60 in the season.
- A read that gets nothing at all fails (the task retries once); a part it misses is listed on the page under "Not read
  this time" and its state carries over (ESPN's list, where each player is). An empty ESPN list is taken as not read
  unless the answer lists the clubs and an earlier read had players on it; when more than half of at least three watched
  players leave the list in one read, the change is held one read before anyone is told "off the list" (audit B-58).
- Saves a `baseball-news` snapshot (league null) and pushes Kyle once a read when something rings (`intel`, kind
  `baseball-news`, `/baseball/news`, the inbox row's id `baseball-news-<day>-<slot>`). The first read sends one summary
  instead ("Gwinnett news watch is on": how many are watched, who is hurt now, who has no club, the loud items of the
  last 7 days).

## The role rules on real seasons
Pre-registered in `docs/backtest/PREREG-news-roles.md` (committed before the run), run by `pnpm backtest:news-roles`
(`NODE_USE_ENV_PROXY=1 pnpm backtest:news-roles --fetch` pulls the two seasons once into
`/mnt/project-files/mlb-news/calibration/`), results in `docs/backtest/news-roles-2025-2026.json`. Each morning of 2025
and 2026 run as the watch would, every MLB player watched, each item judged against what happened next.

| Rule | 2025 confirmed (pre-registered values) | Chosen | 2025 | 2026 | Items per regular a season | Flip-backs |
|---|---|---|---|---|---|---|
| A hitter's role | 65.9% | tuned: 21 days, 10 club games, leaving everyday below 0.50 | 75.1% | 70.6% | 1.8 | 5% |
| Out 3 straight games | 54.5% explained (bar 50%) | default | 52.9% | 58.7% | 1.0 | — |
| Rotation ↔ bullpen | 59.6% | rides along | 59.1% | 47.6% | 0.4-0.6 | 23-28% |
| Closer change | 54.3% | rides along | 51.2% | 44.8% | 0.8-0.9 | 16-18% |
| Skipped start | 16.4% explained | rides along | 17.2% | 48.5% | 0.4 | — |

(Under the chosen rules for all; the window and the minimum of club games are shared, so every rule was measured again
under them.) The pitchers' role changes and a skipped start still show on the page and in a push something else rings;
they do not ring alone.

Two things written down after the first run, both in the direction of fewer pushes: (1) the first run counted an
absence or a skipped start again each morning it lasted, which the watch never does (its `seen`); the simulation now
counts each once, as the watch does. (2) The pre-registration adopts tuned values that "meet the bar"; the tool reads
that as meeting it on 2025, where they were chosen, as well as on 2026: the skipped-start rule's best on 2025 was its
default at 16%, which met the bar on 2026 alone (52%), and it rides along.

## Sources and terms
- MLB's Stats API (SOURCES `mlbStatsApi`: Kyle's personal fantasy use, a few requests a day, through the Browserless
  browser; `mlb/policy.json` for the study's bulk pull, his card Dec 10 2026).
- ESPN's MLB injury list (SOURCES `espnMlbInjuriesLive`): ESPN's site API, undocumented; Disney's terms bar automated
  access, which Kyle accepted for his personal use (Oct 20 and Oct 24 2026) and for this read (his card Dec 16 2026,
  "Yes, add ESPN's notes"). Browserless only.
- Never FanGraphs or Baseball Reference (their terms forbid scripts).

## Where it lives
- `packages/ingest/src/mlb/news.ts`: the readers (every-level transactions, clubs, pitchers' game logs, games with
  lineups over a window, name search, ESPN's list), parsed against recorded answers (`fixtures/baseball/mlb/news-*`).
- `packages/planner/src/mlb/news.ts` (`@fa/planner/mlb-news`): the watch list, what each move means, the priorities,
  the roles, ESPN's diff, the push and the page.
- `apps/worker/src/lib/baseball-news.ts`, `apps/worker/src/trigger/baseball-news.ts`; started in
  `apps/worker/src/trigger/hawks-execute.ts`.
- `apps/web/app/baseball/news/page.tsx` (`/baseball/news`, linked from the Baseball page).
- `leagues/baseball/news.json`: the settings (every key optional; the role rules stay in code with the study).
- Tests: `packages/ingest/test/mlb-news.test.ts`, `packages/planner/test/mlb-news.test.ts`,
  `apps/worker/test/baseball-news.test.ts`.
