# Hawks pickups ("auto NBA waivers")

Kyle, Dec 7 2026: **"Auto NBA waivers: picks up and drops players within your rules, which while tanking means young
upside, not wins."** Built in Session 5t. The system finds the free agent worth a roster spot each night, sends the
offer on FODS when its tier lets it. **No drops** (Kyle, Dec 7 2026, about 9:08 PM PST: "drop the waiver part"; the
NBA side has no waivers): it never waives, drops or calls anyone up, and never uses a commissioner control.

## How a pickup works in this league (read on FODS, Dec 6 2026; nothing posted)
- Fantrax's claims and drops are off; FODS is the league site. **A signing is an offer to the player's agency**
  (`/nba/offer/new?player=<uuid>` → `POST /nba/offers/submit`): the agency accepts, rejects or counters (CBA Pg. 7, 11).
  The form's exceptions for the Hawks on Dec 6: MLE $0 left (closed), BAE $5.48M, **Minimum (any team)**,
  sign-and-trade, other. The page fills the **minimum salary by tenure** itself ($2,449,421 for Julian Phillips) and
  caps a minimum deal at **2 years**.
- **A drop is a waiver**: FODS's waiver wire says "MODULE PENDING DEPLOYMENT"; the player page's drop is a commissioner
  control (refused by the write gate). A plain waiver keeps the full remaining contract as dead money (ruled Nov 30
  2026, `waivers-dead-money`). So waivers stay Kyle's own, outside this system (no waive idea either).
- FODS's pool by default lists the free agents on active NBA teams (26 on Dec 6). Players on no NBA team are G-League
  targets (`docs/GLEAGUE.md`).

## The rules (`leagues/hawks/front-office.json` `pickups`; the numbers are the system's first pick, Kyle's to change)
- **Young upside only**: 25 or under (age on June 30), at least **300** points projected in 2029-30 (the compete
  season; the starter line was 757 on Dec 6), by the same dynasty values as every Hawks grade.
- **Tank**: never a player who would make the best six now (Kyle, Dec 6: bottom-3 finish). `tank: false` lifts it.
- **G League first**: a player still G-League eligible (under 82 NBA games, or games not counted) is left to the
  G-League plan: a bid costs no salary and no main-roster spot.
- **The minimum only**, at most **$3.5M** (a check on FODS's figure), **2 years with a team option** on the second,
  and a **5% raise** in the second year (`raisePct`: the figure FODS's form filled in when the pickups were built, now
  written down; audit D-24). The raise is stored on the row, shown on the ask and sent as written, never the form's own
  default; a form with no raise field, or one that does not take the raise (it allows 0 to 8), is refused with nothing
  posted.
- **One offer open at a time, two a week**; a player with an open, recently failed or turned-down offer is left alone
  (30 days after Kyle's no). "Open" counts the offers on My Offers at the pool read plus every offer the ledger holds
  that is not there yet: one waiting on Kyle's Approve (until its 30 hours run out), by hand, approved and not sent, or
  confirmed after the read (audit D-14: an ask that waited a night counted as none). The executor checks My Offers
  again before it posts: with as many offers open to other players as the rule allows, nothing is posted.
- **Payroll stays under apron #1** at the cap's worst case (`autopilot.json` payrollCeiling).
- **A full main roster means no offer** (a note on the plan, no push); the system never drops anyone to make room.
- **My Team at most two days old** (audit R-09): the roster and payroll checks above are made on FODS's My Team. A read
  older than 48 hours plans no offer: the plan's first note says when it was read, Kyle gets one push for that read
  ("no offers until My Team is read"), and the agencies' answers are still pushed. The next good read plans again.

## Where it runs
- **Nightly read** (`hawks-cap`, 10:40 PM PT, in the G-League read's FODS session: two more page loads, no new
  Browserless unit to speak of): FODS's pool and My Offers → `fods-fa-pool` (`lib/hawks-pickups.ts` `readPickupPool`).
- **Nightly plan** (`hawks-league`, after the league map rebuilds the free-agent lists; no browser):
  `@fa/planner` `planPickups` → `hawks-pickups-plan`; each offer through `@fa/autopilot` decide as `fa_offer`
  (journaled in `autopilot_decisions`).
  - **shadow**: journaled only, on `/autopilot`; no row, no push.
  - **approve** (in force: Kyle, Dec 6 8:52 PM PST, "Merge, offers on my Approve"): a `fa_offer` ledger row awaiting Approve on the to-do (30 hours), one push.
  - **auto**: sent at once (needs `leagues.json` `fa_offer` at auto too).
  - The Stop button turns every verdict into a log.
  - An agency's answer on My Offers (signed, turned down, countered) is one push, once. A signing adds payroll: FODS
    bills the league fee, paid within 48 hours (CBA Pg. 6 B).
  - Each push (the plan, the answers, the old-My-Team notice) is tried on its own, and an answer or a notice is marked
    told only once its own push went (audit BUG-013, Dec 2026): a failed plan push no longer swallows a counter offer.
- **Executor** (`hawks-execute`, every 15 min 9 AM-7 PM and at once on Approve): `@fa/connector-fods` `submitFaOffer`
  in a Browserless browser opened for the offer form only: reads My Offers (an open offer to him → nothing posted), the
  pool, the form (free agent, the Hawks offered, Min open, his minimum under the cap, years allowed), posts FODS's own
  form from FODS's page, and confirms only when My Offers shows the new offer. A post not confirmed is failed with an
  `unverified-write` exception, never re-sent.
- The write gate allows `/nba/offers/submit` only when named (`fa-offer`) and refuses the race room (join, chat) and any
  change to an offer already made.

## Going live
1. Merge, then **Set up database** (migration 0016 adds the `fa_offer` action type) and **Deploy jobs**.
2. `fa_offer` is at approve (Kyle's card): the first offer lands on the to-do after the first night's plan.

## Known limits
- The minimum by tenure is read only on the form, at the send: the plan's payroll check uses the $3.5M cap.
- An agency's counter is pushed, never answered by the system.
- FODS's pool lists active-NBA-team players only; the lists' players outside it are skipped as "not in FODS's pool".
