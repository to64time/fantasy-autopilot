"""The draft day board's class file: the bonus pick, the slot table, the pre-registered decision (no network)."""

import json

import pytest

from fa_mlb import fypd as F, prospects as X


def test_slot_table_keeps_rounds_one_to_ten_and_never_rises():
    raw = [
        {"pickRound": "1", "pickNumber": 1, "pickValue": "9,000,000"},
        {"pickRound": "1C", "pickNumber": 31, "pickValue": "2500000"},
        {"pickRound": "2", "pickNumber": 40, "pickValue": "2600000"},  # out of order: read at the running minimum
        {"pickRound": "10", "pickNumber": 300, "pickValue": "150000"},
        {"pickRound": "11", "pickNumber": 301, "pickValue": "500000"},  # past round 10: left out
        {"pickRound": "3", "pickNumber": 80, "pickValue": "0"},  # no slot: left out
    ]
    assert F.slot_table(raw) == [(1, 9_000_000.0), (31, 2_500_000.0), (40, 2_500_000.0), (300, 150_000.0)]


def test_bonus_pick_reads_the_pick_the_bonus_would_have_bought():
    table = [(1, 9e6), (10, 4e6), (31, 2.5e6), (100, 6e5), (300, 1.5e5)]
    assert F.bonus_pick(10e6, 5, table) == 1  # at or above the first slot
    assert F.bonus_pick(4e6, 90, table) == 10  # an over-slot high schooler in round 3 reads as pick 10
    assert F.bonus_pick(2.6e6, 20, table) == 31
    assert F.bonus_pick(6e5, 100, table) == 100
    assert F.bonus_pick(2e4, 120, table) == 301  # a $20,000 senior sign: after the table's last pick
    assert F.bonus_pick(1e5, 450, table) == 450  # a late pick under every slot keeps his own
    assert F.bonus_pick(5e5, 7, []) == 7


def _row(year, pick, bpick, v, c0, c1, rank=None):
    return F.TestPick(year, pick, bpick, "college", rank, v, c0, c1)


def test_evaluate_takes_the_bonus_only_past_the_margin_and_in_two_years():
    rows = []
    for y in F.TEST_DRAFTS:
        for i in range(40):
            v = float(max(0, 30 - i))
            # C0 shuffled within blocks of eight, C1 exact: C1 ranks better in every year.
            rows.append(_row(y, i + 1, i + 1, v, float(40 - (i ^ 7)), float(40 - i)))
    res = F.evaluate(rows)
    assert res["chosen"] == "bonus" and res["years_c1_at_least_c0"] == 3 and res["c1_minus_c0"] >= 0.02
    same = [_row(r.year, r.pick, r.bonus_pick, r.v, r.c1, r.c1) for r in rows]
    assert F.evaluate(same)["chosen"] == "pick"  # no gain: the reading in use stays


def test_evaluate_primary_rows_are_those_either_reading_puts_in_reach():
    rows = [_row(2017, 50, 50, 1.0, 2.0, 2.0), _row(2017, 400, 80, 0.0, 1.0, 1.5), _row(2017, 500, 500, 0.0, 0.5, 0.5),
            _row(2018, 20, 20, 2.0, 3.0, 3.0), _row(2019, 30, 30, 2.0, 3.0, 3.0)]
    res = F.evaluate(rows)
    assert res["primary"]["pooled"]["n"] == 4 and res["all_signed"]["pooled"]["n"] == 5
    assert res["moved"] == {"n": 1, "up": 1, "down": 0}


def test_cut_value_counts_only_seasons_played():
    by = {2018: 5e6, 2025: 3e6, 2026: 2e6, 2027: 9e9}
    assert F.cut_value(by, 2017) == pytest.approx(sum(0.9 ** (k - 1) * max(0, by.get(2017 + k, 0) - X.FLOOR) for k in range(1, 10)))
    assert F.cut_value(by, 2019) == pytest.approx(sum(0.9 ** (k - 1) * max(0, by.get(2019 + k, 0) - X.FLOOR) for k in range(1, 8)))


def test_class_rows_value_by_the_reading_in_use():
    curve = X.Smooth({"college": [(0.0, 50e6), (5.0, 1e6)], "HS": [(0.0, 40e6), (5.0, 0.5e6)]})
    cells = X.Curve({}, {})
    raw = [
        {"pickRound": "1", "pickNumber": 1, "pickValue": "10000000", "signingBonus": "4000000",
         "person": {"id": 11, "fullName": "A College", "birthDate": "2005-01-01", "primaryPosition": {"abbreviation": "SS"}},
         "school": {"name": "U", "schoolClass": "4YR JR"}, "team": {"name": "Club"}},
        {"pickRound": "1", "pickNumber": 2, "pickValue": "4000000", "signingBonus": "",
         "person": {"id": 12, "fullName": "Unsigned", "birthDate": "2007-08-01", "primaryPosition": {"abbreviation": "P"}}},
    ]
    by_pick = F.class_rows(raw, 2026, curve, cells, "pick")
    assert [r["mlbamId"] for r in by_pick] == [11]  # no bonus on record: not signed, not in the class
    r = by_pick[0]
    assert r["bonusPick"] == 2 and r["valueM"] == r["valuePickM"] and r["valueBonusM"] < r["valuePickM"]
    assert r["age"] == pytest.approx(21.5, abs=0.1)
    assert F.class_rows(raw, 2026, curve, cells, "bonus")[0]["valueM"] == r["valueBonusM"]


def test_reading_in_use_defaults_to_the_pick(tmp_path):
    assert F.reading_in_use(tmp_path / "missing.json") == "pick"
    p = tmp_path / "m.json"
    p.write_text(json.dumps({"reading": "bonus"}))
    assert F.reading_in_use(p) == "bonus"


def test_the_committed_model_file_says_what_the_study_chose():
    res = json.loads((F.REPO / "mlb" / json.loads(F.MODEL_FILE.read_text())["results"]).read_text())
    assert F.reading_in_use() == res["chosen"]
