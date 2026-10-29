# Dashboard — Kyle's one-stop site for every league

Kyle, Oct 16 2026: "a dashboard that shows all the leagues I'm in; I click a league and it pulls it up and I can make
changes … like ATMFL's dashboard but much more in depth … a place that shows me trades and I can say if I like them … a
one-stop shop for all my leagues and future leagues … set up daily scans so I can see what I need to do." He asked to
work through it together, with questions before building. This file records the answers and the plan. It is updated
as decisions land.

## Kyle's answers (Oct 16, 2026)
| Question | Answer |
|---|---|
| Leagues at launch | **HypeSeason + an Atlanta Hawks card.** The Hawks card fills in when the FODS/NBA work is built (no connector, ruleset or NBA model exists yet). Shivnen (Sleeper) stays out of scope. |
| What he can change from the site | **All four:** approve/reject queued moves; make his own moves (lineup, add/drop, trades); edit preferences (protected players, hidden pickup positions, "keep my choice", injury timelines); automation settings per move type and pausing a league. |
| Trade likes | **Like queues, dislike blocks.** A thumbs-up queues the trade as a proposal that still waits for his Approve before anything is sent. A thumbs-down adds a declined note, so it is never suggested again. |
| Daily scans | **Fully custom:** any scan, any time or frequency, per league. |
| Look | **A new design.** Show a mockup before building. |
| Sign-in | **A password, which doesn't have to be long.** |
| ATMFL's War Room and scans | **Side by side for a week, ATMFL read-only.** Its scans stop writing to Yahoo before Fantasy Autopilot's first real save (runbook step). |
| When his PC is off | **Allow a cloud browser on Yahoo.** Recorded in CLAUDE.md. |

## What holds whatever the design
- **$0 a month.** Vercel Hobby for the site, Supabase free for the database, Trigger.dev free for jobs and the cloud
  browser. Nothing paid without Kyle's OK.
- **The ledger.** Every change made on the site becomes a ledger row or a settings write.
  - Moves keep their idempotency keys and the ladder.
  - Guardrails stay on: protected players, Kyle's own approval to drop a valuable player or send a trade.
  - A move is never shown as done until a re-read from the platform confirms it.
  - "Editing" a queued move means cancelling it and recording a new one, because payloads are immutable.
- **Vercel never touches Yahoo.** The site writes decisions. The executor carries them out: Kyle's PC, or the cloud
  browser on Trigger.dev.
- **No sign-in lockout (Kyle, Oct 22 2026).** The plan was to rate-limit failed sign-ins because the password is short.
  Kyle dropped it ("no one is going to try to break in"); the condition is a password that is not a common word or
  anything league-related, since automated guessing is the realistic risk. The cookie check was fixed on Oct 16
  (`1442115`). Before that, any made-up cookie got in.

## Plan (proposed, for Kyle's review with the mockup)
Base: rebuild `apps/web` (Next.js on Vercel Hobby) with the new design. The existing data paths are reused: the ledger,
`applyDecision`, `gradeTrade` on the seeded snapshot, and the plan and trade-ideas snapshots.

0. **Go-live safety (done, in the runbook PR):**
   - the sign-in fix;
   - the runbook refresh;
   - ATMFL read-only before the first save.
1. **Mockup review (now).** Screens:
   - all leagues;
   - a league's to-do;
   - lineup;
   - matchup;
   - trades with like/dislike;
   - scans;
   - settings;
   - the Hawks card.

   Built on real Week 6 numbers. Kyle marks what to change.
2. **Foundation (built Oct 22 2026, PRs #31 and the dashboard PR):**
   - a league registry in the database, from `leagues.json` → db (mode, my team, team names, schedule, waivers),
     editable on the site;
   - per-league routes `/l/<league>/...`, with every query filtered by league;
   - the design system, phone first;
   - a "data as of / executor online" banner.
3. **Act from the site (built Oct 27 2026, BUILD-QUEUE item 4):**
   - Approve / Reject / Done buttons, through the same `applyDecision` path as the alert links, with actor `kyle`;
   - the preferences editor;
   - the automation level per move type;
   - pause and unpause;
   - the Activity history shows each move's events. A waiver claim shows as pending, won or lost (the scorecard's
     reading of the imports), not as a bare "confirmed". A failed move shows its reason, for example a this-week swap
     refused because its player was on waivers.
4. **Trade center:**
   - every idea, with filters (shape, team, win-win);
   - both sides' weekly change, P(accept) and market tags;
   - like → a `trade_propose` intent awaiting approval; dislike → a declined note;
   - incoming offers with Accept / Reject (accept still needs his Approve);
   - a history of proposals.
5. **His own moves:**
   - a lineup editor, checked by `@fa/rules` before it is queued;
   - an add/drop picker from the free-agent list;
   - a trade builder, graded as he builds it.
6. **Custom scans (built Oct 29 2026, NFL; Kyle's choices, multiple choice):**
   - **four kinds** (all of them): *starter in trouble* (a starter in the lineup saved on Yahoo is Out, Doubtful, on
     bye or not expected to play, before his game; with what the plan would start instead), *waiver gem* (the best
     free agent at a position beats my weakest unprotected player there by a margin, in points a week over the rest
     of the season; kicker and defense this week), *trade watch* (every offer waiting on Yahoo, and Tuesday's trade
     ideas worth a gain a week, three a run), *matchup check* (the win chance under a line, once a week, and/or a
     preview each run);
   - **set on the site**: the league's Settings → Scans (kind, days, clock times or every N hours between two times,
     Pacific, the kind's threshold; on/off, delete); `scans` table (migration 0008);
   - **push + to-do**: one ntfy push per scan run with what is new (no Slack), and a line on the to-do with Clear
     until Kyle clears it (`scan_hits`, one row per finding: a key found before is never pushed again);
   - **latest data, no Yahoo visit**: each run plans from the latest roster read and the free feeds, one plan per
     league and run, nothing written to the ledger; stale inputs skip the plan-based checks and say why;
   - `scans-dispatch` every 15 minutes on the smallest machine (8 of the free plan's 10 schedules) starts `scans-run`
     only when a scan is due. Cost (Trigger.dev's rates, Oct 2026: micro $0.0000169/s, small-2x $0.0000675/s, about
     $0.000025 a run): the dispatcher about $0.20 a month; a scan run about $0.004 if a plan takes a minute, so a
     few scan times a day are well under $1 a month; hourly scans all day would be about $2. The account's current
     usage was not visible from a cloud chat (check Trigger.dev → Usage).
7. **Cloud browser on Yahoo (built Oct 17, off until Kyle switches it on; SETUP §9):** a Trigger.dev job driving a
   Browserless browser with Kyle's signed-in session, exported once from his PC and stored sealed.
   - Why Browserless: Trigger.dev's terms forbid browsing third-party sites from its servers without a proxy
     ("prohibited and will result in account suspension"), and GitHub's terms forbid it on hosted runners. Kyle
     chose Browserless's free plan (Oct 17) over his PC only, an Oracle free server or a spare device at home.
   - CAPTCHA, 2FA or a sign-in page → stop, mark the session, push to Kyle; no cloud pass runs until he exports
     again. His PC executor and the alerts keep running.
   - The System page shows the cloud's state (its last check and when, what to do about it, the export's age) and
     which executor holds the lease; the Activity page shows each move's latest note (a hold, a failure's reason).
     The dashboard can build on both.
   - His PC stays the fallback; the executor lease keeps the two from acting at once.
   - Still to learn on the first probe: whether Yahoo accepts the session from Browserless's address, and how long
     it lasts there.
8. **The Hawks:** the card fills in with the FODS phase (survey, connector, ruleset, NBA model). Points matchups (two-day) and
   a cap sheet need their own screens.

## Open questions (to settle on the mockup)
- ~~Which screen opens first on the phone~~ — **the to-do across leagues on top, the leagues below** (Kyle, Oct 22).
- ~~How many trade ideas to show by default, and which filters matter?~~ — **all of them** (the weekly list is short:
  1-10 so far), with filters for **team, position, shape and "they gain +1/week or more"** (Kyle, Oct 27). A thumbs-up
  is a by-hand "propose this on Yahoo" (Done / Skip) until Yahoo's trade pages are captured and trades join the
  ladder; then the same button queues it for Approve. Accept / Reject on pending offers work the same way.
- ~~Which channels scan results go to~~ — **ntfy push + the to-do** (Kyle, Oct 29).
- Which ATMFL War Room panels to keep: the projection breakdown per player, the schedule strip, the league table with
  power ratings, the scorecard.
