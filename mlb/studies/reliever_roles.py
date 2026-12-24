"""Reliever roles (RR1), as pre-registered in studies/PREREG-reliever-roles.md (committed before this file was
written).

Batch 2's harness (`model_v5.py`, on batch 1's `model_v4.py`) gives the inputs, the population, the actuals and the two
baselines: AA2 (the winter build, `build_aa_all`) and SP1 (the spring build, `build_sp1`). RR1 is AA2 with the role
rates put in after the rate fits; RR1s is SP1 with the spring-day role rates.

Run: .venv/bin/python studies/reliever_roles.py [--json out.json] [--write]
     (FA_MLB_V5_CACHE: batch 2's cache folder, whose builds are the baselines)
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "src"))
sys.path.insert(0, str(HERE))

from fa_mlb import project as P, pt as PT  # noqa: E402
from fa_mlb.http import PoliteClient  # noqa: E402

import model_v4 as M4  # noqa: E402
import model_v5 as M5  # noqa: E402
import relief_roles as RO  # noqa: E402

TESTS, SEASONS = M4.TESTS, M4.SEASONS
TARGETS = [T for T in range(RO.FIRST_TARGET, RO.LAST_TARGET + 1) if T != 2020]
POINTS = {"p_sv": 2.0, "p_hld": 1.0, "p_bs": -2.0, "p_irs": 1.0}
SHORT = {"p_sv": "sv", "p_hld": "hld", "p_bs": "bs", "p_irs": "irs"}


def relief(S: int) -> RO.ReliefSeason:
    return M5.cached(f"relief_{S}", lambda: RO.relief_season(S))


def asof_teams(client, frame: str, T: int) -> dict[int, int]:
    """The 40-man clubs on the frame's as-of day for target season T: Dec 1 of T-1 (winter) or the spring day."""
    def make():
        if frame == "winter":
            day = PT.load_asof(client, T - 1).dec_date
            return RO.teams_on(client, T - 1, day)
        day = M5.springs(client)[T].day
        return RO.teams_on(client, T, day)
    return M5.cached(f"teams_{frame}_{T}", make)


def marcel(A_, T: int) -> dict[int, P.Projection]:
    """The build's Marcel step for T with Double-A in every record (the rates the role model starts from)."""
    def make():
        P.DOUBLE_A = "all"
        try:
            return P.project_all(A_.U, A_.ppl_u, T, pitcher_model=None)
        finally:
            P.DOUBLE_A = "off"
    return M5.cached(f"marcel_aa_{T}", make)


def fit_rows(client, A_, frame: str) -> dict[int, list]:
    """{T: [(features, rates in T, relief appearances in T, pid)]} for every target season."""
    def make():
        out = {}
        for T in TARGETS:
            cur, prev = relief(T), relief(T - 1)
            team_of = asof_teams(client, frame, T)
            club = RO.bullpens(prev, team_of)
            projs = marcel(A_, T)
            rows = []
            for pid, apps in cur.apps.items():
                pr = projs.get(pid)
                f = RO.features(pr or P.Projection(mlbam_id=pid, name="", season=T, age=None), prev, team_of, club)
                if pr is None:  # not projected: his features from the day lines and rosters only
                    f["start_share"] = np.nan
                y = {k: cur.counts[SHORT[k]].get(pid, 0.0) / apps for k in RO.KEYS}
                rows.append((f, y, apps, pid))
            out[T] = rows
            print(f"  {frame} rows {T}: {len(rows)}", flush=True)
        return out
    return M5.cached(f"role_rows_{frame}", make)


def fits_for(rows: dict[int, list], S: int) -> dict:
    sel = [r[:3] for T, rs in rows.items() if T <= S - 1 for r in rs]
    return RO.fit(sel)


def make_post(client, rows, frame: str, record: dict):
    """The `post` hook of `model_v5.project_aa`: the frame's role model fitted on T <= S-1, applied to S."""
    def post(S: int, projs: dict) -> None:
        fits = fits_for(rows, S)
        before = {pid: (dict(pr.pit_rates), dict(pr.pitcher)) for pid, pr in projs.items() if pr.pitcher}
        n = RO.apply(projs, fits, relief(S - 1), asof_teams(client, frame, S))
        record[S] = {pid: {"old": {k: b[0].get(k, 0.0) for k in RO.KEYS}, "new": {k: projs[pid].pit_rates[k]
                                                                               for k in RO.KEYS},
                           "apps": max(0.0, b[1].get("p_g", 0.0) - b[1].get("p_gs", 0.0)),
                           "sv_old": b[1].get("p_sv", 0.0), "sv_new": projs[pid].pitcher.get("p_sv", 0.0)}
                     for pid, b in before.items()}
        print(f"  roles {frame} {S}: {n} pitchers", flush=True)
    return post


def gate4(new_m, old_m, new_l, old_l) -> dict:
    g = M4.gate(new_m, old_m)
    g["later_change"] = {k: new_l[k]["pts_rmse"] / old_l[k]["pts_rmse"] - 1 for k in (2, 3)}
    g["later_rule"] = all(v <= M5.LATER_TOL for v in g["later_change"].values())
    g["pass"] = bool(g["pass"] and g["later_rule"])
    g["only_later_failed"] = bool(not g["later_rule"] and M4.gate(new_m, old_m)["pass"])
    return g


def items(record: dict, pop: dict, base_role: dict) -> dict:
    """Each rate's points RMSE at the real relief appearances, both arms, the RP group; bias; top 30 saves."""
    out: dict = {"keys": {}, "top30": {}}
    for k in RO.KEYS:
        o, n, a = [], [], []
        for S in TESTS:
            cur = relief(S)
            for pid, r in record[S].items():
                if pid not in pop[S] or base_role[S].get(pid) != "RP":
                    continue
                apps = cur.apps.get(pid, 0.0)
                o.append(r["old"][k] * apps * POINTS[k])
                n.append(r["new"][k] * apps * POINTS[k])
                a.append(cur.counts[SHORT[k]].get(pid, 0.0) * POINTS[k])
        o, n, a = map(np.array, (o, n, a))
        out["keys"][k] = {"n": int(len(a)), "old_rmse": M5.rmse(o, a), "new_rmse": M5.rmse(n, a),
                          "old_bias": float(np.mean(o - a)), "new_bias": float(np.mean(n - a))}
    for S in TESTS:
        cur = relief(S)
        top = sorted(((r["sv_new"], pid) for pid, r in record[S].items() if pid in pop[S]), reverse=True)[:30]
        out["top30"][S] = {"proj_new": float(sum(v for v, _ in top)),
                           "proj_old": float(sum(record[S][pid]["sv_old"] for _, pid in top)),
                           "actual": float(sum(cur.counts["sv"].get(pid, 0.0) for _, pid in top)),
                           "rmse_new": M5.rmse([v for v, _ in top], [cur.counts["sv"].get(p, 0.0) for _, p in top]),
                           "rmse_old": M5.rmse([record[S][p]["sv_old"] for _, p in top],
                                               [cur.counts["sv"].get(p, 0.0) for _, p in top])}
    return out


def h1_only(base_rows: dict, new_rows: dict) -> dict:
    """RR1h: the role build's projected season, the baseline's seasons after it."""
    return {S: {pid: {**r, "later": base_rows[S][pid]["later"]} if pid in base_rows[S] else r
                for pid, r in new_rows[S].items()} for S in new_rows}


def run_frame(client, D, A_, frame: str) -> dict:
    sp = M5.springs(client)
    aa1 = M5.project_aa(client, D, A_, "add")
    act = aa1["actual"]
    b1 = M4.cached("build_B0+AGL", lambda: None)
    added = {S: {pid for pid in aa1["rows"][S] if pid not in b1["rows"][S]} for S in SEASONS}
    pop = {S: set(b1["rows"][S]) | added[S] for S in SEASONS}
    rows = fit_rows(client, A_, frame)
    record: dict = {}
    post = make_post(client, rows, frame, record)
    if frame == "winter":
        base = M5.project_aa(client, D, A_, "all")
        new = M5.project_aa(client, D, A_, "all", name="build_rr1", post=post)
    else:
        prow = M5.spring_rows(M5.pt_rows(client, D, A_, "all"), sp)

        def pt_for(S):
            return M5.pt_model_sp(prow, S - 1, PT.FEATURES_AA), sp[S]
        base = M5.project_aa(client, D, A_, "all", pt_for=pt_for, name="build_sp1")
        new = M5.project_aa(client, D, A_, "all", pt_for=pt_for, name="build_rr1s", post=post)
    if not record:  # the build came from the cache: the rates it set are cached beside it
        record = M5.cached(f"record_{frame}", lambda: None) or {}
    else:
        M5.cached(f"record_{frame}", lambda: record)
    pred_old = {S: {pid: base["rows"][S][pid] for pid in pop[S]} for S in SEASONS}
    pred_new = {S: {pid: new["rows"][S][pid] for pid in pop[S]} for S in SEASONS}
    mo, mn = M4.metrics(M5.frame_rows(pred_old, act)), M4.metrics(M5.frame_rows(pred_new, act))
    lo, ln = M5.later_rows(pred_old, act), M5.later_rows(pred_new, act)
    g = gate4(mn, mo, ln, lo)
    arm = "RR1" if frame == "winter" else "RR1s"
    res = {"frame": frame, "against": "AA2" if frame == "winter" else "SP1",
           "rows": {T: len(v) for T, v in rows.items()},
           "baseline": M4.summarize({"h1": mo, "later": lo}), arm: {**M4.summarize({"h1": mn, "later": ln}), "gate": g}}
    print(arm, json.dumps(g, default=str), flush=True)
    decision, used = (f"{arm} adopted", pred_new) if g["pass"] else (None, None)
    if not g["pass"] and g["only_later_failed"]:
        pred_h = h1_only(pred_old, pred_new)
        mh, lh = M4.metrics(M5.frame_rows(pred_h, act)), M5.later_rows(pred_h, act)
        gh = gate4(mh, mo, lh, lo)
        res[f"{arm}h"] = {**M4.summarize({"h1": mh, "later": lh}), "gate": gh}
        print(f"{arm}h", json.dumps(gh, default=str), flush=True)
        if gh["pass"]:
            decision = f"{arm}h adopted"
    res["decision"] = decision or f"{arm} not adopted"
    if record:
        role = {S: {pid: r["role"] for pid, r in base["rows"][S].items()} for S in SEASONS}
        res["items"] = items(record, pop, role)
    return res


def write_model(client, A_, frames: list[str], run: str, path: Path | None = None) -> Path:
    """The adopted frames' four fits on every target season 2016-2026, as `roles.load_model` reads them."""
    from fa_mlb.http import write_atomic

    body: dict = {"version": RO.VERSION, "prereg": "studies/PREREG-reliever-roles.md", "run": run,
                  "features": RO.FEATURES, "monotone": RO.MONOTONE, "gbm": RO.GBM, "targets": TARGETS,
                  "library_versions": PT.library_versions(), "frames": {}}
    for frame in frames:
        rows = fit_rows(client, A_, frame)
        body["frames"][frame] = RO.fit([r[:3] for rs in rows.values() for r in rs])
    body["checksum"] = RO.checksum(body)
    path = path or RO.MODEL_PATH
    write_atomic(path, json.dumps(body, separators=(",", ":")) + "\n")
    return path


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--frames", default="winter,spring")
    ap.add_argument("--json")
    ap.add_argument("--write", action="store_true", help="write the adopted frames' model file")
    a = ap.parse_args()
    client = PoliteClient()
    D = M4.Data(client)
    A_ = M5.AA(client, D)
    res: dict = {"prereg": "studies/PREREG-reliever-roles.md", "run": date.today().isoformat(), "frames": {}}
    for frame in a.frames.split(","):
        res["frames"][frame] = run_frame(client, D, A_, frame)
        print(frame, res["frames"][frame]["decision"], flush=True)
    if a.json:
        Path(a.json).write_text(json.dumps(res, indent=1, default=str) + "\n")
    adopted = [f for f, r in res["frames"].items() if r["decision"].endswith("adopted") and "not" not in r["decision"]]
    if a.write and adopted:
        print("wrote", write_model(client, A_, adopted, res["run"]), flush=True)


if __name__ == "__main__":
    main()
