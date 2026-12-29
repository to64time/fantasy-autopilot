# The Dynasty Association CBA — digest (2026-27 edition, Oct 9 2026)

Source: `leagues/hawks/cba/Dynasty-Association-CBA-2026-27-2026-10-09.pdf` (Kyle's Google Drive copy, saved Oct 21 2026;
the text is beside it as `.txt`). 13 pages, labelled "Pg. 0" (cover) to "Pg. 12"; every citation below uses those labels, as
`leagues/hawks/ruleset.v1.json` does. The July 1 2026 copy in Kyle's Downloads is superseded; its differences are listed at
the end. The document's own key: passages highlighted green are **new to 2026-27**.

Everything here is a reading, not a rule: the deterministic checks live in `@fa/rules` and the ruleset; anything the system
acts on must cite the page. Where the CBA defers to the "league office" tab of the Google Sheet (bird-rights maxes,
minimum salaries), the number is not in this document.

## Who and where (Pg. 1)
- 30 teams named after NBA franchises; 2 conferences × 3 divisions × 5. Founded 2021. Hawks: East, Southeast.
- Platforms: **Fantrax** (the fantasy app: rosters, lineups, scoring, trades are *executed* there), **Slack** (talk),
  **WordPress** (league transactions are *posted* there: trades, up/down moves, renouncements, G-League bids). FODS is not
  in the CBA at all; the league scores on Fantrax (Kyle, Oct 21 2026). ProBoards was replaced by WordPress this season.
- Commissioner: Memphis. Assistants: Brooklyn, Minnesota, Washington (new). The office has the final say on
  interpretations and disputes and runs fees, WordPress, Fantrax and the Google Sheets. Kyle is not in it.

## Money (Pg. 1-2)
- Buy-in $75 (new figure) covers payroll up to the soft cap. Over the cap, a tax per $1M by tier (salary bands, Pg. 1):

  | Tier | Low | High | $ per $1M |
  |---|---|---|---|
  | Floor to cap | 148,465,000 | 164,961,000 | — |
  | Tier 1 | 164,961,001 | 174,961,000 | 0.28 |
  | Tier 2 | 174,961,001 | 184,961,000 | 1.10 |
  | Tier 3 | 184,961,001 | 200,428,000 | 1.93 |
  | Luxury tax | 200,428,001 | 209,015,000 | 3.30 |
  | Tax apron #1 | 209,015,001 | 221,686,000 | 4.40 |
  | Tax apron #2 | 221,686,001 | — | 5.50 |

  Billed before the Rookie Draft, then again for summer tax; any in-season increase must be paid or the transaction is
  undone; no refunds for cutting salary (Pg. 2). **Unpaid roster = no points** (Pg. 4). My Team on FODS showed "NEED
  BILLING: YES" on Oct 20; whether Fantrax enforces it is the commissioner's business, but the planner should flag it.
  A trade whose salary increase is not paid **within 48 hours** is reversed (Pg. 6, (B)): Kyle's trades in the feed go
  on his to-do with that deadline and a push, a nudge 12 hours before (provision `fee-increase-payment`, Dec 3 2026).
- Prize pool: 30 × $75 + fees. Champion 40%, division winners 25%, runner-up 18%, in-season tournament 5%, agents 5%,
  team & player awards 4.5%, agent champion 2.5% (Pg. 2).
- Awards (new, 4.5% of the pool, regular-season fantasy points only): MVP (most FP, 25% of the awards pool), DPOY
  (most STL+BLK, 12.5%), ROY (rookie with most FP, 12.5%), Executive of the Year (largest win swing vs prior season,
  12.5%), Coach of the Year (largest total-FP swing, 12.5%), 1st Team All-NBA (top 5 in FP, 25% split) (Pg. 2).
  Relevance for us: an MVP/All-NBA candidate on the roster has prize value beyond matchups; nothing to automate.

## Roster (Pg. 2-4) — encoded in the ruleset
- Main roster 10-15 players (two-ways count). **IR unlimited**, outside the limits. **G-League (Minors) at most 10, of
  which at most 3 two-way contracts.** "No more than 15 players active at once on the main roster" (Pg. 2).
  Fantrax enforces: Active max 6, Reserve max 9, IR unlimited, Minors max 10 (`docs/fantrax-survey.md`).
- Rosters lock when the regular season ends (no two-way moves after). **Two-ways must be declared by Jan 1** (Pg. 3).
- Only two-way players and league-drafted players with under two full NBA years may move between the G-League and
  the main roster in season; **the up/down move needs commissioner approval on WordPress** (new, Pg. 3). So the system
  never moves a player in or out of Minors: that is a posted transaction, not a lineup change.
- Two-way contract: Y1 $1.50M, Y2 $2.00M, **Y3 $2.00M cap hold (new; the hold counts against the cap)**; placeholder
  salaries, not usable for salary matching; tradeable as assets (Pg. 3).
- G-League eligibility: undrafted (in this league), overseas rookies, or NBA players under 82 career games. Claimed
  through G-League free agency: $100k budget per team, $1k increments, won after 24 h unanswered on WordPress; a real
  contract offered within the 24 h through the agent can top it (Pg. 3). Rights held two seasons; a player past 82 games
  without a two-way needs a standard contract; an offseason sweep releases over-82 G-League players (Pg. 3).
  Bird rights accrue by holding a player through his two-way (Pg. 3).

## Season, lineups, scoring (Pg. 4-5) — encoded in the ruleset
- 82 matchups; matchups are two days, one-day matchups on the heaviest NBA days, doubleheaders if needed (Pg. 4).
  Fantrax's own calendar for 2026-27 has **92 scoring periods**, Oct 20 2026 → Apr 11 2027, mostly two-day (the first:
  Oct 20-21), with one-day periods on heavy Wednesdays (`fixtures/hawks/fantrax/rules-2026-10-21.html`). Lineup
  periods on Fantrax are daily (Oct 21 = lineup period 2).
- **The regular season ends Wed Feb 10 2027 (period 62), found Nov 30 2026:** Fantrax's rules page starts the playoffs in
  period 63 (Feb 11-12) for 30 periods to Apr 11, and the standings count it out: one game in period 1, two in each of
  periods 2-21 (the CBA's doubleheaders), one since, so 43 after period 23 and the 82nd in period 62. Kyle plans for
  Feb 10 (rosters lock, the waiver pull-forward's last day) until the assistant commissioner confirms.
- Playoffs: NBA format, 6 seeds + 7-10 play-in per conference (two-day play-in games), 7-game series as 3 two-day
  matchups + 1 one-day (Pg. 4). Seeding ties: division winner, head-to-head, fantasy points scored, coin flip (the
  document numbers them 1, 2, 4, 5).
- **Starting lineup: G 2, F 2, C 1, FLEX 1 = 6; positions as Fantrax assigns them** (Pg. 4).
- **Scoring: Fantrax H2H points** (Pg. 4 links the league's old Fantrax glossary). The live values from the Fantrax
  rules page (Oct 21 2026): PTS 1, AST 1, DREB 1, OREB 1.5, STL 1.5, BLK 1.5, 3PTM 0.5, FTM 0.5, FG missed −0.75,
  FT missed −0.5, TO −1, PF 0; FG%, FT%, 3PT% and MIN tracked at 0. Flex is scored like any slot ("Score Flex positions
  by the players' actual positions: No"); 0-0 counts as a result; stat corrections apply for 7 days.
- Matchup ties: bench fantasy points, then actual NBA points, then actual NBA assists, then a coin flip (Pg. 4-5).
  So bench players with games are worth something on a tied day, and nothing otherwise.
- Lineup lock (Fantrax rules page, not the CBA): **locked 0:01 before each game's scheduled start**, "Managers enter
  lineup changes", executed by period. Settles the ruleset's `lineup-lock` provision: `player-game-start`.

## Trades (Pg. 5-7) — Kyle's decision on every send; the system only grades
- Based on the current season's salary. Picks tradeable 7 years out; **Stepien rule**: a 1st in every other season.
- Matching: **125% + $100k** of outgoing; within apron #1 **110%**; within apron #2 **equal or less, no aggregation**
  (each outgoing contract must cover an incoming one by itself; the one exception is a trade that itself drops the team
  below apron #2, judged on the payroll after the transaction). A team may withhold up to 50% of a player's year-1 salary
  to comply (Pg. 5-6).
- Sign-and-trades on UFAs and RFAs, based on the new contract, through the agent, a partner and a commissioner.
  **Deni Avdija rule**: an RFA who signs elsewhere can only be traded with that team. **New apron limits on S&Ts**
  (Pg. 5): receiving team must end below apron #1 (an apron-#2 team must drop below apron #1, not just #2); a team above
  apron #2 may send a free agent out but take no salary back.
  *Encoded Dec 5 2026* (Kyle: "Missing trade rules"; `cap.signAndTrade`): matched on the new contract's first year
  (`CapContract.signAndTrade.salary`; the hold leaves the sender's books), the receiver must end below apron #1, a sender
  above apron #2 takes no salary back, an RFA who signed with another team goes only to it. In the checker ("Sign-and-
  trade: I sign and send" / "they sign and send") and in the summer plan beside Keep / Renounce ("Checker + summer plan").
- **G-League cash** ($1k minimum) may be the only consideration when absorbing a contract into cap space (Pg. 5).
  *Encoded Dec 5 2026* (`cap.gLeagueCashMin`): less than $1,000 is illegal, more than the team's G-League budget (FODS's
  My Team, the Hawks only) is illegal; it moves no payroll; a side that sends nothing is told the CBA's way is cash.
  **Overridden Dec 6 2026 (Kyle: "you cant use cash as an assest")**: G-League cash is no trade asset in this league;
  `cap.gLeagueCashTradeable: false` makes any cash in a trade illegal, the "send cash" note is gone, and the Trades page
  has no cash fields. The G-League budget is for bids only (`docs/GLEAGUE.md`).
- Trades are posted on WordPress with reasoning and executed on Fantrax; once accepted on either they are final, but a
  lopsided or illegal one is reversed within 48 h (roster limits, unpaid salary increase, league integrity) (Pg. 6).
  *Encoded Dec 5 2026 as a note on every check, never a verdict* (Kyle: "Note only"; `cap.reversal`), with each
  team's league fee the trade raises and "pay it within 48 hours".
- **Players signed or extended in the offseason cannot be traded until Nov 15** (Pg. 6). In 2026-27 the commissioner ran the restriction to Dec 1 (#league-announcements, Tue Dec 1 2026 6:24 AM PST: "The 12/1 trade restriction ... is now lifted"): `cap.offseasonSignedTradeableFrom` is 12-01.
- **Trade deadline Jan 15** (Pg. 10); the commissioner confirmed it on Tue Dec 1 2026 (#league-announcements, 6:24 AM PST: "Happy trading season until the Trade Deadline of 1/15"), and Kyle plans for it ("Plan for Jan 15"). Fantrax's league settings said Thu Dec 31, 8:59 PM PST at the Oct 21 read: that is the extension deadline, not the trade deadline (Kyle, Dec 6 2026: "jan 15 is the trade deadline. dec 31st is when extensions need to be signed by"; calendar `final-year-extensions` is Dec 31) (provision `trade-deadline`, encoded). Disabled Player Exception (50% of an injured-for-season player's salary, one
  transaction, expiring contract or 1-year deal, expires at the deadline, commissioner-approved) (Pg. 10).
  *Encoded Dec 5 2026* (Kyle: "Flag + use once approved"; `cap.dpe`): the Hawks' daily run flags a player out for the
  season (ESPN's OFS, or a return after the regular season) with a push and a Cap tab card (`#dpe`) carrying the amount
  and a draft application; Kyle applies to Memphis himself and presses Approved; from then until Jan 15 the checker
  and the ideas take one incoming player on an expiring contract at or under it (a deal end not known → `unclear`).

## Cap mechanics (Pg. 6-10) — the "cap" layer; every move here is Kyle's approval
- Under the soft cap: sign anyone while the post-transaction payroll stays under; via trade net up to the cap *or*
  125% + $100k, whichever is greater (Pg. 6-7).
- Ways to exceed the soft cap: bird rights/extensions, matching own RFAs, MLE, bi-annual (every other season), minimum,
  draftees, two-ways, 125% + $100k trades, waivers/retirements. **The signing method must be declared** with the agent
  and on WordPress; the MLE may be used before cap space if articulated (Pg. 7).
- Luxury tax: the MLE becomes the taxpayer MLE (less, 2 years; but Pg. 9 lets "non-tax and taxpayers" mid-level players
  sign "up to four seasons": provision `tpmle-length`, disputed, on the commissioner questions; the TPMLE's amount is
  not written). Apron #1: lose the bi-annual, S&T limits, cannot sign
  in-season waived players above the minimum, trades at 110%. Apron #2: no MLE at all, no aggregation, picks 7 years out
  frozen, even-or-less salary back (Pg. 7-8).
- RFAs: qualifying offer by a Slack-announced date, 48-hour match right, outside offers up to 4 years at ≤ the bird-rights
  team's salary with 5% raises (Pg. 8-9). Cap holds: a UFA's last salary stays on the books until re-signed or renounced
  on WordPress (renouncing kills bird rights) (Pg. 8).
- MLE/TPMLE up to 4 years at 5%, splittable; BAE 2 years at 5%; the full MLE doubles as a trade exception (not
  aggregable, multiple incoming players allowed under its value, simultaneous-trade parsing) (Pg. 9).
  *Encoded Dec 5 2026* (Kyle: "Legal if MLE unused"; `cap.mleTradeException`, `cap.mleAmount`): a side the matching
  fails that the full MLE covers is legal, a team below the tax line only (the taxpayer MLE is not a trade exception;
  the Hawks' is TPMLE, so theirs gives none). The Hawks' MLE is read from FODS's My Team; another team's is never shown
  to us, so its verdict reads "legal if <team>'s mid-level has at least $X unused", and Kyle confirms with that team
  before sending. The ideas and the buyer screen may use it with the condition named.
- Bird rights: own UFAs/RFAs (with a QO) up to 5 years, 25/30/35% of the cap max by tenure (sheet), 8% raises on a max,
  else 4 years at 5%; kept through declined options (Pg. 9). Minimum salary by tenure (sheet); age-38 rule: two seasons
  max (Pg. 10).
- Waivers: anytime, immediate free agency; apron-#1+ teams cannot sign in-season waived players. Waive-and-stretch up to 5
  years of dead money; one-year buyouts; retirement within 60 days of signing voids half of year 1 and the rest (Pg. 10).
  **Ruled Nov 30 2026** (assistant commissioner, Slack; ruleset provision `waivers-dead-money`): a plain waiver keeps the
  full remaining contract as dead money; the remaining seasons, options included, may be pulled forward into the
  current season at the waiver; no limit on players waived or stretched; dead money cannot be traded. Follow-up the same
  evening: in the offseason the pull-forward lands in the new season; the pull-forward can be made until the end of the
  regular season; a stretch spreads the dead money evenly.
  **Disputed Dec 3 2026** (ruleset provision `buyouts`): the CBA lets the salary left after a buyout be spread evenly
  over up to five years; Billy the Kid Sports Agency told Kyle in a DM (summarized) that it did not
  believe a buyout's remainder can be stretched, and that buyouts are case by case, on whether it sees a market for the player. On the
  commissioner questions.

## Draft and contracts (Pg. 10-11)
- Lottery: NBA 3-2-1 relegation style for the 16 non-playoff teams; worst 3 get 2 balls, next 7 get 3, 9th/10th
  play-in seeds 2, 7-8 losers 1; relegated teams pick no lower than 12th, others no lower than 16th; no #1 twice in a
  row, no top-5 three years running (from 2027); no top-12…top-15 protections on newly traded picks; format for the
  2027-2029 drafts then a vote; the commissioner may punish tanking (odds, positions, fines) (Pg. 10).
- Rookie draft: 2 rounds, pick clocks. 1st-rounders on the real rookie scale at 120%; 2nd-rounders $2.00M / $2.25M /
  $2.75M (TO) / $3.50M (RFA) (Pg. 11).
- **Rookie-scale team options (the commissioner's ruling, #league-announcements, Nov 16 2026; not in the CBA):** a
  1st-round rookie-scale contract's 3rd- or 4th-year option on next season's contract is accepted or declined on FODS
  (My Team, exercise or decline) by Nov 30 in 2026-27 and by Oct 25 every season after; left undecided it is accepted
  (ruleset `cap.rookieOptionsDue`, provision `rookie-option-deadline`).
- Extensions through agents, unlimited in number; rookie-scale extensions only in the offseason (two paths, Pg. 11);
  standard and 2nd-round contracts extendable only in their last year, offseason start → Jan 1 (Pg. 11).
- Agents: two agencies represent every player, draft players, score against each other; GMs state the signing method;
  agents break exact ties by fit/contention/first offer and may not collude (Pg. 11).

## Conduct (Pg. 12)
- Collusion = removal, no refund, winnings redistributed. Rule changes via #league-feedback, commissioner review, league
  vote; 70% participation (21 teams) implements the result.

## What changed from the July 1 2026 copy
WordPress replaces ProBoards everywhere; Washington added as an assistant commissioner; buy-in $75 stated; the two-way's
third year is a $2.00M cap hold that counts against the cap; up/down moves need commissioner approval; sign-and-trade
apron limits added (Pg. 5); the trade-aggregation section with worked examples (Pg. 6); team & player awards and the
prize-pool split (Pg. 2); the Nov 15 no-trade rule for offseason signings (Pg. 6).

## What the system takes from this
1. The daily lineup is the only automated move: 6 starters by Fantrax positions, lock at each game's start, G-League
   and IR never touched (`leagues/hawks/ruleset.v1.json`, `packages/connectors/fantrax`).
2. Scoring is linear and fully known (above); no fit needed.
3. Every other transaction (signings, waivers, two-way declarations, up/down, trades, renouncements, extensions) is a
   cap move posted on WordPress and executed on Fantrax by Kyle; the system may grade and remind, never act
   (`provisions` in the ruleset, all `manual-only` or `ask-commissioner`).
