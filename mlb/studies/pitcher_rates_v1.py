"""Pitcher rates v1 (pitch-level features) and v1L (the same regression without them) against v0b, as pre-registered
in studies/PREREG-pitcher-rates-v1.md (committed before this file was run on the pulled pitches).

Inputs: the season lines (Stats API summaries, 2014-2026, MLB and Triple-A, cached), the pitch tables
(`fa-mlb pitches build`: the store's derived/pitcher_season.parquet), and for the quality-start secondary the exact
2024-26 counts (`qs.exact_counts`, about 600 day requests the first time, then cached).

Run: .venv/bin/python studies/pitcher_rates_v1.py [--table PATH] [--json out.json] [--no-qs]
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from fa_mlb import lines as L, pitch_features as PF, pitches as PX, project as P, qs as Q  # noqa: E402
from fa_mlb.http import PoliteClient  # noqa: E402

TARGETS = ("p_so", "p_bbni", "p_hbp", "p_hr", "p_er")
V0B_IN = ("p_so", "p_bbni", "p_hbp", "p_hr", "p_er", "p_h")
PTS = {"p_so": 1.0, "p_bbni": -0.5, "p_hbp": -0.5, "p_hr": -1.0, "p_er": -1.0}
FIRST_TARGET, TESTS, SKIP = 2017, (2024, 2025, 2026), {2020}
MIN_OUTS = 30
LAM = 25.0
W_CAP = 540.0


def season_rows(T: int, data, ppl, pitch_by_pid, means) -> list[dict]:
    projs = P.project_all(data, ppl, T, level_target=True, pitcher_model=None)
    rows = []
    for pid, ln in data.get((T, "MLB"), {}).items():
        if ln.outs < MIN_OUTS:
            continue
        pr = projs.get(pid)
        if pr is None or not pr.pit_rates:
            continue
        a = P._pit_counts(ln)
        had_mlb = any((data.get((T - k, "MLB"), {}).get(pid) or L.SeasonLine(pid, T - k, "MLB")).outs > 0
                      for k in (1, 2, 3))
        n_pitches = sum(r.get("pitches") or 0 for s, lvl, r in pitch_by_pid.get(pid, []) if T - 3 <= s < T)
        rows.append({
            "T": T, "pid": pid, "name": pr.name, "outs": ln.outs, "gs": a.get("p_gs", 0.0),
            "actual": {k: a.get(k, 0.0) for k in TARGETS},
            "v0b": {k: pr.pit_rates[k] for k in V0B_IN},
            "age": pr.age if pr.age is not None else 28.0,
            "feat": PF.features(pitch_by_pid.get(pid, []), T, means),
            "had_mlb": had_mlb, "window_pitches": n_pitches, "ipgs": pr.ip_per_gs,
        })
    return rows


def design(rows: list[dict], with_pitch: bool) -> tuple[np.ndarray, tuple[str, ...]]:
    cols = tuple(f"v0b_{k}" for k in V0B_IN) + ("age",) + (PF.NAMES if with_pitch else ())
    X = np.array([[r["v0b"][k] for k in V0B_IN] + [r["age"] - 28.0] +
                  ([r["feat"][f] for f in PF.NAMES] if with_pitch else []) for r in rows], float)
    return X, cols


def fit_all(train: list[dict]) -> dict[str, dict[str, PF.Ridge]]:
    w = np.array([min(r["outs"], W_CAP) for r in train])
    fits: dict[str, dict[str, PF.Ridge]] = {"v1L": {}, "v1": {}}
    for name, wp in (("v1L", False), ("v1", True)):
        X, cols = design(train, wp)
        for k in TARGETS:
            y = np.array([r["actual"][k] / r["outs"] for r in train])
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


def points(rates: dict[str, np.ndarray], outs: np.ndarray) -> np.ndarray:
    return sum(PTS[k] * rates[k] * outs for k in TARGETS)


def evaluate(rows, preds, qs_counts=None) -> dict:
    outs = np.array([r["outs"] for r in rows])
    actual = np.array([sum(PTS[k] * r["actual"][k] for k in TARGETS) for r in rows])
    out = {"n": len(rows)}
    for m, rates in preds.items():
        pts = points(rates, outs)
        out[m] = {"rmse": round(rmse(pts, actual), 3), "rho": round(rho(pts, actual), 4),
                  "bias": round(float(np.mean(pts - actual)), 3),
                  "rates_rmse": {k: round(float(np.sqrt(np.average((rates[k] - np.array(
                      [r["actual"][k] / r["outs"] for r in rows])) ** 2, weights=outs))), 5) for k in TARGETS}}
        for grp, sel in (("had_mlb", True), ("no_mlb", False)):
            idx = np.array([r["had_mlb"] == sel for r in rows])
            out[m][grp] = {"n": int(idx.sum()), "rmse": round(rmse(pts[idx], actual[idx]), 3) if idx.any() else None}
        if qs_counts is not None:
            qs_pred, qs_act, keep = [], [], []
            for i, r in enumerate(rows):
                c = qs_counts.get(r["T"], {}).get(r["pid"])
                if not c or c["gs"] <= 0:
                    continue
                era = 27 * rates["p_er"][i]
                qs_pred.append(c["gs"] * Q.qs_rate(r["ipgs"], era))
                qs_act.append(c["qs"])
                keep.append(i)
            k = np.array(keep, int)
            out[m]["with_qs"] = {"n": len(k), "rmse": round(rmse(pts[k] + 7 * np.array(qs_pred),
                                                                  actual[k] + 7 * np.array(qs_act)), 3)}
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--table", help="pitcher_season.parquet (default: the store's derived table)")
    ap.add_argument("--json")
    ap.add_argument("--no-qs", dest="no_qs", action="store_true")
    args = ap.parse_args()
    client = PoliteClient()
    table = PX.load_pitcher_season(Path(args.table) if args.table else PX.store_dir() / "derived" /
                                   "pitcher_season.parquet")
    means = PF.level_means(table)
    pitch_by_pid = PF.by_pitcher(table)
    data, ppl = L.load(client, list(range(FIRST_TARGET - 3, max(TESTS) + 1)), (1, 11))
    seasons = [T for T in range(FIRST_TARGET, max(TESTS) + 1) if T not in SKIP]
    rows = {T: season_rows(T, data, ppl, pitch_by_pid, means) for T in seasons}
    qs_counts = None if args.no_qs else {T: Q.exact_counts(client, T) for T in TESTS}

    res: dict = {"prereg": "studies/PREREG-pitcher-rates-v1.md", "run": date.today().isoformat(),
                 "pitch_table_seasons": sorted({(s, lvl) for s, lvl, _ in table}),
                 "rows_by_season": {T: len(r) for T, r in rows.items()}, "tests": {}}
    all_test, all_preds = [], {m: {k: [] for k in TARGETS} for m in ("v0b", "v1L", "v1")}
    for T in TESTS:
        train = [r for t, rr in rows.items() if FIRST_TARGET <= t < T for r in rr]
        fits = fit_all(train)
        preds = predict(fits, rows[T])
        res["tests"][T] = {"train_rows": len(train), **evaluate(rows[T], preds, qs_counts)}
        all_test += rows[T]
        for m in preds:
            for k in TARGETS:
                all_preds[m][k].append(preds[m][k])
    pooled = {m: {k: np.concatenate(v) for k, v in d.items()} for m, d in all_preds.items()}
    res["pooled"] = evaluate(all_test, pooled, qs_counts)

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
                       "v1L_below_v1": res["pooled"]["v1L"]["rmse"] < res["pooled"]["v1"]["rmse"]}

    # The production fit for 2027 projections: every target season 2017-2026 except 2020 (written either way).
    final = fit_all([r for rr in rows.values() for r in rr])
    res["final_fits"] = {m: {k: f.to_json() for k, f in d.items()} for m, d in final.items()}
    res["final_fit_rows"] = sum(len(r) for r in rows.values())

    print(json.dumps({k: v for k, v in res.items() if k != "final_fits"}, indent=1, default=str)[:6000])
    if args.json:
        Path(args.json).write_text(json.dumps(res, indent=1, default=str))


if __name__ == "__main__":
    main()
