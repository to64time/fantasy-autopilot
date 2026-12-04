# Handoff — Thu Dec 3, 2026, about 4:45 PM PST (Session 5d: build E, the open offers list; buyouts recorded as disputed)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md` (4u-5d; Session 5b has every grade with its numbers). Decisions: `docs/DECISIONS.md`.

## Live now
- **The worker runs `20261203.3` (`f4ad060`, deployed Thu Dec 3, 3:53 PM PST)**: everything through PR #179. **Build E
  is on branch `claude/modest-hopper-a5mdui`** (PR opened this session; after its CI passes: merge, then Deploy jobs;
  no Set up database needed). Set up database and Deploy start from a cloud chat (`gh api -X POST
  .../actions/workflows/<file>/dispatches -f ref=main`).
- HypeSeason (Yahoo): every lineup waits for Kyle's Approve; the PC executor loops (lease `pc:DESKTOP-L652VNE:30596`).
  Hawks (Fantrax): lineups on `auto`; Thu runs done.
- **Build E, the open offers list (Kyle: "Button + 7 days quiet", "Page + push on reply", "Top of Trades page"):** Kyle's
  own DM offers are read like the others' (`detectSentOffers`); one row per conversation at the top of the Hawks Trades
  page with whose move, a warning when a player is in two open offers, Done / Dead / Reopen, rows quiet 7 days closed on
  their own; one push when a team answers an offer whose player is offered elsewhere. Inquiries now catch "Anyone
  interest you on my team for Kuzma?". Until the first Slack read after the deploy the page shows the old list.
- Builds A (withheld salary) and C (re-sign or walk) live since 5c, not yet looked at in a browser; ESPN's injury read
  verified through the `site.web.api` mirror.
- Payroll **$201,578,270, $1.15M over the tax line** (fee $47.45); 14 of 15 after Wed's two trades (Poole → Ayton + 2
  2nds; Isaiah Jackson → Simmons + Keon Johnson + 2 2nds).

## Broken or waiting
- **Trade deadline Jan 15** (commissioner, Dec 1); Fantrax's settings said Dec 31: a trade after it may need Memphis.
  **Jan 1: last day to extend a final-year contract (Kuzma)** and two-way announcements. Nothing else within 14 days.
- Open on purpose: kicker / QB play-rate study, ideas-search CPU, query bounds, NBA max ages, unused ingest sources;
  #174's, A's and C's site changes not checked in a browser. Yahoo: BUG-110 and seven skipped real-page tests need a
  capture from Kyle's PC. Kyle's own offers are read from one-to-one DMs only (not group DMs or channel threads); a
  messy counter (Denver's "the 1st to be your 2029") is flagged, not pinned.

## Waiting on Kyle (sent only on his say-so; nothing posted on WordPress)
- **Thybulle** (sell by Jan 15 for a 2nd), four offers out Thu: Keith (CHA, no reply), Mikey (BOS, no reply), Mike
  (NOP: "Ill think about it", "I dont wanna give away all my picks"), Sam (DEN: wants the bigger Thybulle + Kuzma deal
  but "I gotta know extension numbers", and only Kyle can ask the agent). If two say yes, Kyle takes one and backs out of
  the others; the open offers list now shows the conflict.
- **Kuzma:** Billy (3:50 PM): "I'll look at Kuzma"; the other party may also talk extension with him. **Dallas (Noah,
  4:06 PM) asked what Kyle likes for Kuzma:** the answer was Walter + Ausar Thompson + the DEN 2030 1st, Huerter as
  salary (Kuzma + Simmons, +5.11 after salary with $12.16M of Kuzma kept; legal only if matching counts the salary that
  moves). Reply drafted in chat, not sent. Indiana passed (LaRavia only). Phoenix (Hart + Wells + 2030 1st, +5.5) stays
  the screen's best.
- **Achiuwa:** the Knicks passed (2:26 PM: "I'll have to pass"; mark that row Dead); the Lakers' Mykhailiuk + Jordan +
  Reese waits (+4.8 after salary, needs at least $4.9M kept).
- **Commissioner questions, no DM yet:** dead money in next season's totals; two-ways toward the 15; which salary the
  matching uses when salary is withheld (`withheld-salary`); **whether a buyout's remainder can be stretched**
  (`buyouts`, disputed: CBA Pg. 10 says up to five years, Billy says no). Also drafted, not posted: the question to Joey
  (regular season end Feb 10? lottery format). League fees unpaid on FODS (about $42). On hold: dead salary for picks.
- The plan by player: hold Peterson, Essengue, Ejiofor; Achiuwa only for a first or a young piece; sell Thybulle and
  Kuzma by Jan 15; Trent as filler; let the expiring deals go; Thomas kept until summer 2027.

## Next
1. Merge build E once CI passes and run Deploy jobs; after the next Slack read, look at the list on the live Trades page
   (mark the Knicks Dead) and check the talk snapshot has `sent` and `offerThreads`.
2. Billy's Kuzma numbers, once he answers: `leagues/hawks/front-office.json` `quotes` (date, wording, each season),
   deploy, re-grade Sam's bigger version and Dallas's; read tonight's `hawks-league` `resign.note` (build C's first sweep).
3. The trade answers (Keith, Mikey, Mike, Sam, Noah, the Lakers). FO-1c after Dec 15 (`docs/NBA-FINISH-ODDS.md`);
   builds B, D, F when Kyle picks.
- Cloud sessions run on the **`fantasy-autopilot` environment** (Node's fetch needs `NODE_USE_ENV_PROXY=1`).
