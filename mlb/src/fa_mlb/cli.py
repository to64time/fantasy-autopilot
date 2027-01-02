"""fa-mlb: the data layer's commands.

  fa-mlb probe                       which sources answer, how fast, and what the policy allows
  fa-mlb ids [--seasons 2024,2025,2026]   build the crosswalk into the lake and print coverage
  fa-mlb txns --start D --end D      load transactions (MLB orgs, all levels) into the lake
  fa-mlb seed --date 2024-01-01      the 30 clubs' 40-man rosters on a date (the state transactions start from)
  fa-mlb asof --at 2025-07-02T13:00-04:00 [--team 113]   roster states as known at a moment
  fa-mlb callups --season 2025       first call-ups on record (the call-up model's targets)
  fa-mlb offers                      the trade agent's offer sheet from the trade finder's tables
  fa-mlb money [--write-fixture fixtures/models/mlb-money-2027.json]
                                     Gwinnett's payroll 2027-2031: tax room each season, releases, extensions,
                                     restructures (docs/BASEBALL-MONEY.md)
  fa-mlb fypd [--year 2026]          the draft class for the rookie draft day board (fixtures/models/mlb-fypd-2026.json)
  fa-mlb pitches pull [--until 07:00] [--minutes N] [--max-requests N] [--levels MLB,AAA] [--seasons 2015-2026]
                                     every MLB pitch since 2015 and Triple-A since 2022 from Savant, resumable
  fa-mlb pitches pack | status | build | verify --level MLB --season 2025
                                     fold day files into the store; what is kept; the season tables the projections
                                     read; a check against Savant
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path
from datetime import date, datetime, timedelta

from . import idmaps, lake, pit, savant, statsapi
from .http import PoliteClient
from .sources import SOURCES, PolicyError, load_policy
from .transactions import parse_all


def cmd_probe(client: PoliteClient, _args) -> None:
    y = date.today().year - 1
    checks = [
        ("mlb_statsapi", lambda: len(statsapi.teams(client, (1, 11), y)), "MLB + AAA teams"),
        ("mlb_statsapi", lambda: len(statsapi.season_stats(client, "hitting", 11, y)), f"AAA hitters {y}"),
        ("mlb_statsapi", lambda: len(statsapi.transactions(client, date(y, 7, 1), date(y, 7, 1), 1)),
         f"transactions {y}-07-01"),
        ("savant", lambda: len(savant.summary(client, "AAA", "batter", date(y, 6, 1), date(y, 6, 7))),
         f"AAA Statcast batters, a week of {y}"),
        ("savant", lambda: len(savant.pitch_level(client, "AAA", date(y, 6, 1))), "AAA pitch-level, one day"),
        ("sfbb_idmap", lambda: len(idmaps.sfbb_rows(client)), "SFBB id map rows"),
        ("fantrax_ids", lambda: len(idmaps.fantrax_records(client)), "Fantrax MLB players"),
        ("fangraphs", lambda: client.get("fangraphs", "summary", "https://www.fangraphs.com/api/projections"),
         "FanGraphs projections"),
    ]
    for source, fn, what in checks:
        t0 = time.monotonic()
        try:
            n = fn()
            print(f"ok      {source:<14} {what}: {n} ({time.monotonic() - t0:.1f}s)")
        except PolicyError as e:
            print(f"refused {source:<14} {what}: {e}")
        except Exception as e:  # noqa: BLE001 — a probe reports, it does not stop
            print(f"FAIL    {source:<14} {what}: {e}")
    print("policy:", json.dumps(load_policy()))
    for s in SOURCES.values():
        print(f"  {s.id:<18} automated={s.automated:<9} terms checked {s.checked}")


def cmd_ids(client: PoliteClient, args) -> None:
    seasons = [int(s) for s in args.seasons.split(",")]
    cw, report, ref_rows = idmaps.build_crosswalk(client, seasons)
    con = lake.connect()
    lake.upsert_players(con, ref_rows)
    lake.write_crosswalk(con, cw)
    print(json.dumps(report, indent=2))


def cmd_txns(client: PoliteClient, args) -> None:
    start, end = date.fromisoformat(args.start), date.fromisoformat(args.end)
    raw = statsapi.transactions(client, start, end, sport_id=1)
    con = lake.connect()
    txns, dateless = parse_all(raw)
    n = lake.upsert_transactions(con, txns)
    print(f"{len(raw)} transactions read, {n} new" + (f", {dateless} left out for having no date" if dateless else ""))
    print(con.sql("SELECT kind, state_after, count(*) n FROM fact_transaction GROUP BY ALL ORDER BY n DESC"))


def cmd_seed(client: PoliteClient, args) -> None:
    """40-man rosters of the 30 clubs on a date: the starting state the transactions build on (30 requests)."""
    from .transactions import MLB_TEAM_IDS, inferred_known_at

    on = date.fromisoformat(args.date)
    rosters = {tid: statsapi.roster(client, tid, "40Man", on) for tid in sorted(MLB_TEAM_IDS)}
    con = lake.connect()
    n = lake.seed_rosters(con, on, rosters, inferred_known_at(on))
    print(f"{n} 40-man entries stored for {on}")


def cmd_asof(_client: PoliteClient, args) -> None:
    con = lake.connect()
    at = datetime.fromisoformat(args.at)
    rel = pit.roster_state_asof(con, at)
    if args.team:
        rel = rel.filter(f"team_id = {int(args.team)}")
    print(rel.order("state, mlbam_id").limit(args.limit))
    print(con.sql("SELECT state, count(*) FROM ($q) GROUP BY ALL ORDER BY 2 DESC".replace(
        "$q", pit.ROSTER_STATE_SQL), params={"as_of": at}))


def cmd_callups(_client: PoliteClient, args) -> None:
    con = lake.connect()
    print(pit.first_callups(con, args.season).limit(args.limit))


def cmd_values(client: PoliteClient, args) -> None:
    """Player values for the AAA league: rankings and dollar values under FODS's scoring and contracts."""
    from . import idmaps, lines as L, pt as PT, report

    s = args.season
    data, ppl = L.load(client, [s - 3, s - 2, s - 1], PT.levels())
    proj = PT.project(client, data, ppl, s)
    people, _ = idmaps.stats_people(client, [s - 3, s - 2, s - 1])
    variants = ["rule", "observed"] if args.variant == "both" else [args.variant]
    for v in variants:
        run = report.compute(client, s, v, args.rosters, projections=proj, people=people)
        paths = report.write(run, args.out)
        print(f"{v}: {len(run.players)} players, ${run.price['per_par']:,.0f} a point above replacement, "
              f"{run.link['linked']}/{run.link['fods_players']} FODS players linked")
        for k, pth in paths.items():
            print(f"  {k}: {pth}")


def cmd_pt(client: PoliteClient, args) -> None:
    """Playing time for the season: Marcel's, the share-scaled floor and model v1's one, two and three seasons ahead
    for every projected player, with what drives it (studies/PREREG-playing-time-v1.md, docs/BASEBALL-PLAYING-TIME.md)."""
    from . import lines as L, pt as PT

    s = args.season
    data, ppl = L.load(client, [s - 3, s - 2, s - 1], PT.levels())
    rows = PT.table(client, data, ppl, s, args.rosters)
    paths = PT.write_table(rows, s, args.out)
    model, _spring = PT.model_for(client, s, any(lvl == "AA" for (_y, lvl) in data) and PT.levels()[-1] == 12)
    print(f"{len(rows)} player-sides; model {model['version'] if model else 'none'} "
          f"({json.dumps(model['decisions']) if model else 'Marcel'})")
    for k, pth in paths.items():
        print(f"  {k}: {pth}")


def cmd_offseason(client: PoliteClient, args) -> None:
    """Gwinnett's 2027 offseason and contract planner: tenders, free agents, the plan, QOs, extensions, the
    restructure, releases, money (docs/BASEBALL-OFFSEASON.md)."""
    from . import idmaps, lines as L, offseason as O, pt as PT, report

    s = args.season
    data, ppl = L.load(client, [s - 3, s - 2, s - 1], PT.levels())
    proj = PT.project(client, data, ppl, s)
    people, _ = idmaps.stats_people(client, [s - 3, s - 2, s - 1])
    run = report.compute(client, s, args.variant, args.rosters, projections=proj, people=people)
    b = O.build(run)
    paths = O.write(run, b, args.out)
    print(f"{args.variant}: room ${b['room_fods'] / 1e6:.2f}M on FODS, ${b['room_after_tenders'] / 1e6:.2f}M after "
          f"${b['kept_cost'] / 1e6:.2f}M of tenders; {b['spots']} 40-man spots open")
    for k, pth in paths.items():
        print(f"  {k}: {pth}")


def cmd_money(client: PoliteClient, args) -> None:
    """Gwinnett's money beyond 2027: the payroll 2027-2031 against the line under three readings of it, the releases,
    extensions and restructures that shape it, strength by season (docs/BASEBALL-MONEY.md)."""
    from . import idmaps, lines as L, payroll as P, pt as PT, report

    s = args.season
    data, ppl = L.load(client, [s - 3, s - 2, s - 1], PT.levels())
    proj = PT.project(client, data, ppl, s)
    people, _ = idmaps.stats_people(client, [s - 3, s - 2, s - 1])
    run = report.compute(client, s, args.variant, args.rosters, projections=proj, people=people)
    today = date.fromisoformat(args.today) if args.today else date.today()
    b = P.build(run, today=today)
    paths = P.write(run, b, args.out)
    if args.write_fixture:
        paths["fixture"] = P.write_fixture(run, b, args.write_fixture)
    base = b["baseline"]
    print(f"{args.variant}: ${run.price['per_par']:,.0f} per PAR; contract changes applied: {', '.join(b['changed']) or 'none'}")
    for which in ("as_is", "planned"):
        print(f"  {which.replace('_', ' ')} ({base} line):")
        for r in b["money"][which][base]:
            print(f"    {r['season']}: ${r['payroll_m']:7.2f}M  room ${r['room_m']:7.2f}M  real ${r['real_dollars']:6.2f}"
                  + (f"  offense {r['offense']}" if r['offense'] else ""))
    for r in b["release_picks"]:
        print(f"  release {r['player']:22s} {r['year']} by {r['release_by']}: saves ${r['saves_m']}M gives up "
              f"${r['gives_up_m']}M net ${r['net_m']}M {'ON PLAN' if r['on_plan'] else ''}")
    for e in b["moves"].extensions:
        print(f"  extend  {e['player']:22s} in {e['window']}: {e['from']}-{e['to']} at ${e['aav'] / 1e6:.2f}M")
    for r in b["restructure_picks"]:
        print(f"  restructure {r['player']} ({r['league_year']}): ${r['amount_m']}M of {r['from']} to {r['to']}")
    for r in b["strength"]:
        print(f"  {r['season']}: Gwinnett {r['gwinnett_par']} PAR ({r['gwinnett_par_without_bids']} without bids), "
              f"#{r['league_rank']} league, #{r['division_rank']} NL East, best rival {r['best_rival']} "
              f"{r['best_rival_par']}; holes {','.join(r['holes']) or '-'}")
    for k, pth in paths.items():
        print(f"  {k}: {pth}")


def cmd_bids(client: PoliteClient, args) -> None:
    """Gwinnett's free-agent bids priced against the other 29 teams' payroll room and need: likely prices, walk-aways,
    when to bid (docs/BASEBALL-FA-BIDS.md). `--write-plan` rewrites the offseason autopilot's bid list."""
    from . import bids as B, idmaps, lines as L, pt as PT, report

    s = args.season
    data, ppl = L.load(client, [s - 3, s - 2, s - 1], PT.levels())
    proj = PT.project(client, data, ppl, s)
    people, _ = idmaps.stats_people(client, [s - 3, s - 2, s - 1])
    run = report.compute(client, s, args.variant, args.rosters, projections=proj, people=people)
    b = B.build(run)
    paths = B.write(run, b, args.out)
    gw = b["gwinnett"]
    print(f"{args.variant}: payroll ${gw['payroll'] / 1e6:.2f}M + tenders ${gw['tenders'] / 1e6:.2f}M; "
          f"${gw['budget'] / 1e6:.2f}M for bids under the ${gw['ceiling'] / 1e6:.0f}M ceiling; "
          f"{len([p for p in b['picks'] if p.role == 'primary'])} primaries at ${b['cost']['likely'] / 1e6:.2f}M likely, "
          f"${b['cost']['walk_away'] / 1e6:.2f}M at the walk-aways; NL East {b['before']['division_rank']} -> "
          f"{b['after']['division_rank']}")
    for p in b["picks"]:
        t = p.t
        print(f"  {p.role:7s} {t.timing:6s} {t.name:24s} {t.years}y ${t.aav / 1e6:6.2f}M ({t.points:5.1f} pts) "
              f"walk ${t.walk_aav / 1e6:6.2f}M ({t.walk_points:5.1f}); likely {t.likely:5.1f} high {t.high:5.1f} "
              f"{t.top.team if t.top else '-'}" + (f"; {t.qo_team}'s QO " + (f"costs ${t.qo_cost / 1e6:.1f}M" if t.qo_cost else "kept by Kyle")
                 if t.qo_team else ""))
    picked = {p.t.name for p in b["picks"]}
    for t in b["targets"]:
        if t.qo_team and t.name not in picked:
            print(f"  not in the plan: {t.name}: {t.why}")
    for k, pth in paths.items():
        print(f"  {k}: {pth}")
    if args.write_plan:
        only = {n.strip() for n in args.only.split(",") if n.strip()} if args.only else None
        try:
            print(f"  plan: {B.write_plan(b, args.write_plan, force=args.force, only=only)}")
        except B.PlanRefused as e:
            print(f"  plan: {e}")
            raise SystemExit(2)


def cmd_trades(client: PoliteClient, args) -> None:
    """Gwinnett's trade finder: fair gets, salary moves, Woodruff and the bad contracts, young talent
    (docs/BASEBALL-TRADES.md). Starts from the offseason plan Kyle picked (its signings and budget)."""
    from . import idmaps, lines as L, offseason as O, pt as PT, report, trades as T

    s = args.season
    data, ppl = L.load(client, [s - 3, s - 2, s - 1], PT.levels())
    proj = PT.project(client, data, ppl, s)
    people, _ = idmaps.stats_people(client, [s - 3, s - 2, s - 1])
    run = report.compute(client, s, args.variant, args.rosters, projections=proj, people=people)
    inputs = O.load_inputs()
    b = None if args.today else O.build(run, inputs)
    signed, left, plan = ([], None, None) if b is None else T.plan_in_force(run, inputs, b)
    res = T.find(run, inputs, signed=signed, budget_2027=left)
    res["plan"] = plan
    if b is not None:
        res["respend"] = T.respend(run, inputs, b, res["package"])
    paths = T.write(run, res, args.out)
    if args.offers:
        from . import trade_offers as TO

        paths["offers"] = TO.write(TO.from_result(res, run, base="today" if args.today else "plan"), args.offers)
    pk = res["package"]
    print(f"{args.variant}: {len(res['all_ideas'])} fair gets ({len(res['ideas'])} listed), {len(res['moves'])} salary "
          f"moves; together {len(pk['deals'])} deals, {pk['dpar'][0]:+.1f} lineup points in {s}, "
          f"${pk['dsal'][0] / 1e6:+.2f}M of {s} salary")
    for k, pth in paths.items():
        print(f"  {k}: {pth}")


def cmd_offers(_client: PoliteClient, args) -> None:
    """The trade agent's offer sheet (leagues/baseball/trade-offers.json) from the trade finder's saved tables and the
    FODS rosters read, without a model run (docs/BASEBALL-TRADE-AGENT.md)."""
    from . import fods, trade_offers as TO

    rosters = fods.rosters_path(args.rosters)
    sheet = TO.from_tables(args.trades, rosters, args.season, args.variant, args.as_of)
    path = TO.write(sheet, args.out or TO.OFFERS_PATH)
    by = {s: sum(1 for o in sheet["offers"] if o["source"] == s) for s in TO.SOURCES}
    print(f"{len(sheet['offers'])} offers as of {sheet['asOf']} ({', '.join(f'{n} {s}' for s, n in by.items())}): {path}")


def cmd_prospects(client: PoliteClient, args) -> None:
    """The draft and prospect board (docs/BASEBALL-DRAFT.md): today's prospects valued from their minor-league line
    (studies/PREREG-prospects-v1.md), the 2026 class by the draft curve, Gwinnett's six picks inside the bonus pool."""
    from . import idmaps, lines as L, prospects as X, pt as PT, report

    s = 2027
    data, ppl = L.load(client, [s - 3, s - 2, s - 1], PT.levels())
    proj = PT.project(client, data, ppl, s)
    people, _ = idmaps.stats_people(client, [s - 3, s - 2, s - 1])
    run = report.compute(client, s, "rule", args.rosters, projections=proj, people=people)
    b = X.build_board(client, run)
    paths = X.write_board(b, args.out)
    st = b["study"]
    print(f"model {b['model']} (Spearman M1-B1: hitters {st['m1_minus_b1']['H']:+.3f}, pitchers "
          f"{st['m1_minus_b1']['P']:+.3f}); {len(b['prospects'])} prospects valued; {len(b['class'])} signed 2026 picks")
    for k, pth in paths.items():
        print(f"  {k}: {pth}")


def cmd_fypd(client: PoliteClient, args) -> None:
    """The 2026 class for the rookie draft day board (docs/BASEBALL-DRAFT-DAY.md): every signed pick with his real bonus
    and his value (the draft curve read as studies/PREREG-fypd-v1.md chose), into fixtures/models/mlb-fypd-2026.json."""
    from pathlib import Path

    from . import fypd as F, scoring
    rs = scoring.variant(scoring.load_ruleset(), "rule")
    fx = F.build_fixture(client, rs, args.year, args.summary)
    path = F.write_fixture(fx, Path(args.out) if args.out else F.FIXTURE)
    top = sorted(fx["players"], key=lambda p: -p["valueM"])[:5]
    print(f"{len(fx['players'])} signed {args.year} picks, reading '{fx['reading']}', $ a point "
          f"{fx['inputs']['price_per_par']:,.0f}: {path}")
    for p in top:
        print(f"  #{p['pick']} {p['name']} ({p['kind']}, ${p['bonus'] / 1e6:.2f}M): ${p['valueM']:.1f}M")


def _seasons(spec: str | None) -> list[int] | None:
    """"2015-2026" or "2024, 2025" as a list of seasons; no spec is None, which the callers read as every season.
    The one parser for `pitches pull` and `matchups pull` (audit B-61: a second copy without the None case replaced
    this one and `pitches pull` with no --seasons crashed)."""
    if not spec or not spec.strip():
        return None
    out: list[int] = []
    for part in spec.split(","):
        a, _, b = part.strip().partition("-")
        out.extend(range(int(a), int(b.strip() or a) + 1))
    return out


def cmd_pitches(client: PoliteClient, args) -> None:
    """Pitch-level Statcast (docs/MLB-PITCHES.md): the pull Kyle's data card allowed, its state, its season tables."""
    import sys
    from pathlib import Path

    from . import pitches as PX

    root = Path(args.root) if args.root else PX.root_dir()
    store = None if args.no_store else (Path(args.store) if args.store else PX.store_dir())
    if store is not None and not store.parent.exists():
        store = None  # no project files here (a PC checkout): the working folder is the only copy
    kept = store if store is not None and (store / "manifest.jsonl").exists() else root
    say = lambda m: print(f"{datetime.now():%H:%M:%S} {m}", flush=True)  # noqa: E731
    if args.action == "pull":
        start = client.now()
        deadline = PX.deadline_from(args.until, args.minutes, start)
        levels = args.levels.split(",") if args.levels else None
        try:
            res = PX.pull(client, root, levels, _seasons(args.seasons), deadline, args.max_requests, log=say,
                          store=store)
        except PX.PullStopped as e:
            print(f"not started: {e}")
            sys.exit(2)
        print(json.dumps(res))
        if args.build and res["ok"]:
            kept = store if store is not None else root
            for k, pth in PX.build(kept).items():
                print(f"  {k}: {pth}")
        if res["stopped"] and res["stopped"].startswith("refused"):
            sys.exit(3)
    elif args.action == "pack":
        if store is None:
            print("no store to pack into")
            sys.exit(2)
        PX.pack(root, store, log=say)
    elif args.action == "status":
        rows = PX.status(client, kept)
        for r in rows[:-1]:
            print(f"  {r['level']} {r['season']}: {r['done']:4d}/{r['days']:4d} days, {r['pitches']:>9,} pitches, "
                  f"{r['mb']:7.1f} MB")
        t = rows[-1]
        print(f"  {t['pending']} days to go, about {t['hours_left']} hours at {t['seconds_per_request']}s a request")
    elif args.action == "build":
        for k, pth in PX.build(kept).items():
            print(f"  {k}: {pth}")
    elif args.action == "verify":
        print(json.dumps(PX.verify(client, args.level, args.season, kept), indent=2))


def cmd_spring(client: PoliteClient, args) -> None:
    """Gwinnett's Opening Day roster plan (docs/BASEBALL-SPRING.md): the 26-man from a simulated season, the depth
    chart, options, the 40-man with the offseason plan's tenders and signings, the limits, prospect call-up timing."""
    from . import idmaps, lines as L, pt as PT, report, spring as SP

    s = args.season
    data, ppl = L.load(client, [s - 3, s - 2, s - 1], PT.levels())
    proj = PT.project(client, data, ppl, s)
    people, _ = idmaps.stats_people(client, [s - 3, s - 2, s - 1])
    run = report.compute(client, s, args.variant, args.rosters, projections=proj, people=people)
    names = [n for n in (args.signings or "").split(";") if n.strip()] or None
    res = SP.build(run, client, roster=args.roster, prospects=args.prospects, signings=names, lines=data)
    paths = SP.write(res, run, args.out)
    for sc in res["scenarios"]:
        hit = sum(1 for m in sc.active if m.role == "H")
        print(f"{sc.key}: {sc.total:,.0f} season points from {len(sc.active)} on the 26-man ({hit} hitters, "
              f"{len(sc.active) - hit} pitchers); 40-man {sc.forty + len(sc.adds_to_40)}/{res['rules'].forty_max}")
    for k, pth in paths.items():
        print(f"  {k}: {pth}")


def cmd_matchups(client: PoliteClient, args) -> None:
    """The in-season pitching plan's inputs (docs/BASEBALL-PITCHING.md): `pull` MLB's day-by-day pitching lines and
    season schedules (the study's starts), `file` the matchup file the worker reads
    (fixtures/models/mlb-matchups-<season>.json; the study's adopted arm, last season's batting by pitcher hand, parks,
    hands, rotation weights)."""
    from . import matchups as MU, starts as ST

    if args.action == "pull":
        ST.pull_lines(client, _seasons(args.seasons) or [], log=print)
        return
    out = Path(args.out or MU.HERE.parent / "fixtures" / "models" / f"mlb-matchups-{args.season}.json")
    data = MU.write_matchup_file(args.season, out)
    print(f"{out}: arm {data['model']['arm']}, {len(data['teams'])} clubs ({data['priorSeason']}), {len(data['parks'])} parks, "
          f"{len(data['hands']['L']) + len(data['hands']['R'])} pitchers' hands, probables start {data['rotation']['probableHit']:.1%}")


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(prog="fa-mlb")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("probe")
    p = sub.add_parser("ids")
    p.add_argument("--seasons", default=f"{date.today().year - 2},{date.today().year - 1},{date.today().year}")
    p = sub.add_parser("txns")
    p.add_argument("--start", required=True)
    p.add_argument("--end", default=(date.today() - timedelta(days=1)).isoformat())
    p = sub.add_parser("seed")
    p.add_argument("--date", required=True)
    p = sub.add_parser("asof")
    p.add_argument("--at", required=True)
    p.add_argument("--team")
    p.add_argument("--limit", type=int, default=40)
    p = sub.add_parser("callups")
    p.add_argument("--season", type=int, required=True)
    p.add_argument("--limit", type=int, default=40)
    p = sub.add_parser("values")
    p.add_argument("--season", type=int, default=2027)
    p.add_argument("--variant", choices=["rule", "observed", "both"], default="both")
    p.add_argument("--rosters", help="FODS rosters JSON (default: FA_MLB_ROSTERS or the project-files read)")
    p.add_argument("--out", default="/mnt/project-files/mlb-valuation/")
    p = sub.add_parser("pt")
    p.add_argument("--season", type=int, default=2027)
    p.add_argument("--rosters", help="FODS rosters JSON (default: FA_MLB_ROSTERS or the project-files read)")
    p.add_argument("--out", default="/mnt/project-files/mlb-playing-time/")
    p = sub.add_parser("offseason")
    p.add_argument("--season", type=int, default=2027)
    p.add_argument("--variant", choices=["rule", "observed"], default="rule")
    p.add_argument("--rosters", help="FODS rosters JSON (default: FA_MLB_ROSTERS or the project-files read)")
    p.add_argument("--out", default="/mnt/project-files/mlb-offseason/")
    p = sub.add_parser("money")
    p.add_argument("--season", type=int, default=2027)
    p.add_argument("--variant", choices=["rule", "observed"], default="rule")
    p.add_argument("--rosters", help="FODS rosters JSON (default: FA_MLB_ROSTERS or the project-files read)")
    p.add_argument("--out", default="/mnt/project-files/mlb-money/")
    p.add_argument("--write-fixture", default=None, help="also write the jobs' fixture (fixtures/models/mlb-money-<season>.json)")
    p.add_argument("--today", default=None, help="YYYY-MM-DD: the day the plan is made (release deadlines already past are left out)")
    p = sub.add_parser("bids")
    p.add_argument("--season", type=int, default=2027)
    p.add_argument("--variant", default="rule", choices=["rule", "observed"])
    p.add_argument("--rosters", default=None)
    p.add_argument("--out", default="/mnt/project-files/mlb-bids/")
    p.add_argument("--write-plan", default=None, help="rewrite this offseason-moves.json's bid list")
    p.add_argument("--force", action="store_true",
                   help="with --write-plan: write a list that is empty, drops a must target or loses over half the file's targets")
    p.add_argument("--only", default=None,
                   help="with --write-plan: comma-separated players whose rows are repriced; every other row stays")
    p = sub.add_parser("prospects")
    p.add_argument("--rosters", default=None)
    p.add_argument("--out", default="/mnt/project-files/mlb-prospects/")
    p = sub.add_parser("fypd")
    p.add_argument("--year", type=int, default=2026)
    p.add_argument("--summary", default="/mnt/project-files/mlb-valuation/values-2027-rule-summary.json",
                   help="the values run whose replacement rates and $ a point price the curve")
    p.add_argument("--out", default=None, help="default: fixtures/models/mlb-fypd-2026.json")
    p = sub.add_parser("trades")
    p.add_argument("--season", type=int, default=2027)
    p.add_argument("--variant", choices=["rule", "observed"], default="rule")
    p.add_argument("--rosters", help="FODS rosters JSON (default: FA_MLB_ROSTERS or the project-files read)")
    p.add_argument("--today", action="store_true", help="Gwinnett as it stands, without the offseason plan's signings")
    p.add_argument("--out", default="/mnt/project-files/mlb-trades/")
    p.add_argument("--offers", help="also write the trade agent's offer sheet here (leagues/baseball/trade-offers.json)")
    p = sub.add_parser("offers")
    p.add_argument("--trades", default="/mnt/project-files/mlb-trades/", help="the trade finder's tables")
    p.add_argument("--rosters", help="FODS rosters JSON (default: FA_MLB_ROSTERS or the project-files read)")
    p.add_argument("--season", type=int, default=2027)
    p.add_argument("--variant", choices=["rule", "observed"], default="rule")
    p.add_argument("--as-of", dest="as_of", help="the finder run's day (default: its summary's file date)")
    p.add_argument("--out", default=None, help="default: leagues/baseball/trade-offers.json")
    p = sub.add_parser("spring")
    p.add_argument("--season", type=int, default=2027)
    p.add_argument("--variant", choices=["rule", "observed"], default="rule")
    p.add_argument("--rosters", help="FODS rosters JSON (default: FA_MLB_ROSTERS or the project-files read)")
    p.add_argument("--roster", help="a newer read of Gwinnett's FODS roster (the GM desk's JSON); default: the rosters read")
    p.add_argument("--prospects", help="the prospect board's Gwinnett table (default: /mnt/project-files/mlb-prospects/)")
    p.add_argument("--signings", help="planned signings by name, ';'-separated (default: the bid list in force, leagues/baseball/offseason-moves.json, else the offseason plan)")
    p.add_argument("--out", default="/mnt/project-files/mlb-spring/")
    p = sub.add_parser("matchups")
    p.add_argument("action", choices=["pull", "file"])
    p.add_argument("--seasons", default="2015-2026", help="pull: e.g. 2015-2026 or 2024,2025")
    p.add_argument("--season", type=int, default=2027, help="file: the season it is for")
    p.add_argument("--out", help="file: default fixtures/models/mlb-matchups-<season>.json")
    p = sub.add_parser("pitches")
    p.add_argument("action", choices=["pull", "pack", "status", "build", "verify"])
    p.add_argument("--root", help="the working folder (default: FA_MLB_PITCHES or data/mlb/pitches)")
    p.add_argument("--store", help="where the pitches are kept (default: FA_MLB_PITCH_STORE or "
                   "/mnt/project-files/mlb-pitches when project files exist)")
    p.add_argument("--no-store", dest="no_store", action="store_true", help="keep everything in the working folder")
    p.add_argument("--levels", help="MLB,AAA (default both)")
    p.add_argument("--seasons", help="e.g. 2015-2026 or 2024,2025 (default: every season Savant has)")
    p.add_argument("--until", help="stop at this local clock time, HH:MM (the next one after the start)")
    p.add_argument("--minutes", type=float, help="stop after this many minutes")
    p.add_argument("--max-requests", dest="max_requests", type=int)
    p.add_argument("--build", action="store_true", help="after a pull that stored days, rebuild the season tables")
    p.add_argument("--level", default="MLB", choices=["MLB", "AAA"])
    p.add_argument("--season", type=int, default=date.today().year - 1)
    args = ap.parse_args(argv)
    client = PoliteClient()
    {"probe": cmd_probe, "ids": cmd_ids, "txns": cmd_txns, "seed": cmd_seed, "asof": cmd_asof, "callups": cmd_callups,
     "values": cmd_values, "offseason": cmd_offseason, "money": cmd_money, "bids": cmd_bids, "trades": cmd_trades, "offers": cmd_offers,
     "prospects": cmd_prospects, "fypd": cmd_fypd, "spring": cmd_spring, "pt": cmd_pt, "pitches": cmd_pitches,
     "matchups": cmd_matchups}[args.cmd](
        client, args)


if __name__ == "__main__":
    main()
