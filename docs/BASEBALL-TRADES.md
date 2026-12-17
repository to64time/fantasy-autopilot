# Gwinnett's trade finder (AAA on FODS)

Kyle, Dec 10 2026, item 4 of the project chat's list: "Trade finder. Moves Woodruff's contract and the vets for fair
asks, and finds young talent." It aims at his direction ("Compete for the NL East", Dec 10 8:11 PM PST) and starts from
the offseason plan he picked ("Up to $20M over if needed", Dec 10 8:32 PM PST: the Cole restructure plus up to $20M
over the line; $30M over since his card of Dec 16 2026, 8:56 PM PST, "Go to $30M over ($274M)"). Kyle has said more than once that the system's trade asks are "way too much", so every idea must help
the other team by its own reading. The write-up for Kyle is a Claude doc (linked from `docs/HANDOFF.md`). **Nothing
here is a move**: trades are Kyle's, pitched by him.

## Run

```bash
cd mlb && .venv/bin/fa-mlb trades            # --today (Gwinnett as it stands, no plan), --variant, --out DIR
```

About 50 s with a warm cache: the player values (`report.compute`), the offseason plan (`offseason.build`), then
`trades.find`, `trades.respend` and `trades.write`. Tables go to `/mnt/project-files/mlb-trades/` (league data stays
out of git): `ideas` (listed gets), `all-ideas`, `moves` (salary trades, up to three homes per contract),
`bad-contracts` (keep, release or the best trade for each), `young-talent`, `package` (the deals that fit together),
`sellable`, `teams` (direction and why), `summary.json` (the plan, the package, the re-spend).

## The offer sheet (for the trade agent)

```bash
cd mlb && .venv/bin/fa-mlb trades --offers ../leagues/baseball/trade-offers.json   # with the finder's run
cd mlb && .venv/bin/fa-mlb offers --as-of 2026-12-11                              # or from the tables already written
```

`fa-mlb offers` (`mlb/src/fa_mlb/trade_offers.py`) writes `leagues/baseball/trade-offers.json`, the one file the trade
agent reads (`docs/BASEBALL-TRADE-AGENT.md`): every fair offer in the order to pitch it (the package's deals, the
listed gets, the other gets, then the salary moves), each with a stable key (`team:give>get`), the players with their
FODS ids and the cover, both sides' gains, the neutral balance and any core player it sends. The worker cannot run
Python, so the sheet is committed and reaches the jobs with the next Deploy jobs; the agent stops pitching once it is
21 days old (`maxAgeDays`). Run it again after the trade finder changes or FODS's rosters do.

## Inputs

`leagues/baseball/offseason-2027.json` → `trades`: the CBA's trade rules with quotes (cover up to 50%, regular picks
not tradable, ISBP's 60% cap, FYPD players), what teams said outside FODS's block (Syracuse's rebuild post in Slack,
Nov 26 2026, and the players it listed), and the realism settings. `budget` and `direction` say which offseason plan is
in force. FODS's trade block is the recorded page `fixtures/baseball/fods/trade-block-aaa-*.html` (the newest).

## How it reads a deal (`mlb/src/fa_mlb/trades.py`)

- **Gwinnett** (`Side.gain`): the change in its best daily lineup each season 2027-31 (`league.best_lineup`) x the
  league's price per PAR, less the salary change, compete weights. Built on the roster after the plan's signings.
- **The partner** (`Finder.partner_reading`): the smaller of its contract-surplus reading (`surplus_view`,
  `receive_view`) and its own lineup reading, both by its direction: what it said (`trades.directions`, a block note
  with "rebuild"), else its 2027 strength rank (1-10 compete, 11-20 retool, 21-30 rebuild).
- **Realism** (`trades.realism`): the partner gains at least 10% of what it gives up and $1M; a second incoming player
  counts at 60% in its surplus reading; a rebuilding team halves players of 30+; asking for the best player in a deal
  needs a sent player worth 60% of him (`consolidates`); each Gwinnett player in at most two listed ideas and each
  partner in two (`diversify`). A deal more than $10M apart on the neutral (retool) reading is flagged
  (`may_look_lopsided`), after the CBA's "deemed lopsided" rule.
- **Gets** (`get_ideas`): targets worth $2M+ in Gwinnett's 2027 lineup and positive over five years (plus every block
  player near zero), packages of one or two Gwinnett players with or without 50% cover, screened additively, the best
  ten read exactly.
- **Moves** (`moves`, `what_it_takes`, `bad_contracts`): each guaranteed contract that costs more than it adds, with at
  most one sweetener and the cover; where none is fair, the cheapest package any team accepts; and the release instead
  (75% of the current season, 50% of later ones; 2027 taken as current).
- **Young talent** (`young`): the best targets aged 26 or less under control 3+ seasons, and the cheapest package their
  team accepts.
- **Package and re-spend** (`package`, `respend`): the deals that can all happen (no player twice, one per partner,
  re-read together), then the offseason planner's signing plan again on the roster after them, with the 2027 money
  they save added to the budget.

Not priced: prospects without a projection (the draft and prospect board adds them), ISBP money, and the real tax
dollars a salary trade saves. Open question for Justin: does a covered share hold for every year of the contract (the
finder assumes so)?

## First run (Dec 11 2026, rule scoring)

From the plan in force (1,309 PAR, 7th, 1st in the NL East, $263.7M): five fair gets, all built on Cronenworth at half
salary with Musgrove or Winker (best: Drew Rasmussen from Durham); no fair trade for Woodruff (the cheapest package any
team accepts gains less than a release); no young star reachable without Marte. The package (Rasmussen deal, Winker +
Sogard to Memphis, Peterson at half + Blanco to Nashville) saves $39.5M of 2027 salary; spent again in free agency it
gives 1,467 PAR, 4th in the league, 1st in the NL East, $260.4M ($16.4M over).
