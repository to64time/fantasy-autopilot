"""Pitching matchups v1: does a start's context (opponent offense against the starter's hand, park, home or away)
improve the forecast of its FODS points beyond the pitcher's own expectation? And how often do projected starts happen?

The rules are in studies/PREREG-pitching-matchups-v1.md (committed and pushed before this ran). Run from mlb/:
    .venv/bin/python studies/pitching_matchups_v1.py
Needs the pitch store (/mnt/project-files/mlb-pitches) and the day lines (`starts.pull_lines`, in
/mnt/project-files/mlb-pitching). Writes studies/results/pitching-matchups-v1-<date>.json and, for an adopted arm,
mlb/models/pitching-matchups.json.
"""

from __future__ import annotations

import json
import sys
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

import duckdb
import numpy as np

from fa_mlb import matchups as M
from fa_mlb import scoring, starts
from fa_mlb.http import PoliteClient

SEASONS = list(range(2015, 2027))
TARGETS = [s for s in range(2016, 2027) if s != 2020]
TESTS = [2024, 2025, 2026]
ARMS = ["B0", "M1", "M2"]
SEED = 20261217
BOOT = 1000
HERE = Path(__file__).resolve().parent
MODEL_PATH = HERE.parent / "models" / "pitching-matchups.json"


def rmse(e):
    return float(np.sqrt(np.mean(e ** 2)))


def spearman(a, b):
    ra = np.argsort(np.argsort(a))
    rb = np.argsort(np.argsort(b))
    return float(np.corrcoef(ra, rb)[0, 1])


def checks(con, f: M.Frame, joins: dict) -> dict:
    out: dict = {"joins": joins}
    out["joins_ok"] = all(v["share"] is not None and v["share"] >= 0.99 for v in joins.values())
    # Team totals, 2025: pitch store vs MLB's own.
    cli = PoliteClient()
    got = cli.get("mlb_statsapi", "summary", "https://statsapi.mlb.com/api/v1/teams/stats",
                  {"season": 2025, "sportIds": 1, "group": "hitting", "stats": "season", "gameType": "R"}).json()
    mlb = {int(s["team"]["id"]): s["stat"] for s in got["stats"][0]["splits"]}
    ours = {int(r[0]): r[1:] for r in con.execute("""
      select team_id, sum(pa), sum(k), sum(hr) from bat_day where season = 2025 group by 1
    """).fetchall()}
    worst = 0.0
    rows = []
    for tid, st in mlb.items():
        o = ours.get(tid)
        if not o:
            continue
        for i, k in enumerate(("plateAppearances", "strikeOuts", "homeRuns")):
            d = abs(o[i] - st[k]) / max(st[k], 1)
            worst = max(worst, d)
        rows.append({"team": tid, "pa": [o[0], st["plateAppearances"]], "k": [o[1], st["strikeOuts"]],
                     "hr": [o[2], st["homeRuns"]]})
    out["team_totals_2025"] = {"worst_rel_diff": round(worst, 4), "ok": worst <= 0.01, "teams": len(rows)}
    # Points equal scoring.py's for the same line.
    rs = scoring.load_ruleset()
    lines = starts.load_lines([2025])
    pts = M.start_points(lines)
    sample = np.random.default_rng(SEED).choice(lines.num_rows, size=500, replace=False)
    rows = lines.to_pylist()
    bad = sum(1 for i in sample if abs(rs.score(M.line_stats(rows[i])) - pts[i]) > 0.011)
    out["points_vs_scoring_py"] = {"sample": 500, "mismatches": int(bad), "ok": bad == 0}
    return out


def same_day_picks(day, pred_a, pred_b, y, mask=None):
    """Pairs on one day ordered differently by a and b: mean of (y of a's pick - y of b's pick); pairs; total pairs."""
    total, n, s = 0, 0, 0.0
    order = np.argsort(day, kind="stable")
    d_sorted = day[order]
    bounds = np.flatnonzero(np.r_[True, d_sorted[1:] != d_sorted[:-1], True])
    for lo, hi in zip(bounds[:-1], bounds[1:]):
        idx = order[lo:hi]
        if mask is not None:
            idx = idx[mask[idx]]
        if len(idx) < 2:
            continue
        a, b, yy = pred_a[idx], pred_b[idx], y[idx]
        i, j = np.triu_indices(len(idx), 1)
        total += len(i)
        da = np.sign(a[i] - a[j])
        db = np.sign(b[i] - b[j])
        dis = (da != db) & (da != 0) & (db != 0)
        if not dis.any():
            continue
        # a's pick minus b's pick: when da > 0 a picks i, b picks j.
        gain = np.where(da[dis] > 0, yy[i[dis]] - yy[j[dis]], yy[j[dis]] - yy[i[dis]])
        n += int(dis.sum())
        s += float(gain.sum())
    return {"mean": s / n if n else 0.0, "pairs": n, "all_pairs": total}


def boot_dmse(day, e0, e1, rng, b=BOOT):
    """ΔMSE = MSE(e0) - MSE(e1) and its bootstrap SE over days."""
    days, inv = np.unique(day, return_inverse=True)
    sq0 = np.bincount(inv, weights=e0 ** 2, minlength=len(days))
    sq1 = np.bincount(inv, weights=e1 ** 2, minlength=len(days))
    cnt = np.bincount(inv, minlength=len(days)).astype(float)
    point = (sq0.sum() - sq1.sum()) / cnt.sum()
    reps = np.empty(b)
    for r in range(b):
        pick = rng.integers(0, len(days), len(days))
        w = np.bincount(pick, minlength=len(days)).astype(float)
        reps[r] = ((w * sq0).sum() - (w * sq1).sum()) / (w * cnt).sum()
    return float(point), float(reps.std(ddof=1))


def calibration(ctx_term, pred, y, k=10):
    q = np.quantile(ctx_term, np.linspace(0, 1, k + 1))
    out = []
    for lo, hi in zip(q[:-1], q[1:]):
        m = (ctx_term >= lo) & (ctx_term <= hi)
        if m.any():
            out.append({"ctx_lo": round(float(lo), 3), "ctx_hi": round(float(hi), 3), "n": int(m.sum()),
                        "pred": round(float(pred[m].mean()), 3), "actual": round(float(y[m].mean()), 3)})
    return out


def run_folds(f: M.Frame, h: dict) -> dict:
    y = f["pts"]
    season = f["season"]
    is_target = np.isin(season, TARGETS)
    res: dict = {"folds": {}}
    preds: dict[str, list] = {a: [] for a in ARMS}
    ys, days, es, below = [], [], [], []
    for t in TESTS:
        train = is_target & (season < t)
        test = season == t
        ep = M.fit_expectation(h, y, train)
        e = M.expectation(h, ep["a1"], ep["a2"], ep["k"], ep["mu_new"])
        fold = {"train_starts": int(train.sum()), "test_starts": int(test.sum()), "E": ep, "arms": {}}
        p_test = {}
        for arm in ARMS:
            x = M.design(f, e, arm)
            beta = M.fit_ols(x[train], y[train])
            p = x[test] @ beta
            p_test[arm] = p
            fold["arms"][arm] = {"coef": dict(zip(M.coef_names(arm), [round(float(v), 4) for v in beta])),
                                 "rmse": round(rmse(y[test] - p), 4), "mae": round(float(np.mean(np.abs(y[test] - p))), 4),
                                 "spearman": round(spearman(p, y[test]), 4)}
        for arm in ARMS:
            preds[arm].append(p_test[arm])
        ys.append(y[test]); days.append(f["date"][test]); es.append(e[test])
        d = f["date"][test]
        med = np.zeros(test.sum(), dtype=bool)
        et = e[test]
        for dd in np.unique(d):
            m = d == dd
            med[m] = et[m] < np.median(et[m])
        below.append(med)
        res["folds"][t] = fold
    y_all = np.concatenate(ys); d_all = np.concatenate(days); below_all = np.concatenate(below)
    p_all = {a: np.concatenate(v) for a, v in preds.items()}
    rng = np.random.default_rng(SEED)
    res["pooled"] = {}
    for arm in ARMS:
        res["pooled"][arm] = {"rmse": round(rmse(y_all - p_all[arm]), 4),
                              "mae": round(float(np.mean(np.abs(y_all - p_all[arm]))), 4),
                              "spearman": round(spearman(p_all[arm], y_all), 4)}
    res["paired"] = {}
    for arm in ("M1", "M2"):
        per = {}
        for t, (yt, dt) in zip(TESTS, zip(ys, days)):
            i = TESTS.index(t)
            dm, se = boot_dmse(dt, yt - preds["B0"][i], yt - preds[arm][i], rng)
            per[t] = {"dmse": round(dm, 4), "se": round(se, 4),
                      "rmse_lower": res["folds"][t]["arms"][arm]["rmse"] < res["folds"][t]["arms"]["B0"]["rmse"]}
        dm, se = boot_dmse(d_all, y_all - p_all["B0"], y_all - p_all[arm], rng)
        picks = same_day_picks(d_all, p_all[arm], p_all["B0"], y_all)
        picks_stream = same_day_picks(d_all, p_all[arm], p_all["B0"], y_all, mask=below_all)
        ctx = p_all[arm] - p_all["B0"]
        res["paired"][arm] = {
            "pooled": {"dmse": round(dm, 4), "se": round(se, 4), "z": round(dm / se, 2) if se > 0 else None},
            "by_season": per,
            "same_day_picks": {k: (round(v, 4) if isinstance(v, float) else v) for k, v in picks.items()},
            "same_day_picks_streaming_class": {k: (round(v, 4) if isinstance(v, float) else v) for k, v in picks_stream.items()},
            "context_term": {"sd": round(float(ctx.std()), 4), "p05": round(float(np.quantile(ctx, 0.05)), 3),
                             "p95": round(float(np.quantile(ctx, 0.95)), 3)},
            "calibration": calibration(ctx, p_all[arm], y_all),
        }
    # The decision, by the pre-registered rule.
    def passes(arm):
        p = res["paired"][arm]
        seasons_lower = sum(1 for v in p["by_season"].values() if v["rmse_lower"])
        return (p["pooled"]["dmse"] > 2 * p["pooled"]["se"] and seasons_lower >= 2
                and p["same_day_picks"]["mean"] > 0), seasons_lower
    ok2, n2 = passes("M2")
    ok1, n1 = passes("M1")
    adopted = "M2" if ok2 else "M1" if ok1 else "none"
    res["decision"] = {"adopted": adopted, "M2_passes": ok2, "M2_seasons_lower": n2, "M1_passes": ok1,
                       "M1_seasons_lower": n1}
    return res


def refit(f: M.Frame, h: dict, arm: str) -> M.MatchupModel:
    y = f["pts"]
    train = np.isin(f["season"], TARGETS)
    ep = M.fit_expectation(h, y, train)
    e = M.expectation(h, ep["a1"], ep["a2"], ep["k"], ep["mu_new"])
    beta = M.fit_ols(M.design(f, e, arm)[train], y[train])
    coef = dict(zip(M.coef_names(arm), [float(v) for v in beta]))
    context = {k: round(v, 4) for k, v in coef.items() if k not in ("alpha", "beta_E")}
    return M.MatchupModel(arm=arm, coefficients=context, constants=M.constants(), fit={
        "study": "studies/PREREG-pitching-matchups-v1.md", "targets": TARGETS, "starts": int(train.sum()),
        "alpha": round(coef["alpha"], 4), "beta_E": round(coef["beta_E"], 4), "E": ep,
        "fitAt": date.today().isoformat()})


# ---------------------------------------------------------------------------------------- projected starts

def rotation_measure(con) -> dict:
    """The pre-registered rotation rule's hit rate by games ahead and days ahead, test seasons; probable accuracy."""
    rows = con.execute("""
      with g as (select game_pk, day, game_number, home_id, away_id, home_probable, away_probable, season
                 from games where state = 'Final'),
      sides as (
        select g.season, g.day, g.game_number, g.game_pk, g.home_id as team_id, f.pitcher, g.home_probable as probable
        from g join first_pitch f on f.game_pk = g.game_pk and f.field_side = 'home'
        union all
        select g.season, g.day, g.game_number, g.game_pk, g.away_id as team_id, f.pitcher, g.away_probable as probable
        from g join first_pitch f on f.game_pk = g.game_pk and f.field_side = 'away')
      select season, team_id, day, game_number, game_pk, pitcher, probable from sides order by team_id, day, game_number
    """).fetchall()
    by_team: dict[tuple[int, int], list] = defaultdict(list)
    prob_hit = defaultdict(lambda: [0, 0])
    for season, team, day, gn, pk, pitcher, probable in rows:
        by_team[(season, team)].append((day, gn, pitcher))
        if season in TESTS and probable:
            prob_hit[season][0] += int(probable == pitcher)
            prob_hit[season][1] += 1
    games_ahead = defaultdict(lambda: [0, 0])
    days_ahead = defaultdict(lambda: [0, 0])
    unprojected = 0
    for (season, team), games in by_team.items():
        if season not in TESTS:
            continue
        days = sorted({g[0] for g in games})
        for d in days:
            past = [g for g in games if g[0] < d]
            if len(past) < 5:
                continue
            recent = past[-15:]
            last: dict[int, date] = {}
            for gd, _, p in recent:
                last[p] = gd
            members = sorted(last.items(), key=lambda kv: kv[1], reverse=True)[:5]
            queue = sorted(members, key=lambda kv: kv[1])
            queue = [[p, ld] for p, ld in queue]
            future = [g for g in games if g[0] >= d][:10]
            for i, (gd, _, actual) in enumerate(future):
                ahead_days = (gd - d).days + 1
                if ahead_days > 8:
                    break
                pick = next((m for m in queue if (gd - m[1]).days >= 4), None)
                if pick is None:
                    unprojected += 1
                    continue
                hit = int(pick[0] == actual)
                games_ahead[i + 1][0] += hit
                games_ahead[i + 1][1] += 1
                days_ahead[ahead_days][0] += hit
                days_ahead[ahead_days][1] += 1
                pick[1] = gd
                queue.sort(key=lambda m: m[1])
    rate = lambda d: {int(k): {"hit": round(v[0] / v[1], 4), "n": v[1]} for k, v in sorted(d.items()) if v[1]}
    return {"games_ahead": rate(games_ahead), "days_ahead": rate(days_ahead), "unprojected": unprojected,
            "probable_hit": {int(s): {"hit": round(v[0] / v[1], 4), "n": v[1]} for s, v in sorted(prob_hit.items())}}


def main(argv: list[str]) -> int:
    con = duckdb.connect()
    joins = M.build_starts(con, SEASONS)
    M.build_context(con)
    f = M.frame(con)
    pre = checks(con, f, joins)
    print(json.dumps(pre, indent=1, default=str))
    if not (pre["joins_ok"] and pre["team_totals_2025"]["ok"] and pre["points_vs_scoring_py"]["ok"]):
        print("A pre-registered check failed: the test is not read.")
        return 1
    h = M.pitcher_history(f)
    res = {"study": "pitching-matchups-v1", "prereg": "studies/PREREG-pitching-matchups-v1.md", "ran": date.today().isoformat(),
           "checks": pre, "starts": {int(s): int((f["season"] == s).sum()) for s in SEASONS}}
    res.update(run_folds(f, h))
    res["rotation"] = rotation_measure(con)
    adopted = res["decision"]["adopted"]
    if adopted != "none":
        model = refit(f, h, adopted)
        model.fit["rotation"] = res["rotation"]
        M.save_model(model, MODEL_PATH)
        res["model"] = model.to_json()
    out = HERE / "results" / f"pitching-matchups-v1-{date.today().isoformat()}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(res, indent=1, default=str) + "\n")
    print(json.dumps({k: res[k] for k in ("pooled", "paired", "decision")}, indent=1, default=str)[:6000])
    print(json.dumps(res["rotation"], indent=1)[:2000])
    print(f"-> {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
