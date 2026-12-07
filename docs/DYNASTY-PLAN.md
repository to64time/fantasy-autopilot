# The living dynasty plan (the Hawks, to 2029-30)

Kyle, Dec 7 2026: "Living dynasty plan: a multi-year roadmap to 2029-30 covering picks, cap, Bird rights and when to
flip from tanking to contending, updated as moves happen." The site's **Plan** tab (`/l/hawks/plan`). Nothing on it is a
move: every pick, renouncement, re-signing and trade stays Kyle's (CLAUDE.md → Every other move).

## What it reads (no new source, no Browserless unit)
The snapshots the nightly sweep already writes: the league map (`hawks-league`: every team's players' values by season
and every team's picks), the contracts board (`hawks-contracts`: Kyle's deals by season, keeper calls, the going rate,
the starter line), the draft board (`hawks-finish-odds` `board`: the 2027 picks' landing odds, four-year values and
salaries; this season's bottom-3 odds) and the offseason plan (`hawks-offseason`: summer 2027's room in the plan).

## The rules
- **Phases** from Kyle's compete season (`front-office.json` `competeSeason`, 2029-30; Kyle, Oct 28 2026): this season
  **Tank** (Kyle, Dec 6: bottom 3, Peterson in the G League), 2027-28 **Build**, 2028-29 **Consolidate**, 2029-30 on
  **Compete** (the autopilot plan's phases 4-6).
- **Strength by season:** each team's lineup-weighted value (the map's weights: six starters in full, the rest at 0.3)
  of its players' values that season plus its picks' values once they are rookies (the dynasty fit's round values by
  the original team's rank; the Hawks' 2027 picks from the draft board). A Hawk counts only while under contract
  (options included) or while the plan keeps his rights; every other team counts its roster as it stands (as the map).
- **The contender line:** the 10th-best other team that season (the map's contender cut).
- **Bird rights** (CBA Pg. 8-9): a deal ending inside the window is decided the summer after it. A keeper is kept
  (a UFA re-signed over the cap with Bird rights, priced at his worth at the going rate; an RFA qualified and matched).
  Anyone else is kept when his first season after the deal is worth at least his hold or QO at the going rate (the
  offseason plan's option rule), else renounced for room; this season's sells say "sell by Jan 15, else renounce".
  Two-ways: Bird rights accrue while held through it (CBA Pg. 3), the year-3 hold counts.
- **Cap by season:** deals and options counted, holds and QOs out, a kept player at his worth, each pick at its rookie
  salary for four seasons (a 2027 first at the draft board's expected salary, a later first at the scale's middle slot,
  a second $2.0M); G-League unit and two-ways out (FODS's payroll). Room under the soft cap on this season's lines and on
  lines grown 7% a season (next seasons' lines are not announced).
- **What the room buys:** starter-sized signings at the going rate (the board's starter line value): room ÷ price ×
  value. A best case: the free-agent class and other teams' room are not modelled.
- **The flip:** the compete season stays Kyle's. The plan says **ahead** (strength plus room reaches the line before
  2029-30: flipping a summer early is an option), **on track** (reached in 2029-30: flip in summer 2029) or **behind**
  (points short in 2029-30, with about how many average firsts that is).
- **Picks by draft:** a draft two or more seasons before 2029-30 is **drafted and developed**; the one just before is
  **draft or trade at the flip**; 2030 on are **currency** for 2029-30 help (keep a 1st every other year: Stepien).
- **What moved the plan:** every build compares itself with the last one (picks in and out, the core, a Bird-rights
  call, the flip, the compete season's rank, payroll and gap) and keeps the last 12 changes.

## When it is rebuilt
After every offseason plan: the nightly league sweep (`hawks-league.ts`), every same-day refresh after a trade (the
refresh re-runs the sweep) and every FODS salary read (`hawks-reads.ts`). A move shows on the next of those.

## Where it runs
`@fa/planner` `nba/dynasty-plan.ts` (`dynastyPlan`, `keepsRights`, `planChanges`; subpath `@fa/planner/nba-dynasty-plan`),
the worker's `lib/hawks-dynasty-plan.ts` (`refreshDynastyPlan`, snapshot `hawks-dynasty-plan`), the site's
`app/l/[league]/plan/page.tsx`. Tests: `packages/planner/test/nba-dynasty-plan.test.ts`,
`apps/worker/test/hawks-dynasty-plan.test.ts`.

## What it does not know
Next seasons' cap lines, the agents' prices, the free-agent market's depth, other teams' re-signings and room, and where
later picks land (round values by today's rank). It is a heuristic roadmap on the models that passed their studies, not
a new model; numbers move as the values do.
