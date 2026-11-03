# Fantasy Autopilot: full bug audit (read-only)

Audited Mon Nov 2, 2026, on branch `claude/lineup-keeps-own-edits` at `b71ea6e`. That is `main` (`6619ea7`) plus PR #85's two handoff commits plus PR #86 (the Week 8 lineup fix, still unmerged). No source file was changed. This report is the only file the audit created.

Nine reviewers each took one area of the source and read every file in it. I then checked every finding below against the code myself. Anything I couldn't back up was dropped. Findings that are likely but not fully proven are marked **Suspected**.

---

## Fix status (Tue Nov 3, 2026)

All 78 findings are fixed, each with tests: BUG-001, 002 and 029 on PR #86 (`claude/lineup-keeps-own-edits`), the rest on
`claude/audit-fixes` (stacked on it). The full suite passes (1,200+ tests, 5 skipped) and both typechecks are clean.

| Area | Bugs | Commit |
|---|---|---|
| Lineup merge (PR #86) | 001, 002, 029 | `cdb5a8a`, `cffe7c1` |
| Fantrax / FODS / Slack | 016, 017, 018, 045, 046, 047, 048 | `8f813b1` |
| Web | 007, 011, 018 (site side), 038, 040, 041, 042 | `15593a7`, `73db11d` |
| Hawks planner and cap | 024, 025, 026, 027, 028, 060, 061, 062, 063 | `223586a`, `6c9a7c4` |
| Backtest harness and tools | 008, 009, 010, 033, 034, 035, 036, 037, 075, 076, 077, 078 | `60b9c6a` |
| Yahoo executor and PC | 013, 015, 043, 049 | `f9e863a` |
| Roster data and decisions | 006, 019, 051, 052, 054, 072, 073, 074 | `46661c1`, `ed7facb` |
| NFL planner | 030, 031, 032, 064, 065, 066, 067, 068, 069, 070, 071 | `e5bfb5e` |
| Worker jobs | 005, 020, 021, 023, 050, 056, 057, 058, 059 | `39f9551` |
| Ledger lifecycle | 003, 004, 012, 014, 022, 039, 044, 053, 055 | `89b5cb5` |
| Seams between the fixes | 014 (Hawks), 017 (FODS), 020, 030 (executor), 032 (site), 045 (worker), 072/073 | `ad0d786`, to-do label |

Notes on how some were fixed:
- **BUG-040:** an empty or blank `APPROVAL_SECRET` is refused; no length floor, since the production value can't be
  checked here and a floor it missed would stop every alert.
- **BUG-065:** there are no live scores in the inputs, so the win chance is labelled pre-game and the matchup scan's
  "below" alert stays quiet once games start.
- **BUG-074:** the comment was corrected; scoring the expected DEF bracket waits for a backtest.
- **BUG-008-010, 035-037, 078:** the study code is fixed, but no study could be re-run here (no raw data). The shipped
  NBA v1.1-v1.4, the dynasty S1 curve and the NFL hazard need their studies re-run before they are kept or changed.
- **BUG-054:** the crosswalk build now stops on shared ids; 3 pairs need fixing (see `docs/HANDOFF.md`).
- **BUG-023:** the nflverse injuries freshness limit went from 24 h to 48 h, now that the guard reads the file's own
  update time.

## 1. Summary

| Severity | Count |
|---|---|
| Critical | 0 |
| High | 10 |
| Medium | 27 |
| Low | 41 |
| **Total** | **78** |

Why nothing is rated Critical:
- No real money moves anywhere in the system.
- No finding loses or corrupts stored data.
- No core flow crashes.
- The worst security issue, an open redirect, needs Kyle to click a crafted link.

The highest-impact bugs can still save a wrong lineup and mark it Confirmed, or stop the Hawks lineups without telling anyone. Those are rated High.

**The 5 most urgent issues**
1. **BUG-001 / BUG-002, in PR #86 (unmerged):**
   - The new "keep my edits" lineup merge layers two approved lineups on top of each other.
   - It can also merge against an older plan than the alert Kyle approved.
   - Either way, a wrong lineup can be saved and marked Confirmed. Fix both before PR #86 merges and goes onto the PC.
2. **BUG-004:** a move identical to an earlier row that ended (confirmed, failed, rejected or expired) can never be made again in the same period.
   - Hawks auto lineups are then never saved again after Kyle reverts them.
   - NFL alerts go out with Approve buttons that can't work.
3. **BUG-005:** when an exception blocks the Hawks lineups (a Fantrax sign-in stop, an illegal plan), they stop silently: every run is skipped and no push goes out.
4. **BUG-006:** every NFL player's team, and so his game, bye week and lock time, comes from a crosswalk built Oct 24. Players traded since then (the trade deadline is Nov 3) get the wrong locks and byes.
5. **BUG-003:** a lineup or pickup Kyle sets on the site that matches a plan row isn't saved, yet the message is green.
   - If the plan row already failed or was rejected, that move can't be queued again that week.

---

## 2. Architecture overview

- **What it does:** plans and makes roster moves for Kyle's two teams:
  - HypeSeason: Yahoo NFL redraft, league 751011, team 6.
  - Atlanta Hawks: a 30-team Fantrax NBA dynasty with a real-NBA salary cap.
- **Monorepo:** TypeScript/ESM with pnpm. Packages export their `src` directly.
  - **`packages/core`:** action statuses and allowed transitions, idempotency keys.
  - **`packages/db`:** Drizzle schema with 9 SQL migrations; row-level security on all 16 tables, no policies. Holds:
    - the action ledger (`recordIntent` dedupes on a payload hash; `transition` is a guarded compare-and-set with an append-only events table);
    - executor leases, exceptions, the league registry, settings edits, read requests, scans.
  - **`packages/rules`:** ruleset schema, lineup legality, the NBA cap (`cap.ts`). **`packages/scoring`:** points scoring.
  - **`packages/players`:** the crosswalk of player ids and names.
  - **`packages/ingest`:** nflverse, FantasyPros, sportsdataverse/ESPN, Sleeper, Odds.
  - **`packages/models`:** NFL forecast v1.2, NBA daily v1.4, NBA dynasty v1.1.
  - **`packages/decisions`:** lineup optimizer, streaming, trade grading, roster value.
  - **`packages/planner`:** `planWeek` (the NFL weekly plan), the Hawks daily lineup, dynasty, trades, the brainstorm, contracts, free agents, league talk.
  - **`packages/backtest`:** the studies that decide which models ship.
  - **Connectors:** Yahoo (browser forms), Fantrax (JSON API inside a Browserless page), FODS (read-only cloud reads), Slack (read-only user token), manual imports.
  - **`packages/notify`:** signed approval tokens, ntfy and Slack messages.
- **Entry points**
  - **`apps/web`** (Next.js 16 on Vercel), with a single-password HMAC session in `middleware.ts`:
    - pages under `/` and `/l/<league>/…`;
    - server actions for decisions, own moves, trades, settings, reactions and reads;
    - `/a/<token>` approval links (GET page, POST apply) and `/api/slack/interact` (Slack-signed).
  - **`apps/worker`** (Trigger.dev, free plan): `daily-planner` books delayed runs (T-90, the Sunday 8:30 plan, the waiver alert, lock checks, cloud reads). The other jobs are:
    - `plan-and-alert`, `lineup-lock-check`, `grade-week`, `yahoo-cloud` and the dispatcher;
    - the Hawks jobs: `hawks-daily`, `hawks-execute` (every 15 minutes) and `-now`, `hawks-read`, `hawks-cap` (nightly FODS read), then `hawks-league`, `hawks-brainstorm`, `hawks-slack` (hourly) and `hawks-grade`;
    - `scans-dispatch` and `scans-run`.
  - **`apps/pc-executor`:** a Playwright loop on Kyle's PC. It runs approved Yahoo moves under the league lease, re-imports rosters, and pushes the outcomes.
  - **`tools/`:** about 40 CLI scripts for backtests, fits, seeding, imports and dry runs.
- **Move lifecycle:** planner intent → ledger row (`proposed`) → alert (`awaiting_approval` / `alerted`) → Kyle approves (`submitted`) → executor saves → page re-read → `confirmed` / `failed`.
- **External services:** Yahoo (PC Playwright, or the cloud through Browserless), Fantrax, FODS, Slack, ntfy, Trigger.dev, Vercel, Supabase Postgres, GitHub release assets.

---

## 3. Bug list

Severity first, then area. The `file:line` references are at `b71ea6e`.

### High

#### BUG-001: Approved lineups for the same week layer on top of each other under the new merge (PR #86)
- **Severity:** High · **Confidence:** Confirmed (code trace) · **Area:** Yahoo executor (PR #86)
- **Location:**
  - `packages/connectors/yahoo/src/execute.ts:142` (queue in `createdAt` order), `:147` (held moves go last), `:177-186` (an older lineup is closed only by a newer one the planner auto-submitted)
  - `packages/connectors/yahoo/src/lineup.ts:71-77`
  - `packages/connectors/yahoo/src/lineup-merge.ts`
- **What's wrong:**
  - Every lineup Kyle approves runs, one after another.
  - Since HypeSeason lineups are `recommend`, the auto-only supersede rule never fires.
  - Each row is merged against its own plan's base. So when the second row runs, the first row's save looks like "Kyle's own edits" and is kept.
- **How to trigger:**
  - Two lineup alerts of the same week are both approved before an executor pass (the PC is off or asleep). The first wants Egbuka BN→W/R; the second, planned later, knows he is out and leaves him on the bench.
  - Or the first is held (Yahoo answers 503) and the second is approved meanwhile: the second runs first, then the first runs on top of it.
- **Impact:**
  - Egbuka starts while ruled out, and the second row is Confirmed with "Kept your own changes: Egbuka BN→W/R".
  - Or the newest approval fails with "you moved him", blaming Kyle for the system's own save.
  - Before PR #86, the newest whole-lineup save won.
- **Fix direction:** when an executor picks up a lineup, expire any older `submitted` lineup of the same week, whoever approved it, and order by approval time.

#### BUG-002: The merge base can come from an older plan than the alert Kyle approved (PR #86)
- **Severity:** High · **Confidence:** Confirmed (code trace) · **Area:** Yahoo executor (PR #86) / planner seam
- **Location:**
  - `packages/connectors/yahoo/src/execute.ts` `planBase` (reads `provenance.snapshotIds`)
  - `packages/planner/src/record.ts:26-36`
  - `packages/db/src/ledger.ts:50-87`
  - `apps/worker/src/trigger/plan-and-alert.ts:61-71`
- **What's wrong:**
  - `recordIntent` dedupes on the payload, so a later plan with the same wanted lineup returns the first plan's row, with the first plan's provenance.
  - Scheduled runs re-alert that row using the *later* plan's changes text.
  - The executor merges against the *first* plan's base.
- **How to trigger:**
  1. Plan 1 records lineup W from read B1.
  2. Kyle changes Yahoo, so the read becomes B2.
  3. Plan 2 also computes W, and alerts "B2→W" on the same row.
  4. Kyle approves.
- **Impact:**
  - Any listed change where W equals B1 is skipped as "left alone". Example: plan 2 says "Egbuka WR→BN" but he stays at WR.
  - Changes that touch players Kyle moved fail as overlaps.
  - The "Saved on Yahoo" push quotes plan 1's summary.
- **Fix direction:** tie the base to the plan whose alert was approved: refresh the provenance on re-alert, or store the base on the row.

#### BUG-003: Own moves set on the site collide with plan rows, so they are silently not saved and can't be retried
- **Severity:** High · **Confidence:** Confirmed · **Area:** Web: own moves and trade center
- **Location:**
  - `apps/web/lib/own-moves.ts:70-71` (lineup), `:98-99` (pickup), `:114-115` (trade)
  - `apps/web/lib/trade-center.ts:225`, `:268`
- **What's wrong:** own moves use the planner's exact payload shape, so the same move gets the same idempotency key. `record()` then returns the existing planner row and answers `ok:true` "Already on the ledger (…)".
- **How to trigger:**
  - Open Lineup while a plan lineup waits for Approve, and press "Save my lineup" without changes. The editor defaults to the plan's lineup.
  - Or reject the alert, or let it fail (as on Week 8), then save the same lineup.
- **Impact:**
  - Kyle's tap is supposed to be his approval, but nothing reaches `submitted`.
  - After a failed, rejected or expired row, the move can never be queued again that week, and the flash is still green.
- **Fix direction:** when the existing row is still open, advance it as `kyle:site`; when it is terminal, say so in a red flash, or create a new revision.

#### BUG-004: Ledger keys have no revision, so a move identical to a terminal row can never be made again that period
- **Severity:** High · **Confidence:** Confirmed · **Area:** Ledger / worker
- **Location:**
  - `packages/core/src/index.ts:108-122` (key = league + period + type + payload)
  - `packages/db/src/ledger.ts:50-87`
  - `apps/worker/src/trigger/hawks-daily.ts:203-210`
  - `apps/worker/src/trigger/plan-and-alert.ts:67`, `:104-117` (the transition result is ignored)
  - `apps/worker/src/lib/lock-check.ts:39-49`
- **What's wrong:** `recordIntent` returns the dead row (`created:false`), and callers treat it as already handled.
- **How to trigger:**
  - **Hawks:** 9 AM auto-saves lineup L1, Kyle reverts it on Fantrax, and 3 PM wants L1 again. Same moves and tip-offs mean the same key, so nothing is submitted and nothing is pushed.
  - **Hawks:** a 9 AM lineup that failed is never retried by an identical 3 PM or pre-tip plan.
  - **NFL:** a lineup identical to a rejected, failed or expired row gets re-alerted with Approve buttons that answer "already handled". A T-90 run says nothing, and the lock check reads it as quiet.
- **Impact:**
  - Wrong lineups stay in place, with no push.
  - This breaks Kyle's Oct 24 rule that the best lineup wins even over his own edits that day.
- **Fix direction:** when the existing row is terminal and the platform still differs, record a new revision (for example, a generation number in the key derived from the latest read) instead of returning.

#### BUG-005: Hawks lineups stop silently while any blocking exception is open
- **Severity:** High · **Confidence:** Confirmed · **Area:** Worker (Hawks)
- **Location:**
  - `apps/worker/src/trigger/hawks-daily.ts:70-71` (every run returns `skipped: "exceptions"`, no push), `:178-180` (`illegal-plan` raised as blocking, no push)
  - `apps/worker/src/trigger/hawks-execute.ts:101-105` (sign-in or setup stop raised as blocking, no push; the row is "skipped" and `outcomePushes` says nothing for skipped rows)
- **What's wrong:** raising an exception doesn't push, and every later run is skipped quietly. The planner never reaches its own sign-in push, because the open exception stops it first. The NFL side gained `heldPush` after Oct 29; the Hawks side has no equivalent.
- **How to trigger:** the Fantrax cookie expires (FODS's lasted about a day), or a roster-limit violation makes the plan illegal.
- **Impact:** auto lineups stop for days without Kyle knowing.
- **Fix direction:** push when a Hawks exception is raised, and send a "held" push on each skipped run.

#### BUG-006: NFL teams come from the static crosswalk, so traded players get the wrong game, bye and lock
- **Severity:** High · **Confidence:** Confirmed (in code; impact depends on trades) · **Area:** NFL planner / roster import
- **Location:**
  - `packages/connectors/manual/src/roster.ts:137` (`team: p.team` from the crosswalk; Yahoo's team label is used only to resolve names)
  - `packages/planner/src/index.ts:347-349` (game and bye), `:389`, `:398-401` (kickoff and `locked`), `:624` and `:679` (free agents prefer the crosswalk team)
  - `packages/planner/src/market.ts:22`
  - `apps/worker/src/trigger/daily-planner.ts:57-58` (T-90 slots from the same teams)
  - `fixtures/players/crosswalk-2026.csv`, last committed Sat Oct 24
- **What's wrong:** a player's team is never refreshed from Yahoo, the injury report or this week's FantasyPros row.
- **How to trigger:** any player who changes NFL team after the crosswalk build. The trade deadline is Nov 3, and kickers move often.
- **Impact:**
  - Wrong lock state: the plan moves a player whose game already started (the merge then refuses the whole row), or refuses to move one whose game hasn't.
  - A healthy starter gets benched "on bye", or a player on bye gets started.
  - Streams propose a K whose game started.
  - The new team's kickoff slot may get no T-90 run.
  - Rest-of-season values are wrong.
- **Fix direction:** take the current team from Yahoo's row label or this week's FantasyPros or injury row, and prefer `r.team` for free agents.

#### BUG-007: Hawks trade grades leave incoming salaries out of every later season
- **Severity:** High · **Confidence:** Confirmed · **Area:** Web: Hawks Trades page (cap/fee math)
- **Location:**
  - `apps/web/lib/hawks-trade.ts:174`, `:189-197`, `:259-261`
  - `packages/connectors/fods/src/cap-page.ts:415-433` (card rows carry only this season)
- **What's wrong:**
  - The partner's contracts come from FODS League Index cards, which list this season only. `salaryIn(c, season)` is 0 for every later season.
  - My outgoing contracts, by contrast, are subtracted in full for every season.
  - `feeNotes` only flags players that weren't found, not ones found with a single season.
- **How to trigger:** grade "my expiring player for a $30M player with 3 years left".
- **Impact:** payroll and league fee after the trade show *lower* than reality for 2027-28 onward, on most trades Kyle grades.
- **Fix direction:** show later seasons as "their salary unknown", or leave them out, unless the incoming salary for that season is known.

#### BUG-008: The NBA backtest's appearance flags mislabel returns from long absences, and production builds them differently
- **Severity:** High · **Confidence:** Confirmed (the reviewer reproduced it with synthetic rows) · **Area:** Backtest (NBA)
- **Location:**
  - `packages/backtest/src/nba.ts:99-100` (pool filter), `:117`, `:126-134` (`lastDate` updated with no flag)
  - `packages/planner/src/nba/context.ts:50-71` (the production `nbaAppearances` counts every team game)
- **What's wrong:**
  - After 10 missed team games the player leaves the pool.
  - His return game gets no sample and no flag, and his second game is labelled "first game back".
- **How to trigger:** a player plays games 0-4, misses games 5-19, and returns at game 20.
- **Impact:** the return-ramp labels are shifted by one game for every long absence. These samples are behind shipped model versions:
  - v1.1 (return ramp ×0.95);
  - the round-3 "no floor" decision;
  - v1.3 (returned rates);
  - v1.4 (the `rosRotation` offsets).
- **Fix direction:** build the sample flags from the team's full schedule as `nbaAppearances` does, create a sample on the return day, then re-run the studies.

#### BUG-009: The "next 20 team games" target is really the next 20 pool samples
- **Severity:** High · **Confidence:** Confirmed (reproduced) · **Area:** Backtest (NBA)
- **Location:** `packages/backtest/src/nba-layers.ts:169-179`; `packages/backtest/src/nba-ros-return.ts:28-46`
- **What's wrong:**
  - The timeline holds only pool samples, keyed athlete|team across seasons.
  - Games after the 10th straight miss are skipped, and the window runs into the next season.
- **How to trigger:** at the start of a 15-game absence the target reads 0.50, while the true share is 0.25.
- **Impact:** the target is biased upward around long absences. It feeds v1.2's blend choice and the fit and evaluation of v1.4's offsets.
- **Fix direction:** count the team's next 20 scheduled games within the season, and treat a game with no row as not played.

#### BUG-010: The NBA lineup study's standard error ignores that each day's rosters share outcomes
- **Severity:** High · **Confidence:** Confirmed bug; whether it flips the R3 ship decision is Suspected · **Area:** Backtest (NBA)
- **Location:** `packages/backtest/src/nba.ts:484-511`
- **What's wrong:** the study draws 300 rosters a day from the same players and outcomes, then computes the standard error as if all ~49k roster-days were independent.
- **How to trigger:** any `pnpm backtest:nba` run.
- **Impact:** the "≥ 2 SE" promotion gates are much easier to pass than they look. The R3 return ramp shipped at z = 2.1 (`docs/backtest/nba-v1.1.json`).
- **Fix direction:** cluster the standard error by game day, or bootstrap days, as round 6's `pairedGain` does.

### Medium

#### BUG-011: Login `next=` allows an open redirect through a tab character
- **Severity:** Medium · **Confidence:** Confirmed (the check gap and URL parsing verified; not run in a browser) · **Area:** Web: auth
- **Location:** `apps/web/lib/session.ts:25-27`; `apps/web/app/login/page.tsx:10-12`, `:22`
- **What's wrong:**
  - `safeNext` rejects only `//` and `/\`, so `"/\t/evil.com"` passes.
  - URL parsing strips tabs: `new URL("/\t/evil.com", origin)` gives `https://evil.com/` (checked with Node).
- **How to trigger:** Kyle opens `/login?next=/%09/evil.com` and signs in.
- **Impact:** right after a real sign-in, Kyle lands on an attacker's page, which could phish the site password.
- **Fix direction:** resolve `next` against the site origin with `URL`, and require the same origin.

#### BUG-012: Site Approve on a `proposed` row ignores the ladder, and the ladder exception it triggers halts the league
- **Severity:** Medium · **Confidence:** Confirmed · **Area:** Web decisions / Yahoo executor
- **Location:**
  - `apps/web/components/DecisionButtons.tsx:9-10`
  - `apps/web/lib/decide.ts:20`
  - `apps/web/app/l/[league]/trades/page.tsx:257-263`
  - `apps/worker/src/trigger/plan-and-alert.ts:66-67`
  - `packages/connectors/yahoo/src/execute.ts:165-168`
- **What's wrong:** the waiver-focus run leaves non-pickup intents in `proposed`, and the site shows Approve on them. Approving an off-ladder type (for example a `trade_respond` reject) sends it to `submitted`. The executor then raises a blocking `ladder` exception.
- **How to trigger:** on the Trades page, Approve a planner reply that is still `proposed` while trades are off the ladder.
- **Impact:** every HypeSeason move and plan is blocked until Kyle resolves it by hand.
- **Fix direction:** offer Approve only when the ladder in force lets an executor run the type, and Done/Skip otherwise.

#### BUG-013: The PC loop loses outcome pushes when a pass stops early
- **Severity:** Medium · **Confidence:** Confirmed · **Area:** PC executor
- **Location:** `apps/pc-executor/src/main.ts:134-135` (no `report` passed); `packages/connectors/yahoo/src/executor.ts:178-182` (`onMovesDone` only runs when `executeSubmitted` returns normally)
- **What's wrong:** a move that was saved, followed by a sign-in, lease-lost or not-posted error on the next move, throws past `onMovesDone`, and the partial report is dropped. The cloud path passes `report` and notifies in `finally`; the PC doesn't.
- **How to trigger:** two approved moves. The first saves, then Yahoo shows a sign-in page.
- **Impact:** no "Saved on Yahoo" or "could not be confirmed" push, which breaks "no push means not saved".
- **Fix direction:** pass a shared report from the loop, and notify on it however the pass ends.

#### BUG-014: An approved move stopped by a guardrail can't be cleared, and blocks the league again after every resolve
- **Severity:** Medium · **Confidence:** Confirmed · **Area:** Yahoo executor / ledger
- **Location:**
  - `packages/connectors/yahoo/src/execute.ts:165-219` (ladder, protected-player, approval-required and unsupported guardrails raise an exception and leave the row `submitted`)
  - `packages/core/src/index.ts:66-76`, `:84-88` (no `submitted → cancelled`; Reject excludes `submitted`)
  - `apps/web/app/exceptions/page.tsx:11-18`
- **What's wrong:** the row never leaves `submitted`, and resolving the exception doesn't touch it. Kyle also has no way to withdraw a move he approved by mistake.
- **How to trigger:** lower a type to observe while an approved move waits, or protect a player after approving his drop.
- **Impact:**
  - The next pass raises the same blocking exception, and everything (lineups included) stops until the week ends.
  - The message tells Kyle to "cancel the move", which the ledger can't do.
- **Fix direction:** give guardrail stops a terminal status with the reason, and allow Kyle to cancel a `submitted` row.

#### BUG-015: Dropping a defense sends a non-numeric drop id
- **Severity:** Medium · **Confidence:** Suspected (Yahoo's confirmation page isn't captured yet) · **Area:** Yahoo transactions
- **Location:**
  - `packages/connectors/yahoo/src/transactions.ts:168-169`, `:182`, `:217-220`
  - `packages/connectors/yahoo/src/team-page.ts:170`
- **What's wrong:**
  - A defense row's key is `DEF:<name>`, with no Yahoo id, so `dpid=DEF:Bengals` is sent.
  - The numeric id is on the real page (the select name and `data-ys-playerid`) but isn't kept.
- **How to trigger:** a DEF stream (`add_drop`) or a DEF drop.
- **Impact:** every defense stream fails before posting, with "an approved move was not made".
- **Fix direction:** capture the defense's numeric Yahoo id from the row and use it as the drop id.

#### BUG-016: Fantrax `setLineup` can move a player off IR
- **Severity:** Medium · **Confidence:** Confirmed (in code; needs a timing window) · **Area:** Fantrax connector / Hawks execute
- **Location:**
  - `packages/connectors/fantrax/src/lineup.ts:104-107` (refuses only moves *to* IR), `:45-47`, `:116-120`
  - `apps/worker/src/trigger/hawks-execute.ts:92` (filters only rows whose slot is `IR`)
  - `packages/connectors/fods/src/lineup.ts:51-55` (no IR guard at all)
- **What's wrong:** a wanted BN/G/F/C/FLX row for a player Fantrax now shows on IR becomes an IR→slot move.
- **How to trigger:** a player is on the bench when the plan is made and is put on IR before the row runs. Held rows retry all day.
- **Impact:** an IR activation without Kyle, breaking the "never an IR move" rule; it can also exceed the 15-man limit.
- **Fix direction:** refuse any move of a player currently on IR to a non-IR slot.

#### BUG-017: A Fantrax sign-in stop before sending is reported as "posted"
- **Severity:** Medium · **Confidence:** Confirmed · **Area:** Fantrax connector
- **Location:**
  - `packages/connectors/fantrax/src/lineup.ts:157-165`
  - `packages/connectors/fantrax/src/browser-transport.ts:112-115`, `:126-146`
  - `packages/connectors/fantrax/src/api.ts:30` (`LoginRequiredError` is not a subclass of the "not sent" error)
- **What's wrong:**
  - After its 20-second budget, `post()` reopens the connection. `reopen()` throws `LoginRequiredError` on a blocked or login page before anything is sent.
  - The execute catch re-throws only `FantraxBrowserUnavailableError`, so the result is `posted:true`, "execute failed".
  - A 403/429/503 is also read as a sign-in stop.
- **How to trigger:** a slow read plus preview, followed by a Cloudflare challenge.
- **Impact:**
  - A false `unverified-write` exception blocks everything.
  - The push says it was sent.
  - No `fantrax-login-required` exception is raised.
- **Fix direction:** add a distinct "not sent" error, including sign-in stops, and re-throw it from the execute step.

#### BUG-018: FODS League Index `verified` ignores salaries and totals it couldn't read
- **Severity:** Medium · **Confidence:** Confirmed in code; downstream impact Suspected · **Area:** FODS connector (salaries)
- **Location:**
  - `packages/connectors/fods/src/cap-page.ts:395-397`, `:400-409`, `:416-433`
  - Consumers: `apps/web/lib/hawks-trade.ts:174`, `:236`; `apps/worker/src/lib/hawks-league.ts:83`
- **What's wrong:**
  - `cardRow` returns a contract for any row, with salary null and unit active when the pay text isn't `$n` or "G-League". So the count check can never fail.
  - A missing footer total leaves payroll undefined.
  - A duplicate card silently overwrites the first.
- **How to trigger:** layout drift on FODS, a "Two-Way Contract" row, or "$1.2M" text.
- **Impact:** `verified:true` with null salaries, which consumers count as $0. Salary matching and partner payroll are then understated.
- **Fix direction:** `verified` should require every non-G-League salary to parse, a total on every card, and no duplicate franchises.

#### BUG-019: The roster-import name fallback can match the wrong player
- **Severity:** Medium · **Confidence:** Confirmed (the reviewer ran a probe) · **Area:** Roster import / players
- **Location:** `packages/connectors/manual/src/roster.ts:80-92`; `packages/players/src/index.ts:91-99`
- **What's wrong:**
  - When a row's Yahoo id isn't in the crosswalk (a rookie or new signing), an exact name+position match is accepted.
  - That happens even when the matched record carries a different Yahoo id, and with no team check when there is a single match.
- **How to trigger:** a new "Mike Williams" WR with Yahoo id 99999, while the crosswalk only has the veteran (30150).
- **Impact:** the namesake's forecasts and stats are used, on every team page import (and in `confirmFromReadback` and grading).
- **Fix direction:** treat the row as unresolved when its Yahoo id differs from the record's non-empty Yahoo id.

#### BUG-020: The dynasty `currentSeason: 0` fallback is used as a real season
- **Severity:** Medium · **Confidence:** Confirmed · **Area:** Worker (Hawks contracts and free agents)
- **Location:**
  - `apps/worker/src/lib/hawks.ts:422`
  - `apps/worker/src/lib/hawks-contracts.ts:103`, `:257`, `:297`
  - `apps/worker/src/lib/hawks-free-agents.ts:203` (both use `??`; `hawks-league.ts:180` correctly uses `||`)
- **What's wrong:** when the dynasty inputs fail to load, season 0 flows into the contracts board, the free-agent lists and the reminder keys.
- **How to trigger:** any parquet, draft or rosters download failure.
- **Impact:**
  - Wrong season arithmetic.
  - Reminder rows keyed `0-YYYY-MM-DD` never expire, and the next normal run creates them again, so the to-do and pushes are duplicated.
- **Fix direction:** treat 0 as missing everywhere, and key reminders only on a validated season.

#### BUG-021: Slack league talk covers about 10 days, not Kyle's 30
- **Severity:** Medium · **Confidence:** Confirmed · **Area:** Worker (Slack)
- **Location:** `apps/worker/src/lib/hawks-slack.ts:103`, `:117-122`; also `apps/worker/src/trigger/hawks-slack.ts:196-200`, which ignores `front-office.json` `slack.days` and `slack.push`
- **What's wrong:** the talk is parsed from snapshots fetched in the last 10 days. After the 90-day backfill ages out (Nov 7), the window is about 10 days.
- **How to trigger:** any hourly read after Nov 7, 2026.
- **Impact:** shopping lists, idea ranking and the League tab lose posts from days 10-30; pushes can't be turned off.
- **Fix direction:** read stored messages back 30 days, and keep the 10-day window for de-duplication only.

#### BUG-022: A lineup first recorded by the waiver run never gets a T-90 alert
- **Severity:** Medium · **Confidence:** Confirmed · **Area:** Worker (plan-and-alert)
- **Location:** `apps/worker/src/trigger/plan-and-alert.ts:61-71`
- **What's wrong:**
  - The waiver run records every intent but alerts only pickups, so the lineup row stays `proposed`.
  - A T-90 alerts only rows it just created.
  - A retry after a crash between `recordPlan` and the alert is silent for the same reason.
- **How to trigger:** Tuesday's waiver run finds a lineup change, then Thursday's T-90 computes the same lineup.
- **Impact:** Kyle's first prompt is the lock check 30 minutes before kickoff.
- **Fix direction:** alert every alertable row that is still `proposed`, not only new ones.

#### BUG-023: The stale-data guard can never fire, and its block scope is ignored
- **Severity:** Medium · **Confidence:** Confirmed · **Area:** Worker / ingest
- **Location:** `apps/worker/src/lib/context.ts:30`, `:179-183`; `apps/worker/src/trigger/plan-and-alert.ts:53-59`; `apps/worker/src/lib/scans.ts:149-150`
- **What's wrong:**
  - `inputAges` uses the download time, with a 30-minute cache, against 24-72 h limits, so data that is stale upstream always passes.
  - If the guard ever fired, its `blocks: {actionTypes, week}` scope would be ignored by `openExceptions`, blocking the whole league with no push.
- **How to trigger:** nflverse or FantasyPros stop updating.
- **Impact:** plans run on stale injuries or ranks without warning.
- **Fix direction:** measure the data's own age (last-modified, scrape date), and either honour the scope or make the exception non-blocking and push it.

#### BUG-024: The Hawks daily lineup emits moves that gain nothing
- **Severity:** Medium · **Confidence:** Confirmed (the reviewer ran a script) · **Area:** NBA planner
- **Location:** `packages/planner/src/nba/daily.ts:70`, `:86-105`, `:119-128`; `apps/worker/src/trigger/hawks-daily.ts:183`
- **What's wrong:** among equal-value assignments, the first one found wins, with no preference for the current slots. A move is emitted for every slot difference.
- **How to trigger:** several starters with equal projections. The plan swaps G/F/FLX around for a gain of 0.
- **Impact:**
  - At `auto`, each such plan creates a ledger row, a Fantrax save (a Browserless unit) and a "+0.0" push, and overwrites Kyle's arrangement.
  - If one of the swaps involves a player whose game has started, the whole row fails, taking the real moves down with it.
- **Fix direction:** break ties toward the current slots, and emit nothing when the value doesn't change.

#### BUG-025: Missing NBA box scores count as "did not play"
- **Severity:** Medium · **Confidence:** Confirmed (mechanism; bites when the sources lag) · **Area:** NBA planner
- **Location:** `packages/planner/src/nba/context.ts:60-71`; `apps/worker/src/lib/hawks.ts:269-275` (`staleGameDays` is only printed)
- **What's wrong:** every completed schedule game with no box row counts as a miss.
- **How to trigger:** sportsdataverse's box-score file lags its schedule's `completed` flag.
- **Impact:** healthy players on teams that played drop from about 0.91 to 0.66 P(plays), and auto lineups bench them.
- **Fix direction:** cap the team's dates at the box scores' latest day.

#### BUG-026: Slack team matching finds franchise nicknames across word boundaries
- **Severity:** Medium · **Confidence:** Confirmed (the reviewer ran a script) · **Area:** NBA league talk
- **Location:** `packages/planner/src/nba/league-talk.ts:157` (`alnum` strips spaces), `:183-188`, `:350-354`
- **What's wrong:** matching runs on substrings of the space-stripped text.
- **How to trigger:**
  - "the Atlanta Hawks" contains "theat" → "heat", which credits MIA.
  - An owner named "Heather" maps to Miami.
  - "hornets" contains "nets", which credits BKN.
- **Impact:** deals, posts and pushes land on the wrong teams, and the brainstorm gets wrong trade-block tags. `slack.json` `owners` is empty, so every owner relies on this auto-match.
- **Fix direction:** match on whole words.

#### BUG-027: Slack player matching by last name picks the wrong player
- **Severity:** Medium · **Confidence:** Confirmed (the reviewer ran a script) · **Area:** NBA league talk
- **Location:** `packages/planner/src/nba/league-talk.ts:236-244`; the everyday-word list at `:155`
- **What's wrong:** a unique rostered last name wins even when the text names a different first name, and the everyday-word list is incomplete.
- **How to trigger:**
  - "Seth Curry" reads as Stephen Curry; "Thanasis Antetokounmpo" reads as Giannis.
  - "looking for a small forward" reads as shopping Javon Small.
- **Impact:** false "X is shopping Y" pushes, false brainstorm buy targets, and wrong idea ranking.
- **Fix direction:** reject a last-name hit when the word before it is a different first name, and extend the everyday-word list (Small, Queen, Wade, Coward, Fears, Council, Monk…).

#### BUG-028: League-tab trade ideas never check untouchables, so Peterson can be offered
- **Severity:** Medium · **Confidence:** Suspected (depends on how widely the rule applies) · **Area:** NBA planner (league ideas)
- **Location:** `packages/planner/src/nba/league.ts:306-319`; `apps/worker/src/lib/hawks-league.ts:212-213`; only `packages/planner/src/nba/brainstorm.ts:298-302` enforces the rule
- **What's wrong:** `myGive` is built from every asset with value.
- **How to trigger:** the nightly sweep finds an idea where Peterson is the best give.
- **Impact:** a League-tab idea, and the WordPress post its 👍 drafts, can include an untouchable player.
- **Fix direction:** pass `trades.untouchable` into `leagueIdeas` and leave those players out of `myGive`.

#### BUG-029: A held site lineup is rebuilt without looking at Yahoo's current slots or locks
- **Severity:** Medium · **Confidence:** Confirmed (the reviewer traced it) · **Area:** NFL planner
- **Location:** `packages/planner/src/index.ts:784-813`; the swap intent at `:649`
- **What's wrong:** `keepHeldLineup` rebuilds the lineup purely from Kyle's held site payload.
- **How to trigger:** Kyle sets a lineup on the site, later swaps C for D on Yahoo, D's game starts, and another starter is ruled out.
- **Impact:**
  - The swap intent tries to move a locked D back, so the merge refuses the whole row, including the legitimate swap.
  - Kyle's later Yahoo edits are reverted.
  - Win probability and the guardrail are computed on a stale lineup.
- **Fix direction:** build the kept lineup on top of `previousLineup`, leaving locked players and later Yahoo edits where they are.

#### BUG-030: A game-day K/DEF stream leaves the K/DEF slot empty
- **Severity:** Medium · **Confidence:** Confirmed on the planner side; Yahoo's placement of added players Suspected · **Area:** NFL planner
- **Location:** `packages/planner/src/index.ts:583-663`
- **What's wrong:** the lineup intent is computed with the current K in the K slot, then the stream drops that K. No intent starts the player who was added.
- **How to trigger:** a stream proposed at the T-90 of the K's own kickoff slot.
- **Impact:** the K slot scores 0 unless Kyle moves the added player himself. Yahoo puts adds on the bench.
- **Fix direction:** put the added player into that plan's lineup intent, or give the stream move a target slot.

#### BUG-031: In playoff weeks 16-17 the bracket restarts at week 15 and ignores real results
- **Severity:** Medium · **Confidence:** Confirmed · **Area:** NFL planner (playoffs)
- **Location:** `packages/planner/src/playoffs.ts:78-88`, `:166-186`; `packages/planner/src/index.ts:505`, `:744`
- **What's wrong:** `playoffWeeks` keeps every playoff week after week 14, whatever the current week is. Round 1 is re-simulated from the final standings.
- **How to trigger:** plans in weeks 16 and 17.
- **Impact:** an eliminated team still gets weight on later weeks, and stashes are still suggested after elimination. Guardrail values, offer grades and the waiver-gem scan are skewed.
- **Fix direction:** start the bracket at the current round, with the teams still alive.

#### BUG-032: The other team's side of every NFL trade is graded with Kyle's playoff weights
- **Severity:** Medium · **Confidence:** Confirmed · **Area:** Decisions (trade grading)
- **Location:**
  - `packages/decisions/src/trade.ts:125-136`, `:159-160`, `:258-259`, `:307`, `:332`
  - `packages/planner/src/playoffs.ts:64-69`
  - `packages/planner/src/index.ts:539`
- **What's wrong:** one `weights` / `weeksEquivalent` pair, built from `o.mine.playing`, values both sides.
- **How to trigger:** any plan with a league schedule, which turns on playoff odds.
- **Impact:** skews the "doesn't hurt them" screen, the unfair flag, P(accept), the ordering, and the "they gain +1/week" filter.
- **Fix direction:** give each side its own week weights from that team's playoff odds.

#### BUG-033: `pnpm model:fit` with no flags overwrites the live NFL fit and drops shipped decisions
- **Severity:** Medium · **Confidence:** Confirmed · **Area:** Tools
- **Location:** `tools/fit-model.ts:41-47`; `packages/backtest/src/run.ts:482-515` (it stamps `version: "nfl-forecast-v1.2"`)
- **What's wrong:**
  - The default path writes a fresh fit with no `laterRank` (Kyle's Oct 30 decision), no hazard, no handcuff and no `hazardFittedAt`.
  - It keeps the old version label, and the simulation seeds use that label.
- **How to trigger:** following CLAUDE.md's "`pnpm model:fit` rebuilds `fixtures/models/nfl-v1.json`".
- **Impact:** the later-week rank and the hazard switch off silently, under the old version name.
- **Fix direction:** merge onto the existing fixture, refuse to overwrite without a flag, and require a new version.

#### BUG-034: `pnpm roster:import --paste` saves a one-team snapshot that the worker reads as the whole league
- **Severity:** Medium · **Confidence:** Confirmed · **Area:** Tools / worker
- **Location:** `tools/import-roster.ts:43-51`, `:57-61`; `apps/worker/src/lib/context.ts:35-46`; `packages/planner/src/index.ts:613`
- **What's wrong:** the snapshot holds only team 6, and the worker uses the newest snapshot as is.
- **How to trigger:** the documented `--paste my-team.txt --team 6 --week N` flow.
- **Impact:** until the next full import:
  - every other team's player looks like a free agent, so streams suggest rostered players;
  - there is no opponent, so no win probability;
  - standings and offers are lost.
- **Fix direction:** merge the pasted team into the latest full snapshot, or refuse to save a partial one.

#### BUG-035: Band RMSE scores each variant on different rows
- **Severity:** Medium · **Confidence:** Confirmed · **Area:** Backtest (NBA)
- **Location:** `packages/backtest/src/nba.ts:177-183`, `:196-202`
- **What's wrong:** each variant's "band" is the set of rows *it* predicts at 15 or more.
- **How to trigger:** any v1 grid search, or round 2.
- **Impact:** it picked the shipped M2 parameters, and R3 "passed" band RMSE (9.7415 vs 9.7428) on different samples.
- **Fix direction:** define the band from one common reference prediction.

#### BUG-036: NFL availability, persistence and IR samples use week 18 as a target week
- **Severity:** Medium · **Confidence:** Confirmed mechanism; magnitude Suspected · **Area:** Backtest (NFL)
- **Location:**
  - `packages/backtest/src/availability.ts:51`, `:64`
  - `packages/backtest/src/persistence.ts:62`, `:77`
  - `packages/backtest/src/ir.ts:50`, `:73`
  - `packages/backtest/src/roster-value.ts:236`, `:250`
- **What's wrong:** `last = max(s.weeks)` is 18, but HypeSeason ends at week 17, and starters often rest in week 18.
- **How to trigger:** `fitForLive` with the hazard, or study A1.
- **Impact:** the shipped healthy-player hazard is low at long horizons.
- **Fix direction:** cap target weeks at the fantasy season's last week.

#### BUG-037: The draft study counts unmatched picks as 0 in every career year
- **Severity:** Medium · **Confidence:** Confirmed mechanism; magnitude Suspected · **Area:** Backtest (NBA dynasty)
- **Location:** `packages/backtest/src/nba-dynasty.ts:254-265`; `docs/backtest/nba-dynasty.json:1072` (234 unmatched of 1,380)
- **What's wrong:** ambiguous names and late debuts score 0, even in seasons they played.
- **How to trigger:** `pnpm backtest:nba:dynasty`.
- **Impact:** the shipped S1 draft-slot curve is biased low.
- **Fix direction:** drop unmatched picks unless they are confirmed never to have played, or widen the match window and add aliases.

### Low

#### BUG-038: Slack button replies probably never show, and the 3-second ack is at risk
- **Severity:** Low · **Confidence:** Suspected · **Area:** Web (Slack)
- **Location:** `apps/web/app/api/slack/interact/route.ts:19-25`
- **What's wrong:**
  - A `block_actions` reply in the HTTP body is ignored by Slack, which only acks it; replies go through `response_url`.
  - The decision and up to two sequential wakes, each with a 5-second timeout, run before the ack.
- **How to trigger:** tap Approve in Slack.
- **Impact:** there's no "Recorded…" reply, and a cold start can show a Slack error even though the decision was recorded.
- **Fix direction:** ack at once, then post the result to `response_url`.

#### BUG-039: The to-do query is capped at 50 rows before filtering
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Web (to-do)
- **Location:** `apps/web/lib/data.ts:49-54`; `apps/web/lib/todo.ts:120`
- **What's wrong:** Hawks `alerted` drafts and expired `awaiting_approval` rows never expire, but still count toward the 50.
- **How to trigger:** more than 50 open rows build up over a few weeks of Hawks drafts.
- **Impact:** the oldest needs-you items drop off, and the headline count is wrong.
- **Fix direction:** query `awaiting_approval` and `alerted` without the cap, and leave expired rows out in SQL.

#### BUG-040: Approval tokens fail open when `APPROVAL_SECRET` is unset, and the GET page reflects `actionId` unescaped
- **Severity:** Low (misconfiguration only) · **Confidence:** Confirmed · **Area:** Web / notify
- **Location:**
  - `apps/web/app/a/[token]/route.ts:37-45`
  - `apps/web/app/api/slack/interact/route.ts:17`
  - `packages/notify/src/token.ts:29-44` (accepts `""`)
- **What's wrong:** with the secret missing, tokens signed with an empty key verify, and `actionId` is put into the HTML raw.
- **How to trigger:** deploy without `APPROVAL_SECRET`, then open a forged token.
- **Impact:** reflected XSS on the site origin, and forged decisions through Slack. Slack's own signature is still required there.
- **Fix direction:** refuse an empty secret in the library, and HTML-escape the interpolated values.

#### BUG-041: Times are shown in bare UTC, and trade-note dates use the UTC day
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Web
- **Location:**
  - `apps/web/lib/hawks.tsx:42-43`, `:108`
  - `apps/web/lib/executor-state.ts:31`
  - `apps/web/lib/trade-center.ts:98`; `apps/web/lib/hawks-league.ts:149`
- **What's wrong:** these use `toISOString` or a "UTC" label, where the convention is Pacific.
- **How to trigger:** view the Hawks lock check or the lease line; like an idea after 4 PM PST.
- **Impact:** confusing times, and notes dated tomorrow.
- **Fix direction:** format with `SITE_TZ`.

#### BUG-042: The NBA season is hardcoded in the Hawks plan status lookup
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Web (Hawks)
- **Location:** `apps/web/lib/hawks.tsx:61` (`` `2027-${plan.date}` ``), compared with the worker's `NBA_SEASON ?? "2027"`
- **What's wrong:** the period key's year is fixed.
- **How to trigger:** the next season, or `NBA_SEASON` changes.
- **Impact:** "today's lineup: <status>" disappears from This week.
- **Fix direction:** read the period key from the snapshot.

#### BUG-043: A move interrupted between its save and its ledger write ends with the wrong status
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Yahoo executor
- **Location:** `packages/connectors/yahoo/src/execute.ts:283-300`, `:336-338`; `packages/connectors/yahoo/src/transactions.ts:126`, `:162`
- **What's wrong:** the next pass sees "already on the roster" or "claim pending" and marks the row failed, though it was made.
- **How to trigger:** the PC sleeps or is killed after the POST and before the transition.
- **Impact:** a false "approved move was not made" push. There is no double submit.
- **Fix direction:** when a pre-check finds the move already on Yahoo, confirm it from that read.

#### BUG-044: The executor still runs an auto-submitted row after its level is lowered to approve
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Yahoo executor
- **Location:** `packages/connectors/yahoo/src/execute.ts:165` (only refuses `never`), `:180`
- **What's wrong:** a `policy:auto` submission isn't re-checked against the current level.
- **How to trigger:** lower pickups from auto to approve while an auto row waits.
- **Impact:** a move runs without the approval the new level asks for.
- **Fix direction:** for after-approval types, require a `kyle:*` submit, as trades already do.

#### BUG-045: Slack search silently drops the newest messages past 3,000
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Slack connector
- **Location:** `packages/connectors/slack/src/client.ts:170-193`
- **What's wrong:** results are sorted oldest first and capped at 30 pages, with no truncated flag.
- **How to trigger:** a 90-day backfill with more than 3,000 messages.
- **Impact:** the next hourly read treats the rest as fresh, which can fire a burst of pushes about old posts.
- **Fix direction:** return a truncated flag and keep paging.

#### BUG-046: Stepien `tradeable` reads "UNTRADEABLE" as tradeable
- **Severity:** Low · **Confidence:** Suspected (FODS's wording is unknown) · **Area:** FODS connector
- **Location:** `packages/connectors/fods/src/cap-page.ts:206`
- **What's wrong:** the check is `/TRADEABLE/ && !/NOT|LOCK/`.
- **How to trigger:** FODS labels a locked pick "UNTRADEABLE" or "NON-TRADEABLE".
- **Impact:** a locked pick shows as tradeable.
- **Fix direction:** match the known tradeable token exactly.

#### BUG-047: `CookieFodsBrowser` sends Kyle's FODS cookie to off-site redirects
- **Severity:** Low (no production caller) · **Confidence:** Confirmed · **Area:** FODS connector
- **Location:** `packages/connectors/fods/src/cookie-browser.ts:35-43`
- **What's wrong:** each redirect hop is re-requested with the cookie, whatever its origin.
- **How to trigger:** FODS redirects to an outside sign-in provider.
- **Impact:** the session cookie leaks to a third-party host.
- **Fix direction:** stop on an off-origin `Location`.

#### BUG-048: FODS `setLineup` has no own-team guard and mislabels timeouts
- **Severity:** Low (FODS isn't live) · **Confidence:** Suspected · **Area:** FODS connector
- **Location:** `packages/connectors/fods/src/lineup.ts:38-43`, `:76`, `:78-82`
- **What's wrong:** any `teamId` is posted, and any `postJson` error is reported as "not sent".
- **How to trigger:** a wrong `teamId`, or a timeout after the request left.
- **Impact:** a save on another team, or a wrong `posted:false`.
- **Fix direction:** require the Hawks' uuid, and separate errors that happen before sending.

#### BUG-049: Read-only passes and lease renewals stamp `last_pass_at`, so the PC's quick wake can miss a tap
- **Severity:** Low · **Confidence:** Confirmed · **Area:** db (leases and wakeups)
- **Location:** `packages/db/src/leases.ts:30-36`; `packages/db/src/wakeups.ts:40`
- **What's wrong:** an approval made just before a read pass is counted as handled.
- **How to trigger:** approve while the cloud read or a re-import pass starts.
- **Impact:** the 15-second wake doesn't fire; the move waits for the next loop pass.
- **Fix direction:** stamp only passes that run moves.

#### BUG-050: Settings and registry JSON writes are read-modify-write with no lock
- **Severity:** Low · **Confidence:** Confirmed · **Area:** db
- **Location:**
  - `packages/db/src/site-settings.ts` (`recordTradeReaction` at `:166`, `updateLadder`, `updatePreferences`)
  - `packages/db/src/preferences.ts:117-168`
  - `packages/db/src/registry.ts:183-203`
- **What's wrong:** each one selects and then rewrites the whole column.
- **How to trigger:** two quick 👎 taps, or a Settings save during a reaction.
- **Impact:** one edit is lost silently. A lost `siteEdits` stamp lets the next seed overwrite Kyle's edit.
- **Fix direction:** use a transaction with `FOR UPDATE`, or `jsonb_set` on the changed key.

#### BUG-051: A player missing from a later read counts as dropped or traded away
- **Severity:** Low · **Confidence:** Suspected · **Area:** Roster check
- **Location:** `packages/connectors/manual/src/roster-check.ts:38-47`; `packages/connectors/manual/src/roster.ts:126-130`
- **What's wrong:** unresolved rows are left out of `players`, and absence counts as "dropped".
- **How to trigger:** the dropped player fails to resolve in a later read.
- **Impact:** an `alerted` or `reported_done` drop or trade is confirmed without proof, which breaks Rule 3.
- **Fix direction:** only treat absence as a drop when the read has no unresolved rows.

#### BUG-052: Pasted Los Angeles and New York defenses never resolve
- **Severity:** Low · **Confidence:** Confirmed (the reviewer ran a probe) · **Area:** Manual import
- **Location:** `packages/connectors/manual/src/roster.ts:74-78`; `packages/connectors/manual/src/paste.ts`
- **What's wrong:** the defense is looked up by its city name, ignoring the team code the paste already holds.
- **How to trigger:** paste a page with LAR, LAC, NYJ or NYG D/ST.
- **Impact:** an "unknown defense" import failure.
- **Fix direction:** fall back to `r.team`.

#### BUG-053: Check-then-insert races open duplicate exceptions and reads
- **Severity:** Low · **Confidence:** Confirmed · **Area:** db
- **Location:** `packages/db/src/exceptions.ts:262-271`; `packages/db/src/read-requests.ts:189-215`; `packages/db/src/ledger.ts:150-157`
- **What's wrong:** these select and then insert, with no lock and no unique constraint.
- **How to trigger:** concurrent jobs or taps.
- **Impact:** duplicate exceptions and pushes; duplicate Browserless reads.
- **Fix direction:** add a partial unique index, or `FOR UPDATE`.

#### BUG-054: The player crosswalk shares ids between different players
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Players
- **Location:**
  - `fixtures/players/crosswalk-2026.csv:2550`, `:2553` (gsis `00-0031320` on both Fred Williams KC and Kevin Smith SEA)
  - `:2059`, `:2075` (espn `2582138` and pfr `CartKy01` on both Kyle Carter and David Morgan)
  - `packages/players/src/index.ts:64-73`
- **What's wrong:** `PlayerIndex.add` merges records silently, and the build has no uniqueness check.
- **How to trigger:** look up either id.
- **Impact:** the wrong player is returned.
- **Fix direction:** fail the build on shared ids.

#### BUG-055: Pausing `set_lineup` stops the whole plan run, waiver alerts included
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Worker
- **Location:** `apps/worker/src/trigger/plan-and-alert.ts:35`
- **What's wrong:** the lineup pause is checked for the whole run, and other paused types are still alerted.
- **How to trigger:** pause lineups only.
- **Impact:** no waiver-claims alert.
- **Fix direction:** check pauses per intent type.

#### BUG-056: The Hawks executor posts superseded auto lineups
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Worker (Hawks)
- **Location:** `apps/worker/src/trigger/hawks-execute.ts:44`; `apps/worker/src/trigger/hawks-daily.ts:206`
- **What's wrong:** supersede only cancels open rows, so an older `submitted` row runs before the newer one.
- **How to trigger:** Browserless is down at 9 AM, then the 3 PM run records a new lineup.
- **Impact:** two writes and two pushes; if the newer one fails, the stale lineup stays.
- **Fix direction:** expire older `submitted` lineups of the day.

#### BUG-057: The Sunday 8:30 plan and the early-slot T-90 fire at the same instant
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Worker (bookings)
- **Location:** `apps/worker/src/lib/bookings.ts:47-60`; `apps/worker/test/bookings.test.ts:35-36` asserts both at 15:30Z
- **What's wrong:** two full plan runs are booked for the same moment.
- **How to trigger:** any Sunday.
- **Impact:** double compute, and two Approve pushes for the same row.
- **Fix direction:** skip the T-90 when it coincides with the Sunday plan.

#### BUG-058: A T-90 whose time has passed gets no run and no lock check
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Worker (bookings)
- **Location:** `apps/worker/src/lib/bookings.ts:50`, `:79`
- **What's wrong:** `at <= now` is skipped even when the kickoff is still ahead.
- **How to trigger:** the 4 AM planner fires late, before a London game (T-90 at 5:00 AM PT).
- **Impact:** no plan and no lock check for that slot.
- **Fix direction:** run at once when now is before kickoff.

#### BUG-059: Some push failures lose the message for good
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Worker
- **Location:** `apps/worker/src/trigger/grade-week.ts:91`; `apps/worker/src/lib/hawks-contracts.ts:279-303`, `:312-314`
- **What's wrong:** the scorecard push isn't caught, and the retry skips the league as already graded. Contract reminders are recorded before the push.
- **How to trigger:** every push channel fails once.
- **Impact:** the scorecard or deadline push is never sent.
- **Fix direction:** catch the push and record it only after it is delivered.

#### BUG-060: The two-way free-agent route closes on Jan 1 itself
- **Severity:** Low · **Confidence:** Confirmed · **Area:** NBA planner
- **Location:** `packages/planner/src/nba/free-agents.ts:133`, `:139-140`
- **What's wrong:** `date >= "YYYY-01-01"`, though Jan 1 is the last day under CBA pg. 3 and `calendar.json`.
- **How to trigger:** view free agents on Jan 1.
- **Impact:** the route shows closed one day early.
- **Fix direction:** use `>`.

#### BUG-061: The brainstorm's "young player" filter mixes scales and hardcodes the season
- **Severity:** Low · **Confidence:** Confirmed · **Area:** NBA brainstorm
- **Location:** `packages/planner/src/nba/brainstorm.ts:274`, `:323`, `:349`
- **What's wrong:** 2029-30 on the 82-game scale is compared with this season's rest of season, and index 3 and the "2026-27" text are fixed.
- **How to trigger:** late season, when the rest-of-season value shrinks; or the season rollover.
- **Impact:** nearly every player 25 or under counts as "rising".
- **Fix direction:** compare against this season's 82-game pace, and derive the index.

#### BUG-062: Rest-of-season injury rules disagree with the daily ones
- **Severity:** Low · **Confidence:** Confirmed · **Area:** NBA planner
- **Location:** `packages/planner/src/nba/ros.ts:95-104`; `packages/planner/src/nba/expected.ts:23`, `:108-112`
- **What's wrong:** an "unknown" status is healthy in rest of season but 0.75 daily; GTD is 0.5×healthy in rest of season, 0.5 daily.
- **How to trigger:** an unmapped ESPN status such as "Questionable".
- **Impact:** small shifts in trade values.
- **Fix direction:** use one availability table.

#### BUG-063: `checkTradeSalary` treats G-League contracts asymmetrically
- **Severity:** Low · **Confidence:** Suspected (the provision is `ask-commissioner`) · **Area:** Rules (cap)
- **Location:** `packages/rules/src/cap.ts:235`
- **What's wrong:** an incoming G-League salary is added to payroll, but an outgoing one is never subtracted.
- **How to trigger:** a trade sending a G-League contract.
- **Impact:** payroll after the trade is overstated.
- **Fix direction:** treat both directions the same, per the commissioner's answer.

#### BUG-064: PUP-R and NFI-R players get the "designated for return" IR curve
- **Severity:** Low · **Confidence:** Suspected (the meaning of Yahoo's label) · **Area:** NFL planner
- **Location:** `packages/planner/src/index.ts:65`, `:366`, `:827-833`
- **What's wrong:** `/-R$/` matches every reserve tag, but the curve was fitted on IR-R only. PUP-P and NFI-A read as healthy.
- **How to trigger:** a PUP-R player on a roster.
- **Impact:** inflated return odds, values and guardrail.
- **Fix direction:** treat only IR-R as designated.

#### BUG-065: Win probability and the matchup-check scan ignore points already scored
- **Severity:** Low · **Confidence:** Confirmed · **Area:** NFL planner / scans
- **Location:** `packages/planner/src/index.ts:589-605`; `packages/planner/src/scans.ts:229-241`
- **What's wrong:** they use the pre-game distributions all day.
- **How to trigger:** a scan in the middle of Sunday.
- **Impact:** stale "win chance" pushes.
- **Fix direction:** use live scores, or skip the scan once games have started.

#### BUG-066: One-week streams are graded over every later week
- **Severity:** Low · **Confidence:** Confirmed · **Area:** NFL counterfactual
- **Location:** `packages/planner/src/counterfactual.ts:313-322`, `:141-163`
- **What's wrong:** a `gainThisWeek` stream is compared against a multi-week average.
- **How to trigger:** any K/DEF stream.
- **Impact:** the Scorecard headline is skewed.
- **Fix direction:** grade a one-week move over its own week.

#### BUG-067: Duplicate or pointless `set_lineup` rows
- **Severity:** Low · **Confidence:** Confirmed · **Area:** NFL planner
- **Location:** `packages/planner/src/index.ts:583-585`, `:653`; `packages/decisions/src/lineup.ts:77-80`
- **What's wrong:** the payload order follows the import's row order, so a re-ordered read gives a new key. Flex permutations count as changes.
- **How to trigger:** Yahoo re-orders its rows, or two equal starters swap between WR and W/T.
- **Impact:** extra Approve prompts for moves that gain nothing.
- **Fix direction:** sort the payload and ignore pure flex permutations.

#### BUG-068: Stash moves don't check locks
- **Severity:** Low · **Confidence:** Confirmed · **Area:** NFL planner
- **Location:** `packages/planner/src/valuable.ts:91-95`; `packages/planner/src/index.ts:914-916`
- **What's wrong:** neither the drop nor the free-agent add of a stash is lock-checked.
- **How to trigger:** a Sunday run proposes a stash.
- **Impact:** a move Yahoo refuses, ending as a failed row.
- **Fix direction:** filter out locked players.

#### BUG-069: The week review counts lineups replaced by Kyle's own as "rejected"
- **Severity:** Low · **Confidence:** Confirmed · **Area:** NFL week review
- **Location:** `packages/planner/src/week-review.ts:90-96`; `apps/web/lib/own-moves.ts:76`
- **What's wrong:** the Kyle-actor check runs before the "replaced" note check.
- **How to trigger:** save a site lineup while a plan lineup is open.
- **Impact:** the numbers behind the decision on the `auto` level are skewed.
- **Fix direction:** check the supersede note first.

#### BUG-070: Offers are recommended for rejection over data issues, whatever their value
- **Severity:** Low · **Confidence:** Confirmed · **Area:** NFL trades
- **Location:** `packages/planner/src/trades.ts:329-334`; `packages/decisions/src/trade.ts` (any issue becomes a reject)
- **What's wrong:** an offer that names a protected player or one missing from the import becomes a reject intent with an expected gain.
- **How to trigger:** stale roster data.
- **Impact:** a misleading reject suggestion. It still waits for Approve.
- **Fix direction:** list such offers as Kyle's call.

#### BUG-071: Recommendation grading isn't filtered by season
- **Severity:** Low · **Confidence:** Confirmed · **Area:** NFL counterfactual
- **Location:** `packages/planner/src/counterfactual.ts:170-173`
- **What's wrong:** rows are filtered by week only.
- **How to trigger:** grading in the 2027 season.
- **Impact:** 2026 rows mix into 2027 grades.
- **Fix direction:** filter by season too.

#### BUG-072: The optimizer falls back to the previous lineup when the bench overflows
- **Severity:** Low · **Confidence:** Confirmed (the reviewer reproduced it) · **Area:** Decisions
- **Location:** `packages/decisions/src/lineup.ts:78`, `:84-88`
- **What's wrong:** any legality error, including BN over capacity, returns the previous lineup with `total: NaN`.
- **How to trigger:** a 16-man roster with no K.
- **Impact:** no lineup intent that week, and no note explaining why.
- **Fix direction:** don't let bench overflow block the lineup, or note the fallback.

#### BUG-073: `lateScratchSwaps` never checks that the replacement is better
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Decisions
- **Location:** `packages/decisions/src/streaming.ts:64-76`; `packages/planner/src/index.ts:634-641`
- **What's wrong:** it picks the best bench player even when he projects less, and calls Doubtful "out".
- **How to trigger:** a Doubtful starter.
- **Impact:** misleading "Scratch:" text.
- **Fix direction:** only suggest a better replacement.

#### BUG-074: `projectedStats` is a stub with a wrong doc comment
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Models
- **Location:** `packages/models/src/forecast.ts:104-111`
- **What's wrong:** the doc promises the expected DEF bracket, but the stats are returned unchanged.
- **How to trigger:** any DEF forecast.
- **Impact:** a small DEF bias.
- **Fix direction:** implement it, or fix the comment.

#### BUG-075: The NBA study tools' `--write-fit` overwrites the live fits with older versions
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Tools
- **Location:**
  - `tools/backtest-nba.ts:100-109`
  - `tools/backtest-nba-round2.ts:33`, `:93-97`
  - `tools/backtest-nba-returned.ts:63` (labels v1.3 over live v1.4)
  - `tools/backtest-nba-dynasty.ts:121-127`, `:164-166`
- **What's wrong:** each one writes a fresh, older-labelled fit, dropping later blocks.
- **How to trigger:** re-run a study with `--write-fit`.
- **Impact:** a shipped model is silently rolled back.
- **Fix direction:** build on the live fixture, and refuse to lower the version.

#### BUG-076: `yahoo:sanitize` writes the fixture before checking for leftover tokens
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Tools
- **Location:** `tools/yahoo-sanitize.ts:59`, `:62-63`, `:165`
- **What's wrong:** the file is written first, and exit 1 comes only afterwards.
- **How to trigger:** a page whose token the sanitizer misses.
- **Impact:** a token-bearing fixture sits in the repo, ready to commit.
- **Fix direction:** write to a temporary path and move it into place only when clean.

#### BUG-077: The Hawks CLIs diverge from the worker they say they match
- **Severity:** Low · **Confidence:** Confirmed · **Area:** Tools
- **Location:** `tools/hawks-trade.ts:52`, `:56`, `:83-84`; `tools/hawks-matchup.ts:56`; `tools/hawks-today.ts:80`, `:96`
- **What's wrong:** there's no namesake guard and no `newestInjury`.
- **How to trigger:** a namesake, or injury timing.
- **Impact:** CLI grades differ from the site's, against CLAUDE.md's claim.
- **Fix direction:** share the worker's input builder.

#### BUG-078: Backtest edge paths: single-season calibration and the roster-study crash
- **Severity:** Low · **Confidence:** Confirmed (the Monday-scrape part is Suspected) · **Area:** Backtest
- **Location:**
  - `packages/backtest/src/run.ts:494-496` (compare `:138-139`)
  - `packages/backtest/src/roster-value.ts:134-138`, `:524-530`, `:986-992`
  - `packages/backtest/src/load.ts:146-154`
- **What's wrong:**
  - `fitForLive` with one training season calibrates with empty priors.
  - `runBlock` throws on any missing weekly page, but only W0 and W0−1 are pre-checked.
  - A Monday-dated scrape would be preferred over Friday's.
- **How to trigger:** fold 2021 of the later-rank study; one missed scrape; a Monday scrape in the data.
- **Impact:**
  - Wrong 2021 fold numbers. The ship decision is likely unaffected.
  - The roster study aborts.
  - Possible leakage.
- **Fix direction:** use the same priors fallback as `runBacktest`, pre-check every week, and pick the latest scrape before kickoff.

---

## 4. Command results

| Command | Result |
|---|---|
| `pnpm typecheck` (root `tsc` + `apps/web` under Next's config) | **Passed**, no errors. |
| `pnpm test` (vitest) | **Passed**: 133 files, 1,027 tests passed, 5 skipped. The 5 skips are `packages/connectors/yahoo/test/real-page.test.ts` suites that wait for real Yahoo captures (players list, add/drop confirmation, trade pages), so those parsers are only tested against synthetic markup. Expected stderr: one `wake.test.ts` line logging a 401 on purpose. |
| Lint | **Skipped:** no linter is configured (no ESLint config, no `lint` script). |
| `next build` (apps/web) | **Passed**, all 24 routes built. Run in a scratch copy (`cp -al` of `node_modules`) so it couldn't touch tracked files; afterwards every tracked `apps/web` file matched the original byte for byte. **Warning:** Next 16 has deprecated the `middleware.ts` file convention in favour of `proxy`. |
| `pnpm audit` | 33 advisories: 3 critical, 14 high, 14 moderate, 2 low, all transitive (details below). |
| `drizzle-kit generate` drift check (db reviewer, run against a scratch copy of the migrations) | "No schema changes": `schema.ts` matches the 0008 snapshot. |
| PR #86 CI (`check`) | Green. |

Details of the `pnpm audit` advisories:
- Almost all come from dev tooling:
  - `trigger.dev` and `@trigger.dev/build` (the CLI): `tar`, `ws`, `body-parser`, `fast-uri`, `qs`, `minimatch`, `systeminformation`, `deepmerge-ts`, `ip-address`, `zod`;
  - `vitest`: `tinypool` (critical) and `@vitest/mocker`;
  - `drizzle-kit`: `esbuild`.
- The only one in runtime code is `zod` (memory use on oversized collections), via `packages/rules`. It validates rulesets from the repo, so it isn't exploitable.
- The CLI advisories are worth an upgrade. None affects the deployed site or jobs at runtime.

---

## 5. Coverage

**Reviewed in full, every source file (not sampled):**
- `apps/web`: `app/` (every page, route and `actions.ts`), all 14 `components/`, all 31 `lib/` files, `middleware.ts`, `next.config.ts`.
- `apps/worker`: every `src/trigger/*` and `src/lib/*` file, `trigger.config.ts`.
- `apps/pc-executor`: all of `src/`.
- `packages/connectors/*`:
  - `yahoo/src`: all 20 files, including today's `lineup-merge.ts`;
  - `fantrax/src`, `fods/src`, `slack/src`, `manual/src`.
- `packages/db`:
  - all of `src/`;
  - all 9 SQL migrations and `meta/_journal.json` (the snapshot JSONs were checked with the drizzle-kit diff instead).
- `packages/core`, `notify`, `rules` (including `cap.ts`), `scoring`, `players`, `data-nflverse`, `ingest` (including `src/nba`).
- `packages/models` (including `nba/`), `decisions`, `planner` (including `nba/`), `backtest`.
- `tools/`: every script, plus `tools/lib`.

**Skimmed or only partly checked, and why:**
- `apps/web/app/globals.css`: styles only.
- Test files were run, not read line by line; the real-page Yahoo test was read.
- Breakout internals, `fitSeasonLevel` and `matchupOdds`: every one of those studies failed, so no live behaviour depends on them.
- The unverified "tables" fallback in the FODS Rosters parser: no real page uses it.
- The Sleeper and Odds parsers: they have no production caller.
- `docs/NBA-MODEL.md` and `docs/NBA-DYNASTY.md`: skimmed. CLAUDE.md's summary and the code were relied on.

**Couldn't verify here (needs live systems, credentials or data):**
- Production database state. Supabase was only queried earlier for the Week 8 investigation; no writes were made.
- Yahoo's real add/drop confirmation, players list and trade pages. They aren't captured, which affects BUG-015 and BUG-043.
- Slack's real behaviour for `block_actions` replies (BUG-038).
- The open redirect end to end in a browser. URL parsing was confirmed in Node (BUG-011).
- Backtest magnitudes. There's no `data/raw` here, so BUG-008 to BUG-010 and BUG-035 to BUG-037 are confirmed in code and on synthetic rows, but their effect on the shipped numbers needs a re-run.
- FODS's wording for locked picks (BUG-046), and whether Fantrax's expired-cookie error matches the login pattern.

---

## 6. What's next

**Recommended order**
1. **Before PR #86 merges and goes onto the PC (ideally before Thursday's game):** fix BUG-001 and BUG-002 together.
   - The newest approved lineup of the week should close older `submitted` ones.
   - The merge base must be the plan whose alert Kyle approved.
   - Add BUG-029 (held lineup) in the same pass, since it interacts with the merge.
2. **Ledger lifecycle (one change set):**
   - BUG-004: a new revision for terminal rows.
   - BUG-003: own moves advance or report the existing row.
   - BUG-014: guardrail stops end the row, and `submitted` can be cancelled.
   - BUG-012: ladder-aware Approve.
   - BUG-022: alert still-proposed rows.
   - BUG-056: Hawks supersede.
3. **Silent failures:** BUG-005 (Hawks pushes), BUG-013 (PC partial report), BUG-059, BUG-023.
4. **NFL data correctness:** BUG-006 (current team), BUG-019 (namesakes), BUG-054 (crosswalk ids), BUG-030 (stream slot).
5. **Hawks lineup and Fantrax:** BUG-016, BUG-017, BUG-024, BUG-025, BUG-020.
6. **Cap and salary numbers:** BUG-007, BUG-018, BUG-063.
7. **Slack intelligence:** BUG-026, BUG-027, BUG-021, BUG-045.
8. **Security hardening:** BUG-011, BUG-040, BUG-047.
9. **Model evidence:** fix BUG-008, BUG-009, BUG-010, BUG-035, BUG-036 and BUG-037, then re-run the NBA rounds 1-6, the NFL hazard study and the dynasty study.
   - Re-decide v1.1-v1.4 and S1 on the corrected numbers, per the project's "beat the backtest" rule.
   - BUG-032 (per-side playoff weights) belongs here too.
10. **Tool hazards:** BUG-033, BUG-034, BUG-075, BUG-076.

**Fix together**
- BUG-001 + BUG-002 + BUG-029: the lineup merge and held lineups.
- BUG-003 + BUG-004 + BUG-014 + BUG-012 + BUG-022: the ledger lifecycle and idempotency.
- BUG-005 + BUG-013 + BUG-059: outcome and exception pushes.
- BUG-007 + BUG-018: partner salaries from FODS.
- BUG-026 + BUG-027 + BUG-021: Slack parsing and its window.
- BUG-008 + BUG-009 + BUG-010 + BUG-035: the NBA study harness, then re-run.

**Areas worth a deeper second pass**
- **The lineup merge (PR #86)** against every source of `set_lineup` rows: planner, held lineup, site, auto and Hawks. Add tests for two approved rows and for re-alerted rows.
- **The Yahoo add/drop/trade parsers,** once Kyle captures the real pages. Five suites skip today.
- **Hawks exception and notification paths, end to end:** what Kyle sees for every way a run can stop.
- **The decisions flagged for Kyle rather than as bugs:**
  - whether `free-agents.ts:172` and `league.ts:116-121` should use the 0.5/0.7/0.9/1.0/1.0 weights instead of ×0.9;
  - whether untouchables apply to League-tab ideas (BUG-028).
