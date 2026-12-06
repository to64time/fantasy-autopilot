# Handoff — Sat Dec 5, 2026, about 3:25 PM PST (Session 5f: the site checked on Kyle's PC, six fixes live, Simmons' DPE flagged)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md` (4u-5f; Session 5b has every grade with its numbers). Decisions: `docs/DECISIONS.md`.

**DMs read through: Sat Dec 5, 3:20 PM PST** (none after Fri 5:49 PM: Memphis (the commissioner) on fees, Fri 5:30
PM: "its a pay by transaction system for us", "We bill per move essentially if it bumps your salary"; Kyle, 5:42 PM:
"I'll pay when I get to my computer tomorrow and in future will pay right away"; Memphis, 5:49 PM: "No rush!". The
Lakers: Kyle, 5:03 PM: "I'm gonna try to find a draft asset for him for now"; Chris: "Ok no worries, anything changes
lemme know"). Every chat on this repo starts by reading the DMs after this time and giving each conversation the GM's
full read, then moves this line (CLAUDE.md → The front office; the query in `docs/SLACK-INTEL.md` → Every DM).

## Live now
- **The site checked on Kyle's PC** (Session 5f; his pick at "whats left to build"): Trades, Cap, the to-do and the
  inbox at phone and desktop width, signed in by Kyle. Six fixes (PR #200, checked live after its deploy): the
  Trades / Cap / Today checks use the ruleset **deployed with the site** for the read's season
  (`apps/web/lib/rulesets.ts`; PR #197's rules were missing until a FODS read); a button's answer lands on its
  **section** (`ScrollToHash` in `Flash`); a buyer row that keeps salary links to the grade **with it kept**; the **hold
  switches under the player's name** (phone); "Least salary to keep" never offers half a **sign-and-trade's** hold; a
  verdict resting on another team's **mid-level leads with the condition**.
- **The CBA's missing trade rules** (PR #197; `docs/CBA-DIGEST.md` → Trades), live on the site since PR #200: another
  team's MLE as a trade exception (legal on that named condition), the **DPE** (flag, push, Cap card `#dpe`, used once
  Kyle presses Approved, until Jan 15), **sign-and-trades**, **G-League cash** ($1,000 minimum), the **48-hour** note.
- **Ben Simmons' DPE flagged** by the 3 PM run (out for the season per ESPN): **$2,695,350**, until Jan 15; the Cap
  card with the application draft, and the push (Slack and app, 3:00 PM).
- **Build F, summer 2027 in order** (PR #195): Keep / Renounce / Sign-and-trade per hold, the steps with the room after
  each, a WordPress draft per renouncement; books **$205.5M** as listed, the nine holds renounced **$71.9M**, **$93.0M
  of room**; the uses are graded from tonight's sweep (none yet).
- Payroll on FODS's count **$202,578,270** ($2.15M over the tax line, **$6,436,730 under apron #1**); FODS paid up to
  $199,446,757: about **$8.99 unpaid**. HypeSeason: every lineup waits for Approve; the PC executor loops. Hawks:
  lineups `auto`.

## Broken or waiting
- **Hawks opponent fallback** (Session 5g, draft PR): a matchup read Fantrax answers with another team now falls back
  to the newest verified roster on record (72 h; `lib/hawks-opponent.ts`) instead of dropping the odds. Live once
  merged and Actions → Deploy jobs has run.
- **Trade deadline Jan 15** (commissioner, Dec 1); Fantrax's settings said Dec 31. **Jan 1**: last day to extend
  Kuzma's final year; two-way announcements. Nothing else within 14 days.
- The **"Stale sources"** notice never closes itself when the box scores catch up (sportsdataverse missed Dec 2-3, back
  by Saturday 9 AM; Kyle resolved it at 2:06 PM). A self-close was offered, not asked for yet.
- Open on purpose: kicker / QB play-rate study, ideas-search CPU, query bounds, NBA max ages, unused ingest sources.
  Yahoo: BUG-110 and seven skipped real-page tests need a capture from Kyle's PC. Kyle's own offers are read from
  one-to-one DMs only.

## Waiting on Kyle (sent only on his say-so; nothing posted on WordPress)
- **The Memphis row** (the Nov 24 Kuzma-for-Fox offer) stays open only because the fee chat with Memphis is the same DM:
  it never goes quiet and rang two "Memphis answered: Achiuwa also offered elsewhere" pushes Fri night. Dead on the
  Trades page stops it, if that offer is gone.
- **Ben Simmons' DPE** (flagged, **$2.695M**, one incoming expiring contract or a 1-year signing, until Jan 15): apply
  to Memphis yourself (the Cap card has the draft); press Approved by Memphis there once he says yes.
- **League fees: pay today**, as Kyle told Memphis (about **$8.99**; an unpaid roster scores no points, Pg. 3-4).
- **Achiuwa** (the Lakers' row open; Miami and Sacramento give a 1st back on the buyer screen), **Kuzma** (Billy's 4
  years / $69M not a quote until Kyle says; Phoenix the screen's best), **Zuby**: hold.
- **Commissioner questions, no DM yet:** dead money in next season's totals; two-ways toward the 15;
  `withheld-salary`; `buyouts`, `tpmle-length`; `tax-method`; when the 48 hours start; a DPE with matched salary.

## Next
1. Tonight's sweep: the summer uses graded (its run line "summer uses: ..."); FODS's read after Kyle pays the fees
   (the unpaid line should clear).
2. Once Memphis approves Simmons' DPE: the trade checker and the buyer screen with it (a trade for one expiring
   contract up to $2.695M).
3. The trade answers (Keith, Sam, Noah, Achiuwa's buyers) at the next chat's DM read; FO-1c after Dec 15.
- Cloud sessions run on the **`fantasy-autopilot` environment** (Node's fetch needs `NODE_USE_ENV_PROXY=1`).
