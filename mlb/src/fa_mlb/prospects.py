"""Prospect values and the draft board (studies/PREREG-prospects-v1.md and its addendum).

The player values (`value.py`) give nothing to a player without an MLB or Triple-A projection, so the farm, the draft
class and every minor leaguer on a trade block were invisible. This module values them in the league's own dollars:

* **V**, the outcome: the MLB value a player went on to produce, sum over the next 9 seasons of 0.9^(k-1) x
  max(0, PAR$ - $0.78M), each MLB season scored by the AAA ruleset against the 2027 replacement rates and priced at
  the league's $ per point (starters with their expected quality starts: the addendum).
* **Question 1** (`Cells`): a minor-league season (level, age against the level, points rate against the level)
  predicts V. Three binned models, B0 < B1 < M1, compared on 2015-2016 after training on 2010-2014.
* **Question 2** (`draft_curve`): what a Rule 4 pick was worth, by pick bucket and high school against college,
  2008-2016 picks.
* **The board**: the 2026 class (the AAA league's next FYPD) by the curve, with each pick's real signing bonus, which
  the CBA takes from a bonus pool set by draft slot; Gwinnett's six picks chosen within that pool (`plan_picks`);
  every minor leaguer's value from his 2026 line (the farm, the league's prospects, the MiLB free agents).
"""

from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date

import numpy as np

from .http import atomic_open, write_atomic
from . import qs as Q, value as V
from .lines import SeasonLine, season_age
from .scoring import Ruleset

MINOR_LEVELS = ("AAA", "AA", "A+", "A")  # highest first
MINOR_SPORTS = {"AAA": 11, "AA": 12, "A+": 13, "A": 14}
SIGNED_SPORTS = (1, 11, 12, 13, 14, 16)
MIN_PA, MIN_OUTS = 150, 90
MLB_AB_MAX, MLB_OUTS_MAX = 130, 150  # the CBA's MiLB free-agency line: under 130 at-bats, under 50 innings
HORIZON, DISCOUNT = 9, 0.9
FLOOR = 780_000  # the 2027 minimum salary: a season is worth what it produces above it
AGE_EDGES = (-2.5, -1.0, 0.5)
QUINTILES = (0.2, 0.4, 0.6, 0.8)
PSEUDO_M1, PSEUDO_CURVE = 20, 10
BUCKETS = ((1, 5), (6, 10), (11, 20), (21, 30), (31, 50), (51, 75), (76, 100), (101, 150), (151, 200), (201, 300),
           (301, 10_000))
HS_AGE = 19.5
from .project import RELIEF_OUTS  # noqa: E402 (one copy, audit H-28)
OF_POS = ("LF", "CF", "RF", "OF")


# ---------------------------------------------------------------------------------------------------------------
# One MLB season in dollars


def expected_qs(pit: dict[str, float]) -> float:
    """Quality starts a season's line implies (addendum): 5+ starts, starters' innings = outs less 3.3 a relief game."""
    gs, g, outs = pit.get("p_gs", 0.0), pit.get("p_g", 0.0), pit.get("p_outs", 0.0)
    if gs < 5 or outs <= 0:
        return 0.0
    start_outs = max(0.0, outs - RELIEF_OUTS * max(0.0, g - gs))
    era = pit.get("p_er", 0.0) * 27.0 / outs
    return gs * Q.qs_rate(start_outs / 3.0 / gs, era)


def eligibility(ln: SeasonLine, hitter: bool) -> set[str]:
    out: set[str] = set()
    if hitter:
        for p in ("C", "1B", "2B", "3B", "SS"):
            if ln.pos_games.get(p, 0) >= 10:
                out.add(p)
        if sum(ln.pos_games.get(p, 0) for p in OF_POS) >= 10:
            out.add("OF")
        out.add("UT")
    return out


@dataclass
class Valuer:
    """Prices one MLB season: PAR at the best slot against the 2027 replacement rates, times the $ per point."""
    rs: Ruleset
    repl: V.Replacement
    per_par: float
    qs: bool = True  # the addendum's reading; False = the first file's (no quality starts)

    def season(self, ln: SeasonLine) -> float:
        pit = ln.pit if ln.pit.get("p_g", 0) > 0 else {}
        hitter = ln.pa > 0 and (ln.pa >= 50 or not pit)
        s = V.Season(ln.season)
        if hitter:
            s.pts_h = self.rs.score({**ln.bat, **ln.fld})
            s.g = ln.bat.get("b_g", 0.0) or ln.pa / 4.0
        share = 0.0
        if pit:
            p = dict(pit)
            if self.qs:
                p["p_qs"] = expected_qs(pit)
            s.pts_p = self.rs.score(p)
            s.gs = pit.get("p_gs", 0.0)
            s.apps = pit["p_g"] - s.gs
            share = s.gs / pit["p_g"]
        par, _ = V.par_of(s, eligibility(ln, hitter), self.repl, share)
        mult = 162 / 60 if ln.season == 2020 else 1.0
        return par * self.per_par * mult


def mlb_values(mlb: dict[int, dict[int, SeasonLine]], val: Valuer) -> dict[int, dict[int, float]]:
    """{mlbam: {season: PAR$}} for every MLB season line given (mlb = {season: {mlbam: line}})."""
    out: dict[int, dict[int, float]] = defaultdict(dict)
    for season, ls in mlb.items():
        for pid, ln in ls.items():
            out[pid][season] = val.season(ln)
    return out


def future_value(by_season: dict[int, float] | None, t: int, horizon: int = HORIZON) -> float:
    """V after season t: the next `horizon` MLB seasons, each above the minimum, discounted 0.9 a year."""
    if not by_season:
        return 0.0
    return sum(DISCOUNT ** (k - 1) * max(0.0, by_season.get(t + k, 0.0) - FLOOR) for k in range(1, horizon + 1))


def mlb_usage(mlb: dict[int, dict[int, SeasonLine]]) -> dict[int, dict[int, tuple[float, float]]]:
    """{mlbam: {season: (at-bats, outs)}} in MLB."""
    out: dict[int, dict[int, tuple[float, float]]] = defaultdict(dict)
    for season, ls in mlb.items():
        for pid, ln in ls.items():
            out[pid][season] = (ln.bat.get("b_ab", 0.0), ln.pit.get("p_outs", 0.0))
    return out


def past_threshold(usage: dict[int, tuple[float, float]] | None, before: int, first: int = 2008) -> bool:
    """More than 130 MLB at-bats or 150 outs in first..before-1: no longer a prospect (the MiLB free-agency line)."""
    if not usage:
        return False
    ab = sum(a for s, (a, _) in usage.items() if first <= s < before)
    outs = sum(o for s, (_, o) in usage.items() if first <= s < before)
    return ab > MLB_AB_MAX or outs > MLB_OUTS_MAX


# ---------------------------------------------------------------------------------------------------------------
# Question 1: a minor-league season


@dataclass
class Row:
    mlbam_id: int
    season: int
    level: str
    role: str  # "H" or "P"
    age: float
    age_rel: float
    rate_rel: float
    pa_or_outs: float
    team: str | None = None
    v: float = 0.0  # outcome (quality starts in)
    v_noqs: float = 0.0  # the first file's reading
    pred: dict[str, float] = field(default_factory=dict)


def _rate(ln: SeasonLine, role: str, rs: Ruleset) -> tuple[float, float]:
    """(points, opportunities): a hitter's batting and fielding per PA, a pitcher's line per out (no quality starts:
    the minor-league summaries have none, and the rate is read against the level's own mean anyway)."""
    if role == "H":
        return rs.score({**ln.bat, **ln.fld}), ln.pa
    return rs.score(ln.pit), ln.outs


def level_means(lines: dict[int, SeasonLine], birth: dict[int, date | None], season: int,
                rs: Ruleset) -> dict[str, tuple[float, float]]:
    """{role: (opportunity-weighted mean age, points per opportunity)} for one level-season."""
    out = {}
    for role in ("H", "P"):
        wa = w = pts = opp = 0.0
        for pid, ln in lines.items():
            p, o = _rate(ln, role, rs)
            if o <= 0:
                continue
            pts += p
            opp += o
            a = season_age(birth.get(pid), season)
            if a is not None:
                wa += a * o
                w += o
        out[role] = (wa / w if w else 0.0, pts / opp if opp else 0.0)
    return out


def season_rows(season: int, by_level: dict[str, dict[int, SeasonLine]], birth: dict[int, date | None],
                usage: dict[int, dict[int, tuple[float, float]]], rs: Ruleset, min_pa: float = MIN_PA,
                min_outs: float = MIN_OUTS) -> list[Row]:
    """One row per player and role at his highest level that season with 150 PA or 90 outs; players past the MiLB
    line in MLB before the season are left out, and so is anyone without a birth date."""
    means = {lvl: level_means(ls, birth, season, rs) for lvl, ls in by_level.items()}
    rows: list[Row] = []
    done: set[tuple[int, str]] = set()
    for lvl in MINOR_LEVELS:
        for pid, ln in (by_level.get(lvl) or {}).items():
            for role, need in (("H", min_pa), ("P", min_outs)):
                if (pid, role) in done:
                    continue
                pts, opp = _rate(ln, role, rs)
                if opp < need:
                    continue
                done.add((pid, role))
                if past_threshold(usage.get(pid), season):
                    continue
                age = season_age(birth.get(pid), season)
                if age is None:
                    continue
                mage, mrate = means[lvl][role]
                rows.append(Row(pid, season, lvl, role, float(age), age - mage,
                                (pts / opp) / mrate if mrate > 0 else 0.0, opp, ln.team))
    return rows


def age_bin(a: float) -> int:
    for i, e in enumerate(AGE_EDGES):
        if a <= e:
            return i
    return len(AGE_EDGES)


class Cells:
    """B0 (level x role), B1 (+ age bin), M1 (+ rate quintile, shrunk to B1 with 20 pseudo-rows) cell means."""

    def __init__(self, rows: list[Row], target: str = "v"):
        self.target = target
        acc: dict[tuple, list[float]] = defaultdict(list)
        rates: dict[tuple, list[float]] = defaultdict(list)
        for r in rows:
            rates[(r.level, r.role)].append(r.rate_rel)
        self.cuts = {k: np.quantile(np.array(v), QUINTILES) for k, v in rates.items()}
        for r in rows:
            y = getattr(r, target)
            k0 = (r.level, r.role)
            k1 = k0 + (age_bin(r.age_rel),)
            acc[("B0",) + k0].append(y)
            acc[("B1",) + k1].append(y)
            acc[("M1",) + k1 + (self.quintile(r),)].append(y)
        self.cell = {k: (len(v), float(np.mean(v))) for k, v in acc.items()}

    def quintile(self, r: Row) -> int:
        cuts = self.cuts.get((r.level, r.role))
        return int(np.searchsorted(cuts, r.rate_rel, side="right")) if cuts is not None else 2

    def predict(self, r: Row, model: str) -> float:
        k0 = (r.level, r.role)
        b0 = self.cell.get(("B0",) + k0, (0, 0.0))[1]
        if model == "B0":
            return b0
        k1 = k0 + (age_bin(r.age_rel),)
        n1, m1 = self.cell.get(("B1",) + k1, (0, b0))
        b1 = m1 if n1 else b0
        if model == "B1":
            return b1
        n, m = self.cell.get(("M1",) + k1 + (self.quintile(r),), (0, 0.0))
        return (n * m + PSEUDO_M1 * b1) / (n + PSEUDO_M1)


def ranks(x) -> np.ndarray:
    """1-based ranks, ties given their average rank."""
    x = np.asarray(x, dtype=float)
    order = np.argsort(x, kind="mergesort")
    sx = x[order]
    r = np.empty(len(x))
    i = 0
    while i < len(x):
        j = i
        while j + 1 < len(x) and sx[j + 1] == sx[i]:
            j += 1
        r[order[i : j + 1]] = (i + j) / 2 + 1
        i = j + 1
    return r


def spearman(a, b) -> float:
    if len(a) < 3:
        return float("nan")
    return float(np.corrcoef(ranks(a), ranks(b))[0, 1])


def top_share(pred, actual, frac: float = 0.1) -> float:
    """Share of the total outcome held by the top `frac` of rows by prediction; a tie at the cut counts its mean."""
    pred, actual = np.asarray(pred, float), np.asarray(actual, float)
    total = actual.sum()
    if total <= 0:
        return float("nan")
    k = frac * len(pred)
    took = acc = 0.0
    for v in sorted(set(pred.tolist()), reverse=True):
        m = pred == v
        n = m.sum()
        if took + n <= k:
            acc += actual[m].sum()
            took += n
        else:
            acc += actual[m].mean() * (k - took)
            break
    return float(acc / total)


def evaluate(train: list[Row], test: list[Row], target: str = "v") -> dict:
    cells = Cells(train, target)
    out: dict = {}
    for role in ("H", "P"):
        rows = [r for r in test if r.role == role]
        y = np.array([getattr(r, target) for r in rows])
        res = {"n_test": len(rows), "n_train": sum(1 for r in train if r.role == role),
               "share_with_value": round(float((y > 0).mean()), 4) if len(y) else None}
        for m in ("B0", "B1", "M1"):
            p = np.array([cells.predict(r, m) for r in rows])
            res[m] = {"spearman": round(spearman(p, y), 4), "top10_share": round(top_share(p, y), 4),
                      "mae_m": round(float(np.abs(p - y).mean()) / 1e6, 4)}
        out[role] = res
    gain = {role: out[role]["M1"]["spearman"] - out[role]["B1"]["spearman"] for role in ("H", "P")}
    out["m1_minus_b1"] = {k: round(v, 4) for k, v in gain.items()}
    out["chosen"] = "M1" if all(g >= 0.02 for g in gain.values()) else "B1"
    return out


# ---------------------------------------------------------------------------------------------------------------
# Question 2: the draft curve


def bucket(pick: int) -> str:
    for lo, hi in BUCKETS:
        if lo <= pick <= hi:
            return f"{lo}-{hi}" if hi < 10_000 else f"{lo}+"
    return "?"


def draft_age(pick: dict, year: int) -> float | None:
    b = (pick.get("person") or {}).get("birthDate")
    if not b:
        return None
    return (date(year, 7, 1) - date.fromisoformat(b[:10])).days / 365.25


def school_type(pick: dict, year: int) -> str:
    a = draft_age(pick, year)
    if a is not None:
        return "HS" if a < HS_AGE else "college"
    cls = ((pick.get("school") or {}).get("schoolClass") or "").upper()
    return "HS" if cls.startswith("HS") else "college"


@dataclass
class Pick:
    year: int
    number: int
    round: str
    mlbam_id: int
    name: str
    pos: str
    school: str
    kind: str  # HS | college
    signed: bool
    bonus: float | None
    slot: float | None
    rank: int | None
    club: str | None
    v: float = 0.0
    v_noqs: float = 0.0


def read_picks(raw: list[dict], year: int, signed_ids: set[int] | None = None) -> list[Pick]:
    out = []
    for p in raw:
        n = p.get("pickNumber")
        per = p.get("person") or {}
        if not n or not per.get("id") or p.get("isPass"):
            continue
        bonus = p.get("signingBonus")
        bonus = float(str(bonus).replace(",", "")) if bonus not in (None, "") else None
        slot = p.get("pickValue")
        slot = float(str(slot).replace(",", "")) if slot not in (None, "") else None
        signed = (per["id"] in signed_ids) if signed_ids is not None else bonus is not None
        out.append(Pick(year, int(n), str(p.get("pickRound", "")), per["id"], per.get("fullName", ""),
                        (per.get("primaryPosition") or {}).get("abbreviation", ""),
                        (p.get("school") or {}).get("name", ""), school_type(p, year), signed, bonus, slot,
                        p.get("rank"), ((p.get("team") or {}).get("abbreviation") or (p.get("team") or {}).get("name"))))
    return out


@dataclass
class Curve:
    cells: dict[tuple[str, str], dict]  # (bucket, kind) -> n, mean, shrunk, hit
    buckets: dict[str, dict]  # bucket -> n, mean, hit

    def value(self, pick: int, kind: str) -> float:
        b = bucket(pick)
        c = self.cells.get((b, kind))
        if c:
            return c["shrunk"]
        return self.buckets.get(b, {}).get("mean", 0.0)


@dataclass
class Smooth:
    """The curve the board reads: each school type's bucket values made non-increasing (pool-adjacent violators,
    weighted by picks) and joined by straight lines in log(pick) between bucket centres. The raw bucket means cross
    by noise (picks 31-50 out of high school above 21-30); the raw curve stays in the tables."""
    points: dict[str, list[tuple[float, float]]]  # kind -> [(log centre, value)]

    def value(self, pick: int, kind: str) -> float:
        pts = self.points.get(kind) or []
        if not pts:
            return 0.0
        x = math.log(max(1, pick))
        if x <= pts[0][0]:
            return pts[0][1]
        for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
            if x <= x1:
                return y0 + (y1 - y0) * (x - x0) / (x1 - x0)
        return pts[-1][1]


def pav_decreasing(values: list[float], weights: list[float]) -> list[float]:
    """Weighted least-squares non-increasing fit (pool adjacent violators)."""
    blocks: list[list[float]] = []  # [value, weight, count]
    for v, w in zip(values, weights):
        blocks.append([v, w, 1])
        while len(blocks) > 1 and blocks[-2][0] < blocks[-1][0]:
            v2, w2, c2 = blocks.pop()
            v1, w1, c1 = blocks.pop()
            blocks.append([(v1 * w1 + v2 * w2) / (w1 + w2), w1 + w2, c1 + c2])
    out: list[float] = []
    for v, _, c in blocks:
        out.extend([v] * c)
    return out


def smooth(curve: "Curve", last: int = 1200) -> Smooth:
    pts = {}
    for kind in ("HS", "college"):
        xs, vs, ws = [], [], []
        for lo, hi in BUCKETS:
            c = curve.cells.get((bucket(lo), kind))
            if not c:
                continue
            xs.append(0.5 * (math.log(lo) + math.log(min(hi, last))))
            vs.append(c["shrunk"])
            ws.append(c["n"])
        pts[kind] = list(zip(xs, pav_decreasing(vs, ws)))
    return Smooth(pts)


def draft_curve(picks: list[Pick], target: str = "v") -> Curve:
    """Mean V by pick bucket and school type over signed picks, shrunk to the bucket mean with 10 pseudo-picks."""
    by_b: dict[str, list[float]] = defaultdict(list)
    by_c: dict[tuple[str, str], list[float]] = defaultdict(list)
    for p in picks:
        if not p.signed:
            continue
        by_b[bucket(p.number)].append(getattr(p, target))
        by_c[(bucket(p.number), p.kind)].append(getattr(p, target))
    buckets = {b: {"n": len(v), "mean": float(np.mean(v)), "hit": float(np.mean([x > 0 for x in v]))}
               for b, v in by_b.items()}
    cells = {}
    for (b, k), v in by_c.items():
        n, m, bm = len(v), float(np.mean(v)), buckets[b]["mean"]
        cells[(b, k)] = {"n": n, "mean": m, "shrunk": (n * m + PSEUDO_CURVE * bm) / (n + PSEUDO_CURVE),
                         "hit": float(np.mean([x > 0 for x in v]))}
    return Curve(cells, buckets)


# ---------------------------------------------------------------------------------------------------------------
# The FYPD: Gwinnett's six picks inside the bonus pool


def fantasy_picks(slot: int, rounds: int = 6, teams: int = 30) -> list[int]:
    """Overall pick numbers for a slot, the same slot every round (the CBA names no snake)."""
    return [slot + teams * r for r in range(rounds)]


def pool_for(picks: list[int], slot_values: dict[int, float]) -> float:
    """The bonus pool, read as the real draft's slot values at the same overall numbers (an assumption: the CBA says
    'based on draft slot' and names no table)."""
    return sum(slot_values.get(n, 0.0) for n in picks)


def plan_picks(cands: list[Pick], overall: list[int], pool: float, value: dict[int, float],
               unit: float = 10_000) -> dict:
    """Six players, most value, every signing bonus inside the pool, each still there when Gwinnett picks.

    'Still there': the league takes players in the real draft's order, so at overall pick N everyone the real draft
    took before N is gone. Candidates sorted by real pick; the j-th chosen (in that order) must have a real pick at
    or after Gwinnett's j-th pick. A knapsack over the pool in $10k units."""
    cs = sorted([c for c in cands if c.signed and c.bonus is not None], key=lambda c: c.number)
    k = len(overall)
    cap = int(pool // unit)
    neg = -1e18
    dp = np.full((k + 1, cap + 1), neg)
    dp[0, 0] = 0.0
    took = np.zeros((len(cs), k + 1, cap + 1), dtype=bool)
    for i, c in enumerate(cs):
        cost = int(math.ceil(c.bonus / unit))
        v = value[c.mlbam_id]
        for j in range(k - 1, -1, -1):
            if c.number < overall[j] or cost > cap:
                continue
            cand = np.full(cap + 1, neg)
            cand[cost:] = dp[j, : cap + 1 - cost] + v
            better = cand > dp[j + 1]
            dp[j + 1] = np.where(better, cand, dp[j + 1])
            took[i, j + 1] = better
    best_b = int(np.argmax(dp[k]))
    if dp[k, best_b] <= neg / 2:
        return {"feasible": False, "picks": [], "value": 0.0, "spent": 0.0, "pool": pool}
    chosen, j, b = [], k, best_b
    for i in range(len(cs) - 1, -1, -1):
        if j == 0:
            break
        if took[i, j, b]:
            c = cs[i]
            chosen.append(c)
            b -= int(math.ceil(c.bonus / unit))
            j -= 1
    chosen.reverse()
    return {"feasible": True, "picks": list(zip(overall, chosen)), "value": float(dp[k, best_b]),
            "spent": float(sum(c.bonus for c in chosen)), "pool": pool}


# ---------------------------------------------------------------------------------------------------------------
# Loading (network through the polite client; every closed season is cached for good)


@dataclass
class History:
    mlb: dict[int, dict[int, SeasonLine]]  # season -> mlbam -> MLB line
    minors: dict[int, dict[str, dict[int, SeasonLine]]]  # season -> level -> mlbam -> line
    birth: dict[int, date | None]
    names: dict[int, str]


def load_history(client, mlb_years, minor_years) -> History:
    from . import lines as L
    mlb = {s: L.level_season(client, 1, s) for s in mlb_years}
    minors: dict[int, dict[str, dict[int, SeasonLine]]] = {}
    birth: dict[int, date | None] = {}
    names: dict[int, str] = {}
    for s in minor_years:
        minors[s] = {lvl: L.level_season(client, sid, s) for lvl, sid in MINOR_SPORTS.items()}
        for sid in MINOR_SPORTS.values():
            for pid, p in L.people(client, sid, s).items():
                if birth.get(pid) is None:
                    birth[pid] = p.birth_date
                names.setdefault(pid, p.name)
    return History(mlb, minors, birth, names)


def presence(client, years) -> dict[int, set[int]]:
    """{year: ids seen in a player list of MLB or any minor level that year}: who signed (question 2)."""
    from . import statsapi
    from .http import HTTPStatusError
    out: dict[int, set[int]] = {}
    for y in years:
        ids: set[int] = set()
        for sid in SIGNED_SPORTS:
            try:
                ids |= {p["id"] for p in statsapi.players(client, sid, y)}
            except HTTPStatusError as e:
                # A level with no list that year answers 4xx. A timeout, a 429 or a 5xx is not "nobody signed":
                # skipping it would mark that year's draftees unsigned and move the pick curve (audit R-33).
                if not (400 <= e.status < 500 and e.status != 429):
                    raise
            except KeyError:  # an answer with no "people" list: the same
                continue
        out[y] = ids
    return out


def history_rows(h: History, usage, rs: Ruleset, seasons, vals=None, vals_noqs=None) -> list[Row]:
    rows: list[Row] = []
    for t in seasons:
        rs_t = season_rows(t, h.minors[t], h.birth, usage, rs)
        for r in rs_t:
            if vals is not None:
                r.v = future_value(vals.get(r.mlbam_id), t)
            if vals_noqs is not None:
                r.v_noqs = future_value(vals_noqs.get(r.mlbam_id), t)
        rows.extend(rs_t)
    return rows


def history_picks(client, years, vals, vals_noqs=None) -> list[Pick]:
    from . import statsapi
    seen = presence(client, range(min(years), max(years) + 4))
    out: list[Pick] = []
    for y in years:
        signed = set().union(*(seen.get(k, set()) for k in range(y, y + 4)))
        for p in read_picks(statsapi.draft(client, y), y, signed):
            p.v = future_value(vals.get(p.mlbam_id), y)
            if vals_noqs is not None:
                p.v_noqs = future_value(vals_noqs.get(p.mlbam_id), y)
            out.append(p)
    return out


# ---------------------------------------------------------------------------------------------------------------
# The board: today's prospects, the 2026 class, Gwinnett's six picks


@dataclass
class Prospect:
    mlbam_id: int
    name: str
    value: float  # expected V, $ (the next nine seasons above the minimum, 0.9 a year)
    source: str  # "2026 line" | "2025 line" | "draft curve (2025 #12)"
    row: Row | None = None
    pick: Pick | None = None
    curve_value: float | None = None  # for a recent draftee with a line: what his pick alone says
    fods: object | None = None  # FodsPlayer
    maybe_rostered: bool = False


def current_prospects(h: History, usage, rs: Ruleset, cells: Cells, model: str, curve: "Curve | Smooth",
                      recent: dict[int, list[Pick]], now: int = 2026) -> dict[int, Prospect]:
    """Everyone under the MiLB line through `now`: valued from his `now` minor-league line, else the one before
    (flagged), else, for a pick of the last three drafts, from his pick by the draft curve."""
    out: dict[int, Prospect] = {}
    picks = {p.mlbam_id: p for y in sorted(recent) for p in recent[y] if p.signed}
    for t in (now, now - 1):
        for r in season_rows(t, h.minors[t], h.birth, usage, rs):
            if r.mlbam_id in out and out[r.mlbam_id].row.season != t:
                continue  # a 2026 line wins over 2025
            if past_threshold(usage.get(r.mlbam_id), now + 1):
                continue
            v = cells.predict(r, model)
            cur = out.get(r.mlbam_id)
            if cur is None or v > cur.value:  # a two-way player: his better half
                pk = picks.get(r.mlbam_id)
                out[r.mlbam_id] = Prospect(r.mlbam_id, h.names.get(r.mlbam_id, ""), v, f"{t} line", r, pk,
                                           curve.value(pk.number, pk.kind) if pk else None)
    for pid, pk in picks.items():
        if pid in out or past_threshold(usage.get(pid), now + 1):
            continue
        cv = curve.value(pk.number, pk.kind)
        out[pid] = Prospect(pid, pk.name, cv, f"draft curve ({pk.year} #{pk.number})", None, pk, cv)
    return out


def team_farms(prospects: list[Prospect]) -> list[dict]:
    by: dict[str, list[float]] = defaultdict(list)
    for p in prospects:
        if p.fods is not None:
            by[p.fods.team].append(p.value)
    rows = []
    for team, vs in by.items():
        vs = sorted(vs, reverse=True)
        rows.append({"team": team, "prospects": len(vs), "total_m": round(sum(vs) / 1e6, 1),
                     "top5_m": round(sum(vs[:5]) / 1e6, 1), "best_m": round(vs[0] / 1e6, 1)})
    rows.sort(key=lambda r: -r["total_m"])
    for i, r in enumerate(rows, 1):
        r["rank"] = i
    return rows


def name_tokens(name: str) -> tuple[str, str, set[str]]:
    """(first initial, last name, every word) of a name, accents and suffixes dropped."""
    import re
    import unicodedata
    n = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    n = re.sub(r"\(.*?\)|[.'`]", "", n)
    toks = [t for t in re.split(r"[\s-]+", n) if t and t not in ("jr", "sr", "ii", "iii", "iv")]
    return (toks[0][:1], toks[-1], set(toks)) if toks else ("", "", set())


def same_person_maybe(name: str, unlinked: list[tuple[str, str, set[str]]]) -> bool:
    """A FODS name left unlinked that could be him: same first initial and his last name among its words
    (Leodalis De Vries for Leo De Vries, Joseph Parker for JoJo Parker). Kept off the free-agent list."""
    ini, last, _ = name_tokens(name)
    return bool(last) and any(i2 == ini and last in t2 for i2, _, t2 in unlinked)


SLOTS = range(19, 31)  # a 2026 playoff team: the CBA slots playoff teams 19-30


def build_board(client, run, now: int = 2026) -> dict:
    """Everything the board needs, from the cache (or the Stats API the first time)."""
    from . import fods as F, scoring, statsapi
    rs = scoring.variant(scoring.load_ruleset(), "rule")
    per_par = run.price["per_par"]
    h = load_history(client, range(2008, now + 1), list(range(2010, 2017)) + [now - 1, now])
    usage = mlb_usage(h.mlb)
    vals = mlb_values({s: ls for s, ls in h.mlb.items() if s <= 2025}, Valuer(rs, run.repl, per_par))
    hist = history_rows(h, usage, rs, range(2010, 2017), vals)
    study = evaluate([r for r in hist if r.season < 2015], [r for r in hist if r.season >= 2015])
    model = study["chosen"]
    cells = Cells(hist)  # refit on every 2010-2016 row (addendum, reading 4)
    picks = history_picks(client, range(2008, 2017), vals)
    curve = draft_curve(picks)
    sm = smooth(curve)
    recent = {y: read_picks(statsapi.draft(client, y), y) for y in (now - 2, now - 1, now)}
    pros = current_prospects(h, usage, rs, cells, model, sm, {y: recent[y] for y in (now - 2, now - 1)}, now)

    by_mlbam = {p.fods.mlbam_id: p.fods for p in run.players if p.fods and p.fods.mlbam_id}
    fods_players = [p.fods for p in run.players if p.fods]
    unlinked = [name_tokens(fp.name) for fp in fods_players if not fp.mlbam_id]
    for p in pros.values():
        p.fods = by_mlbam.get(p.mlbam_id)
        p.maybe_rostered = p.fods is None and same_person_maybe(p.name, unlinked)

    cls = [p for p in recent[now] if p.signed]
    value = {p.mlbam_id: sm.value(p.number, p.kind) for p in cls}
    slot_values = {p.number: p.slot for p in recent[now] if p.slot}
    plans = {}
    for s in SLOTS:
        overall = fantasy_picks(s)
        plans[s] = plan_picks(cls, overall, pool_for(overall, slot_values), value)
    rostered_2026 = [p for p in cls if p.mlbam_id in by_mlbam]
    return {"study": study, "model": model, "curve": curve, "smooth": sm, "prospects": pros, "class": cls, "class_value": value,
            "plans": plans, "slot_values": slot_values, "class_on_fods": len(rostered_2026), "names": h.names,
            "per_par": per_par}


def _m(x: float | None, d: int = 2) -> str:
    return "" if x is None else f"{x / 1e6:.{d}f}"


def prospect_rows(pros: list[Prospect]) -> list[dict]:
    out = []
    for i, p in enumerate(sorted(pros, key=lambda p: -p.value), 1):
        r, fp = p.row, p.fods
        out.append({
            "rank": i, "name": p.name,
            "fantasy_team": fp.team if fp else ("name-on-fods" if p.maybe_rostered else "unrostered"),
            "fods_status": fp.status if fp else "", "mlb_org": (fp.mlb_team or "") if fp else "",
            "level": r.level if r else "",
            "age_2026": "" if not r else int(r.age + (2026 - r.season)), "role": r.role if r else (p.pick.pos if p.pick else ""),
            "age_vs_level": "" if not r else round(r.age_rel, 1), "rate_vs_level": "" if not r else round(r.rate_rel, 2),
            "pa_or_outs": "" if not r else int(r.pa_or_outs), "source": p.source, "value_m": _m(p.value),
            "pick": f"{p.pick.year} #{p.pick.number}" if p.pick else "",
            "pick_curve_m": _m(p.curve_value), "mlbam_id": p.mlbam_id, "fods_id": fp.fods_id if fp else "",
        })
    return out


def write_board(b: dict, out_dir) -> dict:
    import csv
    import json
    from pathlib import Path

    from .fods import GWINNETT
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    paths = {}

    def put(name, rows):
        p = out / name
        with atomic_open(p) as f:
            if rows:
                w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
                w.writeheader()
                w.writerows(rows)
        paths[name] = p

    pros = list(b["prospects"].values())
    allrows = prospect_rows(pros)
    put("prospects-2026-league.csv", allrows)
    put("prospects-2026-gwinnett.csv", [r for r in allrows if r["fantasy_team"] == GWINNETT])
    cls_ids = {p.mlbam_id for p in b["class"]}
    fa = [r for r in allrows if r["fantasy_team"] == "unrostered" and r["mlbam_id"] not in cls_ids]
    put("milb-free-agents.csv", fa[:200])
    farms = team_farms(pros)
    put("farm-by-team.csv", farms)
    curve = b["curve"]
    put("draft-curve-2008-2016.csv", [
        {"bucket": bk, "picks": curve.buckets.get(bk, {}).get("n", ""),
         "mean_m": _m(curve.buckets.get(bk, {}).get("mean")),
         "hit_rate": round(curve.buckets.get(bk, {}).get("hit", 0.0), 3),
         **{f"{k}_{f}": (c.get(f) if f in ("n",) else (round(c[f], 3) if f == "hit" else _m(c[f])))
            for k in ("HS", "college") for c in [curve.cells.get((bk, k), {})] for f in ("n", "shrunk", "hit")
            if c}}
        for bk in [bucket(lo) for lo, _ in BUCKETS]])
    cls = sorted(b["class"], key=lambda p: p.number)
    put("fypd-2026-class.csv", [
        {"pick": p.number, "round": p.round, "name": p.name, "pos": p.pos, "kind": p.kind, "school": p.school,
         "club": p.club or "", "pipeline_rank": p.rank or "", "slot_m": _m(p.slot), "bonus_m": _m(p.bonus),
         "value_m": _m(b["class_value"][p.mlbam_id]),
         "value_per_bonus": round(b["class_value"][p.mlbam_id] / p.bonus, 1) if p.bonus else "",
         "mlbam_id": p.mlbam_id} for p in cls])
    plan_rows = []
    for s, pl in b["plans"].items():
        for o, p in pl["picks"]:
            plan_rows.append({"slot": s, "pool_m": _m(pl["pool"]), "overall": o, "round": (o - 1) // 30 + 1,
                              "name": p.name, "real_pick": p.number, "pos": p.pos, "kind": p.kind,
                              "bonus_m": _m(p.bonus), "value_m": _m(b["class_value"][p.mlbam_id]),
                              "plan_value_m": _m(pl["value"], 1), "spent_m": _m(pl["spent"]),
                              "left_m": _m(pl["pool"] - pl["spent"])})
    put("fypd-2026-gwinnett-by-slot.csv", plan_rows)
    gw = [r for r in farms if r["team"] == GWINNETT]
    summary = {
        "study": b["study"], "model_in_use": b["model"], "price_per_par": round(b["per_par"]),
        "prospects_valued": len(pros), "rostered": sum(1 for p in pros if p.fods is not None),
        "class_2026_signed": len(cls), "class_2026_on_fods": b["class_on_fods"],
        "gwinnett_farm": gw[0] if gw else None, "farm_ranks": farms,
        "plans": {s: {"pool_m": round(pl["pool"] / 1e6, 2), "value_m": round(pl["value"] / 1e6, 1),
                      "spent_m": round(pl["spent"] / 1e6, 2),
                      "picks": [f"{o}: {p.name} (#{p.number}, {p.kind}, ${p.bonus / 1e6:.2f}M)" for o, p in pl["picks"]]}
                  for s, pl in b["plans"].items()},
    }
    p = out / "summary.json"
    write_atomic(p, json.dumps(summary, indent=2, default=str))
    paths["summary"] = p
    return paths
