# Scouting reports on the other GMs

Kyle, Dec 27 2026, his pick "Hawks GM scouting reports" on "What should I build next?": "One page per owner: what they
buy, what they turn down and what they need, used to aim your trade pitches." He had said twice that the asks were too
high (Dec 6 and Dec 8). The reports change no price: they aim the pitches at the owners likeliest to say yes and tell
Kyle what each one has really paid.

**Privacy.** The reports hold owners' words from Slack (their answers to Kyle's offers, what they asked for), and the
repository is public (since Dec 27 2026). So they live only in the database (`hawks-scouting` snapshots, kept 30 days)
and on the site behind its sign-in (`apps/web/proxy.ts`; `apps/web/test/proxy.test.ts` checks that the GMs pages
redirect to /login without a session). Nothing about a real owner goes in code, fixtures, docs, tests or pull requests:
the tests use made-up teams and owners.

## What a report holds
- **What they buy.** Every trade of theirs in the site's feed (#woj-bombs), from the Slack archive (`slack-messages`,
  back to the first read's 90-day backfill) and the league talk, the same line counted once. Each is read from their
  side by what moved and the players' market value (`marketValueOf`, the Brainstorm's: this season's 82-game pace and
  next season's, averaged):
  - picks sent and none back: **bought** when the best player they got is worth more than the best they sent, else
    **paid to move** a contract;
  - picks back and none sent: **sold** when they gave the better player, else **took on** salary;
  - otherwise **bought** or **sold** past a 10% value gap (`SWAP_MARGIN`), a **swap** inside it;
  - a player who has left every roster tonight has no value: then the firsts each way decide.
  The headline counts them; `firstFloor` is the least valued player they paid a first for ("below that, no 1st from
  them"), and a team that never paid one gets "ask for 2nds, young players or expiring money".
- **What they turn down.** Kyle's own offers in his DM with them (the league talk's `sent`) and what became of each: a
  Done or Dead row on the open offers list wins; then a pass in their answer (`isPass`, the price rules' words); their
  own offer in the same chat after it is a counter; any other answer that is not an acknowledgement is an answer; no
  answer after 3 days (`SCOUT_ANSWER_DAYS`, the deadline plan's wait) is no answer. Also their offers to Kyle, the
  Hawks players they asked about, and the passes the price rules count against them (`passKey`). All of it is kept
  from night to night (`mergeScoutHistory`, a year), so a talk older than the Slack window still counts.
- **What they need.** The league map (timeline, rank now and later, standing, age of their best 8, the lineup slots
  where they rank in the league's bottom 8), FODS's payroll and band and the picks they can trade alone (the buyer
  screen's), and what they say on Slack (positions asked for, players shopped, picks, expiring or young players
  offered).
- **The aim.** The Hawks players who fill a slot they need, the deadline plan's target with them, the buyer screen's
  deal with them, a score and one line to lead a pitch with.

## The score
| Fact | Points |
| --- | --- |
| Asked about a Hawks player in the last 45 days (an inquiry, their offer or a post; never an untouchable one) | +2 |
| Paid a 1st for a player, or bought a better player in the last 90 days | +1 |
| A Hawks seller fills a slot they need, and they are not rebuilding | +1 |
| One of the 3 best buyers for a Hawks seller on the buyer screen (a deal that costs them nothing by our model) | +0.5 |
| Answered one of Kyle's offers in the last 30 days (a pass counts as an answer) | +0.5 |
| Says on Slack they have picks, expiring or young players to offer, or are open to anything | +0.5 |
| Each pass on Kyle's offers in the last 30 days | −1 (at most −2) |
| Two or more of Kyle's offers unanswered in 30 days and none answered | −1 |

Warm at 2 or more, cold below 0, maybe between; "no read" when nothing at all is known. The line leads with what they
asked about, else the deadline plan's live target with them, else the buyer screen's best deal, else the need a Hawks
player fills; then a caution (their last pass, or the unanswered offers) and what they have paid for a first.

## How it is used
- **Built** each night in the league sweep (`apps/worker` `lib/hawks-league.ts` → `lib/hawks-scouting.ts`
  `buildScouting`, after the deadline board, before the trade agent). A failure is noted in the run's summary and costs
  no pitch. No new read: no Browserless unit, no schedule, $0.
- **The trade agent** (`lib/trade-agent.ts`) orders the brainstorm's ideas by tank harm first, then by the idea's score
  plus a small nudge: the team's aim clamped to ±2, times 0.25 (`scoutingBonus`; at most half a point a game either
  way). A big gap in value still wins; the deadline plan's targets keep their order. Each pitch's explanation and its
  push carry the team's line ("Scouting (warm): …"). Every pitch still waits for Kyle's Approve, at the same price.
- **The site:** `/l/hawks/league/gms` (linked at the top of the League tab): every other team, best aim first; each
  team's page `/l/hawks/league/gms/<Fantrax team id>`: the aim, what they buy, the talks with Kyle, what they need.
- **The front office:** League Intelligence reads the newest `hawks-scouting` snapshot before drafting a pitch or a
  reply to an owner (`docs/HAWKS-FRONT-OFFICE.md`).

## What it does not do
It sends nothing, changes no price (the market-value study failed its gates, `docs/NBA-MARKET-VALUES.md`; the ask rules
of Dec 22 stand) and never reads a private channel the Slack read does not already read.
