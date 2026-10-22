# Build plan — summary of decisions

Full plan (Claude doc): https://claude.ai/artifact/5kFR52eRsZ2G9PzBDQWvbx. This file mirrors its decisions for coding sessions.
Last synced: 2026-10-10.

## Decisions (Kyle, Oct 10 2026)
| Topic | Decision |
| --- | --- |
| Leagues | HypeSeason (Yahoo NFL, ATMFL2013, id 751011, team 6) and Atlanta Hawks (FODS NBA dynasty, 30 teams, H2H points: Kyle, Oct 20 2026, was categories). Shivnen (Sleeper) out of scope |
| First release | HypeSeason (NFL) |
| Yahoo | Browser automation, reads and writes, on Kyle's team (revised Oct 10, night). Same ladder, guardrails and verify-by-re-read as FODS. Executor on Kyle's machine by default. API application skipped for now |
| Yahoo account | Also Kyle's main email — Kyle accepted the suspension risk; prefer his own machine's browser over a cloud IP |
| Hawks | Browser automation with Kyle's FODS login; every move is on FODS; cloud browser first, PC fallback |
| Ramp-up | Observe 1 week → lineups/IR → waivers after 2 clean weeks → trades last |
| Trades | Auto-reject clearly losing offers; draft good proposals; Kyle approves every send (Yahoo: all via alerts) |
| Always needs approval | Irreversible Hawks cap moves; dropping a "valuable" player (built Oct 11: protected, this week's starter, ranked startable on an earlier weekly consensus page within the last month, or 10+ pts over the best free agent for the rest of the season, K/DEF excluded; margin in `leagues.json`, Kyle to confirm); big FAAB bids (HypeSeason has no FAAB) |
| Late scratches | Auto-swap then alert (Yahoo: alert with the exact swap) |
| K/DEF | Stream only when projected gain clears a threshold (default 1.5 pts) |
| Projections | Free sources only; own model; Yahoo projections not used; FantasyPros consensus file included (personal use, Kyle's choice) |
| Hosting | $0: Trigger.dev free (jobs + Playwright), Vercel Hobby (site), Supabase free (Postgres + files), GitHub Actions (nightly batch), ntfy + Slack (alerts) |
| Stack | TypeScript everywhere |
| Alerts | Phone push (ntfy, with Approve/Reject buttons) + Slack DM |
| NBA data | Decide at the start of the NBA phase (NBA.com terms bar fantasy use) |
| Budget | $0/month for now; nothing paid without Kyle's OK |
| Who clicks | Kyle (Oct 21 2026): sessions take over his computer and do browser and console tasks for him (Trigger.dev, Vercel, Supabase, DevTools, Fantrax and Yahoo pages), never hand him a click list. Needs a chat with his computer attached (Claude desktop app, Computer use on). Secret values only: he presses Ctrl+C / Ctrl+V himself at the moment named, so no secret ever enters a chat |

## Capability table (verified Oct 10, 2026)
| Action | Yahoo read | Yahoo execute | FODS read | FODS execute |
| --- | --- | --- | --- | --- |
| Settings, rosters, lineups | Browser (Kyle's login) | Browser, per the ladder | Browser (survey pending) | Browser (survey pending) |
| Waivers, add/drop | Browser | Browser, after 2 clean weeks | Browser | Browser |
| Trades | Browser | Browser; Kyle approves sends | Browser | Browser; Kyle approves sends |
| Contracts, cap | n/a | n/a | Browser | Browser; irreversible needs approval |

## HypeSeason league facts (from ATMFL)
- Lineup: QB, RB×2, WR×2, TE, W/T, W/R, K, DEF; 6 bench; no IR slot.
- Scoring: 0.02/pass yd, 6/pass TD, −3/INT, 0.05/rush & rec yd, 0.5 PPR, 6/TD, 2/2-pt, no fumble penalty; K 3/3/3/4/5 + 1/PAT;
  DEF sack 1, INT 3, fum rec 3, TD 6, safety 2, block 2, ST TD 6, PA brackets 10/7/4/1/0/−1/−4.
- Waivers: 2-day rolling, no FAAB, no add limits. Trades: league vote, deadline 2026-11-28. Playoffs: 6 teams, Weeks 15–17.

## Data sources
NFL (in use or planned): nflverse releases (stats, snaps, injuries, schedules with lines; CC-BY-4.0, credit FTN data),
ffopportunity expected points, Sleeper projections (undocumented endpoint, non-commercial), FantasyPros consensus via
DynastyProcess CSV (personal use): the weekly ranks (`fp_latest_weekly.csv`, daily) and, for the later-week rank
(MODEL.md → "The later-week rank"), the rest-of-season ranks (`db_fpecr_latest.csv`, Friday scrapes; same terms, Kyle's
choice), The Odds API free key (500 credits/month). Not used: ESPN (Disney terms ban scrapers
and AI use), NFL.com (terms ban systematic retrieval), Yahoo projections.
NBA (decide in NBA phase): official injury-report PDFs and cdn.nba.com (NBA.com terms bar fantasy use), DARKO, Hashtag
Basketball; Basketball-Reference only for manual checks; not Spotrac/RealGM/ESPN.

## Models (v1)
- NFL: equal-weight average of available projection sources (research: averaging beats single sources; tuned weights don't
  help) + usage layer (snaps, routes, xFP) + market layer (implied totals, props) + calibration slopes (RB 0.91, WR 0.75,
  TE 0.72; QB bias fix) + availability from status/practice, set at inactives. Ignore gaps < 1 pt, SOS/FPA, kicker averages.
- NBA: P(plays) × minutes × per-minute rates × pace; DARKO priors; usage redistribution; back-to-back rest policy;
  H2H points (Oct 20 2026: the league scores points, so G-scores and category odds are dropped; win odds come from simulated
  matchup point totals over each two-day matchup); dynasty value with aging curve and contract surplus.
- Evaluate point-in-time against baselines (single source, consensus-rank lineup, Kyle's actual lineup).

## Roadmap
| Phase | Dates | Done when |
| --- | --- | --- |
| 0 Foundations | Oct 10–14 | CI green; HypeSeason re-scored points match Yahoo ✅; ledger + DB schema; FODS survey |
| 1 NFL Release 1 | Oct 14–22 | Legal lineups always; 4 alert times fire in Week 6 observation; backtest ≥ consensus baseline |
| 2 Hawks connect + observe | Oct 15–Nov 8 | FODS read 7 days clean; CBA rules accepted/flagged; cap math matches FODS |
| 3 Hawks execution ladder | from Nov 9 | Every executed move confirmed by re-read; zero duplicates |
| 4 HypeSeason expansion | Week 9 → playoffs | Waiver claim alerts ✅, trade grades ✅, playoff planning ✅ (bracket odds, playoff-weighted values, stashes, valuable-player guardrail; built Oct 11, live from Week 9 with the waiver rung) |
| 5 Yahoo read API | if Kyle applies | API state matches manual import |
| 6 Offseason | 2027 | Hawks draft/FA/RFA/cap planner |
| 7 More sports/platforms | later | New league = connector + ruleset, no other code changes |
