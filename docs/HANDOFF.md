# Handoff — Thu Dec 3, 2026, about 7:25 PM PST (Session 5d: builds E, D, B live; Thybulle to Boston, Kyle says done; the luxury tax read)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md` (4u-5d; Session 5b has every grade with its numbers). Decisions: `docs/DECISIONS.md`.

**DMs read through: Thu Dec 3, 7:01 PM PST** (Boston's yes to Thybulle at 6:52-6:57 PM and Kyle's "Sent it on Fantrax
and the website" at 7:00 PM; Mike's (NOP) "Hes not even really worth a 1st and 2nd" at 6:58 PM, Kyle's "Ok" and
"Thyebulle is of the table fyi" at 7:01 PM). Every chat on this repo starts by reading the DMs after this time and giving each conversation the
GM's full read, then moves this line (CLAUDE.md → The front office; the query in `docs/SLACK-INTEL.md` → Every DM).

## Live now
- **Build B, the same-day refresh** (PR #184, main `dd8173e`, Deploy jobs done 6:48 PM PST; Kyle: "Button + auto on
  trades", "2 a day", "Only if it touches my offers"): a "Rosters and payrolls" card on the Trades page with a Refresh
  button; the hourly Slack read starts one for a #woj-bombs trade (two a day, never in the hour before the first
  tip-off, none from 10:30 PM), one more if Fantrax lags; a push only for a trade with a team he has an open offer with.
  Its first hourly read (about 7:42 PM PST) marks the feed's trades seen.
- **Build D, the buyer screen** (PR #183, main `e4e89a2`, Deploy jobs done 6:08 PM PST): a Buyers section on the Trades
  page, every team for each player on the sell list, picks first. It shows after tonight's sweep (about 11:40 PM PST).
- **Every DM read and analyzed** (PR #182): a push per conversation with the system's read (kind `hawks-dm`).
  Mike's Zuby offer came as an answer push (Thybulle offered elsewhere), as built.
- **Build E, the open offers list** (PR #181), builds A and C. HypeSeason (Yahoo): every lineup waits for Kyle's
  Approve; the PC executor loops. Hawks (Fantrax): lineups on `auto`.
- Payroll **$201,578,270, $1.15M over the tax line** (fee $47.45 on the system's reading); 14 of 15. **In the tax**
  this season it costs money, not moves: $3.30 per $1M over the line instead of $1.93; the mid-level is the TPMLE
  (already used on Achiuwa, $0 left); trades still at 125% + $100k. The limits start at apron #1 ($209,015,000).

## Broken or waiting
- **Trade deadline Jan 15** (commissioner, Dec 1); Fantrax's settings said Dec 31: a trade after it may need Memphis.
  **Jan 1: last day to extend a final-year contract (Kuzma)** and two-way announcements. Nothing else within 14 days.
- Open on purpose: kicker / QB play-rate study, ideas-search CPU, query bounds, NBA max ages, unused ingest sources;
  #174's, A's, C's, E's, D's and B's site changes not checked in a browser. Yahoo: BUG-110 and seven skipped real-page
  tests need a capture from Kyle's PC. Kyle's own offers are read from one-to-one DMs only.

## Waiting on Kyle (sent only on his say-so; nothing posted on WordPress)
- **Thybulle to Boston (Mikey)** for Lonzo Ball ($10.0M, expiring) + Boston's 2030 2nd: agreed 6:56 PM, Kyle sent it
  on Fantrax and WordPress at 7:00 PM; Kyle at 7:21 PM: "it went thru" (**reported done**: no read of the system's
  has seen it yet; #woj-bombs had not posted it at 7:21 PM). Legal (125% + $100k of $9.0M is
  $11.35M). Payroll +$1.0M to $202,578,270 ($2.15M over the tax line, $6.44M under apron #1), fee $50.75 (+$3.30):
  an in-season increase must be paid or the trade is undone (Pg. 2). Sheds Thybulle's $29.16M for 2027-30. Lonzo's
  $10M is a cap hold next summer until renounced on WordPress. On Kyle's say-so "heads up thybulle got moved" went to
  Keith (CHA) and Sam (DEN) at 7:16 PM, and the CHA, DEN and NOP rows were marked Dead (7:17 and 7:20 PM; Denver's
  Kuzma talk went with it until a new offer); Boston's row marked Done (7:22 PM).
- **League fees:** FODS says need billing, paid up to the soft cap only; the over-cap fee (about $50.75 after Boston,
  the league's Salary Calculator decides) is unpaid, and an unpaid roster scores no points (Pg. 4).
- **Zuby (New Orleans, Mike):** Mike walked back his "1st and 2nd" ("Hes not even really worth a 1st and 2nd"); Kyle
  "Ok". Hold Zuby; if Mike comes back, one first + a second works only with the HOU 2028 first.
- **Kuzma:** Billy: "I'll look at Kuzma"; Sam may talk extension with him. **Dallas (Noah):** Kyle asked for draft
  capital (5:13 PM). Ausar + Huerter + the DEN 2030 1st is +3.36 after salary; Phoenix (Hart + Wells + 2030 1st, +5.5)
  stays the screen's best.
- **Achiuwa:** the Knicks passed (mark their row Dead); the Lakers' Mykhailiuk + Jordan + Reese waits (+4.8 after salary).
- **Commissioner questions, no DM yet:** dead money in next season's totals; two-ways toward the 15; `withheld-salary`;
  `buyouts` (disputed); `tpmle-length` (disputed: 2 years on Pg. 8, four on Pg. 9); `tax-method` (per tier, as the
  system reads it, or the top rate on the whole over-cap payroll: $50.75 or about $124 after Boston).

## Next
1. Confirm the Boston trade on a read: the Trades page's Refresh, an automatic refresh if #woj-bombs posts it after the
   7:42 PM read (that first read marks the feed's trades seen), or tonight's salaries and sweep (from 10:40 PM). Check
   the payroll ($202,578,270 expected), Thybulle gone and Lonzo on the roster; the refresh's run note.
2. After tonight's sweep: the Trades page's Buyers section for Kuzma and Thybulle; tonight's `hawks-league`
   `resign.note`. Billy's Kuzma numbers, once he answers, into `leagues/hawks/front-office.json` `quotes`.
3. Fantrax confirms the Boston trade (the roster, the cap sheet, the open offers); the other trade answers (Keith,
   Sam, Noah, the Lakers), each read at the start of the next chat. FO-1c after Dec 15; build F when Kyle picks.
- Cloud sessions run on the **`fantasy-autopilot` environment** (Node's fetch needs `NODE_USE_ENV_PROXY=1`).
