# Build queue — what to build next (Kyle, Oct 22 2026)

Kyle picked all four groups on Oct 22: **Dashboard 1-3, Hawks cap + trades, Trade center + my moves, NFL quick wins**,
and asked for a written brief rather than builds in that chat. One item per new chat: open a chat on this repo and say
"build BUILD-QUEUE item N". Each item says what exists, what to build, what to ask Kyle first (as a multiple-choice
question), and when it is done.

**Before any of these:** PRs #25 (Yahoo cloud browser + migrations 0003/0004) and #26 (Fantrax through Browserless)
should be merged, so new work starts from main. If they are still open, branch from `claude/fantrax-via-browserless`
(the top of the stack) and say so in the PR. The next migration number is **0005**.

**Every item keeps the standing rules** (CLAUDE.md): $0 a month; every move through the ledger with its idempotency
key and the ladder; guardrails on (protected players, Kyle's approval to drop a valuable player or send a trade);
nothing shown as done until a re-read from the platform confirms it; Vercel never talks to Yahoo or Fantrax (the site
writes decisions, the executors carry them out); a new table's migration enables row-level security
(`packages/db/test/rls.test.ts` fails otherwise); Hawks cap moves are graded and reminded, never made; `pnpm check`
green; HANDOFF updated and committed at each milestone.

Order (Kyle took the suggested one): 1 → 2 → 3 → 4, then 5 and 6 together, then 7 and 8. Item 2 has a date.
**Status (Oct 28 night, Session 3r):** **the hot or cold start study** run (Kyle's pick "A"; pre-registered as study C in
`docs/NBA-DYNASTY.md`): C2 beats A2 at every checkpoint, ships from 5 team games on (`nba-dynasty-v1.1`). Left on the
list: NFL custom scans, NBA model round 5; later the offseason planner, the iPhone app, the golf league.
**Status (Oct 28 evening, Session 3q):** **other teams' picks** built (Kyle's pick "A": Fantrax's roster answer in the
nightly sweep, cross-checked with FODS for his own; round-average value with a timeline note; the map and the Trades page,
ideas unchanged; `docs/NBA-DYNASTY.md` → "Other teams' picks"). Left on the list: the hot/cold-start dynasty study (late
Nov), NFL custom scans, NBA model round 5; later the offseason planner, the iPhone app, the golf league.
**Status (Oct 28, Session 3p):** **Slack for scouting other teams** built (Kyle's pick "B": a Slack app with his own
read-only user token on Trigger.dev; every channel and his DMs with the other owners; read and draft; "League talk" on the
League tab + targeted pushes; `docs/SLACK-INTEL.md`). Live once merged, Deploy jobs run and `SLACK_USER_TOKEN` set (SETUP §11).
Left on the list: other teams' picks (after FODS), the hot/cold-start dynasty study (late Nov), NFL custom scans, NBA
model round 5; later the offseason planner, the iPhone app, the golf league.
**Status (Oct 28, Session 3n):** **Hawks free-agent suggestions** built (Kyle's pick; G-League claims open anytime,
both lists 10 each, a push when one would start, a thumbs-up drafts the post + to-do; `docs/FREE-AGENTS.md`); live (PR #52,
Deploy jobs 23). Left on the list: Slack, other teams' picks (after FODS), the hot/cold-start dynasty study
(late Nov), NFL custom scans, NBA model round 5; later the offseason planner, the iPhone app, the golf league.
**Status (Oct 28, Session 3m):** **the contracts board** built (Kyle's pick "A"; compete season 2029-30, the
league's going rate, expiring vets sold by Jan 15, push + to-do 14 and 3 days before each deadline;
`docs/CONTRACTS-BOARD.md`); live (PR #50, Deploy jobs 22), shown once FODS is read in the cloud.
**Status (Oct 27 night, Session 3l):** Kyle's Hawks front office charter saved (`docs/HAWKS-FRONT-OFFICE.md`); the
GM's next build, **the league map + Hawks trade ideas + the deadline calendar** (nightly sweep; their side by timeline;
up to 2-for-2; a thumbs-up drafts the WordPress post), is live (the League tab; PR #48, Deploy jobs 21).
**Status (Oct 28, Session 3l):** item 8 live (PR #44, Deploy jobs 19). **Dynasty value built** (Kyle: 5 seasons at
×0.9; contracts as facts beside the grade; NBA-Stats ages for the fit only; picks from draft history): the study
passed (aging curve A2, draft-slot curve S1, `docs/NBA-DYNASTY.md`), the Hawks Trades page's verdict is five seasons;
live (PR #46, Deploy jobs 20).
**Status (Oct 27, Session 3k, late night):** item 8 built (not merged yet); every item of the queue is built. Next:
the list below (Slack for the Hawks, custom scans, ...), Kyle to pick.
**Status (Oct 27, Session 3k, night):** item 7 merged (PR #43); item 8 in progress (Kyle: a lineup set on the site
holds for its week except to replace a starter ruled out; no Hawks editor; his own moves send on tap, except a
valuable player's drop (Approve) and a protected player (refused); pickups on his to-do until the first save).
**Status (Oct 27, Session 3k, later):** item 7 built (Kyle: all ideas shown; filters team, position, shape, they gain
+1/week; a thumbs-up and Accept / Reject are by-hand moves (Done / Skip) until trades join the ladder). Next: item 8.
**Status (Oct 27, Session 3k):** items 5 and 6 built (Kyle: salaries from FODS read in the cloud; the other team's
roster read from Fantrax on demand); live once merged with Set up database (migration 0007), Deploy jobs and
`FODS_COOKIE` on Trigger.dev (SETUP §10). Next: items 7 and 8. **Status (Oct 27, Session 3j, later):** item 4 built (Kyle: levels up to Approve from the site, `auto` only from a
chat; the site's edits survive Set up database unless registry_from_file). Next: items 5 and 6 together.
**Status (Oct 27, Session 3j):** item 2's three decisions answered (RUNBOOK-WEEK7 → "Decided"): later-week rank on
after the Fri Oct 30 dry run; NFL lineups to `auto` after the first confirmed Yahoo save (reversed Oct 29 2026: HypeSeason lineups always ask first) (needs the NFL auto path
built); ATMFL's scans retired (on Kyle's PC). **Status (Oct 22, Session 3g):** item 1 dropped by Kyle; item 2's builds
done (2a, the 2b review), its three decisions wait for Tuesday Oct 27; item 3 built (PR #31 the registry, then the site PR stacked on it); next is item 4 (ask
first which automation levels the site may set).

| # | Item | Size | Ask Kyle first |
|---|---|---|---|
| 1 | ~~Sign-in lockout~~ dropped (Kyle, Oct 22) | — | — |
| 2 | NFL quick wins (before Tue Oct 27): built Oct 22 | small | the Week 7 decisions, on Tuesday |
| 3 | Dashboard foundation: built Oct 22 | large (2 PRs) | answered: to-do on top, leagues below |
| 4 | Act from the site: built Oct 27 | medium-large | answered: up to Approve; site edits kept |
| 5 | Hawks cap sheet + CBA checker: built Oct 27 | medium | answered: FODS, read in the cloud |
| 6 | Hawks trades on the site: built Oct 27 | medium | answered: Fantrax, on demand |
| 7 | Trade center: built Oct 27 | medium | answered: all ideas; team, position, shape, they gain +1/wk |
| 8 | Your own moves: built Oct 27 | large | answered: lineup holds for the week; no Hawks editor; send on tap |

---

## 1. Sign-in lockout — dropped (Kyle, Oct 22 2026)
Kyle: "no lock out, no one is going to try to break in." Agreed with one condition, which he confirmed: the site's
password is not a common word or anything league-related, since what stops automated guessing is the password itself.
Nothing was built; `apps/web/lib/auth.ts` is unchanged. Revisit only if the password gets short or guessable, or the
site starts doing more than approving queued moves.

## 2. NFL quick wins (small; before Tuesday Oct 27) — builds done Oct 22, decisions on Tuesday
**a. Croskey-Merritt's Yahoo id.** Team 1's bench RB "J. Croskey-Merritt" (Yahoo 42010) does not match: the crosswalk
row `00-0040242 Jacory Croskey-Merritt` has a blank `yahoo_id`, and the exact-name fallback misses "J.". The file is
rebuilt by `pnpm crosswalk:build`, so a hand edit would be lost.
- Build: a small overrides file read by the build (e.g. `fixtures/players/crosswalk-overrides.csv`: gsis id, column,
  value, source note), apply it, regenerate. Test that the Yahoo row now matches.
- **Done (Oct 22):** `fixtures/players/crosswalk-overrides.csv` (gsis id, column, value, source), applied by
  `pnpm crosswalk:build` after the merge (`applyOverrides` in `@fa/players`: an unknown player, an id another player
  holds or a row without a source stops the build; a row the sources now carry is reported); `--from-fixture`
  re-applies it to the committed file without the downloads. 42010 is in the crosswalk; the next import matches him.

**b. Week 7 decision prep.** After Week 7 is graded (Tuesday Oct 27, `grade-week`), three decisions are due
(RUNBOOK-WEEK7 → "Decided, or decided later"; MODEL.md → the later-week rank):
- The later-week rank switch-on: a one-line fixture change (`"laterRank": { "rule": "ros-order" }` in
  `fixtures/models/nfl-v1.json`), dry-run with `pnpm later-rank:dry-run` on the **Friday Oct 30** page, then a PR for
  Kyle to merge.
- Whether any move type goes from `recommend` to `auto`: lineups, the pickup types, waiver claims.
- Whether to retire ATMFL's report-only scans.
- Build now: a short Week 7 review (from the scorecard, ledger and recommendations snapshots: what was recommended,
  what Kyle approved, what confirmed or failed and why, points gained or lost against his own lineup), so Tuesday's
  questions can be answered from numbers. Then ask the three decisions as multiple-choice questions on Tuesday.
- **Done (Oct 22):** `@fa/planner` `week-review.ts` (`collectWeekReview` / `describeWeekReview`). `grade-week` builds it
  after the grade and the expiry, saves a `week-review` snapshot (with its text), appends the Moves and Lineup lines to
  the Tuesday push, and the Scorecard shows it under "Week in review". **On Tuesday:** read the `2026-w07` week-review
  and grade snapshots (Supabase), then ask the three questions. Known before Tuesday: all season the ledger holds one
  NFL move (the Week 7 waiver plan's lineup, `proposed`), Week 6 had no plan, and Kyle's PC executor has not imported
  since Tue Oct 20 9 AM, so an approved NFL move only runs while his PC loop is on (YAHOO_CLOUD is off).

## 3. Dashboard foundation (DASHBOARD.md step 2; large, 2-3 PRs) — built Oct 22 (Session 3g)
**Exists:** the site (`apps/web`: Home, Team, Hawks, Matchup, Trades, Exceptions, Scorecard, Activity, System); the
`leagues` table (id, name, sport, platform, settings); `leagues/leagues.json` as the seed. Mockup (Kyle: "looks
great"): https://claude.ai/artifact/BhjFxpu6oeE3UyccRs67dX.
**Build:**
- **League registry in the database:** mode, my team, team names, schedule, waivers, preferences move from
  `leagues.json` into the database (the file stays the seed), editable on the site; the jobs read the database.
- **Per-league pages** `/l/<league>/...` (to-do, lineup, matchup, trades, activity, settings), every query filtered by
  league; the home page lists all leagues (HypeSeason, Hawks).
- **The new design**, phone first, from the mockup.
- **A banner on every page:** how fresh the data is (latest snapshot and import times) and whether an executor is
  online (the lease and the cloud browser's last check).
**Ask first:** which screen opens first on the phone: all leagues, or one to-do list across leagues (DASHBOARD.md open
question).
**Done when:** every existing page works under the new routes; jobs read the registry; `pnpm check`.

## 4. Act from the site (DASHBOARD.md step 3; medium-large) — built Oct 27 (Session 3j)
**Answered (Kyle, Oct 27, multiple choice):** the site sets levels up to Approve and may lower an `auto` one (making a
type automatic stays a chat decision); a level or preference changed on the site survives Set up database unless
registry_from_file is ticked. **Built:** decision buttons on the to-do and the move history page (actor `kyle:site`,
the executor woken on Approve), the ladder / pause / preferences forms on Settings, each move's history page with
claim states. Not built: trade notes stay names as typed (the planner matches them by name, as from leagues.json).

**Exists:** `applyDecision` (the alert links' path), `leagues.settings` preferences (`applyPreferences`), the
`pauses` table, the action events.
**Build:**
- Approve / Reject / Done on every queued move, through `applyDecision` with actor `kyle`.
- A preferences editor: protected players, hidden pickup positions, declined and pending trade notes, the valuable and
  stash margins.
- Automation level per move type (the ladder's levels) and pause / unpause per league or move type.
- Activity history per move: every event and note. A waiver claim shows pending, won or lost (from the imports), not a
  bare "confirmed"; a failure shows its reason.
- Payloads stay immutable: "edit" = cancel + a new intent.
**Ask first:** which automation levels the site may set (all of them, or `auto` only by a chat decision).
**Done when:** server actions tested on PGlite; alert links unchanged; `pnpm check`.

## 5. Hawks cap sheet + CBA checker (medium) — built Oct 27 (Session 3k)
**Answered (Kyle, Oct 27):** salaries from FODS, read in the cloud (Fantrax has no salary data). **Built:** the
ruleset's `cap` block and `@fa/rules` `cap.ts` (tested on every worked example in the CBA), FODS's My Team parser
(verified) and Rosters parser (unverified), the read-only Browserless FODS browser, `hawks-cap` nightly and the Cap
page. Open points are `ask-commissioner` provisions (tax method, G-League salaries, one-for-many within apron #2, the
band basis, withheld salary). Built Dec 5 2026 (Kyle: "Missing trade rules"; `docs/CBA-DIGEST.md` → Trades): the
sign-and-trade rules and the Deni Avdija rule, G-League cash, the MLE and the DPE as trade exceptions, the 48-hour
reversal as a note.

**Exists:** `docs/CBA-DIGEST.md` (the bands, trade matching, cap mechanics, page-cited), `leagues/hawks/ruleset.v1.json`.
**Build:**
- **Cap sheet:** payroll against the bands (floor 148,465,000; cap 164,961,000; tax 200,428,000; apron #1 209,015,000;
  apron #2 221,686,000), the tax bill by tier, room under each line, roster count, the "need billing" flag (unpaid
  roster = no points).
- **Trade salary check:** 125% + $100k of outgoing; 110% within apron #1; within apron #2 equal or less with no
  aggregation (each outgoing contract covers one incoming; the exception: a trade that itself drops the team below
  apron #2); up to 50% of year-1 salary withheld; offseason signings not tradeable until Nov 15; deadline Jan 15;
  Stepien rule on picks. Each verdict cites its CBA page.
- The rules go in the ruleset as data with sources (hard rule 2); anything ambiguous is flagged `ask-commissioner`,
  never guessed. Grade and remind only: Kyle posts cap moves on WordPress himself.
- A Cap page under Hawks.
**Ask first:** where the salaries come from: Fantrax's roster (if the league uses its salary column; the survey did not
see one), a sheet Kyle keeps, the WordPress posts, or FODS once it is live.
**Done when:** the matching rules tested on worked examples (each band, the apron #2 no-aggregation case); `pnpm check`.

## 6. Hawks trades on the site (medium; with 5) — built Oct 27 (Session 3k)
**Answered (Kyle, Oct 27):** the other team's roster from Fantrax, on demand. **Built:** the Trades page's NBA variant
(pick a team, Read it from Fantrax, give / get / my picks, grade + salary check), `hawks-read`, `read_requests` /
`task_tokens` (migration 0007), `hawks-team-values` snapshots; the site's grade equals `pnpm hawks:trade` on the same
inputs (tested). Not built: their picks (not read). Dynasty value: built Oct 28 (`docs/NBA-DYNASTY.md`).

**Exists:** `gradeNbaTrade` (`packages/planner/src/nba/trade.ts`: lineup-weighted rest-of-season value, top 6 in full,
bench × 0.3, accept / consider / reject at ±40, the next-7-days delta) and `pnpm hawks:trade`, which needs a capture of
the other team's roster.
**Build:**
- A Hawks Trades page: pick their team (Fantrax lists all 30), give / get players, the grade from the latest snapshots
  (no live data on Vercel), plus item 5's salary check (legal or not, with the rule).
- The other team's roster: the `fantrax-roster` snapshots already archive the opponent each day; for any other team, a
  "read team X" request from the site, run by a Trigger.dev task through Browserless (the same allow-listed read).
- Dynasty value (aging curve, contract surplus) stays a later, separate item.
**Ask first:** how the other team's roster is read: on demand through Browserless (recommended), only teams already
archived, or a capture Kyle saves.
**Done when:** a graded example matches `pnpm hawks:trade` on the same inputs; `pnpm check`.

## 7. Trade center (DASHBOARD.md step 4; medium) — built Oct 27 (Session 3k)
**Answered (Kyle, Oct 27):** show all ideas; filters team, position, shape, "they gain +1/week"; a thumbs-up is a
by-hand proposal (Done / Skip) and stops the idea repeating, until Yahoo's trade pages are captured and trades join
the ladder (then the same button waits for Approve); Accept / Reject on pending offers the same way. **Built:** the
NFL Trades page's filter bar, 👍 / 👎 per idea, My answer per offer, "Proposals and replies" (`apps/web/lib/
trade-center.ts`, tested on PGlite). P(accept) and the market tags still need the market ranks from a PC read.

**Exists:** the `trade-ideas` snapshot (every team's values, `sim` inputs, weights), `gradeTrade`, `plan.tradeOffers`,
the Trades page (grades any offer), declined-trade notes.
**Build:**
- Every idea with filters (shape, team, win-win), both sides' weekly change, P(accept), the market tags.
- 👍 queues a `trade_propose` intent that still waits for Kyle's Approve; 👎 adds a declined note, so it never comes back.
- Incoming offers with Accept / Reject (an accept still needs Approve).
- A history of proposals and how they ended.
**Ask first:** how many ideas show by default, and which filters matter (DASHBOARD.md open question).
**Done when:** like / dislike / accept round trips tested on PGlite; nothing is sent without Approve; `pnpm check`.

## 8. Your own moves (DASHBOARD.md step 5; large)
**Answered (Kyle, Oct 27, multiple choice):** a lineup he sets on the site holds for that week, and later plan runs
(auto after the first save) only swap out a starter ruled out (inactive, out, IR), saying when they disagree; **no
Hawks editor** (the Hawks stay fully automatic); a move he builds himself is sent on his tap (his approval), except a
drop of a player the plan marks valuable (one more Approve) and a protected player (refused); before the first
confirmed save the pickup picker puts the move on his to-do (by hand, Done / Skip). **Built:** `apps/web/lib/
own-moves.ts` (+ `own-moves-form.ts`), the Lineup page's "Set my lineup" and "Add / drop", the Trades grade box's
"Propose it"; `@fa/db` `heldLineup` and the planner's `keepHeldLineup`; `plan.freeAgents` and `plan.ruleset`. The
editor and the picker appear with the first plan run after the merge (older plans carry neither).
**Build:**
- A lineup editor, checked by `@fa/rules` (`validateLineup`) before it is queued as a `set_lineup` intent.
- An add / drop picker from the free-agent list in the latest import; the valuable-player guardrail applies.
- A trade builder graded as it is built (`gradeTrade` for HypeSeason; `gradeNbaTrade` + item 5's check for the Hawks).
- Everything goes through the ledger and an executor; the row shows confirmed only after the platform's re-read.
**Done when:** an illegal lineup is refused before it is queued; a drop of a valuable player needs Approve; `pnpm check`.

---

**Slack (Kyle, Oct 27 2026): "the chat I use to talk to other teams and player agents is Slack. At some point you
will have to connect to that and stay up to date"; it is the Hawks league's (NBA) workspace (the CBA names Slack for
league communication).** Not built, nothing read yet. Ask first: which workspace and channels (trade talk, the agents'
offers, commissioner announcements), read-only or also drafting replies for Kyle to send, and how (the Slack connector
in a chat, or a bot the commissioner would have to allow; Kyle is not an admin). Every message there stays Kyle's
own to send.

**Next after Sun Nov 1's lineup works (Kyle, Oct 29 2026): the notifications app**, "notified of everything for each
of my leagues": the iOS home-screen app below with its own web push, an inbox per league (every alert's history,
Approve / Reject in it), per-league choice of what notifies, and buttons that survive a deploy (HANDOFF → Left to
build). **A deep dive with Kyle comes first, before any code** (Kyle, Oct 29: "when you build the app i want to do a
deep dive on it with you first"). **Held Nov 5 2026: `docs/NOTIFICATIONS-APP.md`** (his answers and the plan). **Later, by Kyle's word (Oct 27 2026: "once we build it all out"):** an **iOS home-screen app** (the site as an
installable web app: manifest, icons, Safari "Add to Home Screen", full screen, web push on iOS 16.4+; $0, no App
Store; a native or Capacitor app would need Apple's $99/year Developer Program, Kyle's OK first) and **more leagues
(e.g. a golf league)**: the registry and per-league pages already exist; a new league is a connector + ruleset + a
scoring model for its platform and format (ask which platform and format first).

**Proposed Dec 3 2026 (Session 5b, from a day of Hawks trades graded by hand; Kyle chooses the order):** item 1 picked
first ("lets start with a", Dec 3) and **built** (Session 5c): both readings, the least to keep under each, the payrolls
and the Hawks' fee after, on the Trades page and in the brainstorm (`docs/ARCHITECTURE.md` → `packages/rules`). Item 3
next ("ESPN then c", Dec 3, after fixing ESPN's injury read) and **built** (Session 5c; Kyle's four answers in
`docs/DECISIONS.md`; `docs/TRADE-BRAINSTORM.md` → Re-sign or walk): extension quotes only; a buyout quote is not
modelled yet. Item 5 next ("E: open offers list", Dec 3) and **built** (Session 5d; Kyle's three answers in
`docs/DECISIONS.md`; `docs/SLACK-INTEL.md` → Open offers): Kyle's sends read from his DMs, a row per conversation with
whose move, Done / Dead / 7 days quiet, the conflicts on the page and a push when a team answers one. Item 4 next ("D:
buyer screen", Dec 3) and **built** (Session 5d; Kyle's four answers in `docs/DECISIONS.md`; `docs/TRADE-BRAINSTORM.md`
→ The buyer screen): every team for each player on the sell list, nightly, a section of the Trades page, picks first.
Item 2 next ("B: same-day refresh", Dec 3) and **built** (Session 5d; Kyle's three answers in `docs/DECISIONS.md`;
`docs/SLACK-INTEL.md` → Trades in the feed): a button on the Trades page, and the hourly Slack read starting one for a
#woj-bombs trade, at most two a day; a push only for a trade with a team Kyle has an open offer with. Then, after
"whats left to build" (Dec 3), a new item ahead of item 6: **offers that close themselves** ("Offers close
themselves", "Mine + others' trades", "Push if not my trade"), **built** (Session 5d; `docs/SLACK-INTEL.md` → Offers
that close themselves): a feed trade marks the open offers it settles Done or Dead, once, with a push when it is
another team's trade. Then, at the next "what is left to build" (Dec 3), **the fee after a trade** ("Fee after a
trade", "Trade + FODS", "Push + 12h-left nudge"), **built** (Session 5d; ruleset provision `fee-increase-payment`,
`docs/ARCHITECTURE.md` → `apps/worker`): Kyle's trade in the feed puts the fee it adds on his to-do with one push and the
48-hour deadline, a nudge 12 hours before, FODS's read confirms it paid or catches a rise with no trade behind it. Then,
at "whats left to build" (Dec 3), **the payroll fix** ("Payroll fix"), **built** (Session 5d): the Cap tab, the trade
checker, the app and the nightly books count the payroll as FODS does (its space to the lines, the League Index's
figure: $201,578,270 on Wed's read), not My Team's 15-man total ($204,908,100), so apron #1 room reads $7.4M, not
$4.1M. Left: item 6. Item 6 next ("once you get caught up i want to work on the upcoming summer build", Dec 5) and
**built** (Session 5e; Kyle's four answers in `docs/DECISIONS.md`; `docs/OFFSEASON-PLANNER.md` → Summer 2027 in
order): every use of next summer's room graded by the window after salary, contracts for picks ending by 2028-29, Keep /
Renounce per cap hold on the Cap tab, the steps in order with the room after each, a WordPress draft per renouncement
and a push when a step's date is announced on Slack.
1. **Withheld salary in the trade checker.** Show both readings of `withheld-salary`: matching on the full figure and
   on the reduced one. Also show the least salary to keep that makes a deal legal, and the Hawks' payroll and fee
   after. Today every kept-salary version reads "illegal" and was checked by hand: Sam's counter, LaRavia, the Lakers'
   Achiuwa offer.
2. **A refresh after a same-day trade.** Read the league map and the FODS payrolls on demand, in one Browserless
   session (about 3 units). Start it from a button, or when the Slack read sees a #woj-bombs trade. On Dec 3 the
   rosters and payrolls were adjusted by hand all day: Indiana's, the Lakers', the Hawks'.
3. **Re-sign or walk, per player, in the dynasty grade.** Today an expiring player's later seasons count as if he
   re-signed (Kuzma, Poole). Add a switch per player, defaulting to the contracts board's plan, and show both numbers.
   Record an agent's extension or buyout quote and use it when there is one (Kuzma: Kyle asking Billy, Dec 3).
4. **A buyer screen for a player Kyle sells.** List every team with the need and timeline, the salary-legal players
   to take back (expiring first) and the picks it can trade (Stepien), with the grade after salary for both sides.
   Done by hand for Thybulle in a scratch script.
5. **Open offers in one list.** Every offer sent or received (the Slack read plus Kyle's sends), with its status.
   Flag a conflict when two partners could both say yes for the same player: four Thybulle offers were out on Dec 3.
6. **Summer 2027 in the offseason planner.** About $81M is committed for 2027-28 on the main roster. Plan which dead
   contracts to take for picks, which cap holds to renounce, and the order, using item 3's re-sign choices.

**Also on the list, not picked yet:** the Hawks opponent fallback (if Fantrax ignores
`teamId`), NBA model round 5 (done Oct 29: the second night back was round 3 D; round 5 tested the rest of the
season after a return, no change; round 6 the same for the starters back from an injury alone: shipped as
`nba-daily-v1.4`), the offseason
planner (2027), new leagues. (NFL custom scans, DASHBOARD step 6, were built Oct 29, Session 3s; on this line by
mistake until Dec 3.)
