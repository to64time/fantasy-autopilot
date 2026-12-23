# Handoff — Wed Dec 23, 2026

One page, rewritten at every milestone (CLAUDE.md → Conventions). How each piece works is in its own doc; how we got
here is in `docs/history/` (the long handoff this replaced: `docs/history/handoff-2026-12-22.md`).

**DMs read through: Tue Dec 22, 6:33 PM PST** (the daily GM session's newest read). Start from the newest `gm-session`
snapshot's `session.readThrough` when it is later (`docs/GM-SESSION.md` → step 1).

## Live now
- **Jobs:** Trigger.dev production 20261223.2, from main `e55f09f` (audit batches 1 and 4). **Main is `3fba538`:** PRs
  293 to 298 are merged but not in the jobs until one deploy from his PC.
- **Database:** migrations through 0023 (0022: a move can only be created as proposed; 0023: Undo a Done for 24 hours).
- **Site:** builds itself from `main`. **PC:** the Yahoo loop runs `e55f09f`; its restart onto `3fba538` goes with the deploy.
- **The Dec 22 audit** (`AUDIT.md`, 114 findings, its "Fix status" table is the source of truth): every batch is merged
  (PRs 291 to 297); what is left waits on Kyle's answers or on real site data.
- **HypeSeason** is in its playoffs: lineups on Approve. Kyle, Dec 23: "dont worry about hype season": no new fixes there.
- **Hawks:** lineups on auto, tanking on purpose; G League and pickups on Approve; the trade push for Kuzma and the block
  runs to **Jan 15** (`docs/DEADLINE-PLAN.md`); pitches wait on his tap.
- **Gwinnett:** the desk, bids, bid watch, rivals, money, news, draft board and trade agent run each morning
  (`docs/BASEBALL-*.md`); bids up to the $274M ceiling, each on his Approve.

## Broken or waiting
- **The site's own "jobs have stopped" push is off** until `CRON_SECRET` is on Vercel (SETUP §18); the chip on each page
  works without it.
- **Deploys go from Kyle's PC** until GitHub's Actions minutes reset on Jan 1 (SETUP §2; `C:\Users\Stack\fa-deploy`).
- **Never run against Trigger.dev yet:** the 4 AM planner's restart and the run expiry (audit R-04, R-21).
- **ATMFL's three Yahoo scheduled tasks are paused** (they set lineups outside the ledger); resume only on his word.
- **Hawks market values** (MV-c): tested, not used; score it when 10 more trades are in the feed
  (`docs/NBA-MARKET-VALUES.md`).
- Yahoo's trade pages are refused until real pages are captured (next season).

## Waiting on Kyle
- `CRON_SECRET` on Vercel: he pastes the value himself.
- The audit's open Hawks and Gwinnett questions (`AUDIT.md` → section 5); D-11 and U-09 wait on them.
- PR 289 (his Dec 31 extension call, "extend nobody") and Dependabot's PR 283: his merge.
- Gwinnett: accept the baseball ruleset; Justin's answers (18 questions sent Dec 21), and with them the release of
  Woodruff, Cortes and Winker.
- Hawks: Ben Simmons' disabled player exception ($2.695M, his request to Memphis, until Jan 15).

## Next
1. After the deploy, check the next morning's runs: the 4 AM planner, the Hawks' 9 AM plan, the baseball desk and moves,
   and the new heartbeats and Browserless count on the System page.
2. The Jan 15 deadline: the Hawks' pitches and answers. Dec 31: the last day for extensions.
3. The Gwinnett offer sheet stops Jan 12: rerun `fa-mlb trades --today --offers` before then and deploy it.
