# Handoff — Wed Dec 2, 2026, about 8:30 AM PST (Session 5a: the read-only audit; its fix batches 1 and 3; #168 and #169 merged)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md` (4u-4z). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **The worker runs `20261123.1` (`8a25430`, deployed Nov 22, 6:34 PM PST)**, rolled back to on Nov 30. Everything
  merged since (PRs #145-#169) is not running in the jobs until the next deploy.
- HypeSeason (Yahoo): every lineup waits for Kyle's Approve; the PC executor loops. Hawks (Fantrax): lineups on `auto`,
  a confirmed save each morning. Slack read hourly. Rookie options made Nov 25 (Topic declined, Essengue exercised).
- The league contract review page (Session 4t): https://claude.ai/artifact/BiAnm8x2eXxxPBJY9fjSzk
- The usage cut (merged Nov 30): open PRs as drafts and mark them ready when done (CI runs then); `claude/**` branches
  make no Vercel deployment; a merge of only docs, the worker, the PC executor or tests builds no site.
- No open exceptions, no pauses, 1 push subscription.

## Broken or waiting
- **The audit of Dec 1 (Session 5a; the report is in that chat):** no critical or high finding. Kyle's order: "start
  with 1 then go 2 and 3". **1 and 3 are in this session's PR (#170)**, 2 is the deploy.
  - 1: the inquiry detector asks only in the player's own sentence, skips a no, never reads "Kyle" as Kuzma; Deploy
    jobs refuses to deploy onto a database behind the repo's migrations (`pnpm db:check`).
  - 3 (NFL, before Week 15): the earlier ranks are the newest file of each of six earlier weeks (were six files, about
    a week); no trade ideas after the league's trade deadline (Nov 28), the values still stored; `grade-week` holds its
    ideas on stale inputs and says so; the plan says when a week does not count (a playoff bye, eliminated, season
    over) and a free agent's "this week" is his own forecast.
  - **Not done, Kyle's pick:** the kicker / QB deep-tier play rate (64% for a healthy K15+, which alone triggers a K
    stream; a model change, through the backtest), and the rest of the report's list (silent failures, the Yahoo
    lineup merge, site speed, snapshot pruning...).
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
  after the deploy (the hourly read runs Nov 22's code). Tightened in Session 5a (see above).
- **Merged, not deployed:** PRs #145-#169 (#150 expiry, #151 crosswalk, #152 `nba-daily-v1.5`, #153 audit leftovers,
  #155 the Windows deploy fix, #156 waiver table + fees + Trigger.dev 4.8.10, #157 trade-block sells, #158 Contracts tab,
  #161 finish odds, #163 / #165 / #167 the lottery effect in grades, offer alerts and ideas, #166 dates). Migrations 0011
  and 0012 not applied. The offer reader (Nov 25) is not live: production's talk holds no offers. The Windows fix is
  proven only when a deploy log says "[repo-files] copied N files".
- Still open, needing a capture from Kyle's PC: BUG-110 (a Yahoo trade offer's page), seven skipped Yahoo real-page tests.

## Waiting on Kyle
- **The deploy:** a chat with his computer attached (the Claude desktop app with Computer use on, or + → Devices on
  claude.ai) runs Actions → Deploy jobs and Set up database (0011, 0012) and checks them. Also `git pull` in
  `$HOME\fantasy-autopilot`.
- **The Knicks' interest in Achiuwa** (DM Tue Dec 1, 6:33-7:21 AM PST; Kyle: he would see what interest there is),
  graded on the Nov 30 11:39 PM read: what they hinted (Bagley + their 2030 and 2031 seconds) rejects at -3.3 a game.
  FODS's cap table shows Bagley at $14.2M and $15.0M in 2027-28 (they called him expiring). Their only Stepien-legal
  first is Brooklyn's 2030. Counter: Bagley + Proctor + that first (+2.5, legal); floor: Bagley + Proctor + a second
  (+1.0; the Hawks' play-in chance 18% → 41%, the tax band by $0.2M). A drafted reply is in the chat; **nothing sent**.
- **The Lakers** (DM Tue Dec 1, 1:59 PM PST, answering Kyle's "is there anybody on my team your interested in"):
  "Maybe Achiuwa or Poole currently after bigger fish but maybe lemme know the am on either". Kyle answered himself at
  3:08 PM: a pair of seconds is offered for either, "thats the price to beat"; Chris: he will get back to him. Not
  graded; nothing owed until Chris writes again.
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
1. The deploy, then: no `ENOENT`, "[repo-files] copied N files", `nba-daily-v1.5` in the next plan, 13 migrations; the
   first `hawks-finish-odds` snapshot (the sweep's text ends "finish odds (N periods left) ..."), the Odds tab filled.
2. After the deploy: the first inquiry notification from the hourly Slack read (#169), checked against the Knicks' DM.
3. **FO-1c after Dec 15 (pre-registered):** export the nightly `hawks-league` standings and values since Oct 28 to
   `data/raw/hawks/` (the SQL is in `docs/NBA-FINISH-ODDS.md` → FO-1c), `pnpm backtest:nba:fo1 --study fo1c --record`;
   M2 stays only if it beats B1 on periods 24-31.
- Cloud sessions run on the **`fantasy-autopilot` environment** (Node's fetch needs `NODE_USE_ENV_PROXY=1`).
