"""Player values v2: the new models end to end, as pre-registered in studies/PREREG-values-v2.md (committed before this
file was written).

Five pipelines project each test season from what was known after the season before: P0 (v0b's rates, Marcel's time,
the values of Dec 11), P0s (P0 with the spring study's share-scaled floor, the Triple-A fix), P1 (playing-time v1), P2
(P1 and pitcher rates v1: the values today) and P3 (P2 and the hitter-rates model `PREREG-hitter-rates-v1.md` adopted).
Every fitted piece is refitted without the test seasons: the playing-time arms on that study's build rows, the rate
fits on target seasons before the projected one. Scored on the season points and the points above replacement the
values are made of.

Inputs (all cached by the earlier studies' runs): MLB and Triple-A season lines 2009-2026, the 40-man rosters and
transactions of each as-of season (`pt.load_asof`), the pitch store's pitcher and batter tables, MLB's day lines for
2025-26 quality starts (`qs.exact_counts`).

Run: .venv/bin/python studies/values_v2.py [--json out.json]
"""

from __future__ import annotations

import argparse
import copy
import json
import sys
from datetime import date
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "src"))
sys.path.insert(0, str(HERE))

from fa_mlb import lines as L, pitch_features as PF, pitches as PX, project as P, pt as PT, qs as Q  # noqa: E402
from fa_mlb import scoring, value as V  # noqa: E402
from fa_mlb.http import PoliteClient  # noqa: E402

import hitter_rates_v1 as HRS  # noqa: E402
import pitcher_rates_v1 as PRS  # noqa: E402
import playing_time_v1 as PTS  # noqa: E402

TESTS = (2025, 2026)
LATER = {2: (2023, 2024), 3: (2022, 2023)}  # as-of seasons A for h = 2, 3 (targets 2025 and 2026)
RATE_FIRST = 2017
BOOT, SEED = 1000, 2027
TOP = 450  # 15 starters x 30 teams
PIPES = ("P0", "P0s", "P1", "P2", "P3")
HITTER_RESULTS = HERE / "results"


def rmse(a, b) -> float:
    a, b = np.asarray(a, float), np.asarray(b, float)
    return float(np.sqrt(np.mean((a - b) ** 2))) if len(a) else float("nan")


def mae(a, b) -> float:
    a, b = np.asarray(a, float), np.asarray(b, float)
    return float(np.mean(np.abs(a - b))) if len(a) else float("nan")


rho = PRS.rho


# ── the fits, refitted out of sample ────────────────────────────────────────────────────────────────────────────


def pt_fits(client, lines_aff, ppl_aff, rs) -> tuple[dict, dict]:
    """Playing-time v1's arms (M2a everywhere, as its study picked) refitted on its build rows (targets 2024 or
    earlier). Returns (a model dict for `pt.apply`, checks): the study's own test RMSE recomputed, and a refit on
    every season compared with the committed `pt-v1.json`."""
    rows = []
    for A in range(PTS.FIRST_ASOF, PTS.LAST_TARGET):
        if PTS.usable(A):
            rows += PTS.build_rows(client, lines_aff, ppl_aff, rs, A)
    committed = PT.load_model()
    fits: dict = {"H": {}, "P": {}}
    checks: dict = {}
    for side in PT.SIDES:
        for h in PT.HORIZONS:
            build, test = PTS.split(rows, side, h)
            Xb, yb = PTS._xy(build, side, h)
            fit = PT.fit_arm("M2a", Xb, yb, side)
            fits[side][str(h)] = fit
            Xt, yt = PTS._xy(test, side, h)
            sel = [r for r in rows if r.side == side and h in r.y and PTS.usable(r.A)]
            full = PT.fit_arm("M2a", *PTS._xy(sel, side, h), side)
            cm = committed["fits"][side][str(h)]
            checks[f"{side}{h}"] = {
                "test_rmse": round(rmse(PT.predict(fit, Xt, side), yt), 2),
                "refit_all_matches_committed": bool(all(np.allclose(full[k], cm[k], rtol=1e-6, atol=1e-8)
                                                        for k in ("mu", "sd", "logit", "level"))),
            }
    model = {"decisions": {s: {"1": "M2", "2": "M2", "3": "M2"} for s in PT.SIDES}, "fits": fits}
    return model, checks


def rate_rows(lines_all, ppl_all, ptable, btable) -> tuple[dict, dict]:
    pmeans, pby = PF.level_means(ptable), PF.by_pitcher(ptable)
    bmeans, bby = PF.level_means(btable, PF.BATTER_FEATURES), PF.by_pitcher(btable)
    seasons = [T for T in range(RATE_FIRST, 2027) if T != 2020]
    prow, hrow = {}, {}
    for T in seasons:
        projs = P.project_all(lines_all, ppl_all, T, level_target=True, pitcher_model=None)
        prow[T] = _prs_rows(T, lines_all, pby, pmeans, projs)
        hrow[T] = HRS.season_rows(T, lines_all, ppl_all, bby, bmeans, projs=projs)
    return prow, hrow


def _prs_rows(T, data, pby, pmeans, projs):
    """The pitcher study's `season_rows` on projections already built (same rows, one projection pass)."""
    rows = []
    for pid, ln in data.get((T, "MLB"), {}).items():
        if ln.outs < PRS.MIN_OUTS:
            continue
        pr = projs.get(pid)
        if pr is None or not pr.pit_rates:
            continue
        a = P._pit_counts(ln)
        rows.append({
            "T": T, "pid": pid, "name": pr.name, "outs": ln.outs, "gs": a.get("p_gs", 0.0),
            "actual": {k: a.get(k, 0.0) for k in PRS.TARGETS},
            "v0b": {k: pr.pit_rates[k] for k in PRS.V0B_IN},
            "age": pr.age if pr.age is not None else 28.0,
            "feat": PF.features(pby.get(pid, []), T, pmeans),
            "had_mlb": False, "window_pitches": 0, "ipgs": pr.ip_per_gs,
        })
    return rows


def rate_model(fit_all, rows: dict, S: int, adopted: str) -> dict:
    """The adopted rate model refitted on target seasons RATE_FIRST..S-1 (no 2020), as a model-file dict."""
    train = [r for t, rr in rows.items() if t < S for r in rr]
    fits = fit_all(train)
    return {"adopted": adopted, "fits": {adopted: {k: f.to_json() for k, f in fits[adopted].items()}},
            "train_rows": len(train)}


def committed_check(fit_all, rows: dict, path: Path, adopted: str) -> bool | None:
    """The same code refitted on every season against the committed model file (None if there is none)."""
    if not path.exists():
        return None
    cm = json.loads(path.read_text())["fits"][adopted]
    full = fit_all([r for rr in rows.values() for r in rr])[adopted]
    return bool(all(np.allclose(full[k].beta, cm[k]["beta"], rtol=1e-6, atol=1e-10) and
                    abs(full[k].b0 - cm[k]["b0"]) < 1e-10 for k in cm))


# ── the pipelines ──────────────────────────────────────────────────────────────────────────────────────────────


def pipelines(client, lines, ppl, S: int, rs, ptm: dict, pmodel: dict, hmodel: dict | None,
              ptable, btable) -> dict[str, dict[int, P.Projection]]:
    base = P.project_all(lines, ppl, S, pitcher_model=None)
    asof = PT.load_asof(client, S - 1)
    out = {"P0": base}
    p0s = copy.deepcopy(base)
    PT.apply(p0s, lines, asof, {"decisions": {s: {"1": "M1", "2": "rule", "3": "rule"} for s in PT.SIDES},
                                "fits": {}}, rs)
    out["P0s"] = p0s
    p1 = copy.deepcopy(base)
    PT.apply(p1, lines, asof, ptm, rs)
    out["P1"] = p1
    p2 = copy.deepcopy(p1)
    P.apply_pitcher_model(p2, pmodel, ptable)
    out["P2"] = p2
    if hmodel is not None:
        p3 = copy.deepcopy(p2)
        P.apply_hitter_model(p3, hmodel, btable)
        out["P3"] = p3
    return out


# ── points and points above replacement ────────────────────────────────────────────────────────────────────────


def proj_points(pr: P.Projection, year: int, rs) -> tuple[float, float]:
    h, p = V.season_lines(pr, year)
    return (rs.score(h) if h else 0.0), (rs.score(p) if p else 0.0)


def is_hitter_line(ln) -> bool:
    """project.py's rule, on one season's line."""
    return (ln.pa >= 50 and ln.pa * 2 > ln.outs / 3) or ln.pa >= 300


def realized(ln, T: int, has_h: bool, has_p: bool, qsc: dict, rs) -> tuple[V.Season, float]:
    """The season as it happened, on the sides the player is valued on: (Season, actual start share)."""
    s = V.Season(T)
    share = 0.0
    if ln is None:
        return s, share
    if has_h and ln.pa > 0:
        s.pts_h = rs.score(P._hit_counts(ln))
        s.g = ln.bat.get("b_g", 0.0)
    if has_p and ln.outs > 0:
        p = P._pit_counts(ln)
        p["p_qs"] = float(qsc.get(ln.mlbam_id, {}).get("qs", 0))
        s.pts_p = rs.score(p)
        gs = p.get("p_gs", 0.0)
        apps = max(0.0, p.get("p_g", 0.0) - gs)
        start_outs = max(0.0, ln.outs - apps * P.RELIEF_OUTS) if gs else 0.0
        ipgs = start_outs / gs / 3 if gs else 0.0
        s.gs, s.apps = gs, apps
        s.start_eq = gs + apps * P.RELIEF_OUTS / (3 * ipgs) if ipgs else gs
        share = start_outs / ln.outs
    return s, share


def realized_par(lines, T: int, base: dict[int, P.Projection], qsc: dict, rs) -> tuple[dict, dict, dict]:
    """Realized PAR for every projected player and every MLB player of T: (par by id, points by id for the projected
    players' sides, the unprojected players' rows)."""
    mlb = lines.get((T, "MLB"), {})
    pvs, meta = [], {}
    for pid in set(base) | set(mlb):
        ln = mlb.get(pid)
        pr = base.get(pid)
        if pr is not None:
            has_h, has_p = bool(pr.hitter), bool(pr.pitcher)
            elig = V.eligibility(pr, None)
        else:
            if ln is None:
                continue
            has_h = is_hitter_line(ln)
            has_p = ln.outs > 0 and (not has_h or ln.outs >= 60)
        s, share = realized(ln, T, has_h, has_p, qsc, rs)
        if pr is None:
            stub = P.Projection(pid, str(pid), T, None, hitter={"b_pa": ln.pa} if has_h else {},
                                pitcher={"p_outs": ln.outs} if has_p else {}, pos_games=dict(ln.pos_games),
                                main_pos=P.main_position(ln.pos_games), start_share=share)
            elig = V.eligibility(stub, None)
        shell = P.Projection(pid, pr.name if pr else str(pid), T, None, start_share=share if (ln and ln.outs > 0)
                             else (pr.start_share if pr else 0.0))
        pv = V.PlayerValue(pid, shell.name, None, "", elig, None, shell, [s])
        pvs.append(pv)
        meta[pid] = (pv, pr is not None)
    repl = V.replacement(pvs)
    par, pts, unproj = {}, {}, {}
    for pid, (pv, projected) in meta.items():
        v, _slot = V.par_of(pv.y1, pv.elig, repl, pv.proj.start_share)
        par[pid] = v
        if projected:
            pts[pid] = pv.y1.pts_h + pv.y1.pts_p
        else:
            unproj[pid] = {"par": v, "pts": pv.y1.pts_h + pv.y1.pts_p}
    return par, pts, {"repl": repl.rate, "unprojected": unproj}


def projected_par(projs: dict[int, P.Projection], T: int, rs) -> dict[int, float]:
    pvs = V.build(projs, [], rs, years=[T])
    repl = V.replacement(pvs)
    return {pv.mlbam_id: V.par_of(pv.y1, pv.elig, repl, pv.proj.start_share)[0] for pv in pvs}, repl.rate


# ── metrics ─────────────────────────────────────────────────────────────────────────────────────────────────────


def summarize(pred_pts, act_pts, pred_par, act_par) -> dict:
    sel = (pred_par > 0) | (act_par > 0)
    return {"n": int(len(act_pts)),
            "pts_rmse": round(rmse(pred_pts, act_pts), 2), "pts_mae": round(mae(pred_pts, act_pts), 2),
            "pts_bias": round(float(np.mean(pred_pts - act_pts)), 2),
            "par_rmse": round(rmse(pred_par, act_par), 2), "par_mae": round(mae(pred_par, act_par), 2),
            "par_bias": round(float(np.mean(pred_par - act_par)), 2),
            "par_rho_positive": round(rho(pred_par[sel], act_par[sel]), 4) if sel.sum() > 2 else None,
            "n_positive": int(sel.sum())}


def bootstrap(pids, a_pts, b_pts, a_par, b_par, act_pts, act_par) -> dict:
    uniq = np.unique(pids)
    idx = {u: np.where(pids == u)[0] for u in uniq}
    rng = np.random.default_rng(SEED)
    d_pts, d_par = [], []
    for _ in range(BOOT):
        pick = rng.choice(uniq, size=len(uniq), replace=True)
        s = np.concatenate([idx[u] for u in pick])
        d_pts.append(rmse(a_pts[s], act_pts[s]) - rmse(b_pts[s], act_pts[s]))
        d_par.append(rmse(a_par[s], act_par[s]) - rmse(b_par[s], act_par[s]))
    q = lambda v: [round(float(np.percentile(v, 5)), 2), round(float(np.percentile(v, 95)), 2)]  # noqa: E731
    return {"pts": q(d_pts), "par": q(d_par)}


def run(client) -> dict:
    rs = scoring.variant(scoring.load_ruleset(), "rule")
    lines_aff, ppl_aff = L.load(client, list(range(PTS.FIRST_ASOF - 2, PTS.LAST_TARGET + 1)), (1, 11),
                                affiliated_only=True)
    lines_all, ppl_all = L.load(client, list(range(RATE_FIRST - 3, 2027)), (1, 11))
    ptable = PX.load_pitcher_season(PX.store_dir() / "derived" / "pitcher_season.parquet")
    btable = PX.load_batter_season(PX.store_dir() / "derived" / "batter_season.parquet")
    hres = sorted(HITTER_RESULTS.glob("hitter-rates-v1-*.json"))
    hitter_adopted = json.loads(hres[-1].read_text())["decision"]["adopted"] if hres else "v0b"
    print("hitter rates study adopted:", hitter_adopted, flush=True)

    res: dict = {"prereg": "studies/PREREG-values-v2.md", "run": date.today().isoformat(),
                 "hitter_study": hres[-1].name if hres else None, "hitter_adopted": hitter_adopted, "checks": {}}
    ptm, res["checks"]["playing_time"] = pt_fits(client, lines_aff, ppl_aff, rs)
    print("playing-time refit checks:", res["checks"]["playing_time"], flush=True)
    prow, hrow = rate_rows(lines_all, ppl_all, ptable, btable)
    res["checks"]["pitcher_rates_refit_all_matches_committed"] = committed_check(
        PRS.fit_all, prow, P.PITCHER_MODEL_FILE, "v1")
    print("pitcher-rate refit check:", res["checks"]["pitcher_rates_refit_all_matches_committed"], flush=True)

    S_all = sorted({T for T in TESTS} | {A + 1 for As in LATER.values() for A in As})
    projs: dict[int, dict] = {}
    for S in S_all:
        pm = rate_model(PRS.fit_all, prow, S, "v1")
        hm = rate_model(HRS.fit_all, hrow, S, hitter_adopted) if hitter_adopted != "v0b" else None
        projs[S] = pipelines(client, lines_aff, ppl_aff, S, rs, ptm, pm, hm, ptable, btable)
        print(f"projected {S}: {len(projs[S]['P0'])} players; pitcher fit rows {pm['train_rows']}"
              + (f", hitter fit rows {hm['train_rows']}" if hm else ""), flush=True)
    pipes = [p for p in PIPES if p in projs[TESTS[0]]]
    qsc = {T: Q.exact_counts(client, T) for T in TESTS}

    # h = 1: points and PAR
    cols: dict = {k: [] for k in ("pid", "T", "side", "share", "act_pts", "act_par")}
    pc = {p: {"pts": [], "par": [], "pts_h": [], "pts_p": []} for p in pipes}
    act_side: dict = {"h": [], "p": []}
    res["unprojected"], res["replacement"] = {}, {}
    for T in TESTS:
        base = projs[T]["P0"]
        act_par, act_pts, extra = realized_par(lines_aff, T, base, qsc[T], rs)
        up = extra["unprojected"]
        top = sorted(up.items(), key=lambda kv: -kv[1]["par"])[:10]
        res["unprojected"][T] = {"n": len(up), "par_sum": round(sum(v["par"] for v in up.values()), 1),
                                 "n_par_positive": sum(1 for v in up.values() if v["par"] > 0),
                                 "top": [(ppl_aff.get(pid).name if ppl_aff.get(pid) else pid, round(v["par"], 1))
                                         for pid, v in top]}
        res["replacement"][T] = {"realized": {k: round(v, 3) for k, v in extra["repl"].items()}}
        ppar, prepl = {}, {}
        for p in pipes:
            ppar[p], prepl[p] = projected_par(projs[T][p], T, rs)
        res["replacement"][T].update({p: {k: round(v, 3) for k, v in prepl[p].items()} for p in pipes})
        mlb = lines_aff.get((T, "MLB"), {})
        for pid, pr in base.items():
            side = "TW" if (pr.hitter and pr.pitcher) else ("H" if pr.hitter else "P")
            ln = mlb.get(pid)
            s, _ = realized(ln, T, bool(pr.hitter), bool(pr.pitcher), qsc[T], rs)
            cols["pid"].append(pid)
            cols["T"].append(T)
            cols["side"].append(side)
            cols["share"].append(PT.mlb_share(lines_aff, pid, T, "H" if pr.hitter else "P"))
            cols["act_pts"].append(act_pts[pid])
            cols["act_par"].append(act_par[pid])
            act_side["h"].append(s.pts_h)
            act_side["p"].append(s.pts_p)
            for p in pipes:
                h, pp = proj_points(projs[T][p][pid], T, rs)
                pc[p]["pts"].append(h + pp)
                pc[p]["pts_h"].append(h)
                pc[p]["pts_p"].append(pp)
                pc[p]["par"].append(ppar[p][pid])
    a = {k: np.array(v) for k, v in cols.items()}
    act_h, act_p = np.array(act_side["h"]), np.array(act_side["p"])
    pr_ = {p: {k: np.array(v) for k, v in d.items()} for p, d in pc.items()}

    def block(mask) -> dict:
        return {p: summarize(pr_[p]["pts"][mask], a["act_pts"][mask], pr_[p]["par"][mask], a["act_par"][mask])
                for p in pipes}

    allm = np.ones(len(a["pid"]), bool)
    res["h1"] = {"all": block(allm)}
    for T in TESTS:
        res["h1"][f"T{T}"] = block(a["T"] == T)
    h_mask = a["side"] != "P"
    p_mask = a["side"] != "H"
    res["h1"]["hitters"] = {p: {"n": int(h_mask.sum()), "pts_rmse": round(rmse(pr_[p]["pts_h"][h_mask],
                                                                                act_h[h_mask]), 2)} for p in pipes}
    res["h1"]["pitchers"] = {p: {"n": int(p_mask.sum()), "pts_rmse": round(rmse(pr_[p]["pts_p"][p_mask],
                                                                                 act_p[p_mask]), 2)} for p in pipes}
    for name, mk in (("share=0", a["share"] == 0), ("share<0.5", (a["share"] > 0) & (a["share"] < 0.5)),
                     ("0.5<=share<1", (a["share"] >= 0.5) & (a["share"] < 1)), ("share=1", a["share"] == 1)):
        res["h1"][name] = block(mk)
    res["h1"]["top450"] = {}
    for p in pipes:
        top = np.zeros(len(a["pid"]), bool)
        for T in TESTS:
            idx = np.where(a["T"] == T)[0]
            top[idx[np.argsort(-pr_[p]["par"][idx], kind="mergesort")[:TOP]]] = True
        res["h1"]["top450"][p] = {"n": int(top.sum()),
                                  "pts_rmse": round(rmse(pr_[p]["pts"][top], a["act_pts"][top]), 2),
                                  "par_rho": round(rho(pr_[p]["par"][top], a["act_par"][top]), 4)}
    pairs = [("P1", "P0"), ("P2", "P1"), ("P0s", "P1"), ("P0s", "P0"), ("P3", "P2"), ("P3", "P0")]
    res["h1"]["bootstrap"] = {f"{x}-{y}": bootstrap(a["pid"], pr_[x]["pts"], pr_[y]["pts"], pr_[x]["par"],
                                                    pr_[y]["par"], a["act_pts"], a["act_par"])
                              for x, y in pairs if x in pipes and y in pipes}

    # h = 2, 3 (secondary): later seasons as value.season_lines builds them
    res["later"] = {}
    for h, As in LATER.items():
        pts = {p: [] for p in pipes}
        act = []
        for A in As:
            S, T = A + 1, A + h
            mlb = lines_aff.get((T, "MLB"), {})
            for pid, pr in projs[S]["P0"].items():
                s, _ = realized(mlb.get(pid), T, bool(pr.hitter), bool(pr.pitcher), qsc[T], rs)
                act.append(s.pts_h + s.pts_p)
                for p in pipes:
                    x, y = proj_points(projs[S][p][pid], T, rs)
                    pts[p].append(x + y)
        act_a = np.array(act)
        res["later"][str(h)] = {p: {"n": len(act), "pts_rmse": round(rmse(np.array(v), act_a), 2),
                                    "pts_bias": round(float(np.mean(np.array(v) - act_a)), 2)} for p, v in pts.items()}

    # The pre-registered decisions.
    prim = {p: res["h1"]["all"][p] for p in pipes}

    def lower_both(x, y):
        return prim[x]["pts_rmse"] < prim[y]["pts_rmse"] and prim[x]["par_rmse"] < prim[y]["par_rmse"]

    def worse_both(x, y):
        return prim[x]["pts_rmse"] > prim[y]["pts_rmse"] and prim[x]["par_rmse"] > prim[y]["par_rmse"]

    def step(x, y):
        return "taken out" if worse_both(x, y) else ("stands" if lower_both(x, y) else "stands, mixed")

    dec = {"1_P1_vs_P0": step("P1", "P0"), "1_P2_vs_P1": step("P2", "P1"),
           "2_triple_a_fix": "P0s replaces playing-time v1 at h = 1" if lower_both("P0s", "P1")
           else "playing-time v1 stays"}
    if "P3" in pipes:
        dec["3_hitter_rates"] = (f"hitter rates {hitter_adopted} goes into the tools" if lower_both("P3", "P2")
                                 else "hitter rates stay v0b")
    else:
        dec["3_hitter_rates"] = "not run: the hitter-rates study adopted neither model"
    res["decisions"] = dec
    return res


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json")
    args = ap.parse_args()
    res = run(PoliteClient())
    out = Path(args.json) if args.json else HERE / "results" / f"values-v2-{res['run']}.json"
    out.write_text(json.dumps(res, indent=1, default=str))
    print(json.dumps({k: res[k] for k in ("checks", "decisions")}, indent=1, default=str))
    for k in ("all", "T2025", "T2026", "hitters", "pitchers"):
        print(k, {p: (v.get("pts_rmse"), v.get("par_rmse")) for p, v in res["h1"][k].items()})
    print("later", res["later"])
    print("results:", out)


if __name__ == "__main__":
    main()
