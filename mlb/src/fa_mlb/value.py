"""Player values for the AAA league: points above replacement, contract dollars, surplus, and the dynasty view.

1. Points: each projection scored under the league's ruleset (`scoring.py`, either reading).
2. Replacement: the league starts 15 a day in 30 teams, so the lineup slots are filled scarcest first (C, SS, 2B, 3B,
   1B, OF x3, UT; SP x6 per team, the active roster's cap; RP x4), by projected points. A slot's replacement rate is
   the points per opportunity (game for a hitter, start for a starter, appearance for a reliever) of the ten best
   players left over (`REPL_N`) who are eligible there. Points above replacement (PAR) = opportunities x (rate - replacement
   rate), at the player's best eligible slot. Below replacement counts as 0: a team benches or cuts him.
3. Dollars: the league's own price of a point, from its market contracts (every guaranteed 2027 salary of $2M or more
   on the 30 rosters): ($ paid above the minimum) / (their PAR). Value = PAR x that price.
4. Contracts: guaranteed years cost their salary (a release saves at most half of a future year, a quarter of the
   current one); team-control years cost the league minimum and arbitration years a share of the player's value,
   both of which the team may decline (so never below 0); after the last controlled year he is gone.
5. Dynasty: 2027-2031 weighted by the direction Kyle picks (compete, retool, rebuild).

Future seasons: the 2027 rates aged a year at a time (Marcel's curve). Playing time comes from playing-time model v1
(`pt.py`, studies/PREREG-playing-time-v1.md) where its study adopted it; otherwise the first rule: moving to a full
role (halfway in 2028, all of it from 2029) times an availability that falls with age, optimistic for young
part-timers.
"""

from __future__ import annotations

import json
import math
import os
from dataclasses import dataclass, field
from pathlib import Path

from .fods import FodsPlayer
from .project import (FLD_RATES, HIT_RATES, PIT_RATES, RELIEF_OUTS, REL_RATES, START_RATES, Projection, age_mult,
                      hitter_line, pitcher_line)
from .scoring import Ruleset

TEAMS = 30
HIT_SLOTS = [("C", 1), ("SS", 1), ("2B", 1), ("3B", 1), ("1B", 1), ("OF", 3), ("UT", 1)]
SP_PER_TEAM, RP_PER_TEAM = 6, 4
YEARS = [2027, 2028, 2029, 2030, 2031]
REPL_N = 10  # players left over after the starters whose average rate is replacement level
MIN_SALARY = {2026: 760_000, 2027: 780_000}
ARB_SHARE = {"ARB1": 0.30, "ARB2": 0.45, "ARB3": 0.60, "ARB4": 0.70, "ARB": 0.45}
FULL = {"H": 150.0, "SP": 30.0, "RP": 62.0}
DIRECTIONS = {
    "compete": [1.0, 0.6, 0.35, 0.2, 0.1],
    "retool": [0.7, 0.8, 0.7, 0.5, 0.3],
    "rebuild": [0.3, 0.6, 0.9, 1.0, 0.8],
}
OF_SET = {"OF", "LF", "CF", "RF"}


def min_salary(year: int) -> float:
    return MIN_SALARY.get(year, MIN_SALARY[2027] + 20_000 * (year - 2027))


def availability(age: float | None, pitcher: bool) -> float:
    if age is None:
        return 1.0
    if pitcher:
        return 0.95 ** max(0.0, age - 30)
    a = age
    m = 0.96 ** max(0.0, min(a, 34) - 31)
    return m * 0.92 ** max(0.0, a - 34)


@dataclass
class Season:
    year: int
    pts_h: float = 0.0
    pts_p: float = 0.0
    g: float = 0.0  # hitter games
    gs: float = 0.0
    apps: float = 0.0
    start_eq: float = 0.0  # starts plus relief outings counted by their outs as fractions of a start
    par: float = 0.0
    slot: str | None = None
    value: float = 0.0  # $ (contract dollars)
    salary: float | None = None
    status: str = ""  # guaranteed | TC | MiLB | ARB1.. | gone | free agent
    surplus: float = 0.0


@dataclass
class PlayerValue:
    mlbam_id: int | None
    name: str
    age: float | None
    role: str
    elig: set[str]
    fods: FodsPlayer | None
    proj: Projection | None
    seasons: list[Season] = field(default_factory=list)
    dynasty: dict[str, float] = field(default_factory=dict)  # direction -> weighted surplus
    talent: dict[str, float] = field(default_factory=dict)  # direction -> weighted value, salary ignored
    maybe_rostered: bool = False  # not linked, but a FODS player carries his name: not shown as a free agent

    @property
    def y1(self) -> Season:
        return self.seasons[0]


def eligibility(pr: Projection | None, fp: FodsPlayer | None) -> set[str]:
    out: set[str] = set()
    if fp and fp.positions:
        for p in fp.positions:
            p = p.upper()
            out.add("OF" if p in OF_SET else p)
    elif pr:
        if pr.hitter:
            for p, g in pr.pos_games.items():
                if g >= 10 and p in {"C", "1B", "2B", "3B", "SS", "LF", "CF", "RF"}:
                    out.add("OF" if p in OF_SET else p)
            if pr.main_pos and pr.main_pos != "DH":
                out.add("OF" if pr.main_pos in OF_SET else pr.main_pos)
            out.add("DH")
        if pr.pitcher:
            out.add("SP" if pr.start_share >= 0.5 else "RP")
            if 0.2 <= pr.start_share <= 0.8:
                out |= {"SP", "RP"}
    if out & {"C", "1B", "2B", "3B", "SS", "OF", "DH"}:
        out.add("UT")
    if "P" in out:
        out.discard("P")
        if pr and pr.pitcher:
            out.add("SP" if pr.start_share >= 0.5 else "RP")
    return out


def _aged(rates: dict[str, float], age0: float | None, age: float | None, side: str | None = None,
          model: str = "") -> dict[str, float]:
    """Rates aged from age0 to age: by stat-by-stat curves (studies/PREREG-model-v4.md stage 3: a study's
    `project.AGING_LATER`, else the adopted curves a projection names in `later_aging`), or the flat rule."""
    if age0 is None or age is None:
        return dict(rates)
    from . import aging, project as _P

    curves = _P.AGING_LATER if _P.AGING_LATER is not None else (aging.adopted(model) if model else None)
    if curves is not None:
        side = side or ("P" if any(k.startswith("p_") for k in rates) else "H")
        return {k: v * (1.0 if k in _P.NO_AGE else aging.mult(curves, side, k, age, age0)) for k, v in rates.items()}
    return {k: v * age_mult(age, k) / age_mult(age0, k) for k, v in rates.items()}


def ahead(pr: Projection, side: str, k: int) -> float | None:
    """Playing time k seasons after the projection's from playing-time model v1 (`pr.pa_ahead` / `pr.outs_ahead`,
    keyed by h = k + 1), or None where the study kept the rule. Past h = 3 (no test season reaches that far): h = 3's
    time times the change in `availability` between the ages (studies/PREREG-playing-time-v1.md, decision 2)."""
    d = pr.pa_ahead if side == "H" else pr.outs_ahead
    h = k + 1
    if h in d:
        return d[h]
    if h > 3 and 3 in d:
        a3 = pr.age + 2 if pr.age is not None else None
        ak = pr.age + k if pr.age is not None else None
        base = availability(a3, side == "P")
        return d[3] * (availability(ak, side == "P") / base if base > 0 else 1.0)
    return None


def season_lines(pr: Projection, year: int) -> tuple[dict[str, float], dict[str, float]]:
    """(hitter line, pitcher line) for `year`: the projection itself for its season, aged and re-timed after it.

    Later seasons' playing time is playing-time model v1's where it was adopted (`ahead`), else the rule: halfway to
    a full role the next season and all of it after, times an availability that falls with age."""
    if year == pr.season:
        return pr.hitter, pr.pitcher
    k = year - pr.season
    age = pr.age + k if pr.age is not None else None
    h, p = {}, {}
    if pr.hitter:
        pa = ahead(pr, "H", k)
        if pa is None:
            g0 = pr.hitter["b_pa"] / pr.pa_per_g
            g = (g0 + FULL["H"]) / 2 if k == 1 else FULL["H"]
            pa = min(g, 162) * availability(age, False) * pr.pa_per_g
        h = hitter_line(_aged(pr.hit_rates, pr.age, age, "H", pr.later_aging), pa)
    if pr.pitcher:
        outs = ahead(pr, "P", k)
        if outs is None:
            role = "SP" if pr.start_share >= 0.5 else "RP"
            outs0 = pr.pitcher["p_outs"]
            full = FULL["SP"] * 3 * pr.ip_per_gs if role == "SP" else FULL["RP"] * RELIEF_OUTS
            outs = ((outs0 + full) / 2 if k == 1 else full) * availability(age, True)
        p = pitcher_line(_aged(pr.pit_rates, pr.age, age, "P", pr.later_aging), outs, pr.start_share, pr.ip_per_gs)
    return h, p


def _opps(h: dict, p: dict, pa_per_g: float) -> tuple[float, float, float]:
    g = (h.get("b_pa", 0) / pa_per_g) if h else 0.0
    gs = p.get("p_gs", 0.0) if p else 0.0
    apps = (p.get("p_g", 0.0) - gs) if p else 0.0
    return g, gs, apps


@dataclass
class Replacement:
    rate: dict[str, float]  # slot -> points per opportunity
    cut: dict[str, list[str]]  # slot -> the five names that set it


def replacement(players: list[PlayerValue], teams: int = TEAMS) -> Replacement:
    """Fill every team's starting slots, scarcest first, by 2027 points; replacement = the next REPL_N left over.

    The utility slot takes any hitter, so its replacement is never below a position's: anyone a team could pick up
    for a position it could also play at utility."""
    hitters = sorted([p for p in players if p.y1.pts_h > 0 and p.y1.g > 0], key=lambda p: -p.y1.pts_h)
    used: set[int] = set()
    rate, cut = {}, {}

    def rate_of(group, kind):
        if kind == "H":
            tot, opp = sum(p.y1.pts_h for p in group), sum(p.y1.g for p in group)
        elif kind == "SP":
            tot, opp = sum(p.y1.pts_p for p in group), sum(p.y1.start_eq for p in group)
        else:
            tot, opp = sum(p.y1.pts_p for p in group), sum(p.y1.apps + p.y1.gs for p in group)
        return tot / opp if opp else 0.0

    for slot, n in HIT_SLOTS:
        need = n * teams
        el = [p for p in hitters if id(p) not in used and (slot in p.elig or (slot == "UT" and "UT" in p.elig))]
        for p in el[:need]:
            used.add(id(p))
    for slot, _ in HIT_SLOTS:
        left = [p for p in hitters if id(p) not in used and slot in p.elig][:REPL_N]
        rate[slot], cut[slot] = rate_of(left, "H"), [p.name for p in left]
    rate["UT"] = max(rate[s] for s, _ in HIT_SLOTS)
    def share(p):
        return p.proj.start_share if p.proj else 0.0
    sps = sorted([p for p in players if share(p) >= 0.5 and p.y1.gs > 0], key=lambda p: -p.y1.pts_p)
    left = sps[SP_PER_TEAM * teams: SP_PER_TEAM * teams + REPL_N]
    rate["SP"], cut["SP"] = rate_of(left, "SP"), [p.name for p in left]
    rps = sorted([p for p in players if share(p) < 0.5 and p.y1.apps + p.y1.gs > 0 and p.y1.pts_p > 0],
                 key=lambda p: -p.y1.pts_p)
    left = rps[RP_PER_TEAM * teams: RP_PER_TEAM * teams + REPL_N]
    rate["RP"], cut["RP"] = rate_of(left, "RP"), [p.name for p in left]
    return Replacement(rate, cut)


MODEL_DIR = Path(__file__).resolve().parents[2] / "models"


def load_replacement(season: int, variant: str, path: Path | None = None) -> dict | None:
    """The replacement rates studies/PREREG-values-v3.md adopted for `season`: each slot's realized rate in the two
    seasons before it (`models/replacement-<season>.json`, written by `studies/values_v3.py`), in the scoring reading
    asked. None without a file, or with FA_MLB_REPL=projected in the environment (the projections' own, as before)."""
    if os.environ.get("FA_MLB_REPL") == "projected":
        return None
    p = path or MODEL_DIR / f"replacement-{season}.json"
    if not p.exists():
        return None
    body = json.loads(p.read_text())
    if "checksum" in body:  # written by studies/values_v3.py; a hand edit or a bad merge no longer goes unseen
        from .pt import checksum

        if body["checksum"] != checksum({k: v for k, v in body.items() if k != "checksum"}):
            raise ValueError(f"{p}: checksum does not match its contents")
    reading = body["readings"].get(variant)
    if not reading:
        return None
    return {"rates": dict(reading["rates"]), "seasons": body["seasons"], "source": p.name}


def par_of(s: Season, elig: set[str], repl: Replacement, start_share: float = 0.0) -> tuple[float, str | None]:
    """PAR at the best slot. A pitcher who mostly starts is valued per start against the starters' replacement even
    when FODS lists him only as a reliever: in an RP slot he scores his starts all the same (and does not count toward
    the six-starter cap). Everyone else who pitches is valued per appearance, starts included."""
    best, slot = 0.0, None
    if s.g > 0:
        for sl in ("C", "SS", "2B", "3B", "1B", "OF", "UT"):
            if sl in elig:
                v = s.g * (s.pts_h / s.g - repl.rate[sl])
                if slot is None or v > best:
                    best, slot = v, sl
    pit, ps = 0.0, None
    if s.gs > 0 and start_share >= 0.5:
        n = s.start_eq or s.gs  # a swingman's relief points are not credited to his starts
        pit, ps = n * (s.pts_p / n - repl.rate["SP"]), ("SP" if "SP" in elig else "RP(starts)")
    elif s.apps + s.gs > 0:
        n = s.apps + s.gs
        pit, ps = n * (s.pts_p / n - repl.rate["RP"]), ("RP" if "RP" in elig or "SP" not in elig else "SP(relief)")
    if ps and s.g == 0:
        return max(0.0, pit), ps
    if ps and slot:  # two-way: both halves count
        return max(0.0, best) + max(0.0, pit), "UT+" + ps
    return max(0.0, best), slot


def par_margin(s: Season, elig: set[str], repl: Replacement, start_share: float = 0.0) -> float:
    """`par_of` before its floors: the PAR of the season's line at its best slot, below replacement negative (two-way
    players add both halves). The upside map reads this (studies/PREREG-model-v4.md stage 4)."""
    best = None
    if s.g > 0:
        for sl in ("C", "SS", "2B", "3B", "1B", "OF", "UT"):
            if sl in elig:
                v = s.g * (s.pts_h / s.g - repl.rate[sl])
                best = v if best is None or v > best else best
    pit = None
    if s.gs > 0 and start_share >= 0.5:
        n = s.start_eq or s.gs
        pit = n * (s.pts_p / n - repl.rate["SP"])
    elif s.apps + s.gs > 0:
        n = s.apps + s.gs
        pit = n * (s.pts_p / n - repl.rate["RP"])
    return (best or 0.0) + (pit or 0.0)


def build(projections: dict[int, Projection], fods_players: list[FodsPlayer], rs: Ruleset,
          years: list[int] = YEARS) -> list[PlayerValue]:
    by_mlbam = {p.mlbam_id: p for p in fods_players if p.mlbam_id}
    out: list[PlayerValue] = []
    seen: set[int] = set()
    for pid, pr in projections.items():
        fp = by_mlbam.get(pid)
        out.append(_player(pr, fp, rs, years))
        seen.add(pid)
    for fp in fods_players:  # rostered but not projected (no MLB or Triple-A line in three seasons, or not linked)
        if fp.mlbam_id in seen and fp.mlbam_id is not None:
            continue
        pv = PlayerValue(fp.mlbam_id, fp.name, None, "P" if fp.is_pitcher else "H", eligibility(None, fp), fp, None,
                         [Season(y) for y in years])
        out.append(pv)
    return out


def _player(pr: Projection, fp: FodsPlayer | None, rs: Ruleset, years: list[int]) -> PlayerValue:
    pv = PlayerValue(pr.mlbam_id, fp.name if fp else pr.name, pr.age, pr.role, eligibility(pr, fp), fp, pr)
    for y in years:
        h, p = season_lines(pr, y)
        g, gs, apps = _opps(h, p, pr.pa_per_g)
        eq = gs + apps * RELIEF_OUTS / (3 * pr.ip_per_gs) if pr.ip_per_gs else gs
        pv.seasons.append(Season(y, rs.score(h) if h else 0.0, rs.score(p) if p else 0.0, g, gs, apps, eq))
    return pv


def price_per_par(players: list[PlayerValue], year: int = 2027, floor: float = 2_000_000) -> dict:
    """The league's price of a point: market contracts' dollars above the minimum over their PAR."""
    rows = []
    for p in players:
        if not p.fods or not p.proj:
            continue
        s = p.fods.salary(year)
        if s is None or s < floor:
            continue
        rows.append((s - min_salary(year), p.y1.par))
    paid = sum(r[0] for r in rows)
    par = sum(r[1] for r in rows)
    # Least-squares slope through the origin, as a check on the ratio.
    num = sum(d * a for d, a in rows)
    den = sum(a * a for _, a in rows)
    # The slope is the price used: it is set by the stars' contracts, where the market prices production; the
    # ratio of sums also counts every old long deal paying for seasons past, which inflates the price of a point.
    return {"n": len(rows), "paid": paid, "par": par, "ratio": paid / par if par else 0.0,
            "per_par": num / den if den else 0.0}


def contract_year(fp: FodsPlayer | None, year: int) -> tuple[str, float | None]:
    if fp is None:
        return "free agent", None
    s = fp.salary(year)
    if s is not None:
        return "guaranteed", s
    t = fp.token(year)
    if t == "TC":
        return "TC", min_salary(year)
    if not fp.contract and fp.status == "minors_non40":
        # CBA: "MiLB/Minors players do not count towards the salary cap"; once up he is team control (three years at
        # the minimum) and then arbitration, so for five years he costs the minimum at most.
        return "MiLB", min_salary(year)
    if t and t.startswith("ARB"):
        return t, None  # priced from value
    return "gone", None


def price(players: list[PlayerValue], repl: Replacement, per_par: float, years: list[int] = YEARS) -> None:
    for p in players:
        for i, s in enumerate(p.seasons):
            s.par, s.slot = par_of(s, p.elig, repl, p.proj.start_share if p.proj else 0.0)
            s.value = s.par * per_par
            status, sal = contract_year(p.fods, s.year)
            if status.startswith("ARB"):
                sal = max(min_salary(s.year), ARB_SHARE.get(status, 0.45) * s.value)
            s.status, s.salary = status, sal
            if status == "guaranteed":
                keep = 0.75 if i == 0 else 0.5
                s.surplus = max(s.value - max(sal, 0.0), -keep * max(sal, 0.0))
            elif status in ("TC", "MiLB") or status.startswith("ARB"):
                s.surplus = max(0.0, s.value - sal)
            elif status == "free agent":
                s.surplus = 0.0  # no rights: what he is worth is what someone must pay him
            else:
                s.surplus = 0.0
        for d, w in DIRECTIONS.items():
            p.dynasty[d] = sum(wi * s.surplus for wi, s in zip(w, p.seasons))
            p.talent[d] = sum(wi * s.value for wi, s in zip(w, p.seasons))


def finite(x: float) -> float:
    return x if math.isfinite(x) else 0.0
