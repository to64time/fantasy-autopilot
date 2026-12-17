"""Pitch features (PREREG-pitcher-rates-v1.md) and applying an adopted pitcher-rates fit."""

import numpy as np
import pytest

from fa_mlb import pitch_features as PF, project as P


def row(pitches=1000, whiffs=120, called=160, fastballs=500, velo=95.0, **kw):
    r = {"pitches": pitches, "whiffs": whiffs, "called_strikes": called, "zone_pitches": 480, "out_pitches": 520,
         "chases": 150, "first_pitches": 250, "first_strikes": 150, "zone_swings": 320, "zone_whiffs": 50,
         "bip": 200, "gb": 90, "fb": 50, "pu": 15, "bbe": 195, "hard_hit": 70, "barrels": 15,
         "xwoba_con_sum": 70.0, "xwoba_con_n": 195, "fastballs": fastballs, "fb_velo": velo}
    r.update(kw)
    return r


def table():
    t = {}
    for s in (2023, 2024, 2025):
        for pid in range(1, 21):
            t[(s, "MLB", pid)] = row()
    t[(2025, "MLB", 99)] = row(whiffs=200, velo=98.0)  # a better arm than the field in 2025
    t[(2024, "MLB", 99)] = row(whiffs=200, velo=97.0)
    t[(2025, "AAA", 98)] = row(whiffs=200)
    return t


def test_features_are_shrunk_deviations():
    t = table()
    means = PF.level_means(t)
    byp = PF.by_pitcher(t)
    f99 = PF.features(byp[99], 2026, means)
    avg = PF.features(byp[1], 2026, means)
    assert f99["swstr"] > 0.05 and abs(avg["swstr"]) < 0.01
    assert f99["velo"] > 1.0 and f99["velo_trend"] == pytest.approx(1.0)
    # Triple-A counts at 0.6 and against Triple-A's own average (here only him): no deviation from himself.
    assert PF.features(byp[98], 2026, means)["swstr"] == pytest.approx(0.0)
    # Only seasons before the projected one: a 2024 projection cannot see 2024 or 2025.
    assert PF.features(byp[99], 2024, means)["swstr"] == pytest.approx(0.0)
    assert PF.features([], 2026, means) == {n: 0.0 for n in PF.NAMES}


def test_ridge_recovers_a_linear_rule_and_round_trips():
    rng = np.random.default_rng(7)
    X = rng.normal(size=(400, 3))
    y = 0.2 + X @ np.array([0.05, -0.02, 0.0]) + rng.normal(scale=0.001, size=400)
    fit = PF.fit_ridge(X, y, np.ones(400), ("a", "b", "c"), lam=0.0)
    assert fit.b0 == pytest.approx(y.mean())
    back = PF.Ridge.from_json(fit.to_json())
    assert np.allclose(back.predict(X[:5]), np.maximum(0, y[:5]), atol=0.01)


def _proj():
    pr = P.Projection(99, "Arm", 2026, 27.0)
    pr.pit_rates = {"p_so": 0.33, "p_bbni": 0.11, "p_ibb": 0.005, "p_hbp": 0.012, "p_hr": 0.04, "p_er": 0.15,
                    "p_h": 0.29, "p_wp": 0.01, "p_bk": 0.001, "p_pko": 0.002, "p_sv": 0.0, "p_hld": 0.0, "p_bs": 0.0,
                    "p_ir": 0.0, "p_irs": 0.0, "p_cg": 0.01, "p_sho": 0.0}
    pr.start_share, pr.ip_per_gs = 1.0, 5.5
    pr.pitcher = P.pitcher_line(pr.pit_rates, 450.0, 1.0, 5.5)
    return {99: pr}


def _model():
    cols_l = tuple(f"v0b_{k}" for k in P.RATE_INPUTS) + ("age",)
    zero = lambda cols, b0: PF.Ridge(cols, np.zeros(len(cols)), np.ones(len(cols)), np.zeros(len(cols)), b0)  # noqa
    l_fit = {k: zero(cols_l, 0.1).to_json() for k in P.RATE_TARGETS}
    v1 = {k: zero(cols_l + PF.NAMES, 0.2).to_json() for k in P.RATE_TARGETS}
    return {"adopted": "v1", "fits": {"v1": v1, "v1L": l_fit}}


def test_apply_model_rebuilds_the_line_and_falls_back_without_pitches():
    projs, said = _proj(), []
    used = P.apply_pitcher_model(projs, _model(), None, warn=said.append)
    pr = projs[99]
    assert used == "v1L" and said and pr.pit_rates["p_so"] == pytest.approx(0.1)
    assert pr.pitcher["p_so"] == pytest.approx(45.0) and pr.pitcher["p_outs"] == 450.0
    assert pr.era == pytest.approx(2.7) and pr.pit_rates["p_wp"] == 0.01  # the rates it does not model stay v0b's
    projs = _proj()
    assert P.apply_pitcher_model(projs, _model(), table()) == "v1"
    assert projs[99].pit_rates["p_er"] == pytest.approx(0.2)
