# The Hawks' G League, run by the system

Kyle, Dec 6 2026: "i dont want you to call anybody up i just want you to pick up players and have a roaster", then "so
lets build it out where you can do it" and "so lets set it up where you run this" (`docs/DECISIONS.md` → Dec 6, evening).

## What it does
- **Watches the market** from the FODS bot's posts, which the hourly Slack read already stores: bids and outbids in
  #gleaguebidding ("*Team* bid $N on *Player* (G-League FA) — high bid until ..."), results in #rostertransactions
  (signed to a G-League contract, converted to two-way, released, called up). `@fa/planner` `gleagueFeed`,
  `gleagueBoard`. FODS's own Live Auctions table, read nightly, is the word where it is newer (`withFodsAuctions`):
  a bid or a signing the bot posts after the night's read wins over the page's row for that round.
- **Knows the unit now** (`gleagueUnitNow`): FODS's My Team, read nightly, with the bot's posts since laid over it (a
  win joins the unit and its money comes off the budget, a conversion moves a player to two-way, a call-up or a release
  frees the spot). Fixed Dec 7 2026: the five wins of 5:37 PM waited for the next night's read, the page's old rows
  still showed them "leading", and the Nunez outbid read as "closing", so the plan proposed nothing.
- **Plans** (`planGleague`, hourly after the Slack read and after the nightly read): fill the G-League unit to 10 (`fillTo`) with
  the best free agents by projected 2029-30 value, answer an outbid once in $2,000 steps up to the cap ($15,000, or $25,000 for a name in `mustHave`: Kyle, Dec 7), and switch the
  players the Hawks win to two-way by Dec 31 (best value first, one per two-way slot not used or held by a switch
  waiting on Kyle). Leading bids count against the spots and the money; a switch to two-way frees its G-League spot.
  New targets fill to `fillTo`; a raise on a player Kyle already approved a bid on needs only a real spot (FODS's 10),
  and only his own rule-outs (`exclude`), the 82-game line and the cap stop it (the lists need not carry him: Juan
  Nunez was Kyle's own pick).
- **Asks** with one push and a row per move on the site's to-do (`gleague_bid`, `two_way`), Approve or Reject. At
  `auto` (only on Kyle's word) it submits them itself.
- **Places** each approved move (`hawks-execute`, at once on Approve and every 15 minutes) in a Browserless browser
  opened for those two writes only: `@fa/connector-fods` `placeGleagueBid` / `switchToTwoWay` read the page first,
  post FODS's own form from FODS's page, and say `confirmed` only when the re-read shows it.
- **Reports** each placed or failed move, and each Hawks auction that ends (won, lost, let go), one push each.

## Drops (Kyle, Dec 7 2026)
Kyle said yes to "If I build drops into the cloud system, you'll never need to sign in again, and each drop would still
wait on your Approve". `lib/hawks-gleague-drops.ts`:
- **What he names** in `front-office.json` `gLeague.drop` (`{ player, source }`, with his words and the date) becomes
  one `gleague_drop` row each hour while the player is still a Hawks G-League signing (`recordGleagueDrops`, run with
  the hourly plan in `hawks-slack`). It goes on his to-do with Approve / Reject and one push. It is never asked twice:
  not while a row is open, and not for 30 days after a confirmed drop. A named player is also never bid on again
  (`gleaguePolicy` adds him to `exclude`). The list is empty now: Chomche was waived by hand on Dec 7.
- **Only a G-League free agent the Hawks won** is dropped. Never a league-drafted player (UP/DOWN ELIG: a rookie deal,
  so a waive leaves dead money, and that stays Kyle's cap move), never a two-way, never Peterson.
- **On Approve** the executor (`executeGleagueSubmitted`, browser opened for `gleague-waive` too) sends FODS's owner
  waive form from FODS's page in the cloud browser, where the stored FODS login signs in (`@fa/connector-fods`
  `waiveGleaguePlayer`). FODS calls it a request to the player's agent, but for a G-League contract it went through at
  once: Chomche, waived by hand in the browser pane on Dec 7, showed Free Agent right after, with no agent step and no
  dead money (the $1,000 bid is not refunded). It is sent only when the waive page names him on the Atlanta Hawks, FODS says the contract is
  off the cap with no dead money, the form is for his id and every year sent is $0, and no waive is pending yet.
- **Confirmed** only from a re-read: he is off the Hawks (`gone`), or a re-read shows the waive pending with his agent
  (`pending`, in case an agent step ever applies). Otherwise the row fails with `posted: true` and a non-blocking
  `unverified-write` exception, and it is never sent again. The reply and the pages read after it are kept as
  `fods-page` snapshots (`after-waive:...`), so the first cloud waive shows FODS's exact answer.
- Never the player page's "⚙ Force-drop": its confirm says "COMMISH: instantly drop ... with NO dead money and NO
  agent approval", so it is the commissioner's tool, and the write gate refuses `/nba/player/<id>/drop`.

## Kyle's rules (`leagues/hawks/front-office.json` `gLeague`)
`maxBid` $15,000 a player, `mustHaveMaxBid` $25,000 for a name in `mustHave` (empty until he or the rating model names
one), `openingBid` and `raiseStep` $2,000, `fillTo` 10 (all spots), `twoWays` **0** (Kyle, Dec 7 2026, 6:59 PM PST: "none i want to cut someone instead i dont want to spend any salary cap money": no two-way switches), `seasonSpend` $100,000 (the budget
resets each season: the commissioner, Dec 7 2026), `maxAge` 25, `maxOpenBids` 3, `youthWeight` (young players first),
`exclude` (names). From his card of Dec 7 2026, 6:46 PM PST: "Up to $15k a player, fill all 10", after "be more aggresse
when bidding single we started late" (Dec 6's $5,000 cap and "at least 8" replaced). Change them only on his word, with
the date in `gLeagueSource`.

## What it never does
- Call anyone up, or move anyone between the G-League unit and the main roster (the write gate refuses
  `/nba/player/<id>/g-league` and `/active`).
- Use a commissioner control: FODS shows Kyle's account Close Period, the pool's ✕ / Restore, a force-drop ("COMMISH:
  instantly drop", read Dec 7; drops go through the owner's waive form instead), contract
  and injury edits. All refused by `FORBIDDEN_WRITE_PATTERNS`.
- Bid on a player with 82 or more NBA games, one whose games it cannot count and FODS's search did not list, over 25,
  over the cap, into the reserve, or on a player whose row failed, was turned down by Kyle, or FODS called "already been
  won" (a released two-way stays won: Tobi Lawal, Dec 6).
- Switch a league-drafted player (FODS's UP/DOWN ELIG) to two-way: only G-League free agents won with a bid fill a
  two-way slot (the commissioner, Nov 5 2026).

## The FODS pages (read Dec 6 2026 on Kyle's account)
- `/nba/gleague-fa[?q=]`: Your G-League Budget (Budget, Committed (open bids), Available); Live Auctions (Player, Pos, NBA,
  GP, High Bid, Leader with "(you)" for the Hawks, Closes as `data-expires`); Eligible Players (60 shown, search to
  narrow; Bid button `openBid(this, '<uuid>', <high>)`). Fixtures: `fixtures/hawks/fods/gleague-fa-2026-12-06-*.html`.
- The bid: `POST /nba/gleague-fa/bid`, FormData `player_id`, `team_id`, `amount`; JSON `{"message":"Bid placed"}` or
  `{"error":...}`. Minimum the high bid + $1,000.
- The two-way switch: the player page's form `POST /nba/player/<uuid>/two-way`, `value=true` ("+ TWO-WAY"). The page
  after a switch is not captured yet: the first real switch is its test (it fails unconfirmed rather than guess).

## Open questions (for Memphis)
- Does unspent budget carry over? (Planned as not.)
- The two-way deadline's time zone (planned as Dec 31 PT, a day before the commissioner's Jan 1).
- G-League max 10 (FODS) vs 15 (a Sep 29 post); rights for 2 or 3 seasons (FODS says two).

## Cost
The nightly read is one Browserless connection (the page and up to 8 searches), about 1-2 units; each placed move about
1. A few dozen units a month at most. The hourly planning uses no browser.
