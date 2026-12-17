"""Hitter rates v1 (the batter side of the pitch data) and v1L (the same regression without it) against v0b, as
pre-registered in studies/PREREG-hitter-rates-v1.md (committed before this file was written).

Inputs: the season lines (Stats API summaries, 2014-2026, MLB and Triple-A, cached) and the batter tables
(`fa-mlb pitches build`: the store's derived/batter_season.parquet).

Run: .venv/bin/python studies/hitter_rates_v1.py [--table PATH] [--json out.json]
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from fa_mlb import lines as L, pitch_features as PF, pitches as PX, project as P  # noqa: E402
from fa_mlb.http import PoliteClient  # noqa: E402

# The 14 batting stats the league scores that a season line holds; their points in the rule reading (an intentional
# walk is a walk and +0.5).
TARGETS = ("b_1b", "b_2b", "b_3b", "b_hr", "b_bbni", "b_ibb", "b_hbp", "b_so", "b_sf", "b_gidp", "b_sb", "b_cs",
           "b_r", "b_rbi")
PTS = {"b_1b": 1.0, "b_2b": 2.0, "b_3b": 3.0, "b_hr": 4.0, "b_bbni": 1.0, "b_ibb": 1.5, "b_hbp": 1.0, "b_so": -0.5,
       "b_sf": 0.5, "b_gidp": -1.0, "b_sb": 1.0, "b_cs": -1.0, "b_r": 1.0, "b_rbi": 1.0}
V0B_IN = tuple(P.HIT_RATES)  # all 15, sacrifice bunts included
FIRST_TARGET, TESTS, SKIP = 2017, (2024, 2025, 2026), {2020}
MIN_PA = 50
LAM = 25.0
W_CAP = 600.0


def season_rows(T: int, data, ppl, bat_by_pid, means, projs=None) -> list[dict]:
    projs = projs if projs is not None else P.project_all(data, ppl, T, level_target=True, pitcher_model=None)
    rows = []
    for pid, ln in data.get((T, "MLB"), {}).items():
        if ln.pa < MIN_PA:
            continue
        pr = projs.get(pid)
        if pr is None or not pr.hit_rates or not pr.hitter:
            continue
        a = P._hit_counts(ln)
        had_mlb = any((data.get((T - k, "MLB"), {}).get(pid) or L.SeasonLine(pid, T - k, "MLB")).pa > 0
                      for k in (1, 2, 3))
        n_pitches = sum(r.get("pitches") or 0 for s, lvl, r in bat_by_pid.get(pid, []) if T - 3 <= s < T)
        rows.append({
            "T": T, "pid": pid, "name": pr.name, "pa": ln.pa,
            "actual": {k: a.get(k, 0.0) for k in TARGETS},
            "v0b": {k: pr.hit_rates[k] for k in V0B_IN},
            "age": pr.age if pr.age is not None else 28.0,
            "feat": PF.batter_features(bat_by_pid.get(pid, []), T, means),
            "had_mlb": had_mlb, "window_pitches": n_pitches,
        })
    return rows


def design(rows: list[dict], with_pitch: bool) -> tuple[np.ndarray, tuple[str, ...]]:
    cols = tuple(f"v0b_{k}" for k in V0B_IN) + ("age",) + (PF.BATTER_NAMES if with_pitch else ())
    X = np.array([[r["v0b"][k] for k in V0B_IN] + [r["age"] - 28.0] +
                  ([r["feat"][f] for f in PF.BATTER_NAMES] if with_pitch else []) for r in rows], float)
    return X, cols


def fit_all(train: list[dict]) -> dict[str, dict[str, PF.Ridge]]:
    w = np.array([min(r["pa"], W_CAP) for r in train])
    fits: dict[str, dict[str, PF.Ridge]] = {"v1L": {}, "v1": {}}
    for name, wp in (("v1L", False), ("v1", True)):
        X, cols = design(train, wp)
        for k in TARGETS:
            y = np.array([r["actual"][k] / r["pa"] for r in train])
            fits[name][k] = PF.fit_ridge(X, y, w, cols, LAM)
    return fits


def predict(fits, rows) -> dict[str, dict[str, np.ndarray]]:
    out = {"v0b": {k: np.array([r["v0b"][k] for r in rows]) for k in TARGETS}}
    for name, wp in (("v1L", False), ("v1", True)):
        X, _ = design(rows, wp)
        out[name] = {k: fits[name][k].predict(X) for k in TARGETS}
    return out


def rmse(a, b) -> float:
    a, b = np.asarray(a, float), np.asarray(b, float)
    return float(np.sqrt(np.mean((a - b) ** 2))) if len(a) else float("nan")


def _ranks(x):
    order = np.argsort(x, kind="mergesort")
    r = np.empty(len(x))
    r[order] = np.arange(len(x))
    vals, inv, counts = np.unique(x, return_inverse=True, return_counts=True)
    return (np.bincount(inv, weights=r) / counts)[inv]


def rho(a, b) -> float:
    a, b = np.asarray(a, float), np.asarray(b, float)
    return float(np.corrcoef(_ranks(a), _ranks(b))[0, 1]) if len(a) > 2 else float("nan")


def points(rates: dict[str, np.ndarray], pa: np.ndarray) -> np.ndarray:
    return sum(PTS[k] * rates[k] * pa for k in TARGETS)


def evaluate(rows, preds) -> dict:
    pa = np.array([r["pa"] for r in rows])
    actual = np.array([sum(PTS[k] * r["actual"][k] for k in TARGETS) for r in rows])
    reg = pa >= 400
    out = {"n": len(rows)}
    for m, rates in preds.items():
        pts = points(rates, pa)
        out[m] = {"rmse": round(rmse(pts, actual), 3), "rho": round(rho(pts, actual), 4),
                  "bias": round(float(np.mean(pts - actual)), 3),
                  "rates_rmse": {k: round(float(np.sqrt(np.average((rates[k] - np.array(
                      [r["actual"][k] / r["pa"] for r in rows])) ** 2, weights=pa))), 5) for k in TARGETS}}
        for grp, sel in (("had_mlb", True), ("no_mlb", False)):
            idx = np.array([r["had_mlb"] == sel for r in rows])
            out[m][grp] = {"n": int(idx.sum()), "rmse": round(rmse(pts[idx], actual[idx]), 3) if idx.any() else None}
        if reg.any():
            per600 = 600 / pa[reg]
            out[m]["regulars_per_600"] = {"n": int(reg.sum()),
                                          "rmse": round(rmse(pts[reg] * per600, actual[reg] * per600), 3)}
    return out


def load_inputs(client, table_path: Path | None = None):
    table = PX.load_batter_season(table_path or PX.store_dir() / "derived" / "batter_season.parquet")
    means = PF.level_means(table, PF.BATTER_FEATURES)
    by_pid = PF.by_pitcher(table)  # keyed by player: the same grouping serves batters
    data, ppl = L.load(client, list(range(FIRST_TARGET - 3, max(TESTS) + 1)), (1, 11))
    return table, means, by_pid, data, ppl


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--table", help="batter_season.parquet (default: the store's derived table)")
    ap.add_argument("--json")
    args = ap.parse_args()
    client = PoliteClient()
    table, means, by_pid, data, ppl = load_inputs(client, Path(args.table) if args.table else None)
    seasons = [T for T in range(FIRST_TARGET, max(TESTS) + 1) if T not in SKIP]
    rows = {T: season_rows(T, data, ppl, by_pid, means) for T in seasons}

    res: dict = {"prereg": "studies/PREREG-hitter-rates-v1.md", "run": date.today().isoformat(),
                 "batter_table_seasons": sorted({(s, lvl) for s, lvl, _ in table}),
                 "rows_by_season": {T: len(r) for T, r in rows.items()}, "tests": {}}
    all_test, all_preds = [], {m: {k: [] for k in TARGETS} for m in ("v0b", "v1L", "v1")}
    for T in TESTS:
        train = [r for t, rr in rows.items() if FIRST_TARGET <= t < T for r in rr]
        fits = fit_all(train)
        preds = predict(fits, rows[T])
        res["tests"][T] = {"train_rows": len(train), **evaluate(rows[T], preds)}
        all_test += rows[T]
        for m in preds:
            for k in TARGETS:
                all_preds[m][k].append(preds[m][k])
    pooled = {m: {k: np.concatenate(v) for k, v in d.items()} for m, d in all_preds.items()}
    res["pooled"] = evaluate(all_test, pooled)

    # The pre-registered decision.
    def wins(m: str) -> bool:
        pooled_better = res["pooled"][m]["rmse"] < res["pooled"]["v0b"]["rmse"]
        seasons_better = sum(res["tests"][T][m]["rmse"] < res["tests"][T]["v0b"]["rmse"] for T in TESTS)
        return pooled_better and seasons_better >= 2

    if res["pooled"]["v1L"]["rmse"] < res["pooled"]["v1"]["rmse"]:
        adopted = "v1L" if wins("v1L") else "v0b"
    else:
        adopted = "v1" if wins("v1") else "v0b"
    res["decision"] = {"adopted": adopted, "v1_wins": wins("v1"), "v1L_wins": wins("v1L"),
                       "v1L_below_v1": res["pooled"]["v1L"]["rmse"] < res["pooled"]["v1"]["rmse"],
                       "note": "the tools use it only if PREREG-values-v2.md decision 3 passes too"}

    # The production fit for 2027 projections: every target season 2017-2026 except 2020 (written either way).
    final = fit_all([r for rr in rows.values() for r in rr])
    res["final_fits"] = {m: {k: f.to_json() for k, f in d.items()} for m, d in final.items()}
    res["final_fit_rows"] = sum(len(r) for r in rows.values())

    print(json.dumps({k: v for k, v in res.items() if k != "final_fits"}, indent=1, default=str)[:8000])
    out = Path(args.json) if args.json else Path(__file__).parent / "results" / f"hitter-rates-v1-{res['run']}.json"
    out.write_text(json.dumps(res, indent=1, default=str))
    print("results:", out)


if __name__ == "__main__":
    main()
