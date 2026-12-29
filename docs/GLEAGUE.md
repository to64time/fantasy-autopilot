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

## Swaps: the auto drop after a win (Kyle, Dec 7 2026)
"if you find better players and win the bid auto drop the worst player. do not draft any rookies", "or people on
rookie deals", and his card "Yes, never drop them". `gLeague.autoSwap` true, `swapMargin` 0.1 (`@fa/planner`
`planGleague`):
- **Who can go:** only a G-League bid signing (Chandler, Flowers, Olbrich, Tyler Smith today). Never a league-drafted
  player or a rookie deal (FODS's UP/DOWN ELIG: Essengue, Ngoy, Lewis, Ishchenko, Ejiofor, Peterson; `neverDropped`),
  never a two-way, never a player with a G-League row open, never the one just won. Ranked by the 2029-30 value × youth
  (the same score the targets use), weakest first.
- **The values:** from the nightly free-agent build, which since Dec 7 keeps every valued free agent (`lists.values`;
  a signing stays in Fantrax's pool, which knows nothing of FODS). While any signing who could go has no value, no
  swap and no drop happens by itself: the plan says so, and the "auction settled" push asks Kyle to name a drop.
- **A full unit bids only for a better player:** a new bid or a raise needs a score at least 10% over the weakest
  signing still on the unit (each further bid against the next weakest; a leading bid holds one already). Its reason on
  the to-do names who would go.
- **After the win:** the first plan after the signing post finds the unit past 10 and records a `gleague_drop` row for
  the weakest signing, `explanation.autoSwap` true, sent at once like an auto raise (the executor lets that one row
  through `after-approval` without a tap while `autoSwap` is on; it checks My Team's last read again and never sends a
  rookie deal). FODS's waive form and the re-read are the same as a named drop. A push says who was dropped and why.
- **A bid waiting on Kyle holds its place:** a bid planned earlier and not on FODS yet (waiting on his Approve, or
  approved and not yet placed) holds a spot, or with the unit full a swap, and its money, like a leading bid
  (`waitingBids` → `planGleague` `pendingBids`). Before this (Dec 8 2026) each hour planned one more swap "for" the same
  weakest signing: Bal, then Lawal, Aidoo and KJ Simpson, the last three taken off his to-do by hand.
- **Never twice:** a drop in flight (a row open, or made since My Team's last read) is off the unit already
  (`dropsInFlight` → `planGleague` `dropping`), so the next hour plans no second drop.

### Checks added by the audit (Batch 2, Dec 17 2026)
- **Every drop is checked again when it is sent** (`dropBlocked`), the plan's own and one Kyle named: My Team's last
  read must be no older than two days, list the player with his tags, in the G-League unit, and not as a rookie, a
  rookie deal or Peterson. A player not on that read (won since, or spelled another way) is not dropped until it is.
- **A round that ended with no signing posted is over** once a new round for the same player begins: it holds no money
  and no spot, FODS's page row goes to the new round, and no raise answers a window whose clock has passed.

### Checks added by the audit (Batch 4, Dec 22 2026)
- **A failed drop holds every other drop** (D-03): the player whose drop failed (the plan's own or one Kyle named) stays
  on the list of signings the plan may let go (`dropFailures` → `planGleague` `dropFailed`), so the next hour never
  turns to the second weakest. While the failure is newer than My Team's read, nothing is dropped and no swap is bid by
  itself; the failure's push says so once. After the next My Team read the weakest is tried again from that read.
- **A raise refused because the price moved is answered again** (D-04): when another team bid again before the executor
  opened the page (nothing posted), the failure keeps the high bid FODS showed (`priceMoved`), the player is not left
  alone for three days, and the next hour raises over that price, inside the cap. "Already been won" and Kyle's Reject
  still leave him alone. Every "let go" says why in true words (`pendingDetail`), never "a bid waits for Kyle" unless one does.
- **Never over the Hawks' own lead** (X-15): when the page shows the Hawks on top at any amount, the bid is confirmed
  with nothing posted (a bid over their own lead only spends more and restarts the 24 hours).
- **A bid post with no answer is sent and unverified** (B-01), like the waive, the offer and the two-way switch: unless
  the re-read shows the Hawks leading at the amount, the row fails with `posted: true` and a non-blocking
  `unverified-write` exception, and the push says to check FODS. Only FODS's own error is "FODS refused the bid".
- **A rookie read from the cap table is never dropped or switched** (X-03): when FODS serves My Team short, the night's
  read saves the team's cap table in its place (`from: "cap-table"`), which tags a league-drafted rookie only "GL", as
  it does any G-League contract. Every G-League decision reads My Team through `gleagueMyTeam`: on a stand-in each
  player's tags come from the newest full My Team read that lists him; a player no full read lists has no tags
  (`tagsKnown: false`), so the plan never drops or switches him (and says so), a named drop for him is skipped, and the
  send-time checks (`dropBlocked`, `twoWayBlocked`) refuse him.
- **What is left to bid** (D-25): from FODS's G-League page it is "Available" plus "Committed" (the leading bids),
  never more than "Budget", so the money line and the season limit hold whether FODS's "Budget" falls after a win or
  stays at the season's $100,000.
- **Every limit is Kyle's and in the file** (H-09): `gleaguePolicy` no longer lays front-office.json over the planner's
  own values (8 spots, 3 two-ways, $5,000, no swaps, which contradict his). A key left out or misspelt stops the plan
  with an error naming it, pushed once ("the plan is stopped"); nothing is bid, raised, swapped or dropped and no
  approved row is sent until it is fixed. A test holds the autopilot file's `gleagueBidMax`, `gleagueBudget` and
  `gleagueMonthMax` equal to `maxBid`, `seasonBudget` and `seasonSpend`.
- **Stop holds the automatic moves before they are recorded** (X-10): an auto raise or an auto drop the plan would send
  by itself is not recorded while Stop is on (or the kind is paused, or an open problem holds the Hawks' moves). The
  journal gets a `log` line ("held"), Kyle one push ("the raise on X was not placed"; once per player and amount), and
  the first run after Resume plans again from FODS's page; a raise held past its auction's close is lost. Moves that
  wait for his Approve are recorded as before. The automatic ones are journaled `act` (tier `auto`) when they go; they
  count toward `autoMovesPerDay`, which no other Hawks kind uses today (lineups and reads are exempt).
- **No new bid on an old My Team** (R-09): with My Team's last read over two days old (the drop check's limit), the plan
  makes no new bid, swap bid, drop or two-way switch and says when My Team was read; a raise on a bid Kyle approved
  still answers its outbid (its spot is already held). Kyle gets one push for that read.
- **The push says what goes by itself** (U-06): a raise sent by itself is listed "Raising to $X on Y by itself (your
  rule)" and in the title, and only the moves waiting on Kyle are counted "to approve".
- **An unconfirmed drop holds the FODS moves, not the lineups** (X-08; built on the recommended answer to the audit's
  question, "hold only other FODS moves", and droppable if Kyle answers otherwise): the drop's `unverified-write` is
  raised on its row, and the Fantrax lineup runs (`hawks-daily`, `hawks-execute`) read the open exceptions without
  those on a FODS move's row (`lib/hawks.ts` `lineupExceptions`, `@fa/db` `openExceptionsExcept`). The G-League and
  pickup executors still read every open exception, so no other bid, switch, drop or offer goes until Kyle has looked.
  A stop on no row (a sign-in, an illegal plan, Browserless down), one on a lineup's row and any new kind still hold
  the lineups.

### Checks added by the audit (Dec 27 2026, batch 3)
- **Never a rookie deal, by contract** (BUG-040): FODS shows "UP/DOWN ELIG" only inside a 2-year rookie window, while
  the rookie deal runs on. My Team's contract years tell the two apart (the Dec 28 read): a G-League bid contract shows
  no salary in any year, a league-drafted rookie's deal shows his salaries (Essengue $6.0M, Ngoy $2.0M). Only a contract
  known to carry no salary (`rosterFrom` `salaried: false`, from `contractSalaried`) is ever in the swap pool; the
  send-time check (`dropBlocked`) also refuses a contract with a salary in any year or with no years on the read, and
  a named drop (`dropTarget`) a salaried one. The autopilot's `untouchable` list (`leagues/autopilot.json`, Peterson
  and Ejiofor) holds in the plan, the named drop and the send-time check, by the shared matcher (`isProtectedPlayer`).
- **A renamed page fails loudly** (BUG-043): `parseGleagueFaPage` throws `GleaguePageChangedError` when the header shows
  neither "PERIOD OPEN" nor "PERIOD CLOSED", or an open page lacks its budget section or both auction sections. "Closed"
  is read only from "PERIOD CLOSED" (no closed page is captured yet: the first one either reads or fails loudly, and a
  session then adds its words). The nightly read fails with its exception; a bid on a changed page fails with that
  reason, nothing posted. A budget section whose cells do not read still leaves the budget unread (B-27).
- **A known FODS id is the player** (BUG-050): a bid whose FODS id is no longer on the page finds no row (never a
  namesake's) and fails "not on FODS's G-League free-agent page".
- **A player FODS did not list is no target** (BUG-003): when the night's search did not find him and the search is
  under 26 hours old, the plan does not bid on him, whatever the feed's signing post says or how old it is.
- **An unverified drop stops the pass** (BUG-019): the executor reads the open exceptions again before each row, so the
  blocking `unverified-write` a drop raises holds the next row of the same pass, as its push promises.
- **The money from the budget's own read** (BUG-009): the page's budget carries its read time (`budgetReadAt`); the wins
  after it come off it, those before it are in it already, whenever My Team was read.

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
