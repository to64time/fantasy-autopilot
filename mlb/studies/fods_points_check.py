"""Does the league's ruleset, fed MLB's 2026 lines, reproduce FODS's own 2026 points?

Descriptive check, no fitting. Inputs: the AAA roster read (FODS's `fpts_2026` for 999 players) and MLB's 2026
season summaries (hitting, pitching, fielding, catching). Hitters are compared two ways, with and without the
fielding rules (assists, outfield assists, errors, double plays, passed balls), because the first look at
Gwinnett's players suggested FODS's 2026 totals leave some fielding out. Pitchers are compared on everything but
quality starts, which no MLB summary has: FODS minus the rest must be 7 x a whole number of quality starts between
0 and the starts made, and that implied count is printed.

Run: .venv/bin/python studies/fods_points_check.py [rosters.json]
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from fa_mlb import fods, idmaps, lines as L, scoring  # noqa: E402
from fa_mlb.http import PoliteClient  # noqa: E402

FIELD = ("f_a", "f_ofa", "f_e", "f_dp", "f_tp", "f_pb")


def main(path=None):
    c = PoliteClient()
    rs = scoring.load_ruleset()
    players, _, meta = fods.load_rosters(path)
    people, _ = idmaps.stats_people(c, [2024, 2025, 2026])
    cw = fods.link_mlbam(players, people)
    print(f"FODS players {len(players)}; linked {sum(1 for p in players if p.mlbam_id)}; "
          f"conflicts {len(cw.conflicts)}; unmatched {len(cw.unmatched)}")
    data, _ = L.load(c, [2026], (1,))
    mlb = data[(2026, "MLB")]
    w = rs.weights()
    h_rows, p_rows = [], []
    for p in players:
        if p.fpts_2026 is None or not p.mlbam_id or p.mlbam_id not in mlb:
            continue
        ln = mlb[p.mlbam_id]
        bat = rs.score(ln.bat)
        fld = sum(ln.fld.get(k, 0) * w.get(k, 0) for k in FIELD)
        pit = rs.score(ln.pit)
        if p.is_pitcher:
            if ln.pit.get("p_outs", 0) > 0:
                p_rows.append((p, ln, pit))
        elif ln.bat.get("b_pa", 0) > 0 and not ln.pit.get("p_outs"):
            h_rows.append((p, ln, bat, fld))

    f = np.array([p.fpts_2026 for p, *_ in h_rows])
    b = np.array([r[2] for r in h_rows])
    bf = b + np.array([r[3] for r in h_rows])
    for label, est in (("batting only", b), ("batting + fielding rules", bf)):
        d = f - est
        ok = np.abs(d) <= np.maximum(5, 0.05 * np.abs(f))
        print(f"hitters ({len(f)}), {label}: median diff {np.median(d):+.1f}, mean |diff| {np.mean(np.abs(d)):.1f}, "
              f"within 5% or 5 pts {ok.mean():.0%}")
    # Which fielding parts FODS appears to count: least squares on the hitters FODS and batting agree on within 60.
    X = np.array([[ln.fld.get("f_a", 0) - ln.fld.get("f_ofa", 0), ln.fld.get("f_ofa", 0), ln.fld.get("f_e", 0),
                   ln.fld.get("f_dp", 0), ln.fld.get("f_pb", 0), ln.bat.get("b_ibb", 0)] for _, ln, *_ in h_rows])
    keep = np.abs(f - b) < 60
    coef = np.linalg.lstsq(X[keep], (f - b)[keep], rcond=None)[0]
    print("  implied points per: infield/catcher assist %.3f, OF assist %.3f, error %.3f, DP %.3f, PB %.3f, IBB %.3f"
          % tuple(coef), f"(rules: 0.2, 1, -1, 0.2, -0.5, 0.5); n={keep.sum()}")
    big = sorted(h_rows, key=lambda r: -abs(r[0].fpts_2026 - r[2]))[:8]
    print("  largest gaps (FODS vs batting):", "; ".join(f"{p.name} {p.fpts_2026} vs {bt:.1f}" for p, _, bt, _ in big))

    qs_ok, rel = 0, []
    for p, ln, pit in p_rows:
        gs = ln.pit.get("p_gs", 0)
        q = (p.fpts_2026 - pit) / 7
        if gs == 0:
            rel.append(p.fpts_2026 - pit)
        elif -0.5 <= q <= gs + 0.5:
            qs_ok += 1
    starters = [r for r in p_rows if r[1].pit.get("p_gs", 0) > 0]
    print(f"pitchers {len(p_rows)}: relievers with no start ({len(rel)}): median diff {np.median(rel):+.1f}, "
          f"within 5 pts {np.mean(np.abs(rel) <= 5):.0%}; starters ({len(starters)}): implied QS between 0 and "
          f"starts for {qs_ok / max(1, len(starters)):.0%}")
    return h_rows, p_rows


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else None)
