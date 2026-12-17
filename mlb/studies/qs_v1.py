"""Quality-start model v1 (refit on exact 2025 counts) against v0 (fit on FODS-implied 2026 counts), as pre-registered
in studies/PREREG-qs-v1.md (committed before this file was written).

Run: .venv/bin/python studies/qs_v1.py [--json out.json]   (about 400 day requests the first time, then cached)
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from fa_mlb import lines as L, project as P, qs as Q  # noqa: E402
from fa_mlb.http import PoliteClient  # noqa: E402

MIN_GS = 5


def ramp(ipgs: np.ndarray) -> np.ndarray:
    lo, hi = Q.QS_V0["ramp_lo"], Q.QS_V0["ramp_hi"]
    return np.clip((ipgs - lo) / (hi - lo), 0.0, 1.0)


def fit(gs, qs, era, ipgs) -> tuple[float, float, float]:
    """Binomial maximum likelihood over a grid: (b0, b_era, log-likelihood)."""
    b0s = np.arange(-2.0, 2.0 + 1e-9, 0.005)
    bes = np.arange(-2.0, 0.0 + 1e-9, 0.005)
    r = ramp(ipgs)
    best = (0.0, 0.0, -np.inf)
    for be in bes:
        z = b0s[:, None] + be * (era[None, :] - 4.0)
        p = np.clip(r[None, :] / (1.0 + np.exp(-z)), 1e-9, 1 - 1e-9)
        ll = (qs[None, :] * np.log(p) + (gs - qs)[None, :] * np.log(1 - p)).sum(axis=1)
        i = int(ll.argmax())
        if ll[i] > best[2]:
            best = (float(b0s[i]), float(be), float(ll[i]))
    return best


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json")
    args = ap.parse_args()
    client = PoliteClient()
    counts = {s: Q.exact_counts(client, s) for s in (2025, 2026)}
    data, ppl = L.load(client, [2023, 2024, 2025, 2026], (1, 11))

    # Fit v1 on 2025: season ERA (all innings, as the projection's ERA is) and IP per start from the exact counts.
    mlb25 = data[(2025, "MLB")]
    gs, qs, era, ipgs = [], [], [], []
    for pid, c in counts[2025].items():
        ln = mlb25.get(pid)
        if c["gs"] < MIN_GS or not ln or ln.outs <= 0:
            continue
        gs.append(c["gs"]); qs.append(c["qs"])
        era.append(27 * ln.pit.get("p_er", 0.0) / ln.outs); ipgs.append(c["outs"] / 3 / c["gs"])
    gs, qs, era, ipgs = map(np.asarray, (gs, qs, era, ipgs))
    b0, be, ll = fit(gs, qs, era, ipgs)
    v1 = {"b0": round(b0, 3), "b_era": round(be, 3), "ramp_lo": Q.QS_V0["ramp_lo"], "ramp_hi": Q.QS_V0["ramp_hi"],
          "fit": f"exact 2025 MLB quality starts, {len(gs)} pitchers with {MIN_GS}+ starts"}
    print(f"v1 fit on 2025: b0 {b0:.3f}  b_era {be:.3f}  ({len(gs)} pitchers, {int(gs.sum())} starts, "
          f"{int(qs.sum())} QS = {qs.sum() / gs.sum():.1%})")

    # Test on 2026 with the point-in-time projection (v0b, from 2023-25).
    proj = P.project_all(data, ppl, 2026, pitcher_model=None)
    rows = []
    for pid, c in counts[2026].items():
        pr = proj.get(pid)
        if c["gs"] < MIN_GS or pr is None or not pr.pitcher:
            continue
        ipg = pr.ip_per_gs or 5.2
        rows.append({"pid": pid, "name": pr.name, "gs": c["gs"], "qs": c["qs"],
                     "v0": c["gs"] * Q.qs_rate(ipg, pr.era, Q.QS_V0), "v1": c["gs"] * Q.qs_rate(ipg, pr.era, v1)})
    act = np.array([r["qs"] for r in rows], float)
    res = {"n_2026": len(rows), "qs_2026": int(act.sum()), "starts_2026": int(sum(r["gs"] for r in rows)),
           "v0": Q.QS_V0, "v1": v1}
    for m in ("v0", "v1"):
        pred = np.array([r[m] for r in rows])
        res[m + "_test"] = {"rmse": round(float(np.sqrt(np.mean((pred - act) ** 2))), 3),
                            "bias": round(float(np.mean(pred - act)), 3)}
        print(f"2026 {m}: RMSE {res[m + '_test']['rmse']:.3f} QS, mean error {res[m + '_test']['bias']:+.3f}")
    res["decision"] = "v1" if res["v1_test"]["rmse"] < res["v0_test"]["rmse"] else "v0"
    print("decision:", res["decision"])
    if args.json:
        Path(args.json).write_text(json.dumps(res, indent=2))


if __name__ == "__main__":
    main()
