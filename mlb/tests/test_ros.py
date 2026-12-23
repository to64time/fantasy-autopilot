"""The in-season blend (studies/PREREG-model-v5.md stage 5): what is scored, the blend, the windows, the model file."""

from datetime import date

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from fa_mlb import ros as R, scoring
from fa_mlb.project import Projection

RS = scoring.variant(scoring.load_ruleset(), "rule")


def test_batting_and_core_points_leave_fielding_and_quality_starts_out():
    assert R.batting_points({"b_hr": 1, "b_1b": 2, "f_a": 10, "f_e": 1}, RS) == pytest.approx(6.0)
    assert R.core_points({"p_ip": 6, "p_outs": 18, "p_so": 5, "p_qs": 1, "p_gs": 1}, RS) == pytest.approx(12.0)


def test_blend_and_preseason_rates():
    assert R.blend(0.8, 100, 100, 850) == pytest.approx((0.8 * 850 + 100) / 950)
    assert R.blend(0.8, 0, 0, 850) == 0.8
    pr = Projection(1, "x", 2027, 27.0, hitter={"b_pa": 100, "b_hr": 5, "f_a": 50},
                    pitcher={"p_outs": 30, "p_ip": 10, "p_so": 10, "p_qs": 1}, start_share=0.2)
    pre = R.preseason(pr, RS)
    assert pre["H"] == ("H", pytest.approx(0.2))
    assert pre["P"] == ("RP", pytest.approx(20 / 30))


def test_day_line_windows_split_by_cut(tmp_path):
    rows = {"date": [date(2026, 4, 2), date(2026, 5, 3), date(2026, 5, 4)], "pitcher": [7, 7, 8],
            "irs_scored": [0, 1, 0], **{c: [0, 0, 0] for c in R.DAY_COLS.values()}}
    rows["outs"] = [18, 3, 6]
    rows["so"] = [6, 1, 2]
    rows["ir"] = [0, 2, 0]
    pq.write_table(pa.table(rows), tmp_path / "season=2026.parquet")
    w = R.day_line_windows(2026, [date(2026, 3, 25), date(2026, 5, 1), date(2026, 10, 1)], RS, root=tmp_path)
    assert w[0] == {7: (pytest.approx(6 + 6), 18)}
    assert w[1][7] == (pytest.approx(1 + 1 + 1), 3)  # an inning, a strikeout, one inherited runner stranded
    assert w[1][8] == (pytest.approx(2 + 2), 6)


def test_model_file_round_trip_and_checksum(tmp_path):
    body = R.to_json({"H": 850, "SP": 290, "RP": 110}, [2018, 2019])
    p = tmp_path / "ros.json"
    import json

    p.write_text(json.dumps(body))
    assert R.load_model(p)["k"] == {"H": 850.0, "SP": 290.0, "RP": 110.0}
    body["k"]["H"] = 1.0
    p.write_text(json.dumps(body))
    with pytest.raises(ValueError):
        R.load_model(p)


def test_the_committed_model_loads():
    m = R.load_model()
    assert m and set(m["k"]) == set(R.GROUPS)


def test_the_values_table_gives_a_zero_time_player_his_rates():
    from fa_mlb import project as P, report

    rates = {k: 0.0 for k in P.HIT_RATES + P.FLD_RATES}
    rates.update({"b_1b": 0.15, "b_hr": 0.04, "b_so": 0.2})
    timed = Projection(2, "y", 2027, 24.0, hit_rates=dict(rates), hitter=P.hitter_line(rates, 300.0))
    benched = Projection(3, "z", 2027, 24.0, hit_rates=dict(rates), hitter=P.hitter_line(rates, 0.0))
    a, b = report._preseason_rates(timed, RS), report._preseason_rates(benched, RS)
    assert a["pts_per_pa"] != "" and b["pts_per_pa"] == pytest.approx(a["pts_per_pa"])
    assert b["bat_per_pa"] == pytest.approx(a["bat_per_pa"])
    assert benched.hitter["b_pa"] == 0.0  # the projection itself keeps no time
    prates = {k: 0.0 for k in P.PIT_RATES + P.REL_RATES + P.START_RATES}
    prates.update({"p_so": 0.33, "p_er": 0.15})
    arm = Projection(4, "w", 2027, 26.0, pit_rates=prates, pitcher=P.pitcher_line(prates, 0.0, 0.0, 0.0))
    c = report._preseason_rates(arm, RS)
    assert c["pts_per_out"] != "" and c["core_per_out"] != "" and c["outs_per_start"] == ""
    assert report._preseason_rates(None, RS)["pts_per_pa"] == ""
