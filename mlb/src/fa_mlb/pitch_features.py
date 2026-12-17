"""Pitch-level features for the pitcher projection, and the small ridge regression that combines them with v0b's rates
(studies/PREREG-pitcher-rates-v1.md: the features, priors and fit are fixed there).

Every feature is a rate's deviation from its level-season average, so a Triple-A pitcher and an MLB pitcher are on the
same footing; seasons T-3..T-1 are weighted 3/2/1, Triple-A at 0.6 (v0b's AAA_WEIGHT), each by the rate's own
denominator, and the sum is shrunk toward 0 (the average) by a prior count.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from typing import Callable

import numpy as np

YEAR_W = (3.0, 2.0, 1.0)  # T-1, T-2, T-3
LEVEL_W = {"MLB": 1.0, "AAA": 0.6}


def _g(r: dict, k: str) -> float:
    v = r.get(k)
    return float(v) if v is not None else 0.0


@dataclass(frozen=True)
class Feature:
    name: str
    num: Callable[[dict], float]
    den: Callable[[dict], float]
    prior: float


FEATURES: tuple[Feature, ...] = (
    Feature("swstr", lambda r: _g(r, "whiffs"), lambda r: _g(r, "pitches"), 400),
    Feature("csw", lambda r: _g(r, "called_strikes") + _g(r, "whiffs"), lambda r: _g(r, "pitches"), 400),
    Feature("zone", lambda r: _g(r, "zone_pitches"), lambda r: _g(r, "pitches"), 400),
    Feature("chase", lambda r: _g(r, "chases"), lambda r: _g(r, "out_pitches"), 200),
    Feature("fstrike", lambda r: _g(r, "first_strikes"), lambda r: _g(r, "first_pitches"), 100),
    Feature("zcontact", lambda r: _g(r, "zone_swings") - _g(r, "zone_whiffs"), lambda r: _g(r, "zone_swings"), 150),
    Feature("gb", lambda r: _g(r, "gb"), lambda r: _g(r, "bip"), 80),
    Feature("air", lambda r: _g(r, "fb") + _g(r, "pu"), lambda r: _g(r, "bip"), 80),
    Feature("barrel", lambda r: _g(r, "barrels"), lambda r: _g(r, "bbe"), 80),
    Feature("hardhit", lambda r: _g(r, "hard_hit"), lambda r: _g(r, "bbe"), 80),
    Feature("xwcon", lambda r: _g(r, "xwoba_con_sum"), lambda r: _g(r, "xwoba_con_n"), 80),
    Feature("velo", lambda r: _g(r, "fb_velo") * _g(r, "fastballs"), lambda r: _g(r, "fastballs"), 50),
)
NAMES = tuple(f.name for f in FEATURES) + ("velo_trend",)

# The batter side (studies/PREREG-hitter-rates-v1.md): the same construction over `batter_season` rows.
BATTER_FEATURES: tuple[Feature, ...] = (
    Feature("whiff", lambda r: _g(r, "whiffs"), lambda r: _g(r, "swings"), 150),
    Feature("chase", lambda r: _g(r, "chases"), lambda r: _g(r, "out_pitches"), 200),
    Feature("zswing", lambda r: _g(r, "zone_swings"), lambda r: _g(r, "zone_pitches"), 200),
    Feature("zcontact", lambda r: _g(r, "zone_swings") - _g(r, "zone_whiffs"), lambda r: _g(r, "zone_swings"), 150),
    Feature("gb", lambda r: _g(r, "gb"), lambda r: _g(r, "bip"), 80),
    Feature("fb", lambda r: _g(r, "fb"), lambda r: _g(r, "bip"), 80),
    Feature("pu", lambda r: _g(r, "pu"), lambda r: _g(r, "bip"), 80),
    Feature("barrel", lambda r: _g(r, "barrels"), lambda r: _g(r, "bbe"), 80),
    Feature("hardhit", lambda r: _g(r, "hard_hit"), lambda r: _g(r, "bbe"), 80),
    Feature("ev", lambda r: _g(r, "ev_sum"), lambda r: _g(r, "bbe"), 80),
    Feature("xwcon", lambda r: _g(r, "xwoba_con_sum"), lambda r: _g(r, "xwoba_con_n"), 80),
)
BATTER_NAMES = tuple(f.name for f in BATTER_FEATURES)

Table = dict[tuple[int, str, int], dict]  # (season, level, mlbam_id) -> pitcher_season (or batter_season) row


def level_means(table: Table, feats: tuple[Feature, ...] = FEATURES) -> dict[tuple[int, str], dict[str, float]]:
    """Each feature's average over all players of a level-season (sum of numerators over sum of denominators)."""
    num: dict[tuple[int, str], dict[str, float]] = defaultdict(lambda: defaultdict(float))
    den: dict[tuple[int, str], dict[str, float]] = defaultdict(lambda: defaultdict(float))
    for (s, lvl, _pid), r in table.items():
        for f in feats:
            d = f.den(r)
            if d > 0:
                num[(s, lvl)][f.name] += f.num(r)
                den[(s, lvl)][f.name] += d
    return {k: {f: num[k][f] / den[k][f] for f in den[k] if den[k][f] > 0} for k in den}


def by_pitcher(table: Table) -> dict[int, list[tuple[int, str, dict]]]:
    out: dict[int, list[tuple[int, str, dict]]] = defaultdict(list)
    for (s, lvl, pid), r in table.items():
        out[pid].append((s, lvl, r))
    return out


def _shrunk(feats: tuple[Feature, ...], use: list[tuple[int, str, dict]], season: int,
            means: dict) -> dict[str, float]:
    out = {}
    for f in feats:
        acc_n = acc_d = 0.0
        for s, lvl, r in use:
            d = f.den(r)
            m = means.get((s, lvl), {}).get(f.name)
            if d <= 0 or m is None:
                continue
            w = YEAR_W[season - 1 - s] * LEVEL_W[lvl]
            acc_n += w * (f.num(r) - d * m)
            acc_d += w * d
        out[f.name] = acc_n / (acc_d + f.prior)
    return out


def features(rows: list[tuple[int, str, dict]], season: int, means: dict) -> dict[str, float]:
    """The 13 features for a projection of `season` from the pitcher's rows (season, level, row): T-3..T-1 only."""
    use = [(s, lvl, r) for s, lvl, r in rows if season - 3 <= s < season and lvl in LEVEL_W]
    out = _shrunk(FEATURES, use, season, means)
    trend = 0.0
    for lvl in ("MLB", "AAA"):
        a = next((r for s, lv, r in use if s == season - 1 and lv == lvl), None)
        b = next((r for s, lv, r in use if s == season - 2 and lv == lvl), None)
        if a and b and _g(a, "fastballs") >= 100 and _g(b, "fastballs") >= 100:
            trend = _g(a, "fb_velo") - _g(b, "fb_velo")
            break
    out["velo_trend"] = trend
    return out


def batter_features(rows: list[tuple[int, str, dict]], season: int, means: dict) -> dict[str, float]:
    """The 11 batter features for a projection of `season` from the batter's rows (season, level, row): T-3..T-1
    only; `means` from `level_means(table, BATTER_FEATURES)` (studies/PREREG-hitter-rates-v1.md)."""
    use = [(s, lvl, r) for s, lvl, r in rows if season - 3 <= s < season and lvl in LEVEL_W]
    return _shrunk(BATTER_FEATURES, use, season, means)


# ── the ridge fit ────────────────────────────────────────────────────────────────────────────────────────────


@dataclass
class Ridge:
    columns: tuple[str, ...]
    mu: np.ndarray
    sd: np.ndarray
    beta: np.ndarray
    b0: float

    def predict(self, X: np.ndarray) -> np.ndarray:
        return np.maximum(0.0, self.b0 + ((X - self.mu) / self.sd) @ self.beta)

    def to_json(self) -> dict:
        return {"columns": list(self.columns), "mu": self.mu.tolist(), "sd": self.sd.tolist(),
                "beta": self.beta.tolist(), "b0": self.b0}

    @classmethod
    def from_json(cls, d: dict) -> "Ridge":
        return cls(tuple(d["columns"]), np.array(d["mu"]), np.array(d["sd"]), np.array(d["beta"]), d["b0"])


def fit_ridge(X: np.ndarray, y: np.ndarray, w: np.ndarray, columns: tuple[str, ...], lam: float = 25.0) -> Ridge:
    """Weighted ridge on standardized columns; the intercept (the weighted mean of y) is not penalized."""
    wn = w / w.mean()
    mu = np.average(X, axis=0, weights=wn)
    sd = np.sqrt(np.average((X - mu) ** 2, axis=0, weights=wn))
    sd[sd == 0] = 1.0
    Z = (X - mu) / sd
    b0 = float(np.average(y, weights=wn))
    A = Z.T @ (wn[:, None] * Z) + lam * np.eye(Z.shape[1])
    beta = np.linalg.solve(A, Z.T @ (wn * (y - b0)))
    return Ridge(columns, mu, sd, beta, b0)
