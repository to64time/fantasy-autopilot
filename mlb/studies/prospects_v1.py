"""Prospect values v1: does a minor-league season (level, age, points rate) rank future MLB value better than level and
age alone, and what is a draft pick worth? As pre-registered in studies/PREREG-prospects-v1.md and its addendum
(both committed before this file was first run).

Run: .venv/bin/python studies/prospects_v1.py [--json out.json]
     (about 300 summary requests the first time: MLB 2008-2025, four minor levels 2010-2016, drafts 2008-2016, player
      lists 2008-2019; then cached)
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from datetime import date
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from fa_mlb import idmaps, lines as L, project as P, prospects as X, report, scoring  # noqa: E402
from fa_mlb.http import PoliteClient  # noqa: E402

TRAIN, TEST = range(2010, 2015), range(2015, 2017)
DRAFTS = range(2008, 2017)


def run_values(client: PoliteClient):
    """The 2027 replacement rates and $ per point the player values use (rule reading)."""
    s = 2027
    data, ppl = L.load(client, [s - 3, s - 2, s - 1], (1, 11))
    proj = P.project_all(data, ppl, s, pitcher_model=None)
    people, _ = idmaps.stats_people(client, [s - 3, s - 2, s - 1])
    return report.compute(client, s, "rule", None, projections=proj, people=people)


def level_summary(rows: list[X.Row]) -> dict:
    out = {}
    for role in ("H", "P"):
        for lvl in X.MINOR_LEVELS:
            v = np.array([r.v for r in rows if r.role == role and r.level == lvl])
            if len(v):
                out[f"{role} {lvl}"] = {"n": len(v), "mean_v_m": round(float(v.mean()) / 1e6, 3),
                                        "share_with_value": round(float((v > 0).mean()), 4),
                                        "share_over_10m": round(float((v > 10e6).mean()), 4)}
    return out


def curve_table(curve: X.Curve) -> list[dict]:
    rows = []
    for lo, hi in X.BUCKETS:
        b = X.bucket(lo)
        row = {"bucket": b, **{f"all_{k}": round(v / 1e6, 3) if k == "mean" else (round(v, 3) if isinstance(v, float)
                                                                                      else v)
                               for k, v in curve.buckets.get(b, {}).items()}}
        for kind in ("HS", "college"):
            c = curve.cells.get((b, kind))
            if c:
                row[kind] = {"n": c["n"], "mean_m": round(c["mean"] / 1e6, 3), "shrunk_m": round(c["shrunk"] / 1e6, 3),
                             "hit": round(c["hit"], 3)}
        rows.append(row)
    return rows


def results_path(given: str | None, overwrite: bool = False, today: date | None = None,
                 folder: Path | None = None) -> str:
    """Where a run's results go: the path given, else a file named for today. A file already there is never replaced
    without `--overwrite`: a study's recorded run stays as it was."""
    p = Path(given) if given else (folder or Path(__file__).parent / "results") / (
        f"prospects-v1-{(today or date.today()).isoformat()}.json")
    if p.exists() and not overwrite:
        raise SystemExit(f"{p} is already there; pass --json with another name, or --overwrite")
    return str(p)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", help="default: results/prospects-v1-<today>.json")
    ap.add_argument("--overwrite", action="store_true", help="replace a results file that is already there")
    args = ap.parse_args()
    # The default was the pre-registered run's own file name, so a rerun replaced its results (audit R-32).
    args.json = results_path(args.json, args.overwrite)
    client = PoliteClient()
    run = run_values(client)
    rs = scoring.variant(scoring.load_ruleset(), "rule")
    per_par = run.price["per_par"]
    h = X.load_history(client, range(2008, 2026), range(2010, 2017))
    usage = X.mlb_usage(h.mlb)
    vals = X.mlb_values(h.mlb, X.Valuer(rs, run.repl, per_par, qs=True))
    vals_noqs = X.mlb_values(h.mlb, X.Valuer(rs, run.repl, per_par, qs=False))

    rows = X.history_rows(h, usage, rs, range(2010, 2017), vals, vals_noqs)
    train = [r for r in rows if r.season in TRAIN]
    test = [r for r in rows if r.season in TEST]
    q1 = X.evaluate(train, test, "v")
    q1_noqs = X.evaluate(train, test, "v_noqs")

    picks = X.history_picks(client, DRAFTS, vals, vals_noqs)
    signed = [p for p in picks if p.signed]
    curve = X.draft_curve(picks, "v")
    curve_noqs = X.draft_curve(picks, "v_noqs")

    # The best outcomes, as a sanity check that V reads like baseball.
    best_rows = sorted(test, key=lambda r: -r.v)[:10]
    best_picks = sorted(signed, key=lambda p: -p.v)[:10]
    by_year = defaultdict(lambda: [0, 0])
    for p in picks:
        by_year[p.year][0] += 1
        by_year[p.year][1] += int(p.signed)

    out = {
        "prereg": ["studies/PREREG-prospects-v1.md", "studies/PREREG-prospects-v1-addendum.md"],
        "price_per_par": round(per_par), "replacement": {k: round(v, 4) for k, v in run.repl.rate.items()},
        "q1": {"reading": "with expected quality starts (addendum)", "train": [min(TRAIN), max(TRAIN)],
               "test": [min(TEST), max(TEST)], **q1},
        "q1_first_reading_no_qs": q1_noqs,
        "rows": {"train": len(train), "test": len(test), "by_level": level_summary(rows)},
        "q2": {"picks": len(picks), "signed": len(signed), "by_year": {y: {"picks": a, "signed": b}
                                                                         for y, (a, b) in sorted(by_year.items())},
               "curve": curve_table(curve), "curve_first_reading_no_qs": curve_table(curve_noqs)},
        "check_best_test_rows": [{"name": h.names.get(r.mlbam_id), "season": r.season, "level": r.level,
                                  "role": r.role, "age": r.age, "v_m": round(r.v / 1e6, 2)} for r in best_rows],
        "check_best_picks": [{"name": p.name, "year": p.year, "pick": p.number, "kind": p.kind,
                              "v_m": round(p.v / 1e6, 2)} for p in best_picks],
    }
    Path(args.json).write_text(json.dumps(out, indent=2))
    print(json.dumps({k: out[k] for k in ("q1", "rows")}, indent=2))
    for r in out["q2"]["curve"]:
        print(r)
    print("best rows", out["check_best_test_rows"][:5])
    print("best picks", out["check_best_picks"][:5])


if __name__ == "__main__":
    main()
