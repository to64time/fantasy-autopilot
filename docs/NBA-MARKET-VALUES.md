# Hawks trade values from the league's own market

Kyle, Dec 22 2026: "your trade value is so far off", "we need to do a deep dive on trade values. lets brainstrom how we
can do this correctly"; then, to the six ideas (price from the league's real trades, learn from the offers people turned
down, price each GM separately, price the contract too, give a range, test it on past trades before it is used): "ok i
like all these". This file is the study that decides whether market values replace today's in the trade ideas, written
before it runs, and then what it found.

**Result (Dec 22 2026): MV failed both gates (below), so today's values stay; MV-c, the frozen fit on the next 10
trades, decides whether it ever ships.**

## Why

Every Hawks trade idea, pitch and grade prices both sides with our own projection: this season's rest-of-season points
plus the dynasty curve's next four seasons, summed with a window's weights, a pick at its round's average slot inside a
five-season window, salary at the contracts board's straight line ($12,084 a point on Dec 22, at full weight for the
other side: `THEIR_SALARY_WEIGHT`). That is what a player should score, not what this league's GMs pay. Kyle has said the
asks were too high three times (Dec 6, Dec 8, Dec 22).

## MV: market values fit on the league's trades, pre-registered (Dec 22 2026, before the run)

Written and pushed before `pnpm backtest:nba:market --record` runs; nothing below changes after the run.

- **Question:** does a value fit on what this league's GMs really traded predict a trade it never saw (each trade held
  out in turn) better than today's values do?
- **Data (recorded, `fixtures/hawks/market/league-trades-2026-12-22.json`):** the 18 trades in the FODS feed in
  #woj-bombs from Aug 4 to Dec 17 2026, every asset with the values the system had the night before the trade (the
  `hawks-league` snapshot; the first one, Oct 28, for the three August trades) and its salary by season (the first
  contracts board, Dec 3); and 8 answers other GMs gave in Kyle's DMs (4 offers they made, 4 they turned down; the
  file says which year a pick of no named year is read as). A player not in that night's values (Spencer Dinwiddie)
  counts as nothing.
- **Baseline B0, today's values:** a player's rest-of-season points plus his next four seasons, with the league's ×0.9
  window (1, 0.9, 0.81, 0.729, 0.656); a pick by `pickWindowValues` on the live dynasty fit (`nba-dynasty-v1.6`, season
  2027), so a pick past the window is worth nothing; in units of a 2027 1st's value on the same window. No salary.
- **The market value M** (one form; the numbers in it are fixed here, the four parameters are fit):
  - A player's points a game in season `s` (0 = 2026-27): `p₀` = the projection's points a game; for `s` = 1-4,
    `p_s` = the dynasty value ÷ (82 × 0.75) (the dynasty layer's totals carry missed games; 0.75 is the era's
    availability in Y1, `docs/NBA-DYNASTY.md`); for `s` = 5-9, `p₄ × q^(s−4)` with `q = min(1, p₄ ÷ p₃)` (0 when
    `p₃` = 0). Games: `g₀` = rest-of-season points ÷ points a game (0 when the projection has none), `g_s` = 82 × 0.75.
  - A season's worth: `u_s = g_s × max(0, p_s − R)^α ÷ 82`. The player: `M = k × (c·u₀ + Σ_{s=1..9} 0.9^s u_s) −
    λ × Σ_{s=0..4} 0.9^s × f_s × salary_s ÷ $10M`, with `f₀` = games left ÷ 82 × (1 − the share the sender keeps) and
    `f_s` = 1 after; a share the sender keeps counts on the sender's side as `λ × f₀' × kept salary ÷ $10M`.
  - A pick: a 1st is `0.9^(year − 2027)`, a 2nd `P2 × 0.9^(year − 2027)`. So the unit is a 2027 1st.
  - **Base (M1):** `c` = 1, `λ` = 0; fit `k`, `R`, `α`, `P2`.
- **Fit:** least squares of `ln(M(side A sent) + 0.1) − ln(M(side B sent) + 0.1)` over the trades. Grid: `α` in {1,
  1.25, 1.5, 1.75, 2, 2.5, 3}, `R` in {0, 2, …, 20} points a game, `P2` in {0.05, 0.10, …, 0.50}; for each, `ln k` by
  golden section on [−16, 2] to 1e-4. Ties: the first in that order. No randomness.
- **Scored by leaving each trade out:** fit on the other 17, score the one left out by `|ln ratio|` (same 0.1). The
  score is the mean over the 18 (B0 has nothing fit, so its score is its own mean). Paired difference per trade
  `d_t = |e_B0| − |e_M|`, SE = sd(d) ÷ √18.
- **Two variants, each one more parameter, fit jointly with M1's on its grid:** **M-now** (`c` in {0.5, 1, 1.5, 2, 3}:
  how much this season counts against later ones) and **M-sal** (`λ` in {0, 0.01, 0.02, 0.05, 0.1, 0.2} of a 1st per
  $10M-season: the contract). A variant is kept only if its left-out score beats M1's by more than one SE of their
  paired difference; if both are kept, the two together must beat the better one alone the same way, else the better
  one alone. The model chosen is called M below.
- **Gates (both must pass):**
  - **G1, the trades:** M's left-out score below B0's by more than one SE (`mean d_t > SE`).
  - **G2, the offers:** fit on all 18 trades, M agrees with at least as many of the 8 DM answers as B0 does (an offer:
    the side the GM gets is worth at least what he gives; a pass: what he would give is worth more).
- **Reported, not gated:** the fitted numbers; each trade's ratio under B0 and M; the signed left-out errors' spread
  `σ` (the range: ask and walk-away at `±σ/2` around even, rounded to 0.05); the price of a 1st in points a game (the
  `p` at which a player scoring `p` a game with half this season left and the same `p` in each later season, nine of
  them, is worth one 1st); each Hawks asset on tonight's values.
- **The clean check:** the next 10 trades in the feed after this run, scored once by the frozen fit against B0, and
  reported to Kyle.
- **Forking paths, said up front:** before writing this, B0's ratio on each of these 18 trades was computed by hand
  (mean `|ln ratio|` 0.51, about a 1.7× miss) and the pattern seen: the side getting the best player paid 1.5-3.3× by
  B0, and picks after 2030 counted as nothing. The form above (worth over a replacement level, convex, picks discounted
  instead of cut off, salary as an option) was chosen after seeing that. 18 trades is a small sample: the gate is one
  SE, and the clean check is the next 10.
- **Then:** a pass ships as `nba-market-v1` (`fixtures/models/nba-market-v1.json`) into the ideas, pitches, counters and
  deadline targets (what the other GM accepts, and what we never give away below market), with the range as ask,
  fair and walk-away; live once Kyle merges and the jobs deploy runs. A fail keeps today's values and goes to Kyle with
  the gate that failed.
- **Code:** `@fa/planner` `nba/market-value.ts` (M, the same function the live ideas use), `@fa/backtest`
  `nba-market.ts` (`MV_STUDY`, the fit, the left-out scores, the gates), `tools/backtest-nba-market.ts`
  (`pnpm backtest:nba:market [--record]`), the result in `docs/backtest/nba-market.json`.
- **Amendment, Dec 22 2026 11:22 AM PST, before the run (no fit made, no score read):** the kept share was counted
  twice above (once in `f₀`, which already lowers what the receiver pays, and again on the sender's side). It counts
  once: a player's `M` with `f₀ = games left ÷ 82 × (1 − the share kept)` is what the side sending him gives; nothing
  more is added. Only the offers carry a kept share (O2, O3), so only G2 under a salary variant can feel it. Also named
  here, as the text left them open: the grid runs `α`, then `R`, then `P2`, then `c`, then `λ` (ties to the first);
  the golden section stops when its bracket is under 1e-4 wide and takes the bracket's middle; `SE` uses the sample
  sd (n − 1); `σ` is the root mean square of the signed left-out errors about 0 (which side is "A" is the feed's order,
  so the errors' sign means nothing); the price of a 1st takes "half this season" as half a counted season, 30.75
  games; G2 compares the sides' values as they are, before the 0.1 floor.

## MV: what it found (run Tue Dec 22 2026, 11:25 AM PST, commit 817c1b2, once)

`pnpm backtest:nba:market --record` → `docs/backtest/nba-market.json`. **MV fails both gates: today's values stay.**

| | held out, mean \|ln ratio\| | typical miss | fit on all 18 |
|---|---|---|---|
| B0, today's values | 0.442 | ×1.56 | (nothing fit) |
| M1 | 0.381 | ×1.46 | `R` 0, `α` 3, `P2` 0.5, `k` 9.63e-5 |
| M-now | **0.320** | ×1.38 | `R` 0, `α` 2.5, `P2` 0.5, `c` 2, `k` 2.96e-4 |
| M-sal | 0.381 | ×1.46 | the same as M1: `λ` 0 in every fold |

- **Variants:** M-now kept (beats M1 by 0.061, SE 0.040); M-sal not (0.000: the contract never helped). M = M-now.
- **G1, the trades: FAIL.** B0 − M = 0.122 per trade, SE 0.126 (0.97 SE, short of the bar).
- **G2, the offers: FAIL.** M agrees with 4 of the 8 DM answers, B0 with 5 (O1 Fox, O3 Kuzma and O4 Zuby offers read
  as bad for the GM who made them; O6 Thybulle pass read right by M only).
- **Reported:** `σ` 0.466, so one trade's fair price is known to about ×1.6 either way (ask ×1.25, walk-away ×0.80);
  a 1st = 13.7 points a game under M-now (which, failing, means little).
- **Each trade** (A's side over B's: 1 is even): B0's worst misses were picks cut off at the window (T11 Isaiah Jackson
  for two far 2nds and two players worth nothing: ×6.0; M ×1.1) and stars (T7 Morant ×3.1, M ×2.4; T5 George ×2.4, M
  ×1.2). M's new misses are where a team took the better star for depth (T6 Bridges for Garland ×0.97 → ×0.51, T13
  Anunoby ×0.85 → ×0.44, T12 LaVine ×0.55 → ×0.48).
- **Read, not findings (the study failed):** the fit sits on its grid's edges (`R` 0, `α` 2.5-3, `P2` 0.5), so this form
  does not describe these trades well; contracts explained nothing in them; and neither model reads the GMs' 8 answers
  better than a coin. 18 trades are too few to tell a ×1.4 model from a ×1.6 one.

## MV-c: the frozen fit on the next 10 trades, pre-registered (Dec 22 2026, 11:30 AM PST, before any of them)

The clean check above, now with a gate, so a market value can still earn its place on trades no one has seen.

- **Data:** the next 10 trades in the FODS feed in #woj-bombs after Tue Dec 22 2026 11:25 AM PST, built as the first 18
  were (each asset with the `hawks-league` snapshot of the night before, salaries from the contracts board in force
  that night, a player not in that night's values counted as nothing), appended to a new file
  `fixtures/hawks/market/league-trades-<date of the 10th>.json`. A trade the commissioner reverses is left out.
- **Models, nothing refit:** B0 as in MV; **M**, the frozen M-now fit in `docs/backtest/nba-market.json` → `fit`; and
  **B1**, today's values with picks never cut off at the window (`b1SideValue`: a pick is the current draft's pick of
  its round on B0's window, ×0.9 a year after it; players as in B0), the smallest change that answers the clearest
  cause above. B1 was written here before its score on any trade, the 18 included, was computed.
- **Gate:** on the 10 alone, a candidate passes if its mean `|ln ratio|` is below B0's by more than one SE of the
  paired difference (sample sd, n = 10). If both pass, the one with the lower mean ships. The DM answers that come in
  meanwhile are reported, not gated.
- **Then:** M passing ships the frozen fit as `nba-market-v1` into the ideas, pitches, counters and deadline targets,
  with the range from MV's `σ`; B1 passing ships its pick rule into today's values (`pickWindowValues`' users). A
  candidate that fails is dropped; with neither, today's values stay.

**B1 live ahead of MV-c (Kyle's card, Dec 22 2026, 12:42 PM PST, "Build them now"):** the far-pick rule went into the
trade ideas before its test (`docs/TRADE-BRAINSTORM.md` → Asks capped at what the league has paid). MV-c still scores
it on the next 10 trades against B0 as written; if it does not pass, that goes to Kyle with the numbers, and the rule
stays only on his word.
