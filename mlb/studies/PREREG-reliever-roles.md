# Pre-registration: reliever roles (RR1)

Written Thu Dec 24 2026, about 11:00 AM PST (its commit is the time), before `studies/reliever_roles.py` or any role
code is written or run. Kyle's card the same morning, "What should I build next?": "Reliever roles" ("Tries to predict
saves better, one of the model's biggest misses for relievers"; the card said baseball changes go in only if they beat
today's model in testing). It is fix 8 of the deep dive (Claude doc "Baseball model deep dive: where it misses and how
to improve it"). Nothing below changes after the run; anything that has to change is an amendment, dated and committed
before the part it touches runs.

## What was already seen
- The deep dive (in sample, 2024-2026, every relief item at the players' real playing time) found saves 12.8 points
  RMSE of a reliever's 23.8 for the scored items, inherited runners stranded 8.2 and holds 7.2. That is a size, not a
  model: no role feature was built or scored, and **2023 was not looked at**.
- Saves 2 points, holds 1, blown saves -2, inherited runners stranded 1 (the AAA ruleset, `leagues/baseball/ruleset.v1.json`).
- The day-line store (`/mnt/project-files/mlb-pitching/day-lines`, MLB regular season 2015-2026, one row per pitcher
  per game, with saves, holds, blown saves, inherited runners and those who scored) was counted for its size only:
  about 15,000-16,000 relief appearances, 1,200-1,300 saves and 2,300-2,650 holds a full season.

## Today's model
The build in use: Double-A in every record (AA2 of `PREREG-model-v5.md`) with playing time pt-aa-v1 until seven days
before the season, then the spring model (SP1). Its relief items are Marcel's: saves, holds, blown saves, inherited
runners and inherited runners stranded per relief appearance over the three seasons before (3/2/1), regressed with 30
appearances to the league's rate, times the projected relief appearances. It knows nothing of who closes now. The
harness, seasons and rules are batch 2's (`studies/model_v5.py`, itself batch 1's `studies/model_v4.py`): projections
for S in {2018, 2019, 2021, 2022, 2023, 2024, 2025, 2026}, every fitted piece refitted on what was known after S-1,
2020 never a target. Test seasons 2023, 2024, 2025, 2026. The population and the actuals are stage 7's (batch 1's
players plus the players Double-A added; one realized replacement level for all).

## RR1: who closes and who sets up now
Per relief appearance, four rates: saves (sv), holds (hld), blown saves (bs), inherited runners stranded (irs).
Inherited runners themselves are not scored and keep today's rate.

**Rows to fit.** A pitcher p in a target season T (2016-2026, not 2020) with at least one MLB regular-season relief
appearance in T (day lines with a game and no start). A = T - 1. Target y_k = his count of k in T's relief
appearances / those appearances; weight = those appearances.

**Features** (21, all known on the as-of day; missing values stay missing, the trees route them):
1. m_sv, m_hld, m_bs, m_irs: the build's own per-appearance rates for T (Marcel, above), from `project.project_all`
   with Double-A in every record (missing for a pitcher the build does not project).
2. apps1: his MLB relief appearances in A. r1_sv, r1_hld, r1_bs, r1_irs, r1_ir: each count in them / apps1 (missing
   at 0 appearances).
3. appsL: his MLB relief appearances in A from Aug 1 on. rL_sv, rL_hld: those counts / appsL (missing at 0).
4. The as-of team: the MLB club whose 40-man roster names him on the as-of day (below), from MLB's Stats API rosters.
   fa = 1 when no 40-man names him, else 0. moved = 1 when that club is not the club of his last MLB appearance in A
   (missing when fa or no appearance in A).
5. The bullpen around him, over the pitchers on the same 40-man that day: with cp = saves in A + saves from Aug 1 of A
   (late saves count twice) and hp the same for holds, sh_sv = his cp / the club's total cp (missing when fa or the
   total is 0), top_sv = the most cp of any other pitcher there (missing when fa); sh_hld and top_hld the same with hp.
6. start_share and age: the build's projected start share and his age in T.

**The fit.** One model per rate: scikit-learn's HistGradientBoostingRegressor, Poisson loss, learning rate 0.05, 200
iterations, 15 leaf nodes, 40 rows a leaf at least, L2 1.0, no early stopping, random_state 2027, the weights above.
The trees may only rise with the rate's own build rate (m_k), its own last-season rate (r1_k) and, for saves and holds,
its late rate (rL_k) and its share (sh_sv, sh_hld); and only fall with top_sv (saves) and top_hld (holds). Every other
feature is free. Walk-forward: the model for projected season S is fitted on rows with T <= S - 1 (for 2018, T = 2016
and 2017).

**Applied.** For every pitcher the build projects in S, the four predicted rates (clipped to 0..1) replace the build's
in its rates, and its pitcher line is rebuilt at the same playing time and start share (`project.pitcher_line`), so the
seasons after S read them too.

## Two frames, each decided on its own
- **Winter (RR1).** As-of day Dec 1 of A (the day batch 2's playing time reads its 40-man rosters). Baseline AA2.
- **Spring (RR1s).** As-of day seven days before S's first regular-season date (stage 7's spring day), fitted on rows
  read the same way (the spring day of T). Baseline SP1.

## Gate (each frame, against its baseline)
Batch 2's stage 6 gate: (1) pooled points RMSE and PAR RMSE both lower; (2) PAR RMSE lower in at least 3 of the 4 test
seasons, 2023 among them; (3) no group (H, SP, RP) more than 2% higher on points or PAR; (4) the points RMSE two and
three seasons out no more than 0.5% higher.

**One fallback.** If a frame fails rule 4 alone, RR1h (or RR1s-h) is scored once: the role rates in the projected
season only, the seasons after it on the build's own rates. It must pass all four rules.

**Reported, not deciding:** the RP group's points and PAR RMSE; each rate's points RMSE at the real relief
appearances (rate x real appearances against the real count, times its points); bias; the 30 pitchers with the most
projected saves each test season against what they had.

## If adopted
`mlb/models/relief-roles-v1.json` (the frame's four fits on every target season 2016-2026, the features, a checksum;
the spring fits beside them if RR1s passes), `fa_mlb/roles.py` applying it in `pt.project` after the rate fits (the
day-line store and MLB's rosters for the as-of day; without the store, the build as it is, with a note), and
`FA_MLB_ROLES=off` to turn it off. The bid list, the offer sheet, the day rates and the fixtures in force are not
rewritten: tables rerun on it go beside the live ones, and anything in force changes on Kyle's card.
