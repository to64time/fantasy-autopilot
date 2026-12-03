# Handoff — Wed Dec 2, 2026, about 10:05 PM PST (Session 5b: Poole traded to Indiana; the Achiuwa talks graded; the Kuzma bad-contract screen; LaVine; Simmons)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md` (4u-4z). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **The worker runs `20261202.3` (`430a8ad`, deployed Wed Dec 2, 1:21 PM PST)**, from the cloud chat: Actions →
  Set up database (14 migrations; 0013's four indexes checked in production), then Actions → Deploy jobs ("The
  database has all 14 migrations", "[repo-files] copied 20 files into the bundle"). Everything merged through PR #174
  runs. Both workflows start from a cloud chat with `gh api -X POST .../actions/workflows/<file>/dispatches -f
  ref=main`: no computer needed. The first deploy of the day (`20261202.1`, 8:53 AM) was checked on the 9:00 AM Hawks
  plan: `nba-daily-v1.5`, the save confirmed at 9:00:51.
- HypeSeason (Yahoo): every lineup waits for Kyle's Approve; the PC executor loops. Hawks (Fantrax): lineups on `auto`,
  a confirmed save each morning. Slack read hourly. Rookie options made Nov 25 (Topic declined, Essengue exercised).
- The league contract review page (Session 4t): https://claude.ai/artifact/BiAnm8x2eXxxPBJY9fjSzk
- The usage cut (merged Nov 30): open PRs as drafts and mark them ready when done (CI runs then); `claude/**` branches
  make no Vercel deployment; a merge of only docs, the worker, the PC executor or tests builds no site.
- **Poole traded (Kyle, Wed Dec 2):** Poole to Indiana for Deandre Ayton ($30.0M, expiring, C) + Indiana's 2031 and 2032
  2nds; FODS's trade feed (#woj-bombs, 7:48 PM PST). Graded after the fact (Session 5b): -2.3 a game by the window, most
  of it Poole's seasons after his contract (967 / 837 / 718 / 601 if re-signed); salary flat ($199.2M, fee $41.30); this
  season's lineup -345; both 2nds outside the five-season window. **Check the Thursday 9 AM plan**: if Poole is still on
  the Fantrax roster, the trade is not on Fantrax yet.
- The PC executor loop restarted after Kyle's `git pull` (lease `pc:DESKTOP-L652VNE:30596`, 8:20 PM PST Dec 2, passing).
- No open exceptions, no pauses, 1 push subscription.

## Broken or waiting
- **The audit of Dec 1 (Session 5a; the report is in that chat): every batch is merged and deployed** (PRs #170,
  #171, #172, #174; what each changed is in `docs/history/sessions-2026-12.md`). No critical or high finding was in it.
  - **The last batch (PR #174, merged and deployed)**, after Kyle's "finish the bugs please"
    and his three choices (`docs/DECISIONS.md`, Dec 2): the nightly prune of rebuilt copies (`lib/prune.ts`); the
    kicker stopgap in `streamingDecision` (no forecast changes); no client-side navigation ("Keep full reloads"); the
    Slack read's lighter loads, the to-do's caps, `ws` 8.23, the study tools' file check, reads started at any hour,
    Fantrax's signed-out code.
  - **Still open, on purpose** (why is in the session log): the kicker / QB play-rate study itself (docs/MODEL.md);
    the nightly ideas search's CPU and the Trades page's season replay (measure on production first); bounds on the
    claim and trade history queries; max ages for the NBA schedule and rosters; the unused ingest sources.
  - **Not checked in a browser:** the site changes (the cloud chat cannot reach the site); `next build` and the tests
    pass. Worth a look on the phone: the loading line on a tab switch, Devices after "Turn off", the Exceptions tags.
- **The trade deadline is Jan 15** (Session 4z, [PR #168](https://github.com/to64time/fantasy-autopilot/pull/168)): the commissioner's post in
  #league-announcements, Tue Dec 1 6:24 AM PST ("Happy trading season until the Trade Deadline of 1/15"; the 12/1
  restriction on recently signed players lifted), Kyle: "Plan for Jan 15". The ruleset's provision `trade-deadline` is
  encoded on it (no disputed Dec 31 in `trades`: a trade through Jan 15 checks legal), `cap.offseasonSignedTradeableFrom`
  is 12-01, the calendar's single `trade-deadline` entry is Jan 15 (`cba-trade-deadline` folded in), the contracts
  board sells "by Jan 15". **Risk:** Fantrax's settings said Thu Dec 31 8:59 PM PST at the Oct 21 read, and trades are
  made on Fantrax: one after Dec 31 may need the commissioner there.
- **Inquiry counters, merged (Session 4z, [PR #169](https://github.com/to64time/fantasy-autopilot/pull/169)):** an owner's DM asking about
  a Hawks player without offering anything (now read: "Interested in precious", "Maybe Achiuwa or Poole") is notified
  once, answered or not, with the Brainstorm's ask / expected / walk-away with that team (Stepien-legal picks only;
  when none leaves them even, the best for Kyle within 1 a game), the version built on the players of theirs named in
  the DM after it (its own notification when named later), the contracts board's call, the lead counter's lottery
  effect and a drafted reply marked not sent; nothing posted (`docs/SLACK-INTEL.md` → Trade inquiries). Notifies only
  since the deploy of Dec 2. Tightened in Session 5a (see above).
- **First runs to watch on the new version:** tonight's first prune (the sweep's log line "snapshots pruned"; about
  120 old `hawks-league-talk` rows of 134 should go), today's 3:00 PM Hawks plan and its pre-tip booking (a
  `hawks-daily-booking` heartbeat), tonight's 10:40 PM salary read and the sweep after it (the first
  `hawks-finish-odds` snapshot, the Odds tab, `hawks-league-contracts`, the offer reader), Thursday 6 AM `hawks-grade`
  (it expires the Hawks lineup row of Oct 23 still `awaiting_approval`), and the first inquiry notification (a DM
  stored before the deploy is not notified again: the Knicks' and the Lakers' will not come).
- **ESPN's live injury read failed at 3 PM and 4 PM PST Dec 2** (`nba-injuries-live`: HTTP 403 from ESPN's API, then
  the page fallback "Execution context was destroyed"); the 9 AM read worked. Check Thursday's 9 AM run.
- Still open, needing a capture from Kyle's PC: BUG-110 (a Yahoo trade offer's page), seven skipped Yahoo real-page tests.

## Waiting on Kyle
- **Achiuwa: keep him unless a first or a young piece comes back** (Session 5b advice; he is signed $15.0M / $15.8M /
  $16.5M / $17.3M through 2029-30, the contracts board's keeper). Kyle chose **"a": keep the current trade weights**, no
  two-year tank (`docs/DECISIONS.md`, Dec 2). Grades on the Dec 1 11:41 PM map (`gradeHawksTrade`, a scratch script):
  - **Knicks** (Dayton, DM): no firsts. Kyle asked for Proctor (5:28 PM PST); Dayton: "If I added him I would just do
    him and bagley with no picks". **Bagley + Proctor grades +0.5 (them -1.6), the best version on the table**; + their
    2030 2nd +0.8. Kyle then asked for Bagley + 2 2nds (6:48 PM; grades -3.2); Dayton (7:21 PM): "My lack of picks is
    a little concerning ... Not saying no". Bagley is expiring (his 2027-28 $15.0M is a cap hold); legal (the Knicks
    over apron 1, 110%); the Hawks' payroll about $200.6M with Proctor, $0.2M over the tax line. **Sent, by Kyle's
    say-so** ("ok send the reply"; 8:44 PM PST, his DM): "Thought it over. I'll do Precious for Bagley + Proctor, no
    picks. Works for me if it works for you." It carried "Sent using @Claude", so Kyle deleted it; the same text is a
    **Slack draft in Dayton's DM** (about 8:55 PM PST) for him to send. Then Dayton's answer; the trade is Kyle's.
  - **Lakers** (Chris, DM 3:59 PM PST, then a Fantrax offer at 6:49 PM): Jordan + Mykhailiuk + LAC's 2033 2nd, "you
    cover half": **-3.6 a game**; legal only with at least $5.63M of Achiuwa's $15.04M kept (provision
    `withheld-salary`). **At 2:30 PM PST the Lakers traded OKC's 2029 1st and Toronto's 2027 2nd to Miami for LeBron**
    (payroll about $206.4M after): the OKC counter is gone; their only Stepien-legal firsts now are Memphis's 2027 and
    one of the two 2033s, and their only 2nd is the one offered. Kyle: "I'm gonna think it over".
- **Kuzma for a bad contract** (Kyle: "find bad contracts that i could get in return for one of my expiring players.
  lets start with kyle kuzma"; Session 5b, nothing sent). Every multi-year deal in the league (FODS cap tables of Nov
  22; values Dec 1 night; the Dec 2 trades applied by hand) screened against the going rate; about 40 versions graded
  (`gradeHawksTrade` plus the shadow salary weighing). **Advice: ask Phoenix for Josh Hart + Jaylen Wells (and their
  2030 1st)**: grade +9.0 (+10.9 with the 1st), +3.7 / +5.5 after salary; Hart's $31.6M 2027-28 is the only bad money
  (gone before the 2029-30 compete season); legal with nothing kept (Phoenix stays in apron 1 at 110%); the Hawks drop
  to $196.4M, under the tax line (fee $41.30 to $35.90). Hart + Clowney +8.4 / +2.9; Hart + the 2030 1st alone +2.9 /
  -2.4 (pass). Next: ORL McCollum + their 2028 1st with $13M kept +5.5 / +1.5; GS Ingram + HOU 2027 + GS 2029 1sts +13.6
  / -3.0; DEN Barrett + Collins + TOR 2029 1st +11.3 / -2.9. Avoid the long ones (Giddey, Mobley, Murphy, Allen,
  Herro, LaVine: -12 to -23 after salary even with a first). Keeping half of Kuzma ($17.5M, this season only; CBA Pg.
  5-6, provision `withheld-salary`): fine with picks back (fee $10.22), bad with a contract back (it stacks: over the
  tax line above $18.7M back, apron 1 above $27.3M). Injured expiring players (ESPN's 9 AM read, Dec 2): only Jerami
  Grant (MIN, $34.5M, calf, about Dec 12) matches Kuzma's salary: Grant alone -1.7, + MEM 2030 1st +0.3, + Taylor
  Hendricks +2.7 / +2.2 (nothing on the books next season; the fallback to Phoenix). Kyle: "maybe get a 2nd
  rounder?": ask Grant + OKC's 2027 2nd (-0.2, Minnesota -1.0), settle for Grant + PHI's 2028 2nd (-0.8; Minnesota
  -0.1, even by their view); both 2nds +0.7. The minuses are Kuzma's later seasons as if re-signed and this season's
  points (a tank plus); Minnesota stays $1.2M under apron 2. Out for the season and expiring:
  Simmons (NOP, $5.3M), Cason Wallace (TOR, $5.9M, QO), Butler (LAC, $15.0M, team option; back Jan-Feb): fillers.
  Porzingis (MIA) has stepped away from basketball: drop the Miami version.
- **Simmons from New Orleans** (Kyle: "who could i trade for ben simmions"; Mike, NOP, $159.2M, $5.8M under the soft
  cap; nothing sent). **Advice: Thybulle + HOU's 2027 2nd for Simmons**: -0.3 on points, **+6.5 after salary** (his
  $9.4M / $9.7M / $10.1M through 2029-30 gone), New Orleans 0.0; legal (NOP $162.8M after, under the cap); the Hawks to
  $195.6M (fee $41.30 to $34.34). Thybulle alone +5.0 (NOP +2.6). Topic + HOU 2027 2nd +0.7 (NOP -1.0); + NY 2028 2nd
  +0.2 (NOP -0.1); Anthony + HOU 2nd +0.2; Williams only with Gary Harris added (Simmons alone is over NOP's room):
  -0.8, + HOU 2nd +0.7. **With half kept** (Kyle asked; provision `withheld-salary`, ask-commissioner: league practice
  keeps the withheld share as this season's dead money only; which figure the matching uses is not written): **Cameron
  Thomas for Simmons + Gary Harris, +8.7 after salary** (-2.2 points; his $25.3M 2027-28 and $26.45M 2028-29 gone;
  at least $10.76M kept; NOP $163.6M after, +2.2 by their view; the Hawks $194.7M, fee $32.65). Jackson +6.8 (+ HOU 2nd
  +8.3), Achiuwa +5.1 (the keeper), Trent +2.1, Bogdanovic +0.2, Williams -1.2; Thybulle needs nothing kept. Kuzma
  only with Keon Johnson ($12.0M, expiring) coming too: + a 2028 1st (MEM or HOU) +2.5, + HOU 2027 2nd -1.8. Jackson
  for Simmons: at least $4.06M kept +7.1 (+ HOU 2nd +8.6); or Simmons + Keon Johnson with nothing kept, legal outright
  (no withholding question) +6.6 (+ HOU 2nd +8.1), the Hawks to $201.35M (fee $46.70). NOP's room covers Thomas or
  Jackson, not both: Thomas first (Jackson can still be sold elsewhere).
- **Indiana's LaVine** (Gino, DM 9:41 PM PST Dec 2: "Any interest in LaVine ?"): $32.0M a year through 2029-30, then a
  $32.0M cap hold in 2030-31 (FODS cap tables, Nov 22). For Kuzma: +2.0 / -18.7 after salary; + OKC's 2027 1st (their
  only tradable first) +8.6 / -12.1; legal. It puts the Hawks' 2027-28 books at $201M (over the tax line) and 2029-30
  at $125M. Advice: pass unless a young player comes with him (Spencer, Jaquez, da Silva: not graded).
- **The plan by player** (Nov 30 advice, not decided): hold Peterson, Essengue, Ejiofor; Achiuwa only for a first or a
  young piece; sell by Jan 15 Thybulle, Kuzma, Jackson (Poole sold Dec 2); Trent as filler; let Bogdanovic, Williams,
  Topic, Anthony expire. Thomas: keep until summer 2027, then waive with the pull into 2027-28.
- **A question for Joey, drafted, for Kyle to post when he chooses:** "Two quick ones: (1) Fantrax has the regular
  season ending Wed Feb 10 (period 62, game 82) and the playoffs Feb 11 to Apr 11. So the waiver pull-forward
  deadline, the end of the regular season, is Feb 10? (2) For the 2027 lottery, is every pick 1-16 drawn by the
  balls, or only the first few, with the rest by record?"
- **League fees** unpaid on FODS (about $42); an unpaid roster scores no points (CBA Pg. 2).
- Two commissioner questions stay open, no DM to Memphis (dead money in next season's totals, two-ways toward the 15);
  the trade deadline one is answered (Jan 15).

## Next
1. Kyle's word on the items left (above), snapshot pruning first.
2. Thursday morning: the checks under "First runs to watch".
3. **FO-1c after Dec 15 (pre-registered):** export the nightly `hawks-league` standings and values since Oct 28 to
   `data/raw/hawks/` (the SQL is in `docs/NBA-FINISH-ODDS.md` → FO-1c), `pnpm backtest:nba:fo1 --study fo1c --record`;
   M2 stays only if it beats B1 on periods 24-31.
- Cloud sessions run on the **`fantasy-autopilot` environment** (Node's fetch needs `NODE_USE_ENV_PROXY=1`).
