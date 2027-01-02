# Gwinnett's trade agent (AAA on FODS)

Kyle, Dec 11 2026, 8:10 AM PST: **"all of them if you can"**, to the project chat's list, whose item 2 is "Trade agent.
Sends fair offers from the trade finder to the right GMs and tracks their replies." His card at 8:21 AM PST, "How should
Gwinnett's trade offers reach the other GMs?": **"Slack DM as you"** (not FODS's Propose Trade, not "DM first, FODS on a
yes"). So: each offer he approves goes as a short DM from him in the AAA Slack, the answers are read and pushed to him,
and **a yes is his to make on FODS himself**. Nothing here proposes, accepts or makes a trade.

## The pieces

| Step | Where | When |
|---|---|---|
| The offers | `leagues/baseball/trade-offers.json`, written by `fa-mlb offers` from the trade finder (`docs/BASEBALL-TRADES.md`) | by a chat, after the finder runs; reaches the jobs with Deploy jobs |
| The owners and settings | `leagues/baseball/trade-agent.json` | by hand |
| Pick and ask | `planBaseballPitches` (`apps/worker/src/lib/baseball-trades.ts`), from the hourly `baseball-slack` task | each hour 9 AM-7 PM Pacific |
| Send | `sendBaseballPitches`, from `hawks-execute` (every 15 min, 9 AM-7 PM) and its Approve wake (`hawks-execute-now`) | on Kyle's Approve |
| Track the answers | `trackBaseballTalks`, inside the hourly Slack read (`readBaseballSlack` `talks`) | each hour |
| The rules | `@fa/planner` `mlb/trade-agent.ts` (subpath `mlb-trade-agent`): `pickPitches`, `readReply`, `trackTalks`, `talkPushes` | |
| The page | the site's `/baseball/trades` (linked from `/baseball`) | |

Nothing runs until the league row `gwinnett` exists (the registration, PR #247; Set up database seeds it). No new
schedule, task or migration: the free plan's 10 schedules stay at 8.

## Which offers, and when (`pickPitches`)

The sheet in its order (the trade finder's package deals first, then its listed gets, the other gets, the salary moves),
**two pitches a day at most** (`pitchesPerDay`), each checked in this order; every offer not picked says why on the page:

1. The sheet is under 21 days old and Gwinnett's roster was read by the desk in the last 9 days (else nothing at all).
   Only the kinds `trade-agent.json` `kinds` names: **gets only since round 2** (Dec 16 2026; a salary move skips with
   "salary moves are not pitched"). Kyle's word adds "move" back.
   **Checked in code whatever `kinds` says** (audit B-14, B-62 to B-64; `parseTradeProtections` reads
   `offseason-2027.json` `trades.realism.keep` and `deadline-2027.json` `core.named`, the files the finder reads): an
   offer that gives a kept or named core player is never pitched; a salary move (or any offer with nothing back) is
   pitched only when every player it gives is in `trade-agent.json` `moveNames` (empty: Kyle's word names them); an
   offer the sheet flags `fits2027Budget: false` is skipped; an offer that adds 2027 salary is skipped when the
   payroll is not known or the payroll, the open bids, the plan's tenders FODS does not carry yet and the added salary
   pass the ceiling ($274M since Kyle's card of Dec 16 2026: the 2027 tax line plus `budget.overMax`). The tenders count
   as the bids count them (audit BUG-071: `plannedTendersNotOnPayroll`, a tender already on his FODS row counts once,
   in the payroll), and the payroll is stood on only from a desk read of the last 30 hours, as the bids'; an older one
   leaves it not known and the skip says how old it is. When those two files cannot be read, nothing is picked that day.
2. **Fair** (Kyle, of the Hawks' asks, Dec 6 and 8: "way too much"): both sides gain at least $1M of value by the
   finder's reading (`minGainM`), and the deal is not more than $10M apart on the neutral reading (`lopsidedM`, the
   CBA's "deemed lopsided" rule). No core player (the finder's `givesCore`) unless the sheet's offer says `allowCore`,
   set on Kyle's word only.
3. **The right GM**: the team's owner in `trade-agent.json` `owners` (Slack user id, matched from the AAA Slack's names
   and FODS's owners, Dec 11 2026), not gone from the Slack. Rochester is Brandon (U0C3VNNDLFN) since round 2, from
   the commissioner's #general post of Sep 22 2026 ("New redwings owner"); Sacramento is Joe Henderson (U09L2DNGXB9,
   FODS's "Joe") on Kyle's word of Dec 21 2026, "just do joe", so every other team has its owner on record (the test
   checks the 29 against the desk's list of FODS team ids).
4. **Not twice**: an offer waiting for Approve or the send, sent, or failed is never picked again; one Kyle rejected waits
   30 days, one he let expire 7.
5. **One talk a team**: no new offer to a team with an open talk; a player in an open offer is in no other; after a pass
   the team waits 3 days, and after two passes it gets no more.
6. **Still true on FODS**: every player Gwinnett sends is still on its roster, and every player asked for is on the
   partner's roster as the newest 30-roster read shows it (Mondays; 9 days at most). A salary move asks for nothing.

Each pick then goes through the autopilot (`leagues/autopilot.json` `gwinnett` `trade_pitch`: **approve**; one pitch a
day per owner, 48 hours between messages, quiet 11 PM-8 AM) and is journaled. Whatever the tier says, a pitch is only
ever recorded to wait for Kyle's Approve: a Gwinnett `trade_propose` row (`leagues/leagues.json` `gwinnett`
`automation.trade_propose`: approve), good for 24 hours, and **one push** with Approve / Reject showing the exact words
and who gets them, then why it was picked (`pitchWhy`, round 2): "Gwinnett: Bryan Reynolds starts at OF in 2027, +44
lineup points in 2027, 2027 salary -$7.4M. Syracuse Mets: +$9.4M of value by their own reading, 1.12x the talent they
send, salary aside, he is on their trade block." While `SLACK_BASEBALL_SEND_TOKEN` is not set, the push ends with a
line saying an Approve waits for it (`CANNOT_SEND`).

## The DM

One question, the deal and nothing else (Kyle's "short and to the point", of the Hawks' pitches):

- "Would you do Jake Cronenworth + Joe Musgrove for Drew Rasmussen, with me covering 50% of Jake Cronenworth's salary?"
- "Would you take Jesse Winker + Nick Sogard for nothing back?"

## Sending

Kyle's tap starts `hawks-execute-now` (the wake token stored with the push); the quarter-hour pass is the fallback. The
send token is **`SLACK_BASEBALL_SEND_TOKEN`** (SETUP §17: the "Gwinnett pitches" app in the AAA workspace, `chat:write`,
`im:write`, `im:history` only). Each pass first asks Slack whose token it is (`auth.test`): a token for any workspace
other than `leagues/baseball/slack.json` `workspace` sends nothing. Then the same sender as the Hawks' pitches
(`pitch-send.ts`): a "sending" note first (a pass that dies mid-send never sends again), the DM opened with the owner's
user id, the post re-read before the row reads **confirmed** (platformRef `<DM id>:<ts>`), one outcome push. Paused by
the Stop button like every move; an approved pitch inside quiet hours waits for the morning.
Since the audit's batch 3: a row is sent only when its history holds Kyle's own Approve (S-03); the "sending" note is
a claim taken in one step, so two passes never both send (R-10); when Slack gives no answer (a timeout, a 5xx) the DM is
re-read: the message found there confirms the row, else the row ends failed with "posted, maybe" and the push says
"may have been sent: check the DM", never a resend (B-08); the re-read compares the text with Slack's escaping set
aside (B-09); a message that went out although the row was cancelled meanwhile is recorded on the row, raised as an
exception and pushed (B-06).
Since the Dec 27 audit (BUG-004): the Hawks' last checks before the send, for Gwinnett too
(`lib/baseball-pitch-checks.ts`). A pitch naming a player the newest FODS read after the draft no longer has on the
giving side (while the read before it had him there), or one whose DM got a post after it was drafted (the AAA Slack
read), closes expired, unsent, with the reason. Only definite answers count: a team a read carried over is not read.

## The answers (`trackBaseballTalks`)

Every hour the Slack read hands its stored messages (120 days) to the tracker. For each confirmed pitch, the messages
after it in that DM are its talk; theirs are read by fixed words (`readReply`): **counter** ("would you do… instead",
"how about"), **pass** ("pass", "no thanks", "not interested"), **yes** ("deal", "yes", "I'd do that", "let's do it"),
**question** (a "?"), else "answered". A refusal or a hedge is read first ("no deal", "I can't do that", "not sure
that works" are never a yes; "no problem, deal" is), and a reply answers only the latest pitch before it in that DM
(audit B-12, B-13). The newest of theirs that says something sets the talk's status. One push per
new answer, its words, the pitch, and the next step:

- yes: make it on FODS yourself (their team page, Propose Trade). Nothing is done for you.
- pass: counted; those players are free for the next offer; a second pass ends offers to that team.
- counter or question: answer them yourself (a chat can run their deal through the trade finder).

A talk closes on a pass, on a FODS transaction-log trade naming its players (the desk's read), or after 5 quiet days
(`quietAfterDays`). The read's own DM push skips every post a talk covers, so an answer is never pushed twice. Stored as
`baseball-trade-talks` (no league): the site's page, the next day's picks and the weekly report read it.

## What it does not do

- Never makes, proposes or accepts a trade on FODS, and never replies to a counter (Kyle answers himself).
- Never pitches Woodruff: the trade finder found no fair Woodruff trade (Dec 10-11 2026; release beats any), so the
  sheet has none.
- Never sends without Kyle's tap on that exact message, and never posts in a channel.

## Round 2 (Dec 16 2026)

The first week (Dec 12-16) made ten pitches, two a day, all pushed (Slack and the app): none was tapped and all expired
but the two of Dec 16. Six were salary moves for nothing back; most gets lowered Gwinnett's 2027 lineup. And
`SLACK_BASEBALL_SEND_TOKEN` was never set on Trigger.dev (Production's variables read Dec 16: names only), so no
Approve could have sent. Round 2: the finder's new realism rules and needs (`docs/BASEBALL-TRADES.md` → Round 2), a
sheet from today's roster, gets only, and the why line in each push. Kyle held it on Dec 16 (4:32 PM PST) when the only
fair get needed DL Hall; Hall stays out (`trades.realism.keep`). On values v3 (#269) the sheet has four gets with no
core player: Reynolds from Syracuse for Roupp + Musgrove first (`docs/BASEBALL-TRADES.md` → Round 2).

Rerun on the audit's code Mon Dec 21 2026 (PST; `docs/BASEBALL-TRADES.md` → Rerun on the audit's code): the same four
gets, the salary moves left off the sheet (`leftOff`), Kyle's kept names in it (`keep`), asOf 2026-12-22 (pitchable to
Jan 12).

Rerun on the commissioner's cover answer Fri Jan 1 2027 (PST; `docs/BASEBALL-TRADES.md` → Rerun on the commissioner's
cover answer): a cover now holds for 2027 only. Seven gets, Reynolds from Syracuse first, asOf 2027-01-02 (pitchable to
Jan 23). No pitch sent or waiting used the old rule. Refreshed that evening with Martinez an SP only: six gets (Max
Meyer from Tacoma out).

## Open

- **The send token** is set: Kyle pasted the "Gwinnett pitches" app's user token into Trigger.dev Production as
  `SLACK_BASEBALL_SEND_TOKEN` himself, Mon Dec 21 2026 about 8:25 PM PST (SETUP §17; a session filled in only the
  name and checked that the name is listed). An approved pitch now sends.
- Rochester is Brandon ("Red Wings (Brandon)", U0C3VNNDLFN) from Justin's #general post of Sep 22 2026, and Sacramento
  Joe Henderson on Kyle's "just do joe" (Dec 21 2026); Kyle's word overrides either.
- The reply words are a first set: a reply read wrong is still pushed with its words, so Kyle sees it either way.
- From the 2027 deal phase (Jun 16 by the working dates), the deadline plan's pitches come first, ahead of this sheet,
  through the same picker and Approve (`withDeadlinePitches`; docs/BASEBALL-DEADLINE.md).
- On draft day, the draft day board's offers for another team's competitive-balance pick come first of all
  (`withDraftPitches`; docs/BASEBALL-DRAFT-DAY.md): the get is a pick (`pick: { overall, round }`, never checked
  against a roster), the Approve lasts 3 hours, and the send checks the newest board first (fresh, room open, the pick
  not made): otherwise the row closes expired, unsent.
