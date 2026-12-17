"""Gwinnett's free-agent bids, priced against who else can pay: each rival's payroll room and need, each target's
likely price, the most to go to, and when to bid.

Kyle, Dec 16 2026, on the project chat's card of four baseball builds: "lets start all of these". This one is the
free-agent bid strategy: time and price Gwinnett's bids on the remaining 2027 free agents, weighed against other
teams' payroll room, inside his budget (his card of Dec 10 2026: "Up to $20M over if needed"). It writes the bid list
the offseason autopilot carries out (`leagues/baseball/offseason-moves.json`; docs/BASEBALL-OFFSEASON-AUTOPILOT.md),
where every bid still waits for Kyle's Approve. The write-up is docs/BASEBALL-FA-BIDS.md.

How a rival bids (each of the other 29 teams, for each free agent):
1. Room: FODS's 2027 Total Payroll plus what its team-control and arbitration starters will cost (the values model's
   estimate), under the $244M line. A team that went over the 2026 line may go over again by as much (Louisville was
   $146M over); one that stayed under is held to the line.
2. Need: what the player adds to that team's own best 2027 lineup (points above replacement x the league's price of a
   point), then his league value in later seasons, weighted by the team's direction (the trade finder's: what it said,
   else its 2027 strength rank: 1-10 compete, 11-20 retool, 21-30 rebuild).
3. Its most: the bid points at the life-like length where its fair AAV (every salary counted, the planner's
   `fair_aav`) bids the most, the AAV capped by its room.

The likely price is the top rival's most times the 2026 market's factor (FODS's 2026 winning bids were a median 0.62
of full value); the high price is its full most. Gwinnett opens a point over the likely price at its own best length
and goes no higher than its walk-away (the compete-weighted fair AAV at that length, as the planner's).

When (`time_targets`):
- now: Gwinnett's walk-away tops every rival's full most, or he is scarce (fewer than two other free agents at his slots
  add 60% of what he adds to Gwinnett): open as soon as he is in AAA's pool.
- answer: rivals could reach the walk-away and there are substitutes. A rival that signs one of them fills its own
  hole, so its most for the rest drops: wait, answer another team's bid a point over it up to the walk-away, and if
  nobody bids, open from the late date (`bidStrategy.lateFrom`).
"""

from __future__ import annotations

import csv
import json
from dataclasses import dataclass, field
from pathlib import Path

from .http import write_atomic
from . import league as LG
from . import offseason as O
from . import trades as T
from . import value as V
from .money import Money, load_inputs
from .report import Run

GWINNETT = O.GWINNETT
DEFAULT_OUT = Path("/mnt/project-files/mlb-bids")
COMPETE = "compete"


# --- settings ------------------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class Strategy:
    """`bidStrategy` in leagues/baseball/offseason-2027.json (each number with its source there)."""
    market_factor: float = 0.62
    payroll: float | None = None  # Gwinnett's FODS 2027 Total Payroll now (None: the roster file's)
    tenders: float | None = None  # what Gwinnett's tenders add (None: the planner's tender calls)
    over_max: float = 20e6
    late_from: str | None = None
    min_value: float = 1e6  # a free agent worth less to the league in 2027 is left out of the rival read
    max_targets: int = 60
    max_signings: int = 8
    backups: int = 3
    must: tuple[str, ...] = ()  # targets Kyle wants first, in this order, at the likely price (then the greedy rest)
    not_in_pool: tuple[str, ...] = ()  # unrostered players missing from AAA's MLB free-agent list: no bid can reach them

    @classmethod
    def from_inputs(cls, inputs: dict) -> "Strategy":
        s = inputs.get("bidStrategy", {})
        g = s.get("gwinnett", {})
        return cls(
            market_factor=float(s.get("marketFactor", 0.62)),
            payroll=float(g["payroll"]) if g.get("payroll") is not None else None,
            tenders=float(g["tenders"]) if g.get("tenders") is not None else None,
            over_max=float(inputs.get("budget", {}).get("overMax", 20e6)),
            late_from=s.get("lateFrom"),
            min_value=float(s.get("minValue", 1e6)),
            max_targets=int(s.get("maxTargets", 60)),
            max_signings=int(s.get("maxSignings", 8)),
            backups=int(s.get("backups", 3)),
            must=tuple(s.get("must", ())),
            not_in_pool=tuple(s.get("notInPool", ())),
        )


# --- the rivals ----------------------------------------------------------------------------------------------------

@dataclass
class Rival:
    name: str
    direction: str
    why: str
    rank: int
    division: str
    payroll: float  # FODS's 2027 Total Payroll (the sum of its guaranteed 2027 salaries where FODS shows none)
    tenders: float  # its team-control and arbitration starters' 2027 cost (the values model's estimate)
    room: float  # line - payroll - tenders (negative: over already)
    over_ok: float  # how far over the line it went in 2026 (it may go that far again)
    capacity: float  # the most 2027 AAV it can add: max(0, room + over_ok)
    bids_2026: int  # winning MLB-contract bids on FODS in 2026
    players: list = field(default_factory=list, repr=False)
    base: float = 0.0  # its best 2027 lineup's PAR


def bids_2026(path: str | Path | None) -> dict[str, int]:
    """Winning MLB-contract bids per team on FODS in 2026 (the planner's market file), for how active a GM is."""
    out: dict[str, int] = {}
    p = Path(path) if path else None
    if not p or not p.exists():
        return out
    with p.open() as f:
        for r in csv.DictReader(f):
            out[r["team"]] = out.get(r["team"], 0) + 1
    return out


def is_control(status: str) -> bool:
    return status == "TC" or status.startswith("ARB")


def rivals(run: Run, inputs: dict, money: Money, market: dict[str, int] | None = None) -> dict[str, Rival]:
    """The other 29 teams: room, how far over they may go, direction, and their 2027 lineup."""
    profiles = T.team_profiles(run, inputs, [])
    season = run.season
    line, prev_line = money.line(season), money.line(season - 1)
    out = {}
    for t in run.teams:
        name = t["team"]
        if name == GWINNETT:
            continue
        tot = t.get("payroll", {}).get("Total Payroll", {})
        players = LG.roster(run.players, name, 0)
        pay = float(tot.get(str(season)) or 0.0)
        if pay <= 0:  # FODS showed no payroll (Albuquerque): its guaranteed 2027 salaries
            pay = sum(max(0.0, p.seasons[0].salary or 0.0) for p in players if p.seasons[0].status == "guaranteed")
        lu = LG.best_lineup(players, 0, run.repl)
        tenders = sum(max(0.0, x[1].seasons[0].salary or 0.0) for x in lu.hitters + lu.pitchers
                      if is_control(x[1].seasons[0].status))
        over_ok = max(0.0, float(tot.get(str(season - 1)) or 0.0) - prev_line)
        room = line - pay - tenders
        prof = profiles.get(name)
        out[name] = Rival(name, prof.direction if prof else "retool", prof.why if prof else "no strength read",
                          prof.rank if prof else 0, prof.division if prof else "", pay, tenders, room, over_ok,
                          max(0.0, room + over_ok), (market or {}).get(name, 0), players, lu.total)
    return out


@dataclass
class RivalBid:
    team: str
    points: float  # the most it would bid, at full value
    years: int
    aav: float
    adds_2027: float  # $ he adds to its 2027 lineup
    limited_by: str  # "value" (what he is worth to it) or "room" (its payroll room)


def rival_most(r: Rival, p: V.PlayerValue, vals: list[float], run: Run, mults: dict[int, float], lo: float,
               cap_years: int) -> RivalBid:
    """The most bid points `r` would offer for `p` at full value: the life-like length where its fair AAV bids the
    most, the AAV held to its room."""
    add = LG.adds(r.players, p, 0, run.repl, r.base) * run.price["per_par"]
    gv = [add] + vals[1:]
    best = RivalBid(r.name, 0.0, 1, 0.0, add, "value")
    for n, mu in sorted(mults.items()):
        if n > cap_years or n > len(gv):
            break
        aav = O.fair_aav(gv[:n], O.weights(r.direction, n), lo)
        if aav <= 0:
            continue
        lim = "value"
        if aav > r.capacity:
            aav, lim = r.capacity, "room"
            if aav < lo:
                continue
        pts = n * aav * mu / 1e6
        if pts > best.points:
            best = RivalBid(r.name, pts, n, aav, add, lim)
    return best


# --- the targets ---------------------------------------------------------------------------------------------------

@dataclass
class Target:
    fa: O.FreeAgent
    rivals: list[RivalBid]  # every rival with a bid, the most first
    likely: float  # points the top rival likely bids (its most x the market factor)
    high: float  # its most at full value
    years: int = 0
    aav: float = 0.0  # Gwinnett's opening AAV: a point over the likely price at its best length
    points: float = 0.0
    walk_aav: float = 0.0  # the most to go to at that length
    walk_points: float = 0.0
    score: float = 0.0  # compete-weighted score at the opening AAV (2027 salary free inside the room)
    chance: str = ""  # strong | contested | long shot
    timing: str = ""  # now | answer
    why: str = ""
    over_walk: int = 0  # rivals whose full most reaches Gwinnett's walk-away
    substitutes: list[str] = field(default_factory=list)  # free agents at his slots adding most of what he adds

    @property
    def name(self) -> str:
        return self.fa.player.name

    @property
    def top(self) -> RivalBid | None:
        return self.rivals[0] if self.rivals else None


def price(fa: O.FreeAgent, need: float, mults: dict[int, float], lo: float) -> tuple[int, float, float, float, float] | None:
    """Gwinnett's best life-like length to bid `need` points: (years, aav, points, walk-away aav, score). The length
    with the best compete score per dollar of 2027 AAV whose walk-away still covers the price."""
    gv = [fa.gw_2027] + fa.league_values[1:]
    best = None
    for n, mu in sorted(mults.items()):
        if n > fa.max_years or n > len(gv):
            break
        aav = max(lo, need * 1e6 / (n * mu))
        walk = O.fair_aav(gv[:n], O.weights(COMPETE, n), lo)
        if walk <= 0 or aav > walk:
            continue
        sc = O.contract_surplus(gv[:n], aav, O.weights(COMPETE, n), first_free=True)
        if sc <= 0:
            continue
        r = sc / aav
        if best is None or r > best[0]:
            best = (r, n, aav, n * aav * mu / 1e6, walk, sc)
    if best is None:
        return None
    _, n, aav, pts, walk, sc = best
    return n, aav, pts, walk, sc


def target(fa: O.FreeAgent, rv: dict[str, Rival], run: Run, mults: dict[int, float], lo: float,
           strat: Strategy, cache: dict[int, list[RivalBid]] | None = None) -> Target:
    key = id(fa.player)
    if cache is not None and key in cache:
        bids = cache[key]
    else:
        vals = fa.league_values
        bids = [rival_most(r, fa.player, vals, run, mults, lo, fa.max_years) for r in rv.values()]
        bids = sorted((b for b in bids if b.points > 0), key=lambda b: -b.points)
        if cache is not None:
            cache[key] = bids
    high = bids[0].points if bids else 0.0
    likely = high * strat.market_factor
    t = Target(fa, bids, likely, high)
    need = round(likely + O.MARGIN, 2) if bids else 0.0
    got = price(fa, need, mults, lo)
    if got is None:
        t.chance, t.why = "long shot", "not worth the likely price to Gwinnett at any life-like length"
        return t
    t.years, t.aav, t.points, t.walk_aav, t.score = got
    t.walk_points = t.years * t.walk_aav * mults[t.years] / 1e6
    top = t.top
    t.over_walk = sum(1 for b in bids if b.points + O.MARGIN > t.walk_points)
    if top is None or t.over_walk == 0:
        t.chance = "strong"
        t.why = ("no other team needs him enough to bid" if top is None else
                 f"no rival tops Gwinnett's walk-away ({t.walk_points:.1f} pts): {top.team} at most {top.points:.1f}")
    else:
        t.chance = "contested"
        t.why = (f"{t.over_walk} rival{'s' if t.over_walk > 1 else ''} could reach Gwinnett's walk-away "
                 f"({t.walk_points:.1f} pts) at full value, {top.team} up to {top.points:.1f} ({top.limited_by}-limited)")
    return t


def slot_class(p: V.PlayerValue) -> set[str]:
    """The lineup slots a free agent competes for: his positions (UT and DH aside for a fielder), or SP / RP."""
    e = set(p.elig) - {"UT"}
    if e & {"SP", "RP"} and not e & {"C", "1B", "2B", "3B", "SS", "OF"}:
        return e & {"SP", "RP"}
    fielded = e - {"DH", "SP", "RP"}
    return fielded or {"DH"}


def time_targets(ts: list[Target], share: float = 0.6, enough: int = 2) -> None:
    """When to bid. A target Gwinnett out-values every rival opens now. A contested one opens now too when he is
    scarce (fewer than `enough` other free agents at his slots add `share` of what he adds to Gwinnett): a rival that
    fills the slot first takes him. With substitutes, wait and answer: each rival that signs one of them fills its own
    hole, so its most for the rest drops, and Gwinnett can still pivot."""
    for t in ts:
        if not t.years:
            continue
        mine = slot_class(t.fa.player)
        subs = [u for u in ts if u is not t and u.years and slot_class(u.fa.player) & mine
                and u.fa.gw_2027 >= share * t.fa.gw_2027]
        t.substitutes = [u.name for u in subs]
        if t.chance == "strong":
            t.timing = "now"
        elif len(subs) < enough:
            t.timing = "now"
            t.why += f"; scarce ({len(subs)} like him in the pool): bid before a rival fills the slot"
        else:
            t.timing = "answer"
            t.why += (f"; {len(subs)} like him ({', '.join(t.substitutes[:3])}): a rival that signs one fills its "
                      "hole and bids less for the rest, so wait and answer a bid up to the walk-away")


def targets(run: Run, inputs: dict, money: Money, rv: dict[str, Rival], strat: Strategy,
            gw_players: list[V.PlayerValue] | None = None, exclude: set[int] | None = None,
            cache: dict[int, list[RivalBid]] | None = None) -> list[Target]:
    """Every free agent worth `min_value` to the league in 2027 and something to Gwinnett, with the rival read."""
    mults = O.mult(inputs)
    lo = money.minimum(run.season)
    fas = O.free_agents(run, inputs, money, gw_players, factor=1.0, min_value=strat.min_value, exclude=exclude)
    fas = [f for f in fas if f.gw_2027 > 0 and f.player.name not in strat.not_in_pool][: strat.max_targets]
    ts = [target(f, rv, run, mults, lo, strat, cache) for f in fas]
    time_targets(ts)
    return ts


# --- the plan ------------------------------------------------------------------------------------------------------

@dataclass
class Pick:
    t: Target
    role: str  # primary | backup
    adds_2027: float  # what he adds to Gwinnett's lineup with the picks before him


def plan(run: Run, inputs: dict, money: Money, rv: dict[str, Rival], strat: Strategy, budget: float,
         spots: int) -> tuple[list[Pick], list[Target]]:
    """Greedy on the 2027 budget at the likely prices: the best compete score per dollar first, re-priced against
    Gwinnett's lineup after each pick (a second outfielder adds less once the first starts). Then the backups: the next
    best that fit the room the costliest primary would leave if lost. Returns the picks and the last full target read."""
    team = list(LG.roster(run.players, GWINNETT, 0))
    picks: list[Pick] = []
    taken: set[int] = set()
    left = budget
    first: list[Target] | None = None
    cache: dict[int, list[RivalBid]] = {}  # a rival's most does not depend on Gwinnett's picks
    for _ in range(strat.max_signings):
        if spots <= 0 or left < money.minimum(run.season):
            break
        ts = targets(run, inputs, money, rv, strat, team, taken, cache)
        if first is None:
            first = ts
        ok = [t for t in ts if t.years and round_aav(t.aav) <= left and t.score > 0]  # FODS's $10,000 steps
        if not ok:
            break
        wanted = [t for name in strat.must for t in ok if t.name == name]
        best = wanted[0] if wanted else max(ok, key=lambda t: t.score / t.aav)
        picks.append(Pick(best, "primary", best.fa.gw_2027))
        taken.add(id(best.fa.player))
        team.append(best.fa.player)
        left -= round_aav(best.aav)
        spots -= 1
    # Backups: priced against the roster with every primary, into the room the costliest primary would leave.
    if picks and strat.backups:
        ts = targets(run, inputs, money, rv, strat, team, taken, cache)
        room = left + max(round_aav(p.t.aav) for p in picks)
        ok = sorted((t for t in ts if t.years and round_aav(t.aav) <= room and t.score > 0), key=lambda t: -t.score / t.aav)
        for t in ok[: strat.backups]:
            picks.append(Pick(t, "backup", t.fa.gw_2027))
    return picks, first or []


def gwinnett_state(run: Run, inputs: dict, money: Money, strat: Strategy) -> dict:
    """Gwinnett's 2027 payroll, tenders, budget and 40-man spots as they stand."""
    team = O.gw_team(run, run.teams)
    pay = O.payroll_years(team, [run.season])[run.season] if strat.payroll is None else strat.payroll
    tenders = O.tender_calls(run, inputs, money)
    kept = sum(t.cost for t in tenders if t.call.startswith("Tender")) if strat.tenders is None else strat.tenders
    on40 = [p for p in O.gwinnett(run) if p.fods.status in ("active_26", "40man_minors")]
    leaving = [p for p in on40 if p.seasons[0].status == "gone"]
    opened = [t for t in tenders if t.player.fods.status in ("active_26", "40man_minors")
              and t.call in ("Non-tender", "Decline")]
    spots = 40 - len(on40) + len(leaving) + len(opened)
    line = money.line(run.season)
    ceiling = line + strat.over_max
    return {"payroll": pay, "tenders": kept, "line": line, "ceiling": ceiling, "budget": ceiling - pay - kept,
            "room_under_line": line - pay - kept, "spots": spots}


def build(run: Run, inputs: dict | None = None, rosters_2026_bids: str | None = None) -> dict:
    inputs = inputs or load_inputs()
    money = Money.from_inputs(inputs)
    strat = Strategy.from_inputs(inputs)
    market = bids_2026(rosters_2026_bids or inputs["freeAgency"]["market2026"]["file"].split(" ")[0])
    rv = rivals(run, inputs, money, market)
    gw = gwinnett_state(run, inputs, money, strat)
    picks, first = plan(run, inputs, money, rv, strat, gw["budget"], gw["spots"])
    primaries = [p for p in picks if p.role == "primary"]
    team = LG.roster(run.players, GWINNETT, 0)
    strength = LG.strength(run.players, run.repl, 0)
    after = team + [p.t.fa.player for p in primaries]
    return {
        "inputs": inputs, "money": money, "strategy": strat, "rivals": rv, "gwinnett": gw, "picks": picks,
        "targets": first, "strength": strength,
        "before": O.ranks(LG.best_lineup(team, 0, run.repl).total, strength, inputs),
        "after": O.ranks(LG.best_lineup(after, 0, run.repl).total, strength, inputs),
        "cost": {"likely": sum(round_aav(p.t.aav) for p in primaries), "walk_away": sum(p.t.walk_aav for p in primaries)},
    }


# --- the autopilot's bid list --------------------------------------------------------------------------------------

def plan_bids(b: dict) -> list[dict]:
    """The `bids` list of leagues/baseball/offseason-moves.json: each pick in order, with its timing and why."""
    out = []
    for p in b["picks"]:
        t = p.t
        fods_id = t.fa.player.fods.fods_id if t.fa.player.fods else None
        why = (f"{'/'.join(sorted(t.fa.player.elig - {'UT'})) or t.fa.player.role}: worth ${p.adds_2027 / 1e6:.1f}M to "
               f"Gwinnett in 2027; likely price {t.likely:.1f} pts; {t.why}")
        row = {"player": t.name}
        if fods_id:
            row["fodsId"] = fods_id
        row.update({"years": t.years, "aav": round_aav(t.aav), "walkAwayAav": max(round_aav(t.aav), floor_aav(t.walk_aav)),
                    "role": p.role, "open": t.timing, "why": why})
        out.append(row)
    return out


def round_aav(x: float) -> int:
    """Up to the next $10,000 (so the points never fall under the price)."""
    return int(-(-x // 10_000) * 10_000)


def floor_aav(x: float) -> int:
    return int(x // 10_000 * 10_000)


class PlanRefused(ValueError):
    """A new bid list that looks like a broken run; `--force` writes it anyway."""


MAX_SHRINK = 0.5  # a list that loses more than half its targets is refused without --force
MIN_AAV = 760_000


def check_plan_bids(bids: list[dict]) -> None:
    """The rules the worker's `validateOffseasonMovesPlan` puts on a bid row (packages/planner/src/mlb/
    offseason-moves.ts), checked before the file is replaced. Always enforced, `--force` or not."""
    seen: set[str] = set()
    for r in bids:
        name = r.get("player")
        if not name:
            raise PlanRefused("a bid names no player")
        if name.lower() in seen:
            raise PlanRefused(f"{name} is listed twice")
        seen.add(name.lower())
        if not isinstance(r.get("years"), int) or not 1 <= r["years"] <= 5:
            raise PlanRefused(f"{name}: years must be 1-5 (FODS's form)")
        if not isinstance(r.get("aav"), int) or r["aav"] < MIN_AAV:
            raise PlanRefused(f"{name}: aav must be whole dollars, at least the minimum")
        if not isinstance(r.get("walkAwayAav"), int) or r["walkAwayAav"] < r["aav"]:
            raise PlanRefused(f"{name}: walkAwayAav must be at least the opening aav")
        if r.get("role") not in ("primary", "backup"):
            raise PlanRefused(f"{name}: role is primary or backup")
        if r.get("open") not in (None, "now", "answer"):
            raise PlanRefused(f"{name}: open is now or answer")


def plan_diff(old: list[dict], new: list[dict]) -> list[str]:
    """What a rewrite changes, a line each: targets added, dropped and repriced."""
    was, now = {r["player"]: r for r in old}, {r["player"]: r for r in new}
    money = lambda r: f"{r.get('years')}y ${r.get('aav', 0) / 1e6:.2f}M, walk ${r.get('walkAwayAav', 0) / 1e6:.2f}M"  # noqa: E731
    out = [f"added {n}: {money(r)} ({r.get('role')})" for n, r in now.items() if n not in was]
    out += [f"dropped {n}: was {money(r)} ({r.get('role')})" for n, r in was.items() if n not in now]
    for n, r in now.items():
        o = was.get(n)
        if o and any(o.get(k) != r.get(k) for k in ("years", "aav", "walkAwayAav", "role", "open")):
            out.append(f"changed {n}: {money(o)} ({o.get('role')}, {o.get('open')}) -> {money(r)} ({r.get('role')}, "
                       f"{r.get('open')})")
    return out


def write_plan(b: dict, path: str | Path, force: bool = False, say=None) -> Path:
    """Rewrite the bid list (and the late date) of the offseason autopilot's plan file; everything else stays.
    Refused (`PlanRefused`) when the new list is empty, loses one of Kyle's `must` targets that the file has, or loses
    more than half the file's targets, unless `force`; a row the worker's schema would refuse is refused always
    (audit R-31). The file is written beside itself and renamed, and `say` gets the diff."""
    p = Path(path)
    d = json.loads(p.read_text())
    old = list(d.get("bids") or [])
    new = plan_bids(b)
    check_plan_bids(new)
    strat0: Strategy = b["strategy"]
    names = {r["player"] for r in new}
    lost_must = [n for n in strat0.must if n not in names and any(r.get("player") == n for r in old)]
    kept = sum(1 for r in old if r.get("player") in names)
    problems = []
    if not new:
        problems.append("the run produced no bids")
    if lost_must:
        problems.append(f"it drops {', '.join(lost_must)}, listed in bidStrategy.must")
    if old and kept < len(old) * (1 - MAX_SHRINK):
        problems.append(f"it keeps only {kept} of the file's {len(old)} targets")
    if problems and not force:
        raise PlanRefused(f"{p.name} not rewritten: {'; '.join(problems)}. Check the rosters read and the values "
                          "run; --force writes it anyway.")
    for line in plan_diff(old, new):
        (say or print)(f"  plan: {line}")
    d["bids"] = new
    strat: Strategy = b["strategy"]
    if strat.late_from and "lateFrom" not in d:  # next to the season's other dates
        items = list(d.items())
        at = next((i + 1 for i, (k, _) in enumerate(items) if k == "activeUntilNote"), len(items))
        d = dict(items[:at] + [("lateFrom", strat.late_from)] + items[at:])
    elif strat.late_from:
        d["lateFrom"] = strat.late_from
    gw = b["gwinnett"]
    d["bidsNote"] = (
        "Written by `fa-mlb bids` (mlb/src/fa_mlb/bids.py; docs/BASEBALL-FA-BIDS.md): each target priced against the "
        "other 29 teams' payroll room and need. `open`: now = bid as soon as he is in AAA's pool, a point over the "
        "likely price; answer = wait for another team's bid and answer it a point over, up to walkAwayAav, or open "
        f"from lateFrom if nobody bids. Budget when written: 2027 payroll ${gw['payroll'] / 1e6:.2f}M + tenders "
        f"${gw['tenders'] / 1e6:.2f}M, ceiling ${gw['ceiling'] / 1e6:.0f}M, so ${gw['budget'] / 1e6:.2f}M for bids. "
        "Primaries hold their place in the budget until lost; a backup is asked only into room that is left. FODS's "
        "form takes 1-5 years.")
    write_atomic(p, plan_json(d) + "\n")
    return p


def plan_json(v, indent: int = 0) -> str:
    """The plan file's own layout: two-space indents, each object inside a list and each list of plain values on one
    line (as the file was written by hand), so a rewrite changes only the lines that changed."""
    pad, inner = " " * indent, " " * (indent + 2)
    one = lambda x: json.dumps(x, ensure_ascii=False)
    if isinstance(v, dict):
        if not v:
            return "{}"
        rows = [f"{inner}{one(k)}: {plan_json(x, indent + 2)}" for k, x in v.items()]
        return "{\n" + ",\n".join(rows) + f"\n{pad}}}"
    if isinstance(v, list):
        if all(not isinstance(x, (dict, list)) for x in v):
            return "[" + ", ".join(one(x) for x in v) + "]"
        line = lambda x: ("{ " + ", ".join(f"{one(k)}: {one(y)}" for k, y in x.items()) + " }") if isinstance(x, dict) else one(x)
        return "[\n" + ",\n".join(f"{inner}{line(x)}" for x in v) + f"\n{pad}]"
    return one(v)


# --- writing -------------------------------------------------------------------------------------------------------

def m(x: float | None) -> float | None:
    return None if x is None else round(x / 1e6, 2)


def rival_rows(rv: dict[str, Rival]) -> list[dict]:
    rows = [{"team": r.name, "division": r.division, "direction": r.direction, "why": r.why, "strength_rank": r.rank,
             "payroll_2027_m": m(r.payroll), "tenders_m": m(r.tenders), "room_m": m(r.room), "over_2026_m": m(r.over_ok),
             "capacity_m": m(r.capacity), "bids_won_2026": r.bids_2026, "lineup_par": round(r.base, 1)}
            for r in rv.values()]
    rows.sort(key=lambda r: -(r["capacity_m"] or 0))
    return rows


def target_rows(ts: list[Target]) -> list[dict]:
    rows = []
    for t in ts:
        p = t.fa.player
        row = {"player": p.name, "age": p.age, "elig": "/".join(sorted(p.elig - {"UT"})),
               "former_team": t.fa.former_team or "(unrostered)", "fods_id": p.fods.fods_id if p.fods else None,
               "gw_adds_2027_m": m(t.fa.gw_2027), "league_value_2027_m": m(t.fa.league_values[0]),
               "rivals_bidding": len(t.rivals), "likely_points": round(t.likely, 2), "high_points": round(t.high, 2),
               "years": t.years or None, "aav_m": m(t.aav) if t.years else None,
               "points": round(t.points, 2) if t.years else None,
               "walk_aav_m": m(t.walk_aav) if t.years else None,
               "walk_points": round(t.walk_points, 2) if t.years else None,
               "chance": t.chance, "rivals_at_walk": t.over_walk, "timing": t.timing,
               "substitutes": ", ".join(t.substitutes[:5]), "why": t.why}
        for i, r in enumerate(t.rivals[:3], 1):
            row[f"rival{i}"] = f"{r.team}: {r.points:.1f} pts ({r.years}y ${r.aav / 1e6:.2f}M, {r.limited_by})"
        rows.append(row)
    return rows


def pick_rows(picks: list[Pick]) -> list[dict]:
    rows = []
    for i, p in enumerate(picks, 1):
        t = p.t
        rows.append({"order": i, "role": p.role, "player": t.name, "elig": "/".join(sorted(t.fa.player.elig - {"UT"})),
                     "timing": t.timing, "chance": t.chance, "years": t.years, "aav_m": m(t.aav),
                     "points": round(t.points, 2), "walk_aav_m": m(t.walk_aav), "walk_points": round(t.walk_points, 2),
                     "likely_points": round(t.likely, 2), "high_points": round(t.high, 2),
                     "top_rival": t.top.team if t.top else "", "rivals_at_walk": t.over_walk,
                     "adds_2027_m": m(p.adds_2027), "why": t.why})
    return rows


def write(run: Run, b: dict, out_dir: str | Path = DEFAULT_OUT) -> dict[str, Path]:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    tag = f"bids-{run.season}-{run.variant}"
    paths = {
        "rivals": O._csv(out / f"{tag}-rivals.csv", rival_rows(b["rivals"])),
        "targets": O._csv(out / f"{tag}-targets.csv", target_rows(b["targets"])),
        "plan": O._csv(out / f"{tag}-plan.csv", pick_rows(b["picks"])),
    }
    gw = b["gwinnett"]
    summary = {
        "season": run.season, "variant": run.variant, "price_per_par": run.price["per_par"],
        "rosters_read": run.link.get("rosters_read"),
        "gwinnett": {k: (m(v) if k not in ("spots",) else v) for k, v in gw.items()},
        "market_factor": b["strategy"].market_factor, "late_from": b["strategy"].late_from,
        "before": b["before"], "after": b["after"],
        "cost_m": {k: m(v) for k, v in b["cost"].items()},
        "plan": pick_rows(b["picks"]),
        "bids": plan_bids(b),
        "rivals_with_room": sum(1 for r in b["rivals"].values() if r.capacity >= 20e6),
    }
    paths["summary"] = out / f"{tag}-summary.json"
    write_atomic(paths["summary"], json.dumps(summary, indent=1, default=str))
    return paths
