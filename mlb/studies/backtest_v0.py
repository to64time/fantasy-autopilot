"""Projection v0 (and v0b) against last season's points and a three-year average, as pre-registered in
studies/PREREG-projection-v0.md (committed before this file was written).

Targets: actual MLB fantasy points in 2025 and 2026 under the AAA league's ruleset, quality starts left out on both
sides. Inputs: MLB and Triple-A season summaries 2022-2026 through the policy-gated client (summary kind only).

Run: .venv/bin/python studies/backtest_v0.py [--json out.json]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from fa_mlb import lines as L, project as P, scoring  # noqa: E402
from fa_mlb.http import PoliteClient  # noqa: E402

TARGETS = (2025, 2026)
HIT_W = (5, 4, 3)
PIT_W = (3, 2, 1)


def ranks(x: np.ndarray) -> np.ndarray:
    order = x.argsort(kind="mergesort")
    r = np.empty(len(x))
    r[order] = np.arange(len(x))
    # average ties
    vals, inv, counts = np.unique(x, return_inverse=True, return_counts=True)
    sums = np.bincount(inv, weights=r)
    return (sums / counts)[inv]


def spearman(a, b) -> float:
    a, b = np.asarray(a, float), np.asarray(b, float)
    if len(a) < 3:
        return float("nan")
    ra, rb = ranks(a), ranks(b)
    return float(np.corrcoef(ra, rb)[0, 1])


def rmse(a, b) -> float:
    a, b = np.asarray(a, float), np.asarray(b, float)
    return float(np.sqrt(np.mean((a - b) ** 2))) if len(a) else float("nan")


def hit_pts(rs, ln) -> float:
    return rs.score(P._hit_counts(ln)) if ln and ln.pa > 0 else 0.0


def pit_pts(rs, ln) -> float:
    if not ln or ln.outs <= 0:
        return 0.0
    p = P._pit_counts(ln)
    p.pop("p_qs", None)
    return rs.score(p)


def proj_pts(rs, pr, kind: str) -> tuple[float, float]:
    """(points without QS, opportunities) of a projection's hitter or pitcher half."""
    if pr is None:
        return 0.0, 0.0
    if kind == "H":
        h = pr.hitter or {}
        return (rs.score(h) if h else 0.0), h.get("b_pa", 0.0)
    p = dict(pr.pitcher or {})
    p.pop("p_qs", None)
    return (rs.score(p) if p else 0.0), p.get("p_outs", 0.0)


def run(client: PoliteClient, variant: str) -> dict:
    rs = scoring.variant(scoring.load_ruleset(), variant)
    data, ppl = L.load(client, list(range(min(TARGETS) - 3, max(TARGETS) + 1)), (1, 11))
    rows = {"H": [], "P": []}
    for T in TARGETS:
        projs = {"v0": P.project_all(data, ppl, T, level_target=False, pitcher_model=None),
                 "v0b": P.project_all(data, ppl, T, level_target=True, pitcher_model=None)}
        actual = data.get((T, "MLB"), {})
        for pid, ln in actual.items():
            if pid not in projs["v0"]:
                continue  # no MLB or Triple-A line in T-3..T-1: no projection for any model
            for kind, played, pts_f, w in (("H", ln.pa > 0, hit_pts, HIT_W), ("P", ln.outs > 0, pit_pts, PIT_W)):
                if not played:
                    continue
                past = [data.get((T - k, "MLB"), {}).get(pid) for k in (1, 2, 3)]
                past_pts = [pts_f(rs, x) for x in past]
                past_opp = [(x.pa if kind == "H" else x.outs) if x else 0.0 for x in past]
                had_mlb = any(o > 0 for o in past_opp)
                row = {"T": T, "pid": pid, "name": ppl[pid].name if pid in ppl else str(pid),
                       "actual": pts_f(rs, ln), "opp": ln.pa if kind == "H" else ln.outs, "had_mlb": had_mlb,
                       "B1": past_pts[0], "B3": sum(wi * x for wi, x in zip(w, past_pts)) / sum(w),
                       "B1_opp": past_opp[0],
                       "B3_rate": (sum(wi * x for wi, x in zip(w, past_pts)) /
                                   sum(wi * o for wi, o in zip(w, past_opp))) if had_mlb else None}
                for m, pj in projs.items():
                    pts, opp = proj_pts(rs, pj.get(pid), kind)
                    row[m], row[m + "_opp"] = pts, opp
                rows[kind].append(row)
    return {"variant": variant, "rows": rows}


def metrics(rows: list[dict]) -> dict:
    models = ("v0", "v0b", "B1", "B3")
    out: dict = {"n": len(rows)}
    act = [r["actual"] for r in rows]
    for m in models:
        pred = [r[m] for r in rows]
        out[m] = {"rmse": round(rmse(pred, act), 2), "spearman": round(spearman(pred, act), 3)}
    top = sorted(rows, key=lambda r: -r["actual"])[:450]
    out["top450"] = {m: {"rmse": round(rmse([r[m] for r in top], [r["actual"] for r in top]), 2),
                         "spearman": round(spearman([r[m] for r in top], [r["actual"] for r in top]), 3)}
                     for m in models}
    return out


def rate_metrics(rows: list[dict], kind: str) -> dict:
    floor = 100 if kind == "H" else 60
    out = {}
    for grp, sel in (("had_mlb", True), ("aaa_only", False)):
        rr = [r for r in rows if r["opp"] >= floor and r["had_mlb"] == sel]
        act = [r["actual"] / r["opp"] for r in rr]
        g = {"n": len(rr), "actual_mean": round(float(np.mean(act)), 4) if rr else None}
        for m in ("v0", "v0b"):
            pred = [r[m] / r[m + "_opp"] if r[m + "_opp"] else 0.0 for r in rr]
            g[m] = {"rmse": round(rmse(pred, act), 4), "mean": round(float(np.mean(pred)), 4) if rr else None}
        if sel:
            pred = [r["B3_rate"] for r in rr]
            g["B3"] = {"rmse": round(rmse(pred, act), 4), "mean": round(float(np.mean(pred)), 4) if rr else None}
        out[grp] = g
    return out


def report(res: dict) -> dict:
    rows = res["rows"]
    both = rows["H"] + rows["P"]
    out = {"variant": res["variant"], "all": metrics(both), "hitters": metrics(rows["H"]),
           "pitchers": metrics(rows["P"])}
    for T in TARGETS:
        out[f"all_{T}"] = metrics([r for r in both if r["T"] == T])
    out["rates_hitters_per_pa"] = rate_metrics(rows["H"], "H")
    out["rates_pitchers_per_out"] = rate_metrics(rows["P"], "P")
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json")
    args = ap.parse_args()
    client = PoliteClient()
    results = {}
    for v in ("rule", "observed"):
        results[v] = report(run(client, v))
        r = results[v]
        print(f"== {v} reading (QS left out)")
        for grp in ("all", "hitters", "pitchers", "all_2025", "all_2026"):
            m = r[grp]
            print(f"  {grp:9s} n={m['n']:5d}  " + "  ".join(
                f"{k} RMSE {m[k]['rmse']:6.1f} rho {m[k]['spearman']:.3f}" for k in ("v0", "v0b", "B1", "B3")))
            t = m["top450"]
            print(f"  {'':9s} top450   " + "  ".join(
                f"{k} RMSE {t[k]['rmse']:6.1f} rho {t[k]['spearman']:.3f}" for k in ("v0", "v0b", "B1", "B3")))
        for key in ("rates_hitters_per_pa", "rates_pitchers_per_out"):
            print(f"  {key}: {json.dumps(r[key])}")
    winner = "v0b" if results["rule"]["all"]["v0b"]["rmse"] < results["rule"]["all"]["v0"]["rmse"] else "v0"
    beats_b3 = results["rule"]["all"][winner]["rmse"] < results["rule"]["all"]["B3"]["rmse"]
    results["decision"] = {"projection_used": winner, "beats_B3_pooled_rmse": beats_b3}
    print("decision:", results["decision"])
    if args.json:
        Path(args.json).write_text(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
