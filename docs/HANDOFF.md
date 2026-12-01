# Handoff — Mon Nov 30, 2026, about 9:50 PM PST (that evening: Session 4u, the Hawks' finish odds and lottery chances; 4w, the usage cut merged; 4y, its Vercel half checked from his PC; the UTC date was Dec 1)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md` (4u-4x). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **The worker runs `20261123.1` (`8a25430`, deployed Nov 22, 6:34 PM PST)**, rolled back to on Nov 30. Everything
  merged since (PRs #145-#165) is not running in the jobs until the next deploy.
- HypeSeason (Yahoo): every lineup waits for Kyle's Approve; the PC executor loops. Hawks (Fantrax): lineups on `auto`,
  a confirmed save each morning. Slack read hourly. Rookie options made Nov 25 (Topic declined, Essengue exercised).
- The league contract review page (Session 4t): https://claude.ai/artifact/BiAnm8x2eXxxPBJY9fjSzk
- **The usage cut** (Session 4v's branch, merged Nov 30 evening PST by Session 4w after a green CI run): a draft PR runs no CI
  (open PRs as drafts, mark them ready when done); `claude/**` branches make no Vercel deployment, so a PR has no
  preview link; a merge that changes only docs, the worker, the PC executor or tests builds no site
  (`apps/web/ignore-build.sh`). CLAUDE.md → Commands → CI and Vercel.
- No open exceptions, no pauses, 1 push subscription.

## Broken or waiting
- **Merged Nov 30, 7:45 PM PST, [PR #161](https://github.com/to64time/fantasy-autopilot/pull/161) (CI green; Session 4u):**
  - **The regular season ends Wed Feb 10 2027 (period 62), not Apr 11.** Fantrax's rules page starts the playoffs in
    period 63 (Feb 11) for 30 periods; the standings count 82 games to period 62 (periods 2-21 were doubleheaders).
    Kyle: "Plan for Feb 10": the calendar's `regular-season-ends` and `waiver-pull-forward-deadline` moved to Feb 10
    (provision `schedule`). PR #158 had put the pull-forward deadline at Apr 11.
  - **The finish odds and lottery chances** (`docs/NBA-FINISH-ODDS.md`, model `nba-finish-v1`): every team's chance of a
    top-6 seed, the play-in, 3 lottery balls, a bottom-3 record, the #1 pick and each pick 1-16, from 20,000 played-out
    seasons, nightly in the league sweep (no extra Browserless); the **Odds** tab and three tiles on `/app/hawks`.
    Study FO-1 (pre-registered) picked B1, but its score target double-counted the doubleheaders; FO-1b (the corrected
    target, said up front as written after FO-1) picked **M2, the rosters × each manager's habit**: Brier 0.2147 vs the
    season rate's 0.2299 (90% −0.024 to −0.006). On the Nov 30 read: Hawks 13-30 → about 25 wins; play-in 13%, 3 balls
    81%, bottom 3 7%, #1 pick 7.6%; Cleveland's first (Kyle's) bottom 3 96%; OKC's first (Indiana holds it) bottom 3 62%.
  - New provision `lottery-draw` (ask-commissioner): how many picks the draw decides; P(#1) = balls ÷ 37 needs nothing more.
- **Merged Nov 30, PRs #163 (9:06 PM PST) and #165 (9:40 PM PST), CI green:** the lottery effect in every Hawks trade
  grade (the Trades page replays the season with and without the trade, beside the verdict) and in every offer alert
  (version 1 of the offer, last night's finish odds; `docs/SLACK-INTEL.md` → Trade offers). Both need a
  nightly snapshot with `inputs`, so after the deploy and one sweep. The offer reader itself (Nov 25) is not live yet:
  production's talk holds no offers, Gino's DM of Nov 30 included.
- **Merged Nov 30, PR #166:** this session's dates corrected (it had written the UTC date, Dec 1). **Built after it, on
  `claude/peaceful-ritchie-kosugu`:** the lottery effect on every nightly idea (League tab and Brainstorm, one line each;
  `ideaLotteries`, 2,000 seasons each, a 60 s budget; 73 ideas took 33 s on the Nov 30 data); the sweep's limit is 10
  minutes.
- **Merged, not deployed:** PRs #145-#165 (#150 expiry, #151 crosswalk, #152 `nba-daily-v1.5`, #153 audit leftovers,
  #155 the Windows deploy fix, #156 waiver table + fees + Trigger.dev 4.8.10, #157 trade-block sells, #158 Contracts tab, #161 finish odds, #163 and #165 the lottery effect).
  Migrations 0011 and 0012 not applied. The Windows fix is proven only when a deploy log says "[repo-files] copied N files".
- Still open, needing a capture from Kyle's PC: BUG-110 (a Yahoo trade offer's page), seven skipped Yahoo real-page tests.

## Waiting on Kyle
- **The usage cut's Vercel half, checked Mon Nov 30 about 9 PM PST** (Session 4y, a cloud chat linked to his PC, the
  app's built-in browser). Done: `d6c3092`'s build log says "[web] files the site is built from changed since 0375644:
  build"; "Ignored Build Step" holds "Automatic" (marked Overridden: `vercel.json` wins) and "Skip deployments when
  there are no changes to the root directory or its dependencies" was already on; GitHub's "Automatically delete head
  branches" is on. November on Vercel: no limit was over; the nearest was builds in a day, about 90 on Nov 23 against
  100 deployments a day (this project: 298 of the account's 541 builds). **Left for Kyle:** `git pull` in
  `$HOME\fantasy-autopilot` (on `main`, 29 behind, untracked `_to_delete/` and `restart-loop.cmd`; the chat's shell
  could not pull it safely). The site is `fantasy-autopilot-nine.vercel.app` (it loaded to the site-password page: that
  browser is not signed in); `fantasy-autopilot.vercel.app` is somebody else's site.
- Actions → **Deploy jobs** and **Set up database** (0011, 0012): a chat with his computer attached does both and checks them.
- **A question for Joey, drafted, for Kyle to post when he chooses:** "Two quick ones: (1) Fantrax has the regular
  season ending Wed Feb 10 (period 62, game 82) and the playoffs Feb 11 to Apr 11. So the waiver pull-forward
  deadline, the end of the regular season, is Feb 10? (2) For the 2027 lottery, is every pick 1-16 drawn by the
  balls, or only the first few, with the rest by record?"
- **Indiana's offer for Poole** (Gino, Nov 30): Ayton's expiring and two seconds (2029+). Graded Nov 30 evening with the
  finish odds: counter with OKC's 2027 first, settle at Indiana's 2028 first, seconds only near Dec 31 (trading Poole leaves
  the Hawks' own pick flat: bottom 3 6.7% → 19.1%, play-in 12.8% → 2.9%, #1 7.6% → 7.5%). **Kyle: "no dont send it to
  gino"**: no DM to Gino from a chat. No replies under the #tradeblock post yet.
- **The plan by player** (Nov 30 advice, not decided): hold Peterson, Essengue, Ejiofor; Achiuwa only for a first; sell
  by Dec 31 Thybulle, Poole, Kuzma, Jackson; Trent as filler; let Bogdanovic, Williams, Topic, Anthony expire. Thomas:
  keep until summer 2027, then waive with the pull into 2027-28 (now the in-season pull's last day is Feb 10).
- **League fees** unpaid on FODS (about $42); an unpaid roster scores no points (CBA Pg. 2).
- The three commissioner questions stay open, no DM to Memphis (trade deadline date, dead money in next season's
  totals, two-ways toward the 15).

## Next
1. After the deploy: no `ENOENT`, "[repo-files] copied N files", `nba-daily-v1.5` in the next plan, 13 migrations; the
   first `hawks-finish-odds` snapshot (the sweep's text ends "finish odds (N periods left) ..."), the Odds tab filled.
2. **FO-1c after Dec 15 (pre-registered):** export the nightly `hawks-league` standings and values since Oct 28 to
   `data/raw/hawks/` (the SQL is in `docs/NBA-FINISH-ODDS.md` → FO-1c), `pnpm backtest:nba:fo1 --study fo1c --record`;
   M2 stays only if it beats B1 on periods 24-31. Then: read Fantrax's schedule (who plays whom) to replace the random
   pairings (a capture first).
3. After Apr 20 2027: the holdout runs, once each (`pnpm backtest:nba:d1|d4|f1 --final-holdout`).
- Cloud sessions run on the **`fantasy-autopilot` environment** (Node's fetch needs `NODE_USE_ENV_PROXY=1`).
