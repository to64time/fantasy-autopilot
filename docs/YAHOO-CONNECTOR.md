# Yahoo connector (`@fa/connector-yahoo`) and the PC executor

HypeSeason's moves run through a browser signed in as Kyle, on his own machine (Kyle's decision, Oct 10 2026, night;
see CLAUDE.md). This document says what the connector does, what is verified, and what still needs a real page.

## What it does
| Part | Function | Verified how |
| --- | --- | --- |
| Read a team page | `parseTeamPage(html)` → rows (slot, Yahoo id or `DEF:<nickname>`, status, Fan/Proj Pts, bye, opponent, game line, played, locked) | **Verified on Kyle's real Week 5 page** (`fixtures/hypeseason/yahoo/team-6-w05.html`, saved Sat Oct 10 after the Thursday game): 16 rows, nothing skipped, every row resolves, the Thursday player reads locked and played, byes and opponents right. Also on a synthetic page rendered from the Week 5 scrape for all 12 teams. |
| Roster snapshot | `rosterFromTeamPage`, `readLeagueRosters`, `importRosters(db, …)` → the planner's `roster-import` snapshot (`source: "yahoo-page"`) | Same validated builder as the manual importer (`rosterFromRows`). `importRosters` also records slot changes the ledger did not make as detected manual overrides. |
| Roster edit form | `parseRosterForm(html)`, `buildLineupBody(form, wanted)` | **Verified on the real page.** `#roster-edit-form` posts to `/f1/751011/6/editroster`; hidden fields `crumb`, `week`, `stat1`, `stat2`; one `<select name="<yahooId>">` per unlocked row (a defense uses Yahoo's team id, `100004` for the Bengals) in the "Edit" cell, with the slot codes we use (`QB`, `W/T`, `W/R`, `BN`...). A row whose game has started carries `<input type="hidden" name="<yahooId>" value="<slot>">` instead: the lock. The submit is `jsubmit=Save Changes`. Re-posting what the page shows moves nothing; a QB swap posts `29325=BN`, `40900=QB` with the locked row's hidden value kept. |
| Set a lineup | `setLineup(browser, …)` | Exercised on the real page with recorded playback (the save itself has not been sent to Yahoo yet). Checks legality against the roster Yahoo shows (locks included), refuses to touch a locked row, posts once, re-reads the team page and returns `confirmed` only when every wanted slot shows. An accepted-but-unapplied save is `failed` with the difference. Nothing is saved when the page shows another week than the move's, when the form's hidden `week` is another week, or when the form's method is not POST (audit of Nov 24 2026; the same method check guards the add/drop and trade forms). **A planner row makes only its own changes** (Kyle, Nov 2 2026: "keep my edits"): the executor passes the plan's `previousLineup` as `base` (`planBase`, from the row's provenance; when an executor saved another lineup of the week since that read, the lineup Yahoo's re-read showed after that save, stored on its confirming event as `data.after`: audit BUG-181), and `mergeApprovedLineup` carries out the plan's changes against that read on top of the page as it is now, so Kyle's own edits on Yahoo since the read stay; a change touching a player he moved himself, a locked player or one no longer on the roster saves nothing (`failed`, "not saved: ...", naming the players). Kyle's own lineup from the site (no plan behind it) is saved whole. |
| Available players | `parsePlayersPage(html)` → rows (key, name, team, position, status, availability `FA` / `W` / `owned`, the waiver note, the row's `addplayer` link and its `apid`) | **Unverified**: built on the team page's markup (statTable ids, player/team links, status classes) plus an availability cell reading "FA" or "W (Wed)" and an owner link. Needs a saved players page (below). |
| Add / drop confirmation | `parseTransactionForm(html)`, `buildTransactionBody(form, { drop })` | **Checked on real pages** (week 13, saved Dec 6 2026: `add-w13.html`, `drop-w13.html`): keeps every hidden field (`stage`, `crumb`, `stat1`, `stat2`, `apid`), finds each player offered to drop as a `dpid` checkbox by the player link in its table row (a can't-cut player has none and is refused), and the submit `submit_drop_player`, which Yahoo writes after the roster tables where the HTML parser has already closed the form (read from the page's text). Refuses to post a form that already carries a drop nobody asked for. Still unverified: whether posting the drop page (`stage=1`) needs a second confirmation step; the re-read catches it (an unverified write, never a confirmed one). |
| Add, drop, add/drop, waiver claim | `addDrop(browser, { kind, add, drop, … })` | Exercised on synthetic pages with recorded playback. Reads the team page (locks, roster size, protected players; nothing is posted when it shows another week than the move's), then the available-players list for the position, 25 a page, reading the next pages (`count=25, 50, 75`, at most 4, one at a time) until the player is found or a page comes back short (the second page's markup is assumed to be the first's: never captured) (refuses a player who is owned, on waivers for an `add`, or a free agent for a `waiver_claim`; refuses an add with no drop on a full roster), opens the confirmation page, posts once, and re-reads the team page: `confirmed` only when the added player shows, the dropped one is gone and every other row is still listed (a re-read with no rows or missing rows is an unverified write, audit BUG-163). A `waiver_claim` is `confirmed` as a claim only when a pending-transactions block of the re-read (never the post's own answer; `parsePendingClaims`, unverified markup, a heading must say "pending") names the player; the claim's outcome shows up in the next roster import. A claim already pending for the player before any post (this move's earlier save, or Kyle's own) is confirmed with nothing posted and a note that its drop was not checked: which player it drops is not on the page (audit BUG-190). |
| Pending trade offers | `parseTradeOffers(html, { leagueId, myTeam, myKeys })`, `offersFromTeamPage`, `readTradeOffers(browser, …)` | **Unverified**: an offer is found from a trade-like link (review / respond) outside the navigation, scoped to the nearest row or item naming players, or from a block whose id, class or heading says "trade" or "pending". Which side a player is on comes from my own roster (on it = given, else received), the other team from its `/f1/<league>/<n>` link, the offer key from the link's `transaction_key` / `tid`. `importRosters` stores the offers found on my team page as `tradeOffers` in the roster-import snapshot; the planner grades them. Needs a team page saved while an offer is pending (below). |
| Answer an offer | `parseTradeReviewPage`, `decisionControl`, `respondTrade(browser, { team, give, get, decision })` | **Unverified** markup, exercised on synthetic pages. Reads the team page, finds the pending offer with the same team and players (refuses otherwise, and when it has no review link), opens the review page, checks it names exactly the offer's players, finds exactly one accept or reject control by its label, posts once, re-reads the team page, which must show a whole roster: `confirmed` only when the offer is no longer listed, or after an accept is listed without a review link (Yahoo's league vote; the roster change shows in the next import). An accept that would give away a protected player is refused before any page is read. Before any send (Nov 5 2026, audit BUG-043): an accept the roster already shows (every player I get on it, every one I give gone, every row resolved) is confirmed, nothing sent; after an earlier send whose run ended before its ledger write (the executor's `TRADE_SENDING_NOTE` mark on the row), the first read is judged as that send's re-read. |
| Propose a trade | `parseProposeForm`, `buildProposeBody`, `confirmationStep`, `proposeTrade(browser, { team, give, get, note })` | Address as the league's pages link it (`/f1/<league>/<team>/proposetrade?stage=1&mid2=<team>`, seen Dec 6 2026); **unverified** markup (after the trade deadline Yahoo answers the page with "The trade end date has passed", so the form waits for next season), exercised on synthetic pages. Refuses a protected player, a player not on my roster, one already on it, and an identical offer already pending (unless an earlier send of this proposal was cut off before its ledger write: then that pending offer confirms it, nothing sent; a trade the roster already shows confirms it too; Nov 5 2026). Ticks exactly the wanted players (refuses a pre-ticked one), adds the note when the form has a note field, posts once; when the response is a "review and send" step (a trade form with no player choices and one send button) posts that once more; `confirmed` only when the re-read lists the proposal as pending. |
| Run approved moves | `executeSubmitted(db, browser, …)` | Takes ledger rows in status `submitted` only (Kyle's Approve tap, or the planner in auto mode). Executable types: `set_lineup`, `add`, `drop`, `add_drop`, `waiver_claim` (payload `{ add, drop }` in canonical ids, the planner's shape), `trade_respond` (`{ team, give, get, decision }`) and `trade_propose` (`{ team, give, get, note? }`). Ends each row `confirmed` (platformRef = the re-read URL and time) or `failed`, or leaves it approved (`held`, with a `held:` ledger note) when Yahoo would not show a page the move needs before anything was posted; the moves behind it still run (moves never held go first; after two holds in a row the rest of the pass waits). Any other error before a save that does not stop the pass (an unexpected one, such as a parser meeting a page it does not know) holds the move the same way. A held move is tried again no sooner than 10 minutes later and fails, nothing posted, once it has been held three times over at least an hour (`holdState`, `HOLD_RETRY_MS`, `HOLD_MIN_TRIES`, `HOLD_LIMIT_MS`; times on the database's clock). An unexpected error after a save went out fails the move with an `unverified-write`, never leaves it approved. Right before each save it renews the executor lease and re-checks that the row is still approved, nothing blocks automation, no pause is set, the type's level still allows it and its approval has not run out (audit BUG-192); a failed check sends nothing and leaves the row approved for the next pass to close or run. Within a week, the newest approved lineup replaces the older ones (closed unsent, and pushed: "an older approved lineup was not saved"), but only a newer lineup this pass would run (not one whose approval ran out, whose level needs Kyle's own Approve, or held over the limit: audit BUG-191); a row's approval time is its latest real step into `submitted`, never a note on it (a hold, a trade's sending mark: audit BUG-160). Skips while paused, while exceptions are open, or when the league's automation level for the type is `off`/`observe` (raises a `ladder` exception). A move that would drop or trade away a player in `settings.protectedPlayerIds` is never run (`protected-player` exception). **Sending a trade (a proposal, or accepting an offer) is only ever run when the row reached `submitted` through Kyle himself** (an event whose actor starts with `kyle`, the approval link or the Slack button); a planner-queued one is closed `failed` with a non-blocking `approval-required` exception (since BUG-014; it used to be skipped and stay approved), whatever the ladder says. Rejecting an offer follows the ladder like any move. Unsupported types raise `unsupported-action`; an unverified write raises `unverified-write`. |
| The market (Yahoo's ranks) | `parseMarketPsv(text)` (ATMFL's `scripts/yahoo_market.js` psv), `marketUrl(ref, { season, count })`, `parseMarketPage(html)`, `resolveMarket(rows, index, meta)` → `MarketSnapshot` in canonical ids, `saveMarketSnapshot(db, …)` (kind `market`) | The psv path is verified on ATMFL's three captures (`fixtures/hypeseason/yahoo/market-w03..05.psv`: every row resolves, the posted points rebuild exactly, docs/MODEL.md item B). `parseMarketPage` is **unverified** (no capture yet): the players-page table walk with the columns read by header text ("Pre-Season", "Current", "Fan Pts", "% Rostered"); it ships to the executor only after a sanitized capture passes a real-page test. Until then `read --week N --market-psv <file>` stores the psv. |
| Browser | `YahooBrowser` interface; `RecordedBrowser` (tests); `PlaywrightYahooBrowser` (apps/pc-executor) | `pnpm yahoo:rehearse` drives the Playwright class through `setLineup` against a local stand-in server: one POST, lineup confirmed from the re-read. |

The ladder (`executionPolicy` in `@fa/core`): `off`/`observe` → never sent; `recommend`/`approve` → only after Kyle's
Approve tap; `auto` → the planner may queue the move itself. The executor enforces it again, so a row that reached
`submitted` by mistake is still not sent while the level is `observe`.

## What is still needed from Kyle
1. ~~One real team page, saved as HTML.~~ Done Oct 10 (Week 5 page). To capture another week: In Chrome, on `https://football.fantasysports.yahoo.com/f1/751011/6`, press
   Ctrl+S and choose "Webpage, HTML Only", or in DevTools right-click `<html>` → Copy → Copy outerHTML (that is
   `document.documentElement.outerHTML`). Save it anywhere outside the repo, then run

       pnpm yahoo:sanitize path/to/saved.html --week 6

   It writes `fixtures/hypeseason/yahoo/team-6-w06.html` with the `crumb` input, every `<script>` body and HTML comment,
   token-like parameters and attributes (`crumb=`, `ns_guid=`, `data-*crumb*`, `<meta name="crumb">`, quoted, unquoted,
   entity-encoded or escaped JSON) and email addresses blanked, and writes nothing when any survives or when the saved
   page's own crumb still appears anywhere in the result (audit BUG-183); it prints what the parsers read from it: the roster rows, the form's action,
   field names, slot control names and option values, and anything unresolved. Review the file (it still shows the team
   and owner names), commit it, and `pnpm test` then runs `packages/connectors/yahoo/test/real-page.test.ts`, which is
   skipped until the file exists. A Claude session fixes whatever that suite or the tool's report shows differs (field
   names, option values, the locked-row markup, the bye-row columns). This capture has to happen in a browser signed in
   as Kyle, so it is done from the desktop app (Claude in Chrome) or by hand; cloud sessions cannot reach his Chrome.
2. ~~A page with a started game.~~ The Week 5 capture already has one (Thursday's game final): a hidden input replaces the select.
3. **First real save** in Week 7 on a harmless swap (bench ↔ bench is ideal), watched in the window, with the ledger row
   checked in Activity afterwards.
4. ~~The transaction pages~~ Done: the players list Oct 20 (`players-w06.html`), the add and drop pages Dec 6 2026
   (`add-w13.html`, `drop-w13.html`, with `team-6-w13.html`), saved by the PC session with GET only. Kept for the
   next capture: the transaction pages, so the add/drop and waiver code can be checked against real markup before the ladder reaches
   waivers (after two clean weeks of lineups). Three saves from the signed-in browser, read-only, nothing submitted:
   - the available-players list: on the league's Players tab pick "Available" (free agents and waivers) and one position,
     save as HTML, then `pnpm yahoo:sanitize that.html --kind players --week 6` → `fixtures/hypeseason/yahoo/players-w06.html`;
   - the add confirmation page: click "Add" on any available player, save the page that asks which player to drop,
     **do not press the final button**, then `pnpm yahoo:sanitize that.html --kind add --week 6` → `add-w06.html`;
   - the drop confirmation page: click "Drop Player" on the team page, save the page, **do not confirm**, then
     `pnpm yahoo:sanitize that.html --kind drop --week 6` → `drop-w06.html`.
   The tool prints the rows, availability, add links and the form's fields and drop choices, and `pnpm test` then runs the
   matching suites in `real-page.test.ts` (skipped until each file exists). A session fixes whatever differs: the
   availability text, the `addplayer`/`dropplayer` addresses, the drop control's name, and where pending waiver claims are
   shown (`parsePendingClaims` currently looks for a block whose id, class or heading says "pending").
5. **The trade pages** (still needed; not possible until next season: on Dec 6 2026 the league's trade deadline had
   passed, Yahoo answered the propose page with "The trade end date has passed" and no offer was pending, so BUG-110
   stays open). The trade pages, so the trade code can be checked before the ladder reaches trades. Gap from the Oct 14 review,
   closed on synthetic markup and to be checked with these captures: after an *accept* is posted, Yahoo may list the
   trade in a "pending league approval / review" block with the same players. `respondTrade` now reads a still-matching
   block as "still pending" only when it carries a review link (the post is refused without one, so an unanswered offer
   always has it); a match without a link is the answered trade awaiting league review, `confirmed` with a note on the
   ledger row. That exception is for accepts only: after a *reject* any matching block fails the row (a rejected trade
   is never reviewed). Either way the re-read must be a whole roster first: no roster rows (a 200 error or maintenance
   page), or my side of the trade not whole, fails the row as an unverified write instead of reading as "answered"
   (Oct 15 review). If the real review-period block keeps a link, this rule needs the capture. Trades are not on the ladder
   yet, so nothing runs this code live. Three saves, read-only, nothing submitted and no offer answered:
   - the team page while an offer is pending (any offer, incoming or one you sent): save
     `https://football.fantasysports.yahoo.com/f1/751011/6` as HTML, then
     `pnpm yahoo:sanitize that.html --kind trades --week 6` → `fixtures/hypeseason/yahoo/trades-w06.html`. The report
     shows each offer the parser found (team, give, get, review link); if it finds none, the block's markup differs and
     a session fixes `parseTradeOffers` from the file;
   - the review page of an incoming offer: click its "Review"/"Respond" link, save the page that shows Accept and
     Reject, **press neither**, then `--kind review` → `review-w06.html`;
   - the propose form: open "Propose Trade" against any team, save the page with the two rosters and their checkboxes,
     **do not send**, then `--kind propose` → `propose-w06.html`. The address is known since Dec 6 2026
     (`/f1/751011/6/proposetrade?stage=1&mid2=<team>`, `proposeTradeUrl`); note whether a "review and send" step follows.
   `pnpm test` then runs the three trade suites in `real-page.test.ts`. Until then nothing here runs on Yahoo: the
   ladder reaches trades last, and a trade is only ever sent after your own Approve.
6. **The market page** (optional, for the trade proposals' market values): one page of the league's players list with
   every taken offensive player by overall rank, `https://football.fantasysports.yahoo.com/f1/751011/players?status=T&pos=O&cut_type=9&stat1=S_S_2026&myteam=0&sort=OR&sdir=1&count=0`
   (ATMFL's address, `marketUrl`), saved as HTML → `fixtures/hypeseason/yahoo/market-w06.html`. A session then checks
   `parseMarketPage` against it (the column headers, the owner cell) and adds the real-page test. Until then keep running
   ATMFL's `scripts/yahoo_market.js` in the league tab and pass its psv to `read --week N --market-psv <file>`.

## Running the PC executor
See `docs/SETUP.md` → "PC executor". Commands: `login` (sign in once into the persistent profile), `read --week N`
(import all rosters; `--market-psv <file>` also stores Yahoo's ranks from ATMFL's psv as a `market` snapshot for the trade proposals), `run [--loop seconds]` (execute approved moves), `export-session` (seal the signed-in session for the cloud browser). It never logs in by itself, never answers a
CAPTCHA or 2FA prompt, and raises a `login-challenge` exception when Yahoo asks for one. A sign-in page met before a
move posts (strict test: landed on login.yahoo.com, or the username/password form) stops the pass with the move still
approved; one met after a post leaves the move failed with an `unverified-write` exception, never retried. A page that
only carries the top bar's login.yahoo.com links is not a sign-in: every signed-in Yahoo page has them.
A page Yahoo will not show before a move posts (`PageUnavailableError`: a load that failed or timed out, a "not now"
status — 403, 408, 425, 429, 5xx, Yahoo's 999 — or a team page without its roster tables) holds that move, still
approved, and the pass goes on to the next; any other error status (404, 400...: a wrong address or request) fails it. A save the browser never sent (`NotPostedError`: the tab or the
cloud's connection was gone, or the form page is over a minute old because the computer slept) also leaves the move
approved and stops the pass; any other error from a save counts as posted. A launch that fails because the profile is
open in another command (checked before launching: Windows' `lockfile`, elsewhere the `SingletonLock` link) is
`ProviderUnavailableError`: nothing is touched. One executor command at a time. A crashed tab counts as closed; a
replacement tab is always a new one, never one of Kyle's.

## The cloud browser
`apps/worker` `yahoo-cloud` runs the same passes (`readPass` / `runPass` in `src/executor.ts`) on a Browserless
browser, with the session `export-session` sealed on the PC (`src/session.ts`; Yahoo's cookies, leaving out Yahoo
Mail's own, and the fantasy pages' storage; the sign-in cookies themselves open every Yahoo service; AES-256-GCM, key
`YAHOO_SESSION_KEY`; a headless browser's user agent is stored as plain Chrome). `TabYahooBrowser` (`src/page-browser.ts`)
is the PC's and the cloud's page loads and form saves. Every pass holds the league's executor lease (`@fa/db`
`withLease`, renewed before each move and again right before each save), so the two never act at once; renewing never
takes a lease back from an executor that took it meanwhile, and each move re-checks its row and open exceptions before
it runs and before it saves. A sign-in page seen by the cloud on any page of a pass marks the session
(`browser_sessions.last_check`) instead of opening the league's `login-challenge` exception, so it never stops the PC
or the alerts, and that pass's cookies are not sealed back. A cloud run starts no move in the last 3 minutes before
Trigger.dev's 10-minute limit and sends no save in the last 2¼ (`PassContext.deadline`, `SAVE_GRACE_MS`). Kyle is
pushed about a save the re-read could not confirm, and about an approved move that failed with nothing sent, as soon
as the moves are done (or at the end of a pass that stopped early, even when sealing the refreshed cookies back fails:
audit BUG-227). The dispatcher (`apps/worker/src/lib/dispatch.ts`) starts a run when a move is due: held
moves are paced by their own retry time; after Browserless or the session failed it waits 30 minutes. Setup and the ramp (`YAHOO_CLOUD` off / read / run): `docs/SETUP.md` §9.

## Design notes
- Reads happen one page at a time with a polite delay; nothing is fetched in parallel.
- The connector sees only HTML and cookies held by the browser profile; no password is ever in the repo, the database or
  the environment.
- Everything the executor does is replayable from the ledger: payload, the posted moves, the re-read reference.
