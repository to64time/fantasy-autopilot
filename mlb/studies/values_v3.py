"""Player values v3: replacement levels from seasons as they happened (R1) against the projections' own (R0), as
pre-registered in studies/PREREG-values-v3.md (committed before this file was written). Test seasons 2024 (unseen),
2025 and 2026; the projections are values v2's P2 (today's build) and, for decision 2, P3 (with hitter rates v1).

Inputs: as `values_v2.py`, plus MLB's day lines for 2022-2024 quality starts (`qs.exact_counts`, cached once fetched).

Run: .venv/bin/python studies/values_v3.py [--json out.json] [--no-write]
Each new season, once the two seasons before it are complete (decision 3's file for that season, nothing else run):
     .venv/bin/python studies/values_v3.py --replacement 2028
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

from fa_mlb import lines as L, pitches as PX, pt as PT, qs as Q, scoring, value as V  # noqa: E402
from fa_mlb.http import PoliteClient  # noqa: E402

import hitter_rates_v1 as HRS  # noqa: E402
import pitcher_rates_v1 as PRS  # noqa: E402
import playing_time_v1 as PTS  # noqa: E402
import values_v2 as VV  # noqa: E402

TESTS = (2024, 2025, 2026)
SLOTS = ("C", "SS", "2B", "3B", "1B", "OF", "UT", "SP", "RP")
TOP = 450
MODEL_DIR = HERE.parent / "models"

rmse, rho = VV.rmse, VV.rho


def prior_seasons(T: int, n: int = 2) -> list[int]:
    out, y = [], T - 1
    while len(out) < n:
        if y != 2020:
            out.append(y)
        y -= 1
    return out


def pt_model(rows, max_target: int) -> dict:
    """Playing-time v1's arms (M2a) refitted on the build rows with targets through `max_target`."""
    fits: dict = {"H": {}, "P": {}}
    for side in PT.SIDES:
        for h in PT.HORIZONS:
            sel = [r for r in rows if r.side == side and h in r.y and PTS.usable(r.A) and r.A + h <= max_target]
            fits[side][str(h)] = PT.fit_arm("M2a", *PTS._xy(sel, side, h), side)
    return {"decisions": {s: {"1": "M2", "2": "M2", "3": "M2"} for s in PT.SIDES}, "fits": fits}


def realized_rates(lines, Y: int, qsc: dict, rs) -> dict[str, float]:
    """Season Y's replacement rates on every MLB player (values v2's realized machinery, no projections)."""
    _par, _pts, extra = VV.realized_par(lines, Y, {}, qsc, rs)
    return dict(extra["repl"])


def r1_rates(lines, T: int, qsc_all: dict, rs) -> tuple[dict[str, float], dict]:
    ys = prior_seasons(T)
    by = {Y: realized_rates(lines, Y, qsc_all[Y], rs) for Y in ys}
    return {s: float(np.mean([by[Y][s] for Y in ys])) for s in SLOTS}, by


def par_with(projs, T: int, rs, rates: dict[str, float] | None) -> dict[int, float]:
    pvs = V.build(projs, [], rs, years=[T])
    repl = V.replacement(pvs) if rates is None else V.Replacement(dict(rates), {})
    return {pv.mlbam_id: V.par_of(pv.y1, pv.elig, repl, pv.proj.start_share)[0] for pv in pvs}


def summ(pred, act, sel_side=None) -> dict:
    pred, act = np.asarray(pred, float), np.asarray(act, float)
    pos = (pred > 0) | (act > 0)
    return {"n": int(len(act)), "rmse": round(rmse(pred, act), 3), "bias": round(float(np.mean(pred - act)), 3),
            "rho_positive": round(rho(pred[pos], act[pos]), 4) if pos.sum() > 2 else None}


def run(client, write: bool) -> dict:
    rs = scoring.variant(scoring.load_ruleset(), "rule")
    lines_aff, ppl_aff = L.load(client, list(range(PTS.FIRST_ASOF - 2, PTS.LAST_TARGET + 1)), (1, 11),
                                affiliated_only=True)
    lines_all, ppl_all = L.load(client, list(range(VV.RATE_FIRST - 3, 2027)), (1, 11))
    ptable = PX.load_pitcher_season(PX.store_dir() / "derived" / "pitcher_season.parquet")
    btable = PX.load_batter_season(PX.store_dir() / "derived" / "batter_season.parquet")
    qsc = {Y: Q.exact_counts(client, Y) for Y in range(2022, 2027)}

    rows = []
    for A in range(PTS.FIRST_ASOF, PTS.LAST_TARGET):
        if PTS.usable(A):
            rows += PTS.build_rows(client, lines_aff, ppl_aff, rs, A)
    ptm = {2024: pt_model(rows, 2023), 2025: pt_model(rows, 2024), 2026: pt_model(rows, 2024)}
    prow, hrow = VV.rate_rows(lines_all, ppl_all, ptable, btable)

    res: dict = {"prereg": "studies/PREREG-values-v3.md", "run": date.today().isoformat(), "r1": {}, "seasons": {},
                 "checks": {}}
    cols: dict = {k: [] for k in ("T", "pid", "side", "act_par", "act_pts", "p2_pts", "p3_pts", "p2_r0", "p2_r1",
                                  "p3_r0", "p3_r1")}
    for T in TESTS:
        pm = VV.rate_model(PRS.fit_all, prow, T, "v1")
        hm = VV.rate_model(HRS.fit_all, hrow, T, "v1")
        pipes = VV.pipelines(client, lines_aff, ppl_aff, T, rs, ptm[T], pm, hm, ptable, btable)
        base, p2, p3 = pipes["P0"], pipes["P2"], pipes["P3"]
        act_par, act_pts, extra = VV.realized_par(lines_aff, T, base, qsc[T], rs)
        rates, by = r1_rates(lines_aff, T, qsc, rs)
        res["r1"][T] = {"rates": {k: round(v, 4) for k, v in rates.items()},
                        "seasons": {Y: {k: round(v, 4) for k, v in r.items()} for Y, r in by.items()},
                        "realized_T": {k: round(v, 4) for k, v in extra["repl"].items()}}
        par = {"p2_r0": par_with(p2, T, rs, None), "p2_r1": par_with(p2, T, rs, rates),
               "p3_r0": par_with(p3, T, rs, None), "p3_r1": par_with(p3, T, rs, rates)}
        for pid, pr in base.items():
            cols["T"].append(T)
            cols["pid"].append(pid)
            cols["side"].append("P" if (pr.pitcher and not pr.hitter) else "H")
            cols["act_par"].append(act_par[pid])
            cols["act_pts"].append(act_pts[pid])
            for name, pj in (("p2_pts", p2), ("p3_pts", p3)):
                h, p = VV.proj_points(pj[pid], T, rs)
                cols[name].append(h + p)
            for k, d in par.items():
                cols[k].append(d[pid])
        print(f"{T}: {len(base)} players; R1 from {prior_seasons(T)}: "
              + ", ".join(f"{k} {v:.2f}" for k, v in rates.items()), flush=True)
    a = {k: np.array(v) for k, v in cols.items()}

    def block(mask) -> dict:
        out = {k: summ(a[k][mask], a["act_par"][mask]) for k in ("p2_r0", "p2_r1", "p3_r0", "p3_r1")}
        out["points"] = {k: round(rmse(a[k][mask], a["act_pts"][mask]), 3) for k in ("p2_pts", "p3_pts")}
        return out

    allm = np.ones(len(a["T"]), bool)
    res["pooled"] = block(allm)
    for T in TESTS:
        res["seasons"][T] = block(a["T"] == T)
    res["hitters"] = block(a["side"] == "H")
    res["pitchers"] = block(a["side"] == "P")
    res["top450"] = {}
    for k in ("p2_r0", "p2_r1", "p3_r1"):
        top = np.zeros(len(a["T"]), bool)
        for T in TESTS:
            idx = np.where(a["T"] == T)[0]
            top[idx[np.argsort(-a[k][idx], kind="mergesort")[:TOP]]] = True
        res["top450"][k] = summ(a[k][top], a["act_par"][top])
    # v2's P2 on 2025-26 must come back as it was (the same fits, the same realized PAR)
    m = a["T"] >= 2025
    res["checks"]["p2_r0_2025_26_par_rmse"] = round(rmse(a["p2_r0"][m], a["act_par"][m]), 2)

    # The pre-registered decisions.
    P, S = res["pooled"], res["seasons"]
    r1_wins = (P["p2_r1"]["rmse"] < P["p2_r0"]["rmse"]
               and sum(S[T]["p2_r1"]["rmse"] < S[T]["p2_r0"]["rmse"] for T in TESTS) >= 2
               and S[2024]["p2_r1"]["rmse"] < S[2024]["p2_r0"]["rmse"])
    dec = {"1_replacement": "R1 replaces R0" if r1_wins else "R0 stays"}
    if r1_wins:
        h_wins = (P["points"]["p3_pts"] < P["points"]["p2_pts"] and P["p3_r1"]["rmse"] < P["p2_r1"]["rmse"]
                  and sum(S[T]["p3_r1"]["rmse"] < S[T]["p2_r1"]["rmse"] for T in TESTS) >= 2)
        dec["2_hitter_rates"] = "hitter rates v1 goes into the tools" if h_wins else "hitter rates stay v0b"
    else:
        dec["2_hitter_rates"] = "not tested (R1 not adopted)"
    res["decisions"] = dec

    if r1_wins and write:
        res["model_file"] = str(write_replacement(client, lines_aff, qsc, 2027))
    return res


def unfinished(seasons, today: date | None = None) -> list[int]:
    """The seasons whose numbers can still change: the season's window (through Nov 30) is open or settling, by the
    same rule the cache uses (`http.window`)."""
    from fa_mlb.http import window

    return [Y for Y in seasons if window(date(Y, 11, 30), today=today)["max_age"] is not None]


def write_replacement(client, lines, qsc: dict, season: int, today: date | None = None) -> Path:
    """Decision 3: the realized replacement rates of the two seasons before `season`, in both scoring readings.
    Refused while either season is unfinished: a partial season averaged in would move every value above replacement,
    and the file would only say which seasons it used (audit B-67)."""
    ys = prior_seasons(season)
    open_ = unfinished(ys, today)
    if open_:
        raise ValueError(f"replacement-{season}.json needs the whole of {', '.join(map(str, ys))}; "
                         f"{', '.join(map(str, open_))} is not over yet")
    body: dict = {"season": season, "seasons": ys, "prereg": "studies/PREREG-values-v3.md",
                  "how": "value.replacement on every MLB player's actual season (values_v2.realized_par), "
                         "quality starts from MLB's day lines (qs.exact_counts), each slot's rate averaged",
                  "fitted": date.today().isoformat(), "libraries": PT.library_versions(), "readings": {}}
    for variant in ("rule", "observed"):
        rs = scoring.variant(scoring.load_ruleset(), variant)
        by = {Y: realized_rates(lines, Y, qsc[Y], rs) for Y in ys}
        body["readings"][variant] = {"rates": {s: round(float(np.mean([by[Y][s] for Y in ys])), 6) for s in SLOTS},
                                     "by_season": {str(Y): {s: round(by[Y][s], 6) for s in SLOTS} for Y in ys}}
    body["checksum"] = PT.checksum(body)
    path = MODEL_DIR / f"replacement-{season}.json"
    from fa_mlb.http import write_atomic

    write_atomic(path, json.dumps(body, indent=1) + "\n")
    return path


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json")
    ap.add_argument("--no-write", dest="no_write", action="store_true")
    ap.add_argument("--replacement", type=int, metavar="SEASON",
                    help="only write models/replacement-<SEASON>.json from the two seasons before it")
    args = ap.parse_args()
    client = PoliteClient()
    if args.replacement:
        ys = prior_seasons(args.replacement)
        if unfinished(ys):
            raise SystemExit(f"--replacement {args.replacement}: {', '.join(map(str, unfinished(ys)))} is not over yet")
        lines_aff, _ = L.load(client, ys, (1, 11), affiliated_only=True)
        print(write_replacement(client, lines_aff, {Y: Q.exact_counts(client, Y) for Y in ys}, args.replacement))
        return
    res = run(client, write=not args.no_write)
    out = Path(args.json) if args.json else HERE / "results" / f"values-v3-{res['run']}.json"
    out.write_text(json.dumps(res, indent=1, default=str))
    print(json.dumps({k: res[k] for k in ("checks", "decisions")}, indent=1, default=str))
    for k in ("pooled",):
        print(k, json.dumps(res[k]))
    for T in TESTS:
        print(T, json.dumps(res["seasons"][T]))
    print("hitters", json.dumps(res["hitters"]))
    print("pitchers", json.dumps(res["pitchers"]))
    print("top450", json.dumps(res["top450"]))
    print("results:", out)


if __name__ == "__main__":
    main()
