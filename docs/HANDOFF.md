# Handoff — Wed Dec 2, 2026, about 5:20 PM PST (Session 5b: the Lakers' offer for Achiuwa graded; Session 5a's audit fixes all merged (#170-#174) and deployed)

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
- Still open, needing a capture from Kyle's PC: BUG-110 (a Yahoo trade offer's page), seven skipped Yahoo real-page tests.

## Waiting on Kyle
- **`git pull` in `$HOME\fantasy-autopilot` on his PC, then restart the loop:** the PC executor runs the repo's code as
  checked out there, and the Yahoo save-path fixes (the second-lineup merge, the lone drop, the lighter reads) are in it.
- **The Knicks' interest in Achiuwa** (DM Tue Dec 1, 6:33-7:21 AM PST; Dayton: "Definitely wouldn't want to throw in
  any 1sts. Have 2nds. Could add another cheaper player"; Kyle: he would see what interest there is). **Bagley is
  expiring**: his $15.0M in 2027-28 is a green cell, a cap hold (the parser's own reading), not owed salary; the Nov 30
  note calling it a contradiction was wrong. Regraded in Session 5b beside the Lakers on the same data: the hint
  (Bagley + 2030 and 2031 2nds) -3.2 a game, legal straight up, no salary kept; Bagley + Proctor +0.5, **+ their 2030
  2nd +0.8 (them -2.0), the counter**; + Brooklyn's 2030 1st +2.4 (they said no 1sts). The 2031 2nd is worth 0 in the
  window. Cost: payroll about $200.6M this season, over the tax line by $0.2M (fee $41.76 to $44.33), and a better
  lineup (+92 this season) hurts the Hawks' own lottery odds. **The Knicks are the better partner** (Session 5b advice).
- **The Lakers' offer for Achiuwa** (Chris, DM Wed Dec 2, 3:59 PM PST, "discussing with my co owner"): DeAndre
  Jordan + Svi Mykhailiuk + LAC's 2033 2nd for Achiuwa, "you cover half". Graded in Session 5b on the Dec 1 11:41 PM
  map with the Trades page's own `gradeHawksTrade`: **reject, -3.6 a game** (they +2.6); illegal as written (the Lakers
  take $15.04M for $7.45M out, up to $9.41M), legal only if the Hawks withhold at least $5.63M of this season's $15.04M
  (provision `withheld-salary`, ask the commissioner). Achiuwa is not expiring: $15.0M / $15.8M / $16.5M / $17.3M through
  2029-30, the contracts board's **keeper** (818 in 2029-30, line 764). Jordan 38 and expiring, Mykhailiuk 30 on $5.2M and
  a $5.5M 2028-29 player option, the 2033 2nd worth 0 in the window. The shadow salary view (+8.7 a game of relief, net
  +5.1) is noted, not the verdict. Counters tested: + OKC's 2029 1st **+0.4 (them -1.0, the counter)**; + DEN 2028 1st
  +2.2 (them -2.7, the ask); + TOR 2027 2nd (Kyle's "pair of seconds") still -2.2. Advice: the Knicks first; with the
  Lakers, counter with OKC's 2029 1st, walk away from any version without a first. Seconds-only from either team grades below keeping him (the Lakers' both
  2nds -2.2), and he is not on a clock (signed through 2029-30): keep him unless a first or a young piece comes back.
  Kyle asked about a two-year tank and chose **"a": keep the current weights** (`docs/DECISIONS.md`, Dec 2); the tank lever
  is selling Kuzma and Poole by Jan 15. Drafted replies are in the chat; **nothing sent**.
- **Indiana's offer for Poole** (Gino, Nov 30): counter with OKC's 2027 first, settle at Indiana's 2028 first, seconds
  only near the deadline. Kyle: "no dont send it to gino". No replies under the #tradeblock post (2 🔥).
- **The plan by player** (Nov 30 advice, not decided): hold Peterson, Essengue, Ejiofor; Achiuwa only for a first; sell
  by the deadline (now Jan 15) Thybulle, Poole, Kuzma, Jackson; Trent as filler; let Bogdanovic, Williams, Topic,
  Anthony expire. Thomas: keep until summer 2027, then waive with the pull into 2027-28.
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
