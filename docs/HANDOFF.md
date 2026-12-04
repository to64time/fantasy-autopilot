# Handoff — Thu Dec 3, 2026, about 5:45 PM PST (Session 5d: build E and every DM read live; build D, the buyer screen, in review)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md` (4u-5d; Session 5b has every grade with its numbers). Decisions: `docs/DECISIONS.md`.

**DMs read through: Thu Dec 3, 5:35 PM PST** (nothing from anyone after Noah's and Sam's 4:06 PM posts; Kyle's 5:13 PM
reply to Noah is his own). Every chat on this repo starts by reading the DMs after this time and giving each
conversation the GM's full read, then moves this line (CLAUDE.md → The front office; the query in
`docs/SLACK-INTEL.md` → Every DM).

## Live now
- **Every DM read and analyzed** (PR #182, main `7cad8e2`, Deploy jobs done 5:30 PM PST): every new DM pushes with the
  system's read (kind `hawks-dm`, at most 5 a read; acks alone never), a DM offer pushes even when answered. First
  hourly read on it about 5:42 PM PST.
- **Build E, the open offers list** (PR #181): a row per Slack trade conversation at the top of the Hawks Trades page
  (whose move, conflicts, Done / Dead / Reopen, 7 quiet days close it), a push when a team answers an offer whose
  player is offered elsewhere.
- HypeSeason (Yahoo): every lineup waits for Kyle's Approve; the PC executor loops (lease `pc:DESKTOP-L652VNE:30596`).
  Hawks (Fantrax): lineups on `auto`. Builds A and C live since 5c, not yet looked at in a browser.
- Payroll **$201,578,270, $1.15M over the tax line** (fee $47.45); 14 of 15.

## Broken or waiting
- **Build D, the buyer screen** (Kyle: "D: buyer screen", "Trades page section", "Picks first", "Sell list, nightly",
  "Page only") is on branch `claude/modest-hopper-a5mdui`, its PR in review: every team for each player on the sell
  list, from the nightly brainstorm, a Buyers section on the Trades page. After CI: merge, Deploy jobs (the worker
  builds it), and the site deploys itself; the section shows after the next nightly league sweep.
- **Trade deadline Jan 15** (commissioner, Dec 1); Fantrax's settings said Dec 31: a trade after it may need Memphis.
  **Jan 1: last day to extend a final-year contract (Kuzma)** and two-way announcements. Nothing else within 14 days.
- GitHub delivered PR #181's CI events late and out of order (the draft's skipped run cancelled the real one); waiting
  a minute before marking ready avoided it on #182.
- Open on purpose: kicker / QB play-rate study, ideas-search CPU, query bounds, NBA max ages, unused ingest sources;
  #174's, A's, C's, E's and D's site changes not checked in a browser. Yahoo: BUG-110 and seven skipped real-page tests
  need a capture from Kyle's PC. Kyle's own offers are read from one-to-one DMs only.

## Waiting on Kyle (sent only on his say-so; nothing posted on WordPress)
- **Thybulle** (sell by Jan 15 for a 2nd), four offers out: Keith (CHA, no reply), Mikey (BOS, no reply), Mike (NOP:
  "Ill think about it"), Sam (DEN: wants the bigger Thybulle + Kuzma deal, needs extension numbers). If two say yes,
  Kyle takes one and backs out of the others.
- **Kuzma:** Billy (3:50 PM): "I'll look at Kuzma"; Sam can talk extension with him (Kyle told him at 3:51 PM).
  **Dallas (Noah):** Kyle answered at 5:13 PM PST: "nothing really jumps out im looking for draft capital so if you want
  to send me something ill look at it". Noah's next DM gets the full read. If Noah offers Ausar Thompson: Ausar + Huerter
  + the DEN 2030 1st is +3.36 after salary (about $10.8M of Kuzma kept), +0.30 without the 1st. Phoenix (Hart + Wells +
  2030 1st, +5.5) stays the screen's best.
- **Achiuwa:** the Knicks passed (mark their row Dead on the Trades page); the Lakers' Mykhailiuk + Jordan + Reese
  waits (+4.8 after salary, needs at least $4.9M kept).
- **Commissioner questions, no DM yet:** dead money in next season's totals; two-ways toward the 15; `withheld-salary`;
  `buyouts` (disputed: CBA Pg. 10 against Billy). The question to Joey drafted, not posted. League fees unpaid on FODS
  (about $42).

## Next
1. Build D's PR: CI, merge, Deploy jobs; after tonight's sweep, the Trades page's Buyers section for Kuzma and Thybulle
   (and that the hourly Slack read stored `sent` / `offerThreads` and a new DM brings a `hawks-dm` push).
2. Billy's Kuzma numbers, once he answers: `leagues/hawks/front-office.json` `quotes`, deploy, re-grade Sam's bigger
   version and Dallas's; read tonight's `hawks-league` `resign.note` (build C's first sweep).
3. The trade answers (Keith, Mikey, Mike, Sam, Noah, the Lakers), each read at the start of the next chat. FO-1c after
   Dec 15; builds B and F when Kyle picks.
- Cloud sessions run on the **`fantasy-autopilot` environment** (Node's fetch needs `NODE_USE_ENV_PROXY=1`).
