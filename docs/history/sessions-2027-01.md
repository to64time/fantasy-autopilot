# Session log — January 2027

Add-only history of the work sessions, newest first. Never required reading: the current state is in
`docs/HANDOFF.md` (one page), Kyle's decisions in `docs/DECISIONS.md`. Add each session's entry at the top; leave older
entries as they were written.

---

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
