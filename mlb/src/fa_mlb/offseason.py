"""Gwinnett's 2027 offseason and contract planner: who to keep, tender, extend, restructure, release or sign.

Kyle, Dec 10 2026: "start with 3 then work your way down. do deep dives on each one of these" (3 = "Offseason and
contract planner. Who to keep, extend or cut, and how to use the $26.6M of room."). The write-up is
docs/BASEBALL-OFFSEASON.md and the Claude doc it links. Nothing here is a move: every call is Kyle's, on FODS.

Inputs: the player values (`report.compute`, one scoring reading), FODS's rosters, and
`leagues/baseball/offseason-2027.json` (the money, the rules as FODS and the CBA state them, real-life arbitration
figures and non-tenders, the qualifying offer). Since Dec 22 2026 it plans on what is in force rather than its own
calls of Dec 11: FODS's newer payroll read and the contract changes since the rosters were read
(`leagues/baseball/money-plan.json` gwinnettRead, Woodruff's restructure among them), the contracts restructured
before (`restructuredBefore`), and the offseason autopilot's tender list and restructure
(`leagues/baseball/offseason-moves.json`). Every value is the values model's: dollars of production a season
(points above replacement x the league's price of a point), weighted by season for a direction:

    compete 1.0 / 0.6 / 0.35 / 0.2 / 0.1, retool 0.7 / 0.8 / 0.7 / 0.5 / 0.3, rebuild 0.3 / 0.6 / 0.9 / 1.0 / 0.8.

The pieces, each a table:
1. Room: FODS's 2027 payroll counts only dollar salaries. The 26 team-control and arbitration players cost nothing
   there until tendered, so the real room is the line less payroll less the tenders.
2. Tender calls (team control and arbitration): the tender list in force (Kyle's calls in it) wins. The planner's own
   call stays beside it: keep a player when his 2027 value beats his 2027 cost, or when his later controlled years
   are worth it (each later year can be declined again, so only their surplus counts), or when he is one of the 26
   the active roster needs. Real-life arbitration figures and non-tenders come first.
3. Free agents: every pending free agent in the league and the best players on no roster. FODS scores a bid as
   years x AAV x a multiplier (1 year 2.0x ... 5 years 1.2x), so a long bid wins with a far lower AAV. The market's
   bid for a player is the most points a team paying fair value can offer: the best of n x multiplier x his average
   league value over n years. Gwinnett must top it by a point; for each length the planner prices the AAV that does,
   and Gwinnett's surplus is what the player adds to Gwinnett's own lineup (2027) or the league (later) less that AAV,
   weighted by direction, a guaranteed year floored at what releasing him would cost.
4. The signing plan: best surplus per dollar of 2027 room first, re-priced against Gwinnett's lineup after each
   signing, while 2027 room and 40-man spots last.
5. Qualifying offers: who is eligible, and what a QO at $23.15M (a 1-year bid of 46.3 points) is worth.
6. Extensions (FODS's calculator: AAV = 3-year WAR x a base rate x a length decay): the break-even WAR for each
   length, since the WAR is Kyle's to look up (Baseball-Reference and FanGraphs forbid scripts).
7. The one restructure: Kyle's (Woodruff, on FODS) when he has made it, which uses the offseason's one; else every
   legal move of up to 50% of a year's salary on a contract never restructured, with its room and real-money effect.
8. Releases and outrights: what a release saves against the value lost; outrights that free 40-man spots.
9. The 40-man: who holds the 40 spots after the decisions, in order of what they are worth.
10. Money: payroll, room and the real dollars (buy-in and tax) by season, before and after the plan.
"""

from __future__ import annotations

import csv
import json
import math
from dataclasses import dataclass, field
from pathlib import Path

from .http import atomic_open, write_atomic
from . import league as LG
from . import value as V
from .money import Money, load_inputs, offenses
from .payroll import apply_changes, cf, load_moves, load_plan, tenders_in_force
from .report import Run

from .fods import GWINNETT  # noqa: E402 (the one home of the name, audit H-28)
DIRS = ("compete", "retool", "rebuild")
TAIL = 0.8  # weight of each season after 2031, relative to the one before, when a contract runs past the values
MARGIN = 1.0  # bid points above the market's best bid
DEFAULT_OUT = Path("/mnt/project-files/mlb-offseason")


def weights(direction: str, n: int) -> list[float]:
    w = list(V.DIRECTIONS[direction])
    while len(w) < n:
        w.append(w[-1] * TAIL)
    return w[:n]


def m(x: float | None) -> float | None:
    return None if x is None else round(x / 1e6, 2)


# --- Gwinnett's players --------------------------------------------------------------------------------------------

def gwinnett(run: Run) -> list[V.PlayerValue]:
    return [p for p in run.players if p.fods and p.fods.team == GWINNETT]


def values(p: V.PlayerValue) -> list[float]:
    return [s.value for s in p.seasons] if p.proj else [0.0] * 5


def control_tokens(p: V.PlayerValue, years: list[int]) -> list[str | None]:
    return [p.fods.token(y) if p.fods else None for y in years]


# --- 1-2. Tender calls ---------------------------------------------------------------------------------------------

@dataclass
class Tender:
    player: V.PlayerValue
    kind: str  # TC | ARB
    cost: float
    cost_source: str
    real_life: str
    keep: dict[str, float] = field(default_factory=dict)
    needed: bool = False
    call: str = ""
    why: str = ""
    planner_call: str = ""  # the planner's own call, kept beside the tender list's
    planner_why: str = ""
    listed: bool = False  # on the tender list in force (offseason-moves.json `tenders`)


def lookup(table: dict, name: str) -> dict:
    """A name-keyed input, matched without case (FODS spells Zach McKinstry "Zach Mckinstry")."""
    low = name.casefold()
    return next((v for k, v in table.items() if k.casefold() == low), {})


def tender_cost(p: V.PlayerValue, token: str, inputs: dict, money: Money, year: int) -> tuple[float, str, str]:
    """(2027 cost, where it came from, real-life status)."""
    if token == "TC":
        tc = inputs["teamControl"]
        if tc.get("salary"):
            return float(tc["salary"]), "league TC salary", ""
        return float(tc["assumed"]), "TC salary not set yet: the 2027 minimum assumed", ""
    arb = lookup(inputs["arbitration"]["players"], p.name)
    status = arb.get("status", "")
    if arb.get("estimate"):
        src = "MLB Trade Rumors projection"
        if status == "non-tendered":
            src += " (non-tendered in real life: match his new contract or decline)"
        return float(arb["estimate"]), src, status
    if status == "pre-arbitration in real life":
        return money.minimum(year), "pre-arbitration in real life: about the minimum", status
    share = V.ARB_SHARE.get(token, 0.45)
    est = max(money.minimum(year), share * (p.seasons[0].value if p.proj else 0.0))
    return est, f"no real figure: {int(share * 100)}% of his value", status or "unknown"


def later_cost(token: str | None, value: float, money: Money, year: int) -> float | None:
    if token == "TC":
        return money.minimum(year)
    if token and token.startswith("ARB"):
        return max(money.minimum(year), V.ARB_SHARE.get(token, 0.45) * value)
    return None


def active_26(players: list[V.PlayerValue], repl, yi: int = 0) -> set[int]:
    """The 26 an active roster would carry: the 19 lineup starters plus the best 7 left (3 hitters, 4 pitchers),
    by 2027 points."""
    lu = LG.best_lineup(players, yi, repl)
    chosen = {id(x[1]) for x in lu.hitters + lu.pitchers}
    rest = [p for p in players if id(p) not in chosen and p.proj]
    hit = sorted([p for p in rest if p.seasons[yi].g > 0 and p.seasons[yi].gs + p.seasons[yi].apps == 0],
                 key=lambda p: -p.seasons[yi].pts_h)
    pit = sorted([p for p in rest if p.seasons[yi].gs + p.seasons[yi].apps > 0], key=lambda p: -p.seasons[yi].pts_p)
    need_h = max(0, 12 - len(lu.hitters))
    need_p = max(0, 14 - len(lu.pitchers))
    for p in hit[:need_h] + pit[:need_p]:
        chosen.add(id(p))
    return chosen


def tender_calls(run: Run, inputs: dict, money: Money,
                 in_force: dict[str, tuple[str, float | None]] | None = None) -> list[Tender]:
    """Each team-control and arbitration player's call: the tender list in force first (offseason-moves.json
    `tenders`, the list the offseason autopilot pushes to Kyle with his own calls in it: `in_force`, name key ->
    (call, expected 2027 cost), read from the file when None), else the planner's own call. The planner's call stays
    beside it (`planner_call`) for comparison."""
    years = list(range(run.season, run.season + 5))
    listed = tenders_in_force(load_moves()) if in_force is None else in_force
    gw = gwinnett(run)
    staying = [p for p in gw if LG.on_team(p, GWINNETT, 0)]
    needed = active_26(staying, run.repl)
    out = []
    for p in gw:
        toks = control_tokens(p, years)
        if not toks[0] or not (toks[0] == "TC" or toks[0].startswith("ARB")):
            continue
        kind = "TC" if toks[0] == "TC" else "ARB"
        cost, src, real = tender_cost(p, toks[0], inputs, money, years[0])
        on_list = listed.get(cf(p.name))
        if on_list and on_list[0] == "Tender" and on_list[1] is not None:
            cost, src = float(on_list[1]), "the tender list in force (its expected 2027 salary)"
        vals = values(p)
        t = Tender(p, kind, cost, src, real)
        for d in DIRS:
            w = weights(d, len(years))
            k = w[0] * (vals[0] - cost)
            for i in range(1, len(years)):
                c = later_cost(toks[i], vals[i], money, years[i])
                if c is not None:
                    k += w[i] * max(0.0, vals[i] - c)
            t.keep[d] = k
        t.needed = id(p) in needed
        out.append(t)
    kyle = kyle_tenders(inputs)
    for t in out:
        t.call, t.why = call_for(t, "compete", money.minimum(years[0]))
        if t.player.name.casefold() in kyle and not t.call.startswith("Tender"):
            t.call, t.why = "Tender (Kyle)", kyle[t.player.name.casefold()]
        t.planner_call, t.planner_why = t.call, t.why
        on_list = listed.get(cf(t.player.name))
        if on_list:
            t.listed = True
            t.call = on_list[0]
            t.why = "the tender list in force (offseason-moves.json)"
            if same_call(on_list[0]) != same_call(t.planner_call):
                t.why += f"; the planner's own call: {t.planner_call.lower()} ({t.planner_why})"
    out.sort(key=lambda t: -t.keep["compete"])
    return out


def same_call(call: str) -> str:
    """A call's kind: "Tender (depth)" and "Tender (Kyle)" are tenders; "Non-tender" and "Decline" both let him go."""
    if call.startswith("Tender"):
        return "tender"
    return "let go" if call in ("Non-tender", "Decline") else call.casefold()


def kyle_tenders(inputs: dict) -> dict[str, str]:
    """The team-control players Kyle chose to tender over the planner's call (teamControl.kyleTenders), name -> why."""
    k = (inputs.get("teamControl") or {}).get("kyleTenders") or {}
    return {n.casefold(): k.get("decided", "Kyle's call") for n in k.get("players", [])}


DEPTH_COST = 1.3  # a depth tender is worth it only near the minimum: anyone else at the minimum fills the spot


def call_for(t: Tender, direction: str = "compete", minimum: float = 780_000) -> tuple[str, str]:
    k = t.keep[direction]
    v27 = t.player.seasons[0].value if t.player.proj else 0.0
    if t.real_life == "non-tendered":
        return ("Match or decline", "non-tendered in real life: match the contract he signs if his value still beats it")
    if t.real_life in ("released in real life", "unknown") and t.kind == "ARB" and k <= 0:
        return ("Decline", "no real-life arbitration salary to match, and no value above the cost")
    if k > 0.25e6:
        if v27 >= t.cost:
            return ("Tender", f"worth {m(v27)}M in 2027 at {m(t.cost)}M")
        return ("Tender", "his later controlled years are worth more than this year's loss")
    if t.needed and t.cost <= DEPTH_COST * minimum:
        return ("Tender (depth)", "near replacement level, but one of the 26 the active roster needs, at about the minimum")
    if t.kind == "ARB":
        return ("Decline", f"his {m(t.cost)}M costs more than he adds; a minimum-salary player fills the spot")
    return ("Non-tender", "replacement level and not needed on the 26-man: frees $0.78M of 2027 room and a 40-man spot")


# --- 3-4. Free agents ----------------------------------------------------------------------------------------------

def max_years(age: float | None, inputs: dict) -> int:
    """The longest life-like deal for a player of this age (the CBA asks for life-like contracts; the caps are the
    planner's reading, in the inputs file). Never more than the calculator's 5 years."""
    caps = inputs["freeAgency"].get("lifeLike", {}).get("maxYearsByAge", {})
    a = age if age is not None else 30
    for k in sorted(caps, key=int, reverse=True):
        if a >= int(k):
            return max(1, min(5, int(caps[k])))
    return 5


def market_bid(vals: list[float], mults: dict[int, float], factor: float = 1.0,
               max_n: int = 5) -> tuple[float, int]:
    """The most points a team paying a player `factor` x his average league value over the deal can bid, and at what
    length (up to `max_n` years)."""
    best, yrs = 0.0, 1
    for n, mu in sorted(mults.items()):
        if n > len(vals) or n > max_n:
            break
        avg = sum(max(0.0, v) for v in vals[:n]) / n
        pts = n * avg * mu / 1e6 * factor
        if pts > best:
            best, yrs = pts, n
    return best, yrs


def contract_surplus(vals: list[float], aav: float, w: list[float], first_free: bool = False) -> float:
    """Weighted surplus of a guaranteed contract at `aav` for len(vals) seasons, each year floored at what releasing
    him would cost (75% of the current season, 50% of a later one). `first_free`: the first season's salary is paid
    out of room that would otherwise go unused (a team under the line pays $0.40 of real money per $1M), so only
    its value counts."""
    s = 0.0
    for i, v in enumerate(vals):
        if i == 0 and first_free:
            s += w[i] * v
            continue
        keep = 0.75 if i == 0 else 0.5
        s += w[i] * max(v - aav, -keep * aav)
    return s


def fair_aav(vals: list[float], w: list[float], lo: float) -> float:
    """The AAV at which a contract over len(vals) seasons breaks even (weighted surplus 0, every salary counted, each
    year floored at the release cost). 0 when even the minimum loses."""
    if contract_surplus(vals, lo, w) <= 0:
        return 0.0
    a, b = lo, max(lo * 2, max(vals) * 4)
    for _ in range(60):
        mid = (a + b) / 2
        if contract_surplus(vals, mid, w) > 0:
            a = mid
        else:
            b = mid
    return a


@dataclass
class Bid:
    years: int
    aav: float
    points: float
    life_like: bool
    score: dict[str, float]  # 2027 inside the room: its salary is the room itself, so only later years cost
    surplus: dict[str, float]  # every year's salary counted, as the values model does


@dataclass
class FreeAgent:
    player: V.PlayerValue
    former_team: str
    league_values: list[float]
    gw_2027: float  # $ he adds to Gwinnett's 2027 lineup
    max_years: int
    market_points: float
    market_years: int
    bids: list[Bid] = field(default_factory=list)
    best: dict[str, Bid | None] = field(default_factory=dict)
    walkaway: dict[str, tuple[int, float, float]] = field(default_factory=dict)  # dir -> (years, aav, points)


def mult(inputs: dict) -> dict[int, float]:
    return {int(k): float(v) for k, v in inputs["freeAgency"]["multipliers"].items()}


def free_agents(run: Run, inputs: dict, money: Money, gw_players: list[V.PlayerValue] | None = None,
                factor: float = 1.0, min_value: float = 0.5e6, exclude: set[int] | None = None) -> list[FreeAgent]:
    """Every pending free agent in the league and every unrostered player worth `min_value` in 2027, priced: the
    market's bid (a team paying `factor` x his league value, life-like lengths), Gwinnett's AAV to top it by a point
    at each length, and what he adds to Gwinnett's own lineup."""
    mults = mult(inputs)
    lo = money.minimum(run.season)
    pool = []
    for p in run.players:
        if not p.proj or p.seasons[0].value < min_value or (exclude and id(p) in exclude):
            continue
        if p.fods and p.seasons[0].status == "gone":
            pool.append((p, p.fods.team))
        elif p.fods is None and not p.maybe_rostered:
            pool.append((p, ""))
    team = gw_players if gw_players is not None else LG.roster(run.players, GWINNETT, 0)
    base = LG.best_lineup(team, 0, run.repl).total
    out = []
    for p, former in pool:
        vals = values(p)
        cap = max_years(p.age, inputs)
        add = LG.adds(team, p, 0, run.repl, base) * run.price["per_par"]
        pts, yrs = market_bid(vals, mults, factor, cap)
        fa = FreeAgent(p, former, vals, add, cap, pts, yrs)
        gv = [add] + vals[1:]
        need = pts + MARGIN
        for n, mu in sorted(mults.items()):
            aav = max(lo, need * 1e6 / (n * mu))
            sc = {d: contract_surplus(gv[:n], aav, weights(d, n), first_free=True) for d in DIRS}
            sur = {d: contract_surplus(gv[:n], aav, weights(d, n)) for d in DIRS}
            fa.bids.append(Bid(n, aav, n * aav * mu / 1e6, n <= cap, sc, sur))
        for d in DIRS:
            good = [b for b in fa.bids if b.life_like and b.score[d] > 0 and add > 0]
            fa.best[d] = max(good, key=lambda b: b.score[d] / b.aav) if good else None
            # The most Gwinnett should go to: the life-like length whose fair AAV (every salary counted) bids the
            # most points.
            top = (1, 0.0, 0.0)
            for n, mu in sorted(mults.items()):
                if n > cap:
                    break
                aav = fair_aav(gv[:n], weights(d, n), lo)
                if aav > 0 and n * aav * mu / 1e6 > top[2]:
                    top = (n, aav, n * aav * mu / 1e6)
            fa.walkaway[d] = top
        out.append(fa)
    out.sort(key=lambda f: -f.gw_2027)
    return out


@dataclass
class Signing:
    fa: FreeAgent
    bid: Bid
    adds_2027: float
    score: float
    surplus: float
    walkaway: tuple[int, float, float]


def signing_plan(run: Run, inputs: dict, money: Money, direction: str, room_2027: float, spots: int,
                 factor: float = 1.0, max_signings: int = 8,
                 base: list[V.PlayerValue] | None = None) -> list[Signing]:
    """Greedy on the 2027 room: the best score per dollar of 2027 AAV first (life-like lengths only), re-priced against
    Gwinnett's lineup after each signing (a second outfielder adds less once the first one starts). `base`: Gwinnett's
    2027 roster if not as it stands (after trades)."""
    team = list(base) if base is not None else list(LG.roster(run.players, GWINNETT, 0))
    plan: list[Signing] = []
    taken: set[int] = set()
    for _ in range(max_signings):
        if spots <= 0 or room_2027 < money.minimum(run.season):
            break
        fas = free_agents(run, inputs, money, team, factor, exclude=taken)
        best = None
        for fa in fas:
            for b in fa.bids:
                if not b.life_like or b.aav > room_2027 or b.score[direction] <= 0 or fa.gw_2027 <= 0:
                    continue
                r = b.score[direction] / b.aav
                if best is None or r > best[0]:
                    best = (r, fa, b)
        if best is None:
            break
        _, fa, b = best
        plan.append(Signing(fa, b, fa.gw_2027, b.score[direction], b.surplus[direction], fa.walkaway[direction]))
        taken.add(id(fa.player))
        team.append(fa.player)
        room_2027 -= b.aav
        spots -= 1
    return plan


# --- 5. Qualifying offers ------------------------------------------------------------------------------------------

def qualifying_offers(run: Run, inputs: dict) -> list[dict]:
    """Each pending free agent: eligible or not, and whether a QO (a one-year bid at the QO amount that others must
    top) is worth it. If nobody tops it he stays for one year at the QO, so the call compares the QO with what he adds
    to Gwinnett's 2027 lineup, not his league value."""
    qo = inputs["qualifyingOffer"]
    amount = float(qo["amount"])
    team = LG.roster(run.players, GWINNETT, 0)
    base = LG.best_lineup(team, 0, run.repl).total
    rows = []
    for name in inputs["pendingFreeAgents"]:
        p = next((x for x in gwinnett(run) if x.name == name), None)
        if not p:
            continue
        el = qo["eligibility"].get(name, {})
        vals = values(p)
        add = LG.adds(team, p, 0, run.repl, base) * run.price["per_par"] if p.proj else 0.0
        rows.append({
            "player": name, "age": int(p.age) if p.age else None, "value_2027_m": m(vals[0]),
            "adds_to_gwinnett_2027_m": m(add),
            "eligible": el.get("eligible"), "why": el.get("why", ""),
            "qo_m": m(amount), "qo_points": round(amount * 2.0 / 1e6, 1),
            "if_he_stays_m": m(add - amount),
            "call": ("Not eligible" if el.get("eligible") is False else
                     "QO if eligible" if add - amount > 0 else
                     "No QO: if nobody tops it he stays at more than he adds"),
        })
    return rows


# --- 6. Extensions -------------------------------------------------------------------------------------------------

def extensions(run: Run, inputs: dict, horizon: int = 5) -> list[dict]:
    """Break-even 3-year WAR for each extension length that the values reach (contract end .. 2031)."""
    ext = inputs["extension"]["fods"]
    base_rate = ext["baseRateMillionsPerWar"]
    decay = ext["decay"]
    years = list(range(run.season, run.season + horizon))
    rows = []
    for p in gwinnett(run):
        if not p.fods or not p.proj:
            continue
        sal = {y: p.fods.salary(y) for y in years}
        if sal[run.season] is None or sal[run.season] <= 0:
            continue
        last = max(y for y in p.fods.contract if p.fods.salary(y) is not None and p.fods.salary(y) > 0)
        start = last + 1
        vals = values(p)
        kind = "SP" if "SP" in p.elig and p.role != "H" else ("RP" if p.role == "RP" else "hitter")
        if p.role == "SP":
            kind = "SP"
        top_salary = max(p.fods.salary(y) or 0 for y in p.fods.contract)
        for n in range(1, 4):
            ys = list(range(start, start + n))
            if ys[-1] > years[-1]:
                break
            vs = [vals[y - run.season] for y in ys]
            row = {"player": p.name, "age": int(p.age) if p.age else None, "kind": kind,
                   "contract_ends": last, "adds": f"{ys[0]}-{ys[-1]}" if n > 1 else str(ys[0]),
                   "value_m": " / ".join(f"{v / 1e6:.1f}" for v in vs)}
            for d in DIRS:
                w = weights(d, years[-1] - run.season + 1)[ys[0] - run.season: ys[-1] - run.season + 1]
                avg = sum(wi * v for wi, v in zip(w, vs)) / sum(w)
                row[f"breakeven_war_{d}"] = round(max(0.0, avg / (base_rate[kind] * 1e6 * decay[n - 1])), 1)
            cba_aav = 1.5 * top_salary
            row["cba_aav_m"] = m(cba_aav)
            row["cba_surplus_compete_m"] = m(sum(wi * (v - cba_aav) for wi, v in zip(
                weights("compete", 5)[ys[0] - run.season: ys[-1] - run.season + 1], vs)))
            rows.append(row)
    rows.sort(key=lambda r: -r["breakeven_war_compete"])
    return rows


# --- 7. The restructure --------------------------------------------------------------------------------------------

def restructures(run: Run, inputs: dict, money: Money, payroll: dict[int, float],
                 done_before: set[str] | frozenset[str] = frozenset(), used_by: str | None = None) -> list[dict]:
    """Every move of up to half of one season's salary to another season of the same contract. A contract restructured
    before is left out (aaa-cba: "Players' contracts can only be restructured one time."; `done_before`, name keys).
    When this offseason's one restructure is used (`used_by` names the player), each row is kept for reference but
    not allowed (`allowed` False), so no plan picks it."""
    share = float(inputs["restructure"]["maxShare"])
    rows = []
    for p in gwinnett(run):
        if not p.fods or cf(p.name) in done_before:
            continue
        yrs = sorted(y for y in p.fods.contract if (p.fods.salary(y) or 0) > 0)
        if len(yrs) < 2:
            continue
        for fy in yrs:
            amt = share * p.fods.salary(fy)
            for ty in yrs:
                if ty == fy:
                    continue
                after = dict(payroll)
                after[fy] = after.get(fy, 0.0) - amt
                after[ty] = after.get(ty, 0.0) + amt
                cost = sum(money.real_cost(after[y], y, 2 if y > 2026 else 1) - money.real_cost(payroll[y], y, 2 if y > 2026 else 1)
                           for y in (fy, ty) if y in payroll)
                rows.append({
                    "player": p.name, "from": fy, "to": ty, "amount_m": m(amt),
                    "room_2027_m": m(-(after.get(2027, 0) - payroll.get(2027, 0))),
                    "amount": amt, "room_2027": -(after.get(2027, 0) - payroll.get(2027, 0)),  # exact dollars
                    "room_2028_m": m(-(after.get(2028, 0) - payroll.get(2028, 0))),
                    "real_money_change": round(cost, 2),
                    "over_line_after": [y for y in (fy, ty) if y in after and after[y] > money.line(y)],
                    "release_cost_after_m": None,
                    "purpose": ("more 2027 room" if fy == 2027 else "front-load: lighter later years" if ty < fy
                                else "push money later"),
                    "into_past_season": ty == 2026,
                    "allowed": used_by is None,
                    "status": ("legal" if used_by is None
                               else f"not this offseason: Gwinnett's one restructure went to {used_by}"),
                })
    rows.sort(key=lambda r: (-(r["room_2027_m"] or 0), r["real_money_change"]))
    return rows


def restructure_in_force(moves: dict, plan: dict, season: int) -> dict | None:
    """This offseason's restructure as Kyle decided it (offseason-moves.json `restructure`), as a row of the
    restructure table. `applied`: FODS's payroll read already carries it (money-plan.json gwinnettRead.contractChanges
    names the player as restructured), so it adds no room on top of that payroll."""
    r = moves.get("restructure") or {}
    if not r.get("decided") or not r.get("player"):
        return None
    amt = float(r["amount"])
    fy, ty = int(r["fromYear"]), int(r["toYear"])
    applied = any(c.get("restructured") and (c.get("fodsId") == r.get("fodsId") or cf(c["player"]) == cf(r["player"]))
                  for c in (plan.get("gwinnettRead") or {}).get("contractChanges") or [])
    room = amt if fy == season else -amt if ty == season else 0.0
    return {"player": r["player"], "from": fy, "to": ty, "amount_m": m(amt), "room_2027_m": m(room),
            "amount": amt, "room_2027": room, "real_money_change": None, "over_line_after": [],
            "release_cost_after_m": None, "purpose": "Kyle's restructure", "into_past_season": ty == season - 1,
            "allowed": False, "applied": applied,
            "status": ("in force, on FODS (in its payroll)" if applied else "in force, not on FODS's payroll yet"),
            "why": r.get("note", "")}


def extra_room(rs: dict | None) -> float:
    """The 2027 room a plan's restructure adds on top of the payroll it starts from: none when FODS's payroll already
    carries it."""
    if not rs or rs.get("applied"):
        return 0.0
    return restructure_dollars(rs, "room_2027")


# --- 8. Releases and outrights -------------------------------------------------------------------------------------

def releases(run: Run, inputs: dict) -> list[dict]:
    g_cur = float(inputs["release"]["currentSeason"])
    g_fut = float(inputs["release"]["futureSeasons"])
    years = list(range(run.season, run.season + 5))
    rows = []
    for p in gwinnett(run):
        if not p.fods:
            continue
        sal = [p.fods.salary(y) or 0.0 for y in years]
        if sal[0] <= 0:
            continue
        vals = values(p)
        row = {"player": p.name, "age": int(p.age) if p.age else None, "where": p.fods.status,
               "salary_2027_m": m(sal[0]), "years_left": sum(1 for s in sal if s > 0),
               "owed_m": m(sum(sal)), "value_2027_m": m(vals[0])}
        for label, gs in (("if_2027_is_current", [g_cur] + [g_fut] * 4), ("if_2026_is_current", [g_fut] * 5)):
            dead = sum(g * s for g, s in zip(gs, sal))
            row[f"dead_{label}_m"] = m(dead)
            row[f"saves_2027_{label}_m"] = m((1 - gs[0]) * sal[0])
            for d in DIRS:
                w = weights(d, 5)
                gain = sum(wi * ((1 - g) * s - v) for wi, g, s, v in zip(w, gs, sal, vals) if s > 0)
                row[f"release_gain_{d}_{label}_m"] = m(gain)
        row["frees_40"] = p.fods.status in ("active_26", "40man_minors")
        rows.append(row)
    rows.sort(key=lambda r: -(r["release_gain_compete_if_2027_is_current_m"] or 0))
    return rows


# --- 9-10. The 40-man and money ------------------------------------------------------------------------------------

def forty_man(run: Run, tenders: list[Tender], signings: list[Signing], released: set[str],
              outrights: set[str]) -> list[dict]:
    calls = {t.player.name: t.call for t in tenders}
    rows = []
    for p in gwinnett(run):
        if not p.fods or p.fods.status not in ("active_26", "40man_minors"):
            continue
        st = p.seasons[0].status
        if st == "gone":
            fate = "leaves (contract ended)"
        elif p.name in released:
            fate = "released"
        elif p.name in outrights:
            fate = "outrighted (salary still counts)"
        elif calls.get(p.name, "").startswith("Non-tender") or calls.get(p.name) == "Decline":
            fate = calls[p.name].lower()
        else:
            fate = "stays"
        rows.append({"player": p.name, "status": p.fods.status, "contract_2027": st,
                     "value_2027_m": m(values(p)[0]), "dyn_compete_m": m(p.dynasty.get("compete")),
                     "call": calls.get(p.name, ""), "fate": fate})
    for s in signings:
        rows.append({"player": s.fa.player.name, "status": "signing", "contract_2027": f"{s.bid.years}y",
                     "value_2027_m": m(s.adds_2027), "dyn_compete_m": None, "call": "sign", "fate": "joins"})
    rows.sort(key=lambda r: (r["fate"] != "stays" and r["fate"] != "joins", -(r["value_2027_m"] or 0)))
    return rows


def payroll_years(team: dict, years: list[int]) -> dict[int, float]:
    tot = team["payroll"]["Total Payroll"]
    return {y: float(tot.get(str(y), 0.0)) for y in years}


# 2027 budgets: the room after tenders; plus the one restructure (the best legal move of 2027 money into a later
# season with room, at no real cost); plus up to $20M over the line (real dollars and the CBA's penalties shown).
BUDGETS = (("under the line", False, 0.0), ("restructure, under the line", True, 0.0),
           ("restructure, up to $20M over", True, 20e6))


def budgets_for(inputs: dict) -> tuple[tuple[str, bool, float], ...]:
    """The three budgets with the allowance over the line read from the inputs (`budget.overMax`, the figure
    `bids.py` and the TypeScript bid gate read), so a change to Kyle's ceiling moves the plan and the bid list
    together (audit H-02). The labels are the ones `budget.chosen` names and stay as they are."""
    over = float(inputs.get("budget", {}).get("overMax", BUDGETS[2][2]))
    return tuple((label, rs, over if o > 0 else 0.0) for label, rs, o in BUDGETS)


def restructure_dollars(r: dict, key: str) -> float:
    """A restructure row's amount or 2027 room in dollars: the exact figure when the row carries it, else the
    table's $M rounded to two places (audit B-65: the rounded figure was multiplied back and lost up to $5,000)."""
    exact = r.get(key)
    return float(exact) if exact is not None else float(r[f"{key}_m"]) * 1e6
FACTORS = (1.0, 0.6)


@dataclass
class Scenario:
    direction: str
    factor: float
    budget: str
    over: float
    restructure: dict | None
    signings: list[Signing]
    payroll: dict[int, float]
    money: list[dict]


def plan_payroll(base: dict[int, float], season: int, tender_cost: float, signings: list[Signing],
                 restructure: dict | None = None) -> dict[int, float]:
    """FODS's payroll by season plus the 2027 tenders, the restructure (unless FODS's payroll already carries it) and
    each signing's AAV for its years (later team-control and arbitration salaries are decided again each winter, so
    they are left out)."""
    pay = {y: v for y, v in base.items() if y >= season}
    pay[season] = pay.get(season, 0.0) + tender_cost
    if restructure and not restructure.get("applied"):
        amt = restructure_dollars(restructure, "amount")
        pay[restructure["from"]] = pay.get(restructure["from"], 0.0) - amt
        pay[restructure["to"]] = pay.get(restructure["to"], 0.0) + amt
    for s in signings:
        for i in range(s.bid.years):
            pay[season + i] = pay.get(season + i, 0.0) + s.bid.aav
    return pay


def money_rows(money: Money, pay: dict[int, float], prior_over: int) -> list[dict]:
    """Each season's payroll, room and the real dollars it bills (buy-in + luxury tax at the offense it would be), with
    the CBA's other penalties for being over."""
    off = offenses(pay, money, min(pay), prior_over)
    rows = []
    for y in sorted(pay):
        over = pay[y] - money.line(y)
        rows.append({"season": y, "payroll_m": m(pay[y]), "room_m": m(-over),
                     "buy_in": money.buy_in(pay[y], y), "tax": money.tax(pay[y], y, off[y]),
                     "real_dollars": money.real_cost(pay[y], y, off[y]),
                     "offense_if_over": off[y] if over > 0 else 0,
                     "penalties": ("$1M off that season's international pool" if over > 0 else "")
                     + ("; first draft pick back 10 slots" if over > 40e6 else "")})
    return rows


def best_restructure(rows: list[dict], season: int) -> dict | None:
    """The restructure that frees the most 2027 room without moving money into 2026 (an open question) or putting a
    later season over the line; ties go to the later season with the most room."""
    ok = [r for r in rows if r.get("allowed", True) and r["from"] == season and not r["into_past_season"]
          and not r["over_line_after"]]
    return max(ok, key=lambda r: (r["room_2027_m"], -r["to"])) if ok else None


def guaranteed_by_season(run: Run, season: int) -> dict[int, float]:
    """Gwinnett's guaranteed salaries by season from `season` on, summed as the money plan sums them (`payroll.book`:
    every contract with a dollar salary in those seasons, credits counted)."""
    out: dict[int, float] = {}
    for p in gwinnett(run):
        sal = {y: float(v) for y, v in p.fods.contract.items()
               if isinstance(v, (int, float)) and y >= season and v != 0}
        if any(v > 0 for v in sal.values()):
            for y, v in sal.items():
                out[y] = out.get(y, 0.0) + v
    return out


def payroll_now(run: Run, team: dict, years: list[int], plan: dict, tolerance: float = 1.0) -> dict[int, float]:
    """FODS's Total Payroll by season as it stands now: the rosters read's row, with each season FODS was read for
    since (money-plan.json gwinnettRead.totalPayroll, the read after Woodruff's restructure) in its place. Gwinnett's
    guaranteed salaries on the run (with gwinnettRead.contractChanges applied) must add up to that newer read, as in
    the money plan (`payroll.check_payroll`), or the planner stops: every number after rests on them."""
    pay = payroll_years(team, years)
    want = {int(y): float(v) for y, v in ((plan.get("gwinnettRead") or {}).get("totalPayroll") or {}).items()}
    if not want:
        return pay
    got = guaranteed_by_season(run, min(want))
    off = {y: got.get(y, 0.0) - want[y] for y in want if abs(got.get(y, 0.0) - want[y]) > tolerance}
    if off:
        raise SystemExit("offseason planner: Gwinnett's guaranteed salaries differ from FODS's Total Payroll: "
                         + ", ".join(f"{y} {d:+,.0f}" for y, d in sorted(off.items()))
                         + " (read the roster again and update money-plan.json gwinnettRead)")
    for y in years:
        if y in want:
            pay[y] = want[y]
    return pay


def gw_team(run: Run, teams: list[dict]) -> dict:
    return next(t for t in teams if t["team"] == GWINNETT)


def build(run: Run, inputs: dict | None = None, factors: tuple[float, ...] = FACTORS,
          budgets: tuple[tuple[str, bool, float], ...] | None = None, moves: dict | None = None,
          plan: dict | None = None) -> dict:
    """The plan on FODS as it stands now: the contract changes since the rosters were read go on the run's players
    and FODS's newer Total Payroll read replaces the old row (money-plan.json gwinnettRead, `plan`); the tender list
    in force and this offseason's restructure come from the offseason autopilot's file (offseason-moves.json,
    `moves`). Kyle's restructure uses the offseason's one (aaa-cba: one a year, once per contract), so the plans
    pick no other; contracts restructured before (money-plan.json restructuredBefore) are left out of the table."""
    inputs = inputs or load_inputs()
    LG.apply_pitcher_roles(run.players, inputs)  # an SP or an RP, never both (Justin, Dec 29 2026, answer 4)
    moves = load_moves() if moves is None else moves
    plan = load_plan() if plan is None else plan
    budgets = budgets if budgets is not None else budgets_for(inputs)
    money = Money.from_inputs(inputs)
    years = list(range(run.season - 1, run.season + 5))
    team = gw_team(run, run.teams)
    changed = apply_changes(run, plan)
    pay = payroll_now(run, team, years, plan)
    prior_over = 1 if pay[run.season - 1] > money.line(run.season - 1) else 0
    in_force = tenders_in_force(moves)
    tenders = tender_calls(run, inputs, money, in_force)
    kept = [t for t in tenders if t.call.startswith("Tender")]
    matched = [t for t in tenders if t.call == "Match or decline"]
    tcost = sum(t.cost for t in kept)
    room_fods = money.room(pay[run.season], run.season)
    room_after = room_fods - tcost
    # 40-man spots: the five pending free agents leave; non-tenders and declines open more.
    on40 = [p for p in gwinnett(run) if p.fods.status in ("active_26", "40man_minors")]
    leaving = [p for p in on40 if p.seasons[0].status == "gone"]
    opened = [t for t in tenders if t.player.fods.status in ("active_26", "40man_minors")
              and t.call in ("Non-tender", "Decline")]
    spots = 40 - len(on40) + len(leaving) + len(opened)
    rs_done = restructure_in_force(moves, plan, run.season)
    before_names = list((plan.get("restructuredBefore") or {}).get("players", []))
    if rs_done and cf(rs_done["player"]) not in {cf(n) for n in before_names}:
        before_names.append(rs_done["player"])
    before = {cf(n) for n in before_names}
    per = int(inputs["restructure"].get("perOffseason", 1))
    used_by = rs_done["player"] if rs_done and per <= 1 else None
    rs_rows = restructures(run, inputs, money, pay, before, used_by)
    rs_best = best_restructure(rs_rows, run.season)
    rs = rs_done or rs_best  # what the "restructure" budgets carry
    if rs_done:
        rs_rows = [rs_done] + rs_rows
    scenarios = []
    for f in factors:
        for label, use_rs, over in budgets:
            r = rs if use_rs else None
            budget = room_after + over + extra_room(r)
            for d in DIRS:
                ss = signing_plan(run, inputs, money, d, budget, spots, f)
                pp = plan_payroll(pay, run.season, tcost, ss, r)
                scenarios.append(Scenario(d, f, label, over, r, ss, pp, money_rows(money, pp, prior_over)))
    base_pay = plan_payroll(pay, run.season, tcost, [])
    strength = LG.strength(run.players, run.repl, 0)
    gw = LG.roster(run.players, GWINNETT, 0)
    return {
        "inputs": inputs, "money": money, "payroll": pay, "prior_over": prior_over, "tenders": tenders,
        "kept_cost": tcost, "matched": matched, "tender_list": tender_list_check(tenders, in_force),
        "room_fods": room_fods, "room_after_tenders": room_after,
        "spots": spots, "leaving": leaving, "opened": opened, "scenarios": scenarios,
        "money_base": money_rows(money, base_pay, prior_over),
        "free_agents": {f: free_agents(run, inputs, money, factor=f) for f in factors},
        "qos": qualifying_offers(run, inputs), "extensions": extensions(run, inputs),
        "restructures": rs_rows, "best_restructure": rs_best, "restructure": rs, "restructure_in_force": rs_done,
        "restructured_before": before_names, "contract_changes": changed, "releases": releases(run, inputs),
        "strength": strength, "lineup": LG.best_lineup(gw, 0, run.repl),
        "strength_after": {(sc.direction, sc.factor, sc.budget): after_rank(run, sc, strength, inputs)
                           for sc in scenarios},
    }


def division_of(team: str, inputs: dict) -> str:
    return next((k for k, v in inputs.get("divisions", {}).items() if k != "source" and team in v), "")


def after_rank(run: Run, sc: Scenario, strength: list[dict], inputs: dict) -> dict:
    """Gwinnett's 2027 lineup points above replacement and its rank in the league, the NL and the NL East after a
    plan's signings (the other 29 teams as they stand today, their own free agents gone)."""
    gw = LG.roster(run.players, GWINNETT, 0) + [s.fa.player for s in sc.signings]
    par = LG.best_lineup(gw, 0, run.repl).total
    return ranks(par, strength, inputs)


def ranks(par: float, strength: list[dict], inputs: dict) -> dict:
    div = division_of(GWINNETT, inputs)
    others = [r for r in strength if r["team"] != GWINNETT]
    lg = div.split()[0]
    return {"par": par, "rank": 1 + sum(1 for o in others if o["par"] > par),
            "league_rank": 1 + sum(1 for o in others if o["par"] > par and division_of(o["team"], inputs).startswith(lg)),
            "division_rank": 1 + sum(1 for o in others if o["par"] > par and division_of(o["team"], inputs) == div)}


# --- writing -------------------------------------------------------------------------------------------------------

def _csv(path: Path, rows: list[dict]) -> Path:
    if not rows:
        write_atomic(path, "")
        return path
    cols = list(rows[0].keys())
    for r in rows[1:]:
        for k in r:
            if k not in cols:
                cols.append(k)
    with atomic_open(path) as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        for r in rows:
            w.writerow({k: (json.dumps(v) if isinstance(v, (list, dict)) else v) for k, v in r.items()})
    return path


def tender_rows(tenders: list[Tender]) -> list[dict]:
    out = []
    for t in tenders:
        p = t.player
        out.append({"player": p.name, "kind": t.kind, "where": p.fods.status, "age": int(p.age) if p.age else None,
                    "role": p.role, "value_2027_m": m(values(p)[0]), "cost_2027_m": m(t.cost),
                    "cost_source": t.cost_source, "real_life": t.real_life,
                    "keep_compete_m": m(t.keep["compete"]), "keep_retool_m": m(t.keep["retool"]),
                    "keep_rebuild_m": m(t.keep["rebuild"]), "on_26": t.needed, "call": t.call, "why": t.why,
                    "on_tender_list": t.listed, "planner_call": t.planner_call, "planner_why": t.planner_why,
                    "control": " ".join(f"{y}:{p.fods.token(y) or ''}" for y in range(2027, 2032) if p.fods.token(y))})
    return out


def tender_list_check(tenders: list[Tender], in_force: dict[str, tuple[str, float | None]]) -> dict:
    """How the tender list in force and the planner's own calls compare: who the planner would call another way, who
    the list leaves out (the planner's call stands for him) and the list's names no Gwinnett control player matches."""
    names = {cf(t.player.name) for t in tenders}
    return {"on_list": sum(1 for t in tenders if t.listed),
            "planner_differs": [f"{t.player.name}: list {t.call.lower()}, planner {t.planner_call.lower()}"
                                for t in tenders if t.listed and same_call(t.call) != same_call(t.planner_call)],
            "not_on_list": [t.player.name for t in tenders if not t.listed],
            "unmatched": sorted(k for k in in_force if k not in names)}


def fa_rows(fas: list[FreeAgent], limit: int = 120) -> list[dict]:
    out = []
    for f in fas[:limit]:
        p = f.player
        r = {"player": p.name, "age": int(p.age) if p.age else None, "former_team": f.former_team,
             "eligible": ",".join(sorted(p.elig)), "value_2027_m": m(f.league_values[0]),
             "value_2028_m": m(f.league_values[1]), "value_2029_m": m(f.league_values[2]),
             "adds_to_gwinnett_2027_m": m(f.gw_2027), "life_like_max_years": f.max_years,
             "market_points": round(f.market_points, 1), "market_years": f.market_years}
        for b in f.bids:
            r[f"aav_{b.years}y_m"] = m(b.aav) if b.life_like else f"({m(b.aav)})"
        for d in DIRS:
            b = f.best[d]
            r[f"best_{d}"] = f"{b.years}y ${b.aav / 1e6:.1f}M ({b.points:.1f} pts)" if b else ""
            r[f"score_{d}_m"] = m(b.score[d]) if b else None
            r[f"surplus_{d}_m"] = m(b.surplus[d]) if b else None
            n, aav, pts = f.walkaway[d]
            r[f"walkaway_{d}"] = f"{n}y ${aav / 1e6:.1f}M ({pts:.1f} pts)" if pts else ""
        out.append(r)
    return out


def plan_rows(scenarios: list[Scenario]) -> list[dict]:
    out = []
    for sc in scenarios:
        for i, s in enumerate(sc.signings, 1):
            p = s.fa.player
            n, w_aav, w_pts = s.walkaway
            dead = 0.5 * s.bid.aav * (s.bid.years - 1)
            out.append({"direction": sc.direction, "market": sc.factor, "budget": sc.budget, "order": i,
                        "player": p.name, "age": int(p.age) if p.age else None, "former_team": s.fa.former_team,
                        "fills": ",".join(sorted(p.elig - {"UT", "DH"})),
                        "bid": f"{s.bid.years}y ${s.bid.aav / 1e6:.2f}M ({s.bid.points:.1f} pts)",
                        "aav_m": m(s.bid.aav), "years": s.bid.years, "points": round(s.bid.points, 1),
                        "walk_away": f"{n}y ${w_aav / 1e6:.2f}M ({w_pts:.1f} pts)" if w_pts else "none",
                        "adds_2027_m": m(s.adds_2027), "value_2028_m": m(s.fa.league_values[1]),
                        "score_m": m(s.score), "surplus_all_years_m": m(s.surplus),
                        "dead_if_cut_after_2027_m": m(dead), "market_points": round(s.fa.market_points, 1)})
    return out


def scenario_rows(scenarios: list[Scenario], after: dict) -> list[dict]:
    out = []
    for sc in scenarios:
        a = after[(sc.direction, sc.factor, sc.budget)]
        r27 = next(r for r in sc.money if r["season"] == min(sc.payroll))
        out.append({"direction": sc.direction, "market": sc.factor, "budget": sc.budget,
                    "signings": "; ".join(f"{s.fa.player.name} {s.bid.years}y ${s.bid.aav / 1e6:.1f}M"
                                          for s in sc.signings),
                    "aav_2027_m": m(sum(s.bid.aav for s in sc.signings)),
                    "restructure": (f"{sc.restructure['player']} ${sc.restructure['amount_m']}M "
                                    f"{sc.restructure['from']}->{sc.restructure['to']}"
                                    + (" (on FODS: in the payroll)" if sc.restructure.get("applied") else "")
                                    if sc.restructure else ""),
                    "lineup_par_after": round(a["par"], 1), "rank_after": a["rank"],
                    "nl_rank_after": a["league_rank"], "nl_east_rank_after": a["division_rank"],
                    "payroll_2027_m": r27["payroll_m"], "room_2027_m": r27["room_m"],
                    "real_dollars_2027": r27["real_dollars"], "penalties_2027": r27["penalties"],
                    **{f"payroll_{r['season']}_m": r["payroll_m"] for r in sc.money if r["season"] > min(sc.payroll)}})
    return out


def write(run: Run, b: dict, out_dir: str | Path = DEFAULT_OUT) -> dict[str, Path]:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    tag = f"{run.season}-{run.variant}"
    paths = {}
    paths["tenders"] = _csv(out / f"offseason-{tag}-tenders.csv", tender_rows(b["tenders"]))
    for f, fas in b["free_agents"].items():
        paths[f"free_agents_{f}"] = _csv(out / f"offseason-{tag}-free-agents-market{f}.csv", fa_rows(fas))
    paths["signings"] = _csv(out / f"offseason-{tag}-signings.csv", plan_rows(b["scenarios"]))
    paths["plans"] = _csv(out / f"offseason-{tag}-plans.csv", scenario_rows(b["scenarios"], b["strength_after"]))
    paths["money"] = _csv(out / f"offseason-{tag}-money.csv", [
        {"plan": "tenders only", **r} for r in b["money_base"]] + [
        {"plan": f"{sc.direction} / market {sc.factor} / {sc.budget}", **r} for sc in b["scenarios"]
        for r in sc.money])
    paths["qos"] = _csv(out / f"offseason-{tag}-qualifying-offers.csv", b["qos"])
    paths["extensions"] = _csv(out / f"offseason-{tag}-extensions.csv", b["extensions"])
    paths["restructures"] = _csv(out / f"offseason-{tag}-restructures.csv", b["restructures"])
    paths["releases"] = _csv(out / f"offseason-{tag}-releases.csv", b["releases"])
    paths["strength"] = _csv(out / f"offseason-{tag}-team-strength.csv", [
        {**r, "par": round(r["par"], 1), "hit_par": round(r["hit_par"], 1), "pitch_par": round(r["pitch_par"], 1)}
        for r in b["strength"]])
    lu = b["lineup"]
    paths["lineup"] = _csv(out / f"offseason-{tag}-lineup.csv", [
        {"slot": sl, "player": p.name, "par": round(v, 1), "value_m": m(v * run.price["per_par"]),
         "contract_2027": p.seasons[0].status} for sl, p, v in lu.hitters + lu.pitchers])
    summary = {
        "season": run.season, "variant": run.variant, "price_per_par": round(run.price["per_par"]),
        "payroll_2027_m": m(b["payroll"][run.season]), "contract_changes": b.get("contract_changes", []),
        "room_fods_m": m(b["room_fods"]), "tender_cost_m": m(b["kept_cost"]),
        "room_after_tenders_m": m(b["room_after_tenders"]), "forty_man_spots_open": b["spots"],
        "leaving": [p.name for p in b["leaving"]], "non_tenders": [t.player.name for t in b["opened"]],
        "match_or_decline": [t.player.name for t in b["matched"]],
        "tender_list": b.get("tender_list", {}),
        "lineup_par": round(lu.total, 1),
        "today": ranks(lu.total, b["strength"], b["inputs"]),
        "restructure_in_force": {k: v for k, v in (b.get("restructure_in_force") or {}).items() if k != "why"} or None,
        "restructured_before": b.get("restructured_before", []),
        "best_restructure": b["best_restructure"],
        "plans": scenario_rows(b["scenarios"], b["strength_after"]),
    }
    p = out / f"offseason-{tag}-summary.json"
    write_atomic(p, json.dumps(summary, indent=2))
    paths["summary"] = p
    return paths
