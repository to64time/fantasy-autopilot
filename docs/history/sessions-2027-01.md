# Session log — January 2027

Add-only history of the work sessions, newest first. Never required reading: the current state is in
`docs/HANDOFF.md` (one page), Kyle's decisions in `docs/DECISIONS.md`. Add each session's entry at the top; leave older
entries as they were written.

---

## Count SP/RP pitchers as starters (Plan Gwinnett's Opening Day roster) — Fri Jan 1, 2027, about 6:35-7:30 PM PST: the branch `claude/project-thread-pwpjhd`, from main fabc6bc
- The bid list changed on Kyle's card "Sale only" (Jan 1, 5:53 PM PST; PR 327): Arozarena and King off, Luzardo a
  primary at 5y $13.57M. `fa-mlb spring` on main: the plan 5,597 (it was 5,651 on Dec 24), 40-man 34/40; Luzardo and
  Sale head the rotation; with Arozarena gone Lucas Spence (Houston's 40-man, 117 points if up) joins the 40-man and
  the 26-man, Raley comes up and Pages stays in the 40-man's minors.
- The commissioner's answers of Dec 29 2026 (answer 4: a pitcher is an SP or an RP, never both, Nick Martinez an SP
  until he moves to a real-life bullpen; answer 5: only team-control and arbitration players are optioned, a veteran's
  contract goes down only through waivers). Answer 4 settles who counts against the CBA's six starters: every pitcher
  FODS lists at SP, one listed at SP and RP too, and he fills SP slots only. FODS's own counter left Martinez out on
  Dec 16, so it is the stricter count. `spring.py` `sp_tag` / `rp_only`, `spring-2027.json` `roster.spCount`
  ("sp-listed", its source), `@fa/planner` `fodsSpCounts` (call-ups, IL activations) and the pitching plan's
  `countsAsSp` (`pitching.ts`, `lib/gwinnett-pitching.ts`) all count them the same way. The pitching plan's slot
  filling (`fillPitcherSlots`) and the lineup optimizer still let an SP/RP pitcher fill an RP slot: their rebuild
  waits on the one-SP rotation tutorial (the intake's note).
- On that count seven starters no longer fit six: the plan 5,443, Martinez ($1.00M, guaranteed, no options) out of the
  26 as "keep or waive". `moves` now names who goes down if Kyle keeps such a player: a starter when he counts as one
  and the six are full, one who can be optioned first (Roupp: keeping Martinez and optioning Roupp scores 5,443 too, so
  no waivers are needed). Still open: whether the six stay once AAA moves to one SP slot and a rotation.
- Tests: `mlb/tests/test_spring.py` (the count, the keep-or-waive swap), `packages/planner/test/mlb-pickups.test.ts`.

## Reprice the QO players (Plan Gwinnett's free-agent bids) — Fri Jan 1, 2027, about 4:50-6:05 PM PST: the branch `claude/project-thread-fw7vcs`, from main 1121c20
- Kyle's card (4:50 PM PST, in "Catch up on Slack and Justin's answers"): "Yes, reprice those three first". King
  (Worcester), Sale and Arozarena (Indianapolis) carry qualifying offers: FODS's pending bids (desk read 8:42 AM PST)
  show each at 1y $23,150,000, 46.30 points; the QO page names no pick cost ("Decide by Jan 20. Unchallenged QOs re-sign
  Jan 21 at 11:59 PM ET"), so the CBA's taxpayer row stands: 2nd + 5th and $1M ISBP, then 3rd + 6th.
- The ledger that afternoon: asks for King 5y $7.89M (an answer to Worcester's QO bid), Sale 2y $14.74M, Bohm 5y $9.64M
  and Arozarena 5y $9.10M awaiting his Approve; the three QO asks left to lapse, as his card said.
- `bids.py`: `qo_signings` prices each signing's picks on the draft board's plan (slot 24: $11.97M, then $9.69M; $1M
  of pool money on the first); a QO player's bid starts a point over the QO; the cost comes off his surplus
  (`fair_aav_less`); a third signing and `bidStrategy.skip` players are never targets; `qoCost.kept` is a QO player
  whose cost Kyle takes. `--only` rewrites only the named rows (his Dec 24 "keep the bid list"), moving backups up inside
  the budget; `must` still refuses a plan without its players (it refused the first write, rightly).
- Finding: at full pick value none of the three is worth his price alone (Sale's surplus about $10.9M, Arozarena's
  $10.1M, King's $2.6M). Options on the approved list: all three 1,662 PAR, Sale only 1,651 (1st by 59), none 1,587 (2nd,
  5 behind Jacksonville's 1,592), Sale and Arozarena 1,639. Card to Kyle, "Sale only" recommended; PR 327 opened on it
  (pnpm check 3,801 and the Python suite; CI passed). Kyle chose **"Sale only"** at 5:53 PM PST, then "Merge once CI passes" at 6:14 PM PST; main (PRs 323 and 325) merged in
  twice, both sides kept, pnpm check 3,807 and the Python suite passed on the result.
- The offseason autopilot thread noted "now" bids can reach his Approve before Jan 21 and `lateFrom` is Feb 1; both
  stay (a bid over a QO has to be in before Jan 21, 11:59 PM ET, and "now" does that).

## Why no tender push reached Kyle (Build Gwinnett's offseason autopilot) — Fri Jan 1, 2027, about 4:50-6:00 PM PST: the branch `claude/project-thread-s4tii7`, from main 1121c205
- Asked after Kyle's "get up to date with everything ... justin answered all my questions": FODS opened the tenders on
  Dec 30 (the commissioner set the 2027 TC salary, $780,000; the non-tender deadline is Tue Jan 12), and no tender push
  reached him.
- Cause (read-only SQL on the live snapshots): the push was once a season, id `tenders:2027`, and "open" meant the
  Team Control page mentions a plan name. FODS's rollover (Dec 12, 2:25 AM PST) listed his TC players while the page
  still said the commissioner hadn't set the TC salary, so the push fired that morning (9:01 AM PST), before tenders
  could be sent; every `baseball-moves-pushed` since carries the id, so the real opening on Dec 30 was quiet.
- Also found: FODS's Team Control page (desk read Jan 1, 8:42 AM PST) lists 16 players; the plan's tender list has 11,
  two of them (Holliday, Blanco) in arbitration years on FODS (ARB1) and not on that page. The other 9 tenders and the 7
  non-tenders are exactly the 16.
- Built: `tenderNotice` opens only once the page shows the season's TC salary and lists players; splits the calls by the
  page's table and FODS's contract words (ARB years: accept or decline when the real-life figure comes in, CBA
  Arbitration); names a page player the plan has no call on; reads a call off the page as done. The deadline comes from
  FODS's calendar ("Non-Tender Deadline for Team Control", `tenderDeadlineFrom`), else the plan's `tenders.deadline`
  (2027-01-12). The worker pushes `tenders-open:<season>` once (the old id no longer counts) and `tenders-remind:<season>`
  once, `remindDays` (3) before the deadline, while calls are left. Kyle still sends them on FODS himself.
- Checked the offseason autopilot's other dates against the 2027 calendar (Justin, Dec 30): `activeUntil` Mar 23 is the
  extension and spring-invite deadline, the day before Opening Day; the restructure is used (1/1, Woodruff); `lateFrom`
  Feb 1 and bids before MLB free agency opens (Jan 21) were passed to the bids thread, which is repricing the QO'd
  targets.

## Covers for the current season only (Find Gwinnett's next trades) — Fri Jan 1, 2027, about 4:45-5:15 PM PST: the branch `claude/project-thread-t93sre`, from main 1121c20
- Kyle (Jan 1, 4:40 PM PST, project chat): Justin answered his questions. Q9, the commissioner in a Slack DM to Kyle,
  Dec 29 2026: covered salary counts for the current season only; future years can't be covered. The trade finder had
  held a cover for every year of the contract.
- `mlb/src/fa_mlb/trades.py`: `Realism.cover_seasons` from `offseason-2027.json` `trades.rules.coverSeasons` (1, with
  its source; replaces `coverOpenQuestion`); `Side.gain`, `surplus_view`, `receive_view` and `neutral_balance` hold the
  cover only for seasons before it. Test: a two-year contract half covered costs its receiver half in 2027 and all in
  2028, on both sides and in the neutral balance.
- The desk's trade block of Jan 1 (snapshot `baseball-desk-read`, read 8:42 AM PST) recorded as
  `fixtures/baseball/fods/trade-block-aaa-2027-01-01.json` (39 players, 14 teams; checked against the snapshot).
- Reruns (Dec 10 rosters, values v5): the sheet (asOf 2027-01-02, pitchable to Jan 23) has seven gets, was four,
  Reynolds first. The same seven come out under the old rule: the covered gets send Musgrove or Lukes, whose contracts
  end after 2027. The answer removes five covered salary moves (Cole, Webb) and Peterson's from the plan's package.
- The ledger (read only): no Gwinnett pitch is waiting or sent. Two expired, untapped pitches carried a cover: Peterson
  at 50% + Mazur to Columbus (Dec 23, Dec 30), which Columbus would now read at -$19.7M, and Roupp + Musgrove at 50% to
  Lehigh Valley (Dec 27), unchanged.
- Docs: `BASEBALL-TRADES.md` (the rule, the rerun), `BASEBALL-TRADE-AGENT.md`, `ARCHITECTURE.md`, `HANDOFF.md`,
  `DECISIONS.md`.
- PR 325 merged on Kyle's card "Merge it" (Fri Jan 1, 5:53 PM PST), after main's PR 323 was merged into it.
