# Architecture in detail

The full repo layout and the behaviour the audits changed, moved out of `CLAUDE.md` on Nov 19 2026 (Kyle's pick in the
November audit: CLAUDE.md keeps a line or two per package). Read the part about the package you are changing. Kyle's
decisions with their dates are in `docs/DECISIONS.md`; the session log in `docs/history/`.

When a change alters what a section below says, update the section in the same commit.

## Repo layout (in detail)
- `packages/core` — shared types, action statuses and allowed transitions, idempotency keys.
- `packages/autopilot` — the autopilot's policy engine (Dec 6 2026; plan https://claude.ai/artifact/1FfiTC67CH219TpozDf6WS).
  `loadPolicy` reads `leagues/autopilot.json` (a tier per move kind per league: shadow, auto, veto, approve, kyle,
  never; a kind not listed is shadow; `call_up` and `commissioner_control` can never be lifted); `decide(policy, move,
  state)` gives one verdict (act, veto, ask, kyle, refuse, log, wait) with its reasons, in this order: refusals (a never,
  the CBA validators' illegal or unclear, an untouchable sent away, value under the floor, the G-League budget), then
  Stop (a pause turns the rest into `log`), then lifts to Approve (blind, the day's automatic moves, the per-bid and
  monthly bid caps, payroll past the ceiling or a ceiling not known), then timing for messages (quiet hours, one pitch a
  day per owner, the follow-up gap). Pure; the worker's `lib/autopilot.ts` `decideAndRecord` reads the pauses and
  journals each verdict in `autopilot_decisions` (`@fa/db` autopilot.ts: `recordDecision`, `recordDecisionResult`,
  `recentDecisions`, and the Stop button's `stopEverything` / `resumeEverything`, a global pause every executor
  already honours). Phase 0: the Hawks' auto lineup is journaled beside what the ladder does, with no change in
  behaviour; the site's `/autopilot` page shows the tiers, the limits and every decision, and the home page carries
  the Stop card. `gwinnettLineupHolds` / `heldLineupTier` (audit BUG-032): what holds Gwinnett's automatic lineup save
  for Approve (a draft ruleset, no game-day page captured), one rule for the worker's `lineupSaveAsks` and the site's
  "Approve (until ...)" (`apps/web` `lib/autopilot-limits.ts` `gwinnettLineupWords`).
  **The counter-offer autopilot** (Dec 7 2026; Kyle: "when someone counters a pitch, it drafts a short reply for your
  one tap"): `apps/worker` `lib/counter-replies.ts`, run after each hourly Slack read (`hawks-slack`). `countersDue`: an
  open offers-list row in a one-to-one DM whose newest offer is theirs, after one of Kyle's there, nothing from him
  since, under 48 hours old (group DMs left out: the send token posts to one owner). `@fa/planner`
  `draftCounterReply` (`nba/counter-reply.ts`) grades each version of their counter with `gradeTrade` (the Brainstorm's
  `evaluate` and salary check on the trade as written, never withheld into shape; ids it cannot find listed, never
  guessed): **accept** the best legal one that gains at least the floor and sends no untouchable ("Deal: X for Y. Send
  it over and I'll accept."; read only in part: no draft at all); else **counter** with `inquiryCounters`' versions for
  the Hawks player Kyle offered, the legal one at or over the floor that gives them the most, never his pitch or theirs
  again ("Can't do that one. Would you do X for Y?"); else **decline** ("That's more than I can do. My offer stands.",
  "That one doesn't work under the cap for me.", "<untouchable> isn't available."). `decideAndRecord` (`trade_accept`
  / `trade_counter` / `offer_decline`), then a Hawks `trade_propose` row whose payload carries `replyTo` and `reply`,
  always awaiting Approve (one per counter ever: `alreadyDrafted` looks the payload up), pushed at once (kind
  `trade-counter`, armed so the tap sends it), sent by `sendSubmittedPitches` like a pitch.
- `packages/rules` — ruleset schema (zod), loader with contradiction checks, version selection, lineup legality, the
  NBA cap (`cap.ts`, from the ruleset's `cap` block: `capBand`, `taxBill`, `capSheet`, `checkTradeSalary`: each team's
  band after the trade, 125% + $100k / 110% within apron #1 / equal-or-less and no aggregation within apron #2, room
  under the cap, two-ways out of matching, the deadline, the offseason-signing reminder (Dec 1 in 2026-27, the commissioner's; the CBA's Nov 15), Stepien and the apron #2 pick freeze,
  the main-roster limit; open points come back `unclear` or as a note, never guessed; a salary, payroll or date that is
  not a real number or an ISO day answers `unknown`, never `legal`; after the ruleset's `trades.seasonEnds` the deadline
  answer is `unclear` until a `trades.reopens` date is cited; a pick sent is checked against the giving team's pick
  list when one is passed, `unknown` when not, and refused from a draft already held: audit B-40 to B-43). **Withheld salary** (Kyle's
  build A, Dec 3 2026; provision `withheld-salary`): `CapContract.withheld` is year-1 salary the sender keeps (up to
  `withholdMaxShare`; more is illegal; on a two-way or G-League contract it changes nothing, said); the payrolls after
  follow the league's books (the kept part stays on the sender's payroll this season, the rest moves); the matching
  counts only the salaries that move (the commissioner, Dec 7 2026: `cap.withheldMatching` "reduced", so a check and its
  least-to-keep use that reading alone and `SideCheck.readings` is absent); a ruleset without that ruling is judged on
  both readings (`WithholdReading`: `full`, whole salaries both sides, the kept part moving only the payrolls
  and so the bands; `reduced`, the kept part counted for neither side), the side `unclear` when they differ
  (`SideCheck.readings`, `keeps`, `keptByOther`, `feeBefore` / `feeAfter`). For a side that fails with nothing kept,
  `TradeCheck.withholding` gives the least the other side would have to keep under each reading (`WithholdFit`: each
  player it sends alone, else the largest salaries first; found by halving, since more kept only helps the receiver
  and only hurts the keeper; rounded up to $1,000; both teams' payroll, band and fee after; or why nothing up to the
  share fits), with one note finding (`about: "withholding"`).
  **The rest of Pg. 5-10's trade rules** (Kyle, Dec 5 2026: "Missing trade rules"; `cap.mleTradeException`,
  `mleAmount`, `dpe`, `gLeagueCashMin`, `signAndTrade`, `reversal`, each optional): `CapTeam.mle` (`unused`, `known`)
  lets the full MLE take an incoming total the matching rejects, below the tax line only, never aggregated, several
  players under its value (`TradeException`, `SideCheck.exception`); `known: false` (another team's, never read) keeps
  the verdict legal with the condition in a note (`about: "exception"`). `CapTeam.dpe` (`amount`, `player`): one
  incoming player on a contract ending this season (`CapContract.through`; not known → `unclear`) at or under it, the
  rest of the side matched on its own → `unclear` (the CBA writes the parsing for the MLE only). `CapTeam.cash` /
  `cashBudget`: at least `gLeagueCashMin`, within the budget, no payroll moved. `CapContract.signAndTrade` (`salary`,
  `offerSheetFrom`): matched on the new first year (`matchSalary`), the receiver below apron #1, an apron-#2 sender
  takes no salary back, the Deni Avdija rule. Every check carries the 48-hour reversal as a note (`about:
  "reversal"`), never a verdict, naming a fee the trade raises.
  `waiver.ts` (Nov 30 2026; provision `waivers-dead-money`): `waiverRows` works out, for each contract owing salary
  after this season, the later seasons pulled into this one (payroll, band, fees added, salary to shed for no fee),
  the five-season stretch and the next-offseason waiver (not ruled on); `feesUnpaid` is the fee between FODS's "Paid
  Up To" and the payroll. The Cap page shows both; nothing is worked out under a ruleset without the provision.
- `packages/scoring` — exact points scoring for any ruleset, with a per-rule breakdown.
- `packages/data-nflverse` — nflverse box-score rows → canonical stat lines (player, team defense).
- `packages/players` — player id crosswalk (gsis, Sleeper, Yahoo, FantasyPros, ESPN ids; exact-name fallback), team codes
  (canonical = nflverse: LA, LV, WAS, JAX...), Yahoo defense labels. Fixture `fixtures/players/crosswalk-2026.csv` is built by
  `pnpm crosswalk:build` from nflverse weekly rosters + DynastyProcess db_playerids (both in gitignored `data/raw/`), then
  the hand corrections in `fixtures/players/crosswalk-overrides.csv` (gsis id, column, value, source; `applyOverrides`)
  and `fixtures/players/crosswalk-exclusions.csv` (a source row carrying another player's ids, gsis included, left out by
  gsis id and name; `applyExclusions`, before the overrides); `--from-fixture` re-applies them without the downloads.
  Never hand-edit the crosswalk itself.
- `packages/connectors/manual` — HypeSeason roster import: ATMFL scrape dumps and pasted Yahoo "My Team" pages ->
  validated roster snapshot in canonical ids (`rosterFromScrape`, `rosterFromPaste`, shared `rosterFromRows`);
  `roster-check.ts` (`moveShowsOnRoster`: does an imported roster carry out a lineup, pickup or trade; `normalizeSlot`).
- `packages/connectors/yahoo` — the Yahoo browser connector (`docs/YAHOO-CONNECTOR.md`): `parseTeamPage`, `importRosters`
  (all teams -> roster-import snapshot; slot changes the ledger did not make are logged, not stored; my team's page only after a lineup save, the rest carried over with their read times; refused when my team's rows mostly do not resolve), `verified.ts` (`REAL_PAGE_VERIFIED`: the write kinds checked on a real page; a kind not listed, both trade kinds today, is refused before anything is posted, and a waiver claim is never read confirmed from the uncaptured pending-claims block), `parseRosterForm`/`buildLineupBody`, `setLineup`
  (post, re-read, confirm only from the re-read; **a planner row makes only its own changes** on top of Yahoo's lineup
  now, Kyle's own edits since the plan's roster read kept (Kyle, Nov 2 2026, after Week 8's save failed on a locked row):
  `planBase` reads the plan's `previousLineup` through the row's provenance, `lineup-merge.ts` `mergeApprovedLineup`;
  a change touching a player he moved, a locked one or one gone saves nothing, "not saved: ..." naming them; Kyle's own
  site lineup is saved whole; the newest approved lineup of the week closes older approved ones unsent, whoever approved
  them; a plan that re-alerts an existing row re-points it at itself first, `@fa/planner` `stampAlertedRows`, so the
  summary and the merge base are the alert's own; audit BUG-001/002, Nov 2 2026), `addDrop` (add / drop / add_drop / waiver_claim through the players
  list and the confirmation page, confirmed from the re-read; a claim only from a pending-claims block), `executeSubmitted`
  (runs ledger rows in status `submitted`: set_lineup and the four transaction types; the ladder in force, `settingsInForce`;
  an older approved lineup expired unsent once a newer one of its week was submitted at `auto`; never drops a protected player;
  a drop of a player the latest plan marked valuable, or any trade send, only with Kyle's own approval; a move whose
  page Yahoo will not show, or an unexpected error before a save, holds it (`held`, still approved; moves never held go
  first; retried after 10 minutes, failed after three tries over an hour, `holdState`); the lease, the row and the
  cloud's deadline are re-checked right before each save).
  Errors (`browser.ts`): `LoginRequiredError` / `ProviderUnavailableError` stop a pass, `PageUnavailableError` holds one
  move, `NotPostedError` is a save that never left; all leave the move approved.
  `YahooBrowser` interface; `RecordedBrowser` for tests; `TabYahooBrowser` (page loads and form saves on a Playwright-like
  tab, shared by the PC and the cloud); `readPass` / `runPass` (`executor.ts`: one executor pass under the league's
  executor lease, `@fa/db` `withLease`); `sealSession` / `openSession` / `yahooOnly` (`session.ts`, the cloud browser's
  sealed Yahoo session). Team-page parsers verified on Kyle's real Week 5 page (`parseTeamOverview`: record, place and
  points for from the classic team card in the server HTML, since the executors save the page before the newer
  `#hybrid_entry_point` header is filled in; every import before Nov 4 2026 read no records)
  (`fixtures/hypeseason/yahoo/team-6-w05.html`, sanitized by `pnpm yahoo:sanitize`); the players list and the add/drop
  confirmation pages are unverified until he saves them (`docs/YAHOO-CONNECTOR.md`); the first real save is still pending.
- `packages/connectors/fantrax` — the Fantrax connector for the Hawks (`docs/fantrax-survey.md`): `FantraxClient` over a
  `FantraxTransport` (`BrowserFantraxTransport` for the cloud: each call a same-origin fetch inside a Browserless page
  holding the cookie, reconnecting inside the 60 s cap, `FantraxBrowserUnavailableError` before anything is sent;
  `CookieFantraxTransport` for Kyle's own machine only; `RecordedTransport` for tests) with an allow list of
  methods (reads + `confirmOrExecuteTeamRosterChanges`; writes only on a client opened with `allowWrites`),
  `parseRosterInfo` / `fetchRoster` / `fetchTeamRoster` (another team's roster through the `teamId` parameter, working
  since Oct 23 2026 (`hawks-daily`'s opponent reads), still trusted only when the response's own `displayedFantasyTeamId`
  is that team, else `TeamRosterUnsupportedError`) / `toRulesRoster` (the roster table: scorer ids, Fantrax positions 300-307 and
  statuses 1/2/3/9, eligibility, opponent cell; minors set aside), `buildFieldMap` and `setLineup` (preview with
  `confirm: true`, the listed moves must equal the wanted ones, execute, confirm only from the re-read; never a minors or
  IR move; `adminMode` always false; `onRead` hands both raw roster reads to the caller), `parseMatchupPeriods` /
  `fetchMatchupPeriods` / `matchupPeriodFor` (the 92 head-to-head periods from `getStandings`, two-day and one-day,
  year counted from the season's first calendar year; the matchup odds' window), `parseStandings` / `fetchStandings`
  (the combined H2H table: rank, W-L-T, points for / against, by column key; Fantrax's "% Playoffs" column is read as
  `divisionOdds`, the chance of winning the division: it adds up to 100% inside each NBA division in both captures, so
  Fantrax counts only the six division winners, not the league's NBA-style 6 seeds + play-in), `fetchRosterInfo` /
  `fetchTeamRosterInfo` (the roster with the raw response) and `trimRosterInfo` (the archived shape: every raw row and
  the draft picks, no team list / period lists), `parseDraftPicks` (`FantraxRoster.picks`: every pick the team owns
  seven drafts out with its original owner; Kyle, Oct 28 2026: other teams' picks; the Hawks' 33 matched FODS's list), `fetchFreeAgents` / `parsePlayerPool` (`players.ts`, Oct 28: the free-agent
  pool through `getPlayerStats` `ALL_AVAILABLE`, paged, rows read wherever a `scorer` sits; verified on Fantrax's
  answer of Oct 28 2026, `fixtures/hawks/fantrax/players-2026-10-29.json`, "(N/A)" = no NBA team; `fantrax-players`
  snapshot weekly); each player's injury tag (`fantraxTag`: icon types 1 GTD, 30 Out
  Indefinitely, 7 Inactive, or a tooltip naming a status). The worker archives every read as a `fantrax-roster` snapshot and each plan
  carries a `lockCheck` of Fantrax's row flag against the schedule (`hawksLockCheck`). Verified on Kyle's real capture
  and his own recorded change of Oct 21 2026
  (`fixtures/hawks/fantrax/`).
- `packages/connectors/slack` — the Slack reader for the Hawks' league workspace (Kyle, Oct 28 2026; `docs/SLACK-INTEL.md`):
  `SlackUserClient` over Kyle's own **user token** with read scopes only (`SLACK_USER_TOKEN`): `searchSince` (one
  `search.messages` `after:<day>` read, paged by 100, newest first so the page cap drops only the oldest (`truncated`, audit BUG-045; a truncated read pushes nothing), de-duplicated; the one message read, since Slack's
  2025 limits make `conversations.history` unusable), `conversations` and `users` (the directories), a 429 waited out
  once, `SlackAuthError` for a refused token; `RecordedSlack` for tests. Nothing posts. Since Dec 9 2026 it also
  reads the baseball league's workspace with a second token: `whoami` (`auth.test`: the token's user and workspace),
  `pins` (`pins.list`, scope `pins:read`), each conversation's `topic` / `purpose`, each user's `isAdmin` / `isOwner`.
- `packages/connectors/fods` — the FODS browser connector for the Hawks (FODS is not live yet) (`docs/FODS-CONNECTOR.md`): `parseLineupPage`
  (the Lineup page's embedded roster JSON: uuid, name, Fantrax-style position, slot G/F/C/FLX/BENCH/IR/MINORS, locked,
  on_il), `importRoster` / `snapshotFromPage` (main roster as `@fa/rules` players, G-League unit set aside, validator
  verdict), `parseTonightGames` (`/nba/home/tonight-games`, the day's games with my players flagged), `setLineup`
  (JSON POST `{ team_id, date, slots }` to `/nba/lineup/submit`, legal and unlocked only, confirmed from the re-read),
  `assertAllowedWrite` / `guarded` (the write gate: only the lineup submit path; `/admin`, contract, injury,
  acquisition, award and calendar forms are forbidden by name; every other POST is simply not allowed until Kyle
  decides). `FodsBrowser` interface; `RecordedBrowser` for tests. Verified on Kyle's real page of Oct 20 2026
  (`fixtures/hawks/fods/`). `pnpm fods:fit-scoring` fits the points per stat from FODS game logs. Salaries
  (`cap-page.ts`, Oct 27): `parseMyTeamPage` (verified on the Oct 20 My Team page: space to each line, billing,
  MLE/BAE, capacity, every unit's contracts by season with FODS's option / QO / cap-hold colours, the picks with their
  Stepien status; the NBA team is the name cell's faint span, never a `tc-tag` span, since FODS put its "TB" trade-block
  tag before it in Dec 2026 and every listed player read as team "TB"), `parseRostersPage` (**verified on Kyle's read of Oct 30 2026**,
  `fixtures/hawks/fods/rosters-2026-10-30-southeast.html`: FODS's League Index, one card per franchise with each
  player's position and this season's salary only, "G-League Contract" rows, the player count and "2026 total", which
  is the active unit's payroll (the Hawks' equals My Team's; the G-League unit's salaries are listed but not in it);
  no contract types and no units otherwise, so the worker takes the G-League unit from Fantrax's minors (`partnerBook`)
  and the going rate stays off; `verified` = all 30 cards, each matching its count, every non-G-League salary and every card total read, no duplicate card (`problems` says why not; audit BUG-018); the raw page is kept when a read
  does not check out, else once a week), `parseCapTablePage` (**unverified**: no capture yet),
  `readLeagueCap` / `readTeamCapTable` (`cap-read.ts`; My Team must check out, `myTeamProblem`: each roster meter
  (15-man, G-League, two-way, IR) against the player rows read in its unit; a page that does not is loaded again once,
  then refused as `FodsMyTeamIncompleteError` with the page served (Nov 23 2026: the read of Nov 22, 11:39 PM PST,
  saved 1 row of 13 and the board lost its deadlines; FODS itself serves the page that way, Nov 23). Before refusing, the
  team's **cap table stands in** (`myTeamFrom: "cap-table"`, `withCapTableContracts`): the Rosters page's link to it,
  its own count and Year Total checked, and its rows matched against My Team's meters; My Team's summary (exact payroll
  and Total row, space, meters, MLE/BAE) stays, the amounts are the table's (cut down to the $0.1M), and the worker
  carries the picks of the newest My Team read that listed them (`picksFrom`); the Cap tab says so. Refused only when
  the table cannot stand in either: the worker keeps the slimmed page as `fods-my-team-refused` and saves nothing over
  the last good read), `BrowserFodsBrowser`
  (`remote-browser.ts`: page loads in a Browserless context holding `FODS_COOKIE`, every POST refused; a bot check is
  `LoginRequiredError`; a sign-in page is too unless Kyle's stored login is given (Nov 21 2026; the worker's `fodsLogin`
  reads `FODS_USERNAME` / `FODS_PASSWORD`): then `signInForm` finds FODS's own form (the username beside the password,
  "remember me", the submit button), the login is typed once per run on a fresh connection and only on FODS's origin,
  and the signed-in cookies carry to the next connections; a refused login is `FodsSignInRefusedError`, a CAPTCHA or a
  code asked after the password (`asksForCode`) `FodsSignInStoppedError`, both a `fods-login-required` exception).
- `packages/ingest/src/nba` — the NBA sources (`docs/NBA-DATA-SOURCES.md`): sportsdataverse's ESPN-derived releases
  (schedule with Eastern game day and tip-off, injuries and depth charts as daily parquet snapshots, player box scores
  in canonical keys `min pts reb oreb dreb ast stl blk tov fgm fga fg3m fg3a ftm fta pf plus_minus`, only games between
  two of the 30 NBA teams: the All-Star events, filed as regular season, are dropped, audit BUG-079; rosters), NBA
  team codes, `matchNbaNames` (FODS names → ESPN ids, aliases in `leagues/hawks/name-aliases.json`, never guessed),
  the rosters' `dateOfBirth`, `parseNbaDraft` (ESPN's draft files; `SOURCES.sdvNbaDraft`, `sdvNbaPlayerBoxParquet`). ESPN's draft files
  hold the pre-draft prospect order, not the picks (Nov 22 2026): the real drafts are `parseWikipediaDraft` (Wikipedia's
  "<year> NBA draft" wikitext, `draftProblems`) into the committed `fixtures/ingest/nba/drafts-wikipedia.csv` by
  `pnpm nba:drafts` (`tools/nba-drafts.ts`), read by `parseNbaDraft` (its `round` column kept: a forfeit leaves a round
  short). The worker's dynasty inputs read it since Nov 22 (`realDrafts` in `apps/worker/src/lib/hawks.ts`: the last two
  drafts, a missing one stops the values with a note; docs/NBA-DATA-SOURCES.md → Drafts).
  `packages/planner/src/nba` — `dailyExpectation` (with the fit `fixtures/models/nba-v1.json`: **NBA daily projection
  v1.4**, `docs/NBA-MODEL.md`: EW minutes (half-life 3 games; × 0.95 for the first game back from a 5+ game absence,
  round 2) × EW points per minute (half-life 15, shrunk toward last season) × home/away, back-to-back and opponent factors, P(plays) = the injury factor when ESPN lists him, else the
  appearance rate over his team's last 3 games (the injury report per player is `newestInjury` in
  `apps/worker/src/lib/hawks.ts`, Kyle Oct 24: ESPN's live list, read through Browserless at each run as a real Chrome, in one connection by
  `readJsonInBrowser`'s routes (Dec 3 2026, after Akamai refused `site.api.espn.com` from Dec 2 3 PM PT): the API's address,
  its `site.web.api.espn.com` mirror, each fetched from inside ESPN's injuries page once it settled (a fetch its reload
  cut off tried once more), then the page's own tables (`parseEspnInjuriesPage`, no update time); the record names the
  route and what was refused before it; `nba-injuries-live`
  snapshots, the daily file when it fails, against Fantrax's tag; a report beats silence, the newer wins when they
  disagree, ESPN's update time against the first archived read showing the tag), lifted to 0.55 / 0.72 for a player one / two games into a return from
  a 5+ game absence (`tonightPlayRate`, round 3 D); without a fit the v0 availability baseline: game × injury factor ×
  mean of the last 15 games; depth-rank prior without history), `nbaDayContexts` / `nbaAppearances` (the day's context
  from the schedule and box scores) and `planDailyLineup` (exact slot search, locks and IR respected).
  `packages/models/src/nba` — the projection itself (`projectNba`, the running state `stepState` /
  `projectFromState` shared with the backtest, `appearanceRate`, team allowed points; two fit options for the audit's
  BUG-119 / BUG-122, scored by study F1, Nov 30 2026, `pnpm backtest:nba:f1`: `seasonRoll`, the state rolled to the
  projected season first (`rollState`; every caller passes the season, `nbaSeasonOfDay`), failed and off; and
  `appearanceHistory`, the flags `nbaAppearances` and the harness keep, 20 without it, **23 since `nba-daily-v1.5`**). `pnpm backtest:nba` reproduces
  the study from `data/raw/nba/player_box_<season>.csv` (seasons 2024-2026; `--write-fit` rewrites the fixture) and
  `pnpm backtest:nba:round2` the minutes-signal round (start-aware and blowout minutes failed, the return ramp
  shipped), `pnpm backtest:nba:layers` round 3 (the matchup band and P(win) calibration; the rest-of-season P(plays)
  rule; the first night back, where A1's low number held and no floor shipped), `pnpm backtest:nba:returned` round 3 D
  (the returned rule, shipped as v1.3), `pnpm backtest:nba:vacated` round 4 (vacated minutes, rejected: the 3-game
  mean already carries them), `pnpm backtest:nba:ros-return` round 5 (the rest of the season after a return, Oct 29:
  the fitted lift failed its gate; the starters back from an injury run 0.08 low, a follow-up; `lastAbsence` and the
  unset `rosReturned` block in `rosPlayRate`), `pnpm backtest:nba:ros-rotation` round 6 (Oct 29: the starters back from
  an injury, **shipped as v1.4**: `rosRotation`, a rotation player (3+ games before a 5+ game gap, played at 0.8 or
  more, `returnedRotation`) gets + 0.218 / 0.115 / 0.042 / 0.044 / 0.008 on his rest-of-season P(plays) at 1 / 2 / 3-5 /
  6-10 / 11-15 games back, rotation MSE −14.3%); `docs/backtest/nba-v1.json`, `nba-v1.1.json`, `nba-layers.json`,
  `nba-ros-return.json` and `nba-ros-rotation.json` hold the numbers.
  **Dynasty value (Kyle, Oct 27 2026; `docs/NBA-DYNASTY.md`):** `packages/models/src/nba/dynasty.ts` (season lines
  `buildDynastySeason` on an 82-game scale, `dynastyFeatures`, the aging curve `projectSeasonAhead` (**A2**: the last
  three seasons + the per-game rate, × (1, age, age²), one fit per season ahead), the draft-slot curve
  `draftSlotValue` / `roundPickValue` (**S1**; a pick of unknown slot by its round's outcome spread since
  `nba-dynasty-v1.2`, Nov 5 2026, the fit's `draft.round`, `pnpm backtest:nba:picks`; a first this season or next
  × its original team's map-rank ratio since `nba-dynasty-v1.3`, seconds too since v1.4, the fit's `draft.byRank`, `pnpm backtest:nba:slots [--round 2]`,
  `@fa/planner/nba-pick-ranks`; **since `nba-dynasty-v1.5` (Y1-F, Nov 19 2026) `draft.years` and `draft.round` are
  built from recent drafts, weights halving every 2 drafts**, `pnpm backtest:nba:y1:fix --write-fit`; **since
  `nba-dynasty-v1.6` (RD, Nov 22 2026) from the real picks** (`fixtures/ingest/nba/drafts-wikipedia.csv`, not ESPN's
  pre-draft order), `draft.byRank` re-derived on that curve, `pnpm backtest:nba:real-drafts --write-fit`), `ageInSeason` (June 30, the NBA-Stats convention); **the current
  season's start (study C, Oct 28 2026, `nba-dynasty-v1.1`): `seasonStartLines` / `startFeatures` / `startDesign` /
  `projectSeasonAheadStart` (**C2**: this season's rate and availability as features, one fit per horizon k ≥ 2 and
  checkpoint 5 / 10 / 20 / 41 / 60 team games; the largest checkpoint ≤ the team's games, its features measured over
  exactly its own games as the study fitted them, `seasonStartAtCheckpoints` / `startFeaturesAt` (audit BUG-120, Nov 30
  2026); a player with no game yet keeps A2, flagged)**; fit `fixtures/models/nba-dynasty-v1.json`), `pnpm backtest:nba:dynasty` (the pre-registered study on
  2003-2026 from `data/raw/nba/history/`, NBA-Stats ages for the fit only, `docs/backtest/nba-dynasty.json`;
  `--write-fit`), `pnpm backtest:nba:dynasty:start` (study C, `docs/backtest/nba-dynasty-start.json`; `--write-fit`
  adds `aging.start`), `pnpm backtest:nba:y1 [--record]` (study Y1, Nov 19 2026, `packages/backtest/src/nba-y1.ts`:
  the curve's level on rolling origins, every model refit at each origin on the pairs known then; the six paths A2
  k 1-5 and C2 at each checkpoint; L1 a level ratio, L2 availability × rate, L3 with the era's availability; validation
  2012-2016, test 2018-2025 scored once; `docs/backtest/nba-y1.json`; failed, nothing live changed),
  `pnpm backtest:nba:y1:picks [--record]` (Y1-P, `nba-y1-picks.ts`: the live pick values' level on rolling drafts
  2015-2025, the spread values, S1 and the round means against Y1's veterans; a measurement,
  `docs/backtest/nba-y1-picks.json`), `pnpm backtest:nba:y1:fix [--record]` (Y1-F, `nba-y1-fix.ts`: the pick values
  rebuilt from recent drafts, `fitDraftWeighted` / `roundSpreadWeighted` with a window or a half-life, chosen on drafts
  2015-2019, tested on 2020-2025; passed with half-life 2, `docs/backtest/nba-y1-fix.json`),
  `pnpm backtest:nba:y1:level [--record | --final-holdout]` (Y1-L, `nba-y1-level.ts`: the era ratio on the live curve,
  `eraFactors` / `eraRows`; provisional run on 2018-2025 failed one gate; `--final-holdout` scores the 2027 diagonal
  after Apr 20 2027, `holdoutVerdict`);
  `packages/planner/src/nba/dynasty.ts` (`nbaDynastyValues`: later seasons by curve / draft slot / undrafted / none,
  flags for a lost season or an unknown age; `dynastyPlayerInputs`; `pickWindowValues` / `dynastyPickTable`) and
  `nba/trade.ts` `gradeNbaDynastyTrade` (Kyle's window: five seasons, each lineup-weighted, ±0.5 points a game; **the
  seasons weighted 0.5 / 0.7 / 0.9 / 1.0 / 1.0 since Oct 31 2026** in every Hawks grade, `front-office.json` `trades`
  → `nba/trade-rules.ts` `parseTradeRules`, carried on the plan's `dynasty.window.weights` by the worker's
  `tradeWindow`, with today's ×0.9 grade beside: the Trades page's `dynastyToday`, the League tab's `mePerGameToday`,
  `pnpm hawks:trade`; Kyle's trade rules in full: `docs/TRADE-BRAINSTORM.md`). **Re-sign or walk** (Kyle's build C,
  Dec 3 2026; subpath `nba-resign`; docs/TRADE-BRAINSTORM.md → Re-sign or walk): `nba/resign.ts` `planResign` sets
  `DynastyAsset.mine`, my side's values, for each player whose deal ends inside the window (`resignView`: a walk is 0
  past `through`, a re-sign keeps his values and costs, each later season, an agent's quote (`ResignQuote`, front-office
  .json `quotes`, `parseResignQuotes`, matched by `contracts.ts` `quoteFor` onto the board's card) else the going rate
  on that season's value, `rateWorth`); mine by the board's call (`boardChoice`: keeper / extend / develop re-sign; sell
  by the deadline / let expire / sell high walk; no call re-signs), a player I would get walks, Kyle's switch beats
  both; a two-way, a G-League deal or a contract not known is left as it was. `gradeNbaDynastyTrade`, `leagueIdeas` and
  `brainstormTrades` count my side with `mine ?? values` (`own` in `change` / `cacheSide` / `seasonDeltas`), their side
  with `values` as before. **The trade brainstorm** (Kyle, Oct 31
  2026; subpath `nba-brainstorm`): `nba/brainstorm.ts` `brainstormTrades` (sell: the contracts ending this season and
  `trades.sell.names` for picks, young players or salary back; buy: a player a team shops on Slack who fits 2029-30,
  for our picks and expiring salary; absorb: a bad contract from a team over apron 2 with picks or a young player
  attached; never a team's young core, its two best rising players, `YOUNG_CORE`, Dec 22 2026; each in ask / expected / walk-away, my side by the trade weights with today's beside, theirs by their
  timeline, their currency (picks, rising young players) at the league's ×0.9 and one first at most in the expected
  version, two in the ask (Kyle, Nov 5 2026, "going rate + cap"; `isCurrency`, `MAX_FIRSTS_EXPECTED`); Peterson and every `untouchable` never offered; up to `maxPerSide` players a side; withholding tried only
  when a version fails on salary, flagged; picks by their round (`nba-dynasty-v1.2`, Nov 5 2026: the round's outcome spread in a lineup, `docs/BRAINSTORM-STUDY.md` → B1), a rebuilder's first a tie-break; the Red
  Team's objections and the GM's rebuttal as templates; Kyle's reactions: *not now* hides 14 days, *wrong team* −0.5
  a game in the ranking, *wrong player* never used for that focus, *gives too much* +0.25 a game on the floor; the top
  `perGroup` per tag for the digest; salary weighed since Nov 22 2026, `BrainstormInput.salaryCost`: the League tab's
  rule on each version, `salaryPerGame` / `mePerGameNet` / `salaryBySeason`, a withheld share counted back, "on"
  picking the versions and the ranking by the net, "shadow" saving the net-built `salaryIdeas` beside),
  `draftBrainstormPost` / `draftBrainstormSlack`; **the buyer screen** (build D, Kyle, Dec 3 2026; `docs/TRADE-BRAINSTORM.md`
  → The buyer screen): `Brainstorm.buyers`, every team for each sell from the same candidates (`buyerTeam`: needs from
  `BrainstormTeam.needs`, payroll band, each pick sent alone `locked` "stepien" / "too-far" by `stepienGaps`; `buyerRow`:
  the expected version, else `bestForYouOf` (shared with `inquiryCounters`), else the reason, the picks back and their
  value by the trade weights, `me` after salary, the needs the player plays (`BrainstormAsset.positions`), their payroll
  after, up to `MAX_TAKE_BACK` players whose salary alone passes `salary`, expiring first), ranked `byPicksFirst`; `nba/league.ts`
  `brainstormSalaryCheck` (players and picks both ways, Stepien on owned picks, a withheld amount through the check's
  `withheld`, so both readings judge it; `keep`: the check's least to keep on one player, matching on the salaries that
  move, which `version` tries before the excess since Dec 3 2026).
  **The DPE pickup list** (Kyle, Dec 6 2026; `docs/TRADE-BRAINSTORM.md` → The DPE pickup list): `BrainstormInput.dpe`
  (the worker's `brainstormInput` from `myBook.dpe`, i.e. `hawksDpeInForce`), `dpePickups` → `Brainstorm.dpePickups`
  (other teams' contracts below it ending this season or with no read end, `salary(team, [], [p])` legal / unclear,
  this season's lineup gain ≥ `MIN_DPE_GAIN`, at most `MAX_DPE_PICKUPS`); the site's `DpePickups` in
  `components/HawksTrades.tsx`, shown only while `dpeInForce` still holds for that player today.
  GTD at half and OUT at 0 are Kyle's choices, untestable until a
  season of ESPN injury snapshots exists. `pnpm hawks:today [--baseline]` dry-runs the day from a saved Fantrax roster
  (`--roster`, else the newest plan read stored in the ledger, else it stops; it prints which and its date) or a FODS
  page, and the live sources; nothing is posted.
- `leagues/hawks/ruleset.v1.json` — the Hawks' rules: the CBA (Oct 9 2026 edition, page-cited) and Fantrax's rules
  page (scoring, lock at each game's start, roster limits); accepted by Kyle Oct 21 2026. Its `cap` block (Oct 27,
  page-cited, FODS's space figures agree) drives `@fa/rules` `cap.ts`; the open points are `ask-commissioner`
  provisions (g-league-salaries for matching, apron2-one-for-many, ir-eligibility, lottery-draw); tax-method,
  trade-band-basis and withheld-salary were settled Dec 6-7 2026 (the league sheet, the CBA, the commissioner). NBA data sources:
  `docs/NBA-DATA-SOURCES.md`. NBA stat keys: `min pts reb oreb dreb ast stl blk tov fgm fga fg_miss fg3m fg3a ftm fta
  ft_miss pf plus_minus`.
- **The Dec 27 audit's batches 2 and 3** (messages sent as Kyle; the Hawks' auto lineup and G League;
  `/mnt/project-files/audit/AUDIT-2026-12-27.md`): `lib/pitch-checks.ts` counts "answered since" from the newest post
  the drafter saw (`seenThrough` on the row's explanation, BUG-016), stops a trade pitch or reply past the ruleset's
  Eastern deadline (`hawksTradeDeadline`, BUG-062) and one answering an edited post; `lib/baseball-pitch-checks.ts` gives
  Gwinnett's pitches the same "player gone" and "DM answered" checks (BUG-004); `@fa/planner` `onlyDeclinesOrDefers`
  is the GM session's X-17 test (BUG-005); the Slack reads store an edited post again with `editedAt` and push it as
  "Edited:" (`hawks-slack.ts`, `baseball-slack.ts`, BUG-015); `pitchRoute` skips a deactivated member (`goneIds`) and
  sends a co-owned team's pitch to either owner, opening "Hi <team>," (`greetTeam`, BUG-054, Kyle's Dec 28 answer);
  `commissionerRoute` does the same for Ask Memphis; a same-day refresh drafts no pitch (`pitches: false`, BUG-021) and
  the plan's sell list holds when its board fails (BUG-063). `lib/hawks.ts` `nbaTeamToday` takes a player's NBA team
  from Fantrax before ESPN (BUG-037; `matchupPlayers` is the BUG-007 thread's); a plan that does not believe Fantrax's
  lock marks says so (`lockMarks: "ignored"`) and `setLineup` then sends the moves whose tip-off is ahead
  (`ignoreLockMarks`, BUG-038); a row whose first game started re-plans the games still ahead (`hawks-replan-<id>`,
  BUG-064); the push says "already set" when nothing was posted (BUG-076); both executors beat (`withHeartbeat`) and the
  watchdog names an approved lineup not run within 30 minutes (`stuckLineupGap`, BUG-046), `hawks-grade` one never saved;
  a late planner books the 9:00 run at once and the recovered push names the runs missed (`hawksMissedPlanTimes`,
  BUG-060). The G League: `contractSalaried` and `salaried` (BUG-040), `GleaguePageChangedError` (BUG-043), `findRow`
  by id only (BUG-050), `fodsSearchedAt` (BUG-003), `budgetReadAt` (BUG-009), the open exceptions read before each row
  (BUG-019); pickups push and save each notice on its own (BUG-013).
- **The Dec 22 audit's batch 9** (cleanup): a Yahoo status word outside the planner's list is Questionable
  (`yahooStatus`, D-22); `questionableStarters` lists a Doubtful starter of a held lineup (`doubtfulToo`, D-08); a
  roster player's `positions` are Yahoo's own list (`listedPositions` in `@fa/connector-manual`, D-23); `@fa/db`
  `ladder-drift.ts` compares the file's move levels with the stored ones, run by `daily-planner` and by `pnpm db:seed
  --check` (non-blocking `ladder-drift`, R-17); `hawks-daily` raises `fantrax-user-agent` (`blocks: false`) when
  `FANTRAX_USER_AGENT` is unset (X-14); `pacificDay` lives in `@fa/core` (H-15); property tests for the FODS write
  gate and the lease (H-13).
- **The Dec 22 audit's batch 2** (knowing when something is dead, `AUDIT.md`): `scans-dispatch` writes a
  `job-heartbeat` each pass, and `@fa/db` `jobs-alive.ts` reads the newest (`jobsAlive`: late after 45 minutes,
  stopped after 60); the site shows it as a chip (`lib/freshness.ts` `jobsChip`) and `/api/cron/jobs-alive` (Vercel
  cron, `CRON_SECRET` bearer, a public path in `proxy.ts`) raises the non-blocking `jobs-stopped` notice and rings the
  app, closed by the dispatcher's next pass (R-03). The dispatcher also: starts `daily-planner` again when its beat is
  missing after 5:15 AM PT (`lib/planner-retry.ts`, R-04); counts the month's Browserless connections recorded by
  `connectBrowserless` (`@fa/db` `browserless-use.ts`) and pushes at 70% and 90% (R-05); starts an executor pass for
  an approved Hawks move waiting outside the hourly window (`lib/executor-sweep.ts`, R-11). `hawks-daily` retries a
  run skipped for Browserless after 5 minutes and raises `browser-unavailable` (`blocks: false`) from 9 AM PT, and
  `hawks-execute` does so for an approved save it could not send (`lib/hawks-skip.ts`, R-01). `claimHeldNotices` also
  claims a ringing push that failed (`dueFailedRings`, R-18; never a `jobs-stopped` one, which `closeJobsStopped` moves
  to the inbox when it closes: BUG-066) and `postSlack` retries once on a network error. Each pass also runs
  `lib/app-phone.ts` `checkAppPhone` (BUG-028): with VAPID set and no active push subscription, one non-blocking
  `push-app-no-phone` notice since that drop and one Slack push; closed once a phone signs up. The lock
  check runs in `withHeartbeat` and the watchdog watches it (R-19); T-90 and lock-check bookings carry a `ttl` to the
  kickoff (`ttlUntil`, R-21). `baseball-moves` counts mornings with the market unread
  (`lib/baseball-market-health.ts`, R-10).
- **The Dec 22 audit's batch 1** (HypeSeason, `AUDIT.md`): `lib/bookings.ts` also books a full plan at 8:30 AM on a
  game day that is not a Sunday and at 6 PM the evening before an early kickoff (O-01), nothing once the NFL week is
  past the ruleset's last playoff week (`fantasySeasonOver`, R-20), and a late plan run starts four minutes after its
  cloud read (`latePlanStart`, R-13); `planWeek` returns `questionable` (Questionable starters with their bench
  replacement) and notes a starter with no row on this week's rank page (`unrankedThisWeek`, D-06);
  `lib/inactives.ts` turns a T-90's Questionable starters into a push and, with the cloud read on, one more Yahoo read
  and an "Inactives check" plan run 50 minutes before kickoff (a late check like the T-90; D-01); `lib/yahoo-wake.ts`
  arms a wake for the task `yahoo-execute-now` on Yahoo alerts with an Approve when `YAHOO_CLOUD=run` and the stored
  session is usable, and the lock check says when nothing can save an Approve (`cloudCannotAct`, X-02); the PC loop
  records its checkout (`apps/pc-executor/src/version.ts`, `@fa/db` `executor-version` snapshots) and the watchdog
  raises "Your PC's Yahoo code is behind" (X-01) and "Your PC's Yahoo loop is not running" (three hours without a pass
  on a game day, R-07); `checkFreshness(..., { period: true })` holds a lineup run whose rank page is for another
  week (`ecrOtherWeek`, D-07); `fetchTeamPageAfterSave` reads a save's proof up to three times (X-06);
  `apps/pc-executor/restart-loop.cmd` updates the PC to `main` and restarts the loop (R-06).
- `apps/pc-executor` — runs on Kyle's PC (one command at a time: the profile opens in one process only): Playwright
  with a persistent profile he signed in to once (tests in `test/` with a fake browser); `login`,
  `export-session` (seals the signed-in session for the cloud browser, `YAHOO_SESSION_KEY`), `read --week N`,
  `run [--loop s --reimport-hours 6 --wake-seconds 15]` (between passes it asks the ledger every 15 s for a move approved
  since the latest pass, `@fa/db` `approvedSinceLastPass`, and runs a pass at once; re-imports rosters when the latest import is stale, so Yahoo's projections are
  fresh for the source log; `loop.ts`: a failed pass is logged and retried, a `SetupError` ends the loop), `read --week N --market-psv <file>` (Yahoo's market ranks from ATMFL's `yahoo_market.js`
  psv until the market page is captured). `pnpm yahoo:rehearse` drives it against a local stand-in server.
- `packages/ingest` fetch guards (audit R-26 to R-28, S-12): a URL no declared source matches is refused (the terms gate
  is closed by default); an empty body, JSON that does not parse or a file missing a source's columns is never cached; one
  retry on a network error, 5xx or 429, then the cached copy within the source's max age, marked `stale`; the NFL
  schedule's unreadable kickoff is unknown (`ScheduleGame`, `timedGames`; `daily-planner` alerts), an injury word not
  known is flagged (`statusUnknown`) and noted on the plan.
- `packages/ingest` — data sources (`SOURCES`: URL, terms, max age per source), cached fetch with sha256, parsers for the
  nflverse schedule (kickoff instants, implied totals), injuries, snap counts, ffopportunity expected points, FantasyPros
  weekly ECR (current + 2021-2024 history), Sleeper projections and The Odds API, and `saveSnapshot`. Offline fixtures in
  `fixtures/ingest/`. Sleeper and The Odds API are blocked from the cloud sandbox: verify those two from Trigger.dev.
- `packages/models` — NFL forecast v1.2 (`docs/MODEL.md` has the evidence): box-score facts, usage projection, rank curve,
  calibration, tiered play rates, `forecastPlayer`, injury persistence (`fitPersistence` / `playProbabilityAhead`: P(play k
  weeks ahead | Q/D/O this week) and, for a player on IR, the fitted return curve by games already missed and the
  designated-for-return tag (`IrReturn`, `irPlayProbabilityAhead`), used by the rest-of-season forecast only; injury-type
  groups (`injuryGroup`, `byInjury`) and expected-usage facts (`expectedUsageFacts`, ffopportunity) were tested and did
  not ship, MODEL.md has the numbers). Studied Oct 13 from Kyle's ATMFL model (`docs/ATMFL-MODEL-REVIEW.md`, MODEL.md →
  "Taking ATMFL's ideas further"): the healthy-player hazard (`hazard.ts`: P(play k ahead | untagged startable), passed
  its Brier gate; **in the live fixture since decision layer v1.4** (Oct 14, `pnpm model:fit --hazard-only` fits it on
  2020-2025 without touching a forecast number) and read by the planner into `PlayerForecast.pPlaySim` /
  `RestOfSeasonPlayer.simPPlay` only: the availability simulation's P(play), never the expectation, the lineup, playoff
  odds or the guardrail, MODEL.md → A → "Depth study"), the RB handcuff share (`handcuff.ts`, in the fixture, applied at
  share 0), the in-season level term (`level.ts`, failed its gate, inert hook `Fitted.level`). `packages/decisions` — lineup optimizer (`optimizeLineup`), K/DEF
  streaming (never once the current starter's game has started, Nov 2 2026), late-scratch swaps, trade grading (`gradeTrade`: each side's best-lineup value over the remaining weeks;
  verdict accept / consider / reject, clearly losing offers rejected, protected players never offered; `proposeTrades`:
  one-for-one ideas that help me and do not hurt them; with a market view, ideas the league would veto are dropped and
  the rest ordered by my gain × P(accept)), the availability-simulated roster value (`rosterValue.ts` + the exact flex
  enumerator `lineupValue.ts`: common random numbers per player-week, `seasonValue(..., { valuation: "simulated" })`;
  **decision layer v1.3**: every trade grade, proposal and stash runs on it, 200 draws, seed
  `${leagueId}|${season}|${week}|${fit.version}`, MODEL.md → A-ii follow-up; **v1.4**: its P(play) for untagged players
  in later weeks is the healthy-player hazard, MODEL.md → A → "Depth study" and its follow-up; `valuation: "expected"`
  is the v1.2 path), market value (`market.ts`: Yahoo's ranks within position on our
  value-over-replacement curve, `pAccept` prior, buy-low / sell-high / veto tags; params `fixtures/models/market-v1.json`).
- **H0, the NBA harness (Nov 19 2026; `packages/backtest/src/nba-h0.ts`, `docs/NBA-MODEL.md` → H0):** `buildNbaDays` empties the team pools at a season change (BUG-099) and scores first games for a team (BUG-145), each sample carrying its `teamGame`; `runPass` reports `bySeason`; `guardHoldout` refuses season 2027 until its one final run; `leagueLineupStudy` (30 rosters of 15 drafted monthly, Fantrax-like eligibility `FANTRAX_ELIGIBILITY`, only players with a game, `pairs`) is the primary lineup metric; `twoWayClusteredSe` / `bandRows` / `bandComparison`; the multiplicity ledger `docs/backtest/ledger.json` with `zBar`. Tools: `pnpm backtest:nba:h0`, `pnpm backtest:nba:d1 [--record]`.
- `packages/backtest` + `pnpm backtest` — walk-forward evaluation vs the consensus-rank baseline (`--models espn --train 2021
  --test 2025` the ESPN second-source study, `docs/ATMFL-MODEL-REVIEW.md` the comparison with Kyle's ATMFL model); `pnpm backtest:injuries`
  the injury-persistence study, `pnpm backtest:ir` the IR return-timing study (both: Brier of P(play) ahead on a held-out
  season; `--train`, `--test`, `--tier deep`), `pnpm backtest:availability` the healthy hazard + handcuff study,
  `pnpm backtest --models level` the level-term study, `pnpm backtest:breakouts` the alert-rule study,
  `pnpm backtest:roster` the roster-value ladder (V0 → V1 hazard → V2 simulation → V3 handcuff, A0 ATMFL replica, on
  synthetic leagues dealt at origin weeks, scored against the lineup the weekly rule would have set; `--v2 shipped
  --against V2 --candidates V2h,V2hn,V2l --bias-rule none` the depth study), `pnpm backtest:roster:merge` (per-season runs
  into one report), `pnpm backtest:roster:rescore` (matched-rate payoff, realized gain by predicted-delta bucket, from the
  `-samples.json`). Raw inputs in `data/raw/`: nflverse `games.csv`,
  `stats_player_week_<season>.csv`, `stats_team_week_<season>.csv`, `injuries_<season>.csv`, `roster_weekly_<season>.csv`
  (GitHub release assets `.../nflverse-data/releases/download/<kind>/<file>`, reachable from the cloud; seasons 2021-2025),
  ffopportunity `ep_weekly_<season>.csv` (`.../ffverse/ffopportunity/releases/download/latest-data/`, optional: the expected-usage
  models in the backtest's list)
  and the FantasyPros history `fp_ecr_weekly_2019_2024.csv` + `fp_ecr_weekly_2025.csv` = DynastyProcess
  `files/db_fpecr.parquet` filtered to `ecr_type == "wp"` by scrape year (pyarrow; the parquet is a real file on the
  repo's master branch, cloned with `GIT_LFS_SKIP_SMUDGE=1 git clone --depth 1 https://github.com/dynastyprocess/data`;
  the loader reads every `fp_ecr_weekly_*.csv`). Any model change must be re-run here before it ships.
- `packages/planner` — `planWeek` (forecasts, optimized lineup under locks, 10k-draw simulation, win probability, K/DEF
  streaming, late-scratch swaps, intents), `recordPlan` (observation log into the ledger), `gradeOffer` / `tradeIdeas`
  (`trades.ts`: `tradeContext` carries the v1.3 valuation and seed; the `trade-ideas` snapshot stores every player's
  `sim` inputs, the weights and the `valuation` block so the Trades page grades identically), `restOfSeason` (per-week forecasts for every rostered player through the last regular-season week: this week's
  injury report and lines, later weeks through the injury-persistence and IR return curves, byes and lines from the
  schedule; trade values are built on it),
  `playoffOdds` (simulated seasons from the league schedule, the standings in the latest import and every team's
  forecasts, then the bracket: P(playing) per playoff week and P(champion); in `plan.playoffs` whenever a schedule is
  given; `playoffWeights` turns it into week weights for the rest-of-season values, so trades, pickups and stashes count
  the playoff weeks by the odds of being there), `valuablePlayers` / `playoffStashes` (`valuable.ts`: a protected
  player, this week's starter or one clearly above the best free agent is "valuable" and his drop always needs Kyle's
  approval, flagged on the intent and enforced by the executor from the latest plan snapshot; stashes are one-for-one
  bench upgrades best first, distinct drops, from 25% playoff odds) and `gradeIncomingOffers` (the offers pending on Yahoo in
  the latest import, graded with `gradeOffer`: a clearly losing one becomes a `trade_respond` reject intent, a clearly
  winning one an accept intent that still needs Kyle's approval, the rest are listed as his call; an offer matching a
  `declinedTrades` note is rejected again without grading; ideas matching a declined or pending note are never proposed;
  in `plan.tradeOffers`, shown on the site's Trades page). `counterfactual.ts` (MODEL.md → C): `collectRecommendations`
  (the planner's pickup and trade rows, the top three trade ideas, held offers; outcomes from the ledger events and later
  roster imports; repeats collapsed), `gradeRecommendations` (added minus dropped actual points per week from the first
  week recommended), `summarize` / `describeRecommendations`, `recordRecommendationGrades` (`recommendations` snapshot,
  once per period; built by `grade-week`, shown on the Scorecard). `week-review.ts`: `collectWeekReview` /
  `describeWeekReview` (the period's plans, every ledger move with Kyle's decision and the platform's answer, the
  graded lineup against the one saved on Yahoo at the last import; `week-review` snapshot from `grade-week`, its Moves
  and Lineup lines in the Tuesday push, the Scorecard's "Week in review"). Intents carry `expected` gains, copied into the
  ledger row's `explanation`, never its payload. `sources.ts` (MODEL.md → E): every plan logs ours / FantasyPros /
  Yahoo per rostered player point in time; `gradeSources` scores them on Tuesday with the pre-registered adoption rule
  (`pnpm sources:seed` builds the ATMFL-era evidence, never counted). `breakouts.ts` (MODEL.md → D): usage-spike and
  vacated-volume alerts with thresholds as data in the fit's `breakouts` block; every rule failed its study (vacated volume
  again on Oct 15 with 2025 added, `docs/backtest/breakouts-2021-2025.json`), so all thresholds are null and nothing fires. `market.ts`: the market view for proposals from `PlanInput.market`.
  `later-rank.ts` (MODEL.md → "The later-week rank"): `laterRanks` (median of 4, ROS, ROS order on the weekly scale);
  the fit's `laterRank: { rule: "ros-order" }` field (in the fixture since Fri Oct 30 2026, Kyle's Week 7 decision) puts
  FantasyPros' rest-of-season order behind the later weeks' mean when `PlanInput.rosEcr` is current, and the guardrail
  then protects a player valuable under either rule; `pnpm backtest:later-rank` / `:decide` and `pnpm later-rank:dry-run`.
  `plan.freeAgents` (the best free agents per position for the site's picker) and `plan.ruleset` (the site checks
  Kyle's own lineup against it); `plan.held` when his lineup holds for the week (`keepHeldLineup`).
  `pnpm plan:week --week N` dry-runs from local files; `pnpm trade grade|ideas|ros --week N` grades an offer, lists
  proposals or prints a roster's rest-of-season values (nothing is sent; Kyle approves every trade send); `pnpm model:fit` rebuilds `fixtures/models/nfl-v1.json`.
- `packages/notify` — signed single-use approval tokens, ntfy and Slack message builders, `composeAlert`, `sendPush`
  (Kyle, Oct 29 2026: every push as a Slack DM in a workspace of his own when `SLACK_BOT_TOKEN` + `SLACK_CHANNEL` are
  set, and the app's phones (step 2), each on its own; throws only when none delivered; the worker's `lib/push.ts`
  `push` is the one way every job sends; **ntfy off since Nov 13 2026** (Kyle: "Turn ntfy off now": ntfy.sh's anonymous
  quota is per IP, Trigger.dev's are shared, and it refused every push Nov 6-12), sent only with `NTFY_ON`, `ntfyOn`,
  SETUP §4-5). **No push means
  not saved** (Kyle, Oct 29 2026, after the Week 8 T-90's Approve never reached the ledger): `@fa/connector-yahoo`
  `outcomePushes` / `moveSummaries` ("Saved on Yahoo: <move>" with its summary, a save that could not be confirmed, a
  move not made; a held move says nothing until it settles) after each pass's moves, from the cloud browser
  (`lib/yahoo-cloud.ts`) and the PC loop (`apps/pc-executor/src/outcomes.ts`, with `NTFY_TOPIC` and the Slack pair in
  the PC's `.env`, SETUP §7); **the lock check** (`lib/lock-check.ts`, `trigger/lock-check.ts` `lineup-lock-check`,
  booked by `daily-planner` via `bookings.ts` `lockCheckBookings` 30 minutes before each T-90's kickoff slot: the slot's
  plan's lineup move by its idempotency key; a push unless it is saved: waiting for Approve with fresh buttons good until
  the lock, approved but unsaved, failed, no plan, or held by an open exception; SETUP §13; Nov 22 2026, Kyle's "Warn
  me right away": the waiting and approved-unsaved pushes say when the PC loop is off (`executorOffLine`: no pass for
  `EXECUTOR_STALE_MINUTES` 20, from the lease's `last_pass_at`; silent with `YAHOO_CLOUD=run`), and a final check 10
  minutes before each lock (`final`, its own key `lock-check-10`) pushes only a lineup still waiting or approved but not
  saved; on the site, every Approve answer (the site, the alert link, the Slack button) adds the same warning when a
  move nothing woke waits for a PC loop that has not run in 20 minutes: `apps/web/lib/wake.ts` `staleExecutorLine`);
  a `plan-and-alert` run held
  by open exceptions pushes (`lib/alerts.ts` `heldPush`); `alert-failed` and `job-missed` never block (`@fa/db` `NEVER_BLOCKS`);
  the Hawks' lineup runs leave out an exception raised on a FODS move's row (audit X-08: `lib/hawks.ts`
  `lineupExceptions` over `@fa/db` `openExceptionsExcept`; it holds the FODS moves only). **The watchdog** (audit BUG-080, Nov 2026;
`lib/watchdog.ts`; since audit R-04, Dec 17 2026, also Gwinnett's booked lineup runs (`gwinnett-lineup` in `WATCHED_RUNS`, its own bookings in its heartbeat) and the baseball feeds (`WATCHED_FEEDS`, one entry a task: `baseball-desk`, `baseball-moves`, `baseball-news`, `baseball-slack`; each heartbeat says when the next run is due, `nextBy`, and whether the run caught a failure, `ok: false`, and told Kyle itself, `told`)): the planner, `plan-and-alert` and `hawks-daily` record a `job-heartbeat` snapshot when they return
(`withHeartbeat`; the planner's lists what it booked and the errors it caught, and a planner run with errors throws so
the platform retries it); `scans-dispatch` checks every 15 minutes for a planner not finished by 5:30 AM PT, a booked
plan run with no heartbeat 30 minutes after its time, or an NBA league in season with no `hawks-league` map in 30 hours,
and raises each as a non-blocking `job-missed` exception with one warning push (closed after three days). **The nightly prune** (Kyle, Dec 2 2026: "Rebuilt copies only"; `lib/prune.ts` `pruneSnapshots`, after the league sweep in `hawks-league`): the only code that deletes a snapshot, and only of the kinds in `PRUNE_KEEP_DAYS` (rebuilt whole each time, read only as the newest: `hawks-league-talk` past 7 days; `hawks-brainstorm`, `hawks-contracts`, `hawks-free-agents`, `hawks-offseason`, `hawks-league-contracts` past 30), never the newest of a kind; a new kind is pruned only by adding it there after checking nothing reads its history. Since the audit of Dec 1 2026 it also checks the bookings any other job recorded (the Hawks plan's own pre-tip run, heartbeat task `hawks-daily-booking`) and a Tuesday with no `grade-week` heartbeat by 8:30 AM PT in the NFL season; and a database outage, which the watchdog cannot see past, is pushed without the database (`lib/push.ts` `pushDirect` / `databaseDown`: the lock check's "could not be checked", the dispatcher's hourly "The database is unreachable"). The
  whole path is `apps/web/test/approve-path.test.ts` (the alert's link through the real `/a/<token>` route, the save,
  the re-read, the push; vitest resolves the site's `@/` imports).
- `apps/worker` — Trigger.dev jobs; every job takes its leagues from the registry (`lib/registry.ts` `loadJobLeagues`:
  leagues.json only for a league the seed has not written yet, or when the database read fails), never from the file
  directly (`apps/pc-executor` still reads `leagues/leagues.json` for its team number and ruleset). (`daily-planner`: books the T-90, Sunday and waiver-evening runs, and with
  `YAHOO_CLOUD` on a cloud roster read 15 minutes before each, keyed on each run's instant; `yahoo-cloud` /
  `yahoo-cloud-dispatch`: the cloud browser over Browserless, probe / read / run, `docs/SETUP.md` §9, the dispatcher's
  decision in `lib/dispatch.ts` (held moves paced by their own retry time); `plan-and-alert`:
  the plan, or with `focus: "waivers"` the pickups-only "claims tonight" alert; a move whose level in force is `auto` is
  submitted by the planner (`lib/auto.ts` `submitAutoMoves`, actor `policy:auto`, the week's older lineups waiting on
  Kyle cancelled) with an information push that warns when the executor has not passed in 20 minutes; `grade-week`: Tuesday scorecard plus a
  `trade-ideas` snapshot with every team's rest-of-season values, the `recommendations` and `breakouts` snapshots, the
  sources tally; `hawks-daily` at level `auto` submits the lineup itself (`autoSubmit`, actor `policy:auto`) and starts
  `hawks-execute-now`; `hawks-grade` (6 AM PT) first expires every Hawks lineup row of a day already over that is still
  open (`expirePastLineups`, actor `policy`, the NFL's `expireOpen` for a day; Nov 30 2026), then grades past days once
  their box scores are in; `hawks-execute` every 15 min and `hawks-execute-now`, started by an Approve tap, one at a time under the
  shared `hawks-executor` limit, a push per settled move (its lineup writer is Fantrax's only: once the registry has the
  Hawks on another platform, each approved lineup ends failed unsent and a non-blocking `lineup-platform` exception
  tells Kyle once, audit X-13): Approve saves right away (Kyle, Oct 23): `hawks-daily` stores a
  single-use Trigger.dev public trigger token per alerted move, `lib/wake.ts` → `@fa/db` `executor_wakeups`, and the
  site's approval routes take it, `apps/web/lib/wake.ts`); `hawks-read` (a read the site asked for, `read_requests`:
  a trade partner from Fantrax → `fantrax-roster` read "trade" + `hawks-team-values` (`hawksTeamValues`, the same
  inputs as the plan's own `ros` and `dynasty`: `loadHawksSources(season, { dynasty: ruleset })` adds three past
  seasons' box parquet, two drafts and last season's birthdates, `hawksDynasty`), or the salaries from FODS → `fods-my-team` (with the ruleset) + `fods-rosters`,
  or **a same-day refresh** (`league-refresh`, build B, Dec 3 2026: the salary read, its failure noted, then
  `sweepHawksLeague` without ESPN's news, then `lib/hawks-refresh.ts` `finishSweep`; maxDuration 12 minutes, under a
  stuck read's 15; a failed one puts its trades back to waiting);
  started by the site with the multi-use token `armReadToken` keeps in `task_tokens`, or by the quarter-hour
  `hawks-execute` pass, or (a refresh) by the hourly `hawks-slack` read; `lib/hawks-reads.ts`) and `hawks-cap` (the salary read nightly at 10:40 PM PT; a FODS sign-in
  failure is a non-blocking `fods-login-required` exception; **once a month** (Kyle, Oct 31 2026: "maybe monthly just
  for your info") the same read loads every team's cap table, `/nba/team/<uuid>/cap-table` with the uuids from the
  League Index cards, the Hawks' own too, into one `fods-cap-tables` snapshot (`readCapTables`: each team's page through
  `parseCapTablePage`, checked Nov 22 2026 on the real pages of Nov 21: one table with Main Roster / Two-Way /
  G-League / Dead Money sections, ten seasons cut down to the $0.1M, each cell's kind by its text colour, a Year Total
  and the page's own check (contract count, first-season total); the slimmed raw page kept only for a page that does
  not check out, `verified` when all do; `rereadCapTables` reads kept pages again (the Nov 21 read's 30); due when no
  read in 30 days loaded five in six pages; a 150 s budget; a page failing is noted per team; the contracts board fits
  the league's going rate on their standard contracts), which then starts **`hawks-league`** (Kyle, Oct 27 2026:
  the league map, nightly; `lib/hawks-league.ts` `sweepHawksLeague`: one Browserless Fantrax session reads the
  standings and all 30 rosters, every team valued by `hawksTeamValues`, `@fa/planner` `nba/league.ts` `leagueMap`
  (timeline by this season's lineup-value rank: top 10 contenders, bottom 10 rebuilders; needs by slot; ages) and
  `leagueIdeas` (up to 2-for-2; +0.5 a game for me across Kyle's window, nothing lost for them across their
  timeline's (`timelineWeights`): contenders × 0.5, the middle × 0.8, rebuilders × 0.9 with this season at 0.5 (Kyle, Nov 5 2026,
  `TIMELINE_FIRST_SEASON`; the brainstorm and the Trades page too), their rising young players at the league's × 0.9
  since Nov 5 2026 (`IdeaOptions.currency`, the brainstorm's and the Trades page's rule); three per team with different targets;
  `ideaSalaryCheck` drops the illegal ones once FODS's salaries are read; the contracts board's sell list first; salary
  weighed since Nov 22 2026, `IdeaOptions.salaryCost`: each season's salary change at the board's going rate, by the
  trade weights, `salaryPerGame` / `mePerGameNet` on each idea, the salaries from `salaryLookup` (My Team, the cap
  tables, `committedSalaries`), front-office.json `trades.salaryCost` "shadow" saving the net-ranked `salaryIdeas`
  beside tonight's, "on" ranking by it; docs/TRADE-BRAINSTORM.md → Salary weighed), one
  `hawks-league` snapshot with the map, the ideas, every team's values and the deadline calendar (since Dec 3 2026, build
  C, `resign`: `resignPlanFor` plans every team's players once a night, mine by the board's cards with the deal's end
  from `salaryLookup` `through` for a player without one, everyone else's walking; `withResign` puts `mine` on the
  ideas', the brainstorm's and the inquiries' counters' assets; a re-sign's salary joins his committed salary in the
  ideas' `salaryCost`; `resign.through` is every player's deal end for the Trades page, `resign.note` in the run's
  text); then **the trade
  brainstorm** from the same reads, `lib/hawks-brainstorm.ts` `buildBrainstorm` → the `hawks-brainstorm` snapshot (my
  contracts' ends from FODS's years, `dealThrough`, other teams' from the cap tables, `BuildContext.through` =
  `salaryLookup`'s, since build D; Fantrax's positions and the map's needs on each team; my picks from FODS with the dynasty pick table; Kyle's reactions from
  `leagues.settings.tradeReactions`, `@fa/db` `recordTradeReaction`); `brainstormDigest` in `hawks-daily`: Monday from
  9 AM PT, once, the top 3 per tag (trade block, apron 2, contenders, and since Nov 5 2026 "our vets for picks": every
  sell), a push to `/l/hawks/brainstorm`). **Other teams' picks**
  (Kyle, Oct 28 2026; `docs/NBA-DYNASTY.md` → "Other teams' picks"): each team's Fantrax picks ride on its values
  (`HawksTeamValues.picks`) and on the map (`LeagueTeamView.picks`: counts, the window value at the round's average slot
  and its rank, the Stepien gaps, a pick as best asset; `pickTimelineNote` beside a pick on the Trades page, never a
  change to the value); the Trades page takes their picks (`getPicks`, Stepien checked on both sides); Kyle's own picks
  on Fantrax are compared with FODS's (`picksCheck`, the Cap tab); the ideas stay player-for-player. **The contracts board**
  (Kyle, Oct 28 2026; `docs/CONTRACTS-BOARD.md`): `@fa/planner` `nba/contracts.ts` (`contractBoard`: each FODS contract's
  type from its colours, its CBA decisions and dates (a first-round rookie-scale option by the commissioner's ruling,
  `rookieOptionDue` on the ruleset's `cap.rookieOptionsDue`: Nov 30 2026, then Oct 25; its calendar day a reminder
  deadline), the real-NBA contract news Fantrax showed for each player (`contract-news.ts`: `contractNewsFromReads`,
  `classifyContractNote`; the card's `nbaNews`, from `archivedFantraxNews` over the archived roster reads, merged with
  ESPN's headline news: `contractNewsFromEspn` on the nightly `espn-athlete-news` read, `readEspnPlayerNews` in the
  league sweep, `fetchJsonsInBrowser` one connection for every player), the call
  against the 2029-30 starter line (keeper / extend / sell
  by the deadline / sell-high / develop), the league's going rate (`goingRate` over every standard contract, FODS's
  Rosters page × the league map; since Dec 22 2026 with `pay`, what the league pays by value in 12 blocks, medians,
  never falling: `leaguePay`, read by `payAt`), next season's books; a deal named in front-office.json
  `offseason.declinedRookieOptions` is read as a rookie deal (`boardKind`: FODS shows a declined rookie option as a
  standard deal ending with a cap hold), so it is never listed for a Dec 31 extension; subpath `nba-contracts`). **Every contract in the league** (Kyle, Nov 30
  2026: "League contracts page"): `@fa/planner` `nba/league-contracts.ts` (`leagueContracts`, subpath
  `nba-league-contracts`): each cap-table contract priced at the board's going rate season by season (worth, surplus
  this season and over the deal's own seasons, options in, holds and QOs out), a display grade by the average surplus a
  season (`GRADE_LINES`, main roster only), names matched on the team then uniquely in the league; per-team sums
  (payroll, dead money now and later, expiring, best and worst) and next summer's free-agent class. The worker's
  `buildLeagueContractsSnapshot` saves `hawks-league-contracts` from the nightly sweep's board rebuild only (about
  270 KB, from cap tables that check out, at least 20); the site's Contracts tab (`/l/hawks/contracts`,
  `lib/league-contracts.ts` filters and sorts from a plain GET form). **The 2027 offseason plan** (Kyle,
  Nov 23 2026; `docs/OFFSEASON-PLANNER.md`): `nba/offseason.ts` (`offseasonPlan`: each contract's 2027-28 status on
  FODS and its call (Kyle's `front-office.json` `offseason.decided` first; options for keepers or when worth it, holds
  re-signed for keepers at their worth and renounced otherwise, QOs for keepers), three scenarios (FODS's books, the plan,
  most room) against this season's lines and lines grown 7% (`grownCap`) with the exceptions by band, the 2027 picks
  slotted by their original team's place today and priced on the league's own rookie scale (`rookieScale`: the newest
  first-round class on every team's cap table), the league's free-agent class (cap holds and QOs on the other teams'
  cap tables, priced at the going rate, fit against the plan's room or the MLE), `roomAfterTrade`; subpath
  `nba-offseason`); `lib/hawks-offseason.ts` (`refreshOffseasonPlan` → the `hawks-offseason` snapshot after each
  contracts board: the salary read and the nightly sweep, once the league map is saved); the site's Cap tab section
  (`components/OffseasonPlan.tsx`), the app's front-office line and each League-tab / Brainstorm idea's 2027-28 line
  (`lib/offseason.ts` `nextSummerLine`, from the idea's `salaryBySeason`). **Summer 2027 in order** (build F, Kyle,
  Dec 5 2026; `docs/OFFSEASON-PLANNER.md` → Summer 2027 in order): `nba/summer.ts` (`summerUses`: contracts taken for
  picks, free agents and Kyle's holds re-signed, graded by the window after salary at the going rate on the brainstorm's
  input, `seasonDeltas` now exported from `nba/brainstorm.ts`; absorbs end by `SUMMER_END_BY` 2028-29, at least
  `SUMMER_MIN_SALARY`, up to `SUMMER_MAX_FIRSTS` picks from the year after this season's draft, Stepien-checked, their
  side even or better; since Dec 5 2026 a fourth kind, **sign-and-trade**, `signAndTradesOf`: each hold signed at the
  re-sign price and sent to the team giving the most picks while coming out even, among teams that take him into their
  room next summer and end below apron #1 on this season's lines; `SummerUse.newSalary` / `partners`; since Dec 8 2026
free agents and re-signs priced as real contracts on the ruleset's `cap.contracts` (`contractFor`: year 1 at the going
rate on next season's value, max / min by tenure, four seasons at 5%, two from 38; `SummerUse.contract`, `most`,
`restricted`), my coming draft's picks on my roster (`me.draftees`), the salary's charge (`SummerCharge`:
`compete` default / `surplus` / `rate`; front-office.json `summer.charge`) and the free-agency plan (`fill`, re-graded
as the roster fills, within the room `SummerInput.room` gives); since Dec 22 2026 the **realism check**
(`SummerUses.realism`): an absorb never takes a player worth the market's line for a first or more on his next two
seasons, nor one a first has bought here (`marketLine`, `realism.stars`), only from a team over `SUMMER_DUMP_LINE`
(the luxury tax line) next season on its committed books (`realism.noReason` otherwise), with firsts only as many as a
team here has paid to move a player (`marketMoves`, `nba/market.ts` `paidToMove`; none so far: seconds only), and none
at all with no league trades read; a free agent's year 1 is the larger of the going rate's line and what the league
pays his value (`payAt` on `GoingRate.pay`, `SummerContract.leaguePay`); the plan's fill skips RFAs
(`SummerFill.restricted`, passed on the Cap tab with the reason)), `nba/offseason.ts` since Dec 8 also the QO calendar
(`qualifyingOfferCalendar`, `qualifyingOffers`), the class's RFAs (`restricted`) and the draft board's picks
(`OffseasonInput.board`), `nba/summer-plan.ts`
  (`summerPlan`: the holds with Kyle's switches (Keep / Renounce / Sign-and-trade; `SummerHoldRow.signAndTrade`, tonight's
  best partner whatever the switch), the steps with payroll and room after each (a `sign-and-trade` step after renounce),
  `renounceDraft`), `nba/summer-dates.ts` (`summerDateOf`, `summerDatePushes`, `summerYear`); the
  worker's `lib/hawks-summer.ts` (`refreshSummerUses` → the `hawks-summer` snapshot in the nightly sweep after the
  brainstorm, `hawksHoldChoices`, `currentSummerPlan` for the Slack read's summer-date push, kind `summer-date`); the
  sweep's `resignPlanFor` takes the hold switches as build C's re-sign choices; the site's Cap tab section
  (`components/SummerPlan.tsx`, `lib/summer.ts` `summerView` / `holdChoicesFor`, the `saveHoldChoice` form →
  `@fa/db` `recordHoldChoice` into `leagues.settings.holdChoices`). **The DPE** (Kyle, Dec 5 2026: "Flag + use once
  approved"): the worker's `lib/hawks-dpe.ts` (`hawksDpeFlags` after each `hawks-daily` plan: `rosterInjuries` from
  `lib/hawks.ts`, `outForSeason` (ESPN's OFS, or a return after the regular season; never a G-League player), half his
  FODS salary, `flagDpes` before the deadline only, a push per player a season (group intel, kind `dpe-flag`, to
  `/l/hawks/cap#dpe`); `hawksDpeInForce` for the sweep's and inquiries' `myBook`); `@fa/db` `recordDpe` / `dpeInForce`
  (`settings.dpes`: flagged, approved, used; `until` the trade deadline, stored by the flag since the site cannot read
  the calendar; the newest 20 kept); the site's `components/DpeCard.tsx` on the Cap tab (the draft application, Approved
  by Memphis / Used / Clear → `cap/actions.ts` `saveDpe`). **The MLE in the books** (`nba/league.ts`): `myFodsBook`
  (the Hawks' `SalaryBook` from FODS's My Team: the MLE `known` only when FODS gives its remaining amount and it is not
  the taxpayer MLE, the G-League budget, the approved DPE), `mleUnread` (any other team: the full MLE, not known),
  `fodsThrough` (a FODS contract's last salaried season); `ideaSalaryCheck` and `brainstormSalaryCheck` give the other
  team `mleUnread` and lead with the exception's condition (`headlineOf`), never the reversal note. That condition is
  data too (audit D-16): `@fa/rules` marks the finding `condition: true`, `conditionOf` puts it on the verdict
  (`SalaryVerdict.condition`, `DeadlineCheck.condition`), and the trade agent's pitches, the deadline targets, the
  counter autopilot's drafts (`CounterDraft.condition`) and the GM session's trade replies carry it into the row
  (`explanation.condition`) and print `conditionLine` above Approve.
  `lib/hawks-contracts.ts`
  (`refreshContractBoard` → the `hawks-contracts` snapshot, in the nightly sweep and after each salary read;
  `contractReminders` at the start of each Hawks plan run: by-hand `contract` rows on the to-do and a push 14 days
  before a deadline, a second push 3 days before, expired after). **Free agents** (Kyle, Oct 28 2026;
  `docs/FREE-AGENTS.md`): `@fa/planner` `nba/free-agents.ts` (`freeAgentLists`: "Help now" by this season's lineup
  points into an open main-roster spot, "Stash for 2029-30" for 25 and under by projected 2029-30 points, 10 each; each
  pick's routes under the CBA (two-way, G-League claim, standard contract) with what is open, the league fee per $1M;
  `draftSigningPost`; subpath `nba-free-agents`); `lib/hawks-free-agents.ts` (`buildFreeAgents` in the nightly sweep:
  Fantrax's pool minus every rostered player, valued by `hawksTeamValues` with the **namesake guard** (Oct 29 2026:
  `@fa/planner` `NameGuard` in `resolveNbaIds` and `dynastyPlayerInputs`: no name match onto an ESPN player a rostered
  one holds, `heldAthletes`, nor, for a player Fantrax shows on no NBA team, onto one ESPN lists on a team; the
  snapshot's `namesakes`), ESPN's rosters standing in only when all 30 rosters were read → `hawks-free-agents`
  snapshot; `freeAgentPush` at each Hawks plan run: a free agent who would start, once per player, never from a list
  built before the guard). **The conference race** (Kyle, Nov 21 2026: "East race" instead of Fantrax's "% Playoffs",
  which is the chance of winning the division): `@fa/planner` `nba/race.ts` (subpath `nba-race`; plain counting, no
  model): `conferenceRace` seeds each conference from Fantrax's standings and `leagues/hawks/alignment.json` (2
  conferences × 3 divisions × 5, by Fantrax id; sources: the CBA Pg. 1, FODS's Rosters page; `parseAlignment` refuses
  any other shape), ties to the division leader then points scored with the head-to-head step marked `provisional`
  (not read, never guessed); zones 1-6 playoff, 7-10 play-in, 11-15 lottery (CBA Pg. 4); games behind the 6th / 10th
  seeds; the lottery tier among the 10 teams outside the play-in (3 worst: 2 balls, no pick lower than 12th; the next
  7: 3 balls; a tie across that line reported `on-the-line`, the CBA silent on it; Pg. 10). On `/app/hawks` as the
  "East race" (`lib/today.ts` `raceGap`, `lotteryLine`); `seededConference` is exported for the finish odds. **The
  finish odds and lottery chances** (Kyle, Nov 30 2026: "Build the playoff-chance model", "Every finish zone", "also
  build it out for lottery chances"; `docs/NBA-FINISH-ODDS.md`, model `nba-finish-v1` from study FO-1b, confirmed
  on fresh periods by FO-1c on Dec 21 2026, fit `fixtures/models/nba-finish-v1.json`): `@fa/planner` `nba/finish-odds.ts` (subpath `nba-finish-odds`):
  `teamPeriodMean` (each day's best legal lineup on P(plays) × points per game, players whose NBA team plays, never IR
  or the minors, summed over a period), `habitRatios` (each manager's actual ÷ M, shrunk n / (n + 4)), `foldPending`
  (folds the period that ended yesterday into the habit totals; a missed night skips it, as the study did),
  `remainingPeriods` (to period 62, Feb 10 2027), `simulateFinish` (20,000 seeded seasons: Normal(μ, c·μ) per period,
  random pairings until Fantrax's schedule is read, the conference seeding, the play-in, the CBA's 37 lottery balls,
  `drawLottery` on the every-pick-drawn reading with the 12th-pick floor, provision `lottery-draw`). The worker's
  `lib/hawks-finish.ts` `refreshFinishOdds` runs in the nightly league sweep after `hawks-league` is saved (no extra
  Browserless: tonight's standings, periods, values and schedule) → `hawks-finish-odds` (every team's zones, seeds,
  #1-pick chance and pick distribution; the Hawks' 2027 firsts; the habit totals and the pending period). The site:
  the **Odds** tab (`/l/hawks/odds`, `lib/finish-odds.ts`) and three tiles under the East race on `/app/hawks`. **In the trade grade**
  (Kyle, Nov 30 2026): the snapshot's `inputs` (standings, every roster, habit ratios, the periods and days left, who plays
  each day, each team's μ) let the Hawks' Trades page play a trade out (`tradeFinishEffect`: the two teams' μ rebuilt from
  their rosters after it, 6,000 seasons each way on one seed) and show both teams' finish and every 2027 first in play
  before → after (`components/HawksTrades.tsx` `LotteryEffect`, `lib/finish-odds.ts` `tradeLotteryView`); beside the
  verdict, never in it. The page's `maxDuration` is 30 s. **On the nightly ideas** (Kyle, Nov 30 2026): the sweep builds the finish odds
  before the ideas; `ideaLotteries` (`finishReplayer`: the no-trade season once, each idea's own on the same 2,000 runs, a
  repeated trade once, a 60 s budget) puts `lottery` on each `LeagueIdea` and on each `BrainstormIdea` (its expected
  version); the League tab and the Brainstorm show it as one line (`lotteryIdeaLine`). The `hawks-league` task's
  `maxDuration` is 600 s. The
  backtest: `@fa/backtest` `nba-finish-odds.ts`, `pnpm backtest:nba:fo1 --study fo1|fo1b|fo1c` on the nightly
  snapshots exported to `data/raw/hawks/`. **The rookie draft board** (Kyle, Dec 6 2026: "Picks now, prospect model
  next"; `docs/DRAFT-BOARD.md`): `simulateFinish` also keeps the whole draft order of every run on a second seeded
  stream (`firstDist` / `secondDist` per team, 30 slots each; and the first round in its bottom-3 runs and its 3-ball runs, `firstDistIfBottomThree` /
  `firstDistIfThreeBalls`), so the old numbers are unchanged; `@fa/planner` `nba/draft-board.ts` (subpath
  `nba-draft-board`, no imports: `buildDraftBoard`, `slotStats`, `rankDraftClass`) prices each pick of the draft the
  Hawks hold on the dynasty slot curve (career years 1-4) and the rookie scale (the newest `hawks-offseason`
  snapshot's `rookieScale`), saved as the finish snapshot's `board`; the site's **Draft** tab (`/l/hawks/draft`). The
  board's `watch` is the college watch list (`docs/PROSPECT-RATING.md`, study B; Kyle: shown at 15 games): `@fa/models`
  `nba/prospect.ts` (`collegeSeasons`, `numberSeasons`, `prospectFeatures`, `prospectScore` with
  `fixtures/models/prospect-rating-v1.json`), `apps/worker` `lib/hawks-prospects.ts` (`refreshWatchList`: this college
  season's sportsdataverse file and the three before it, `SOURCES.sdvMbbPlayerBox`, each read with `@fa/ingest`
  `parquetColumnRows` for only `COLLEGE_BOX_COLUMNS`, the 19 columns `collegeSeasons` uses: the whole files as rows of
  strings, about 1.4 GB a season, OOM-killed `hawks-league` on its 1 GB machine on Dec 6 and 7 2026; the column read
  makes the same list and fits in a 128 MB heap), passed to the sweep as `SweepDeps.watchList` by `hawks-league`; a failed read
  leaves the board without it. The study: `@fa/backtest`
  `prospect.ts`, `pnpm backtest:prospect [--record | --preview <season> --write-fit <file>]`. **The living dynasty plan** (Kyle, Dec 7 2026; `docs/DYNASTY-PLAN.md`): `@fa/planner` `nba/dynasty-plan.ts` (subpath `nba-dynasty-plan`: `dynastyPlan`, `keepsRights`, `planChanges`) builds the road to the compete season from the map, the contracts board, the draft board and the offseason plan (strength by season against the 10th-best team, cap room flat and +7%, the Bird-rights calls, the picks by role, the flip status, a log of what moved); `apps/worker` `lib/hawks-dynasty-plan.ts` (`refreshDynastyPlan`, snapshot `hawks-dynasty-plan`) runs after every offseason plan (the sweep, a trade refresh, a salary read); the site's **Plan** tab (`/l/hawks/plan`). **League talk** (Kyle, Oct 28 2026; `docs/SLACK-INTEL.md`): `@fa/planner`
  `nba/league-talk.ts` (subpath `nba-league-talk`: `parseLeagueTalk`: each Slack post's kind by its channel, the poster's
  team by a unique franchise match or `leagues/hawks/slack.json` `owners` (and `notTeams`, accounts that are no franchise, Nov 5 2026), the players named by full name / a listed
  nickname / a unique last name that is not an everyday word, shopping / wants / needs / offers / listens-on-everyone by
  the sentence, per team over 30 days; each team's deals from the site's feed first (`feedDeals`: WOJ Bombs' fixed
  lines in #woj-bombs and #rostertransactions, kinds `news` / `transaction`: trades from both sides, signings,
  extensions, call-ups, send-downs, two-way, IR, G-League signings; a request superseded by its approval), then the
  agents' finalized-deal posts by franchise name or owner tag (`<@U…>` → the owner's team; one the feed lists within 3
  days is counted once), then an owner's own call-up post; `aboutTeamIds` on each post that records a deal; the tags
  shown as "@<display name>" (Nov 22 2026); `rankIdeasByTalk`: a team shopping a player we would get first; `talkPushes`: a
  new post naming a target or a need a sell fills, once per post; `draftSlackReply`). **Trade offers** (Kyle, Nov 25
  2026; docs/SLACK-INTEL.md → Trade offers): `nba/trade-offers.ts` (subpath `nba-trade-offers`: `detectTradeOffers`,
  another owner's DM or a public post naming a Hawks player that puts something of Kyle's against something of the
  poster's; `readOffer`, names on the two rosters only (full / nickname, a last or first name unique on them, a
  one-letter slip in a 6+ letter word), sides by roster, picks on the side's Fantrax list when one fits, versions from
  dash / "Or" lines and "(or X)" / "X or Y" (at most 6, `capped`), timing notes, unresolved names never guessed;
  `repliesTo` / `replyTo`, Kyle's later posts in the same DM or thread up to the next offer there; `offersInOrder`, open first; `offerContracts`, each player's
  first FODS contract by name; `offerPush` / `offerPath`); `lib/hawks-offers.ts` (`withOffers`: the offers on the
  rebuilt talk, contracts from My Team / their cap table (kept pages read again) / the Rosters page; `offerPushFor`;
  `offerLotteryLines`, the first version's lottery effect from the latest `hawks-finish-odds` (`tradeFinishEffect`,
  `lotteryAlertLines`), Kyle, Nov 30 2026); `readOffer` also returns the one-sided readings (`oneSided`), and takes a
  lower-case first name right after an asking phrase. **Trade inquiries** (Kyle, Dec 1 2026; docs/SLACK-INTEL.md →
  Trade inquiries): `nba/trade-inquiries.ts` (subpath `nba-trade-inquiries`: `detectInquiries`, an owner's DM naming
  Hawks players with nothing of theirs, asking, plus their players named after it in the DM within a day; `inquiryPush`,
  `counterPath`, `counterLine`, `leadCounter`, `draftInquiryReply`); `nba/brainstorm.ts` `inquiryCounters` (the sell
  engine's ask / expected / walk-away for one player with one team, `sellReturns` / `sellCandidates` shared with the
  nightly sell; else `bestForYou` within `BEST_FOR_YOU_SLACK`; `theirs` as named, kept when illegal);
  `lib/hawks-brainstorm.ts` `brainstormInput` (split from `buildBrainstorm`, values as the sweep's or the snapshot's);
  `lib/hawks-inquiries.ts` (`inquiriesIn`, `inquiryInput` from the stored reads, `inquiryPushes` with the lead counter's
  lottery effect via `ideaLotteries` and the contracts board's call); **the open offers list** (build E, Kyle, Dec 3
  2026; docs/SLACK-INTEL.md → Open offers): `nba/open-offers.ts` (subpath `nba-open-offers`: `detectSentOffers`, Kyle's
  own offers in his DMs and group DMs read by `readOffer` with `writer: "hawks"` (a group DM's offer is the one team's
  it reads on among the chat's teams, `groupDmTeams`: `TalkPost.withTeamIds` from the `mpdm-` name's handles plus its
  posters; ties go to the team whose players it names, then the one it addresses; still two, left out) (only the owner words turn round: "one of
  your 2nd rounders" is theirs; the owners' first names from their Slack names are never first names), each with the
  other team's `answers`; `offerThreads`, one row per DM / group DM / channel thread with an offer either way, its
  offers oldest first and its newest post; `offerRows`, the status (`open`, `done` / `dead` while Kyle's close names the
  newest offer, `quiet` after `OFFER_QUIET_DAYS` = 7 with no post), whose move, and the conflicts (a Hawks player or pick
  in the newest offer of two open rows with different teams); `conflictLines`, `offerSummary`, `offerReplyPush`);
  `withOffers` also returns `sent` and `threads` (contracts on both); `readSlack` stores them on the talk (`sent`,
  `offerThreads`) and, from `replyGroups` with Kyle's closes (`offerCloses`, `leagues.settings.offerCloses`), pushes once
  per conversation another team has answered in with a conflict (`offerReplyPush`, kind `trade-offer`, at most
  `MAX_REPLY_PUSHES` = 3 a read, the rest pending), or adds the conflict lines to that post's offer or inquiry push;
  **every DM read** (Kyle, Dec 3 2026: "any dm that is sent to me should be read and analyzed"; "Push + chat", "All but
  acks"; docs/SLACK-INTEL.md → Every DM): `nba/dm-reads.ts` (subpath `nba-dm-reads`: `isAck`, `dmGroups` per
  conversation and poster, `substantive` (an ack right after Kyle's question or offer counts), `dmPush` (the messages,
  asking or not, the open trade talk and its conflicts, Kyle's players with the board's call (`boardCall`, exported from
  `lib/hawks-inquiries.ts`), the others, League talk's `talkNewsLines`, an agent's money or years, the open
  commissioner questions by `QUESTION_WORDS`)); `readSlack` pushes the rest of a read's new DMs after the offers,
  inquiries and answers (kind `hawks-dm`, at most `MAX_DM_PUSHES` = 5 a read, every post of a group pending when not
  sent), folds a poster's other new messages into his offer's or inquiry's push, no longer pushes a DM as League talk,
  pushes a DM offer Kyle has answered with his answer quoted (`offerPush`), and counts pushes, not posts, in its note;
  `lib/hawks-slack.ts` (`readSlack`:
  the `hawks-slack` schedule hourly 6 AM-11 PM PT, straight from Trigger.dev (Slack's API with its token is not a
  scrape), `slack-messages` snapshots (90-day backfill first, no pushes then), `hawks-league-talk` (with `offers`),
  `hawks-talk-pushed`; one push per new offer post (kind `trade-offer`, at most 3 a run beside League talk's 3, never
  also as League talk, never when Kyle has answered a public one or it is over a day old); `inquiries` on the talk and one push
  per new inquiry, answered or not, and per later post naming their players (kind `trade-offer`, at most 3 a read, the
  rest pending for the next; never also as League talk, never over a day old);
  `slackReadFailed`: a refused or missing token is a non-blocking `slack-login-required` exception + one push, resolved
  by the next good read); the nightly sweep ranks its ideas by the latest talk (`talkNote`). **The same-day refresh**
  (Kyle, Dec 3 2026, build B: "Button + auto on trades", "2 a day", "Only if it touches my offers"; `lib/hawks-refresh.ts`,
  docs/SLACK-INTEL.md → Trades in the feed): after each hourly read, `autoRefresh` takes the site's feed trades
  (`feedTrades` over the talk's `deals` of type `trade`, whose `sent` names each side's players) into one `hawks-refresh`
  snapshot (a row per change, under an advisory lock; pruned after 7 days) and `planAutoRefresh` asks for a
  `league-refresh` read: all trades `seen` on its first read; none in the hour before Kyle's first tip-off (the newest
  `hawks-plan`'s tip-offs), from 10:30 PM (the nightly read), or while one is asked for; at most `MAX_AUTO_REFRESHES` = 2
  a Pacific day, the rest `capped` (pushed at once when they touch an offer); `finishSweep` after a refresh's sweep and
  the nightly one checks each covered trade on the new rosters (`reflectedOn`: a sent player still on the sending team
  means Fantrax lags; one more refresh, `MAX_REFRESH_ATTEMPTS` = 2) and `refreshPushes` pushes once (kind
  `hawks-trade-refresh`) a trade with a team in an open row of the open offers list, never Kyle's own. The site's
  Trades page has the card (`LeagueRefresh`: the button, today's count, the last five trades). **Offers that close
  themselves** (Kyle, Dec 3 2026: "Mine + others' trades", "Push if not my trade"; docs/SLACK-INTEL.md → Offers that
  close themselves): in the same step, before the pushes, `planFeedCloses` runs `@fa/planner` `feedCloses` once per
  feed trade (marked `offers` in the state): Kyle's trade closes its partner's row Done and every other open row naming
  a player who moved Dead, another team's trade such a row Dead (only when every version of the row's newest offer
  names a moved player, and the player was sent by Kyle's team or the row's: audit B-50; a row is keyed by its
  conversation and, outside a DM, its team, and a close matches on both: B-48); `recordOfferClose` (actor `auto:feed-trade`, the trade
  in `note`) records them after the lock; `feedClosePush` pushes once for another team's trade (none for his own or a
  trade seen before build B's first read), and the trade's refresh push does not follow. **The fee after a trade**
  (Kyle, Dec 3 2026: "Fee after a trade", "Trade + FODS", "Push + 12h-left nudge"; ruleset provision
  `fee-increase-payment`; `@fa/planner` `nba/fee-due.ts`, subpath `nba-fee-due`; `lib/hawks-fees.ts`): after the
  refresh step each hourly read runs `tradeFeeDues`: each of Kyle's feed trades whose 48 hours (CBA Pg. 6 (B)) have not
  run out goes through `tradeFees` (his payroll from FODS's count at the read before it, `fodsPayroll`: the luxury-tax
  line less FODS's space to it, not the unit's total; his earlier trades since that read chained on; each side's
  players priced from the newest `fods-rosters` and `fods-my-team`, a G-League contract $0, an unknown name $0 and
  named; the fee per tier by `taxBill`), and one that adds fee FODS shows unpaid becomes a by-hand `contract` row
  (payload `{ fee: "trade:<post>" }`, explanation `{ summary, todo, fee }`, alerted: the to-do's Done / Skip). After
  each FODS salary read (`capRead`), `fodsFeeCheck` confirms every open fee row FODS now shows paid (`feePaid`: Need
  Billing NO, or Paid Up To covering the payroll after; `platformRef` the read) and records a rise since the read
  before with no trade of Kyle's in the feed between (`fodsRise`, key `fods:<read>`, no deadline). `sendFeePushes` (kind
  `hawks-fee`, `FEE_NOTICE`: the decisions group, which rings; filed as a reminder, inbox only by default, the first two
  fees of Dec 3-4 never rang, fixed Dec 4) pushes each new row once (notes `fee push due` / `fee pushed`, noted only once
  delivered) and nudges once 12 hours or less before a trade's deadline (`fee nudge pushed`); several in one push.
  `contractReminders`' deadline pushes take their deadline's rows only (a fee row can share the day). The Cap tab's
  "Paid up to" line counts unpaid on FODS's count too. **The payroll on FODS's count** (Kyle, Dec 3 2026: "Payroll
  fix"): every reader of the Hawks' payroll this season takes `fodsPayroll` (FODS's space to the lines, the League Index
  card's figure), never My Team's 15-man unit total (`page.payroll`, which can read higher: $204,908,100 against
  $201,578,270 on Wed Dec 2): the web's `capView` (the Cap tab's sheet, its waiver rows and "Paid up to"; `unitTotal`
  when the unit's total differs, shown under the payroll), `capSummary` (the app), the trade checker's side and the
  first season of its fee table (later seasons stay the unit's season totals), and the worker's `myBook` in
  `hawks-league.ts` (the ideas' salary check) and `hawks-inquiries.ts`, and `rosterState` (the free agents' fee per $1M
  and tax room). The unit total stands in only when FODS showed no space. **NFL custom scans** (Kyle,
  Oct 29 2026; docs/DASHBOARD.md step 6): `@fa/db` `scans.ts` (`scans` / `scan_hits`, migration 0008: kind, schedule,
  threshold, on/off; a finding unique per scan and key, pushed once, on the to-do until cleared), `@fa/planner`
  `scans.ts` (subpath `scans`: `dueSlot` / `nextSlot` in Pacific time, `evaluateScan`: starter in trouble, waiver gem
  (the plan's `rosterValues` / `rosWeeksEquivalent`), trade watch, matchup check; `scanPush`), `lib/scans.ts` +
  `trigger/scans.ts` (`scans-dispatch` every 15 min on micro, `scans-run`: one plan per league from the latest roster
  read, no Yahoo visit, nothing in the ledger, an ntfy push per scan); `push-test` (Kyle, Oct 29 2026: a test push started by hand from Trigger.dev, no schedule;
  ntfy + a Slack DM whose button only exercises the signature check, `lib/push-test.ts`, SETUP §5 step 6); `apps/web` — Next.js site, phone first, the Nov 21 redesign's look
  (`docs/REDESIGN.md`; `app/globals.css` tokens: dark always, navy ground, one volt accent for go, amber warn, red bad,
  Archivo italic headings and numbers, Inter text; the step-1 broadcast pieces: band, ticker, scorebug, tiles; step 5:
  never wider than the screen, the root clips sideways overflow, sizes scale with `clamp`, the team pages in two columns
  from 900px). Home = the to-do across
  leagues on top (Kyle, Oct 22: `lib/todo.ts` `buildTodo`: open exceptions, moves waiting for Approve, by-hand moves, the scans' findings with Clear;
  below, approved moves waiting for an executor and failures of the last 48 h) and a card per league below. Every page
  of a league lives under `/l/<league>/` (This week, Lineup, Matchup, Trades, Scorecard, Activity, Settings), every
  query filtered by league (`lib/data.ts`); NFL and NBA variants per page. A FODS read's cap checks (the Trades
  checker, the Cap tab, the Today page) run on `lib/rulesets.ts` `capRuleset`: the Hawks ruleset deployed with the
  site (bundled from `leagues/hawks/ruleset.v1.json`) when the read's stored one is the same league and cap season, else
  the stored one, so a rule reaches the site with its deploy, not the next FODS read (Dec 5 2026: PR #197's rules were
  missing until the nightly read). The strip on every page
  (`lib/freshness.ts`): each league's latest roster read / plan and, for Yahoo leagues, the executor from the lease's
  `last_pass_at` (online within 12 min, late, not seen). **Act from the site (BUILD-QUEUE item 4, Oct 27):** every
  move waiting on Kyle has Approve / Reject or Done / Skip on the to-do (`components/DecisionButtons.tsx` →
  `app/actions.ts` `decideMove` → `lib/decide.ts` `decideFromSite`; **every site button posts to the fixed `/api/act/<name>`**
  (Kyle, Nov 5 2026: "Buttons that survive a deploy": `lib/act.ts` `runFormAction`, `lib/act-registry.ts`
  `FORM_ACTIONS`; a server action's id changes with each build, so a page opened before a deploy used to post into
  nothing; the route runs the same action, follows its redirect as a 303, refuses another site's post; a signed-out
  tap goes to the sign-in page with a GET and back to its page, `lib/sign-in.ts`; only the sign-in stays a server action): `applyDecision` with actor `kyle:site`, which the
  executors count as Kyle's own approval, then `wakeExecutors`; the answer comes back as a flash, `lib/flash.ts`, and
  the page goes to the section the redirect names, `#summer`, `#dpe`, `#offers`: `components/ScrollToHash.tsx` in
  `Flash`, since the page streams in after the browser's own jump, Dec 5 2026); each
  move has a history page `/l/<league>/activity/<id>` (every ledger step, who took it, the note; a confirmed waiver
  claim reads pending / won / lost from the roster imports, `lib/claims.ts` over `@fa/connector-manual/roster-check`
  `waiverClaimOutcome`, the scorecard's own reading). **A Done Kyle tapped by mistake can be undone for 24 hours**
  (audit Dec 22 2026 U-08; his card that day, "Undo for 24 hours"): the Done's answer carries an Undo button
  (`components/Flash.tsx`, the `undo` the redirect names) and the move's page an Undo Done until the day is up
  (`UndoDoneButton`, `@fa/db` `undoDoneUntil`); both post to `undoDoneMove` → `lib/decide.ts` `undoDoneFromSite` →
  `@fa/db` `undoDone`, which takes only Kyle's own Done (`isKyleActor`) within `UNDO_DONE_HOURS` back to `alerted`, so
  the card is on the to-do again and the planner and the site treat the move as not made (`reported_done → alerted`
  in `ACTION_TRANSITIONS` and in the database, migration 0023); the 7-day by-hand clock still runs from the card's first
  alert. The link's and Slack's Done answers end with `DONE_UNDO_HINT`. **An Approve of a move that cannot be taken
  back asks twice** (audit Dec 22 2026 U-09; his card Dec 24 2026, "Add a second tap"): for the types in `@fa/core`
  `SECOND_TAP_TYPES` (`trade_propose`, `trade_respond`, `league_message`, `gleague_bid`, `fa_bid`, `fa_offer`,
  `gleague_drop`, `drop`, `add_drop`: a message sent as Kyle, a bid, an offer, a drop) the site's Approve opens
  "Yes, send it" (`DecisionButtons` with the row's `type`, a `<details>` whose own button posts `confirm=yes`), and
  `decideFromSite` refuses an Approve without it (`SECOND_TAP_MISSING`, the move keeps waiting), so a page opened
  before the deploy cannot send one in one tap; the alert link's page says "This can't be taken back once it goes
  out." and its button reads "Yes, send it"; Slack's Approve carries Slack's own confirm dialog (`SECOND_TAP`, set
  when the push is built, so a push sent before the deploy keeps one tap until it expires) and ntfy's Approve opens the
  link's page instead of posting. Lineups, IR and roster moves, `two_way`, `tender`, `restructure`, `add`,
  `waiver_claim`, `contract` and `draft_pick` stay one tap; Reject, Done, Skip and Cancel never ask twice. Settings edits the registry's site-editable keys (name, team
  names, waiver alert; `updateRegistry`, actor `kyle:site`), the automation level per move type (`saveLadder` →
  `@fa/db` `updateLadder`: up to Approve, an `auto` level may be lowered, never set, Kyle Oct 27; a type set here leaves
  the after-first-save block; the types are the league's own, `ladderTypesFor` its sport, the list the page shows:
  the NFL six, the Hawks' lineups, Gwinnett's `fa_bid` / `tender` / `restructure`, audit B-07), pause / unpause (the whole league or one move type), for NFL leagues the Scans section
  (add / on-off / delete, `addScan` / `changeScan`, `lib/scan-form.ts`), and for NFL leagues the
  preferences (`savePreferences` → `updatePreferences`: protected players ticked from my roster in the newest roster
  read, hidden pickup positions, the two margins, declined / pending trade notes); mode, rules and schedule stay
  file-only. **The app's team pages (Kyle, Nov 21 2026; NOTIFICATIONS-APP.md → Step 4):** `/app` redirects to the first
  team's tab, `/app/<league>` is a team's page (`app/app/[league]/layout.tsx`: the band in the team's color,
  `lib/today.ts` `teamColor`, with MENU back to the site, whose top bar hides there; a skewed tab per league, the Hawks
  first by `tabOrder`, then Inbox with the needs-you count; the manifest's start page and the top bar's Today link).
  Read-only, from the snapshots the league pages read, laid out as the redesign's mockups (the live-desk ticker, the
  needs-you strip, A's front office, the scorebug): the Hawks' cap (`capSummary`, `millions`: FODS's own count of the payroll against
  the CBA's lines, flagged stale after two days), the contracts board's bar (`callSegments`), the next two deadlines as
  countdowns and the night's top open trade idea, which opens the Trades page with it loaded (Kyle: "when i click on
  trade ideas i want that to open up the trade page"); today's matchup, lineup row (`lineupState`) and starters with tip-off
  in PT; my players on ESPN's injury list (`myInjuries`, by ESPN id only) and the Slack talk naming my team or players
  (`talkForMe`, else the newest trade-block / deal / announcement posts); the standings around mine (`standingsAround`;
  Fantrax's "% Playoffs" is left out: it is the chance of winning the division, see `parseStandings`). HypeSeason: the trade deadline and open ideas,
  the week's matchup, lineup row and starters (a plan over two days old is flagged), the roster's injury statuses, the
  playoff and title odds. Global pages: Activity (every league), Exceptions, System; the old `/team`, `/hawks`, `/matchup`, `/trades`
  (query kept), `/scorecard` redirect to the league pages. Approval links (`/a/<token>`), Slack endpoint; the Trades
  page grades any offer from the latest snapshot with `gradeTrade`, no live data on Vercel; **the trade center (item 7,
  Oct 27)**: every idea of the week (all, Kyle's choice) with filters team / position / shape / they gain +1/week
  (`lib/trade-center.ts`), 👍 → a `trade_propose` row of Kyle's own (`likeIdea`, actor `kyle:site`) plus a pending trade
  note, 👎 → a declined note (`dislikeIdea`), Accept / Reject on each offer pending on Yahoo → a `trade_respond` row
  (`answerOffer`); while a trade type is off the ladder the row waits `alerted` (by hand: Done / Skip), on Approve
  otherwise (`tradeWaitStatus`; never auto), so nothing reaches `submitted` without Kyle's Approve; ideas liked or
  declined since the snapshot are hidden by the planner's own note rule (`@fa/planner/trade-notes` `matchesNote`, over
  `@fa/players/names`); "Proposals and replies" lists every trade row with how it ended (`tradeOutcome`: a later
  roster import shows it went through). Server actions in `app/l/[league]/trades/actions.ts` re-find the idea or
  offer in the latest snapshot, never trusting the form's players. **Your own moves (item 8, Oct 27)**, NFL only (no
  Hawks editor, Kyle's choice): the Lineup page's "Set my lineup" (`lib/own-moves.ts` `setOwnLineup`: `@fa/rules`
  `validateLineup` refuses an illegal lineup before anything is recorded; the plan's slots, locks and rules are read
  again on the server, `lineup/actions.ts`) and "Add / drop" (`ownPickup`, from `plan.freeAgents`), and the Trades
  grade box's "Propose it" (`ownTradeProposal`). Kyle's tap is his approval: a type the ladder lets an executor run
  goes straight to `submitted` (actor `kyle:site`), a type off it waits by hand (`alerted`), a drop of a player the
  plan marks valuable waits for one more Approve, a protected player is refused (`ownMoveStatus`). His lineup holds for
  its week: `@fa/db` `heldLineup` → `PlanInput.heldLineup` → the planner's `keepHeldLineup` swaps out only a starter
  ruled out (P(play) 0, a bye, out, gone from the roster) and notes what its own best would add; it is built on Yahoo's
  lineup (audit BUG-029): a locked player stays where Yahoo has him (his held slot refilled from the bench, else Yahoo's
  own lineup), and a roster read newer than the site lineup keeps Kyle's later Yahoo edits. Hawks (Oct 27, BUILD-QUEUE
  items 5 and 6): the Cap tab (`/l/hawks/cap`: payroll against the lines, the fee by tier, the contracts board
  (`components/ContractsBoard.tsx`, Oct 28), contracts by season, picks, a Read from FODS button) and the NBA Trades page (`components/HawksTrades.tsx`; at its top since Dec 3 2026 the **open offers list**,
  `OpenOffers` over `lib/open-offers.ts` `rowsOf` (the talk's `offers`, `sent`, `offerThreads` and Kyle's closes): a row
  per conversation, whose move, the conflicts, a link to each grade, Done / Dead / Reopen posting to
  `trades/actions.ts` `closeOfferAction` → `closeOfferRow`, which finds the conversation again in the latest talk; the
  old offers list only until the worker has stored conversations; after the grade, **the buyer screen** (build D, Dec 3
  2026, `Buyers`: the `hawks-brainstorm` snapshot's `buyers` field alone, a player picker `?sell=<id>#buyers`, a row per
  team in the snapshot's order, each deal linked by `counterPath`); then pick a team, read it from Fantrax with
  `components/ReadButton.tsx` → `app/actions.ts` `requestHawksRead` → `lib/reads.ts` `askRead`, give / get / my
  picks, then `lib/hawks-trade.ts` `gradeHawksTrade`: the verdict is `gradeNbaDynastyTrade` (five seasons, Oct 28)
  when the plan and the partner's read carry dynasty values, `gradeNbaTrade` (this season) beside it, both through
  `@fa/planner/nba-trade` and equal to `pnpm hawks:trade` on the same inputs; their side, when tonight's league map
  gives their timeline, counts as the brainstorm counts it (Kyle, Nov 5 2026: `gradeNbaDynastyTrade` `theirs`: their
  timeline's window, their picks and rising young players at the league's ×0.9; the CLI, with no map, counts it by
  Kyle's weights); contracts and the league fee by season
  as facts; `checkTradeSalary` on FODS's salaries matched by name, never guessed; **salary kept** (Dec 3 2026, build A:
  `keep` / `theyKeep`, the page's "I keep" / "They keep" fields, `?keep=<id>&keepm=<$M>` and `tkeep` / `tkeepm`) goes
  into the check and, when the check counts it, into this season's fee row and books (`ContractFact.kept`); each
  side's two readings on their own lines, the Hawks' fee before and after, and "Least salary to keep" (`LeastToKeep`)
  with a link that grades the trade with it kept; **re-sign or walk** (Dec 3 2026, build C: `HawksTradeInput.resign`
  from the contracts board's cards and rate and tonight's `resign.through`; `resignFacts`: my card, else my FODS
  contract, else tonight's deal end; theirs from their cap table, else tonight's) counts my side with `mine`, and
  `HawksTradeResult.resign` gives one line per traded player whose deal ends inside the window (`ResignLines`: how he
  counts and why, the grade had he gone the other way, what a re-sign costs a season, a link switching him,
  `?rs=<id>:r|w`; a * in the player table marks a season counted differently); **the trade rules of Dec 5 2026**
  (`HawksTradeInput.cash` / `theirCash`, `?cash=` / `tcash=` in dollars; `signAndTrade` / `theySignAndTrade`, `?st=<id>&stm=<$M>`
  / `tst` / `tstm`, the new contract's first year; `dpe`, the approved one from `dpeInForce`; the Hawks' MLE and G-League
  budget from `myFodsBook`, the other team's MLE `mleUnread`; a partner's deal ends from the cap tables, `dealThrough`);
  the fee table stays FODS's facts; a partner's values come from tonight's
  league map when it is newer than his own read; **a Slack offer** (Nov 25 2026, `?offer=<id>`: the talk's `offers`
  read as one jsonb field, `lib/data.ts` `latestSnapshotField`): Kyle's replies first (latest on top) when he answered, the post, its
  versions as links, notes and what is unmatched, every offer listed open first (`OfferBlock`, `OfferList`); their
  contracts from the offer's cap-table rows before the Rosters page (`HawksTradeInput.them.capTable`,
  `offerCapTable`), so the fee table covers every season; under the grade `Contracts` (every season, FODS's marks, the
  source; every pick with its original team), `Books` (`booksBySeason`: in less out, holds renounceable and never
  counted, unknown never $0) and the Red Team (`redTeamCase`: templates over the page's numbers); League talk links an
  offer post to it). **The League tab** (`/l/hawks/league`, Oct 27): the deadlines
  (`leagues/hawks/calendar.json`, CBA-cited; `@fa/planner/nba-calendar`; `pnpm hawks:deadlines` at a session's start),
  the trade ideas with filters team / timeline / shape / gives (`fgive`: a player, or one the contracts board marks to
  sell; a `sells` tag) (`lib/hawks-league.ts`): 👍 → Operations' draft, a by-hand
  `trade_propose` row (`alerted`, Done / Skip) carrying the WordPress post (`draftTradePost`) that Kyle edits and posts
  himself, 👎 → a declined note by names; the free agents (`components/FreeAgents.tsx`, `lib/free-agents.ts`: both
  lists, every route, 👍 with a route picker → a by-hand `contract` row with the drafted post); **League talk**
  (`components/LeagueTalk.tsx`, `lib/league-talk.ts`: the teams heard from on Slack (a post or a deal) with what they
  say and their three newest deals in a line each (`dealText`), the posts with
  their tags and a link into Slack, the Trade Desk's best open idea per post with 👍 → `likeTalkPost`: a by-hand
  `trade_propose` row carrying the Slack reply (`slackDraft`) and the WordPress post, which Kyle sends and posts himself;
  the map's "Says" column; "they are shopping X" on the ideas); the drafted posts (with the Slack message when one was
  drafted); the map of all 30 teams. **The Brainstorm tab** (`/l/hawks/brainstorm`, Kyle Oct 31 2026; `lib/brainstorm.ts`):
  Kyle's rules, the best per tag, every idea's three versions with the salary check, the Red Team and the GM, a
  "Grade" link to the Trades page per version, 👍 per version → `likeBrainstormVersion` (a by-hand `trade_propose` row
  with the WordPress post and the Slack message, withheld salary in both, plus an "up" reaction), 👎 with one reason
  (and the player for *wrong player*) → `reactToBrainstorm`; server actions re-find the version in the latest snapshot. Setup steps in `docs/SETUP.md`. `@fa/db` subpaths: `@fa/db/testing` (PGlite) and
  `@fa/db/migrate` keep filesystem code out of the web bundle. `openMemoryDb` (`@fa/db/testing`) gives each call a fresh,
  isolated database loaded from one migrated data directory per test process (about 0.3 s, not a new initdb and every
  migration each time; Nov 22 2026, CI's minutes).
- **The inbox (notifications step 1, Kyle Nov 5 2026; `docs/NOTIFICATIONS-APP.md`):** every push is recorded before it
  is sent (`@fa/db` `notifications.ts`, migration 0009: `deliverNotice`), then rings, waits out the quiet hours (11 PM-7 AM
  PT, anything due before 7 AM excepted: a decision, a lock warning) or stays in the inbox, by the league's switch for its group (decision,
  warning, outcome, intel ring by default; reminder and report inbox only; `settings.notify.groups`, Settings →
  Notifications); the worker's `push(db, notice, message)` is the only way a job sends (the PC executor's outcomes go
  through `deliverNotice` too), `releaseHeld` sends what was held (the `notify-release` task `daily-planner` books for
  7 AM, and `scans-dispatch`'s sweep); the site's `/inbox` (All and per-league tabs) and `/n/<id>`. Recording never stops
  a push. **Step 2, the home-screen app** (Nov 5 2026): the site's manifest (start `/inbox`), `public/sw.js`, `/devices`
  ("Phone notifications": sign this iPhone up, the phones, a test push), `@fa/db` `push-subscriptions.ts` (migration
  0010) and `@fa/notify` `webpush.ts` (`web-push`, an `app` channel beside ntfy and Slack, the badge = what waits on
  Kyle); the keys by one rule on both sides (`vapidKeysFrom`): `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` when both are
  set, otherwise the pair derived from APPROVAL_SECRET (`vapidFromSecret`, HKDF-SHA256 with its own label; Nov 21
  2026), so the app channel is live once a phone signs up (SETUP §14).
- `packages/db` — Drizzle schema (`src/schema.ts`), SQL migrations (`drizzle/`), the league registry (`src/registry.ts`,
  the `leagues.registry` column: mode, my team, ruleset and fit paths, team names, schedule, waiver alert; `seedRegistry`
  writes it from `leagues/leagues.json` on `pnpm db:seed`, the file winning for every key the site cannot edit and the
  site's team names / waiver alert (and its levels and preferences) kept unless `--registry-from-file`; `readRegistry`, `updateRegistry` for the site),
  read requests and task tokens (`src/read-requests.ts`: `requestRead` deduped while open, `claimReadRequest` once,
  `finishReadRequest`, `stalePendingReads`, `failStuckReads`, `saveTaskToken` / `validTaskToken`; migration 0007),
  executor lease (`src/leases.ts`: one executor per league at a time, database clock; `last_pass_at` = the latest
  pass's start, the site's "executor last seen") and the sealed browser session (`src/browser-sessions.ts`), the ladder in
  force (`src/automation.ts`: a league's `automationAfterFirstSave` levels on top of `automation` once `firstLineupSave`,
  an executor's `submitted` → `confirmed` lineup, exists; `settingsInForce`, read by the alerts, the Yahoo executor and
  the site's Settings page; nothing is written when it opens), the site's settings edits (`src/site-settings.ts`:
  `updateLadder`, `updatePreferences`, `activePauses`, `recordOfferClose` (Done / Dead / Reopen on the Hawks' open
  offers list, `settings.offerCloses`, the newest 200 kept), `recordHoldChoice` / `holdChoicesOf` (Keep / Renounce /
  Sign-and-trade / Board's call on a Hawks cap hold, build F: `settings.holdChoices`, one record per player, the newest
  60 kept), `recordDpe` / `dpeInForce` (the Hawks' Disabled Player Exceptions, `settings.dpes`, Dec 5 2026); each edit recorded in `settings.siteEdits`, which `applyAutomation`
  and `applyPreferences` keep on `pnpm db:seed` unless `--registry-from-file`, Kyle Oct 27), action ledger (`src/ledger.ts`: idempotent
  `recordIntent`, guarded `transition`, `applyDecision` for alert taps via `@fa/core` `APPROVAL_TRANSITIONS`, `expireOpen`
  after a week is graded, pauses), owner preferences (`src/preferences.ts`: `resolvePreferences` /
  `applyPreferences` write `leagues/leagues.json` → `preferences` into `leagues.settings` on `pnpm db:seed`: protected
  players by canonical id, hidden pickup positions, declined/pending trade notes, the valuable and stash margins), PGlite
  in-memory db for tests,
  postgres-js for Supabase.
- `leagues/hypeseason/ruleset.v1.json` — HypeSeason's rules, each citing its source.
- `fixtures/hypeseason/golden-2026.json` — Yahoo's posted points beside nflverse rows (built by `tools/build-golden.ts`).
- `mlb/` — the MLB and Triple-A projection and decision model, in **Python** (Kyle's spec, Dec 8 2026; the Phase 1-2
  doc https://claude.ai/artifact/7xT4i9mxJnRtAku51H1iKV; `mlb/README.md`). Its own project (`pyproject.toml`, uv, a
  `.venv`), outside pnpm, TS CI's typecheck and tests, and Vercel (`ignore-build.sh`). `sources.py`: every source with its
  terms quote and the date read; `check_allowed` refuses FanGraphs and Baseball Reference (terms forbid scripts) and
  MLB's bulk kinds (`mlb_statsapi` `backfill`, `savant` `pitch_level`) until `mlb/policy.json` says `allowed` (Kyle's
  word). `http.py` `PoliteClient`: honest client name, per-host pauses, disk cache, retries on 429/5xx only, a fetch
  log with each body's SHA-256. `statsapi.py` / `savant.py`: per-level summaries, transactions by month, rosters on a
  date, schedules with lineups and probables. **The pitch-level history** (Session 6u, Dec 16 2026; `docs/MLB-PITCHES.md`):
  `pitches.py` / `fa-mlb pitches` pulls Savant's pitch CSV one game day a request (days from the season schedule),
  stops on a 403/429 or three failures, resumes from `manifest.jsonl`, keeps day files in `data/mlb/pitches` and packs
  them every 30 minutes into one Parquet per level and season in `/mnt/project-files/mlb-pitches/` (never git); `build`
  writes the pitcher, pitch-type and batter season tables; `pitch_features.py` the pitcher projection's features and
  ridge fit (`studies/PREREG-pitcher-rates-v1.md`; adopted Dec 16 2026, Session 6u: `mlb/models/pitcher-rates.json`, put on
  every projection last by `pt.project` through `project.apply_adopted_pitcher_model`, v1L where the store's pitch tables
  are missing; `project_all(pitcher_model=None)` is v0b, which the studies keep). `crosswalk.py` / `idmaps.py`: MLBAM id canonical, links per (source, id,
  role), conflicts recorded never picked, name matches only when unique in the organization (Fantrax 97.4% of players
  on an MLB org). `transactions.py`: each move classified, `known_at` from the announcement date (never the
  `effectiveDate`: half of 2025's IL placements were retroactive), the roster state it leaves. `schema.sql` / `lake.py`
  / `pit.py`: a DuckDB lake in `data/mlb/` (gitignored) whose every fact carries `known_at`; as-of roster state with
  ASOF JOIN and a leak check. Outputs use the `b_*` / `p_*` keys of `packages/ingest/src/mlb/lines.ts`; league rules
  stay in TypeScript. **Player values** (Session 6j, Dec 10 2026; the doc https://claude.ai/artifact/E3fjqTgkXTGqnZ6TYyH738):
  `lines.py` season lines with fielding; `scoring.py` the league's points ruleset in Python (readings `rule` and
  `observed`; `fixtures/mlb/scoring-golden.json` must score the same in `@fa/scoring`); `project.py` projection v0b
  (rates weighted 5/4/3 or 3/2/1, regressed toward a blend of the MLB average and the translated Triple-A average by
  the player's MLB share; Triple-A at 60% through MLE factors; Marcel playing time, replaced in every tool by
  `pt.py` playing-time model v1 (Session 6r, Dec 16 2026, `docs/BASEBALL-PLAYING-TIME.md`: MLB PA / outs 1-3 seasons
  ahead from the lines, the 40-man rosters at the season's end and on Dec 1, injured-list days and elbow placements; a
  hurdle model per side and horizon, fit in `mlb/models/pt-v1.json` with a checksum; `pt.project` is what `fa-mlb`
  commands read, `FA_MLB_PT=off` gives Marcel's back; `value.py` takes 2028-2031 from it; `lines.affiliated` drops the
  Mexican League rows the Stats API files under Triple-A through 2019, opt-in)); `qs.py` quality starts (v1, fit on
  exact 2025 counts from `statsapi.day_stats`); `fods.py` FODS rosters (from the project files, never git) and the
  FODS-to-MLBAM linker; `value.py` replacement by slot (scarcest first, 10 left over, utility never below a position),
  PAR at the best slot (starters per start-equivalent), $ per PAR by the slope over contracts of $2M+, surplus by
  contract status (guaranteed floored at the CBA's release cost, TC and MiLB at the minimum, arbitration as a share of
  value), direction weights 2027-31; `report.py` / `fa-mlb values` writes the tables. The two model choices were made
  by pre-registered studies (`mlb/studies/PREREG-*.md`). **Values v3** (Dec 16-17 2026, `docs/BASEBALL-VALUES.md`):
  `pt.project` also puts on hitter rates v1 (`mlb/models/hitter-rates.json`, batter features from the pitch store,
  after the pitcher fit), and `report.compute` takes each slot's replacement rate from the two seasons before as they
  happened (`mlb/models/replacement-<season>.json` via `value.load_replacement`; `FA_MLB_REPL=projected` gives the
  projections' own; a missing file is said and falls back); the summary names `rate_models` and `replacement_source`,
  and `pnpm mlb:values` carries them into the fixture's `model` line. **Model v4** (Dec 23 2026,
  `docs/BASEBALL-MODEL-V4.md`, `mlb/studies/PREREG-model-v4.md`): `aging.py` fits stat-by-stat aging curves by the
  delta method on league-relative rates; `pt.project` names the adopted curves (`mlb/models/aging-v1.json`) on each
  projection (`Projection.later_aging`) and `value.season_lines` ages the later seasons by them (`FA_MLB_AGING=flat`:
  the flat rule); the summary says `later_aging`. `parks.py` (park and Triple-A league factors) and quality starts v2
  (`qs.fit_v2`) were tested and not adopted: only the study calls them. **Model v5** (Dec 23 2026,
  `docs/BASEBALL-MODEL-V5.md`, `mlb/studies/PREREG-model-v5.md`): `project.DOUBLE_A` ("off" / "add" / "all") puts
  Double-A lines (sport 12) in the records at `AA_WEIGHT` 0.36 with chained factors (`mle_factors(upper, lower)`,
  `_double_a_context`) and a three-way regression target; `pt.project` sets "all" when `project.double_a_in_use()`
  (the three `DOUBLE_A_FILES`, `FA_MLB_AA`) and the lines hold Double-A (`pt.levels()` in every tool's load), and
  `load_pitcher_model` / `load_hitter_model` then read the `-aa` refits. A playing-time fit records the features it was
  made on (`fit_hurdle(..., names)`, `FEATURES_AA`, `SPRING_FEATURES`; `basis` adds d0-d2 with hinges and the spring's
  two). `pt.SpringAsOf` / `load_spring` (the 30 40-man rosters and the injured list seven days before the season,
  `spring_from_transactions`), `with_spring`, `model_for` (a named file, else the spring model once the spring facts
  exist, else Double-A's, else v1's; `FA_MLB_SPRING`); a projection's `pt_model` is its file's version. `ros.py` the
  in-season blend's pieces and its model file (`mlb/models/ros-v1.json`); `report._preseason_rates` the values
  table's five unrounded rate columns (a zero-time player's from a nominal line); `statsapi.date_range_stats` takes a
  game type. **The offseason planner** (Session 6k, Dec 10 2026;
  `docs/BASEBALL-OFFSEASON.md`): `league.py` each team's best daily lineup by PAR (exact Hungarian assignment of the
  9 hitter slots and 6 SP + 4 RP), what a player adds, the 30 teams' strength; `money.py` buy-in, luxury tax by band
  and offense, room (inputs `leagues/baseball/offseason-2027.json`, every rule with its source); `offseason.py` /
  `fa-mlb offseason` tender calls, free agents (market bid, Gwinnett's AAV to top it, walk-away, life-like lengths),
  the greedy signing plan by direction x market (1.0 / 0.6) x budget (under the line / the restructure / up to $20M
  over), QOs, extension break-evens, every legal restructure, releases under both readings of the current season, the
  40-man, money by season; tables in `/mnt/project-files/mlb-offseason/`. **The trade finder** (Session 6k; `docs/BASEBALL-TRADES.md`):
  `trades.py` / `fa-mlb trades` reads each deal by Gwinnett's lineup (compete, on the roster after the offseason plan
  in force) and by the partner's own surplus and lineup readings (its direction from what it said or its strength),
  with realism rules from `offseason-2027.json` `trades`; fair gets, salary moves, bad contracts against a release,
  young talent, the package of deals that fit together and its savings spent again through the signing plan
  (`signing_plan(base=...)`); tables in `/mnt/project-files/mlb-trades/`. **The draft and prospect board** (Session 6k;
  `docs/BASEBALL-DRAFT.md`): `prospects.py` / `fa-mlb prospects` values a prospect as the next nine MLB seasons above
  the minimum (0.9 a year, 2027 replacement and price, expected quality starts), from his minor-league line by the
  binned model M1 (level x age against the level x points rate against the level, chosen by
  `studies/PREREG-prospects-v1.md`) or, for a recent pick with no line, by the 2008-2016 draft curve (bucket x high
  school / college, made non-increasing); the 2026 class by the curve with each real bonus as its cost; Gwinnett's six
  FYPD picks by a knapsack over the bonus pool for each slot 19-30; farms by team; MiLB free agents (no FODS roster,
  unlinked FODS namesakes kept off); tables in `/mnt/project-files/mlb-prospects/`.


## Behaviour changed by the audit fixes (Nov 2-3 2026, `AUDIT-REPORT.md`; Nov 19 2026, `AUDIT-2026-11.md`; Nov 24 2026, `AUDIT-2026-11-24.md`)
- **Ledger (audit of Dec 17 2026):** `recordIntent` takes the row's first step (`firstStep`: to `awaiting_approval`,
  `alerted` or `submitted`) and makes it in the insert's transaction, so no row is stranded in `proposed` (R-01, B-31);
  a row found still `proposed` takes the step then (`placed` in the result). `expireLapsed` expires every `proposed` /
  `awaiting_approval` row whose `approvalExpiresAt` has passed (B-02): run by each `hawks-execute` pass (all leagues,
  never `set_lineup`), by `runBaseballMoves` and by Gwinnett's morning lineup run (Gwinnett's rows). `alerted` and
  `submitted` rows are not swept. The planners count an expired ask's quiet days from the lapse.
- **Ledger:** a move identical to a row that ended can be recorded again as a revision (`<key>:r2`…, `recordIntent`'s
  opt-in reopen, `actionByKey`); never one Kyle rejected. `submitted → cancelled` (Kyle's Reject / the to-do's Cancel)
  and `awaiting_approval → alerted` exist. Executor guardrail stops (ladder, protected, approval-required, unsupported)
  end the row `failed` ("not run: …") with a non-blocking exception and the "not made" push; the to-do shows such
  exceptions as Notice. Approve is offered only when the ladder in force lets an executor run the type. Own moves on the
  site replace the plan's open lineup (Kyle's row, saved whole) and advance other open rows.
- **Yahoo executor:** the newest approved lineup of a week closes older approved ones; a stream's add/drop carries
  `slot` and the executor starts the added player there after the add; a move already on Yahoo when its turn comes is
  confirmed from that read ("already on Yahoo, nothing posted"); trades too (Nov 5 2026): a trade row is marked
  (`TRADE_SENDING_NOTE`) right before each send, and after such a mark with no outcome the next pass judges its first
  read as that send's re-read (an accept the roster shows is confirmed whoever made it); a roster import keeps each
  team's unresolved rows (`payload.unresolved`) and no grader (scorecard, claims, the Trades page) reads a missing player
  as dropped from a read that has any (Nov 5 2026); a defense drop sends its numeric Yahoo id;
  `last_pass_at` moves only on passes that run moves; the PC loop pushes outcomes however a pass ends. **Nov 2026 audit
  (BUG-088-092):** a trade send that never left (`NotPostedError`) clears its mark (`sending: false`), and only the latest
  mark counts; after a mark, an accept is confirmed only from the roster (offer gone, roster unchanged = failed +
  `unverified-write`, nothing sent), and a proposal neither pending nor on the roster is never sent again; a planner
  lineup row whose plan read predates another lineup an executor saved that week is merged against that save
  (`planBase`, the plan snapshot's `rosterReadAt`), so the newest approval wins across passes; a stream's add is
  confirmed from its own re-read before the start step, which never fails it, and a start that did not happen gets its
  own "added, but not started" push. **Second batch (Nov 19-20):** an approved move skipped because its week ended
  gets a push ("not made: the week ended", BUG-109); the PC records outcomes in the inbox with no push channel
  (BUG-108); an empty roster proves no drop (BUG-113), and an unresolved row holds a claim or trade back only when it
  could be the dropped player by Yahoo id or name (`knownPlayers`, BUG-114).
- **NFL plan:** players keep the team Yahoo's row shows (free agents: FantasyPros' row), not the crosswalk's; a name match
  whose crosswalk Yahoo id differs is unresolved; lineup payloads sorted by player id and pure flex shuffles dropped;
  the other side of a trade is weighted by its own playoff odds; playoff weeks start the bracket at the current round;
  only IR-R is designated for return; win chance is labelled pre-game once games start. **Nov 2026 audit, second
  batch:** Kyle's site lineup holds against a newer Yahoo read until it is saved (`heldLineup.savedAt`, BUG-086); with
  no bracket read, no playoff stash after round 1 (`PlayoffOdds.aliveUnknown`, a note says so; ROS values still assume
  alive, BUG-087); a recommending plan's pickup cancels older waiting pickups sharing a player, never Kyle's own or
  `submitted` rows (`RecordedPlan.superseded`, BUG-132); trade answers carry sorted sides (BUG-133); the waiver-gem scan
  skips a stream dropping a protected player (BUG-134).
- **Hawks opponent fallback (Dec 6 2026, `apps/worker/src/lib/hawks-opponent.ts`):** the plan's opponents are kept
  only when its own read is the Hawks (`leagues.platformTeamId`) and each id is another team of the league
  (`checkedOpponentIds`); a plan read that answered another team stops the run before planning (audit B-03,
  `wrongTeamStop`): nothing is planned, recorded or pushed from it but one `fantrax-wrong-team` notice (no hold, closed by
  itself when a read names the Hawks again). An opponent read Fantrax answers with
  another team (`TeamRosterUnsupportedError`) or that fails falls back, after the Browserless session closes (no units),
  to the newest verified roster of that team within 72 hours: an archived `fantrax-roster` row whose answer names him,
  or his players in the nightly `hawks-league` map (`fallbackOpponentRoster`); the matchup carries `rosterNote` (source
  and Pacific read time), said in the plan text and on the site's matchup line. getStandings is now read every run.
- **Hawks (Nov 2026 audit):** the matchup odds cover each of the period's two opponents (`moreMatchups`, BUG-154);
  Fantrax's "Nicolas Claxton" and "Ron Holland" are aliased (BUG-155); the daily grade scores the lineup confirmed on
  Fantrax (`saved`) against the day's first read, the last recommendation beside it (BUG-156); a free agent never
  replaces a player on IR (BUG-096); once the season is all but over the map ranks teams by next season
  (`SEASON_OVER_SHARE`, BUG-097); "this season" is the date's (July rollover, `env.nbaSeason`; `NBA_SEASON` only
  overrides it, and a mismatch is raised), and the brainstorm takes it from the dynasty values (BUG-098). **Second
  batch:** Fantrax `setLineup` refuses before the execute when the preview names another period (BUG-093), lists a line
  without a player id (BUG-111) or the read shows a team other than Kyle's (`teamId`, `myTeamIds`, BUG-112); an execute
  applied to another period is failed; Fantrax's illegal-roster messages ride on a confirmed save as `warnings`; a
  429/5xx or dropped browser on the read or preview leaves the row approved (`FantraxTransportError`, BUG-115); the
  executor fails a `policy:auto` row once lineups are lowered to Approve (BUG-100); the free-agent read says when its
  page cap cut it (`truncated`, BUG-116); `checkTradeSalary` is `unclear` when a G-League salary decides the match
  (BUG-095), counts no incoming IR player toward 15 (BUG-137); an NBA points ruleset scores an unlisted position like
  any other (BUG-136); a daily Day-To-Day row with no fantasy status is GTD (BUG-082); a game with no time set locks
  nobody and books no pre-tip run (`timeValid`, BUG-117); the matchup odds use the lineup's P(plays) and projection
  (BUG-129); start availability capped at 1 (BUG-121); a map with rosters missing carries `partial` and stretches ranks
  to the league's size for pick ratios, timelines and needs (`leagueSize`, BUG-131; the site does not show it yet); the
  brainstorm runs Stepien from pick lists without salaries (BUG-123), finds payrolls by `franchiseKey` (BUG-130),
  counts no valueless player as currency (BUG-128), hides a "Not now" for 14 Pacific nights (BUG-125); rookie slots
  resolve aliases (BUG-126); league talk reads a need beside an offer (BUG-124); stale box days are counted by the
  calendar (BUG-157); the plan snapshot stores `pPlay`, `perGame`, `minutes`, `tipoff` per player (BUG-158).
- **Hawks:** daily ties keep current slots (no zero-gain moves); a box score not out yet is not a missed game; Slack
  team/player matching on whole words and first names; League-tab ideas never offer an untouchable; executors re-read
  the row before Fantrax; a Fantrax IR player never moves out of IR; a pre-send sign-in or 429/5xx is "not sent";
  a 👍 (League tab, league talk, Brainstorm, free agents) on a draft Kyle skipped, or one that expired, drafts it
  again, one he marked Done answers as done (`apps/web/lib/drafts.ts`, Nov 5 2026).
- **Worker:** Hawks stops push (once a day per exception); the stale-data guard reads each source's own age
  (Last-Modified / scrape date; nflverse injuries limit 48 h) and holds with a push; **the Yahoo roster read is one of
  its inputs (`yahooRosterImport`, 36 h; audit Nov 2026 BUG-083), so a plan on an old read holds and the push says to
  start an executor**; a push channel that fails while another delivers opens a non-blocking `push-channel-failed`
  exception and one warning on the working channel, closed by its next delivery (`@fa/db` `noteChannelHealth`,
  BUG-084; the inbox says "Rang (slack); failed on …"); a T-90's decision and warnings are due at its kickoff, so a
  6:30 AM PT game's ring through the quiet hours (BUG-085); the Hawks run raises and pushes `stale-sources` when the
  NBA schedule, box scores or injury file come back empty or old (`sourceProblems`, BUG-094); `NTFY_TOPIC` is needed
  only with ntfy on (BUG-103); T-90 past due runs at once; pushes are
  recorded only after delivery; settings edits lock the league row. **Second batch:** a release claims its held pushes
  first (`claimHeldNotices`: `held_until` moved 10 minutes on, so the 7 AM run and a sweep never both send one; a failed
  send hands the row back, BUG-101); a held decision settled overnight stays in the inbox (BUG-102); the app payload is
  cut by UTF-8 bytes (BUG-104); a cloud pass keeps one inbox row across its push retries (`noticeId`, BUG-105); on a day
  whose first NBA tip-off is before 9:15 AM PT the 4 AM planner books one `hawks-daily` run 30 minutes before it
  (`hawksEarlyBooking`, the pre-tip key, BUG-106); a failed league-talk push is retried hourly for a day
  (`hawks-talk-pushed.pending`, BUG-107).
- **Site (Nov 2026 audit, second batch):** trade notes and preference lists are edited inside the settings lock
  (`appendTradeNote`, `editPreferences`, BUG-146); the same lineup as an approved plan lineup is recorded as Kyle's own
  (BUG-147); Approve on an expired approval is refused (BUG-148); the app badge is the all-league count (BUG-149);
  Pacific days on League talk, the scorecard and the trades page (BUG-150); a Hawks 👍 finds an open or done draft from
  any night (`liveDraft`, BUG-151); the lineup editor locks by kickoff (BUG-152); `sw.js` opens a window when
  `navigate()` fails and compares push URLs by origin (BUG-153).
- **Tools:** `model:fit` and the NBA `--write-fit` studies refuse to overwrite without `--force` and a higher
  `--version`, building on the live fixture; `roster:import --paste` merges into the latest full import;
  `crosswalk:build` stops on ids shared by two players (`--allow-shared-ids` to override; none since Nov 5 2026, when
  the three DynastyProcess mix-ups got override rows and an exclusion row); from the sources it also stops on an
  exclusion row that matches nothing (fixed at the source: delete the row). **Nov 2026 audit, second batch:** exclusions
  run on each source before the merge (BUG-118); `model:fit --hazard-only` also needs `--version` above the live fit
  (BUG-138); round 2's `--write-fit` starts from the live params (BUG-139); the dynasty `--write-fit` appends to
  `notes` (BUG-140); a round-1 slots write drops the old unprefixed source (BUG-141); `trigger:runs` says when the
  1,000-run cap cut the list (BUG-142); `backtest:roster:merge` inherits the runs' gate options and refuses repeated
  blocks (BUG-143); study A in `nba-layers.json` keeps its own `ranAt` / `fit` (BUG-144).
  The backtest harness fixes (BUG-008-010, 035-037, 078) change study numbers. The NBA studies were re-run on Nov 5
  2026 from the fits they started from (`docs/backtest/audit-rerun-2026-11-05/`): every NBA decision (v1.1-v1.4,
  dynasty A2 / S1 / C2) stands, by smaller margins, and no fixture changed. The NFL hazard and the other NFL studies
  still need their re-run before they are kept or changed.


### The Nov 24 2026 audit (`AUDIT-2026-11-24.md`, BUG-159..233)
- **`@fa/db`:** `transition` refuses `to: "confirmed"` without a `platformRef` (`no-platform-ref`), and migration 0012
  enforces the lifecycle in the database too (status changes only along `ACTION_TRANSITIONS`, confirmed needs
  `platform_ref`, each event ends in its row's status; notes still allowed); 0011 indexes the revision lookup and
  `openActions` / `expireOpen` filter in SQL. `restampOpenAction` writes a same-status event and takes the new approval
  expiry. `raiseException` gains `dedupeSince` (the watchdog: a gap Kyle cleared stays cleared 3 days) and `dedupeOn`
  (one `push-channel-failed` per channel whatever the error says); such an exception closes once its channel is no
  longer configured (`configured` on a push outcome). `pause` is idempotent; `clearPause` and `resolveException` act on
  an active / open row only and return whether they did; `ownLeaguePause` (Dec 27 2026) is a league's own whole-league
  pause, never the global Stop or one move type: the NFL offseason switch, read by the daily planner (nothing booked;
  from August, `lib/bookings.ts` `pausedSeasonReminder` once a season), `yahoo-cloud` (a booked read ends unread), the
  Yahoo executor's `runPass` (no re-import, no sign-in check), `grade-week` (graded as observe: no push, no trade ideas),
  the weekly report (no HypeSeason section) and the watchdog (no roster-import or PC-loop gap); `markNoticesSent` only marks unsent rows. Read requests dedupe
  while pending or running, closing stale ones inline. `readRegistry` tolerates one bad row.
- **`@fa/core` / `@fa/notify`:** `canonicalJson` throws on anything that is not plain JSON; `PlatformId` names
  `fantrax`. Slack and ntfy pushes time out after 10 s; `composeAlert` takes `tags`; an alert whose approval link would
  pass Slack's 2,000-character button limit goes without buttons and says to approve on the site. An Approve alert
  must say `secondTap` (the type checks it; the worker's `lib/alerts.ts` `secondTapFor` reads the rows' types, and a
  row it cannot read counts as asking twice): true gives Slack's Approve the "Yes, send it" dialog and ntfy's a view
  action (audit U-09).
- **`@fa/connector-yahoo`:** a row's approval time counts only real moves into `submitted` (hold and sending notes do
  not); an older approved lineup is superseded only by a newer one the pass would run, and the push says so; the
  pre-save check also covers pause, the level in force and approval expiry. A lineup save's confirming event carries
  `data.after` (the re-read) and `planBase` merges against it. A drop is confirmed only from a re-read that still shows
  the rest of the roster; a claim only from the re-read, never the POST's answer, and an already-pending claim's drop is
  never claimed as this row's. `addDrop` pages through up to 100 available players. Every write refuses a page of
  another week and a form that is not POST. `residualTokens(html, source)` fails when the page's own crumb survives.
- **`@fa/connector-fods`:** sign-in errors carry fixed text, the browser closes on any sign-in stop, and
  `scrubLogin` / `scrubLoginError` cut the stored login out of anything leaving `signIn`; `readLeagueCap` stops on every
  `LoginRequiredError` subclass; My Team's season cells are read by position.
- **`@fa/connector-fantrax` / `@fa/connector-slack`:** `setLineup` checks where each preview line moves its player,
  treats a null answer safely and requires the re-read's team and period; the free-agent read says `truncated` when it
  holds fewer players than the pool. A `Retry-After` that is not a number waits 5 s.
- **`@fa/ingest` / `@fa/models`:** `parseNbaSchedule` drops postponed and cancelled games; `parseEspnLiveInjuries`
  never throws; `num` reads plain decimals only; the cache is written atomically and never stores an HTML page for a
  `.csv` / `.json` URL; a source whose terms are unchecked is never fetched (today `ffopportunity`). The unused
  `MODEL_VERSION` is gone; `appearanceRate` over 0 games and pick values before the rookie season are fixed (study
  paths only; no live output moves).
- **`@fa/planner` (NFL):** a player's status is the more severe of the injury report and Yahoo; an incoming offer that
  leaves the roster over the limit is Kyle's call, never an accept (a clearly losing one is still rejected); a K/DEF
  pickup on a full roster drops the weakest droppable bench player (`droppableBench`) or becomes a note; a recommending
  plan cancels every waiting planner pickup it no longer proposes; the counterfactual has a `superseded` outcome and
  non-Kyle cancels are `ignored`, never `declined`; the held lineup's save day is Pacific.
- **`@fa/planner` (NBA):** the offseason plan leaves two-way salaries off the payroll except a third-year cap hold (the
  board's outlook counts that hold too); a rookie option past its due date counts as exercised (`pastDue`) unless
  `offseason.decided` says otherwise; with the cap table standing in, the books take FODS's exact total (`cut`) and a
  note gives the error bound; the summary's year comes from the season. `callFor` takes the trade deadline from the
  calendar; after it a sell call becomes let-expire, and after Jan 1 an extend call becomes keeper. League talk and
  contract news match names with apostrophes and dotted initials; League talk's days are Pacific; the calendar refuses
  impossible dates.
- **`@fa/decisions` / `@fa/rules` / `@fa/scoring` / `@fa/players`:** `optimizeLineup` fills the most slots, then the
  highest total, negative values included (Kyle: "Always fill"). The loader checks the rookie-option and
  disputed-deadline citations and the provision id, and requires YYYY-MM-DD dates; `checkPicks` reports a far-out pick
  once. A non-finite scored stat throws. Name suffixes are stripped only at the end; `mergeRecords` adds an unambiguous
  name + position + team join; `opponentScore` reads "NA" as no score.
- **Worker:** the watchdog matches a run's heartbeat by its reason; `grade-week` writes the grade marker last, so a
  retry completes a lost run; a held push is never resent because marking it sent failed. Hawks: a failed FODS salary
  read that is not a sign-in raises `fods-read-failed` (one push; the next good read clears it); read-request notes are
  scrubbed of the login; picks are carried whenever a read lists none, keeping their date; an empty FODS pick list
  falls back to Fantrax's; a contract reminder the board cancelled returns with its card; a no-moves plan closes the
  day's stale lineup rows; at `auto` a row waiting on Approve is submitted; `hawks-execute` counts only real moves into
  submitted, archives reads after the transition and runs one attempt, as does `hawks-cap`; a live ESPN injury list
  under half the daily file's size is partial (per-player fallback); Fantrax's "no game" wins for today's plan; a
  "would start" line or free-agent class from a partial league map is marked. Bookings: one pre-tip run a day, before
  the first tip-off (Kyle: "First tip only"); a day with one NFL kickoff slot always gets its T-90; "no game ahead" is a
  planner error from August to January; `SEASON` / `YAHOO_TEAMS` are validity-checked. Yahoo cloud: a failed session
  seal no longer skips the pushes.
- **Site:** every Approve (site, alert link, Slack) passes one pre-check (`screenDecision`: expiry, then the ladder);
  `runFormAction` checks the session itself and its flash never carries an error's text; public paths match exactly;
  `app/error.tsx` is the error boundary; a failed ESPN read no longer 500s the Hawks page; a stale Hawks plan reads
  "Last plan · <date>: no plan today"; a stored ruleset that no longer loads degrades the page (`storedRuleset`);
  trade-note removal goes by the note's identity; the stale-PC-loop line is for Yahoo leagues only.
- **Tools / backtest / workflows:** the NBA holdout is refused in every scored or tuned pass without a token from
  `openFinalHoldout`, which writes the run to the ledger first and allows one final run per study (Kyle: "Enforce
  everywhere"); d1 / d4 / h0 write the ledger by default (`--dry-run` to skip); `scoredPoints` throws without
  `prescore`; the Spearman mean is per variant. `db:seed` checks every league before writing; `roster:import` refuses
  empty, truncated or mis-weeked imports. Set up database and Deploy jobs run one at a time, from `main` only, with
  pinned actions and secrets per step; Deploy jobs typechecks first.

### The Nov 24 2026 audit's leftovers (fixed Nov 30 2026, Session 4q)
The items the Nov 24 fixes left as reports (session log 4o), each with a test:
- **Worker:** the Yahoo dispatcher waits 30 minutes after a `page-error` that no hold from the same pass explains (a pass
  that threw, or a team page that never loaded; `@fa/connector-yahoo` `holdState` gives `lastHoldAt`). `grade-week`
  grades every ready, ungraded week of the last three, oldest first (`weekReadyToGrade`: every game final and player
  rows for every team that played; a lagging stats file waits). Watchdog gaps carry `dueBy`: a missed booked run its
  booked time, the planner's gaps "now" on a Sunday (an international game's 6:30 AM PT lock), so they ring in the quiet
  hours; the map gap waits for 7 AM.
- **db:** `approvedSinceLastPass` also wakes for a tap up to 30 s before the pass when the pass left no event on the
  move (an Approve that committed after the pass read the queue).
- **Site:** with `SLACK_CHANNEL` (a member id) on Vercel, a Slack button tap counts only from that member
  (`slackApprover`; SETUP §5).
- **FODS:** a sign-in form shown in place (not on a sign-in path) is waited out by the form going away
  (`inlineSignInSettled`), not by the URL; `myTeamProblem` accepts IR / two-way players listed in the active table (the
  active rows over by exactly their count; unseen so far).
- **Rules:** the trade check counts two-ways in their own unit, as FODS does, and says when counting them toward the 15
  would put a team over (provision `two-ways-main-roster`, ask-commissioner); from June 1 of the season's draft year until
  the cap season is rolled, a Stepien gap involving that draft, or a pick one draft past the horizon, is `unknown`.
- **NBA planner / ingest:** `firstLegal` tries every candidate (it stopped at 40); `normalizeNbaName` folds Đ / ł / ø /
  æ / œ / ß / þ / ð / ı; two draft picks gained ESPN's name (Bill Walker → Henry Walker, Walter Tavares → Edy Tavares;
  the shipped dynasty fit is unchanged until its next refit).

### The worker's bundle (Nov 30 2026, Session 4s)
- `apps/worker/trigger.config.ts` bundles the repo files the jobs read with our own `repoFiles` extension
  (`src/lib/repo-files.ts`), not Trigger.dev's `additionalFiles`, which on Windows put them outside the bundle (deploy
  `20261130.1`, rolled back). Same files; Windows-safe paths; a group that copies nothing fails the build.


### The small fixes of Dec 6 2026 (Session 5g)
- **Extension deadline Dec 31** (Kyle): `leagues/hawks/calendar.json` `final-year-extensions` is 2026-12-31;
  `@fa/planner` `extensionLastDay(end)` (Dec 31 of the season's first year) for seasons the calendar does not cover;
  the board's words, the to-do and the header (`apps/web/lib/contracts.ts` `boardSummary`) take the calendar's date.
- **The tap trail**: `/api/act/<name>` writes one `snapshots` row per button post (`kind: site-tap`, no league,
  `apps/web/lib/taps.ts`): the action, its outcome (`ran`, `signin`, `refused`, `unknown-action`, `error`,
  `not-a-form`), the page, the form's `kind`, the next page without its flash. Best effort; `runFormAction` returns the
  outcome. The nightly prune (`apps/worker/src/lib/prune.ts`) keeps 30 days. To check a tap:
  `select fetched_at, payload from snapshots where kind = 'site-tap' order by fetched_at desc`.
- **The site's sign-in gate (audit fixes, Dec 17 2026)**: `apps/web/proxy.ts` (Next 16's name for `middleware.ts`)
  checks the session cookie on every path but `/login`, `/a/<token>` and Slack's webhook, and sets a valid cookie
  again (90 days from the last visit). A button's post without a session is not run: the sign-in page (`tap=1`) and
  the page he returns to say the tap was not recorded; it leaves no tap-trail row. The root layout
  (`lib/auth.ts` `mayRenderPage`), `/n/<id>` and `/api/push/subscribe` check the session themselves. A wrong password
  answers a second late and leaves a `site-tap` row (`name: signIn`, `outcome: refused`); the fifth in an hour puts one
  held `site-login-failed` warning in the inbox, which the worker's 15-minute sweep rings (`lib/login-guard.ts`).
  `next.config.ts` sets the security headers; `/a/<token>` and `/api/act` answers are `no-store`. No file under
  `app/` but the sign-in page may hold a `"use server"` directive (`test/no-server-actions.test.ts`).
- **A league's tabs (audit U-04, Dec 21 2026)**: `apps/web/lib/league-tabs.ts` `leagueTabs` gives each league its
  tabs by sport. The Hawks' 17 pages are in five groups (Week, Trades, Money, Future, More; `components/TabGroups.tsx`):
  a row of group buttons that always fits a phone's width, and under it the open group's pages as the band's chips. A
  group's button only switches the row under it (no page load); a page loads with its own group open. The football
  team's seven and the baseball team's five stay one strip (`NavLinks`, scrolled to the current tab).
  `test/league-tabs.test.ts` fails when a page folder under `app/l/[league]/` is in no group.
- **The site's reads (audit fixes, Dec 17 2026)**: the freshness strip probes the newest row per (league, kind) and
  gives a baseball league chips from its desk read and, in season, its lineup run (`lib/freshness.ts`
  `baseballChips`); the app's start page (`/app/hawks`, the manifest's `start_url`) and Home's cards read only the
  snapshot fields they show (`latestSnapshotFields`, `lib/hawks.tsx` `latestHawksPlanFields`); claim states and trade
  history load the first and last roster import of each run of unchanged reads (`lib/roster-imports.ts`); Activity
  (100) and the inbox (50) page with `?before=<time>` (`lib/paging.ts`). A tapped button reads "Working…"
  (`components/PendingButtons.tsx`); a form's flash leaves the address once shown (`components/ScrollToHash.tsx`).
- **"Stale sources" closes itself**: `hawks-daily` `closeStaleSourcesIfClear` resolves the open notices when a run
  finds no source problem and fewer than two missing box-score days.
- **An offer row's "answered" push** (`replyGroups` in `hawks-slack.ts`) counts only posts about the offer
  (`@fa/planner` `aboutTheOffer`): within three days of the newest offer there, or later when it talks trade or names a
  player of the offer. The DM read still pushes every DM.

### The G League (Dec 6 2026, Session 5l)
- `@fa/planner` `gleague.ts`: the bot's posts as events (`parseGleagueMessage`, `gleagueFeed`), auctions (`gleagueBoard`,
  `withFodsAuctions`), the plan (`planGleague`: fill to `fillTo`, youth-weighted 2029-30 value, raises in steps to
  `maxBid`, the season limit, two-way switches by the deadline, never a league-drafted player), the push.
- `@fa/connector-fods` `gleague.ts`: the page parser, `placeGleagueBid`, `switchToTwoWay`; `browser.ts` write kinds;
  `remote-browser.ts` `postForm` (only with `writes`).
- `apps/worker` `lib/hawks-nightly-fods.ts` `nightlyFodsReads` (in `hawks-cap`, BUG-026): the G-League page and the
  free-agent pool, each on its own; a sign-in opens the FODS hold (`noteFodsSignIn`), any other failure one
  `fods-nightly-read-failed` notice and push a Pacific day; both read closes it. The watchdog tells either kind older
  than 36 hours in season (`NIGHTLY_FODS_READS`) unless one of `FODS_STOP_TOLD` is open.
- `apps/worker` `lib/hawks-gleague.ts`: `readGleagueFa` (nightly in `hawks-cap`, `fods-gleague-fa`), `planGleagueRun`
  (hourly after `hawks-slack`, nightly after the read; `hawks-gleague-plan`, `hawks-gleague-pushed`; rows on the to-do),
  `executeGleagueSubmitted` (in `hawks-execute`, browser opened only when a row is approved).
- Drops (Dec 7 2026): `@fa/core` `gleague_drop` (migration 0017), `leagues.json` `gleague_drop: recommend`,
  `autopilot.json` `gleague_drop: approve`; `@fa/connector-fods` `parseWaivePage`, `pageToasts`, `waiveGleaguePlayer`,
  write kind `gleague-waive`; `apps/worker` `lib/hawks-gleague-drops.ts` (`gleagueDrops` from `front-office.json`
  `gLeague.drop`, `dropTarget`, `recordGleagueDrops` hourly from `hawks-slack`), the drop branch of
  `executeGleagueSubmitted` (keeps the pages after the post as `fods-page`), named drops added to `exclude`.
- The `fods-page` read (Dec 7 2026): `hawks-reads.ts` `capturePage` keeps one allow-listed FODS page whole
  (`FODS_CAPTURE_PATHS`; `scrubCapturedPage` cuts anti-forgery values and the stored login).
- `@fa/core` action types `gleague_bid`, `two_way` (migration 0015). `@fa/rules` `cap.gLeagueCashTradeable` (false for
  the Hawks: any cash in a trade is illegal); the Trades page lost its cash fields.

### Realistic asks (Dec 8 2026, Session 6j)
Kept salary in the deadline plan (Dec 21 2026): `DeadlineSell.deal` / `keepUpTo` and `DeadlineTarget.keep`
(parse refuses a keep over `keepUpTo`); the board passes `keep` to the check (the worker hands it to
`brainstormSalaryCheck` as `withheld`), names it in the key (`deadlineKey(..., keep)`) and the line; `deadlinePitch`
says the deal and the kept amount (`pitchMessage` `deal`, "his salary" when he is the only player sent).
Kyle: "the trades you keep asking for are way to much"; his card "Apply all five fixes". `@fa/planner` `nba/market.ts`:
`parseMarketTrade` / `marketTrades` (the feed's `*Trade*` lines, once each), `firstsLine` (the weakest player a first
bought), `paidToMove` (Dec 22 2026: the most picks a side sent with a player for no better player and no pick back; the
summer plan's cap on an absorb's firsts), `isPass` / `offerPasses` / `countPasses` / `passKey` (`PASSES_TO_STOP` 2). `nba/brainstorm.ts`: input `market`
and `passes`; `marketValueOf`, `marketLine`, `sellFirstsCap` (0 firsts for an expiring deal or a player under the line,
through `threeVersions`, `bestForYouOf`, the buyer screen and `inquiryCounters`); `evaluate` takes off their side the
salary they take on past this season (`THEIR_SALARY_WEIGHT`, when `salaryCost` is given); a pass lowers the floor by
`PRICE_STEP`, two drop the idea. `nba/deadline.ts`: input `passes` (one: the floor at once; none and heard: dead; two:
dead); `deadlineKey` names the version. Worker: `lib/trade-market.ts` (`leagueMarketTrades` from the stored
`hawks-league-talk` snapshots; `rejectedPitches`, Kyle's cancelled `trade_propose` rows; `tradePasses`), read in the
nightly sweep (`hawks-league.ts`, into the brainstorm and the deadline board) and in `inquiryInput` (the counters and
the counter autopilot; `hawks-slack` loaded at run time there). `trade-agent.ts` `pitchVersion`: the walk-away, else the
expected.

### Asks capped, far picks counted (Dec 22 2026; `docs/TRADE-BRAINSTORM.md` → Asks capped at what the league has paid)
`@fa/planner` `nba/pick-ranks.ts` `tradePickValues` / `FAR_PICK_DECAY` (a later pick = this draft's of its round ×0.9 a
year × its rank ratio), used by the worker's brainstorm `pickValues` (`lib/hawks-brainstorm.ts`: the ideas, counters,
summer plan and their pick terms; the league map and the dynasty plan keep `pickWindowValues`). `nba/brainstorm.ts`:
`firstsPaidFor` (the most firsts a comp at or under a value brought), `sellFirstsCap` returns an `AskCap` (`max`,
`bench`, `why`), `sellCandidates` takes it (`benchOk`: no first or term, one 2nd at most, no rising young player), a
buy skips pick sets with more of our firsts than `firstsPaidFor` allows and notes it. An absorb (Dec 29 2026) skips
extras that `dumpOk` refuses (more round-1 assets, protected and swaps included, or 2nds than `marketMoves` found paid to
move a player) and notes `dumpNote`.

### Market values, a study (Dec 22 2026; `docs/NBA-MARKET-VALUES.md`)
Nothing live reads it yet. `@fa/planner` `nba/market-value.ts`: the market value M (`marketSeasons`,
`marketPlayValue`, `marketSalaryCost`, `marketPickValue`, `marketSideValue`, `marketLogRatio`; a fit is
`NbaMarketFit`), the function the live ideas would use. `@fa/backtest` `nba-market.ts`: `MV_STUDY` (the
pre-registered grid), B0 (`b0SideValue`: today's values on `pickWindowValues`), `sideParts` / `fitMv` (grid plus golden
section on ln k), `leaveOneOut`, `beats`, `runMv` (variants, G1, G2, σ, the price of a 1st).
`tools/backtest-nba-market.ts` (`pnpm backtest:nba:market [--record] [--write-fit]`; `--write-fit` refuses unless both
gates passed). The trades: `fixtures/hawks/market/league-trades-2026-12-22.json`. MV failed (Dec 22); MV-c scores the
frozen fit in `docs/backtest/nba-market.json` on the next 10 trades.

### The GMs' scouting reports (Dec 27 2026; `docs/GM-SCOUTING.md`)
- `@fa/planner` `nba/scouting.ts` (subpath `nba-scouting`; pure): `readTrade` (a feed trade from one side: bought, sold,
  swap, dumped, absorbed, by `marketValueOf` and the picks), `scoutBuys`, `offerOutcome` (Done/Dead row, a pass, a
  counter, an answer, no answer after `SCOUT_ANSWER_DAYS`), `mergeScoutHistory` (talks kept a year from night to
  night), `scoutingReports` (every other team, best aim first: buys, withYou, needs, aim with score, tone, deals,
  priceNote, angle; `reachable` from the caller's route test), `scoutingBonus` (aim clamped ±`SCOUT_CLAMP` ×
  `SCOUT_WEIGHT`), `scoutingLine`. `nba/league-talk.ts` exports `teamNamed` (the franchise matcher) for it.
- `apps/worker` `lib/hawks-scouting.ts`: `archiveMarketTrades` (the feed's `*Trade*` lines in every `slack-messages`
  snapshot; the price rules keep `leagueMarketTrades`), `allTrades`, `pendingPitches` (awaiting-Approve `trade_propose`
  DMs, not replies or Ask Memphis), `scoutValues`, `buildScouting` (reachable = `pitchRoute` with slack.json's owners),
  `saveScouting` (kind `hawks-scouting`, pruned after 30 days). Run in `hawks-league.ts` after the deadline board, in a
  try/catch that never costs the pitches; `journalPitches` gets `routing.scouting`.
- `lib/trade-agent.ts`: `pickPitches(..., guard, aim)` sorts by tank harm, then score + aim; each pitch's explanation and
  push `why` carry `scoutingLine`.
- `apps/web` `/l/[league]/league/gms` (index) and `/l/[league]/league/gms/[team]` (one team), `components/Scouting.tsx`;
  linked at the top of the League tab (under it, so the tab groups keep four pages). Behind the sign-in like every
  page; `test/proxy.test.ts` checks both addresses redirect without a session.

### Protected picks and swaps (Dec 21 2026, Session 7a; `docs/TRADE-BRAINSTORM.md` → Protected picks and swaps)
Kyle's "yes" to the commissioner's Dec 20 rules (protections need a backup, top 12-15 barred, swaps and swaps on swaps).
- `@fa/rules` `picks.ts`: `PickTerm` (protected: pick, top, else = nothing / a pick (itself protected, with its own else)
  / picks; swap: the sender's pick, the receiver's `with`), `pickTermLabel` / `parsePickTermLabel` (round-trip, property
  tested), `pickTermPicks`, `pickTermOutcomes` (every way a chain resolves), `pickTermKey`, `checkPickTerm` (top 1-11 ok,
  12-15 illegal by CBA Pg. 10 (C), deeper and protected 2nds unknown, chains later each step, a protected level needs a
  backup, a pick once, swaps one draft and round). `cap.ts`: `CapTradeSide.givesTerms`; `checkPicks` counts each term's
  picks for the horizon, held, apron 2's frozen 1st and ownership (a swap's `with` on the receiver), a pick sent twice is
  illegal, and the Stepien rule runs on every outcome (all break: illegal; some: unknown, provision
  `pick-protection-open-points`). Schema: `cap.picks.protections` (`bannedTop`, `backup.required`) and `cap.picks.swaps`.
- `@fa/connector-fods` `pick-ledger.ts`: `parsePickLedgerPage` (the inventory by its "Generated Terms" header, tags by
  FODS's words, terms parsed into `LedgerTerm`: lottery-limit, swap, protected, conditional, other kept whole; the audit
  log), `pickLedgerProblem` (no picks, a pick twice, the encumbrance count against the rows), `readPickLedger`
  (`PICK_LEDGER_URL`). Codes in the terms are mapped to the pick column's (`LEDGER_CODE_ALIASES`).
- `@fa/planner` `nba/pick-terms.ts`: `PickSlotModel` (`pickSlotModelOf(fit, season, { odds, limits })` in
  `dynasty.ts`), `rankPersistence`, `pickSlotOdds`, `withLotteryLimit`, `valuesFromOdds`, `protectedPickValues`,
  `swapValues`, `pickTermId` / `isTermPickId` / `isSwapPickId`, `termAsset`; `protectedTerms` / `swapTerms` with
  `PickTermRules` (`trade-rules.ts` `pickTerms`, `parsePickTermRules`). `brainstorm.ts`: `BrainstormAsset.terms`,
  `BrainstormTeam.pickTerms`, `me.pickTerms`; `sellReturns` adds terms, `picksClash` keeps two off one pick,
  `countFirsts` counts no swap (and no protected 1st when `protectedForExpiring` frees an expiring sell), the buys and
  absorb extras, the grader, the buyer screen and the counters read them. `league.ts` `CheckPiece.terms` →
  `givesTerms`, `stepienBreak` on every outcome. `finish-odds.ts` `parseIdeaPick` returns `term` (no lottery move for a
  term); `trade-inquiries.ts` `counterPath` leaves terms off the Trades page link; `trade-offers.ts` reads a DM pick with
  a protection or swap word beside it as unresolved (`PICK_TERMS_WHY`); `dm-reads.ts` asks about protections under the
  open point.
- Worker: `lib/hawks-reads.ts` `readHawksPickLedger` in the nightly salary read (snapshot `fods-pick-ledger`, `{ page }`
  or `{ error, html }`; never stops the read). `lib/hawks-brainstorm.ts`: `PICK_LEDGER_KIND`, `latestPickLedger` (the
  newest with a page, 72 hours at most), `ledgerFlags`, `BuildContext.pickTerms` (`{ fit, finish, ledger }`, passed by
  the nightly sweep and `inquiryInput`): encumbered picks leave the plain lists, each team's terms on its Fantrax picks.
  `lib/hawks-deadline.ts` `deadlinePiece` reads a target's term names; `lib/hawks-finish.ts` counts no term as a 1st;
  `lib/trade-agent.ts` `pitchMessage` says a swap's sides. Web: the Brainstorm page's Grade link leaves terms off and
  marks the version "terms".
- The salary reads' age (audit D-17, Dec 23 2026): `lib/hawks-brainstorm.ts` `SALARY_READ_MAX_AGE_HOURS` (72, the Pick
  Ledger's rule), `freshSalaryRead`, `staleSalaryNote`. The nightly sweep and `inquiryInput` (counters, GM grades)
  build the CBA's books only from a `fods-my-team` / `fods-rosters` read under 72 hours old; an older one leaves every
  check "unchecked" (never pitched) and `BuildContext.salariesStale` says why on the Brainstorm page, the deadline
  board and the run's note. Salary weighed in the values still uses the newest My Team read; the monthly cap tables
  give deal ends only and keep their own cadence.

### The deadline plan (Dec 6 2026, Session 5p)
- `leagues/hawks/deadline-plan.json` and `@fa/planner` `deadline.ts` (`parseDeadlinePlan`, `deadlineBoard`,
  `deadlineKey`, `parsePickName`): the week-by-week sell plan to Jan 15 and tonight's board (`docs/DEADLINE-PLAN.md`).
- `apps/worker` `lib/hawks-deadline.ts`: the board in the nightly league sweep (the brainstorm's books, picks and CBA
  check; `offerState` from the open offers list), saved as `hawks-deadline`; `deadlinePitches` reads the journal
  (`autopilot_decisions` rows whose `ideaKey` starts `deadline|` and whose outcome put the pitch in front of Kyle).
- `lib/trade-agent.ts`: `journalPitches` takes the plan's due targets first (`deadlinePitch`, kind `deadline`, no value
  floor), then the brainstorm's ideas in the slots left, never about a player the plan sells or a team it pitched tonight.
- `apps/web` `/l/[league]/deadline`: the board, read-only.

### The pickups (Dec 7 2026, Session 5t; `docs/PICKUPS.md`)
- `@fa/planner` `pickups.ts`: `planPickups` (young upside by 2029-30 value, never a would-be starter while tanking,
  G-League eligible players left to the G-League plan, the minimum only, one open offer and two a week, under apron #1;
  no drops: a full roster means no offer), `pickupRefusal`, `pickupPlanPush`.
- `@fa/connector-fods` `fa-offer.ts`: the pool, offer form and My Offers parsers; `submitFaOffer` (read My Offers, the
  pool and the form, post `/nba/offers/submit` at the minimum, confirm from My Offers). `browser.ts`: write kind
  `fa-offer`; the race room and any change to an existing offer refused.
- `apps/worker` `lib/hawks-pickups.ts`: `readPickupPool` (nightly in `hawks-cap`, `fods-fa-pool`), `planPickupRun`
  (nightly at the end of `hawks-league`; each offer through `decideAndRecord` as `fa_offer`;
  `hawks-pickups-plan`, `hawks-pickups-pushed`; a pool too old to use raises one non-blocking `pickup-pool-stale` per
  read and pushes once, unless a FODS stop was told already: BUG-026), `executePickupsSubmitted` (in `hawks-execute`). `lib/autopilot.ts`
  `decideAndRecord` takes an optional policy (tests).
- `@fa/core` action type `fa_offer` (migration 0016); `leagues.json` `fa_offer: recommend` (the executor's gate),
  `autopilot.json` `fa_offer: approve` (whether a row is made). No `waive` kind (Kyle, Dec 7: "drop the waiver part").

### The tank tracker (Dec 10 2026; `docs/TANK-TRACKER.md`)
- `@fa/planner` `nba/tank.ts` (`./nba-tank`), pure: `tankLine` (rank from the bottom, the team to stay below, the
  cushion in games and projected wins, the magic number), `tankCost` / `tankCostOfView` / `rosterAddCost` (a move's
  wins, bottom-3 and #1-pick chances before → after on the same draws; "hurts" over the guard), `buildTank` (the
  `hawks-tank` snapshot: the line, the race with strength (μ against the league average) and the week's change, the
  trend, the call-ups' costs, tonight's hurting ideas, the alerts), `tankAlerts` / `tankPush` (date-keyed, one push),
  `tankGame` (the day's game split on its result), `parseTankConfig`.
- `nba/finish-odds.ts`: `FinishInput.watch` fixes one pairing in one period and splits every run on it
  (`FinishResult.watch`; without a watch the draws are unchanged); `finishReplayer().withRosters`;
  `FinishInputs.stash` (the Hawks' G-League players, projected; never in μ).
- `apps/worker` `lib/hawks-tank.ts`: `refreshTank` after every finish-odds build (`hawks-league`; the push through
  `SweepDeps.tankNotify`, `hawks-read`'s `tankPushTo`), `tankHistory` (the trend's fields only), `tradeTankCost`,
  `pickupTankCost`, `tankGameFor` (in `hawks-daily`, `HawksDayPlan.tankGame`, a line in the lineup push when it matters).
  `lib/hawks.ts` `stashProjections` (the minors players projected as reserves). `trade-agent.ts` pitches ideas that
  hurt the tank last and carries the cost (`Pitch.tank`, the row's `explanation.tank`, the push); `hawks-league.ts`
  `deadlineTankCosts`; `counter-replies.ts` and `hawks-pickups.ts` attach the cost to the row, the push and `Move.tank`.
- `@fa/autopilot`: `limits.tankGuard`, `Move.tank`; `decide` lifts a move over the guard to Approve with "hurts the
  tank: …" (`TANK_EXEMPT`: the lineup and reads).
- `apps/web`: `/l/[league]/tank`; `lib/data.ts` `openTankMoves`; `lib/todo.ts` `moveGain` leads with the tank line.
  The weekly report's Hawks section adds the line and the hurting call-ups.

### The weekly GM report (Dec 6 2026, Session 5q)
- `@fa/planner` `weekly-report.ts` (`./weekly-report`): pure `buildWeeklyReport` from what the jobs stored, sections in
  order: the Hawks' tank (record, rank from the bottom with ties as a span, the bottom-3 chance and its move since the
  finish-odds run a week before, the projected rank, #1 pick, the other 2027 firsts), trade talks (the open offers
  list's open rows with whose move, the week's Done / Dead, pitches waiting for Approve), the G League (`hawks-gleague-plan`
  spots, bids, budget; two-way count from FODS's My Team; the switch deadline), the deadlines within 45 days (the
  calendar), HypeSeason (record, seat, playoff and title odds, the week's chance, lineups waiting), the autopilot (Stop,
  the week's confirmed / failed ledger moves, the journal's outcomes, what waits on Kyle as the app badge counts it).
  The push is one line a section; a missing input makes its section say so.
- `apps/worker` `lib/weekly-report.ts` (`gatherWeeklyReport`: only the needed jsonb fields of each snapshot, each part on
  its own), `trigger/weekly-report.ts` (task `weekly-report`, micro): saves a `weekly-gm-report` snapshot (no league)
  and pushes it (group `report`, rings: Kyle asked for it; the inbox row's id is the week's, so a retry sends nothing
  twice). Booked by `daily-planner` for 6:00 PM Pacific each Sunday (`weeklyReportBooking`); no schedule, no site
  read, no Browserless unit. Started by hand from Trigger.dev → Tasks → weekly-report → Test.
- `apps/web` `/report` (linked on Home): the newest report, every section's lines.

### The league admin desk (Dec 8 2026; `docs/ADMIN-DESK.md`)
- `leagues/hawks/admin-desk.json` (rulings and questions, each with its source) read by `@fa/planner`
  `nba/admin-desk.ts` (subpath `nba-admin-desk`): `parseAdminDesk`, `rulingCandidates` (the commissioner's posts in his
  channels or a DM that match an open question's `words`), `rulingCandidatePush`, `askMemphisText`, `deskBoard`,
  `commissionerDm`.
- `apps/worker` `lib/admin-desk.ts` `scanRulings`, run by `hawks-slack` after each read (not on a backfill): the
  `admin-desk-candidates` snapshot (candidates + pushed ids, 200 kept), one push each for a post under 48 hours old, at
  most 3 a read. Never fails the read.
- `@fa/db` `recordDeskDecision` (league settings `deskDecisions`: Confirm / Not a ruling per post).
- New action type `league_message` (migration 0018) and autopilot kind `commish_question` (tier `kyle`): the site's
  Ask Memphis makes a by-hand row (alerted, the DM in its `todo`); on `approve` an awaiting-approval row that
  `lib/pitch-send.ts` pushes and sends like a pitch (`SEND_TYPES`; the 9 AM pitches-only push leaves it out).
- `apps/web` `/l/[league]/admin` (tab "Admin"), `lib/admin-desk.ts` (`adminView`, `askMemphis`), actions
  `saveDeskDecision` and `askMemphisAction`.


### The daily GM session (Dec 8 2026; `docs/GM-SESSION.md`)
- A claude.ai scheduled task (fresh session each morning about 9:15 AM PT, the `fantasy-autopilot` environment, the
  Supabase connector only) follows the runbook: it reads the stored talk, ledger, deadline board and brainstorm, writes
  the GM's read of each conversation, drafts at most 5 replies and finds rulings, then submits one SQL statement
  (`gmSubmitSql`): a `gm-session-draft` snapshot and a `read_requests` row (kind `gm-session`, target the draft id).
  `pnpm gm:check <file>` (`tools/gm-check.ts`) validates the output and writes that statement. No migration.
- `@fa/planner` `nba/gm-session.ts` (subpath `nba-gm-session`; pure): `gmSessionSchema` / `parseGmSession` (strict zod,
  version 1; a reply only with action `reply`; no conversation twice), `checkGmReply` (a 1:1 DM, `replyTo` a post of
  theirs in that conversation and in the talk, under 72 hours, unanswered by Kyle since, the team matched, no word of
  Claude, an assistant or a bot, no ping or link, under 300 characters, every player's last name in the text; a
  words-only `dm_reply` that reads as a trade refused), `acceptMismatch` (an accept must be a version of their offer,
  read whole), `resolveAssets` (names to ids on the two rosters, never guessed), `gmReplyPush`, `gmSummaryPush`,
  `gmWeek` (the Sunday report's section, `weekly-report.ts` `gmSection`).
- `apps/worker` `lib/gm-session.ts` `runGmIntake`, run by `hawks-read` when `hawks-execute` (or `scans-dispatch`) starts
  the request (`lib/hawks-reads.ts` dispatch, `ReadDeps.gm`): a draft is taken once; a refused schema refuses all of it;
  each reply is checked, a trade reply graded with `gradeTrade` on the brainstorm input of the newest league map (a
  counter that costs the other team more than 1 point a game refused: Kyle's "realistic asks"), then
  `decideAndRecord` (`dm_reply` / `trade_counter` / `trade_accept` / `offer_decline`, all `approve`) and `recordPitch`
  (a Hawks `trade_propose` row with `payload.gm`, `ideaKey` `gm:<replyTo>`; none while another reply to that owner
  waits), pushed with Approve / Reject and armed, sent by `sendSubmittedPitches` like a pitch. Rulings go into
  `admin-desk-candidates` (`by: "gm-session"`, `read`) with a push each. One summary push (info) and a `gm-session`
  snapshot (`GmSessionRecord`, period key the Pacific day).
- `@fa/autopilot`: new message kind `dm_reply` (tier `approve`). `apps/web` `/autopilot#gm` (`components/GmDesk.tsx`):
  the newest session's reads, drafts and their checks, the week's other runs.

### Baseball groundwork (Dec 8 2026; `docs/LEAGUE-INTAKE.md`, `docs/MLB-DATA-SOURCES.md`)
- `@fa/core` `Sport` and the database's `sport` enum (migration 0019) gain `mlb`; `@fa/rules` `Ruleset.sport` too. MLB
  rulesets take effect by date (the loader's "by date, not week" check now covers every sport but the NFL).
- `@fa/rules` schema: points rules may apply to `"*"` (`ANY_POSITION`: any player whose line has the stat; the loader's
  conflict check treats it as overlapping every position); `Category.ratioOf` takes stat sums and a `scale`;
  `Category.sumOf` (signed sums: net steals) and `Category.qualifier` (an innings minimum: `lose` or `void`); `Roster.minors`
  (slot `MIN`, reserved; `isEligible` reads `RosterPlayer.minorsEligible`; `rosterCapacity` counts it); `Ruleset.limits`
  (`UsageLimit`: innings caps, starts per week, games per position; each cites its source). Existing rulesets are
  unchanged (`limits` defaults to `[]`).
- `@fa/rules` `intake.ts`: `LeagueIntake` (fields with question, why, kind, required, status, answer, source),
  `checkIntake` (sources listed, answers shaped, quotes found word for word in each source's `textPath` text by
  `quoteMatch`: exact, `spacing` for a PDF's split words, or missing), `promoteIntake` (the draft ruleset once nothing
  required is unknown; doubts → `disputed` provisions, open questions → `ask-commissioner`). `tools/league-intake.ts`.
- `@fa/scoring`: `scorePoints` honours `"*"`; category leagues get `addStatLines`, `categoryValue`, `compareCategories`
  (head-to-head, qualifiers) and `rotoPoints` (ranks, shared ties, the unqualified last). `scoreStatLine` still refuses a
  category league.
- `@fa/ingest` `src/mlb`: `readRData` (R serialization, XDR v2/v3), the canonical MLB season line (`lines.ts`: b_* / p_*
  keys, `mlbSeasonAge`, `withDerivedMlbStats`), `lahmanSeasonLines` / `lahmanPeople`; `SOURCES` `lahmanRData`,
  `chadwickRegister`, `mlbStatsApi`. `@fa/backtest` `loadLahman` (files + `xz`); `tools/mlb-history.ts`.
- `apps/worker`: `JobLeague.sport` includes `mlb`; `mlbSeasonAt` (from November, the next season) dates an MLB
  league's inbox season (`@fa/db` `noticeSeasonStart("mlb", s)` = Nov 1 of s − 1). No job runs for an MLB league: the
  planner books only `nba` (Hawks) and `nfl` leagues. `apps/web` `ladderTypes` / `pauseTypes`: none for `mlb`.

### The baseball league's Slack (Dec 9 2026; `docs/SLACK-INTEL.md` → The baseball league's workspace, SETUP §16)
- `@fa/planner` `mlb/league-slack.ts` (subpath `mlb-league-slack`; pure, fixed rules): `digestBaseballSlack` (channels
  with topic, purpose and counts; `commissionersOf`: `slack.json`, else admins and owners, else a name with
  "commish"; links by kind with `fantraxLeagueIdOf`; posts tagged `dm`, `about-me`, `ruling`, `deadline`, `new-owner`,
  `announcement`, `rules-doc`, `platform-link` (a link only on its first sighting, `linkKey`); pins), `pushable` (never
  Kyle's own or a bot's), `baseballPushFor` / `baseballPushes` (`MAX_BASEBALL_PUSHES` 4, in `TAG_ORDER`),
  `firstReadPush` (the backfill's one summary).
- `apps/worker` `lib/baseball-slack.ts` `readBaseballSlack`: `whoami` checked against `leagues/baseball/slack.json`
  `workspace` / `notWorkspaces` (`WrongWorkspaceError` before anything is read); `searchSince` from the newest stored
  message minus 2 days (90 days the first time); pins once a Pacific day (a `missing_scope` skips them, one channel's
  refusal skips that channel); de-duplication over 120 days; snapshots `baseball-slack-messages`, `baseball-slack-digest`,
  `baseball-slack-pushed` with no league; pushes only posts under 24 hours old, none on a truncated read, a failed push
  retried next read. `baseballSlackFailed`: a refused or wrong-workspace token is a non-blocking
  `baseball-slack-login-required` exception (league null) and one push; no token is not an error.
- `apps/worker` `trigger/baseball-slack.ts` (task `baseball-slack`, micro, 180 s, no retry, no schedule): started by
  `hawks-slack` when `SLACK_BASEBALL_USER_TOKEN` is set (`env.slackBaseballToken`), idempotency key per UTC hour; its
  pushes go through `push()` (group `intel`, kind `baseball-slack`, league null, notice id per post).

### The baseball GM desk (Dec 10 2026; `docs/BASEBALL-DESK.md`)
- `@fa/connector-fods` `baseball.ts` (FODS's `/baseball/` side; verified on the pages of Dec 10 2026 in
  `fixtures/baseball/fods/`): `BASEBALL_LEAGUE_IDS` (MLB, AAA, AA, High A), `baseballUrls`, `baseballDollars`,
  `contractCell` (a dollar figure, a word such as `TC` / `ARB1` / `UFA`, or null for "--"), `parseBaseballRoster`
  (counts with max and note, financials by row and year, players by `data-player-id` with status, options and contract
  by year, dead cap, the team id from Propose Trade), `parseBaseballActivity` (`activityTime`: FODS's log is UTC),
  `parsePendingBids`, `parseWaivers`, `parseTradeBlock`, `parseBaseballCalendar`, `baseballPageState` (title, text,
  `structuredText` lines and tables of an offseason page, forms, selects, dialogs, buttons and "Nh Mm left" countdowns
  removed, so a page only changes when its state does).
- `@fa/planner` `mlb/desk.ts` (subpath `mlb-desk`; pure, structural copies of the connector's types):
  `buildBaseballDesk` (sections matters / team / moves / market / windows / calendar / slack / reads; what matters, in
  order: counts over a limit (not extensions or restructures), Gwinnett's roster changes, moves naming Gwinnett, AAA
  trades, NL East rivals' adds, new bids, new waivers, an offseason page's change (`stateChange`, compared by
  `stateKey` with sorted cells: jsonb reorders keys), new calendar dates, a date 7 / 3 / 1 / 0 days away; push at most
  6 lines; the first read one summary), `deskBaseline` (the last read, each missed page filled from the newest of the
  last 7 that had it), `keptActivity` (60 days, at least 30 rows), `rostersDue` (Sundays since Dec 11 2026, `desk.json` `rostersWeekday` 0, or 8 days without).
- `apps/worker` `lib/baseball-desk.ts`: `baseballDeskConfig` (`leagues/baseball/desk.json`), `deskStartKey` (the
  Pacific date from `readAfterHour`), `getBaseball` (only `/baseball` paths; a page answered off `/baseball` is
  `NotBaseballPageError`), `readBaseballDesk` (a sign-in stop ends the read, another page failure goes to `missed`),
  `runBaseballDesk` (snapshots `baseball-desk-read`, `baseball-league-rosters` on roster days (`{readAt, leagueId,
  teams[], carried?}`: `carryMissedRosters` keeps a team whose page failed from the last read, marked `carriedFrom`),
  `baseball-desk`, all with league null; one push when something matters; closes `baseball-desk-failed`; prunes at 45 days, never the newest of a
  kind), `baseballDeskFailed` (that exception, non-blocking, and one push while it lasts; a sign-in also opens the FODS
  hold, which a read that gets in closes: BUG-027).
- `apps/worker` `trigger/baseball-desk.ts` (task `baseball-desk`, the Hawks' executor concurrency slot, 1 attempt, 600
  s, no schedule): started by `hawks-slack` with the key `baseball-desk-<Pacific date>` once `BROWSERLESS_TOKEN` is
  set; `push()` group `intel`, kind `baseball-desk`, league null, path `/baseball`.
- `apps/worker` `lib/hawks-reads.ts`: the `fods-page` read also takes `/baseball/(roster|player)/<uuid>` and the
  baseball side's read pages (`/baseball`, `/baseball/<page>` from `BASEBALL_READ_PAGES`: the desk's and the deep
  dive's, with only league_id, year, transaction_type, team_id, sort, season, page, position, type, q or pos in the query (q and type since Dec 22 2026: the free-agent search as the moves run sends it); never a
  submit, accept, drop or extension path); `captureLeague` stores a baseball capture with no league (the Hawks'
  otherwise).
- `apps/web` `app/baseball/page.tsx`: the newest `baseball-desk` snapshot ("Gwinnett desk"), linked from home.

### Gwinnett's offseason autopilot (Dec 11 2026; `docs/BASEBALL-OFFSEASON-AUTOPILOT.md`)
- `@fa/rules` `baseball-bids.ts`: `BID_MULTIPLIERS` (1-5 years: 2.0 / 1.8 / 1.6 / 1.4 / 1.2), `bidPoints(years, aav)`
  (years × AAV in millions × multiplier, to hundredths), `aavForPoints` (the AAV that reaches a point total, up to a
  $10,000 step), `BID_STEP_POINTS` 1.
- `@fa/connector-fods` `browser.ts`: write kinds `baseball-bid` (`/baseball/bid`) and `baseball-restructure`
  (`/baseball/restructure`); `/baseball/extension` and `/baseball/real-life-extension` refused with the other forbidden
  paths. `baseball-moves.ts` (verified on the pages in `fixtures/baseball/fods/moves/`): `parseBaseballPlayerPage`
  (status, team, contract by year, the bid form, the spring-training invite, the current bid and its end, Bid History,
  the restructure form), `parseBaseballFreeAgents` (columns by header: a 2026 Pts column since Dec 16), `parseBaseballPendingBids` (no table
  is empty only on FODS's words: "No pending bids found.", and "No MLB pending bids found." since Dec 23), `parseBaseballMyBids`, `highBid`,
  `findLeagueFreeAgent` (AAA's own market: uuids differ by league; the caller's list read first, then the search by
  whole name and by surname, the pending bids, and up to 4 pages of FODS's free-agent list from the top,
  `readBaseballFreeAgentList`, when no list was given; pending bids that do not read and no find is an error, never
  "not in the market"), `submitBaseballBid` (read first:
  already high → confirmed, not posted; outbid → failed, not posted; then the urlencoded form and the Bid History
  re-read), `restructuresLeft`, `submitBaseballRestructure` (roster count, the form's years, no earlier restructure
  unless allowed, at most half, $10,000 steps; the multipart form; confirmed when the contract re-read moved by the
  amount; FODS's `{error}` with the contract unchanged is a clean failure; a counter that names the player after the
  post, the contract unchanged, is a request for the commissioner, confirmed with `request: true`, and one that names
  him before it means the request is in, nothing sent: `restructureNames`).
- `@fa/planner` `mlb/offseason-moves.ts` (subpath `mlb-offseason-moves`; pure): `validateOffseasonMovesPlan`
  (`leagues/baseball/offseason-moves.json`), `offseasonOver` (`activeUntil`), `planOffseasonMoves` (the bids in order
  under taxLine + overMax with what the earlier targets hold, raises at the high bid + 1 point up to the walk-away,
  the k-th backup after k lost primaries, Kyle's no read as "not at this price" (`turnedDownAt`: the same years and
  AAV, to the $10,000 the ask shows, are not asked again, another price is; he is not lost; `REJECT_MEANS` on every ask;
  his card of Dec 24 2026, audit U-07), signed elsewhere, open rows, quiet days for expired and failed
  rows; a bid with `open: "answer"` waits, holding its price, until another team bids or the plan's `lateFrom`
  (Pacific day) comes; the restructure's checks; `tenderNotice` from the team-control page: open only once it shows the season's TC salary, the calls split by the page's table and FODS's contract words (ARB years off the page), the reminder `remindDays` before the deadline from FODS's calendar (`tenderDeadlineFrom`), `tenderPush`), `offseasonMovesPush`,
  `commitmentText` (each bid's and walk-away's whole commitment beside the AAV in every ask, audit D-28).
- `apps/worker` `lib/baseball-moves.ts`: `startBaseballMovesIfDue` (today's desk read in, today's plan not saved, the
  offseason not over; the caller adds the global idempotency key `baseball-moves-<Pacific date>`, `-nodesk` added for a
  start from 11 AM without today's read, so the read coming in later still starts the day's run; after a FODS sign-in
  stop, `-sN`, and no start while the hold is open or after 6 stops a day: BUG-027), `runBaseballMoves`
  (the desk read ≤ 30 h old; `readOffseasonMarket` in the read-only browser; the `baseball-moves-plan` snapshot;
  `decideAndRecord` kinds `offseason_bid` / `restructure`; `recordIntent` `fa_bid` (payload `{player, fodsId, years,
  aav, points, maxAav, source: "offseason"}`) or `restructure`, awaiting approval for 30 h and armed for
  `hawks-execute-now`, even at `auto`; one push; the tenders' opening push and one reminder before the deadline, `tenders-open:` / `tenders-remind:<season>` in `baseball-moves-pushed`),
  `executeBaseballSubmitted` (every submitted Gwinnett `fa_bid` (any source) and `restructure`: exceptions, pause,
  level, auto-submitted, expiry and fresh-status checks, `bidPayloadProblem`, then the senders; a post the re-read does
  not show raises a non-blocking `unverified-write`; a throw before FODS answered leaves the rest approved),
  `baseballMoveOutcomePush`, `notifyGwinnett` (league `gwinnett`, tag baseball, `/l/gwinnett/activity/<id>`).
  `lib/hawks-reads.ts` `openFods({ writes })` takes any write kind but the lineup.
- `apps/worker` `trigger/baseball-moves.ts` (task `baseball-moves`, the Hawks' executor concurrency slot, 1 retry, 300
  s, no schedule); `trigger/hawks-execute.ts`: each pass sends the approved rows in a browser opened for the two writes,
  then starts the morning run when due.

### The rival bid watch (Dec 16-17 2026; `docs/BASEBALL-BID-WATCH.md`)
- `@fa/connector-fods` `baseball-moves.ts`: `baseballBidHistoryUrl` (`/baseball/bids/history?league_id=&type=mlb`),
  `parseBaseballBidHistory` (every team's bids; a row kept only when its points are FODS's own for its years and AAV
  and the AAV is at least $700,000: the MLB tab's minor-league and international rows dropped; FODS's zone-less time
  read as UTC), `readBaseballBidHistory`; `highBid(page, { since })` (an earlier season's rows on his page are no high
  bid now; it returns the high row's terms and time); `submitBaseballBid` `since` and `onlyOver` (a stretched raise
  posts nothing unless that team holds the high bid).
- `@fa/planner` `mlb/bid-watch.ts` (subpath `mlb-bid-watch`; pure, zod): `parseBidWatchConfig`
  (`leagues/baseball/bid-watch.json` with the rival tracker's `RivalsConfig`), `stretchRivals` (division teams
  whose direction is compete), `stretchCap`, `valuePerPar` (median of value over best-slot PAR), `offseasonBids`,
  `auctionsOf`, `readClock` (rolling 48 h, fixed close, unknown), `overlayMarket` (the morning's market with the newest
  pages laid over it; `ended` for an auction gone from the pending page), `watchBids` (targets with the answer and the
  stretch: min(20% past, the race value = the PAR the player adds to the rival × value per PAR × `denyWeight` over the
  contract's compete weights); teams with leads and room after their tenders and leads; the market's share; fresh bids
  against the last watch's `seen`; `live`; `matters`; five site sections), `pacificInstant`, `passDue`,
  `endGameBooking`, `bidWatchPush`. `mlb/offseason-moves.ts`: `LedgerBid.id`, `MarketEntry.high` terms, `endsAt`,
  `ended`; `OffseasonState.stretch` / `closeAt` / `lastCallHours`; `supersede` (an untapped ask another bid passed, or
  moot: signed or closed), `ProposedBid.vs` / `stretch`.
- `apps/worker` `lib/baseball-bid-watch.ts` (`bidWatchConfig`, `readBidMarket` (pending + history, a page's failure is
  `missed`, a sign-in stop thrown), `watchContext` (values, the 30 rosters with division teams carried, the desk's
  Gwinnett roster, the last watch), `saveWatch` (`baseball-bid-watch`, league `gwinnett`, period `<day> morning`, `<day>
  <slot>` or `<day> end <endsAt>`), `watchPasses`, `cancelSuperseded` (awaiting approval or proposed → cancelled by
  `planner:baseball-bid-watch`), `bookEndGame`, `watchSummary`), `lib/baseball-bid-watch-pass.ts` (`startBidWatchIfDue`,
  `runBidWatchPass`: after the morning run, while the last watch is live, inside the caps; the pending page must read
  or nothing is planned; restructure and tenders left to the morning), `lib/baseball-moves.ts` (`runBaseballMoves`
  reads the two pages and builds, saves and pushes the morning's watch and books the end-game pass;
  `recordOffseasonMoves` shared, its single Approve push naming the ask it replaces, each row's first step in one
  transaction with the row (audit R-01), today's rows an earlier pass never pushed swept in and each row pushed once
  by the `baseball-moves-pushed` ids (audit B-19; the morning passes its own set and saves it with the tenders', a
  watch pass reads and saves them itself); `bidPayloadProblem` with the stretch; the executor runs the ceiling check
  of the moment (audit S-04), then passes `since` and `onlyOver`), `trigger/baseball-bid-watch.ts` (task
  `baseball-bid-watch`, the executor's concurrency slot, 1 attempt, no schedule, a heartbeat, FODS opened with the kept
  session and the login hold; books its own end-game run with the global key `baseball-bid-watch-<key>`),
  `trigger/hawks-execute.ts` (starts a slot pass when due).
- `apps/web` `app/baseball/bids/page.tsx`: the newest `baseball-bid-watch` snapshot, linked from `/baseball`.

### Gwinnett's trade agent (Dec 11 2026; `docs/BASEBALL-TRADE-AGENT.md`, SETUP §17)
- `mlb/src/fa_mlb/trade_offers.py` (`fa-mlb offers`, or `fa-mlb trades --offers PATH`): the trade finder's tables or
  run → `leagues/baseball/trade-offers.json` (version 1; offers in pitching order: package, listed gets, other gets,
  moves; each with a stable `key` from team, give (with `@50` for a 50% cover) and get, FODS ids by name from the
  30-roster file, a namesake on one team left without one, both sides' gains, the neutral balance, `givesCore`).
- `@fa/planner` `mlb/trade-agent.ts` (subpath `mlb-trade-agent`; pure, zod): `parseTradeSheet` (a key twice or a cover
  over 50% refused), `parseTradeAgentConfig` (`leagues/baseball/trade-agent.json`: settings and `owners` by Slack user
  id; one user on two teams refused), `pitchText` (one question; "for nothing back" for a move; the cover), `pickPitches`
  (the checks in the doc's order, `pitchesPerDay` counting the rows made today, one team and distinct players per
  pass; `stop` for an old sheet or no fresh Gwinnett read), `teamStates`, `readReply` (counter > pass > yes > question
  > other, fixed words), `trackTalks` (a DM's messages after the pitch's ts; "mine" = not from the owner's user id;
  pass closes, a FODS "Trade" row after the send naming a player closes as traded, `quietAfterDays` closes), `talkPushes`
  (one per talk with new answers, titled by the newest that says something), `talkPostIds`, the snapshot kinds
  `baseball-trade-agent` and `baseball-trade-talks` and their shapes. Round 2 (Dec 16 2026): the sheet's optional
  `base`, `fills2027` and `partnerTalentRatio`; the settings' `kinds` (an offer of another kind skips first);
  `pitchWhy` (the 2027 slot, lineup points and salary for Gwinnett, the partner's gain, ratio and block) on each pick.
- `mlb/src/fa_mlb/trades.py`, round 2: `Realism` `talent_floor`, `min_lineup_2027`, `core_gives`, `rebuild_youth`,
  `young_age`, `core_allowed` (`Finder.may_give`: a core player goes only when named; `trade_offers` marks such an
  offer `allowCore`), `keep` (never offered, core or not; wins over `core_allowed`); `Finder.unrealistic` (the floor, youth for rebuilders and retoolers, prospect block notes),
  `talent_ratio`, `fills`; 120 targets; the block from the newest `trade-block-aaa-*` (`.json` from the desk too).
- `mlb/src/fa_mlb/trades.py`, Jan 1 2027: `Realism.cover_seasons` (`trades.rules.coverSeasons` 1, the commissioner's
  answer of Dec 29 2026): a cover holds for the current season only in `Side.gain`, `surplus_view`, `receive_view` and
  `neutral_balance`; the team that gets the player pays his later years in full.
- `apps/worker` `lib/pitch-send.ts`: `recordPitch` keeps an optional `why` in the explanation and
  `pushWaitingPitches` adds it after the tank line, then `cannotSend` (round 2). Since Dec 11:
  `recordPitch`, `pushWaitingPitches` and `sendSubmittedPitches` take a `leagueId`
  (default `hawks`); `PitchPayload` gains `workspace`, `toUser`, `toName`; the send skips a row whose `workspace` is not
  the sender's (`opts.workspace`), and says `opts.noSender` when there is no sender.
- `apps/worker` `lib/baseball-trades.ts`: `planBaseballPitches` (nothing before the `gwinnett` league row; picks only
  in `PICK_HOURS` 9-19 Pacific; `decideAndRecord` kind `trade_pitch` with the counterparty's rows today and last send;
  every pick recorded as `ask` (24 h) whatever the tier; the run's snapshot saved only when it changed in the day;
  `pushWaitingPitches` for league `gwinnett`, "your AAA Slack", with `CANNOT_SEND` when `sendReady` is false: the
  `baseball-slack` task passes whether `SLACK_BASEBALL_SEND_TOKEN` is set), `sendBaseballPitches` (only when a row is submitted;
  `auth.test` of `SLACK_BASEBALL_SEND_TOKEN` must name `slack.json` `workspace`, else nothing is sent),
  `trackBaseballTalks` (sent pitches from confirmed rows' `platformRef`, the desk's transaction log; told post ids kept
  in the talks snapshot; returns the post ids it covers), `notifyTradeAgent` (`composeAlert` with Approve / Reject or
  info, path `/l/gwinnett/activity/<id>`, tag baseball). `lib/env.ts` `slackBaseballSendToken`.
- `apps/worker` `lib/baseball-slack.ts` `readBaseballSlack` takes `talks` (the tracker; its post ids are left out of the
  read's own DM push; a failure is a note). `trigger/baseball-slack.ts` passes it, then runs `planBaseballPitches`
  (after a failed read too) with the wake token for `hawks-execute-now`; `trigger/hawks-execute.ts` runs
  `sendBaseballPitches` after the Hawks' pitches, one outcome push each.
- `apps/web` `app/baseball/trades/page.tsx`: the talks, today's picks, the offers that wait and why; linked from
  `/baseball`.

### Gwinnett's lineups and pickups (Dec 11 2026; `docs/BASEBALL-LINEUPS.md`)
- `@fa/connector-fods` `baseball-lineup.ts`: `parseBaseballLineupPage` (FODS's `/baseball/lineup` form: team, date,
  each row's `slot[<uuid>]` select, eligible slots, locked rows after first pitch, MINORS rows unmovable, the caps from
  the page's footnote; since audit X-04 it fails closed: any lock sign in a row (a `locked` class on it or anything in
  it, a lock icon, a disabled select, a hidden slot input, `data-locked`) is `locked`, any IL/IR tag, class or slot is
  `il`, and a selected slot it does not know is `held`, never moved), `setBaseballLineup` (posts `/baseball/lineup/submit` urlencoded with every movable row, then
  re-reads the page: confirmed only when each wanted slot reads back; a locked or ineligible slot is refused before the
  POST; `instead`, since audit D-20: a lineup to save in its place on the same read when the wanted one cannot go,
  checked the same); `baseball-roster-moves.ts` `moveBaseballPlayer` (JSON `{player_id, team_id}` to `/baseball/roster/move/{option,26man,
  40man,il,activate}`, IL with `duration` 10/15/60, confirmed by the roster page's re-read); `baseball-players.ts`
  `parsePlayerDatabase`, `findBaseballFreeAgent` (full name, then last name; found, owned, ambiguous). Write kinds
  `baseball-lineup`, `baseball-roster-move` (write gate: DFA, waive, restricted, trade-block, update-info and
  position-swap refused); `remote-browser.ts` posts JSON only for a named write.
- `@fa/ingest` `mlb/schedule.ts` (MLB Stats API schedule with probables and posted orders: `parseMlbSchedule` by
  `officialDate`, `teamDays`, `firstPitchOf`), `mlb/transactions.ts` (`parseMlbRosterEvents`: IL placed, transferred,
  activated, optioned, called up, DFA, released; trades left out; `mlbPeopleUrl` / `parseMlbPeople`: where MLB has a
  player now from his current roster entries, an MLB club's A/D*/MIN-RM, else a farm or winter club, else none;
  `ilStandings`: the IL as it stands from that read, today's moves winning, for the IL moves since audit R-12), both
  under `SOURCES.mlbStatsApi`'s terms.
- `@fa/planner` `mlb/lineup.ts` (subpath `mlb-lineup`): `DayRate` (per start, start rate, SP per start, RP per
  appearance), `readDayRates`, `parseDayRatesFile` (the rates file by its shape, audit H-17: `mlb/file-check.ts`
  `checkedFile`, also behind `parseMlbValuesFile` and `parseMatchupFile`), `rateFor` (FODS id, else MLBAM id, else a name one player holds: the lineup, the IL
  moves and the call-ups find a player the same way since audit H-16), `projectPlayerDay` (no game 0, a hitter not in a posted order 0, an SP only when the
  probable, an RP by appearance rate), `mlbAway` (audit D-18: MLB's IL, the minors or no club → 0 unless in today's
  posted order or a probable; today's MLB move wins over the roster read), `planBaseballLineup` (the exact optimizer on the smaller of FODS's and the CBA's
  caps; FODS's `BENCH` is the rules' `BN`), `replanLineup` (the same optimizer by an approved plan's values on a page
  read later: audit D-20), `lineupPushText`; `mlb/pickups.ts` (subpath `mlb-pickups`): `pickupIdeas`
  (a free agent or waiver player against the weakest starter, reliever or fifth starter, rest of season, one-year bid at
  the minimum with a max by gain, needs a 40-man or 26-man spot named), `ilMoveIdeas` (MLB's IL into FODS's IL with a
  call-up, 40man then 26man for a minor leaguer off the 40-man; an activation options someone first), `callUpIdeas`
  (a minor leaguer MLB has on an active roster up for the active player of his side who scores least now, never one
  of the last two catchers for a non-catcher (also on an IL activation), the
  starters counted by `fodsSpCounts`, every pitcher listed at SP, SP/RP too (the commissioner, Dec 29 2026); option,
  40-man, call-up; a player who cannot be optioned is
  a need, no steps; `docs/BASEBALL-SPRING.md`).
- `apps/worker` `lib/gwinnett.ts` + `trigger/gwinnett-lineup.ts` (task `gwinnett-lineup`, the executor slot, 600 s):
  `gwinnettMorningBooking` (booked by `daily-planner`; in the 7 days before Opening Day a spring roster check:
  `runGwinnettSpring`, the call-ups only, snapshot `gwinnett-roster-check`, MLB's Opening Day checked against the
  config, exception `gwinnett-season-dates`), `seasonDatesToRead` / `gwinnettSeasonDatesCheck` /
  `raiseGwinnettSeasonDates`, `gwinnettRatesCheck` (audit H-17: the day rates made before the player values, told with
  the same checks before Opening Day) (audit R-23: from Feb 1 the news watch's morning read checks MLB's dates for the config's
  season and, once the config's season is a past year, says it has run out; at most one push a week while it stands), `gwinnettFollowUps` (2-hour slates, 40 min ahead; with more slates than runs, the slates with the most of
  Gwinnett's players, audit D-19), `gwinnettEarlyBooking` (audit D-21: the morning run, and the spring check on Opening
  Day's eve, read tomorrow's schedule in the same MLB connection and book a run 40 minutes before a first pitch earlier
  than the 8:30 run plus the lead),
  `runGwinnettLineup` (MLB first, so a later slate whose plan matches the saved one opens no browser; `set_lineup` through
  `decideAndRecord` at `auto`, `autoSubmit`, `setBaseballLineup`, snapshot `gwinnett-lineup`; the morning run proposes
  `roster_move` rows and on Mondays `fa_bid` rows (payload `source: "pickups"`, years 1) awaiting Approve, a waiver
  claim `alerted`), `executeGwinnettSubmitted` (run by `hawks-execute`: an approved `roster_move`'s steps in order, a
  partial failure raises `unverified-write`; an approved `set_lineup` that cannot go as approved is re-planned on the
  page read then, `approvedLineupInstead`, audit D-20; a `roster_move` from `policy:auto` refused). Exception
  `gwinnett-lineup-failed`. `lineupSaveAsks`: an automatic save waits for Approve while the ruleset is a draft
  (audit B-10) or `lineups.json` `gameDayCapture` is null (audit X-04).
- `apps/web` `/l/gwinnett/lineup` (`components/GwinnettLineup.tsx`): the newest `gwinnett-lineup` snapshot.
- **In-season blend** (model v5 stage 5, Dec 23 2026; `docs/BASEBALL-MODEL-V5.md`, `docs/BASEBALL-LINEUPS.md` → In
  season): `@fa/planner` `mlb/in-season.ts` (re-exported by `mlb-lineup`): `battingPoints`, `corePoints` (no QS,
  no-hitter, perfect game), `blendRate`, `inSeasonRates` (each rate moved by its unit × (blend − p0), all three maps).
  `DayRate.pre` (`preRate`, `preUnit`: optional columns, `IN_SEASON_COLUMNS`); `dayRateFromValues` takes the values
  table's unrounded rates (`pts_per_pa`, `pts_per_out`, `outs_per_start`) and keeps a zero-time player at a start or
  appearance rate of 0. `@fa/ingest` `mlb/season-stats.ts`: `mlbSeasonStatsUrl`, `parseMlbSeasonStats`. `lib/gwinnett.ts`
  `runGwinnettDay` adds the two season-stats reads to its MLB connection when `lineups.json` `inSeason.on` and the
  day is past the regular season's start; a failed read warns and the run keeps the preseason rates.

### Gwinnett's pitching plan (Dec 16 2026; `docs/BASEBALL-PITCHING.md`)
- `@fa/ingest` `mlb/schedule.ts`: `mlbStartsScheduleUrl` (a date range, probables and venues), `parseMlbGames` (every
  game of every day; `parseMlbSchedule` is it filtered to one `officialDate`), `MlbGame.venueId`, `TeamDay.venues` and
  `TeamDay.starts` (each probable's opponent, home, venue); `mlb/team-stats.ts`: `mlbTeamSplitsUrl`,
  `parseMlbTeamSplits` (the 30 clubs' batting vs left and right, in the matchup study's counts).
- `@fa/planner` `mlb/pitching.ts` (subpath `mlb-pitching`; pure): the matchup file's types and `parseMatchupFile`, `offenseFeatures` /
  `matchupContext` / `contextTerm` (the study's features and the adopted arm's term; parity with Python checked on
  `fixtures/baseball/mlb/matchup-parity.json`), `clubGames`, `projectStarts` (announced probables, then each rotation
  carried forward, weighted by the study's hit rates), `fillPitcherSlots` (greedy on a transversal matroid, exact),
  `expectedDay`, `planPitchingWeek` (days, matchup periods, two-start pitchers), `slotAwareGain` (rest-of-season worth to
  the slots, six counted starters kept), `streamerIdeas`, `pitchingWeekPushText`. `mlb/lineup.ts` `projectPlayerDay` takes
  a `StartAdjust` (the start's term), `mlb/pickups.ts` `pickupIdeas` a `pitcherGain`.
- `apps/worker` `lib/gwinnett-pitching.ts`: `matchupFile`, `pitchingUrls` (two more reads in the lineup run's MLB
  connection), `contextFrom`, `startAdjustFor`, `planPitchers`, `planGwinnettPitching` (snapshot `gwinnett-pitching`
  each morning), `pitcherGainFor`; `lib/gwinnett.ts` wires them (`pitching` in `leagues/baseball/lineups.json`; a missing
  file or read leaves the lineup as before) and pushes the week on the pickups weekday (kind `gwinnett-pitching`, info).
- `apps/web` `/l/gwinnett/lineup` (`components/GwinnettPitching.tsx`): the newest `gwinnett-pitching` snapshot.
- `mlb/` `starts.py` (MLB's day lines and season schedules into `/mnt/project-files/mlb-pitching/`), `matchups.py`
  (the study's features, E, arms; `fa-mlb matchups file` writes `fixtures/models/mlb-matchups-<season>.json`),
  `studies/pitching_matchups_v1.py` (pre-registered).

### The weekly Gwinnett report (Dec 11 2026; `docs/BASEBALL-REPORT.md`)
- `@fa/planner` `mlb/strength.ts` (subpath `mlb-strength`; pure): `parseMlbValuesFile` (the values file by its shape;
  the worker's `mlbValues` throws on a file that is there and not of it, audit H-17), `hungarian` (maximum-weight assignment, a property
  test against every permutation), `hitterPar` (points − games × the slot's replacement rate), `bestPar`,
  `bestLineup` (9 hitter slots, 6 SP, 4 RP; a pitcher tagged RP or untagged relieves), `onTeamIn` (salary, TC, ARB… or
  an unsigned minor leaguer for the season), `playerNameKey` / `valueOf` (by FODS id, else by name among the model
  run's free agents for an id unknown at the run), `teamStrength`, `leagueStrength`, `leagueFarms`,
  `parsePitcherRoles` / `withPitcherRoles` (`offseason-2027.json` `bidStrategy.pitcherRoles`: a named pitcher fills
  only his role's slots; Justin's answer 4 of Dec 29 2026). A copy of `mlb/src/fa_mlb/league.py` `best_lineup`: within
  0.3 PAR of the planner's 30 teams on the Dec 10 rosters; `league.apply_pitcher_roles` is the Python side of the roles
  (called by `payroll.build`, `trades.find`, `offseason.build`; the bid run's `Strategy.apply_roles` reads the same list).
- `@fa/planner` `mlb/weekly-report.ts` (subpath `mlb-weekly-report`; pure): `buildGwinnettReport` (sections race /
  money / farm / moves / league, one push line each), `realCost` (FODS's buy-in to the line, the CBA's tax by band at
  the season's offense), `projectedSeeds` (division leaders, then wild cards), `reportSeason` (November on: next).
- `tools/build-mlb-values.ts` (`pnpm mlb:values`): the model's values and prospect tables → `fixtures/models/
  mlb-values-<season>.json` (shipped with the jobs by `repo-files.ts`).
- `apps/worker` `lib/baseball-report.ts`: `gwinnettReportConfig` (`leagues/baseball/report.json` + `desk.json`),
  `mlbValues` (the values file with the season's offseason plan's pitcher roles applied, for every job that reads it:
  the report, rivals, bid watch, deadline plan, draft board; no plan file, FODS's lists; a broken role list throws),
  `newestAndBefore` (a kind's newest snapshot and the newest at least 6 days older, else the oldest
  before it), `gatherGwinnettReport` (rosters, desk reads, the Slack digest's posts, the ledger of league `baseball`
  or any `mlb` league; each part on its own). `trigger/baseball-report.ts` (task `baseball-report`, micro, 2 attempts):
  a `baseball-weekly-report` snapshot (league null) and one push (group `report`, kind `baseball-report`, path
  `/baseball/report`, `alwaysRings`, notice id `baseball-report-<Sunday>`). `lib/bookings.ts` `baseballReportBooking`
  (Sundays 18:00 PT, key `baseball-report|<date>`), booked by `daily-planner`.
- `apps/web` `app/baseball/report/page.tsx`: the newest report, linked from `/baseball` and `/report`.

### The NL East rival tracker (Dec 16 2026; `docs/BASEBALL-RIVALS.md`)
- `@fa/planner` `mlb/rivals.ts` (subpath `mlb-rivals`; pure): `buildRivalTracker` (the division's strengths with
  `mlb/strength.ts`, the log since each roster read applied: signings in, releases out, trades left to the next read;
  each rival's dossier: direction, top players, thin spots, FODS's 2027 payroll and room, `tenderEstimate` (TC at the
  minimum; an arbitration player kept when his value covers `arbShare`), 40-man, farm, losses, block, leading bids;
  `freeAgentPool` (the values file's players on no roster for the season and its free agents by name, priced at
  `marketFactor` × value) and `bestResponse` (two greedy passes, by gain and by gain per dollar, the better total)
  for each rival not rebuilding, within its room after tenders; the threat (highest reach; a rebuilding team as it
  stands), its bid ceiling at 1-5 years, the contested free agents, its reach without its first target; the trade
  guard over the offer sheet's division offers), `trackerSections` (race / counters / one per rival / Gwinnett /
  moves), `whatMatters` (the morning's push, against the previous tracker), `parseRivalsConfig`
  (`leagues/baseball/rivals.json` + `desk.json`).
- `tools/baseball-rivals.ts` (`pnpm baseball:rivals`): the tracker on a rosters file from a session (a stored
  `baseball-league-rosters` payload or the project file `aaa-rosters-<date>.json`), `--market` for another price share.
- `apps/worker` `lib/baseball-rivals.ts`: `rostersWithDivision` (a division team missing from the newest read kept from
  an older one, `carried`), `startBaseballRivalsIfDue` (today's desk read in and no tracker today: key
  `baseball-rivals-<Pacific day>`), `gatherRivals`, `runBaseballRivals` (one a day unless `force`; the previous is the
  newest tracker of another day). `trigger/baseball-rivals.ts` (task `baseball-rivals`, micro, 2 attempts): a
  `baseball-rivals` snapshot (league null, period key the day) and at most one push (group `intel`, kind
  `baseball-rivals`, path `/baseball/rivals`, notice id `baseball-rivals-<day>`). Started from `hawks-execute`'s pass
  with a global idempotency key. No Browserless unit.
- `apps/web` `app/baseball/rivals/page.tsx`: the newest tracker, linked from `/baseball`.

### Gwinnett's 2027 trade deadline plan (Dec 16 2026; `docs/BASEBALL-DEADLINE.md`)
- `@fa/planner` `mlb/deadline.ts` (subpath `mlb-deadline`; pure): `parseDeadlineConfig`
  (`leagues/baseball/deadline-2027.json` + `desk.json`, and `offseason-2027.json`'s keep list and `bidStrategy.pitcherRoles`,
  applied to the values by `mlb/strength.ts` `withPitcherRoles`: a pitcher held to SP or RP fills only that role's
  slots, Justin's answer 4 of Dec 29 2026), `deadlineOf` (FODS's calendar row "Trade Deadline" for the
  season over the working date), `phaseDays` / `phaseOf` (preview, early, scout, deal, last call, closed, over),
  `racesOf` (each team's division and last-wildcard gaps on FODS's standings, a tie half a win; posture buy within
  `buyWithinSd` luck-widths, sell beyond `sellBeyondSd` on every route with `sellMaxGamesLeft` or fewer left, hold
  between and before `minGamesPlayed`), `assetsOf` (each rostered player: rest-of-season PAR and value, the model's
  dynasty row from `fixtures/models/mlb-dynasty-<season>.json`, rental, years after, salary, 26-man / 40-man / rights),
  `futureM` / `talentM` (controlled years only) / `neutralM`, `coreOf`, `buyOffers` / `sellOffers` (singles and pairs
  from a pool of the 25 best-value pieces and the `ballast` cheapest salaried ones; floors: both gain, the partner's
  share, the talent floor, the neutral gap, Kyle's ceiling and the $40M penalty, no future dumps, the package read
  exactly; even split; `pickOffers` caps a team and a player; `why` counts what each floor turned down),
  `buildDeadlinePlan` (the preview reads Gwinnett with the bid plan's primaries and money; in season roles from the
  standings, a table of ties read as no race), the sections and `mattersOf` (the push), `deadlineSheetOffers` and
  `withDeadlinePitches` (the trade agent's sheet with the day's pitches first; a stale finder sheet keeps only them).
- `@fa/connector-fods` `baseball.ts`: `baseballUrls.standings`, `parseBaseballStandings` (Division view: league and
  division from the headings, columns by header, T when shown, "—" as 0 GB, team logo id, seed class). The desk's
  morning read (`apps/worker` `lib/baseball-desk.ts`) reads it March to October into `BaseballDeskRead.standings`.
- `tools/build-mlb-dynasty.ts` (`pnpm mlb:dynasty`): the values model's league table into the dynasty file (per FODS
  id: age, 2027 surplus, compete / retool / rebuild readings, retool talent). `tools/baseball-deadline.ts`
  (`pnpm baseball:deadline`): the plan on a rosters file, with `--standings`, `--payroll`, `--as-of`.
  `tools/lib/baseball-roster-file.ts`: the project file's rosters into the desk's shape (shared with the rival tool).
- `apps/worker` `lib/baseball-deadline.ts`: `deskWithStandings` (a standings read up to 3 days old when the morning
  missed the page), `gatherDeadline`, `runBaseballDeadline` (one a day unless `force`; a `baseball-deadline` snapshot,
  league null, period key the day; at most one push: group `intel`, kind `baseball-deadline`, path
  `/baseball/deadline`, notice id `baseball-deadline-<day>`), `deadlinePitches` (today's `pitch`). Run in
  `trigger/baseball-rivals.ts` after the tracker (a failure there leaves the tracker's run standing).
  `lib/baseball-trades.ts` `planBaseballPitches` merges `deadlinePitches` ahead of the sheet. No Browserless unit.
- `apps/web` `app/baseball/deadline/page.tsx`: the newest plan, linked from `/baseball`.

### Gwinnett's money beyond 2027 (Dec 17 2026; `docs/BASEBALL-MONEY.md`)
- `mlb/src/fa_mlb/payroll.py` (`fa-mlb money`): `book` (Gwinnett's guaranteed contracts from the values run's FODS rows
  with `money-plan.json` gwinnettRead.contractChanges applied and re-priced, checked by `check_payroll` against FODS's
  Total Payroll row; the bid list's primaries found by FODS id; control years by `decide_control`: 2027 the tender list,
  later kept when value covers the cost, team-control depth at the minimum, an arbitration year never below the one
  before, `control.realLife` for FODS labels a year ahead of real life), `payroll` (parts: guaranteed, signings, control,
  extensions, dead 75/50, credits), `money_rows` (three readings of the line, `offenses`, tax at +$10M/+$20M),
  `release_options` / `pick_releases` (best league year; on the plan at $2M net and at most a quarter given up; by the
  day before the rollover), `extension_options` / `pick_extensions` (150% of the top year or the last arbitration year,
  windows, length by age, two a winter, latest window), `restructure_options` / `plan_restructures` (one a winter from
  2028, only to bring a season under), `strength` (each team's best lineup from its players under contract each season),
  `ceilings` (Kyle's 2027 ceiling: `offseason-2027.json` money.taxLine + budget.overMax, the file the jobs read it
  from), `fixture` (`fixtures/models/mlb-money-<season>.json`, with `readingAdjust` for each reading's own minimum).
- `@fa/planner` `mlb/money.ts` (subpath `mlb-money`; pure): `parseMoneyFile` (zod), `buildMoneyPlan` (FODS's Total
  Payroll + signings not on the roster + kept control years FODS shows no salary for; the plan's moves not made yet, a
  release done once he is off the roster; room per reading, Kyle's ceiling, the offense; sections; `mattersOf`: first
  build a summary, then releases due at 30 and 7 days, a release made, a signing landing, a season crossing the line,
  2027 past the ceiling, FODS's later payroll moving $1M+).
- `apps/worker` `lib/baseball-money.ts`: `gatherMoney` (`money-plan.json` season and questions, the fixture with Kyle's
  ceiling in force put over its copy (`gwinnettMoneyOrCopy`, audit H-14; the copy stands, with a warning, when the
  source can't be read), the desk's newest read, yesterday's plan), `runBaseballMoney` (one a day unless `force`; a `baseball-money` snapshot; at most one
  push: group `intel`, kind `baseball-money`, path `/baseball/money`, notice id `baseball-money-<day>`). Run in
  `trigger/baseball-rivals.ts` after the deadline plan (a failure there leaves the rest standing). No Browserless unit.
- `apps/web` `app/baseball/money/page.tsx`: the newest plan, linked from `/baseball`.

### Gwinnett's Rule V draft plan (Jan 1 2027; `docs/BASEBALL-RULE5.md`)
- `leagues/baseball/rule5.json`: each rule with its value, status (`fods` / `commissioner` / `working` / `unknown`) and
  a source it lists; `protectOpen`; the spring plan's planned 40-man adds; the planner's settings (`othersProtect`).
- `@fa/planner` `mlb/rule5.ts` (subpath `mlb-rule5`; pure): `parseRule5Config` (a rule citing a source not listed
  throws; pitcher roles by `parsePitcherRoles`), `readEligibleList` (any table: a player column or the first cell, the
  "R5" badge cut, the team by a cell naming a league team or the team column as FODS shows it, the Rule V year),
  `roomOf`, `rule5Dates` (FODS's calendar rows naming Rule V), `r5Year`, `buildRule5Plan` (eligibility by the list, else
  the marks; the other owners' protections guessed from their open 40-man spots; protect / your call / leave / check by
  rank among the players left; the 40-man at Opening Day with the tender and bid lists; the money line; picks with what
  each adds to the 2027 lineup; sections; `mattersOf`; a failed push's `untold` told first the next morning).
- `packages/connectors/fods` `baseballUrls.rule5Eligible`; the desk reads it as window `rule5-eligible`, marked `quiet`
  in `desk.json` (stored, shown, never a desk matter; `mlb/desk.ts` names at most 12 of Gwinnett's rows on a line).
- `apps/worker` `lib/baseball-rule5.ts`: `loadRule5Config`, `gatherRule5` (values via `mlbValues`, `offseason-moves.json`
  bids and tenders, the desk's newest read, the Sunday rosters, the deadline plan's money when under 1.5 days old,
  yesterday's plan), `runBaseballRule5` (one a Pacific day unless `force`; push, then a `baseball-rule5` snapshot; push
  group `intel`, kind `baseball-rule5`, path `/baseball/rule5`, notice id `baseball-rule5-<day>`). Run in
  `trigger/baseball-rivals.ts` after the money plan. No Browserless unit of its own.
- `apps/web` `app/baseball/rule5/page.tsx`: the newest plan, linked from `/baseball`.

### Gwinnett's rookie draft day board (Dec 16 2026; `docs/BASEBALL-DRAFT-DAY.md`)
- `mlb/` `src/fa_mlb/fypd.py` (`fa-mlb fypd --year`): the class file `fixtures/models/mlb-fypd-<year>.json` (every
  signed pick of the year's Rule 4 draft: bonus, slot, the bonus's pick on the rounds 1-10 slot table, value at the pick
  and at the bonus pick, the reading in use from `mlb/models/fypd-v1.json`; the slot table by overall pick) and the
  fypd-v1 study's rows (`studies/fypd_v1.py`, `PREREG-fypd-v1.md`: the bonus did not rank outcomes better, the pick
  stays).
- `@fa/planner` `mlb/draft-day.ts` (subpath `mlb-draft-day`; pure): `parseClassFile`, `parseDraftConfig`
  (`leagues/baseball/draft.json` + `desk.json`'s `myTeam` and `teams` as `franchises`), `pickNumber` ("1.05", "R2 P3",
  "#12"), `readDraftRoom` (closed / open / done by words; pick tables by a player column with a pick or round column,
  competitive-balance rows, the pool table or words, "on the clock"; `layoutKnown` false for an open room without a pick
  table), `slotPicks`, `poolFromSlots`, `simQueue` (log real pick + σ noise), `bestFuture` (the exact knapsack over the
  pool for the picks still to come: place q is there for the j-th pick when q − j ≥ the others' picks before it; the
  most value over every number of picks made), `planFor` (σ = 0, the picks named), `observedSigma` (σ matched by
  simulation to the room's picks), `weighCandidates` (shared seeded queues; every player's chance of lasting; candidates
  past `LONG_SHOT` the pool can pay with the later picks made, ranked by value plus the expected best later picks),
  `buildDraftBoard` (who is gone, Gwinnett's picks and pool, σ shrunk to the prior, the recommendation only from a live
  readable open room, the slot plans before the order is known, the trades, the notes, the push), `draftTrades`
  (another team's CB pick still to come: Gwinnett's gain with and without it and its slot money, the holder's value at
  the pick, the cheapest one or two prospects between them), `draftSheetOffers` / `withDraftPitches` (the trade
  agent's sheet, `source: "draft"`, the get a `pick`), `draftPush` (each event's key once: `open`, `next-<n>-<step>`,
  `made-<n>`, `done`, `layout`), `draftReadDue` (the live read cadence), `draftSummary`.
- `@fa/planner` `mlb/trade-agent.ts`: a sheet player may be a `pick` (never checked against a roster); source `draft`.
- `apps/worker` `lib/baseball-draft.ts`: `loadDraftConfig`, `loadClassFile`, `startBaseballDraftIfDue` (from
  `trigger/scans.ts` every 15 minutes: a live read when `draftReadDue` says so, key `baseball-draft-live-<quarter
  hour>`, else the morning's desk build once today's desk read is in, key `baseball-draft-desk-<day>`; global scope;
  live reads and failed reads (`baseball-draft-read-failed`) counted from the snapshots, the commissioner's newest Slack
  post with "draft" or "FYPD" from the stored hourly read), `gatherDraft`, `readRoomLive` (`getBaseball` from
  `lib/baseball-desk.ts`, now exported: `/baseball/draft-room` only), `runBaseballDraft` (a `baseball-draft` snapshot,
  league null, period key the day, `source` room or desk; the room's HTML as `baseball-draft-room-html` once a day, or
  hourly while unreadable; at most one push, notice id `baseball-draft-<year>-<first key>`, urgent for the clock and a
  pick made, sent before the board is stored and its events left untold when it fails (the Dec 17 audit's B-19 pattern);
  a failed live read pushed once a day while open), `draftPitches` (the newest open board's ideas, at most 2
  hours old) and `draftPitchStillGood` (board under 3 hours old, room open, the pick not made or passed).
  `trigger/baseball-draft.ts`: task `baseball-draft` (`{ live }`; the FODS concurrency slot; `push` group `intel`, kind
  `baseball-draft`, path `/baseball/draft`, `dueBy` an hour out when urgent).
- `apps/worker` `lib/baseball-trades.ts`: `planBaseballPitches` puts `draftPitches` first (`withDraftPitches`), records a
  draft pitch with `draftPick` and a 3-hour Approve; `sendBaseballPitches` passes a `check` that closes a draft pitch
  expired once `draftPitchStillGood` says no. `lib/pitch-send.ts`: `PitchPayload.draftPick`, `recordPitch`'s
  `expiresAt`, `sendSubmittedPitches`' `check` (after the "sending" check).
- `apps/web` `app/baseball/draft/page.tsx`: the newest board, linked from `/baseball`.

### Gwinnett's news watch (Dec 16-17 2026; `docs/BASEBALL-NEWS.md`)
- `@fa/ingest` `mlb/news.ts`: `mlbAllTransactionsUrl` / `parseMlbTransactions` (every level, one row per player and
  transaction id, the announced `date` and the `effectiveDate` apart; rows with no player left out), `mlbClubsUrl` /
  `parseMlbClubs` (the 231 affiliated clubs with level and organization; `MLB_LEVELS`), `mlbPitchingLogsUrl` /
  `parseMlbPitchingLogs` (MLB appearances only: start, save, hold, finish, outs), `mlbScheduleRangeUrl` /
  `parseMlbScheduleRange` (games over a window with lineups and listed starters, through `parseMlbSchedule`),
  `mlbPeopleSearchUrl` / `parseMlbPeopleSearch`, `parseEspnMlbInjuries` (ESPN's list, one row a player, undefined when
  the answer is not the list). SOURCES `espnMlbInjuriesLive`.
- `@fa/planner` `mlb/news.ts` (subpath `mlb-news`; pure, type-only imports from ingest so the site can read it):
  `buildWatchList` (candidates → MLBAM ids by their own id, the day rates or a kept name search; tags merged, Gwinnett
  first), `pickSearchHit`, `classifyTransaction` (code + description + the club's level → kind and headline; clubs
  outside affiliated ball → `winter`, a move across a level → `lateral`), `PRIORITY` / `priorityOf` (kind × core, depth,
  farm, target), `readRoles` (hitters' share of the club's starts with a dead band, `absent`; pitchers' appearances →
  rotation / closer / setup / bullpen, `skipped`; read from games after the last roster move), `matchEspn` (name, the
  club deciding namesakes), `buildBaseballNews` (MLB's moves each once with re-posts folded (`lastTx`, 3 days), a club
  change no move explained, ESPN against the last read, roles in the season, ESPN joined to a same-read IL line, notes,
  `seen` / `recent` kept 30 days, the sections, the push or the first read's summary), `newsPush`.
- `tools/backtest-news-roles.ts` (`pnpm backtest:news-roles`): the role rules day by day over 2025 and 2026, judged
  against what followed (`docs/backtest/PREREG-news-roles.md`, `news-roles-2025-2026.json`).
- `apps/worker` `lib/baseball-news.ts`: `newsSlotDue` (morning from 8:30 AM PT once today's desk read is in, or from 11
  AM; afternoon from `afternoonPT` in `lineups.json`'s regular season), `startBaseballNewsIfDue` (key
  `baseball-news-<Pacific day>-<slot>`), `watchCandidates` (desk roster, bid list, fresh trade sheet, deadline pitches,
  open `fa_bid` rows, `news.json` `extra`), `runBaseballNews` (every URL in one `fetchJsons` call, ESPN's mirror in a
  second only on failure, clubs kept a week, name searches kept; throws only when nothing was read; a `baseball-news`
  snapshot, league null, period key `<day>-<slot>`; at most one push: group `intel`, kind `baseball-news`, path
  `/baseball/news`, notice id `baseball-news-<day>-<slot>`). `trigger/baseball-news.ts` (task `baseball-news`, micro,
  the `hawks-executor` concurrency slot, 2 attempts, `fetchJsonsInBrowser` with a 75 s budget). Started from
  `hawks-execute`'s pass with a global idempotency key. About 1 Browserless unit a read.
- `apps/web` `app/baseball/news/page.tsx`: the newest read, linked from `/baseball`.

## Audit batch 3 (Dec 17 2026): messages sent as Kyle, and the trade agents
- `@fa/core` `protected.ts`: the one protected-player matcher (`isProtectedPlayer`, `protectedAmong`,
  `protectedNamedIn`; case, accents, punctuation, suffixes and initials set aside). `@fa/autopilot` `isUntouchable`,
  the Brainstorm, the league map's gives, the counter reply, the dynasty plan, the Hawks' pickups (`withoutProtectedDrops`),
  the GM session's checks and the baseball trade agent all use it; `mlb/src/fa_mlb/protect.py` is its Python twin.
- `@fa/connectors-slack` `sender.ts`: `SlackNoAnswerError` (no answer from Slack: the DM is re-read once; `SentDm.uncertain`
  when that cannot tell), `slackPlainText` / `sameSlackText` (the re-read compares text with Slack's escaping set aside).
- `@fa/db`: `claimNote` (a note taken as a claim in one step under the row's lock), `recordWriteAfterEnd` and
  `reportWriteAfterEnd` (`after-end.ts`: a write the platform shows after the row ended is an event with the platform
  ref on the ended row and a non-blocking `wrote-after-end` exception; no new status).
- `apps/worker` `lib/pitch-send.ts`: every recorded pitch waits for Approve whatever the tier; `sendSubmittedPitches`
  sends only a row whose history holds Kyle's approve event, claims "sending" with `claimNote` (a fresh claim is another
  pass's, a stale one ends failed as "posted or not, unknown"), ends an uncertain send failed with a note starting
  `posted` and never resends; `pitchOutcomeWords` gives the push its title. `hawks-execute` and the Yahoo executor
  report a write after a cancel the same way.
- `apps/worker` `lib/trade-agent.ts`: the Hawks' pitches are judged with each owner's state (`ownerStates`: open rows,
  today's sends, the last send), so `pitchesPerOwnerPerDay` and `followUpQuietHours` apply; a held pitch is journaled
  `held:` and not recorded. Since audit D-26 (Dec 23 2026) the last message is any message sent as Kyle to that owner
  (a pitch, a counter or GM reply, an Ask Memphis DM; confirmed, or failed "posted…" within 7 days) or Kyle's own
  newest post in his DM with him in the stored talk; and the nightly sweep passes the deadline board's open
  conversations (`offerState` `busyTeams`, `PitchRouting.busyTeams`), so no brainstorm pitch goes to a team in talks.
- `@fa/planner` `mlb/trade-agent.ts` and `apps/worker` `lib/baseball-trades.ts`: `docs/BASEBALL-TRADE-AGENT.md`.
  `@fa/planner` `nba/gm-session.ts` (`GmReplyContext`, `namesATrade`, `boundGmTimes`): `docs/GM-SESSION.md`.

## Audit batch 7 (Dec 17 2026): the Hawks jobs' reliability and housekeeping
- **Heartbeats** (`apps/worker` `lib/watchdog.ts` `WATCHED_FEEDS`): `hawks-slack` (told after 3 failed hourly reads, or
  a silence past 9 hours) and `hawks-league` (told after 1 failed night). Both tasks run inside `withHeartbeat` and
  beat `ok: false` on a caught failure instead of ending green. The Slack read marks the messages it owes a push before
  it stores them (`hawks-league-talk-pushed` `pending[].unread`), so a run that throws between the two leaves the next
  run to push them, each once; the G-League plan runs after the read whether or not it failed. The Slack directories
  (channels, users) are stored only in a batch whose directory changed (`directory` hash); readers take the newest
  batch that has them.
- **`hawks-grade`**: a day waiting on a game says the game may be postponed after 2 days and is graded without it
  after 4 (`gradedWithout` in the grade and the report). `flagDpes` pushes first and stores the flag after.
- **One pruning table** (`lib/prune.ts` `SNAPSHOT_KEEP`: kind, days kept; the newest of each kind, league and source
  always stays). Rebuilt copies only (Kyle, Dec 2 2026): never a raw read, a plan, a grade, a league map, the finish
  odds or the Slack archives; the file's header lists what is never pruned. `@fa/db` `pruneLedgerSideTables` clears
  used or expired wake-up tokens and finished read requests after 30 days; `daily-planner` clears the notices of no
  league from before the season.
- **The executor pass** (`lib/pass-budget.ts`): `hawks-execute` gives each section and each FODS row its time from the
  300 s limit; what cannot finish is not started, stays `submitted`, and one more pass is started (twice at most). No
  row is left mid-write. Lineup saves and approved moves are triggered with a head start (`priority`) in the shared
  browser slot; the limit of one browser at a time is unchanged.
- **Database waits** (`@fa/db` `locks.ts`, `client.ts`): every transaction that takes a row or advisory lock sets
  `lock_timeout` 10 s and `statement_timeout` 60 s for itself (`boundWaits`; the session pooler does not carry
  start-up settings); the driver closes idle connections after 30 s and gives up connecting after 15 s. Every other
  statement has its login's limits (migration 0021, Dec 22 2026, Kyle's "do all 4": 60 s a statement, 30 s waiting for
  a lock, 60 s for a transaction left open; the server's default had been 2 minutes, with no limit on either wait). The
  app's slowest statement from Oct 19 to Dec 22 took 0.9 s (pg_stat_statements). A limit reaches a connection opened
  after it is set, so the pooler's open connections keep the old values until renewed.
- **Lookups** (`.claude/hooks/sql-guard.mjs`, migration 0021; audit S-01, Kyle's "do all 4": "a read-only login for
  lookups"): a session's read that runs without asking is rewritten by the guard (`updatedInput`) into one implicit
  transaction: `set transaction read only`, a 30 s `statement_timeout`, then a DO block that runs
  `set_config('role', 'fa_lookup', true)` when that role exists and the login may switch to it, then the read as
  written. Supabase's query endpoint answers with the last result that has rows, so nothing before the read returns
  one (a switch written as a SELECT came back in place of a read that found nothing, Dec 22 2026). `fa_lookup` has no password and cannot sign in; it is in `pg_read_all_data` and
  `pg_monitor`, reads past row-level security (`BYPASSRLS`, as every table has RLS with no policies) and can write
  nothing; the app's login has SET on it, not INHERIT. So a statement the guard's words misjudge as a read (a function
  that writes) is refused twice over; a write the guard asks about runs as written, as the app's login. Catalog views
  and read-only `pg_` functions (`READ_CATALOG`) no longer ask; every other `pg_` name still does. A login that may
  not create such a role (a plain owner) skips it, and its lookups still run read-only (`packages/db/test/lookup-role.test.ts`).
  Functions that run a query given as text (`RUNS_TEXT`: `query_to_xml*`, `ts_stat`, `ts_rewrite`, `crosstab*`,
  `cursor_to_xml*`), `U&` / `UESCAPE` and a `--` comment ended by `\r` ask (BUG-024). `decideTool` answers the other
  Supabase tools (settings matcher `mcp__.*[Ss]upabase.*__.*`, BUG-045): `apply_migration` denied, `get_`/`list_`/
  `search_`/`query_` tools and `generate_typescript_types` no answer, every other tool "ask".
- **The autopilot's limits** (`@fa/autopilot`): `autoMovesPerDay` counts today's `act` verdicts in the journal
  (`@fa/db` `autoActsSince`, fed by `decideAndRecord`), lineups and reads aside (`DAILY_CAP_EXEMPT`); a count or a
  G-League spend nobody read lifts the move to Approve. The G-League plan checks each bid against the file's limits
  (`gleagueBidLimits`): past `gleagueBudget` it is not recorded, over `gleagueBidMax` or `gleagueMonthMax` it never
  goes by itself. `NOT_ENFORCED` names what no code checks (`addDropsPerWeek`); the Autopilot page prints it.
- **Other**: the lock check's time is Pacific; Fantrax's signed-out test matches whole sign-in words only; the
  Browserless token is cut from every connect error (`scrubBrowserlessError`); `@fa/db` `histories` reads many rows'
  events in one query; a G-League row stranded in `proposed` holds its player for an hour; the Yahoo dispatcher ends
  on one query when nothing is approved; Gwinnett's jobs take the tax line and Kyle's allowance from
  `leagues/baseball/offseason-2027.json` (`lib/gwinnett-money.ts`), not their own file's copy.

## Audit batch 12 (Dec 17 2026): tooling and tests

- **Migrations check** (`tools/lib/migrations-check.ts`, `pnpm db:check`): the journal's whole set of entries is
  compared with the applied set, so an entry missing in the middle is reported, and an entry whose `when` is older than
  an earlier entry's is named (`journalOutOfOrder`; drizzle would skip it). `packages/db/test/journal-order.test.ts`
  fails on such a journal.
- **`pnpm check`** also runs `pnpm check:mlb` (`tools/check-mlb.ts`): the Python model's tests when `mlb/.venv` has
  pytest and the model's packages, a one-line skip otherwise (`--require` makes a missing environment a failure). No
  Actions minutes: CI (on each pull request while the repo is public) runs no Python and no lint.
- **Packages, Dependabot and the linter** (audit H-23, H-24, H-25; Dec 21 2026). Each package declares what it imports
  (a test's workspace imports as devDependencies) and nothing it does not; the root keeps only what `tools/` imports.
  `pnpm lint` (`eslint.config.mjs`, run by `pnpm check` after the typecheck, about 45 s): typescript-eslint with the
  project service, so each file is checked with its own tsconfig; three rules only, `no-floating-promises`,
  `no-misused-promises` and `no-unused-vars` (imports and locals; parameters and catch errors left alone); plain JS and
  `mlb/` are not linted. `.github/dependabot.yml`: monthly grouped minor and patch updates (Trigger.dev's packages
  together, majors, Playwright and `hyparquet` left out), monthly pinned-action updates; `tools/lib/actions-minutes.ts`
  `isDependabotRun` counts its runs as free. `vite` is a root devDependency because vitest 4 takes it as a peer.
  Overrides scoped to a dev tool's path: `@esbuild-kit/core-utils>esbuild` (drizzle-kit's config loader) and
  `@prisma/config>effect` / `deepmerge-ts` (loaded only by Trigger.dev's Prisma extension, which the worker does not use).
- **`@fa/db/testing`**: the migrated PGlite database is built once and kept as a file in the system's temp folder,
  keyed by a hash of the migrations (`migratedCachePath`; `vitest.global-setup.ts` builds it before the workers
  start; `FA_TEST_PGDATA_CACHE=off` goes back to one build per file). `openMemoryDb({ onQuery })` hands a test every
  statement, which `packages/db/test/race-guards.test.ts` uses to check the locks in the SQL itself. PGlite runs one
  transaction at a time, so no test here shows two real sessions racing; the tests' names say which part they cover.
- **`seedRegistry`** (`packages/db/src/registry.ts`): a stored registry that no longer parses is replaced when
  `--registry-from-file` is given (`replacedUnreadable` in the result); without the flag the error names the flag.
- **`pnpm backtest:prospect`**: `--record` is refused once the holdout is scored, `--write-fit` over the shipped fit
  needs `--force` and a higher `--fit-version`, and the ledger's look is written before the scores are read
  (`tools/lib/prospect-guard.ts`).
- **Tool inputs** (`tools/lib/cli-args.ts`): `numberArg` refuses a number that is not finite (`--market`, `--days`);
  `modelDateArg` stamps a model file with `--date`, else the Pacific day of its newest input file, else today's Pacific
  day (`pnpm mlb:values`, `pnpm mlb:dynasty`, `pnpm model:fit --date`). A pasted roster (`pnpm roster:import --paste`)
  names the teams it carried over (`carriedTeams`), their week (`carriedPeriodKey`) and when they were read
  (`oldestReadAt`).
- **`pnpm yahoo:sanitize`** empties `<style>` bodies too (13 of the 17 MB of the pages saved so far); the saved pages
  themselves are unchanged, since the real-page tests read them.

## Audit batch 10 (Dec 17 2026): the Python model

- **The cache** (`http.py`): a body about a window (a season, a day) is final only when it was fetched after the
  window's end plus 3 settle days (`window`); a copy fetched earlier is fetched once more, then kept. A torn meta file
  is a cache miss. The client honours `Retry-After` up to 120 s and reports the real number of tries.
- **Writers**: tables, summaries, model files, the offer sheet and the bid list are written under a temporary name and
  renamed. `fa-mlb values` writes nothing when the run has no players, and `pnpm mlb:values` / `pnpm mlb:dynasty`
  refuse an empty table. Both tools print `OUT OF STEP` lines when the values file, the dynasty file and the deadline
  plan's typed price are not from one model run (`tools/lib/model-stamp.ts`).
- **`bids --write-plan`** refuses a list that is empty, drops a `bidStrategy.must` target the file has, or keeps under
  half the file's targets, unless `--force`; a row the worker's schema would refuse is never written. It prints the diff.
- **`pitches pack`**: the merged file is `_packing.tmp`, a leftover is removed first, names starting with `_` are never
  day files, the manifest is synced after each season, and `pitches verify` reports `duplicate_keys`.
- **Defaults**: the rosters file is the newest `aaa-rosters-<date>.json` (its date and age printed); the allowance over
  the line comes from `budget.overMax`; the scorer stops when a `ruleset.v2.json` sits beside v1; the replacement
  file's checksum is checked on load and `values_v3.py --replacement` refuses an unfinished season.
- **Errors**: the draft history's presence read skips only a 4xx "no list"; a dateless transaction is left out and
  counted; the roster seed is one transaction.
- `mlb/uv.lock` pins the libraries (`uv sync --extra dev`); a new fit records their versions (`pt.library_versions`).

## Audit leftovers (Dec 17 2026)

- **Write after end** (B-06): every executor that posts calls `reportWriteAfterEnd` when its confirm is refused after
  a post (Yahoo, the Hawks' lineups, pitches, Gwinnett's lineups and roster moves, the G-League, the pickups, the
  baseball moves); each has a test where Kyle's Reject lands under the send.
- **Times on the ledger** (B-39): the Hawks executor's "approval expired at" note is in Pacific (`pacificStamp`).
- **Stale rosters** (O-07): `latestRosterImport` (`apps/worker/src/lib/context.ts`) returns `oldestReadAt`, the oldest
  team page in the import, and the plan's stale check ages the roster read by it. After a lineup-only re-read the other
  teams are carried over, so the snapshot's own time no longer hides a league read that is too old. The sources log
  still shows when the import was written.
- **`manual_overrides`**: unused; the schema comment says so. No migration.
- **Gwinnett's ceiling** (H-14): `parseRivalsConfig` takes the tax line and the allowance as an argument (the worker
  and `pnpm baseball:rivals` pass `gwinnettMoney`'s numbers; `rivals.json`'s copy is the fallback) and has no built-in
  default for either: with neither it throws. `pnpm baseball:deadline` overrides its file's copy the same way.
- **The baseball Slack read** (P-04): one rolling copy, kind `baseball-slack-window` (no league), holds the message
  batches of the last 120 days with the time of the newest archive row it covers (`through`). An hourly read loads
  that row instead of every `baseball-slack-messages` row; a copy that is missing or behind the archive is rebuilt
  from the archive on that read. It is written when a batch is stored and pruned after 2 days (`SNAPSHOT_KEEP`); the
  archive is never touched.
- **The site's snapshot cache** (O-01, `apps/web/lib/snapshot-cache.ts`): `latestSnapshot`, `latestSnapshotWithList`,
  `latestTeamSnapshot` and `latestHawksPlan` ask the database which row is newest (id and times), then take the
  payload from the server process's cache by that id, or download it once. Kept as JSON text and parsed per call
  (a page cannot change what the next request reads); 24 MB of text in all, 6 MB a payload, two rows a kind. Only
  snapshots: the to-do, the ledger and the buttons are read every time.
- **Fonts** (O-05): Archivo and Inter come through `next/font/google` (downloaded when the site is built, served from
  the site); the styles read `--font-archivo` / `--font-inter`. Links are still plain anchors (client navigation
  waits for a test on the phone across a deploy).
- **A tap turned away for the sign-in** (S-08): the proxy's redirect names the button (`act`), and the sign-in page
  leaves a `site-tap` row with outcome `signin` (`recordBouncedTap`, at most 20 an hour since the page is public).
- **Reads together** (P-08): the Admin tab's four reads and `waitingOnKyleCount`'s three counts run in one
  `Promise.all` each.
- **Reasons on a phone** (U-02): the hover titles on Plan, Scorecard, Brainstorm, the Trades tables and the contracts
  board are `<Why>` notes or page text; the Odds and Draft charts have an "Each pick's chance" list under them.


## Audit batch 3 (Dec 22 2026, `AUDIT.md`): the Hawks' automatic lineup
One commit per finding on `claude/project-thread-wvcr4s`. D-11 waits on Kyle's answer to the audit's question on stale
injury data; X-08 is batch 4's.
- **Plan text** (B-02): a tagged player's line says his chance to play and where it came from (`@fa/planner`
  `injuryWhy`: "GTD (Knee), P(plays) 0.03 (doubtful)"), never "GTD at half".
- **Which injury report wins** (D-13): `newestInjury(espn, tag, since, { tagsFrom })` takes the newer of ESPN's report
  and Fantrax's tag, and the stricter one only when the tag's age is unknown (`fantraxTagSince` returns `{ since, from }`);
  a Fantrax tag of unknown age no longer outranks a fresh ESPN report.
- **A player's game** (D-02): his NBA team is Fantrax's (`normalizeNbaTeam(p.nbaTeam)`), ESPN's only when Fantrax has
  none; a rostered player ESPN cannot match is pushed once (`unmatchedNotices`, `hawks-daily` `noticeOnce`: a
  non-blocking exception with one push, deduped on a prefix and a window).
- **Fantrax's page shape** (D-10): the roster parser finds the Opponent column by its header (`opponentColumn`), and
  `fantraxReadShape` checks the game cells and lock marks (`FANTRAX_SHAPE_MIN_ROWS`, `FANTRAX_EARLY_LOCK_MS`) before the
  plan believes them; a doubtful read raises one `fantrax-shape` notice.
- **Fantrax's period** (H-01): `fantraxPeriodCheck(roster, planned)` compares the period the roster page shows with the
  day planned; it is logged and kept on the snapshot, and refuses nothing. The stamps run a day behind the day they are
  for (`FANTRAX_PERIOD_STAMP_LAG_MS`, the Oct 21 2026 capture), and `contains` is true only for that day (BUG-057).
- **Another team's roster** (B-03): `lib/hawks-opponent.ts` `wrongTeamStop` ends the run before any plan when the plan
  read answered another team (one `fantrax-wrong-team` notice, closed by the next right read).
- **A failed download** (R-08): `loadHawksSources(season, { fallback: { db } })` stands in the database's newest copy for
  the NBA schedule and rosters (`nba-schedule-copy`, `nba-rosters-copy`, saved once an Eastern day by `saveSourceCopies`,
  pruned after 3 days) and the archived injury and depth reads; each stand-in is a `SourceFallback` named in the plan and
  on the stale-sources notice. Box scores still stop the run, and so does no injury data at all (`noInjuryData`).
- **A roster over a limit** (O-03): `@fa/rules` `rosterCountOnly` tells a roster that only a roster move can fix (too
  many active players for the starters and bench) from an illegal lineup; then the best lineup of the others is still
  saved (`setLineup` tolerates those errors), the plan prints ROSTER LIMIT, and one `roster-limit` notice goes. The
  `illegal-plan` hold re-plans instead of stopping and closes itself on the next legal plan.
- **A healthy player on IR** (D-12): `HawksDayPlan.healthyOnIr` lists an IR player with no tag and no injury report on a
  whole ESPN list (`espnInjuriesWhole`) whose team plays or who played in the last 3 days; one `ir-healthy` push per
  player each 14 days. Nothing moves him.
- **The pre-tip run** (R-14): `preTipTipoffs` times it off a player who can start (not on IR, not ruled out); a doubtful
  one counts. `hawksPreTipBooking(..., { booked })` keeps the day's one booking (`bookedPreTip` reads it from the
  `job-heartbeat` of `worker:hawks-daily-booking`): rebooked under the same key, never a second one.
- **A save Fantrax lost or refused** (X-07): `setLineup` re-reads after a post that threw, an error answer or another
  period's answer (`settle`): every wanted slot shown is confirmed with a warning; the lineup as it was is `failed` with
  `unchanged: true`, and the executor raises no unverified-write hold for it (push "Hawks: lineup not saved"); part of it,
  or a re-read that failed, is the hold as before. The browser transport closes its connection after a failed post.
- **Sign-in pushes** (U-05): a CAPTCHA, bot check or 403 is `bot-check` ("the cookie may be fine: do not refresh it
  yet"), still blocking; the unconfirmed-save push says it was sent and could not be confirmed, and why.
- **The executor pass** (B-04): the lineup step in `runHawksExecute` has its own catch: an unexpected error is logged and
  raises one non-blocking `executor-error` notice (`lineupStepNotice`, deduped on its prefix, once a day after a clear)
  with one push, and the G-League moves, pickups, Gwinnett's moves and the sends still run. A `FANTRAX_COOKIE` with no
  `name=value` pair is `MissingFantraxCookieError("unparseable")`: the sign-in stop, worded for a bad paste.
