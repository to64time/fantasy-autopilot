"""Reliever roles (studies/PREREG-reliever-roles.md): who closes and who sets up now. Study code: RR1 and RR1s were
not adopted (Dec 24 2026, results/reliever-roles-2026-12-24.json), so nothing in `fa_mlb` imports this.

The build's relief items (saves, holds, blown saves, inherited runners stranded per relief appearance) are Marcel's
three-season rates and know nothing of a bullpen's order. This module reads each pitcher's last season from MLB's day
lines (all of it and from Aug 1 on), the 40-man roster that names him on an as-of day and the bullpen around him there,
and predicts the four rates with one Poisson tree model each (`fit`). `apply` puts them in a projection's rates and
rebuilds its relief items at the same playing time, so the seasons after it read them too.

The day lines live in the project's private files (`starts.store_dir()`), never in git. The rosters come from MLB's
Stats API (cached for good once their day is past).
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

import numpy as np

from fa_mlb import statsapi
from fa_mlb.project import Projection

KEYS = ("p_sv", "p_hld", "p_bs", "p_irs")
FEATURES = ["m_sv", "m_hld", "m_bs", "m_irs", "apps1", "r1_sv", "r1_hld", "r1_bs", "r1_irs", "r1_ir", "appsL",
            "rL_sv", "rL_hld", "fa", "moved", "sh_sv", "top_sv", "sh_hld", "top_hld", "start_share", "age"]
# The trees may only rise (1) or fall (-1) with these (the pre-registration); every other feature is free.
MONOTONE = {"p_sv": {"m_sv": 1, "r1_sv": 1, "rL_sv": 1, "sh_sv": 1, "top_sv": -1},
            "p_hld": {"m_hld": 1, "r1_hld": 1, "rL_hld": 1, "sh_hld": 1, "top_hld": -1},
            "p_bs": {"m_bs": 1, "r1_bs": 1},
            "p_irs": {"m_irs": 1, "r1_irs": 1}}
GBM = dict(loss="poisson", learning_rate=0.05, max_iter=200, max_leaf_nodes=15, min_samples_leaf=40,
           l2_regularization=1.0, early_stopping=False, random_state=2027)
LATE = (8, 1)  # "late" = from Aug 1 on
FIRST_TARGET, LAST_TARGET = 2016, 2026  # the day lines start in 2015
VERSION = "relief-roles-v1"
MODEL_PATH = Path(__file__).resolve().parents[1] / "models" / f"{VERSION}.json"  # written only on adoption


@dataclass
class ReliefSeason:
    """One season's MLB regular-season relief work by pitcher, from the day lines."""

    season: int
    apps: dict[int, float] = field(default_factory=dict)
    counts: dict[str, dict[int, float]] = field(default_factory=dict)  # sv, hld, bs, irs, ir -> pitcher -> count
    late_apps: dict[int, float] = field(default_factory=dict)
    late: dict[str, dict[int, float]] = field(default_factory=dict)  # sv, hld from Aug 1 on
    last_team: dict[int, int] = field(default_factory=dict)  # the club of his last MLB appearance (start or relief)


def relief_season(season: int, store: Path | None = None) -> ReliefSeason | None:
    """`season`'s relief work from the day-line store; None when the store has no file for it."""
    import duckdb

    from fa_mlb.starts import lines_path

    path = lines_path(season, store)
    if not path.exists():
        return None
    out = ReliefSeason(season, counts={k: {} for k in ("sv", "hld", "bs", "irs", "ir")},
                       late={k: {} for k in ("sv", "hld")})
    late_day = date(season, *LATE)
    con = duckdb.connect()
    rows = con.execute(f"""select pitcher, date, team_id, g, gs, sv, hld, bs, ir, ir - irs_scored
                           from read_parquet('{path}') order by pitcher, date""").fetchall()
    for pid, day, team, g, gs, sv, hld, bs, ir, irs in rows:
        pid = int(pid)
        if team is not None:
            out.last_team[pid] = int(team)
        if not g or gs:
            continue
        out.apps[pid] = out.apps.get(pid, 0.0) + 1
        for k, v in (("sv", sv), ("hld", hld), ("bs", bs), ("irs", max(irs or 0, 0)), ("ir", ir)):
            out.counts[k][pid] = out.counts[k].get(pid, 0.0) + float(v or 0)
        if day >= late_day:
            out.late_apps[pid] = out.late_apps.get(pid, 0.0) + 1
            for k, v in (("sv", sv), ("hld", hld)):
                out.late[k][pid] = out.late[k].get(pid, 0.0) + float(v or 0)
    return out


def teams_on(client, season: int, day: date) -> dict[int, int]:
    """{player: MLB club} for every player a club's 40-man roster names on `day` (`season`'s clubs)."""
    out: dict[int, int] = {}
    for t in statsapi.teams(client, (1,), season):
        if (t.get("sport") or {}).get("id") != 1:
            continue
        for r in statsapi.roster(client, t["id"], "40Man", day):
            out[int(r["person"]["id"])] = int(t["id"])
    return out


def _rate(num: float, den: float) -> float:
    return num / den if den > 0 else np.nan


def features(pr: Projection, prev: ReliefSeason | None, team_of: dict[int, int],
             club: dict[int, dict[str, float]] | None = None) -> dict[str, float]:
    """The 21 features of one pitcher for the season `pr` projects: `prev` is the season before, `team_of` the
    as-of day's 40-man clubs, `club` (from `bullpens`) each club's cp/hp totals and its players' values."""
    pid = pr.mlbam_id
    r = pr.pit_rates or {}
    f = {"m_sv": r.get("p_sv", np.nan), "m_hld": r.get("p_hld", np.nan), "m_bs": r.get("p_bs", np.nan),
         "m_irs": r.get("p_irs", np.nan), "start_share": pr.start_share,
         "age": pr.age if pr.age is not None else np.nan}
    a1 = prev.apps.get(pid, 0.0) if prev else 0.0
    f["apps1"] = a1
    for k in ("sv", "hld", "bs", "irs", "ir"):
        f[f"r1_{k}"] = _rate(prev.counts[k].get(pid, 0.0), a1) if prev else np.nan
    aL = prev.late_apps.get(pid, 0.0) if prev else 0.0
    f["appsL"] = aL
    for k in ("sv", "hld"):
        f[f"rL_{k}"] = _rate(prev.late[k].get(pid, 0.0), aL) if prev else np.nan
    team = team_of.get(pid)
    f["fa"] = 0.0 if team is not None else 1.0
    last = prev.last_team.get(pid) if prev else None
    f["moved"] = np.nan if team is None or last is None else float(team != last)
    if team is None:
        f.update({"sh_sv": np.nan, "top_sv": np.nan, "sh_hld": np.nan, "top_hld": np.nan})
        return f
    c = (club or bullpens(prev, team_of)).get(team, {})
    own_cp, own_hp = _cp(prev, pid, "sv"), _cp(prev, pid, "hld")
    f["sh_sv"] = _rate(own_cp, c.get("cp", 0.0))
    f["sh_hld"] = _rate(own_hp, c.get("hp", 0.0))
    f["top_sv"] = _top_other(c.get("cps", []), pid)
    f["top_hld"] = _top_other(c.get("hps", []), pid)
    return f


def _cp(prev: ReliefSeason | None, pid: int, k: str) -> float:
    """Saves (holds) in the season plus those from Aug 1 on: the late ones count twice."""
    if not prev:
        return 0.0
    return prev.counts[k].get(pid, 0.0) + prev.late[k].get(pid, 0.0)


def _top_other(vals: list[tuple[float, int]], pid: int) -> float:
    for v, q in vals:  # sorted high to low
        if q != pid:
            return v
    return 0.0


def bullpens(prev: ReliefSeason | None, team_of: dict[int, int]) -> dict[int, dict]:
    """Each club's total cp and hp over its 40-man, and every player's cp and hp there, high to low."""
    out: dict[int, dict] = {}
    for pid, team in team_of.items():
        c = out.setdefault(team, {"cp": 0.0, "hp": 0.0, "cps": [], "hps": []})
        cp, hp = _cp(prev, pid, "sv"), _cp(prev, pid, "hld")
        c["cp"] += cp
        c["hp"] += hp
        c["cps"].append((cp, pid))
        c["hps"].append((hp, pid))
    for c in out.values():
        c["cps"].sort(key=lambda t: (-t[0], t[1]))
        c["hps"].sort(key=lambda t: (-t[0], t[1]))
    return out


def matrix(rows: list[dict[str, float]], names: list[str] | None = None) -> np.ndarray:
    names = names or FEATURES
    return np.array([[r.get(n, np.nan) for n in names] for r in rows], dtype=float)


def fit_one(X: np.ndarray, y: np.ndarray, w: np.ndarray, key: str, names: list[str] | None = None) -> dict:
    """One rate's trees, as JSON: the walk in `predict_one` gives what scikit-learn gives (checked)."""
    from sklearn.ensemble import HistGradientBoostingRegressor  # fitting only (the `fit` extra)

    names = names or FEATURES
    cst = [MONOTONE[key].get(n, 0) for n in names]
    est = HistGradientBoostingRegressor(monotonic_cst=cst, **GBM).fit(X, y, sample_weight=w)
    trees = []
    for it in est._predictors:
        nd = it[0].nodes
        trees.append([[int(n["feature_idx"]), float(n["num_threshold"]), int(n["left"]), int(n["right"]),
                       int(n["is_leaf"]), float(n["value"]), int(n["missing_go_to_left"])] for n in nd])
    m = {"baseline": float(np.ravel(est._baseline_prediction)[0]), "trees": trees, "features": list(names),
         "rows": int(len(y)), "weight": float(w.sum())}
    assert np.allclose(predict_one(m, X), est.predict(X), rtol=1e-9, atol=1e-9)
    return m


def predict_one(m: dict, X: np.ndarray) -> np.ndarray:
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
    return np.exp(raw)


def fit(rows: list[tuple[dict[str, float], dict[str, float], float]]) -> dict[str, dict]:
    """rows: (features, {key: rate in the target season}, relief appearances there) -> one fit per key."""
    X = matrix([r[0] for r in rows])
    w = np.array([r[2] for r in rows], dtype=float)
    return {k: fit_one(X, np.array([r[1][k] for r in rows], dtype=float), w, k) for k in KEYS}


def predict(fits: dict[str, dict], feats: list[dict[str, float]]) -> dict[str, np.ndarray]:
    out = {}
    for k in KEYS:
        X = matrix(feats, fits[k].get("features"))
        out[k] = np.clip(predict_one(fits[k], X), 0.0, 1.0)
    return out


def apply(projs: dict[int, Projection], fits: dict[str, dict], prev: ReliefSeason | None,
          team_of: dict[int, int]) -> int:
    """Put the predicted rates in every projected pitcher's rates and rebuild his relief items at the same playing
    time (relief appearances = games - starts, as `project.pitcher_line` counts them). Returns how many changed."""
    sel = [pr for pr in projs.values() if pr.pitcher]
    if not sel:
        return 0
    club = bullpens(prev, team_of)
    feats = [features(pr, prev, team_of, club) for pr in sel]
    pred = predict(fits, feats)
    for i, pr in enumerate(sel):
        pr.pit_rates = dict(pr.pit_rates)
        line = dict(pr.pitcher)
        apps = max(0.0, line.get("p_g", 0.0) - line.get("p_gs", 0.0))
        for k in KEYS:
            pr.pit_rates[k] = float(pred[k][i])
            line[k] = pr.pit_rates[k] * apps
        pr.pitcher = line
    return len(sel)


def checksum(obj) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:16]

