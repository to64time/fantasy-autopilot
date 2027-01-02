# Session log — January 2027

Add-only history of the work sessions, newest first. Never required reading: the current state is in
`docs/HANDOFF.md` (one page), Kyle's decisions in `docs/DECISIONS.md`. Add each session's entry at the top; leave older
entries as they were written.

---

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
  (pnpm check 3,801 and the Python suite; CI passed). Kyle chose **"Sale only"** at 5:53 PM PST.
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
