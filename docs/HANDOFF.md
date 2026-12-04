# Handoff — Thu Dec 3, 2026, about 8:25 PM PST (Session 5d: builds E, D, B and "offers close themselves" live; Thybulle to Boston, Kyle says done)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md` (4u-5d; Session 5b has every grade with its numbers). Decisions: `docs/DECISIONS.md`.

**DMs read through: Thu Dec 3, 7:42 PM PST** (read at 8:10 PM: Boston's Mikey "Just accepted on both", the site and
Fantrax, at 7:14 PM after Kyle fixed the Fantrax offer at 7:08 PM; Sam's "Lonzo?!?!" at 7:41 PM, Kyle's "Ya might give
him the max this offseason" and "Wanted a expiring" at 7:42 PM; nothing after). Every chat on this repo starts by reading
the DMs after this time and giving each conversation the GM's full read, then moves this line (CLAUDE.md → The front
office; the query in `docs/SLACK-INTEL.md` → Every DM).

## Live now
- **Offers that close themselves** (Kyle: "Mine + others' trades", "Push if not my trade"; `docs/SLACK-INTEL.md`): at
  each hourly Slack read, each new #woj-bombs trade closes the open offers it settles, once: his trade's partner Done,
  any other row naming a player who moved Dead, actor `auto:feed-trade` with the trade in the note; a push only when
  another team's trade did it; Reopen sticks. The dry run on the 7:42 PM data: the first read after the deploy marks
  Indiana's row (Vanderbilt for Kuzma) Dead, no push; nothing else.
- **Build B, the same-day refresh** (PR #184): the Trades page's Refresh button; the hourly read starts one for a feed
  trade (two a day). Its first read at 7:42 PM marked the feed's five trades seen. Kyle's Refresh tap about 7:25 PM
  reached no database row (no request, no site error): not run.
- **Build D, the buyer screen** (PR #183): shows after tonight's sweep (about 11:40 PM PST). **Every DM read** (PR
  #182). **Build E, the open offers list** (PR #181), builds A and C. HypeSeason (Yahoo): every lineup waits for Kyle's
  Approve; the PC executor loops. Hawks (Fantrax): lineups on `auto`.
- Payroll **$201,578,270** at FODS's Wed read; after Boston **$202,578,270** expected: $2.15M over the tax line,
  **$6,436,730 under apron #1**, fee about $50.75 on the system's reading. In the tax it costs money, not moves.

## Broken or waiting
- **Trade deadline Jan 15** (commissioner, Dec 1); Fantrax's settings said Dec 31: a trade after it may need Memphis.
  **Jan 1: last day to extend a final-year contract (Kuzma)** and two-way announcements. Nothing else within 14 days.
- Open on purpose: kicker / QB play-rate study, ideas-search CPU, query bounds, NBA max ages, unused ingest sources;
  the site changes of #174, A-E and this build not checked in a browser. Yahoo: BUG-110 and seven skipped real-page
  tests need a capture from Kyle's PC. Kyle's own offers are read from one-to-one DMs only.

## Waiting on Kyle (sent only on his say-so; nothing posted on WordPress)
- **Thybulle to Boston** for Lonzo Ball ($10.0M, expiring) + Boston's 2030 2nd: Mikey accepted on the site and
  Fantrax (7:14 PM), Kyle "it went thru" (7:21 PM), **not yet read by the system**. Pay the fee increase or the trade
  can be undone (Pg. 2). Lonzo's $10M is a cap hold next summer until renounced on WordPress. Keith and Sam told
  (7:16 PM); CHA, DEN, NOP rows Dead, Boston's Done.
- **League fees:** FODS says need billing, paid up to the soft cap only; an unpaid roster scores no points (Pg. 4).
- **Zuby (NOP, Mike):** Mike walked back his "1st and 2nd"; hold Zuby; a first + a second only with the HOU 2028 first.
- **Kuzma:** Billy: "I'll look at Kuzma". **Dallas (Noah):** Kyle asked for draft capital (5:13 PM). Phoenix (Hart +
  Wells + 2030 1st, +5.5) stays the screen's best.
- **Achiuwa:** the Knicks passed (their row is still open: mark it Dead); the Lakers' offer waits (+4.8 after salary).
- **Commissioner questions, no DM yet:** dead money in next season's totals; two-ways toward the 15; `withheld-salary`;
  `buyouts` and `tpmle-length` (disputed); `tax-method` ($50.75 per tier, or about $124 at the top rate, after Boston).

## Next
1. Tonight's runs (salaries 10:40 PM, sweep about 11:40 PM): the Boston trade confirmed (Thybulle gone, Lonzo on the
   roster, payroll $202,578,270), the Buyers section, `resign.note`; Billy's Kuzma numbers into `front-office.json`.
2. The first hourly read after this deploy: Indiana's row Dead with the trade in its note, `offers` on each trade of
   the `hawks-refresh` state; the next feed trade's refresh and closes.
3. The trade answers (Keith, Sam, Noah, the Lakers) at the next chat's DM read; FO-1c after Dec 15; build F (summer
   2027) when Kyle picks.
- Cloud sessions run on the **`fantasy-autopilot` environment** (Node's fetch needs `NODE_USE_ENV_PROXY=1`).
