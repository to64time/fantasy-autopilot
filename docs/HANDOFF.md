# Handoff — Mon Nov 30, 2026, 6:55 PM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t). Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **The worker runs `20261123.1` (`8a25430`, deployed Nov 22), rolled back to at 3:05 PM PST Nov 30** after a Windows
  deploy left the bundled files out. **Nothing merged since Nov 22 runs in the jobs: PRs #145-#158.**
- **The site (Vercel) runs `main` at `d7688cf` (PR #158)**: the Cap tab's waiver table and unpaid-fees tag, the
  Brainstorm's keep-half line, the new **Contracts tab**. Their data comes from the worker, so the waiver table, the
  keep-half line and the Contracts tab stay empty or old until the worker deploy and the next nightly sweep.
- HypeSeason (Yahoo): every lineup waits for Kyle's Approve; the PC executor loops. Hawks (Fantrax): lineups on `auto`,
  a confirmed save each morning Nov 27-30. Slack read hourly. No open exceptions, no pauses.
- The league contract review (a page, Session 4t): https://claude.ai/artifact/BiAnm8x2eXxxPBJY9fjSzk

## Broken or waiting
- **The worker deploy.** PR #155's Windows-safe `repoFiles` is not yet proven on a real build: deploy from Actions;
  its log must say "[repo-files] copied N files". `trigger.dev` / `@trigger.dev/*` are now 4.8.10 (PR #156), also
  unproven on a real build.
- **Migrations 0011 and 0012 are not applied** (11 of 13); the code does not depend on them.
- The Oct 23 Hawks row (`7485b7a6`) stays `awaiting_approval` until #150 is live and a 6 AM `hawks-grade` runs.
- Needing a capture from Kyle's PC: BUG-110 (a Yahoo trade offer's page) and seven skipped Yahoo real-page tests.

## Waiting on Kyle
- **Actions → Deploy jobs on `main`, then Set up database** (0011, 0012). A chat with his computer attached does both.
- **League fees:** FODS shows "need billing: yes", paid up to $164.96M of a $199.4M payroll (about $42 by the fee
  bands). An unpaid roster scores no points (CBA Pg. 4).
- **The trade block** (posted as Kyle in #tradeblock, Nov 30): ten vets for draft capital, up to 50% of this season's
  salary kept. **Indiana (Gino) offered Ayton's expiring $30.0M + two 2nds for Poole** (DM, 4:43 PM); Kyle answered he
  would see what interest there is. The front office's view: Indiana's 2nds can only be 2029 or later; ask for the
  2027 1st (OKC, 12-31) or Indiana's 2028 1st first; no retention on this one (it would put the Hawks over apron #1).
  Nothing is sent to Gino from a chat unless Kyle says so.
- **The player plan** (Session 4t, not decided): hold Peterson, Essengue, Ejiofor; Achiuwa only for a first; sell
  Thybulle now, Poole, Kuzma and Jackson by Dec 31 for picks; Trent as salary filler; Bogdanovic, Williams, Topic,
  Anthony expire; the three G-Leaguers stay.
- **Cam Thomas** (waiver ruling, Joey Nov 30, provision `waivers-dead-money`): a plain waiver keeps the whole contract;
  later seasons may be pulled into the current one until the end of the regular season (Apr 11 2027,
  `waiver-pull-forward-deadline`), into the new season when waived in the offseason; stretches are even; dead money
  cannot be traded. Recommended: keep him to summer 2027, then waive with the pull-forward ($51.75M on 2027-28, under
  the cap, no fees; 2028-29 clean). Waiving this season is free only if $51.75M of salary leaves in trades first (two
  teams are under the cap). Kyle has not decided.
- **Three commissioner questions stay unasked** (Kyle: "dont dm memphis"): Dec 31 or Jan 15 for the trade deadline;
  dead money and Topic's hold in next season's totals; two-ways toward the 15-man roster.

## Next
1. After the deploy: no `ENOENT`, the "[repo-files]" line in the log, the next Hawks plan says `nba-daily-v1.5`, the
   Oct 23 row `expired` after the 6 AM `hawks-grade`, 13 drizzle migrations; the morning after, the Contracts tab and
   the Brainstorm's trade-block sells and keep-half lines are filled in.
2. Grade every offer on the trade block through the front office before Kyle answers; the trade deadline is Dec 31.
3. After Apr 20 2027: the holdout runs, once each (`pnpm backtest:nba:d1|d4|f1 --final-holdout`).
- Cloud sessions run on the **`fantasy-autopilot` environment**; Node's fetch needs `NODE_USE_ENV_PROXY=1`.
