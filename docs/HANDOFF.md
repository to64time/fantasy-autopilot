# Handoff — Thu Dec 3, 2026, about 3:15 PM PST (Session 5c: build A live; ESPN's injury read fixed in a PR; build C next)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md` (4u-5c; Session 5b has every grade with its numbers). Decisions: `docs/DECISIONS.md`.

## Live now
- **The worker runs `20261203.1` (`32cfbec`, deployed Thu Dec 3, 2:56 PM PST)**; everything through PR #176 runs, and
  the site built #176 (Vercel ready). Set up database and Deploy start from a cloud chat (`gh api -X POST
  .../actions/workflows/<file>/dispatches -f ref=main`).
- HypeSeason (Yahoo): every lineup waits for Kyle's Approve; the PC executor loops (lease `pc:DESKTOP-L652VNE:30596`).
  Hawks (Fantrax): lineups on `auto`; Thu 9:00 AM save confirmed; the 3:00 PM and pre-tip runs booked.
- **Two trades made by Kyle (Wed Dec 2):** Poole to Indiana for Ayton ($30.0M, expiring) + IND 2031 and 2032 2nds;
  Isaiah Jackson to New Orleans for Simmons ($5.39M) + Keon Johnson ($12.0M), both expiring, + NO 2031 and 2033 2nds
  (Jackson's $50.3M after this season gone). Payroll **$201,578,270, $1.15M over the tax line** (fee $47.45); 14 of 15.
- **Build A, withheld salary in the trade checker (Kyle: "lets start with a"), live (PR #176 with Session 5b's docs; CI
  green; not yet looked at in a browser):** a kept amount is judged on both readings of
  `withheld-salary` (full salaries / the salaries that move; unclear when they differ), the payrolls as the league's
  books count them, the least to keep under each reading with both payrolls and the Hawks' fee after; the Trades
  page's "I keep" / "They keep" fields and "Grade with it kept" link; the brainstorm tries the least first. Checked on
  Session 5b's hand work: Sam's counter $12.15M of Kuzma (by hand about $12.2M; on the full salaries nothing fits), the
  Lakers' Achiuwa $3.42M (the old hint $4.902M), Jackson-NOP $4.055M. Contract review page:
  https://claude.ai/artifact/BiAnm8x2eXxxPBJY9fjSzk.

## Broken or waiting
- **ESPN's live injury read refused every run since Wed 3 PM PT** (Akamai 403 on `site.api.espn.com`; the page
  fallback cut off by the page's reload); lineups still save on the daily file (`nba-injuries`). **Fixed in the PR of
  Thu 3:15 PM** (Kyle: "ESPN then c"): the `site.web.api.espn.com` mirror (it kept answering the nightly news read),
  fetches from the settled page, then the page's own tables, all in one connection. Unverified until a run after the
  merge and Deploy: `nba-injuries-live` `route` / `how` / `refused` say which route answered.
- **Trade deadline Jan 15** (commissioner, Dec 1); Fantrax's settings said Dec 31: a trade after it may need Memphis.
  **Jan 1: last day to extend a final-year contract (Kuzma)** and two-way announcements. Nothing else within 14 days.
- Open on purpose from the Dec 1 audit: kicker / QB play-rate study, ideas-search CPU, query bounds, NBA max ages,
  unused ingest sources; #174's site changes not checked in a browser. Yahoo: BUG-110 and seven skipped real-page tests
  need a capture from Kyle's PC.

## Waiting on Kyle (all sent on his say-so; nothing posted on WordPress)
- **Thybulle** (sell by Jan 15 for a 2nd; "im not getting a first for him"). Four offers out, Thu:
  - Keith (CHA, 11:28 AM): Thybulle for one 2nd, his pick (+5.5 to +7.0 after salary). No reply.
  - Mikey (BOS, 11:52 AM): Lonzo Ball + one 2nd (+5.4 to +7.0). No reply.
  - Mike (NOP, 12:15 PM): Gary Harris + one 2nd (+5.4 to +6.9). Mike: "Ill think about it", "I dont wanna give away all
    my picks"; Kyle (12:19 PM, himself): "do u want to win a title this year or waste a year of luka".
  - Sam (DEN, 11:54 AM): Patrick Williams + a 2nd (+7.0). Sam countered (12:45 PM) Thybulle + Kuzma for Williams + Zach
    Collins ($15.4M, $16.1M 2027-28) + a 1st; Kyle (12:57 PM): only with the DEN or TOR 2029 1st and about $12M of Kuzma
    kept (+6.1 after salary; +9.1 if Kuzma would walk in the summer), else Thybulle for Williams + a 2nd. **Sam (2:03
    PM): "more interested in the bigger but I gotta know extension numbers"**; he cannot ask the agent: "It would have to
    be from you". If two say yes, Kyle takes one and backs out of the others before anything is posted.
- **Kuzma:** **message sent to Billy (Billy the Kid Sports Agency, DM Thu 2:18 PM PST, on Kyle's say-so)**: Kuzma's
  extension numbers (Kyle might move him) and how buyouts work. Gino (IND) offered only LaRavia; Kyle passed (12:57 PM),
  Gino: "Sure thing". The screen's best stays PHX Josh Hart + Jaylen Wells (+ their 2030 1st), +3.7 / +5.5 after salary.
- **Achiuwa:** the Knicks (Dayton) answer Bagley + Proctor, no picks, by end of day (+0.8 on points, +11.2 after salary);
  the Lakers' Mykhailiuk + Jordan + Reese waits (+4.8 after salary, needs at least $4.9M kept).
- **On hold (Kyle: "ok lets hold off on that"):** taking dead salary (players with no NBA team) for picks.
- The plan by player: hold Peterson, Essengue, Ejiofor; Achiuwa only for a first or a young piece; sell Thybulle and
  Kuzma by Jan 15; Trent as filler; let Bogdanovic, Williams, Topic, Anthony, Ayton, Simmons, Keon Johnson expire;
  Thomas kept until summer 2027 (waive with the pull-forward, or move him with salary kept).
- Drafted for Kyle to post when he chooses: the question to Joey (regular season end Feb 10? lottery format). League
  fees unpaid on FODS (about $42). Commissioner questions, no DM yet: dead money in next season's totals, two-ways toward
  the 15, which salary the matching uses when salary is withheld (`withheld-salary`).

## Next
1. Merge the ESPN PR (CI), Deploy jobs, and read the next Hawks run's `nba-injuries-live` (route and players).
2. **Build C** (Kyle: "ESPN then c"): re-sign or walk per player in the dynasty grade (`docs/BUILD-QUEUE.md` →
   "Proposed Dec 3"); ask him its choices as multiple choice; use Billy's Kuzma quote once it comes.
3. The trade answers (Keith, Mikey, Mike, Sam, the Knicks); look at Sam's counter on the live Trades page with "I keep"
   once. FO-1c after Dec 15 (pre-registered; `docs/NBA-FINISH-ODDS.md`); B, D-F when Kyle picks.
- Cloud sessions run on the **`fantasy-autopilot` environment** (Node's fetch needs `NODE_USE_ENV_PROXY=1`).
