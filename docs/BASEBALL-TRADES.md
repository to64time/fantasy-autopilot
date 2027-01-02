# Gwinnett's trade finder (AAA on FODS)

Kyle, Dec 10 2026, item 4 of the project chat's list: "Trade finder. Moves Woodruff's contract and the vets for fair
asks, and finds young talent." It aims at his direction ("Compete for the NL East", Dec 10 8:11 PM PST) and starts from
the offseason plan he picked ("Up to $20M over if needed", Dec 10 8:32 PM PST: the restructure plus up to $20M
over the line; $30M over since his card of Dec 16 2026, 8:56 PM PST, "Go to $30M over ($274M)"; the restructure is
Woodruff's since his card of Dec 11, already in FODS's payroll, and the planner uses his tender list since Dec 22,
`docs/BASEBALL-OFFSEASON.md`). Kyle has said more than once that the system's trade asks are "way too much", so every idea must help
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
cd mlb && .venv/bin/fa-mlb trades --today --out /mnt/project-files/mlb-trades/today/ \
  --offers ../leagues/baseball/trade-offers.json                                   # round 2: from today's roster
cd mlb && .venv/bin/fa-mlb offers --as-of 2026-12-11                              # or from the tables already written
```

Since round 2 (Dec 16 2026) the sheet is written from `--today`: the bid plan's free agents are not signed yet (AAA
free agency opened at the Dec 12 rollover and no bid is placed; the plan is `docs/BASEBALL-FA-BIDS.md`'s), so a get
that fills a hole they would fill counts in full, and the bid plan then needs one bid fewer at that spot (Rasmussen at
SP beside Sale, Reynolds in the outfield beside Arozarena and Happ). The sheet says which (`base`). Each get also carries the 2027 lineup slots it fills
(`fills2027`) and the partner's player-for-player ratio (`partnerTalentRatio`), which the agent's push shows.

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
in force. FODS's trade block is the newest recorded read, `fixtures/baseball/fods/trade-block-aaa-*.html` or the
desk's `*.json` (Dec 16 2026: 38 players from 15 teams; a block note asking for prospects is read per team and per
player).

## How it reads a deal (`mlb/src/fa_mlb/trades.py`)

- **Gwinnett** (`Side.gain`): the change in its best daily lineup each season 2027-31 (`league.best_lineup`) x the
  league's price per PAR, less the salary change, compete weights. Built on the roster after the plan's signings. A
  pitcher `bidStrategy.pitcherRoles` names fills only his role's slots on every team (`league.apply_pitcher_roles`,
  called by `trades.find` since Jan 1 2027; Justin's answer 4 of Dec 29 2026: Nick Martinez an SP). The sheet of Jan 2
  was built before it.
- **The partner** (`Finder.partner_reading`): the smaller of its contract-surplus reading (`surplus_view`,
  `receive_view`) and its own lineup reading, both by its direction: what it said (`trades.directions`, a block note
  with "rebuild"), else its 2027 strength rank (1-10 compete, 11-20 retool, 21-30 rebuild).
- **Realism** (`trades.realism`): the partner gains at least 10% of what it gives up and $1M; a second incoming player
  counts at 60% in its surplus reading; a rebuilding team halves players of 30+; asking for the best player in a deal
  needs a sent player worth 60% of him (`consolidates`); each Gwinnett player in at most two listed ideas and each
  partner in two (`diversify`). A deal more than $10M apart on the neutral (retool) reading is flagged
  (`may_look_lopsided`), after the CBA's "deemed lopsided" rule.
- **Gets** (`get_ideas`): targets worth $2M+ in Gwinnett's 2027 lineup and positive over five years (plus every block
  player near zero; the best 120 since round 2), packages of one or two Gwinnett players with or without 50% cover,
  screened additively, the best twenty read exactly.
- **Round 2 realism** (Dec 16 2026, `trades.realism`, after none of the ten pitches of Dec 12-16 was tapped and the
  sheet offered stars on market deals for spare parts): `talentFloor` 0.8 (the partner gets at least 80% of the talent
  it sends as players, salary aside: `Finder.talent_ratio`, so no Yamamoto for Roupp + Musgrove); `minLineupPar2027`
  10 (a get must raise Gwinnett's 2027 lineup by 10+ points: the Dec 11 gets of Royce Lewis, Horwitz and Eury Perez
  lowered it); `coreGives` false (no core player offered, for gets or as a sweetener); `rebuildYouth` with `youngAge`
  25 (a rebuilding team gets a young player or a minor leaguer as the main piece, a retooling team never swaps its young
  regular for an older one, and a block note asking for prospects needs a young player in the deal: `unrealistic`).
  `coreAllowed` names the core players Kyle says may go (`Finder.may_give`; empty until his word): their gets are
  found, and the sheet marks each such offer `allowCore` so the trade agent may pitch it. `keep` names players never
  offered, core or not (DL Hall since Kyle's hold of Dec 16 2026); it wins over `coreAllowed`.
- **Moves** (`moves`, `what_it_takes`, `bad_contracts`): each guaranteed contract that costs more than it adds, with at
  most one sweetener and the cover; where none is fair, the cheapest package any team accepts; and the release instead
  (75% of the current season, 50% of later ones; 2027 taken as current).
- **Young talent** (`young`): the best targets aged 26 or less under control 3+ seasons, and the cheapest package their
  team accepts.
- **Package and re-spend** (`package`, `respend`): the deals that can all happen (no player twice, one per partner,
  re-read together), then the offseason planner's signing plan again on the roster after them, with the 2027 money
  they save added to the budget.

Not priced: prospects without a projection (the draft and prospect board adds them), ISBP money, and the real tax
dollars a salary trade saves. A covered share holds for the current season only (the commissioner, Justin, Slack DM to
Kyle, Dec 29 2026: future years can't be covered; `trades.rules.coverSeasons` 1): the team that gets a covered player
pays his later years in full, in both readings and in the salary by season (until Jan 1 2027 the finder held a cover
for every year of the contract).

## Rerun on the commissioner's cover answer (Fri Jan 1 2027, PST)

The commissioner (Justin) answered Kyle's question in a Slack DM on Dec 29 2026: covered salary counts for the current
season only, and future years can't be covered. The finder had held a cover for every year of the contract; it now
holds it for 2027 only (`trades.rules.coverSeasons` 1, `Realism.cover_seasons`, used by `Side.gain`, `surplus_view`
and `neutral_balance`). Reruns, on the same Dec 10 rosters, values v5 (Dec 24) and the desk's trade block of Jan 1
2027 (`trade-block-aaa-2027-01-01.json`: 39 players from 14 teams; new are Round Rock's Vladimir Guerrero Jr., Rece
Hinds and Davis Martin, gone are Round Rock's Jhoan Duran and Toledo's Zack Gelof).

- **The sheet** (`leagues/baseball/trade-offers.json`, asOf 2027-01-02, so pitchable to Jan 23): seven gets, was four.
  In order: Bryan Reynolds from Syracuse for Musgrove + Spence (Gwinnett +$11.3M, Syracuse +$18.1M, +78.9 lineup
  points in 2027); Kody Clemens from Lehigh Valley for Roupp + Musgrove at 50% (+6.2 / +6.4); Ben Brown from Charlotte
  for Nasim Nunez + Spence (+4.1 / +3.6); Heliot Ramos from Nashville for Nunez + Roupp (+2.5 / +1.5); Andres Munoz
  from Columbus for Musgrove at 50% + Spence (+2.5 / +5.7); Max Meyer from Tacoma for Nathan Lukes at 50% + Spence
  (+1.9 / +1.9); Grayson Rodriguez from Reno for Tanner Houck + Spence (+3.0 / +1.8). No core player, DL Hall kept.
- **The same seven under the old rule.** The three covered gets send Musgrove ($20M) or Lukes ($9M), whose contracts
  end after 2027, so a one-season cover is the whole cover. What changed from Dec 22's sheet came from values v5 and
  the new block, not from the answer.
- **Where the answer bites: covers on longer contracts.** Five covered salary moves were fair under the old rule and
  are not now (Cole at 50% + Spence to Charlotte or Norfolk, Webb at 50% + Houck to Nashville, Oklahoma City or St.
  Paul); the sheet's `leftOff` holds 13 moves, was 18 (none is pitched: `kinds: ["get"]`). Cole, Semien and
  Cronenworth have no fair trade left (`bad-contracts`); Webb's best is now Norfolk, with Musgrove + Spence. From the
  plan, the package loses Peterson at 50% + Nick Martinez (Peterson is signed through 2032 at $14.5M) and keeps
  Lukes + Spence and Webb at 50% + Martinez (-80.0 lineup points, -$19.78M in 2027; spent again: 1,594 PAR, 1st in the
  NL East, $270.8M).
- **Pitches made on the old rule** (the ledger, read Jan 1): none is waiting or sent; all 27 Gwinnett pitches have
  expired. Two carried a cover: Peterson at 50% + Adam Mazur to Columbus for Munoz (pushed Dec 23 and Dec 30) and
  Roupp + Musgrove at 50% to Lehigh Valley for Clemens (Dec 27). Under the answer Columbus would have paid Peterson's
  2028-32 in full: its reading on today's values falls from -$3.0M to -$19.7M. Lehigh Valley's is unchanged (Musgrove's
  contract ends after 2027); that get is second on the new sheet.
- **Refreshed the same evening with Martinez an SP** (Fri Jan 1, about 9 PM PST; PR 331's `league.apply_pitcher_roles`
  holds each pitcher in `bidStrategy.pitcherRoles` to one role, Justin's answer 4): six gets. Max Meyer from Tacoma
  drops out: with Martinez in the rotation, Meyer adds 12.7 lineup points in 2027 (was 20.3) and Gwinnett gains
  +$0.7M, under the $1M floor. Heliot Ramos moves up to second; each other get gains Gwinnett $0.1-0.6M more.
- Tables: `/mnt/project-files/mlb-trades/` (plan; the earlier ones in `before-2027-01-02/`) and `today/` (the sheet's;
  Dec 22's in `today-2026-12-22/`, the seven-get sheet's in `today-2027-01-02/`).

## Rerun on the audit's code (Mon Dec 21 2026, PST)

The Dec 17 audit's fixes (`AUDIT.md` B-14, B-62 to B-65, H-02) changed what the finder and the sheet may hold, and its
tables had not been rerun: `fa-mlb trades` (from the plan), `fa-mlb trades --today --offers` (the sheet) and
`fa-mlb offseason`, on the same Dec 10 rosters and values v3 (`fa-mlb values` reproduces the live tables byte for
byte, and so do `fa-mlb bids` and `fa-mlb money`).

- **The sheet** (`leagues/baseball/trade-offers.json`, asOf 2026-12-22, so pitchable to Jan 12): the same four gets as
  Dec 17 (Reynolds, Clemens, Munoz, Rodriguez, below), in the same order. The 15 salary moves are gone from it
  (`leftOff`: a salary move only for a player Kyle names in `trade-agent.json` `moveNames`, empty); the agent never
  pitched them (`kinds: ["get"]`). The sheet now carries `keep` (DL Hall), so the agent refuses him by name too.
- **From the plan** (the planner's plan at the $274M ceiling, `budget.overMax` now read from the file: Bednar,
  Arozarena, Luzardo, Happ, Bauers, 1,487 PAR): two fair gets, Grayson Rodriguez from Reno for Jared Young + Spence
  (+25.9, flagged as adding $0.42M with $0.14M left: `fits_2027_budget` false) and Royce Lewis from Columbus for Roupp
  + Musgrove at 50% (+11.6). The package is two salary moves (Musgrove at 50% + Spence to Norfolk, Winker + Roupp to
  Syracuse, -35.7 lineup points, -$24.56M); spent again in free agency 1,596 PAR, 5th, 1st in the NL East, $273.2M.
- **Kept players everywhere**: Keaschall's "what it takes" no longer offers Marte; no package sends DL Hall. Semien and
  Stephenson now show the cheapest package a team would take (not fair to Gwinnett) where Hall had crowded them out.
- Tables: `/mnt/project-files/mlb-trades/` (plan) and `today/` (the sheet's); Dec 17's `today/` kept in
  `today-2026-12-17/`.

## Round 2 (Dec 16 2026, rule scoring, today's roster)

The sheet in the branch is on values v3 (PR #269, the night of Dec 16: playing time v1, pitcher rates v1, hitter rates
v1, replacement from the seasons as they happened) with DL Hall kept (`keep`). Gwinnett as it stands: 1,092 PAR in
2027 (18th, 8th in the NL, 2nd in the NL East); core: Marte, Holliday. Four fair gets, none sending a core player:

| Get | From | Gwinnett sends | 2027 lineup | 2027 salary | Partner's talent ratio |
|---|---|---|---|---|---|
| Bryan Reynolds (OF, 32, $13.34M to 2031, on the block) | Syracuse (rebuild) | Roupp + Musgrove | +44 | -$7.4M (then +$9.8-13.3M a season 2028-31) | 1.12 |
| Kody Clemens (OF/2B, 31) | Lehigh Valley (rebuild) | Roupp + Musgrove at 50% | +37 | -$1.8M | 1.25 |
| Grayson Rodriguez (SP/RP, 27, arb) | Reno (retool) | Loftin + Spence | +32 | +$0.4M | 0.96 |
| Andres Munoz (RP, 28, on the block) | Columbus (retool) | Peterson at 50% + Mazur | +10 | $0.0M | 1.08 |

The agent pitches gets only, two a day, package first: Reynolds, then Munoz and Rodriguez (Clemens shares Roupp and
Musgrove with Reynolds, and Lehigh Valley's FODS roster page has failed to load since Dec 12, so the agent skips it). The
package (Reynolds plus two salary moves that cost no 2027 lineup: Schneemann + Nunez to Rochester, Lukes + Spence to
Norfolk) is +44 lineup points and -$24.0M of 2027 salary. 15 salary moves stay on the sheet but are not pitched.

How it got here, all on Dec 16: before the playing-time model the first run had six gets (Rasmussen and Reynolds,
+132). On playing time v1 (#261) none was fair without a core player, and the only one was Reynolds for Musgrove + DL
Hall; Kyle's card on allowing Hall said **"Hold for now"** (4:32 PM PST). Pitcher rates v1 (#258) then dropped Hall out
of the core, so `keep` holds him out until Kyle says; values v3 (#269) raised the depth pieces (Roupp, Loftin, Spence)
enough for the four gets above. Tables: `/mnt/project-files/mlb-trades/today/` (the sheet's; the pitcher-rates-v1 run
in `today-pitcher-rates-v1/`).

## First run (Dec 11 2026, rule scoring)

From the plan in force (1,309 PAR, 7th, 1st in the NL East, $263.7M): five fair gets, all built on Cronenworth at half
salary with Musgrove or Winker (best: Drew Rasmussen from Durham); no fair trade for Woodruff (the cheapest package any
team accepts gains less than a release); no young star reachable without Marte. The package (Rasmussen deal, Winker +
Sogard to Memphis, Peterson at half + Blanco to Nashville) saves $39.5M of 2027 salary; spent again in free agency it
gives 1,467 PAR, 4th in the league, 1st in the NL East, $260.4M ($16.4M over).
