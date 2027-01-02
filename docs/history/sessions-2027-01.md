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
