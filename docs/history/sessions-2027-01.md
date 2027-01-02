# Session log — January 2027

Add-only history of the work sessions, newest first. Never required reading: the current state is in
`docs/HANDOFF.md` (one page), Kyle's decisions in `docs/DECISIONS.md`. Add each session's entry at the top; leave older
entries as they were written.

---

## Catch up on Slack and Justin's answers — Fri Jan 1, 2027, about 4:40-5:30 PM PST: the branch `claude/project-thread-4fylq5`, from main 1121c20
- Kyle (4:40 PM PST): get up to date on everything in Slack, baseball first; Justin answered his questions. Read: the AAA
  Slack from his PC's built-in browser (Justin's DM, #league-announcements, #transactions-feed, Dec 29 to Jan 1), the
  stored `baseball-slack-messages` and `slack-messages` snapshots, the Hawks DMs through 4:42 PM PST (nothing new since
  the GM session's 8:15 AM read), and the live ledger (reads only).
- **Justin answered questions 1-13** (DM, Tue Dec 29, 4:51 PM PST), not 14-18, the money follow-ups. Kyle thanked him
  as if all were answered. Kyle's card "Don't send" (4:49 PM PST): no follow-up to Justin.
- What the answers settle, summarized in `leagues/baseball/sources/justin-2026-12-29.txt` (never his words; the repo is
  public): fees about $100 at Gwinnett's payroll; Cole's 2029 -$18M is real; IBB 1.5 in all (fielding points still open);
  AAA moves to 1 SP and a rotation, tutorial to come; a pitcher is SP or RP; options only for TC and ARB players;
  extensions at FODS's calculator price; bids up to 8 years; a trade covers salary for the current season only; the
  2024-25 CBA is not current; the draft is straight, in the FODS room, a 4-hour clock frozen overnight, an empty queue
  skips the pick. His text put Gwinnett among the top lottery odds, but his own sheet lists it with the 12 playoff teams
  (24th, about 22 after five teams' tax slides); the build follows the sheet. Gwinnett holds no CB pick.
- His league posts (Dec 30-Jan 1, `sources/slack-2026-12-30.txt`): the 2027 calendar, TC salary $780K, extensions and
  restructures open Dec 31, real-life extensions at Spotrac payroll numbers, a new #transactions-feed, QOs on King
  (Worcester), Sale and Arozarena (Indianapolis), the league full again (Lehigh).
- Kyle's card "Yes, reprice those three first" (4:50 PM PST): a QO signing's pick cost is counted before King, Sale and
  Arozarena are bid on; their asks lapse. Handed to the thread "Plan Gwinnett's free-agent bids". The trade finder's
  covered-salary fix went to "Find Gwinnett's next trades", the tender push to "Build Gwinnett's offseason autopilot",
  the money facts to "Plan Gwinnett's money beyond 2027".
- Built: `intake.json` (two sources, fees and the calendar answered, `roster.starters` a doubt for the 1-SP change, six
  new provisions: the CBA out of date, one role per pitcher, current-season trade cover, 8-year bids, the TC salary, the
  draft room and clock), the re-promoted `ruleset.v1.json` (still a draft), `draft.json` (slot 24, plans 22-24, three
  questions left), their tests, `docs/LEAGUE-INTAKE.md`, `docs/BASEBALL-DRAFT-DAY.md`, the handoff, the decisions.
- Hawks: the extension, G-League FA and two-way window closes Jan 1, 9:59:59 PM PT (Memphis, Dec 31); "extend nobody"
  stands.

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
