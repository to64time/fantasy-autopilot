# Handoff — Sat Dec 5, 2026, about 1:20 PM PST (Session 5e: the missing trade rules live, PR #197; next: the site on Kyle's PC)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md` (4u-5e; Session 5b has every grade with its numbers). Decisions: `docs/DECISIONS.md`.

**DMs read through: Sat Dec 5, 12:42 PM PST** (the 12:42 PM talk read; nothing after Fri 5:49 PM: Memphis (the
commissioner) on fees, Fri 5:30 PM: "its a pay by transaction system for us", "We bill per move essentially if it bumps
your salary"; Kyle, 5:42 PM: "I'll pay when I get to my computer tomorrow and in future will pay right away"; Memphis,
5:49 PM: "No rush!". The Lakers: Kyle, 5:03 PM: "I'm gonna try to find a draft asset for him for now"; Chris: "Ok no
worries, anything changes lemme know". New Orleans' Mike, 4:42 PM, on Thybulle: banter). Every chat on this repo starts
by reading the DMs after this time and giving each conversation the GM's full read, then moves this line (CLAUDE.md →
The front office; the query in `docs/SLACK-INTEL.md` → Every DM).

## Live now
- **The CBA's missing trade rules** (Kyle: "whats left to build" → "Missing trade rules"; his answers about 11:50 AM:
  "Legal if MLE unused", "Flag + use once approved", "Checker + summer plan", "Note only"; PR #197 merged, main
  `b3aaf5f`, Deploy jobs 1:05 PM;
  `docs/CBA-DIGEST.md` → Trades). Another team's full MLE as a trade exception: legal with the condition named, used
  by the ideas and the buyer screen (Kyle confirms with that team before sending; the Hawks' own is the TPMLE, so none).
  The **DPE**: the daily run flags a player out for the season, with a push and a Cap tab card (`#dpe`); once Kyle
  presses Approved it counts until Jan 15. **Sign-and-trades** in the checker and as a third switch on each cap hold in
  the summer plan, graded. **G-League cash** ($1,000 minimum) both ways in the checker. The **48-hour reversal** is a
  note on every check. The summer plan's sign-and-trade grades come with the nightly sweep.
- **Build F, summer 2027 in order** (PR #195; `docs/OFFSEASON-PLANNER.md` → Summer 2027 in order): on the Cap tab,
  Keep / Renounce / Sign-and-trade per cap hold, the steps in order with the room after each, a WordPress draft per
  renouncement, every use of the room graded by the window after salary; a push when a summer step's date is posted.
  Books for 2027-28: **$205.5M** as listed; the nine holds ($133.6M) default to Renounce, leaving **$71.9M**, **$93.0M
  of room** under this season's soft cap.
- **The fee pushes ring** (PR #193); **the payroll on FODS's count** (PR #192); the fee after a trade (PR #190);
  offers that close themselves (#189); builds A-E; every DM read. HypeSeason (Yahoo): every lineup waits for Kyle's
  Approve; the PC executor loops. Hawks: lineups `auto`.
- **Thybulle to Boston confirmed** (Fri 6:43 AM): Lonzo Ball in. Payroll on FODS's count **$202,578,270**: $2.15M over
  the tax line, **$6,436,730 under apron #1**. FODS paid up to $199,446,757: about **$8.99 unpaid**.

## Broken or waiting
- **Trade deadline Jan 15** (commissioner, Dec 1); Fantrax's settings said Dec 31: a trade after it may need Memphis.
  **Jan 1: last day to extend a final-year contract (Kuzma)** and two-way announcements. Nothing else within 14 days.
- Open on purpose: kicker / QB play-rate study, ideas-search CPU, query bounds, NBA max ages, unused ingest sources;
  the site changes since #174 (A-E, #189, fees, payroll, summer, #197) not checked in a browser (the site needs
  Kyle's sign-in). Yahoo: BUG-110 and seven skipped real-page tests need a capture from Kyle's PC. Kyle's own offers
  are read from one-to-one DMs only.

## Waiting on Kyle (sent only on his say-so; nothing posted on WordPress)
- **Ben Simmons' DPE**: ESPN expects him back Oct 1, 2027, after the regular season, so the next Hawks run should flag
  him: about **$2.695M** (half his $5.391M), one incoming player on an expiring contract, until Jan 15. Apply to
  Memphis yourself if you want it (the Cap tab card has a draft); press Approved there once he says yes.
- **League fees: pay today, as Kyle told Memphis** ("No rush!"): about **$8.99** unpaid on the per-tier reading; the
  nightly FODS read shows it paid once Memphis updates FODS. An unpaid roster scores no points (Pg. 3-4).
- **Achiuwa: Kyle passed on the Lakers for now** (their row open). Fri night's buyer screen, a 1st back: **Miami**
  (Jovic + MIN 2027 1st + LAL 2029 2nd; +7.33 a game after salary) and **Sacramento** (Fultz + SAC 2029 1st + OKC 2027
  2nd; +12.19 after salary, -1.93 today). **Kuzma:** Billy's floor (4 years / $69M) not a quote until Kyle says; Dallas
  asked for draft capital; Phoenix (Hart + Wells + 2030 1st, +5.5) the screen's best. **Zuby (NOP):** hold.
- **Commissioner questions, no DM yet:** dead money in next season's totals; two-ways toward the 15; `withheld-salary`;
  `buyouts` and `tpmle-length` (disputed); `tax-method` (the formula); when the 48 hours start; a DPE combined with
  matched salary in one trade (the CBA writes that parsing for the MLE only: the checker says `unclear`).
- **Summer switches** (Keep / Renounce / Sign-and-trade) are his call on the Cap tab; nothing is posted or moved.

## Next
1. **Kyle's pick (Sat ~1:15 PM, "whats left to build"): check the site on his PC.** A chat in the Claude desktop app
   on his PC, Computer use on, opened on this repo (this cloud chat had no computer to attach): go through each page
   changed since Nov 30 signed in and fix what looks wrong. Trades: open offers, buyers, kept salary and least to keep,
   re-sign or walk, the refresh button, the new cash / sign-and-trade fields and an approved DPE; Cap: the payroll on
   FODS's count, the fees, the Summer section (Keep / Renounce / Sign-and-trade), the DPE card; the to-do's fee rows.
2. The 3 PM PT Hawks run's DPE push for Simmons; tonight's sweep (its run line: "summer uses: ..." with the
   sign-and-trades); FODS's read after Kyle pays the fees; FO-1c after Dec 15.
3. The trade answers (Keith, Sam, Noah, Achiuwa's buyers) at the next chat's DM read.
- Cloud sessions run on the **`fantasy-autopilot` environment** (Node's fetch needs `NODE_USE_ENV_PROXY=1`).
