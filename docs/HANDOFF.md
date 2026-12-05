# Handoff — Sat Dec 5, 2026, about 11:35 AM PST (Session 5e: build F live, the summer 2027 plan; PR #195)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md` (4u-5e; Session 5b has every grade with its numbers). Decisions: `docs/DECISIONS.md`.

**DMs read through: Sat Dec 5, 11:19 AM PST** (none after Fri 5:49 PM: Memphis (the commissioner) on fees, Fri 5:30 PM:
"its a pay by transaction system for us", "We bill per move essentially if it bumps your salary"; Kyle, 5:42 PM: "I'll
pay when I get to my computer tomorrow and in future will pay right away"; Memphis, 5:49 PM: "No rush!". The Lakers:
Kyle, 5:03 PM: "I'm gonna try to find a draft asset for him for now"; Chris: "Ok no worries, anything changes lemme
know". New Orleans' Mike, 4:42 PM, on Thybulle: banter). Every chat on this repo starts by reading the DMs after this
time and giving each conversation the GM's full read, then moves this line (CLAUDE.md → The front office; the query in
`docs/SLACK-INTEL.md` → Every DM).

## Live now
- **Build F, summer 2027 in order** (Kyle's four answers, Sat ~11:00 AM: "Graded by window", "End by 2028-29", "Switch
  per player", "Cap tab + pushes"; PR #195 merged, main `ffd57f6`, Deploy jobs 11:33 AM; `docs/OFFSEASON-PLANNER.md` → Summer
  2027 in order). On the Cap tab: Keep / Renounce per cap hold, the steps in order with the room after each, a
  WordPress draft per renouncement, every use of the room graded by the window after salary (contracts for picks
  ending by 2028-29, free agents, his holds re-signed). The grades come with the nightly sweep after the deploy; a push
  when a summer step's date is posted on Slack. Tonight's books for 2027-28: **$205.5M** as FODS lists them; the nine
  holds ($133.6M: Kuzma $35M, Ayton $30M, Bogdanovic $20M, Grant Williams $12M, Keon Johnson $12M, Lonzo $10M, Topic
  $5.16M, Simmons $5.13M, Cole Anthony $4.31M) all default to Renounce (Topic by Kyle's decline; the rest the board's),
  leaving **$71.9M**, **$93.0M of room** under this season's soft cap ($104.6M at +7%), $113.9M after the nine 2027
  picks ($42.0M): $34.5M below the floor (no penalty written).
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
- **Summer switches**: any hold to Keep is his call on the Cap tab (Kuzma's agent quote, if Billy gives one, prices
  his re-sign); the contracts for picks to take are his, posted on WordPress; nothing is posted or moved by the system.

## Next
1. The first summer grades with tonight's sweep (check its run line: "summer uses: ...") and the Cap tab's Summer
   section on the live site (not looked at in a browser: the site needs Kyle's sign-in).
2. FODS's read after Kyle pays the fees (nightly, or the Cap tab's button); FO-1c after Dec 15.
3. The trade answers (Keith, Sam, Noah, Achiuwa's buyers) at the next chat's DM read.
- Cloud sessions run on the **`fantasy-autopilot` environment** (Node's fetch needs `NODE_USE_ENV_PROXY=1`).
