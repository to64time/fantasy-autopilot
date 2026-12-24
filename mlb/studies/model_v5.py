"""Model v5, batch 2: rest-of-season rates in season, Double-A, spring playing time, as pre-registered in
studies/PREREG-model-v5.md (committed before this file was written).

Batch 1's harness (`model_v4.py`) gives the inputs and the baseline build; every projected season S in 2018-2026
(no 2020) is made from what was known after S-1; test seasons 2023 (unseen in season and for Double-A), 2024, 2025,
2026.

Stage 5 inputs: MLB's by-date hitting rows (regular season, one request a month), the day-line store's pitching
(/mnt/project-files/mlb-pitching/day-lines).

Run: .venv/bin/python studies/model_v5.py [--stages 5,6] [--json out.json] [--no-write]
     (FA_MLB_V5_CACHE: a folder for this study's slow inputs; batch 1's FA_MLB_V4_CACHE is read too)
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import pickle
import sys
from datetime import date, timedelta
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "src"))
sys.path.insert(0, str(HERE))

from fa_mlb import lines as L, project as P, pt as PT, qs as Q, ros as R  # noqa: E402
from fa_mlb.http import PoliteClient  # noqa: E402

import hitter_rates_v1 as HRS  # noqa: E402
import model_v4 as M4  # noqa: E402
import pitcher_rates_v1 as PRS  # noqa: E402
import playing_time_v1 as PTS  # noqa: E402
import values_v2 as VV  # noqa: E402

TESTS = M4.TESTS
SEASONS = M4.SEASONS
CHECKPOINTS = (5, 6, 7, 8, 9)  # the 1st of May .. September
GRID = {"H": np.arange(25, 4001, 25, dtype=float), "SP": np.arange(10, 3001, 10, dtype=float),
        "RP": np.arange(10, 3001, 10, dtype=float)}
CACHE = Path(os.environ.get("FA_MLB_V5_CACHE", "/home/user/v5cache"))
MODEL_DIR = HERE.parent / "models"


def cached(name: str, fn):
    CACHE.mkdir(parents=True, exist_ok=True)
    p = CACHE / f"{name}.pkl"
    if p.exists():
        return pickle.loads(p.read_bytes())
    v = fn()
    p.write_bytes(pickle.dumps(v))
    return v


def rmse(a, b) -> float:
    a, b = np.asarray(a, float), np.asarray(b, float)
    return float(np.sqrt(np.mean((a - b) ** 2))) if len(a) else float("nan")


# ── stage 5: rest of season ──────────────────────────────────────────────────────────────────────────────────────


def preseason_rates(D) -> dict[int, dict[tuple[int, str], tuple[str, float]]]:
    """{S: {(pid, side): (group, p0)}} from B1's projection for S (B0 in the first season: batch 1's aging only moves
    the later seasons)."""
    def make():
        cfg = M4.Cfg("B0")
        prow, hrow = M4.rate_rows(D, cfg)
        out = {}
        for S in SEASONS:
            projs = M4.project_season(D, cfg, S, prow, hrow, Q.QS_V1)
            M4.reset_flags()
            out[S] = {(pid, side): v for pid, pr in projs.items() for side, v in R.preseason(pr, D.rs).items()}
            print(f"  preseason {S}: {len(out[S])} sides", flush=True)
        return out
    return cached("preseason", make)


def month_cuts(client, S: int) -> list[date]:
    start, end = R.season_dates(client, S)
    return [start] + [date(S, m, 1) for m in CHECKPOINTS] + [end + timedelta(days=1)]


def windows(client, D, S: int) -> dict:
    """The season's monthly windows (opening day, May 1, .. Sep 1, the day after the end): hitters' batting points and
    PA from MLB's by-date rows, pitchers' core points and outs from the day lines."""
    def make():
        cuts = month_cuts(client, S)
        hit = [R.hitting_window(client, cuts[i], cuts[i + 1] - timedelta(days=1), D.rs) for i in range(len(cuts) - 1)]
        pit = R.day_line_windows(S, cuts, D.rs)
        return {"cuts": cuts, "H": hit, "P": pit}
    return cached(f"windows_{S}", make)


def ros_rows(client, D) -> dict[str, np.ndarray]:
    pre = preseason_rates(D)
    cols: dict = {k: [] for k in ("S", "cp", "group", "p0", "ypts", "n", "rpts", "rn")}
    for S in SEASONS:
        w = windows(client, D, S)
        for i, cp in enumerate(CHECKPOINTS, start=1):
            for (pid, side), (g, p0) in pre[S].items():
                ws = w[side]
                ypts = sum(ws[j].get(pid, (0.0, 0.0))[0] for j in range(i))
                n = sum(ws[j].get(pid, (0.0, 0.0))[1] for j in range(i))
                rpts = sum(ws[j].get(pid, (0.0, 0.0))[0] for j in range(i, len(ws)))
                rn = sum(ws[j].get(pid, (0.0, 0.0))[1] for j in range(i, len(ws)))
                if rn < 1:
                    continue
                for k, v in (("S", S), ("cp", cp), ("group", g), ("p0", p0), ("ypts", ypts), ("n", n),
                             ("rpts", rpts), ("rn", rn)):
                    cols[k].append(v)
    return {k: np.array(v) for k, v in cols.items()}


def predict(f: dict, k: np.ndarray | float) -> np.ndarray:
    return (f["p0"] * k + f["ypts"]) / (k + f["n"]) * f["rn"]


def fit_k(f: dict, mask: np.ndarray, g: str) -> float:
    m = mask & (f["group"] == g)
    sub = {x: f[x][m] for x in ("p0", "ypts", "n", "rn", "rpts")}
    errs = [rmse(predict(sub, k), sub["rpts"]) for k in GRID[g]]
    return float(GRID[g][int(np.argmin(errs))])


def stage5(client, D) -> dict:
    f = ros_rows(client, D)
    base = f["p0"] * f["rn"]
    ytd = np.where(f["n"] > 0, f["ypts"] / np.maximum(f["n"], 1e-9), f["p0"]) * f["rn"]
    pred = np.full(len(base), np.nan)
    ks: dict = {}
    for S in TESTS:
        train = np.isin(f["S"], [s for s in SEASONS if s < S])
        ks[S] = {g: fit_k(f, train, g) for g in R.GROUPS}
        for g in R.GROUPS:
            m = (f["S"] == S) & (f["group"] == g)
            pred[m] = predict({x: f[x][m] for x in f}, ks[S][g])
    test = np.isin(f["S"], TESTS)

    def block(m):
        return {"n": int(m.sum()), "base": rmse(base[m], f["rpts"][m]), "ros1": rmse(pred[m], f["rpts"][m]),
                "ytd_only": rmse(ytd[m], f["rpts"][m]), "base_bias": float(np.mean(base[m] - f["rpts"][m])),
                "ros1_bias": float(np.mean(pred[m] - f["rpts"][m]))}

    out = {"k_walk_forward": ks, "pooled": block(test),
           "seasons": {S: block(f["S"] == S) for S in TESTS},
           "groups": {g: block(test & (f["group"] == g)) for g in R.GROUPS},
           "checkpoints": {cp: block(test & (f["cp"] == cp)) for cp in CHECKPOINTS},
           "rows_all_seasons": {S: int((f["S"] == S).sum()) for S in SEASONS}}
    wins = [S for S in TESTS if out["seasons"][S]["ros1"] < out["seasons"][S]["base"]]
    worst = {g: out["groups"][g]["ros1"] / out["groups"][g]["base"] - 1 for g in R.GROUPS}
    c1 = out["pooled"]["ros1"] < out["pooled"]["base"]
    c2 = len(wins) >= 3 and 2023 in wins
    c3 = all(v <= 0.02 for v in worst.values())
    out["gate"] = {"pooled_lower": c1, "seasons_won": wins, "seasons_rule": c2, "groups_change": worst,
                   "groups_rule": c3, "pass": bool(c1 and c2 and c3)}
    allm = np.isin(f["S"], SEASONS)
    out["k_all_seasons"] = {g: fit_k(f, allm, g) for g in R.GROUPS}
    out["decision"] = "ROS1 adopted" if out["gate"]["pass"] else "no in-season blend"
    return out


def write_ros(res5: dict, path: Path | None = None) -> Path:
    p = path or MODEL_DIR / "ros-v1.json"
    body = R.to_json(res5["k_all_seasons"], list(SEASONS), {
        "fitted": date.today().isoformat(), "checkpoints": "1st of May-September",
        "test": {"pooled_base": round(res5["pooled"]["base"], 3), "pooled_ros1": round(res5["pooled"]["ros1"], 3)}})
    p.write_text(json.dumps(body, indent=2) + "\n")
    return p


# ── stage 6: Double-A ────────────────────────────────────────────────────────────────────────────────────────────

AA_FIRST = PTS.FIRST_ASOF - 2  # the playing-time rows from A = 2011 read Double-A seasons A-2..A
LATER_TOL = 0.005


class AA:
    """Double-A lines and the union of levels the stage reads."""

    def __init__(self, client, D):
        self.lines, self.ppl = cached("lines_aa", lambda: L.load(client, list(range(AA_FIRST, 2027)), (12,),
                                                                  affiliated_only=True))
        self.U = {**D.lines_aff, **self.lines}
        self.ppl_u = {**self.ppl, **D.ppl_aff}
        self.U_all = {**D.lines_all, **self.lines}
        self.ppl_all = {**self.ppl, **D.ppl_all}


def above_aa(D, pid: int, S: int) -> bool:
    return any(pid in D.lines_aff.get((s, lvl), {}) for s in range(S - 3, S) for lvl in ("MLB", "AAA"))


def pt_rows(client, D, A_: AA, mode: str) -> list:
    def make():
        P.DOUBLE_A = mode
        try:
            out = []
            for A in range(PTS.FIRST_ASOF, PTS.LAST_TARGET):
                if PTS.usable(A):
                    out += PTS.build_rows(client, A_.U, A_.ppl_u, D.rs, A)
            return out
        finally:
            P.DOUBLE_A = "off"
    return cached(f"pt_rows_aa_{mode}", make)


def pt_model_aa(rows, max_target: int) -> dict:
    """Playing-time v1's M2a arms with Double-A time, refitted on rows with targets through `max_target`."""
    fits: dict = {"H": {}, "P": {}}
    for side in PT.SIDES:
        names = PT.FEATURES_AA[side]
        for h in PT.HORIZONS:
            sel = [r for r in rows if r.side == side and h in r.y and PTS.usable(r.A) and r.A + h <= max_target]
            X, y = PT.matrix([r.f for r in sel], side, names), np.array([r.y[h] for r in sel])
            fits[side][str(h)] = PT.fit_arm("M2a", X, y, side, names)
    return {"decisions": {s: {"1": "M2", "2": "M2", "3": "M2"} for s in PT.SIDES}, "fits": fits}


def rate_rows_aa(D, A_: AA, mode: str) -> tuple[dict, dict]:
    """The pitch-store rate fits' rows: B1's for "add" (nobody they are fitted on changes), with Double-A in every
    record for "all"."""
    if mode == "add":
        return cached("rate_rows_b0", lambda: M4.rate_rows(D, M4.Cfg("B0")))

    def make():
        prow, hrow = {}, {}
        P.DOUBLE_A = "all"
        try:
            for T in M4.RATE_SEASONS:
                projs = P.project_all(A_.U_all, A_.ppl_all, T, level_target=True, pitcher_model=None)
                prow[T] = VV._prs_rows(T, A_.U_all, D.pby, D.pmeans, projs)
                hrow[T] = HRS.season_rows(T, A_.U_all, A_.ppl_all, D.bby, D.bmeans, projs=projs)
        finally:
            P.DOUBLE_A = "off"
        return prow, hrow
    return cached("rate_rows_aa_all", make)


def project_aa(client, D, A_: AA, mode: str, pt_for=None, name: str | None = None, post=None) -> dict:
    """{S: {pid: projected row}} for the stage's build, scored as batch 1 scores (later seasons under B1's aging).
    `pt_for(S)` -> (playing-time model, spring facts) replaces PT-AA for everyone (stage 7, on the "all" build);
    `post(S, projs)` runs after the rate fits, before scoring (the reliever-roles study)."""
    def make():
        rows = pt_rows(client, D, A_, mode)
        prow, hrow = rate_rows_aa(D, A_, mode)
        cfg = M4.Cfg(f"AA-{mode}", aging="later")
        out: dict = {"rows": {}, "actual": {}}
        for S in SEASONS:
            ptm_aa, spring = pt_for(S) if pt_for else (pt_model_aa(rows, S - 1), None)
            M4.set_flags(D, cfg, S)
            Q.QS_IN_USE = Q.QS_V1
            pm = VV.rate_model(PRS.fit_all, prow, S, "v1")
            hm = VV.rate_model(HRS.fit_all, hrow, S, "v1")
            P.DOUBLE_A = mode
            try:
                base = P.project_all(A_.U, A_.ppl_u, S, pitcher_model=None)
            finally:
                P.DOUBLE_A = "off"
            if mode == "add":
                b1 = {pid: pr for pid, pr in base.items() if above_aa(D, pid, S)}
                new = {pid: pr for pid, pr in base.items() if pid not in b1}
                PT.apply(b1, D.lines_aff, D.asof[S], D.ptm[S], D.rs)
                qm = PT.quality_means(b1, D.lines_aff, S - 1, D.rs)
                PT.apply(new, A_.U, D.asof[S], ptm_aa, D.rs, qmean=qm)
            else:
                PT.apply(base, A_.U, D.asof[S], ptm_aa, D.rs, spring=spring)
            P.apply_pitcher_model(base, pm, D.ptable)
            P.apply_hitter_model(base, hm, D.btable)
            if post:
                post(S, base)
            out["rows"][S] = M4.score_season(D, S, base, cfg)
            if mode == "add":  # what happened, for everyone either arm projects (one replacement level for both)
                out["actual"][S] = realized_u(D, S, base)
            M4.reset_flags()
            print(f"  {name or 'AA-' + mode} {S}: {len(base)} projected", flush=True)
        return out
    return cached(name or f"build_aa_{mode}", make)


def realized_u(D, S: int, projs: dict) -> dict:
    """What happened in S (and the points of S+1, S+2) for every player of the union, as batch 1's `realized_for`."""
    act_par, act_pts, _ = VV.realized_par(D.lines_aff, S, projs, D.qsc[S], D.rs)
    mlb = D.lines_aff.get((S, "MLB"), {})
    out = {}
    for pid, pr in projs.items():
        sh, sp = bool(pr.hitter), bool(pr.pitcher)
        st, _ = VV.realized(mlb.get(pid), S, sh, sp, D.qsc[S], D.rs)
        later = {}
        for k in (2, 3):
            T = S + k - 1
            if T <= 2026 and T != 2020:
                lt, _ = VV.realized(D.lines_aff.get((T, "MLB"), {}).get(pid), T, sh, sp, D.qsc[T], D.rs)
                later[k] = lt.pts_h + lt.pts_p
        out[pid] = {"pts_h": st.pts_h, "pts_p": st.pts_p, "pts": act_pts[pid], "par": act_par[pid], "later": later}
    return out


def frame_rows(pred: dict, act: dict, seasons=TESTS) -> dict[str, np.ndarray]:
    cols: dict = {k: [] for k in ("T", "pid", "role", "age", "pts", "pts_side", "par", "margin", "a_pts",
                                  "a_pts_side", "a_par")}
    for S in seasons:
        for pid, r in pred[S].items():
            a = act[S][pid]
            cols["T"].append(S)
            cols["pid"].append(pid)
            cols["role"].append(r["role"])
            cols["age"].append(r["age"] if r["age"] is not None else np.nan)
            cols["pts"].append(r["pts"])
            cols["pts_side"].append(r["pts_h"] if r["role"] == "H" else r["pts_p"])
            cols["par"].append(r["par"])
            cols["margin"].append(r["margin"])
            cols["a_pts"].append(a["pts"])
            cols["a_pts_side"].append(a["pts_h"] if r["role"] == "H" else a["pts_p"])
            cols["a_par"].append(a["par"])
    return {k: np.array(v) for k, v in cols.items()}


def later_rows(pred: dict, act: dict) -> dict:
    out = {}
    for k in (2, 3):
        p_, a_ = [], []
        for S in SEASONS:
            if S + k - 1 not in TESTS:
                continue
            for pid, r in pred[S].items():
                if k in r["later"]:
                    p_.append(r["later"][k])
                    a_.append(act[S][pid]["later"][k])
        out[k] = {"n": len(a_), "pts_rmse": rmse(p_, a_)}
    return out


def zero_row(role: str, age) -> dict:
    return {"pts_h": 0.0, "pts_p": 0.0, "pts": 0.0, "par": 0.0, "margin": 0.0, "role": role, "age": age,
            "later": {2: 0.0, 3: 0.0}}


def stage6(client, D) -> dict:
    A_ = AA(client, D)
    b1 = M4.cached("build_B0+AGL", lambda: None)
    if b1 is None:
        raise SystemExit("batch 1's B0+AGL build is not in the cache: run studies/model_v4.py first")
    res: dict = {"lines_aa": {s: len(v) for (s, _), v in sorted(A_.lines.items())}}
    aa1 = project_aa(client, D, A_, "add")
    added = {S: {pid: r for pid, r in aa1["rows"][S].items() if pid not in b1["rows"][S]} for S in SEASONS}
    act = aa1["actual"]
    # The B1 players' projections are batch 1's own: the same rows, number for number.
    res["b1_rows_same"] = {S: sum(1 for pid, r in b1["rows"][S].items()
                                  if abs(aa1["rows"][S].get(pid, {}).get("pts", np.nan) - r["pts"]) < 1e-6)
                           for S in SEASONS}
    res["b1_rows"] = {S: len(b1["rows"][S]) for S in SEASONS}
    old_act = {S: M4.cached(f"realized_{S}", lambda: None) for S in SEASONS}
    res["b1_actual_par_change"] = {S: float(np.sqrt(np.mean([(act[S][pid]["par"] - a["par"]) ** 2
                                                             for pid, a in old_act[S].items()]))) for S in SEASONS}
    # Later seasons for B1 rows keep B1's numbers; T beyond 2026 has no actual and no prediction.
    pred_b1 = {S: {**b1["rows"][S], **{pid: {**zero_row(r["role"], r["age"]),
                                             "later": {k: 0.0 for k in r["later"]}} for pid, r in added[S].items()}}
               for S in SEASONS}
    pred_aa1 = {S: {**b1["rows"][S], **added[S]} for S in SEASONS}
    mb, m1 = M4.metrics(frame_rows(pred_b1, act)), M4.metrics(frame_rows(pred_aa1, act))
    lb, l1 = later_rows(pred_b1, act), later_rows(pred_aa1, act)

    def gate4(new_m, old_m, new_l, old_l):
        g = M4.gate(new_m, old_m)
        g["later_change"] = {k: new_l[k]["pts_rmse"] / old_l[k]["pts_rmse"] - 1 for k in (2, 3)}
        g["later_rule"] = all(v <= LATER_TOL for v in g["later_change"].values())
        g["pass"] = bool(g["pass"] and g["later_rule"])
        return g

    def added_only(pred):
        f = frame_rows({S: {pid: pred[S][pid] for pid in added[S]} for S in SEASONS}, act)
        z = np.zeros(len(f["pts"]))
        top = np.zeros(len(f["T"]), bool)
        for T in TESTS:
            idx = np.where(f["T"] == T)[0]
            top[idx[np.argsort(-f["pts"][idx], kind="mergesort")[:100]]] = True
        return {"n": int(len(f["pts"])), "pts_rmse": rmse(f["pts"], f["a_pts"]), "pts_rmse_zero": rmse(z, f["a_pts"]),
                "par_rmse": rmse(f["par"], f["a_par"]), "par_rmse_zero": rmse(z, f["a_par"]),
                "real_par_sum": float(f["a_par"].sum()), "top100_rho": VV.rho(f["pts"][top], f["a_pts"][top]),
                "reached_mlb": int((f["a_pts"] != 0).sum())}

    g1 = gate4(m1, mb, l1, lb)
    res["baseline"] = M4.summarize({"h1": mb, "later": lb})
    res["AA1"] = {**M4.summarize({"h1": m1, "later": l1}), "gate": g1, "added": added_only(pred_aa1),
                  "added_per_season": {S: len(added[S]) for S in SEASONS}}
    cur_pred, cur_m, cur_l, cur = (pred_aa1, m1, l1, "AA1") if g1["pass"] else (pred_b1, mb, lb, "B1")
    print("AA1", json.dumps(g1, default=str), flush=True)

    aa2 = project_aa(client, D, A_, "all")
    pred_aa2 = {S: {pid: aa2["rows"][S][pid] if pid in aa2["rows"][S] else cur_pred[S][pid] for pid in cur_pred[S]}
                for S in SEASONS}
    missing = {S: sum(1 for pid in cur_pred[S] if pid not in aa2["rows"][S]) for S in SEASONS}
    m2, l2 = M4.metrics(frame_rows(pred_aa2, act)), later_rows(pred_aa2, act)
    g2 = gate4(m2, cur_m, l2, cur_l)
    res["AA2"] = {**M4.summarize({"h1": m2, "later": l2}), "gate": g2, "against": cur, "added": added_only(pred_aa2),
                  "not_projected_by_aa2": missing}
    print("AA2", json.dumps(g2, default=str), flush=True)
    res["decision"] = ("AA2 adopted" if g2["pass"] else "AA1 adopted" if g1["pass"] else "no Double-A")
    return res


def write_aa(client, D, run: str, out_dir: Path | None = None) -> list[Path]:
    """AA2's three files, fitted on every season (playing time: targets through 2026; rates: every target season), as
    the tools read them: models/pt-aa-v1.json, models/pitcher-rates-aa.json, models/hitter-rates-aa.json."""
    from fa_mlb.http import write_atomic

    out_dir = out_dir or MODEL_DIR
    A_ = AA(client, D)
    rows = pt_rows(client, D, A_, "all")
    m = pt_model_aa(rows, PTS.LAST_TARGET)
    seasons = {s: {str(h): sorted({r.A for r in rows if r.side == s and h in r.y and PTS.usable(r.A)})
                   for h in PT.HORIZONS} for s in PT.SIDES}
    body = {"version": "pt-aa-v1", "fitted": run, "prereg": "studies/PREREG-model-v5.md",
            "study": f"studies/results/model-v5-{run}.json", "features": PT.FEATURES_AA,
            "decisions": m["decisions"], "asof_seasons": seasons, "fits": m["fits"], "double_a": "all"}
    body["checksum"] = PT.checksum(body)
    paths = [out_dir / "pt-aa-v1.json"]
    write_atomic(paths[0], json.dumps(body, separators=(",", ":")))
    prow, hrow = rate_rows_aa(D, A_, "all")
    for name, fit_all, rr, study in (("pitcher", PRS.fit_all, prow, "PREREG-pitcher-rates-v1.md"),
                                     ("hitter", HRS.fit_all, hrow, "PREREG-hitter-rates-v1.md")):
        train = [r for v in rr.values() for r in v]
        fits = fit_all(train)  # both arms, as the committed files keep them (v1L for a machine without the store)
        doc = {"adopted": "v1", "study": f"studies/{study}", "refit": "studies/PREREG-model-v5.md stage 6 (AA2)",
               "results": f"studies/results/model-v5-{run}.json", "fit_rows": len(train),
               "fits": {arm: {k: f.to_json() for k, f in fs.items()} for arm, fs in fits.items()}}
        p_ = out_dir / f"{name}-rates-aa.json"
        write_atomic(p_, json.dumps(doc, indent=1) + "\n")
        paths.append(p_)
    return paths


# ── stage 7: spring playing time ─────────────────────────────────────────────────────────────────────────────────


def springs(client) -> dict[int, PT.SpringAsOf]:
    """The spring facts of every season a playing-time row projects first (A + 1 for A = 2011..2025) and of every
    projected season."""
    def make():
        out = {}
        for S in range(PTS.FIRST_ASOF + 1, 2027):
            out[S] = PT.load_spring(client, S)
            sp = out[S]
            print(f"  spring {S}: {sp.day} 40-man {len(sp.on40)}, IL {len(sp.il)}, 60-day {len(sp.il60)}, "
                  f"elbow {len(sp.elbow)}", flush=True)
        return out
    return cached("springs", make)


def spring_rows(rows, sp: dict) -> list:
    out = []
    for r in rows:
        r2 = copy.copy(r)
        r2.f = PT.with_spring(dict(r.f), r.pid, r.side, sp[r.A + 1])
        out.append(r2)
    return out


def pt_model_sp(rows, max_target: int, base_names: dict) -> dict:
    fits: dict = {"H": {}, "P": {}}
    for side in PT.SIDES:
        names = base_names[side] + PT.SPRING_FEATURES
        for h in PT.HORIZONS:
            sel = [r for r in rows if r.side == side and h in r.y and PTS.usable(r.A) and r.A + h <= max_target]
            X, y = PT.matrix([r.f for r in sel], side, names), np.array([r.y[h] for r in sel])
            fits[side][str(h)] = PT.fit_arm("M2a", X, y, side, names)
    return {"decisions": {s: {"1": "M2", "2": "M2", "3": "M2"} for s in PT.SIDES}, "fits": fits}


def stage7(client, D, s6: dict) -> dict:
    """SP1 on the build stage 6 leaves (AA2 here: PT-AA for everyone, Double-A in every record)."""
    if s6["decision"] != "AA2 adopted":
        raise SystemExit(f"stage 7's harness is written for the AA2 build; stage 6 left {s6['decision']}")
    A_ = AA(client, D)
    sp = springs(client)
    rows = spring_rows(pt_rows(client, D, A_, "all"), sp)
    aa1 = project_aa(client, D, A_, "add")
    aa2 = project_aa(client, D, A_, "all")
    act = aa1["actual"]
    b1 = M4.cached("build_B0+AGL", lambda: None)
    added = {S: {pid for pid in aa1["rows"][S] if pid not in b1["rows"][S]} for S in SEASONS}
    pop = {S: set(b1["rows"][S]) | added[S] for S in SEASONS}

    def pt_for(S):
        return pt_model_sp(rows, S - 1, PT.FEATURES_AA), sp[S]
    sp1 = project_aa(client, D, A_, "all", pt_for=pt_for, name="build_sp1")
    pred_old = {S: {pid: aa2["rows"][S][pid] for pid in pop[S]} for S in SEASONS}
    pred_new = {S: {pid: sp1["rows"][S][pid] for pid in pop[S]} for S in SEASONS}
    mo, mn = M4.metrics(frame_rows(pred_old, act)), M4.metrics(frame_rows(pred_new, act))
    lo, ln = later_rows(pred_old, act), later_rows(pred_new, act)
    g = M4.gate(mn, mo)
    res = {"springs": {S: {"day": str(v.day), "on40": len(v.on40), "il": len(v.il), "il60": len(v.il60),
                           "elbow": len(v.elbow)} for S, v in sp.items()},
           "reading": "every horizon's row reads the spring of A + 1, the first season it projects",
           "against": "AA2", "baseline": M4.summarize({"h1": mo, "later": lo}),
           "SP1": {**M4.summarize({"h1": mn, "later": ln}), "gate": g},
           "decision": "SP1 adopted" if g["pass"] else "no spring refresh"}
    print("SP1", json.dumps(g, default=str), flush=True)
    return res


def write_spring(client, D, run: str, out_dir: Path | None = None) -> Path:
    """SP1's file, fitted on every season with a target through 2026, as the tools read it: models/pt-spring-v1.json
    (Double-A's features and the spring's two; read with the spring facts of the season it projects)."""
    from fa_mlb.http import write_atomic

    out_dir = out_dir or MODEL_DIR
    A_ = AA(client, D)
    sp = springs(client)
    rows = spring_rows(pt_rows(client, D, A_, "all"), sp)
    m = pt_model_sp(rows, PTS.LAST_TARGET, PT.FEATURES_AA)
    seasons = {s_: {str(h): sorted({r.A for r in rows if r.side == s_ and h in r.y and PTS.usable(r.A)})
                    for h in PT.HORIZONS} for s_ in PT.SIDES}
    body = {"version": "pt-spring-v1", "fitted": run, "prereg": "studies/PREREG-model-v5.md",
            "study": f"studies/results/model-v5-{run}.json",
            "features": {s_: PT.FEATURES_AA[s_] + PT.SPRING_FEATURES for s_ in PT.SIDES},
            "decisions": m["decisions"], "asof_seasons": seasons, "fits": m["fits"], "double_a": "all",
            "spring": {"days_before_opening": PT.SPRING_DAYS,
                       "reads": "the 40-man rosters and injured list seven days before the season it projects"}}
    body["checksum"] = PT.checksum(body)
    path = out_dir / "pt-spring-v1.json"
    write_atomic(path, json.dumps(body, separators=(",", ":")))
    return path


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--stages", default="5", help="the stages to run, e.g. 5,6")
    ap.add_argument("--json")
    ap.add_argument("--no-write", action="store_true")
    ap.add_argument("--write-aa", action="store_true", help="write AA2's model files (after stage 6 adopts it)")
    ap.add_argument("--write-spring", action="store_true", help="write SP1's model file (after stage 7 adopts it)")
    a = ap.parse_args()
    stages = {int(x) for x in a.stages.split(",")}
    client = PoliteClient()
    D = M4.Data(client)
    res: dict = {"prereg": "studies/PREREG-model-v5.md", "run": date.today().isoformat(), "stages": {}}
    if 5 in stages:
        s5 = stage5(client, D)
        res["stages"]["5_ros"] = s5
        print(json.dumps({k: s5[k] for k in ("pooled", "gate", "k_all_seasons", "decision")}, indent=1, default=str),
              flush=True)
        if s5["gate"]["pass"] and not a.no_write:
            print("wrote", write_ros(s5), flush=True)
    if 6 in stages:
        s6 = stage6(client, D)
        res["stages"]["6_double_a"] = s6
        print(json.dumps({k: s6[k] for k in ("decision",)}, indent=1, default=str), flush=True)
    if a.write_aa:
        for p_ in write_aa(client, D, date.today().isoformat()):
            print("wrote", p_, flush=True)
    if 7 in stages:
        s6 = res["stages"].get("6_double_a") or json.loads((CACHE / "stage6.json").read_text())["stages"]["6_double_a"]
        s7 = stage7(client, D, s6)
        res["stages"]["7_spring"] = s7
        print(json.dumps({k: s7[k] for k in ("decision",)}, indent=1, default=str), flush=True)
    if a.write_spring:
        print("wrote", write_spring(client, D, date.today().isoformat()), flush=True)
    if a.json:
        Path(a.json).write_text(json.dumps(res, indent=1, default=str) + "\n")


if __name__ == "__main__":
    main()
