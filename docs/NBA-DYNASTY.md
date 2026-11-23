# Dynasty value for the Hawks — deep dive (aging curve, draft slots)

The daily projection's evidence is in `docs/NBA-MODEL.md`; this is the dynasty layer: what a player (or a draft pick)
is worth over the next five seasons, so a Hawks trade grade is not only about this season. Same rule (CLAUDE.md →
Models): sources, hypotheses, baselines and the promotion rule are written down before the run, and a layer ships only
if it beats what is live.

## RD — the draft-slot values on the real picks, pre-registered (Nov 22, 2026, before the run)
Written and committed before `pnpm backtest:nba:real-drafts --record` runs; nothing below changes after the run. Kyle
asked for it (Nov 22, multiple choice: "Re-run next", then "start the re-run of the draft studies").

- **Why:** every draft-slot value live today (`nba-dynasty-v1.5`: S1 in `draft.years`, the round spread values in
  `draft.round`) was built from sportsdataverse's `espn_nba_draft` files, which are ESPN's pre-draft prospect order, not
  the picks (docs/NBA-DATA-SOURCES.md → Drafts). Since Nov 22 the live rookies use their real slot on that curve (Kyle:
  "Real picks now"). **Question:** built from the real picks instead, do the values predict the real picks' outcomes at
  least as well, and their round levels no worse?
- **Not a new search:** nothing is chosen. Y1-F's shipped rule (F\*: each draft's outcomes weighted by recency, halving
  every 2 drafts), S1's form (`c + b·exp(−λ(n−1))` per career year, λ on the grid), the spread rule (`roundSpreadValues`
  on the Nov 4 rosters, `fixtures/hawks/league/lineup-sixth-2026-11-04.json`), the rolling origins (career year `y` of
  draft `d` known after season `d + y`) and the sample rules (study B's: the unique ESPN player of that name whose first
  game is in seasons `d + 1 … d + 3`; none → never played, 0; a namesake debuting later → left out) are as registered.
  The one change is the input.
- **The real picks:** `fixtures/ingest/nba/drafts-wikipedia.csv` (Wikipedia, 1,430 picks 2003-2026, each draft checked;
  `pnpm nba:drafts`), with ESPN's spelling for the 12 picks its box scores spell apart
  (`fixtures/ingest/nba/drafts-espn-names.csv`: Vujačić, Spanoulis, Luis Flores, Aşık, Jerome Jordan, Kanter → Freedom,
  Hummel, Erik Murphy, Pöltl, Mykhailiuk, Kenyon Martin Jr. → KJ Martin, Ron Holland → Ronald Holland II; found by
  listing every never-played real pick with a near-named box-score player who debuted in his window; three near names
  were other players and stay never played: Tommy Smith, Aaron White, Jaylen Hands). The round is the draft's own (a
  forfeit leaves a round short: 2003 and 2004 have 29 firsts).
- **The arms, both scored on the real picks** (the player drafted at each slot, in his real round):
  - **E, today:** the values built at each origin from ESPN's order (what runs live: today's curve at the real slot).
  - **W, the refit:** the same values built from the real picks.
- **Measured as Y1-F:** the spread values at origin `d − 1` (career years 1-4), S1 at origin `d` (years 2-5); window
  levels weighted 0.9 per later season; jackknife SEs over drafts; S1's per-pick summary `Σ_y 0.9^{y−2} RMSE_y` over
  both rounds.
- **Gates on Y1-F's test drafts 2020-2025 (all must pass):**
  - **G1, the rookies:** W's S1 per-pick summary not above E's by more than one jackknife SE of the paired difference.
  - **G2, the firsts:** W's spread round-1 |window level| at most E's or 5%, whichever is larger.
  - **G3, the seconds:** W's spread round-2 |window level| at most E's or 15%, whichever is larger.
  - **H1 (reported, not gated):** W's S1 summary is below E's (the real slot carries what ESPN's order does not).
  - Reported beside, not gated: the same on drafts 2015-2025 (study B's test drafts), S1's levels by round, and what W
    would ship (refit through 2026) against the live values: the spread values by career year, S1 at slots 1, 2, 5, 9,
    12, 15, 23, 30, 45, 60, and the Hawks' rookies valued by slot (Peterson 2026 #2, Ejiofor 2026 #23, Essengue 2025 #12).
- **Then:** a pass goes to Kyle with the before/after; nothing goes live without his OK, and then as
  `nba-dynasty-v1.6` (`draft.years` and `draft.round.years` rebuilt from the real picks with F\*'s weights through 2026;
  everything else as it is), with `draft.byRank` re-derived on the new S1 by B2's tool and rule (`pnpm backtest:nba:slots`)
  and reported before it ships. A fail keeps v1.5's values (the live rookies keep their real slot on today's curve) and
  goes to Kyle with the gate that failed.
- **Forking paths, said up front:** drafts 2020-2025 were scored by Y1-P and Y1-F (the ledger lists both); RD is a data
  correction, not suggested by any outcome, and logs 1 comparison. The clean check is the 2026 draft's first season,
  after the 2027 season (the holdout).
- **Data checks run before this commit (no outcome level of any draft read):** seasons 2003-2026, drafts 2003-2025.
  ESPN's order: 1,380 picks, 1,146 matched, 207 never played, 27 left out (study B's counts); **arm E built through 2026
  reproduces the live v1.5 exactly** (`draft.years` and `draft.round` max |diff| 0). The real picks: 1,370 picks, 1,187
  matched, 160 never played, 23 left out, 1,347 samples. Y1-F's validation table reproduces on the same files (54.3 /
  43.1, summary 1,956).
- **Recorded:** `--record` scores once, writes `docs/backtest/nba-real-drafts.json` (the inputs' sha256 with it) and
  logs the look. Code: `@fa/backtest` `nba-real-drafts.ts` (`RD_STUDY`, `evaluateRd`, `rdDecision`; Y1-F's
  `y1fRows` / `evaluateY1F` take the scored set apart from the build set), `tools/backtest-nba-real-drafts.ts`
  (`pnpm backtest:nba:real-drafts`).

### RD. Results (Nov 22, 2026, 5:04 PM PST; `pnpm backtest:nba:real-drafts --record`, `docs/backtest/nba-real-drafts.json`)
The rules were committed and pushed before this run (`4ec07d7`, pushed 5:03 PM PST; the run started 5:03:52 PM).

**W passes all three gates; H1 does not hold.** Built from the real picks, the values predict the real picks' outcomes
as well as today's (a tie, not the gain H1 expected), and their levels stay inside the bounds. It goes to Kyle; nothing
is live until he says.

| Test drafts 2020-2025 (rolling) | E, today (ESPN's order) | W, the refit (real picks) | Gate |
|---|---|---|---|
| Rookies, S1 per-pick summary | 1,818 | 1,822 (+3.5 ± 6.8) | G1: not worse by more than 1 SE: passes |
| Firsts, spread values | −5.5% | −3.5% ± 2.0 | G2: at most 5.5%: passes |
| Seconds, spread values | −9.1% | −12.2% ± 8.3 | G3: at most 15%: passes |
| S1 level, firsts / seconds | −6.6% / −8.0% | −3.0% / −9.9% | reported |

On drafts 2015-2025 (reported): S1 summary 1,845 → 1,842 (−2.8 ± 3.5), firsts −3.7% → −3.2%, seconds −24.9% → −14.9%.

**What it says:** ESPN's pre-draft order and the real slots carry about the same information about how a pick turns out
(the order is about 6.6 slots off, but in both a lottery pick is a lottery pick), so correcting the input neither helps
nor hurts the accuracy measurably on these drafts. The refit is right by construction (the round a player was really
drafted in, the players really drafted), its levels are no worse, and on the wider window the seconds are less
undervalued.

**What W would ship** (refit on every real draft through 2026, F\*; career years 1-5):
- spread values, firsts **996 / 1,045 / 1,078 / 1,054 / 1,059** (live 999 / 1,031 / 1,055 / 1,034 / 1,029); seconds
  **277 / 383 / 392 / 536 / 445** (live 229 / 361 / 382 / 536 / 470). A coming first's window value (Kyle's weights
  0.5 / 0.7 / 0.9 / 1.0 / 1.0) rises 1.4% (2027 first: 3,716 → 3,770), a coming second's 4.5% (1,403 → 1,467); a 2029
  first +0.5%, a 2029 second +11.9%.
- the Hawks' rookies by slot, 2027-28 … 2030-31: Peterson (2026 #2) 1,343 / 1,430 / 1,572 / 1,465 → **1,378 / 1,496 /
  1,572 / 1,433**; Ejiofor (2026 #23) 563 / 587 / 545 / 530 → **588 / 620 / 574 / 582**; Essengue (2025 #12) 920 / 901 /
  876 / 876 → **966 / 919 / 918 / 918**.
- **`draft.byRank` re-derived on W's S1** (B2's tool and rule, `--floor nba`, rounds 1 and 2): the same horizons pass
  (k = 0 and 1; k = 2 and 3 keep the round's value) for both rounds; the ratios flatten. Firsts k = 0 **0.656 / 0.869 /
  0.976 / 1.053 / 1.154 / 1.291** (live 0.617 / 0.857 / 0.975 / 1.06 / 1.171 / 1.32), k = 1 **0.783 / 0.906 / 1.002 /
  1.058 / 1.044 / 1.207** (live 0.759 / 0.896 / 1.003 / 1.064 / 1.05 / 1.228); seconds k = 0 **0.842 / 0.956 / 0.999 /
  1.024 / 1.075 / 1.104** (live 0.697 / 0.915 / 0.998 / 1.047 / 1.143 / 1.201), k = 1 **0.901 / 0.959 / 1.004 / 1.027 /
  1.025 / 1.083** (live 0.811 / 0.922 / 1.007 / 1.051 / 1.049 / 1.16). RMSE against the round's value, k = 0: firsts 923.7
  → 744.8, seconds 159.1 → 135.6.

**Caveats, named:** a tie on accuracy, so the case for W is correctness, not a measured gain; drafts 2020-2025 were
scored before (Y1-P, Y1-F); the seconds' SE is wide (±8 points); the byRank ratios are re-derived, not re-tested
beyond B2's own split; the 2026 draft's first season (after the 2027 season) is the first clean check.

**Shipped: `nba-dynasty-v1.6`** (Kyle, Nov 22 2026, multiple choice: "Ship v1.6"). Written on a copy of v1.5 in three
steps, each tool's own write: `pnpm backtest:nba:real-drafts --write-fit … --version nba-dynasty-v1.6` (`draft.years`,
`draft.round.years`), then `pnpm backtest:nba:slots --fit … --floor nba --round 1` and `--round 2 --write-fit …`
(`draft.byRank`, labelled v1.6.1 / v1.6.2 on the copy; reports `docs/backtest/nba-real-drafts-b2-first.json` /
`-second.json`), checked to differ from v1.5 only in those three blocks, and shipped as one version. Every pick table
follows (`pickWindowValues`: the plan, the map, the brainstorm, the Trades page), and every rookie valued by his slot.

## Y1 — the aging curve's level, pre-registered (Nov 19, 2026, before the run)
Written and committed before `pnpm backtest:nba:y1 --record` runs; nothing below changes after the run. Kyle picked it
(Nov 19, multiple choice: "Start study Y1"). The audit's draft is AUDIT-2026-11.md §4.5 → Y1; where this differs, it
says why.

- **Question:** do the later seasons the window values run high on the newest seasons, and does a level correction or
  a two-part curve (availability × per-game rate) remove that without losing the ranking?
- **Where it came from (forking paths, said up front):** the audit (§3, methodology F3) measured A2 on study A's test
  slice: predicted ÷ realized − 1 = +7.6% / +10.8% / +11.9% / +12.7% / +10.3% at k = 1-5, B1 within 3%, and the top
  450's availability (season total ÷ 82 × per-game) falling from 0.76-0.82 (2003-2017) to 0.70-0.75 (2018-2026). Study
  C's table showed C2 running 5-10% high at k = 2. The hypothesis was suggested by the test origins themselves; the
  ledger says so.
- **What is new in the harness (H0 for the dynasty layer):**
  - **Rolling origins.** The audit's numbers come from one fit on the pairs through 2017. The live fit is refit on
    every pair through the last completed season, and was never scored out of sample (audit finding 5). Y1 scores that
    process: at each origin `t`, every model is fitted on the pairs whose outcome season is ≤ `t` (what was known at
    the end of season `t`) and predicts `t + k`. The baseline is A2 / C2 refit each season, not the 2017 fit. A fixed
    level shift that began around 2018 is partly absorbed by a refit, so the baseline may already be closer than 8-13%.
  - **Validation origins 2012-2016** (pairs with outcome season ≤ 2017) choose the candidate; **test origins
    2018-2025** (outcomes through 2026) are scored once.
  - **The holdout:** no 2027 file is read (`guardHoldout`); after the 2026-27 regular season, origin 2026's k = 1 is
    scored once for the baseline and every candidate (the A path; later horizons need later seasons).
  - **Standard errors:** a delete-one-origin jackknife over the test origins for the levels and the RMSE differences;
    the rank's difference by origin (SE of the mean over the fully observed origins 2018-2021).
  - **The ledger** (`docs/backtest/ledger.json`) gains the dynasty test set (origins 2018-2025): 15 comparisons before
    Y1 (A 3, A-2 2, C 10). The gates below are not z-tests, so the count sets no bar here; it is recorded.
- **Units:** as A and C. For each season `s`, a player's availability `A_s = games_s ÷ L_s` and per-game rate
  `R_s = 82 × points_s ÷ games_s` (0 when he did not play), so `P_s = A_s × R_s` exactly. The era availability `E_t` is
  the audit's statistic: over season `t`'s top 450 by `P_t`, `Σ points ÷ Σ (L_t × points per game)`, their
  availability weighted by per-game rate (0.76-0.82 in 2003-2017, 0.70-0.75 in 2018-2026).
- **Paths, each scored on its own** (the window's later seasons use them live: `@fa/planner` `nba/dynasty.ts`):
  - **A**: A2 from the completed seasons, k = 1-5 (live for k ≥ 2 before a team's 5th game, for a player with no game
    yet, and in the offseason; k = 1 is the current season, valued live by the daily projection, and is reported).
  - **C at N = 5, 10, 20, 41, 60**: C2 with the start at checkpoint N, k = 2-5, players with a game by then (live
    from a team's 5th game: every Hawks valuation in season).
- **Slice and level:** each origin's top 450 by `P_t` (C paths: those of them with a game by N), as A and C. The level
  is `Σ predicted ÷ Σ realized − 1` per k; a path's **window level** weights the k means by `0.9^{k − k_min}`.
- **Baseline:** rolling A2 (A path) and rolling C2 (C paths), the live forms.
- **Candidates** (each one form for all six paths, all rolling):
  - **L1, a level ratio:** the baseline × `r`, with `r` = Σ realized ÷ Σ fitted over the slice pairs whose outcome
    season is among the newest `W` ≤ `t` (in-sample, from the same rolling fit), one `r` per path and k; `W` ∈ {1, 3, 5}
    chosen on validation.
  - **L2, two parts:** `P̂ = Â × R̂`. Availability `Â`: least squares of `A_{t+k}` on `[1, A_t, A_{t−1}, A_{t−2}, R_t]`
    × (1, x, x²) (C paths add `A_N` × (1, x, x²)). Rate `R̂`: least squares of `R_{t+k}` weighted by `A_{t+k}` (so that
    `Â × R̂` estimates `E[A × R]`), on `[1, R_t, R_{t−1}, R_{t−2}, A_t]` × (1, x, x²) (C paths add `R_N` × (1, x,
    x²)). `x` is the clipped centred age, as A2's; each part is floored at 0.
  - **L3, two parts with the era:** L2 with `E_t` × (1, x, x²) added to the availability part.
  - (The audit's L3 was "L2 with an era term"; the term is fixed here as the audit's own statistic.)
- **Selection, on validation only:** the lowest sum over the six paths of the slice RMSE summary (A: Σ_k 0.9^{k−1}
  RMSE_k; C: Σ_k 0.9^{k−2} RMSE_k), validation origins 2012-2016, pairs with outcome season ≤ 2017. L1 enters at its
  best `W`; L1 at that `W`, L2 and L3 are scored on test against the baseline, and only the selected one, **Y\***, can
  ship.
- **Hypotheses:** **H1:** the rolling baseline still runs high on test: window level above +3% on the A path and on at
  least three of the five C paths. **H2:** Y\* brings every path's window level within ±3%.
- **Gates on the test origins, for Y\* (all must pass):**
  - **P0:** the baseline's window level is above +3% on at least one path (something to fix). If it fails, the refit
    already holds the level; nothing ships, and the audit's figure is explained by the frozen 2017 fit.
  - **P1:** Y\*'s window level within ±3% on all six paths, and every (path, k) level within ±6%. (The audit's draft
    asked ±3% at every k: with 4-8 origins per k a single cell moves several points with one season's shock, so the
    bar is on the window, with a looser bar on each cell.)
  - **G1:** on every path, Y\*'s slice RMSE summary is not above the baseline's by more than one jackknife SE of the
    paired difference.
  - **G2:** on every path, Y\*'s rank correlation (A: the window value `Σ_{k=1..5} 0.9^{k−1} P_{t+k}`; C: the later
    seasons' `Σ_{k=2..5} 0.9^{k−2} P_{t+k}`; Spearman within each origin's slice, origins 2018-2021) is not below the
    baseline's by more than one SE.
  - **Reported, not gated:** the age pairs (A path), the every-sample RMSE, each origin's level, the level of the
    frozen 2017 fit on every path (the audit's measure), and the era availability by season.
- **Then:** a pass goes to Kyle with the numbers; nothing goes live without his OK, and then as `nba-dynasty-v1.5`,
  refit through 2026, with the form in `@fa/models` (the backtest and the live values sharing it). A fail keeps
  `nba-dynasty-v1.4`; the 2027 holdout reports the baseline and every candidate at season's end.
- **Not in this study (named):** the picks' side (S1 and the round values; the audit names their level against the
  veterans as the other half of the tilt), position or archetype aging (Y4), rookies' years 1-4 (Y2), the current
  season's own value (the daily projection), and the A-2 lost-season rule.
- **Validation, run before this commit (origins 2012-2016, outcomes ≤ 2017; no test origin scored):** the summed slice
  summaries were baseline 10,159, L1 W=1 10,291, W=3 10,223, **W=5 10,202**, L2 10,239, L3 10,274, so **Y\* = L1 at
  W = 5**. On these origins the rolling baseline runs *low* (window level −1.5% on the A path, −3.2% to −5.2% on the C
  paths) and every candidate lowers it further, so none beats the baseline there; validation predates the 2018 drop and
  can only rank the candidates. Two corrections were made before this commit, neither from a test number: L3's era term
  first used the unweighted mean availability of the top 450, which is not the audit's statistic (it shows no drop:
  0.67-0.70 throughout) and was replaced by the rate-weighted one above (L3's validation score 10,417 → 10,274; the
  selection did not change); and the data were checked against study A: the 2017 fit reproduces study A's test level on
  today's download (k = 1-5: 886 / 807 / 718 / 622 / 528 vs 824 / 729 / 642 / 553 / 480 realized), which study A's own
  tool also gives today. The committed `docs/backtest/nba-dynasty.json` (Nov 5) reads 886 / 807 / 719 / 623 / 530: the
  sportsdataverse release was refreshed in place since, so the report now records each input's sha256.
- **Recorded:** `--record` scores the test origins once, adds the 3 comparisons to the ledger's dynasty test set and
  writes `docs/backtest/nba-y1.json`. Code: `@fa/backtest` `nba-y1.ts`, `tools/backtest-nba-y1.ts`
  (`pnpm backtest:nba:y1`; without `--record` it prints the validation table, the selected candidate and a reproduction
  of study A's published 2017-fit level, nothing else of the test origins).

### Y1. Results and decision (Nov 19, 2026, 7:33 PM PST; `pnpm backtest:nba:y1 --record`, `docs/backtest/nba-y1.json`)
The rules were committed at 7:32 PM PST (`fbf976e`), before this run.

**Y1 fails; `nba-dynasty-v1.4` stays.** The live process does run high (H1 holds), but the selected candidate (L1 at
W = 5) only trims the level, and the one candidate that removes it (L3) costs accuracy and rank on the paths used in
season.

**The level on the test origins** (window level on the slice; the baseline's jackknife SE in brackets):

| Path | Baseline (rolling, live) | L1 W=5 (Y\*) | L2 | L3 | The 2017 fit (the audit's measure) |
|---|---|---|---|---|---|
| A2, k 1-5 | **+8.9%** (±0.4) | +6.0% | +10.2% | +3.4% | +10.1% |
| C2 N=5, k 2-5 | **+7.8%** (±0.6) | +7.7% | +8.1% | +2.7% | +8.6% |
| C2 N=10 | **+8.0%** (±0.4) | +7.5% | +7.8% | +1.9% | +8.9% |
| C2 N=20 | **+9.1%** (±0.4) | +8.2% | +7.6% | +1.4% | +10.1% |
| C2 N=41 | **+10.0%** (±0.4) | +8.6% | +7.0% | +0.8% | +10.9% |
| C2 N=60 | **+10.6%** (±0.4) | +8.8% | +6.6% | −0.2% | +11.7% |

**Accuracy and rank** (slice RMSE summary, candidate − baseline ± jackknife SE; Spearman of the window value, origins
2018-2021, difference ± SE):

| Path | Baseline summary · ρ | L1 W=5 | L2 | L3 |
|---|---|---|---|---|
| A2 | 2,051 · 0.772 | −4.2 ± 1.7 · 0.000 | −0.1 ± 14.1 · −0.004 ± 0.004 | −16.8 ± 16.6 · −0.003 ± 0.005 |
| C2 N=5 | 1,850 · 0.732 | −0.8 ± 3.0 · 0.000 | +6.9 ± 5.8 · −0.009 ± 0.003 | +8.5 ± 4.0 · −0.011 ± 0.003 |
| C2 N=10 | 1,811 · 0.742 | −1.8 ± 3.0 · 0.000 | +3.2 ± 7.6 · −0.007 ± 0.005 | +4.0 ± 6.2 · −0.008 ± 0.005 |
| C2 N=20 | 1,776 · 0.760 | −3.2 ± 3.3 · 0.000 | +9.5 ± 7.1 · −0.012 ± 0.005 | +15.2 ± 4.8 · −0.015 ± 0.005 |
| C2 N=41 | 1,723 · 0.789 | −4.1 ± 3.3 · 0.000 | +9.7 ± 8.2 · −0.012 ± 0.004 | +20.0 ± 6.3 · −0.016 ± 0.004 |
| C2 N=60 | 1,685 · 0.808 | −4.8 ± 3.1 · 0.000 | +4.7 ± 7.4 · −0.011 ± 0.004 | +15.5 ± 6.8 · −0.015 ± 0.004 |

Age pairs (A path): baseline 73.2%, L1 73.2%, L2 73.7%, L3 73.6%.

**The gates for Y\* (L1 at W = 5):** P0 passes (the baseline is above +3% on every path). **P1 fails**: no path comes
within ±3% (A2 +6.0%; C2 +7.5% to +8.8%), and its cells reach +10.3% (A2 k = 4) and +12.4% (C2 N=60 k = 4). G1 passes
(its summary is a little lower on every path). G2 passes (a ratio per k leaves the ranking as it was). **H1 holds**
(the baseline is above +3% on all six paths); **H2 fails**. For the record, L2 fails P1, G1 and G2; L3, not selected,
would have failed P1 (A2 +3.4%), G1 (C2 at N = 5, 20, 41 and 60, by 2-3 SEs) and G2 (C2 by about 3 SEs).

**What it says:**
- **The level problem is real for the live process, not only the frozen 2017 fit.** Refitting every season removes
  about one point of the 8-12% (A2 +10.1% → +8.9%), and every test origin runs high on its own (A2 +6.5% to +10.2% by
  origin; C2 +6.0% to +13.9%). The later seasons of every curve-valued player are worth about 8-11% less than the window
  says.
- **Where it matters:** between two curve-valued players the error mostly cancels (both sides are high by a similar
  share), so player-for-player verdicts barely move. Against a draft pick (S1, a separate component whose level against
  today's draftees has not been measured this way) a veteran's later seasons are favoured by up to that share. That is
  the tilt the audit named; Y1 confirms the veterans' half of it.
- **L3's era term moves the level but not the order.** It brings five of six paths within 3% by scaling availability
  with the era statistic, but it also re-ranks players, slightly worse (ρ −0.015 on the C paths). A correction that
  moves only the level would need to keep the baseline's ranking.
- **Post hoc (not a test, said as such):** L1's per-origin level falls once its five-season window holds only
  post-2017 seasons: A2 +6.9% to +9.2% at origins 2018-2021, +1.6% to +2.3% at 2022-2025; C2 +2.3% to +7.7% at
  2022-2024. A ratio from the newest seasons may hold the level from here on, but that idea came from these test
  origins, so only later seasons can check it.

**Then:** nothing changes live. The 2027 holdout (origin 2026's k = 1, after Apr 20 2027) reports the baseline and L1-L3
side by side. The ledger's dynasty test set is at 18 comparisons.

## Y1-P — the picks' level, pre-registered (Nov 19, 2026, before the run)
Written and committed before `pnpm backtest:nba:y1:picks --record` runs; nothing below changes after the run. Kyle
picked it after Y1 (Nov 19, multiple choice: "Measure the picks").

- **Question:** Y1 found the veterans' later seasons 8-11% above what happened. Do the live pick values run high by as
  much? If they run lower, the trade grade favours veterans over picks by the gap; if about the same, the two errors
  cancel in a player-for-pick trade.
- **A measurement, not a candidate:** nothing can ship from it, and the ledger logs it with 0 comparisons. Its result
  goes to Kyle with what it implies.
- **Rolling origins, as Y1:** every value comes from the fit on the outcomes known at its origin (career year `y` of
  draft `d` is known after season `d + y`). The test drafts are study B's, **2015-2025**, with outcomes through 2026.
  Samples are study B's (picks 1-60; a pick confirmed never to have played counts 0; ambiguous names left out, BUG-037).
- **What is measured (each by round):**
  - **The league picks' values (the primary measure):** the round spread values (`draft.round`, nba-dynasty-v1.2; every
    live league pick, before the byRank ratios), valued at origin `d − 1`, when the pick is the coming draft's, for
    career years 1-4 (the window's k = 2..5). Rebuilt at each origin with `roundSpreadValues` on the outcomes known
    then and the same league rosters (`fixtures/hawks/league/lineup-sixth-2026-11-04.json`, the typical roster's 6th-best
    value by season; no historical league rosters exist). The realized value is what a spread value is defined as: the
    value whose lineup gain on that roster equals the mean lineup gain of the test drafts' real outcomes in that round
    and career year.
  - **A rookie without a completed season:** the slot curve S1 at his own NBA slot, valued at origin `d`, career years
    2-5 (k = 2..5); realized: the mean outcome.
  - **The round means** (R0 at origin `d − 1`, career years 1-4): the plain mean level, as a reference.
- **Level:** per career year, mean predicted ÷ realized − 1; the **window level** weights the career years by 0.9 per
  later season (as the window does). SE: a delete-one-draft jackknife. Reported per draft too.
- **The veterans' reference** is Y1's baseline on the test origins: window level +8.9% (A2), +7.8% / +8.0% / +9.1% /
  +10.0% / +10.6% (C2 at N = 5, 10, 20, 41, 60).
- **The reading (for the primary measure, round 1; round 2 and the others reported the same way):** the gap = the lowest
  veteran path's level (+7.8%) − the picks' window level.
  - **A tilt** if the gap is more than 3 points and more than 2 SEs: the grade favours veterans over the league's
    firsts by about the gap in each later season.
  - **No tilt** if the picks' level is at least +4.8% (within 3 points of the veterans' range) and at most +13.6%.
  - **The reverse** if the picks' level is above +13.6% (picks overvalued against veterans).
  - **Unclear** otherwise (the gap is above 3 points but within 2 SEs).
- **Then:** nothing changes live from this measurement. A tilt goes to Kyle with the choices it opens (a note on the
  Trades page, or a level correction tested on later seasons); no tilt closes the question.
- **Data checks run before this commit (no test level read):** 1,380 picks 2003-2025, 1,146 matched, 207 never played,
  27 left out; the fit on every draft through 2026 reproduces the shipped spread values exactly (firsts 866 / 1,050 /
  1,090 / 1,078 / 1,066 by career year; seconds 168 / 265 / 300 / 367 / 340) and the Nov 5 re-run's S1 round means
  (639 / 837 / 922 / 917 / 878).
- **Recorded:** `--record` measures once, writes `docs/backtest/nba-y1-picks.json` (with the inputs' sha256) and logs the
  look. Code: `@fa/backtest` `nba-y1-picks.ts`, `tools/backtest-nba-y1-picks.ts` (`pnpm backtest:nba:y1:picks`).

### Y1-P. Results (Nov 19, 2026, 7:51 PM PST; `pnpm backtest:nba:y1:picks --record`, `docs/backtest/nba-y1-picks.json`)
The rules were committed before this run (`dd3215b`, pushed 7:51 PM PST after PR #112 merged; written 7:49 PM).

**The reading, as registered: a tilt, at the edge.** The league's firsts run **+1.4% ± 3.2** on the window against the
veterans' +7.8% to +10.6%: a gap of 6.4 points, just over 2 SEs (6.3). So the grade favours veterans over firsts by
about 6 points of value in each later season, but the evidence is only just strong enough. **The seconds are the larger
finding: they run 44% *low*.**

| Measure (test drafts 2015-2025, rolling) | Round 1: window level ± SE · by career year | Round 2: window level ± SE · by career year |
|---|---|---|
| **League picks: spread values** (origin d − 1, years 1-4) | **+1.4% ± 3.2** · −9.2% / +1.8% / +8.1% / +6.3% | **−43.6% ± 4.2** · −34.6% / −34.7% / −43.6% / −55.3% |
| Rookies: slot curve S1 (origin d, years 2-5) | +7.5% ± 4.2 · +1.9% / +9.2% / +7.8% / +13.0% | −33.3% ± 3.9 · −27.1% / −28.6% / −38.1% / −41.5% |
| Round means R0 (origin d − 1, years 1-4) | +5.2% ± 3.8 · −6.2% / +3.6% / +12.4% / +11.0% | −38.1% ± 3.8 · −32.9% / −32.8% / −38.0% / −48.4% |

The values behind round 2's spread line: predicted 141 / 221 / 231 / 242 a season against a realized 215 / 338 / 410 /
541. By draft, the seconds' spread level is negative in all 11 test drafts (−8% to −61%; 2022 the smallest). The firsts'
spread level scatters around 0 (2016 +30%, 2018 −9%, 2025 −21% on its first year only).

**What it says:**
- **Firsts against veterans:** a tilt of about 6 points a later season, at the edge of the rule. For a rookie valued
  from his slot (S1), the firsts run +7.5%, like the veterans: no tilt there. Within the firsts, the first career year
  runs low (−9%: rookies play more now) and years 3-4 run high (+6% to +8%), like the veterans.
- **Seconds:** recent drafts' second-rounders produced 50-120% more than the rolling history says, steadily, by every
  measure. The live pick values, built on every draft since 2003, undervalue a second by about 40%: roughly 100-300
  points a season against the realized value. Likely reasons (not tested here): two-way contracts since 2017 give
  second-rounders NBA minutes, and fewer are stashed abroad than in the 2000s. Against veterans the gap is about 51
  points of value; in a grade, a second at the bench weight moves about one verdict unit (±0.5 a game) per pick.
- **Nothing changes live** (a measurement). The ledger logs the look with 0 comparisons. Any fix was suggested by these
  test drafts, so a new study would need its own split, and the cleanest check is the next drafts' first seasons (the
  2026 draft's rookie year is the 2027 holdout).

## Y1-F — recent-era pick values, pre-registered (Nov 19, 2026, before the run)
Written and committed before `pnpm backtest:nba:y1:fix --record` runs; nothing below changes after the run. Kyle picked
it after Y1-P (Nov 19, multiple choice: "Pre-register a fix").

- **Question:** the live pick values are built on every draft since 2003 with equal weight, and on drafts 2015-2025 they
  put the seconds about 44% low. Does building them on the recent drafts instead fix the seconds without hurting the
  firsts or the rookies' slot values?
- **Forking paths, said up front:** Y1-P's measurement covered drafts 2015-2025, so the test drafts below (2020-2025)
  have been looked at as part of it; the ledger marks Y1-F as suggested by them. The clean checks are later drafts: the
  2026 draft's first season (the 2027 holdout) and after.
- **What changes:** only which drafts feed the values. At each origin `t`, the draft samples' outcomes known then
  (career year `y` of draft `d` known when `d + y ≤ t`) are weighted per career year by the scheme, then the round spread
  values (`roundSpreadValues`, the weighted mean lineup gain) and S1 / the round means (`fitDraft`, weighted least
  squares) are built as live. The baseline (all drafts, weight 1) reproduces the shipped values exactly.
- **Candidates:** **F1, a window**: the newest D drafts with that career year known, D ∈ {5, 8, 12}. **F2, recency
  weights**: weight `0.5^{(newest − d)/h}`, h ∈ {2, 4, 8} draft years.
- **Measured as Y1-P:** the spread values at origin `d − 1` (career years 1-4), S1 at origin `d` (years 2-5), window
  levels weighted 0.9 per later season, jackknife SEs over drafts. S1's per-pick accuracy: `Σ_y 0.9^{y−2} RMSE_y`, both
  rounds (study B's metric on years 2-5).
- **Selection, on validation drafts 2015-2019 only:** the lowest `|firsts' level| + |seconds' level|` of the spread values
  among the six schemes; the selected one is **F\***. Only F\* is scored on the test drafts against the baseline (1
  comparison).
- **Hypotheses:** **H1:** the baseline still runs low on the newest drafts: the seconds' spread level below −20% on
  drafts 2020-2025. **H2:** F\* passes the gates.
- **Gates on test drafts 2020-2025, for F\* (all must pass):**
  - **Q1, the seconds:** the spread values' round-2 window level within ±15%, and its size at most half the baseline's.
  - **Q2, the firsts:** the spread values' round-1 |window level| at most the baseline's or 5%, whichever is larger.
  - **Q3, the rookies:** S1's per-pick summary not above the baseline's by more than one jackknife SE of the paired
    difference.
  - Reported, not gated: S1's levels by round, the round means, and the values F\* would ship (refit through 2026)
    beside the live ones.
- **Then:** a pass goes to Kyle with the new values; nothing goes live without his OK, and then as `nba-dynasty-v1.5`
  (`draft.years` and `draft.round` rebuilt with F\*'s weights through 2026; the byRank ratios as they are). A fail keeps
  v1.4. Either way the 2026 draft's first season is reported after the 2027 season.
- **Validation, run before this commit (no test draft read):** the score (`|R1| + |R2|`, spread values) and the levels on
  drafts 2015-2019:

  | Scheme | Score | Spread R1 | Spread R2 | S1 R1 | S1 R2 | S1 summary |
  |---|---|---|---|---|---|---|
  | All drafts (live) | 54.3 | +5.5% | −48.8% | +8.6% | −36.5% | 1,956 |
  | Newest 5 drafts | 43.5 | +0.5% | −43.0% | +5.0% | −26.6% | 1,936 |
  | Newest 8 drafts | 52.4 | +4.3% | −48.1% | +7.3% | −32.9% | 1,942 |
  | Newest 12 drafts | 54.4 | +5.3% | −49.1% | +8.4% | −35.8% | 1,954 |
  | **Half-life 2 drafts** | **43.1** | +0.7% | −42.4% | +5.0% | −28.2% | 1,939 |
  | Half-life 4 drafts | 48.8 | +3.0% | −45.8% | +6.9% | −32.3% | 1,943 |
  | Half-life 8 drafts | 51.8 | +4.3% | −47.5% | +7.9% | −34.8% | 1,948 |

  **F\* = half-life 2 drafts.** On these drafts no scheme fixes the seconds (−42% at best): their output jumped from
  about the 2015 draft on, so every fit for drafts 2015-2019 still leans on earlier drafts. Whether a recent fit catches
  up by 2020-2025 is what the test measures.
- **Recorded:** `--record` scores the test drafts once, writes `docs/backtest/nba-y1-fix.json` (with the inputs' sha256)
  and logs 1 comparison in the ledger. Code: `@fa/backtest` `nba-y1-fix.ts`, `tools/backtest-nba-y1-fix.ts`
  (`pnpm backtest:nba:y1:fix`).

### Y1-F. Results (Nov 19, 2026, 8:12 PM PST; `pnpm backtest:nba:y1:fix --record`, `docs/backtest/nba-y1-fix.json`)
The rules were committed before this run (`cf04de2`, written 7:58 PM, pushed 8:11 PM PST after PR #113 merged).

**F\* (half-life 2 drafts) passes all three gates; H1 holds.** It goes to Kyle; nothing is live until he says.

| Test drafts 2020-2025 | Live (all drafts) | F\* (half-life 2) | Gate |
|---|---|---|---|
| Seconds, spread values | −37.1% ± 5.9 | **−10.9% ± 9.0** | Q1: within ±15% and under half: passes |
| Firsts, spread values | −1.9% ± 1.3 | −3.4% ± 1.4 | Q2: at most 5%: passes |
| Rookies, S1 per-pick summary | 1,831 | 1,825 (−5.9 ± 2.0) | Q3: not worse: passes |
| S1 level, firsts / seconds | +5.7% / −28.8% | +1.2% / −8.7% | reported |

The seconds by career year 1-4, predicted vs realized (the spread values): live 152 / 240 / 261 / 283 against 227 / 348 /
381 / 549; F\* 202 / 327 / 382 / 422. By draft, F\*'s seconds range from −26% to +31% (live −48% to −10%). The firsts move
little: F\* raises year 1 (828 → 864 against 991 realized) and lowers years 3-4 (1,103 / 1,094 → 1,034 / 1,055 against
1,060 / 1,036).

**What F\* would ship** (refit on every draft through 2026, half-life 2; career years 1-5):
- spread values, firsts **999 / 1,031 / 1,055 / 1,034 / 1,029** (live 866 / 1,050 / 1,090 / 1,078 / 1,066);
- spread values, seconds **229 / 361 / 382 / 536 / 470** (live 168 / 265 / 300 / 367 / 340);
- S1 and its round means rebuilt the same way (`docs/backtest/nba-y1-fix.json` → refit).
A coming first's window value rises about 2%, a coming second's about 37%.

**Caveats, named:** a half-life of 2 drafts rests on about 3-4 drafts' worth of outcomes, so the values will move more
from one refit to the next than today's; the seconds' SE is wide (±9 points); the test drafts were part of Y1-P's
look (the ledger marks it); the round-1 tilt toward veterans that Y1-P found (about 6 points) is not touched; and the
byRank ratios stay as fitted on the old values. The 2026 draft's first season (after the 2027 season) is the first
clean check.

**Shipped: `nba-dynasty-v1.5`** (Kyle, Nov 19 2026, multiple choice: "Ship: PR, merge, deploy"). Written by
`pnpm backtest:nba:y1:fix --write-fit fixtures/models/nba-dynasty-v1.json --version nba-dynasty-v1.5`, built on v1.4:
`draft.years` and `draft.round.years` replaced, everything else (the aging curve, study C's start, byRank, the rosters
snapshot) as it was. Every pick table follows (`pickWindowValues`: the plan, the map, the brainstorm, the Trades page),
and a rookie valued by his slot.

## Y1-L — the veterans' level, a level-only correction, pre-registered (Nov 19, 2026, before the run)
Written and committed before `pnpm backtest:nba:y1:level --record` runs; nothing below changes after the run. Kyle asked
for it after v1.5 shipped (Nov 19: "start the veterans' level-only correction study").

- **Question:** Y1 found the live curve's later seasons (A2; C2 from a team's 5th game) 8-11% high, and its candidates
  that moved the level also moved the order. Does one factor per path and horizon, applied to the live curve's own
  numbers, bring the level near the truth while keeping its accuracy and its order?
- **The correction, fixed here: the era ratio.** At origin `t`, for each path and horizon `k`, the live prediction ×
  `Ē_recent ÷ Ē_fit`: `Ē_recent` is the mean era availability (the audit's rate-weighted statistic, as in Y1's L3) of
  seasons `t − 2 … t`; `Ē_fit` is the mean era availability of the outcome seasons of the fit's slice pairs on that path
  and horizon (outcome season ≤ `t`). Every input is known at the origin; nothing is fitted to outcomes; the order
  within a horizon does not change. The mechanism: `P = A × R`, and the fit learned `A` from an era when the best
  players played more.
- **Forking paths, said up front:** no post-2017 season is unseen. Y1's test origins (2018-2025) and their per-origin
  baseline levels have been read, and the era statistic's path is known, so how the correction scores there is largely
  foreseeable: early origins stay high (their factor is about 0.98-0.99; the drop had not happened yet), later ones
  come near 0. The run on those origins is therefore **provisional, a no-harm check**, and the ledger marks it. **The
  binding check is the 2026-27 season**, the frozen holdout: after it, every horizon gains one out-of-sample point
  (origins 2022-2026, the diagonal ending in 2027).
- **Inputs only, run before this commit (no outcome read):** the factors at k = 2 by origin, 2018 0.990, 2019 0.980,
  2020 0.962, 2021 0.954, 2022 0.941, 2023 0.944, 2024 0.951, 2025 0.955, 2026 0.944 (the same on every path to the
  third decimal). **At the live origin 2026:** A2 0.944 / 0.945 / 0.948 / 0.950 for k = 2-5, C2 0.944 / 0.946 / 0.949
  / 0.951 at every checkpoint: a veteran's later seasons about 5-6% lower.
- **The provisional gates, on Y1's test origins 2018-2025, rolling as Y1, all six paths (all must pass):**
  - **V1, the level:** on every path the corrected window level over k = 2-5 (the horizons the live window uses; k = 1
    is the daily projection's) is closer to 0 than the live curve's, and not below −3% (no overshoot).
  - **V2, accuracy:** Y1's G1 (the slice summary not above the live curve's by more than one jackknife SE).
  - **V3, the order:** Y1's G2 (the rank correlation not below the live curve's by more than one SE).
  - Reported, not gated: k = 1, every per-origin level, and the settled era (origins 2021-2025, suggested by Y1's
    per-origin table).
- **The binding check, after the 2026-27 regular season** (`pnpm backtest:nba:y1:level --final-holdout`, refused
  before Apr 20 2027): on the 2027 diagonal (k = 2-5; each pair from the fit and the factor at its own origin), per path,
  the pooled level `Σ predicted ÷ Σ realized − 1` of the live curve and the corrected one. **The correction stays if it
  is closer to 0 on at least 4 of the 6 paths and within ±5% on at least 4; otherwise the uncorrected curve comes
  back** (a new fixture version). One season moves every path together, so the 6 paths are close to one look; the
  ledger logs it as 1 comparison. k = 1 (origin 2026) is reported.
- **Then:** a provisional pass goes to Kyle: ship now (as `nba-dynasty-v1.6`, the factors at origin 2026 in the fit
  and both curves multiplied in `@fa/models`), with the spring check binding, or wait for the spring. A provisional fail
  ships nothing.
- **Not in this study:** a factor that varies by age or level (the correction is one number per path and horizon), the
  current season's own value, and the picks (v1.5).
- **Recorded:** `--record` writes `docs/backtest/nba-y1-level.json` (with the inputs' sha256) and logs 1 comparison,
  marked as suggested by the test origins. Code: `@fa/backtest` `nba-y1-level.ts`, `tools/backtest-nba-y1-level.ts`
  (`pnpm backtest:nba:y1:level`).

### Y1-L. Provisional results (Nov 19, 2026, 9:39 PM PST; `pnpm backtest:nba:y1:level --record`, `docs/backtest/nba-y1-level.json`)
The rules were committed at 9:38 PM PST (`8e09c9b`), before this run.

**The era ratio fails the provisional gates (V3), so nothing ships.** V1 and V2 pass; V3 fails on two paths by a rank
change too small to matter, but the rule had no minimum margin and it is not reinterpreted after the run. More
important: the correction removes only about 40% of the bias.

| Path (origins 2018-2025) | Level k 2-5: live → era ratio | Settled era 2021-2025 (reported) | Summary diff ± SE | Rank diff ± SE |
|---|---|---|---|---|
| A2 | +10.4% → +6.5% | +11.6% → +6.0% (k 1-5) | −4.5 ± 1.9 | −0.00002 ± 0.00003 |
| C2 N=5 | +7.8% → +4.1% | +9.0% → +3.6% | −5.7 ± 2.4 | **−0.00003 ± 0.00002** |
| C2 N=10 | +8.0% → +4.3% | +9.0% → +3.6% | −5.5 ± 2.6 | +0.00001 ± 0.00001 |
| C2 N=20 | +9.1% → +5.3% | +9.8% → +4.4% | −6.9 ± 2.8 | +0.00002 ± 0.00002 |
| C2 N=41 | +10.0% → +6.1% | +11.1% → +5.6% | −7.6 ± 2.6 | **−0.00003 ± 0.00003** |
| C2 N=60 | +10.6% → +6.8% | +11.0% → +5.5% | −7.7 ± 2.3 | −0.00001 ± 0.00002 |

- **V1 passes:** every path's level comes closer to 0, none below −3%.
- **V2 passes:** accuracy is better on every path, by 2-3 SEs.
- **V3 fails** on C2 at N = 5 and N = 41: the window value's rank correlation falls by about 0.00003, a little more than
  its SE (about 0.00002). The factor differs slightly by horizon (0.944 at k = 2, 0.951 at k = 5), which reorders a few
  players. The gate meant "the order is not worse", but it was written as one SE with no floor, and an SE this small
  makes any tie a coin toss. Lesson for later gates: a non-inferiority margin needs a floor.
- **The bigger finding:** even where the era statistic had settled (origins 2021-2025) the correction leaves +3.6% to
  +6.0%. The drop in the best players' availability explains about 40% of the curve's excess, not all of it; the rest
  is something else the era ratio does not see (Y1's B1, without age, was within 3% in study A: the age terms may carry
  part of it).
- **The spring check still runs** as registered (`--final-holdout` after Apr 20 2027) and reports the live curve and
  the era ratio on the 2027 diagonal; with nothing shipped, it is evidence for a later decision, not a keep-or-revert.

## Kyle's decisions (Oct 27, 2026, multiple choice)
- **Window: 5 seasons, each later one worth 0.9 of the one before** (the current season 1, then 0.9, 0.81, 0.729,
  0.6561). The Hawks trade verdict moves to this weighted value; this season's number stays beside it.
- **Contracts are facts beside the grade** (salary per year, years left, options / QO, the trade's change to the
  league-fee bill at today's tiers); the verdict stays on fantasy value. Seasons after a contract ends count as if he
  were re-signed (Bird rights, CBA Pg. 9); the contract column says when it ends.
- **Ages from sportsdataverse's NBA-Stats season files**, used only to fit the curve (CC BY redistribution; NBA.com's
  own terms bar fantasy use of its statistics: grey, Kyle's choice). Live ages come from ESPN's roster files (date of
  birth, CC BY).
- **Picks valued from draft history** (ESPN's draft files 2003-2026); a future pick uses the average slot of its round.

## What is live before this study
`gradeNbaTrade` (`packages/planner/src/nba/trade.ts`) grades this season only: lineup-weighted rest-of-season value
(top 6 in full, the rest × 0.3), accept at +40, reject at −40. Any season after this one is implicitly worth what
this one is (no aging, no growth): that is the baseline **B0** below.

## Sources (all downloaded to `data/raw/nba/history/`, gitignored)
- `player_box_<2003-2026>.parquet`: sportsdataverse `espn_nba_player_boxscores` (CC BY 4.0). Regular season
  (`season_type` 2), rows of the 30 NBA teams only (`ESPN_TEAM_IDS`; All-Star and exhibition teams dropped).
- `nba_stats_season_<2003-2026>.csv`: sportsdataverse `nba_stats_player_season_stats`, rows `season_type =
  regular-season`, `measure_type = base`: `player_name`, `age`. **`age` is the age on June 30 of the season's end
  year**: against ESPN's dates of birth it agrees for 100% of matched players in 2012, 2016 and 2020 and 99.6-99.8% in
  2025-2026 (Oct 1, Jan 1, Feb 1 and Mar 1 agree for 26-67%). Live ages use the same date.
- `draft_<2003-2026>.csv`: sportsdataverse `espn_nba_draft` (CC BY 4.0): season, round, overall pick, name. The
  draft's athlete ids are not the box scores' ids; picks are matched by name.
  **Found Nov 22 2026: these files are ESPN's pre-draft prospect order, not the picks** (6.6 slots off on average, 182
  of 1,209 players in the other round, about 220 real draftees missing; docs/NBA-DATA-SOURCES.md → Drafts). Every
  draft-slot result below (S1, the round values, the pick ranks) was fit on them. The real picks:
  `fixtures/ingest/nba/drafts-wikipedia.csv` (`pnpm nba:drafts`). Live rookies use them since Nov 22 (Kyle: "Real picks
  now", today's curve at the real slot); the studies' re-run on them is next (Kyle: "Re-run next").
- `rosters_<2025-2027>.csv`: sportsdataverse `espn_nba_rosters` (CC BY 4.0): ESPN id, `date_of_birth`.

Data checks made before writing this (structure only, no outcomes): the NBA-Stats names match ESPN's box-score names
uniquely for 99.0-100% of player-seasons per season (normalized names, `normalizeNbaName`); 44-57 of each draft's 60
picks match a player with box-score rows (the rest never played in the NBA, or their names differ).

## Units
- `P_s`: a player's Fantrax points (the Hawks' ruleset, `@fa/scoring`) in the regular season `s`, scaled to an
  82-game season: `points × 82 / L_s`, where `L_s` is the median game count of the 30 teams (66 in 2012, ~72 in 2020
  and 2021). 0 when he played no game in `s` (injured all year, out of the league, retired).
- Season keys are end years (2026 = 2025-26), as in every sportsdataverse file.

## A. Veterans: the aging curve
**Samples.** Origin season `t` (the last completed season), a player who played in `t` or `t − 1` and whose age in `t`
is known (`a = age_t`). Outcome `P_{t+k}`, `k = 1..5`, for every `t + k ≤ 2026`. Features: `P_t, P_{t−1}, P_{t−2}`
(0 where he did not play or the season is before 2003). Origins from 2005 (so `t − 2` exists).

**Split.** Train: every pair with `t + k ≤ 2017` (origins 2005-2016). Test: origins 2018-2025, `t + k ≤ 2026`. No
training pair's outcome season reaches a test origin's outcomes.

**Candidates** (one model per horizon `k`, predictions floored at 0):
- **B0 persistence**: `P̂ = P_t`. What is live today, implicitly.
- **B1 regression, no age**: `P̂ = α + β P_t + γ P_{t−1} + δ P_{t−2}`, OLS on train.
- **A1 regression with age**: each of B1's four terms times `(1, x, x²)`, `x = clip(a, 19, 39) − 27`: 12 parameters per
  `k`, OLS on train.
- **A2**: A1 plus the per-game rate `R_t = 82 × points_t / games_t` (0 when he did not play in `t`), times
  `(1, x, x²)`: 15 parameters per `k`.

**Choosing between A1 and A2 on train only:** leave-one-origin-season-out cross-validation on the training pairs
(RMSE summed over `k` with weights `0.9^{k−1}`); the lower one is **A\***. The test seasons are scored once for all
four and reported, but only A\* can ship.

**Metrics (test).**
1. RMSE of `P_{t+k}` per `k` on the **rosterable slice**: each origin season's top 450 by `P_t` (30 teams × 15).
   Also reported for every sample. Summary: `Σ_k 0.9^{k−1} RMSE_k`.
2. **Dynasty-value rank**: `DV = Σ_{k=1..5} 0.9^{k−1} P_{t+k}`, origins 2018-2021 (all five outcomes observed);
   Spearman ρ between predicted and realized DV within each origin's rosterable slice, averaged over origins.
3. **Young vs old at a similar level** (the trade question): pairs in the rosterable slice of one origin with `P_t`
   within 10% of each other and ages 4+ years apart; share of pairs whose realized DV order the model gets right
   (B0 has no order there: its ties count as half).

**Hypotheses (before the run).** H1: B1 beats B0 on metric 1 at every `k` (regression to the mean). H2: A\* beats B1 on
metric 1's summary and on metric 2 (age carries information beyond the level). H3: A\* gets more than 60% of metric
3's pairs right; younger players at the same level hold value longer.

**Promotion rule.** A\* ships if it beats both B0 and B1 on metric 1's summary and on metric 2, and is at least B1 on
metric 3. If A\* fails and B1 beats B0 on metric 1's summary and metric 2, B1 ships (no age). If neither beats B0, the
window carries this season's value forward unchanged (B0), and the age column is shown as information only.
The test numbers come from the train-only fit; the fixture holds the shipped form refit on every pair through 2026
(the same form, the more recent seasons), and both coefficient sets are in the report.

## A-2. A lost season (pre-registered Oct 27 2026, after A's run, before looking at these samples)
A's samples cannot tell an injured star who missed the whole origin season from a player who left the league: both
have `P_t = 0`, and in history the second is far more common, so A2 values a 2,500-point 27-year-old who missed `t`
at ~530 a season. Production knows more: whether he is playing **this** season (`t + 1`). Several Hawks-relevant
players are in exactly this case for 2025-26 (Achilles and ACL injuries).
**Samples:** `P_t = 0`, `P_{t−1} > 0`, and he played in `t + 1`; outcomes `P_{t+k}` for `k = 2..5` (the seasons after
the current one). Train origins 2005-2012 (`t + k ≤ 2017`), test origins 2018-2024, train-fitted A2 coefficients.
**Variants:** (i) A2 as is; (ii) **skip the lost season**: A2 from `t − 1` as the origin (features `P_{t−1}, P_{t−2},
P_{t−3}`, that season's rate, age `a_t − 1`, horizon `k + 1`); (iii) skip it but age him: the same features with age
`a_t` and horizon `k`.
**Metric:** RMSE over the pairs, summary `Σ_{k=2..5} 0.9^{k−2} RMSE_k`. **Rule:** the variant with the lowest train
summary is used in production for a player with no games in the origin season and games this season, if it also beats
(i) on test; otherwise (i) stays.

## B. Rookies and picks: the draft-slot curve
**Samples.** Drafts 2003-2025, overall picks 1-60. The pick's player: the unique ESPN player with the same normalized
name whose first NBA regular-season game is in seasons `d + 1 … d + 3` (draft year `d`); none → he never played (0 in
every year; the counts of matched and unmatched picks are reported, since a name that differs also lands here).
Outcome: `P` in career year `y = 1..5` (season `d + y`), for `d + y ≤ 2026`.

**Split.** Train: drafts 2003-2014 with `d + y ≤ 2017`. Test: drafts 2015-2025, `d + y ≤ 2026`.

**Candidates** (per career year `y`):
- **R0 round mean**: the mean `P_y` of the pick's round (1 or 2).
- **S1 slot curve**: `P̂_y(n) = c_y + b_y · exp(−λ_y (n − 1))` for overall pick `n`, least squares on train
  (λ on a grid 0.01 … 0.30, `b`, `c` by OLS at each λ).

**Metric (test).** RMSE of `P_y` over test picks, per `y`, summary `Σ_y 0.9^{y−1} RMSE_y`. **Rule:** S1 ships if its
summary beats R0's; else R0 ships.

**How it is used (assumptions, not testable here: the league's own draft history is not in any file).**
- A league rookie-draft pick `n` (round 1 = picks 1-30, round 2 = 31-60, CBA Pg. 10-11) is worth an NBA slot-`n`
  draftee. A future pick whose slot is unknown is worth the mean of its round's 30 slots (Kyle's choice).
- A pick in draft `Y` yields career year 1 in season `Y + 1`; it counts in the window's seasons only.
- A player without a completed NBA season (this season's rookies) is valued in later seasons from his own NBA draft
  slot (career years 2-5); an undrafted one from slot 60.

## Re-run after the audit's harness fixes (Nov 5, 2026)
BUG-037 (an unmatched draft pick counted 0 in every career year) is fixed: of 234 unmatched picks, 207 never played
(still 0) and 27 whose name a later debut shares are dropped. Both studies re-run from the data
(`docs/backtest/audit-rerun-2026-11-05/`). **Every decision stands; nothing changed in `fixtures/models/nba-dynasty-v1.json`.**
- Aging: **A2** again (slice RMSE summary 2057 vs B0 2536, DV ρ 0.771, age pairs 0.732; the same numbers as before).
- Draft slot: **S1** again (summary 2116 vs R0 2293; was 2113 vs 2289). Its fitted values rose a little, as the audit
  expected: first-rounders 639 / 837 / 922 / 917 / 878 by career year (shipped 636 / 833 / 917 / 912 / 874),
  second-rounders 160 / 219 / 218 / 227 / 195 (shipped 154 / 211 / 209 / 218 / 186). Not swapped in: a new version
  would need its own comparison (CLAUDE.md → Models); the gap is 3-9 points a season.
- Study C: **C2** ships at N = 5, 10, 20, 41 and 60 again, with identical numbers (the fixes did not touch it).

## Results (Oct 28, 2026; `pnpm backtest:nba:dynasty`, `docs/backtest/nba-dynasty.json`)
**Data.** 24 seasons; season lengths 82 except 66 (2012) and 72 (2020, 2021). Ages matched for 11,841 player-seasons,
87 not (names that differ or repeat). 12,394 samples: train origins 2005-2016 (6,491), test origins 2018-2025 (5,329).

**A. Aging.** Cross-validation on train: A1 1,698.9, A2 1,686.3 → **A\* = A2**. Test (train-only fits):

| | RMSE k=1…5, rosterable slice | summary | summary, every sample | DV Spearman | young vs old pairs |
|---|---|---|---|---|---|
| B0 persistence | 492 / 571 / 645 / 698 / 761 | 2,536 | 2,165 | 0.691 | 52.7% |
| B1 no age | 465 / 521 / 563 / 571 / 589 | 2,193 | 1,886 | 0.700 | 58.2% |
| A1 age | 449 / 498 / 526 / 531 / 535 | 2,062 | 1,775 | 0.765 | 72.9% |
| **A2 age + rate** | **447 / 496 / 525 / 531 / 536** | **2,057** | 1,777 | **0.771** | **73.2%** (15,753 pairs) |

H1 holds (B1 beats B0 at every k), H2 holds (A2 beats B1 on both), H3 holds (73% > 60%). **A2 ships**
(`fixtures/models/nba-dynasty-v1.json`, refit on every pair through 2026). The DV Spearman is higher for A2 than B1 in
each of the four fully observed origins (0.78 / 0.75 / 0.76 / 0.79 vs 0.70 / 0.69 / 0.69 / 0.72). One caveat: on the
test seasons A2's mean prediction on the slice ran 7-11% above the realized mean (886 vs 824 at k=1, 530 vs 480 at
k=5), B1's within 3%: the ranking is better, the level a little high; the refit through 2026 includes those seasons.

What the curve says, a player at 2,000 points (82-game scale) for three seasons, the next five seasons:

| age | +1 | +2 | +3 | +4 | +5 |
|---|---|---|---|---|---|
| 21 | 1,948 | 1,958 | 1,976 | 1,915 | 1,844 |
| 24 | 1,826 | 1,756 | 1,683 | 1,558 | 1,414 |
| 27 | 1,710 | 1,561 | 1,406 | 1,230 | 1,039 |
| 30 | 1,599 | 1,374 | 1,146 | 932 | 717 |
| 33 | 1,493 | 1,195 | 901 | 663 | 449 |

(Expected values: they include the chance of injuries, a lost role and retirement, which is why even 27 declines.)

**A-2. A lost season.** Train (78 pairs): as is 1,085, skip 1,242, skip-aged 1,239 → as is chosen on train; test (81):
as is 2,047, skip 1,637, skip-aged 1,643. By the rule, **as is stays**: train and test disagree on samples this small.
So a player who missed the whole origin season and plays this season is **flagged in the grade** ("missed 2025-26:
the curve cannot tell an injury from leaving the league; his later seasons are likely understated"), not revalued.

**B. Draft slots.** 1,146 of 1,380 picks (2003-2025) matched a player; 234 never played or were not found. Test
(drafts 2015-2025): R0 441 / 527 / 575 / 644 / 668 (2,289), S1 393 / 479 / 545 / 594 / 632 (2,113) → **S1 ships**
(refit on every draft). Points by career year (refit): pick 1 1,243 / 1,516 / 1,670 / 1,640 / 1,524; pick 5 992 /
1,249 / 1,373 / 1,351 / 1,284; pick 15 575 / 775 / 845 / 838 / 829; pick 30 274 / 389 / 416 / 421 / 412; pick 60 102 /
121 / 117 / 131 / 57; a 1st-round pick of unknown slot 629 / 826 / 901 / 893 / 866, a 2nd 161 / 219 / 225 / 236 / 194.

## The grade with the window (a decision layer, heuristic; not fitted)
For each season `s` of the window: a player's value is this season's rest of season (today's projection, live) for
the current season, and the shipped curve's `P̂` for the later ones. A team's value in `s` is lineup-weighted as today
(top 6 in full, the rest × 0.3). The dynasty value is `Σ_s 0.9^{s−c} · team_s`. The verdict compares my change per
team game across the window — `Δ / Σ_s 0.9^{s−c} G_s` with `G_s` the games left this season and 82 later — against
**±0.5 points a game**, the same strength as today's ±40 over ~75 games left. Each season's change is listed.

## Live (Oct 28, 2026)
- **Model:** `@fa/models` `nba/dynasty.ts` (the fit's rules, season lines `buildDynastySeason`, `dynastyFeatures`,
  `projectSeasonAhead`, `draftSlotValue`, `roundPickValue`, `ageInSeason`); the study in `@fa/backtest`
  `nba-dynasty.ts` and `pnpm backtest:nba:dynasty [--write-fit fixtures/models/nba-dynasty-v1.json]`.
- **Values:** `@fa/planner` `nba/dynasty.ts`: `nbaDynastyValues` (curve / draft slot / undrafted / none, with the
  flags), `dynastyPlayerInputs` (a player off this season's ESPN rosters found by name in the past lines; birthdates
  from this or last season's rosters), `pickWindowValues` / `dynastyPickTable`. The grade: `nba/trade.ts`
  `gradeNbaDynastyTrade` (per-season lineup weighting, ±0.5 a game), importable by the site alone.
- **Worker:** `loadHawksSources(season, { dynasty: ruleset })` loads `player_box_<s>.parquet` for the three completed
  seasons, the last two drafts and last season's rosters (about 7 s and ~2 MB a run; a failure is `dynastyError` and
  the plan still goes out); `planHawksDay` / `hawksTeamValues` carry `dynasty` (every roster player, the G-League unit
  too, plus the pick table and the window) on the `hawks-plan` and `hawks-team-values` snapshots.
- **Site:** the Hawks Trades page's verdict is the dynasty grade when the plan and the partner's read both carry
  dynasty values (a partner read before Oct 28 says "read them again"); a table by season, each traded player's
  values with its basis and contract, the league fee by FODS's season columns at today's tiers, then this season
  alone and the CBA salary check. `pnpm hawks:trade` prints the same dynasty grade (picks are the site's).

**Known limits (each named where it shows):**
- The later seasons' start rule (study C) applies from 5 team games on; before that, and for a player with no game yet
  this season (flagged), the later seasons see completed seasons only. The current season's own value is the daily
  projection's.
- A lost season (no game last season, playing now) is flagged, not revalued (A-2's rule), until his team has played 5
  games and he has played one: the start rule then values him from this season's games (its biggest gain in study C).
- Name matches are never guessed: a player whose Fantrax name differs from ESPN's has no history until an alias is
  added to `leagues/hawks/name-aliases.json` once it is confirmed to be him ("Cameron Thomas" → "Cam Thomas", Kyle,
  Oct 28 2026).
- A player without a date of birth in ESPN's files is valued as a 27-year-old and flagged.
- Picks beyond the window count 0; their slot is the round's average; the other team's picks are not read.
  **Since Nov 5 2026 (`nba-dynasty-v1.2`):** a pick whose slot is unknown is valued by its round's outcome spread
  (below), and the other teams' picks are read (Oct 28).
- In the offseason the window still starts at the current season (its rest of season is 0) until `NBA_SEASON` moves.

## C. The current season's start (pre-registered Oct 28 2026, before any run; Kyle: "build A, hot or cold start study")
**Why.** The window's later seasons come from the curve at origin `t` (the last completed season): early in a season, a
player's hot or cold start is in this season's rest-of-season value but not in seasons two to five. The question is
how much his first games of the current season should move those later seasons, as a function of how many games have
been played. Kyle's choices (multiple choice, Oct 28 2026): **it applies live from whatever N the study shows wins**;
**only the later seasons move** (this season stays the daily projection's rest of season, which already uses every
game); **the rule is per checkpoint: ship where it beats A2 on both metrics** on the held-out seasons.

**Samples.** A's samples (origin `t`, age known, played in `t` or `t − 1`), origins 2005-2024, with the season `t + 1`'s
box scores cut at **checkpoint N ∈ {5, 10, 20, 41, 60} team games**: each NBA team's first N regular-season games of
`t + 1` by date; for a player, the games he appeared in (minutes > 0) among the first N games of the team(s) he played
for in that stretch: `g_N` games, `pts_N` Fantrax points. Features from them: `R_N = 82 · pts_N / g_N` (his current
rate on the 82-game scale; 0 when `g_N = 0`) and `A_N = g_N / N` (availability so far). Outcomes `P_{t+k}`, `k = 2..5`
(the seasons after the current one), `t + k ≤ 2026`. **A player with `g_N = 0` keeps A2's value at that checkpoint**
(both in the study and live, with a flag): "no game yet" cannot tell an injury from a player who left the league, the
same reason A-2 flags a lost season. The candidates are scored on the players with `g_N ≥ 1`; A2 is scored on the same
players.

**Split.** As A: train pairs `t + k ≤ 2017` (origins 2005-2015), test origins 2018-2024 (`k = 2` through 2024, `k = 5`
through 2021). The outcomes a training pair sees never reach a test origin's.

**Candidates** (one fit per horizon `k` and checkpoint `N`, predictions floored at 0):
- **A2** as live (ignores the current season): the baseline.
- **C1 blend**: A2's design with the per-game rate replaced by a shrunk blend of this season's rate into last season's,
  `rate' = (g_N · R_N + K · rate_t) / (g_N + K)`, `K ∈ {10, 20, 41, 82}` chosen once (summed over checkpoints and
  horizons) by leave-one-origin-out cross-validation on train; 15 parameters per `(k, N)`.
- **C2 feature**: A2's design plus `R_N × (1, x, x²)` and `A_N × (1, x, x²)` (`x` the clipped centred age): 21 parameters
  per `(k, N)`.
**Choosing C\* on train only:** leave-one-origin-out cross-validation on the training pairs, RMSE summed over `k = 2..5`
with weights `0.9^{k−2}` and over the five checkpoints; the lower of C1 (at its best K) and C2 is **C\***. The test
seasons are scored once for A2, C1 and C2 and all reported; only C\* can ship.

**Metrics (test, per checkpoint N).**
1. RMSE of `P_{t+k}` per `k` on the rosterable slice (each origin's top 450 by `P_t`) among players with `g_N ≥ 1`;
   summary `Σ_{k=2..5} 0.9^{k−2} RMSE_k`. Also reported for every such sample.
2. **Later-seasons rank**: `DV' = Σ_{k=2..5} 0.9^{k−2} P_{t+k}`, origins 2018-2021 (all four outcomes observed); Spearman ρ
   between predicted and realized `DV'` within each origin's slice (`g_N ≥ 1`), averaged over origins.
Also reported, not in the rule: the subset `P_t = 0, g_N ≥ 1` (A-2's lost-season players: does the start fix them?),
and the mean predicted vs realized level on the slice (the level caveat of A).

**Hypotheses (before the run).** H4: C\* beats A2 on metric 1's summary at N = 20, 41 and 60 (the current season carries
information about the later ones beyond last season's level, rate and age). H5: the gain over A2 grows with N (the
summary gap at 60 > at 20 > at 5). H6: at N = 5 the gain, if any, is small (under 2% of A2's summary).

**Promotion rule (Kyle's).** For each checkpoint N, C\* ships for that N if it beats A2 on **both** metric 1's summary
and metric 2 on test. Live: a team's N is its regular-season games played so far this season (from the box scores);
the fit used is the **largest shipped checkpoint ≤ N**; below the smallest shipped checkpoint, A2 as today. Only
`k ≥ 2` change. A player with `g_N = 0` keeps A2 and is flagged ("no game yet this season"). The fixture gains
`aging.start` (the rule, K if C1, the shipped checkpoints' coefficients refit on every pair through 2026), and the
report holds the train-only test numbers.

**Not in this study (named):** a player's games for a team other than the one on the roster today (he is valued from
his own games wherever played); the preseason (N = 0 is A2); whether the current season's games should also change
this season's value (the daily projection's job, docs/NBA-MODEL.md).

### C. Results (Oct 28 2026, 11:30 PM PT; `pnpm backtest:nba:dynasty:start`, `docs/backtest/nba-dynasty-start.json`)
**Data.** 12,394 samples (origins 2005-2025); train 5,923 (origins 2005-2015), test 5,329 (origins 2018-2025; for k=2
through 2024). Test players with a game at N = 5 / 10 / 20 / 41 / 60: 2888/3047/3193/3386/3479.

**C\* on train** (leave-one-origin-out, summed over k and the five checkpoints): C1:10 8116, C1:20 8173, C1:41 8261, C1:82 8356, C2 8071 → **C\* = C2** (this
season's rate and availability as features; the blend was second at every K and best at K = 10).

**Test**, slice RMSE k = 2…5 (summary), later-seasons rank ρ, the mean predicted vs realized level at k = 2, the
lost-season players' k = 2 RMSE:

| N | players | A2 (live) | C1 blend (K=10) | C2 |
|---|---|---|---|---|
| 5 | 2888 | 523/562/576/579 (1918) · ρ 0.688 · level 921 vs 894 · lost k2 820 | 517/550/567/569 (1887) · ρ 0.712 · level 997 vs 894 · lost k2 760 | **507/545/561/559 (1858) · ρ 0.730 · level 971 vs 894 · lost k2 671** |
| 10 | 3047 | 518/558/572/575 (1902) · ρ 0.689 · level 906 vs 876 · lost k2 773 | 506/537/554/558 (1845) · ρ 0.728 · level 980 vs 876 · lost k2 676 | **496/531/548/549 (1818) · ρ 0.741 · level 953 vs 876 · lost k2 575** |
| 20 | 3193 | 517/556/567/572 (1893) · ρ 0.687 · level 898 vs 863 · lost k2 774 | 495/525/542/548 (1806) · ρ 0.749 · level 971 vs 863 · lost k2 611 | **485/521/537/540 (1783) · ρ 0.758 · level 948 vs 863 · lost k2 546** |
| 41 | 3386 | 513/552/561/565 (1877) · ρ 0.693 · level 884 vs 843 · lost k2 637 | 482/509/527/534 (1756) · ρ 0.778 · level 959 vs 843 · lost k2 432 | **471/504/522/526 (1730) · ρ 0.789 · level 933 vs 843 · lost k2 418** |
| 60 | 3479 | 513/551/559/564 (1873) · ρ 0.692 · level 879 vs 834 · lost k2 619 | 475/500/519/527 (1729) · ρ 0.792 · level 955 vs 834 · lost k2 389 | **459/491/511/518 (1693) · ρ 0.807 · level 925 vs 834 · lost k2 380** |

**Hypotheses.** H4 holds (C2 beats A2 at 20, 41 and 60). H5 holds: the gain grows with N (summary gaps
5: 60, 10: 85, 20: 110, 41: 147, 60: 181). **H6 fails**: at N = 5 the gain is already 3.1% of A2's summary (60
points), above the 2% expected; five games carry more than we thought.

**Decision (Kyle's rule, per checkpoint): C2 ships at N = 5, 10, 20, 41 and 60**: it beats A2 on both metrics at every
one. The fixture is **`nba-dynasty-v1.1`** (`aging.start`: C2, the five checkpoints refit on every pair through 2026); the
report holds the train-only test numbers. Caveats, named: the level runs high (C2's mean prediction 5-10% above the
realized mean at k = 2, A2's 3-5%): the ranking and the errors improve, the level a little less; the lost-season
players (A-2) are the biggest winners (their k = 2 RMSE 820 → 671 at N = 5, 619 → 380 at N = 60), which is what the
flag said the curve could not see.

**Live.** `projectSeasonAheadStart`: for k ≥ 2, a player with a game this season is valued with the largest shipped
checkpoint at or under his team's games played (capped at 60; `seasonStartLines` from this season's box scores at each
Hawks plan run, trade-partner read and nightly sweep, `hawksDynasty`); below 5 team games, or with no game yet (flagged),
A2 as before. The value's note says "this season g of n games at r/g (start rule C2 at N games)"; the Trades page shows
it in the basis column. This season's own number stays the daily projection's rest of season.

## Picks by their round's outcome spread (`nba-dynasty-v1.2`, Nov 5 2026)
The brainstorm study's B1 (`docs/BRAINSTORM-STUDY.md`, rules committed before the run) asked whether a pick is worth
more in a lineup than the lineup value of its round's mean outcome: a round's outcomes are spread (a first is
sometimes a starter, often nothing), and the lineup count (top 6 in full, the rest × 0.3) is convex. On the S1 study's
test drafts 2015-2025 against the league's 30 rosters (Nov 4 night's map), the mean of the outcomes' gains beat the gain
of the mean at the round level (summary 1590.4 → 1565.0, 90% interval of the difference [−46.8, −4.6]); at a known
slot S1 was close enough ([−22.0, +7.7]). Kyle (multiple choice): **"one number per round"**, then, after the
before/after on the Nov 4 brainstorm, **"Ship one number (v1.2)"**.
- **The rule:** per career year, the value whose lineup gain on the median league roster (its 6th-best value that
  season) equals the mean gain of the round's real outcomes, every draft 2003-2025 (`@fa/backtest`
  `roundSpreadValues`, written by `pnpm backtest:nba:picks --write-fit fixtures/models/nba-dynasty-v1.json --version
  nba-dynasty-v1.2`, built on v1.1). It lives in the fit's `draft.round`; `roundPickValue` reads it, and
  `pickWindowValues` (every pick table: the plan, the map, the brainstorm, the Trades page) follows. Slot values
  (`draftSlotValue`: rookies by their NBA slot) are unchanged; `backtest:nba:dynasty --write-fit` keeps the block.
- **Values, career years 1-5:** 1st 629 / 826 / 901 / 893 / 866 → **866 / 1050 / 1090 / 1078 / 1066**; 2nd 161 / 219 /
  225 / 236 / 194 → **168 / 265 / 300 / 367 / 340**.
- **Since `nba-dynasty-v1.5` (Nov 19 2026, Y1-F above):** the same rule, with each draft's outcomes weighted by recency
  (halving every 2 drafts) instead of equally: 1st **999 / 1,031 / 1,055 / 1,034 / 1,029**, 2nd **229 / 361 / 382 / 536
  / 470**; S1 (rookies by their NBA slot) rebuilt the same way.
- **Across the 30 rosters** the one number misses the exact per-roster gain by 55 points a season (RMS; today's 152)
  for a first. It is tuned to the median roster: on a thin roster (the Hawks', Detroit's) a first's gain is overstated
  by about 80 a season, on a deep one (San Antonio's) understated. The exact version (the spread carried into the grade
  per roster) is the follow-up if that matters.
- **The Nov 4 brainstorm rebuilt** (the live rule, salary checks off; v1.1 reproduces the documented dry run exactly):
  still 22 ideas and 18 firsts asked in the expected versions; buyers shift from 17 rebuilders to 14 (4 contenders, 4
  middle); the firsts asked move later (2029-30 instead of 2027-28); the Trey Murphy buy no longer spends our 2027
  first; my gain on the sells is a little lower (Kuzma to Cleveland +3.20 → +2.64 a game) because their side counts the
  firsts dearer too.

## A team's own first by its rank now (`nba-dynasty-v1.3`, Nov 5 2026)
The brainstorm study's B2 (`docs/BRAINSTORM-STUDY.md`, rules committed before the run): on NBA box scores 2005-2026, a
team's rank by point differential over its first 10 games predicts the value of its own first (its final rank through
the NBA's 3-2-1 lottery, which is the league's, CBA Pg. 10-11) better than the round's average slot for this season's
draft (RMSE 984.2 → 791.7) and next season's (→ 923.7); two and three seasons out it does not. Kyle: "Scale by ratio",
then "Build it, PR, merge, deploy".
- **The rule:** a first in this season's draft (`k` = 0) or next season's (`k` = 1) is worth its round's value
  (`roundPickValue`, v1.2) × the ratio for its original team's rank on the league map (this season's lineup value,
  `nowRank`), in buckets of five, best first: `k` = 0: 0.617 / 0.857 / 0.975 / 1.06 / 1.171 / 1.32; `k` = 1: 0.759 / 0.896
  / 1.003 / 1.064 / 1.05 / 1.228 (every season's pairs). Seconds and later firsts keep the round's value. The fit's
  `draft.byRank`, written by `pnpm backtest:nba:slots --floor nba --write-fit fixtures/models/nba-dynasty-v1.json
  --version nba-dynasty-v1.3`.
- **Where:** `@fa/planner` `nba/pick-ranks.ts` (`pickRankRatio`, `rankedPickValues`; no imports, subpath
  `nba-pick-ranks` for the site); `pickWindowValues(fit, pick, season, ownerRank)`; the league map passes each pick its
  original team's rank (`leagueMap` ranks this season's lineup value first, as `nowRank`; a FODS pick's code is matched
  to a team through the Fantrax picks that name it); the brainstorm (`buildBrainstorm`, tonight's map); the Trades page
  (`pickOwnerRanks` from tonight's map, `HawksTradeInput.pickOwnerRank`; the option list shows the ratio). The plan's
  `dynasty.picks` table stays by round, with `pickRanks` beside it. `pnpm hawks:trade` (no map) keeps the round's value.
- **The Nov 4 brainstorm rebuilt with it:** 23 ideas (was 22), 18 firsts asked (1 of them in 2027-28, was 2); the buys
  now spend the Clippers' 2027 first (Clippers 5th, × 0.617), and Kyle's own 2027 firsts from Atlanta, Cleveland and
  Miami (26th-29th) are worth × 1.32.
- **Seconds too (`nba-dynasty-v1.4`, Nov 5 2026; B2-2nd, Kyle: "Yes, add it to the PR"):** a team's own second, its
  slot by the NBA's order (inverse lottery 31st-46th, then the playoff teams 47th-60th), passes at k = 0 (RMSE 206.6 →
  175.5) and k = 1 (→ 197.2). Rows with `round: 2` in `draft.byRank`: k = 0: 0.697 / 0.915 / 0.998 / 1.047 / 1.143 /
  1.201; k = 1: 0.811 / 0.922 / 1.007 / 1.051 / 1.049 / 1.16. `pickRankRatio` reads the row for the pick's round (a row
  without `round` is a first's). Written by `pnpm backtest:nba:slots --floor nba --round 2 --write-fit ... --version
  nba-dynasty-v1.4`, which replaces only that round's rows.

## Other teams' picks (Kyle, Oct 28 2026: "build A, other teams' picks")
Asked first (multiple choice), all three the recommended option (`leagues/hawks/front-office.json` → `picks`):
1. **Source: Fantrax, in the nightly sweep.** `getTeamRosterInfo` answers with `draftPicksData.draftPicksPerYear`: every pick
   the team owns seven drafts out, each with its original owner (`@fa/connector-fantrax` `parseDraftPicks` →
   `FantraxRoster.picks`, now kept in the `fantrax-roster` archive). Checked on the fixtures: Fantrax's 33 Hawks picks
   (Oct 21) are FODS's My Team page's 33 (Oct 20), code for code. FODS stays the source for the **Stepien lock status** of
   Kyle's own picks; the sweep compares his two lists when FODS has been read (`picksCheck` on the `hawks-league`
   snapshot) and the Cap tab and the map say whether they agree.
2. **A pick whose slot is not known keeps the round's average slot** (the Oct 27 rule, S1 at the round mean; no model
   change, so no study). The original team's **timeline** from tonight's map is a note beside it on the Trades page
   (`pickTimelineNote`: a rebuilder's pick is likely a lottery pick, a contender's late, the middle either way); it changes
   no number. Projecting the slot from the standing through the CBA's lottery odds would be a new valuation rule and needs
   its own pre-registered study before it could replace the mean; October standings are a weak signal anyway.
3. **Where used:** the map (`LeagueTeamView.picks`: 1sts and 2nds owned, the window-weighted value at the round mean and
   its league rank, the Stepien gaps by the CBA, the origins per draft; a pick is the best asset when it beats every
   player) and the Trades page (their picks selectable, `getPicks`; their side's `givesPicks` / `ownedPicks` go to
   `checkTradeSalary`, so the Stepien rule and the seven-years-out limit are checked for both teams). **The nightly ideas
   stay player-for-player** (Kyle's Oct 27 "no pick sweetener").
Not read: pick protections or swaps (the CBA bars new top-12 … top-15 protections, Pg. 10; Fantrax lists plain picks).
