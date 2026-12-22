"""Playing-time model v1 against Marcel (M0) and Marcel with the share-scaled floor (M1), one, two and three seasons
ahead, as pre-registered in studies/PREREG-playing-time-v1.md (committed before this file was written).

Inputs (the policy-gated client, summary and daily kinds): MLB and Triple-A season lines 2009-2026 (Mexican League
rows left out), the 30 clubs' 40-man rosters on each regular season's last day and on Dec 1, MLB transactions.

Run: .venv/bin/python studies/playing_time_v1.py [--json out.json] [--write-model]
(`--write-model` refits what the decisions adopted on every season through 2026 into mlb/models/pt-v1.json.)
Needs the `fit` extra (scikit-learn) for the boosted-trees arm.
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from fa_mlb import lines as L, project as P, pt as PT, scoring, value as V  # noqa: E402
from fa_mlb.http import PoliteClient  # noqa: E402

FIRST_ASOF, LAST_TARGET = 2011, 2026
TEST_TARGETS = (2025, 2026)
BUILD_MAX_TARGET = 2024
ARMS = ("M2a", "M2b")
BOOT = 1000
SEED = 2027


@dataclass
class Row:
    pid: int
    name: str
    A: int
    side: str
    f: dict[str, float]
    m0: float  # Marcel's h = 1 time
    m1: float  # share-scaled floor
    age: float | None = None  # the projection's age, pace and role, for value.py's rule
    pa_per_g: float = 4.0
    ip_per_gs: float = 0.0
    start_share: float = 0.0
    rule0: dict[int, float] = field(default_factory=dict)  # value.py's rule on M0's time, h = 2, 3
    rule1: dict[int, float] = field(default_factory=dict)  # ... on M1's
    ppo: dict[int, float] = field(default_factory=dict)  # projected points per opportunity (QS out), by h
    y: dict[int, float] = field(default_factory=dict)  # actual MLB PA / outs in A+h
    pts: dict[int, float] = field(default_factory=dict)  # actual MLB points (QS out) in A+h


def usable(A: int) -> bool:
    return A >= FIRST_ASOF and A not in PT.BAD_ASOF


def rule_future(pr, side: str, pt1: float, h: int) -> float:
    """value.py's `season_lines` time for the season h-1 after the projection's, from h = 1 time `pt1` (`pr`: a
    projection or a Row, anything with age, pa_per_g, ip_per_gs and start_share)."""
    k = h - 1
    age = pr.age + k if pr.age is not None else None
    if side == "H":
        g0 = pt1 / pr.pa_per_g
        g = (g0 + V.FULL["H"]) / 2 if k == 1 else V.FULL["H"]
        return min(g, 162) * V.availability(age, False) * pr.pa_per_g
    full = V.FULL["SP"] * 3 * pr.ip_per_gs if pr.start_share >= 0.5 else V.FULL["RP"] * P.RELIEF_OUTS
    return ((pt1 + full) / 2 if k == 1 else full) * V.availability(age, True)


def aged_ppo(pr, side: str, k: int, rs) -> float:
    """Points per opportunity k seasons after the projection's, rates aged as value.py ages them (QS out)."""
    if k == 0:
        return PT.points_per_opp(pr, side, rs, qs=False)
    age = pr.age + k if pr.age is not None else None
    if side == "H":
        h = P.hitter_line(V._aged(pr.hit_rates, pr.age, age), 1.0)
        return rs.score(h)
    p = P.pitcher_line(V._aged(pr.pit_rates, pr.age, age), 1.0, pr.start_share, pr.ip_per_gs)
    p.pop("p_qs", None)
    return rs.score(p)


def actual(lines, T: int, pid: int, side: str, rs) -> tuple[float, float]:
    ln = lines.get((T, "MLB"), {}).get(pid)
    if ln is None:
        return 0.0, 0.0
    if side == "H":
        return ln.pa, (rs.score(P._hit_counts(ln)) if ln.pa > 0 else 0.0)
    if ln.outs <= 0:
        return 0.0, 0.0
    p = P._pit_counts(ln)
    p.pop("p_qs", None)
    return ln.outs, rs.score(p)


def build_rows(client, lines, ppl, rs, A: int) -> list[Row]:
    projs = P.project_all(lines, ppl, A + 1, pitcher_model=None)
    asof = PT.load_asof(client, A)
    qmean = PT.quality_means(projs, lines, A, rs)
    out = []
    for pid, pr in projs.items():
        for side in PT.SIDES:
            if not (pr.hitter if side == "H" else pr.pitcher):
                continue
            r = Row(pid, pr.name, A, side, PT.features(pr, side, lines, asof, qmean, rs), PT.marcel(pr, side),
                    PT.marcel_share(pr, side, lines), pr.age, pr.pa_per_g, pr.ip_per_gs, pr.start_share)
            for h in PT.HORIZONS:
                T = A + h
                r.ppo[h] = aged_ppo(pr, side, h - 1, rs)
                if h > 1:
                    r.rule0[h] = rule_future(pr, side, r.m0, h)
                    r.rule1[h] = rule_future(pr, side, r.m1, h)
                if T <= LAST_TARGET and T != 2020:
                    r.y[h], r.pts[h] = actual(lines, T, pid, side, rs)
            out.append(r)
    return out


def rmse(a, b) -> float:
    a, b = np.asarray(a, float), np.asarray(b, float)
    return float(np.sqrt(np.mean((a - b) ** 2))) if len(a) else float("nan")


def mae(a, b) -> float:
    a, b = np.asarray(a, float), np.asarray(b, float)
    return float(np.mean(np.abs(a - b))) if len(a) else float("nan")


def split(rows: list[Row], side: str, h: int) -> tuple[list[Row], list[Row]]:
    sel = [r for r in rows if r.side == side and h in r.y and usable(r.A)]
    build = [r for r in sel if r.A + h <= BUILD_MAX_TARGET]
    test = [r for r in sel if r.A + h in TEST_TARGETS]
    return build, test


def cv(build: list[Row], side: str, h: int) -> dict:
    """Leave-one-as-of-season-out RMSE of each arm over the build seasons."""
    X, y = PT.matrix([r.f for r in build], side), np.array([r.y[h] for r in build])
    As = np.array([r.A for r in build])
    out = {}
    for arm in ARMS:
        pred = np.zeros(len(build))
        for A in sorted(set(As)):
            tr, te = As != A, As == A
            m = PT.fit_arm(arm, X[tr], y[tr], side)
            pred[te] = PT.predict(m, X[te], side)
        out[arm] = {"rmse": round(rmse(pred, y), 2), "mae": round(mae(pred, y), 2)}
    return out


def metrics(preds: dict[str, np.ndarray], y, ppo, pts) -> dict:
    out = {"n": int(len(y))}
    for m, p in preds.items():
        pp = p * ppo
        out[m] = {"rmse": round(rmse(p, y), 2), "mae": round(mae(p, y), 2), "bias": round(float(np.mean(p - y)), 2),
                  "pts_rmse": round(rmse(pp, pts), 2), "pts_mae": round(mae(pp, pts), 2)}
    return out


def groups(rows: list[Row], preds, h: int, side: str) -> dict:
    y = np.array([r.y[h] for r in rows])
    ppo = np.array([r.ppo[h] for r in rows])
    pts = np.array([r.pts[h] for r in rows])
    sh = np.array([r.f["share"] for r in rows])
    reg_floor = 400 if side == "H" else 300
    m0 = np.array([r.f["m0"] for r in rows])
    masks = {"share=0": sh == 0, "share<0.5": (sh > 0) & (sh < 0.5), "0.5<=share<1": (sh >= 0.5) & (sh < 1),
             "share=1": sh == 1, "regulars": m0 >= reg_floor, "played_target": y > 0}
    out = {}
    for g, mk in masks.items():
        out[g] = metrics({m: p[mk] for m, p in preds.items()}, y[mk], ppo[mk], pts[mk])
    for T in TEST_TARGETS:
        mk = np.array([r.A + h == T for r in rows])
        out[f"target_{T}"] = metrics({m: p[mk] for m, p in preds.items()}, y[mk], ppo[mk], pts[mk])
    return out


def bootstrap(rows: list[Row], preds, h: int, cand: str, others: list[str]) -> dict:
    """90% intervals of RMSE(cand) - RMSE(other), resampling players (both test seasons of a player together)."""
    y = np.array([r.y[h] for r in rows])
    ppo = np.array([r.ppo[h] for r in rows])
    pts = np.array([r.pts[h] for r in rows])
    ids = np.array([r.pid for r in rows])
    uniq = np.unique(ids)
    idx = {u: np.where(ids == u)[0] for u in uniq}
    rng = np.random.default_rng(SEED)
    diffs = {o: {"pt": [], "pts": []} for o in others}
    for _ in range(BOOT):
        pick = rng.choice(uniq, size=len(uniq), replace=True)
        sel = np.concatenate([idx[u] for u in pick])
        for o in others:
            diffs[o]["pt"].append(rmse(preds[cand][sel], y[sel]) - rmse(preds[o][sel], y[sel]))
            diffs[o]["pts"].append(rmse(preds[cand][sel] * ppo[sel], pts[sel]) -
                                   rmse(preds[o][sel] * ppo[sel], pts[sel]))
    return {o: {k: [round(float(np.percentile(v, 5)), 2), round(float(np.percentile(v, 95)), 2)]
                for k, v in d.items()} for o, d in diffs.items()}


def run(client: PoliteClient) -> tuple[dict, list[Row]]:
    rs = scoring.variant(scoring.load_ruleset(), "rule")
    lines, ppl = L.load(client, list(range(FIRST_ASOF - 2, LAST_TARGET + 1)), (1, 11), affiliated_only=True)
    rows: list[Row] = []
    for A in range(FIRST_ASOF, LAST_TARGET):
        if usable(A):
            rows += build_rows(client, lines, ppl, rs, A)
            print(f"as of {A}: {sum(1 for r in rows if r.A == A)} rows", flush=True)
    res: dict = {"prereg": "studies/PREREG-playing-time-v1.md", "run": date.today().isoformat(), "sides": {}}
    decisions: dict = {"H": {}, "P": {}}
    for side in PT.SIDES:
        res["sides"][side] = {}
        for h in PT.HORIZONS:
            build, test = split(rows, side, h)
            c = cv(build, side, h)
            arm = min(ARMS, key=lambda a: c[a]["rmse"])
            Xb, yb = PT.matrix([r.f for r in build], side), np.array([r.y[h] for r in build])
            fit = PT.fit_arm(arm, Xb, yb, side)
            Xt = PT.matrix([r.f for r in test], side)
            y = np.array([r.y[h] for r in test])
            preds = {"M2": PT.predict(fit, Xt, side), "oracle": y.copy()}
            if h == 1:
                preds["M0"] = np.array([r.m0 for r in test])
                preds["M1"] = np.array([r.m1 for r in test])
            else:
                preds["M0"] = np.array([r.rule0[h] for r in test])
                preds["M1"] = np.array([r.rule1[h] for r in test])
            ppo = np.array([r.ppo[h] for r in test])
            pts = np.array([r.pts[h] for r in test])
            out = {"arm": arm, "cv": c, "build_asof": sorted({r.A for r in build}), "n_build": len(build),
                   "test_asof": sorted({r.A for r in test}), "all": metrics(preds, y, ppo, pts),
                   "groups": groups(test, preds, h, side),
                   "bootstrap": bootstrap(test, preds, h, "M2", ["M0", "M1"])}
            if h == 1:
                played = y > 0
                out["v0_population_pts_rmse"] = {m: round(rmse(p[played] * ppo[played], pts[played]), 2)
                                                 for m, p in preds.items()}
            res["sides"][side][str(h)] = out
            a = out["all"]
            print(f"{side} h={h} arm {arm} (cv {c}) n={a['n']}: " + "  ".join(
                f"{m} {a[m]['rmse']:.1f}/{a[m]['pts_rmse']:.1f}" for m in ("M0", "M1", "M2", "oracle")), flush=True)
        # Decision 1 (h = 1)
        a = res["sides"][side]["1"]["all"]

        def beats(x, ys):
            return all(a[x]["rmse"] < a[o]["rmse"] and a[x]["pts_rmse"] < a[o]["pts_rmse"] for o in ys)

        d1 = "M2" if beats("M2", ["M0", "M1"]) else ("M1" if beats("M1", ["M0"]) else "M0")
        decisions[side]["1"] = d1
        # Decision 2 (h = 2, 3): against the rule on M0 and the rule on what decision 1 picked
        for h in (2, 3):
            build, test = split(rows, side, h)
            y = np.array([r.y[h] for r in test])
            ppo = np.array([r.ppo[h] for r in test])
            pts = np.array([r.pts[h] for r in test])
            o = res["sides"][side][str(h)]
            if d1 == "M2":
                fit1 = PT.fit_arm(res["sides"][side]["1"]["arm"], *_xy(build_h1_rows(rows, side), side, 1), side)
                base = PT.predict(fit1, PT.matrix([r.f for r in test], side), side)
                rd = np.array([rule_future(r, side, b, h) for r, b in zip(test, base)])
            elif d1 == "M1":
                rd = np.array([r.rule1[h] for r in test])
            else:
                rd = np.array([r.rule0[h] for r in test])
            o["rule_on_decision1"] = {"rmse": round(rmse(rd, y), 2), "pts_rmse": round(rmse(rd * ppo, pts), 2)}
            m2 = o["all"]["M2"]
            ok = all(m2["rmse"] < b["rmse"] and m2["pts_rmse"] < b["pts_rmse"]
                     for b in (o["all"]["M0"], o["rule_on_decision1"]))
            decisions[side][str(h)] = "M2" if ok else "rule"
    res["decisions"] = decisions
    print("decisions:", decisions)
    return res, rows


def build_h1_rows(rows: list[Row], side: str) -> list[Row]:
    return split(rows, side, 1)[0]


def _xy(rs: list[Row], side: str, h: int):
    return PT.matrix([r.f for r in rs], side), np.array([r.y[h] for r in rs])


def write_model(rows: list[Row], res: dict, path: Path) -> dict:
    """Decision 4: refit what was adopted on every usable season with a target through 2026."""
    dec = res["decisions"]
    fits: dict = {"H": {}, "P": {}}
    seasons: dict = {"H": {}, "P": {}}
    for side in PT.SIDES:
        for h in PT.HORIZONS:
            if dec[side][str(h)] != "M2":
                continue
            sel = [r for r in rows if r.side == side and h in r.y and usable(r.A)]
            X, y = _xy(sel, side, h)
            fits[side][str(h)] = PT.fit_arm(res["sides"][side][str(h)]["arm"], X, y, side)
            seasons[side][str(h)] = sorted({r.A for r in sel})
    body = {"version": PT.VERSION, "fitted": date.today().isoformat(), "prereg": res["prereg"],
            "study": f"studies/results/playing-time-v1-{res['run']}.json", "features": PT.FEATURES,
            "decisions": {s: {h: ("M2" if v == "M2" else ("M1" if v == "M1" else "M0")) if h == "1" else
                              ("M2" if v == "M2" else "rule") for h, v in d.items()} for s, d in dec.items()},
            "asof_seasons": seasons, "fits": fits, "libraries": PT.library_versions()}
    body["checksum"] = PT.checksum(body)
    path.parent.mkdir(parents=True, exist_ok=True)
    from fa_mlb.http import write_atomic

    write_atomic(path, json.dumps(body, separators=(",", ":")))
    return body


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json")
    ap.add_argument("--write-model", action="store_true")
    args = ap.parse_args()
    client = PoliteClient()
    res, rows = run(client)
    out = Path(args.json) if args.json else Path(__file__).parent / "results" / f"playing-time-v1-{res['run']}.json"
    out.write_text(json.dumps(res, indent=1))
    print("results:", out)
    if args.write_model:
        body = write_model(rows, res, PT.MODEL_PATH)
        print("model:", PT.MODEL_PATH, body["checksum"], body["decisions"])


if __name__ == "__main__":
    main()
