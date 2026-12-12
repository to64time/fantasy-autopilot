"""Prospect values and the draft board: the pre-registered pieces on hand-made lines (no network)."""

from datetime import date

import numpy as np
import pytest

from fa_mlb import prospects as X, qs as Q, scoring, value as V
from fa_mlb.lines import SeasonLine

RS = scoring.load_ruleset()
REPL = V.Replacement({"C": 1.5, "SS": 2.0, "2B": 2.0, "3B": 2.0, "1B": 2.5, "OF": 2.2, "UT": 2.5, "SP": 9.0,
                      "RP": 1.5}, {})


def hitter(pid=1, season=2020, pa=600, g=150, hr=30, pos=None, level="MLB", ab=None):
    ln = SeasonLine(pid, season, level)
    ln.bat = {"b_g": g, "b_pa": pa, "b_ab": ab if ab is not None else pa * 0.9, "b_h": 160, "b_1b": 100,
              "b_2b": 25, "b_3b": 5, "b_hr": hr, "b_r": 90, "b_rbi": 95, "b_bb": 60, "b_so": 120, "b_sb": 10}
    ln.pos_games = pos if pos is not None else {"SS": 140}
    return ln


def starter(pid=2, season=2021, gs=30, g=30, outs=540, er=60, level="MLB"):
    ln = SeasonLine(pid, season, level)
    ln.pit = {"p_g": g, "p_gs": gs, "p_outs": outs, "p_ip": outs / 3, "p_er": er, "p_so": 200, "p_h": 150,
              "p_bb": 50, "p_w": 12}
    return ln


def test_expected_qs_follows_the_v1_fit():
    assert X.expected_qs({"p_gs": 4, "p_g": 4, "p_outs": 72, "p_er": 8}) == 0.0
    pit = {"p_gs": 30, "p_g": 30, "p_outs": 540, "p_er": 60}
    assert X.expected_qs(pit) == pytest.approx(30 * Q.qs_rate(6.0, 3.0))
    # Relief outings take 3.3 outs each off the starters' innings.
    sw = {"p_gs": 20, "p_g": 30, "p_outs": 400, "p_er": 40}
    assert X.expected_qs(sw) == pytest.approx(20 * Q.qs_rate((400 - 33) / 60, 40 * 27 / 400))


def test_season_value_prices_par_and_scales_2020():
    val = X.Valuer(RS, REPL, 100_000.0)
    ln = hitter(season=2019)
    pts = RS.score({**ln.bat, **ln.fld})
    assert val.season(ln) == pytest.approx(150 * (pts / 150 - 2.0) * 100_000)  # SS beats UT
    short = hitter(season=2020)
    assert val.season(short) == pytest.approx(val.season(hitter(season=2019)) * 162 / 60)
    # A pitcher's 20 PA are not a hitter's season; his starts are valued with their quality starts.
    sp = starter()
    sp.bat = {"b_pa": 20, "b_g": 10, "b_h": 5, "b_1b": 5}
    no_qs = X.Valuer(RS, REPL, 100_000.0, qs=False)
    assert val.season(sp) > no_qs.season(sp)
    assert val.season(sp) == pytest.approx(
        max(0.0, RS.score({**sp.pit, "p_qs": X.expected_qs(sp.pit)}) - 30 * 9.0) * 100_000)


def test_future_value_discounts_and_floors():
    by = {2011: 10e6, 2012: 0.5e6, 2013: 5e6, 2021: 50e6}
    v = X.future_value(by, 2010)
    assert v == pytest.approx((10e6 - X.FLOOR) + 0 + 0.81 * (5e6 - X.FLOOR))  # 2021 is k = 11, past the horizon
    assert X.future_value(None, 2010) == 0.0


def test_threshold_is_the_milb_line():
    assert not X.past_threshold({2009: (130.0, 0.0)}, 2010)
    assert X.past_threshold({2009: (131.0, 0.0)}, 2010)
    assert X.past_threshold({2008: (0.0, 100.0), 2009: (0.0, 51.0)}, 2010)
    assert not X.past_threshold({2010: (500.0, 0.0)}, 2010)  # the season itself does not count


def test_rows_take_the_highest_level_and_read_against_it():
    birth = {1: date(1990, 1, 1), 2: date(1988, 1, 1), 3: date(1985, 1, 1), 4: None}
    aaa = {1: hitter(1, 2012, pa=200, level="AAA"), 2: hitter(2, 2012, pa=400, hr=10, level="AAA"),
           3: hitter(3, 2012, pa=500, level="AAA"), 4: hitter(4, 2012, pa=500, level="AAA")}
    aa = {1: hitter(1, 2012, pa=300, level="AA"), 5: hitter(5, 2012, pa=100, level="AA")}
    usage = {3: {2011: (200.0, 0.0)}}
    rows = X.season_rows(2012, {"AAA": aaa, "AA": aa}, birth, usage, RS)
    got = {(r.mlbam_id, r.level) for r in rows}
    assert got == {(1, "AAA"), (2, "AAA")}  # 3 is past the line, 4 has no birth date, 5 is short of 150 PA
    r1 = next(r for r in rows if r.mlbam_id == 1)
    # Level means use every player at the level with a birth date (age) and every PA (rate).
    ages = {1: 22, 2: 24, 3: 27}
    w = {1: 200, 2: 400, 3: 500}
    mage = sum(ages[k] * w[k] for k in w) / sum(w.values())
    assert r1.age == 22 and r1.age_rel == pytest.approx(22 - mage)
    pts = {k: RS.score({**ln.bat, **ln.fld}) for k, ln in aaa.items()}
    mrate = sum(pts.values()) / sum(ln.pa for ln in aaa.values())
    assert r1.rate_rel == pytest.approx(pts[1] / 200 / mrate)


def _row(level="AA", role="H", age_rel=0.0, rate=1.0, v=0.0):
    return X.Row(0, 2012, level, role, 22.0, age_rel, rate, 300.0, v=v)


def test_cells_shrink_m1_to_b1():
    train = [_row(age_rel=-3, rate=r, v=10e6 if r > 1.5 else 0.0) for r in np.linspace(0.5, 2.0, 50)]
    train += [_row(age_rel=1, rate=1.0, v=0.0) for _ in range(50)]
    c = X.Cells(train)
    assert c.predict(_row(age_rel=-3), "B0") == pytest.approx(np.mean([r.v for r in train]))
    b1 = np.mean([r.v for r in train[:50]])
    assert c.predict(_row(age_rel=-3, rate=1.9), "B1") == pytest.approx(b1)
    top = [r for r in train[:50] if c.quintile(r) == 4]
    n, m = len(top), np.mean([r.v for r in top])
    assert c.predict(_row(age_rel=-3, rate=1.9), "M1") == pytest.approx((n * m + 20 * b1) / (n + 20))
    assert c.predict(_row(level="A"), "M1") == 0.0  # an empty level predicts nothing


def test_ranks_and_top_share_handle_ties():
    assert list(X.ranks([3, 1, 1, 2])) == [4.0, 1.5, 1.5, 3.0]
    assert X.spearman([1, 2, 3, 4], [10, 20, 30, 40]) == pytest.approx(1.0)
    pred = [5, 5, 1, 1, 1, 1, 1, 1, 1, 1]
    act = [10, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    assert X.top_share(pred, act, 0.1) == pytest.approx(0.5)  # one slot, two tied rows: half the 10


def test_draft_pieces():
    assert X.bucket(1) == "1-5" and X.bucket(25) == "21-30" and X.bucket(450) == "301+"
    raw = [{"pickNumber": 3, "pickRound": "1", "signingBonus": "8,000,000", "pickValue": "9000000", "rank": 2,
            "person": {"id": 9, "fullName": "A B", "birthDate": "2007-08-01", "primaryPosition": {"abbreviation": "SS"}},
            "school": {"name": "X HS", "schoolClass": "HS SR"}, "team": {"abbreviation": "PIT"}},
           {"pickNumber": 4, "pickRound": "1", "person": {"id": 10, "fullName": "C D", "birthDate": "2005-01-01"},
            "school": {"name": "State U"}},
           {"pickNumber": 5, "isPass": True, "person": {"id": 11}}]
    picks = X.read_picks(raw, 2026)
    assert [(p.number, p.kind, p.signed, p.bonus, p.slot) for p in picks] == [
        (3, "HS", True, 8e6, 9e6), (4, "college", False, None, None)]
    ps = [X.Pick(2010, n, "1", n, "", "", "", k, True, None, None, None, None, v=v)
          for n, k, v in [(1, "HS", 30e6), (2, "college", 10e6), (3, "college", 20e6)]]
    c = X.draft_curve(ps)
    bm = 20e6
    assert c.buckets["1-5"]["mean"] == pytest.approx(bm)
    assert c.value(4, "HS") == pytest.approx((30e6 + 10 * bm) / 11)
    assert c.value(2, "college") == pytest.approx((2 * 15e6 + 10 * bm) / 12)


def test_plan_picks_respects_pool_and_who_is_left():
    def pk(n, bonus, kind="college"):
        return X.Pick(2026, n, "1", 1000 + n, f"P{n}", "SS", "", kind, True, bonus, None, None, None)
    cands = [pk(1, 9e6), pk(20, 3e6), pk(26, 2.5e6), pk(30, 2.0e6), pk(40, 1.5e6), pk(56, 1.2e6), pk(60, 0.4e6)]
    value = {c.mlbam_id: 1e6 * (100 - c.number) for c in cands}
    plan = X.plan_picks(cands, [25, 55], 3.5e6, value)
    assert plan["feasible"]
    got = [(o, c.number) for o, c in plan["picks"]]
    # #1 and #20 are gone by 25; 26 + 56 costs 3.7M > 3.5M; 26 + 60 is the best that fits.
    assert got == [(25, 26), (55, 60)]
    assert plan["spent"] == pytest.approx(2.9e6)
    assert not X.plan_picks(cands, [25, 55], 1e6, value)["feasible"]
    assert X.fantasy_picks(25, 3) == [25, 55, 85]
    assert X.pool_for([25, 55], {25: 3e6, 55: 1.4e6}) == pytest.approx(4.4e6)


def test_smooth_curve_is_monotone_and_interpolates():
    ps = []
    for n, k, v in [(3, "HS", 40e6), (8, "HS", 20e6), (25, "HS", 8e6), (40, "HS", 12e6), (60, "HS", 4e6)]:
        ps += [X.Pick(2010, n, "1", n * 100 + i, "", "", "", k, True, None, None, None, None, v=v) for i in range(20)]
    sm = X.smooth(X.draft_curve(ps))
    vals = [sm.value(p, "HS") for p in (1, 3, 8, 15, 25, 40, 60, 2000)]
    assert all(a >= b for a, b in zip(vals, vals[1:]))
    # 21-30 and 31-50 cross (8 < 12), so they pool to one level.
    assert sm.value(26, "HS") == pytest.approx(sm.value(39, "HS"))
    assert sm.value(5, "college") == 0.0  # no college picks in the data
    assert X.pav_decreasing([10, 12, 8, 9, 3], [1, 1, 1, 1, 1]) == [11, 11, 8.5, 8.5, 3]


def test_unlinked_fods_namesakes_are_not_free_agents():
    unl = [X.name_tokens(n) for n in ("Leodalis De Vries", "Joseph Parker", "Elmer Rodriguez-Cruz", "Luis Garcia (SP)")]
    assert X.same_person_maybe("Leo De Vries", unl)
    assert X.same_person_maybe("JoJo Parker", unl)
    assert X.same_person_maybe("Elmer Rodríguez", unl)
    assert X.same_person_maybe("Luis Garcia Jr.", unl)
    assert not X.same_person_maybe("Aidan Miller", unl)
    assert not X.same_person_maybe("Pedro Parker", unl)
