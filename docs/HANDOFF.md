# Handoff — Thu Dec 3, 2026, about 9:15 PM PST (Session 5d: builds E, D, B, "offers close themselves", the fee after a trade and the payroll fix; Thybulle to Boston, Kyle says done)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md` (4u-5d; Session 5b has every grade with its numbers). Decisions: `docs/DECISIONS.md`.

**DMs read through: Thu Dec 3, 7:42 PM PST** (read at 8:10 PM: Boston's Mikey "Just accepted on both", the site and
Fantrax, at 7:14 PM after Kyle fixed the Fantrax offer at 7:08 PM; Sam's "Lonzo?!?!" at 7:41 PM, Kyle's "Ya might give
him the max this offseason" and "Wanted a expiring" at 7:42 PM; nothing after). Every chat on this repo starts by reading
the DMs after this time and giving each conversation the GM's full read, then moves this line (CLAUDE.md → The front
office; the query in `docs/SLACK-INTEL.md` → Every DM).

## Live now
- **The payroll on FODS's count** (Kyle: "Payroll fix"; PR of 9:15 PM): the Cap tab, the trade checker, the app and
  the nightly books count $201,578,270 (FODS's space to the lines, the League Index's figure), not My Team's 15-man
  total ($204,908,100, now a note under the payroll): apron #1 room reads $7.4M on Wed's read, not $4.1M.
- **The fee after a trade** (Kyle: "Trade + FODS", "Push + 12h-left nudge"; provision `fee-increase-payment`; PR #190,
  deployed 8:43 PM): his trade in #woj-bombs puts the fee it adds on his to-do with one push and the
  48-hour deadline (CBA Pg. 6 (B)), a nudge 12 hours before; FODS's read confirms it paid or catches a rise with no
  trade behind it. Checked on the real Dec 2 trades: FODS's count chained through Poole (-$9,187) and Jackson
  (+$2,140,700) lands on FODS's own $201,578,270.
- **Offers that close themselves** (PR #189, deployed 8:24 PM): each new #woj-bombs trade closes the open offers it
  settles at the hourly read; a push only for another team's trade; Reopen sticks. Its first read (8:42 PM) closed
  Indiana's row (Vanderbilt for Kuzma) Dead with the trade in its note, no push, as the dry run said.
- **Build B, the same-day refresh**; **build D, the buyer screen** (after tonight's sweep, about 11:40 PM PST); **every
  DM read**; **build E, the open offers list**; builds A and C. HypeSeason (Yahoo): every lineup waits for Kyle's
  Approve; the PC executor loops. Hawks (Fantrax): lineups on `auto`.
- Payroll on FODS's count **$201,578,270** (Wed read); after Boston **$202,578,270** expected: $2.15M over the tax
  line, **$6,436,730 under apron #1**. FODS shows paid up to the soft cap ($164.961M, Need Billing YES since Oct 20):
  about **$47.45 unpaid now, $50.75 after Boston**, on the system's per-tier reading.

## Broken or waiting
- **Trade deadline Jan 15** (commissioner, Dec 1); Fantrax's settings said Dec 31: a trade after it may need Memphis.
  **Jan 1: last day to extend a final-year contract (Kuzma)** and two-way announcements. Nothing else within 14 days.
- Open on purpose: kicker / QB play-rate study, ideas-search CPU, query bounds, NBA max ages, unused ingest sources;
  the site changes of #174, A-E, #189, the fee build and the payroll fix not checked in a browser. Yahoo: BUG-110 and
  seven skipped real-page tests need a capture from Kyle's PC. Kyle's own offers are read from one-to-one DMs only.

## Waiting on Kyle (sent only on his say-so; nothing posted on WordPress)
- **League fees:** the Jackson trade (Wed 11:00 PM) adds about **$5.71, due by about Fri Dec 4, 11:00 PM PST**
  (48 hours); Boston's adds about $3.30 once it posts in the feed. An unpaid roster scores no points (Pg. 3-4).
- **Thybulle to Boston** for Lonzo Ball ($10.0M, expiring) + Boston's 2030 2nd: Mikey accepted on the site and
  Fantrax (7:14 PM), Kyle "it went thru" (7:21 PM), **not yet read by the system**. Lonzo's $10M is a cap hold next
  summer until renounced on WordPress. CHA, DEN, NOP rows Dead, Boston's Done.
- **Zuby (NOP, Mike):** hold; a first + a second only with the HOU 2028 first. **Kuzma:** Billy "I'll look at Kuzma";
  Dallas asked for draft capital. Phoenix (Hart + Wells + 2030 1st, +5.5) stays the screen's best. **Achiuwa:** the
  Knicks passed (row Dead, 8:37 PM, Kyle "mark the knicks dead"); the Lakers' offer waits (+4.8 after salary).
- **Commissioner questions, no DM yet:** dead money in next season's totals; two-ways toward the 15; `withheld-salary`;
  `buyouts` and `tpmle-length` (disputed); `tax-method`; when the 48 hours start (the feed post is used).

## Next
1. The 9:42 PM hourly read (the first on #190) should put the Jackson fee on the to-do and push once; the Fri ~11 AM
   PST read nudges if still open. Tonight's runs (salaries 10:40 PM, sweep about 11:40 PM): Boston confirmed (Thybulle
   gone, Lonzo on the roster), the Buyers section, the fee check on the new read.
2. Boston's trade in the feed (not there at the 8:42 PM read): its fee (about $3.30) on the to-do within the hour.
3. The trade answers (Keith, Sam, Noah, the Lakers) at the next chat's DM read; FO-1c after Dec 15; build F (summer
   2027) when Kyle picks.
- Cloud sessions run on the **`fantasy-autopilot` environment** (Node's fetch needs `NODE_USE_ENV_PROXY=1`).
