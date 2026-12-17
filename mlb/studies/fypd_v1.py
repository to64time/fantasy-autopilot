"""FYPD values v1: is a 2017-2019 pick's MLB value ranked better by the pick his signing bonus would have bought than by
his own pick, both read on the board's 2008-2016 draft curve? As pre-registered in studies/PREREG-fypd-v1.md
(committed before this file was first run).

Run: .venv/bin/python studies/fypd_v1.py [--json out.json] [--summary values-2027-rule-summary.json]
     (MLB 2008-2026, drafts 2008-2019, player lists 2008-2022: about 150 summary requests the first time, then cached)
Writes studies/results/fypd-v1-<date>.json and, on the first run, mlb/models/fypd-v1.json (the reading the board uses).
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from fa_mlb import fypd as F, prospects as X, scoring  # noqa: E402
from fa_mlb.http import PoliteClient  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json")
    ap.add_argument("--summary", default=str(F.SUMMARY))
    args = ap.parse_args()
    rs = scoring.variant(scoring.load_ruleset(), "rule")
    d = F.load_study(PoliteClient(), rs, args.summary)
    res = F.evaluate(d.rows)
    curve = [{"bucket": X.bucket(lo), **{k: round(d.curve.cells[(X.bucket(lo), k)]["shrunk"] / 1e6, 3)
                                         for k in ("HS", "college") if (X.bucket(lo), k) in d.curve.cells}}
             for lo, _ in X.BUCKETS]
    out = {"study": "fypd-v1", "prereg": "studies/PREREG-fypd-v1.md", "run": date.today().isoformat(),
           "inputs": d.inputs, "curve_picks_signed": sum(1 for p in d.curve_picks if p.signed),
           "test_rows": len(d.rows), "curve_m": curve, **res}
    path = Path(args.json) if args.json else Path(__file__).parent / "results" / f"fypd-v1-{date.today().isoformat()}.json"
    path.write_text(json.dumps(out, indent=1) + "\n")
    p = res["primary"]
    print(f"primary pooled n={p['pooled']['n']}: C0 {p['pooled']['C0']['spearman']:.4f}, C1 {p['pooled']['C1']['spearman']:.4f} "
          f"(gain {res['c1_minus_c0']:+.4f}); C1 >= C0 in {res['years_c1_at_least_c0']} of 3 years -> {res['chosen']}")
    for y in F.TEST_DRAFTS:
        q = p[str(y)]
        print(f"  {y}: n={q['n']} C0 {q['C0']['spearman']:.4f} C1 {q['C1']['spearman']:.4f} "
              f"top10 C0 {q['C0']['top10_share']:.3f} C1 {q['C1']['top10_share']:.3f}")
    print("all signed:", json.dumps(res["all_signed"]["pooled"]))
    if "pipeline_rank" in res:
        print("pipeline rank:", json.dumps(res["pipeline_rank"]))
    print(f"results: {path}")
    if not F.MODEL_FILE.exists():
        F.MODEL_FILE.write_text(json.dumps({"reading": res["chosen"], "study": "studies/PREREG-fypd-v1.md",
                                            "results": str(path.relative_to(F.REPO / "mlb")),
                                            "gain": res["c1_minus_c0"], "years": res["years_c1_at_least_c0"]},
                                           indent=1) + "\n")
        print(f"reading in use: {res['chosen']} ({F.MODEL_FILE})")


if __name__ == "__main__":
    main()
