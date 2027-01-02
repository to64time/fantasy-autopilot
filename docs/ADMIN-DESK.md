# The league admin desk

Kyle, Dec 8 2026: **"start building the league admin desk"**, after the design draft
(https://claude.ai/artifact/CR8T6ZW8M6mxvbasXgcjSd). One place for the league office: the commissioner's rulings, the
questions still open for him, fees owed, deadlines in the next 30 days and requests waiting on him. The site's
**Admin** tab (`/l/hawks/admin`).

## The data: `leagues/hawks/admin-desk.json`
- `rulings`: each with its date, the ruling in one sentence, the question it settles and its source (source id from
  the ruleset, locator, quote, link). 14 at the start (Sep 30 to Dec 7 2026). A ruling from a DM keeps only its
  locator, with the one-sentence ruling as its summary: no quote, no DM link (the repo is public, audit BUG-073).
- `questions`: each with why it matters, the provision it would settle, a status (`open` not sent, `asked` sent,
  `answered` with its ruling, `settled` without one, `dropped`), and `words`: the regular expression that makes a
  commissioner post about it a Possible ruling. At the start 3 open: the Jan 1 cutoff time, the lottery draw and a
  3rd-worst tie, G-League salaries in trade matching (the Dec 6-7 deep dive answered or settled the rest).
- `commissioner`: his franchise (Memphis Grizzlies), the Slack name pattern (`Commish`), the channels where he rules.
- `@fa/planner` `nba/admin-desk.ts` `parseAdminDesk` checks it: every row cites a source, ids unique, an answered
  question names its ruling. A ruling is added only from a post Kyle confirmed or a source a chat read, and the rule
  it settles changes in `leagues/hawks/ruleset.v1.json` in the same PR. Never a guessed ruling.

## Possible rulings
- Each hourly Slack read (`hawks-slack`, `apps/worker` `lib/admin-desk.ts` `scanRulings`): a new post by the
  commissioner in his channels (#questions-or-commish-help, #league-announcements, #payroll-updates, #gleaguebidding)
  or in a DM with Kyle, whose words match an open or asked question, is stored in the `admin-desk-candidates`
  snapshot and pushed once ("Possible ruling from the commissioner", kind `possible-ruling`). A post older than two
  days is stored without a push; at most 3 pushes a read; a push no channel took is tried again.
- On the Admin tab Kyle taps **Confirm** or **Not a ruling** (league settings `deskDecisions`, `@fa/db`
  `recordDeskDecision`). Confirm changes no rule: the confirmed post waits under "Confirmed, waiting to go into the
  rules" until a chat writes it into the desk and the ruleset with its source, in a PR he merges.
- **The daily GM session** (`docs/GM-SESSION.md`) adds to both, each morning: a commissioner post the hourly words
  missed, with its read of which open question it answers (`by: "gm-session"`, `read`; the worker checks the post is
  in the talk, is the commissioner's and the question is open, then pushes it like the others with "GM's read: ..."),
  and every confirmed post not yet in the rules written into `admin-desk.json` and the ruleset as a **draft PR** on
  `claude/gm-ruling-<day>` (never ready, never merged by the session: Kyle merges it).

## Ask Memphis
- The Admin tab lists the open questions with boxes; **Ask Memphis** drafts one short numbered DM (`askMemphisText`,
  in the desk's order; one question: "Quick rules question: ...").
- The autopilot's `commish_question` tier decides what happens (`leagues/autopilot.json`). It shipped at `kyle` (a
  by-hand to-do row he sends himself) and is **`approve`** since Kyle's card of Dec 8 2026, **"Send on my Approve"**,
  with `leagues.json` hawks `automation.league_message: approve` (without it the site refuses the Approve): the row
  waits for his Approve and `hawks-execute` sends it from his Slack as him with
  `SLACK_SEND_TOKEN` (`lib/pitch-send.ts` `SEND_TYPES`), re-read, once, never in quiet hours. The DM goes to his
  newest DM with the commissioner's team in the league talk; none, nothing is drafted for sending.

## Fees, deadlines, applications
- Fees: the open fee rows (`contract` rows with `payload.fee`, PRs #190 / #193), with their 48-hour deadline.
- Deadlines: `leagues/hawks/calendar.json`'s dates in the next 30 days.
- Applications: the DPE lines from the Cap tab not yet used or lapsed.

## Not built yet
- A line in the Sunday GM report (open questions, fees unpaid, the next deadline): `deskBoard(...).summary` is ready
  for it.
- Marking a question `asked` when the DM is sent: a chat sets `askedAt` in the desk file for now.
