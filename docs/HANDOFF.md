# Handoff — Thu Dec 24, 2026, about 11 AM PST

One page, rewritten at every milestone (CLAUDE.md → Conventions). How each piece works is in its own doc; how we got
here is in `docs/history/` (the long handoff this replaced: `docs/history/handoff-2026-12-22.md`).

**DMs read through: Thu Dec 24, 7:48 AM PST** (the daily GM session's newest read). Start from the newest `gm-session`
snapshot's `session.readThrough` when it is later (`docs/GM-SESSION.md` → step 1).

## Live now
- **Jobs:** Trigger.dev production 20261224.1 from main `80b4735` (PR 301 on top of every audit batch, PRs 291 to 298),
  deployed from Kyle's PC Dec 24, 10:20 AM PST. The one before it: main `3fba538`, Dec 23, 11:28 AM PST.
- **Database:** migrations through 0023 (0022: a move can only be created as proposed; 0023: Undo a Done for 24 hours).
- **The first full morning on the audit's fixes (Dec 24) was clean:** the 4 AM planner, the Hawks' 9 AM plan, the baseball desk,
  moves and news all left their heartbeat; Browserless is counted; FODS reads work again.
- **Site:** builds itself from `main`. **PC:** the Yahoo loop runs `3fba538`; it was off from Dec 23, 11:12 PM until
  about 9:47 AM PST Dec 24 (the new "loop is not running" notice told Kyle) and passes again.
- **The Dec 22 audit** (`AUDIT.md`, 114 findings, its "Fix status" table is the source of truth): every batch is merged
  (PRs 291 to 297); what is left waits on Kyle's answers or on real site data.
- **HypeSeason** is in its playoffs: lineups on Approve. Kyle, Dec 23: "dont worry about hype season": no new fixes there.
- **Hawks:** lineups on auto, tanking on purpose; G League and pickups on Approve; the trade push for Kuzma and the block
  runs to **Jan 15** (`docs/DEADLINE-PLAN.md`); pitches wait on his tap.
- **The baseball model:** batches 1 and 2 are merged (PRs 300 and 302, his cards "Merge it, keep the bid list" and "Merge,
  on for Opening Day"; `docs/BASEBALL-MODEL-V4.md`, `-V5.md`) and live for every `fa-mlb` run. Batch 2's worker part
  rides the next jobs deploy; nothing in it acts before Mar 17 2027.
- **Gwinnett:** the desk, bids, bid watch, rivals, money, news, draft board and trade agent run each morning
  (`docs/BASEBALL-*.md`); bids up to the $274M ceiling, each on his Approve. The money plan on the new model (PR 303,
  his card "Merge now": Marte's extension off, Holliday about $14.4M from 2030) is merged and shows after the next deploy.

## Broken or waiting
- **No Gwinnett bid was proposed on Dec 23 and 24:** FODS changed its empty pending-bids page and its name search found none
  of the 11 targets. Fixed in PR 301, live since Dec 24, 10:20 AM PST; the plan of Dec 25 (about 9 AM PST) should show Sale
  and Bohm for his Approve and close the `baseball-market-unread` notice.
- **The Hawks' Pick Ledger read has failed since Tue Dec 22, 6:43 PM PST** (FODS reworded a protected pick's terms). Fixed
  in PR 299, tested on the real page; needs Kyle's merge and a jobs deploy. The last good read (Dec 21, 11:39 PM) counts
  for 72 hours; from then until the deploy, swap and protected-pick ideas stop and a pick already tied up in another deal
  can be suggested as if it were free.
- **The site's own "jobs have stopped" push is off** until `CRON_SECRET` is on Vercel (SETUP §18); the chip on each page
  works without it.
- **Deploys go from Kyle's PC** until GitHub's Actions minutes reset on Jan 1 (SETUP §2; `C:\Users\Stack\fa-deploy`).
- **Never run against Trigger.dev yet:** the 4 AM planner's restart and the run expiry (audit R-04, R-21).
- **ATMFL's three Yahoo scheduled tasks are paused** (they set lineups outside the ledger); resume only on his word.
- **Hawks market values** (MV-c): tested, not used; score it when 10 more trades are in the feed
  (`docs/NBA-MARKET-VALUES.md`).
- Yahoo's trade pages are refused until real pages are captured (next season).

## Waiting on Kyle
- PR 299 (the Pick Ledger fix and these docs): his merge, then a jobs deploy (it carries PR 302's worker part and PR
  303's money plan too).
- `CRON_SECRET` on Vercel: he pastes the value himself.
- The audit's open Hawks and Gwinnett questions (`AUDIT.md` → section 5).
- PR 306 (Approve asks "Yes, send it" on messages, bids, offers and drops, audit U-09, his card "Add a second tap"):
  his merge, then the same jobs deploy.
- PR 305 (Reject on a Gwinnett bid means "not at this price", audit U-07): his merge, then the same jobs deploy.
- PR 304 (the deadline plan's dynasty file, its price and the values file on the Dec 24 model, $157,683 a point; the
  same buy and sell): his merge, then the same jobs deploy.
- PR 289 (his Dec 31 extension call, "extend nobody") and Dependabot's PR 283: his merge.
- Gwinnett: accept the baseball ruleset; Justin's answers (18 questions sent Dec 21), and with them the release of
  Woodruff, Cortes and Winker.
- Hawks: Ben Simmons' disabled player exception ($2.695M, his request to Memphis, until Jan 15).

## Next
1. Dec 25, about 9:30 AM PST: `baseball-moves-plan` has bids. After PR 299's deploy: `fods-pick-ledger` has a `page`.
2. The Jan 15 deadline: the Hawks' pitches and answers. Dec 31: the last day for extensions.
3. The Gwinnett offer sheet stops Jan 12: rerun `fa-mlb trades --today --offers` before then and deploy it.
4. Mar 18 2027, the spring model's first day: rebuild the day rates (`fa-mlb values`, then `pnpm baseball:rates`, the 17
   pinned tests moved) and deploy before Mar 24; `inSeason.on` is already true and acts from Mar 25.
