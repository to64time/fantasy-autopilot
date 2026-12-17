"""A Triple-A player's MLB playing time: Marcel's floor (M0) against the floor scaled by his MLB share (M1), as
pre-registered in studies/PREREG-spring-share.md (committed before this file was run).

Targets: actual MLB PA (hitters) and outs (pitchers) in 2025 and 2026, every projected player (0 when he did not
reach MLB). Inputs: MLB and Triple-A season summaries 2022-2026 through the policy-gated client (summary kind only).

Run: .venv/bin/python studies/spring_share.py [--json out.json]
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from fa_mlb import lines as L  # noqa: E402
from fa_mlb import project as P  # noqa: E402
from fa_mlb.http import PoliteClient  # noqa: E402
from fa_mlb.spring import mlb_share, playing_time  # noqa: E402

TARGETS = (2025, 2026)
BANDS = (("0", 0.0, 0.0), ("0-0.25", 0.0, 0.25), ("0.25-0.5", 0.25, 0.5), ("0.5-1", 0.5, 1.0), ("1", 1.0, 1.0))


def band(s: float) -> str:
    if s <= 0.0:
        return "0"
    if s >= 1.0:
        return "1"
    return "0-0.25" if s <= 0.25 else ("0.25-0.5" if s <= 0.5 else "0.5-1")


def rows(data, ppl) -> list[dict]:
    out = []
    for T in TARGETS:
        projs = P.project_all(data, ppl, T, level_target=True, pitcher_model=None)
        actual = data.get((T, "MLB"), {})
        for pid, pr in projs.items():
            a = actual.get(pid)
            pa0, outs0 = playing_time(pr, data, T, False)
            pa1, outs1 = playing_time(pr, data, T, True)
            if pr.hitter:
                out.append({"T": T, "side": "H", "pid": pid, "share": mlb_share(data, pid, T, "H"),
                            "m0": pa0, "m1": pa1, "actual": a.pa if a else 0.0})
            if pr.pitcher:
                out.append({"T": T, "side": "P", "pid": pid, "share": mlb_share(data, pid, T, "P"),
                            "m0": outs0, "m1": outs1, "actual": a.outs if a else 0.0})
    return out


def metrics(rs: list[dict]) -> dict:
    if not rs:
        return {"n": 0}
    a = np.array([r["actual"] for r in rs])
    out = {"n": len(rs), "actual_mean": round(float(a.mean()), 1)}
    for m in ("m0", "m1"):
        p = np.array([r[m] for r in rs])
        out[m] = {"mae": round(float(np.abs(p - a).mean()), 2), "bias": round(float((p - a).mean()), 2),
                  "rmse": round(float(np.sqrt(((p - a) ** 2).mean())), 2)}
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", default=str(Path(__file__).parent / "results" / f"spring-share-{date.today()}.json"))
    args = ap.parse_args()
    client = PoliteClient()
    data, ppl = L.load(client, list(range(min(TARGETS) - 3, max(TARGETS) + 1)), (1, 11))
    rs = rows(data, ppl)
    res: dict = {"prereg": "studies/PREREG-spring-share.md", "targets": list(TARGETS), "sides": {}}
    for side in ("H", "P"):
        sr = [r for r in rs if r["side"] == side]
        low = [r for r in sr if r["share"] < 0.5]
        res["sides"][side] = {
            "primary_low_share_pooled": metrics(low),
            "all_pooled": metrics(sr),
            "low_share_by_season": {T: metrics([r for r in low if r["T"] == T]) for T in TARGETS},
            "all_by_season": {T: metrics([r for r in sr if r["T"] == T]) for T in TARGETS},
            "by_band": {b: metrics([r for r in sr if band(r["share"]) == b]) for b, _, _ in BANDS},
        }
    ok = {}
    for side, d in res["sides"].items():
        lo, al = d["primary_low_share_pooled"], d["all_pooled"]
        ok[side] = bool(lo["m1"]["mae"] < lo["m0"]["mae"] and al["m1"]["mae"] <= 1.01 * al["m0"]["mae"])
    res["passes"] = ok
    res["decision"] = ("M1: the plan scales the floor by the MLB share" if all(ok.values())
                       else "M0: the plan keeps Marcel's floor and lists Triple-A players on the 26-man for Kyle")
    Path(args.json).parent.mkdir(parents=True, exist_ok=True)
    Path(args.json).write_text(json.dumps(res, indent=2))
    for side, d in res["sides"].items():
        lo, al = d["primary_low_share_pooled"], d["all_pooled"]
        print(f"{side}: share<0.5 n={lo['n']} MAE M0 {lo['m0']['mae']} M1 {lo['m1']['mae']} | "
              f"all n={al['n']} MAE M0 {al['m0']['mae']} M1 {al['m1']['mae']}")
    print(res["decision"])
    print(args.json)


if __name__ == "__main__":
    main()
