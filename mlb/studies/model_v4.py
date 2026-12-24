"""Model v4, batch 1: quality starts v2, parks and Triple-A leagues, aging by stat, upside in the values, as
pre-registered in studies/PREREG-model-v4.md (committed before this file was written).

Every projected season S in 2018-2026 (no 2020) is made from what was known after S-1, for each build; test seasons
2023 (unseen end to end), 2024, 2025 and 2026. The stages run in order, each on the build the stages before it left.

Inputs: MLB and Triple-A season lines 2006-2026 (the 2006-2008 MLB ones for the aging curves only), the 40-man rosters
and transactions of each as-of season, the pitch store (rate features, park factors and mixes), MLB's game list and
day lines in /mnt/project-files/mlb-pitching (venues; exact quality starts).

Run: .venv/bin/python studies/model_v4.py [--json out.json] [--stage N] [--no-write]
     (FA_MLB_V4_CACHE: a folder for the slow inputs between runs; default /home/user/v4cache, safe to delete)
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import pickle
import sys
import time
from dataclasses import dataclass, replace
from datetime import date
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "src"))
sys.path.insert(0, str(HERE))

from fa_mlb import aging as AG, lines as L, parks as PK, pitch_features as PF, pitches as PX  # noqa: E402
from fa_mlb import project as P, pt as PT, qs as Q, scoring, value as V  # noqa: E402
from fa_mlb.http import PoliteClient  # noqa: E402

import hitter_rates_v1 as HRS  # noqa: E402
import pitcher_rates_v1 as PRS  # noqa: E402
import playing_time_v1 as PTS  # noqa: E402
import values_v2 as VV  # noqa: E402
import values_v3 as V3  # noqa: E402

TESTS = (2023, 2024, 2025, 2026)
SEASONS = (2018, 2019, 2021, 2022, 2023, 2024, 2025, 2026)
RATE_SEASONS = tuple(T for T in range(2017, 2027) if T != 2020)
AGING_FIRST = 2006
QS_MIN_STARTS = 5
UP_MIN_ROWS = 300
UP_YOUNG = 25
GROUPS = ("H", "SP", "RP")
CACHE = Path(os.environ.get("FA_MLB_V4_CACHE", "/home/user/v4cache"))
MODEL_DIR = HERE.parent / "models"

rmse = VV.rmse


def cached(name: str, fn):
    CACHE.mkdir(parents=True, exist_ok=True)
    p = CACHE / f"{name}.pkl"
    if p.exists():
        return pickle.loads(p.read_bytes())
    v = fn()
    p.write_bytes(pickle.dumps(v))
    return v


@dataclass(frozen=True)
class Cfg:
    name: str
    qs: str = "v1"  # v1 | v2
    depth: str = "pooled"  # pooled | last
    parks: bool = False
    aging: str = "flat"  # flat | all | later


# ── inputs ─────────────────────────────────────────────────────────────────────────────────────────────────────


class Data:
    def __init__(self, client):
        t0 = time.time()
        self.client = client
        self.rs = scoring.variant(scoring.load_ruleset(), "rule")
        self.lines_aff, self.ppl_aff = cached("lines_aff", lambda: L.load(
            client, list(range(PTS.FIRST_ASOF - 2, 2027)), (1, 11), affiliated_only=True))
        self.lines_all, self.ppl_all = cached("lines_all", lambda: L.load(
            client, list(range(RATE_SEASONS[0] - 3, 2027)), (1, 11)))
        old, old_ppl = cached("lines_old", lambda: L.load(client, list(range(AGING_FIRST, PTS.FIRST_ASOF - 2)), (1,)))
        self.aging_lines = {k: v for k, v in {**old, **self.lines_aff}.items() if k[1] == "MLB"}
        self.aging_ppl = {**old_ppl, **self.ppl_aff}
        self.ptable = PX.load_pitcher_season(PX.store_dir() / "derived" / "pitcher_season.parquet")
        self.btable = PX.load_batter_season(PX.store_dir() / "derived" / "batter_season.parquet")
        self.pby, self.pmeans = PF.by_pitcher(self.ptable), PF.level_means(self.ptable)
        self.bby, self.bmeans = PF.by_pitcher(self.btable), PF.level_means(self.btable, PF.BATTER_FEATURES)
        self.qsc = {Y: Q.counts_from_day_lines(Y) for Y in range(2015, 2027)}
        self.shares = {Y: Q.league_share(c) for Y, c in self.qsc.items()}
        self.pt_rows = cached("pt_rows", lambda: [r for A in range(PTS.FIRST_ASOF, PTS.LAST_TARGET) if PTS.usable(A)
                                                  for r in PTS.build_rows(client, self.lines_aff, self.ppl_aff,
                                                                          self.rs, A)])
        self.asof = {S: PT.load_asof(client, S - 1) for S in SEASONS}
        self.teams = {S: PK.team_at(client, S - 1) for S in SEASONS}
        self.parks = cached("parks", lambda: PK.build(client))
        self.ptm = cached("ptm", lambda: {S: V3.pt_model(self.pt_rows, S - 1) for S in SEASONS})
        self.r1 = cached("r1", lambda: {S: V3.r1_rates(self.lines_aff, S, self.qsc, self.rs)[0] for S in SEASONS})
        self._neutral: dict = {}
        print(f"inputs ready in {time.time() - t0:.0f} s", flush=True)

    def lines(self, which: str, parks: bool):
        src = self.lines_aff if which == "aff" else self.lines_all
        if not parks:
            return src
        if which not in self._neutral:
            self._neutral[which] = PK.neutralize(src, self.parks)
        return self._neutral[which]

    def curves(self, S: int) -> dict:
        key = f"aging_{S}"
        if not hasattr(self, "_curves"):
            self._curves = {}
        if key not in self._curves:
            self._curves[key] = AG.fit(self.aging_lines, self.aging_ppl, AGING_FIRST, S - 1)
        return self._curves[key]


# ── one build ──────────────────────────────────────────────────────────────────────────────────────────────────


def set_flags(D: Data, cfg: Cfg, S: int) -> None:
    P.DEPTH_TARGET = cfg.depth
    curves = D.curves(S) if cfg.aging != "flat" else None
    P.AGING_H1 = curves if cfg.aging == "all" else None
    P.AGING_LATER = curves


def reset_flags() -> None:
    P.DEPTH_TARGET, P.AGING_H1, P.AGING_LATER = "pooled", None, None
    Q.QS_IN_USE = Q.QS_V1


def rate_rows(D: Data, cfg: Cfg) -> tuple[dict, dict]:
    lines = D.lines("all", cfg.parks)
    prow, hrow = {}, {}
    for T in RATE_SEASONS:
        set_flags(D, cfg, T)
        projs = P.project_all(lines, D.ppl_all, T, level_target=True, pitcher_model=None)
        prow[T] = VV._prs_rows(T, lines, D.pby, D.pmeans, projs)
        hrow[T] = HRS.season_rows(T, lines, D.ppl_all, D.bby, D.bmeans, projs=projs)
    reset_flags()
    return prow, hrow


def qs_fit_for(cfg: Cfg, S: int, qs_rows: dict, shares: dict) -> dict:
    if cfg.qs == "v1":
        return Q.QS_V1
    train_seasons = [s for s in qs_rows if s < S and s != 2020]
    if len(train_seasons) < 2:
        return Q.QS_V1
    fit = Q.fit_v2([r for s in train_seasons for r in qs_rows[s]])
    return {**fit, "env": Q.env_for(S, shares), "train_seasons": train_seasons}


def project_season(D: Data, cfg: Cfg, S: int, prow: dict, hrow: dict, qs_fit: dict) -> dict[int, P.Projection]:
    set_flags(D, cfg, S)
    Q.QS_IN_USE = qs_fit
    pm = VV.rate_model(PRS.fit_all, prow, S, "v1")
    hm = VV.rate_model(HRS.fit_all, hrow, S, "v1")
    base = P.project_all(D.lines("aff", cfg.parks), D.ppl_aff, S, pitcher_model=None)
    PT.apply(base, D.lines_aff, D.asof[S], D.ptm[S], D.rs)
    P.apply_pitcher_model(base, pm, D.ptable)
    P.apply_hitter_model(base, hm, D.btable)
    if cfg.parks:
        PK.apply_target(base, D.parks, S, D.teams[S])
    return base


def role_of(pr: P.Projection) -> str:
    if pr.hitter and pr.pitcher:
        return "TWP"
    if pr.hitter:
        return "H"
    return "SP" if pr.start_share >= 0.5 else "RP"


def score_season(D: Data, S: int, projs: dict[int, P.Projection], cfg: Cfg) -> dict:
    """Projected points, PAR (R1) and the margin before the floor, h = 1; points h = 2, 3 (under the build's later
    aging); one entry per projected player."""
    rs = D.rs
    pvs = V.build(projs, [], rs, years=[S])
    repl = V.Replacement(dict(D.r1[S]), {})
    out = {}
    for pv in pvs:
        pr = pv.proj
        h, p = VV.proj_points(pr, S, rs)
        par, _ = V.par_of(pv.y1, pv.elig, repl, pr.start_share)
        later = {}
        for k in (2, 3):
            T = S + k - 1
            if T <= 2026 and T != 2020:
                x, y = VV.proj_points(pr, T, rs)
                later[k] = x + y
        out[pv.mlbam_id] = {"pts_h": h, "pts_p": p, "pts": h + p, "par": par,
                            "margin": V.par_margin(pv.y1, pv.elig, repl, pr.start_share),
                            "role": role_of(pr), "age": pr.age, "later": later}
    return out


def realized_for(D: Data, S: int, projs: dict[int, P.Projection]) -> dict:
    """What happened in S (and the points of S+1, S+2) for every projected player: the same for every build."""
    def make():
        act_par, act_pts, _ = VV.realized_par(D.lines_aff, S, projs, D.qsc[S], D.rs)
        mlb = D.lines_aff.get((S, "MLB"), {})
        out = {}
        for pid, pr in projs.items():
            s, _ = VV.realized(mlb.get(pid), S, bool(pr.hitter), bool(pr.pitcher), D.qsc[S], D.rs)
            later = {}
            for k in (2, 3):
                T = S + k - 1
                if T <= 2026 and T != 2020:
                    st, _ = VV.realized(D.lines_aff.get((T, "MLB"), {}).get(pid), T, bool(pr.hitter),
                                        bool(pr.pitcher), D.qsc[T], D.rs)
                    later[k] = st.pts_h + st.pts_p
            out[pid] = {"pts_h": s.pts_h, "pts_p": s.pts_p, "pts": act_pts[pid], "par": act_par[pid],
                        "later": later}
        return out
    return cached(f"realized_{S}", make)


def run_build(D: Data, cfg: Cfg) -> dict:
    """{S: {pid: projected row}} for every S, the quality-start fits used, and this build's QS training rows."""
    def make():
        t0 = time.time()
        prow, hrow = rate_rows(D, cfg)
        qs_rows: dict = {}
        res: dict = {"rows": {}, "qs_fits": {}}
        for S in SEASONS:
            fit = qs_fit_for(cfg, S, qs_rows, D.shares)
            res["qs_fits"][S] = {k: v for k, v in fit.items()}
            projs = project_season(D, cfg, S, prow, hrow, fit)
            env = Q.env_for(S, D.shares)
            qs_rows[S] = [{"era": pr.era, "ipgs": pr.ip_per_gs, "env": env, "qs": D.qsc[S][pid]["qs"],
                           "gs": D.qsc[S][pid]["gs"]}
                          for pid, pr in projs.items()
                          if pr.pitcher and pid in D.qsc[S] and D.qsc[S][pid]["gs"] >= QS_MIN_STARTS]
            res["rows"][S] = score_season(D, S, projs, cfg)
            realized_for(D, S, projs)
            reset_flags()
            print(f"  {cfg.name} {S}: {len(projs)} projected ({time.time() - t0:.0f} s)", flush=True)
        res["qs_rows"] = qs_rows
        return res
    return cached(f"build_{cfg.name}", make)


# ── metrics ────────────────────────────────────────────────────────────────────────────────────────────────────


def frame(D: Data, build: dict, par_key: str = "par", seasons=TESTS) -> dict[str, np.ndarray]:
    cols: dict = {k: [] for k in ("T", "pid", "role", "age", "pts", "pts_side", "par", "margin",
                                  "a_pts", "a_pts_side", "a_par")}
    for S in seasons:
        act = cached(f"realized_{S}", lambda: None)
        for pid, r in build["rows"][S].items():
            a = act[pid]
            cols["T"].append(S)
            cols["pid"].append(pid)
            cols["role"].append(r["role"])
            cols["age"].append(r["age"] if r["age"] is not None else np.nan)
            cols["pts"].append(r["pts"])
            cols["pts_side"].append(r["pts_h"] if r["role"] == "H" else r["pts_p"])
            cols["par"].append(r[par_key] if par_key in r else r["par"])
            cols["margin"].append(r["margin"])
            cols["a_pts"].append(a["pts"])
            cols["a_pts_side"].append(a["pts_h"] if r["role"] == "H" else a["pts_p"])
            cols["a_par"].append(a["par"])
    return {k: np.array(v) for k, v in cols.items()}


def metrics(f: dict, par=None) -> dict:
    par = f["par"] if par is None else par
    out = {"pooled": {"n": int(len(f["T"])), "pts_rmse": rmse(f["pts"], f["a_pts"]),
                      "par_rmse": rmse(par, f["a_par"]), "pts_bias": float(np.mean(f["pts"] - f["a_pts"])),
                      "par_bias": float(np.mean(par - f["a_par"]))},
           "seasons": {}, "groups": {}}
    for T in TESTS:
        m = f["T"] == T
        out["seasons"][T] = {"n": int(m.sum()), "pts_rmse": rmse(f["pts"][m], f["a_pts"][m]),
                             "par_rmse": rmse(par[m], f["a_par"][m])}
    for g in GROUPS:
        m = f["role"] == g
        out["groups"][g] = {"n": int(m.sum()), "pts_rmse": rmse(f["pts_side"][m], f["a_pts_side"][m]),
                            "par_rmse": rmse(par[m], f["a_par"][m])}
    top = np.zeros(len(f["T"]), bool)
    for T in TESTS:
        idx = np.where(f["T"] == T)[0]
        top[idx[np.argsort(-par[idx], kind="mergesort")[:450]]] = True
    out["top450"] = {"par_rmse": rmse(par[top], f["a_par"][top]), "rho": VV.rho(par[top], f["a_par"][top])}
    return out


def later_metrics(D: Data, build: dict) -> dict:
    out = {}
    for k in (2, 3):
        pred, act, per = [], [], {}
        for S in SEASONS:
            T = S + k - 1
            if T not in TESTS:
                continue
            a = cached(f"realized_{S}", lambda: None)
            p_, a_ = [], []
            for pid, r in build["rows"][S].items():
                if k in r["later"]:
                    p_.append(r["later"][k])
                    a_.append(a[pid]["later"][k])
            per[T] = rmse(p_, a_)
            pred += p_
            act += a_
        out[k] = {"n": len(act), "pts_rmse": rmse(pred, act), "by_target": per}
    return out


def gate(new: dict, old: dict, points: bool = True) -> dict:
    P_, O = new["pooled"], old["pooled"]
    wins = [T for T in TESTS if new["seasons"][T]["par_rmse"] < old["seasons"][T]["par_rmse"]]
    worst = {g: {"pts": new["groups"][g]["pts_rmse"] / old["groups"][g]["pts_rmse"] - 1,
                 "par": new["groups"][g]["par_rmse"] / old["groups"][g]["par_rmse"] - 1} for g in GROUPS}
    c1 = (P_["pts_rmse"] < O["pts_rmse"] if points else True) and P_["par_rmse"] < O["par_rmse"]
    c2 = len(wins) >= 3 and 2023 in wins
    c3 = all(w["par"] <= 0.02 and (w["pts"] <= 0.02 if points else True) for w in worst.values())
    return {"pooled_lower": c1, "par_seasons_won": wins, "seasons_rule": c2, "groups_change": worst,
            "groups_rule": c3, "pass": bool(c1 and c2 and c3)}


def extra(D: Data, build: dict) -> dict:
    """Secondary numbers: Rockies and Pacific Coast League players (points per row, not deciding)."""
    out = {}
    f = frame(D, build)
    col = np.array([D.teams[T].get(pid) == 115 for T, pid in zip(f["T"], f["pid"])])
    pcl = np.array([D.parks.line_league.get((T - 1, pid, "H" if r == "H" else "P")) == 112
                    and pid in D.lines_aff.get((T - 1, "AAA"), {}) for T, pid, r in zip(f["T"], f["pid"], f["role"])])
    for name, m in (("rockies", col), ("pcl_last_season", pcl)):
        out[name] = {"n": int(m.sum()), "pts_rmse": rmse(f["pts"][m], f["a_pts"][m]),
                     "pts_bias": float(np.mean(f["pts"][m] - f["a_pts"][m])) if m.any() else None}
    return out


# ── stage 4: the upside map ────────────────────────────────────────────────────────────────────────────────────


def isotonic(x: np.ndarray, y: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Pool-adjacent-violators: the increasing step fit of y on x, as (knots x, fitted y) at the sorted x's."""
    o = np.argsort(x, kind="mergesort")
    xs, ys = x[o], y[o].astype(float)
    vals, wts, starts = [], [], []
    for i, v in enumerate(ys):
        vals.append(v)
        wts.append(1.0)
        starts.append(i)
        while len(vals) > 1 and vals[-2] > vals[-1]:
            w = wts[-2] + wts[-1]
            v2 = (vals[-2] * wts[-2] + vals[-1] * wts[-1]) / w
            vals[-2:] = [v2]
            wts[-2:] = [w]
            starts.pop()
    fit = np.empty(len(ys))
    bounds = starts + [len(ys)]
    for j, v in enumerate(vals):
        fit[bounds[j]:bounds[j + 1]] = v
    return xs, fit


def iso_predict(model: tuple[np.ndarray, np.ndarray], x: np.ndarray) -> np.ndarray:
    xs, fit = model
    return np.interp(x, xs, fit)  # flat beyond the ends (out of bounds clipped)


def up_group(role: str, age) -> tuple[str, str]:
    side = "H" if role in ("H", "TWP") else role
    young = age is not None and not (isinstance(age, float) and np.isnan(age)) and age <= UP_YOUNG
    return side, ("young" if young else "older")


def up_maps(D: Data, build: dict, train_seasons: list[int]) -> dict:
    rows: dict = {}
    for S in train_seasons:
        act = cached(f"realized_{S}", lambda: None)
        for pid, r in build["rows"][S].items():
            side, band = up_group(r["role"], r["age"])
            rows.setdefault((side, band), []).append((r["margin"], act[pid]["par"]))
    maps = {}
    for side in GROUPS:
        pooled = rows.get((side, "young"), []) + rows.get((side, "older"), [])
        for band in ("young", "older"):
            use = rows.get((side, band), [])
            if len(use) < UP_MIN_ROWS:
                use = pooled
            x = np.array([u[0] for u in use])
            y = np.array([u[1] for u in use])
            maps[(side, band)] = isotonic(x, y)
    return maps


def apply_up(D: Data, build: dict) -> dict:
    """Each test season's value PAR from the map trained on the seasons before it (2018..S-1, no 2020)."""
    out = copy.deepcopy(build)
    for S in TESTS:
        maps = up_maps(D, build, [s for s in SEASONS if s < S])
        for pid, r in out["rows"][S].items():
            side, band = up_group(r["role"], r["age"])
            r["par_up"] = float(max(0.0, iso_predict(maps[(side, band)], np.array([r["margin"]]))[0]))
    return out


# ── the stages ─────────────────────────────────────────────────────────────────────────────────────────────────


def summarize(m: dict) -> dict:
    def rnd(x):
        if isinstance(x, dict):
            return {k: rnd(v) for k, v in x.items()}
        if isinstance(x, (float, np.floating)):
            return round(float(x), 3)
        return x
    return rnd(m)


def run(client, upto: int = 4) -> dict:
    D = Data(client)
    res: dict = {"prereg": "studies/PREREG-model-v4.md", "run": date.today().isoformat(), "checks": {}, "stages": {}}
    # Checks: the day-line quality starts against MLB's day requests where both exist.
    res["checks"]["qs_day_lines"] = {}
    for Y in (2023, 2024, 2025, 2026):
        a = Q.exact_counts(client, Y)
        b = D.qsc[Y]
        res["checks"]["qs_day_lines"][Y] = sum(1 for k in set(a) | set(b) if a.get(k) != b.get(k))
    res["checks"]["league_qs_share"] = {Y: round(v, 4) for Y, v in D.shares.items()}

    cur = Cfg("B0")
    b0 = run_build(D, cur)
    m_cur = metrics(frame(D, b0))
    res["baseline"] = summarize({"h1": m_cur, "later": later_metrics(D, b0), "extra": extra(D, b0)})
    res["checks"]["b0_par_rmse_2024_26"] = round(rmse(*(lambda f: (f["par"][f["T"] >= 2024],
                                                                    f["a_par"][f["T"] >= 2024]))(frame(D, b0))), 3)
    res["checks"]["values_v3_p3_r1_2024_26"] = 26.885
    cur_build = b0

    # Stage 1: quality starts v2.
    st: dict = {}
    cands = {"QS2a": replace(cur, name="QS2a", qs="v2"), "QS2b": replace(cur, name="QS2b", qs="v2", depth="last")}
    passed = {}
    for k, cfg in cands.items():
        b = run_build(D, cfg)
        m = metrics(frame(D, b))
        g = gate(m, m_cur)
        st[k] = summarize({"h1": m, "gate": g, "later": later_metrics(D, b), "extra": extra(D, b),
                           "qs_fits": {S: {x: y for x, y in fit.items() if x in ("c0", "c1", "c2", "c3", "env", "b0",
                                                                                  "b_era", "train_seasons")}
                                       for S, fit in b["qs_fits"].items()}})
        if g["pass"]:
            passed[k] = (m["pooled"]["pts_rmse"], cfg, b, m)
        print(k, json.dumps(st[k]["gate"]), flush=True)
    if passed:
        k = min(passed, key=lambda x: passed[x][0])
        _, cur, cur_build, m_cur = passed[k]
        st["decision"] = f"{k} adopted"
    else:
        st["decision"] = "quality starts stay v1"
    res["stages"]["1_qs"] = st
    if upto < 2:
        return res

    # Stage 2: parks and Triple-A leagues.
    cfg = replace(cur, name=f"{cur.name}+PK", parks=True)
    b = run_build(D, cfg)
    m = metrics(frame(D, b))
    g = gate(m, m_cur)
    res["stages"]["2_parks"] = summarize({"candidate": cfg.name, "h1": m, "gate": g, "later": later_metrics(D, b),
                                          "extra": extra(D, b)})
    print("PK", json.dumps(res["stages"]["2_parks"]["gate"]), flush=True)
    if g["pass"]:
        cur, cur_build, m_cur = cfg, b, m
        res["stages"]["2_parks"]["decision"] = "parks adopted"
    else:
        res["stages"]["2_parks"]["decision"] = "no parks"
    if upto < 3:
        return res

    # Stage 3: aging by stat.
    lat_cur = later_metrics(D, cur_build)
    cfg = replace(cur, name=f"{cur.name}+AG", aging="all")
    b = run_build(D, cfg)
    m = metrics(frame(D, b))
    g = gate(m, m_cur)
    lat = later_metrics(D, b)
    later_ok = all(lat[k]["pts_rmse"] < lat_cur[k]["pts_rmse"] for k in (2, 3))
    st3 = {"candidate": cfg.name, "h1": m, "gate": g, "later": lat, "later_build": lat_cur, "later_lower": later_ok,
           "extra": extra(D, b)}
    if g["pass"] and later_ok:
        cur, cur_build, m_cur = cfg, b, m
        st3["decision"] = "aging curves adopted (all seasons)"
    else:
        cfg_l = replace(cur, name=f"{cur.name}+AGL", aging="later")
        b_l = run_build(D, cfg_l)
        lat_l = later_metrics(D, b_l)
        later_l_ok = all(lat_l[k]["pts_rmse"] < lat_cur[k]["pts_rmse"] for k in (2, 3))
        st3["later_only"] = {"candidate": cfg_l.name, "later": lat_l, "later_lower": later_l_ok,
                             "h1_same": metrics(frame(D, b_l))["pooled"]["pts_rmse"] == m_cur["pooled"]["pts_rmse"]}
        if later_l_ok:
            cur, cur_build = cfg_l, b_l
            st3["decision"] = "aging curves adopted for later seasons only (AG-later)"
        else:
            st3["decision"] = "aging stays the flat rule"
    res["stages"]["3_aging"] = summarize(st3)
    print("AG", st3["decision"], flush=True)
    if upto < 4:
        return res

    # Stage 4: upside.
    up = apply_up(D, cur_build)
    f = frame(D, up, par_key="par_up")
    m = metrics(f)
    g = gate(m, m_cur, points=False)
    res["stages"]["4_upside"] = summarize({"h1": m, "gate": g})
    res["stages"]["4_upside"]["decision"] = "upside map adopted" if g["pass"] else "values stay at the projected line"
    print("UP", json.dumps(res["stages"]["4_upside"]["gate"]), flush=True)
    res["final_build"] = cur.name
    res["final_cfg"] = cur.__dict__
    res["upside_adopted"] = bool(g["pass"])
    return res


def write_aging(client, path: Path | None = None) -> Path:
    """The adopted curves for the live tools: every MLB pair 2006-2026, by the same rules (prereg, What is written)."""
    lines_aff, ppl_aff = cached("lines_aff", lambda: L.load(
        client, list(range(PTS.FIRST_ASOF - 2, 2027)), (1, 11), affiliated_only=True))
    old, old_ppl = cached("lines_old", lambda: L.load(client, list(range(AGING_FIRST, PTS.FIRST_ASOF - 2)), (1,)))
    lines = {k: v for k, v in {**old, **lines_aff}.items() if k[1] == "MLB"}
    curves = AG.fit(lines, {**old_ppl, **ppl_aff}, AGING_FIRST, 2026)
    out = path or AG.MODEL_PATH
    out.write_text(json.dumps(AG.to_json(curves), indent=1) + "\n")
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json")
    ap.add_argument("--stage", type=int, default=4)
    ap.add_argument("--no-write", dest="no_write", action="store_true", help="results only, no model files")
    ap.add_argument("--write-aging", dest="write_aging_only", action="store_true",
                    help="only rewrite models/aging-v1.json (stage 3 adopted the curves on Dec 23 2026)")
    args = ap.parse_args()
    client = PoliteClient()
    if args.write_aging_only:
        print("aging:", write_aging(client))
        return
    res = run(client, args.stage)
    out = Path(args.json) if args.json else HERE / "results" / f"model-v4-{res['run']}.json"
    out.write_text(json.dumps(res, indent=1, default=str))
    print(json.dumps({k: v.get("decision") for k, v in res["stages"].items()}, indent=1))
    print("results:", out)
    if not args.no_write and "adopted" in res["stages"].get("3_aging", {}).get("decision", ""):
        print("aging:", write_aging(client))


if __name__ == "__main__":
    main()
