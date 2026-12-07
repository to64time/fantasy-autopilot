# The prospect rating (the rookie draft board, part 2) — pre-registered

Kyle, Dec 6 2026, on the card: **"Picks now, prospect model next"** (`docs/DRAFT-BOARD.md`). Same rule as every model
here (CLAUDE.md → Models): sources, outcome, baseline and gates are written down and committed before the run, and
nothing below changes after it. No rating is shown or used until it passes.

## Why
The league drafts only that year's draft-eligible players (CBA Pg. 11), after the real NBA draft. Today the system
values a rookie by his real NBA slot alone (the slot curve, nba-dynasty-v1.6). Two questions:
- **A, the June board:** once the NBA draft has given slots, does a college player's production say more about his
  first four NBA seasons than his slot does? If yes, the Hawks can take the better player where the slot order is wrong.
- **B, the watch list:** before the draft (now), which college players are worth watching? No order of the 2027 class
  exists in any free source (sportsdataverse's `draft_2027.csv` is the 2026 class reshuffled).

## Data (all free; terms already checked)
- **College seasons:** sportsdataverse `espn_mens_college_basketball_player_boxscores/player_box_<season>.parquet`
  (CC BY 4.0, ESPN upstream through the releases only, the same terms as the NBA files; `SOURCES.sdvMbbPlayerBox`),
  seasons 2008-09 to 2025-26 (the file's season is the end year). Summed per player-season from the box scores
  (regular season and postseason games; a `did_not_play` row is no game).
- **NBA outcomes:** sportsdataverse `espn_nba_player_boxscores`, already allowed, seasons 2009-10 to 2025-26, scored
  with the Hawks' league scoring (`leagues/hawks/ruleset.v1.json`, `@fa/scoring`).
- **The real picks:** `fixtures/ingest/nba/drafts-wikipedia.csv` (Wikipedia, CC BY-SA; drafts 2003-2026).
- Out: NBA.com and stats.gleague (fantasy use banned), Sports Reference (bars scrapers and AI prompting), any mock
  draft or scouting text (editorial, not data).
- **Matching:** a draftee to his college player by name (lower case, accents, punctuation and Jr./Sr./II/III dropped)
  among the players of his draft year's college season; a name with two college players that season is left out and
  counted. College to NBA by ESPN athlete id (one id per person: checked Dec 7, 78 of the 79 ids shared by the 2024-25
  college and 2025-26 NBA files carry the same name), else the unique NBA player of that name whose first game falls in
  the two seasons after the draft, else no NBA games (outcome 0), listed.

## Features (each player-season; per 40 minutes unless said)
Points, rebounds, assists, steals, blocks, turnovers; three-point attempts; true shooting % (pts / (2 × (FGA + 0.44
FTA))); free-throw rate (FTA / FGA); minutes a game; games; **college seasons so far** (1 in his first season in the
files, counted from 2008-09; capped at 4; the age proxy, since the files carry no birth date; players already in college in 2008-09 read young in the first build seasons, said here and left as is); the team's point margin
a game that season (strength of team). Players with under 10 games or under 10 minutes a game that season are not in
any sample.

## Study A, the June board
- **Sample:** every pick of drafts 2009-2022 matched to his college season that ends in the draft year (the 2018 draft: 2017-18). Others (overseas, high
  school, G League, unmatched) are out and counted.
- **Outcome:** league points in his first four NBA seasons (draft year + 1 to + 4), summed; 0 with no games.
- **Arms:**
  - **S, the slot (today's method, refit fairly):** least squares of the outcome on `1, exp(−λ(n − 1))`, n the overall
    pick, λ from {0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08, 0.10} by leave-one-draft-out on the build drafts.
  - **P, slot + college:** S's two terms (S's λ) plus the features, standardized on the build drafts, ridge (the two
    slot terms unpenalized), penalty from {0.1, 0.3, 1, 3, 10, 30, 100, 300} by leave-one-draft-out on the build drafts.
- **Build drafts 2009-2017; test drafts 2018-2022** (each test draft's fourth season ends by 2025-26). Both arms refit
  on all build drafts and scored once on the test drafts.
- **Gates (all must pass):**
  - **A1:** P's test RMSE below S's by more than one bootstrap SE of the paired difference (1,000 resamples of players,
    seed 20261207).
  - **A2:** P's mean within-draft Spearman correlation with the outcome at least S's.
  - **A3:** in at least 4 of the 5 test drafts, P's top 10 by prediction scored at least as many outcome points as S's
    top 10.

## Study B, the watch list
- **Sample:** every college player-season 2008-09 to 2021-22 in the files that meets the minimums.
- **Matching (B, written Dec 7 before any outcome was read):** NBA by ESPN athlete id, else the unique NBA namesake
  first seen in the four seasons after, only when his name is unique among that college season's players.
- **Outcome:** league points in the four NBA seasons after that college season (season + 1 to + 4), whenever he
  entered; 0 with no games.
- **Arms:**
  - **B0, the simple read:** least squares on points per 40, minutes a game and college seasons so far.
  - **W, the watch model:** ridge on all the features above, penalty from the same grid by leave-one-season-out on the
    build seasons.
- **Build seasons 2008-09 to 2016-17; test seasons 2017-18 to 2021-22.**
- **Gates (all must pass):**
  - **B1:** W's test RMSE below B0's by more than one bootstrap SE of the paired difference (resamples of players,
    seed 20261207).
  - **B2:** in at least 4 of the 5 test seasons, W's top 30 by prediction scored at least as many outcome points as
    B0's top 30.
- Reported beside, not gated (both studies): each arm's top 10 per test year with outcomes, calibration by decile, and
  how many top-30 NBA picks each test season's top 30 held.

## Then
- **A passes:** the June board ranks the class by P (slot + college), shown beside the slot; the Hawks' picks keep their
  slot-curve value (the picks view is unchanged). **A fails:** the June board stays by slot.
- **B passes:** the Draft tab lists the 2027 watch list (the current season's college players by W, refreshed
  nightly from the free files: no Browserless unit), each with his score and his line. **B fails:** no watch list.
- Either way the results go to Kyle before anything ships; `prospect-rating-v1` only on his OK.
- **Forking paths:** the first look at these outcomes for this question; one comparison per study is logged. Not
  covered: overseas and high-school prospects (no free data), so a board built on this always says so. The clean check
  is the 2026 draft's first four seasons, and for B the 2022-23 to 2025-26 college seasons as their windows close.
- **Shared code:** the ridge, the leave-one-group-out penalty pick and the paired bootstrap live in `@fa/backtest`
  `prospect-fit.ts` so the G League rating study (`docs/GLEAGUE-RATING.md`) can use them too.
