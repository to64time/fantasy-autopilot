# Gwinnett's rookie draft day board

Kyle, Dec 16 2026: "lets do all of them. take your time and build them correct" (item 6 of the coordinator's list:
"Rookie draft day. A live board that updates as picks are made and suggests trading up or down").

Code: `packages/planner/src/mlb/draft-day.ts` (the board, pure), `apps/worker/src/lib/baseball-draft.ts` (reads,
cadence, saves, pushes, the trade agent's hook), task `apps/worker/src/trigger/baseball-draft.ts`, started by
`scans-dispatch`; site `/baseball/draft`. Rules `leagues/baseball/draft.json`; the class
`fixtures/models/mlb-fypd-2026.json` (`fa-mlb fypd`). The draft and prospect values behind it: `docs/BASEBALL-DRAFT.md`.

## What the league's rules say
From the AAA CBA (`leagues/baseball/cba/aaa-cba.txt`):
- The FYPD is the year's Rule 4 class ("any player that was SELECTED and SIGNED"), six rounds; a lottery for the top
  six, the rest by record, playoff teams 19-30 (the World Series runner-up 29, the champion 30). Gwinnett won its
  division in 2026 and lost before the final: slots 19-28 from Justin's Sep 30 payouts, narrowed by his own draft sheet
  (Dec 29 2026): Gwinnett is 24th of the 12 playoff teams with no lottery odds, and five teams $40M or more over the
  tax line slide 10 places, so its first pick is about 22 and the later rounds 24th (`draft.json` `order`).
  Source: `leagues/baseball/sources/justin-2026-12-29.txt` (a summary, not his words).
- Each team has a **bonus pool "based on draft slot"**; each pick's real signing bonus comes out of it; "Any draft
  selection that puts your bonus pool allotment in the negative will be reversed with the loss of the draft pick in
  question." Leftover pool money can sign MiLB free agents.
- **"Regular draft picks CANNOT be traded."** "Competitive Balance Round A or B draft picks CAN be traded only by the
  original team holding the draft pick rights." So the only way to trade up or down is another team's
  competitive-balance pick; the board never suggests moving Gwinnett's own picks.

How it runs (Justin's answer to Q10, Dec 29 2026): a straight draft in the FODS draft room, a 4-hour pick clock that
freezes overnight in the US, and a pick whose clock runs out with an empty queue is skipped, so keep Gwinnett's queue
filled. The lottery runs Jan 12 2027 (the 2027 calendar, `leagues/baseball/intake.json` `calendar.keyDates`); the pool
is set after it. Gwinnett holds no competitive-balance pick. Still open (`draft.json` `questions`): the pool amount,
whether a CB pick brings its slot money, and whether leftover pool money goes to the MiLB balance.

## Working readings until FODS or Justin says
- Gwinnett's slot: 24 (Justin's sheet; plans for 22-24 cover the slides) until the room lists its picks. The same slot
  every round (Justin: a straight draft; `order.straight`).
- The pool: the real 2026 draft's slot values at Gwinnett's overall picks (about $8.18M at slot 24, $7.98M at 25)
  until the room shows a pool (read from its table or words) or `pool.amount` is set by hand.
- A competitive-balance pick brings its slot's money into the holder's pool (`cbPicks.addPool`, as in MLB): asked.

## The values
Each player's value is the 2008-2016 draft curve at his own pick, by high school or college, in the league's dollars
(the next nine MLB seasons above the minimum, 0.9 a year; pt-v1 and pitcher rates v1 prices). Whether his **real
bonus** says more than his pick was a pre-registered study (`mlb/studies/PREREG-fypd-v1.md`, committed before the run;
results `mlb/studies/results/fypd-v1-2026-12-17.json`): on the 2017-2019 classes (1,040 picks inside the first 300),
the curve read at the pick his bonus would have bought ranked outcomes at Spearman 0.3345 against 0.3257 at his own
pick, +0.009 where +0.02 was needed (better in 2 of 3 years). **The pick stays** (`mlb/models/fypd-v1.json`); the
bonus is the player's cost, not his value. The 2026 class: 565 signed picks, each with his bonus, slot and value.

## The board
Each build reads the room (a live read or the desk's morning read) and:
- **Who is gone**: each pick the room shows, matched to the class by name (a name the class does not know is listed
  and left out of the math; two players with one name are both treated as gone).
- **Gwinnett's picks and pool**: from the room once it lists Gwinnett's picks, else the slot reading; the pool from the
  room, else by hand, else the slot table; spent = Gwinnett's bonuses so far.
- **The pick to make**: every candidate is weighed as his value plus the most Gwinnett's later picks can add with the
  pool he leaves, averaged over 200 seeded simulations of the other teams. Each simulation has the others take the best
  player left by log(real pick) plus noise σ (0.5 to start; learned from the room's own picks once five are read,
  weighed against 20 picks' worth of the prior). The later picks are an exact knapsack over the pool in $25,000 units
  (a player at queue place q is there for Gwinnett's j-th later pick when q − j ≥ the others' picks before it); a pick
  the pool cannot pay is left unmade, never pushed. Candidates: the 10 most valuable the pool can pay with the later
  picks still made, plus the best value per dollar, **only those with at least a 15% chance of lasting** to Gwinnett's
  pick. Ranked, they are the order to take them in: the first still there.
- **Before the order is known**: a plan for each slot in `order.slotRange` (22-24 since Dec 29; 19-28 before; the six picks with the most value inside that slot's pool
  if the league took players in the real draft's order). On Dec 16: slot 19 $44.1M of value for $9.18M of a $9.28M
  pool; slot 24 $37.6M for $6.96M of $8.18M (Ace Reese, Tyson LeBlanc, Caden Ferraro, Josh McDevitt, Cal Randall,
  Aidan Brainard); slot 28 $36.3M for $6.12M of $7.44M. Mostly college players after the first round, as the curve
  says (picks 51-150: college 1.7-3 times high school).

## Pushes (at most one a build, each event once)
The room opening; Gwinnett 3 picks away, 1 away and on the clock (the pick, two backups in order with each one's
chance of lasting, one very likely to last when the first three might not, and why); Gwinnett's pick made (or "puts the
pool under $0"); the room open but unreadable; the draft over. On the clock and a pick made ring even in the quiet
hours (due within the hour). A failed live read is pushed once a day while the room is open. A FODS sign-in stop is
told once, open room or closed, through the same "FODS needs a sign-in" exception as every other FODS job: the read
starts from the session the other jobs kept, and while FODS's refusal of the stored login is open, no draft read types
it again (Dec 22 audit, S-01). Each event is told by
its key: the push goes out before the board is stored, and a push that fails leaves its events untold, so the next read
tells them (Dec 17, after the audit's B-19).

## Reads (Browserless budget)
A live read is one read-only browser session at FODS's `/baseball/draft-room` only (about 1 unit). `scans-dispatch`
(every 15 minutes) starts one when `draftReadDue` says so:
- room open: every 60 minutes, every 15 minutes once Gwinnett is 3 picks or fewer away, 7 AM-11 PM PT, 24 a day at most
  (a week-long draft at most about 170 units);
- room closed: one read at 5 PM PT each day (the desk reads it each morning too: about 30 units a month), and one after
  any commissioner Slack post that says "draft" or "FYPD" (the stored hourly Slack read, no extra call);
- never once the draft is over.
Without a live read, the morning's board is built from the desk's read (no unit). An open room the board cannot read
(no pick table found) is kept whole once a day as `baseball-draft-room-html` for a session to fit `readDraftRoom`.

## Trading up or down
**Only a pick still with the team it was given to is offered for** (audit BUG-055): the CBA lets only "the original
team holding the draft pick rights" trade it, so one traded once already can never be traded again. Where a pick came
from is read from the room (a "from", "via" or "original" column, or "(from X)" / "via X" beside the holder) or from
Justin's list in `draft.json` `cbPicks.awards` (`{ overall or round, team }`, the team it was given to); a pick held by
another team is left out and the board's trade note says so. When nothing says where a pick came from, its offer stands
and the note asks Kyle to check that before he approves it.

For each competitive-balance pick still to be made by another team, the board weighs what the pick adds to Gwinnett's
draft (the simulated plan with and without it, with its slot money when `cbPicks.addPool`) against what its holder
gives up (the best value still there at that pick). It offers the cheapest one or two of Gwinnett's prospects (the
model's prospect values, never a player with MLB value) worth at least $0.5M more to the holder than the pick, and at
least $1M less than the pick adds for Gwinnett. Such an offer goes to the trade agent ahead of the finder's sheet
(`withDraftPitches`), a DM from Kyle only after his Approve, its Approve good for 3 hours; at the send it is checked
against the newest board (fresh, room open, the pick not made or passed) and closed unsent otherwise. A yes is Kyle's
to make on FODS. Nothing here makes a pick or a trade.

## Limits
- The room's layout is unknown until it opens: the reader goes by words (a table with a player column and a pick or
  round column is the picks; a team-and-pool table is the pools; "on the clock" names the pick being made). If the
  page is laid out otherwise the board says so and keeps the page.
- The values rank picks only by where MLB took them (tiers within a pick bucket); scouting grades are not read.
- Other teams are modeled as drafting by the real draft's order with noise, not by their needs or pools.
- The pitch agent picks only 9 AM-7 PM PT (its own hours) and at most two pitches a day.

## Run
```
cd mlb && .venv/bin/python studies/fypd_v1.py    # the study (once; its reading is in mlb/models/fypd-v1.json)
.venv/bin/fa-mlb fypd --year 2026                 # the class file for the board (fixtures/models/mlb-fypd-2026.json)
```
Trigger.dev → Tasks → baseball-draft → Test with `{ "live": true }` reads the room now (one Browserless unit).
