# Handoff — Thu Dec 3, 2026, about 4:05 PM PST (Session 5c: builds A and C live; ESPN's injury read fixed and verified)

One page, rewritten at every milestone (CLAUDE.md → Conventions). How we got here: `docs/history/sessions-2026-11.md`
(Sessions 4d-4t), `sessions-2026-12.md` (4u-5c; Session 5b has every grade with its numbers). Decisions: `docs/DECISIONS.md`.

## Live now
- **The worker runs `20261203.3` (`f4ad060`, deployed Thu Dec 3, 3:53 PM PST)**; everything through PR #179 runs, and
  the site built #179 (Vercel ready). Set up database and Deploy start from a cloud chat (`gh api -X POST
  .../actions/workflows/<file>/dispatches -f ref=main`).
- HypeSeason (Yahoo): every lineup waits for Kyle's Approve; the PC executor loops (lease `pc:DESKTOP-L652VNE:30596`).
  Hawks (Fantrax): lineups on `auto`; Thu 9:00 AM, 3:00 PM and 4:00 PM pre-tip runs done.
- **Two trades made by Kyle (Wed Dec 2):** Poole to Indiana for Ayton ($30.0M, expiring) + IND 2031 and 2032 2nds;
  Isaiah Jackson to New Orleans for Simmons ($5.39M) + Keon Johnson ($12.0M), both expiring, + NO 2031 and 2033 2nds
  (Jackson's $50.3M after this season gone). Payroll **$201,578,270, $1.15M over the tax line** (fee $47.45); 14 of 15.
- **Build A, withheld salary in the trade checker (PR #176; not yet looked at in a browser):** a kept amount is judged
  on both readings of `withheld-salary`, with the least to keep under each and the Hawks' fee after; the Trades page's
  "I keep" / "They keep" and "Grade with it kept"; the brainstorm tries the least first.
- **ESPN's live injury read fixed and verified (PR #178, Kyle: "ESPN then c"):** the Thu 4:00 PM pre-tip run read 101
  players from the `site.web.api.espn.com` mirror (`how: address`), `site.api.espn.com` still refusing (Akamai 403,
  kept in `refused`); the settled page and its tables stay behind it as further routes.
- **Build C, re-sign or walk (PR #179; Kyle's four answers: "League rate", "Walk", "Tell a chat", "Trades page +
  ideas"; not yet looked at in a browser):** past his deal a player counts on my side only if he re-signs: mine by the
  contracts board's call, a player I'd get walks, a switch per traded player on the Trades page with both numbers; a
  re-sign costs an agent's quote (`front-office.json` `quotes`, none yet) else the board's going rate on his value; the
  nightly ideas, brainstorm and inquiry counters use the board's plan from tonight's sweep (`hawks-league` `resign`).
  Not modelled: a buyout quote.

## Broken or waiting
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
1. Read tonight's `hawks-league` `resign.note` (the first sweep with build C) and the Trades page's re-sign lines on a
   trade with Ayton or Kuzma.
2. Billy's Kuzma numbers, once he answers: record them in `leagues/hawks/front-office.json` `quotes` (date, wording,
   each season's salary), deploy, and re-grade Sam's bigger version with them (Sam: "I gotta know extension numbers").
3. The trade answers (Keith, Mikey, Mike, Sam, the Knicks); look at Sam's counter on the live Trades page with "I keep"
   once. FO-1c after Dec 15 (pre-registered; `docs/NBA-FINISH-ODDS.md`); B, D-F when Kyle picks.
- Cloud sessions run on the **`fantasy-autopilot` environment** (Node's fetch needs `NODE_USE_ENV_PROXY=1`).
