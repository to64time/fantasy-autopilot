# Handoff — Tue Dec 1, 2026 (after Session 4t's three PRs)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md`. Kyle's decisions: `docs/DECISIONS.md`.

## Live now
- **The worker runs `20261123.1` (`8a25430`, deployed Nov 22, 6:34 PM PST), rolled back to at 3:05 PM PST Nov 30.**
  Trigger.dev lists no deploy between Nov 22 and Nov 30, so PRs #145-#153 are all merged and not live (Session 4q's
  "runs `main` as of #149" was read from data and was wrong). The 3 PM Hawks plan, replayed on `20261123.1`, completed:
  `nba-daily-v1.4`, no moves.
- HypeSeason (Yahoo): every lineup waits for Kyle's Approve; the PC executor loops, the cloud session was re-sealed
  Nov 29. Hawks (Fantrax): lineups on `auto`, a confirmed save each morning Nov 27-30. Slack read hourly.
- **The rookie options are made** (Nov 25): Topic's 2027-28 option declined, Essengue's exercised.
- **Vercel has `SLACK_CHANNEL`** (Production, the member id on Trigger.dev), added Nov 30; it takes effect at the next
  production deploy of the site (any merge to `main`; a manual Redeploy asks Kyle for an emailed code).
- **The league contract review** (Session 4t, Kyle: "review every single contract ... then a in depth break down of every
  player on my roaster"): https://claude.ai/artifact/BiAnm8x2eXxxPBJY9fjSzk — all 558 contracts graded at the going
  rate, the Hawks' 17 players with each deal's length. A page only; nothing in the repo or the database changed.
- No open exceptions, no pauses, 1 push subscription. The PC's checkout is `main` at `db5fab8` (PR #153).

## Broken or waiting
- **A deploy from Kyle's Windows PC left the bundled files out** (`20261130.1`, 2:52 PM PST, rolled back 3:05 PM:
  `ENOENT /app/leagues/hawks/ruleset.v1.json`). Cause: Trigger.dev's `additionalFiles` (4.7.3, still in 4.8.10) strips
  `../..` by splitting on "/", so on Windows every file landed two directories above the bundle. **Fixed in PR #155**
  (merged, Session 4s): our own `repoFiles` extension (`apps/worker/src/lib/repo-files.ts`),
  Windows-safe, failing the build when a group copies nothing. Not yet proven on a real build (the cloud cannot log in to
  Trigger.dev): the next deploy's log must say "[repo-files] copied N files". Until then, deploy from Actions.
- **Merged Nov 30 evening, PR #156 (CI green, the first run since the minutes reset), not deployed to the worker:**
  the Cap tab's "If you waive him" table and unpaid-fees tag (`@fa/rules` `waiver.ts`; the table shows once a salary read
  stores the ruleset with `waivers-dead-money`, so after the worker deploy and one read), the calendar's rookie-option
  entry, `trigger.dev` / `@trigger.dev/*` 4.8.10 (not proven on a real build: the next Actions deploy is the proof).
- **Merged Nov 30 evening, PR #157 (CI green):** the Brainstorm sells Kyle's whole trade block (Thybulle, Jackson,
  Trent, Achiuwa added to `trades.sell.names`) and each sell idea says what keeping half does for the buyer
  (`keepHalf`, facts only); `withheld-salary` records the league's practice. Needs the worker deploy.
- **PR #158, open, its second CI run in progress (merge when green):** the Contracts tab, every contract in the league graded nightly
  (`@fa/planner` `league-contracts.ts`, snapshot `hawks-league-contracts`; it fills after the worker deploy and one
  nightly sweep); a two-way's cap-hold year counts in a cap table's Year Total (30 of 30 tables check out on the Nov 21
  read, Brooklyn was the one failing); the waiver follow-up ruling and its Apr 11 deadline.
- **Merged, not deployed: PRs #145-#153** (and #155-#157 above) (#150 the Hawks' finished days' open rows expire; #151 the NFL crosswalk; #152
  BUG-120, `nba-daily-v1.5`; #153 the Nov 24 audit's leftovers, `docs/ARCHITECTURE.md` → "leftovers").
- **Migrations 0011 and 0012 are not applied** (11 of 13; `actions` has `actions_immutable_core` and
  `actions_no_delete` only); the code does not depend on them.
- The Oct 23 Hawks row (`7485b7a6`) is still `awaiting_approval` until #150 is live and a 6 AM `hawks-grade` runs.
- Still open, needing a capture from Kyle's PC: BUG-110 (a Yahoo trade offer's page) and the seven skipped real-page
  tests in `packages/connectors/yahoo/test/real-page.test.ts`.

## Waiting on Kyle
- **Dec 1 or later** (Actions minutes are back): Actions → **Deploy jobs** on `main`, then Actions → **Set up
  database** (0011, 0012). A chat with his computer attached does both and checks them.
- **The trade block is posted** (Nov 30, as Kyle, #tradeblock): ten vets for draft capital, up to 50% of this season's
  salary retained (year 1 only, CBA Pg. 5), Achiuwa on it by his call. Offers and DMs come in through the hourly Slack
  read; grade each through the front office before he answers.
- **Indiana's offer for Poole** (Gino, DM, Nov 30, 4:43 PM PST): Ayton's expiring contract and two seconds (2029 or
  later). Kyle answered that he would see what interest there is; nothing was sent from a chat. The front office's
  advice: ask for OKC's 2027 first (Indiana holds it; OKC was 12-31) or Indiana's own 2028 first before taking seconds.
  No replies under the #tradeblock post yet.
- **The plan by player** (advice of Nov 30, Kyle has not decided): hold Peterson, Essengue, Ejiofor; Achiuwa only for a
  first; sell by Dec 31 Thybulle (now, at his peak), Poole, Kuzma, Jackson (for any pick); Trent as salary filler; let
  Bogdanovic, Williams, Topic and Anthony expire; the three stashes stay in the G-League.
- **The waiver rule, both answers** (assistant commissioner Joey, Washington, Nov 30, 5:13 and 6:18 PM PST; provision
  `waivers-dead-money`): a plain waiver keeps the whole contract as dead money; later seasons can be pulled into this
  one until the regular season ends (Apr 11 2027, calendar `waiver-pull-forward-deadline`); an offseason waiver pulls
  into the new season; a stretch is spread evenly; no limit on players; dead money cannot be traded. For Thomas, the
  advice: keep him until summer 2027, then waive with the pull ($51.75M on 2027-28, about $123.8M guaranteed, under
  the cap, no fees, 2028-29 clean). Waiving this season is free of fees only once $51.75M of salary has left in
  trades (with none shed: payroll $251.2M, apron #2, about $248 more in fees).
- **League fees:** FODS shows the Hawks' fees unpaid (about $42 by the Cap tab's count); an unpaid roster scores no
  points (CBA Pg. 2).
- **The three commissioner questions stay open, and no DM goes to Memphis** (Kyle, Nov 30: "dont dm memphis"; the
  draft is in Session 4r's chat only): Dec 31 or Jan 15 for the trade deadline; dead money and Topic's cap hold in
  next season's totals; whether two-way contracts count toward the 15-man roster (provision `two-ways-main-roster`).

## Next
1. After the Linux deploy: the version on Trigger.dev, no `ENOENT`; the next Hawks plan says `projection
   nba-daily-v1.5`; the Oct 23 row `expired` after the next 6 AM PT `hawks-grade`; no new open exceptions; drizzle has
   13 migrations and the lifecycle triggers are on `actions`.
2. The deploy's log shows "[repo-files] copied N files" (the Windows fix proven), on CLI 4.8.10; then one salary read
   and one nightly sweep, so the Cap tab's waiver table and the Contracts tab fill.
3. After Apr 20 2027: the holdout runs, once each (`pnpm
   backtest:nba:d1|d4|f1 --final-holdout`).
- This repo's cloud sessions run on the **`fantasy-autopilot` environment** (package registries, MCP servers,
  en.wikipedia.org, ESPN's two API hosts and GitHub release downloads for nflverse / sportsdataverse; Node's fetch
  needs `NODE_USE_ENV_PROXY=1`).
