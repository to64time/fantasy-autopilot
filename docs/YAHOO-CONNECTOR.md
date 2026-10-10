# Yahoo connector (`@fa/connector-yahoo`) and the PC executor

HypeSeason's moves run through a browser signed in as Kyle, on his own machine (Kyle's decision, Oct 10 2026, night;
see CLAUDE.md). This document says what the connector does, what is verified, and what still needs a real page.

## What it does
| Part | Function | Verified how |
| --- | --- | --- |
| Read a team page | `parseTeamPage(html)` → rows (slot, Yahoo id or `DEF:<nickname>`, status, Fan/Proj Pts, bye, opponent, game line, played, locked) | **Verified on Kyle's real Week 5 page** (`fixtures/hypeseason/yahoo/team-6-w05.html`, saved Sat Oct 10 after the Thursday game): 16 rows, nothing skipped, every row resolves, the Thursday player reads locked and played, byes and opponents right. Also on a synthetic page rendered from the Week 5 scrape for all 12 teams. |
| Roster snapshot | `rosterFromTeamPage`, `readLeagueRosters`, `importRosters(db, …)` → the planner's `roster-import` snapshot (`source: "yahoo-page"`) | Same validated builder as the manual importer (`rosterFromRows`). `importRosters` also records slot changes the ledger did not make as detected manual overrides. |
| Roster edit form | `parseRosterForm(html)`, `buildLineupBody(form, wanted)` | **Verified on the real page.** `#roster-edit-form` posts to `/f1/751011/6/editroster`; hidden fields `crumb`, `week`, `stat1`, `stat2`; one `<select name="<yahooId>">` per unlocked row (a defense uses Yahoo's team id, `100004` for the Bengals) in the "Edit" cell, with the slot codes we use (`QB`, `W/T`, `W/R`, `BN`...). A row whose game has started carries `<input type="hidden" name="<yahooId>" value="<slot>">` instead: the lock. The submit is `jsubmit=Save Changes`. Re-posting what the page shows moves nothing; a QB swap posts `29325=BN`, `40900=QB` with the locked row's hidden value kept. |
| Set a lineup | `setLineup(browser, …)` | Exercised on the real page with recorded playback (the save itself has not been sent to Yahoo yet). Checks legality against the roster Yahoo shows (locks included), refuses to touch a locked row, posts once, re-reads the team page and returns `confirmed` only when every wanted slot shows. An accepted-but-unapplied save is `failed` with the difference. |
| Run approved moves | `executeSubmitted(db, browser, …)` | Takes ledger rows in status `submitted` only (Kyle's Approve tap, or the planner in auto mode). `set_lineup` is the only executable type for now. Ends each row `confirmed` (platformRef = the re-read URL and time) or `failed`. Skips while paused, while exceptions are open, or when the league's automation level for the type is `off`/`observe` (raises a `ladder` exception). Unsupported types raise `unsupported-action`; an unverified save raises `unverified-write`. |
| Browser | `YahooBrowser` interface; `RecordedBrowser` (tests); `PlaywrightYahooBrowser` (apps/pc-executor) | `pnpm yahoo:rehearse` drives the Playwright class through `setLineup` against a local stand-in server: one POST, lineup confirmed from the re-read. |

The ladder (`executionPolicy` in `@fa/core`): `off`/`observe` → never sent; `recommend`/`approve` → only after Kyle's
Approve tap; `auto` → the planner may queue the move itself. The executor enforces it again, so a row that reached
`submitted` by mistake is still not sent while the level is `observe`.

## What is still needed from Kyle
1. ~~One real team page, saved as HTML.~~ Done Oct 10 (Week 5 page). To capture another week: In Chrome, on `https://football.fantasysports.yahoo.com/f1/751011/6`, press
   Ctrl+S and choose "Webpage, HTML Only", or in DevTools right-click `<html>` → Copy → Copy outerHTML (that is
   `document.documentElement.outerHTML`). Save it anywhere outside the repo, then run

       pnpm yahoo:sanitize path/to/saved.html --week 6

   It writes `fixtures/hypeseason/yahoo/team-6-w06.html` with the `crumb` input, every `<script>` body, `crumb=` query
   parameters and email addresses blanked, and prints what the parsers read from it: the roster rows, the form's action,
   field names, slot control names and option values, and anything unresolved. Review the file (it still shows the team
   and owner names), commit it, and `pnpm test` then runs `packages/connectors/yahoo/test/real-page.test.ts`, which is
   skipped until the file exists. A Claude session fixes whatever that suite or the tool's report shows differs (field
   names, option values, the locked-row markup, the bye-row columns). This capture has to happen in a browser signed in
   as Kyle, so it is done from the desktop app (Claude in Chrome) or by hand; cloud sessions cannot reach his Chrome.
2. ~~A page with a started game.~~ The Week 5 capture already has one (Thursday's game final): a hidden input replaces the select.
3. **First real save** in Week 7 on a harmless swap (bench ↔ bench is ideal), watched in the window, with the ledger row
   checked in Activity afterwards.

## Running the PC executor
See `docs/SETUP.md` → "PC executor". Commands: `login` (sign in once into the persistent profile), `read --week N`
(import all rosters), `run [--loop seconds]` (execute approved moves). It never logs in by itself, never answers a
CAPTCHA or 2FA prompt, and raises a `login-challenge` exception when Yahoo asks for one.

## Design notes
- Reads happen one page at a time with a polite delay; nothing is fetched in parallel.
- The connector sees only HTML and cookies held by the browser profile; no password is ever in the repo, the database or
  the environment.
- Everything the executor does is replayable from the ledger: payload, the posted moves, the re-read reference.
