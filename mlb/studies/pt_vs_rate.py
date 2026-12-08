"""Phase 1 evidence: how much of a projection's error is playing time, and how much is the rate (talent + luck)?

Descriptive, not a model study: nothing is selected or tuned on these seasons, so it needs no pre-registration.
Inputs are 14 summary requests (MLB season lines 2019-2025, hitting and pitching) through the policy-gated client.

Projection: a Marcel-style baseline (the floor every public system beats):
  rates    hitters 5/4/3 weights over the last 3 seasons, 1,200 PA of league average added; pitchers 3/2/1 and
           300 outs of league average (Tango never published the pitchers' amount; not tuned here);
           age +0.6%/yr under 29, -0.3%/yr over (inverse for strikeouts by hitters)
  playing  PA = 0.5 PA(t-1) + 0.1 PA(t-2) + 200; outs = 3 x (0.5 IP(t-1) + 0.1 IP(t-2) + 25, or 60 for a starter)
  2020 counts are scaled by 162/60 in playing-time inputs.

Decomposition, exact for each player and stat (V = PA or outs, r = stat per V, p projected, a actual):
  C_p - C_a = (V_p - V_a)(r_p + r_a)/2  +  (r_p - r_a)(V_p + V_a)/2
              \\-------- playing time -------/   \\------------ rate -----------/
A player who did not play (V_a = 0) has all his error in playing time. Shares are of the summed squares; the
cross term is reported so the shares are not over-read. Also reported: the error left if one part were perfect
(oracle playing time: V_p = V_a; oracle rate: r_p = r_a). The oracle rate includes removing luck, which no model
can do, so "perfect rate" overstates what better talent estimation could ever buy.

Run: .venv/bin/python studies/pt_vs_rate.py
"""

from __future__ import annotations

import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from fa_mlb import statsapi  # noqa: E402
from fa_mlb.http import PoliteClient  # noqa: E402

TARGETS = [2022, 2023, 2024, 2025]
SCALE = {2020: 162 / 60}

HIT = ["1b", "2b", "3b", "hr", "r", "rbi", "bb", "so", "sb", "cs"]
HIT_PTS = {"1b": 1, "2b": 2, "3b": 3, "hr": 4, "r": 1, "rbi": 1, "bb": 1, "sb": 2, "cs": -1, "so": -0.5}
PIT = ["so", "bb", "h", "hr", "er", "w", "sv"]
PIT_PTS = {"_outs": 1, "so": 1, "bb": -1, "h": -1, "er": -2, "w": 5, "sv": 5}


def hitting(client, season):
    out = {}
    for s in statsapi.season_stats(client, "hitting", 1, season):
        st = s["stat"]
        h, d, t, hr = st.get("hits", 0), st.get("doubles", 0), st.get("triples", 0), st.get("homeRuns", 0)
        out[s["player"]["id"]] = {
            "v": st.get("plateAppearances", 0), "age": st.get("age"),
            "1b": h - d - t - hr, "2b": d, "3b": t, "hr": hr, "r": st.get("runs", 0), "rbi": st.get("rbi", 0),
            "bb": st.get("baseOnBalls", 0) + st.get("hitByPitch", 0), "so": st.get("strikeOuts", 0),
            "sb": st.get("stolenBases", 0), "cs": st.get("caughtStealing", 0),
        }
    return out


def pitching(client, season):
    out = {}
    for s in statsapi.season_stats(client, "pitching", 1, season):
        st = s["stat"]
        g = st.get("gamesPitched", st.get("gamesPlayed", 0)) or 0
        out[s["player"]["id"]] = {
            "v": st.get("outs", 0), "age": st.get("age"), "gs": st.get("gamesStarted", 0), "g": g,
            "so": st.get("strikeOuts", 0), "bb": st.get("baseOnBalls", 0) + st.get("hitByPitch", 0),
            "h": st.get("hits", 0), "hr": st.get("homeRuns", 0), "er": st.get("earnedRuns", 0),
            "w": st.get("wins", 0), "sv": st.get("saves", 0),
        }
    return out


def league_rates(season_lines, comps):
    tot_v = sum(x["v"] for x in season_lines.values())
    return {c: sum(x[c] for x in season_lines.values()) / tot_v for c in comps}


def age_mult(age, comp, hitter):
    if age is None:
        return 1.0
    adj = 0.006 * (29 - age) if age < 29 else -0.003 * (age - 29)
    if hitter and comp == "so":
        adj = -adj
    return 1.0 + adj


def project(lines, target, comps, weights, reg_v, hitter):
    prev = [lines.get(target - k, {}) for k in (1, 2, 3)]
    lg = league_rates(lines[target - 1], comps)
    out = {}
    for pid, last in prev[0].items():
        num = {c: 0.0 for c in comps}
        den = 0.0
        for w, season_lines in zip(weights, prev):
            x = season_lines.get(pid)
            if not x:
                continue
            den += w * x["v"]
            for c in comps:
                num[c] += w * x[c]
        age = (last.get("age") or 0) + 1 if last.get("age") else None
        rates = {c: (num[c] + reg_v * lg[c]) / (den + reg_v) * age_mult(age, c, hitter) for c in comps}
        v1 = last["v"] * SCALE.get(target - 1, 1)
        x2 = prev[1].get(pid)
        v2 = x2["v"] * SCALE.get(target - 2, 1) if x2 else 0
        if hitter:
            v = 0.5 * v1 + 0.1 * v2 + 200
        else:
            starter = last["g"] and last["gs"] / last["g"] >= 0.5
            v = 3 * (0.5 * v1 / 3 + 0.1 * v2 / 3 + (60 if starter else 25))
        out[pid] = {"v": v, "rates": rates, "v_prev": last["v"]}
    return out


def decompose(rows, comps, pts):
    """rows: (proj, actual or None). Returns per-stat shares and oracle RMSEs, plus the points composite."""
    res = {}
    keys = list(comps) + ["points"]
    for key in keys:
        e_pt, e_rate, err, err_opt, err_ort = [], [], [], [], []
        for p, a in rows:
            vp = p["v"]
            if key == "points":
                rp = sum(w * (p["v"] if c == "_outs" else p["v"] * p["rates"][c]) for c, w in pts.items()) / vp
            else:
                rp = p["rates"][key]
            va = a["v"] if a else 0
            if va > 0:
                ra = (sum(w * (a["v"] if c == "_outs" else a[c]) for c, w in pts.items()) / va
                      if key == "points" else a[key] / va)
            else:
                ra = rp
            cp, ca = vp * rp, va * ra
            e_pt.append((vp - va) * (rp + ra) / 2)
            e_rate.append((rp - ra) * (vp + va) / 2)
            err.append(cp - ca)
            err_opt.append(va * rp - ca)  # oracle playing time
            err_ort.append(vp * ra - ca)  # oracle rate
        e_pt, e_rate, err = map(np.asarray, (e_pt, e_rate, err))
        ss = float((err ** 2).sum())
        res[key] = {
            "pt_share": float((e_pt ** 2).sum()) / ss,
            "rate_share": float((e_rate ** 2).sum()) / ss,
            "cross": float(2 * (e_pt * e_rate).sum()) / ss,
            "rmse": float(np.sqrt(ss / len(err))),
            "rmse_oracle_pt": float(np.sqrt((np.asarray(err_opt) ** 2).mean())),
            "rmse_oracle_rate": float(np.sqrt((np.asarray(err_ort) ** 2).mean())),
        }
    return res


def run(client):
    hit = {y: hitting(client, y) for y in range(2019, 2026)}
    pit = {y: pitching(client, y) for y in range(2019, 2026)}
    report = {}
    for label, lines, comps, weights, reg, hitter, pts, pops in [
        ("hitters", hit, HIT, (5, 4, 3), 1200, True, HIT_PTS,
         {"PA(t-1) >= 100": lambda p: p["v_prev"] >= 100, "PA(t-1) >= 400": lambda p: p["v_prev"] >= 400}),
        ("pitchers", pit, PIT, (3, 2, 1), 300, False, PIT_PTS,
         {"IP(t-1) >= 20": lambda p: p["v_prev"] >= 60, "IP(t-1) >= 100": lambda p: p["v_prev"] >= 300}),
    ]:
        for pop_name, keep in pops.items():
            rows = []
            for t in TARGETS:
                proj = project(lines, t, comps, weights, reg, hitter)
                for pid, p in proj.items():
                    if keep(p):
                        rows.append((p, lines[t].get(pid)))
            n_zero = sum(1 for _, a in rows if not a or a["v"] == 0)
            report[(label, pop_name)] = (len(rows), n_zero, decompose(rows, comps, pts))
    return report


def main():
    report = run(PoliteClient())
    for (label, pop), (n, n_zero, res) in report.items():
        print(f"\n{label}, {pop}: {n} player-seasons over {TARGETS[0]}-{TARGETS[-1]} ({n_zero} did not play)")
        print(f"  {'stat':<8}{'PT share':>10}{'rate share':>12}{'cross':>8}{'RMSE':>9}{'if PT exact':>13}"
              f"{'if rate exact':>15}")
        for k, r in res.items():
            print(f"  {k:<8}{r['pt_share']:>10.0%}{r['rate_share']:>12.0%}{r['cross']:>8.0%}{r['rmse']:>9.1f}"
                  f"{r['rmse_oracle_pt']:>13.1f}{r['rmse_oracle_rate']:>15.1f}")


if __name__ == "__main__":
    main()
