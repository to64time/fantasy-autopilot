# Handoff — where things stand

Updated at the end of every work session so a new chat can pick up. Newest session first.

---

## Session 1 — Saturday Oct 10, 2026 (planning + Phase 0 start)

### What was done
**Research and decisions**
- Verified what each platform allows:
  - Yahoo's Fantasy API is **read-only** (write access was removed in Oct 2025) and has needed approval since Jul 22, 2026.
  - Browser automation of Yahoo would break Yahoo's Terms §2(d)(ix), and Kyle's Yahoo account is also his main email.
    Kyle chose to **stay within Yahoo's terms** and **skip the API application for now**. HypeSeason therefore runs on
    manual import plus one-tap alerts.
  - FODS has no API and sits behind a login, so the Hawks run through browser automation with Kyle's login.
  - Sleeper's official API is read-only; that league is out of scope.
- Researched free data sources and modeling evidence for NFL and NBA, plus $0 hosting. Results are in
  `docs/PLAN-SUMMARY.md` and the plan doc.
- Wrote the full build plan as a Claude doc: https://claude.ai/artifact/5kFR52eRsZ2G9PzBDQWvbx. It covers:
  - architecture, capability table, data sources and refresh tiers;
  - the rules/CBA engine and the models;
  - automation, screens, security and testing;
  - the roadmap and acceptance criteria;
  - the Yahoo application text (on hold).
- Found Kyle's existing `to64time/atmfl` repo (Python). It is a working HypeSeason model with validated scoring, league
  settings, results and lineups for Weeks 1–4. We port its knowledge rather than start over.

**Code (this repo)**
- pnpm/TypeScript monorepo with CI (`.github/workflows/ci.yml`: install, typecheck, test).
- `@fa/core`: action statuses and allowed transitions, idempotency keys from canonical JSON, period keys.
- `@fa/rules`:
  - zod ruleset schema in which every rule cites a source;
  - loader that reports contradictions, out-of-order brackets, unknown sources, FAAB inconsistencies and unresolved provisions;
  - version selection by effective week or date;
  - lineup and roster legality checks (eligibility, slot capacity, locks, IR, roster size).
- `@fa/scoring`: an exact points engine (linear rules, brackets, threshold bonuses) with a per-rule breakdown.
- `@fa/data-nflverse`: maps nflverse player and team rows to canonical stats. A defense's fumble-return TDs come from
  defensive players' `fumble_recovery_tds`, not the team's `def_tds`.
- `leagues/hypeseason/ruleset.v1.json`: HypeSeason's full ruleset with sources.
- **Golden test:** 573 player-weeks from 2026 Weeks 1–4, re-scored from nflverse box scores, match Yahoo's posted points to
  the cent. 16 rows are excluded and listed in the fixture:
  - the Week 4 ATL@NO Monday game, which was still in progress when ATMFL saved the points;
  - two rookies with no nflverse id match, both with 0 points.
  - A deliberately broken rule makes the test fail, so it really checks something.
- 32 tests pass locally.

### Current state
- Phase 0 is about half done: scoring ✅, ruleset format ✅, legality checks ✅, CI file ✅ (first run on GitHub not yet
  confirmed).
- Not started: database schema and action ledger, FODS site survey, hosting accounts.
- FODS sign-in: Kyle was asked to sign in to FODS in the Claude desktop app's built-in browser (Ctrl+Shift+B). That lets a
  Claude session survey the site read-only. Not yet confirmed.
- Kyle shared no passwords in chat and shouldn't. Credentials go into the app's encrypted settings later.

### Next steps (in order)
1. **Confirm CI is green** on GitHub (Actions tab).
2. **Database + action ledger (`packages/db`)**, still Phase 0:
   - Drizzle schema on Postgres: leagues, ruleset_versions, documents, snapshots, actions, action_events (append-only),
     exceptions, pauses.
   - `actions.idempotency_key` UNIQUE. Status updates go through `UPDATE … WHERE status = <expected>`, using
     `ACTION_TRANSITIONS` from `@fa/core`.
   - Test on PGlite (`@electric-sql/pglite`, free, runs in CI): a duplicate insert yields one row; two racing transitions
     yield one winner; illegal transitions are refused.
3. **FODS site survey** (needs Kyle signed in to the built-in browser). Write `docs/fods-survey.md` covering:
   - each page we need (roster, lineup, cap sheet, contracts, free agents, trades, transactions log, league rules or CBA);
   - URL patterns;
   - how lineups, signings and trades are submitted, and whether the commissioner approves them;
   - lock timing;
   - which H2H categories are used and whether Fantrax or FODS computes them.
   Then draft `leagues/hawks/ruleset.v1.json` from the CBA, with flags for unclear provisions.
4. **Phase 1 — NFL Release 1** (target: record intended moves through Week 6, Oct 15–19; live alerts Week 7, Thu Oct 22):
   - Data ingest: nflverse, ffopportunity, Sleeper projections, FantasyPros consensus, The Odds API (free key).
     Note: the cloud sandbox used in session 1 could not reach api.sleeper.app, but Trigger.dev and Vercel can.
   - Roster import: parse a pasted Yahoo "My Team" page; also accept ATMFL's scrape format.
   - Forecast v1 and an exact-scoring simulation (seeded, 10k draws).
   - Lineup optimizer: flex-aware brute force like ATMFL's, using `validateLineup` as the final gate.
   - K/DEF streaming threshold.
   - Alerts: ntfy topic + Slack app, with signed one-time approve links.
   - Trigger.dev jobs: daily planner, game-window polls, T−90 jobs.
   - Minimal Next.js dashboard on Vercel: Home, Team, Matchup, Activity, System.
5. **Accounts Kyle needs to create** (all free; confirm no credit card is required): Supabase, Trigger.dev, Vercel,
   Slack app, ntfy app on his phone.

### Open questions for Kyle
- [ ] What counts as a "valuable player" whose drop needs approval?
- [ ] Should the FODS commissioner be told about, or asked to approve, browser automation?
- [ ] NBA data sources (NBA.com terms conflict) — decide at the start of the NBA phase.
- [ ] HypeSeason roster lock timing: confirm Yahoo's default per-player game-time lock on the settings page.

### Gotchas learned
- nflverse uses `LA` for the Rams. Yahoo sometimes labels defenses by city ("DEF:Dallas").
- Yahoo's points-allowed bracket uses the opponent's full final score.
- Mid-game saves from ATMFL show partial Yahoo points; never use an unfinished game as a golden reference.
- DynastyProcess's `db_playerids.csv` lacks Yahoo ids for many 2025–26 rookies, so match those by exact normalized name.
