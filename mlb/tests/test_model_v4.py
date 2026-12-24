"""Model v4 (studies/PREREG-model-v4.md): the aging curves adopted for the later seasons, and the parts the study tried
and did not adopt (quality starts v2, park factors), on small hand-made inputs. No network."""

from __future__ import annotations

import json
import math
import random
from datetime import date

import pytest

from fa_mlb import aging, parks as PK, project as P, qs as Q, value as V
from fa_mlb.lines import Person, SeasonLine


# ── aging ──────────────────────────────────────────────────────────────────────────────────────────────────────


def _hitter(pid: int, season: int, pa: float, hr_rate: float, so_rate: float) -> SeasonLine:
    hr, so = pa * hr_rate, pa * so_rate
    return SeasonLine(pid, season, "MLB", bat={"b_pa": pa, "b_ab": pa, "b_h": hr, "b_hr": hr, "b_so": so,
                                               "b_bb": 0.0, "b_ibb": 0.0})


def _world(drift: float, decline: float, seasons=range(2010, 2016), n=400, seed=7):
    """Hitters whose HR rate falls by `decline` a year of age while the league's own rate rises by `drift` a year;
    strikeouts stay flat for the player and follow the league. Each plays from 22 to 36, birth years spread so every
    season has the same mix of ages (as a real league does, so the league's rate moves by the drift alone)."""
    rnd = random.Random(seed)
    lines, people = {}, {}
    lo = seasons[0] - 36
    for pid in range(1, n + 1):
        birth = date(lo + (pid - 1) % (seasons[-1] - 22 - lo + 1), 1, 1)
        people[pid] = Person(pid, f"p{pid}", birth, "OF")
        base = 0.02 + 0.02 * rnd.random()
        for s in seasons:
            age = s - birth.year
            if not 22 <= age <= 36:
                continue
            lg = (1 + drift) ** (s - seasons[0])
            ln = _hitter(pid, s, 500.0, base * lg * (1 - decline) ** age, 0.2 * lg)
            lines.setdefault((s, "MLB"), {})[pid] = ln
    return lines, people


def test_fit_reads_aging_not_the_league_drift():
    lines, people = _world(drift=0.10, decline=0.03)
    c = aging.fit(lines, people, 2010, 2015)
    for a in (24, 28, 32):
        assert c["curves"]["H"]["b_hr"]["yearly"][a] == pytest.approx(math.log(0.97), abs=0.002)
        assert c["curves"]["H"]["b_so"]["yearly"][a] == pytest.approx(0.0, abs=0.002)
    assert c["pairs"]["H"] > 1000 and c["pairs"]["P"] == 0
    assert aging.mult(c, "H", "b_hr", 30, 28) == pytest.approx(0.97 ** 2, rel=0.005)


def test_fit_skips_2020_and_small_seasons():
    lines, people = _world(drift=0.0, decline=0.0, seasons=range(2018, 2023), n=40)
    for ln in lines[(2021, "MLB")].values():
        ln.bat["b_pa"] = 50.0  # under 100 PA: no pair with 2021
    c = aging.fit(lines, people, 2018, 2022)
    both = set(lines[(2018, "MLB")]) & set(lines[(2019, "MLB")])
    assert c["pairs"]["H"] == len(both) > 0  # 2018-2019 only (2019-20 and 2020-21 skipped, 2021 too small)


def test_mult_interpolates_clamps_and_leaves_unknown_stats():
    curves = {"curves": {"H": {"b_hr": {"log_c": {"20": 0.0, "21": -0.1, "22": -0.3}}}, "P": {}}}
    assert aging.mult(curves, "H", "b_hr", 21.5, 20) == pytest.approx(math.exp(-0.2))
    assert aging.mult(curves, "H", "b_hr", 40, 22) == pytest.approx(1.0)  # past the last age: the last value
    assert aging.mult(curves, "H", "b_sb", 30, 25) == 1.0
    assert aging.mult(curves, "H", "b_hr", None, 25) == 1.0


def test_model_file_round_trip_checksum_and_switch(tmp_path, monkeypatch):
    lines, people = _world(drift=0.0, decline=0.02, n=50)
    body = aging.to_json(aging.fit(lines, people, 2010, 2015))
    p = tmp_path / "aging.json"
    p.write_text(json.dumps(body))
    m = aging.load_model(p)
    assert m["version"] == "aging-v1"
    assert aging.mult(m, "H", "b_hr", 29, 28) == pytest.approx(0.98, rel=0.003)
    monkeypatch.setenv("FA_MLB_AGING", "flat")
    assert aging.load_model(p) is None
    monkeypatch.delenv("FA_MLB_AGING")
    body["curves"]["H"]["b_hr"]["log_c"]["30"] = 0.5
    p.write_text(json.dumps(body))
    with pytest.raises(ValueError, match="checksum"):
        aging.load_model(p)


def test_committed_curves_load():
    m = aging.load_model()
    assert m is not None and m["first"] == 2006 and m["last"] == 2026
    assert set(aging.AGED_H) <= set(m["curves"]["H"]) and set(aging.AGED_P) <= set(m["curves"]["P"])
    assert m["pairs"]["H"] > 5000 and m["pairs"]["P"] > 5000
    # Stolen bases fall with age faster than anything else a hitter does.
    sb = aging.mult(m, "H", "b_sb", 33, 28)
    assert sb < aging.mult(m, "H", "b_hr", 33, 28) and sb < 0.8


def _proj(later_aging: str) -> P.Projection:
    rates = {"b_1b": 0.15, "b_2b": 0.05, "b_3b": 0.005, "b_hr": 0.04, "b_bbni": 0.08, "b_ibb": 0.005, "b_hbp": 0.01,
             "b_so": 0.22, "b_gidp": 0.02, "b_sb": 0.02, "b_cs": 0.005, "b_r": 0.13, "b_rbi": 0.13, "b_sf": 0.008,
             "b_sh": 0.0}
    pr = P.Projection(1, "x", 2027, 31.0, hit_rates=rates, main_pos="OF", role="H", later_aging=later_aging)
    pr.hitter = P.hitter_line(rates, 600)
    return pr


def test_later_seasons_use_the_named_curves_and_the_first_season_does_not(monkeypatch):
    fake = {"curves": {"H": {"b_hr": {"log_c": {str(a): -0.1 * (a - 20) for a in range(20, 42)}}}, "P": {}}}
    monkeypatch.setattr(aging, "_ADOPTED", {aging.MODEL_NAME: fake})
    flat, curved = _proj(""), _proj(aging.MODEL_NAME)
    assert V.season_lines(flat, 2027) == V.season_lines(curved, 2027)
    h_flat, _ = V.season_lines(flat, 2029)
    h_curved, _ = V.season_lines(curved, 2029)
    pa = h_curved["b_pa"]
    assert h_curved["b_hr"] / pa == pytest.approx(0.04 * math.exp(-0.2), rel=1e-6)
    assert h_curved["b_so"] / pa == pytest.approx(0.22, rel=1e-6)  # no curve for it in the fake: not aged
    assert h_flat["b_hr"] / h_flat["b_pa"] != pytest.approx(h_curved["b_hr"] / pa)


def test_adopted_aging_is_named_only_with_a_file(monkeypatch):
    projs = {1: _proj("")}
    monkeypatch.setenv("FA_MLB_AGING", "flat")
    assert P.apply_adopted_aging(projs) is None and projs[1].later_aging == ""
    monkeypatch.delenv("FA_MLB_AGING")
    assert P.apply_adopted_aging(projs) == aging.MODEL_NAME and projs[1].later_aging == aging.MODEL_NAME


# ── quality starts v2 (tried, not adopted) ─────────────────────────────────────────────────────────────────────


def test_qs_v2_fit_recovers_its_coefficients():
    rnd = random.Random(3)
    true = {"form": "v2", "c0": -0.2, "c1": -0.6, "c2": 0.4, "c3": 0.8, "env": 0.0, "ramp_lo": 4.0, "ramp_hi": 5.0}
    rows = []
    for _ in range(4000):
        era, ipgs, env = 2.5 + 3 * rnd.random(), 5.0 + 1.5 * rnd.random(), -0.8 + 0.6 * rnd.random()
        p = Q.qs_rate(ipgs, era, {**true, "env": env})
        gs = 25
        rows.append({"era": era, "ipgs": ipgs, "env": env, "gs": gs, "qs": sum(rnd.random() < p for _ in range(gs))})
    fit = Q.fit_v2(rows)
    for k in ("c0", "c1", "c2", "c3"):
        assert fit[k] == pytest.approx(true[k], abs=0.12), k


def test_qs_env_is_the_logit_of_the_season_before_skipping_2020():
    shares = {2019: 0.37, 2020: 0.29, 2021: 0.33}
    assert Q.env_for(2021, shares) == pytest.approx(Q.logit(0.37))
    assert Q.env_for(2022, shares) == pytest.approx(Q.logit(0.33))


# ── park factors (tried, not adopted) ──────────────────────────────────────────────────────────────────────────


def test_neutral_line_divides_by_the_players_park_mix_and_target_halves_it():
    pd = PK.ParkData()
    pd.F[("MLB", 2026, 19)] = {s: 1.0 for s in PK.STATS} | {"hr": 1.2, "runs": 1.3}
    pd.F[("MLB", 2026, 2)] = {s: 1.0 for s in PK.STATS}
    pd.hit_mix[("MLB", 2026)] = {"b1": 0.6, "b2": 0.2, "b3": 0.0, "hr": 0.2}
    pd.mix[("MLB", 2026, "B", 7)] = {19: 300, 2: 300}
    pd.home_venue[(2026, 115)] = 19
    ln = SeasonLine(7, 2026, "MLB", bat={"b_pa": 600, "b_hr": 33.0, "b_r": 115.0, "b_rbi": 92.0, "b_1b": 100.0,
                                          "b_2b": 30.0, "b_3b": 3.0, "b_so": 120.0, "b_bb": 60.0, "b_ibb": 5.0,
                                          "b_hbp": 5.0})
    n = PK.neutral_line(ln, pd)
    assert n.bat["b_hr"] == pytest.approx(33.0 / 1.1)
    assert n.bat["b_r"] == pytest.approx(115.0 / 1.15)
    assert n.bat["b_so"] == pytest.approx(120.0) and n.bat["b_bb"] == pytest.approx(60.0)
    assert n.bat["b_h"] == pytest.approx(100 + 30 + 3 + 33 / 1.1)
    t = pd.target(2026, 115)
    assert t["hr"] == pytest.approx(0.5 * 1.2 + 0.5 * (30 - 1.2) / 29)
    assert pd.target(2026, 999) is None and pd.target(2026, None) is None
