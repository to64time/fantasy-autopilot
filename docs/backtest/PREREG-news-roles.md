# Pre-registration: the news watch's role rules (Gwinnett)

Written Thu Dec 17 2026, committed before `tools/backtest-news-roles.ts` is run for the first time. Nothing below is
changed after the run; any change is a new file with a new date.

## Why
Gwinnett's news watch (`packages/planner/src/mlb/news.ts`, docs/BASEBALL-NEWS.md) pushes Kyle when a watched player's
role changes in the regular season, read from MLB's own box scores: an everyday hitter losing his job (or a part-timer
winning one), an everyday hitter out of the lineup several straight games with no IL move, a starter moving to the
bullpen (or back), a new closer or a lost closing job, a starter skipped with no IL move. Kyle asked for the watch to be
built "correct" (Dec 16 2026). A rule that fires on noise (a rest day, a doubleheader, an opener) teaches him to ignore
the pushes, so each rule is measured on real seasons before it rings.

## Rules under test
`readRoles`, `hitterRole`, `pitcherRole` and `roleHeadline` exactly as committed with this file, with
`DEFAULT_NEWS_CONFIG.roles`: window 14 days; a role read only from 8 or more of his club's games since his last roster
move; hitters everyday from a 0.80 share of his club's starts, leaving it below 0.60, bench at or below 0.30, leaving it
from 0.45; absent 3 straight games; pitchers closer from 2 saves with one in his last 4 relief outings, setup from 2
holds, relief after 2 straight relief outings with no start in 10 days; skipped when no start in 10 days while his club
played 8 games.

## Data (MLB's Stats API, the terms-gated road of `mlb/policy.json`, 1 request a second)
- Every regular-season game of **2025** and **2026** with its posted lineups and listed starters (the schedule with
  `hydrate=lineups,probablePitcher`, one request a month): the same answer the watch reads each morning.
- Every pitcher's MLB game log of each season (`hydrate=stats(type=[gameLog])`, 40 pitchers a request).
- Every MLB-level transaction of each season (`transactions?sportId=1`, one request a month), by the day MLB
  announced it.

Kept in `/mnt/project-files/mlb-news/calibration/` (never git).

## Simulation
Each day D from the 15th day of the season to its last, run `readRoles` as the morning read of D would: games before D
in the window, appearances before D, the roles of D-1's run as `previous`, each player's last roster move announced
before D. A player is watched on D when he started a game (hitters) or pitched (pitchers) for an MLB club in the 30 days
before D; MLB has him active (`level: "mlb"`) on his club of his last game unless an IL placement was announced before
D with no activation announced since (`il`), or an option, outright, DFA or release was announced after his last game
(`minors`). Every watched player at once: the measurements are per player-season.

## Truth (what happened after the item, from the same data)
- Hitter, to everyday: his share of his club's next 14 games with lineups (from D on) is 0.70 or more.
- Hitter, from everyday to part-time or bench: that share is below 0.70.
- Hitter, bench to part-time: above 0.30. Part-time to bench: 0.45 or less.
- Absent: an IL placement for him announced within 7 days of D (retroactive ones included), or he misses at least 3
  more of his club's next 5 games: **explained**. Back in the lineup within his club's next 2 games with no IL
  placement: **a rest**.
- Starter to the bullpen (or closing): no start in his next 14 days of MLB games. Into the rotation: 2 or more starts
  in his next 14 days.
- Now closing: 2 or more saves in his next 14 days. Lost the closer's job: at most 1 save in his next 21 days.
- Skipped: within 10 days of D, an IL placement announced (retroactive ones included), an option, outright, DFA or
  release, or a relief appearance: **explained**; a start within 3 days of D with none of those: **not**.

An item whose truth window runs past the season's last day is left out of the shares (counted in the rates).

## Metrics (each season, each rule)
- **Confirmed share**: items whose truth holds / items judged.
- **Rate**: items per player-season (hitters with 60 or more starts; starters with 10 or more starts; relievers with 30
  or more appearances), and the share reversed by the opposite item within 14 days (**flip-backs**).

## Decision rule
- 2025 tunes, 2026 checks.
- A rule ships at its default when its 2025 confirmed share is **at least 70%** (absent and skipped: **at least 50%**
  explained, since their push asks a question) and its flip-backs are at most 20%.
- A rule that misses is tuned on 2025 over this grid only, choosing the highest confirmed share whose rate is at most
  1.25 x the default's (ties: the fewer items):
  - hitters: (everyday, leaveEveryday) in {(0.80, 0.60), (0.85, 0.65), (0.75, 0.55), (0.80, 0.50)}; minClubGames in
    {8, 10}; windowDays in {14, 21};
  - absent: absentGames in {3, 4};
  - pitchers: reliefInARow in {2, 3}; noStartDays in {10, 14}; closerSaves in {2, 3};
  - skipped: (skippedDays, skippedClubGames) in {(10, 8), (12, 10), (14, 10)}.
  The tuned values are adopted only if their **2026** confirmed share is at least the default's on 2026 and meets the
  bar above; otherwise the default stays.
- A rule that meets the bar in neither form still runs, but rides along instead of ringing: its priority drops to 2 in
  `PRIORITY` for every group (on the page and in a push another item rings, never a push of its own).

## Output
`docs/backtest/news-roles-<season>.json`: each rule's items, confirmed share, rate and flip-backs, default and grid,
and the decision; a summary in docs/BASEBALL-NEWS.md.
