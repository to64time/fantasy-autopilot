# Handoff — Sat Dec 5, 2026, about 11:00 AM PST (Session 5e: DMs read; Kyle: build F next, the summer 2027 plan)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md` (4u-5d; Session 5b has every grade with its numbers). Decisions: `docs/DECISIONS.md`.

**DMs read through: Sat Dec 5, 10:50 AM PST** (none after Fri 5:49 PM; read at 10:50 AM: Memphis (the commissioner)
on fees, Fri 5:30 PM: "its a pay by transaction system for us", "We bill per move essentially if it bumps your salary";
Kyle, 5:42 PM: "I'll pay when I get to my computer tomorrow and in future will pay right away"; Memphis, 5:49 PM: "No
rush!". The Lakers: Kyle, 5:03 PM: "I'm gonna try to find a draft asset for him for now"; Chris: "Ok no worries, anything
changes lemme know". New Orleans' Mike, 4:42 PM, on Thybulle: "dont want that bitch anyway", banter). Every chat on this
repo starts by reading the DMs after this time and giving each conversation the GM's full read, then moves this line
(CLAUDE.md → The front office; the query in `docs/SLACK-INTEL.md` → Every DM).

## Live now
- **The fee pushes ring** (PR #193, Fri morning): filed in the decisions group (`FEE_NOTICE`). The first two, Jackson
  (Thu 9:42 PM) and Boston (Fri 6:42 AM), went to the reminder group, inbox only by default, and never rang.
- **The payroll on FODS's count** (Kyle: "Payroll fix"; PR #192, deployed Thu 9:15 PM): the Cap tab, the trade
  checker, the app and the nightly books count FODS's space to the lines, not My Team's 15-man total.
- **The fee after a trade** (PR #190): both fees on the to-do from the feed; FODS's read confirms a payment.
  **Offers that close themselves** (PR #189). **Build B** (the same-day refresh: Boston's trade in the feed at 6:35 AM
  started one, FODS and the sweep read at 6:43 AM), **build D** (buyers), **every DM read**, **build E** (open offers),
  builds A and C. HypeSeason (Yahoo): every lineup waits for Kyle's Approve; the PC executor loops. Hawks: lineups `auto`.
- **Thybulle to Boston confirmed** by both reads (6:43 AM): Lonzo Ball on FODS ($10.0M) and on Kyle's Fantrax roster
  (reserve), Thybulle gone. Payroll on FODS's count **$202,578,270**: $2.15M over the tax line, **$6,436,730 under
  apron #1**. FODS: paid up to the soft cap ($164.961M, Need Billing YES): about **$50.75 unpaid** in all.

## Broken or waiting
- **Trade deadline Jan 15** (commissioner, Dec 1); Fantrax's settings said Dec 31: a trade after it may need Memphis.
  **Jan 1: last day to extend a final-year contract (Kuzma)** and two-way announcements. Nothing else within 14 days.
- Open on purpose: kicker / QB play-rate study, ideas-search CPU, query bounds, NBA max ages, unused ingest sources;
  the site changes of #174, A-E, #189, the fee build and the payroll fix not checked in a browser (the site needs
  Kyle's sign-in). Yahoo: BUG-110 and seven skipped real-page tests need a capture from Kyle's PC. Kyle's own offers
  are read from one-to-one DMs only.

## Waiting on Kyle (sent only on his say-so; nothing posted on WordPress)
- **League fees: pay today, as Kyle told Memphis** (Memphis: "No rush!", so the 48-hour reversal is not pressing).
  FODS's Fri 11:39 PM read: paid up to **$199,446,757** (the Oct 20 payroll), Need Billing YES; the payroll is
  $202,578,270, so the Jackson and Boston increases are unpaid: about **$8.99** on the per-tier reading (`tax-method`).
  Both to-do rows are closed (Boston Done, Jackson Skip, Fri 5:23 PM), so nothing pushes again; the nightly FODS read
  shows it paid once Memphis updates FODS. An unpaid roster scores no points (Pg. 3-4).
- Lonzo's $10M is a cap hold next summer until renounced on WordPress.
- **Achiuwa: Kyle passed on the Lakers for now** (Fri 5:03 PM, "try to find a draft asset for him"; their row stays
  open: Chris "anything changes lemme know"). Fri night's buyer screen, a 1st back: **Miami** (Nikola Jovic + MIN 2027
  1st + LAL 2029 2nd; legal, costs them nothing; +7.33 a game after salary, +1.03 today) and **Sacramento** (Markelle
  Fultz + SAC 2029 1st + OKC 2027 2nd; legal; +12.19 after salary, -1.93 today); Chicago and Houston only on the kept-salary
  reading (`withheld-salary`). **Kuzma:** Billy's number (a floor of 4 years / $69M) not recorded as a quote until Kyle says.
- **Zuby (NOP, Mike):** hold; a first + a second only with the HOU 2028 first. **Kuzma:** Billy "I'll look at Kuzma";
  Dallas asked for draft capital. Phoenix (Hart + Wells + 2030 1st, +5.5) stays the screen's best. **Achiuwa:** the
  Knicks passed (row Dead).
- **Commissioner questions, no DM yet:** dead money in next season's totals; two-ways toward the 15; `withheld-salary`;
  `buyouts` and `tpmle-length` (disputed); `tax-method` (the formula; *when* it is billed Memphis answered Fri: per
  move that raises the payroll); when the 48 hours start (the feed post is used; "No rush!" on Kyle's two).
- **Build F (summer 2027)**: Kyle, Sat 10:50 AM: "i want to work on the upcoming summer build". His multiple-choice
  answers first (`docs/BUILD-QUEUE.md` item 6; `docs/OFFSEASON-PLANNER.md`).

## Next
1. Build F: Kyle's answers, then the build (a draft PR, ready when done).
2. FODS's read after Kyle pays the fees (nightly, or the Cap tab's button); FO-1c after Dec 15.
3. The trade answers (Keith, Sam, Noah, Achiuwa's buyers) at the next chat's DM read.
- Cloud sessions run on the **`fantasy-autopilot` environment** (Node's fetch needs `NODE_USE_ENV_PROXY=1`).
