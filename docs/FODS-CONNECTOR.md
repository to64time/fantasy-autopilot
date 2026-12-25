# The FODS connector — `packages/connectors/fods`

> **Oct 21 2026: FODS is not live yet.** The league scores and locks lineups on Fantrax this season (Kyle); the
> Fantrax connector (`docs/fantrax-survey.md`, `packages/connectors/fantrax`) is the one in use. This connector is
> kept, tested and ready for the day the league moves. It is not wired into the Hawks' executor yet: that is a code
> change (the writer, and the plan's Fantrax player ids crosswalked to FODS's), and the date of the move is a question
> for Memphis. Until then, once `leagues/leagues.json` (and the registry) has the Hawks on `fods`, the executor saves
> nothing and tells Kyle once (exception `lineup-platform`, audit X-13), instead of saving on Fantrax and reading it
> back as confirmed. Re-capture FODS's NBA Lineup page (last checked against Oct 20 2026) before wiring it.

The Hawks' league runs on Front Office Dynasty Sports (FODS), a site built by someone else, with no API, behind
Kyle's login. The connector reads and writes it the way the Yahoo one does: a `FodsBrowser` (Playwright on
Kyle's PC, Claude in Chrome, a cloud browser, or `RecordedBrowser` in tests) that carries his session cookie,
parsers over the pages, and writes that are confirmed only from a re-read. Survey of the site: `docs/fods-survey.md`.

**The cloud browser's sign-in (Kyle, Nov 21 2026: "could i give you my log in details so you could just log in when
needed", then "Store my login").** FODS sessions lasted about a day (the Oct 30 cookie read three times that night,
then FODS asked for a sign-in at the next night's read; its sign-in page is `/login?next=...`). With `FODS_USERNAME` /
`FODS_PASSWORD` on Trigger.dev, the cloud browser (`BrowserFodsBrowser`) signs in itself when a page bounces to the
sign-in page: on a fresh Browserless connection, on FODS's own origin only, the username and password typed into the
form beside each other, "remember me" ticked when there is one, sent once. A page that asks again, a refused login, a
CAPTCHA or a code after the password stops the read (no second try in the run, so a wrong password cannot lock the
account) and raises the non-blocking `fods-login-required` exception with one push. A form that cannot be filled or
sent in time stops it the same way with a fixed line (Playwright's error repeats what was typed, `fill("…")`, so it is
never passed on), the connection closes on any stop, and any other error leaving the sign-in, and every read request's
note, has the login's values cut out (`scrubLogin`, audit BUG-159). The signed-in cookies carry over to
the next connections of the run. `FODS_COOKIE` is still used first when it is set. Every POST from the cloud is still
refused: the form's own submit is the only thing sent. A salary read that fails for another reason (My Team incomplete
twice with no cap table to stand in, Browserless or FODS down, a page error) raises the non-blocking `fods-read-failed`
exception instead (Kyle, Nov 24 2026; audit BUG-177): one for as long as reads keep failing, whatever each night's
reason, pushed once and opening the Cap tab, where the latest reason shows; the next read that works closes it.

## What it reads

- **Lineup page** `/nba/lineup[?team=<uuid>&date=YYYY-MM-DD]` (`parseLineupPage`). FODS embeds the day's roster as
  a JSON literal in the page's save script: `{ id, name, position, slot, locked, on_il }` per player, plus the
  team uuid, the date and `SLOT_CAPS = { G: 2, F: 2, C: 1, FLX: 1, BENCH: 9, IR: -1, MINORS: 10 }`. The parser reads
  the literals by bracket matching; it never runs the script. `importRoster` / `snapshotFromPage` turn it into a
  `FodsRosterSnapshot`: the main-roster players as `@fa/rules` `RosterPlayer`s (positions from the Fantrax-style
  string, `"G,F"` -> `["G","F"]`; `status: "IL"` when `on_il`; `locked`), the lineup as ruleset slots
  (`BENCH` -> `BN`, the rest as-is), the G-League unit (`MINORS`) set aside, and the validator's verdict.
  Verified on Kyle's real page of Oct 20 2026: `fixtures/hawks/fods/lineup-2026-10-20.html`,
  `packages/connectors/fods/test/real-page.test.ts`.
- **Tonight's games** `/nba/home/tonight-games` (`parseTonightGames`, `teamsPlaying`): FODS's own JSON of the day's
  NBA games (`away_abbr`, `home_abbr`, `tipoff`, `status`, scores) with `your_players` per game. The cheapest
  "who plays today" there is, from the site that scores the league. Fixture: `tonight-games-2026-10-20.json`.
- **My Team** `/nba/my-team`: captured (`my-team-2026-10-20.html`, scripts emptied) but not parsed yet. It carries
  the cap sheet, the 15-man and G-League units with salaries, the picks and the billing flag; a later slice reads it.

Eligibility is the page's own rule (`eligibleForSlot`): tokens PG/SG/G fill G, SF/PF/F fill F, C fills C, anyone
fills FLX, BENCH, IR or MINORS. The Hawks ruleset (`leagues/hawks/ruleset.v1.json`) encodes the same slots, so
`validateLineup` and the page agree.

## What it writes

- **`setLineup`** posts `{ team_id, date, slots: { [playerUuid]: "G"|"F"|"C"|"FLX"|"BENCH"|"IR"|"MINORS" } }` as JSON
  to `/nba/lineup/submit`, exactly as the page's Save Lineup button does (read from the page script on Oct 20; no CSRF
  token, the session cookie signs it in). Before posting it re-reads the page, refuses a lineup that is illegal for
  the roster as shown, that moves a locked player, or that touches the G-League unit, and posts nothing when the page
  already shows the wanted slots. After posting it re-reads the page and says `confirmed` only when every wanted slot
  shows; FODS's own `{ error }` reply, or a re-read that disagrees, is `failed` with `posted: true`.
- **The write gate.** Every POST goes through `assertAllowedWrite`: only `/nba/lineup/submit` passes. `/admin/...`,
  the player-page `contract`, `injury`, `acquisition` and award forms, and the calendar are listed as forbidden so a
  later slice cannot add them by accident; the trade machine, G-League bids and the player `drop`/`active`/`two-way`
  forms are simply not allowed until Kyle's decision adds them (each is a cap move he approves). Kyle is not the
  commissioner; commissioner-only controls are never used (CLAUDE.md).

## Status, Oct 20 2026

- Season opener is tonight (PHI@NYK, OKC@SAS; Topic plays). No game logs yet, so the scoring weights in the ruleset
  are 0 placeholders behind the `scoring-weights` provision, and the ruleset is a `draft`: nothing can drive an
  automatic move until it is accepted.
- The first real save is still to do: Kyle approves one lineup, the PC executor (or a session in his browser) runs
  `setLineup`, and the re-read confirms it. The save body is known, so no watched manual save is needed.
- Lock timing: Kyle's working assumption is each player's tip-off (`lineup.lock: player-game-start`), to be
  checked against the `locked` flags on the first game days (`lineup-lock` provision, ask-commissioner).

## Fitting the scoring

Once a few games have been played, collect the last-10 game logs of every rostered player, read-only, from Kyle's
signed-in Chrome (Claude in Chrome `javascript_tool` on any FODS page):

```js
const page = await fetch('/nba/lineup').then(r => r.text());
const ids = [...page.matchAll(/"id":"([0-9a-f-]{36})"/g)].map(m => m[1]);
const rows = [];
for (const id of ids) {
  const html = await fetch('/nba/player/' + id).then(r => r.text());
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const t = [...doc.querySelectorAll('table')].find(t => /\bFP\b/.test(t.textContent));
  if (!t) continue;
  const head = [...t.querySelectorAll('thead th')].map(x => x.textContent.trim().toLowerCase());
  for (const tr of t.querySelectorAll('tbody tr')) {
    const cells = [...tr.children].map(td => td.textContent.trim());
    const row = { player: id };
    head.forEach((h, i) => (row[h] = cells[i]));
    rows.push(row);
  }
}
const a = document.createElement('a');
a.href = URL.createObjectURL(new Blob([JSON.stringify(rows)], { type: 'application/json' }));
a.download = 'fods-gamelogs.json'; a.click();
```

Then `pnpm fods:fit-scoring ~/Downloads/fods-gamelogs.json`. It solves FP = sum(weight × stat) by least squares over
PTS REB AST STL BLK TO FG(made) 3P(made), prints the weights and the largest residual (an exact fit is below 0.01), and
prints the `rules` block for `leagues/hawks/ruleset.v1.json`. If the fit is not exact, re-run with
`--features pts,reb,ast,stl,blk,tov,fgm,fga,fg3m,fg3a` (missed shots) or `min`; if still not, the log hides a stat
(free throws?) and the commissioner is the source. Record the fit as a `derived-data` source in the ruleset, set the
`scoring-weights` provision to `encoded`, and keep `status: draft` until Kyle accepts the ruleset.

## Next slices

1. Scoring fit (above), then Kyle accepts the ruleset.
2. `@fa/ingest` NBA sources (`docs/NBA-DATA-SOURCES.md`): sportsdataverse schedule / injuries / depth charts / box
   scores, Sleeper `players/nba`, ESPN fantasy projections (Kyle, Oct 20: include them; needs an ESPN league id).
   A FODS-name -> ESPN/Sleeper id crosswalk from the roster names.
3. Daily planner for the Hawks: among players with a game (tonight-games ∩ ruleset eligibility), the best six by
   projected points, bench the rest, IR and minors untouched; an Approve alert; the executor runs `setLineup`.
4. My Team parser (cap sheet, billing flag) and the activity feed for verify-by-re-read of roster moves, when a later
   rung of the ladder opens them.

## The cap table's Year Total (Nov 30 2026)
The page's own check adds the first season's main-roster salaries, the dead money, and every two-way whose first season
is his cap-hold year (FODS's legend: "off-cap, except the cap-hold year (the final, green year), which counts toward the
cap and is included in the Year Total"). Before, the two-ways were left out and Brooklyn's Nov 21 table (Justin Minaya
in his hold year) failed its check, so it sat out of the going rate's fit.

## G-League free agency and the two-way switch (Dec 6 2026)
Kyle's decision of Dec 6 2026 adds two writes, each named by the caller (`FodsWriteKind`): `gleague-bid`
(`POST /nba/gleague-fa/bid`, FormData `player_id`, `team_id`, `amount`) and `two-way`
(`POST /nba/player/<uuid>/two-way`, `value=true`). `placeGleagueBid` and `switchToTwoWay` (`src/gleague.ts`) read the
page first, refuse what they must, post FODS's own form, and confirm only from a re-read. The cloud browser sends them
only when opened with `writes`, from inside FODS's page with the page's own fetch (`postForm`). The gate now also
refuses `/nba/gleague-fa/toggle` and `/exclude` (commissioner tools Kyle's account sees) and the player page's `drop`,
`g-league` and `active` (a force-drop and the call-up switches). Pages: `docs/GLEAGUE.md`; fixtures
`gleague-fa-2026-12-06-lawal.html` (before any bid) and `-live.html` (four Hawks bids, "(you)").

## A page kept whole: the `fods-page` read (Dec 7 2026)
Kyle, Dec 7 2026, yes to the cloud dropping G-League players on his Approve. FODS's owner waive form had never been
read, so a write could not be built against it. A `read_requests` row of kind `fods-page` (target: the FODS path)
makes `hawks-read` load that one page in the read-only cloud browser (the stored login signs in; every POST refused)
and keep it whole as a `fods-page` snapshot (period key = the path). Only `/nba/my-team`, `/nba/gleague-fa`,
`/nba/player/<uuid>` and `/nba/waive?player=<uuid>` may be read. Hidden inputs and meta tags named like a csrf / token
/ nonce keep their names, not their values, and the stored login is cut. The note lists the page's form actions.

## The owner's waive form, the G-League drop (Dec 7 2026)
Read by the cloud's `fods-page` read on Kyle's account (Ulrich Chomche; fixture `waive-2026-12-07-chomche.html`).
`/nba/waive?player=<uuid>` shows "WAIVING <name> · current team: <team>". It then shows the form `POST /nba/waive` with
`player_id`, one `dm_<season>` per contract year (the dead money, pre-filled; later years `disabled` until more
stretch years are picked in a select with no name) and an optional `notes` to the agent. A G-League or two-way
contract says "No cap hit ... off the cap ... no dead money", and every year is 0. The page calls it a request to the
player's agent, but Chomche's waive (by hand, Dec 7) went through at once: his page showed Free Agent. My Team's row links to it ("WAIVE / WAIVE & STRETCH"), and so does the player page
("WAIVE — SUBMIT TO AGENT"). The player page's "⚙ Force-drop" (`/nba/player/<id>/drop`) confirms "COMMISH: instantly
drop": the commissioner's, refused by the gate. Write kind `gleague-waive` (`^/nba/waive$`). `waiveGleaguePlayer`
(`src/gleague.ts`) sends it only for an off-cap contract with $0 in every year sent and posts nothing otherwise. It
confirms from a re-read (off the Hawks, or a waive pending) and returns the pages after the post. FODS answers with
toasts (`showToast("...", "success")`), which `pageToasts` reads.

## The baseball side, read only (Dec 10 2026)
Kyle's baseball team (the Gwinnett Stripers, AAA) is on the same site under `/baseball/`, with the same login (Kyle,
Dec 10 2026). `src/baseball.ts` reads its pages for the GM desk (`docs/BASEBALL-DESK.md`); it writes nothing, and the
desk refuses any path outside `/baseball`. Leagues by `league_id`: MLB `1111…`, AAA `2222…`, AA `3333…`, High A `4444…`
(`BASEBALL_LEAGUE_IDS`). What the pages look like:
- **Roster** `/baseball/roster/<team uuid>`: the header's counts (`.roster-count-item`: "25/26", "Extensions 3/2"
  with the names in a tooltip), ISBP and MiLB balances, a financials table by year (Total Payroll, Luxury Tax Limit,
  Tax Space (+/-), Dead Cap), then one table per section (26-Man, 40-Man (Minors), Minors, IL, Restricted) whose rows
  carry `data-player-id` and `data-milb`, and a contract cell per year: a dollar figure, `TC`, `ARB 1`-`ARB 4` (also as
  `$ARB 4`), `UFA`, or `--`. The team's uuid is also in its Propose Trade link.
- **Transaction log** `/baseball/activity?league_id=`: Date | Type | League | Team | Details, times in UTC ("Dec 11,
  2026 2:40 AM"); without the league_id it lists all four leagues.
- **Pending bids** `/baseball/bids/pending`, **waivers** `/baseball/waivers` (a single "none" row when empty),
  **trade block** `/baseball/trade-block` (one `.trade-block-team` block per team, the player's contract and the
  owner's notes), **calendar** `/baseball/calendar?league_id=&year=` (event, date, a "passed" / countdown column; "No
  dates set for 2027 yet." on Dec 10).
- **Offseason pages** (team control, team options, qualifying offers, arbitration, the draft room, the Rule 5 draft,
  the FYPD lottery): mostly a state sentence ("The commissioner hasn't set …", "Draft Room is Closed") with forms
  for the owner; `baseballPageState` keeps the words and tables without the forms, buttons and countdowns.
- The cloud's `fods-page` read (a page kept whole) takes these paths too, stored with no league.

## Sign-in, the write gate and posts after the audit (Batch 2, Dec 17 2026)
- **The login is typed only on FODS's sign-in path** (`/login` on FODS's origin). A page elsewhere that shows a password
  field is not typed into: the browser goes to `/login`, and stops if that does not open a sign-in page. A page with a
  sign-out link is never read as a sign-in page.
- **A refusal is remembered** (`apps/worker/src/lib/fods-session.ts`): the open `fods-login-required` exception carries
  a short keyed tag of the login that was tried (never the login). While it is open no job types that login again;
  it clears when Kyle resolves it on the site, when the stored login changes, or when a read gets in. A sign-in stop
  while an approved move is being sent raises the same exception and one push naming the move.
- **The signed-in session is kept**: with `YAHOO_SESSION_KEY` set, the cookie jar after a sign-in is sealed into
  `browser_sessions` (platform `fods`) and the next run starts from it; a jar FODS no longer takes is deleted. A session
  lasts about a day. When it has run out, the sign-in starts from an empty browser (Dec 25 2026): with the old cookies
  still in it, FODS answered the right login with its sign-in page again, on Dec 22 at 11:39 PM and Dec 24 at 5:07 PM PT,
  the only two sign-ins made that way, while every nightly one from an empty browser (Nov 21 to Dec 21) got in. Why FODS
  does that was not seen: no page of a refused sign-in is kept.
- **The write gate checks what is sent**: no query string or fragment on a gated POST, and only the field names that
  form is known to take (`WRITE_FIELDS`). In-page POSTs time out after 15 seconds and a form POST does not follow a
  redirect (it is reported as a 302 and the re-read decides).
- **Money and counts that do not parse stop the write**: no G-League bid without the budget table read whole, no
  baseball call-up or activation without the roster page's counts. Every NBA reader takes a money cell whole, by the
  cap page's `dollars` (audit H-07, Dec 22 2026): `-$5,000` is minus five thousand, and `$15K`, `$2.4M` or a cell with
  words is unread (the G-League page and My Offers used to read the digits alone, so `-$5,000` was room).
- **A waive is confirmed only from what the pages show**: his page is read before the post (his, and the Hawks'), and
  after it must be his page without the Hawks' banner, or the waive page must list the request as pending for him and
  the Hawks. A post with no answer, or a page that is not his, is `failed` as unverified and holds the Hawks'
  automation until Kyle has looked (a blocking `unverified-write`). An open offer counts as an offer already made only
  when its status is a known open one and its years and salary match.

## The Pick Ledger (Dec 21 2026)
FODS's `/nba/pick-ledger` (new with the commissioner's Dec 20 2026 rules on protected picks and swaps) is read each night
with the salaries, in the same session (`readPickLedger`, `@fa/connector-fods` `pick-ledger.ts`; the worker's
`readHawksPickLedger`, snapshot `fods-pick-ledger`). One server-rendered page, read only (its one form is a GET
filter): every pick of the league (year, round, the original team's code as the pick column writes it, the current
owner, ACQUIRED), its status tags (✓ TRADEABLE, 🔒 STEPIEN, ⇄ SWAP STREAM, 🛡 PROTECTED, ❄ FROZEN) and the terms FODS
generated ("Swap: LAL receives least favorable of MEM/NYK.", "Protected (from POR to NOP): 2029 top-3 protected, then 2030
unprotected." (until Dec 22 "Top-3 protected (from POR to NOP); if protected, carries over unprotected to 2030 1st
(POR).", still read), "Cannot be #1 or top 5 (consecutive-draft lottery rule)", a frozen backup's
"Frozen/Conditional: conveys ..."); the cards count the active protections and swap stacks ("8 ENCUMBRANCES"), which
the parser checks the rows against (`pickLedgerProblem`); an audit log of pick events. A sentence the parser does not
know is kept whole as `other` (and the pick treated as encumbered by the ideas), never guessed at. A pick tagged
🛡 PROTECTED counts as a protection whatever its words, so a new wording no longer refuses the page (it did from Dec 22,
6:43 PM to Dec 24 2026: FODS had reworded the one protected pick). The terms use the
NBA's codes (NOP, GSW, BKN, SAS, WAS); the pick column and Fantrax use NO, GS, BRK, SA, WSH (`LEDGER_CODE_ALIASES`).
Fixtures: `fixtures/hawks/fods/pick-ledger-2026-12-24.html`, the real page the nightly read kept (its menu and most
unencumbered rows cut), and `pick-ledger-2026-12-21-rebuilt.html`, the old wording, rebuilt from the structure of the page
read in Kyle's Chrome on Dec 21.
