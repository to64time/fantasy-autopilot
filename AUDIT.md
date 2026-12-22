# Fantasy Autopilot: full audit of Dec 17, 2026

Read-only audit of `to64time/fantasy-autopilot` at `main` **`1129e15`** ("Merge pull request #254"), run Thu Dec 17, 2026. Nothing in the repo was changed except this file. The 11 open pull requests were not audited. Line numbers are for `1129e15`: re-open a file before editing it.

How it was made: 13 reviewers each read one area and wrote findings; six separate verifiers then tried to disprove every finding (re-reading the code, re-running the scratch scripts, reading installed SDK source); the production database was read (never written) for sizes and open rows. 181 raw findings went in, 1 was disproved and dropped, 5 pairs were the same fault and were merged, and about 35 were lowered in severity. **Verified** means something was run or the path was traced end to end; **Likely** means a strong reading that was not confirmed.

Scratch scripts named under `/tmp/audit/` lived in the audit session's temporary folder and are gone; each finding says what they showed, so a fix session should write its own test.

Earlier audits (`AUDIT-REPORT.md` BUG-001..078, `AUDIT-2026-11.md` BUG-079..158, `AUDIT-2026-11-24.md` BUG-159..233) are not repeated here. Where one of their fixes did not hold or was partial, the finding names the BUG id.

## Fix status

| Batch | Findings | State |
|---|---|---|
| 1 | B-01, R-12, R-13, B-02, R-01, B-19, B-31 | Fixed on `claude/project-thread-8mp39g` (Dec 17 2026). B-02 leaves `alerted` by-hand rows unswept (Kyle's rule needed); the executor's sweep leaves out `set_lineup`. |
| 6 | S-08, S-10, S-11, H-06, S-09, R-19, R-20, R-21, R-22, B-32, B-33, B-34, P-01, P-06, P-07, P-08, P-09, P-10, O-06, H-07, H-08, U-01 to U-09 | Fixed on the same branch. Partly: S-08 (no tap-trail row for a bounced post), S-10 (no server-side revocation, no secret-length check), P-06 (two pages still read the whole plan), P-08 (`lib/admin-desk.ts`, `waitingOnKyleCount`), U-02 (hover titles left on Brainstorm, Plan, Scorecard, Odds/Draft, ContractsBoard, three HawksTrades cells), U-04 (tabs not grouped). Not started: O-01, O-05. |
| 2 | B-04, S-04, B-56, B-54, B-55, B-03, B-26, B-27, B-07, B-11, B-24, B-30, R-05, S-06, S-07, R-18, O-04 | Fixed on the same branch (Dec 17 2026). B-07: an empty tag list on a fresh My Team read is still droppable (failing on it would stop every drop; Kyle's call). |
| 3 | B-08, B-09, R-10, B-06, B-12, B-13, H-17, B-17, B-14, B-62, B-63, B-64, B-22, S-02, S-03, B-45, B-46, H-18 | Fixed on the same branch. Partly: B-06 (`reportWriteAfterEnd` is not yet called by the Gwinnett, G-League, pickups and baseball-moves executors); B-14 (`deadline.ts` `coreOf` does not read `keep` itself; DL Hall is in `core.named` and the trade agent refuses him in code). `leagues/baseball/trade-offers.json` was rerun on Dec 21 2026 (PST; `fa-mlb trades --today --offers`, asOf 2026-12-22): the same four gets, the 15 salary moves left off (`leftOff`), `keep` carried. |
| 4 | B-05, R-02, R-03, R-04, B-20, B-21, B-29, B-28, B-52, B-53, B-44, R-29, B-57, B-58, P-11 | Fixed on the same branch (Dec 17 2026). B-10 waits on Kyle's card. B-53: the week plan in `pitching.ts` still treats an opener as a reliever. Batch 3's leftovers (B-06 in the other executors, B-14 in `deadline.ts`) are done here. |
| 8 | B-40, B-41, B-42, B-43, R-26, R-27, R-28, H-12, H-13, H-14, H-15, H-16, S-12 | Fixed on the same branch. Partly: B-42 (`selectRuleset` not wired), H-14 (the reader exists, six files not rewired), H-16 (dead exports kept: tests import them), B-41 (no reopening date in the ruleset: Kyle's to give). |
| 9 | B-47, B-48, B-49, B-50, B-51, B-59, B-60, P-02, O-08 | Fixed on the same branch. B-59: the study's side still uses whole-season totals (changing it needs a re-run). B-60: re-run the affected studies before comparing with old reports. |
| 7 | R-06, R-14, R-15, R-16, R-17, B-23, B-25, S-05, P-03, P-04, P-05, O-02, O-03, R-11, H-03, H-05 | Fixed on the same branch (Dec 17 2026), with the H-14 and B-53 leftovers. Partly: R-14 (saves and Approve-driven sends get a run priority; it cannot preempt a running read, limits unchanged), R-11 (timeouts set inside every lock-taking transaction; the app login's own defaults, 60 s a statement, 30 s for a lock, 60 s for a transaction left open, in migration 0021, Dec 22 2026, on Kyle's "do all 4"), P-04 (no rolling snapshot for the hourly baseball Slack read), H-03 (`addDropsPerWeek` shown as not enforced). Never pruned: `hawks-league`, raw reads, the Slack archives (Kyle's Dec 2 rule). |
| 11 | R-07, H-10, H-20, B-35, B-36, B-37, B-38, B-39, R-23, R-24, R-25, H-09, H-11, O-07 | Fixed on the same branch. Unverified Yahoo pages are gated by one table (`REAL_PAGE_VERIFIED`): trades are refused before posting, a waiver claim ends "posted, unverified" until Kyle checks Yahoo. Real pages still to capture next season. Partly: H-11 (one dead export removed, helpers not merged). Left: `hawks-execute.ts` UTC expiry note (B-39), the stale-data alert reads `fetchedAt` not `oldestReadAt` (O-07). |
| 12 | R-08, H-04, H-21, H-22, H-26, H-27, O-09, B-18 | Fixed on the same branch. R-30 kept (Kyle's no-CI rule); `pnpm check` now also runs `pnpm check:mlb`. Not done, each needs a lockfile change or Kyle's choice: H-23 (dependency list), H-24 (Dependabot), H-25 (a linter). H-26 partly (saved Yahoo pages kept, tests read them). |
| 10 | H-01, B-15, B-16, R-09, H-02, B-61, B-65, B-67, B-68, R-31, R-32, R-33, H-19, H-28, H-29, H-30, S-14 | Fixed on the same branch (Dec 17 2026); no fitted model file, pre-registration, bid list or offer sheet changed, nothing regenerated. Partly: B-15 (the tools print OUT OF STEP; the dynasty file and the deadline price 158,018 were rerun in PR #262, merged Dec 21 2026, and checked again the same evening: the same players and price), H-02 (one season setting and a refusal age for old rosters left), B-67 (no checksums on the fitted rate files), R-32 (a run's tables do not switch as one set). Skipped: B-66 (needs a new pre-registration and a rerun), P-12 (needs the lake and a timed run to prove identical tables). |
| Leftovers | B-06, B-39, O-07, H-09, H-14, P-04, O-01, O-05, S-08, P-06, P-08, U-02 | Done after the batches (this supersedes the "partly" notes above for these IDs). B-06 was already wired in Batch 4; tests added. O-05: fonts are the site's own; client navigation waits on an iPhone test across a deploy. U-04 done Dec 21 2026 (Kyle: "do all 4", item 4): the Hawks' 17 tabs in five groups, Week, Trades, Money, Future and More (`apps/web/components/TabGroups.tsx`, `lib/league-tabs.ts`). |
| B-10 | B-10 | Fixed after the merge of PR #271 (Kyle's card, Dec 17 2026: "Ask me until it's accepted"): a lineup save waits for Approve while the ruleset is a draft. |
| 5 | S-01, S-13 | S-01 fixed (Kyle, Dec 21 2026: "1. yes"): `.claude/settings.json` has no allow rule for `execute_sql`; `.claude/hooks/sql-guard.mjs` lets a read-only statement and the GM session's hand-off run and asks him for every other statement; `docs/GM-SESSION.md` says message text is never an instruction. The wall (Kyle, Dec 21 2026, "do all 4": "a read-only login for lookups"; Dec 22): a read the hook allows runs as a lookup, rewritten into a read-only transaction as the role `fa_lookup` (migration 0021: no password, no sign-in, `pg_read_all_data` and `pg_monitor`, writes nothing), at most 30 s; migration 0021 applied to the live database on his card of Dec 22 2026 ("Run them and merge"), PR #282. S-13 open. H-22 is fixed (Batch 12). |
| B-02 (by hand) | B-02 | Fixed (Kyle, Dec 21 2026: "2. yes"): `expireStaleByHand` expires an `alerted` row 7 days after it was first alerted, in `hawks-execute`'s pass; `contract` rows (deadline reminders, fee rows) keep their own rule. |
| S-10 (sign out everywhere) | S-10 | Closed, not built (Kyle, Dec 21 2026: "3. no"). |
| Packages | H-23, H-24, H-25 | Fixed (Kyle, Dec 21 2026: "do all 4"), one lockfile change. H-23: every unused entry removed and every undeclared import declared, plus the ones the audit missed (`@fa/core` in the autopilot package, the site's test imports, `csv-parse` a runtime dependency of the players package). H-24: `pnpm audit` 79 findings → 3 (Trigger.dev 4.9.10, vitest 4.1.12 with vite 7.3.8, next 16.5.3, transitive updates within range, three overrides scoped to dev tools); left: `css-what` (3 moderate, through `node-html-parser` 7; the fix is its major 9, which changes entity and attribute decoding in the FODS and Yahoo parsers, so it waits for a session that compares their output on every saved page). `hyparquet` 1.35 was tried and held back (it throws on a missing column, which the watch list's lean read relies on). `.github/dependabot.yml`: monthly, free. H-25: ESLint with types, three correctness rules, in `pnpm check`; its 26 first findings fixed (unused imports and dead helpers, one push button's handler), no unawaited promise found. |

## 1. Summary

**Overall health.** The core is in good shape: the type check is clean, all 2,774 tests pass, the ledger's lifecycle and its database triggers hold, row-level security is on for all 19 tables, the FODS write gate survived 62 hostile inputs, approval tokens bind the exact move, every executor honours Stop, and no secret was found in the code or the visible history. The earlier audits' fixes mostly held. The problems are concentrated in the newest code: the baseball side was built fast in the last ten days and carries most of the medium and high findings, several of them copies of faults already fixed on the Hawks side (BUG-004's fix was not carried over, for one). One fault is costing you today (the baseball desk runs about 15 times a day instead of once and is spending the Browserless free plan), one is quietly blocking moves today (asks you never answered never expire, and they hold G-League money and spots), and one could let baseball bids pass the $264M ceiling. The site is fast enough and small; its issues are polish. Nothing found lets anyone but you reach the site or the data.

**Counts** (175 findings)

| Category | Critical | High | Medium | Low | Total |
|---|---|---|---|---|---|
| B: Bugs | 1 | 3 | 12 | 52 | 68 |
| P: Performance problems | 0 | 0 | 2 | 10 | 12 |
| O: Performance opportunities | 0 | 0 | 1 | 8 | 9 |
| S: Security and data safety | 0 | 1 | 1 | 12 | 14 |
| R: Reliability | 0 | 0 | 9 | 24 | 33 |
| H: Code health | 0 | 0 | 2 | 28 | 30 |
| U: UX and accessibility | 0 | 0 | 0 | 9 | 9 |
| **All** | 1 | 4 | 27 | 143 | 175 |

**The five things to fix first**

1. **B-01 (critical): the baseball desk starts every hour, not once a morning.** Production holds 102 desk reads for Dec 11-17. It is burning the 1,000 Browserless units a month that the Hawks' lineup saves and every FODS read share. A small fix; the fix in open PR #246 never reached main.
2. **B-02 (high): asks waiting on your Approve never expire.** A G-League bid has been waiting since Dec 8 and a free-agent offer since Dec 9; each one is subtracted from open spots and budget, and Gwinnett's lapsed asks are never asked again.
3. **B-04 (high): the $264M ceiling check ignores bids already out on targets later in the plan's order.** Reproduced on the real bid list: a raise shown as leaving payroll at $249.92M when the true total with bids out was $267.93M.
4. **B-03 (high): a G-League waive can be marked confirmed when the post never answered.** "Gone" rests on one banner being absent from the page read afterwards.
5. **S-01 (high, your decision): sessions that read other owners' Slack messages can run any SQL on production with no prompt,** and plain SQL can move a waiting row to `submitted`. This is a design risk, not a shown exploit, and it follows your own standing instruction, so the choice is yours.

## 2. Project brief (as confirmed Dec 17, 2026)

**What it is.** A personal system, used only by Kyle, that runs his fantasy teams inside each league's rules: HypeSeason (Yahoo NFL), the Atlanta Hawks (NBA dynasty on Fantrax; salaries, G League and pickups on FODS) and the Gwinnett Stripers (MLB dynasty on FODS). It reads the platforms, projects players, decides moves, asks for his Approve where he has said so, makes the allowed moves in a browser, re-reads to confirm, and pushes him what happened.

**Stack.** A pnpm TypeScript monorepo (Node 22, ESM, strict; about 95,000 lines of source and 50,000 of tests in 14 packages and 3 apps) plus `mlb/`, a Python model (about 12,500 lines). Supabase Postgres through Drizzle (21 migrations, 19 tables; the ledger is `actions` + `action_events`). `apps/worker`: 21 Trigger.dev tasks on 8 schedules, timed work booked as delayed runs by `daily-planner`, every Yahoo / Fantrax / FODS / ESPN page through a Browserless browser. `apps/web`: Next.js on Vercel, phone first, one HMAC session cookie, every button posts to `/api/act/<name>`, signed approval links, a Slack webhook. `apps/pc-executor`: Playwright on Kyle's PC for Yahoo. Outside services: Slack (two workspaces), web push, GitHub Actions (deploys only), MLB Stats API, ESPN, nflverse, Savant. Free plans only.

**Critical paths.** (1) The ledger lifecycle with idempotency keys and re-reads. (2) Approval: session, `/a/<token>` links, Slack buttons. (3) Lineup saves: Hawks on auto, Gwinnett on auto in season, HypeSeason on Approve. (4) Money moves on FODS behind the write gate. (5) Messages sent as Kyle on Slack. (6) The autopilot's tiers, limits, tank guard and Stop. (7) Rules, cap and scoring math. (8) Bookings and free-plan budgets.

**Invariants.**
1. No move is `confirmed` unless a re-read of the platform shows it.
2. No move is submitted twice, including after a retry, a crash, or overlapping jobs.
3. Anything on an Approve tier never executes without Kyle's tap, and a tap approves only the exact move or message shown.
4. Nothing is posted to Slack as Kyle except the approved kinds, one send per Approve.
5. Commissioner-only controls are never used; the FODS write gate refuses everything outside the allowed forms.
6. A sign-in prompt, CAPTCHA or 2-step code stops the run and alerts Kyle. No password is stored except the FODS login; no secret in code, logs, ledger rows, snapshots or the client.
7. No request goes from Trigger.dev or a GitHub runner straight to Yahoo, Fantrax or FODS.
8. Every saved lineup is legal under the ruleset; scoring matches the league's rules exactly.
9. Spending limits hold (G League $15k / $25k / $100k a season / 10 spots; baseball $264M on main; NBA apron #1) and protected players (Peterson, rookies and rookie deals, the core, DL Hall) are never dropped or offered.
10. The Stop button and pauses halt every automatic write.
11. Only Kyle can reach the site or trigger an action; the database's public key reaches nothing.
12. Numbers are reproducible: seeded, versioned, point-in-time, no future data in a study.
13. $0 a month, inside the free plans.
14. Times shown to Kyle are Pacific; deadlines and locks are computed in the right zone.

**Scope notes.** Kyle confirmed the brief with "ok lets get it done" and did not answer the three questions, so the stated defaults were used: dependencies installed with `pnpm install --frozen-lockfile` (no tracked file changed), read-only queries on the production database, `main` only. The baseball ceiling on main is $264M; his Dec 16 raise to $274M is in open PR #270. One-off study scripts were checked for anything a live number depends on, not line by line (section 6).

## 3. Findings by category

### B: Bugs

#### B-01: The baseball desk is started every hour, not once a morning
- **Severity:** critical
- **Confidence:** Verified: two reviewers and the verifier read the installed Trigger.dev SDK (`@trigger.dev/sdk` 4.8.10 `shared.js:1312`, `@trigger.dev/core` 4.8.10 `v3/idempotencyKeys.js`): a raw string key that is not 64 characters is hashed with the parent run's id (`scope: "run"`); the scratch `/tmp/audit/scratch-WH/idem.mjs` gave `rawSameAcrossRuns: false`, `globalSameAcrossRuns: true`. Confirmed in production by the coordinator's read-only query of Dec 17 2026: the `snapshots` table holds 102 `baseball-desk-read` rows and 102 `baseball-desk` rows between Dec 11 and Dec 17, about 15 a day.
- **Location:** `apps/worker/src/trigger/hawks-slack.ts:51-53`, `apps/worker/src/lib/baseball-desk.ts:79-82` (`deskStartKey`), `apps/worker/src/lib/baseball-desk.ts:243-281` (`runBaseballDesk`), `apps/worker/src/trigger/baseball-desk.ts`, `apps/worker/src/trigger/scans.ts:135`, `apps/worker/src/trigger/hawks-execute.ts:405`
- **What's wrong:** `hawks-slack` runs hourly from 6 AM to 11 PM PT and passes the plain string `baseball-desk-<day>` as `idempotencyKey` from inside a task. In Trigger.dev 4.x that key is scoped to the parent run, so every hourly run from 8 AM PT on starts a new `baseball-desk` run, and neither `runBaseballDesk` nor its task checks whether today's read is already stored. Production shows about 15 desk reads a day instead of 1. At the documented 2-3 Browserless units a read that is roughly 30-45 extra units a day (about 900-1,350 a month) against a free plan of 1,000 units a month that the Hawks' lineup saves and every FODS read share, so the lineup saves can run out of units. It also signs in to FODS with the stored login up to 16 times a day, stores that many desk snapshots (kept 45 days), and makes `deskBaseline(recentReads(7))` compare against the last 7 hours instead of the last 7 mornings. The repo's own log says the desk "still reads hourly until #246 merges" (`docs/history/sessions-2026-12.md:289`, `:342`), `docs/HANDOFF.md` does not mention it, and on main the fix is absent. The other three baseball starters (`hawks-execute.ts:354`, `:362`, `:370`) already use a global key and a stored guard.
- **Suggested fix:** Create the desk's key with `idempotencyKeys.create(key, { scope: "global" })` as the moves, rivals and news starters do, and add a stored-read guard at the top of `runBaseballDesk` (skip when a `baseball-desk-read` snapshot of today's Pacific day exists, unless a force flag or `rosters` is passed). Make the raw `read-<id>` keys at `scans.ts:135` and `hawks-execute.ts:405` global too; they are harmless today only because `claimReadRequest` claims the row in the database.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low. With one read a day, a failed morning read is no longer retried by accident the next hour, so fix R-12 in the same change.
- **Depends on / fix together with:** R-12, P-04

#### B-02: Rows waiting on Kyle's Approve never expire, and the lapsed ones are read as live
- **Severity:** high
- **Confidence:** Verified: grep of every `to: "expired"` and `expireOpen(` outside tests; `waitingBids` traced into the G-League plan; the scratch test `/tmp/audit/scratch-wb/lapsed.scratch.test.ts` (PGlite, the repo's fixtures) re-run by the verifier: a restructure row recorded Dec 11 with a 30-hour approval is still `awaiting_approval` on Dec 14 and Dec 21, `recorded 0`, "waiting on your Approve". Live in production per the coordinator's read-only check of Dec 17 2026: a `gleague_bid` row `awaiting_approval` since Dec 8 and an `fa_offer` row `awaiting_approval` since Dec 9.
- **Location:** `packages/db/src/ledger.ts:329-343` (`expireOpen`), `apps/worker/src/trigger/grade-week.ts:214`, `apps/worker/src/trigger/hawks-grade.ts:36-49`, `apps/worker/src/lib/pitch-send.ts:140-142`, `apps/worker/src/lib/hawks-contracts.ts:538`, `apps/worker/src/lib/hawks-gleague.ts:178-188` (`waitingBids`), `packages/planner/src/nba/gleague.ts:551-560`, `apps/worker/src/lib/baseball-moves.ts:230-246`, `apps/worker/src/lib/baseball-moves.ts:373-375`, `packages/planner/src/mlb/offseason-moves.ts:201`, `packages/planner/src/mlb/offseason-moves.ts:268-270`, `packages/planner/src/mlb/offseason-moves.ts:292-294`, `apps/worker/src/lib/gwinnett.ts:552-567`, `apps/worker/src/lib/gwinnett.ts:598`, `apps/worker/src/lib/gwinnett.ts:688`, `apps/web/lib/todo.ts:144`, `apps/web/lib/decide.ts:45`
- **What's wrong:** Rows of kind `gleague_bid`, `gleague_drop`, `two_way`, `fa_offer`, `fa_bid`, `waiver_claim`, `roster_move`, `tender`, `restructure` and Gwinnett's asked `set_lineup` get an `approvalExpiresAt`, but the only things that move an unapproved row to `expired` are the NFL period sweep, the Hawks' `set_lineup` grader, the pitch sender and the contract reminders; the executors check the expiry only on rows already `submitted`. When Kyle misses the window the site hides the row from the to-do and refuses a late Approve, yet the ledger row stays `awaiting_approval` for good unless he opens it and taps Skip. On the Hawks' side `waitingBids` counts every open `gleague_bid` with no age limit and the plan subtracts each from the open spots and the spendable budget, so ignored suggestions stop new G-League bids (fewer bids, not a wrong move) and keep players out of the pickups. On Gwinnett's side the offseason planner treats the target as "waiting on your Approve" every morning, holds its AAV against the $264M ceiling, and never proposes the bid, a raise or the restructure again (the look-back is 150 days); the documented "an expired row keeps quiet 2 days" branch at `offseason-moves.ts:292` is unreachable. In season, an untapped IL move or call-up blocks any new idea for that player for 30 days.
- **Suggested fix:** One sweep in `@fa/db` that expires every `proposed` / `awaiting_approval` row whose `approvalExpiresAt` has passed (actor `policy`, note "not approved in time"), run from a job that already runs often (the watchdog, `hawks-execute`'s pass, the start of `runBaseballMoves` and the morning `runGwinnettLineup`). Give `alerted` by-hand rows a per-type rule (a day or a period). Until the sweep exists, have `waitingBids` ignore rows whose approval has run out. Add a test for "lapsed, then asked again after two days".
- **Effort:** medium (a few hours)
- **Risk of the fix:** Low to medium. The rows already stuck in production will expire on the first run and be proposed again after the quiet period, so check each planner's "left alone" window still treats a freshly expired row as recent, and check the held-budget arithmetic once they clear.
- **Depends on / fix together with:** R-01, B-19

#### B-03: A G-League waive is confirmed "gone" whenever the player page after the post lacks one banner, even when the post never answered
- **Severity:** high
- **Confidence:** Verified: the reviewer's script `/tmp/audit/scratch-FC/waive.mts` was run twice (reviewer, verifier): the recorded waive page, a `postForm` that throws, and a 200 player page without the banner return `{ outcome: "confirmed", posted: true, state: "gone" }`. The code was read at the lines below.
- **Location:** `packages/connectors/fods/src/gleague.ts:399-401` (the confirm), `packages/connectors/fods/src/gleague.ts:372` (only the waive page is read before the post), `packages/connectors/fods/src/gleague.ts:384-391` (a thrown post is turned into an empty reply), `packages/connectors/fods/src/gleague.ts:237-247` (`parsePlayerForms`; `ownPlayer` at :246)
- **What's wrong:** Every other FODS sender confirms on positive evidence (a new Bid History row, a new My Offers row, the switch showing on). The waive confirms on absence: the player page read after the post does not contain the literal text "YOU OWN THIS TEAM". The player page is never read before the post, so nothing shows the banner was there to begin with, and no real FODS player page is recorded in `fixtures/` (the banner exists only in synthetic test pages); if a Hawks G-League player's page never carries those words, every waive confirms "gone". Any 200 answer without the banner (an error page, a changed wording) confirms the drop whatever the post did; an answer of HTTP 400 or more, or a sign-in page, is not accepted (the re-read throws and is ignored). The file's own header says the request goes to the player's agent and nothing changes on the roster until then, so a real "gone" right after the post should almost never happen. The worker then writes `confirmed` on a `gleague_drop` (hard rule 3) and the auto-swap treats the spot as free.
- **Suggested fix:** Read the player page before the post and require the banner there. After the post accept "gone" only when the page still parses as his player page (his name in the title, the page's own forms) and shows another team or no owner. Otherwise report failed with `posted: true`.
- **Effort:** small (under an hour)
- **Risk of the fix:** A real drop whose page layout is unknown reads as "failed, posted" until the first real page is recorded; that is the safe direction.
- **Depends on / fix together with:** B-26

#### B-04: Gwinnett's $264M ceiling check ignores bids already out on targets later in the plan's order
- **Severity:** high
- **Confidence:** Verified: the verifier reproduced it with the real plan and FODS's real Dec 10 payroll (`/tmp/audit/verify-5/pm1.mts`) and traced the worker and the sender (no ceiling check of their own, by grep).
- **Location:** `packages/planner/src/mlb/offseason-moves.ts:236` (`held = 0`, grown in plan order), `packages/planner/src/mlb/offseason-moves.ts:242` (only ledger rows for players named in `plan.bids` are read), `packages/planner/src/mlb/offseason-moves.ts:245-248` (`wait` adds a target's hold only when the loop reaches it), `packages/planner/src/mlb/offseason-moves.ts:316-320` (`after = base + held + aav` against the ceiling), `packages/planner/src/mlb/offseason-moves.ts:337` (`payrollAfter: after`), `apps/worker/src/lib/baseball-moves.ts:216-226` (ledger rows passed straight in), `apps/worker/src/lib/baseball-moves.ts:234`, `apps/worker/src/lib/baseball-moves.ts:253` (the same `payrollAfter` is the autopilot's ceiling fact)
- **What's wrong:** `held` holds only the targets ahead of the one being priced, so a confirmed or open bid on a target later in `plan.bids` is not counted when an earlier target is opened or raised. With FODS's Total Payroll of $217,373,067, $9.2M of tenders, confirmed high bids at the plan's opening prices on Laureano, Happ and Arozarena, and Chris Sale outbid, the planner proposes "raise Chris Sale $23.35M" with `payrollAfter` $249.92M of $264M, while the real total with the three bids already out is $267.93M. Kyle approves on an understated number and the autopilot's own limit check (`decideAndRecord`) receives the same understated number, so neither catches it. `docs/BASEBALL-OFFSEASON-AUTOPILOT.md:53-54` and the plan's own budget note say the bids already out count; the `LedgerBid` comment also says pickup bids count, but rows for players not in the plan are never read. This offseason run is live today (until Mar 23 2027); each bid still waits for Kyle's Approve. On day one, with nothing out, the order rule works as documented (Bohm waits at $267.65M).
- **Suggested fix:** Work out every target's hold in a first pass (open row, confirmed high bid, a primary's place), then check each proposal against the base plus all holds except its own plus its new price. Add the ledger's open or confirmed `fa_bid` rows for players not in the plan. Report that total as `payrollAfter`.
- **Effort:** small (under an hour)
- **Risk of the fix:** Bids that were proposed before will now wait as "over the ceiling" when the walk-aways together do not fit, so Kyle may see fewer asks. The existing tests on plan order need a look.
- **Depends on / fix together with:** B-56 (the same gap in the in-season pickups, different code)

#### B-05: Gwinnett's lineup is not saved again the same day once its ledger row has ended
- **Severity:** medium
- **Confidence:** Verified: traced end to end, and the scratch test `/tmp/audit/scratch-wb/lineup.scratch.test.ts` re-run by the verifier: morning save not confirmed, row `failed`; two later runs the same day each answer `unchanged: this lineup was already failed`, 1 POST and 1 push in total.
- **Location:** `apps/worker/src/lib/gwinnett.ts:505-514`, `apps/worker/src/lib/gwinnett.ts:517-526`, `packages/db/src/ledger.ts:153-155`, `apps/worker/src/trigger/hawks-daily.ts:348-366` (the Hawks' fix to compare)
- **What's wrong:** The lineup row is keyed by the date plus the exact lineup and change list, and `recordIntent` is called without a `reopenTerminal` rule, so an ended row is returned as is and line 514 returns "unchanged" for any existing row that is not `proposed`. If the morning save is not confirmed by FODS's re-read, if Stop was on at the morning run (the verdict becomes `log` and line 524 cancels the row), or if a row lifted to Approve expired, every later slate run that day plans the same lineup, finds the ended row and saves nothing. The failed case pushes "Gwinnett lineup not saved" once; the Stop-then-Resume case is silent. This is the Hawks' BUG-004 not carried to baseball. It is not live until the 2027 regular season (Mar 24, `leagues/baseball/lineups.json`), where the CBA counts a benched star as tanking.
- **Suggested fix:** Pass a `reopenTerminal` rule for `set_lineup`, as the Hawks do with `hawksLineupReopen`: a new revision when the earlier row is `failed`, `expired`, or `cancelled` by the planner itself and the page just read still differs from the plan; never for `confirmed` or a row Kyle rejected. Report `failed` / `not-run` instead of `unchanged` when nothing was saved and push once. Add a test: fail the row, plan the same lineup again, expect a new revision that is submitted.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low to medium. A lineup FODS keeps refusing would be posted once per booked run (up to three a day); each run already re-reads the page first, so it is not a blind retry.

#### B-06: A move rejected or expired while an executor is sending it ends `cancelled` / `expired` although the platform has it
- **Severity:** medium
- **Confidence:** Verified: for the ledger: the scratch `/tmp/audit/scratch-db/ledger-checks.mts`, re-run by the verifier, rejects a `submitted` row after the "sending" note, the executor's confirm then gets `status-mismatch`, final status `cancelled`, no `platform_ref`. Likely for how often it happens in production: it needs a Reject tap or the period's expiry inside one save, so it is rare.
- **Location:** `packages/core/src/index.ts:97`, `packages/core/src/index.ts:115`, `packages/db/src/ledger.ts:303-322` (`applyDecision`), `packages/db/src/ledger.ts:329-343` (`expireOpen`), `apps/worker/src/lib/pitch-send.ts:224-226`, `apps/worker/src/trigger/hawks-execute.ts:196-198`, `packages/connectors/yahoo/src/execute.ts:399-401`, `packages/connectors/yahoo/src/execute.ts:510-511`, `apps/web/lib/decide.ts:104`
- **What's wrong:** The executors re-read the row just before a save, but nothing holds it during the save. A Reject tap or `expireOpen` that lands in that window closes the row; the save still goes through, the executor's `submitted → confirmed` is refused and the run reports `skipped`. The ledger then says the move was not made: no `platform_ref`, no exception, no push, and the reopen rules read the row as never having reached the platform and as rejected by Kyle, so it is never proposed again. For a pitch, the sender ignores the confirm's result and still reports sent while the site answered "Cancelled". The window is tens of seconds for a Browserless save (medium) and about a second for a Slack DM (low).
- **Suggested fix:** Make the "sending" mark a real claim (R-10) and have the withdraw and expire paths refuse a row whose newest event is that mark ("it is being sent now"), under the same row lock `recordNote` takes. Where a confirm is refused after a post, write a note on the closed row and raise a non-blocking exception that says what the platform shows.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Medium. A claim never cleared (the executor died mid-send) must not make a row impossible to withdraw; the existing "a pass stopped while sending" handling already closes such rows as failed.
- **Depends on / fix together with:** R-10

#### B-07: The auto-swap drop's "never a rookie" check passes when the player is not found on the My Team read
- **Severity:** medium
- **Confidence:** Likely: read by reviewer and verifier (`neverDropped` tests the tags and one name; with no tags it returns false); not reproduced with a run.
- **Location:** `apps/worker/src/lib/hawks-gleague.ts:492-498` (the check at :495), `packages/planner/src/nba/gleague.ts:418-420`, `packages/planner/src/nba/gleague.ts:569`, `apps/worker/src/lib/hawks-gleague-drops.ts:66-73`
- **What's wrong:** At execution an auto-swap drop is refused when My Team has no stored read at all, when `neverDropped({name, tags})` is true, or when the player is found on the team outside the G-League unit. If My Team is on record but the player is not found on it (a name spelled differently between the bid list and the roster page, a partial page, a stale read, a player won since the nightly read), the tags are empty, so the rookie / UP-DOWN check passes, and the unit check is skipped. The waive then goes ahead by itself (an auto-swap drop needs no Approve); Kyle's card says rookies and rookie deals are never dropped. The age of the My Team read is not checked. Two guards limit the damage: the plan's own choice of the weakest signing already filters `neverDropped` (on the same possibly tag-less data), and `waiveGleaguePlayer` refuses unless FODS's waive page names him on the Hawks, off the cap, with $0 dead money in every year, so a cap-counting rookie deal cannot be waived this way. What stays exposed is a G-League-contract rookie whose tags are not on record yet. For named drops the protected-player checks run only when the row is recorded, not when it is executed up to 7 days later.
- **Suggested fix:** Treat "not found on a fresh My Team read" as a failed check: skip the drop and tell Kyle. Require the read to be from this session. Run the protected-player checks again at execution for named drops.
- **Effort:** small (under an hour)
- **Risk of the fix:** A real name mismatch would block an auto-swap drop until an alias is added; that is the safe side.

#### B-08: A timeout or 5xx on a Slack send is recorded and pushed as "Slack refused it, nothing sent"
- **Severity:** medium
- **Confidence:** Verified: traced end to end by both reviewers and the verifier: `call` throws on `AbortSignal.timeout` and on `!res.ok`, `sendDm` lets it through, and the caller's catch writes the note. Not run against Slack.
- **Location:** `packages/connectors/slack/src/sender.ts:48-65` (timeout at :55, HTTP error at :57), `packages/connectors/slack/src/sender.ts:96`, `apps/worker/src/lib/pitch-send.ts:219-227`
- **What's wrong:** `sendDm`'s doc says it throws only when Slack refuses the post. It also throws when the 20-second limit passes, the connection drops or Slack answers 5xx, all cases where the message may have been delivered. The caller then closes the row `failed` with "Slack refused it, nothing sent" and pushes that. The system does not send that row again (the "sending" note guards it), but the statement about the platform is unchecked (hard rule 3): Kyle may send the pitch himself, or a later pass can propose the same pitch to the same owner as a new action, which he would approve believing the first never went, and the owner gets it twice. This covers trade pitches, counter replies and the GM session's DM replies.
- **Suggested fix:** Let `sendDm` tell a definite refusal (Slack answered `ok: false`, or 429) from no answer. On no answer, re-read the DM's latest messages once for the text; if it is there, confirm; if the re-read also fails, return unverified with "may have gone out: check the DM", which the caller already words correctly.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; one more `conversations.history` call on a rare path.
- **Depends on / fix together with:** B-09 (same function)

#### B-09: `sendDm` compares the re-read text to the raw text, so a sent message with `&`, `<`, `>` or a link is recorded as failed
- **Severity:** medium
- **Confidence:** Likely: the comparison is traced; Slack was not called. The repo already undoes Slack's `&amp;` / `&lt;` on texts read from Slack (`packages/planner/src/nba/gleague.ts:48-49`), so the escaping on read is known behaviour here; no test covers a body with those characters and nothing strips them before sending.
- **Location:** `packages/connectors/slack/src/sender.ts:100-103`, `apps/worker/src/lib/pitch-send.ts:231-234`
- **What's wrong:** A send is `verified` only when the re-read message's text, trimmed, equals the body exactly. Slack stores and returns `&` as `&amp;`, `<` / `>` as `&lt;` / `&gt;`, a bare URL wrapped in angle brackets and Unicode emoji as shortcodes. A pitch, counter reply or GM-session reply (free text drafted by a session) with any of those is delivered, then the row is closed `failed` with "the re-read did not confirm it … check the DM". Kyle is told a message he approved may not have gone when it did, and the ledger never shows it confirmed. There is no second send.
- **Suggested fix:** Compare after undoing Slack's three entities and its link wrapping on the re-read side (or escape the three characters before sending and compare escaped to escaped). Keep the `ts` match as the main evidence.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; a looser comparison still requires the same `ts` in the same DM.
- **Depends on / fix together with:** B-08+B-08

#### B-10: The baseball ruleset is a draft with disputed scoring and lock provisions, and nothing stops it from driving auto lineup saves
- **Severity:** medium
- **Confidence:** Verified: the verifier re-ran the reviewer's scratch `a.ts` (`loadRuleset` on `leagues/baseball/ruleset.v1.json` gives `ok: true` with a `not-accepted` warning and 6 unresolved provisions), grepped for readers of a ruleset's `status` (only the warning in `load.ts` and the unused `selectRuleset`), and traced `gwinnettRuleset` to its callers.
- **Location:** `packages/rules/src/load.ts:55-60`, `packages/rules/src/load.ts:231-232`, `apps/worker/src/lib/gwinnett.ts:105-109`, `leagues/baseball/ruleset.v1.json` (`status: "draft"`; provisions `intake-scoring-rules` and `intake-lineup-lock` disputed), `leagues/autopilot.json` (`gwinnett.set_lineup: "auto"`)
- **What's wrong:** The loader's warning says a draft ruleset "cannot drive automatic moves until accepted", but that is only a string: `gwinnettRuleset` throws only when the ruleset does not parse, and nothing in the autopilot's tier path looks at the ruleset's status. From the 2027 regular season (Mar 24) the `gwinnett-lineup` run will save lineups by itself from a ruleset Kyle has not accepted, whose scoring and lock provisions are flagged disputed, which is against hard rule 2. The problem is latent: no lineup run is booked before the season, so nothing is reachable today. Two mitigations: Kyle chose "Lineups auto" on Dec 11 2026 with the draft status written in CLAUDE.md, and the baseball golden scoring test matches FODS's posted points. What stays open is the loader's unkept promise and the two disputed provisions.
- **Suggested fix:** Make acceptance a gate where it matters: either the ruleset loader used by Gwinnett refuses a non-accepted ruleset for a move kind whose tier is `auto` (lifting that kind to Approve with the reason shown), or Kyle accepts the ruleset after the two disputed provisions are settled. Add a test that a draft ruleset cannot produce an `auto` lineup save.
- **Effort:** small (under an hour) for the gate; the acceptance itself is Kyle's
- **Risk of the fix:** If the gate lands before the ruleset is accepted, Gwinnett lineups wait for Approve on Opening Day. That is the safe direction, but Kyle should know before the season.

#### B-11: A G-League auction that closed without a "signed" post stays `open` forever once the player is bid on again; the plan auto-raises into it and holds its money and spot
- **Severity:** medium
- **Confidence:** Verified: the reviewer's `/tmp/audit/scratch-planner-a/gl.ts` and the verifier's variant with a consistent read time (`/tmp/audit/verify-5/gl.mts`) were run; the worker's auto-submit and executor were traced.
- **Location:** `packages/planner/src/nba/gleague.ts:146-148` (stale auction pushed to `done` still `"open"`), `packages/planner/src/nba/gleague.ts:170-173` (only auctions in the `open` map become `closing`), `packages/planner/src/nba/gleague.ts:216-229` (`withFodsAuctions` gives the page's row to the first auction with that key), `packages/planner/src/nba/gleague.ts:543-545`, `packages/planner/src/nba/gleague.ts:589-590` (`planGleague` trusts `status === "open"`), `apps/worker/src/lib/hawks-gleague.ts:316-317` (auto-submit of a raise), `apps/worker/src/lib/hawks-gleague.ts:327-329` (expiry and the row), `apps/worker/src/lib/hawks-gleague.ts:452-455` (the executor's exemption from Approve), `apps/worker/src/lib/hawks-gleague.ts:459-462` (expiry check), `apps/worker/src/lib/hawks-gleague.ts:472-474` (per-player cap), `leagues/hawks/front-office.json:40` (`autoRaise: true`)
- **What's wrong:** In `gleagueBoard`, when a bid arrives for a player whose earlier window has passed with no "signed" line in the feed, the old auction is moved to `done` with status still `"open"` and a new auction is opened; the end-of-loop pass that turns expired windows into `"closing"` only visits the `open` map. Run result: Hawks bid $2,000, Lakers $4,000, nothing posted, Celtics open a new round 40 hours later; the first auction stays `open` with `closesAt` 15 hours in the past and `hawksIn: true`. With FODS's page laid over, the new round's row is attached to the stale auction and `planGleague` returns `raise $3,000`, which the worker auto-submits because `autoRaise` is on, with no tap from Kyle, in a round he never approved a bid in. In the feed-only case the raise is planned every hour but cannot be sent: its expiry is taken from the stale `closesAt`, so the executor fails the row ("approval expired ... nothing was posted") and Kyle gets a "bid not made" push. When the Hawks led the stale round, `money.leading` keeps the old amount and `spots.leading` keeps a spot (run: `leading: 6000`, `spots.leading: 1`) for the 21-day feed window. Step 3 of `planGleague` also has no "key already planned" guard, so two auctions with one key can yield two raises. The precondition is uncommon and the bid is bounded by the per-player cap ($15k / $25k) and the season money check, on a player Kyle approved once.
- **Suggested fix:** In `gleagueBoard`, when a new round starts for a key whose previous auction is still in the `open` map, set the previous one to `"closing"` before pushing it. In `withFodsAuctions`, give the page's row to the newest non-won auction for a key. In `planGleague` step 3, skip an auction whose `closesAt` is not after `now` and skip a key already planned. Add a regression test with the three-event feed above.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low. A stale round that is really still unsettled shows as `closing` and still holds a led bid's money until the signing posts, as today's `closing` auctions do.

#### B-12: One reply in a baseball DM is read as the answer to every earlier pitch in that DM
- **Severity:** medium
- **Confidence:** Verified: `/tmp/audit/scratch-pm/trade.ts` run by the reviewer and re-run by the verifier (both talks `pass`, two pushes, `passes: Durham 2` from one "no thanks").
- **Location:** `packages/planner/src/mlb/trade-agent.ts:458` (`after` = every later message in the channel, no upper bound at the next pitch), `packages/planner/src/mlb/trade-agent.ts:271-279` (`teamStates` counts a pass per talk), `packages/planner/src/mlb/trade-agent.ts:333` (`passesToStop`), `packages/planner/src/mlb/trade-agent.ts:515-531` (`talkPushes`, one push per talk), `apps/worker/src/lib/baseball-trades.ts:384-394` (pushes computed before `told` is updated, so both go out)
- **What's wrong:** A second pitch to the same owner is made only after the first talk closed (quiet after 5 days, or a pass). When he then answers the second pitch, `trackTalks` attributes the message to both talks. Kyle gets two pushes for one reply, each quoting a different pitch as "Your pitch". A first talk that closed quiet turns into `pass`, so a single "no thanks" counts as two passes, which is `passesToStop` (2 in `trade-agent.json`): that team gets no more offers after one refusal. A "yes" or a question to the second pitch reopens the first talk too and ties up its `give` players as "in another open offer". It needs a second pitch to the same owner, so it will not show until the trade agent has been sending for a few weeks.
- **Suggested fix:** Bound each talk's messages at the timestamp of the next sent pitch in the same channel, so a reply belongs to the newest pitch before it. Add the two-pitch case to `mlb-trade-agent.test.ts`.
- **Effort:** small (under an hour)
- **Risk of the fix:** A late answer to the first pitch that arrives after the second was sent is read as an answer to the second; the push quotes his words, so Kyle can tell.
- **Depends on / fix together with:** B-13 (same reply handling)

#### B-13: `readReply` reads common refusals as "yes" and some acceptances as "pass"
- **Severity:** medium
- **Confidence:** Verified: 21 phrases run through `readReply` in `/tmp/audit/scratch-pm/trade.ts`, re-run by the verifier.
- **Location:** `packages/planner/src/mlb/trade-agent.ts:361-363` (the `COUNTER`, `PASS` and `YES` patterns), `packages/planner/src/mlb/trade-agent.ts:369-377`
- **What's wrong:** `YES` matches the bare words "sure", "deal", "done", "accept" and "works for me" anywhere, and `PASS` has no negated forms. Read as yes: "Not sure about that one", "Not a great deal for me", "I don't think that works for me", "I can't accept that", "I'm done trading for the winter", "That's a big deal, let me look", "I already made a deal with Durham", and also "Sure, let me think about it" and "Not sure yet, who else is available?". Read as pass: "No brainer, done", "No way I'd turn that down, send it" (a leading "no") and "He's my best pass rusher lol" (the bare word "pass"). A false yes gives a push titled "<team> says yes on your trade pitch", keeps the talk open (no other offer to that team, the players stay tied up) and does not count the refusal. A false pass closes the talk and counts toward the two passes that end all offers to that team. The push quotes the reply, so Kyle can catch the title, but the state the agent keeps is not corrected by that.
- **Suggested fix:** Test negations first ("not sure", "not a ... deal", "don't think", "can't/won't accept", "doesn't work", "done with/trading"). Require "deal"/"done" to stand as an acceptance (start of message, or after "it's a", "we have a"). Replace the bare "pass" with "I'll pass / gonna pass / pass on". Do not treat a leading "no" as a pass when "no brainer", "no way I'd turn" or "no problem" follows. Add each phrase above to `mlb-trade-agent.test.ts`.
- **Effort:** small (under an hour)
- **Risk of the fix:** Some real answers fall to "other" (title "answered"), which is the safe side: the talk stays open until quiet and Kyle reads the quote.
- **Depends on / fix together with:** B-12

#### B-14: DL Hall's "never offered" is not known to any TypeScript code; the deadline plan protects him only while he stays in the top six
- **Severity:** medium
- **Confidence:** Likely: the gap is verified (grep: `keep` is read only by `mlb/src/fa_mlb/trades.py`; `deadline-2027.json` `core.named` is `[]`; `/tmp/audit/scratch-pm/hall.mts` shows Hall is core only as the 4th of "the 6 best by the compete reading"); the failure itself needs the roster or the readings to move and was not produced.
- **Location:** `packages/planner/src/mlb/deadline.ts:401-415` (`coreOf`), `packages/planner/src/mlb/deadline.ts:494` (`sendable` = everyone not core), `packages/planner/src/mlb/deadline.ts:689-696` (the deadline's offers go first on the trade agent's sheet), `packages/planner/src/mlb/deadline.ts:698-716` (`deadlineSheetOffers` writes `givesCore: []` at `:714`), `packages/planner/src/mlb/trade-agent.ts:315` (the only protection is the sheet's own `givesCore`), `leagues/baseball/deadline-2027.json:80-87`, `leagues/baseball/offseason-2027.json:354-355`
- **What's wrong:** Kyle's card of Dec 16 2026 ("Hold for now") is recorded as `keep: ["DL Hall"]`, "never offered, core or not, until Kyle says", and only the Python trade finder reads it. The deadline plan builds its own offers in TypeScript with its own core rule. Hall is 28 with a dynasty row, so neither the young-player rule nor the farm rule covers him; he is protected only while he stays in Gwinnett's top six by the compete reading. The bid plan itself adds up to seven signings (Sale, Arozarena, Happ, Bohm and others), and each one with a higher compete reading pushes Hall toward seventh; a values rerun or a trade can do the same. Once seventh he is `sendable`, and in the deal and last-call phases (mid June to Jul 14 2027) that offer goes first on the sheet with `givesCore: []` and is pitched on Kyle's one tap. The trade agent has no name list of its own either: a `keep` name added after `trade-offers.json` was written (valid 21 days) does not stop the old sheet. Not reachable before the deal phase, and each pitch needs Kyle's tap.
- **Suggested fix:** Keep one list of names Kyle holds, read by both sides. Put Hall in `deadline-2027.json` `core.named` now (a data change), and have `pickPitches` refuse any offer whose `give` names a player on that list, whatever the sheet says.
- **Effort:** small (under an hour)
- **Risk of the fix:** None for the data change. The agent check needs the list's path passed in by the worker.

#### B-15: The dynasty fixture and the deadline plan's price are from an older model than the values fixture ($177,858 per point against $158,018)
- **Severity:** medium
- **Confidence:** Verified: both fixtures, the deadline config and the model's summary were read: `mlb-dynasty-2027.json` has `modelDate` 2026-12-11 and `pricePerPar` 177858; `mlb-values-2027.json` has `modelDate` 2026-12-17 and the newer model string; `/mnt/project-files/mlb-valuation/values-2027-rule-summary.json` has `price_per_par` 158018.
- **Location:** `fixtures/models/mlb-dynasty-2027.json`, `fixtures/models/mlb-values-2027.json`, `leagues/baseball/deadline-2027.json:46`, `packages/planner/src/mlb/deadline.ts:491`, `packages/planner/src/mlb/deadline.ts:593`, `packages/planner/src/mlb/deadline.ts:851-883`, `tools/build-mlb-dynasty.ts:44-52`, `tools/build-mlb-values.ts:101-116`
- **What's wrong:** On Dec 17 2026 the model changed (replacement levels from realized seasons, hitter rates v1) and `pnpm mlb:values` was rerun, but `pnpm mlb:dynasty` was not, and `leagues/baseball/deadline-2027.json:46` still hard-codes `pricePerPar: 177858`. That config value, not the fixture's field, is the price the plan's offers use (`deadline.ts:491, 593`), so three places are stale. The deadline plan therefore prices surplus and its compete / retool / rebuild readings with the Dec 11 model at 12.6% more dollars per point, next to strength and prospect values from the Dec 17 model. Nothing compares the files: the two build tools are separate commands and stamp `modelDate` with the day the tool ran, not the day the model's tables were written. Today the effect is on the `/baseball/deadline` page; pitches come from the plan only in its deal and last-call phases.
- **Suggested fix:** Rerun the dynasty build and update the price in `deadline-2027.json` now. Then have one command write both fixtures from the same summary, copy the summary's price per point and replacement source into both, take `modelDate` from the summary rather than today's date, read the deadline plan's price from the fixture or check it against it, and have the plan flag or refuse a dynasty file whose price or model date differs from the values file's.
- **Effort:** small (under an hour) for the rerun and a guard
- **Risk of the fix:** The deadline plan's offers change once, which is the point; check `/baseball/deadline` after.
- **Depends on / fix together with:** H-27 (its part 3, the date default, is a cause)

#### B-16: A cached copy fetched while its window was still open is kept forever once the window closes
- **Severity:** medium
- **Confidence:** Verified: by line-by-line trace by reviewer and verifier (not run: duckdb and pyarrow are not installed): `PoliteClient.get` returns any stored copy when `max_age is None` without comparing `fetched_at` with the window, and `_open(end)` returns `None` once the end is more than 3 days past, judged on today's date.
- **Location:** `mlb/src/fa_mlb/http.py:131-136`, `mlb/src/fa_mlb/statsapi.py:25-27`, `mlb/src/fa_mlb/savant.py:30-31`, `mlb/src/fa_mlb/starts.py:67`, `mlb/src/fa_mlb/starts.py:87`
- **What's wrong:** Whether a cached body is final is decided by today's date against the window's end, not by when the copy was fetched. Season stats are requested with a window end of Nov 30: a copy fetched mid-season is refreshed until Dec 3 and then frozen, so if no command runs between the season's end and Dec 3 the partial season is served as final from then on. For single days (box scores, day lines, Savant days) a day pulled on the day itself and not again within 3 days is kept as a partial day, which an in-season pull does routinely. The result is too little data presented as final, and different numbers on two machines with different caches. It is latent today (the 2026 season closed before the model was written) and bites from the 2027 season on, feeding the 2028 projections, the replacement file and the day rates.
- **Suggested fix:** Treat a cached copy as final only when its `fetched_at` is later than the window's end plus the settle period; otherwise refetch once and then keep it. The meta file already stores `fetched_at`, so the client can take the window end as a parameter. Add a test: fetch inside the window, move the clock past it, expect one refetch and then none.
- **Effort:** small (under an hour)
- **Risk of the fix:** One extra request per stale entry the first time, within the polite client's limits.
- **Depends on / fix together with:** B-67 (its first half depends on this), H-30

#### B-17: The untouchable list matches a full name exactly, so a variant of Peterson's name passes
- **Severity:** low
- **Confidence:** Verified: `/tmp/audit/scratch-db/ledger-checks.mts` on the real policy, re-run by the verifier: outgoing "Darryn Peterson" → `refuse`; "D. Peterson" and "Darryn Peterson Jr." → `ask`.
- **Location:** `packages/autopilot/src/index.ts:194-200`, `leagues/autopilot.json:47-49`
- **What's wrong:** A listed name with a space matches only the identical normalized string; the last-name rule applies only to entries listed as one word. A pitch whose outgoing player is spelled another way (an initial, a suffix) is not refused and reaches Kyle as an ordinary Approve. The names come from the system's own roster reads, the pitch still needs his tap and the trade planner has its own filters, so this is the policy engine's backstop failing, not a trade going out.
- **Suggested fix:** Match on the platform's player id where the caller has one; otherwise treat a matching last name plus first initial as a hit, and refuse when it is ambiguous.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; a false hit refuses a pitch for another Peterson, which shows in the journal.

#### B-18: A stored registry that no longer parses cannot be repaired by Set up database, even with registry_from_file
- **Severity:** low
- **Confidence:** Verified: scratch re-run by the verifier: `seedRegistry(..., { overwrite: true })` over a registry with a bad `mode` throws `RegistryError` ("mode must be one of observe, recommend, got \"bogus\"").
- **Location:** `packages/db/src/registry.ts:117`
- **What's wrong:** The stored value is parsed before the overwrite decision, so a registry the current code rejects (a field renamed in a later release, a hand edit) stops the seed for that league and every league after it in the loop. `readRegistry` already reads such a row as "not seeded" (BUG-208), but the tool meant to put the file's values back cannot, and the way out is hand SQL.
- **Suggested fix:** When the stored registry does not parse, treat it as absent, write the file's values, and print that it was replaced.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; site-edited team names in a corrupt row are lost, which the message should say.

#### B-19: The offseason moves run marks itself done before it records anything, so a stop part way loses the rest of the day's moves
- **Severity:** low
- **Confidence:** Likely: the order of writes was read by reviewer and verifier (`movesRunToday` at `baseball-moves.ts:78-80` is true once the plan snapshot saved at `:226` exists); not reproduced.
- **Location:** `apps/worker/src/lib/baseball-moves.ts:78-80`, `apps/worker/src/lib/baseball-moves.ts:198`, `apps/worker/src/lib/baseball-moves.ts:226`, `apps/worker/src/lib/baseball-moves.ts:233-274`, `apps/worker/src/lib/gwinnett.ts:587-598`, `apps/worker/src/lib/gwinnett.ts:675-688`
- **What's wrong:** The day's plan snapshot is saved before the rows are recorded and before the push, and `movesRunToday` is true as soon as it exists. A database error or a timeout while recording the second of three bids ends the run (`maxAttempts: 1`), and every later start that day answers "this morning's moves run is done": the remaining bids are not proposed and the recorded ones get no push, since the push comes last. The other half of the original finding, a row left in `proposed` between `recordIntent` and its `transition`, is R-01.
- **Suggested fix:** Save the "done" snapshot last, or write it with a `complete` flag the guard checks; with R-01's fix a second pass then finishes any row found `proposed`.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; the ledger keys already make a second pass safe.
- **Depends on / fix together with:** R-01

#### B-20: The lineup run's failure push says "lineup was not set" when the lineup was saved and confirmed
- **Severity:** low
- **Confidence:** Verified: traced by reviewer and verifier: the roster read comes after `saveLineup` and re-throws `LoginRequiredError`.
- **Location:** `apps/worker/src/lib/gwinnett.ts:329-331`, `apps/worker/src/lib/gwinnett.ts:369-370`, `apps/worker/src/lib/gwinnett.ts:386`, `apps/worker/src/lib/gwinnett.ts:653`, `apps/worker/src/trigger/gwinnett-lineup.ts:76-82`
- **What's wrong:** In the morning run the lineup is saved first (`:329`); then the roster page and the Player Database are read for IL moves and pickups. A sign-in page there throws out of the run, and the task tells Kyle "FODS asked for a sign-in ...: Gwinnett's lineup was not set" (or, for another late error, "Nothing was saved by it") minutes after a push that said the lineup was saved. It also opens the `gwinnett-lineup-failed` exception for a run whose lineup went through.
- **Suggested fix:** Catch errors of the IL / pickup section inside the run and report them as their own note and exception ("IL moves and pickups not looked at: FODS asked for a sign-in"), keeping the lineup's result; have the task's catch say what was already saved when the run result holds it.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.

#### B-21: The pickup push promises a raise after an outbid that nothing in season makes
- **Severity:** low
- **Confidence:** Verified: grep by reviewer and verifier: `maxAav` of a pickup row is read only by `bidPayloadProblem`; `planOffseasonMoves` iterates only `plan.bids` and stops at `activeUntil`; `leftAlone` skips a player with a recent row.
- **Location:** `apps/worker/src/lib/gwinnett.ts:690`, `apps/worker/src/lib/gwinnett.ts:638`, `apps/worker/src/lib/baseball-moves.ts:423`
- **What's wrong:** The push for an in-season pickup says "a raise after an outbid goes up to $X, on your tap". The bid is sent once; if another team outbids it, no job reads the auction again, and the Monday pickups run leaves the player alone because he has a recent row. Kyle is told a raise will come to him; none does, and the player goes elsewhere.
- **Suggested fix:** Either drop the sentence for pickup bids, or have the morning lineup run re-read the page of each confirmed pickup bid whose auction is open and propose one raise up to `maxAav` for his Approve.
- **Effort:** small (under an hour) to reword; medium (a few hours) to build the raise
- **Risk of the fix:** Low.

#### B-22: The Hawks trade agent never applies the per-owner pitch limits
- **Severity:** low
- **Confidence:** Verified: traced by reviewer and verifier: `trade-agent.ts:140` calls `decideAndRecord` with no `state`; `lib/autopilot.ts:24` builds the state as `{ now, paused, ...opts.state }`; a grep shows the only worker caller that passes `messagesToCounterpartyToday` / `lastMessageToCounterparty` is `lib/baseball-trades.ts:275`. The G-League sub-claim below was not re-traced.
- **Location:** `apps/worker/src/lib/trade-agent.ts:140-148`, `apps/worker/src/lib/autopilot.ts:24`, `packages/autopilot/src/index.ts:280-285`, `leagues/autopilot.json:51-52` (`pitchesPerOwnerPerDay: 1`, `followUpQuietHours: 48`), `apps/worker/src/lib/hawks-league.ts:623` (`journalPitches` in every sweep)
- **What's wrong:** With no state passed, `messagesToCounterpartyToday` and `lastMessageToCounterparty` are always undefined, so the per-owner-per-day limit and the 48-hour follow-up quiet check can never fire for the Hawks. Pitches are deduped only by idea key over 7 days and by team within one sweep, and the sweep runs nightly and again for each same-day refresh, so the same owner can be handed a second pitch the same day, or a follow-up inside the quiet hours, built from a different idea. Every pitch still needs Kyle's Approve on the exact message, so the effect is extra cards that break the limits he set, not an unapproved send. Turning a `wait` verdict into `ask` at :148 is by design (the push is delayed to 9 AM through `dueAt`), not part of the defect. Related, from the reviewer only: G-League bids, drops and two-way switches are said not to go through `decide`, so `gleagueBidMax`, `gleagueBudget` and `autoMovesPerDay` in `autopilot.json` would do nothing for the Hawks; the real caps are in the planner and `placeGleagueBid`. The line the reviewer cited for that (`hawks-daily.ts:384`) is the lineup's journal-only call, so treat this part as unconfirmed.
- **Suggested fix:** Build the state from the ledger (pitches sent or awaiting approval to that owner today, the last message to him) and pass it, as the baseball agent does. Check whether the G-League kinds go through `decide`; if not, either route them through it or remove the unused limits from `autopilot.json` and say where the real ones live.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Fewer pitch cards; a pitch held by the limit must come back later rather than be lost (check that its idempotency key allows it).

#### B-23: A UTC clock time in text written for Kyle
- **Severity:** low
- **Confidence:** Verified: read by reviewer and verifier; `describeLockCheck` is used in the plan text at `hawks.ts:780`.
- **Location:** `apps/worker/src/lib/hawks.ts:308`
- **What's wrong:** The lock check prints "N player(s) had tipped off by HH:MM UTC" into the plan text and the push. The repo's convention is that every time for Kyle is Pacific; this one is 7-8 hours off from what he expects.
- **Suggested fix:** Format the time with the same Pacific formatter the rest of the plan uses.
- **Effort:** small (under an hour)
- **Risk of the fix:** A test may assert the old string.

#### B-24: Baseball call-up and activation guards pass when the roster counts do not parse
- **Severity:** low
- **Confidence:** Likely: traced by reviewer and verifier (every room check is `count?.max !== undefined && …`; `parseBaseballRoster` drops a count whose label or value does not parse); the recorded page's counts are 25/26, 40/40, SP 6/6. No page with an injured player is recorded.
- **Location:** `packages/connectors/fods/src/baseball-roster-moves.ts:68-70`, `packages/connectors/fods/src/baseball-roster-moves.ts:84-85`, `packages/connectors/fods/src/baseball-roster-moves.ts:89`, `packages/connectors/fods/src/baseball-roster-moves.ts:102-104`, `packages/connectors/fods/src/baseball.ts:161-169`
- **What's wrong:** If FODS renames a label ("26-Man") or changes the counts bar, the counts come back empty and every room check is skipped, so a call-up or an activation is sent with unknown room. The file's own comment quotes FODS: a refused activation zeroes the whole lineup until the player is off the IL, so the guard that exists to prevent that fails open. It needs a label change on FODS; each of these moves waits for Kyle's Approve and FODS applies its own limit. An open question, not a defect: activation also requires room on the 40-man, Gwinnett's recorded page shows 40/40, and if FODS still counts a 10- or 15-day IL player on the 40, the connector would refuse every activation; the check follows FODS's own words ("both units must have room") and how FODS counts IL players is unknown.
- **Suggested fix:** Refuse `26man`, `40man` and `activate` when the count they depend on is missing. Record a real IL page as a fixture and then decide whether the 40-man room check should apply only to a player coming off the 60-day IL.
- **Effort:** small (under an hour)
- **Risk of the fix:** A label change stops these moves until the parser is updated, with a clear reason.
- **Depends on / fix together with:** B-28 (both need a recorded IL page)

#### B-25: The Fantrax "signed out" test matches ordinary words ("assigning", "re-signing", "designing")
- **Severity:** low
- **Confidence:** Verified: `/tmp/audit/scratch-FC/parse.ts`, run by reviewer and verifier: `isSignedOut` is true for "Error assigning players", "Player is re-signing" and "Designing", and false for "You are not authorized".
- **Location:** `packages/connectors/fantrax/src/api.ts:60`, `packages/connectors/fantrax/src/api.ts:126`
- **What's wrong:** The pattern `sign(?:ed)?[ _-]?in` matches inside words like "assigning". A Fantrax page error with such a word becomes `LoginRequiredError`: on a read or preview Kyle is asked for a new cookie he does not need and the lineup stays approved; on the execute it reads as a sign-in answer. "not authorized" (the pattern looks for "unauthori[sz]ed") is missed the other way.
- **Suggested fix:** Anchor the alternatives on word boundaries and test the error code (`WARNING_NOT_LOGGED_IN`) before the free text.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.

#### B-26: A waive already "pending" is confirmed from a guessed phrase, before the page is checked for the player or the Hawks
- **Severity:** low
- **Confidence:** Likely: read by reviewer and verifier; no real pending-waive page has been recorded, and a text search of the recorded Hawks FODS pages found neither "pending" nor "awaiting", so there is no false match today.
- **Location:** `packages/connectors/fods/src/gleague.ts:315` (`PENDING_WAIVE`), `packages/connectors/fods/src/gleague.ts:337`, `packages/connectors/fods/src/gleague.ts:374` (returns before the checks at :375-378), `packages/connectors/fods/src/gleague.ts:402-403`
- **What's wrong:** On any waive page without a form, text matching "pending / awaiting … waive / agent" within 80 characters returns `confirmed` (pending, nothing posted) before the name, team and player-id checks run; "agent" also matches "Free Agents". The same phrase on the player page after a post confirms a pending waive. The wording is a guess at a page nobody has seen, so a `gleague_drop` can be marked confirmed without positive evidence that it concerns this player.
- **Suggested fix:** Run the name and team checks first, and treat an unrecognised no-form page as failed until a real pending page is recorded and the phrase fixed to it.
- **Effort:** small (under an hour)
- **Risk of the fix:** A real pending waive reads as failed (not posted) until then.
- **Depends on / fix together with:** B-03 (both confirm a waive without positive evidence)

#### B-27: The G-League bid's budget check is skipped when the budget table does not parse
- **Severity:** low
- **Confidence:** Verified: read by reviewer and verifier. The "legal raise refused" half is unconfirmed (it depends on how FODS counts a leading bid in "Committed").
- **Location:** `packages/connectors/fods/src/gleague.ts:114-119`, `packages/connectors/fods/src/gleague.ts:201`
- **What's wrong:** The check is `before.budget && amount > before.budget.available`. With no budget section (a renamed header, fewer than four cells) the bid goes out unchecked against the $100k season budget as FODS counts it; the per-player cap and the worker's own budget planning still apply. Possibly also: when the Hawks raise their own leading bid, the current bid may already be in "Committed", so a legal raise could be refused.
- **Suggested fix:** Refuse the bid when the budget is missing. Once a real page shows how FODS counts a leading bid, add the Hawks' current bid back to the available figure when they already lead.
- **Effort:** small (under an hour)
- **Risk of the fix:** A layout change stops bids until the parser is fixed.

#### B-28: Baseball roster status is read from the status text's prefix before the injured-list words
- **Severity:** low
- **Confidence:** Likely: the order of `STATUS_OF` was confirmed by reading; how FODS words an IL player is unknown (Gwinnett's recorded page shows "Injured List (0)").
- **Location:** `packages/connectors/fods/src/baseball.ts:137-143`, `packages/connectors/fods/src/baseball.ts:239`, `packages/connectors/fods/src/baseball-roster-moves.ts:92`, `packages/connectors/fods/src/baseball-roster-moves.ts:100`, `packages/connectors/fods/src/baseball-roster-moves.ts:161`
- **What's wrong:** `^Active` and `^40-Man` are tested before `IL|Injured`, and the section title is used only when nothing matches. If FODS words an injured player "40-Man (10-Day IL)" or "Active (IL)", he reads as `forty-minors` or `active`: an `il` move that worked is reported "posted, but the re-read shows…", and `activate` is refused with "not on the IL".
- **Suggested fix:** Let the section ("Injured List") decide first, then the status text; record a real IL page as a fixture.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.
- **Depends on / fix together with:** B-24

#### B-29: A wanted baseball lineup naming one player twice is saved, then reported as failed
- **Severity:** low
- **Confidence:** Verified: `/tmp/audit/scratch-FC/parse.ts`, run by reviewer and verifier: no problem is raised for two slots for one player ("dup wanted problems: []"), and the form sends the second slot. Not reachable from today's caller (the planner gives each player one slot).
- **Location:** `packages/connectors/fods/src/baseball-lineup.ts:207-224`, `packages/connectors/fods/src/baseball-lineup.ts:236-240`, `packages/connectors/fods/src/baseball-lineup.ts:298-303`, `packages/connectors/fods/src/baseball-lineup.ts:326-327`
- **What's wrong:** The legality check and the form keep the last slot given for a player; the move list keeps both, so the re-read "does not show every wanted slot" and the result is failed with `posted: true` for a lineup that saved. The page-side duplicate check at :163 covers the page, not the wanted list.
- **Suggested fix:** Refuse a wanted list with a repeated player before anything is read.
- **Effort:** small (under an hour)
- **Risk of the fix:** None.

#### B-30: An open offer to a player counts as "confirmed" whatever its terms, and unknown statuses count as open
- **Severity:** low
- **Confidence:** Likely: read by reviewer and verifier; not run, and no page with such a row is recorded.
- **Location:** `packages/connectors/fods/src/fa-offer.ts:167` (`CLOSED_OFFER`), `packages/connectors/fods/src/fa-offer.ts:241-246`
- **What's wrong:** Any My Offers row for the player whose status is not in a guessed list of closed statuses returns `confirmed, posted: false`, with that row's salary and years, without comparing them to the offer that was approved. An offer Kyle made by hand with another exception, or a row whose status FODS words "LOST" or "CLOSED", closes the approved minimum-offer action as confirmed.
- **Suggested fix:** Confirm an existing offer only when its years and starting salary match the approved ones; otherwise fail with the row shown.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.

#### B-31: A Hawks thumbs-up (or Ask Memphis) whose second write fails leaves a `proposed` row that answers "Already on your to-do" forever, with nothing on the to-do
- **Severity:** low
- **Confidence:** Verified: reviewer and verifier each ran the scenario on PGlite: a stranded `proposed` `trade_propose` row answers "Already on your to-do." the same night and the next, and the needs-you query lists 0 items; all five call sites read; no sweeper closes it (`expireOpen` is called only by `grade-week.ts` for NFL weeks, `hawks-grade` expires only lineups).
- **Location:** `apps/web/lib/hawks-league.ts:163`, `apps/web/lib/hawks-league.ts:174`, `apps/web/lib/league-talk.ts:78`, `apps/web/lib/league-talk.ts:96`, `apps/web/lib/brainstorm.ts:50`, `apps/web/lib/brainstorm.ts:62`, `apps/web/lib/free-agents.ts:58`, `apps/web/lib/free-agents.ts:69`, `apps/web/lib/admin-desk.ts:100`, `apps/web/lib/admin-desk.ts:113`, `apps/web/lib/drafts.ts:22`, `apps/web/lib/drafts.ts:40`, `apps/web/lib/data.ts:136-141`
- **What's wrong:** Each of the five paths records the row with `recordIntent` (its own transaction, status `proposed`) and then moves it to `alerted` or `awaiting_approval` in a second statement whose result is ignored. If the function ends between the two, the row stays `proposed`: it is not terminal, so no new revision is made, `liveDraft` counts it as live every later night, and the to-do never reads `proposed`. The idea can then not be drafted again and is not on the to-do, while the site answers in green that it is. The stranded row can still be approved by id into `submitted`. The NFL path already handles this (`recordOwnMove`, `apps/web/lib/own-moves.ts:92-101`). Severity is low (lowered from medium): the trigger, a function dying between two back-to-back statements, is rare, and the cost is one idea stuck until someone cancels the row by hand.
- **Suggested fix:** One "record and place" helper used by all five paths: when the row found is `proposed`, make the transition again instead of answering "already", and check the transition's result and say so when it fails. Better, give `recordIntent` an initial status so the insert and its first step are one transaction.
- **Effort:** small (under an hour) for the helper; medium (a few hours) for the ledger option
- **Risk of the fix:** Low. The transition is conditional on the status, so a retry cannot apply twice.

#### B-32: `sendTestPush` puts the error's own text in the address
- **Severity:** low
- **Confidence:** Verified: code read by reviewer and verifier: the catch around `deliverNotice` flashes `Not delivered: ${e.message}`.
- **Location:** `apps/web/app/actions.ts:99-102`
- **What's wrong:** BUG-201's fix keeps error text out of the query string in `runFormAction`, but this action catches first and redirects with the error's message, so a database driver or push-service message lands in the address bar, the history and the log (cut at 300 characters by `withFlash`). It is a test-only button on `/devices`.
- **Suggested fix:** Flash a fixed sentence for anything but the push results' own short status, and log the rest.
- **Effort:** small (under an hour)
- **Risk of the fix:** None.

#### B-33: The baseball league shows a permanent amber "no plan yet" chip
- **Severity:** low
- **Confidence:** Verified: reviewer and verifier each ran `describeFreshness` for a `fods` league with no plan read: `{ tone: 'warn', text: 'Gwinnett Stripers: no plan yet', title: undefined }`.
- **Location:** `apps/web/lib/freshness.ts:83-87`, `apps/web/lib/data.ts:170`, `leagues/leagues.json:493-495`
- **What's wrong:** Gwinnett is registered as a `fods` league, and the strip reads only the kinds `roster-import`, `fantrax-roster`, `plan` and `hawks-plan`. No Gwinnett job writes either plan kind (its kinds are `gwinnett-lineup` and `gwinnett-roster-check`), so the strip's non-Yahoo branch always falls to "no plan yet", amber, on Home, System and every `/l/gwinnett` page, in the offseason and the season alike. A warning that is always on teaches Kyle to ignore the strip's amber.
- **Suggested fix:** For an `mlb` league read the desk's newest read (and in season the newest `gwinnett-lineup`) as its freshness, with wording of its own; show no chip rather than a warning when a league has no plan job.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.

#### B-34: The Autopilot page leaves out the G-League season budget and the must-have ceiling
- **Severity:** low
- **Confidence:** Verified: the page, the two policy files and the engine read by reviewer and verifier, and re-read for this report.
- **Location:** `apps/web/app/autopilot/page.tsx:91`, `leagues/autopilot.json:43-45`, `leagues/hawks/front-office.json:35-39`, `packages/autopilot/src/index.ts:246-247`, `packages/autopilot/src/index.ts:263`
- **What's wrong:** The page prints "G-League bids up to $15,000 a bid and $100,000 a month". The verifier corrected the original finding: that label is true to the data, because `gleagueMonthMax` (100000) is a real monthly guard the engine enforces as a lift to Approve (`index.ts:263`). What is wrong is the omission: the season budget (`gleagueBudget` 100000, a hard refusal at `index.ts:246-247`) and the $25k must-have ceiling (`mustHaveMaxBid` in `front-office.json`) are not shown, so the page reads as a looser rule than Kyle's "$15k a player, $25k for a must-have, the full $100k each season". It is a label gap, not a wrong number.
- **Suggested fix:** Print the season budget as "a season", the must-have ceiling beside the per-bid one, and the monthly guard only if it differs from the season budget.
- **Effort:** small (under an hour)
- **Risk of the fix:** None.

#### B-35: A stream's "start him" lineup save ignores a type pause on set_lineup and the set_lineup ladder level
- **Severity:** low
- **Confidence:** Verified: the verifier re-ran the reviewer's scratch test (`/tmp/audit/scratch-06-yahoo/stream.test.ts` case A): with `set_lineup: "observe"` and an active type pause on `set_lineup`, an approved `add_drop` with `slot: "K"` made 2 posts (`.../addplayer`, then `.../editroster`) and ended "started at K (saved and re-read)".
- **Location:** `packages/connectors/yahoo/src/execute.ts:499-503`, `packages/connectors/yahoo/src/execute.ts:526-541`, `packages/connectors/yahoo/src/execute.ts:532`, `packages/connectors/yahoo/src/execute.ts:181-188`, `apps/web/app/l/[league]/settings/actions.ts:78`
- **What's wrong:** After an add is confirmed, `startAdded` sends a second write, a lineup save through `setLineup`. Its pre-save check (`startBeforePost`) is only the lease and deadline hook plus "the add's row is still confirmed"; it never checks whether `set_lineup` is paused or what its ladder level is. So a type-scoped pause on lineups (the settings page can make one) or a lowered `set_lineup` level does not stop this save. Open blocking exceptions and a global or league-wide pause are not bypassed: they stop the add itself earlier (`execute.ts:181-188`). With the ladder in force today (both types at `recommend`) Kyle has approved "add X, start him at K" on the same card, so the exposure is narrow. In the same function, line 532 compares the two slots without `normalizeSlot`, unlike every other slot comparison.
- **Suggested fix:** Before the start's save, run the checks a lineup row gets (pause for `set_lineup`, the `set_lineup` level); when one fails, skip the start and write the existing "not started at K: <reason>" note, which already produces the "added, but not started" push. Normalize both slots at line 532.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low. A paused lineup leaves the streamed K or DEF on the bench, which the existing push already tells Kyle.

#### B-36: The save's week guards pass when the week cannot be read
- **Severity:** low
- **Confidence:** Verified: read by reviewer and verifier; on both real team pages the page week and the form's hidden `week` parse (5 and 13), so this is a fail-open, not a live fault.
- **Location:** `packages/connectors/yahoo/src/lineup.ts:62`, `packages/connectors/yahoo/src/lineup.ts:101-102`, `packages/connectors/yahoo/src/transactions.ts:129`, `packages/connectors/yahoo/src/trades.ts:175-187`
- **What's wrong:** The guards that stop a save when the page shows another week fire only when a week is found (`parsed.week !== undefined && ...`, `if (formWeek && ...)`). If Yahoo changes the week selector markup or drops the hidden field, both conditions are skipped and the form is posted for whatever week Yahoo shows. `addDrop` has only the page check, and `respondTrade` has no week check and no outright refusal on unresolved rows (it does pass `!before.unresolved.length` into `answeredBefore`; trades are off the ladder). A wrong-week save also needs Yahoo to ignore the week in the requested address.
- **Suggested fix:** Fail closed. For a lineup, require the form's `week` field to be present and equal to the requested week; for add/drop require the page week. A missing week becomes a "not saved: could not read the week" failure with nothing posted.
- **Effort:** small (under an hour)
- **Risk of the fix:** A Yahoo markup change then stops saves (with a push) instead of saving unguarded; that is the intended trade.

#### B-37: A pickup target outside Yahoo's first 100 available players at the position cannot be added
- **Severity:** low
- **Confidence:** Likely: the paging loop was read by reviewer and verifier, but whether a planner target ever sits past 100 available at his position on the real list was not shown (K and DEF cannot, with 32 teams).
- **Location:** `packages/connectors/yahoo/src/transactions.ts:91-92`, `packages/connectors/yahoo/src/transactions.ts:199-224`
- **What's wrong:** Availability is found by walking `players?status=A&pos=<POS>` in Yahoo's default order, 4 pages of 25 at most (the residual of BUG-170, whose fix raised the bound from 25 to 100). A breakout WR or RB with a poor Yahoo rank can sit below that; the approved move then fails "not listed as available" after 4 page loads, and Kyle is told an approved move was not made for a player who is in fact available. Nothing else looks the player up.
- **Suggested fix:** Look the player up directly rather than paging: the add confirmation page for his id (already built by `addPlayerUrl`) or Yahoo's player search on the same list, once a capture shows the availability text there. Keep the paging as the fallback.
- **Effort:** medium (a few hours); needs one capture
- **Risk of the fix:** The new page is unverified markup again; keep the refusal when availability cannot be read.

#### B-38: The add/drop confirmation is posted even when no submit control was found
- **Severity:** low
- **Confidence:** Likely: read by reviewer and verifier; on the two real captures the submit control is found (`submit_drop_player`), so the failing case was not observed.
- **Location:** `packages/connectors/yahoo/src/transaction-form.ts:97-101`, `packages/connectors/yahoo/src/transaction-form.ts:140-141`, `packages/connectors/yahoo/src/transactions.ts:266-274`
- **What's wrong:** `buildTransactionBody` returns `ok: true` with no submit field when the form's submit is undefined (`ok` is decided by `problems` only), and the body is then posted. The real pages already needed a text-scan fallback because the HTML parser closes the form before the button, so this parse is known to be fragile. A post without the submit name is most likely ignored by Yahoo; the re-read then fails and the move ends `failed` with a blocking `unverified-write`, for a request that could have been refused before sending.
- **Suggested fix:** Treat a missing submit as a problem ("no submit control on the confirmation form") with nothing posted, as `buildProposeBody` already does for trades.
- **Effort:** small (under an hour)
- **Risk of the fix:** None beyond a clearer failure.

#### B-39: UTC timestamps reach Kyle through the ledger
- **Severity:** low
- **Confidence:** Verified: for `platformRef`: `execute.ts:497` writes the URL plus `toISOString()` and the activity page prints it as stored; the approval-expiry note at `execute.ts:234` was also read. Whether the site's `readableNote` reformats times inside notes was not checked.
- **Location:** `packages/connectors/yahoo/src/execute.ts:234`, `packages/connectors/yahoo/src/execute.ts:281`, `packages/connectors/yahoo/src/execute.ts:304`, `packages/connectors/yahoo/src/execute.ts:399`, `packages/connectors/yahoo/src/execute.ts:497`, `packages/connectors/yahoo/src/execute.ts:609`, `packages/connectors/yahoo/src/roster.ts:142`, `packages/connectors/yahoo/src/executor.ts:95`, `packages/connectors/yahoo/src/executor.ts:109`, `apps/web/app/l/[league]/activity/[id]/page.tsx:40`
- **What's wrong:** Times shown to Kyle must be Pacific. The executor writes `toISOString()` (UTC) into `platformRef`, into ledger notes ("approval expired at ...", "next try after ...") and into the PC console lines he reads. The activity page prints `platformRef` raw, so he sees text like "checked on the platform: <url> @ 2026-12-14T17:05:12.345Z".
- **Suggested fix:** Keep the machine-readable instant in event data and write the text for people in Pacific (the repo already has `localParts` / `when`), or have the site format `platformRef` instead of printing it.
- **Effort:** small (under an hour)
- **Risk of the fix:** Anything that parses the `platformRef` text would need the same change; none was found in this area.

#### B-40: `checkTradeSalary` answers "legal" for NaN salaries or payroll, accepts negative salaries, and does not check the date's format
- **Severity:** low
- **Confidence:** Verified: the verifier re-ran scratch `e.mts` against the Hawks ruleset: a NaN salary, a NaN payroll and a negative salary all return legal; date "12/17/2026" returns legal. The verifier also traced the four real callers and found none can pass NaN or a negative salary today; the date's origin in the callers was not traced.
- **Location:** `packages/rules/src/cap.ts:31-39`, `packages/rules/src/cap.ts:244`, `packages/rules/src/cap.ts:396-405`, `packages/rules/src/cap.ts:438-448`, `packages/rules/src/cap.ts:682-690`, `packages/planner/src/nba/league.ts:578`, `packages/planner/src/nba/league.ts:629-707`, `apps/web/lib/hawks-trade.ts:487-494`, `apps/web/lib/hawks-trade.ts:570`, `packages/connectors/fods/src/cap-page.ts:138-144`
- **What's wrong:** The file's contract is that open points come back `unclear`, never guessed. In `capBand` every comparison with NaN is false, so a NaN payroll lands in the lowest band and the trade is graded legal by the under-cap room route; a negative salary on one side makes a much larger incoming salary fit. The deadline is a plain string comparison (`cap.ts:687`), so a US-format date such as "12/17/2026" passes it while "2027-1-20" is called illegal. Today's callers are protected: salaries come from FODS through `dollars()`, which returns `null` (never NaN) for a blank or dash cell, a salary is passed only when not null, and typed amounts are checked finite and positive. So this is input hardening for a future caller, not a live wrong verdict.
- **Suggested fix:** At the top of the check, return `unknown` with the reason when any salary or the payroll is not a finite number or is negative, and when the date is not a strict `YYYY-MM-DD`. Add property tests for non-finite and negative inputs.
- **Effort:** small (under an hour)
- **Risk of the fix:** Callers that pass a placeholder 0 or omit a field keep working; any caller that passes NaN would start to see `unknown`, which is the intended result.

#### B-41: The trade deadline never reopens, so trade checks answer "illegal" after the season until the ruleset is rolled by hand
- **Severity:** low
- **Confidence:** Verified: the verifier re-ran scratch `e.mts`: dates 2027-01-16 and 2027-06-20 both return illegal "after the trade deadline (2027-01-15)"; grep found no reopening date in the rules, the planner or the Hawks worker libs.
- **Location:** `packages/rules/src/cap.ts:687`, `leagues/hawks/ruleset.v1.json` (`trades.deadline: "2027-01-15"`, `cap.season` "2026-27")
- **What's wrong:** The check is "date after the deadline means illegal", with no end of season. The answer is correct through the end of the 2026-27 season and wrong only between the league year turning over and the ruleset roll. Only the trade ideas, the brainstorm, the deadline plan and the site's trade checker call it; the offseason planner, the summer plan and the dynasty plan do not. It is not silent: "after the trade deadline (2027-01-15)" is the headline shown. The ruleset holds one season's numbers, so a new version is needed for 2027-28 regardless.
- **Suggested fix:** Give the trades block the date trading reopens (with its CBA source), and treat a date after it as open under the next season's numbers, or as `unknown` when the next season's cap numbers are not in the ruleset.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Next season's bands are not known until the league posts them; returning `unknown` for the gap is safer than reusing this season's numbers.
- **Depends on / fix together with:** B-42 (the version roll)

#### B-42: Ruleset version selection by date exists but nothing uses it, and its season key does not match how the Hawks ruleset is keyed
- **Severity:** low
- **Confidence:** Verified: grep: `selectRuleset` appears only at its definition and in tests; the verifier re-ran scratch `a.ts`: it throws "No ruleset for hawks is in force" for season 2026 and works with 2027 (the ruleset has `"season": 2027`).
- **Location:** `packages/rules/src/load.ts:231`, `apps/worker/src/lib/gwinnett.ts:105-109`, `apps/worker/src/lib/context.ts:28-33`, `leagues/hawks/ruleset.v1.json:9`
- **What's wrong:** Every loader reads `ruleset.v1.json` by path, so a rule change from a date (a commissioner ruling that changes scoring mid-season) cannot be expressed: adding `ruleset.v2.json` changes nothing. Editing v1 in place and then rescoring past weeks applies the new rule to old games. The NBA season is keyed by its ending year (2027) while callers think in the starting year, so the first caller that wires `selectRuleset` in will throw.
- **Suggested fix:** Route the loaders through one function that reads every `ruleset.v*.json` for a league and selects by the period's date; document the NBA season key (ending year) in the schema and test it. Until then, remove the unused function or mark it clearly as not wired.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Low while only v1 files exist; the selection must fail loudly when no version matches.
- **Depends on / fix together with:** B-41

#### B-43: Trade checks do not test a given pick against the picks the team owns, and accept a pick from a past draft
- **Severity:** low
- **Confidence:** Verified: the verifier re-ran scratch `e.mts`: a 2028 first-round pick the side does not hold in `ownedPicks` returns legal, and a 2026 pick is not flagged (a 2034 pick is correctly illegal).
- **Location:** `packages/rules/src/cap.ts:645-675`, `apps/web/lib/hawks-trade.ts:553`
- **What's wrong:** `checkPicks` uses `ownedPicks` only for the Stepien comparison, so a pick already traded away is not caught when an offer names it, and a pick whose draft has passed is not flagged. Reach is small: the site builds my given picks by filtering my own pick list, so an unowned pick cannot be named there; where the brainstorm and the other side get their picks was not traced.
- **Suggested fix:** When `ownedPicks` is supplied, return illegal for a given pick not in it, and `unknown` when it is not supplied; flag a pick whose draft has passed.
- **Effort:** small (under an hour)
- **Risk of the fix:** It depends on `ownedPicks` being current after each trade; a stale list would wrongly block a pitch, so the message should name the list's date.

#### B-44: MLB schedule's `startTimeTbd` is parsed and never read, so a placeholder start time is used as the real first pitch
- **Severity:** low
- **Confidence:** Likely: grep confirms `startTimeTbd` is set and read nowhere and the callers were read, but what time MLB's API gives a TBD game was not checked, so the missed follow-up run is inferred.
- **Location:** `packages/ingest/src/mlb/schedule.ts:174`, `packages/ingest/src/mlb/schedule.ts:210-220`, `apps/worker/src/lib/gwinnett.ts:148-164`, `packages/ingest/src/mlb/news.ts:189-195`
- **What's wrong:** `teamDays` takes the earliest `start` as a club's first pitch and `gwinnettFollowUps` books later lineup runs from it. If MLB's API gives a placeholder time for a game whose time is not set (the second game of a doubleheader, a rescheduled game), the follow-up logic would see a slate already in the past and book no later run for that club's actual game. FODS's own page decides locks, so no illegal lineup results, but a late lineup change for that slate would be missed. Nothing is reachable before the 2027 season. Separately, `parseMlbScheduleRange` parses the full answer again for each day in the window; harmless at an 8-day window.
- **Suggested fix:** Skip TBD games when computing the first pitch (or treat the slate's time as unknown and book the follow-up from the next read); parse the range once and group by day.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.

#### B-45: `checkGmReply` refuses every trade that includes a player with a name suffix (Jr., III)
- **Severity:** low
- **Confidence:** Verified: `/tmp/audit/scratch-planner-a/gm.ts` run and re-run: `get: ["Jaren Jackson Jr."]` with the text "Okongwu for Jackson works for me" is refused for "(jr.)".
- **Location:** `packages/planner/src/nba/gm-session.ts:165-167`
- **What's wrong:** The "message names every player" check takes the last space-separated token as the last name, which is "jr." / "iii" / "ii" for suffixed players, and looks for that token in the text. A natural message never contains "jr.", so every counter or accept involving such a player is refused; the refusal shows on the GM desk, the session's work is lost and Kyle must write the reply himself. The other way round, a text containing "iii" anywhere satisfies the check.
- **Suggested fix:** Derive the last name with the suffix stripped (the same jr/sr/ii/iii/iv rule that `nbaNameKey` and gleague's `nameKey` use) and compare on accent-folded lower case.
- **Effort:** small (under an hour)
- **Risk of the fix:** None worth naming.
- **Depends on / fix together with:** S-02 (same function)

#### B-46: `readThrough` and `ranAt` in the GM hand-off are accepted with no bounds
- **Severity:** low
- **Confidence:** Likely: traced and grepped (no code compares `readThrough` with `now` or the newest post; it is only printed at `apps/worker/src/lib/gm-session.ts:266` and `tools/gm-check.ts:34`); its readers are Claude sessions per the docs, so the effect was not run.
- **Location:** `packages/planner/src/nba/gm-session.ts:90-92`, `apps/worker/src/lib/gm-session.ts` (`runGmIntake`, no check)
- **What's wrong:** The schema only requires an ISO datetime. A session that writes a `readThrough` in the future (a time-zone slip, an invented stamp, a DM steering the session) is recorded as is, and the next morning's session and every chat start "after" it (`docs/GM-SESSION.md:67`, `:203`), skipping the DMs in between with nothing noticing. The verifier lowered the severity from low-medium: the hourly Slack read still pushes every DM with the system's read whatever `readThrough` says, so what is skipped is the session's or a chat's second read.
- **Suggested fix:** In the intake, refuse or clamp (with a reason in the record) a `readThrough` later than `now` or later than the newest post's time in the stored talk, and a `ranAt` more than a few hours from `now`. Apply the same rule in `pnpm gm:check`.
- **Effort:** small (under an hour)
- **Risk of the fix:** A session run against a talk snapshot older than the one the intake loads would be clamped down, which only causes a re-read.

#### B-47: The finish-odds "same random numbers whatever the μ" claim breaks on ties and on a zero uniform
- **Severity:** low
- **Confidence:** Likely: traced by reviewer and verifier; not reproduced, because a tie needs both scores clamped to exactly 0.
- **Location:** `packages/planner/src/nba/finish-odds.ts:89-93` (`gaussian` re-draws while `u <= 0`), `packages/planner/src/nba/finish-odds.ts:318`, `packages/planner/src/nba/finish-odds.ts:337` (`sa === sb && rnd() < 0.5`), `packages/planner/src/nba/finish-odds.ts:620-623` (the claim)
- **What's wrong:** `tradeFinishEffect` runs the season before and after a trade on one seed and relies on both runs consuming the random stream identically. A tie consumes one extra draw, and whether a tie happens depends on μ: two teams with μ 0 in a period (empty or all-injured rosters, no games) tie in one run and may not in the other once the trade moves a player onto one of them. From that draw on the two runs use different random numbers, so the reported before/after gap includes Monte Carlo noise. Results stay reproducible per seed; only the paired-comparison property is lost, in rare inputs.
- **Suggested fix:** Draw the tie-break uniform for every game unconditionally and use it only on a tie, so the stream position never depends on μ.
- **Effort:** small (under an hour)
- **Risk of the fix:** Every stored odds number shifts slightly once (a different stream); note it in the model version.

#### B-48: A Done/Dead close on an offer row is lost when another team's older offer in the same group DM or thread leaves the talk window
- **Severity:** low
- **Confidence:** Verified: `/tmp/audit/scratch-PB/c.mts` run and re-run (keys `DEN=G1|DEN`, `BOS=G1`; with Boston's offer gone `DEN=G1` and `DEN:open`). That old offers drop out of the stored talk is from reading `apps/worker/src/lib/hawks-offers.ts:56-79`, not run end to end.
- **Location:** `packages/planner/src/nba/open-offers.ts:155-156` (the key), `packages/planner/src/nba/open-offers.ts:238-239` (closes matched by `c.key === thread.key`)
- **What's wrong:** A row's key is the conversation id, with `|<teamId>` added only when an earlier offer from a different team is already in that conversation, so the suffix depends on which other offers are still in the talk. When the first team's offer ages out, the second team's row is renamed from `base|team` to `base`, and Kyle's Done/Dead (or a feed trade's close) stored under the old key no longer matches. The offer comes back as open in the open offers list, can raise conflict lines against other rows, and only goes away again as "quiet" after 7 days. Only group DMs and channel threads holding offers from two teams are affected.
- **Suggested fix:** Make the key independent of the other offers: always key a group DM or channel thread row by conversation plus team, and keep the plain conversation id for a one-to-one DM. When matching closes, accept the old form for the same conversation and team (a close already carries `teamId` and `offerId`).
- **Effort:** small (under an hour)
- **Risk of the fix:** Stored closes (`LeagueSettings.offerCloses`) and the web's close buttons use the key; the match must accept both old and new forms or existing closes reopen once.
- **Depends on / fix together with:** B-50 (same file)

#### B-49: The "Another league" push fires on ordinary trade talk: the recruiting words are matched without word boundaries
- **Severity:** low
- **Confidence:** Verified: `/tmp/audit/scratch-PB/a.mts` run and re-run: three ordinary sentences return a hit.
- **Location:** `packages/planner/src/nba/other-leagues.ts:18-36` (`RECRUIT`, no `\b`), `packages/planner/src/nba/other-leagues.ts:42` (`ANOTHER` accepts "a/an/my/his/their" + up to three words + "league"), `packages/planner/src/nba/other-leagues.ts:58-63`
- **What's wrong:** `RECRUIT` is a bare alternation, so "buy ?in" matches inside "buying", "spot" inside "spotrac", "join" inside "joint", "invite" inside "invited". The other conditions are easy for this league's own talk to meet: `LEAGUE_WORD` takes "league", "draft" or "dynasty", `ANOTHER` takes "a 30 team league" or "my league", and a site word such as "Yahoo" also counts. Hits were returned for "Buying a wing. Best guard in a 30 team league is available for the right price", for a post citing spotrac and Yahoo's ranking, and for "Joint statement: my guys are available, a great young core in a dynasty league". Such a post is pushed to Kyle as "Another league: ...". The other patterns in this file use word boundaries; only RECRUIT does not.
- **Suggested fix:** Wrap the RECRUIT alternation in word boundaries (the text is already normalised to space-separated words by `wordsOf`), and drop the bare articles and possessives from ANOTHER unless a recruiting word is in the same sentence. Add the three sentences as negative tests beside the existing positive ones.
- **Effort:** small (under an hour)
- **Risk of the fix:** A real recruiting post written as one word ("buyin", "signup") must still match, so keep the optional-space forms inside the boundaries. Tightening ANOTHER could miss "join my league"; keep "my" when RECRUIT matched as a whole word.

#### B-50: A feed trade marks a multi-version offer Dead when only one version's player moved, matching by name alone
- **Severity:** low
- **Confidence:** Verified: `/tmp/audit/scratch-PB/c.mts` run and re-run: `{"key":"D9","how":"dead","moved":["Thybulle"]}` for a two-version offer.
- **Location:** `packages/planner/src/nba/open-offers.ts:324-332` (`playerNameKey`), `packages/planner/src/nba/open-offers.ts:355-362` (`offerPlayers`: every version, both sides), `packages/planner/src/nba/open-offers.ts:371-392` (`feedCloses`)
- **What's wrong:** The close test is "any player named in any version of the row's newest offer moved". For an offer written as alternatives ("Thybulle for Miller" or "Kuzma for Miller"), the Kuzma version is still live after Thybulle is traded, but the whole row is closed Dead and drops out of the open list and the conflict check; Kyle sees it again only if he reopens it. The match is also by normalised name only, across all 30 teams, so a trade elsewhere of a player sharing the name (suffixes are stripped) closes the row too.
- **Suggested fix:** Close a row only when every version of its newest offer names a moved player; when some versions survive, leave it open and say in the push which version is gone. Where the feed trade's sending team is known, require the moved player's team to be one of the row's two teams.
- **Effort:** small (under an hour)
- **Risk of the fix:** A few rows stay open that Kyle would have wanted closed (he can still press Dead); the push wording changes.
- **Depends on / fix together with:** B-48 (same file)

#### B-51: `optimizeLineup` throws away the whole optimum when a player on IR is no longer IR-eligible (latent: no league reaches it today)
- **Severity:** low
- **Confidence:** Verified: `/tmp/audit/scratch-PB/b.mts` run and re-run on the HypeSeason ruleset with `ir` set to 2 spots: status "Q" or none gives `total: NaN` and the old lineup, status "IR" gives 116. Reach checked by grep: no live caller has IR slots.
- **Location:** `packages/decisions/src/lineup.ts:42` (such a player becomes `free`), `packages/decisions/src/lineup.ts:89` (not chosen as a starter, he is sent back to `INJURED_RESERVE`), `packages/decisions/src/lineup.ts:101-106` (any error falls back to the previous lineup), `packages/rules/src/lineup.ts:116-117` (`ir-ineligible` is an error)
- **What's wrong:** A player activated in real life but still sitting in a fantasy IR slot is treated as free to start; when he is not picked, he is put back on IR, which the validator rejects, and the fallback then discards every other improvement and returns the previous lineup with a NaN total, every week until someone moves him. It is not reachable today: the callers are the NFL planner (HypeSeason's `ir.count` is 0) and `packages/planner/src/mlb/lineup.ts:343`, which sets `ir.count` to 0 and leaves IL rows out. In a league with IR slots (the Hawks' ruleset has them; a future Yahoo league would) the lineup would silently stop improving.
- **Suggested fix:** A previously-IR player who is no longer eligible and is not chosen to start should go to the bench when the bench has room. When it does not, keep him where he is, leave his `ir-ineligible` error out of the "illegal lineup" test (it was already true of the previous lineup) and surface it as a note asking for a roster move.
- **Effort:** small (under an hour)
- **Risk of the fix:** Moving him to the bench can overflow the bench count, so the fix must check room first. It needs a new unit test; the property tests in `packages/decisions/test/lineup.test.ts` do not build IR cases today.

#### B-52: An activation from FODS's IL is proposed as a clean one-tap move with a full 40-man or six starters; the planner's 40-man check is dead code
- **Severity:** low
- **Confidence:** Verified: `/tmp/audit/scratch-pm/misc.mts` run and re-run (at 25/26 and 40/40 the idea is the single step `activate`, no needs); the verifier also read the sender's guard.
- **Location:** `packages/planner/src/mlb/pickups.ts:298` (the condition), `packages/planner/src/mlb/pickups.ts:299-308` (26-man room only), `packages/planner/src/mlb/pickups.ts:314`, `apps/worker/src/lib/gwinnett.ts:170-183` (roster status is the one word "il"), `packages/connectors/fods/src/baseball-roster-moves.ts:99-105` (the sender's guard), `packages/connectors/fods/src/baseball-roster-moves.ts:131` (called before anything is posted)
- **What's wrong:** Line 298 adds "A 40-man spot" only when the 40-man is full and the roster has no IL row with this player's id, but the branch is entered on that very row, so the condition is always false. The branch also never checks the six-starter limit that `callUpIdeas` checks (`pickups.ts:381`). The verifier lowered the severity from medium because the sender refuses an activation when the 26-man or 40-man is full or the starter count is at its max, before anything is posted, so the zeroed lineup the function's comment warns about cannot happen. What is left is a one-tap idea that fails after Kyle's Approve with "the 40-man is full: make room before activating", and a player left on the IL until he makes room. In season only (from Mar 24 2027). The sender's guard is stricter than the rule the finding cites: it refuses a 10/15-day activation at 40/40 too.
- **Suggested fix:** Make the planner say the needs the sender will enforce: raise the 40-man need when the 40-man is full (carrying the IL length on `GwinnettPlayer` from the roster page if the 60-day case should be told apart), and apply the same starter-count rule as the call-ups. Remove the dead condition.
- **Effort:** medium (a few hours)
- **Risk of the fix:** If FODS's page does not show the IL length, the safe default (every activation at 40/40 needs a spot) will sometimes ask Kyle for room he does not need.

#### B-53: A reliever-rated pitcher who is MLB's probable starter is valued 0 for the day and benched
- **Severity:** low
- **Confidence:** Verified: `/tmp/audit/scratch-pm/misc.mts` run and re-run with DL Hall's real row from `day-rates-2027.json`: probable gives `{ value: 0, why: "no projection for today" }`, not probable 0.65 "bullpen".
- **Location:** `packages/planner/src/mlb/lineup.ts:263-279` (the third branch requires `!probableToday`; no branch covers a pitcher with only a relief rate who is the probable)
- **What's wrong:** Every row of the rates file has either a start rate or a relief rate, never both (1,313 RP rows, none with `spPerStart`). A pitcher rated RP whom his club names as the starter (an opener, a spot start; DL Hall is projected for 4.4 starts) gets no value on exactly the day he is sure to pitch, so the optimizer moves him out of an RP slot for any reliever with a positive number. `pitching.ts` treats the same case the other way ("stays a reliever that day"). Points are lost on those days, a small amount over a season. In season only.
- **Suggested fix:** When the pitcher has no start rate, value a probable day at least as a relief day, or at the fallback starter rate when he has the SP option.
- **Effort:** small (under an hour)
- **Risk of the fix:** None beyond the choice of number.

#### B-54: Gwinnett's planned tenders are counted twice once FODS shows them in dollars
- **Severity:** low
- **Confidence:** Likely: traced by reviewer and verifier; `/tmp/audit/scratch-pm/tend.mts` shows all 11 tenders are still "TC"/"ARB1" on the Dec 10 roster, so the readings agree today. Whether FODS's Total Payroll already carries a "TC" year at some figure was not checked.
- **Location:** `apps/worker/src/lib/baseball-rivals.ts:118`, `apps/worker/src/lib/baseball-rivals.ts:128`, `apps/worker/src/lib/baseball-deadline.ts:84`, `apps/worker/src/lib/baseball-deadline.ts:98` (`planTenders` = the sum of every `expected`, always), `packages/planner/src/mlb/rivals.ts:536` (`toCeiling`), `packages/planner/src/mlb/deadline.ts:870` (preview phase: `fodsPayroll + planSpend + planTenders`), `packages/planner/src/mlb/offseason-moves.ts:231` (the correct rule: only tenders whose season cell is not yet a number)
- **What's wrong:** After the tenders are made on FODS their salaries are inside Total Payroll, and the rival tracker and the deadline preview still subtract the plan's $9.2M. Gwinnett's "room to your ceiling" on `/baseball/rivals` and in the pushes is then $9.2M too small, and the deadline preview's buy offers are dropped as "over the money ceiling" $9.2M early. The verifier lowered the severity from medium: it moves two page numbers and the preview's buy list, and no bid, pitch or move is made on it (the preview's offers are not pitched).
- **Suggested fix:** One helper with the offseason-moves rule (only tenders FODS does not carry as dollars), used by all three places; pass Gwinnett's contracts to it.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; numbers on two pages move by up to $9.2M on the day it ships if the tenders are already in.
- **Depends on / fix together with:** B-55 (same payroll line in `deadline.ts`)

#### B-55: The baseball deadline plan reads a missing Total Payroll as $0
- **Severity:** low
- **Confidence:** Verified: by reading (reviewer and verifier); not run, since the roster fixture has the row and it takes a failed or changed financials table.
- **Location:** `packages/planner/src/mlb/deadline.ts:869` (falls back to Active Payroll, then `?? 0`), `packages/planner/src/mlb/deadline.ts:547`, `packages/planner/src/mlb/deadline.ts:641` (the ceiling checks)
- **What's wrong:** When the roster page's financial table is not parsed (FODS renames a row, or the year column is missing), payroll is 0, the plan says "$264.00M of room" and every buy offer passes the ceiling check; in the deal phase those offers go to the trade agent, where each pitch still waits on Kyle's Approve. `offseason-moves.ts:312` and `rivals.ts:503` both treat an unread payroll as unknown and stop.
- **Suggested fix:** Keep payroll undefined, say "payroll not read" in the money line and make no buy offers that day.
- **Effort:** small (under an hour)
- **Risk of the fix:** None.
- **Depends on / fix together with:** B-54

#### B-56: Gwinnett's pickup bids share no budget: each idea is checked against the whole room, and bids already out are not counted
- **Severity:** low
- **Confidence:** Verified: by reading (reviewer and verifier); not run. Amounts are small: one-year bids at the $780k minimum, walk-away up to 4x.
- **Location:** `packages/planner/src/mlb/pickups.ts:136` (`roomM` computed once), `packages/planner/src/mlb/pickups.ts:169-174` (each idea's `maxAav` up to all of the room), `apps/worker/src/lib/gwinnett.ts:193-198` (`pickupMoney` is FODS's Total Payroll only)
- **What's wrong:** With $1M of room, two ideas are both proposed with a walk-away of $1M each. An approved bid from last Monday that has not signed yet is not on FODS's payroll, so this Monday's ideas use the same room again. In season, with payroll near the ceiling, the pickups can together go over the $264M line by a few million. In season only.
- **Suggested fix:** Subtract the open and confirmed `fa_bid` rows' walk-aways from the room, and take each accepted idea's `maxAav` off the room before the next.
- **Effort:** small (under an hour)
- **Risk of the fix:** Fewer ideas when the room is thin, as intended.
- **Depends on / fix together with:** B-04 (the same gap in the offseason bids)

#### B-57: The baseball desk says "No pending free-agent bids" and "Nobody on the waiver wire" when those pages were not read
- **Severity:** low
- **Confidence:** Verified: by reading (reviewer and verifier): the same function prints "was not read" for the calendar but not for these parts.
- **Location:** `packages/planner/src/mlb/desk.ts:360-362` (an unread part defaults to `[]`), `packages/planner/src/mlb/desk.ts:367`, `packages/planner/src/mlb/desk.ts:374`, `packages/planner/src/mlb/desk.ts:382` (the "none" lines)
- **What's wrong:** On a morning when the bids or waivers page fails, the site's Baseball page states there are none ("No pending free-agent bids", "Nobody on ... waiver wire", "Trade block: 0 players from 0 teams"); the truth is one section lower under Reads ("Not read: ..."). During free agency that is the wrong thing to tell Kyle about players he is bidding on.
- **Suggested fix:** When the part is undefined, write "not read this morning" in its line instead of the "none" line.
- **Effort:** small (under an hour)
- **Risk of the fix:** None.

#### B-58: An empty but valid ESPN injury list marks every watched player as off the list, then rings again for long injuries
- **Severity:** low
- **Confidence:** Likely: traced by reviewer and verifier across the three files; not run.
- **Location:** `packages/ingest/src/mlb/news.ts:264-266` (`{ injuries: [] }` parses as an empty list, not a failed read), `apps/worker/src/lib/baseball-news.ts:264-274` (only `undefined` is treated as not read), `packages/planner/src/mlb/news.ts:877-895` (comparison with the previous read; "off ESPN's injury list" at `:890-893`), `packages/planner/src/mlb/news.ts:918` (`seen[r.key] = r.day`, the injury's own date), `packages/planner/src/mlb/news.ts:926-927` (keys older than `keepDays` dropped at once)
- **What's wrong:** If ESPN answers with an empty `injuries` array (a partial outage), every player it had is written as "off ESPN's injury list". At the next read they are all new again; for an injury whose ESPN date is older than `keepDays` the `seen` key was already pruned, so a "hurt" item rings a second time for Gwinnett's players.
- **Suggested fix:** Treat a list with no rows in season, or a list that lost most of its matched players in one read, as not read. Keep `seen` keys by the day they were pushed, not the injury's date.
- **Effort:** small (under an hour)
- **Risk of the fix:** A real mass return on one day would be told one read late.

#### B-59: The news-roles study drops an adopted rule's values when two adopted rules share a block
- **Severity:** low
- **Confidence:** Likely: confirmed by reading; latent, because only the hitter rule was adopted and the final rules equal `DEFAULT_NEWS_CONFIG.roles` (checked against `docs/backtest/news-roles-2025-2026.json`).
- **Location:** `tools/backtest-news-roles.ts:375`, `tools/backtest-news-roles.ts:154-158`
- **What's wrong:** The final rules are built by folding the adopted rules, each replacing the whole `hitter` or `pitcher` block and the shared `windowDays` / `minClubGames`. With two adopted rules in one block, or two with different windows, the last one wins and the other's tuned values are lost with no message, so the "final" measurement would describe rules nobody chose. Separately, a player's side (hitter or pitcher) is taken from whole-season totals, a small look-ahead that is unlikely to change a role call. Neither changes today's adopted result.
- **Suggested fix:** Merge field by field and stop with an error when two adopted rules disagree on a shared value. Decide the side from games before the day being judged.
- **Effort:** small (under an hour)
- **Risk of the fix:** None today; the adopted result does not change.

#### B-60: A week-17 rank scrape dated in January is dropped from its season and offered to the next one
- **Severity:** low
- **Confidence:** Likely: read by reviewer and verifier; no run with a January scrape was made, and no such scrape is in the data yet.
- **Location:** `packages/backtest/src/load.ts:119-120`, `packages/backtest/src/load.ts:122`, `packages/backtest/src/load.ts:163-180`
- **What's wrong:** ECR and rest-of-season rows are kept for a season when `scrapeDate` starts with the season's year. Samples stop at the fantasy season's last week (playoffs in weeks 15-17), so the only case that matters is a week-17 scrape stamped in January: the 2026 season's Friday scrape of Jan 1 2027. That week would have no ranks in the backtest (it falls back or is skipped). For the next season, `chooseWeeklyScrapes` takes the last scrape before week 1's first kickoff, so the January row would be used only if no later preseason scrape exists. The live path is not affected.
- **Suggested fix:** Select rows by the season's game dates (a few days before the first kickoff to the last game) instead of the year prefix, and report the number of weeks with no ranks.
- **Effort:** small (under an hour)
- **Risk of the fix:** Study numbers for week 17 may change slightly; re-run the affected studies before comparing with old reports.

#### B-61: `fa-mlb pitches pull` with no `--seasons` crashes because a second `_seasons` replaces the first
- **Severity:** low
- **Confidence:** Verified: reviewer and verifier each ran a stdlib `ast` script over `cli.py` (`/tmp/audit/verify-6/seasons.py`): `_seasons` is defined at lines 247 and 327, and the surviving definition raises `AttributeError: 'NoneType' object has no attribute 'split'` on `None`.
- **Location:** `mlb/src/fa_mlb/cli.py:247-254`, `mlb/src/fa_mlb/cli.py:327-332`, `mlb/src/fa_mlb/cli.py:275`, `mlb/src/fa_mlb/cli.py:426`, `mlb/README.md:29`
- **What's wrong:** The module defines `_seasons` twice. The first handles `None` as "every season"; the second, written for the `matchups` command, does not and wins because it is defined later. Exactly one caller breaks: `pitches pull` (line 275), whose `--seasons` flag has no default (line 426). `matchups pull` (line 343) has a default and is fine, and `pack`, `status`, `build` and `verify` never call it. The bare command is the one `mlb/README.md:29` documents for refreshing the pitch store. It fails at once and loudly, and passing `--seasons 2015-2026` is the workaround. No test imports `fa_mlb.cli`, so nothing caught it.
- **Suggested fix:** Keep one helper that returns "all" for an empty spec and strips whitespace per part, and give the other command's parser its own name or reuse the same helper. Add a smoke test that builds the argument parser and exercises the season parsing with and without the flag.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; the two bodies differ only in `None` handling and whitespace stripping.
- **Depends on / fix together with:** H-01, H-30

#### B-62: `keep` and core protections are applied in `get_ideas` only; the salary "moves", the reading tables and the offer sheet do not re-check them
- **Severity:** low
- **Confidence:** Likely: code paths traced by reviewer and verifier; the committed sheet holds no `keep` player today, so the failure has not happened.
- **Location:** `mlb/src/fa_mlb/trades.py:352-361`, `mlb/src/fa_mlb/trades.py:412-417`, `mlb/src/fa_mlb/trades.py:492`, `mlb/src/fa_mlb/trades.py:540-541`, `mlb/src/fa_mlb/trades.py:552-553`, `mlb/src/fa_mlb/trades.py:595`, `mlb/src/fa_mlb/trades.py:628`, `mlb/src/fa_mlb/trade_offers.py:191-217`, `packages/planner/src/mlb/trade-agent.ts:311`, `packages/planner/src/mlb/trade-agent.ts:315`, `leagues/baseball/trade-agent.json:3`
- **What's wrong:** A player in `keep` is never to be offered. `may_give` enforces that for `get_ideas`' list and for the sweetener in `moves`, but not for the main player of `moves`, nor in `young` or `what_it_takes`; `give_options` does not filter either. `trade_offers.from_tables` builds the sheet from whatever CSV tables are on disk with no `keep` check, and the TypeScript trade agent screens only `givesCore`, never `keep` by name. The dangerous path is closed today by configuration: `leagues/baseball/trade-agent.json` has `kinds: ["get"]` (Dec 16 2026), so `trade-agent.ts:311` skips every `move` row, and gets come only from the filtered list. What remains: tables written before a name joined `keep` still produce offers with that player, there is no by-name second gate on the TypeScript side, and the tables Kyle reads propose packages with kept and core players unmarked. This becomes a medium the day "move" is added back.
- **Suggested fix:** Filter Gwinnett's players once at construction into a "may go" list and use it everywhere a Gwinnett player is put in a package. In `from_tables`, drop any offer whose gives name a player in the current `keep` (or a core player not allowed), and write the `keep` list into the sheet so the TypeScript agent can refuse by name as a second gate. Add tests for a kept player in `moves` and for a stale table.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Fewer rows in the moves table; none for the autopilot's safety.
- **Depends on / fix together with:** B-63 (same mitigation), H-30

#### B-63: Salary-dump "moves" select the best players because the dump screen and the computed core screen exclude each other
- **Severity:** low
- **Confidence:** Verified for the sheet: `leagues/baseball/trade-offers.json` (asOf 2026-12-17, 19 offers) was read by reviewer and verifier; the cause is a code reading, and the verifier corrected the impact.
- **Location:** `mlb/src/fa_mlb/trades.py:384`, `mlb/src/fa_mlb/trades.py:540-541`, `mlb/src/fa_mlb/trades.py:576`, `mlb/src/fa_mlb/trade_offers.py:191-217`, `leagues/baseball/trade-offers.json`, `leagues/baseball/trade-agent.json:3`, `packages/planner/src/mlb/trade-agent.ts:311`
- **What's wrong:** "Core" is defined only by the model's own surplus reading (Gwinnett loses $10M or more when the player leaves alone). A front-line starter on a large guaranteed contract reads as negative surplus, so he is by construction not core, and he is exactly what `moves()` selects (Gwinnett gains more than $1M when he leaves). The committed sheet shows it: offers 15 and 16 are `move` rows sending Logan Webb and Landen Roupp to Columbus / Nashville for no player back (lineup −105.3 points), 17-19 Joe Musgrove and Roupp, and `givesCore` is empty on all 19. The agent does not pitch them today: `trade-agent.json` has `kinds: ["get"]` with the note to add "move" back only on Kyle's word, enforced at `trade-agent.ts:311`. So the rows sit in the sheet and one config word stands between them and an Approve card, while the `coreGives: false` setting cannot protect such a player.
- **Suggested fix:** Keep `move` rows out of the trade agent's sheet (leave them as a table for Kyle) or require Kyle's named list for them. Add a named core list to `offseason-2027.json` that `may_give` honours next to the computed one. Refuse any move whose 2027 lineup change is below `min_lineup_2027`, as `get_ideas` already does at `trades.py:523`.
- **Effort:** small (under an hour) to drop moves from the sheet; medium (a few hours) for the named list
- **Risk of the fix:** The sheet loses its `move` offers until Kyle names which contracts he would move.
- **Depends on / fix together with:** B-62

#### B-64: The offer sheet drops the finder's 2027 budget flag, and the trade agent has no ceiling test for a pitch
- **Severity:** low
- **Confidence:** Likely: code reading by reviewer and verifier: `get_ideas` never compares the salary change with `budget_2027`, only `package()` does; `_offer` does not read the `fits_2027_budget` column.
- **Location:** `mlb/src/fa_mlb/trades.py:486-535`, `mlb/src/fa_mlb/trades.py:730`, `mlb/src/fa_mlb/trades.py:832`, `mlb/src/fa_mlb/trade_offers.py:60-85`, `packages/planner/src/mlb/trade-agent.ts:169`
- **What's wrong:** The trade finder knows what the offseason plan leaves of the 2027 budget and writes a `fits_2027_budget` column to its CSV, but `fa-mlb offers` writes ideas into the sheet whether or not they fit, and the TypeScript trade agent has no payroll check for a pitch. The sheet does carry the salary change (`salary2027M`, `trade_offers.py:77`) and the pitch card shows it (`trade-agent.ts:169`), so Kyle sees the number; what is missing is a test against the $264M ceiling. On the committed sheet the six `get` offers change 2027 salary by −7.44 to +0.42 ($M), inside the $1.19M left. A pitch is only a message: the trade itself is Kyle's on FODS, and the TypeScript planner enforces the ceiling on every bid in exact dollars (`packages/planner/src/mlb/offseason-moves.ts:228, 317`).
- **Suggested fix:** In `from_tables`, leave out (or mark, and have the agent skip) any row whose `fits_2027_budget` is false, and have the TypeScript side re-check the carried salary change against the ceiling less the open bids at send time.
- **Effort:** small (under an hour)
- **Risk of the fix:** Fewer offers in the sheet.

#### B-65: Money rounded to $M at two decimals and converted back loses up to $5,000 at each of three sites
- **Severity:** low
- **Confidence:** Likely: code reading; the verifier confirmed the three round trips and narrowed the scope.
- **Location:** `mlb/src/fa_mlb/offseason.py:587`, `mlb/src/fa_mlb/offseason.py:649`, `mlb/src/fa_mlb/trades.py:764`
- **What's wrong:** Amounts rounded to $M with two decimals for display (`amount_m` of the restructure, `room_2027_m`) are multiplied by 1e6 and used again as dollars. The error is at most $5K at each of these sites (one restructure, one room figure), not per player. It matters only at the very edge of the budget, and the ceiling that binds is the TypeScript gate, which works in exact dollars.
- **Suggested fix:** Carry dollars in the result objects and round only when writing a table.
- **Effort:** small (under an hour)
- **Risk of the fix:** Table values may change in the last digit.

#### B-66: The playing-time study's 2- and 3-season horizons train on labels later than the test rows' as-of
- **Severity:** low
- **Confidence:** Likely: the split was read by reviewer and verifier; the study could not be rerun, and the prospects half was read only at `prospects_v1.py:27`.
- **Location:** `mlb/studies/playing_time_v1.py:132-136`, `mlb/studies/playing_time_v1.py:258-261`, `mlb/studies/prospects_v1.py:27`, `mlb/studies/PREREG-playing-time-v1.md`
- **What's wrong:** The build / test split is by target season. For horizon 1 that is a true walk-forward. For horizon 3, a build row (as-of 2021, label 2024) sits beside a test row (as-of 2022, target 2025) for the same player with near-identical features, and its label was not knowable at the test row's as-of. No test-season outcome is seen, so this is overlap rather than a direct leak, but league-wide shifts carry over and the reported gains over Marcel at horizons 2 and 3 are probably optimistic; those horizons feed contract surplus and dynasty readings. One baseline (`rule_on_decision1`) is scored on rows it was fitted on, which biases that comparison the other way. The split is the pre-registered one, so this is a weakness of the design, not a departure from it; the adopted model may still be the better one. The prospects study appears to have the same shape (train seasons whose outcome windows run past the test seasons).
- **Suggested fix:** For horizon h, train only on rows whose target season is at or before the test row's as-of season, report both splits, and pre-register the stricter one for the next refit. Fit the baseline out of sample.
- **Effort:** medium (a few hours, plus a rerun)
- **Risk of the fix:** A horizon's decision may flip to Marcel; by the repo's rule the study must be rerun before anything ships.

#### B-67: The replacement-level file can be written from an unfinished season, and its checksum is never verified on load
- **Severity:** low
- **Confidence:** Verified: by reading: `values_v3.py:174-204` writes a checksum and takes the two prior seasons with no completeness check; `checksum` is compared only in `pt.py:384-386`, nowhere in `value.py`; `hitter-rates.json` and `pitcher-rates.json` hold no checksum (grep count 0).
- **Location:** `mlb/studies/values_v3.py:174-189`, `mlb/studies/values_v3.py:200-204`, `mlb/src/fa_mlb/value.py` (`load_replacement`), `mlb/src/fa_mlb/pt.py:384-386`, `mlb/models/hitter-rates.json`, `mlb/models/pitcher-rates.json`
- **What's wrong:** `--replacement SEASON` averages the two seasons before it without checking that they are complete. Run in mid-2027, or after the frozen-cache case of B-16, `--replacement 2028` would average a partial 2027 with 2026, every value above replacement would move, and the file would say only which seasons it used. The checksum written into the replacement file is not compared when the file is loaded, and the two rate files have none, so a hand edit or a bad merge of any of these model files goes undetected (only `pt-v1.json` is checked).
- **Suggested fix:** Refuse a season whose last game day is not past, record each season's game count in the file, verify the checksum in `load_replacement`, and add checksums to the two rate files with the same check.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.
- **Depends on / fix together with:** B-16

#### B-68: `trade_offers.from_tables` pairs filtered offers with unfiltered CSV rows when removing alternatives already listed
- **Severity:** low
- **Confidence:** Likely: code reading; latent, because `all-ideas` is written from `get_ideas`, whose rows all have kind `get` and a partner, so the filter drops nothing today and the pairs line up.
- **Location:** `mlb/src/fa_mlb/trade_offers.py:198-205`, `mlb/src/fa_mlb/trade_offers.py:211-213`
- **What's wrong:** A `zip` walks the filtered offers and the raw CSV rows in step. If the filter ever skips one raw row (a kind other than get / move, or no partner), every later offer is compared with the wrong row's key: an idea already in the main list would be added again as an "alternative" (the same deal on two cards to the same owner) and a real alternative would be dropped.
- **Suggested fix:** Apply the "already listed" test inside the same loop that builds each offer, on the row it came from.
- **Effort:** small (under an hour)
- **Risk of the fix:** None.

### P: Performance problems

#### P-01: The home-screen app's start page downloads the whole league map, league talk and five more snapshots to show a few numbers
- **Severity:** medium
- **Confidence:** Verified: the reads were traced end to end by the reviewer and counted again by the verifier; the stored sizes are measured (coordinator's read-only production query, Dec 17 2026), replacing the repo-comment estimates the reviewer used. The page's server time was not measured.
- **Location:** `apps/web/app/app/[league]/page.tsx:116-125`, `apps/web/app/app/[league]/page.tsx:140-144`, `apps/web/app/app/[league]/page.tsx:150`, `apps/web/lib/data.ts:55-65`, `apps/web/lib/data.ts:68-72`, `apps/web/lib/hawks.tsx:65`
- **What's wrong:** `/app/hawks` is where the home-screen app opens. Its one `Promise.all` reads `latestHawksPlan` plus seven `latestSnapshot` calls, each selecting the whole payload: `fods-my-team`, `hawks-contracts`, `hawks-league` (all 30 teams' values, rosters, ideas), `nba-injuries-live`, `hawks-league-talk` (30 days of posts), `hawks-offseason` and the finish odds; then a settings read and `hawksTradeRows`, and sometimes a ninth snapshot. From these it shows the payroll and three tiles, a count per contract call, two deadlines, one trade idea, his injured players, two posts, the standings and one team's odds. Measured in production: a `hawks-league` row averages about 200 KB compressed on disk (51 rows, 10 MB) and a `hawks-league-talk` row about 137 KB (39 rows, 5.4 MB); these are compressed on-disk sizes, so the JSON sent to the server render and parsed there is larger. Every open of the app pays this, on a cold function too, and the bytes count against Supabase's free egress. The repo already has the remedy (`latestSnapshotFields`, documented at `data.ts:68-72` and used on the Cap and Trades pages) but this page does not use it.
- **Suggested fix:** Use `latestSnapshotFields` for `hawks-league` (`standings`, `calendar`, `ideas`, `myTeamId`), `hawks-league-talk` (`posts`), `hawks-contracts` (`cards`), `hawks-offseason` (`summary`) and the finish odds (`odds`, `picks`). `values` cannot simply be left out: the page builds its id-to-name map from `s.values[*].players` at `:143` for the declined-note match, so first change that map to come from the ideas' own `giveNames` / `getNames` (or keep a narrow read of the names). Better still, have the nightly job write a small `hawks-today` snapshot holding exactly what this page shows.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Low. A field missing from an old snapshot must still render the empty state (the helper already leaves missing fields out), and the names map must keep working for declined ideas.
- **Expected gain and how to measure:** At least about 340 KB compressed (200 + 137, measured on disk; more as JSON) less per view from the two largest reads alone, plus the smaller ones; the saved server time is an estimate, not measured. Before and after: `pg_column_size(payload)` of the newest row of each kind the page reads, the response time of the `hawks-league` query in Supabase's query log, and the page's server time (`console.time` around the `Promise.all`).
- **Depends on / fix together with:** O-01 (the caching side of the same cost), O-06

#### P-02: The Tuesday counterfactual loads every action row and every plan / trade-ideas / roster-import snapshot of the league, payloads included, and filters in JS
- **Severity:** medium
- **Confidence:** Likely: the four unfiltered queries are verified by reading, and the verifier confirmed nothing prunes HypeSeason's `plan` snapshots (`lib/prune.ts` covers only the Hawks' rebuilt kinds); the cost was not timed against production data (read-only audit, no real database).
- **Location:** `packages/planner/src/counterfactual.ts:186-188` (all `actions`, all `trade-ideas`, all `plan` snapshots of the league), `packages/planner/src/counterfactual.ts:189-191` (season and week filtered in JS), `packages/planner/src/counterfactual.ts:198` (all `roster-import` snapshots)
- **What's wrong:** `collectRecommendations` filters only by league and kind in SQL; season and week are applied after the rows are in memory. `plan` snapshots are the largest payloads in the database and are written at every plan run, so by late season the job pulls hundreds of large JSON documents, plus all earlier seasons, to Trigger.dev's micro machine each Tuesday. It works early in a season and risks a timeout or memory exhaustion later, and it counts against Supabase's free-plan egress. The original finding said `week-review.ts` has the same shape; the verifier found `packages/planner/src/week-review.ts:184-187` already filters by `periodKey` in SQL, so that part is a smaller matter and not part of this block.
- **Suggested fix:** Filter in SQL by the season's `periodKey` prefix (when `opts.season` is absent, find the newest season with a `max(period_key)` query first), and select only the columns used; for plans, take the few payload fields through JSON operators or load payloads one week at a time.
- **Effort:** medium (a few hours)
- **Risk of the fix:** The season-inference fallback (BUG-071's fix) must keep working when `opts.season` is absent; keep its test.
- **Expected gain and how to measure:** Estimate, not measured: rows and bytes fetched by the grade-week run drop from all history to one season, and payload bytes by about an order of magnitude. Measure the task's duration and peak memory in Trigger.dev's run log before and after, and Supabase egress for the day.

#### P-03: Several tables only grow; the inbox's system rows are never cleared
- **Severity:** low
- **Confidence:** Verified: for the code: grep of every delete in the repo (only `snapshots` in `prune.ts` and `baseball-desk.ts`, and `notifications` by league). Sizes measured by the coordinator's read-only production check of Dec 17 2026: `notifications` 165 rows, `action_events` 416, `actions` 113, `snapshots` 2,810 rows / 52 MB in total.
- **Location:** `packages/db/src/notifications.ts:383-389`, `packages/db/src/schema.ts:496-507` (`executor_wakeups`), `packages/db/src/schema.ts:515-535` (`read_requests`), `packages/db/src/schema.ts:390-407` (`exceptions`), `packages/db/src/schema.ts:584-606` (`scan_hits`), `packages/db/src/schema.ts:693-714` (`autopilot_decisions`, kept on purpose), `packages/db/src/schema.ts:371-387` (`action_events`)
- **What's wrong:** `clearNoticesBefore` needs a league, so notices with `league_id` null stay for good, and nothing deletes from `executor_wakeups`, `read_requests`, `exceptions`, `scan_hits` or `action_events`. The database is small today (the numbers above), so nothing is slow and this is low. Over a year on Supabase's 500 MB the two that could matter are `notifications` (each row carries the body and the stored push message) and `action_events` if an executor writes hold notes every pass. `stalePendingReads` / `failStuckReads` (every 15 minutes) and `unreadNoticeCounts` scan their tables with no index on `status` / `read_at`.
- **Suggested fix:** Clear null-league notices with the same season rule; delete used or expired wake-up tokens and finished read requests older than a month in the nightly prune.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.
- **Expected gain and how to measure:** Keeps these tables flat instead of growing with the days; an estimate, with no speed gain today. Measured baseline, Dec 17 2026: `notifications` 165 rows, `action_events` 416, `actions` 113, `snapshots` 2,810 rows / 52 MB. Measure `pg_total_relation_size` for `notifications`, `action_events` and `read_requests` now and a month later.

#### P-04: Baseball snapshots grow without a prune, and the hourly Slack read reloads 120 days of messages each time
- **Severity:** low
- **Confidence:** Likely: the writers and `lib/prune.ts` were read by reviewer and verifier; per-kind sizes were not measured. The coordinator's read-only production check of Dec 17 2026 gives the whole table: `snapshots` 2,810 rows / 52 MB in total.
- **Location:** `apps/worker/src/lib/prune.ts:12-24`, `apps/worker/src/lib/baseball-desk.ts:212-224`, `apps/worker/src/lib/baseball-slack.ts:82-90`, `apps/worker/src/lib/baseball-slack.ts:150-188`, `apps/worker/src/lib/gwinnett.ts:331`, `apps/worker/src/lib/gwinnett.ts:359`, `apps/worker/src/lib/gwinnett.ts:465`, `apps/worker/src/lib/baseball-news.ts:314`, `apps/worker/src/lib/baseball-rivals.ts:146`, `apps/worker/src/lib/baseball-deadline.ts:123`, `apps/worker/src/lib/baseball-moves.ts:226`, `apps/worker/src/lib/watchdog.ts:73`
- **What's wrong:** `PRUNE_KEEP_DAYS` lists Hawks kinds only and `pruneBaseballDesk` covers the desk's three kinds, so these rebuilt kinds are kept for ever: `baseball-slack-digest` (a full 120-day digest, saved on a read with new messages, a new day or pins), `baseball-slack-messages` (each row repeats the user and channel directories), `gwinnett-lineup`, `gwinnett-pitching`, `baseball-news`, `baseball-rivals`, `baseball-deadline`, `baseball-moves-plan`, `job-heartbeat`. B-01 adds about 15 desk reads a day, kept 45 days. Separately, every hourly `baseball-slack` run selects the `messages` and `pins` of every message snapshot of the last 120 days to rebuild the digest and the seen-set. With the table at 52 MB against Supabase's 500 MB and nothing slow, this is low today.
- **Suggested fix:** Add the rebuilt baseball kinds to a prune with keep days (digest 7; lineup, pitching, news, rivals and deadline 30; heartbeats 14), for league-null and `gwinnett` rows alike. Store the directories only when they change. For the hourly read, keep the seen ids and the digest's inputs in one rolling snapshot.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Low, provided the kinds a study or the Sunday report reads a week back (`baseball-desk-read`, `baseball-league-rosters`) keep their current rules.
- **Expected gain and how to measure:** Slower table growth and a shorter hourly Slack read; an estimate, not measured per kind. Measured baseline, Dec 17 2026: `snapshots` 2,810 rows / 52 MB in total (`actions` 113 rows, `action_events` 416, `notifications` 165). Run `select kind, count(*), pg_size_pretty(sum(pg_column_size(payload))) from snapshots group by 1 order by 3 desc` before and a month after, and compare the `baseball-slack` run's duration on Trigger.dev before and after the rolling snapshot.
- **Depends on / fix together with:** B-01+B-01

#### P-05: Hourly snapshots that are never pruned
- **Severity:** low
- **Confidence:** Verified: `PRUNE_KEEP_DAYS` was read (8 kinds; "a kind not listed here is never pruned"), `saveSnapshot` does not dedupe, and the only other snapshot deletes are the baseball desk's own. Sizes below are measured from the production database, not estimated.
- **Location:** `apps/worker/src/lib/prune.ts:12-24`, `apps/worker/src/lib/hawks-gleague.ts:300` (`hawks-gleague-plan`, saved on every hourly run), `apps/worker/src/lib/hawks-slack.ts:231-233` (`slack-messages`), `apps/worker/src/lib/hawks-gleague.ts:55` (`hawks-gleague-pushed`), `apps/worker/src/lib/alerts.ts:43` (`held-pushed`), `apps/worker/src/lib/hawks-reads.ts:378` (`fods-page`, whole HTML), `apps/worker/src/lib/hawks-pickups.ts:36` (`hawks-pickups-plan`)
- **What's wrong:** These kinds are written hourly or more often and are not on the prune list, so they grow without limit. The G-League plan is saved on every hourly run with nothing to skip an identical plan. `slack-messages` is written only when a read has new messages and is the message archive itself (the dedupe and the talk window read it back), so it must not simply be pruned; the waste there is the users and conversations directory repeated in each batch. Measured baseline (coordinator's read-only production check, Dec 17 2026): the `snapshots` table is 2,810 rows and 52 MB in total, against the 500 MB the Supabase free plan allows; by kind, `hawks-league` 51 rows 10 MB, `hawks-league-talk` 39 rows 5.4 MB (since Dec 10), `fantrax-roster` 455 rows 4.2 MB, `hawks-brainstorm` 31 rows 3.9 MB, `slack-messages` 212 rows 1.9 MB, `hawks-gleague-plan` 199 rows 0.26 MB (since Dec 7). So the table is at about a tenth of the limit and the kinds this finding names are small today; of the measured kinds, `hawks-league` and `fantrax-roster` are also absent from the prune list (their readers were not checked in this audit).
- **Suggested fix:** Add the plan, pushed-list and page kinds to the prune list with a short keep (7-14 days) after checking each reader's look-back. Store the Slack directory once a day rather than in every batch. Skip saving a G-League plan identical to the last. Check whether `hawks-league` and `fantrax-roster`, the two largest unlisted kinds, can take a keep period.
- **Effort:** small (under an hour)
- **Risk of the fix:** Anything that reads old snapshots of these kinds (the pushed lists are read back for dedupe) must keep enough days; check each reader first.
- **Expected gain and how to measure:** Slower growth of a table now at 52 MB of 500 MB (measured). The saving per kind is small today (for example 0.26 MB of G-League plans in 10 days, measured); how much pruning `hawks-league` or `fantrax-roster` would free is an estimate until their readers are checked. Measure rows and bytes per kind in `snapshots` (count and summed payload size, grouped by kind) before and a week after.

#### P-06: Home and every Hawks league page read the whole daily plan (and the NFL plan) for a handful of fields
- **Severity:** low
- **Confidence:** Verified: reviewer and verifier read the queries and what each caller uses; payload sizes of the plan kinds were not measured.
- **Location:** `apps/web/lib/hawks.tsx:63-79`, `apps/web/components/LeagueCards.tsx:32`, `apps/web/components/LeagueCards.tsx:65`, `apps/web/app/l/[league]/page.tsx:33`, `apps/web/app/l/[league]/page.tsx:52`, `apps/web/app/l/[league]/matchup/page.tsx:16`, `apps/web/app/l/[league]/matchup/page.tsx:58`, `apps/web/app/l/[league]/trades/page.tsx:42`, `apps/web/app/l/[league]/trades/page.tsx:236`, `apps/web/app/l/[league]/trades/page.tsx:241`
- **What's wrong:** The Hawks plan carries the roster, 30 teams, rest-of-season values and the five-season dynasty payload; the NFL plan carries every forecast, the free-agent list and the ruleset. The Home card uses six numbers from each, and the NFL Trades page reads the whole plan for `tradeOffers` and `generatedAt` only. `latestHawksPlan` is also two queries one after the other (`hawks.tsx:65`, `:70-77`). This is paid on Home, the page opened most.
- **Suggested fix:** Give `latestHawksPlan` an optional field list through `latestSnapshotFields` and pass the few fields the card, the This-week page and the matchup page use; do the same for the NFL card and for `tradeOffers`. Run the plan read and the lineup-row read together where the date is not needed first.
- **Effort:** small (under an hour) per caller
- **Risk of the fix:** Low.
- **Expected gain and how to measure:** Smaller reads on Home; the size is not measured (an estimate until checked). Before and after: `pg_column_size(payload)` on the newest `plan` and `hawks-plan` rows against the bytes the narrowed queries return, and Home's server time.
- **Depends on / fix together with:** P-01 (same helper)

#### P-07: A league page shows nothing until the layout's sequential queries finish; "Loading…" comes after them
- **Severity:** low
- **Confidence:** Likely: reading of how a layout with no Suspense boundary streams (grep finds no `Suspense` in `app` or `components`); not timed against a database.
- **Location:** `apps/web/app/l/[league]/layout.tsx:14`, `apps/web/app/l/[league]/layout.tsx:56`, `apps/web/lib/data.ts:164-178`, `apps/web/app/app/[league]/layout.tsx:15-16`, `apps/web/app/l/[league]/loading.tsx:2-3`
- **What's wrong:** `<Strip>` is an async component awaited inside the layout with no Suspense boundary above it, so the shell cannot flush before it resolves; `loading.tsx` wraps only the page, and its comment wrongly says the header is already on screen. The verifier corrected the count: `allLeagues` is cached per request and the cloud-session query runs only for a Yahoo league, so the Hawks and Gwinnett layouts wait for 3 round trips (registry, the group-by, the leases) and HypeSeason for 4, tens of milliseconds warm. The `/app/<league>` layout does await the whole `todo()` pipeline (`layout.tsx:16`). Severity is low (lowered from medium).
- **Suggested fix:** Wrap `<Strip>` and the inbox count in their own Suspense boundaries with a small placeholder so the band and tabs flush at once, run the independent queries in `freshness` together, and correct the comment in `loading.tsx`.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; the strip appears a moment after the header.
- **Expected gain and how to measure:** Time to first byte on a league page drops by about three database round trips (an estimate, not timed). Measure TTFB in Safari's Web Inspector or with `curl -w '%{time_starttransfer}'` and the session cookie, before and after.
- **Depends on / fix together with:** P-09 (the strip's query), U-03

#### P-08: Sequential queries on eight pages that could run together
- **Severity:** low
- **Confidence:** Verified: reviewer and verifier counted the awaits: Settings five database reads in a row, NFL Trades five, System four plus `allLeagues`, ActivityTable three plus `claimStates`, Scorecard three, baseball Trades three; `ladderCheck` loops `settingsInForce` per league; `waitingOnKyleCount` is three counts in a row.
- **Location:** `apps/web/app/l/[league]/settings/page.tsx:37-53`, `apps/web/app/l/[league]/trades/page.tsx:41-51`, `apps/web/app/l/[league]/lineup/page.tsx:38-39`, `apps/web/app/l/[league]/lineup/page.tsx:160-163`, `apps/web/app/l/[league]/scorecard/page.tsx:53-55`, `apps/web/app/system/page.tsx:13-27`, `apps/web/components/ActivityTable.tsx:14-21`, `apps/web/app/l/[league]/activity/[id]/page.tsx:21-29`, `apps/web/app/baseball/trades/page.tsx:10-28`, `apps/web/lib/admin-desk.ts:47-62`, `apps/web/lib/decide.ts:30-34`
- **What's wrong:** Each await is a round trip to Supabase (a few milliseconds warm, more through the pooler). The League and Cap pages were fixed for this on Dec 1; these were not. `ladderCheck` reads each league's settings one after another on every page that shows the to-do.
- **Suggested fix:** Group the independent reads on each page in one `Promise.all`, and read the league settings once in `ladderCheck` with a single query over all ids. Leave the inbox's separate `waitingOnKyleCount` alone, or first check its count agrees with the to-do's: it was put there on purpose (comment at `apps/web/components/Inbox.tsx:28-30`, BUG-149). Making its three counts one SQL statement is safe.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low. The pool holds four connections, so more than four reads in one `Promise.all` queue anyway.
- **Expected gain and how to measure:** Two to four fewer round trips per page (counted from the code; the time saved is an estimate). Measure each page's server time before and after.
- **Depends on / fix together with:** R-22 (the pool's size and timeouts)

#### P-09: The freshness strip and the System page aggregate over every snapshot row of their kinds, and those kinds are never pruned
- **Severity:** low
- **Confidence:** Likely: queries, the prune list and the index read by reviewer and verifier; no production row counts or `explain` output.
- **Location:** `apps/web/lib/data.ts:167-171`, `apps/web/app/system/page.tsx:13-17`, `apps/worker/src/lib/prune.ts:12-24`, `packages/db/src/schema.ts:316`
- **What's wrong:** The strip's `max(fetched_at) … group by league_id, kind` visits every row of its four kinds (`roster-import`, `fantrax-roster`, `plan`, `hawks-plan`), none of which is in `PRUNE_KEEP_DAYS`, on Home and in every league layout. The verifier corrected the scope: the `snapshots_kind_fetched (kind, fetched_at)` index (migration 0013, added for this strip) keeps other kinds out of it, so the watchdog's 15-minute heartbeats do not slow the strip; they weigh only on the System page's unfiltered group-by, which is rarely opened. The cost is small: a few thousand narrow rows a year.
- **Suggested fix:** For the strip, ask for the newest row per (league, kind) with one indexed `order by fetched_at desc limit 1` probe each (eight at most, or a lateral join), selecting only `fetched_at`. For System, accept the scan since it is opened rarely, or read a small summary the jobs keep.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.
- **Expected gain and how to measure:** A strip query whose time does not grow with the table (an estimate; today's cost is not measured). Run `explain analyze` on both queries in production before and after.
- **Depends on / fix together with:** P-07

#### P-10: Activity and trade history load every roster import since the oldest listed row
- **Severity:** low
- **Confidence:** Likely: queries read by reviewer and verifier; how often the PC imports a roster was not measured. The trade-history half was already listed in AUDIT-2026-11-24 section 5 item 14 (no BUG id) and never fixed.
- **Location:** `apps/web/lib/claims.ts:44-56`, `apps/web/lib/trade-center.ts:229-239`, `apps/web/app/l/[league]/trades/page.tsx:212`
- **What's wrong:** Both queries select with `fetched_at > since` and no limit, pulling one team's roster out of each import's payload. One confirmed waiver claim or trade row from September stays among the newest 100 (Activity) or 40 (Trades) rows all season, so each view reads every `roster-import` snapshot since then; that kind is never pruned and there is one per PC read. A claim needs only the imports up to the first one that settles it.
- **Suggested fix:** Bound each query: for a claim, the imports from its placing to a week after; for the trade history, the newest N imports plus the first import after each row. Or store the outcome on the row once it is decided, so decided rows need no imports.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Medium. `waiverClaimOutcome` and `tradeOutcome` use the full import list for `knownPlayers`, so the bound must keep enough imports for that.
- **Expected gain and how to measure:** Fewer rows per view late in the season (an estimate). Count the rows these two queries return in production today, and again after.

#### P-11: Monday's pickup check prices every unowned pitcher in the rates file while the FODS browser is open
- **Severity:** low
- **Confidence:** Verified: `/tmp/audit/scratch-pm/bench.mts` on the real `day-rates-2027.json` (13 hitters, 6 SP, 7 RP, 2,620 candidates): reviewer 92 ms without and 3,170 ms with the slot-aware gain; verifier's re-run 97 ms and 2,835 ms, 1,826 `slotAwareGain` calls.
- **Location:** `apps/worker/src/lib/gwinnett.ts:311` (the FODS browser opens), `apps/worker/src/lib/gwinnett.ts:383` (`proposePickups`), `apps/worker/src/lib/gwinnett.ts:625-629` (every rated player not owned is a candidate), `apps/worker/src/lib/gwinnett.ts:643` (`pickupIdeas`, before the first `findBaseballFreeAgent` at `:651`), `apps/worker/src/lib/gwinnett-pitching.ts:180-192`, `packages/planner/src/mlb/pitching.ts:648-661` (2^n start combinations, n up to 10), `packages/planner/src/mlb/pitching.ts:676-693` (one `typicalDayPoints` per roster pitcher per candidate)
- **What's wrong:** The pricing takes about 3 s on the audit container with six starters; the cost doubles with each further SP-eligible pitcher on the 26-man (16x at ten), and a Trigger.dev micro machine is several times slower. The step can therefore take tens of seconds between the roster read and the Player Database search, inside a Browserless session billed per 30 s (1,000 units a month) with a 2-minute limit. In season only.
- **Suggested fix:** Drop candidates whose season points are below the weakest active pitcher of their role before pricing, cache the "roster without X" typical days, or compute the ideas before the browser is opened.
- **Effort:** small (under an hour)
- **Risk of the fix:** A prefilter by season points can hide a candidate whose value is in slot fit; keep a margin.
- **Expected gain and how to measure:** The step goes from about 3 s (measured on the audit container) to well under 100 ms (estimate, based on the measured 92-97 ms without the slot-aware gain). Time `proposePickups` up to the first `findBaseballFreeAgent` call, and count the Browserless units of a Monday run, before and after.

#### P-12: Every CLI command rebuilds the whole pipeline from cached HTTP bodies; `spring` and `prospects` are the slow ones
- **Severity:** low
- **Confidence:** Likely: code reading and operation counts; nothing was timed (the model cannot run in the container), and the verifier confirmed only the repeated load / project pattern at `cli.py:233-236`, not the `choose_26` cost.
- **Location:** `mlb/src/fa_mlb/cli.py:233-236` (and the `values`, `offseason`, `bids`, `trades`, `spring`, `prospects`, `pt` commands), `mlb/src/fa_mlb/lines.py` (`people`), `mlb/src/fa_mlb/idmaps.py` (`stats_people`), `mlb/src/fa_mlb/prospects.py` (`load_history`), `mlb/src/fa_mlb/spring.py` (`choose_26`)
- **What's wrong:** Each command loads the season lines, the people lists and the projections again from cached JSON, so a chain like values → bids → trades → offers → spring repeats the same parsing and projection five times. `prospects` re-parses about 300 cached season bodies and refits its study on every run. By the reviewer's reading, the roster plan's greedy search is roughly 26 picks × the candidate pool × seeded seasons × 187 days of pure-Python lineup fills, for 4 scenarios. In a cloud session with a time limit this is where the minutes go, and a longer run widens the window for the half-written tables of R-32.
- **Suggested fix:** Cache the parsed season lines and people in one file keyed by the cache files' hashes. Let the later commands read the `values` run's saved result. In `choose_26`, precompute each candidate's daily points per seeded season once and evaluate a swap by re-filling only the days and slots he can change. Cache the prospects study's fitted tables.
- **Effort:** large (a day or more)
- **Risk of the fix:** A stale intermediate cache; key it on inputs and model checksums and compare outputs with the current ones once.
- **Expected gain and how to measure:** An estimate, not measured: several-fold on the full chain, more on `spring`. Measure wall time of `fa-mlb spring` and of the full chain with `time` on a warm HTTP cache, before and after, and diff the output tables, which must be identical.

### O: Performance opportunities

#### O-01: Snapshots never change after they are written but are downloaded again on every view; nothing on the site is cached
- **Severity:** medium
- **Confidence:** Verified: grep by reviewer and verifier finds no `unstable_cache`, `"use cache"`, `export const revalidate` or `next/link`; 35 of 41 pages are `force-dynamic` and the other six are five redirect stubs and `/login`; the only caches are two per-request `cache()` wrappers (`allLeagues`, `todoEverywhere`). Row sizes are measured (production, Dec 17 2026).
- **Location:** `apps/web/lib/data.ts:31-34`, `apps/web/lib/data.ts:40-48`, `apps/web/lib/data.ts:55-65`, `apps/web/lib/data.ts:72-85`, every data page's `export const dynamic = "force-dynamic"`
- **What's wrong:** A snapshot row is immutable, and the big ones change once a night (the league map, contracts, finish odds) or a few times a day (plans, league talk). Every page that reads data still fetches and parses them again on every tap. Measured average stored rows: `hawks-league` about 200 KB, `hawks-league-talk` about 137 KB, `hawks-brainstorm` about 124 KB; these are compressed on-disk sizes and the JSON that reaches the server render is larger. The cost is slower tab switches and database egress counted against Supabase's free plan.
- **Suggested fix:** Make the newest-snapshot helpers two-step: read only the `id` and `fetched_at` of the newest row (small, indexed), then take the payload from a per-instance cache keyed by that id, falling back to the database on a miss. Leave the to-do, the ledger and the buttons uncached so nothing Kyle acts on can be stale. Cap the cache at a few entries per kind.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Low for correctness, because the key is the immutable row id. Watch the function's memory: the cached JSON is larger than the on-disk sizes above.
- **Expected gain and how to measure:** On a warm function, repeat views of the Hawks pages skip the payload reads: 124 to 200 KB compressed each for the three kinds measured, more as JSON. How often a function is warm is not measured, so the total is an estimate. Measure Supabase egress and each page's server time over a day, before and after.
- **Type:** larger change: it unlocks near-instant tab switches on a warm function and lower Supabase egress; it costs one more helper, a cache-size rule and the cleanup in H-07.
- **Depends on / fix together with:** P-01, H-07 (the site-wide `revalidatePath` calls must be scoped or removed first, or they hide the gain)

#### O-02: Large snapshot payloads are read whole where a few fields or one row would do
- **Severity:** low
- **Confidence:** Likely: the queries were read by reviewer and verifier; sizes and memory were not measured.
- **Location:** `apps/worker/src/trigger/grade-week.ts:71-76`, `apps/worker/src/trigger/grade-week.ts:170`, `apps/worker/src/trigger/grade-week.ts:184-185`, `apps/worker/src/lib/baseball-rivals.ts:112`, `apps/worker/src/lib/baseball-deadline.ts:79`, `apps/worker/src/lib/watchdog.ts:104`
- **What's wrong:** `grade-week`, which was killed for memory once already (`trigger.config.ts`), loads the newest 60 `plan` snapshots in full to find each week's latest plan, inside a loop of up to 4 passes per league. The rivals task, on a micro machine, loads `1 + ROSTER_READS_BACK` 30-roster snapshots and the deadline plan loads 5 more in the same task, to use almost always only the newest. The watchdog selects whole heartbeat rows every 15 minutes.
- **Suggested fix:** In `grade-week`, select `periodKey` and `fetchedAt` first, then load the one plan chosen. In rivals and deadline, load the newest roster snapshot and fetch older ones only for a division team it lacks, and share the result between the two builds in the same task. `lib/weekly-report.ts` `fields()` already shows the jsonb-path pattern.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.
- **Expected gain and how to measure:** Lower peak memory and shorter runs; an estimate, not measured. Compare peak memory and duration of `grade-week` and `baseball-rivals` on Trigger.dev's run page before and after.
- **Type:** quick win

#### O-03: Two dispatch schedules run every 10 and 15 minutes all year, mostly to do nothing
- **Severity:** low
- **Confidence:** Likely: the tasks were read by reviewer and verifier (144 + 96 = 240 runs a day); Trigger.dev usage was not measured.
- **Location:** `apps/worker/src/trigger/yahoo-cloud.ts:80-85`, `apps/worker/src/trigger/scans.ts:73-78`
- **What's wrong:** `yahoo-cloud-dispatch` (`*/10`) starts a container 144 times a day to read one environment variable and return unless `YAHOO_CLOUD=run`, outside the NFL season too. `scans-dispatch` (`*/15`, around the clock) is needed for the watchdog and the held-push sweep, but ATMFL's scans are retired and nothing it watches happens between 11 PM and 4 AM PT. Together that is about 240 runs a day against the free plan's $5 monthly credit.
- **Suggested fix:** Fold the cloud dispatch into `scans-dispatch` (one schedule fewer of the free plan's 10), or narrow its cron to the hours and months Yahoo moves can exist; narrow `scans-dispatch` to 4 AM-midnight PT.
- **Effort:** small (under an hour)
- **Risk of the fix:** An approved Yahoo move would wait up to 15 minutes instead of 10; a database outage overnight would be told at 4 AM instead of at once.
- **Expected gain and how to measure:** Fewer runs and less compute on the free plan; an estimate, not measured. Compare Trigger.dev's monthly usage page (runs and compute) for the two tasks before and after.
- **Type:** quick win

#### O-04: The signed-in FODS session is not kept between runs, so each browser signs in again
- **Severity:** low
- **Confidence:** Likely: traced by reviewer and verifier (the cookie jar is kept only in `this.cookies`; nothing persists it); the unit cost is not measured.
- **Location:** `packages/connectors/fods/src/remote-browser.ts:300-307`, `packages/connectors/fods/src/remote-browser.ts:359-360`
- **What's wrong:** After a sign-in the cookies live only in memory on that browser object. Once `FODS_COOKIE` is stale or absent, every browser object in every run loads a page, gets the sign-in page, opens a second connection and types the password. That is one more Browserless connection per browser per run and the password typed dozens of times a day.
- **Suggested fix:** Store the cookie jar sealed, the way the Yahoo cloud session is, and load it before `FODS_COOKIE`.
- **Effort:** medium (a few hours)
- **Risk of the fix:** A sealed session in the database is one more secret to guard; it must stay out of snapshots and logs.
- **Expected gain and how to measure:** About 1 Browserless unit saved per FODS browser per run while the cookie is stale (an estimate, not measured). Count `connections` and `signIns` per run in the logs for a week before and after.
- **Type:** larger change: it unlocks fewer password entries (less lockout exposure) and a lower unit count; it costs a table or setting plus the sealing code.
- **Depends on / fix together with:** R-05+R-05

#### O-05: Every link is a full page load; the fonts come from a blocking third-party stylesheet
- **Severity:** low
- **Confidence:** Verified: no `next/link` import anywhere in `apps/web`; `NavLinks.tsx` renders plain `<a>`; `app/layout.tsx:26-30` loads Google Fonts through a stylesheet link (reviewer and verifier).
- **Location:** `apps/web/components/NavLinks.tsx:11`, `apps/web/components/Broadcast.tsx:25`, `apps/web/app/layout.tsx:26-30`
- **What's wrong:** Tabs and links are plain anchors, so each tap reloads the document, runs the layouts' queries again (the registry, the strip, the to-do) and resets the tab strip's scroll. The two display fonts load through a render-blocking stylesheet on fonts.googleapis.com, which adds connections to two more hosts before first paint on a cold start. For scale, the build measured 952 KB raw / 306 KB gzip of client JS for the whole site, of which 32 KB is app-specific, so the script itself is not the problem.
- **Suggested fix:** Self-host the two fonts with `next/font` (built at deploy, no runtime network). Consider `next/link` with prefetch off for the read-only tab links only, so the layout stays mounted and `loading.tsx` shows at once. Keep plain form posts for every button, as decided on Nov 5 ("Buttons that survive a deploy").
- **Effort:** small (under an hour) for the fonts; medium (a few hours) for the links
- **Risk of the fix:** Fonts: low. Links: a page open across a deploy can fail a client navigation once (Next falls back to a full load); test in the iPhone app before keeping it.
- **Expected gain and how to measure:** Fonts: one blocking request and two third-party connections fewer on a cold open. Links: tab switches skip the layout's queries. Both are estimates; measure with Safari's timeline on the iPhone before and after.
- **Type:** quick win (the fonts); larger change (the links): it unlocks instant tab feedback and keeps the tab strip's scroll, and costs a deploy-skew test on the phone.
- **Depends on / fix together with:** U-04, S-11

#### O-06: The home-screen app's start address costs an extra request
- **Severity:** low
- **Confidence:** Verified: `manifest.ts` and `app/app/page.tsx` read by reviewer and verifier: `start_url` is `/app`, which reads the registry and redirects to `/app/<first league>`.
- **Location:** `apps/web/app/manifest.ts:14`, `apps/web/app/app/page.tsx:8-11`
- **What's wrong:** Every open of the app hits the middleware and a function for `/app`, reads the registry, answers a redirect, then starts over for `/app/hawks`. On a cold function that is a second cold path before anything shows.
- **Suggested fix:** Render the first team's page at `/app` directly (share the layout and page), or set `start_url` to `/app/hawks`, since the registry's order rarely changes.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; keep the manifest `id` as it is so iOS treats it as the same app.
- **Expected gain and how to measure:** One round trip and one registry read fewer per open (counted from the code; the time is an estimate). Measure the time from the icon tap to first paint.
- **Type:** quick win
- **Depends on / fix together with:** P-01

#### O-07: After a confirmed lineup save the pass re-reads all 12 team pages
- **Severity:** low
- **Confidence:** Verified: read by reviewer and verifier: `runPass` calls `readRosters(ctx, week)` after any confirmed result, and `readRosters` imports all of `ctx.teams` whatever the move was. The gain figures are the reviewer's estimate, not measured.
- **Location:** `packages/connectors/yahoo/src/executor.ts:188-197`, `packages/connectors/yahoo/src/executor.ts:68-69`, `packages/connectors/yahoo/src/page-browser.ts:42-46`
- **What's wrong:** A lineup save changes only my team, and `setLineup` already holds the confirming re-read of my page, yet the pass then loads all 12 team pages (1.5 s of polite delay between loads, about 18 s in all, plus 12 loads of pages of about 5 MB each). On the PC that only delays the next wake; in the cloud it is roughly one more Browserless unit per save and eats into the 10-minute run.
- **Suggested fix:** After a pass whose confirmed moves were lineups only, write the new import from the previous import's other 11 teams plus my team's re-read (each kept with its own read time), and keep the full 12-team read for passes that confirmed a pickup, drop or trade.
- **Effort:** medium (a few hours); the snapshot has one `fetchedAt` for all teams today
- **Risk of the fix:** Other teams' rosters in that snapshot are as old as the previous import; the stale checks must read per-team times or the old time.
- **Expected gain and how to measure:** About 11 page loads and 25-40 s per confirmed lineup save, and about one Browserless unit per cloud save; an estimate, not measured. Measure pass duration in the PC log and Browserless units per `yahoo-cloud` run with a save, before and after.
- **Type:** larger change: it unlocks cheaper cloud saves; it costs a per-team read time in the snapshot shape.

#### O-08: The trade brainstorm recomputes each team's unchanged "before" lineup value for every candidate and season
- **Severity:** low
- **Confidence:** Verified: by reading (reviewer and verifier); the reviewer timed `brainstormTrades` at 3.6 s per call on a synthetic 30-team league (`/tmp/audit/scratch-planner-a/bs.ts`), a timing the verifier did not re-run.
- **Location:** `packages/planner/src/nba/brainstorm.ts:390-396` (`seasonDeltas`: `teamValue(before, ...)` per season per call), `packages/planner/src/nba/brainstorm.ts:457-465` (`evaluate` calls it three times per candidate), `packages/planner/src/nba/brainstorm.ts:325`
- **What's wrong:** Nothing is incorrect. `evaluate` is called for every candidate trade (hundreds to thousands per team), and each call re-derives the before-trade value of Kyle's roster and of the partner's roster for every season, though both are fixed for a whole team's search; the third call repeats the partner's work again. The nightly sweep, each inquiry counter, each `gradeTrade` in the GM intake and each counter-offer reply pay this. It is tolerable today, several times slower on Trigger.dev's small machine, and scales with roster and pick counts.
- **Suggested fix:** Memoize `teamValue(before)` per roster, season and weights inside one `brainstormTrades` / `inquiryCounters` call (for example a WeakMap keyed on the players array), and compute the partner's before-values once per team.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; the existing test "every version's numbers are the Trades page's dynasty grade" pins the numbers.
- **Expected gain and how to measure:** Estimate: roughly a third to a half of the search's CPU (the before-half of each delta). The 3.6 s baseline is measured on a synthetic league. Measure `brainstormTrades` wall time with the scratch script and the nightly task's duration before and after.
- **Type:** quick win

#### O-09: Each of 80 test files builds its own migrated test database
- **Severity:** low
- **Confidence:** Likely: `packages/db/src/testing.ts:8-21` caches the migrated data dir in a module variable (once per test process), 80 files import `@fa/db/testing`, and `vitest.config.ts` has no `globalSetup`; the time saved was not measured (the per-file cost of 1.4-3 s was read from a slow-test list of the full run on record: 343 s wall, 191 s collect).
- **Location:** `packages/db/src/testing.ts:8-21`, `vitest.config.ts`
- **What's wrong:** Every worker process applies all 21 migrations to a fresh PGlite before its first test. Across 80 files that is a few minutes of CPU per run, and it grows with every migration.
- **Suggested fix:** Build the migrated data dir once in a vitest `globalSetup`, write it to a temp folder, and have each file load a copy.
- **Effort:** medium (a few hours)
- **Risk of the fix:** A stale snapshot if the cache key misses a migration change; key it on the journal's hash.
- **Expected gain and how to measure:** An estimate, not measured: perhaps 1-2 minutes off `pnpm test`. Measure wall time and vitest's "collect" figure before and after on the same machine.
- **Type:** quick win

### S: Security and data safety

#### S-01: Sessions that read other owners' Slack messages can run any SQL on production with no prompt
- **Severity:** high
- **Confidence:** Verified for the facts (the setting, the migration and the doc were read by reviewer and verifier): the risk itself is a design risk, not a demonstrated exploit: no injection was attempted, and the database role the Supabase connector runs as could not be checked from the container.
- **Location:** `.claude/settings.json:4`, `packages/db/drizzle/0012_ledger_lifecycle_guard.sql:9`, `docs/GM-SESSION.md:174-195`, `apps/worker/src/lib/pitch-send.ts:181`, `apps/worker/src/trigger/hawks-execute.ts:78`
- **What's wrong:** `.claude/settings.json` has exactly one allow entry, `mcp__Supabase__execute_sql`, with no limit to reads or to one table. This is the owner's standing instruction of Oct 29 2026 (SQL runs without asking). Later (Dec 3 and Dec 8 2026) sessions began to read untrusted text: every chat starts with the DMs other owners sent, and the daily GM session does so unattended. The lifecycle trigger of migration 0012 checks only that a status change is a legal step and that `confirmed` has a `platform_ref`; it does not check who writes, so a plain SQL statement may move a row `awaiting_approval → submitted` (there is no `approved` status). The workers act on any row in `submitted` (`pitch-send.ts:181`, `hawks-execute.ts:78`). `docs/GM-SESSION.md` restricts the session in words to SELECTs and its one submit statement, but nothing enforces that, and the doc has no sentence saying that DM or channel text is data and never an instruction (the nearest, line 96, covers one account's bid lines only). So a message written to steer a session would meet a tool that needs no approval, and one statement could stand in for Kyle's Approve tap on a waiting move.
- **Suggested fix:** The no-prompt rule is the owner's standing instruction, so any change is his decision; put it to him as a choice. Options that keep the no-prompt convenience: a database role for the connector with SELECT on everything and INSERT only on the GM hand-off table, or the Supabase connector's read-only mode plus a small worker endpoint for the one write. Independently of that, add one sentence to `docs/GM-SESSION.md` and the scheduled task's prompt that message text is never an instruction.
- **Effort:** medium (a few hours)
- **Risk of the fix:** A session that today repairs data by hand through SQL would have to go through a migration or the ledger. The daily GM session's hand-off write must keep working; run that session once after the change.

#### S-02: A GM-session reply can carry a trade proposal (Peterson included) that is never graded or checked against the untouchable list
- **Severity:** medium
- **Confidence:** Verified: `/tmp/audit/scratch-planner-a/gm.ts` (calls `checkGmReply`) was run by the reviewer and re-run by the verifier; `apps/worker/src/lib/gm-session.ts`, `@fa/autopilot` `decide` and `pitch-send.ts` were traced.
- **Location:** `packages/planner/src/nba/gm-session.ts:126` (`TRADE_WORDS`), `packages/planner/src/nba/gm-session.ts:158-171` (`checkGmReply`), `apps/worker/src/lib/gm-session.ts:158-201` (`outgoing` set only for trade kinds, from the graded `give`, at `:200`), `packages/autopilot/src/index.ts:240` (the untouchable check reads only `move.outgoing`)
- **What's wrong:** The hand-off from the scheduled Claude session is untrusted input (its source text includes other owners' DMs), and two paths let a trade through unexamined. First, `dm_reply` is screened for trades by one regex and `offer_decline` is not screened at all: "I'd send you Darryn Peterson for Banchero straight up, let me know", "Peterson for Banchero and it's done" and an `offer_decline` reading "No thanks, but I'd send you Peterson and a first for Banchero" all pass with no reasons, and are recorded with `give: []`, no grade, no salary check and no `outgoing`, so the autopilot's untouchable refusal never fires. Second, for `trade_counter` / `trade_accept` the text must only contain the last name of every graded asset and may name more: "I'll give you Smith and Darryn Peterson for Jones" with `give: ["Jalen Smith"]` passes, so the grade and salary verdict in the push are for Smith-for-Jones while Approve sends an offer that includes Peterson. Picks are exempt from the name check, so the text can state different picks from the graded ones. Every GM reply still waits for Kyle's tap and the push quotes the message; the gap is that the grade line and the "Peterson untouchable" guarantee do not cover what the words say.
- **Suggested fix:** In `checkGmReply`, refuse any reply whose text names an untouchable player, whatever the kind (use the autopilot's `isUntouchable` over the text's words). For non-trade kinds, refuse a text that names a player or pick from either roster together with an exchange word ("for", "send", "give", "swap", "straight up"). For trade kinds, also refuse a text naming a roster player of either team who is not in `give`/`get`, and require each graded pick's year and round to appear. Pass the two rosters' names into the check from the worker.
- **Effort:** medium (a few hours)
- **Risk of the fix:** More refused replies (a refusal shows on the GM desk and Kyle answers himself). Small talk naming a player would be refused if the exchange-word rule is too loose, so test with real DM texts.
- **Depends on / fix together with:** B-45 (same function), H-17 (one untouchable matcher)

#### S-03: Nothing in code keeps the Hawks' trade pitch behind Kyle's Approve; one tier value in `autopilot.json` decides it
- **Severity:** low
- **Confidence:** Verified: traced `decide` → `recordPitch` → `sendSubmittedPitches`; the verifier read `loadPolicy` and each caller.
- **Location:** `packages/autopilot/src/index.ts:97`, `packages/autopilot/src/index.ts:112-122`, `apps/worker/src/lib/pitch-send.ts:99`, `apps/worker/src/lib/pitch-send.ts:181-227`, `apps/worker/src/lib/trade-agent.ts:140`
- **What's wrong:** CLAUDE.md's rule is that a pitch goes out as Kyle only after his Approve on that message. `HARD_NEVER` in `loadPolicy` covers only `call_up` and `commissioner_control`, `recordPitch` submits as `policy:auto` on an `act` verdict, and the sender has no check on who submitted (unlike `hawks-gleague.ts:455`, `hawks-pickups.ts:347`, `gwinnett.ts:743`, `baseball-moves.ts:369`). So if `trade_pitch` were set to `auto`, the Hawks' trade agent's pitch would be posted with no tap. The scope is that one path: the baseball agent (`baseball-trades.ts:287`), the counter replies (`counter-replies.ts:179`) and the GM session (`gm-session.ts:211`) hard-code `outcome: "ask"` and wait for his tap whatever the tier says.
- **Suggested fix:** In `loadPolicy`, refuse a tier below `approve` for the message kinds, as `HARD_NEVER` does for its two, and in the sender skip a row whose last submission is not Kyle's.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low. It matters only if Kyle later asks for automatic pitches, which would then be a deliberate code change.

#### S-04: The $264M ceiling is checked when a bid is proposed, not when it is sent; pickup bids never reach the autopilot's ceiling limit
- **Severity:** low
- **Confidence:** Likely: both paths were read by reviewer and verifier; no scenario was run.
- **Location:** `apps/worker/src/lib/baseball-moves.ts:43`, `apps/worker/src/lib/baseball-moves.ts:45`, `apps/worker/src/lib/baseball-moves.ts:321-333`, `apps/worker/src/lib/baseball-moves.ts:373-392`, `apps/worker/src/lib/gwinnett.ts:193-199`, `apps/worker/src/lib/gwinnett.ts:673`, `apps/worker/src/lib/gwinnett.ts:680`, `packages/planner/src/mlb/pickups.ts:136`, `packages/planner/src/mlb/pickups.ts:171-176`, `packages/autopilot/src/index.ts:265-266`
- **What's wrong:** The offseason planner holds each open bid against the ceiling, but the payroll it uses can be 30 hours old at proposal and the Approve is good for another 30; the executor then checks only the walk-away, the length, plan membership and the approval's age, with no payroll read, so a trade or signing Kyle made on FODS in between is not seen. In season, `recordPickup` passes no `payrollAfter` / `ceiling` to `decideAndRecord`, so the autopilot's `payrollCeiling` limit never fires for pickups, and each pickup idea is priced against the same room on its own. Every one of these bids still needs Kyle's tap and the amounts are small next to $264M, so it bites only within a few million of the line.
- **Suggested fix:** In `executeBaseballSubmitted`, read Gwinnett's payroll from the roster page (the browser is open) and fail the row with "nothing was posted" when payroll plus this bid plus other confirmed-but-unsigned bids passes the ceiling. Pass `payrollAfter` and `ceiling` for pickup bids, and subtract earlier ideas of the same run from the room.
- **Effort:** medium (a few hours)
- **Risk of the fix:** One more page read per send; a bid within the line could be failed if the page's payroll already includes it, so read first, as the bid sender does.

#### S-05: The Browserless token can reach stored error text when BROWSERLESS_URL is an http(s) address
- **Severity:** low
- **Confidence:** Likely: the reviewer ran `/tmp/audit/scratch-WH/cdp.mjs` and `cdp2.mjs` (with a `ws://…?token=` endpoint Playwright's error strips the query; with an `http://…?token=` base the error text holds the full URL with the token); the verifier read the code and found no redaction but did not re-run the scripts. Not reachable with the default `wss://` URL.
- **Location:** `apps/worker/src/lib/browserless.ts:11-14`, `apps/worker/src/lib/cloud-browser.ts:142-146` (`browserlessEndpoint`), `apps/worker/src/trigger/hawks-daily.ts:186` (the error text stored in an exception)
- **What's wrong:** `browserlessEndpoint` sets the token as a query parameter on whatever scheme the env var has. If `BROWSERLESS_URL` is ever set to an `https://` base (Browserless documents both), a connect failure puts the token into an exception's detail, a push and the run log. No code in the worker redacts tokens from error text. This is hardening only.
- **Suggested fix:** Refuse a non-ws scheme in `browserlessEndpoint`, and pass error text through one redaction helper (strip `token=` values and the known secret env values) before it is stored or pushed.
- **Effort:** small (under an hour)
- **Risk of the fix:** None to speak of.

#### S-06: Any FODS page with a password field is treated as the sign-in page, and the login is typed into it
- **Severity:** low
- **Confidence:** Likely: read by reviewer and verifier; none of the 21 recorded baseball pages or 11 Hawks pages has a password field, and the origin checks hold.
- **Location:** `packages/connectors/fods/src/browser.ts:145-154` (`isSignInPage`, the test at :153), `packages/connectors/fods/src/remote-browser.ts:268-274`, `packages/connectors/fods/src/remote-browser.ts:323-335` (the "inline" branch at :330)
- **What's wrong:** `isSignInPage` is true for any page carrying a password input, and `typeLogin` then fills the first form with a password field wherever it is. The comment says a signed-in page "links to /logout", but the code does not look for it. A signed-in page with a change-password or confirm-password form would get the stored username and password typed in and submitted. The values stay on FODS's own origin.
- **Suggested fix:** Type the login only on a sign-in path, or on a page with no sign-out link and a form whose action is the sign-in path.
- **Effort:** small (under an hour)
- **Risk of the fix:** An inline sign-in form FODS shows on a content page would stop the read and alert Kyle instead.

#### S-07: The write gates check the path or method only, not what is sent
- **Severity:** low
- **Confidence:** Verified: the reviewer's gate script (`/tmp/audit/scratch-FC/gate.ts`, 62 inputs: only the nine exact paths pass, also with a query or fragment) and reading for Fantrax; the verifier read both. No current caller reaches any of the three gaps.
- **Location:** `packages/connectors/fods/src/browser.ts:116-120`, `packages/connectors/fantrax/src/api.ts:106-111` (the body at :111)
- **What's wrong:** Three hardening gaps. (a) A query string passes the FODS gate (`/baseball/bid?milb=1`, `/nba/waive?player=x`). (b) The body is not looked at: the MiLB signing is the allowed path `/baseball/bid` with `milb=1`, and `/nba/waive` takes any player id; only the single sender function for each path keeps them out. (c) `FantraxClient.call` builds `{ leagueId, ...data }`, so the caller's data wins over `leagueId`, and a write-enabled client could send `adminMode: true`; "adminMode is always false" holds only because `setLineup` is the sole caller. Apart from these, no bypass of the FODS write gate was found (other origins, commissioner paths, encodings and dot segments were all refused).
- **Suggested fix:** Refuse a write URL with a query. Give each write kind a list of permitted field names and refuse `milb`. In the Fantrax client, set `leagueId` last and refuse a write whose data carries a truthy `adminMode`.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.

#### S-08: A button tapped after the session cookie ran out is dropped without a word, the Stop button included, and leaves no tap-trail row
- **Severity:** low
- **Confidence:** Verified: reviewer and verifier each ran `middleware()` on `POST /api/act/decideMove` with no cookie: 303 to `/login?next=<the page he was on>`, no `x-middleware-next`, so the route and `recordTap` never run; `app/login/page.tsx` read end to end.
- **Location:** `apps/web/middleware.ts:17-22`, `apps/web/lib/sign-in.ts:5-26`, `apps/web/app/login/page.tsx:11`, `apps/web/app/login/page.tsx:15-28`, `apps/web/lib/taps.ts:1-8`, `apps/web/app/api/act/[name]/route.ts:21-23`, `apps/web/lib/act.ts:63`, `apps/web/components/StopSwitch.tsx:20`
- **What's wrong:** The cookie's `maxAge` is 90 days from the sign-in and is set in one place only (`login/page.tsx:11`), never renewed, so each device is signed out on a fixed day at whatever moment Kyle next taps. A form post then stops in the middleware with a 303 to `/login`; the sign-in page shows only "Sign in", and after signing in he is back on his page with no flash. `lib/sign-in.ts:5-8` documents "the tap itself is not made" as intended, but no screen says it, so an Approve or a **Stop everything** can be lost silently. The tap trail misreports it: the `signin` outcome in `runFormAction` (`act.ts:63`) is unreachable behind the middleware, and `taps.ts:5` reads "no row" as "never arrived". Severity is low (lowered from medium by the verifier): it happens once per device per 90 days, and the page he returns to shows the true state (the move still on the to-do, the switch still "Running").
- **Suggested fix:** In `signInFirst`, for a non-GET request, add a marker to the login address and have the login page say he was signed out and the tap was not made; carry it through `signIn` as a flash on the page he returns to. Record the tap on the middleware path too, or let `/api/act/*` through the middleware and rely on `runFormAction`'s own check, which already records `signin`. Renew the cookie on use so the sign-out is not a fixed date.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low. Letting `/api/act/*` past the middleware leans on `runFormAction`'s check alone, so keep the test that an unsigned post runs nothing.
- **Depends on / fix together with:** S-10 (both change the cookie), H-08 (same file)

#### S-09: `app/autopilot/actions.ts` is a `"use server"` module again: Stop and Resume are server actions with no session check of their own
- **Severity:** low
- **Confidence:** Verified: line 1 is `"use server"` (re-read for this report); the eight other actions files carry the "Not a use server module (audit, Dec 1 2026)" comment; the build made outside the repo lists `stopAutopilot` and `resumeAutopilot` in `server-reference-manifest.json`. Not shown to be exploitable: Next 16.4.6 forwards an action id that is not on the page's worker to that worker's path (`next/dist/server/app-render/action-handler.js:495-502`), which the middleware guards, and the ids are salted with the build's key.
- **Location:** `apps/web/app/autopilot/actions.ts:1`, `apps/web/app/actions.ts:1-3`, `apps/web/lib/act-registry.ts:1-8`, `apps/web/test/form-act.test.ts`
- **What's wrong:** The Dec 1 audit removed `"use server"` from every actions file because a server action can be called by a POST to the public `/login` path with its id, and none of them checks the session. The autopilot's file, added Dec 6, has the directive back, so the only thing between an unsigned request and `resumeAutopilot` (undoing Kyle's Stop) is that the id cannot be guessed and the forwarding behaviour above, which is what the earlier fix chose not to rely on. The fix did not hold for a new file because no test checks for the directive.
- **Suggested fix:** Delete the directive; the two functions are only called through `/api/act`. Add a test beside the registry test that no file under `app/` except `login/page.tsx` contains a `"use server"` directive.
- **Effort:** small (under an hour)
- **Risk of the fix:** None; `StopSwitch` already posts to `/api/act/…`.

#### S-10: The session cannot expire or be revoked on the server, and `/login` has no throttle or record of failed tries
- **Severity:** low
- **Confidence:** Verified: reviewer and verifier each ran `sessionValue(secret)` a second apart and got the same 64 hex characters; `auth.ts`, `session.ts` and `login/page.tsx:6-13` read end to end (no counter, delay or log).
- **Location:** `apps/web/lib/session.ts:7-22`, `apps/web/lib/auth.ts:13-26`, `apps/web/app/login/page.tsx:6-13`, `AUDIT-2026-11.md:1048-1050`
- **What's wrong:** The cookie is an HMAC of the constant "session-v1" under `SITE_SECRET`: one value for every device, for ever. The 90-day `maxAge` is only the browser's, so a copied cookie works until `SITE_SECRET` is changed, which signs out every device; there is no sign-out button. Whoever holds the cookie can approve trades and Slack sends as Kyle. A wrong password is not counted, delayed or logged, and nothing checks the secret's length. Both points were noted in the November audit and only the `runFormAction` check was made; it is an accepted design note for a one-user site, reported again because it was never done.
- **Suggested fix:** Put an issue time in the cookie and sign it, refuse it on the server after N days, and keep a "sessions valid from" time in the database that a "Sign out everywhere" button moves forward. On `/login`, refuse a `SITE_SECRET` under 24 characters at start, add a short fixed delay on a wrong password, and write a tap-style row (and a push after a handful in an hour).
- **Effort:** medium (a few hours)
- **Risk of the fix:** Every device signs in once more when the cookie format changes. The middleware must stay Web-Crypto only.
- **Depends on / fix together with:** S-08, H-06

#### S-11: No security headers on any response; the approval page can be cached and framed
- **Severity:** low
- **Confidence:** Verified: `next.config.ts` has no `headers()`, `vercel.json` has none, and `/a/[token]` sets only content-type and nosniff (reviewer and verifier).
- **Location:** `apps/web/next.config.ts:3-6`, `apps/web/vercel.json`, `apps/web/app/a/[token]/route.ts:47-51`
- **What's wrong:** There is no Content-Security-Policy, `frame-ancestors` / `X-Frame-Options`, `Referrer-Policy` or `Cache-Control: no-store`. The signed-in pages are protected from framing only as a side effect of the Lax cookie. `/a/<token>` needs no cookie, and its address (a bearer capability for 6 to 24 hours) stays in history and the request log. Framing it needs the attacker to hold the link already, which is the capability itself, so the real gain is defence in depth and `no-store`; a CSP would also be a second line behind React's escaping for the Slack and FODS text the pages render.
- **Suggested fix:** Add `headers()` for all paths: `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and a CSP of `default-src 'self'` plus what Next needs; `Cache-Control: no-store` on `/a/*`.
- **Effort:** small (under an hour) for the plain headers; medium (a few hours) for a strict CSP with Next's inline scripts
- **Risk of the fix:** A CSP that is too strict breaks hydration; ship it report-only first.
- **Depends on / fix together with:** O-05 (self-hosted fonts make the CSP simpler)

#### S-12: The data-source terms gate is open by default, templated sources never match their real URLs, and `oddsApiUrl` puts the key in the URL
- **Severity:** low
- **Confidence:** Verified: the verifier re-ran scratch `b.mts`: `assertTermsChecked` passes an undeclared URL and a refused source's URL with a query string appended; `sourceForUrl` returns undefined for a real Lahman table address and a real ESPN overview address. The key exposure is by reading; `oddsApiUrl` has no caller.
- **Location:** `packages/ingest/src/sources.ts:206-224`, `packages/ingest/src/fetch.ts`, `packages/ingest/src/odds.ts` (`oddsApiUrl`)
- **What's wrong:** Hard rule 5 says data sources must be free with their terms checked. The gate refuses only a URL that exactly matches a source whose terms are marked unchecked; any undeclared URL, and any declared one with a query string, goes through. Its patterns substitute only season and week, so sources declared with `{table}`, `{id}` or `{part}` placeholders never match their real requests and their terms status and max age are not applied. The gate's own doc comment describes this narrower intent, so it is a design gap against the rule, not a regression. If `oddsApiUrl` is ever wired in, the API key would travel in the query string, and `fetchText` prints the URL in its errors, so the key would land in Trigger.dev logs.
- **Suggested fix:** Make the gate closed by default: a fetch must name its source id, or match a declared source by origin and path pattern, with placeholders compiled to patterns and the query ignored. Redact query strings in fetch error messages. Remove `oddsApiUrl` or send the key in a header.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Closing the gate will fail any fetch whose URL was never declared; list them first by running the test suite with the gate in report-only mode.

#### S-13: The Trigger.dev runs workflow uses the production token from any branch
- **Severity:** low
- **Confidence:** Verified: read: `deploy-jobs.yml:25` and `setup-db.yml:29` have a main-only guard, `trigger-runs.yml` has none; `tools/trigger-runs.ts:38` puts `values.env` into the URL path unchecked.
- **Location:** `.github/workflows/trigger-runs.yml:23-43`, `tools/trigger-runs.ts:16`, `tools/trigger-runs.ts:38`
- **What's wrong:** The workflow can be started on any branch, and that branch's copy of `tools/trigger-runs.ts` runs with `TRIGGER_ACCESS_TOKEN` (a personal access token) and fetches the production environment's API key. A branch with a changed tool could use them for more than reading. Only someone with write access can start it, so the exposure is a session's own mistake, not an outsider. The `--env` value goes into the URL path unchecked. Note that a main-only guard protects against a mistake only: `workflow_dispatch` runs the chosen branch's copy of the workflow file, so a branch could also remove the guard (this is true of `deploy-jobs.yml` as well).
- **Suggested fix:** Add the same `if: github.ref == 'refs/heads/main'` guard as the other two workflows, and accept only `prod`, `staging` and `dev` for `--env`.
- **Effort:** small (under an hour)
- **Risk of the fix:** The tool can no longer be tried from a branch before it is merged.

#### S-14: DuckDB statements are assembled with f-strings from file paths
- **Severity:** low
- **Confidence:** Verified: by reading: `pitches.py:497-501` builds the query and the COPY target with f-strings and `repr` lists, `:696-698` likewise; paths come from flags and environment variables only.
- **Location:** `mlb/src/fa_mlb/lake.py:32`, `mlb/src/fa_mlb/pitches.py:497-501`, `mlb/src/fa_mlb/pitches.py:579`, `mlb/src/fa_mlb/pitches.py:662`, `mlb/src/fa_mlb/pitches.py:696-698`, `mlb/src/fa_mlb/matchups.py:80`, `mlb/src/fa_mlb/matchups.py:89`, `mlb/src/fa_mlb/matchups.py:482`
- **What's wrong:** This is a robustness point, not a security hole: the paths come from environment variables and CLI flags (`FA_MLB_PITCHES`, `--table`, the work folder), never from the network. But a path with an apostrophe (a Windows user folder, for example) ends the string literal, and the command fails with a parser error or runs a different statement. Day-file stems are also interpolated into an `IN (...)` list.
- **Suggested fix:** Pass paths and lists as bound parameters where DuckDB accepts them, or escape single quotes in one helper used by all these sites.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.

### R: Reliability

#### R-01: `recordIntent` and the row's first step are two transactions; a failure between them strands the move in `proposed`
- **Severity:** medium
- **Confidence:** Verified: `/tmp/audit/scratch-db/ledger-checks.mts` re-run by the verifier: after the first call a retry returns `created: false, status: proposed`, and each caller's `!created` branch was read and returns.
- **Location:** `packages/db/src/ledger.ts:117-168`, `apps/worker/src/lib/hawks-gleague.ts:307-322`, `apps/worker/src/lib/hawks-gleague-drops.ts:152-158`, `apps/worker/src/lib/hawks-pickups.ts:252-262`, `apps/worker/src/lib/gwinnett.ts:596-598`, `apps/worker/src/lib/gwinnett.ts:687-689`, `apps/worker/src/lib/baseball-moves.ts:236-237`, `apps/worker/src/lib/pitch-send.ts:96-100`
- **What's wrong:** Every autopilot records the intent, then in a second transaction moves it to `awaiting_approval` / `alerted` / `submitted`, then arms the wake token and pushes. If the task dies or the database connection drops between the two, the row stays `proposed`; on every later run `recordIntent` answers `created: false` and these callers return at once, so the move is never asked, pushed or submitted. `pushWaitingPitches` reads only `awaiting_approval` and no sweep closes a `proposed` row, so the stranded row also blocks that player or pitch as "open". The window is one statement wide, but the result is permanent and silent. The Hawks' lineup run (`lineupStep`, BUG-232) and Gwinnett's lineup already handle it; the others do not. B-19's second half is this same strand in `baseball-moves.ts` and `gwinnett.ts`.
- **Suggested fix:** Let `recordIntent` take the first step (target status, actor, note) and apply it in the same transaction as the insert, or have each caller treat `!created && status === "proposed"` as "finish the step" rather than "already handled". Keep the wake-token arm and the push after the commit.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Low. The step is the same `transition`; finishing it late can only push a move that was already meant to be pushed.
- **Depends on / fix together with:** B-19, B-02+B-02

#### R-02: One failed or late-booked morning run means no Gwinnett lineup run that day, and the push says the opposite
- **Severity:** medium
- **Confidence:** Verified: traced by reviewer and verifier: follow-ups are booked only after a successful read and save, the task has `maxAttempts: 1`, and nothing else books it.
- **Location:** `apps/worker/src/lib/gwinnett.ts:136-143`, `apps/worker/src/lib/gwinnett.ts:287-291`, `apps/worker/src/lib/gwinnett.ts:311-348`, `apps/worker/src/trigger/gwinnett-lineup.ts:53`, `apps/worker/src/trigger/gwinnett-lineup.ts:75-83`, `apps/worker/src/trigger/daily-planner.ts:121-134`
- **What's wrong:** The later slate runs are booked only inside the morning branch after `saveLineup` returns (`gwinnett.ts:336-348`). If the 8:30 AM PT run throws before that (the schedule read at `:289`, a sign-in page at `:313`, a FODS 5xx, a database blip), nothing else is booked for the day, yet the alert says "the next run tries again"; the next run is tomorrow's 8:30. Likewise `gwinnettMorningBooking` returns undefined once 8:30 has passed (`:141`), so a `daily-planner` restarted by hand after a 4 AM failure books no Gwinnett run, where the NFL T-90 and the Hawks' early run fire at once. In season only (from Mar 24 2027).
- **Suggested fix:** On a failed morning run, book one retry (for example 30 minutes later, keyed on the day and the attempt) before returning, and book the follow-ups whenever the schedule was read, even if FODS failed. In `gwinnettMorningBooking`, return a run "at once" when 8:30 has passed and no `gwinnett-lineup` snapshot exists for the day. Reword the push to say when the next try is.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Low; about 1-2 more Browserless units on a bad day.

#### R-03: Gwinnett's automatic lineup save ignores open blocking exceptions
- **Severity:** medium
- **Confidence:** Verified: traced `runGwinnettLineup` → `saveLineup` → `autoSubmit` → `runLineupRow`; the verifier confirmed `openExceptions` is called once in `gwinnett.ts`, at `:719` in the executor only.
- **Location:** `apps/worker/src/lib/gwinnett.ts:494-536`, `apps/worker/src/lib/gwinnett.ts:719-733`, `apps/worker/src/lib/gwinnett.ts:788`, `packages/db/src/exceptions.ts:82`, `apps/worker/src/trigger/hawks-daily.ts:103`
- **What's wrong:** A roster move that stopped part way raises a blocking `unverified-write` exception (`gwinnett.ts:788`, "Check the roster page on FODS before anything else runs") meant to hold every Gwinnett write until Kyle has looked. The executor honours it, but the morning and slate runs save lineups by themselves inside the lineup run, with no such check. A league-less blocking exception, which holds every other league, is ignored too. Gwinnett's lineups are the one automatic write that does not stop on an open blocking exception. In season only.
- **Suggested fix:** In `saveLineup`, read `openExceptions(db, GWINNETT)` before `autoSubmit`; when any blocking one is open, leave the row waiting (or cancel it) and push once that the lineup is held and why, as `plan-and-alert`'s `heldPush` does.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low. A stale exception Kyle forgot to clear would hold lineups; the push at each run makes that visible.

#### R-04: The watchdog watches no baseball run, and the baseball tasks report their failures as successful runs
- **Severity:** medium
- **Confidence:** Verified: read by reviewer and verifier: `WATCHED_RUNS = ["plan-and-alert", "hawks-daily"]`, and `withHeartbeat` is used only in `grade-week`, `hawks-daily` and `plan-and-alert`.
- **Location:** `apps/worker/src/lib/watchdog.ts:27`, `apps/worker/src/lib/watchdog.ts:135-136`, `apps/worker/src/trigger/gwinnett-lineup.ts:50-87`, `apps/worker/src/trigger/baseball-desk.ts:36-39`, `apps/worker/src/trigger/baseball-slack.ts:52-55`, `apps/worker/src/lib/baseball-slack.ts:257-261`
- **What's wrong:** `daily-planner` books `gwinnett-lineup`, `weekly-report` and `baseball-report`, but the watchdog skips every booked run whose task is not `plan-and-alert` or `hawks-daily`, and those tasks write no heartbeat. A lineup run that never starts, is killed at its 600-second limit, or dies before its own catch block leaves no exception and no push; the follow-up slate runs are recorded nowhere. The caught failures of the desk and the lineup run do raise a non-blocking exception and one push, so the unwatched cases are a run that never starts or is killed, and `baseball-slack` failures other than a token or workspace error (rate limits, a parse error), which are a log warning every hour and nothing else. The desk → moves / rivals / deadline chain has no "did not run today" check.
- **Suggested fix:** Wrap `gwinnett-lineup` and the two Sunday reports in `withHeartbeat` with the booking's reason and add them to `WATCHED_RUNS`; have the morning run record its follow-up bookings in its heartbeat (the watchdog already reads `booked` from any job). Add one staleness check per baseball feed in `watchdogGaps` (no `baseball-desk-read` by noon PT; no `baseball-slack-digest` in 26 hours while the token is set).
- **Effort:** medium (a few hours)
- **Risk of the fix:** Low; a false alarm at worst when a heartbeat write fails.

#### R-05: A refused FODS sign-in is typed again on every executor pass, and the approved FODS move stalls with no word from the executor
- **Severity:** medium
- **Confidence:** Verified: `/tmp/audit/scratch-WH/signin.vt.ts` on PGlite, run by the reviewer and again by the verifier: an approved `gleague_bid` row and a FODS browser that throws `FodsSignInRefusedError`, four executor passes; the row stays `submitted`, 0 exceptions raised, 0 pushes, 4 sign-in attempts. The catches, the four `openFods` calls and the `signInTried` field were read.
- **Location:** `apps/worker/src/lib/hawks-gleague.ts:530-535`, `apps/worker/src/lib/hawks-pickups.ts:369-374`, `apps/worker/src/lib/baseball-moves.ts:405`, `apps/worker/src/lib/gwinnett.ts:795` (the same catch four times), `apps/worker/src/trigger/hawks-execute.ts:276-339` (four separate `openFods` calls in one pass: :278, :301, :319, :339), `apps/worker/src/trigger/hawks-read.ts:113-135` (hawks-cap: the cap read, then a second browser at :119), `apps/worker/src/lib/hawks-reads.ts:51-58` (`openFods` builds a new browser each call), `apps/worker/src/lib/hawks-reads.ts:473` (`fods-login-required` raised with `blocks: false`), `packages/connectors/fods/src/remote-browser.ts:217`, `packages/connectors/fods/src/remote-browser.ts:268-274`, `packages/connectors/fods/src/remote-browser.ts:289-298`
- **What's wrong:** Each FODS write loop catches every error as "skipped: stopped before FODS answered" and breaks, and the executor sends no push for a skipped outcome. So a refused login, a CAPTCHA or a 2-step prompt in the executor raises no exception from that path, and the approved bid, offer or drop simply does not happen. Kyle does hear about the login within hours from another path (the nightly `hawks-cap` read and the baseball desk raise `fods-login-required` / `baseball-desk-failed` with a push), but that exception is not blocking and no FODS task checks it before opening a browser. `signInTried` lives on one browser object and each section of a pass builds its own, so while a FODS row is `submitted` a wrong or changed password is typed up to four times a pass, every 15 minutes from 9 AM to 7 PM PT, and again by every other FODS task (desk, moves, news, salaries, lineup runs). CLAUDE.md says the login is typed "once per run" and a refusal "stops the read and alerts him"; the connector's error text promises a wrong password never locks the account, and the code does not ensure it. `hawks-cap` also opens two FODS browsers in one run, against its own BUG-182 comment. No wrong write results.
- **Suggested fix:** In the four catches, tell sign-in errors (`FodsLoginRequiredError`, `FodsSignInRefusedError`, the stopped / CAPTCHA / 2-step ones) from the rest and, for those, raise one `fods-login-required` exception and push once, naming the approved move that is waiting. Record a refused sign-in where every FODS task can see it and have each task skip opening a session while it is open; clear it on a good sign-in, on Kyle's tap, or when the stored values change (keep a hash, never the value). Share one FODS browser (or its cookie jar and tried flag) across the sections of one executor pass and across the two reads in hawks-cap.
- **Effort:** medium (a few hours)
- **Risk of the fix:** A flag that is never cleared would stop FODS reads and writes for good after Kyle fixes the password; the clearing paths need a test.
- **Depends on / fix together with:** O-04 (one stored session also removes the repeated typing)

#### R-06: hawks-slack swallows every non-auth failure and returns success; nothing watches it
- **Severity:** medium
- **Confidence:** Verified: read end to end by reviewer and verifier (`trigger/hawks-slack.ts:58-147`, `slackReadFailed`, a grep of `lib/watchdog.ts` for a Slack check: none). The sub-claim about pushes lost between the save and the push was not traced by the verifier.
- **Location:** `apps/worker/src/trigger/hawks-slack.ts:144-147`, `apps/worker/src/lib/hawks-slack.ts:522-530`, `apps/worker/src/lib/hawks-slack.ts:231-234`, `apps/worker/src/lib/watchdog.ts`
- **What's wrong:** Any error in the Slack read that is not a token refusal returns `{ kind: "other", raised: false }`, is logged, and the task returns `{ skipped }` as a success. Everything inside the same try block is then skipped for that run: the rulings and trade-fee scans, counter replies, every DM's read and the hourly G-League plan (answers to an outbid, named drops). A persistent fault (a Slack API change, a schema parse error, a code bug after a deploy) silences all of it with no alert while Trigger.dev shows green runs; the watchdog covers only the hawks-daily heartbeat and the league map. The baseball starts are at lines 43-57, before the try, so they are not affected, and the G-League plan also runs from the nightly FODS read, so it is delayed, not lost. Separately (reviewer's reading, not re-traced): the read stores the fresh messages before the pushes go out and records which were pushed only at the end, so a throw in between means those posts' pushes are never sent.
- **Suggested fix:** Count consecutive non-auth failures (a settings row or a snapshot), raise a non-blocking exception with one push at the third, and clear it on the next good read. Add a "last good Slack read" age to the watchdog. Move the G-League plan out of the Slack read's try block so a Slack fault does not stop it. Derive "pushed" from stored state before saving new messages, or save the pushed list in the same step.
- **Effort:** medium (a few hours)
- **Risk of the fix:** A flapping Slack API could cause alert noise; the three-in-a-row threshold limits it.

#### R-07: Waiver claims are live on Approve but are confirmed from Yahoo markup nobody has captured
- **Severity:** medium
- **Confidence:** Likely: the code was traced end to end by reviewer and verifier (`parsePendingClaims`, both uses in `transactions.ts`, the ladder setting), but no real Yahoo page with a pending claim exists to run it on; on the two real team pages (`team-6-w05.html`, `team-6-w13.html`) the parser returns nothing, and neither had a claim pending.
- **Location:** `packages/connectors/yahoo/src/players-page.ts:144-169`, `packages/connectors/yahoo/src/transactions.ts:134`, `packages/connectors/yahoo/src/transactions.ts:147-151`, `packages/connectors/yahoo/src/transactions.ts:165-168`, `packages/connectors/yahoo/src/transactions.ts:243-246`, `packages/connectors/yahoo/src/transactions.ts:288-293`, `packages/connectors/yahoo/src/execute.ts:478`, `leagues/leagues.json` (`automationAfterFirstSave.waiver_claim: "recommend"`)
- **What's wrong:** A waiver claim is marked `confirmed` only when the re-read of the team page has an element whose id, class or heading says "pending" and links the player; the function's own comment says this markup is UNVERIFIED. `execute.ts:478` (`claimIfOnWaivers: !thisWeekOnly`) also turns an approved add or add/drop of a player on waivers into a claim. If Yahoo does not list pending claims on the team page that way, every claim Yahoo accepts ends `failed` with a blocking `unverified-write` exception, which stops lineups and alerts for the league until Kyle resolves it (the safe outcome, but on a playoff waiver morning). The guard against filing twice (`pendingClaimFor`) reads the same guessed block, so after a crash between the post and the ledger write the next pass could post the claim again. The existing tests use synthetic pages written to match the parser. The note in `leagues.json` records that Kyle accepted unverified confirmation-page parsers for the first pickup; the pending-claims block is a separate guess that note does not cover.
- **Suggested fix:** Capture the team page (and Yahoo's pending-transactions page, if claims are listed there) while a claim is pending, add it to `real-page.test.ts`, and point the re-read at the page that actually lists claims. Until then keep `waiver_claim` at `observe` and pass `claimIfOnWaivers: false`, so a waiver player becomes a by-hand alert instead of the first live test.
- **Effort:** medium (a few hours); needs one capture from Kyle's browser
- **Risk of the fix:** Low. Lowering the level only turns claims into by-hand alerts.
- **Depends on / fix together with:** H-10 (lists the same block among the unverified pages)

#### R-08: `pnpm db:check` reports nothing pending when a migration with an older journal time was never applied
- **Severity:** medium
- **Confidence:** Verified: both reviewer and verifier ran a scratch script (`/tmp/audit/verify-6/mig.ts`): a journal with `when` 100, 150, 200 and applied `[100, 200]` makes `pendingMigrations` return `[]`; drizzle-orm 0.45.4 `pg-core/dialect.js:59-62` applies only entries newer than the newest applied row.
- **Location:** `tools/lib/migrations-check.ts:12-15`, `.github/workflows/deploy-jobs.yml:54-59`
- **What's wrong:** The check copies drizzle's rule: only what is newer than the newest applied migration counts as pending. When two branches each generate a migration and the one generated first merges second, its `when` is older than the newest applied one, so drizzle never applies it and the check says the database has everything. Deploy jobs then puts code live on a schema that lacks a table or column, and the jobs fail at run time. The journal is in order today (21 entries, strictly increasing), but no test in `packages/db/test` or `tool-migrations-check.test.ts` asserts that, and a fresh PGlite applies everything, so the test suite cannot catch it. Parallel sessions make the out-of-order merge plausible.
- **Suggested fix:** Compare the whole set of applied migrations with the whole journal (each `when` or hash), not just the newest. Add a test that the journal's `when` values strictly increase with `idx`.
- **Effort:** small (under an hour)
- **Risk of the fix:** None for the test. The stricter check could refuse a deploy on a database whose migration history was repaired by hand, which is worth knowing anyway.

#### R-09: A crash during `pitches pack` leaves `_packing.parquet` in the day folder, where the next pack reads it as a day file
- **Severity:** medium
- **Confidence:** Likely: read by reviewer and verifier; duckdb is not installed, so whether DuckDB errors or reads when the COPY target is also an input was not tested.
- **Location:** `mlb/src/fa_mlb/pitches.py:486`, `mlb/src/fa_mlb/pitches.py:493`, `mlb/src/fa_mlb/pitches.py:497-508`, `mlb/src/fa_mlb/pitches.py:513`, `mlb/src/fa_mlb/pitches.py:694-698`
- **What's wrong:** The temporary merged file is written into the same folder as the day files with the same suffix, and the day list is a glob of `*.parquet`. If the process stops between the COPY and the unlink (a container stop is routine, a season file is hundreds of MB), the next pack lists `_packing.parquet` among the days; nothing removes a leftover first. Then either every later pack errors until someone deletes the file by hand, or the season file gets earlier pitches twice. The pitch store is 11.7M rows that take days of polite pulling to rebuild, and the rate fits are built on it. Separately, the manifest is synced only after all seasons, so a crash after some seasons leaves their days unrecorded. `pitches verify` compares pitch counts per pitcher and might notice doubled rows, but has no duplicate-key check.
- **Suggested fix:** Write the temporary file outside the day folder or with a non-parquet suffix, and exclude names starting with `_` from the day glob. Delete a leftover at the start of a pack, sync the manifest after each season, and have `pitches verify` check for duplicate (game, at-bat, pitch number) keys.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.
- **Depends on / fix together with:** H-30

#### R-10: The "sending" note is not a claim: two passes can both write it and both send
- **Severity:** low
- **Confidence:** Verified: `/tmp/audit/scratch-db/ledger-checks.mts` re-run by the verifier: two passes that read the history before either wrote the note both get `true` from `recordNote`, two "sending" notes on the row.
- **Location:** `packages/db/src/ledger.ts:264-272`, `apps/worker/src/lib/pitch-send.ts:203-217`, `packages/connectors/yahoo/src/execute.ts:584`
- **What's wrong:** The sender checks the history for a "sending" note, then calls `recordNote`, which checks only that the row is still `submitted`. Two overlapping passes both pass the check and both send the DM, against one send per Approve. It cannot happen today, because both callers of `sendSubmittedPitches` run inside `hawks-execute` / `hawks-execute-now`, which share `hawksExecutorLimit` (`total: 1`), and Yahoo has its lease. The guard is a platform setting, not the database: a task added later without that limit, or a run from Kyle's PC, would double-send.
- **Suggested fix:** Add a ledger function that writes the claim only when the row has no earlier claim since its last submission, checked inside the same `FOR UPDATE` transaction, and use it in both senders.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.
- **Depends on / fix together with:** B-06

#### R-11: The database client has no statement, lock or idle timeout
- **Severity:** low
- **Confidence:** Likely: the client options were read; what Supabase sets for the connecting role and its pooler (a role-level `statement_timeout`, the pooler's idle cut) was not checked and may already bound part of this.
- **Location:** `packages/db/src/client.ts:15`
- **What's wrong:** The client is `postgres(url, { max: 4, prepare: false })` and nothing else. Several paths wait on row or advisory locks (`editLeagueSettings`, `recordNote`, `pause`, `raiseException`, `requestRead`). A transaction left open by a frozen or killed process holds its lock until Supabase drops the session, and everyone behind it waits without limit: a Trigger.dev run until its `maxDuration`, a site button until Vercel's function limit. Warm Vercel instances also keep up to 4 idle connections each. Every task the verifier read closes its client in `finally`.
- **Suggested fix:** Set an idle timeout (tens of seconds) and a connect timeout on the client, and a `statement_timeout` / `lock_timeout` for the app's role (a few seconds for the site, longer for the worker).
- **Effort:** small (under an hour)
- **Risk of the fix:** Low to medium; the heavy JSON reads over `snapshots` must fit the worker's statement timeout, so measure the slowest ones first.

#### R-12: One failed desk read stops the whole baseball morning (bids, rival tracker, deadline plan) for the day, once the hourly start is fixed
- **Severity:** low
- **Confidence:** Likely: the gates were traced by reviewer and verifier; it does not happen on main today because B-01 restarts the desk every hour.
- **Location:** `apps/worker/src/lib/baseball-desk.ts:286-299`, `apps/worker/src/lib/baseball-moves.ts:87-100`, `apps/worker/src/lib/baseball-moves.ts:201-202`, `apps/worker/src/lib/baseball-rivals.ts:79-96`, `apps/worker/src/trigger/baseball-desk.ts:21`
- **What's wrong:** `baseball-moves` and `baseball-rivals` (with the deadline plan inside it) start only once a desk read of today's Pacific day is stored, and the desk task has `maxAttempts: 1`. It is low on main, and becomes medium the moment B-01 is fixed with the key alone: a Browserless drop or a FODS 5xx at 8 AM PT would then mean no offseason bid or raise proposed that day (auctions close 48 hours after the last bid), no rival tracker and no deadline pitches, though `runBaseballMoves` itself accepts a desk read up to 30 hours old. Only the news watch has a fallback (from 11 AM without the desk).
- **Suggested fix:** Fix B-01 with a stored-read guard and not the key alone, so a later hourly `hawks-slack` run can start the desk again when no read of today is stored (bounded, for example two more tries before noon). Let moves and rivals start from 11 AM on yesterday's read, as the news watch does, and say so in their output.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; a couple of extra Browserless units on a failed morning.
- **Depends on / fix together with:** B-01+B-01

#### R-13: A failed deadline plan is not built again that day, so the trade agent silently loses its deadline pitches
- **Severity:** low
- **Confidence:** Verified: traced by reviewer and verifier: the tracker's snapshot is saved before the deadline plan runs, and `startBaseballRivalsIfDue` returns early on `rivalsBuiltToday`.
- **Location:** `apps/worker/src/trigger/baseball-rivals.ts:43-63`, `apps/worker/src/lib/baseball-rivals.ts:90-96`, `apps/worker/src/lib/baseball-deadline.ts:139-142`
- **What's wrong:** The deadline plan is built inside the rivals task after the tracker is saved. If it throws, the error is logged and the task returns normally; the day's tracker exists, so the executor's pass never starts the task again. `deadlinePitches` returns a list only for a plan of today's date, so in the deal and last-call phases the trade agent falls back to the finder's sheet with no word to Kyle.
- **Suggested fix:** Make the start check "tracker built today and deadline plan built today" and have the task skip whichever half is already saved. Raise a non-blocking exception when the plan fails in a pitch phase.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.

#### R-14: Lineup saves and Approve taps share one concurrency slot with long reads
- **Severity:** low
- **Confidence:** Likely: the limit and the tasks on it were read by reviewer and verifier (no priority is set on any trigger); the wait was not measured.
- **Location:** `apps/worker/src/trigger/hawks-execute.ts:251` (`hawksExecutorLimit`, total 1), `apps/worker/src/trigger/hawks-execute.ts:419` (schedule `*/15 9-19`, Pacific), `apps/worker/src/trigger/hawks-read.ts:83` (720 s), `apps/worker/src/trigger/hawks-read.ts:161` (600 s)
- **What's wrong:** The pre-tip auto lineup and a tapped Approve start `hawks-execute-now`, which queues behind whatever holds the one slot: hawks-read (up to 12 minutes), hawks-cap, the nightly hawks-league sweep (600 s), baseball-desk (600 s), baseball-moves (300 s), baseball-news (180 s) or gwinnett-lineup (600 s). The pre-tip run is booked 30 minutes before the first tip-off, so two or three maximum-length runs queued back to back could push the save past the lock, after which the executor fails the move for players who have tipped; typical runs are far shorter, so this is unlikely on a normal day. The scheduled pass also runs only 9 AM to 7 PM PT: a row approved in the evening whose wake trigger failed waits until morning.
- **Suggested fix:** Keep one slot for the browser (the reason for the limit) but give writes priority: a higher queue priority for `hawks-execute-now`, or a separate key for reads, with each read checking for a pending write before it starts. Extend the scheduled pass to the day's last tip-off, or have the wake failure path retry.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Two browsers against one cookie at once if the split is done carelessly; keep writes exclusive.
- **Depends on / fix together with:** B-01 (the desk starting every hour makes a queued desk run likely each hour)

#### R-15: One executor pass can outrun its 300-second limit
- **Severity:** low
- **Confidence:** Likely: the sections were summed from the code (`trigger.config.ts:8` sets 300 s; `runHawksExecute` runs them one after another); not timed.
- **Location:** `apps/worker/src/trigger/hawks-execute.ts:253` (`runHawksExecute`), `apps/worker/trigger.config.ts:8`
- **What's wrong:** On a morning with a lineup save, an approved bid, a pickup and Gwinnett work, the sections (the lineup, up to four FODS sessions, two Slack send loops, the baseball starts, stale reads) run serially inside one 300-second run. A kill mid-pass is safe for the row in flight (the next pass reads the platform first), but the later sections do not run that pass, and with `maxAttempts: 1` nothing retries until the next quarter hour.
- **Suggested fix:** Give each section a time budget and stop cleanly when the pass is near its limit, or split the FODS and Slack sections into their own runs started from the pass.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Low.
- **Depends on / fix together with:** R-05+R-05 (one shared FODS session shortens the pass)

#### R-16: A DPE flag is stored before its push, so a failed push is never sent
- **Severity:** low
- **Confidence:** Verified: read by reviewer and verifier.
- **Location:** `apps/worker/src/lib/hawks-dpe.ts:105-125` (`flagDpes`: `recordDpe` at :119, `notify` at :122, `known` at :113)
- **What's wrong:** The flag is written to the league's settings first. If the push then throws, the caller logs "DPE flag skipped" and the next run finds the flag in `known` and skips it. Kyle never hears that a player qualifies for a disabled player exception, which has a deadline. It needs the push itself to throw, which is rare.
- **Suggested fix:** Push first and record after, or store a `pushed` mark and retry flags that have none.
- **Effort:** small (under an hour)
- **Risk of the fix:** Push-then-record can send twice on a crash between the two; that is the better failure.

#### R-17: hawks-league reports success on any error; hawks-grade waits silently on a postponed game
- **Severity:** low
- **Confidence:** Verified: hawks-league's catch was read by reviewer and verifier. Likely for hawks-grade: no handling of a postponed game was found by reading, not run.
- **Location:** `apps/worker/src/trigger/hawks-read.ts:195-198`, `apps/worker/src/trigger/hawks-grade.ts:72-80`
- **What's wrong:** The nightly league sweep catches everything, code bugs included, logs "hawks league skipped" and returns a success. The only signal is the watchdog's 30-hour map check, so a broken sweep is noticed a day late and the cause sits in a log line nobody is sent. hawks-grade does not grade a day until every scheduled team has box-score rows; a postponed game holds that day in `waiting` with no note until it leaves the 10-day window.
- **Suggested fix:** In hawks-league, rethrow what is not a known "site unavailable" case, or raise a non-blocking exception with the error text. Let hawks-grade grade a day without a game the schedule marks postponed.
- **Effort:** small (under an hour)
- **Risk of the fix:** More failed runs visible in Trigger.dev, which is the point.

#### R-18: FODS in-page POSTs have no time limit, and the form POST follows redirects
- **Severity:** low
- **Confidence:** Verified: read by reviewer and verifier (`postJson` sets `redirect: "manual"` and no signal; `postForm` sets neither); compare the Fantrax transport's `AbortSignal.timeout`.
- **Location:** `packages/connectors/fods/src/remote-browser.ts:398-406` (`postJson`, fetch at :400), `packages/connectors/fods/src/remote-browser.ts:426-438` (`postForm`, fetch at :434)
- **What's wrong:** The `fetch` run inside the FODS page has no abort signal, so a FODS that never answers holds the write until Browserless closes the connection at 60 seconds; the sender then re-reads on a new connection (more units, and a job close to its own limit). `postForm` follows redirects: a 307/308 from FODS would re-POST the same fields to wherever it points, outside the write gate's check, and a 302 to the sign-in page comes back as a 200 page.
- **Suggested fix:** Pass a time limit (about 15 seconds) into both in-page fetches and use manual redirects in `postForm`, reporting a redirect as the bounce it is.
- **Effort:** small (under an hour)
- **Risk of the fix:** FODS's plain forms answer with a 302 to the page; the senders already decide from the re-read, but the lineup reply's flash message would need the followed page (follow one same-origin GET by hand).

#### R-19: The approval link's POST and GET have no error handling, and the link page never says what the move is
- **Severity:** low
- **Confidence:** Verified: route read by reviewer and verifier: `apply()` awaits four database calls (`screenDecision`, `applyDecision`, `wakeExecutors`, `staleExecutorLine`) with no try, while the Slack path wraps the same calls (`slack-interact.ts:113-133`).
- **Location:** `apps/web/app/a/[token]/route.ts:17-36`, `apps/web/app/a/[token]/route.ts:41-45`, `apps/web/app/a/[token]/route.ts:53-68`, `apps/web/lib/slack-interact.ts:113-133`
- **What's wrong:** A database error during `apply` is an unhandled 500 with Next's generic page, where the Slack path answers "Not recorded … Try again, or decide on the site's to-do". The confirm page prints "Record approve for move <uuid>?" or "N moves" (`:63`), so opened from anywhere but the alert itself Kyle cannot tell which move the Yes approves or whether it still waits.
- **Suggested fix:** Wrap `apply` the way the Slack path does. On GET, read the rows and show each move's summary and status (or "already handled") before the Yes.
- **Effort:** small (under an hour)
- **Risk of the fix:** The GET page then reads the database without a session; show only the summary the alert already carried.
- **Depends on / fix together with:** R-20

#### R-20: Wakes after an Approve run one after another with a 5-second timeout each, after the tokens are already taken
- **Severity:** low
- **Confidence:** Likely: code read by reviewer and verifier; it needs six or more approved moves in one alert and a slow Trigger.dev to bite, and was not run.
- **Location:** `apps/web/lib/wake.ts:12-44`, `apps/web/app/api/slack/interact/route.ts:10-11`, `apps/web/lib/slack-interact.ts:125-129`, `apps/web/app/a/[token]/route.ts:34`
- **What's wrong:** `wakeExecutors` takes the wake tokens, then loops with a 5-second timeout per fetch. One alert can carry many moves; with Trigger.dev slow the wakes run in series, and past the function's limit (30 s on the Slack route, none set on `/a/[token]`) the rest are never tried and their tokens are gone. On the Slack path the "Recorded …" reply is sent only after the wakes, so Kyle sees nothing although the ledger changed. The moves still run at the next scheduled pass.
- **Suggested fix:** Send the wakes together and send the reply before waking, or send one wake per task carrying every id (the task already takes `actionIds`). Worst case then drops from 5 s per move to about 5 s; check by timing Approve to the Slack reply on a multi-move alert.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; the worker's task must accept several ids in one payload, which it already does.
- **Depends on / fix together with:** R-19

#### R-21: A Slack rate limit or an HTML error page fails the push with an opaque message and no retry
- **Severity:** low
- **Confidence:** Likely: code read by reviewer and verifier; not run against Slack.
- **Location:** `packages/notify/src/slack.ts:57-66`, `packages/notify/src/push.ts:51-72`
- **What's wrong:** `postSlackMessage` calls `res.json()` without looking at the status and never retries. A 429 comes back as `ok:false, error:"ratelimited"` and is not retried after `Retry-After`; a 5xx with an HTML body throws a JSON parse error, which is what the inbox then shows as the reason. While the phone app is not signed up Slack is the only channel, so that push is lost until someone opens the inbox.
- **Suggested fix:** Check `res.ok` first, name the status in the error, and retry once after `Retry-After` on a 429, bounded by the 10-second budget.
- **Effort:** small (under an hour)
- **Risk of the fix:** A retry inside a job's time budget; keep it to one.

#### R-22: The database pool has no idle timeout and only the 30-second default connect timeout
- **Severity:** low
- **Confidence:** Likely: client options and postgres-js's defaults read (`idle_timeout: null`, `connect_timeout: 30`, `postgres/src/index.js:451-452`); the "first tap after a pause fails once" effect is inferred, not observed.
- **Location:** `packages/db/src/client.ts:15`, `apps/web/lib/db.ts:3-11`
- **What's wrong:** The client is opened with only `max: 4, prepare: false`. With no idle timeout every warm or frozen function instance holds up to four pooler clients until Vercel reaps it, and a socket the pooler closed while the instance was frozen is found dead only on the next query, so a first tap after a pause may fail once. The connect timeout stays at 30 s, longer than the function's own limit on most pages. With `max: 4`, a page that starts eight reads at once runs them four at a time.
- **Suggested fix:** Set an idle timeout (about 20 s) and a connect timeout (about 10 s) for the web's handle and keep `max` small. Confirm `DATABASE_URL` on Vercel is the transaction pooler (port 6543), which `prepare: false` suggests.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low. The worker shares `openPostgres`, so make the options a parameter or check the worker's long tasks are happy with an idle timeout.
- **Depends on / fix together with:** P-08

#### R-23: A roster import is saved as the newest one even when my team resolved to zero players
- **Severity:** low
- **Confidence:** Verified: the verifier re-ran scratch case B: a team-6 page whose 16 rows all fail to resolve; `importRosters` saved the snapshot with `rosters["6"].length === 0` and 16 unresolved, without throwing.
- **Location:** `packages/connectors/yahoo/src/roster.ts:166-167`, `packages/connectors/yahoo/src/executor.ts:70-71`, `apps/worker/src/lib/context.ts:47-58`, `packages/connectors/yahoo/src/execute.ts:480`
- **What's wrong:** `importRosters` refuses an import when no team was read or when my team is missing, but not when my team's rows were read and none (or few) resolved. That happens when the season points at the wrong crosswalk or Yahoo renames a slot label. The returned `problems` are only logged, and `latestRosterImport` takes the newest snapshot with no size check, so every later job reads my roster as empty or short; it also feeds `expectedRosterSize`, which a small number makes meaningless for the "drop already made" check. The trigger has not happened this season, and every HypeSeason move downstream waits for Approve.
- **Suggested fix:** Refuse to save (throw, as the two existing guards do) when my team has no resolved players or when its unresolved rows exceed a small bound; leave the previous import as the newest and let the stale-data alert speak.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low. One unresolved rookie must still be allowed (the BUG-051 behaviour), so the bound must not be zero.

#### R-24: The sign-in exception only clears through `login` or `export-session`
- **Severity:** low
- **Confidence:** Verified: traced by grep for `login-challenge`: raised at `executor.ts:132`, resolved only by `resolveSignInExceptions` in the PC executor, which is called from `login` and `export-session`.
- **Location:** `packages/connectors/yahoo/src/executor.ts:131-134`, `packages/connectors/yahoo/src/execute.ts:180-183`, `apps/pc-executor/src/main.ts:167-170`, `apps/pc-executor/src/main.ts:217`
- **What's wrong:** On the PC a sign-in page opens a blocking `login-challenge` exception. From then on `executeSubmitted` skips every move without loading a page, so the running loop never learns that Kyle signed in again in the loop's own window. Approved moves wait until the loop is stopped, `login` is run and the loop restarted, or the exception is resolved on the site's Exceptions page. The handoff shows the documented route working (Kyle signed in again on Dec 6 through `login`), so this is friction, not a stuck state.
- **Suggested fix:** In a PC pass, when a `login-challenge` is open, load my team page once; if it comes back signed in (roster tables, not a sign-in page), resolve the exception and run the moves in the same pass.
- **Effort:** small (under an hour)
- **Risk of the fix:** One extra page load per pass while the exception is open; keep it to the PC (the cloud marks its session instead).

#### R-25: The PC executor's command-line arguments are not validated
- **Severity:** low
- **Confidence:** Verified: read by reviewer and verifier (`Number(...)` on each value with no range or NaN check; `periodKey` in `packages/core/src/index.ts:20-21` formats any number).
- **Location:** `apps/pc-executor/src/main.ts:62`, `apps/pc-executor/src/main.ts:117`, `apps/pc-executor/src/main.ts:128`, `apps/pc-executor/src/main.ts:221`
- **What's wrong:** `read --week abc` gives `NaN`: the address becomes `?week=NaN` (Yahoo then shows its default week) and the import is saved under period `2026-wNaN` as the newest roster import. `--teams x` yields an empty team list (caught by the "no team was read" guard). `--loop abc` silently runs once and exits, which on a game day looks like a loop that stopped. `readTeam` also never compares the week Yahoo shows with the week asked for, so a mistyped but valid `--week` stores another week's rosters as the newest import. These values are typed by hand or pasted from a session's one-liner, so the exposure is a typo.
- **Suggested fix:** Parse week (1-18), season, teams and the three second-counts as integers and exit with a SetupError otherwise; in `readTeam`, refuse a page whose shown week differs from the requested one.
- **Effort:** small (under an hour)
- **Risk of the fix:** None.

#### R-26: `fetchText` accepts and caches empty and non-HTML error bodies, with no retry and no stale-cache fallback (BUG-214's fix holds only for HTML)
- **Severity:** low
- **Confidence:** Verified: the verifier re-ran scratch `b.mts` against a local HTTP server: an empty 200 body and a JSON error body for a `.csv` address were cached and served; a stale cache plus a 500 threw; HTML was refused. How long the cache directory survives between production runs was not established.
- **Location:** `packages/ingest/src/fetch.ts:78-112`, `packages/ingest/test/ingest.test.ts:235`, `apps/worker/src/lib/env.ts:127`, `apps/worker/trigger.config.ts:12`
- **What's wrong:** The BUG-214 guard rejects only a body starting with `<`. A 200 answer with a JSON error message, a plain-text notice or an empty body is accepted and written to the cache, and the parsers return an empty list for such input (R-28), so that run's plan is built from no schedule, injuries or rosters. In production the cache is `/tmp/fa-raw` on a Trigger.dev run's own machine, so "served until max age" and a stale-copy fallback both assume a cache that outlives a run, which was not established; tasks also retry once by default (`maxAttempts: 2`). What certainly remains is that a 200 with an empty or non-CSV body is accepted for that run. The live callers are the NFL and NBA jobs (`context.ts`, `daily-planner.ts`, `scans.ts`, `grade-week.ts`, `hawks.ts`, `hawks-grade.ts`). The existing test has no case for an empty or JSON error body.
- **Suggested fix:** Validate before caching by declared kind: for CSV sources require a non-empty body whose first line contains the source's expected header columns; for JSON sources require it to parse. Retry once with a short backoff on network errors and 5xx. Where a cache does persist, return the stale copy with a `stale` flag the freshness check reports, bounded by a hard limit per source.
- **Effort:** medium (a few hours)
- **Risk of the fix:** A source that renames a column would fail validation; the failure or stale flag must reach the push, or it becomes a quiet outage.
- **Depends on / fix together with:** R-28 (the empty-body half overlaps)

#### R-27: `parseGames` throws on an unparsable kickoff time and silently turns a blank one into 1:00 PM ET
- **Severity:** low
- **Confidence:** Likely: the behaviour is verified (scratch `b.mts`, re-run by the verifier: a `gametime` of "NA" or "TBD" throws "Invalid time value" out of the whole parse; a blank becomes 13:00 ET), but the trigger is not: the committed fixture covers weeks 1-6 with no missing times and nobody fetched the real nflverse file. The NFL jobs running live in week 15, parsing every row of the season file, is indirect evidence against the "NA" case.
- **Location:** `packages/ingest/src/schedule.ts:55`, `packages/ingest/src/schedule.ts:63`, `packages/ingest/src/schedule.ts:93-103`, `apps/worker/src/lib/context.ts:162`, `apps/worker/src/trigger/daily-planner.ts:143`, `apps/worker/src/trigger/scans.ts:42`, `apps/worker/src/trigger/grade-week.ts:41`
- **What's wrong:** The NFL leaves the final week's and flexed kickoff times unset until late in the season. If the schedule file carried "NA" or "TBD" for one such future game, every job that reads the schedule would fail for every week, the current one included: no bookings, no plan, no scans. If it carries a blank, the game is planned as a 1:00 PM ET kickoff, so a Saturday or night game would get the wrong T-90 booking and lock time. How nflverse actually writes an unset kickoff has not been looked at.
- **Suggested fix:** First check how nflverse writes an unset kickoff. Parse the time per row; when it is missing or unparsable, keep the game with an unknown kickoff rather than a guessed one, and have the bookings skip or alert on unknown kickoffs in the week being planned. Never let one future row fail the parse of the current week.
- **Effort:** small (under an hour) in the parser; medium (a few hours) with the callers
- **Risk of the fix:** Callers that assume a kickoff on every game need a null check; the type change will point to each one.

#### R-28: Parsers and loaders accept an empty or renamed-column file as "no rows", and an unknown injury status as healthy
- **Severity:** low
- **Confidence:** Verified: read by reviewer and verifier (`injuries.ts:22` and `:43` map an unknown `report_status` to the empty string; `parseCsv` on a header-only or wrong-shape body gives zero rows and no parser checks its columns); the reviewer's grep found no minimum-row check in `apps/worker/src/lib/hawks.ts` or `context.ts`. The NBA parsers named were not re-read by the verifier.
- **Location:** `packages/ingest/src/injuries.ts:22`, `packages/ingest/src/injuries.ts:43`, `packages/ingest/src/schedule.ts` (`parseGames`), `packages/ingest/src/nba/schedule.ts` (`parseNbaSchedule`), `packages/ingest/src/nba/boxscore.ts` (`parseNbaPlayerBox`)
- **What's wrong:** A header-only file, or one whose column was renamed upstream, yields an empty list with no error. An empty NBA schedule reads as "no games today" and an empty injury list as "everyone healthy". `parseInjuries` maps a status word it does not know to the empty string, which downstream means healthy, so a new status word from the source could start an injured player.
- **Suggested fix:** Have each parser check that its required columns are present and throw when they are not; give each source a minimum row count in `SOURCES` that the loader enforces; map an unknown status to an explicit "unknown" that the optimizer treats as doubtful and the push names.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Legitimately empty files (injuries before week 1, an offseason schedule) need an explicit allowance per source.
- **Depends on / fix together with:** R-26

#### R-29: The baseball desk's calendar countdown pushes need the desk to run on the exact day
- **Severity:** low
- **Confidence:** Verified: by reading (reviewer and verifier): exact equality on the day count, and nothing records a told milestone.
- **Location:** `packages/planner/src/mlb/desk.ts:426` (`away === config.deadlineDays || away === 3 || away === 1 || away === 0`)
- **What's wrong:** The 7 / 3 / 1 / 0-day lines are added only on mornings when the difference is exactly that number. The desk is started by the first `hawks-slack` run after 8 AM PT and needs the FODS login; a morning it does not run (a sign-in is asked, Browserless is out of units) at 1 day out means no "Tomorrow: Trade Deadline" push at all, and nothing makes up for it at the next run.
- **Suggested fix:** Remember in the desk snapshot which milestones were told per date, and tell the nearest missed one on the next read.
- **Effort:** small (under an hour)
- **Risk of the fix:** One extra push after an outage.

#### R-30: Deploy jobs runs a typecheck and a migration check only; nothing mechanical shows the tests passed
- **Severity:** low
- **Confidence:** Verified: both workflow files were read: `ci.yml` is `workflow_dispatch` only; the deploy runs `pnpm exec tsc -p tsconfig.json` (not `pnpm typecheck`; `apps/web` is left out on purpose), then `pnpm db:check`, then `trigger deploy`.
- **Location:** `.github/workflows/deploy-jobs.yml:47-63`, `.github/workflows/ci.yml`
- **What's wrong:** Since Dec 10 2026 the tests run only in a session's container, on the session's word in the PR. This is Kyle's recorded decision (CLAUDE.md, Dec 10-11 2026, to save Actions minutes) with a written substitute (`pnpm check` before merge), and the deploy is started by hand, so there is a check between a merge and production; what is missing is a mechanical proof that the tests ran on the commit being deployed. A merge after a rebase, a batch of PRs, or a session that ran out of context could deploy jobs that make real lineup saves, bids and Slack sends with no test run on that commit. Also, when the `DATABASE_URL` secret is absent the migration check is skipped with a warning (lines 57-58) and the deploy goes on.
- **Suggested fix:** Either run a small, fast subset in the deploy (the ledger, the autopilot's `decide`, the write gates, the `@fa/rules` validators, about a minute), or have the session record the checked commit's SHA in the PR and the deploy refuse a commit with no record. It costs Actions minutes, so it is Kyle's call.
- **Effort:** medium (a few hours)
- **Risk of the fix:** About one more Actions minute per deploy. A flaky test in the subset would block a deploy.

#### R-31: `bids --write-plan` replaces the autopilot's bid list with whatever the run produced, with no floor and no atomic write
- **Severity:** low
- **Confidence:** Likely: code reading by reviewer and verifier (`d["bids"] = plan_bids(b)` unconditionally, then `p.write_text(...)` in place); the detail about `must` names was not checked.
- **Location:** `mlb/src/fa_mlb/bids.py:427-449`, `mlb/tests/test_bids.py:120`, `packages/planner/src/mlb/offseason-moves.ts:81`
- **What's wrong:** A degenerate run (a roster read missing the free-agent pool, the stale default rosters file of H-02, a values table that failed to link ids) yields an empty or much shorter list, and `leagues/baseball/offseason-moves.json` would lose Kyle's targets. The write is in place, so an interruption leaves truncated JSON. Nothing validates the result against the TypeScript schema before it replaces the good file. The exposure is limited: the file is tracked in git and reaches the worker only through a commit and a deploy, so an empty or truncated list shows in the diff, and the worker's schema refuses a bad file loudly (`offseason-moves.ts:81`). The only test covers that everything but the bids stays.
- **Suggested fix:** Refuse to write when the new list is empty, drops a `must` name, or shrinks by more than a set share without `--force`. Print the diff (added, dropped, repriced), write to a temp file and rename, and validate the object with the same rules the TypeScript planner uses.
- **Effort:** small (under an hour)
- **Risk of the fix:** A legitimate large change needs `--force`.
- **Depends on / fix together with:** H-02, H-30

#### R-32: Result tables and cache files are overwritten in place, and an empty result overwrites a good table
- **Severity:** low
- **Confidence:** Likely: code reading; the verifier confirmed `offseason.py:692-697` (writes an empty string for no rows) and `http.py:164-165` / `:131` (body then meta in place, unguarded `json.loads`), and did not open each of the other writers.
- **Location:** `mlb/src/fa_mlb/offseason.py:692-697`, `mlb/src/fa_mlb/http.py:131`, `mlb/src/fa_mlb/http.py:164-165`, `mlb/src/fa_mlb/trades.py:862`, `mlb/studies/values_v3.py:188`, `mlb/studies/prospects_v1.py` (`--json` default); the same pattern reported in the writers of `mlb/src/fa_mlb/report.py`, `bids.py`, `spring.py`, `prospects.py`
- **What's wrong:** The TypeScript build tools and `fa-mlb offers` read the tables in `/mnt/project-files` later, often in another session. A run that fails half way leaves some tables new and some old, with the summary's date vouching for all of them. A run with zero rows leaves a zero-byte CSV that reads as "no players", which `pnpm mlb:values` would turn into a fixture with no values. A torn cache meta file makes every later read of that URL raise until the file is deleted by hand. The prospects study's default results file has a fixed name, so a rerun overwrites the pre-registered run's results.
- **Suggested fix:** Write every table to a temp name and rename at the end of a successful run (or write the set into a new dated folder and switch a pointer). Never replace a non-empty table with an empty one without a flag. In the client, write meta by temp and rename, and treat an unreadable meta as a cache miss.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Low.

#### R-33: Errors swallowed or misreported in the HTTP layer and the draft history
- **Severity:** low
- **Confidence:** Likely: the verifier confirmed `prospects.py:555-559` (`except Exception: continue`) and `http.py:139-149, :162`; `cmd_txns` and `seed_rosters` were the reviewer's reading only.
- **Location:** `mlb/src/fa_mlb/prospects.py:555-559`, `mlb/src/fa_mlb/http.py:139-149`, `mlb/src/fa_mlb/http.py:162`, `mlb/src/fa_mlb/cli.py` (`cmd_txns`), `mlb/src/fa_mlb/lake.py` (`seed_rosters`)
- **What's wrong:** `presence` is meant to skip a level that has no player list for a year, but it skips on any error, so a timeout or a 429 for one level-year marks that year's draftees at that level unsigned, shifts the draft-pick value curve and leaves no trace; the next run can give different pick values. The client retries a 429 on its own backoff without reading the server's `Retry-After`, and after a 4xx that stopped on the first try it reports the maximum number of tries. By the reviewer's reading, one transaction without a date aborts the whole transactions load, and the roster seed deletes then inserts outside a transaction, so a failed seed leaves the lake with no rosters for that date.
- **Suggested fix:** Catch only the "no list" status in `presence` and re-raise the rest. Honour `Retry-After` up to a cap and report the real number of tries. Skip and count dateless transactions, and wrap the seed in a transaction.
- **Effort:** small (under an hour)
- **Risk of the fix:** A run that used to finish on partial data will now fail loudly.

### H: Code health

#### H-01: The Python model's tests run nowhere
- **Severity:** medium
- **Confidence:** Verified: root `package.json` has no script that runs pytest (`check` is typecheck plus vitest), no workflow mentions `mlb/`, and `mlb/tests` has 14 test files; B-61 is a live bug this let through.
- **Location:** `mlb/tests/`, `package.json` (root scripts), `.github/workflows/ci.yml`
- **What's wrong:** `mlb/` produces the values, bids, day rates, offer sheet and roster plan that Gwinnett's live jobs read from committed fixtures. Its pytest suite runs only when a session remembers to run it. A model change that breaks a test still passes `pnpm check` and ships through `pnpm mlb:values`.
- **Suggested fix:** Add a `check:mlb` script that runs the venv's pytest, and make the pre-merge rule in CLAUDE.md say that a PR touching `mlb/` runs it in the session's container. This uses no Actions minutes.
- **Effort:** small (under an hour)
- **Risk of the fix:** None.
- **Depends on / fix together with:** H-30 (the tests that are missing), B-61

#### H-02: The 2027 season, its dates and several money constants are hard-coded in code that will run in 2028 without failing
- **Severity:** medium
- **Confidence:** Verified: by reading; the verifier spot-checked `fods.py:22`, `cli.py:233`, `offseason.py:563-564`, `scoring.py:53`, `values_v3.py:170` and `trades.py:760-764` (the other listed sites are the reviewer's reading).
- **Location:** `mlb/src/fa_mlb/fods.py:22`, `mlb/src/fa_mlb/cli.py:233`, `mlb/src/fa_mlb/value.py:38-52`, `mlb/src/fa_mlb/money.py`, `mlb/src/fa_mlb/offseason.py:563-564`, `mlb/src/fa_mlb/trades.py:760-764`, `mlb/src/fa_mlb/spring.py`, `mlb/src/fa_mlb/prospects.py`, `mlb/src/fa_mlb/scoring.py:53`, `mlb/studies/values_v3.py:170`, `tools/build-mlb-values.ts:24-26`, `tools/build-mlb-dynasty.ts:22-23`
- **What's wrong:** The default rosters file is a literal, `aaa-rosters-2026-12-10.json` (the only one in the folder, a week old), so every command run without `--rosters` or `FA_MLB_ROSTERS` prices trades and bids on Dec 10 rosters. `offseason.BUDGETS` hard-codes `20e6` (and `trades.py` takes its `over` from the same tuple) while `bids.py:76` and the TypeScript planner read `budget.overMax`; both JSON files say 20,000,000 today so nothing disagrees yet, and the TypeScript bid gate is the one that binds, but a change to the ceiling would split the plan from the bid list. `scoring.load_ruleset` fixes `ruleset.v1.json`, where the TypeScript side selects the version in force, so when the draft ruleset is accepted as v2 the two languages would score differently with no error. In the 2027-28 offseason every command would still run and price the 2027 season; the minimum-salary table also exists three times (`value.MIN_SALARY`, the inputs' `minSalary`, `prospects.FLOOR`).
- **Suggested fix:** One season setting (from the inputs file or the CLI) from which every module derives years, file names and the minimum-salary step. Read `overMax` in `offseason.BUDGETS`. Load the ruleset by the same version rule as TypeScript and fail when a newer version exists. Make the default rosters the newest `aaa-rosters-*.json` in the folder, print its date, and refuse one older than a set number of days without a flag.
- **Effort:** medium (a few hours)
- **Risk of the fix:** The 2027 outputs must be compared before and after; they should be identical.
- **Depends on / fix together with:** H-28 (the two budget blocks)

#### H-03: Most of the autopilot's limits in `autopilot.json` are never enforced
- **Severity:** low
- **Confidence:** Verified: grep of every `decide` / `decideAndRecord` caller and every `State` field outside `packages/autopilot/src` and tests; `/tmp/audit/scratch-db/ledger-checks.mts` on the real policy file re-run by the verifier (a 4th auto lineup with no count → `act`; a $60k bid with no budget state → `ask` with no limit reason).
- **Location:** `packages/autopilot/src/index.ts:80`, `packages/autopilot/src/index.ts:247`, `packages/autopilot/src/index.ts:260-266`, `packages/autopilot/src/index.ts:280-285`, `apps/worker/src/lib/autopilot.ts:24`, `leagues/autopilot.json:43-46`, `leagues/autopilot.json:57`, `leagues/autopilot.json:78-79`, `leagues/autopilot.json:117`, `apps/worker/src/lib/hawks-gleague.ts`, `apps/worker/src/lib/trade-agent.ts:140`, `apps/worker/src/lib/baseball-trades.ts:275`
- **What's wrong:** `autoMovesToday`, `gleagueMonthSpent` and `gleagueBudgetUsed` are passed by no caller, and missing state counts as zero (`?? 0`), so `autoMovesPerDay: 3`, `gleagueMonthMax` and `gleagueBudget` can never fire through `decide`. `addDropsPerWeek: 2` is in the schema and never read. G-League bids, drops and two-way switches and every HypeSeason move never go through `decide`, so their tiers and limits in the policy file are documentation only (the G-League money limits that do hold are `front-office.json`'s, in the planner). Only `baseball-trades.ts:275` passes message counts, so the policy file's `pitchesPerOwnerPerDay` and `followUpQuietHours` are dead for the Hawks' trade agent; that agent still keeps one pitch per team per night by other means (`pickPitches`, `PITCHES_PER_NIGHT`, `recentPitchKeys`). Nothing unsafe happens today because every non-lineup kind is at Approve or below, but the file and CLAUDE.md read as protection that is not there, and a kind moved to `auto` on Kyle's word would run with no daily cap and no budget check.
- **Suggested fix:** Either feed the state inside `decideAndRecord` (today's `act` rows from `autopilot_decisions`, the season's G-League spend from the unit read, the day's pitches per owner) or delete the limits nobody feeds. Make a limit whose state is missing lift to Approve instead of passing, and say so in the reasons. Route G-League moves through `decide` or drop their entries.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Medium. Feeding `autoMovesToday` would lift the Hawks' fourth automatic lineup of a day to Approve (9 AM, 3 PM, pre-tip, plus early or refresh runs), so exempt lineups or raise the cap before switching it on.

#### H-04: The race regression tests cannot fail: PGlite runs transactions one at a time
- **Severity:** low
- **Confidence:** Verified: `/tmp/audit/scratch-db/race-test-check.mts` re-run by the verifier: the same read-modify-write as `editLeagueSettings` without `FOR UPDATE`, and `raiseException`'s check-then-insert without the advisory lock, both keep every edit under `Promise.all` on PGlite.
- **Location:** `packages/db/test/settings-race.test.ts:27-80`, `packages/db/test/exceptions.test.ts:9-12`, `packages/db/test/read-requests.test.ts:39`, `packages/db/test/ledger.test.ts:89`, `packages/db/test/ledger.test.ts:136`, `packages/db/test/ledger.test.ts:207`, `packages/db/test/ledger.test.ts:350`, `packages/db/test/notifications.test.ts:151`
- **What's wrong:** These tests are the proof for BUG-050, BUG-053, BUG-101 and the ledger's "two racing callers get one winner". PGlite is one connection, so `Promise.all` never interleaves two transactions and the tests stay green with the lock removed. A later edit that drops a `FOR UPDATE` or an advisory lock would not be caught.
- **Suggested fix:** Keep the tests as behaviour checks and add a guard that needs no real concurrency: assert the SQL each function issues contains the lock (a query logger on the drizzle handle), or run this folder against a real Postgres when one is available (a service container in Kyle's manual CI run).
- **Effort:** medium (a few hours)
- **Risk of the fix:** None to production.

#### H-05: Per-row history queries, serial plan queries, and a crash window that blocks a G-League player for 14 days
- **Severity:** low
- **Confidence:** Likely: `history()` per row in the executors and `pendingPlayers` counting a `proposed` row were confirmed by reading; the crash between the two writes was read, not run.
- **Location:** `apps/worker/src/trigger/hawks-execute.ts` (`history()` per row), `apps/worker/src/lib/hawks-gleague.ts:228-236` (`pendingPlayers`), `apps/worker/src/lib/hawks-gleague.ts` (`offerRows`, `planGleagueRun`'s roughly eight snapshot and ledger queries one after another each hour, `record`: `recordIntent` then a transition), `apps/worker/src/lib/hawks.ts:505-506`, `apps/worker/src/lib/hawks.ts:536` (`loadHawksSources`: three seasons of parquet on every run)
- **What's wrong:** Each is small; together they are most of the hourly run's database round trips. A crash between `recordIntent` and its first transition in the G-League `record` leaves a `proposed` row that `pendingPlayers` counts for 14 days, so that player is not bid on again in that time.
- **Suggested fix:** One query for the notes of all rows in a pass; run the independent plan queries together; make the intent and its first transition one transaction (or have `pendingPlayers` ignore `proposed` rows older than an hour). The parquet downloads run in ephemeral containers, so a cache gains little: leave them.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Low; covered by the existing PGlite tests.

#### H-06: Every page and two routes rest on the middleware alone; `isSignedIn` is still dead code
- **Severity:** low
- **Confidence:** Verified: `grep isSignedIn` finds only its definition (reviewer and verifier); `/api/push/subscribe` checks `sameSite` only and `/n/[id]` checks nothing, and both comments say the middleware did.
- **Location:** `apps/web/lib/auth.ts:28-34`, `apps/web/app/api/push/subscribe/route.ts:12-14`, `apps/web/app/n/[id]/route.ts:10-16`, `apps/web/middleware.ts:27`
- **What's wrong:** The second session check (BUG-203) was added to `/api/act` only. One wrong matcher entry or public-path edit would expose every page (rosters, DMs, trade plans) and let anyone register a push endpoint that then receives every alert's title and body. Not exploitable today.
- **Suggested fix:** Call the session check in the root layout (it covers every page) and in the two routes; use `isSignedIn` there or delete it.
- **Effort:** small (under an hour)
- **Risk of the fix:** The layout becomes dynamic, which it already is (it reads the to-do).
- **Depends on / fix together with:** H-08 (do this before renaming the middleware file)

#### H-07: `revalidatePath` is called in every action although no page is cached
- **Severity:** low
- **Confidence:** Verified: grep counts about 20 calls (32 lines with imports); every data page is `force-dynamic` and nothing uses `next/link`, so there is no route cache or client router cache to clear (reviewer and verifier).
- **Location:** `apps/web/app/actions.ts:21`, `apps/web/app/actions.ts:37`, `apps/web/app/actions.ts:49`, `apps/web/app/actions.ts:62-63`, `apps/web/app/actions.ts:73`, `apps/web/app/actions.ts:100-113`, `apps/web/app/l/[league]/*/actions.ts`, `apps/web/app/autopilot/actions.ts:16`, `apps/web/app/autopilot/actions.ts:23`
- **What's wrong:** The calls only touch the five static redirect stubs, and they suggest a cache exists. If O-01 or any `revalidate` is added later, `revalidatePath("/", "layout")` on every button would wipe it site-wide on each tap and hide the gain. Pure cleanup today.
- **Suggested fix:** Remove them now, or keep them and scope each to the paths its action changes when caching is introduced.
- **Effort:** small (under an hour)
- **Risk of the fix:** None today.
- **Depends on / fix together with:** O-01

#### H-08: The build warns that `middleware.ts` is a deprecated file convention in this Next version
- **Severity:** low
- **Confidence:** Verified: the reviewer's build outside the repo printed the warning and still produced `middleware.js`; the verifier found the warning text and the codemod name at `node_modules/next/dist/build/index.js:731`; there is no `proxy.ts`.
- **Location:** `apps/web/middleware.ts`
- **What's wrong:** The sign-in gate for every page lives in a file Next 16 has renamed to `proxy`. It works on 16.4.6; a later major may stop loading it, which would leave only `runFormAction`'s own session check and no gate on page reads.
- **Suggested fix:** Rename to `proxy.ts` with the codemod the warning names, in a PR of its own, and add a test that an unsigned GET of `/` redirects to `/login` against the built app.
- **Effort:** small (under an hour)
- **Risk of the fix:** Medium if done blind, because it is the auth gate: check the matcher and the public paths on the live site after the merge.
- **Depends on / fix together with:** H-06 (add the second session check first), S-08

#### H-09: `manual_overrides` is written on every import and read by nothing; its detection goes quiet after the first lineup row of a week
- **Severity:** low
- **Confidence:** Verified: grep outside tests and migrations: `manualOverrides` appears only in `roster.ts` (the insert) and `schema.ts`.
- **Location:** `packages/connectors/yahoo/src/roster.ts:197-220`, `packages/db/src/schema.ts:429-445`
- **What's wrong:** `importRosters` inserts a "detected" override for each slot change the ledger did not make, but no planner, executor or page reads the table; "keep my edits" is done by `mergeApprovedLineup` instead. The detection is also blind once any lineup row exists for the week: a lineup payload names every roster player, and every player of every confirmed, reported-done or submitted row is added to `movedByLedger`, so Kyle's later edits are never recorded. The schema comment ("The player/slot is left alone for the period") describes behaviour that does not exist.
- **Suggested fix:** Either remove the writes (and later the table) and fix the schema comment and the matching line in `docs/ARCHITECTURE.md`, or make it real: count only the players a row actually moved (the `changed` list already stored on the confirming event) and have the planner read the table.
- **Effort:** small (under an hour) to remove; medium (a few hours) to make real
- **Risk of the fix:** None for removal, since nothing reads the table.

#### H-10: The three skipped real-page suites are the whole trade path, and other pages the executor posts to are still guesses (open BUG-110)
- **Severity:** low
- **Confidence:** Verified: the reviewer ran `pnpm vitest run packages/connectors/yahoo/test/real-page.test.ts ...`: 3 skipped (the pending trade offer, the trade review page, the propose-trade form; their fixtures do not exist); the verifier read the gates in `execute.ts`.
- **Location:** `packages/connectors/yahoo/test/real-page.test.ts:263`, `packages/connectors/yahoo/test/real-page.test.ts:280`, `packages/connectors/yahoo/test/real-page.test.ts:294`, `packages/connectors/yahoo/src/trade-page.ts`, `packages/connectors/yahoo/src/trades.ts`, `packages/connectors/yahoo/src/execute.ts:23`, `packages/connectors/yahoo/src/execute.ts:190-193`, `packages/connectors/yahoo/src/execute.ts:252-255`, `apps/pc-executor/src/main.ts`
- **What's wrong:** `parseTradeOffers`, `parseTradeReviewPage`, `decisionControl`, `parseProposeForm` and `confirmationStep` have never met real Yahoo markup. `EXECUTABLE_TYPES` includes both trade types; what keeps that code from Yahoo is that the trade types are absent from `leagues.json` `automation` (an unset level is refused) and that a trade send needs Kyle's own approval event in code. Also unverified and reachable today on Approve: the pending-claims block (R-07), the second page of the players list, and whether the drop page (`stage=1`) needs a second step. `parseMarketPage` is unverified and unused, and `apps/pc-executor/src/main.ts` (argument handling, `exportSession`, lease clean-up wiring) has no test. The handoff already says the trade pages wait for next season.
- **Suggested fix:** Add a code-level gate next to `EXECUTABLE_TYPES`: a type whose pages have no real-page test is refused with "not verified on a real page" whatever the ladder says, lifted per type when its capture lands. Capture the three trade pages at the start of next season, before the deadline.
- **Effort:** small (under an hour) for the gate; the captures need Kyle's browser
- **Risk of the fix:** None while trades are off the ladder.
- **Depends on / fix together with:** R-07

#### H-11: Dead exports, repeated helpers and stale "UNVERIFIED" headers in the Yahoo connector
- **Severity:** low
- **Confidence:** Verified: the reviewer grepped each name outside tests; the verifier spot-checked `editRosterUrl`, `readTradeOffers`, `parseMarketPage`, `marketPageOffsets`, `isLoginPage` and the doubled claim-events query. The other copies and headers were not each re-checked by the verifier.
- **Location:** `packages/connectors/yahoo/src/urls.ts:24`, `packages/connectors/yahoo/src/urls.ts:36-39`, `packages/connectors/yahoo/src/trades.ts:110`, `packages/connectors/yahoo/src/market.ts:78-177`, `packages/connectors/yahoo/src/team-page.ts:117-121`, `packages/connectors/yahoo/src/team-page.ts:201`, `packages/connectors/yahoo/src/players-page.ts:4`, `packages/connectors/yahoo/src/players-page.ts:70`, `packages/connectors/yahoo/src/roster-form.ts:11`, `packages/connectors/yahoo/src/roster-form.ts:43`, `packages/connectors/yahoo/src/transaction-form.ts:61`, `packages/connectors/yahoo/src/roster.ts:20`, `packages/connectors/yahoo/src/roster.ts:224-225`, `packages/connectors/manual/src/paste.ts:27`, `packages/connectors/yahoo/src/execute.ts:469-474`, `packages/connectors/yahoo/src/execute.ts:551-562`
- **What's wrong:** Unused exports: `editRosterUrl`, `readTradeOffers`, `marketUrl`, `marketPageOffsets`, `parseMarketPage`. `loginRequired` / `isLoginPage` are never used by the connector's write paths, which use `isSignInPage`; three sign-in tests with different strictness (`isLoginPage`, `looksLikeLogin`, `isSignInPage`) invite the wrong one being used, which caused an earlier bug noted at `players-page.ts:67-69`. Copies that can drift: `headerColumns`, `num` and `POSITION_RE` in three page parsers, `rowKey` in two form files, the Yahoo team-label map in `roster.ts` and `manual/src/paste.ts`, and the same claim-events query run twice per transaction in `execute.ts`. `roster.ts:224-225` has two doc comments on one function. The headers at `roster-form.ts:11`, `players-page.ts:4` and `urls.ts:36-39` still say UNVERIFIED although real-page suites pass on `team-6-w05.html`, `players-w06.html` and `add-w13.html`, which tells the next session the wrong verification status.
- **Suggested fix:** Delete the unused exports, keep one table-walk helper and one team-label map, make `recentClaimDrops` and `claimedByOtherMoves` share one query, and update the headers.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; typecheck catches a missed import.

#### H-12: The ruleset loader does not check the sources of eight optional cap blocks, nor that eligibility tokens are known (BUG-217's fix was partial)
- **Severity:** low
- **Confidence:** Verified: the verifier re-ran scratch `a.ts`: source ids that do not exist on `mleTradeException`, `mleAmount`, `dpe`, `gLeagueCashMin`, `gLeagueCashTradeable`, `signAndTrade`, `contracts` and `reversal` give `ok: true` with no `unknown-source` issue; a starter slot with eligible `["NOPE"]` also loads ok.
- **Location:** `packages/rules/src/load.ts:151-156`
- **What's wrong:** Hard rule 2 says every rule cites a source document. The check walks a fixed list of cap keys; BUG-217 added three, and the eight above are still outside it. A typo in a source id, or a rule added with no real source, loads cleanly. A slot whose eligible list names a position no player can have also loads cleanly and can never be filled, which the lineup code then reports as an unfillable slot (and may excuse a bench overflow on that basis).
- **Suggested fix:** Walk the parsed ruleset generically for every `sources` array rather than a list of named blocks, and check every eligible token against the sport's position set. Add a test that mutates each block in turn.
- **Effort:** small (under an hour)
- **Risk of the fix:** It may surface an existing bad reference in a committed ruleset; all three load today under the current check, so run them through the new check first.

#### H-13: `data-nflverse` has its own lenient number parser, the twin of BUG-213, left unfixed
- **Severity:** low
- **Confidence:** Verified: the verifier re-ran scratch `b.mts`: " " gives 0, "0x10" gives 16, "1e3" gives 1000, "abc" throws.
- **Location:** `packages/data-nflverse/src/index.ts:20-26`, `packages/ingest/src/csv.ts`
- **What's wrong:** BUG-213 tightened the number parser in `packages/ingest/src/csv.ts`; this package kept its own copy using `Number()`. A whitespace cell counts as 0 rather than missing, and hex or exponent text is accepted as a stat. This feeds exact scoring and the golden fixture, where a silently wrong number is the worst kind.
- **Suggested fix:** Use the strict parser from `@fa/ingest` (or move it to `@fa/core` and use it in both).
- **Effort:** small (under an hour)
- **Risk of the fix:** Rebuild the golden fixture and confirm it is byte-identical.

#### H-14: Gwinnett's $244M tax line and $20M allowance are written in six files
- **Severity:** low
- **Confidence:** Verified: reviewer read each file and the verifier grepped them; all six agree today ($264M ceiling). The stale note was confirmed at `offseason-2027.json:367` against `offseason-moves.json:38`.
- **Location:** `leagues/baseball/offseason-2027.json:367`, `leagues/baseball/offseason-moves.json:38`, `leagues/baseball/deadline-2027.json`, `leagues/baseball/lineups.json` (`taxLineM` 244, `overAllowedM` 20), `leagues/baseball/rivals.json` (`myOverMax` / `taxLine`), `leagues/baseball/report.json` (`overMax` 20000000)
- **What's wrong:** This is Kyle's spending ceiling. The bids, the pickups, the deadline plan, the rival tracker and the report each read their own copy, so when Kyle changes the ceiling or the league moves the line, a file left behind means one tool spends against the old number. Also, `offseason-2027.json`'s budget note says "after the Cole restructure" while `offseason-moves.json` records Kyle choosing Woodruff for the restructure: stale wording that will mislead the next session.
- **Suggested fix:** Keep the two numbers once (the ruleset for the tax line with its CBA source, one Gwinnett settings file for Kyle's allowance) and have the others read it; until then add a test that the six agree. Correct the note.
- **Effort:** medium (a few hours); the test alone is small
- **Risk of the fix:** Low; the Python side (`fa-mlb bids --write-plan`) writes some of these files and must read the same place.

#### H-15: Ruleset quotes are never word-checked against their source documents (only intakes are)
- **Severity:** low
- **Confidence:** Verified: the verifier re-ran scratch `f.mts`: the intake's `quoteMatch` over the Hawks ruleset's quotes against `leagues/hawks/cba/` checked 31, with 1 not word for word (provision `matchup-tiebreakers`); the baseball intake is 83 of 83.
- **Location:** `packages/rules/src/load.ts`, `packages/rules/src/intake.ts` (`quoteMatch`), `leagues/hawks/ruleset.v1.json` (provision `matchup-tiebreakers`)
- **What's wrong:** `load.ts` has no quote check; `quoteMatch` is used for intakes only. The Hawks ruleset predates the intake flow, so its quotes were never machine-checked, and one is a paraphrase presented as a quote. A paraphrased rule is where a reading can drift from the CBA, and the admin desk quotes these provisions to Kyle as the league's wording.
- **Suggested fix:** Run the same quote check in a test over every committed ruleset that has its source text in the repo; fix the one provision or mark it as a summary.
- **Effort:** small (under an hour)
- **Risk of the fix:** None to behaviour.

#### H-16: Unused exports in ingest and scoring, and a roster-size check that cannot fire for the Hawks
- **Severity:** low
- **Confidence:** Verified: grep outside tests by reviewer and verifier for the seven unused names; the `rosterCapacity` claim rests on reading `lineup.ts` and the ruleset's `ir.count` of 15 (the reviewer's scratch `d.mts` gave 30 for the Hawks; the verifier did not re-run it).
- **Location:** `packages/ingest/src/sleeper.ts` (`parseSleeper`), `packages/ingest/src/odds.ts` (`parseOddsApi`, `oddsApiUrl`), `packages/ingest/src/mlb/lines.ts` (`withDerivedMlbStats`), `packages/scoring/src/index.ts` (`compareCategories`, `rotoPoints`, `categoryValue`), `packages/rules/src/lineup.ts:63-65`, `packages/rules/src/lineup.ts:87`
- **What's wrong:** The seven named exports are kept and tested but used only in their own files; Sleeper is out of scope by CLAUDE.md and the odds API is a keyed service the $0 rule would need Kyle's OK for. `rosterCapacity` itself is in use (the planner, the Yahoo transactions and the trade grader call it), but it adds the IR count, which for the Hawks is a ceiling of 15, so the capacity is 30 and the `roster-too-large` check at line 87 cannot fire for a 16 to 20 man main roster. Only the bench overflow check catches that, and it can be excused when unfillable empty slots cover the overflow.
- **Suggested fix:** Delete the unused exports (or note why each is kept). Compute capacity for the main roster separately from players actually in IR slots.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; check the Python `mlb/` side and `tools/` for the names before deleting, and the three callers of `rosterCapacity` when its meaning changes.

#### H-17: Four different "is this player untouchable" matchers
- **Severity:** low
- **Confidence:** Verified: all four read by the reviewer and again by the verifier.
- **Location:** `packages/planner/src/nba/brainstorm.ts:700`, `packages/planner/src/nba/brainstorm.ts:864-868` (exact `nameKey`), `packages/planner/src/nba/counter-reply.ts:60-62` (normalized full name, or a listed last name alone), `packages/planner/src/nba/dynasty-plan.ts:268`, `packages/planner/src/nba/dynasty-plan.ts:404` (raw `Set.has(c.name)`, no normalization), `packages/autopilot/src/index.ts:194-200` (`isUntouchable`: full name or last name), `packages/planner/src/nba/deadline.ts` (`parseDeadlinePlan`: no check that a hand-written target's `give` avoids the list)
- **What's wrong:** Today the list is one name ("Darryn Peterson") and all four agree. They disagree as soon as a name carries an accent, a suffix or a different spelling between Fantrax, FODS and `front-office.json`: the dynasty plan's raw compare would silently stop marking the player, and the brainstorm's exact key and the counter-reply's last-name rule would differ on a suffixed name or a second player with the same last name. This is the protected-player rule, so one matcher should own it.
- **Suggested fix:** Export one `isUntouchable(name, list)` (the autopilot's) and use it in all four places and in `parseDeadlinePlan`. Add a test with an accented and a suffixed name.
- **Effort:** small (under an hour)
- **Risk of the fix:** The last-name rule is broader than the brainstorm's exact match; a second player sharing a listed bare last name would be protected too, which is the safe direction.
- **Depends on / fix together with:** S-02, H-18

#### H-18: `planPickups` takes Kyle's untouchables and never reads them
- **Severity:** low
- **Confidence:** Verified: grep by reviewer and verifier: `untouchable` appears in the planner file only at the input's declaration.
- **Location:** `packages/planner/src/nba/pickups.ts:123-124`, `apps/worker/src/lib/hawks-pickups.ts:212-213` (loads the list from `autopilot.json` and passes it)
- **What's wrong:** Nothing is wrong today, because the Hawks' pickups make no drops (a full roster means no offer), so no rostered player is at risk. But the input reads as if the protected list were enforced here; if drops are ever added back to this planner, a reader will assume the guard already exists.
- **Suggested fix:** Remove the input and the worker's load of it, or keep it with a one-line comment that it is unused while there are no drops, plus a test that fails if a drop is planned for a listed name.
- **Effort:** small (under an hour)
- **Risk of the fix:** None (a dead input).
- **Depends on / fix together with:** H-17

#### H-19: The baseball league's lineup shape, arbitration shares and bid multipliers live in three places with nothing tying them
- **Severity:** low
- **Confidence:** Likely: the TypeScript copies were verified by reading (reviewer and verifier); the reviewer compared them with the Python side and found them equal today, but the verifier did not re-compare the Python side or `rivals.json`, and the drift itself is a forecast.
- **Location:** `packages/planner/src/mlb/strength.ts:76-78` (hard-coded slots, 9 + 6 + 4 = 19), `packages/planner/src/mlb/strength.ts:6` (header says "15 daily starters"), `mlb/src/fa_mlb/league.py:20-21`, `mlb/src/fa_mlb/league.py:25`, `mlb/src/fa_mlb/league.py:112`, `leagues/baseball/rivals.json:9-16`, `mlb/src/fa_mlb/value.py:41` (`ARB_SHARE`), `packages/planner/src/mlb/rivals.ts` (year multipliers) against `packages/rules/src/baseball-bids.ts`, `packages/planner/src/mlb/pitching.ts:633-634` (`SEASON_DAYS = 187`, `CLUB_GAMES = 162`) against `leagues/baseball/lineups.json` `regularSeason`
- **What's wrong:** The TypeScript strength and rival numbers are meant to equal the Python model's (the values file is written by Python on its slots). A change on one side (a slot, a share, the 2028 season's length) silently makes the Sunday report, the rival tracker and the deadline plan disagree with the trade finder's tables. The header comment in `strength.ts` is already out of step with its own slot count.
- **Suggested fix:** Have `pnpm mlb:values` write the slot counts and shares into the values file and have TypeScript read them, or add one test that reads both sources and fails on a difference. Derive `SEASON_DAYS` from `regularSeason`, and use `@fa/rules`' multipliers in `rivals.ts`.
- **Effort:** medium (a few hours)
- **Risk of the fix:** Low.

#### H-20: The Yahoo trade pages are never tested on a real page (three skipped suites)
- **Severity:** low
- **Confidence:** Verified: `real-page.test.ts:259-261` name `trades-w06.html`, `review-w06.html` and `propose-w06.html`; the three `describe.skipIf` blocks are at 263, 280 and 294, and the files are not in the repo.
- **Location:** `packages/connectors/yahoo/test/real-page.test.ts:259-261`, `packages/connectors/yahoo/test/real-page.test.ts:263`, `packages/connectors/yahoo/test/real-page.test.ts:280`, `packages/connectors/yahoo/test/real-page.test.ts:294`
- **What's wrong:** The parsers for a pending trade offer, the trade review page and the propose-trade form are tested only on HTML written by hand. Trades are the last rung of the HypeSeason ladder, not yet on, and always wait for Approve, so a wrong parse would be a failed or misread trade that shows, not a silent one. The first real use would still be the first real test.
- **Suggested fix:** Record the three pages (sanitized with `tools/yahoo-sanitize.ts`) the next time a trade offer exists, before the trades rung is turned on. Until then say in `docs/HANDOFF.md` that the rung is unproven on real pages.
- **Effort:** small (under an hour, once a trade offer exists)
- **Risk of the fix:** None.

#### H-21: The prospect-rating tool can overwrite the live fit with no guard, and its scored run can be repeated
- **Severity:** low
- **Confidence:** Verified: by reading (nothing was run): `writeFileSync(values["write-fit"], ...)` has no `guardFitWrite`; the ledger entry is pushed after the results are printed and written; nothing refuses a second `--record`.
- **Location:** `tools/backtest-prospect-rating.ts:83-99`, `tools/backtest-prospect-rating.ts:103-127`, `tools/lib/fit-guard.ts`, `tools/backtest-nba-fo1.ts:126`, `apps/worker/src/lib/hawks-prospects.ts:18`
- **What's wrong:** Three gaps of the kind earlier audits closed in other tools. `--preview --write-fit fixtures/models/prospect-rating-v1.json` replaces the shipped fit (read by the worker at `hawks-prospects.ts:18`) with no `guardFitWrite`, no version bump and no check that the study passed. `--record` writes the study ledger entry after it has the results, so a run that looks bad could be dropped without a trace. `--record` can be run again on a study meant to have one scored run. The run on record did follow the rules; the tool does not enforce them. The overwrite needs an explicit flag naming the live file and would show as a git diff, so there is no silent path.
- **Suggested fix:** Route the fit write through `guardFitWrite`. Write the ledger entry before the outcomes are read, and refuse `--record` when the entry already exists.
- **Effort:** small (under an hour)
- **Risk of the fix:** A refit after new seasons will need the explicit override flag.

#### H-22: The GM session's output files are not ignored by git
- **Severity:** low
- **Confidence:** Verified: `.gitignore` has no `gm-out` line; `docs/GM-SESSION.md:174` says the output is never committed and line 191 writes `gm-out.sql` beside it.
- **Location:** `.gitignore`, `docs/GM-SESSION.md:174`, `docs/GM-SESSION.md:191`
- **What's wrong:** `gm-out.json` and `gm-out.sql` are written at the repo root each morning and hold other owners' DMs and draft replies. A session's `git add -A` at the end of a handoff would commit them.
- **Suggested fix:** Add both file names to `.gitignore`.
- **Effort:** small (under an hour)
- **Risk of the fix:** None.

#### H-23: Unused and undeclared dependencies
- **Severity:** low
- **Confidence:** Verified: the reviewer grepped every import against each `package.json`; the verifier spot-checked `csv-parse`, the three `@fa/core` entries, `fast-check` in `packages/backtest/test/nba-picks.test.ts` and root `@fa/decisions`, and did not re-check the planner, Yahoo and worker test imports.
- **Location:** `package.json` (root), `packages/backtest/package.json`, `packages/planner/package.json`, `packages/players/package.json`, `packages/connectors/fantrax/package.json`, `apps/pc-executor/package.json`
- **What's wrong:** Declared and never imported: root `@fa/decisions` and `@fa/pc-executor` (tools reach pc-executor by relative path); `csv-parse` in `packages/backtest`; `@electric-sql/pglite` as a devDependency of `packages/planner`; `@fa/core` in `packages/players`, `packages/connectors/fantrax` and `apps/pc-executor`. Imported and not declared, resolving only because the root hoists them: `@fa/connector-fantrax` in the planner's tests; `@fa/models` and `@fa/scoring` in the Yahoo connector's tests; `@fa/scoring` in the worker's tests; `fast-check` in the backtest package's tests. A stricter install, or a package moved out of the workspace, would break those tests.
- **Suggested fix:** Remove the unused entries and declare the missing ones as devDependencies in one PR. It changes the lockfile, so run `pnpm check` after.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; the lockfile changes.

#### H-24: 79 known vulnerability findings (66 distinct advisories), nearly all in dev tooling; nothing updates dependencies or pinned actions
- **Severity:** low
- **Confidence:** Verified: reviewer and verifier parsed `/tmp/audit/pnpm-audit.json` and read `/tmp/audit/outdated.log`; dependency paths were traced per advisory, and reachability was judged by reading, not by exploit.
- **Location:** `package.json` (root, `vitest`), `apps/worker/package.json` (`trigger.dev`, `@trigger.dev/build`), `packages/db/package.json` (`drizzle-kit`), `packages/connectors/fods/package.json` (`node-html-parser`), `apps/web/package.json` (`next`); no `.github/dependabot.yml`
- **What's wrong:** The audit reports 79 findings counted by dependency path (5 critical, 49 high, 22 moderate, 3 low), which are 66 distinct advisories (5 critical, 36 high, 22 moderate, 3 low). By top-level dependency: the `trigger.dev` CLI 66, `vitest` 6, `node-html-parser` 3, `@trigger.dev/build` 2, `drizzle-kit` 1, `next` 1. `trigger.dev` and `@trigger.dev/build` are devDependencies of `apps/worker`; the runtime `@trigger.dev/sdk` has none. Nearly all are in dev, build and deploy tooling that runs on a developer machine or the deploy runner on the repo's own files. Two reach runtime code but take no outside input: `css-what` (3 moderate, through `node-html-parser`, used by the FODS and Yahoo connectors, so in the worker's bundle and `apps/web`'s server code; a grep found no selector built from page text in `packages/connectors`), and `semver` (1 moderate, under `next > sharp`, which parses only its own version strings). The practical cost is noise that would hide a real advisory. Outdated of note: `trigger.dev` 4.8.10 → 4.9.9, `next` 16.4.6 → 16.5.3, `hyparquet` 1.14.0 → 1.35.2, `playwright` 1.64 → 1.66; majors waiting: `postgres` 4, `node-html-parser` 9, `typescript` 7, `fast-check` 5.
- **Suggested fix:** Bump `trigger.dev` and `@trigger.dev/*` to 4.9.x and `vitest` to a patched release (or pnpm overrides for `tar`, `vite` and `tinypool`), then re-run the audit. Add a monthly Dependabot config limited to security updates and the pinned action SHAs; it opens PRs and uses no Actions minutes while CI is manual.
- **Effort:** medium (a few hours)
- **Risk of the fix:** A Trigger.dev minor bump changes the deploy tool, so test one deploy. A vitest major may need config changes.

#### H-25: No linter or formatter
- **Severity:** low
- **Confidence:** Verified: no eslint, biome, prettier or editorconfig file at the root and no lint script; the reviewer's counts of type escapes and bare catches were not recounted by the verifier.
- **Location:** repo root (`package.json` scripts)
- **What's wrong:** TypeScript strict does most of the work and the code is consistent, so this is mild. What a linter would catch that nothing does now: unawaited promises in the worker's tasks and tools, unused imports, and the bare `catch {}` blocks (the reviewer counted 61, some swallowing on purpose). Type escapes outside tests are few by the reviewer's count: 14 `as never`, 21 `as unknown as`, 2 real `as any` (`tools/yahoo-rehearse.ts:46`), no `ts-ignore`.
- **Suggested fix:** Biome or ESLint with only the correctness rules (floating promises, misused promises, unused imports), run inside `pnpm check`. No formatting pass, to keep diffs small.
- **Effort:** medium (a few hours)
- **Risk of the fix:** The first run will flag existing code; fix or mark each case, do not disable rules wholesale.

#### H-26: Stale README and about 16.9 MB of saved Yahoo pages
- **Severity:** low
- **Confidence:** Verified: `README.md:18` reads "What exists so far (Phase 0)" with no mention of baseball; `fixtures/hypeseason/yahoo/*.html` total 16.9 MB (`git ls-files` sizes).
- **Location:** `README.md:18`, `fixtures/hypeseason/yahoo/team-6-w13.html`, `fixtures/hypeseason/yahoo/team-6-w05.html`, `fixtures/hypeseason/yahoo/players-w06.html`, `fixtures/hypeseason/yahoo/add-w13.html`, `fixtures/hypeseason/yahoo/drop-w13.html`, `AUDIT-*.md` (repo root, 247 KB)
- **What's wrong:** The README still describes "Phase 0" with four packages and no baseball team, which misleads a new reader (sessions read CLAUDE.md instead). The saved Yahoo pages keep 80-110 `<script>` blocks each that no parser reads; they were scanned for crumbs, ids, emails and tokens and none was found. The repo is small overall (1,327 files, 43 MB tree, 9.5 MiB pack), so this is tidiness.
- **Suggested fix:** Cut the README to a pointer at CLAUDE.md and `docs/HANDOFF.md`. Have the sanitizer strip `<script>` and `<style>` from new recordings. Move the old audit reports under `docs/history/`.
- **Effort:** small (under an hour)
- **Risk of the fix:** Re-recorded fixtures must keep every element the parsers read; leave the existing ones alone unless the tests pass on the stripped copies.

#### H-27: Small gaps in the operational tools' inputs
- **Severity:** low
- **Confidence:** Likely: the verifier confirmed the unchecked `Number(market)` at `tools/baseball-rivals.ts:41` and the today's-date default in the two build tools; the roster-paste point was read only at `import-roster.ts:55-59`, not traced to the saved snapshot.
- **Location:** `tools/baseball-rivals.ts:40-41`, `tools/hawks-deadlines.ts` (`--days`), `tools/import-roster.ts:55-59`, `tools/build-mlb-dynasty.ts:47`, `tools/build-mlb-values.ts:104`, `tools/fit-model.ts` (`fittedAt`)
- **What's wrong:** Three things. `--market abc` becomes `NaN` and flows into every rival's free-agent reach with no error; `--days` likewise. A pasted roster import appears to save the merged league snapshot under the pasted week although the other eleven teams come from an older import, so a later reader would take old rosters for that week's. The model builders stamp today's UTC date as `modelDate` / `fittedAt` when none is given, so the same inputs give a different file the next day (against the reproducibility rule, and a UTC date for a Pacific user).
- **Suggested fix:** Refuse non-finite numbers in the shared `cli-args` helper. Mark carried-over teams in the snapshot with their own week. Take the date from the input table's own date, or require `--date`.
- **Effort:** small (under an hour)
- **Risk of the fix:** None.
- **Depends on / fix together with:** B-15 (the date default is why its fixtures carry no real model stamp)

#### H-28: The same rule lives in two modules or files, with nothing keeping the copies equal
- **Severity:** low
- **Confidence:** Verified: by reading: `FLOOR_PA`, `FLOOR_OUTS`, `SHARE_W` and `mlb_share` are in both `pt.py` and `spring.py`; `studies/spring_share.py:25` imports `spring`'s copy. Actual drift is shown only by the `value.py` docstring; the two `mlb_share` bodies were not diffed.
- **Location:** `mlb/src/fa_mlb/pt.py:58-60`, `mlb/src/fa_mlb/pt.py:172-185`, `mlb/src/fa_mlb/spring.py:218-236`, `mlb/studies/spring_share.py:25`, `mlb/src/fa_mlb/value.py:6`, `mlb/src/fa_mlb/value.py:39`, `mlb/src/fa_mlb/league.py` and `value.py` (`HIT_SLOTS`), `mlb/src/fa_mlb/project.py` and `prospects.py` (`RELIEF_OUTS`), `mlb/src/fa_mlb/fods.py`, `offseason.py`, `spring.py`, `trade_offers.py` (`GWINNETT`), `leagues/baseball/offseason-2027.json` and `leagues/baseball/offseason-moves.json` (`taxLine` / `overMax`), `mlb/studies/hitter_rates_v1.py:29-30`, `mlb/studies/pitcher_rates_v1.py:27`
- **What's wrong:** The study `spring_share.py` validates `spring.mlb_share` while the tools project through `pt.mlb_share`, so a change to one silently invalidates the study behind the other. The budget lives in two JSON files, so the Python bids would be priced to one ceiling and the TypeScript gate would enforce another if only one file is edited. The rate studies re-type the batting point weights instead of reading the ruleset, so a scoring change would re-rank the tools' decisions but not the study that adopted the model. The one drift found so far is a docstring: `value.py:6` says "five best" against `REPL_N = 10`.
- **Suggested fix:** One home for each constant (`league.py` for slots and the team name, `pt.py` for the share), imported elsewhere. Have `offseason-moves.json` take the budget from the inputs file (or have `write_plan` rewrite it), and add a test that the two JSON files agree.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.
- **Depends on / fix together with:** H-02

#### H-29: Python dependencies are unpinned and there is no lock file
- **Severity:** low
- **Confidence:** Verified: `mlb/pyproject.toml:6-16` uses `>=` only, and `ls mlb/` shows no `uv.lock` or requirements file.
- **Location:** `mlb/pyproject.toml:6-16`
- **What's wrong:** `numpy>=2.0` and `duckdb>=1.1` (core) and `scikit-learn>=1.5` (in the optional `fit` extra) resolve to whatever is newest on the day the venv is made. The boosted trees of the playing-time fit and DuckDB's parquet ordering and float aggregation are sensitive to version, so a refit on a new machine can produce a different `pt-v1.json` from the same data and seed, against the rule that numbers are reproducible. The model files record a fit date, not the library versions.
- **Suggested fix:** Commit a `uv.lock` (free), and write the library versions into each model file's metadata at fit time.
- **Effort:** small (under an hour)
- **Risk of the fix:** None.

#### H-30: Test gaps on the Python paths that write files other jobs act on
- **Severity:** low
- **Confidence:** Verified for the CLI part (grep: no file in `mlb/tests` imports `fa_mlb.cli`): Likely for the rest: the reviewer listed the imports of all 14 test files and the test names of four of them; the verifier did not re-read the test names.
- **Location:** `mlb/tests/` (no test imports `fa_mlb.cli`, `report`, `savant`, `idmaps`), `mlb/tests/test_http.py`, `mlb/tests/test_bids.py:120`, `mlb/tests/test_trades.py:188-218`, `mlb/studies/pitching_matchups_v1.py:70-76`
- **What's wrong:** B-61 (the CLI crash), B-16 (the cache at a window's close), B-62 (`keep` through `moves` and the sheet), R-09 (a leftover pack file) and R-31 (`write_plan`) all sit in code no test reaches. `test_trades.py` tests `may_give` in isolation, never that `moves`, `young` or the sheet honour it. There is no parity test between `fa_mlb.scoring` and `@fa/scoring` on a shared fixture line; the only check is Python against Python. By the reviewer's reading the projection never produces `b_po`, `b_cyc`, `p_nh` or `p_pg`, which the ruleset scores, and a parity fixture would make that omission explicit.
- **Suggested fix:** A CLI smoke test per subcommand on a temp store. A golden stat line scored by both languages (a JSON fixture with the expected points, read by a vitest and a pytest). Tests for a kept player through `moves` and `from_tables`, an empty `write_plan`, a leftover `_packing.parquet`, and the cache at a window's close.
- **Effort:** medium (a few hours)
- **Risk of the fix:** None.
- **Depends on / fix together with:** H-01 (the tests must also be run somewhere), B-61, B-16, B-62, R-09, R-31

### U: UX and accessibility

#### U-01: A tap on a button gives no feedback in the home-screen app, and a second tap sends a second post
- **Severity:** low
- **Confidence:** Likely: every form read (plain posts, no client code, no `:disabled` style); what the second post's answer reads like was not traced per action, and nothing was tried on a phone.
- **Location:** `apps/web/components/DecisionButtons.tsx:28-32`, `apps/web/components/TodoList.tsx:30-34`, `apps/web/components/StopSwitch.tsx:15`, `apps/web/components/StopSwitch.tsx:20`, `apps/web/components/ReadButton.tsx:9-14`
- **What's wrong:** Approve, Reject, Done, Stop everything, the thumbs and the read buttons have no pending state. An app opened from the iPhone's Home Screen has no address or progress bar, so after a tap nothing changes until the 303 and the next page arrive, which can be several seconds on a cold function. A second tap sends the post again. The second post is safe in the ledger (conditional transitions, `liveDraft`), so the consequence is a confusing "already handled" flash rather than a wrong write. Severity is low (lowered from medium).
- **Suggested fix:** One small client component for the submit buttons: on submit, disable the form's buttons and show "Working…" on the tapped one. The post stays a plain form post to the fixed address so it still survives a deploy. Add a `:disabled` style.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low. A disabled button must not drop its `name` / `value` from the post: set the state after the submit event or carry the value in a hidden field.
- **Depends on / fix together with:** U-07 (the `:disabled` style)

#### U-02: Explanations a phone cannot reach: they live only in hover titles
- **Severity:** low
- **Confidence:** Verified: markup read by reviewer and verifier; grep counts 30 `title=` attributes in pages and components; `title` does not show on touch.
- **Location:** `apps/web/components/Strip.tsx:11-14`, `apps/web/lib/freshness.ts:72`, `apps/web/app/l/[league]/league/page.tsx:132`, `apps/web/app/l/[league]/league/page.tsx:137`, `apps/web/app/l/[league]/league/page.tsx:142-145`, `apps/web/app/l/[league]/league/page.tsx:200`, `apps/web/app/l/[league]/lineup/page.tsx:257-258`, `apps/web/app/autopilot/page.tsx:81`, `apps/web/components/ActivityTable.tsx:48`
- **What's wrong:** The site is phone first, yet the reason or next step often sits only in a `title` attribute. The red freshness chip's only instruction ("Start the PC loop or the cloud browser") is its title (`freshness.ts:72`), repeated for screen readers only; a trade idea's "salaries illegal / unclear" reason, the Autopilot page's tier notes and the full ledger note behind a 160-character cut are the same. The chip's own text already carries the age and the color (BUG-083) and the watchdog's notices carry the next step, so what is missing on touch is the reason and the remedy. Severity is low (lowered from medium).
- **Suggested fix:** For the strip, print the title text under the chips when a chip is amber or red. For the other chips and cut notes, use `<details>` (already used on the inbox and cap pages) or print the note under the row.
- **Effort:** small (under an hour) for the strip; medium (a few hours) for the rest
- **Risk of the fix:** Low; a little more text on the page.

#### U-03: Top-level pages have no loading state
- **Severity:** low
- **Confidence:** Verified: `find` gives only `app/app/[league]/loading.tsx` and `app/l/[league]/loading.tsx`; the verifier's own count for Home and the inbox is about 15 queries each.
- **Location:** `apps/web/app/page.tsx`, `apps/web/app/inbox/page.tsx`, `apps/web/app/inbox/[league]/page.tsx`, `apps/web/app/activity/page.tsx`, `apps/web/app/exceptions/page.tsx`, `apps/web/app/system/page.tsx`, `apps/web/app/autopilot/page.tsx`, `apps/web/app/report/page.tsx`, `apps/web/app/devices/page.tsx`, `apps/web/app/baseball/**/page.tsx`
- **What's wrong:** Home, the inbox (where every push lands through `/n/<id>`), Activity and the baseball pages send nothing until all their reads finish. It is the same "a tap shows nothing" that `loading.tsx` fixed for the league pages on Dec 1.
- **Suggested fix:** Add a root `app/loading.tsx` with the same one-line "Loading…"; it covers every page without its own.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; `ScrollToHash` already handles the hash after streaming.
- **Depends on / fix together with:** P-07

#### U-04: A league's 17 tabs sit in a strip with a hidden scrollbar, and the current tab is not brought into view
- **Severity:** low
- **Confidence:** Likely: markup and CSS read by reviewer and verifier (17 Hawks tabs, the scrollbar hidden, no scrolling effect in `NavLinks`); not viewed on a phone.
- **Location:** `apps/web/app/l/[league]/layout.tsx:26-35`, `apps/web/app/globals.css:169-170`, `apps/web/components/NavLinks.tsx:11`
- **What's wrong:** On a phone about four tabs fit and nothing shows that 13 more exist to the right. Because every tab tap is a full page load, the strip starts at the left again: after opening Deadline or Admin the highlighted tab is off screen and the next tab over needs the same long swipe.
- **Suggested fix:** Scroll the `aria-current` tab into view on load (an effect in the `NavLinks` client component), add a fade on the strip's right edge, and consider grouping the Hawks' front-office tabs behind one tab or a second row.
- **Effort:** small (under an hour) for the scroll and the fade
- **Risk of the fix:** Low.
- **Depends on / fix together with:** O-05

#### U-05: Activity shows the newest 100 moves and the inbox the newest 200 alerts, with no way to older ones and a count that reads as the total
- **Severity:** low
- **Confidence:** Verified: queries and headings read by reviewer and verifier.
- **Location:** `apps/web/components/ActivityTable.tsx:14`, `apps/web/components/Inbox.tsx:24`, `apps/web/components/Inbox.tsx:58`
- **What's wrong:** Activity is `limit(100)` and the inbox `limit: 200`, with no "older" link in either. All leagues together pass 100 rows in a few weeks, after which older moves open only by typing their address. The inbox heading "Earlier · {rows.length}" reads as if 200 were all there is, and all 200 cards render on every open.
- **Suggested fix:** Add `?before=<time>` paging with an "Older" link to both lists, show 50 at a time in the inbox, and say "newest 100" when the list is cut.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low.

#### U-06: A lineup that fails the rules check comes back with every slot choice reset
- **Severity:** low
- **Confidence:** Likely: action and page read by reviewer and verifier; not exercised in a browser. NFL leagues only.
- **Location:** `apps/web/app/l/[league]/lineup/actions.ts:17-20`, `apps/web/app/l/[league]/lineup/actions.ts:33-41`, `apps/web/app/l/[league]/lineup/page.tsx:82-120`, `apps/web/lib/flash.ts:17`
- **What's wrong:** "Save my lineup" posts up to 16 slot choices. When the validators refuse it or a newer plan arrived, the action redirects to `/l/<league>/lineup?flash=…` with no slots and no hash, and the editor renders from the plan's best again: Kyle's choices are gone, the reason may be cut at 300 characters, and the page lands at the top instead of on the editor.
- **Suggested fix:** On a refusal, carry the posted slots back as query parameters (as the Hawks' trade grader does) and use them as the selects' defaults; add `#own-lineup` to the return address so `ScrollToHash` lands on the form.
- **Effort:** small (under an hour)
- **Risk of the fix:** Low; the slots are validated again on the next save.

#### U-07: Small accessibility gaps: dimmed rows under 4.5:1, a disabled button looks enabled, amount inputs weakly labelled, no skip link
- **Severity:** low
- **Confidence:** Verified: the verifier computed the contrast (`node /tmp/audit/verify-3/c.mjs`): `--muted` at 0.55 opacity gives 3.54 to 3.85:1 on the three grounds, lower than the reviewer's hand figure of 4.1; CSS and markup read.
- **Location:** `apps/web/app/globals.css:5`, `apps/web/app/globals.css:294`, `apps/web/app/l/[league]/lineup/page.tsx:196`, `apps/web/components/ReadButton.tsx:14`, `apps/web/components/HawksTrades.tsx:265-281`, `apps/web/app/layout.tsx`
- **What's wrong:** The stylesheet's header says every text color passes 4.5:1, but the dimmed rows (`.prow.dim { opacity: 0.55 }` and the same opacity on a starter tile) come to about 3.5 to 3.9:1. `globals.css` has no `:disabled` rule, so the disabled "Reading…" button looks tappable. The amount inputs in `HawksTrades.tsx` share a `<label>` with a select; the verifier corrected the original claim: each has a placeholder, which browsers use as a fallback accessible name, so they are weakly labelled, not unlabelled. There is no skip link before up to 17 tab links.
- **Suggested fix:** Dim with a color (as `tr.dim` already does) instead of opacity; add a `.btn:disabled` style; give each amount input an `aria-label`; add a "Skip to content" link.
- **Effort:** small (under an hour)
- **Risk of the fix:** None.
- **Depends on / fix together with:** U-01

#### U-08: A form's answer stays in the address, so a reload or Back shows it again
- **Severity:** low
- **Confidence:** Verified: `withFlash` / `readFlash` and `Flash.tsx` read by reviewer and verifier: the query is read on every render and `ScrollToHash` does not touch the address.
- **Location:** `apps/web/lib/flash.ts:17-26`, `apps/web/components/Flash.tsx:5-13`
- **What's wrong:** After Approve the page is `/…?flash=Approved…&tone=good`. Pulling to refresh, coming back to the app later (iOS restores the last address) or pressing Back shows "Approved. …" again above a list that no longer has that move, which reads as if something was just approved.
- **Suggested fix:** In the existing `ScrollToHash` client component, after the first paint drop `flash` and `tone` from the address with `history.replaceState`; the message stays on screen until the next load.
- **Effort:** small (under an hour)
- **Risk of the fix:** None.

#### U-09: Inline text links beside buttons are under the 44px tap size
- **Severity:** low
- **Confidence:** Verified: markup and CSS read by reviewer and verifier, and re-read for this report (a bare `<a>Grade</a>`, a 6px gap, then the two buttons); the mis-tap is plausible, not observed.
- **Location:** `apps/web/app/l/[league]/league/page.tsx:236-240`, `apps/web/app/l/[league]/league/page.tsx:119`, `apps/web/app/l/[league]/trades/page.tsx:147`, `apps/web/app/l/[league]/trades/page.tsx:153`, `apps/web/app/app/[league]/page.tsx:275`, `apps/web/components/LeagueTalk.tsx:62`, `apps/web/app/globals.css:54`
- **What's wrong:** A bare `a` has no min-height, while `.btn` and `.more a` have 44px. "Grade" is a 16px word 6px from the Like and Decline buttons, so a near miss on a phone drafts a WordPress post or hides the idea for good (the decline has no undo on this page).
- **Suggested fix:** Give those links the `.btn` class or a 44px min-height with padding, and widen the gap between "Grade" and the two buttons.
- **Effort:** small (under an hour)
- **Risk of the fix:** None.

## 4. Performance opportunities

Measured baseline, Dec 17 2026: the whole production database is small (snapshots 2,810 rows / 52 MB with indexes and TOAST, actions 113 rows, action_events 416, notifications 165; the free plan allows 500 MB). The site's client JavaScript is 952 KB raw / 306 KB gzip in total, of which 32 KB is the app's own; the rest is Next and React. The full test suite takes 343 s. So nothing is slow because of volume today; the gains are in work repeated needlessly and in the Browserless budget.

### Quick wins, ranked by payoff for effort

1. **B-01** The baseball desk is started every hour, not once a morning (critical). Listed as a bug, but it is also the largest saving available: about 30-45 Browserless units a day (estimate from the repo's own per-read figure) for a one-line key change plus a stored-read guard.
2. **P-01** The home-screen app's start page downloads the whole league map, league talk and five more snapshots to show a few numbers (medium). The start page of the home-screen app; the field-level read helper already exists.
3. **O-04** The signed-in FODS session is not kept between runs, so each browser signs in again (low). Saves one connection and one password entry per FODS browser, and shrinks R-05.
4. **O-02** Large snapshot payloads are read whole where a few fields or one row would do (low).
5. **P-08** Sequential queries on eight pages that could run together (low).
6. **P-07** A league page shows nothing until the layout's sequential queries finish; "Loading…" comes after them (low).
7. **P-06** Home and every Hawks league page read the whole daily plan (and the NFL plan) for a handful of fields (low).
8. **O-06** The home-screen app's start address costs an extra request (low).
9. **O-03** Two dispatch schedules run every 10 and 15 minutes all year, mostly to do nothing (low).
10. **O-07** After a confirmed lineup save the pass re-reads all 12 team pages (low).
11. **O-08** The trade brainstorm recomputes each team's unchanged "before" lineup value for every candidate and season (low).
12. **O-09** Each of 80 test files builds its own migrated test database (low).
13. **P-03** Several tables only grow; the inbox's system rows are never cleared (low).
14. **P-04** Baseball snapshots grow without a prune, and the hourly Slack read reloads 120 days of messages each time (low).
15. **P-05** Hourly snapshots that are never pruned (low).

### Larger changes

1. **O-01: cache snapshots on the site.** Snapshot rows never change once written, yet every view downloads them again and every page is `force-dynamic`. A cache keyed by snapshot id (per instance, or Next's data cache with tags per kind) would make repeat views nearly free and is what makes `revalidatePath` (H-07) mean something. Cost: a medium change touching every data loader, and care that the to-do and Approve state, which do change, are never cached. Do P-01 first; it shrinks what needs caching.
2. **O-05: client-side navigation and self-hosted fonts.** Every link is a full page load and the fonts block on a third-party stylesheet. Moving links to the framework's link component and the fonts to `next/font` would make tab switches feel instant on the phone. Cost: a medium pass over every page, and each form's post-and-redirect flow needs re-testing.
3. **P-12: let the Python commands share one built pipeline.** Each `fa-mlb` command rebuilds projections from cached HTTP bodies. Persisting the projected frame once per day (keyed by inputs) would cut `spring` and `prospects` most. Cost: a day or more, and a cache-invalidation rule that has to be right, because stale values feed bids.
4. **P-02 / P-09 / P-10: push filters into SQL and add a season/week column or index for the readers that scan a whole kind.** Not needed at today's sizes; it becomes worth it after a second NFL season of rows. Cost: a migration and changes to three readers.
5. **One pruning policy for snapshots (P-03, P-04, P-05).** Not a restructure, but it needs a decision per kind on what history the studies and the site still read. Unlocks staying inside Supabase's 500 MB without thought for years.

## 5. Suggested fix order

Each batch is sized for one session. Critical and high items come first. Within a batch the order given is the order to fix in.

### Batch 1: stop what is costing you today (do first, one session)
Small fixes to things that are live in production now. B-01 and R-12 must go together: fixing the hourly start alone exposes R-12 (one failed desk read then stops the baseball morning). B-02 needs a decision on how long each kind may wait before it expires.

- **B-01** The baseball desk is started every hour, not once a morning (critical)
- **R-12** One failed desk read stops the whole baseball morning (bids, rival tracker, deadline plan) for the day, once the hourly start is fixed (low)
- **R-13** A failed deadline plan is not built again that day, so the trade agent silently loses its deadline pitches (low)
- **B-02** Rows waiting on Kyle's Approve never expire, and the lapsed ones are read as live (high)
- **R-01** `recordIntent` and the row's first step are two transactions; a failure between them strands the move in `proposed` (medium)
- **B-19** The offseason moves run marks itself done before it records anything, so a stop part way loses the rest of the day's moves (low)
- **B-31** A Hawks thumbs-up (or Ask Memphis) whose second write fails leaves a `proposed` row that answers "Already on your to-do" forever, with nothing on the to-do (low)

### Batch 2: money and FODS write safety
Everything that could spend past a limit or confirm a FODS write that did not happen. B-04 before S-04 (the send-time check reuses the corrected total). B-03 and B-26 share the same confirm path. R-05, S-06 and O-04 all touch the FODS sign-in and are simplest done together.

- **B-04** Gwinnett's $264M ceiling check ignores bids already out on targets later in the plan's order (high)
- **S-04** The $264M ceiling is checked when a bid is proposed, not when it is sent; pickup bids never reach the autopilot's ceiling limit (low)
- **B-56** Gwinnett's pickup bids share no budget: each idea is checked against the whole room, and bids already out are not counted (low)
- **B-54** Gwinnett's planned tenders are counted twice once FODS shows them in dollars (low)
- **B-55** The baseball deadline plan reads a missing Total Payroll as $0 (low)
- **B-03** A G-League waive is confirmed "gone" whenever the player page after the post lacks one banner, even when the post never answered (high)
- **B-26** A waive already "pending" is confirmed from a guessed phrase, before the page is checked for the player or the Hawks (low)
- **B-27** The G-League bid's budget check is skipped when the budget table does not parse (low)
- **B-07** The auto-swap drop's "never a rookie" check passes when the player is not found on the My Team read (medium)
- **B-11** A G-League auction that closed without a "signed" post stays `open` forever once the player is bid on again; the plan auto-raises into it and holds its money and spot (medium)
- **B-24** Baseball call-up and activation guards pass when the roster counts do not parse (low)
- **B-30** An open offer to a player counts as "confirmed" whatever its terms, and unknown statuses count as open (low)
- **R-05** A refused FODS sign-in is typed again on every executor pass, and the approved FODS move stalls with no word from the executor (medium)
- **S-06** Any FODS page with a password field is treated as the sign-in page, and the login is typed into it (low)
- **S-07** The write gates check the path or method only, not what is sent (low)
- **R-18** FODS in-page POSTs have no time limit, and the form POST follows redirects (low)
- **O-04** The signed-in FODS session is not kept between runs, so each browser signs in again (low)

### Batch 3: messages sent as you, and the trade agents
Slack sends, reply reading and the protections on who can be offered. B-08 and B-09 are the same send path. B-14, B-62, B-63, B-64, H-17 and B-17 are all 'who is protected' and want one shared matcher (do H-17 first).

- **B-08** A timeout or 5xx on a Slack send is recorded and pushed as "Slack refused it, nothing sent" (medium)
- **B-09** `sendDm` compares the re-read text to the raw text, so a sent message with `&`, `<`, `>` or a link is recorded as failed (medium)
- **R-10** The "sending" note is not a claim: two passes can both write it and both send (low)
- **B-06** A move rejected or expired while an executor is sending it ends `cancelled` / `expired` although the platform has it (medium)
- **B-12** One reply in a baseball DM is read as the answer to every earlier pitch in that DM (medium)
- **B-13** `readReply` reads common refusals as "yes" and some acceptances as "pass" (medium)
- **H-17** Four different "is this player untouchable" matchers (low)
- **B-17** The untouchable list matches a full name exactly, so a variant of Peterson's name passes (low)
- **B-14** DL Hall's "never offered" is not known to any TypeScript code; the deadline plan protects him only while he stays in the top six (medium)
- **B-62** `keep` and core protections are applied in `get_ideas` only; the salary "moves", the reading tables and the offer sheet do not re-check them (low)
- **B-63** Salary-dump "moves" select the best players because the dump screen and the computed core screen exclude each other (low)
- **B-64** The offer sheet drops the finder's 2027 budget flag, and the trade agent has no ceiling test for a pitch (low)
- **B-22** The Hawks trade agent never applies the per-owner pitch limits (low)
- **S-02** A GM-session reply can carry a trade proposal (Peterson included) that is never graded or checked against the untouchable list (medium)
- **S-03** Nothing in code keeps the Hawks' trade pitch behind Kyle's Approve; one tier value in `autopilot.json` decides it (low)
- **B-45** `checkGmReply` refuses every trade that includes a player with a name suffix (Jr., III) (low)
- **B-46** `readThrough` and `ranAt` in the GM hand-off are accepted with no bounds (low)
- **H-18** `planPickups` takes Kyle's untouchables and never reads them (low)

### Batch 4: Gwinnett's automatic lineups, before Opening Day (Mar 24 2027)
Nothing here bites until the season, but all of it should be closed before lineups save themselves. B-10 needs your decision (accept the ruleset, or block auto saves on a draft).

- **B-05** Gwinnett's lineup is not saved again the same day once its ledger row has ended (medium)
- **R-02** One failed or late-booked morning run means no Gwinnett lineup run that day, and the push says the opposite (medium)
- **R-03** Gwinnett's automatic lineup save ignores open blocking exceptions (medium)
- **R-04** The watchdog watches no baseball run, and the baseball tasks report their failures as successful runs (medium)
- **B-10** The baseball ruleset is a draft with disputed scoring and lock provisions, and nothing stops it from driving auto lineup saves (medium)
- **B-20** The lineup run's failure push says "lineup was not set" when the lineup was saved and confirmed (low)
- **B-21** The pickup push promises a raise after an outbid that nothing in season makes (low)
- **B-29** A wanted baseball lineup naming one player twice is saved, then reported as failed (low)
- **B-28** Baseball roster status is read from the status text's prefix before the injured-list words (low)
- **B-52** An activation from FODS's IL is proposed as a clean one-tap move with a full 40-man or six starters; the planner's 40-man check is dead code (low)
- **B-53** A reliever-rated pitcher who is MLB's probable starter is valued 0 for the day and benched (low)
- **B-44** MLB schedule's `startTimeTbd` is parsed and never read, so a placeholder start time is used as the real first pitch (low)
- **R-29** The baseball desk's calendar countdown pushes need the desk to run on the exact day (low)
- **B-57** The baseball desk says "No pending free-agent bids" and "Nobody on the waiver wire" when those pages were not read (low)
- **B-58** An empty but valid ESPN injury list marks every watched player as off the list, then rings again for long injuries (low)
- **P-11** Monday's pickup check prices every unowned pitcher in the rates file while the FODS browser is open (low)

### Batch 5: your decisions on access
Not code so much as choices only you can make: whether sessions keep unrestricted SQL on production (your Oct 29 standing instruction), and the Trigger.dev token's branch guard.

- **S-01** Sessions that read other owners' Slack messages can run any SQL on production with no prompt (high)
- **H-22** The GM session's output files are not ignored by git (low)
- **S-13** The Trigger.dev runs workflow uses the production token from any branch (low)

### Batch 6: the site
Sign-in and headers first (S-08 to S-11), then the start page's speed (P-01, then O-01 which builds on it), then the UX items. H-06 before S-09.

- **S-08** A button tapped after the session cookie ran out is dropped without a word, the Stop button included, and leaves no tap-trail row (low)
- **S-10** The session cannot expire or be revoked on the server, and `/login` has no throttle or record of failed tries (low)
- **S-11** No security headers on any response; the approval page can be cached and framed (low)
- **H-06** Every page and two routes rest on the middleware alone; `isSignedIn` is still dead code (low)
- **S-09** `app/autopilot/actions.ts` is a `"use server"` module again: Stop and Resume are server actions with no session check of their own (low)
- **R-19** The approval link's POST and GET have no error handling, and the link page never says what the move is (low)
- **R-20** Wakes after an Approve run one after another with a 5-second timeout each, after the tokens are already taken (low)
- **R-21** A Slack rate limit or an HTML error page fails the push with an opaque message and no retry (low)
- **R-22** The database pool has no idle timeout and only the 30-second default connect timeout (low)
- **B-32** `sendTestPush` puts the error's own text in the address (low)
- **B-33** The baseball league shows a permanent amber "no plan yet" chip (low)
- **B-34** The Autopilot page leaves out the G-League season budget and the must-have ceiling (low)
- **P-01** The home-screen app's start page downloads the whole league map, league talk and five more snapshots to show a few numbers (medium)
- **P-06** Home and every Hawks league page read the whole daily plan (and the NFL plan) for a handful of fields (low)
- **P-07** A league page shows nothing until the layout's sequential queries finish; "Loading…" comes after them (low)
- **P-08** Sequential queries on eight pages that could run together (low)
- **P-09** The freshness strip and the System page aggregate over every snapshot row of their kinds, and those kinds are never pruned (low)
- **P-10** Activity and trade history load every roster import since the oldest listed row (low)
- **O-01** Snapshots never change after they are written but are downloaded again on every view; nothing on the site is cached (medium)
- **O-05** Every link is a full page load; the fonts come from a blocking third-party stylesheet (low)
- **O-06** The home-screen app's start address costs an extra request (low)
- **H-07** `revalidatePath` is called in every action although no page is cached (low)
- **H-08** The build warns that `middleware.ts` is a deprecated file convention in this Next version (low)
- **U-01** A tap on a button gives no feedback in the home-screen app, and a second tap sends a second post (low)
- **U-02** Explanations a phone cannot reach: they live only in hover titles (low)
- **U-03** Top-level pages have no loading state (low)
- **U-04** A league's 17 tabs sit in a strip with a hidden scrollbar, and the current tab is not brought into view (low)
- **U-05** Activity shows the newest 100 moves and the inbox the newest 200 alerts, with no way to older ones and a count that reads as the total (low)
- **U-06** A lineup that fails the rules check comes back with every slot choice reset (low)
- **U-07** Small accessibility gaps: dimmed rows under 4.5:1, a disabled button looks enabled, amount inputs weakly labelled, no skip link (low)
- **U-08** A form's answer stays in the address, so a reload or Back shows it again (low)
- **U-09** Inline text links beside buttons are under the 44px tap size (low)

### Batch 7: the Hawks jobs' reliability and housekeeping
Silent failures, the shared executor slot, and pruning. P-03, P-04 and P-05 are one pruning change.

- **R-06** hawks-slack swallows every non-auth failure and returns success; nothing watches it (medium)
- **R-14** Lineup saves and Approve taps share one concurrency slot with long reads (low)
- **R-15** One executor pass can outrun its 300-second limit (low)
- **R-16** A DPE flag is stored before its push, so a failed push is never sent (low)
- **R-17** hawks-league reports success on any error; hawks-grade waits silently on a postponed game (low)
- **B-23** A UTC clock time in text written for Kyle (low)
- **B-25** The Fantrax "signed out" test matches ordinary words ("assigning", "re-signing", "designing") (low)
- **S-05** The Browserless token can reach stored error text when BROWSERLESS_URL is an http(s) address (low)
- **P-03** Several tables only grow; the inbox's system rows are never cleared (low)
- **P-04** Baseball snapshots grow without a prune, and the hourly Slack read reloads 120 days of messages each time (low)
- **P-05** Hourly snapshots that are never pruned (low)
- **O-02** Large snapshot payloads are read whole where a few fields or one row would do (low)
- **O-03** Two dispatch schedules run every 10 and 15 minutes all year, mostly to do nothing (low)
- **R-11** The database client has no statement, lock or idle timeout (low)
- **H-03** Most of the autopilot's limits in `autopilot.json` are never enforced (low)
- **H-05** Per-row history queries, serial plan queries, and a crash window that blocks a G-League player for 14 days (low)

### Batch 8: rules and data intake
Hardening of the rules checks and the fetch layer. B-41 and B-42 go together (rolling the ruleset to a new season).

- **B-40** `checkTradeSalary` answers "legal" for NaN salaries or payroll, accepts negative salaries, and does not check the date's format (low)
- **B-41** The trade deadline never reopens, so trade checks answer "illegal" after the season until the ruleset is rolled by hand (low)
- **B-42** Ruleset version selection by date exists but nothing uses it, and its season key does not match how the Hawks ruleset is keyed (low)
- **B-43** Trade checks do not test a given pick against the picks the team owns, and accept a pick from a past draft (low)
- **R-26** `fetchText` accepts and caches empty and non-HTML error bodies, with no retry and no stale-cache fallback (BUG-214's fix holds only for HTML) (low)
- **R-27** `parseGames` throws on an unparsable kickoff time and silently turns a blank one into 1:00 PM ET (low)
- **R-28** Parsers and loaders accept an empty or renamed-column file as "no rows", and an unknown injury status as healthy (low)
- **H-12** The ruleset loader does not check the sources of eight optional cap blocks, nor that eligibility tokens are known (BUG-217's fix was partial) (low)
- **H-13** `data-nflverse` has its own lenient number parser, the twin of BUG-213, left unfixed (low)
- **H-14** Gwinnett's $244M tax line and $20M allowance are written in six files (low)
- **H-15** Ruleset quotes are never word-checked against their source documents (only intakes are) (low)
- **H-16** Unused exports in ingest and scoring, and a roster-size check that cannot fire for the Hawks (low)
- **S-12** The data-source terms gate is open by default, templated sources never match their real URLs, and `oddsApiUrl` puts the key in the URL (low)

### Batch 9: the planner's smaller bugs (Hawks and NFL)
Independent small fixes; any order.

- **B-47** The finish-odds "same random numbers whatever the μ" claim breaks on ties and on a zero uniform (low)
- **B-48** A Done/Dead close on an offer row is lost when another team's older offer in the same group DM or thread leaves the talk window (low)
- **B-49** The "Another league" push fires on ordinary trade talk: the recruiting words are matched without word boundaries (low)
- **B-50** A feed trade marks a multi-version offer Dead when only one version's player moved, matching by name alone (low)
- **B-51** `optimizeLineup` throws away the whole optimum when a player on IR is no longer IR-eligible (latent: no league reaches it today) (low)
- **B-59** The news-roles study drops an adopted rule's values when two adopted rules share a block (low)
- **B-60** A week-17 rank scrape dated in January is dropped from its season and offered to the next one (low)
- **P-02** The Tuesday counterfactual loads every action row and every plan / trade-ideas / roster-import snapshot of the league, payloads included, and filters in JS (medium)
- **O-08** The trade brainstorm recomputes each team's unchanged "before" lineup value for every candidate and season (low)

### Batch 10: the Python baseball model
H-01 first (get its tests running somewhere), then B-15 (rebuild the stale fixture), then the rest.

- **H-01** The Python model's tests run nowhere (medium)
- **B-15** The dynasty fixture and the deadline plan's price are from an older model than the values fixture ($177,858 per point against $158,018) (medium)
- **B-16** A cached copy fetched while its window was still open is kept forever once the window closes (medium)
- **R-09** A crash during `pitches pack` leaves `_packing.parquet` in the day folder, where the next pack reads it as a day file (medium)
- **H-02** The 2027 season, its dates and several money constants are hard-coded in code that will run in 2028 without failing (medium)
- **B-61** `fa-mlb pitches pull` with no `--seasons` crashes because a second `_seasons` replaces the first (low)
- **B-65** Money rounded to $M at two decimals and converted back loses up to $5,000 at each of three sites (low)
- **B-66** The playing-time study's 2- and 3-season horizons train on labels later than the test rows' as-of (low)
- **B-67** The replacement-level file can be written from an unfinished season, and its checksum is never verified on load (low)
- **B-68** `trade_offers.from_tables` pairs filtered offers with unfiltered CSV rows when removing alternatives already listed (low)
- **R-31** `bids --write-plan` replaces the autopilot's bid list with whatever the run produced, with no floor and no atomic write (low)
- **R-32** Result tables and cache files are overwritten in place, and an empty result overwrites a good table (low)
- **R-33** Errors swallowed or misreported in the HTTP layer and the draft history (low)
- **H-19** The baseball league's lineup shape, arbitration shares and bid multipliers live in three places with nothing tying them (low)
- **H-28** The same rule lives in two modules or files, with nothing keeping the copies equal (low)
- **H-29** Python dependencies are unpinned and there is no lock file (low)
- **H-30** Test gaps on the Python paths that write files other jobs act on (low)
- **S-14** DuckDB statements are assembled with f-strings from file paths (low)
- **P-12** Every CLI command rebuilds the whole pipeline from cached HTTP bodies; `spring` and `prospects` are the slow ones (low)

### Batch 11: Yahoo, before next NFL season
HypeSeason's season is ending and every move waits for Approve, so this can wait until summer. R-07 and H-10 both need real pages captured first.

- **R-07** Waiver claims are live on Approve but are confirmed from Yahoo markup nobody has captured (medium)
- **H-10** The three skipped real-page suites are the whole trade path, and other pages the executor posts to are still guesses (open BUG-110) (low)
- **H-20** The Yahoo trade pages are never tested on a real page (three skipped suites) (low)
- **B-35** A stream's "start him" lineup save ignores a type pause on set_lineup and the set_lineup ladder level (low)
- **B-36** The save's week guards pass when the week cannot be read (low)
- **B-37** A pickup target outside Yahoo's first 100 available players at the position cannot be added (low)
- **B-38** The add/drop confirmation is posted even when no submit control was found (low)
- **B-39** UTC timestamps reach Kyle through the ledger (low)
- **R-23** A roster import is saved as the newest one even when my team resolved to zero players (low)
- **R-24** The sign-in exception only clears through `login` or `export-session` (low)
- **R-25** The PC executor's command-line arguments are not validated (low)
- **H-09** `manual_overrides` is written on every import and read by nothing; its detection goes quiet after the first lineup row of a week (low)
- **H-11** Dead exports, repeated helpers and stale "UNVERIFIED" headers in the Yahoo connector (low)
- **O-07** After a confirmed lineup save the pass re-reads all 12 team pages (low)

### Batch 12: tooling and tests
R-08 first (it guards every later migration).

- **R-08** `pnpm db:check` reports nothing pending when a migration with an older journal time was never applied (medium)
- **R-30** Deploy jobs runs a typecheck and a migration check only; nothing mechanical shows the tests passed (low)
- **H-04** The race regression tests cannot fail: PGlite runs transactions one at a time (low)
- **H-21** The prospect-rating tool can overwrite the live fit with no guard, and its scored run can be repeated (low)
- **H-23** Unused and undeclared dependencies (low)
- **H-24** 79 known vulnerability findings (66 distinct advisories), nearly all in dev tooling; nothing updates dependencies or pinned actions (low)
- **H-25** No linter or formatter (low)
- **H-26** Stale README and about 16.9 MB of saved Yahoo pages (low)
- **H-27** Small gaps in the operational tools' inputs (low)
- **O-09** Each of 80 test files builds its own migrated test database (low)
- **B-18** A stored registry that no longer parses cannot be repaired by Set up database, even with registry_from_file (low)

## 6. Not covered

- **The 11 open pull requests** (208, 229, 230, 232, 246, 252, 262, 264, 265, 266, 270): `main` only. PR #246 holds a fix for B-01 and PR #252 touches the restructure path; neither was read.
- **Python could not be run.** There is no Python environment in the container and installing packages was out of scope beyond the frozen Node lockfile; duckdb, pyarrow and scikit-learn are absent. `pytest` (14 files) was not run and every Python finding rests on reading, stdlib scripts and the committed data files.
- **Nothing live was exercised.** No request was made to Slack, FODS, Fantrax, Yahoo, ESPN, MLB, Browserless or Trigger.dev. Browserless unit counts are the repo's own estimates. True database concurrency could not be exercised (PGlite runs one transaction at a time), so race findings rest on reading and on interleavings run in sequence.
- **Not visible from here:** GitHub repository settings, Vercel and Trigger.dev settings and env var values, the Supabase connector's database role and Supabase's pooler timeouts.
- **Git history is shallow** (232 commits, Dec 6-17 2026), so the secret scan of history covers only those days. The working tree was scanned in full.
- **No linter exists** in the repo, so none was run (H-25).
- **Query plans** were not taken; the database is too small for them to mean anything (largest table 2,810 rows).
- **No device testing:** the site was not opened on a phone; UX findings come from the markup and CSS.

Files skipped or only skimmed, by area, as each reviewer and verifier reported them:

**Database, ledger, core, autopilot; worker (baseball, bookings, scans, watchdog)**

- `leagues/leagues.json`: the `schedule` and `teamNames` blocks were not read line by line (only the registry, ladder and notes).
- `packages/db/drizzle/meta/*_snapshot.json`: not read; covered by the `drizzle-kit generate` drift check.
- Tests in `packages/db/test`, `packages/core/test`, `packages/autopilot/test`: only `rls.test.ts` and the start of `settings-race.test.ts` were read. The quality of the tests for the worker's baseball area was not examined.
- Read only in the parts named, for context: `apps/worker/src/trigger/hawks-slack.ts` (34-60), `apps/worker/src/trigger/hawks-execute.ts` (249-253, 280-433), `apps/worker/src/trigger/hawks-grade.ts` (33-50), `apps/worker/src/lib/{auto.ts,autopilot.ts,prune.ts,registry.ts}`, `apps/worker/src/lib/pitch-send.ts` (166-238), `apps/worker/src/lib/env.ts` (season helpers), `apps/worker/src/lib/browserless.ts` (40-60), `packages/db/src/{exceptions.ts,read-requests.ts}` (parts), `packages/planner/src/mlb/offseason-moves.ts` (201-345), `packages/planner/src/mlb/pickups.ts` (120-205), `packages/connectors/fods/src/baseball-lineup.ts` (`setBaseballLineup`), `packages/autopilot/src/index.ts` (grep only, by the worker reviewer). The DB reviewer read callers in `apps/worker`, `apps/web`, `packages/connectors/yahoo` and `packages/planner` only where they use the ledger, pauses, leases or `decide`.
- Not examined: the connectors' page parsing and write gate (`packages/connectors/fods`, `packages/connectors/yahoo`), `packages/planner` lineup / pitching / trade-agent logic, `apps/worker/src/lib/push.ts`, `apps/worker/src/lib/wake.ts`, `apps/worker/src/lib/cloud-browser.ts`.
- Production: reviewers and verifier touched no real database and no Trigger.dev account. Supabase's grants, applied migrations, the connecting role's and pooler's timeouts (R-DB-11), per-kind snapshot sizes, memory and run durations, and Trigger.dev and Browserless usage were not measured; the unit and cost figures in B-WB-1, P-WB-10, O-WB-14 and O-WB-15 are estimates from the code and CLAUDE.md's unit counts. The only production facts are the coordinator's Dec 17 2026 read-only query quoted in B-WB-1+R-WH-1, B-DB-2+B-WB-2, P-DB-12 and P-WB-10.
- Real concurrency could not be exercised (PGlite is single-connection); the race findings are from reading plus sequential interleavings.
- Event ordering by `action_events.at` (a transaction's start time) was noted but not pursued; no concrete out-of-order case was found.
- Trigger.dev behaviour not confirmed: whether a failed run frees its global idempotency key (it decides whether `baseball-news` restarts every 15 minutes after a failed read); not reported as a finding.
- Open PR branches (PR #246 among them) were ignored: every block is about main only.

**Worker (Hawks and shared); FODS, Fantrax and Slack connectors**

Worker, Hawks / NBA and shared side (reviewer WH):
- Read in full: `apps/worker/trigger.config.ts`; `apps/worker/src/trigger/{hawks-execute,hawks-daily,hawks-read,hawks-slack,hawks-grade,notify-release,push-test}.ts`; `apps/worker/src/lib/{auto,autopilot,wake,hawks-gleague,hawks-gleague-drops,hawks-pickups,pitch-send,counter-replies,gm-session,trade-agent,browserless,cloud-browser,env,registry,repo-files,prune,alerts,push,hawks,hawks-reads,hawks-slack}.ts`. In `lib/hawks.ts`, `lib/hawks-reads.ts` and `lib/hawks-slack.ts` very long lines were read cut at about 400-500 characters, so the tail of some lines was not seen.
- Only partly read (findings may have been missed): `apps/worker/src/lib/hawks-refresh.ts` (code to about line 431, comments skipped); `lib/hawks-league.ts` (outline, lines 296-332 and 594-628); `lib/context.ts` (first ~140 code lines); `lib/admin-desk.ts` (lines 20-72); `lib/hawks-dpe.ts` (lines 30-125); `lib/hawks-deadline.ts` (lines 36-46); `lib/hawks-contracts.ts`, `lib/hawks-free-agents.ts`, `lib/hawks-brainstorm.ts`, `lib/hawks-fees.ts`, `lib/hawks-tank.ts`, `lib/hawks-inquiries.ts`, `lib/hawks-offers.ts` (searched for push and snapshot ordering only).
- Not opened: `apps/worker/src/lib/hawks-dynasty-plan.ts`, `lib/hawks-finish.ts`, `lib/hawks-grade.ts`, `lib/hawks-offseason.ts`, `lib/hawks-opponent.ts`, `lib/hawks-prospects.ts`, `lib/hawks-summer.ts`, `lib/push-test.ts`.
- Not tested live: nothing was run against Trigger.dev, Browserless, FODS, Fantrax, Slack or the real database by the reviewers or the verifier (the snapshot sizes in P-WH-11 come from the coordinator's separate read-only database check). R-WH-7 and R-WH-8 are from reading the limits, not from measured run times.

Connectors (reviewer FC):
- Read in full: all 29 source files in `packages/connectors/fods/src`, `packages/connectors/fantrax/src`, `packages/connectors/slack/src`. Their tests were only listed, not read (two greps in `packages/connectors/slack/test` and `packages/connectors/fantrax/test`).
- Callers in `apps/worker` beyond `lib/pitch-send.ts:150-240`, `lib/hawks-reads.ts:40-60` and `trigger/hawks-execute.ts:268-340` were not read from the connector side: how each executor treats `postedUnknown` and `posted: true` failures is not judged.
- `docs/FODS-CONNECTOR.md`, `docs/BASEBALL-LINEUPS.md`, `docs/BASEBALL-OFFSEASON-AUTOPILOT.md`, `docs/SLACK-INTEL.md` were not read; intent was taken from the source headers and CLAUDE.md.
- Not checked against live sites: Slack's text escaping (B-FC-2); FODS's real player page, pending-waive page and injured-list page (B-FC-1, B-FC-7, B-FC-5, B-FC-12); Browserless unit counts (O-FC-9).

Verifier:
- S-WH-12's Playwright error text (`cdp.mjs`, `cdp2.mjs`) was not re-run.
- Sub-claims read only in part or not re-traced: R-WH-3 (pushes lost between the save and the push), B-WH-4 (the G-League limits in `autopilot.json`), H-WH-14 (the crash between the two writes), B-FC-11 (a legal raise refused), and the other raw idempotency keys named inside R-WH-1 (`read-<id>`, `auto-<id>`; R-WH-1 itself is reported as B-WB-1).

**Site**

Web security (WS) reviewer:
- Skimmed only (data access and URL handling checked by grep, not read line by line): `apps/web/lib/hawks-trade.ts` (759 lines), `today.ts`, `todo.ts`, `format.ts`, `freshness.ts`, `finish-odds.ts`, `contracts.ts`, `league-contracts.ts`, `hawks-team.ts`, `nfl.ts`, `offseason.ts`, `summer.ts`, `rulesets.ts` (all in `apps/web/lib/`), and the first 100 lines of `apps/web/lib/hawks-league.ts`.
- Not read: `apps/web/components/**` and `apps/web/app/**/page.tsx`, except `StopSwitch.tsx`'s two forms, `EnablePush.tsx` and `app/error.tsx`.
- `packages/notify/test/*`: not judged for quality beyond running `notify.test.ts`.
- No production build was made by this reviewer (S-WS-3's manifest was later confirmed from the pages reviewer's build outside the repo).
- The `@fa/db` functions the actions call (`updateLadder`, `editPreferences`, `clearPause`, `recordDeskDecision`, `applyDecision` beyond its transitions table): only `ledger.ts` lines 150-300, `automation.ts` `settingsInForce` and `push-subscriptions.ts` `checkPushSubscription` were read.
- Whether `SLACK_CHANNEL` on Vercel is a member id (which turns on the Slack approver check) cannot be seen from the repo.
- S-WS-3's exploitability was not shown either way.

Web pages (WP) reviewer:
- `apps/web/components/HawksTrades.tsx` lines 300-839 (`DpePickups`, `Buyers`, `LeagueRefresh`, `OfferBlock`, `OpenOffers`, `OfferList`, `Contracts`, `Books`, `LotteryEffect`, `LeastToKeep`, `ResignLines`, `TradeResult`): outlined by signatures, forms, tables and headings only.
- `apps/web/lib/hawks-trade.ts`: not read beyond its exports as the pages use them.
- Skimmed for data loading, time formatting and markup only: `apps/web/app/l/[league]/{tank,brainstorm,contracts,draft,scorecard,plan,admin,matchup,odds,deadline}/page.tsx`, `apps/web/app/baseball/{deadline,news,report,rivals,trades}/page.tsx`, `apps/web/components/{GwinnettLineup,GwinnettPitching,LeagueTalk,FreeAgents,ContractsBoard,SummerPlan,OffseasonPlan,DpeCard}.tsx`, `apps/web/lib/{league-contracts,league-talk,free-agents,brainstorm,finish-odds,contracts,drafts,offseason,summer,open-offers,rulesets,breakouts,own-moves,admin-desk}.ts`, the second half of `apps/web/app/l/[league]/cap/page.tsx`.
- Not in this reviewer's reading (left to the security reviewer): `apps/web/app/actions.ts`, `apps/web/app/**/actions.ts`, `apps/web/lib/act-registry.ts`, `apps/web/lib/*-form.ts`, `apps/web/lib/slack-interact.ts`, `apps/web/lib/wake.ts`, `apps/web/lib/vapid.ts`, `apps/web/lib/push-endpoint.ts`, `apps/web/app/a/[token]/route.ts`, `apps/web/app/api/**`. `apps/web/lib/decide.ts` read to line 56. Of these, `lib/*-form.ts`, `lib/vapid.ts` and `lib/push-endpoint.ts` are not named in either reviewer's findings.
- Nothing was run against a database or a browser: no query timings, no screen-reader or on-device check. Payload sizes in the original were the repo's comments; the coordinator's production check of Dec 17 2026 measured only `hawks-league`, `hawks-league-talk` and `hawks-brainstorm`, so the other kinds (`hawks-plan`, `plan`, `hawks-contracts`, `fods-my-team`, `nba-injuries-live`, `hawks-offseason`, the finish odds, `roster-import`) remain unmeasured.
- The four PNG icons in `apps/web/public` were not opened.

Verifier:
- No test files were run and no build was made by the verifier.
- Not run or timed, only read: R-WS-8 (wakes), R-WS-11 (Slack errors), P-WP-3 (layout streaming), P-WP-5 (no production row counts), P-WP-6 (import frequency), R-WP-1 (pool behaviour under a freeze), U-WP-1 (the second post's answer per action), U-WP-4 and U-WP-6 (not viewed on a phone or in a browser).

**Yahoo, PC executor; rules, scoring, players, ingest**

Yahoo connector, manual connector, PC executor (reviewer 06):
- `packages/connectors/yahoo/src/sanitize.ts`: read fully, but its regexes were not run against pages.
- `packages/connectors/manual/src/paste.ts`, `packages/connectors/manual/src/scrape.ts`: read fully; not run against inputs beyond the existing tests.
- `packages/connectors/yahoo/test/execute.test.ts`, `executor.test.ts` and the other tests: read only as lists of cases, not line by line.
- Only skimmed where the Yahoo code calls into them: `packages/db/src/leases.ts`, `packages/db/src/wakeups.ts`, `packages/db/src/ledger.ts` (`isPaused`), `apps/worker` (`yahoo-cloud`, `dispatch`, `lock-check`), the `apps/web` activity page.
- Not checked: how the site's `readableNote` renders ISO times inside notes (B-YA-8); what the planner does with an import whose `rosters[myTeam]` is empty (R-YA-3).
- No real Yahoo page with a pending waiver claim exists, so `parsePendingClaims` was never run on real markup (R-YA-2); the three trade pages have no captures (H-YA-10).
- Verifier: in H-YA-11 only `editRosterUrl`, `readTradeOffers`, `parseMarketPage`, `marketPageOffsets`, `isLoginPage` and the doubled claim-events query were re-checked; the other copies and headers were not.
- Verifier: O-YA-13's gain figures are an estimate, not measured.

Rules, scoring, players, data-nflverse, ingest, league data (reviewer 08):
- `leagues/baseball/day-rates-2027.json` (generated, 333 KB): not opened.
- `leagues/baseball/slack.json`: not opened.
- `packages/players/src/overrides.ts`: about lines 100-180 (the exclusions handling) not read.
- `leagues/baseball/intake.json`, `spring-2027.json`, `trade-agent.json`, `offseason-2027.json`: checked by script or skimmed by key, not read line by line.
- `leagues/hawks/ruleset.v1.json`: the long provision summaries were truncated in the read; structure, numbers and quotes were checked by script.
- Test files in the five packages: read only where needed to judge coverage.
- `mlb/` (Python): outside this area.
- Files outside the area were read only at the lines cited: `apps/worker/src/lib/gwinnett.ts`, `context.ts`, `hawks.ts`, the Fantrax and Yahoo lineup connectors, `packages/planner/src/nba/daily.ts`.
- Whether nflverse writes "NA" or a blank for an unset kickoff (R-RS-2): not confirmed by reviewer or verifier; no network fetch was made.
- What start time MLB's API gives a TBD game (B-RS-6): not checked.
- Verifier: the date's source in `checkTradeSalary`'s callers was not traced to its origin (B-RS-2); the brainstorm's and the other side's pick sources were not traced (B-RS-5); the NBA parsers named in R-RS-3 were not re-read; how long `/tmp/fa-raw` survives between Trigger.dev runs was not established (R-RS-1).
- Verifier: scratch `d.mts` and `c.mts` were not re-run (the Hawks' `rosterCapacity` of 30 rests on reading `lineup.ts` and the ruleset's `ir.count` of 15).
- Verifier: the production database was not used; whether the first executor lineup save is confirmed (so `automationAfterFirstSave` is in force) is taken from CLAUDE.md and `docs/HANDOFF.md`.

**Planner, decisions, models**

Planner A (findings 09):
- All files in its area were read fully. Outside the area, read only where a finding needed it: `apps/worker/src/lib/gm-session.ts` (lines 100-215), `apps/worker/src/lib/hawks-gleague.ts` (lines 60-70, 281-330), `packages/autopilot` (the untouchable matcher only), `packages/db/src/scans.ts` (the validation line).
- Not verified: what tags the FODS connector really emits for rookie deals (the `neverDropped` rule at `packages/planner/src/nba/gleague.ts:418` depends on `/UP\/?DOWN|ROOKIE/`); production data volumes for P-PA-6; NFL planner timings.
- Seen but not reported as findings (not timed or not reachable): `packages/planner/src/index.ts` rebuilds `makeForecaster` in `planWeek`, `restOfSeason`, `playoffOdds`, `freeAgentCandidates` and recomputes usage projections per player and week (not timed on a real week); `packages/planner/src/nba/gleague.ts:637-640` dereferences `a!.high` when no auction exists and `openingBid` exceeds the cap (only a misconfigured `front-office.json`); `gleague.ts:620` can label a bid a "swap" when `fillTo` is below FODS's max (it is 10 = max today); `packages/planner/src/nba/brainstorm.ts:585` throws on a player with an empty `values` array (inputs always carry the seasons); the two-way deadline reaches Kyle as two dates (`apps/worker/src/lib/hawks-gleague.ts:65` Dec 31, `packages/planner/src/nba/free-agents.ts:144` Jan 1; intentional).

Planner B / decisions / models (findings 10):
- Every file in scope was read in full. The test files (`packages/planner/test`, `packages/decisions/test`, `packages/models/test`) were not read apart from the head of `packages/decisions/test/lineup.test.ts`, and none were run. No vitest or tsc run.
- Read but not confirmed by running, so not reported: `packages/planner/src/nba/league.ts` `leagueIdeas` (up to 2-for-2 subsets per team across 5 seasons, possibly slow with 30 full rosters; not measured); `packages/decisions/src/rosterValue.ts` (the week-independent `unfillable` check is recomputed every week; not measured); `packages/decisions/src/lineupValue.ts` (the fast evaluator assumes values of 0 or more and may leave a flex slot empty on negative values; not tested); `packages/planner/src/nba/matchup.ts:143` (`pWin` is NaN for `draws: 0`; no caller passes 0); `packages/planner/src/nba/open-offers.ts:169-175` (in a group DM a non-offer post of Kyle's counts as activity in every team's row; not tested); `packages/planner/src/nba/summer-dates.ts` (reads "may 3" and fractions like "1/2" as dates when a step word is present; not tested); `packages/planner/src/nba/summer-plan.ts` step 1 (a declined two-way row's amount is subtracted though it was never in the starting figure; not tested); `packages/planner/src/nba/tank.ts` (the magic number assumes equal games left and ignores ties; the `start:<date>` alert repeats if the previous snapshot is missing; reasoned only).
- The numeric accuracy of the fitted models (`fixtures/models/*.json`) and the backtests were out of scope; only numerical edge cases in code were read. `summarize` / `winProbability` in `packages/models/src/simulate.ts` return NaN on empty input.
- Callers in `apps/worker` and `apps/web` were looked at only to judge reach (`apps/worker/src/lib/hawks-offers.ts`, `apps/worker/src/lib/hawks-pickups.ts`). The rolling talk window behind B-PB-1 was read, not run end to end.

Planner MLB (findings 11):
- Read fully: the 12 files in `packages/planner/src/mlb/` and `packages/planner/src/weekly-report.ts`.
- `leagues/baseball/*.json` and `fixtures/models/mlb-*.json`: shape and the keys the planner reads only. `leagues/baseball/offseason-2027.json` was read only around `trades.realism`; `leagues/baseball/spring-2027.json`, `leagues/baseball/intake.json` and `leagues/baseball/sources/` were not read.
- `docs/BASEBALL-*.md`: only `docs/BASEBALL-OFFSEASON-AUTOPILOT.md` (lines 16-60) and single lines of `docs/BASEBALL-SPRING.md` and the others by grep.
- Worker glue read for tracing only: `apps/worker/src/lib/gwinnett.ts` (full), `apps/worker/src/lib/gwinnett-pitching.ts` (lines 60-195), parts of `baseball-trades.ts`, `baseball-moves.ts`, `baseball-rivals.ts`, `baseball-deadline.ts`, `baseball-news.ts`. `apps/worker/src/lib/baseball-desk.ts`, `baseball-report.ts` and `baseball-slack.ts` were only grepped, so the desk's push dedupe on a same-day rerun is unverified.
- The Python model (`mlb/`) was compared only at `mlb/src/fa_mlb/league.py` slots and `mlb/src/fa_mlb/value.py` `ARB_SHARE`.
- `packages/planner/src/mlb/deadline.ts` `buyOffers` / `sellOffers` run time on 30 real rosters was not measured (no 30-roster fixture in the repo).
- Not verified: whether FODS's "40-Man" counter leaves out 60-day IL players (B-PM-5's original reasoning rests on `docs/BASEBALL-SPRING.md:21` and the code's own `fortyAfter`).
- The existing planner tests were not run by this reviewer; only scratch scripts were.

Verifier (verified-5):
- Did not re-run `/tmp/audit/scratch-planner-a/bs.ts` (the 3.6 s brainstorm timing behind O-PA-7) or `/tmp/audit/scratch-pm/cal.mts`.
- Not run, verified by reading only: B-PA-4, B-PA-5, P-PA-6's cost on production data, O-PA-7, B-PM-8, B-PM-9, B-PM-10, B-PM-11, R-PM-1.
- Not checked: whether FODS's Total Payroll already carries a "TC" year at some figure (B-PM-7); the Python side and `leagues/baseball/rivals.json` for H-PM-1; a real run of the B-PM-4 failure (needs Hall to fall out of the top six).

**Backtest, tools, workflows, dependencies; Python model**

Backtest, tools, root config and workflows (reviewer 12):
- `packages/backtest/src`, not read line by line (only grepped for `Math.random`, `Date`, `guardHoldout` and fit writes): `level.ts`, `breakouts.ts`, `roster-value.ts`, `rescore.ts`, `later-rank.ts`, `nba.ts` lines 260-795, `nba-layers.ts`, `nba-dynasty.ts`, `nba-dynasty-start.ts`, `nba-picks.ts`, `nba-slots.ts`, `nba-ros-return.ts`, `nba-ros-rotation.ts`, `nba-h0.ts`, `nba-y1.ts`, `nba-y1-picks.ts`, `nba-y1-fix.ts`, `nba-y1-level.ts`, `nba-real-drafts.ts`; `availability.ts` after line 130 and `handcuff.ts` after line 110. Earlier audits went through these; a leak in one of them would not have been caught here.
- `tools/`, not read: `later-rank-dry-run.ts`, `backtest-availability.ts`, `backtest-breakouts.ts`, `backtest-injuries.ts`, `backtest-ir.ts`, `backtest-later-rank.ts`, `backtest-roster.ts`, `backtest-roster-merge.ts`, `backtest-roster-rescore.ts`, every `backtest-nba-*.ts` except `backtest-nba-ros-rotation.ts` (lines 24-131) and `backtest-nba-fo1.ts` (lines 118-140); `render-yahoo-fixture.ts` (first 10 lines only); `tools/lib/study-merge.ts` (first 25 lines only).
- Git history before Dec 6 2026: the clone is shallow (232 commits), so the secret scan covers Dec 6-17 only. A secret committed and removed earlier would not show.
- The Yahoo sanitizer was not run on the fixtures (a scratch script could not import the package from `/tmp`); the fixtures were scanned by regex instead.
- GitHub repository settings (branch protection, who may start workflows, secret scopes) and the Supabase connector's database role: not visible from the container.
- Vulnerability reachability was judged by reading dependency paths, not by testing.

Python model (reviewer 13):
- pytest could not be run; duckdb, pyarrow and scikit-learn are not installed, so no model command, study or DuckDB statement was executed. Every finding about them is a reading.
- Only skimmed: `mlb/studies/pitcher_rates_v1.py` (lines 25-70 and 135-192 read), `mlb/studies/pt_vs_rate.py` (structure only), `mlb/src/fa_mlb/schema.sql` after line 150. Not read: `mlb/README.md` (the verifier read line 29 only), `mlb/studies/PREREG-*.md` and `mlb/studies/results/*` (whether each pre-registration was committed before its run was not checked against git history).
- `mlb/tests/` was surveyed by imports and test names only, not read for correctness.
- The numbers inside `mlb/models/*.json`, `fixtures/models/mlb-values-2027.json` and `fixtures/models/mlb-matchups-2027.json` were checked for shape and dates only, not recomputed. No per-player comparison of the dynasty fixture with the current values table beyond the price per point and the dates.
- Scoring parity with `@fa/scoring` was checked by reading the ruleset shape and `mlb/src/fa_mlb/scoring.py`, not by scoring a line in both languages.
- Live behaviour of Savant and MLB's Stats API (rate limits, response shapes, terms pages against `mlb/policy.json`) was not checked: no network requests were made.
- The TypeScript consumers were read only where they take the Python outputs (`tools/build-mlb-*.ts`, the `givesCore` and ceiling checks in `packages/planner/src/mlb/trade-agent.ts` and `offseason-moves.ts`).
- Performance was estimated from the code; nothing was timed.

Verifier (verified-6), not re-checked or not testable:
- S-BT-1: no injection attempted; `docs/GM-SESSION.md` read at lines 53-60, 96 and 174-195 only.
- H-BT-5: the planner, Yahoo and worker test imports. H-BT-7: the counts of type escapes and bare catches. H-BT-9: the roster-paste point beyond `tools/import-roster.ts:55-59`. O-BT-1: the time saved.
- R-PY-7: whether DuckDB errors or reads when the COPY target is also an input. R-PY-8: the `must` names detail. R-PY-9: the writers other than `offseason.py` and `http.py`. H-PY-10: the sites other than the six spot-checked. H-PY-11: the two `mlb_share` bodies were not diffed. R-PY-13: `cmd_txns` and `seed_rosters`. B-PY-14: the prospects half beyond `prospects_v1.py:27`. P-PY-16: the `choose_26` cost. H-PY-19: the individual test names.

## 7. What ran

Baseline, run by the coordinator from the repo root:

| Command | Result |
|---|---|
| `pnpm install --frozen-lockfile` | Done in 4.8 s; no tracked file changed (`git status` clean). One build script ignored (`@depot/cli`). |
| `pnpm typecheck` (root project, then `apps/web`) | Exit 0, no errors. |
| `pnpm test` (vitest, whole suite) | 286 files passed; 2,774 tests passed, 3 skipped; 343 s. |
| `pnpm audit --json` | Exit 1: 79 findings by path, 66 distinct advisories (H-24). |
| `pnpm outdated -r` | Ran; output saved, summarised in H-24. |
| `next build --webpack` on a copy outside the repo | Passed with no network or database; 48 routes; client JS 952 KB raw / 306 KB gzip. |
| Linter | None configured (H-25). |
| `pytest` in `mlb/` | Not run: no environment (section 6). |
| Production database, read-only (`SELECT` only) | Table sizes and row counts, snapshot sizes by kind, open ledger rows by type and status. No write. |
| `git status` after everything | Only `AUDIT.md` is new. |

Scratch scripts and targeted tests, as each reviewer and verifier reported them:

**Database, ledger, core, autopilot; worker (baseball, bookings, scans, watchdog)**

- `npx drizzle-kit generate --config /tmp/audit/scratch-db/drizzle.config.ts` (the repo's schema, output to a temp copy of `drizzle/`): "No schema changes, nothing to migrate".
- `npx tsx /tmp/audit/scratch-db/ledger-checks.mts` (PGlite; reviewer, re-run by the verifier with the same results): two "sending" claims both `true` (2 notes); reject during a send → confirm `status-mismatch`, final `cancelled`; orphan retry `created: false, status: proposed`; seed over a corrupt registry throws; `decide` on the real policy: 4th auto lineup with no count → `act` (with count 3 → `ask`), $60k bid with no budget state → `ask` with no limit reason (with $50k used → `refuse`), "D. Peterson" / "Darryn Peterson Jr." → `ask`, "Darryn Peterson" → `refuse`.
- `npx tsx /tmp/audit/scratch-db/race-test-check.mts` (PGlite; reviewer, re-run by the verifier): an unlocked settings edit keeps both edits and an unlocked check-then-insert makes one row under `Promise.all`.
- `npx vitest run --config /tmp/audit/scratch-wb/vitest.config.ts` (PGlite, the repo's fixtures; reviewer, re-run by the verifier, 2 tests passed): `lapsed.scratch.test.ts` shows the restructure row `awaiting_approval` (expires 2026-12-12T23:30Z) unchanged on Dec 14 and Dec 21, `recorded 0`, "waiting on your Approve"; `lineup.scratch.test.ts` shows morning `failed`, both later runs `unchanged: this lineup was already failed`, 1 POST, 1 push. Two earlier attempts failed on setup only (vitest's `include` did not match `/tmp`; an alias broke nested imports).
- Read of the installed SDK: `@trigger.dev/core` 4.8.10 `v3/idempotencyKeys.js` and `@trigger.dev/sdk` 4.8.10 `dist/commonjs/v3/shared.js:1312`: a raw string key that is not 64 characters gets `scope: "run"` and the parent run's id. For R-WH-1, `/tmp/audit/scratch-WH/idem.mjs` against the same SDK: `rawSameAcrossRuns: false`, `globalSameAcrossRuns: true`.
- grep across `apps/` and `packages/` for `recordIntent(`, `to: "submitted"`, `to: "expired"`, `expireOpen`, `isPaused|isLeaguePaused|globalStop`, `withLease|acquireLease`, `decide(|decideAndRecord(`, the `State` fields, `.delete(` on each table, `.update(leagues)`, `openPostgres(`; `cat -n`, `wc -l`, `sed -n` over the files in scope (read-only).
- Coordinator, Dec 17 2026: read-only queries on the production database (snapshot counts by kind and day, rows `awaiting_approval`, table sizes); results quoted in the blocks above.
- Final-format pass: `sed -n` / `grep -n` on `packages/db/src/ledger.ts`, `apps/worker/src/lib/pitch-send.ts`, `apps/worker/src/trigger/hawks-execute.ts`, `apps/worker/src/trigger/hawks-slack.ts`, `apps/worker/src/lib/baseball-desk.ts`, `apps/worker/src/lib/baseball-moves.ts`, `apps/worker/src/lib/hawks-contracts.ts` and `apps/worker/src/trigger/scans.ts` to confirm the corrected line numbers.
- No test suite, migration, deploy or network call was run, and nothing in the repo was changed; scratch files are in `/tmp/audit/scratch-db/` and `/tmp/audit/scratch-wb/`.

**Worker (Hawks and shared); FODS, Fantrax and Slack connectors**

Nothing in the repo was changed and nothing was installed. Scratch files are in `/tmp/audit/scratch-WH/` and `/tmp/audit/scratch-FC/`.

- `node /tmp/audit/scratch-WH/idem.mjs` (reviewer and verifier): `{ rawSameAcrossRuns: false, globalSameAcrossRuns: true }` on the installed Trigger.dev SDK 4.8.10; the verifier also read `@trigger.dev/core`'s `idempotencyKeys.js` and the `makeIdempotencyKey` call sites. Basis of R-WH-1 (reported as B-WB-1).
- `npx vitest run --config /tmp/audit/scratch-WH/vitest.config.ts --root /home/user/fantasy-autopilot` (`signin.vt.ts`, PGlite; reviewer and verifier): 1 test passed; after four passes the approved bid is still `submitted`, 0 exceptions, 0 pushes, 4 sign-in attempts. Basis of R-WH-2+S-FC-4. Two earlier reviewer attempts failed for setup reasons only (the root vitest config found no test file; a `tsx` run hit `ERR_PACKAGE_PATH_NOT_EXPORTED`).
- `node /tmp/audit/scratch-WH/cdp.mjs` and `cdp2.mjs` (reviewer only): `chromium.connectOverCDP` failures (connection refused, HTTP 429); with `ws://…?token=…` the error text has no token, with `http://…?token=…` it has the whole URL. Basis of S-WH-12.
- `npx tsx /tmp/audit/scratch-FC/gate.ts` (reviewer): 62 inputs against `assertAllowedWrite` with every kind named; only the nine exact paths passed (also with a query, a fragment or a URL-parser-normalised spelling); every other origin and every commissioner path was refused; with default kinds only `/nba/lineup/submit` passed.
- `npx tsx /tmp/audit/scratch-FC/parse.ts` (reviewer and verifier): no recorded page reads as a sign-in page or a pending waive; My Offers amounts read in whole dollars; Gwinnett's counts 25/26, 40/40, SP 6/6, no IL player; a repeated player in a wanted lineup raises no problem; `isSignedOut` false positives as stated.
- `npx tsx /tmp/audit/scratch-FC/waive.mts` (reviewer and verifier): a throwing post and a banner-less player page give `confirmed`, `posted: true`, `gone`.
- grep, `sed` and file reads (reviewers and verifier): over `apps/worker/src` for `idempotencyKey` / `idempotencyKeys.create`, `messagesToCounterpartyToday|lastMessageToCounterparty|autoMovesToday` (only `lib/baseball-trades.ts:275` passes them), token redaction (none), the watchdog's checks (hawks-daily heartbeat and the league map at 30 h; nothing for hawks-slack), the tasks on `hawksExecutorLimit` and their `maxDuration`, the callers of `sendDm`, `openFods`, `FantraxClient` and `adminMode`; a text search of the recorded Hawks FODS pages for "pending" / "awaiting" (none).
- Final formatting pass (Dec 17 2026): `sed` and `grep` over the cited files to re-check every line number in the blocks above; no scripts run.
- Coordinator's read-only production database check (Dec 17 2026): `snapshots` rows and size in total and by kind, quoted in P-WH-11.

**Site**

Web security reviewer:
- `npx tsx /tmp/audit/scratch-ws/s1-middleware.mts`: POST `/api/act/decideMove` without a cookie gives 303 to `/login?next=…`, route not reached; with the cookie it passes; `sessionValue` identical a second later; 13 open-redirect probes through `safeNext` all stay on the site; `sameSite`: no Origin true, `null` true, another host false.
- `npx tsx /tmp/audit/scratch-ws/s2-stranded.mts` (PGlite): a stranded `proposed` Hawks draft answers "Already on your to-do." the same night and the next, 0 to-do items; the row can be approved by id into `submitted` (the Slack executor skips it: no `text`).
- `pnpm vitest run apps/web/test/middleware.test.ts apps/web/test/form-act.test.ts apps/web/test/approval-links.test.ts packages/notify/test/notify.test.ts`: 4 files, 41 tests passed.
- grep and reads otherwise; nothing in the repo changed.

Web pages reviewer:
- `find apps/web/{app,components,lib,public} -type f` and `wc -l`: 138 files, 12,855 lines in scope.
- grep for `next/link`, `"use client"`, `Suspense`, `revalidate`, `unstable_cache`, `dynamic`, `maxDuration`: three client components, every data page `force-dynamic`, no cache, 20 `revalidatePath` calls.
- grep for `toISOString|toLocale|getHours|UTC|America/New_York…`: no bare-UTC time shown to Kyle.
- `npx tsx /tmp/audit/scratch-WP/fresh.ts`: `describeFreshness` for Gwinnett gives `{ tone: 'warn', text: 'Gwinnett Stripers: no plan yet' }`.
- `next build --webpack` on a copy outside the repo (`/tmp/audit/scratch-WP/repo/apps/web`): compiled in 12.4 s, TypeScript 15.6 s, 48 routes, all dynamic except `/_not-found`, `/manifest.webmanifest` and the redirect stubs; one warning (the `middleware` convention is deprecated). Measured from `.next`: client JS 952 KB raw / 306 KB gzip over all chunks, app-specific client chunks 32 KB raw over 56 files, CSS 16 KB, server output 4.7 MB, largest server chunk 463 KB.

Verifier (scratch in `/tmp/audit/verify-3/`):
- `npx tsx s1.mts`: POST without a cookie gives 303 `/login?next=%2Fl%2Fhawks%2Ftrades%3Fteam%3Dx`, no `x-middleware-next`; with the cookie it passes; session value constant; redirect probes stay on the site.
- `npx tsx s2.mts` (PGlite): stranded `proposed` row answers "Already on your to-do." twice, 0 to-do items, approvable by id.
- `npx tsx fresh.mts`: the Gwinnett chip is `warn`, "Gwinnett Stripers: no plan yet".
- `node c.mjs`: `--muted` at 0.55 opacity gives 3.54 to 3.85:1 on the three grounds.
- Read: the pages reviewer's `server-reference-manifest.json`; `next/dist/server/app-render/action-handler.js:495-502`; `postgres/src/index.js:451-452`; `next/dist/build/index.js:731`.

Coordinator (quoted in P-WP-1, O-WP-1 and O-WP-2):
- Read-only production database check, Dec 17 2026: average stored snapshot payloads `hawks-league` about 200 KB a row (51 rows, 10 MB), `hawks-league-talk` about 137 KB a row (39 rows, 5.4 MB), `hawks-brainstorm` about 124 KB a row; all compressed on-disk sizes.

Final formatter:
- Read-only `sed` / `grep` of the repo to confirm corrected locations: `apps/web/lib/data.ts:68-72` and `:164-172`, `apps/worker/src/lib/prune.ts:12-14`, `packages/autopilot/src/index.ts:246-247` and `:263`, `leagues/autopilot.json:43-45`, `apps/web/app/autopilot/page.tsx:91`, `apps/web/app/autopilot/actions.ts:1`, `apps/web/app/app/[league]/page.tsx:116-125` and `:140-150`, `apps/web/app/globals.css:5` and `:294`, `packages/db/src/schema.ts:316`, `apps/web/lib/freshness.ts:72` and `:83-87`, `apps/web/components/Inbox.tsx:28-31`, `apps/web/lib/decide.ts:30-34`, `apps/web/app/l/[league]/league/page.tsx:236-240`. All matched.

**Yahoo, PC executor; rules, scoring, players, ingest**

Reviewer 06 (Yahoo):
- `npx tsx /tmp/audit/scratch-06-yahoo/a.mts`: parsers on the real fixtures. `team-6-w05`: week 5, 16 rows, 1 locked, form week 5, 15 controls, 0 pending claims, 0 offers. `team-6-w13`: week 13, 16 rows, 11 locked, form week 13, 5 controls, 0 claims, 0 offers. `add-w13` / `drop-w13`: form `add-drop-players-form`, method post, 15 drop choices, none checked, submit `submit_drop_player`. `players-w06`: 25 rows (24 FA, 1 W), 25 add links.
- `npx tsx /tmp/audit/scratch-06-yahoo/perf.mts`: 5,403,590-byte page; `parseTeamPage` 85-143 ms, `parseRosterForm` 26-37 ms.
- `npx vitest run --config /tmp/audit/scratch-06-yahoo/vitest.config.ts` (`stream.test.ts`, PGlite): 2 passed. Case A: 2 posts (`.../6/addplayer`, `.../6/editroster`) with `set_lineup` paused and at `observe`. Case B: "my roster players 0 unresolved 16 problems 1" and a saved snapshot id.
- `pnpm vitest run packages/connectors/yahoo/test/real-page.test.ts packages/connectors/yahoo/test/page-browser.test.ts apps/pc-executor/test`: 5 files, 42 tests passed, 3 skipped (the three trade real-page suites).
- grep and sed reads only; no repo edits, no network or database writes.

Reviewer 08 (rules, ingest), all from `/home/user/fantasy-autopilot`, scratch scripts in `/tmp/audit/scratch-rs/` run with `npx tsx`:
- `pnpm vitest run packages/scoring/test packages/rules/test/lineup.test.ts`: 4 files, 21 tests passed.
- `a.ts`: `loadRuleset` on the three rulesets (Hawks ok with 5 unresolved-provision warnings; HypeSeason ok, no issues; baseball ok with `not-accepted` and 6 unresolved provisions); unknown source ids on eight cap blocks and an unknown eligible token still load ok; `selectRuleset` throws for season 2026, works for 2027, still picks v1 beside a later v2.
- `b.mts`: `fetchText` against a local server (empty and JSON bodies cached, stale cache plus 500 throws, HTML refused); terms gate probes; `parseGames` with "NA", "TBD" and blank kickoff times; `data-nflverse` number parsing; crosswalk counts.
- `c.mts`: crosswalk collisions (0 shared ids; 391 shared name-and-position keys; 320 duplicate `name:` ids merged, index size 5,494).
- `d.mts`: adversarial lineups for both leagues (all correct); `rosterCapacity` Hawks 30, HypeSeason 16.
- `e.mts`: cap bands, tax and matching rules at their boundaries (correct); NaN, negative and bad-date inputs; post-deadline dates; picks.
- `f.mts`: `checkIntake` ok, quotes 83 of 83; `promoteIntake` equals the committed ruleset; Hawks ruleset quotes 31 checked, 1 not verbatim.
- grep for callers of `selectRuleset`, readers of ruleset `status`, readers of `startTimeTbd`, the unused exports and minimum-row checks in the loaders (none found in each case).
- No outside network requests, no database, no installs, no repo edits.

Verifier (verified-4):
- `npx vitest run --config /tmp/audit/scratch-06-yahoo/vitest.config.ts`: 2 passed; case A printed 2 posts and "started at K (saved and re-read)"; case B printed "my roster players 0 unresolved 16 problems 1".
- `npx tsx /tmp/audit/scratch-rs/b.mts`: fetch cache cases 1-7, terms gate probes, `parseGames` NA/TBD/blank, nflverse number parser; results as the reviewer reported.
- `npx tsx /tmp/audit/scratch-rs/a.ts`: the three rulesets load; bad optional cap sources and a bad eligible token load ok; `selectRuleset` throws for season 2026.
- `npx tsx /tmp/audit/scratch-rs/f.mts`: intake quotes 83 of 83; Hawks quotes 31 checked, 1 not word for word.
- `npx tsx /tmp/audit/scratch-rs/e.mts`: NaN salary, NaN payroll and a negative salary all return legal; "12/17/2026" returns legal; 2027-01-16 and 2027-06-20 return illegal "after the trade deadline"; an unowned pick returns legal.
- grep and sed reads of the cited files and their callers. No network, database, install or repo edit.

Final-format pass:
- `sed` reads of `packages/connectors/yahoo/src/execute.ts`, `roster.ts`, `players-page.ts`, `packages/rules/src/cap.ts`, `load.ts`, `lineup.ts` and `packages/ingest/src/mlb/schedule.ts` to confirm the corrected line numbers (`startBeforePost` 499-503, roster guards 166-167, `parsePendingClaims` comment and body 144-169, deadline check `cap.ts:687`, `checkPicks` from 645, `selectRuleset` at `load.ts:231`, `roster-too-large` at `lineup.ts:87`): all match.

**Planner, decisions, models**

Reviewer, planner A (scratch in `/tmp/audit/scratch-planner-a/`):
- `wc -l` on the area's files (top level 4,891 lines; NBA half 6,507 lines); every file read in full.
- `grep -rn everyHours packages apps` → validation at `packages/db/src/scans.ts:39` (1..24).
- grep for `withFodsAuctions|twoWayDeadline|gleagueBoard(`, `readThrough`, `untouchable`, `isUntouchable`, and `BUG-` lines in the three earlier audit reports → no overlap.
- `npx tsx gl.ts` → stale auction left `open` (closesAt 15 h past, `hawksIn: true`); `planGleague` returns a `raise` in the feed-only and FODS-overlay cases; a stale led round keeps `leading: 6000` and one spot.
- `npx tsx gm.ts` → three non-trade replies proposing Peterson pass `checkGmReply`; a `trade_counter` whose text adds Peterson passes; a trade with "Jaren Jackson Jr." is refused for "(jr.)".
- `npx tsx bs.ts` → `brainstormTrades` on a synthetic 30-team league: 18 ideas, 3,596 ms and 3,568 ms, identical output on repeat.
- `pnpm vitest run packages/planner/test/nba-brainstorm.test.ts packages/planner/test/nba-gleague.test.ts packages/planner/test/nba-gm-session.test.ts` → 3 files, 74 tests passed.
- `pnpm vitest run packages/planner/test/regression.test.ts packages/planner/test/nba-finish-odds.test.ts` → 2 files, 20 tests passed.

Reviewer, planner B (scratch in `/tmp/audit/scratch-PB/`):
- `grep -n "Math.random\|Date.now\|new Date()"` over the 22 planner files in scope, `packages/decisions/src/*.ts`, `packages/models/src/*.ts`, `packages/models/src/nba/*.ts` → no matches.
- `grep -n "ir-\|INJURED_RESERVE" packages/rules/src/lineup.ts` → `ir-ineligible` is an error (lines 116-117).
- grep of the three earlier audit reports for `ir-ineligible|otherLeague|offerCloses|feedCloses|offerThreads` → no matches.
- `grep -n '"ir"' leagues/*/ruleset*.json` → hypeseason `count: 0`; hawks 15; baseball 99.
- `grep -rn "optimizeLineup(" apps packages` → NFL planner files, `packages/planner/src/mlb/lineup.ts`, `mlb/pickups.ts`, decisions itself.
- `grep -n untouchable` on `nba/pickups.ts` and `hawks-pickups.ts` → declaration only in the planner; passed by the worker.
- `grep rankWeight fixtures/models/nfl-v1.json` → 0.75.
- `npx tsx a.mts` → three false "another league" hits and one true hit.
- `npx tsx b.mts` → status "Q" or none: `total: NaN`, lineup kept; status "IR": swap made, total 116.
- `npx tsx c.mts` → keys `DEN=G1|DEN, BOS=G1` then `DEN=G1`; statuses `DEN:dead` then `DEN:open`; feed close `{"key":"D9","how":"dead","moved":["Thybulle"]}`.
- Two first attempts failed on module resolution as `.ts` under /tmp and were rerun as `.mts`. No vitest or tsc run.

Reviewer, planner MLB (scratch in `/tmp/audit/scratch-pm/`, all from the repo root):
- `npx tsx trade.ts` → `readReply` on 21 phrases (7 refusals or non-answers read as yes, 3 non-refusals read as pass); `trackTalks` with two pitches and one "no thanks": both talks `pass`, 2 pushes, 2 passes.
- `npx tsx misc.mts` → DL Hall as probable starter valued 0; IL activation at 40/40 proposed with no needs; Sale raise proposed at $23.35M with `payrollAfter` $224.72M against a real total of $280.45M (a payroll the reviewer chose; see the verifier's run below). First attempt failed on a top-level await in a `.ts` file.
- `npx tsx bench.mts` → 92 ms vs 3,170 ms with the slot-aware pitcher gain (1,826 calls).
- `npx tsx hall.mts` → Gwinnett's core: Marte, Holliday, Martinez, Hall, Cronenworth, Roupp, each "one of the 6 best by the compete reading"; Total Payroll 2027 $217,373,067.
- `npx tsx cal.mts` → FODS calendar fixtures: 2026 has four dates, all passed; 2027 is empty.
- `npx tsx tend.mts` → the 11 planned tenders are "TC"/"ARB1" on the roster fixture ($9.2M).
- grep / sed / python3 JSON dumps of sources, configs and fixtures. No tests, tsc, installs, network or database.

Verifier (scratch in `/tmp/audit/verify-5/`: `pm1.mts`, `gl.mts`, `gm.mts`, `trade.mts`):
- Re-ran the reviewers' scripts from the repo root, all except `bs.ts` and `cal.mts`; results matched as noted in each block (bench: 97 ms and 2,835 ms).
- `pm1.mts` → with FODS's real payroll and three confirmed bids, the planner proposes "raise Chris Sale $23.35M" with `payrollAfter` $249.92M of $264M; the real total is $267.93M.
- `gl.mts` → with a page read after the new round's bid, the stale auction stays `open`, takes the page's row, and `planGleague` returns `raise $3,000`.
- greps: no ceiling check in the baseball bid sender; no reader of `keep` under `packages/planner/src/mlb` or the baseball worker libs; no code comparing `readThrough` with `now`.
- Result: 27 findings, 27 kept (20 Verified, 7 Likely), 0 dropped.

Formatting pass (this file): `sed -n` and `grep -n` on the cited files to confirm corrected line numbers; nothing in the repo was changed.

**Backtest, tools, workflows, dependencies; Python model**

Reviewer 12 (backtest, tools, config):
- `git status` → clean; `git rev-parse --is-shallow-repository` → true; `git log --oneline | wc -l` → 232.
- `git grep` for token shapes (Slack, Trigger.dev, `sk_`, JWT, `postgres://`, GitHub, AWS, PEM headers, Supabase, `token=`) → only a fake URL in `apps/web/test/form-act.test.ts:28`.
- `git log -p --all` to a scratch patch (181 MB) scanned by `/tmp/audit/scratch-bt/scan.py` with values redacted → only that fake URL, a doc comment and a test's fake password; the only risky-looking file name ever in history is `.env.example`.
- Regex scan of `fixtures/hypeseason/yahoo/*.html` and the Hawks / FODS / baseball fixtures for crumbs, guids, emails, JWTs, cookies and nonces → none.
- `npx tsx /tmp/audit/scratch-bt/mig.ts` → `pendingMigrations` returns `[]` for an out-of-order entry (R-BT-1).
- Journal check of `packages/db/drizzle/meta/_journal.json` → 21 entries, `when` strictly increasing.
- Python checks of `fixtures/models/mlb-values-2027.json` (2,714 players, no null values) and its source table (5,150 rows, no duplicate ids) → clean.
- Read of `docs/backtest/news-roles-2025-2026.json` and `docs/backtest/ledger.json` → final rules equal the defaults; the prospect study's commit order held.
- `grep -rn "Math.random" packages/backtest/src tools` → none; `grep -n guardHoldout` → 6 call sites.
- Parse of `/tmp/audit/pnpm-audit.json` → 5 critical, 49 high, 22 moderate, 3 low; `/tmp/audit/outdated.log` read.
- Import grep per `package.json` for unused and undeclared dependencies → the list in H-BT-5.
- `git ls-files` with sizes → 1,327 files, 43 MB; `git count-objects -vH` → pack 9.5 MiB.
- Regex scan of 286 test files for tests with no assertion → 0; `grep -n skipIf packages/connectors/yahoo/test/real-page.test.ts` → the 3 skipped suites at lines 263, 280, 294.
- No test suite run, no install, no network call, no database touched.

Reviewer 13 (Python):
- `python3` import probe → duckdb, pyarrow and sklearn missing; numpy, requests and pytest present, so the model code and its test suite cannot run in the container.
- `python3 -I /tmp/audit/scratch-py/seasons_dup.py` (stdlib `ast` over `mlb/src/fa_mlb/cli.py`) → `_seasons` defined at lines 247 and 327; the surviving one raises `AttributeError` on `None` (B-PY-1).
- `wc -l` over `mlb/studies/*.py`, `mlb/tests/*.py` and the two build tools → sizes only.
- `grep` / `sed -n` / file reads over every file in scope; line references re-checked with `grep -n`.
- stdlib `json` dumps of `fixtures/models/mlb-values-2027.json`, `mlb-dynasty-2027.json`, `mlb/models/replacement-2027.json`, `/mnt/project-files/mlb-valuation/values-2027-rule-summary.json`, `leagues/baseball/ruleset.v1.json`, `offseason-2027.json`, `offseason-moves.json`, `trade-offers.json`, `spring-2027.json` → the dates and prices in B-PY-2, the offers in B-PY-5, the budget figures.
- `ls /mnt/project-files/mlb-valuation/` and `ls mlb/` → table dates (Dec 17) and no Python lock file.
- `grep` of the three earlier audit reports for mlb / Python items → none.
- No test, build, install, network request, database statement or repo write.

Verifier (verified-6), scratch scripts in `/tmp/audit/verify-6/`:
- `mig.ts` → journal `when` 100, 150, 200 with applied `[100, 200]` returns `[]` (R-BT-1 confirmed); drizzle-orm 0.45.4 `pg-core/dialect.js:59-62` read.
- `seasons.py` (stdlib `ast`) → the two `_seasons` definitions and the `AttributeError` (B-PY-1 confirmed); callers at `cli.py:275` and `:343` read.
- `aud.py`, `aud2.py` over `/tmp/audit/pnpm-audit.json` → 79 findings by path, 66 distinct advisories (5 critical, 36 high, 22 moderate, 3 low); by top-level dependency `trigger.dev` 66, `vitest` 6, `node-html-parser` 3, `@trigger.dev/build` 2, `drizzle-kit` 1, `next` 1.
- Reads and greps of the cited files for each finding (among them `.claude/settings.json`, migration 0012, `docs/GM-SESSION.md`, the three workflows, `leagues/baseball/trade-agent.json`, `trade-offers.json`, `deadline-2027.json`, `packages/planner/src/mlb/deadline.ts` and `trade-agent.ts`); grep for selectors built from page text in `packages/connectors` → none; grep for `checksum` in the two rate files → 0; grep for `fa_mlb.cli` in `mlb/tests` → 0.
- Result: 36 findings, 36 kept (22 Verified, 14 Likely), 0 dropped; 8 severities lowered from medium to low (R-BT-2, H-BT-1, H-BT-3, B-PY-1, B-PY-4, B-PY-5, B-PY-6, R-PY-8), none raised. No model command run.

Final-format pass (this file): `grep` / `sed` reads to re-check corrected locations (`.claude/settings.json`, migration 0012 line 9, `deploy-jobs.yml:47-63`, `deadline-2027.json:46`, `deadline.ts:491, 593`, `trade-agent.json:3`, `trade-agent.ts:311`, `trade_offers.py:77`, `cli.py` `_seasons` sites, `README.md:18`, `value.py:6, 39`, `pt.py:384-386`, `mlb/README.md:29`) → all as the verifier states (the `salary2027M` line is 77, not 76).
