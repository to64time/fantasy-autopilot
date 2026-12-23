"""Playing-time model v1: a player's expected MLB plate appearances (hitters) or outs (pitchers) one, two and three
seasons ahead, from what is known on Dec 15 of the last season played (studies/PREREG-playing-time-v1.md).

Phase 1 measured that playing time is most of a projection's error (exact playing time removes 61-71% of the points
RMSE). Projection v0b used Marcel's playing time, which gives a Triple-A regular 200 PA of MLB time he may never get
and nudges every regular down; the values moved every player to a full role two seasons out. This module replaces
both, per side and horizon, where the pre-registered study adopted it (`mlb/models/pt-v1.json` `decisions`).

Inputs, all point in time for as-of season A (features read seasons A-2..A):
- MLB and Triple-A season lines (`lines.load`, Mexican League rows left out);
- the 30 clubs' 40-man rosters on the last day of A's regular season (with injured-list status) and on Dec 1 of A;
- MLB transactions of A: injured-list days and elbow (UCL / Tommy John) placements.

Two arms are fitted per side and horizon and one is picked by cross-validation on the build seasons: a hurdle-linear
model (logistic for any MLB time, times least squares for how much) and boosted trees (scikit-learn, Poisson loss).
Fitting needs scikit-learn (`pip install -e '.[fit]'`); predicting does not: the trees are stored as JSON and
walked here in numpy.
"""

from __future__ import annotations

import csv
import hashlib
import json
import math
import re
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import Path

import numpy as np

from .http import atomic_open
from . import statsapi
from .lines import SeasonLine, season_age
from .project import Projection, hitter_line, pitcher_line

SIDES = ("H", "P")
HORIZONS = (1, 2, 3)
CAP = 750.0
SCALE_2020 = 162 / 60
BAD_ASOF = {2020, 2021}  # 2020: 60 MLB games and no Triple-A season; 2021: 2020 is its A-1
MODEL_PATH = Path(__file__).resolve().parents[2] / "models" / "pt-v1.json"
VERSION = "pt-v1"

FEATURES = {
    "H": ["m0", "m1", "m2", "a0", "a1", "a2", "g0", "age", "q", "c", "dh", "on40_end", "act_end", "il_end",
          "il60_end", "on40_dec", "il_days", "share"],
    "P": ["m0", "m1", "m2", "a0", "a1", "a2", "g0", "gs0", "start_share", "age", "q", "on40_end", "act_end", "il_end",
          "il60_end", "on40_dec", "il_days", "share", "elbow"],
}
# PT-AA (studies/PREREG-model-v5.md stage 6): the same arms with Double-A time (d0, d1, d2) added. A fit records the
# features it was made on, so a model file of either kind predicts with its own list.
DOUBLE_A_FEATURES = ["d0", "d1", "d2"]
FEATURES_AA = {s: FEATURES[s] + DOUBLE_A_FEATURES for s in FEATURES}
# SP1 (PREREG-model-v5.md stage 7): what the spring adds, seven days before the regular season. `on40_dec` is then read
# on that date and `elbow` also takes a spring UCL placement; these two are new.
SPRING_FEATURES = ["il_spr", "il60_spr"]
SPRING_DAYS = 7
MONOTONE = {"m0": 1, "q": 1, "on40_dec": 1}  # the trees may only rise with these (the pre-registration)
GBM = dict(loss="poisson", learning_rate=0.05, max_iter=400, max_leaf_nodes=15, min_samples_leaf=40,
           l2_regularization=1.0, early_stopping=False, random_state=2027)
RIDGE = 1.0
AGE_FILL = 28.0  # the hurdle-linear arm needs a number where a birth date is missing (the trees take it as missing)

# Marcel's floor (project.py) and the spring study's MLB share (PREREG-spring-share.md, M1)
FLOOR_PA = 200.0
FLOOR_OUTS = {True: 180.0, False: 75.0}
SHARE_W = (3, 2, 1)

SHORT_IL = {"D7", "D10", "D15"}
ELBOW = re.compile(r"ulnar collateral|\bucl\b|tommy john", re.I)
IL_PLACE = re.compile(r"placed .*? on the (\d+)-day (?:injured|disabled) list", re.I)
IL_OFF = re.compile(r"(?:activated|reinstated) .*? from the (\d+)-day (?:injured|disabled) list", re.I)
IL_TO60 = re.compile(r"transferred .*? to the 60-day (?:injured|disabled) list", re.I)
RETRO = re.compile(r"retroactive to ([A-Za-z]+) (\d{1,2}), (\d{4})")
MONTHS = {m: i for i, m in enumerate(["january", "february", "march", "april", "may", "june", "july", "august",
                                      "september", "october", "november", "december"], start=1)}


# --- what is known on Dec 15 of A --------------------------------------------------------------------------------

@dataclass
class AsOf:
    season: int  # A, the last season played
    end_status: dict[int, str] = field(default_factory=dict)  # on a 40-man at the regular season's end -> status code
    dec40: set[int] = field(default_factory=set)  # on a 40-man on Dec 1 of A
    il_days: dict[int, float] = field(default_factory=dict)  # MLB injured-list days in A's regular season
    elbow: set[int] = field(default_factory=set)  # an injured-list placement in A naming the UCL or Tommy John
    season_end: date | None = None
    dec_date: date | None = None


@dataclass
class SpringAsOf:
    season: int  # S, the season about to start
    day: date  # seven days before its first regular-season date
    on40: set[int] = field(default_factory=set)  # on a 40-man that day
    il: set[int] = field(default_factory=set)  # placed on an injured list from Jan 1 and not activated by that day
    il60: set[int] = field(default_factory=set)  # the same, on (or moved to) the 60-day list
    elbow: set[int] = field(default_factory=set)  # one of those placements names the UCL or Tommy John


def _d(s: str | None) -> date | None:
    try:
        return date.fromisoformat(s[:10]) if s else None
    except ValueError:
        return None


def _retro(desc: str) -> date | None:
    m = RETRO.search(desc)
    if not m or m.group(1).lower() not in MONTHS:
        return None
    try:
        return date(int(m.group(3)), MONTHS[m.group(1).lower()], int(m.group(2)))
    except ValueError:
        return None


def il_from_transactions(txns: list[dict], start: date, end: date, known_by: date) -> tuple[dict[int, float], set[int]]:
    """(injured-list days inside [start, end] by player, players with an elbow placement), from MLB transactions
    announced by `known_by`. A stint runs from its placement (its retroactive date when it names one) to the
    activation, or to the season's end. Pre-2019 'disabled list' wording counts the same."""
    ev: dict[int, list[tuple[date, int, str]]] = {}
    elbow: set[int] = set()
    for t in txns:
        pid = (t.get("person") or {}).get("id")
        desc = t.get("description") or ""
        day = _d(t.get("date")) or _d(t.get("effectiveDate"))
        if pid is None or day is None or day > known_by:
            continue
        if IL_PLACE.search(desc):
            begin = _retro(desc) or _d(t.get("effectiveDate")) or day
            ev.setdefault(pid, []).append((min(begin, day), 0, desc))
            if ELBOW.search(desc):
                elbow.add(pid)
        elif IL_OFF.search(desc):
            ev.setdefault(pid, []).append((_d(t.get("effectiveDate")) or day, 1, desc))
    days: dict[int, float] = {}
    for pid, es in ev.items():
        es.sort(key=lambda e: (e[0], e[1]))
        open_at: date | None = None
        tot = 0
        for d, kind, _ in es:
            if kind == 0 and open_at is None:
                open_at = d
            elif kind == 1 and open_at is not None:
                a, b = max(open_at, start), min(d, end)
                tot += max(0, (b - a).days)
                open_at = None
        if open_at is not None:
            tot += max(0, (end - max(open_at, start)).days)
        if tot:
            days[pid] = float(tot)
    return days, elbow


def spring_from_transactions(txns: list[dict], day: date) -> tuple[set[int], set[int], set[int]]:
    """(on an injured list on `day`, on the 60-day list, with an elbow placement) from the transactions announced by
    `day`: a placement (or a move to the 60-day list) not followed by an activation by then; the elbow set takes any
    placement naming the UCL or Tommy John."""
    ev: dict[int, list[tuple[date, int, bool, bool]]] = {}  # (day, 0 on / 1 off, 60-day, elbow)
    for t in txns:
        pid = (t.get("person") or {}).get("id")
        desc = t.get("description") or ""
        when = _d(t.get("date")) or _d(t.get("effectiveDate"))
        if pid is None or when is None or when > day:
            continue
        m, to60 = IL_PLACE.search(desc), IL_TO60.search(desc)
        if m or to60:
            ev.setdefault(pid, []).append((when, 0, bool(to60) or m.group(1) == "60", bool(ELBOW.search(desc))))
        elif IL_OFF.search(desc):
            ev.setdefault(pid, []).append((when, 1, False, False))
    il, il60, elbow = set(), set(), set()
    for pid, es in ev.items():
        es.sort(key=lambda e: (e[0], e[1]))
        on = sixty = ucl = False
        for _when, kind, is60, is_elbow in es:
            if kind == 0:
                on, sixty, ucl = True, sixty or is60, ucl or is_elbow
            else:
                on = sixty = False
        if on:
            il.add(pid)
            if sixty:
                il60.add(pid)
        if ucl:  # any placement in the window naming it, as `elbow` reads the season before
            elbow.add(pid)
    return il, il60, elbow


def spring_day(client, season: int) -> date | None:
    """Seven days before `season`'s first regular-season date (None while MLB has not set one)."""
    f = client.get(statsapi.SOURCE, "summary", f"{statsapi.BASE}/seasons/{season}", {"sportId": 1},
                   **statsapi._open(date(season, 1, 1)))
    info = (f.json().get("seasons") or [{}])[0]
    start = _d(info.get("regularSeasonStartDate"))
    return start - timedelta(days=SPRING_DAYS) if start else None


def load_spring(client, season: int, today: date | None = None) -> SpringAsOf | None:
    """The 40-man rosters and the injured list seven days before `season`'s first regular-season date; None before
    that day (the Dec 1 facts are then all there is)."""
    today = today or date.today()
    day = spring_day(client, season)
    if day is None or day >= today:
        return None
    teams = [t for t in statsapi.teams(client, (1,), season) if (t.get("sport") or {}).get("id") == 1]
    out = SpringAsOf(season, day)
    for t in teams:
        for r in statsapi.roster(client, t["id"], "40Man", day):
            out.on40.add(r["person"]["id"])
    tx = statsapi.transactions(client, date(season, 1, 1), day, sport_id=1)
    out.il, out.il60, out.elbow = spring_from_transactions(tx, day)
    return out


def load_asof(client, season: int, today: date | None = None) -> AsOf:
    """Rosters and transactions for as-of season A (cached for good once a date is past)."""
    today = today or date.today()
    f = client.get(statsapi.SOURCE, "summary", f"{statsapi.BASE}/seasons/{season}", {"sportId": 1},
                   **statsapi._open(date(season, 11, 30)))
    info = f.json()["seasons"][0]
    start = _d(info["regularSeasonStartDate"])
    end = _d(info["regularSeasonEndDate"])
    dec = min(date(season, 12, 1), today - timedelta(days=1))
    teams = [t for t in statsapi.teams(client, (1,), season) if (t.get("sport") or {}).get("id") == 1]
    out = AsOf(season, season_end=end, dec_date=dec)
    for t in teams:
        for r in statsapi.roster(client, t["id"], "40Man", end):
            out.end_status[r["person"]["id"]] = (r.get("status") or {}).get("code", "")
        for r in statsapi.roster(client, t["id"], "40Man", dec):
            out.dec40.add(r["person"]["id"])
    known_by = min(date(season, 12, 15), today)
    # The whole year in month requests (cached for good once past), then only what was announced by Dec 15.
    tx = statsapi.transactions(client, date(season, 1, 1), min(date(season, 12, 31), today), sport_id=1)
    out.il_days, out.elbow = il_from_transactions(tx, start, end, known_by)
    return out


# --- features ----------------------------------------------------------------------------------------------------

def _count(lines, s: int, lvl: str, pid: int, side: str) -> float:
    ln: SeasonLine | None = lines.get((s, lvl), {}).get(pid)
    if ln is None:
        return 0.0
    v = ln.pa if side == "H" else ln.outs
    return v * (SCALE_2020 if s == 2020 and lvl == "MLB" else 1.0)


def mlb_share(lines, pid: int, season: int, side: str) -> float:
    """The spring study's MLB share: 3/2/1-weighted MLB PA (outs) over MLB + Triple-A PA (outs) in the three seasons
    before `season`; 1.0 with no line at either level (`spring.py`, PREREG-spring-share.md)."""
    num = den = 0.0
    for k, w in enumerate(SHARE_W, 1):
        for lvl in ("MLB", "AAA"):
            ln = lines.get((season - k, lvl), {}).get(pid)
            if ln is None:
                continue
            v = ln.pa if side == "H" else ln.outs
            den += w * v
            if lvl == "MLB":
                num += w * v
    return num / den if den > 0 else 1.0


def marcel(pr: Projection, side: str) -> float:
    """M0: the projection's own (Marcel's) PA or outs."""
    if side == "H":
        return pr.hitter.get("b_pa", 0.0) if pr.hitter else 0.0
    return pr.pitcher.get("p_outs", 0.0) if pr.pitcher else 0.0


def marcel_share(pr: Projection, side: str, lines) -> float:
    """M1: Marcel with the floor scaled by the MLB share (the spring study's winner)."""
    v = marcel(pr, side)
    if not v:
        return 0.0
    floor = FLOOR_PA if side == "H" else FLOOR_OUTS[pr.start_share >= 0.5]
    return max(0.0, v - floor * (1 - mlb_share(lines, pr.mlbam_id, pr.season, side)))


def points_per_opp(pr: Projection, side: str, rs, qs: bool) -> float:
    """Projected points per PA (hitter) or per out (pitcher) under ruleset `rs`, quality starts in or out."""
    if side == "H":
        h = pr.hitter or {}
        return rs.score(h) / h["b_pa"] if h.get("b_pa") else 0.0
    p = dict(pr.pitcher or {})
    if not p.get("p_outs"):
        return 0.0
    if not qs:
        p.pop("p_qs", None)
    return rs.score(p) / p["p_outs"]


def quality_means(projs: dict[int, Projection], lines, A: int, rs) -> dict[str, float]:
    """The mean projected points per opportunity of A's MLB regulars (300+ PA, 150+ outs): quality's zero."""
    out = {}
    for side, floor in (("H", 300), ("P", 150)):
        vals = [points_per_opp(pr, side, rs, True) for pid, pr in projs.items()
                if (pr.hitter if side == "H" else pr.pitcher) and _count(lines, A, "MLB", pid, side) >= floor]
        out[side] = float(np.mean(vals)) if vals else 0.0
    return out


def features(pr: Projection, side: str, lines, asof: AsOf, qmean: dict[str, float], rs,
             spring: SpringAsOf | None = None) -> dict[str, float]:
    A, pid = asof.season, pr.mlbam_id
    f = {f"m{k}": _count(lines, A - k, "MLB", pid, side) for k in range(3)}
    f.update({f"a{k}": _count(lines, A - k, "AAA", pid, side) for k in range(3)})
    f.update({f"d{k}": _count(lines, A - k, "AA", pid, side) for k in range(3)})
    ln = lines.get((A, "MLB"), {}).get(pid)
    if side == "H":
        f["g0"] = (ln.bat.get("b_g", 0.0) if ln else 0.0)
    else:
        f["g0"] = (ln.pit.get("p_g", 0.0) if ln else 0.0)
        f["gs0"] = (ln.pit.get("p_gs", 0.0) if ln else 0.0)
        f["start_share"] = pr.start_share
        f["elbow"] = float(pid in asof.elbow)
    f["age"] = float(pr.age) if pr.age is not None else math.nan
    f["q"] = points_per_opp(pr, side, rs, True) - qmean[side]
    if side == "H":
        f["c"] = float(pr.main_pos == "C")
        f["dh"] = float(pr.main_pos == "DH")
    st = asof.end_status.get(pid)
    f["on40_end"] = float(st is not None)
    f["act_end"] = float(st == "A")
    f["il_end"] = float(st in SHORT_IL)
    f["il60_end"] = float(st == "D60")
    f["on40_dec"] = float(pid in asof.dec40)
    f["il_days"] = asof.il_days.get(pid, 0.0)
    f["share"] = mlb_share(lines, pid, A + 1, side)
    if spring is not None:
        with_spring(f, pid, side, spring)
    return f


def with_spring(f: dict[str, float], pid: int, side: str, spring: SpringAsOf) -> dict[str, float]:
    """SP1's reading of a row's features seven days before the season (in place; returns it)."""
    f["on40_dec"] = float(pid in spring.on40)
    f["il_spr"] = float(pid in spring.il)
    f["il60_spr"] = float(pid in spring.il60)
    if side == "P":
        f["elbow"] = float(f.get("elbow", 0.0) > 0 or pid in spring.elbow)
    return f


def matrix(rows: list[dict[str, float]], side: str, names: list[str] | None = None) -> np.ndarray:
    return np.array([[r.get(k, 0.0) for k in (names or FEATURES[side])] for r in rows], dtype=float)


# --- the hurdle-linear arm ---------------------------------------------------------------------------------------

def _hinge(x, k):
    return np.maximum(0.0, x - k)


def basis(X: np.ndarray, side: str, names: list[str] | None = None) -> np.ndarray:
    """M2a's columns (the pre-registration's list; with Double-A time, d0..d2 each with its hinge, as a0..a2)."""
    c = {k: X[:, i] for i, k in enumerate(names or FEATURES[side])}
    age = np.where(np.isnan(c["age"]), AGE_FILL, c["age"])
    kn = (100, 300, 500) if side == "H" else (60, 180, 450)
    k1 = 200 if side == "H" else 150
    cols = []
    for m in ("m0", "m1"):
        cols += [c[m]] + [_hinge(c[m], k) for k in kn]
    cols += [c["m2"], _hinge(c["m2"], k1)]
    for a in ("a0", "a1", "a2") + (tuple(DOUBLE_A_FEATURES) if "d0" in c else ()):
        cols += [c[a], _hinge(c[a], k1)]
    cols += [age, _hinge(age, 27), _hinge(age, 31), _hinge(age, 35)]
    cols += [c["q"], c["q"] * c["share"], c["g0"]]
    if side == "P":
        cols += [c["gs0"], c["start_share"], c["elbow"], c["elbow"] * c["il60_end"]]
    else:
        cols += [c["c"], c["dh"]]
    cols += [c["on40_end"], c["act_end"], c["il_end"], c["il60_end"], c["on40_dec"], c["il_days"], c["share"]]
    if "il_spr" in c:  # SP1: the spring's two, as they are
        cols += [c["il_spr"], c["il60_spr"]]
    return np.column_stack(cols)


def _std(B: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    mu, sd = B.mean(axis=0), B.std(axis=0)
    sd[sd == 0] = 1.0
    return mu, sd


def _design(B, mu, sd):
    return np.column_stack([np.ones(len(B)), (B - mu) / sd])


def fit_hurdle(X: np.ndarray, y: np.ndarray, side: str, names: list[str] | None = None) -> dict:
    B = basis(X, side, names)
    mu, sd = _std(B)
    D = _design(B, mu, sd)
    pen = np.eye(D.shape[1]) * RIDGE
    pen[0, 0] = 0.0
    z = (y > 0).astype(float)
    w = np.zeros(D.shape[1])
    w[0] = math.log((z.mean() + 1e-6) / (1 - z.mean() + 1e-6))
    for _ in range(50):
        p = 1 / (1 + np.exp(-np.clip(D @ w, -30, 30)))
        g = D.T @ (p - z) + pen @ w
        H = (D * (p * (1 - p))[:, None]).T @ D + pen
        step = np.linalg.solve(H, g)
        w -= step
        if np.max(np.abs(step)) < 1e-8:
            break
    pos = y > 0
    Dp = D[pos]
    b = np.linalg.solve(Dp.T @ Dp + pen, Dp.T @ y[pos])
    out = {"arm": "M2a", "mu": mu.tolist(), "sd": sd.tolist(), "logit": w.tolist(), "level": b.tolist()}
    if names and names != FEATURES[side]:
        out["features"] = list(names)
    return out


def predict_hurdle(m: dict, X: np.ndarray, side: str) -> np.ndarray:
    D = _design(basis(X, side, m.get("features")), np.array(m["mu"]), np.array(m["sd"]))
    p = 1 / (1 + np.exp(-np.clip(D @ np.array(m["logit"]), -30, 30)))
    lvl = np.clip(D @ np.array(m["level"]), 0.0, CAP)
    return np.clip(p * lvl, 0.0, CAP)


# --- the boosted-trees arm ---------------------------------------------------------------------------------------

def fit_trees(X: np.ndarray, y: np.ndarray, side: str) -> dict:
    from sklearn.ensemble import HistGradientBoostingRegressor  # fitting only (the `fit` extra)

    cst = [MONOTONE.get(k, 0) for k in FEATURES[side]]
    est = HistGradientBoostingRegressor(monotonic_cst=cst, **GBM).fit(X, y)
    trees = []
    for it in est._predictors:
        nd = it[0].nodes
        trees.append([[int(n["feature_idx"]), float(n["num_threshold"]), int(n["left"]), int(n["right"]),
                       int(n["is_leaf"]), float(n["value"]), int(n["missing_go_to_left"])] for n in nd])
    m = {"arm": "M2b", "baseline": float(np.ravel(est._baseline_prediction)[0]), "trees": trees}
    # the JSON walk must give what scikit-learn gives
    assert np.allclose(predict_trees(m, X, clip=False), est.predict(X), rtol=1e-9, atol=1e-9)
    return m


def predict_trees(m: dict, X: np.ndarray, clip: bool = True) -> np.ndarray:
    raw = np.full(len(X), m["baseline"], dtype=float)
    rows = np.arange(len(X))
    for tree in m["trees"]:
        t = np.array(tree, dtype=float)
        node = np.zeros(len(X), dtype=int)
        while True:
            leaf = t[node, 4] == 1
            if leaf.all():
                break
            act = ~leaf
            fi = t[node[act], 0].astype(int)
            x = X[rows[act], fi]
            go_left = np.where(np.isnan(x), t[node[act], 6] == 1, x <= t[node[act], 1])
            node[act] = np.where(go_left, t[node[act], 2], t[node[act], 3]).astype(int)
        raw += t[node, 5]
    out = np.exp(raw)
    return np.clip(out, 0.0, CAP) if clip else out


def fit_arm(arm: str, X, y, side, names: list[str] | None = None) -> dict:
    return fit_hurdle(X, y, side, names) if arm == "M2a" else fit_trees(X, y, side)


def predict(m: dict, X: np.ndarray, side: str) -> np.ndarray:
    return predict_hurdle(m, X, side) if m["arm"] == "M2a" else predict_trees(m, X)


# --- the model file and the tools --------------------------------------------------------------------------------

def library_versions() -> dict[str, str]:
    """The versions of the libraries a fit's numbers depend on, written into a model file when it is fitted: the
    boosted trees and DuckDB's aggregation are version-sensitive, and a fit date alone does not say what made the
    file (audit H-29). A library that is not installed is left out."""
    import platform
    from importlib import metadata

    out = {"python": platform.python_version()}
    for lib in ("numpy", "duckdb", "pyarrow", "scikit-learn"):
        try:
            out[lib] = metadata.version(lib)
        except metadata.PackageNotFoundError:
            continue
    return out


def checksum(obj) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()[:16]


def load_model(path: str | Path | None = None) -> dict | None:
    p = Path(path) if path else MODEL_PATH
    if not p.exists():
        return None
    m = json.loads(p.read_text())
    body = {k: v for k, v in m.items() if k != "checksum"}
    if m.get("checksum") != checksum(body):
        raise ValueError(f"{p}: checksum does not match its contents")
    return m


def apply(projs: dict[int, Projection], lines, asof: AsOf, model: dict, rs,
          qmean: dict[str, float] | None = None, spring: SpringAsOf | None = None) -> dict[str, int]:
    """Set each projection's playing time to what the study adopted for its side (`model['decisions']`): h = 1 in the
    projection's own lines, h = 2 and 3 in `pa_ahead` / `outs_ahead` for the values' later seasons (`value.py`).
    Returns how many projections each side changed."""
    dec = model["decisions"]
    qmean = qmean or quality_means(projs, lines, asof.season, rs)
    changed = {"H": 0, "P": 0}
    for side in SIDES:
        sel = [pr for pr in projs.values() if (pr.hitter if side == "H" else pr.pitcher)]
        if not sel:
            continue
        feats = [features(pr, side, lines, asof, qmean, rs, spring) for pr in sel]

        def X_for(fit: dict):
            return matrix(feats, side, fit.get("features"))
        for h in HORIZONS:
            how = dec[side][str(h)]
            if h == 1:
                if how == "M0":
                    continue
                pt = (predict(model["fits"][side]["1"], X_for(model["fits"][side]["1"]), side) if how == "M2"
                      else np.array([marcel_share(pr, side, lines) for pr in sel]))
                for pr, v in zip(sel, pt):
                    set_time(pr, side, float(v))
                    pr.pt_model = model.get("version", VERSION)
                changed[side] = len(sel)
            elif how == "M2":
                pt = predict(model["fits"][side][str(h)], X_for(model["fits"][side][str(h)]), side)
                for pr, v in zip(sel, pt):
                    (pr.pa_ahead if side == "H" else pr.outs_ahead)[h] = float(v)
    return changed


def set_time(pr: Projection, side: str, v: float) -> None:
    """Re-time one side of a projection at the same rates."""
    if side == "H":
        pr.hitter = hitter_line(pr.hit_rates, v)
    else:
        pr.pitcher = pitcher_line(pr.pit_rates, v, pr.start_share, pr.ip_per_gs)


SPRING_MODEL_PATH = MODEL_PATH.parent / "pt-spring-v1.json"


def spring_in_use() -> bool:
    """SP1 (PREREG-model-v5.md stage 7) was fitted on Double-A's build: it is in use with Double-A, its file there and
    FA_MLB_SPRING not "off"; a tool then reads it once the season's spring facts exist (`load_spring`)."""
    import os

    from . import project as P

    return P.double_a_in_use() and SPRING_MODEL_PATH.exists() and os.environ.get("FA_MLB_SPRING") != "off"


def model_path() -> Path:
    """The playing-time model file the tools use before the spring: Double-A's when it is in use, else v1's."""
    from . import project as P

    return P.DOUBLE_A_FILES["pt"] if P.double_a_in_use() else MODEL_PATH


def model_for(client, season: int, aa: bool, path=None, today: date | None = None):
    """(model, spring facts) for projecting `season`: a named file as it is; otherwise, with Double-A in, the spring
    model once the spring facts exist (seven days before the season), else Double-A's; else v1's."""
    if path:
        return load_model(path), None
    spring = load_spring(client, season, today) if aa and spring_in_use() else None
    if spring is not None:
        return load_model(SPRING_MODEL_PATH), spring
    from . import project as P

    return load_model(P.DOUBLE_A_FILES["pt"] if aa else MODEL_PATH), None


def levels() -> tuple[int, ...]:
    """The sport ids a tool loads for `project`: MLB and Triple-A, with Double-A when it is in use."""
    from . import project as P

    return P.levels()


def project(client, lines, people, season: int, path: str | Path | None = None, today: date | None = None):
    """Projection v0b for `season` with playing time v1 where the study adopted it and the adopted rate fits on top:
    what every tool reads.

    `FA_MLB_PT=off` in the environment gives Marcel's playing time back (to compare, or to roll back); any other value
    is read as the model file's path."""
    import os

    from . import project as P, scoring

    # v0b's rates first: the playing-time fit's quality feature was measured on them. The adopted rate fits go on
    # last, over this model's time: pitchers (studies/PREREG-pitcher-rates-v1.md), then hitters
    # (PREREG-hitter-rates-v1.md and PREREG-values-v2.md; no model file, no change). Then the later seasons' aging
    # curves are named (PREREG-model-v4.md stage 3). With Double-A lines loaded and in use (PREREG-model-v5.md stage
    # 6, `project.levels()`), they are in every record and the playing time and rate fits are the ones refitted so.
    aa = P.double_a_in_use() and any(lvl == "AA" for (_s, lvl) in lines)
    before = P.DOUBLE_A
    P.DOUBLE_A = "all" if aa else "off"
    try:
        projs = P.project_all(lines, people, season, pitcher_model=None)
        env = os.environ.get("FA_MLB_PT")
        model, spring = (None, None) if env == "off" else model_for(client, season, aa, path or env, today)
        if model is not None:
            asof = load_asof(client, season - 1, today)
            apply(projs, lines, asof, model, scoring.variant(scoring.load_ruleset(), "rule"), spring=spring)
        P.apply_adopted_pitcher_model(projs)
        P.apply_adopted_hitter_model(projs)
        P.apply_adopted_aging(projs)  # the seasons after this one (studies/PREREG-model-v4.md stage 3)
    finally:
        P.DOUBLE_A = before
    return projs


def table(client, lines, people, season: int, rosters: str | None = None, path: str | Path | None = None,
          today: date | None = None) -> list[dict]:
    """Every projected player's playing time for `season`: Marcel's (M0), the share-scaled floor (M1) and v1's
    one, two and three seasons ahead, with the features that drive it and his FODS team (`fa-mlb pt`)."""
    from . import fods, idmaps, project as P, scoring

    aa = P.double_a_in_use() and any(lvl == "AA" for (_s, lvl) in lines)
    model, spring = model_for(client, season, aa, path, today)
    rs = scoring.variant(scoring.load_ruleset(), "rule")
    before = P.DOUBLE_A
    P.DOUBLE_A = "all" if aa else "off"
    try:
        base = P.project_all(lines, people, season, pitcher_model=None)  # the inputs as the fit saw them
    finally:
        P.DOUBLE_A = before
    asof = load_asof(client, season - 1, today)
    qmean = quality_means(base, lines, asof.season, rs)
    fp, _, _ = fods.load_rosters(rosters)
    ppl, _ = idmaps.stats_people(client, [season - 3, season - 2, season - 1])
    fods.link_mlbam(fp, ppl)
    team = {p.mlbam_id: p.team for p in fp if p.mlbam_id}
    out = []
    for side in SIDES:
        sel = [pr for pr in base.values() if (pr.hitter if side == "H" else pr.pitcher)]
        feats = [features(pr, side, lines, asof, qmean, rs, spring) for pr in sel]
        pred = {}
        for h in HORIZONS:
            fit = (model or {}).get("fits", {}).get(side, {}).get(str(h))
            pred[h] = predict(fit, matrix(feats, side, fit.get("features")), side) if fit else np.full(len(sel), np.nan)
        for i, (pr, f) in enumerate(zip(sel, feats)):
            out.append({
                "name": pr.name, "mlbam_id": pr.mlbam_id, "side": side, "fantasy_team": team.get(pr.mlbam_id, ""),
                "age": "" if pr.age is None else int(pr.age), "role": pr.role,
                "marcel": round(marcel(pr, side)), "share_floor": round(marcel_share(pr, side, lines)),
                **{f"v1_h{h}": ("" if np.isnan(pred[h][i]) else round(float(pred[h][i]))) for h in HORIZONS},
                "mlb_last": round(f["m0"]), "aaa_last": round(f["a0"]), "aa_last": round(f["d0"]),
                "mlb_share": round(f["share"], 2),
                "on40_dec": int(f["on40_dec"]), "end_status": asof.end_status.get(pr.mlbam_id, ""),
                "il_days": round(f["il_days"]), "quality": round(f["q"], 3),
            })
    out.sort(key=lambda r: (r["side"], -(r["v1_h1"] if r["v1_h1"] != "" else r["marcel"])))
    return out


def write_table(rows: list[dict], season: int, out_dir: str | Path) -> dict[str, Path]:
    from .fods import GWINNETT

    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    paths = {}
    for name, sel in (("league", rows), ("gwinnett", [r for r in rows if r["fantasy_team"] == GWINNETT])):
        p = out / f"playing-time-{season}-{name}.csv"
        with atomic_open(p) as f:
            w = csv.DictWriter(f, fieldnames=list(rows[0]) if rows else ["name"])
            w.writeheader()
            w.writerows(sel)
        paths[name] = p
    return paths
