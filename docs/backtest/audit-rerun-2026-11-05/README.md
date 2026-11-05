# NBA studies re-run after the audit's harness fixes (Nov 5 2026)

Kyle asked (Nov 4 2026, multiple choice) to re-run the NBA studies after the audit fixed how they are scored
(`AUDIT-REPORT.md` BUG-008 appearance flags across long absences, BUG-009 the next-20-games target, BUG-010 the lineup
study's standard error clustered by game day, BUG-035 band RMSE on one common set of rows, BUG-037 unmatched draft
picks). Report only: nothing in `fixtures/models/` changed. The originals in `docs/backtest/` stay as the record of
each decision; these files sit beside them.

Each round starts from the fit that was live when it first ran (docs/NBA-MODEL.md), taken from git history:

| Round | Command | Starting fit |
|---|---|---|
| 1 (v1) | `pnpm backtest:nba` | none (fits from the data) |
| 2 (v1.1, the return ramp) | `pnpm backtest:nba:round2 --fit v1.json` | `git show 7892a9b:fixtures/models/nba-v1.json` (nba-daily-v1) |
| 3 A/B (v1.2, the rest-of-season blend) | `pnpm backtest:nba:layers --fit v1.1.json` | `git show cc61234:...` (v1.1) |
| 3 C (the first night back) | `pnpm backtest:nba:layers --fit v1.2.json --skip-matchups` | `git show ee71310:...` (v1.2) |
| 3 D (v1.3, the returned rule) | `pnpm backtest:nba:returned --fit v1.2.json` | v1.2 |
| 4 (vacated minutes) | `pnpm backtest:nba:vacated --fit v1.3.json` | `git show b91e36e:...` (v1.3) |
| 5 (rest of season after a return) | `pnpm backtest:nba:ros-return --fit v1.3.json` | v1.3 |
| 6 (v1.4, the rotation offsets) | `pnpm backtest:nba:ros-rotation --fit v1.3.json` | v1.3 |
| Dynasty A/S (A2, S1) | `pnpm backtest:nba:dynasty --raw ./data/raw/nba/history` | none |
| Dynasty C (C2) | `pnpm backtest:nba:dynasty:start --raw ./data/raw/nba/history` | none |

Every run used `--out <this folder>/<file>`, never `--write-fit`. Data: sportsdataverse releases (CC BY 4.0) downloaded
Nov 5 2026 into `data/raw/nba/` (gitignored): `player_box_2024-2026.csv`, and in `history/` `player_box_<2003-2026>.parquet`,
`nba_stats_season_<2003-2026>.csv` (`nba_stats_player_season_stats/player_season_stats_<s>.csv`), `draft_<2003-2026>.csv`,
`rosters_<2025-2027>.csv`. Test season 2026 everywhere, train 2024-2025 (dynasty: drafts 2003-2014 / 2015-2025).

The results and what they mean: docs/NBA-MODEL.md → "Re-run after the audit's harness fixes", docs/NBA-DYNASTY.md → the same.
