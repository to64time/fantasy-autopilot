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
RELIEF_OUTS = 3.3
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
    out: dict[int, set[int]] = {}
    for y in years:
        ids: set[int] = set()
        for sid in SIGNED_SPORTS:
            try:
                ids |= {p["id"] for p in statsapi.players(client, sid, y)}
            except Exception:  # noqa: BLE001 - a level with no list that year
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
