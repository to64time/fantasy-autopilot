# Handoff — Thu Dec 3, 2026, about 10:45 AM PST (Session 5b: Poole and Jackson traded; Thybulle's deep dive)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md` (4u-5b). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **The worker runs `20261202.3` (`430a8ad`, deployed Wed Dec 2, 1:21 PM PST)**; everything merged through PR #174
  runs. Set up database and Deploy jobs start from a cloud chat with `gh api -X POST
  .../actions/workflows/<file>/dispatches -f ref=main`: no computer needed.
- HypeSeason (Yahoo): every lineup waits for Kyle's Approve; the PC executor loops (lease `pc:DESKTOP-L652VNE:30596`).
  Tonight KC@LA: the Yahoo read at 3:30 PM and the T-90 plan at 3:45 PM PST are booked. Hawks (Fantrax): lineups on
  `auto`; **Thu 9:00 AM save confirmed** (+35.2; Keon Johnson out of a G slot), the 3:00 PM and 4:00 PM pre-tip runs booked.
- **Jackson traded (Kyle, Wed Dec 2, 11:00 PM PST, #woj-bombs):** Isaiah Jackson to New Orleans for Ben Simmons
  ($5,390,700) + Keon Johnson ($12.0M), both expiring with cap holds next summer, + NO's 2031 and 2033 2nds. On FODS
  (11:39 PM read) and Fantrax (Thu 9 AM read: Simmons and Johnson on the roster). Jackson's $50.3M after this season is
  gone; graded before at +6.6 after salary (the 2nds are outside the window). **The Hawks are now $1,150,270 over the
  tax line** (FODS: $201,578,270; fee $47.45, was $41.30); 14 of 15 on the main roster.
- **Poole traded (Wed Dec 2):** Poole to Indiana for Deandre Ayton ($30.0M, expiring, C) + IND's 2031 and 2032 2nds; on
  Fantrax by Thursday's read.
- The overnight checks passed: the first prune (`hawks-league-talk` 134 → 44 rows), the 10:40 PM salary read and the
  sweep (finish odds, league contracts), the 6 AM `hawks-grade` (the Oct 23 lineup row expired), the pre-tip booking.
- The league contract review page: https://claude.ai/artifact/BiAnm8x2eXxxPBJY9fjSzk. No open exceptions, no pauses.

## Broken or waiting
- **ESPN's live injury read fails every run since Wed 3 PM** (3 PM, 4 PM, Thu 9 AM: HTTP 403 from ESPN's API, Akamai;
  then the page fallback "Execution context was destroyed"). The plans run on the other injury read (`nba-injuries`,
  9:00 AM fine), so lineups still save; the fix is in the worker (`nba-injuries-live`).
- **The audit of Dec 1: every batch merged and deployed** (PRs #170-#172, #174). Still open on purpose: the kicker /
  QB play-rate study, the ideas search's CPU, bounds on the claim and trade history queries, the NBA max ages, unused
  ingest sources. Not checked in a browser: the site changes of #174.
- **The trade deadline is Jan 15** (the commissioner, Dec 1; Kyle: "Plan for Jan 15"). Risk: Fantrax's settings said Dec
  31, and trades are made on Fantrax: one after Dec 31 may need the commissioner there. No other deadline within 14 days
  (Jan 1: two-way announcements and the last day to extend a final-year contract).
- Still open, needing a capture from Kyle's PC: BUG-110 (a Yahoo trade offer's page), seven skipped Yahoo real-page tests.

## Waiting on Kyle
- **Thybulle: sell by Jan 15 for seconds, Charlotte first** (Kyle: "im not getting a first for him"). **Offer sent to Keith (CHA), DM Thu 11:28 AM PST, on Kyle's say-so: "Hey Keith, would you do Thybulle for one of your 2nd rounders, your pick of which one? You've got the cap room, so nothing has to come back my way. His ribs should have him back around Sunday."** Any of CHA's 2nds grades +5.5 (2031-33, outside the window) to +7.0 (PHI 2027). Kyle expects a no; **he wants a 2nd back** (the league screen, Thu): **NOP Gary Harris + HOU 2027 2nd** +6.9 (NOP -0.1; Houston is 13-32, an early 2nd; uses NOP's room); **BOS Lonzo Ball ($10.0M expiring, hurt) + BOS 2027 2nd** +7.0 (BOS -0.3; saves Boston $4.40 in fees); **DEN Patrick Williams ($10.0M expiring, 25) + DEN 2032 2nd** +7.0 (DEN +0.2, both gain; their only 2nds are 2032-33); SA Nurkic ($10.5M, $11.0M player option) + SA 2030 2nd +8.3 (SA -1.3, a stretch). BOS and DEN put the Hawks at $202.58M (fee $50.75). **Offer sent to Mikey (BOS co-GM), DM Thu 11:52 AM PST, on Kyle's say-so: "Hey, would you do Lonzo Ball and one of your 2nd rounders (your pick) for Thybulle? ..."** (BOS 2027 2nd +7.0, 2030 +5.7, 2031-33 +5.4). **And to Sam (DEN), DM Thu 11:54 AM PST: Patrick Williams + one of his 2nds (2032 or 2033; +7.0, DEN +0.2).** **Sam's counter (12:45 PM): "something along the lines of Matisse and Kuz for Patty and Zach Collins with a 1"** (Collins $15.4M, $16.1M 2027-28, then a hold). Legal only with at least $12.2M of Kuzma kept (Denver at 125%) and the reduced figure counted (`withheld-salary`); the Hawks to $195.18M. After salary: with a 2029 1st (DEN's or TOR's) +6.1 (+9.1 if Kuzma would leave in the summer anyway), NY 2030 1st +4.1 (+7.1), 2031-33 1st +2.1 (+5.1), against Thybulle for Williams alone +7.0; Denver cannot trade its 2027 1st (Stepien: no 2028 1st). **Kyle's reply to Sam sent (DM Thu 12:57 PM PST, on his say-so): "Could work. If Kuz is in it I'd want the 1st to be your 2029 (or the Toronto 2029), and I'd hold about $12M of Kuz's salary so the numbers match. Otherwise I'm good just doing Matisse for Patty and a 2nd."** **And to Mike (NOP), DM Thu 12:15 PM PST: Gary Harris + one of his 2nds, his pick** (HOU / NY 2027 +6.9 down to 2031-33 +5.4; uses NOP's room, so the Thomas idea goes). Four offers open (Keith, Mikey, Sam, Mike): if more than one says yes, Kyle takes one (Denver, Boston with its 2027 2nd, or NOP with a 2027 2nd) and backs out of the others before anything is posted on WordPress.
  Ribs, back about Dec 6; $9.0M, then $9.36M / $9.72M / $10.08M through 2029-30 (237 points projected; starter line
  762). After salary (me / them): **CHA PHI 2027 2nd + CHA 2028 2nd +8.0** (CHA -0.4; under the cap, so no player
  back; the Hawks to $192.58M, 13 of 15); **the PHI 2027 2nd alone +7.0**; fallback **NOP Gary Harris + a 2027 2nd
  (HOU or NY) +6.9** (NOP's room is $1.05M short of picks only); TOR Mann + MEM 2028 2nd +5.8; a dump for nothing +5.5.
  Charlotte keeps NOP's room for the Thomas idea: Thomas with at least $11.5M kept for Harris + Oscar Tshiebwe +8.7,
  resting on `withheld-salary` (ask Memphis which figure the matching uses). Fee drop: the CBA says "no refunds for
  cutting salary" (Pg. 2), so the saving may come only from 2027-28 on.
- **Achiuwa** (keep him unless a first or a young piece comes back; Kyle chose to keep the current trade weights, Dec 2):
  - **Knicks**: Kyle's DM (8:50 PM PST Wed): "Thought it over. I'll do Precious for Bagley + Proctor, no picks." Dayton
    (6:01 AM Thu): "I'll think about it and get back to you EOD. Little skeptical with him only playing 7 min off the
    bench last night"; Kyle (9:47 AM): "ok let me know". Grades +0.5 (them -1.6). Bagley is $14.25M expiring, Proctor
    $1.98M: the Hawks would go to $202.76M ($2.34M over the tax line, fee $51.36); with Thybulle to Charlotte too, $193.76M.
  - **Lakers** (Chris, DM 10:09 AM Thu, after the 2nd went to Indiana with LaVine): "Well I can do Svi, Jordan, Reese
    for him" (Mykhailiuk $5.0M, $5.2M, $5.5M player option 2028-29; Jordan $2.45M expiring; Reese $1.77M + a $2.4M
    player option 2027-28). Grades -3.8 on points, +4.8 after salary (Lakers +2.5). Illegal as sent: the Lakers are about
    $205.4M after LaVine, so at least $4.9M of Achiuwa kept (the checker; $3.42M if the matching uses the reduced
    figure); the Hawks get 3 for 1 (16 on the main roster: waive Simmons or Keon Johnson with it). + MEM's 2027 1st (their
    only tradable first): +12.2. Kyle: "Let me get back to you". **Advice: wait for the Knicks** (Bagley + Proctor: +0.8
    on points, **+11.2 after salary**; Proctor is the young piece).
- **Kuzma**: Gino (IND, 11:10 PM Wed): "Offering two 2nd round picks and Vanderbilt (14M) for Kuzma (you take 50%
  salary)"; Kyle: "I'll have to look at this in the morning". **That offer is gone**: at 6:26 AM Indiana sent DeRozan,
  Vanderbilt and their 2029 2nd to Chicago for OG Anunoby. **Reply sent to Gino (DM Thu 12:17 PM PST, on Kyle's
  say-so): "Hey, saw Vanderbilt went to Chicago so I guess that one's off. Still open on moving Kuzma though. What could
  you do now?"** (no word on salary kept). **Gino (12:19 PM): "Only player I can think of moving now is LaRavia"**: Jake LaRavia, 25, $15.044M,
  then $15.8M / $16.5M / $17.3M through 2029-30 (Achiuwa's contract to the dollar). Graded +2.6 on points (IND -1.2) but
  **-8.1 after salary**, and legal only with at least $16.1M of Kuzma kept and the reduced figure counted
  (`withheld-salary`). **Kyle passed (DM Thu 12:57 PM PST): "Appreciate it, but LaRavia's deal runs too long for me, I'm trying to
  clear money for the next few years. If anything expiring or picks opens up, let me know."** Indiana about $191.63M
  after its morning trades (FODS 11:39 PM, adjusted). Kyle told Gino "No thanks" on LaVine (9:48 PM). The screen's
  best stays **Phoenix's Josh Hart + Jaylen Wells (+ their 2030 1st)**: +3.7 / +5.5 after salary, legal with nothing
  kept; then ORL McCollum + their 2028 1st ($13M kept) +1.5; MIN Grant + a 2nd near even. Avoid the long contracts
  (Giddey, Mobley, Murphy, Allen, Herro, LaVine). Details: `docs/history/sessions-2026-12.md`, Session 5b.
- **Dead-salary targets for picks** (Kyle, Thu: players not on an NBA team, from last night's read): Fultz (SAC, $15.4M +
  $16.1M 2027-28; send Keon Johnson + Anthony, ask a 1st), Sochan (HOU, $6.0M / $6.3M / $6.6M option; send Simmons, ask
  a 1st or two 2nds), Vince Williams (CHI, $6.0M x2; send Topic, ask CHI's 2027 2nd), Robinson-Earl + Alexander (CHI,
  2-for-1 for Simmons; ask the DEN 2027 2nd). Over the cap, every dump needs Hawks salary back (125% + $0.1M); next
  summer's room (about $81M committed for 2027-28 on the main roster) is the bigger chance. Kyle: "ok lets hold off on
  that" (nothing graded or sent).
- **The plan by player** (Nov 30 advice): hold Peterson, Essengue, Ejiofor; Achiuwa only for a first or a young piece;
  sell by Jan 15 Thybulle, Kuzma (Poole and Jackson sold Dec 2); Trent as filler; let Bogdanovic, Williams, Topic,
  Anthony, Ayton, Simmons, Keon Johnson expire. Thomas: keep until summer 2027, then waive with the pull into 2027-28
  (or move him with salary kept, above).
- **A question for Joey, drafted, for Kyle to post when he chooses:** "Two quick ones: (1) Fantrax has the regular
  season ending Wed Feb 10 (period 62, game 82) and the playoffs Feb 11 to Apr 11. So the waiver pull-forward
  deadline, the end of the regular season, is Feb 10? (2) For the 2027 lottery, is every pick 1-16 drawn by the
  balls, or only the first few, with the rest by record?"
- **League fees** unpaid on FODS (about $42); an unpaid roster scores no points (CBA Pg. 2).
- Commissioner questions open, no DM to Memphis: dead money in next season's totals, two-ways toward the 15, and which
  salary the matching uses when salary is withheld (`withheld-salary`).

## Next
1. The four Thybulle answers (Keith, Mikey, Sam, Mike), Gino's Kuzma answer, the Knicks' answer tonight.
2. Fix ESPN's live injury read in the worker (the API's 403 and the page fallback's navigation).
3. **FO-1c after Dec 15 (pre-registered):** export the nightly `hawks-league` standings and values since Oct 28 to
   `data/raw/hawks/` (the SQL is in `docs/NBA-FINISH-ODDS.md` → FO-1c), `pnpm backtest:nba:fo1 --study fo1c --record`;
   M2 stays only if it beats B1 on periods 24-31.
- Cloud sessions run on the **`fantasy-autopilot` environment** (Node's fetch needs `NODE_USE_ENV_PROXY=1`).
