"""Model v5, batch 2: rest-of-season rates in season, Double-A, spring playing time, as pre-registered in
studies/PREREG-model-v5.md (committed before this file was written).

Batch 1's harness (`model_v4.py`) gives the inputs and the baseline build; every projected season S in 2018-2026
(no 2020) is made from what was known after S-1; test seasons 2023 (unseen in season and for Double-A), 2024, 2025,
2026.

Stage 5 inputs: MLB's by-date hitting rows (regular season, one request a month), the day-line store's pitching
(/mnt/project-files/mlb-pitching/day-lines).

Run: .venv/bin/python studies/model_v5.py [--stage 5] [--json out.json] [--no-write]
     (FA_MLB_V5_CACHE: a folder for this study's slow inputs; batch 1's FA_MLB_V4_CACHE is read too)
"""

from __future__ import annotations

import argparse
import json
import os
import pickle
import sys
from datetime import date, timedelta
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "src"))
sys.path.insert(0, str(HERE))

from fa_mlb import qs as Q, ros as R  # noqa: E402
from fa_mlb.http import PoliteClient  # noqa: E402

import model_v4 as M4  # noqa: E402

TESTS = M4.TESTS
SEASONS = M4.SEASONS
CHECKPOINTS = (5, 6, 7, 8, 9)  # the 1st of May .. September
GRID = {"H": np.arange(25, 4001, 25, dtype=float), "SP": np.arange(10, 3001, 10, dtype=float),
        "RP": np.arange(10, 3001, 10, dtype=float)}
CACHE = Path(os.environ.get("FA_MLB_V5_CACHE", "/home/user/v5cache"))
MODEL_DIR = HERE.parent / "models"


def cached(name: str, fn):
    CACHE.mkdir(parents=True, exist_ok=True)
    p = CACHE / f"{name}.pkl"
    if p.exists():
        return pickle.loads(p.read_bytes())
    v = fn()
    p.write_bytes(pickle.dumps(v))
    return v


def rmse(a, b) -> float:
    a, b = np.asarray(a, float), np.asarray(b, float)
    return float(np.sqrt(np.mean((a - b) ** 2))) if len(a) else float("nan")


# ── stage 5: rest of season ──────────────────────────────────────────────────────────────────────────────────────


def preseason_rates(D) -> dict[int, dict[tuple[int, str], tuple[str, float]]]:
    """{S: {(pid, side): (group, p0)}} from B1's projection for S (B0 in the first season: batch 1's aging only moves
    the later seasons)."""
    def make():
        cfg = M4.Cfg("B0")
        prow, hrow = M4.rate_rows(D, cfg)
        out = {}
        for S in SEASONS:
            projs = M4.project_season(D, cfg, S, prow, hrow, Q.QS_V1)
            M4.reset_flags()
            out[S] = {(pid, side): v for pid, pr in projs.items() for side, v in R.preseason(pr, D.rs).items()}
            print(f"  preseason {S}: {len(out[S])} sides", flush=True)
        return out
    return cached("preseason", make)


def month_cuts(client, S: int) -> list[date]:
    start, end = R.season_dates(client, S)
    return [start] + [date(S, m, 1) for m in CHECKPOINTS] + [end + timedelta(days=1)]


def windows(client, D, S: int) -> dict:
    """The season's monthly windows (opening day, May 1, .. Sep 1, the day after the end): hitters' batting points and
    PA from MLB's by-date rows, pitchers' core points and outs from the day lines."""
    def make():
        cuts = month_cuts(client, S)
        hit = [R.hitting_window(client, cuts[i], cuts[i + 1] - timedelta(days=1), D.rs) for i in range(len(cuts) - 1)]
        pit = R.day_line_windows(S, cuts, D.rs)
        return {"cuts": cuts, "H": hit, "P": pit}
    return cached(f"windows_{S}", make)


def ros_rows(client, D) -> dict[str, np.ndarray]:
    pre = preseason_rates(D)
    cols: dict = {k: [] for k in ("S", "cp", "group", "p0", "ypts", "n", "rpts", "rn")}
    for S in SEASONS:
        w = windows(client, D, S)
        for i, cp in enumerate(CHECKPOINTS, start=1):
            for (pid, side), (g, p0) in pre[S].items():
                ws = w[side]
                ypts = sum(ws[j].get(pid, (0.0, 0.0))[0] for j in range(i))
                n = sum(ws[j].get(pid, (0.0, 0.0))[1] for j in range(i))
                rpts = sum(ws[j].get(pid, (0.0, 0.0))[0] for j in range(i, len(ws)))
                rn = sum(ws[j].get(pid, (0.0, 0.0))[1] for j in range(i, len(ws)))
                if rn < 1:
                    continue
                for k, v in (("S", S), ("cp", cp), ("group", g), ("p0", p0), ("ypts", ypts), ("n", n),
                             ("rpts", rpts), ("rn", rn)):
                    cols[k].append(v)
    return {k: np.array(v) for k, v in cols.items()}


def predict(f: dict, k: np.ndarray | float) -> np.ndarray:
    return (f["p0"] * k + f["ypts"]) / (k + f["n"]) * f["rn"]


def fit_k(f: dict, mask: np.ndarray, g: str) -> float:
    m = mask & (f["group"] == g)
    sub = {x: f[x][m] for x in ("p0", "ypts", "n", "rn", "rpts")}
    errs = [rmse(predict(sub, k), sub["rpts"]) for k in GRID[g]]
    return float(GRID[g][int(np.argmin(errs))])


def stage5(client, D) -> dict:
    f = ros_rows(client, D)
    base = f["p0"] * f["rn"]
    ytd = np.where(f["n"] > 0, f["ypts"] / np.maximum(f["n"], 1e-9), f["p0"]) * f["rn"]
    pred = np.full(len(base), np.nan)
    ks: dict = {}
    for S in TESTS:
        train = np.isin(f["S"], [s for s in SEASONS if s < S])
        ks[S] = {g: fit_k(f, train, g) for g in R.GROUPS}
        for g in R.GROUPS:
            m = (f["S"] == S) & (f["group"] == g)
            pred[m] = predict({x: f[x][m] for x in f}, ks[S][g])
    test = np.isin(f["S"], TESTS)

    def block(m):
        return {"n": int(m.sum()), "base": rmse(base[m], f["rpts"][m]), "ros1": rmse(pred[m], f["rpts"][m]),
                "ytd_only": rmse(ytd[m], f["rpts"][m]), "base_bias": float(np.mean(base[m] - f["rpts"][m])),
                "ros1_bias": float(np.mean(pred[m] - f["rpts"][m]))}

    out = {"k_walk_forward": ks, "pooled": block(test),
           "seasons": {S: block(f["S"] == S) for S in TESTS},
           "groups": {g: block(test & (f["group"] == g)) for g in R.GROUPS},
           "checkpoints": {cp: block(test & (f["cp"] == cp)) for cp in CHECKPOINTS},
           "rows_all_seasons": {S: int((f["S"] == S).sum()) for S in SEASONS}}
    wins = [S for S in TESTS if out["seasons"][S]["ros1"] < out["seasons"][S]["base"]]
    worst = {g: out["groups"][g]["ros1"] / out["groups"][g]["base"] - 1 for g in R.GROUPS}
    c1 = out["pooled"]["ros1"] < out["pooled"]["base"]
    c2 = len(wins) >= 3 and 2023 in wins
    c3 = all(v <= 0.02 for v in worst.values())
    out["gate"] = {"pooled_lower": c1, "seasons_won": wins, "seasons_rule": c2, "groups_change": worst,
                   "groups_rule": c3, "pass": bool(c1 and c2 and c3)}
    allm = np.isin(f["S"], SEASONS)
    out["k_all_seasons"] = {g: fit_k(f, allm, g) for g in R.GROUPS}
    out["decision"] = "ROS1 adopted" if out["gate"]["pass"] else "no in-season blend"
    return out


def write_ros(res5: dict, path: Path | None = None) -> Path:
    p = path or MODEL_DIR / "ros-v1.json"
    body = R.to_json(res5["k_all_seasons"], list(SEASONS), {
        "fitted": date.today().isoformat(), "checkpoints": "1st of May-September",
        "test": {"pooled_base": round(res5["pooled"]["base"], 3), "pooled_ros1": round(res5["pooled"]["ros1"], 3)}})
    p.write_text(json.dumps(body, indent=2) + "\n")
    return p


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--stage", type=int, default=5)
    ap.add_argument("--json")
    ap.add_argument("--no-write", action="store_true")
    a = ap.parse_args()
    client = PoliteClient()
    D = M4.Data(client)
    res: dict = {"prereg": "studies/PREREG-model-v5.md", "run": date.today().isoformat(), "stages": {}}
    if a.stage >= 5:
        s5 = stage5(client, D)
        res["stages"]["5_ros"] = s5
        print(json.dumps({k: s5[k] for k in ("pooled", "gate", "k_all_seasons", "decision")}, indent=1, default=str),
              flush=True)
        if s5["gate"]["pass"] and not a.no_write:
            print("wrote", write_ros(s5), flush=True)
    if a.json:
        Path(a.json).write_text(json.dumps(res, indent=1, default=str) + "\n")


if __name__ == "__main__":
    main()
