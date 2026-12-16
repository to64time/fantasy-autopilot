"""Playing-time model v1 (pt.py): the injured-list days, the features, both arms, the model file, the tools' use of
it, and the Mexican League filter. No network: every input is built here."""

from datetime import date

import numpy as np
import pytest

from fa_mlb import lines as L, project as P, pt as PT, scoring, value as V
from fa_mlb.lines import SeasonLine


def _tx(pid, day, desc, eff=None):
    return {"person": {"id": pid}, "date": day, "effectiveDate": eff or day, "description": desc}


# --- injured-list days -------------------------------------------------------------------------------------------

def test_il_days_pair_placements_and_activations_retro_and_old_wording():
    start, end = date(2025, 3, 27), date(2025, 9, 28)
    txns = [
        _tx(1, "2025-05-03", "Team placed RHP A on the 15-day injured list retroactive to April 30, 2025. Right "
                             "elbow inflammation."),
        _tx(1, "2025-05-10", "Team transferred RHP A from the 15-day injured list to the 60-day injured list."),
        _tx(1, "2025-06-09", "Team activated RHP A from the 60-day injured list.", eff="2025-06-09"),
        _tx(2, "2025-08-29", "Team placed LHP B on the 60-day injured list. Left elbow UCL reconstruction."),
        _tx(3, "2025-04-10", "Team placed C on the 15-day disabled list. Sore wrist."),  # pre-2019 wording
        _tx(3, "2025-04-25", "Team reinstated C from the 15-day disabled list."),
        _tx(4, "2025-12-20", "Team placed D on the 60-day injured list. Torn ulnar collateral ligament."),  # too late
    ]
    days, elbow = PT.il_from_transactions(txns, start, end, known_by=date(2025, 12, 15))
    assert days[1] == (date(2025, 6, 9) - date(2025, 4, 30)).days  # from the retroactive date
    assert days[2] == (end - date(2025, 8, 29)).days  # still on it at the season's end
    assert days[3] == 15
    assert 4 not in days and elbow == {2}


def test_il_days_clip_to_the_regular_season():
    start, end = date(2025, 3, 27), date(2025, 9, 28)
    txns = [_tx(5, "2025-03-20", "Team placed RHP E on the 60-day injured list. Recovering from surgery."),
            _tx(5, "2025-04-06", "Team activated RHP E from the 60-day injured list.")]
    days, _ = PT.il_from_transactions(txns, start, end, known_by=date(2025, 12, 15))
    assert days[5] == (date(2025, 4, 6) - start).days


# --- features and the baselines ----------------------------------------------------------------------------------

def _line(pid, season, level, pa=0, outs=0, g=0, gs=0):
    ln = SeasonLine(pid, season, level)
    if pa:
        ln.bat = {"b_pa": pa, "b_g": g, "b_1b": pa * 0.15, "b_hr": pa * 0.03, "b_so": pa * 0.2}
    if outs:
        ln.pit = {"p_outs": outs, "p_g": g, "p_gs": gs, "p_so": outs * 0.33, "p_er": outs * 0.15}
    return ln


def _lines():
    return {
        (2025, "MLB"): {1: _line(1, 2025, "MLB", pa=600, g=150), 3: _line(3, 2025, "MLB", outs=500, g=30, gs=30)},
        (2025, "AAA"): {2: _line(2, 2025, "AAA", pa=500, g=120)},
        (2024, "MLB"): {1: _line(1, 2024, "MLB", pa=550, g=140), 2: _line(2, 2024, "MLB", pa=40, g=12)},
        (2024, "AAA"): {2: _line(2, 2024, "AAA", pa=400, g=100)},
        (2023, "MLB"): {}, (2023, "AAA"): {},
    }


def _proj(pid, pa=0.0, outs=0.0, share=0.0, age=27.0, pos="SS"):
    pr = P.Projection(pid, f"p{pid}", 2026, age, main_pos=pos, start_share=share, ip_per_gs=5.5, pa_per_g=4.0)
    if pa:
        pr.hit_rates = {k: 0.0 for k in P.HIT_RATES + P.FLD_RATES}
        pr.hit_rates.update({"b_1b": 0.15, "b_hr": 0.03, "b_so": 0.2})
        pr.hitter = P.hitter_line(pr.hit_rates, pa)
    if outs:
        pr.pit_rates = {k: 0.0 for k in P.PIT_RATES + P.REL_RATES + P.START_RATES}
        pr.pit_rates.update({"p_so": 0.33, "p_er": 0.15})
        pr.pitcher = P.pitcher_line(pr.pit_rates, outs, share, 5.5)
    return pr


def test_mlb_share_and_the_share_scaled_floor():
    lines = _lines()
    assert PT.mlb_share(lines, 1, 2026, "H") == 1.0
    assert PT.mlb_share(lines, 2, 2026, "H") == pytest.approx(2 * 40 / (3 * 500 + 2 * 440))
    pr = _proj(2, pa=0.5 * 0 + 0.1 * 40 + 200)
    sh = PT.mlb_share(lines, 2, 2026, "H")
    assert PT.marcel_share(pr, "H", lines) == pytest.approx(204 - 200 * (1 - sh))
    assert PT.marcel_share(_proj(1, pa=530), "H", lines) == pytest.approx(530)  # all MLB: Marcel unchanged


def test_features_read_rosters_injuries_and_quality():
    lines = _lines()
    rs = scoring.variant(scoring.load_ruleset(), "rule")
    asof = PT.AsOf(2025, end_status={1: "A", 3: "D60"}, dec40={1, 3}, il_days={3: 40.0}, elbow={3})
    projs = {1: _proj(1, pa=530), 2: _proj(2, pa=204), 3: _proj(3, outs=430, share=1.0, pos=None)}
    qm = PT.quality_means(projs, lines, 2025, rs)
    f1 = PT.features(projs[1], "H", lines, asof, qm, rs)
    assert f1["m0"] == 600 and f1["m1"] == 550 and f1["a0"] == 0 and f1["g0"] == 150
    assert f1["on40_end"] == f1["act_end"] == f1["on40_dec"] == 1.0 and f1["il60_end"] == 0.0
    assert f1["q"] == pytest.approx(0.0)  # the only 300-PA regular is the mean
    f2 = PT.features(projs[2], "H", lines, asof, qm, rs)
    assert f2["a0"] == 500 and f2["on40_end"] == 0.0 and f2["share"] < 0.1
    f3 = PT.features(projs[3], "P", lines, asof, qm, rs)
    assert f3["gs0"] == 30 and f3["il60_end"] == 1.0 and f3["elbow"] == 1.0 and f3["il_days"] == 40.0
    assert list(f3) and set(PT.FEATURES["P"]) <= set(f3) and set(PT.FEATURES["H"]) <= set(f1)


def test_2020_mlb_counts_are_scaled_to_a_full_season():
    lines = {(2020, "MLB"): {1: _line(1, 2020, "MLB", pa=200, g=55)}}
    assert PT._count(lines, 2020, "MLB", 1, "H") == pytest.approx(200 * 162 / 60)


# --- the two arms ------------------------------------------------------------------------------------------------

def _synthetic(side, n=1500, seed=0):
    rng = np.random.default_rng(seed)
    k = len(PT.FEATURES[side])
    X = np.zeros((n, k))
    cols = {c: i for i, c in enumerate(PT.FEATURES[side])}
    X[:, cols["m0"]] = rng.choice([0, 50, 300, 600], size=n)
    X[:, cols["a0"]] = np.where(X[:, cols["m0"]] == 0, rng.uniform(100, 500, n), 0)
    X[:, cols["age"]] = rng.uniform(21, 38, n)
    X[:, cols["on40_dec"]] = (X[:, cols["m0"]] > 0) | (rng.uniform(size=n) < 0.3)
    X[:, cols["share"]] = np.where(X[:, cols["m0"]] > 0, 1.0, 0.0)
    mean = 0.8 * X[:, cols["m0"]] + 60 * X[:, cols["on40_dec"]] - 8 * np.maximum(0, X[:, cols["age"]] - 32)
    y = np.where(rng.uniform(size=n) < np.clip(mean / 400, 0.05, 0.95), np.maximum(0, mean + rng.normal(0, 60, n)), 0)
    return X, y


def test_hurdle_arm_learns_more_time_for_regulars_and_clips():
    X, y = _synthetic("H")
    m = PT.fit_hurdle(X, y, "H")
    pred = PT.predict(m, X, "H")
    assert pred.min() >= 0 and pred.max() <= PT.CAP
    m0 = X[:, PT.FEATURES["H"].index("m0")]
    assert pred[m0 == 600].mean() > pred[m0 == 300].mean() > pred[m0 == 0].mean()


def test_trees_arm_json_walk_matches_scikit_learn():
    pytest.importorskip("sklearn")
    X, y = _synthetic("P", n=800, seed=1)
    X[::9, PT.FEATURES["P"].index("age")] = np.nan  # a missing birth date goes the tree's missing way
    m = PT.fit_trees(X, y, "P")  # asserts the walk equals est.predict on every row
    assert m["arm"] == "M2b" and len(m["trees"]) == PT.GBM["max_iter"]
    assert (PT.predict(m, X, "P") <= PT.CAP).all()


# --- the model file and the tools --------------------------------------------------------------------------------

def _model(tmp_path, decisions):
    X, y = _synthetic("H")
    fit = PT.fit_hurdle(X, y, "H")
    body = {"version": PT.VERSION, "decisions": decisions, "fits": {"H": {"1": fit, "2": fit, "3": fit}, "P": {}}}
    body["checksum"] = PT.checksum(body)
    path = tmp_path / "pt.json"
    path.write_text(__import__("json").dumps(body))
    return path


def test_model_file_checksum_is_checked(tmp_path):
    path = _model(tmp_path, {"H": {"1": "M2", "2": "M2", "3": "M2"}, "P": {"1": "M0", "2": "rule", "3": "rule"}})
    assert PT.load_model(path)["version"] == PT.VERSION
    path.write_text(path.read_text().replace('"M0"', '"M1"'))
    with pytest.raises(ValueError):
        PT.load_model(path)
    assert PT.load_model(tmp_path / "missing.json") is None


def test_apply_retimes_adopted_sides_and_keeps_the_rest(tmp_path):
    lines = _lines()
    rs = scoring.variant(scoring.load_ruleset(), "rule")
    model = PT.load_model(_model(tmp_path, {"H": {"1": "M2", "2": "M2", "3": "rule"},
                                            "P": {"1": "M1", "2": "rule", "3": "rule"}}))
    projs = {1: _proj(1, pa=530), 2: _proj(2, pa=204), 3: _proj(3, outs=430, share=1.0, pos=None)}
    rates_before = dict(projs[1].hit_rates)
    asof = PT.AsOf(2025, end_status={1: "A", 3: "A"}, dec40={1, 3})
    changed = PT.apply(projs, lines, asof, model, rs)
    assert changed == {"H": 2, "P": 1}
    assert projs[1].pt_model == PT.VERSION and projs[1].hit_rates == rates_before
    assert 2 in projs[1].pa_ahead and 3 not in projs[1].pa_ahead  # h = 3 kept the rule
    assert projs[3].pitcher["p_outs"] == pytest.approx(430)  # M1 on an all-MLB pitcher is Marcel's
    assert not projs[3].outs_ahead


def test_values_use_the_model_ahead_and_the_availability_ratio_past_three():
    pr = _proj(1, pa=500, age=30.0)
    pr.pa_ahead = {2: 420.0, 3: 380.0}
    h28, _ = V.season_lines(pr, 2027)
    h29, _ = V.season_lines(pr, 2028)
    h30, _ = V.season_lines(pr, 2029)
    assert h28["b_pa"] == pytest.approx(420) and h29["b_pa"] == pytest.approx(380)
    assert h30["b_pa"] == pytest.approx(380 * V.availability(33, False) / V.availability(32, False))
    plain = _proj(1, pa=500, age=30.0)  # no model: the old rule
    g = (500 / 4.0 + V.FULL["H"]) / 2
    assert V.season_lines(plain, 2027)[0]["b_pa"] == pytest.approx(g * V.availability(31, False) * 4.0)


# --- the Mexican League filter -----------------------------------------------------------------------------------

def test_affiliated_drops_mexican_league_rows_from_triple_a_only():
    assert L.affiliated({"league": {"id": 112}}, 11) and L.affiliated({"league": {"id": 117}}, 11)
    assert not L.affiliated({"league": {"id": 125}}, 11)
    assert L.affiliated({"league": {"id": 125}}, 1)  # not a Triple-A request: nothing to filter
    assert L.affiliated({}, 11)  # a row without a league is kept
