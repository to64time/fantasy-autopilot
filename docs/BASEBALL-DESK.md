# The baseball GM desk (Gwinnett Stripers, AAA on FODS)

Kyle, Dec 10 2026, picking the first of the project chat's builds: "and start on 1 if you can do both". Item 1 was
"Baseball GM desk. A morning read of your roster, the league's moves and the Slack, with pushes when something
matters." The desk **reads only**. Every move in the baseball league is Kyle's own, on FODS. Nothing is registered for
the league, nothing acts for it, and nothing is posted in its Slack.

## When it runs
- The task `baseball-desk` has no schedule of its own, so the free plan's 10 schedules are unchanged. The first hourly
  `hawks-slack` run at or after `readAfterHour` (8 AM Pacific, in `leagues/baseball/desk.json`) that finds no
  `baseball-desk-read` of today's Pacific day stored starts it (`deskStartIfDue`), with the key
  `baseball-desk-<Pacific date>-h<hour>` in Trigger.dev's **global** scope (a plain string from inside a task is scoped
  to that run in v4, which made the desk read every hour until Dec 17 2026: audit B-01). So it reads once a day.
  `hawks-slack` fires up to an hour after its cron time, so the read lands between about 8 and 9:30 AM PT.
- A morning whose read failed is started again by each of the next three hourly runs (four starts at most, the last in
  the 11 AM hour), then left until tomorrow. From 11 AM PT the offseason moves and the rival tracker run on the last
  stored read and say so (audit R-12).
- A second start the same day opens nothing on FODS: `runBaseballDesk` answers "already read today" unless the payload
  asks `{"force": true}` or `{"rosters": true}`.
- It starts only when `BROWSERLESS_TOKEN` is set. It takes the same concurrency slot as the Hawks' FODS reads
  (`hawksExecutorLimit`), so only one Browserless browser is open at a time.
- **Every Sunday** (`rostersWeekday` 0; Monday until Dec 11 2026, moved so the Sunday 6 PM Gwinnett report,
  `docs/BASEBALL-REPORT.md`, sees that morning's rosters), the read also covers all 30 AAA rosters. It does the same on any morning when
  no rosters were read in the last 8 days, which includes the very first read. The rosters are stored as
  `baseball-league-rosters` for the player values and a future trade finder. The thread "Build the baseball projection
  model" uses them. A team whose roster page fails that morning is kept from the last stored read, marked
  `carriedFrom` (when it was really read) and listed under `carried`, so the snapshot always has every team the last
  read had (Dec 13 2026: Lehigh Valley's `/baseball/roster/<id>` answered HTTP 404 after FODS's 2027 rollover, and the
  first Sunday read stored 29 teams). The missed page is still listed under `missed`.

## What it reads
Only FODS's `/baseball/` pages, never the NBA side (Kyle, Dec 10: "make sure its the baseball one"). It uses the
read-only cloud browser (`openFods()`): the stored FODS login, the same as basketball's, signs in, and every POST is
refused. `getBaseball` refuses any path outside `/baseball`, any status of 400 or more, and any page that lands off
`/baseball`.

| Page | URL (league_id = AAA) | Parser (`@fa/connector-fods` `baseball.ts`) |
|---|---|---|
| Gwinnett's roster | `/baseball/roster/<team id>` | `parseBaseballRoster`: counts, financials by year, players with contracts by year |
| Transaction log | `/baseball/activity?league_id=` | `parseBaseballActivity`: times in UTC; only AAA rows are kept |
| Pending free-agent bids | `/baseball/bids/pending?league_id=` | `parsePendingBids` |
| Waivers | `/baseball/waivers?league_id=` | `parseWaivers` |
| Trade block | `/baseball/trade-block?league_id=` | `parseTradeBlock`: team, player, contract, notes |
| Calendar, this year and next | `/baseball/calendar?league_id=&year=` | `parseBaseballCalendar` |
| Standings, March-October (the deadline plan's race) | `/baseball/standings?league_id=&year=` | `parseBaseballStandings` |
| Offseason pages: team control, team options, QOs, arbitration, draft room, Rule 5, Rule V eligible list | `desk.json` `windows` | `baseballPageState`: title, text, lines, tables, with forms, buttons and countdowns removed |

A window marked `quiet` (the Rule V eligible list, since Jan 2 2027) is read and stored like the others, but a change to
it is not a desk matter: the Rule V plan (docs/BASEBALL-RULE5.md) reads it and pushes what it means. The "Yours:" names
in a window's line stop at 12 ("and N more").

That is 14 pages a morning, 15 from March to October with the standings (one more until Dec 15 2026: the FYPD lottery page, `/baseball/fypd-lottery`, has answered HTTP
404 since FODS's 2027 rollover on Dec 12 and is gone from FODS's menu, so it left `windows`; `windowsNote` says to add
it back if it returns), plus 29 rosters on Sundays (Gwinnett's is read once). The pages captured on Dec 10 are
the parsers' fixtures (`fixtures/baseball/fods/*-2026-12-10.html`, trimmed, with the CSRF values cut).

If one page fails, it is listed under "Not read" and the rest of the read stands; the market lines say "not read this
morning" for it and compare only with a read that had it (audit B-57). A deadline's countdown mark (the configured days,
3, 1, 0) missed by a failed morning is told at the next read, once a mark (audit R-29). If FODS asks for a sign-in that the
stored login cannot pass, the whole read stops (see "When it fails").

## What counts as "matters" (the push)
`@fa/planner` `mlb/desk.ts` `buildBaseballDesk` compares the morning's read with the last one. Where a page was
missed, it compares with the newest read that had it (`deskBaseline`, which looks back over the last 7 reads). A
missed page therefore neither hides the next morning's news nor brings old news back as new. These are the items, in
this order:

1. A count over its limit (26-man, 40-man, SP on the 26-man). Extensions and restructures are left out: FODS's
   "Extensions 3/2" is shown on the Gwinnett section as a question for the commissioner, not pushed every morning.
2. A change on Gwinnett's roster: a player in or out, moved, or with a changed contract.
3. A move that names Gwinnett.
4. An AAA trade.
5. A division rival adding a player (NL East: Lehigh Valley, Syracuse, Jacksonville, Rochester).
6. "and N other AAA moves", shown only when one of 3-5 is there.
7. New pending free-agent bids.
8. New players on waivers.
9. A change on an offseason page: "<page> on FODS: <what is new>". For example, the draft room opening, QOs set, or
   the commissioner setting TC salaries.
10. New dates on the league calendar.
11. A calendar date exactly 7, 3, 1 or 0 days away.

The push comes only when something is on that list. It is titled "Gwinnett Stripers desk, <weekday>, <date>", shows at
most 6 lines, and adds "and N more on the site" when there is more. It goes through `push()`: the Slack DM and the
app, group `intel`, kind `baseball-desk`, no league.

The first read sends one summary instead, titled "Gwinnett Stripers desk is on": the roster counts, 2027 payroll
against the tax line, the last AAA move, the calendar, and "From now on: a push only when something changes that
matters."

The league's Slack posts are listed on the desk but never pushed again. The hourly `baseball-slack` read already
pushes them.

## Where to see it
The site's **Baseball** page (`/baseball`, linked from home) shows the newest `baseball-desk` snapshot in these
sections: What matters, Gwinnett, League moves, Market, Offseason windows, Calendar, Slack, Reads.

## What it stores
All of it goes in `snapshots` with `league_id` null:
- `baseball-desk-read`: the morning's parsed read.
- `baseball-desk`: what the page and push show.
- `baseball-league-rosters`: Sundays only, `{readAt, leagueId, teams[]}`, each team a `parseBaseballRoster` result
  with its `teamId`.

Each kind's period key is the Pacific date. `pruneBaseballDesk` keeps 45 days, and always the newest of each kind.

## When it fails
- If nothing at all could be read, or FODS stopped the sign-in, the run raises one non-blocking exception
  `baseball-desk-failed` (league null) and sends one push, "Baseball desk: the FODS read stopped". It does this once
  while the problem lasts; the next good read closes the exception.
- A refused stored login is the same login the Hawks' salary reads use, so their own exception will say the same thing.

## Cost
About 2-3 Browserless units a morning (13 pages in one or two connections, including the sign-in), plus about 4 more
on Sundays for the rosters. That comes to about 90 a month out of the free plan's 1,000. No new service, no new
secret, no migration.

## What FODS's baseball side looked like (Dec 10 2026)
- All 2026 dates have passed. The 2027 calendar says "No dates set for 2027 yet."
- The MLB league is already making team-control tenders for 2027. AAA's last move was Nov 27 PT.
- The draft room is closed. Bids and waivers are empty. The trade block lists 55 players from 19 teams.
- Gwinnett: 26-man 25/26, 40-man 40/40 (full), SP 6/6, minors 80. FODS shows "Extensions 3/2", which is over its own
  limit and a question for the commissioner. 2027 payroll is $217.4M, $26.6M under the $244M tax line.
