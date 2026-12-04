# Handoff — Thu Dec 3, 2026, about 6:50 PM PST (Session 5d: builds E, D and every DM read live; build B, the same-day refresh, in review)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md` (4u-5d; Session 5b has every grade with its numbers). Decisions: `docs/DECISIONS.md`.

**DMs read through: Thu Dec 3, 6:15 PM PST** (Mike's 5:37-5:42 PM Zuby offers and Kyle's "2 firsts" counter at 5:43 PM
read; nothing after). Every chat on this repo starts by reading the DMs after this time and giving each conversation the
GM's full read, then moves this line (CLAUDE.md → The front office; the query in `docs/SLACK-INTEL.md` → Every DM).

## Live now
- **Build D, the buyer screen** (PR #183, main `e4e89a2`, Deploy jobs done 6:08 PM PST): a Buyers section on the Trades
  page, every team for each player on the sell list, picks first. It shows after tonight's sweep (about 11:40 PM PST).
- **Every DM read and analyzed** (PR #182): a push per conversation with the system's read (kind `hawks-dm`).
  Mike's Zuby offer came as an answer push (Thybulle offered elsewhere), as built.
- **Build E, the open offers list** (PR #181), builds A and C. HypeSeason (Yahoo): every lineup waits for Kyle's
  Approve; the PC executor loops. Hawks (Fantrax): lineups on `auto`.
- Payroll **$201,578,270, $1.15M over the tax line** (fee $47.45); 14 of 15.

## Broken or waiting
- **Build B, the same-day refresh** (Kyle: "B: same-day refresh", "Button + auto on trades", "2 a day", "Only if it
  touches my offers") is on branch `claude/modest-hopper-a5mdui`, its PR in review: a Refresh button on the Trades page,
  the hourly Slack read starting one for a #woj-bombs trade (two a day, never in the hour before the first tip-off),
  one more if Fantrax lags, a push only for a trade with a team he has an open offer with. After CI: merge and Deploy
  jobs (the worker builds it); the site deploys itself. Its first hourly read marks the feed's trades seen.
- **Trade deadline Jan 15** (commissioner, Dec 1); Fantrax's settings said Dec 31: a trade after it may need Memphis.
  **Jan 1: last day to extend a final-year contract (Kuzma)** and two-way announcements. Nothing else within 14 days.
- Open on purpose: kicker / QB play-rate study, ideas-search CPU, query bounds, NBA max ages, unused ingest sources;
  #174's, A's, C's, E's, D's and B's site changes not checked in a browser. Yahoo: BUG-110 and seven skipped real-page
  tests need a capture from Kyle's PC. Kyle's own offers are read from one-to-one DMs only.

## Waiting on Kyle (sent only on his say-so; nothing posted on WordPress)
- **Zuby (New Orleans, Mike):** "Harris and a 1st", then "1st and 2nd"; Kyle asked "2 firsts" (5:43 PM). On the model
  any 2028 first and a second beats Zuby (about 2,390 over the window); the HOU 2028 first is the one to name if Mike
  comes back with one first; take no deal built on NO's own late firsts alone. Harris is worth nothing.
- **Thybulle** (sell by Jan 15 for a 2nd), four offers out: Keith (CHA), Mikey (BOS), Mike (NOP: "Ill think about it"),
  Sam (DEN: wants the bigger Thybulle + Kuzma deal, needs extension numbers).
- **Kuzma:** Billy: "I'll look at Kuzma"; Sam may talk extension with him. **Dallas (Noah):** Kyle asked for draft
  capital (5:13 PM). Ausar + Huerter + the DEN 2030 1st is +3.36 after salary; Phoenix (Hart + Wells + 2030 1st, +5.5)
  stays the screen's best.
- **Achiuwa:** the Knicks passed (mark their row Dead); the Lakers' Mykhailiuk + Jordan + Reese waits (+4.8 after salary).
- **Commissioner questions, no DM yet:** dead money in next season's totals; two-ways toward the 15; `withheld-salary`;
  `buyouts` (disputed). League fees unpaid on FODS (about $42).

## Next
1. Build B's PR: CI, merge, Deploy jobs. Then a trade in #woj-bombs: the refresh's run note (`hawks-read`), the
   `hawks-refresh` snapshot, the Trades page's "Rosters and payrolls" card.
2. After tonight's sweep: the Trades page's Buyers section for Kuzma and Thybulle; tonight's `hawks-league`
   `resign.note`. Billy's Kuzma numbers, once he answers, into `leagues/hawks/front-office.json` `quotes`.
3. The trade answers (Mike, Keith, Mikey, Sam, Noah, the Lakers), each read at the start of the next chat. FO-1c after
   Dec 15; build F when Kyle picks.
- Cloud sessions run on the **`fantasy-autopilot` environment** (Node's fetch needs `NODE_USE_ENV_PROXY=1`).
