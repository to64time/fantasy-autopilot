# Session log — January 2027

Add-only history of the work sessions, newest first. Never required reading: the current state is in
`docs/HANDOFF.md` (one page), Kyle's decisions in `docs/DECISIONS.md`. Add each session's entry at the top; leave older
entries as they were written.

---

## Session 6y, continued (Gwinnett's extensions on FODS's calculator) — Fri Jan 1, 2027, about 4:50-6 PM PST: the branch `claude/project-thread-iawaib`, restarted from main 1121c20
- Justin answered questions 1-13 on Dec 29 (memory `mlb-justin-answers.md`), not the money ones (14-18). What touches the
  money plan: extensions are priced by FODS's calculator, not the CBA's 150% (question 7); Cole's minus $18M in 2029 is
  real; trade coverage holds for the current season only; fees about $100 at Gwinnett's payroll (the plan's buy-in is
  $97.60). Only the first changes a call. The coordinator's call (Jan 1): rebuild now, mark young players unconfirmed.
- `payroll.py`: `fods_aav`, `fods_war3`, a new `extension_options` (each winter priced from the 3-year WAR in
  `money-plan.json` extension.war; a winter not played or without WAR shows the most WAR at which it pays and counts
  nothing; team-control and arbitration players unconfirmed) and `pick_extensions` (the best priced winter). PA and
  innings from statsapi.mlb.com (a traded player's total row; the first read double-counted Peterson's 2026); WAR only
  where a page shows it: Holliday's 2025, 1.0 (Baseball-Reference via ESPN; FanGraphs 1.3). Searches for the others'
  oWAR gave unlabeled or partial rows, so they are left unpriced with their thresholds.
- Result: Holliday now (2027 offseason, to Mar 23) for 2030-37 at $5.67M, $100.0M of surplus, pays up to a 3-year WAR of
  9.9 (was the 2029 winter at about $14.4M); Sogard now for 2031-33 at FODS's $760K minimum (no 400-PA season), $1.5M;
  both unconfirmed. Marte stays off. 2030 planned $114.1M (was $122.8M), 2031 $106.1M (was $114.0M); 2027-29 the same.
- The fixture now records its inputs (the money file's `inputs`); the $157,555 against $157,683 gap stays (BUG-072).
- Planner: the extension schema takes `war3` and `unconfirmed`; the extension lines name FODS's calculator and the WAR
  mark. Tests: `test_payroll.py` four new extension tests; `mlb-money.test.ts` one.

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
