# The tank tracker

Kyle, Dec 10 2026: "ok lets start with 1", picking from the project chat's list: "**Tank tracker.** Shows live standings
against the bottom 3, your lottery odds, and which of your moves would win you games. It warns you before a lineup or
trade hurts the tank."

The Hawks tank 2026-27 and Kyle wants a **bottom-3 finish** (Dec 6 2026; CBA Pg. 10: the 3 worst records draw 2 balls
and pick no lower than 12th; he values that floor over the 4th-10th worst's 3 balls). In this league the 3 worst are
equal (same balls, same floor), so the one line that matters is the one between the **3rd- and the 4th-worst record**.
The tracker is built around it.

Nothing here changes a lineup: Kyle's Dec 6 call ("Keep best lineups on auto") stands. The tracker says what a game or
a move is worth to the tank; the moves that would cost it wait for his Approve.

## Where it lives
- `packages/planner/src/nba/tank.ts` (`@fa/planner/nba-tank`): pure. `buildTank`, `tankLine`, `tankCost`,
  `tankGame`, `tankAlerts`, `tankPush`, `parseTankConfig`.
- `packages/planner/src/nba/finish-odds.ts`: `simulateFinish` takes a `watch` (one game fixed between two teams in
  one period, every run split on its result); `finishReplayer` gives `withRosters` (some teams' rosters replaced, same
  draws); `FinishInputs.stash` (the Hawks' G-League players, projected as if called up; never in μ).
- `apps/worker/src/lib/hawks-tank.ts`: `refreshTank` (build, push once, save), `tankHistory`, `tradeTankCost`,
  `pickupTankCost`, `tankGameFor`, `tankGuard`.
- Site: the **Tank** tab, `/l/hawks/tank` (`apps/web/app/l/[league]/tank/page.tsx`); the to-do's line on a move
  (`apps/web/lib/todo.ts` `moveGain`).
- Config: `leagues/hawks/front-office.json` `tank` (the target and the push thresholds); `leagues/autopilot.json`
  hawks `limits.tankGuard` (the guard on moves).
- Snapshot kind `hawks-tank` (kept 30 days, `lib/prune.ts`). No migration, no new source, no Browserless unit: it
  reads only the stored finish odds.

## When it runs
- After every build of the finish odds: the nightly league sweep (`hawks-cap` → `hawks-league`, about 10:40 PM PT)
  and each same-day refresh (`league-refresh`). It reads tonight's `hawks-finish-odds`, the runs of the last 45 days
  (only the fields it needs, μ only for the runs 5-10 days back), the last `hawks-tank` and tonight's trade ideas.
- The lineup runs (9 AM, 3 PM PT, pre-tip): the day's game split on its result, on the newest finish odds
  (`tankGame`, 4,000 seeded runs).

## What it shows (the Tank tab)
- **The line**: the Hawks' rank from the bottom; the team to stay below (the 3rd-worst record of the other 29; on
  equal records the one projected to win fewer); the cushion in games (the standings' games back: + is inside) and in
  projected final wins; the **magic number** (Hawks losses plus that team's wins still needed to be sure of the 3
  worst, strictly: a tie across the line is split at random here, the CBA being silent; 0 = clinched).
- The bottom-3 chance, the #1-pick chance, the first round's average pick, and the average pick **if bottom 3** and
  **with 3 balls** (from the finish odds' `firstDistIfBottomThree` / `firstDistIfThreeBalls`).
- **Bottom-3 chance by night** (one line, fixed 0-100% scale, each night on hover and in a table).
- **This matchup**: the day's game from the newest lineup run: the bottom-3 chance if the Hawks lose and if they win,
  the opponent's when it is a rival (its bottom-3 chance at least 3%), P(win) from the lineup run's matchup read.
- **The race**: up to 10 teams (the Hawks, every team with at least 0.5% bottom-3 chance, the 6 lowest by expected
  wins): record, rank, projected wins, bottom-3 chance, **strength** (its μ over the periods left against the league's
  average team, 100 = average; the calendar cancels out), the change since about a week ago, and the results since.
- **What would cost the tank**: each projected G-League player called up (the system never calls anyone up: the line
  is what it would do), every pitch, counter or offer on the table with its cost, and tonight's trade ideas that would
  hurt (how many help, hurt or leave it about the same).

## A move's cost (`tankCost`)
The Hawks' expected wins, bottom-3 chance and #1-pick chance before → after, both seasons on the **same seeded draws**
(`finishReplayer`), so every difference is the move's:
- a **trade**: the players move with their projections (picks move no strength), as on the Trades page;
- a **call-up**: the G-League player joins the bench as "reserve" (the best lineup each day decides if he plays);
- a **pickup**: the free agent joins the bench; P(plays) = his rest-of-season value ÷ (per game × his team's games
  left), capped at 1; without a value, every game (an upper bound).

"Hurts the tank" = at least **1 win added** or at least **2 points of bottom-3 chance** lost (the guard, below);
"Helps the tank" = the chance up half a point or a quarter-win fewer; else "about the same".

## Where a cost shows up
- **The autopilot's guard** (`@fa/autopilot` decide, `limits.tankGuard`): a move whose `tank` is over the guard is
  lifted to Approve with "hurts the tank: …" as its reason (journaled, and in the push). Never on the lineup
  (`set_lineup`, `late_swap`) or a read.
- **The trade agent**: ideas that hurt the tank are pitched after all others (not skipped: still on Kyle's Approve when
  the night has room); each pitch's push and row carry the line. The deadline plan's due targets get their cost too
  (names resolved to ids on the league map; picks skipped).
- **Counter replies**: the push says the counter's cost instead of the old per-game rule of thumb.
- **Pickups**: each planned offer carries its cost; the plan push lists it per player.
- **The to-do**: a move's detail leads with its tank line (not when "about the same").
- **The lineup push**: the day's game line when it matters (a rival, or a swing of at least 1 point).
- **The Sunday report**: the line ("level (0 games) against …; magic number N") and the call-ups that would cost it.

## Pushes (one a night at most, `hawks-tank`, group intel)
Each alert's key ends with the night's date and is kept for 21 days, so it goes once; a failed push is not marked and
the next build tries again.
- **start**: the first build ("Tank tracker on: bottom 3 98%").
- **drop**: the chance down 5 points or more since the last build, with why (a rival won, the Hawks won, a rival got
  weaker, the Hawks' roster changed).
- **floor**: otherwise, the chance falls under 90%, 75%, 50% or 25%.
- **record**: the Hawks out of the 3 worst by record.
- **strength**: the Hawks' strength up 8% or more (with the roster's changes: a call-up, a player off IR, a trade).
- **rival**: a rival (at least 3% bottom-3 chance) 10% weaker: selling or resting, it is tanking harder.
The thresholds are the build's own picks (`front-office.json` `tank.alerts`), not Kyle's words: change them there.

## The model behind it
No new forecast layer: everything is the finish odds' tested simulation (`nba-finish-v1`, `docs/NBA-FINISH-ODDS.md`,
studies FO-1/FO-1b) and the NBA projection (`nba-v1.5`). `tankGame` is the same simulation with one game's pairing
fixed and the runs split on it; the call-up and pickup costs are its roster replays. One game a period since period 22
(the finish odds' rule) gives the magic number's 82 games.

## Dec 10 2026 on the stored numbers
Hawks 13-33, bottom 3 98% (97.5%), about 16-66 at the end; by record tied 3rd-5th worst with Brooklyn and Oklahoma City
(level, 0 games); Oklahoma City is the line (projected 21.7 wins: 6.2 projected wins of cushion); magic number 37;
Charlotte 6-40 (99%), Cleveland 7-39 (92%). The call-up costs start with the first sweep on this build (the G-League
projections are new to the finish inputs).
