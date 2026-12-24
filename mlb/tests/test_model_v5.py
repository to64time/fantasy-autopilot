"""Model v5's Double-A stage (studies/PREREG-model-v5.md stage 6): the projection's DOUBLE_A switch and the playing-time
arms with Double-A time, on small hand-made inputs. No network."""

from __future__ import annotations

from datetime import date

import numpy as np
import pytest

from fa_mlb import project as P, pt as PT
from fa_mlb.lines import Person, SeasonLine


def _bat(pid, season, level, pa, hr=0.03, so=0.2):
    return SeasonLine(pid, season, level, bat={"b_pa": pa, "b_ab": pa * 0.9, "b_g": pa / 4, "b_1b": pa * 0.15,
                                               "b_2b": pa * 0.05, "b_hr": pa * hr, "b_bb": pa * 0.08,
                                               "b_so": pa * so, "b_r": pa * 0.12, "b_rbi": pa * 0.11},
                      pos_games={"SS": int(pa / 4)})


def _world():
    """Forty MLB regulars; ten who split a season between MLB and Triple-A (the MLB/AAA ratios), ten who split one
    between Triple-A and Double-A (the AAA/AA ratios: Double-A home runs 1.5 times as common, as a weaker level's
    would be); player 900 only in Double-A, 901 in Triple-A and then Double-A (with more power there)."""
    lines: dict = {}
    people = {}

    def put(ln):
        lines.setdefault((ln.season, ln.level), {})[ln.mlbam_id] = ln
        people.setdefault(ln.mlbam_id, Person(ln.mlbam_id, f"p{ln.mlbam_id}", date(1998, 1, 1), "SS"))

    for s in (2023, 2024, 2025):
        for pid in range(1, 41):
            put(_bat(pid, s, "MLB", 550))
        for pid in range(100, 110):
            put(_bat(pid, s, "MLB", 200, hr=0.03))
            put(_bat(pid, s, "AAA", 300, hr=0.04))
        for pid in range(200, 210):
            put(_bat(pid, s, "AAA", 250, hr=0.04))
            put(_bat(pid, s, "AA", 250, hr=0.06))
    put(_bat(900, 2025, "AA", 500, hr=0.06))
    put(_bat(901, 2024, "AAA", 400, hr=0.04))
    put(_bat(901, 2025, "AA", 300, hr=0.09))  # a power surge in Double-A
    return lines, people


@pytest.fixture
def double_a(monkeypatch):
    def set_(mode):
        monkeypatch.setattr(P, "DOUBLE_A", mode)
    yield set_
    P.DOUBLE_A = "off"


def test_off_is_todays_build_and_leaves_double_a_out(double_a):
    lines, people = _world()
    double_a("off")
    projs = P.project_all(lines, people, 2026, level_target=True, pitcher_model=None)
    assert 900 not in projs and 1 in projs and 901 in projs
    no_aa = {k: v for k, v in lines.items() if k[1] != "AA"}
    same = P.project_all(no_aa, people, 2026, level_target=True, pitcher_model=None)
    assert projs[901].hitter == same[901].hitter and projs[1].hitter == same[1].hitter


def test_add_projects_only_the_double_a_players_and_changes_nobody_else(double_a):
    lines, people = _world()
    double_a("off")
    off = P.project_all(lines, people, 2026, level_target=True, pitcher_model=None)
    double_a("add")
    add = P.project_all(lines, people, 2026, level_target=True, pitcher_model=None)
    assert set(add) - set(off) == {900}
    for pid in off:
        assert add[pid].hitter == pytest.approx(off[pid].hitter)  # 901 included: his Triple-A keeps him as he was
    hr = add[900].hit_rates["b_hr"]
    # The chained translation brings Double-A's 6% home runs down to MLB terms (AAA/AA 2/3, MLB/AAA 3/4: 3%), and the
    # regression pulls toward the translated Double-A average (3% here as well).
    assert hr == pytest.approx(0.03, rel=0.05)


def test_all_puts_double_a_in_every_record_at_its_weight(double_a):
    lines, people = _world()
    double_a("off")
    off = P.project_all(lines, people, 2026, level_target=True, pitcher_model=None)
    double_a("all")
    allp = P.project_all(lines, people, 2026, level_target=True, pitcher_model=None)
    assert 900 in allp and allp[1].hitter == pytest.approx(off[1].hitter)  # no Double-A line: unchanged
    assert allp[901].hit_rates["b_hr"] > off[901].hit_rates["b_hr"] + 0.002  # his Double-A season now counts
    double_a("off")
    ctx = P.build_context(lines, 2026, True)
    assert ctx.mle_hit_aa == {} and P.AA_WEIGHT == pytest.approx(0.36)
    double_a("all")
    ctx = P.build_context(lines, 2026, True)
    assert ctx.mle_hit_aa["b_hr"] == pytest.approx(0.04 / 0.06 * 0.03 / 0.04, rel=1e-6)


def test_target_splits_three_ways_and_clips_the_double_a_share():
    mlb, aaa, aa = {"x": 1.0}, {"x": 2.0}, {"x": 4.0}
    assert P._target(mlb, aaa, 0.5, True)["x"] == pytest.approx(1.5)
    assert P._target(mlb, aaa, 0.5, True, aa, 0.25)["x"] == pytest.approx(0.5 + 0.5 + 1.0)
    assert P._target(mlb, aaa, 0.5, True, aa, 0.9)["x"] == pytest.approx(0.5 + 0.5 * 4.0)  # at most what is left
    assert P._target(mlb, aaa, 0.5, True, None, 0.9)["x"] == pytest.approx(1.5)


def test_playing_time_features_count_double_a_time():
    lines, _people = _world()
    asof = PT.AsOf(2025)
    pr = P.Projection(900, "p900", 2026, 27.0, main_pos="SS", hitter={"b_pa": 300.0})
    pr.hit_rates = {k: 0.0 for k in P.HIT_RATES + P.FLD_RATES}
    f = PT.features(pr, "H", lines, asof, {"H": 0.0, "P": 0.0}, P_RS())
    assert f["d0"] == 500 and f["d1"] == 0 and f["m0"] == f["a0"] == 0
    assert PT.FEATURES_AA["H"] == PT.FEATURES["H"] + ["d0", "d1", "d2"]


def P_RS():
    from fa_mlb import scoring
    return scoring.variant(scoring.load_ruleset(), "rule")


def test_a_double_a_fit_records_its_features_and_predicts_with_them():
    rng = np.random.default_rng(3)
    names = PT.FEATURES_AA["H"]
    n = 1200
    X = np.zeros((n, len(names)))
    col = {c: i for i, c in enumerate(names)}
    X[:, col["m0"]] = rng.choice([0, 300, 600], n)
    X[:, col["d0"]] = np.where(X[:, col["m0"]] == 0, rng.uniform(0, 500, n), 0)
    X[:, col["age"]] = rng.uniform(21, 35, n)
    X[:, col["share"]] = 1.0
    y = np.maximum(0, 0.8 * X[:, col["m0"]] + 0.3 * X[:, col["d0"]] + rng.normal(0, 30, n))
    m = PT.fit_hurdle(X, y, "H", names)
    assert m["features"] == names
    pred = PT.predict(m, X, "H")
    d0 = X[:, col["d0"]]
    rookies = X[:, col["m0"]] == 0
    assert pred[rookies & (d0 > 400)].mean() > pred[rookies & (d0 < 100)].mean() + 50
    plain = PT.fit_hurdle(X[:, :len(PT.FEATURES["H"])], y, "H")
    assert "features" not in plain  # a file of today's kind stays as it was
    rows = [{c: X[i, j] for j, c in enumerate(names)} for i in range(3)]
    assert PT.matrix(rows, "H", m["features"]).shape == (3, len(names))
    assert PT.matrix(rows, "H", plain.get("features")).shape == (3, len(PT.FEATURES["H"]))


# ── stage 7: the spring facts ───────────────────────────────────────────────────────────────────────────────────


def _tx(pid, day, desc):
    return {"person": {"id": pid}, "date": day, "effectiveDate": day, "description": desc}


def test_spring_injured_list_reads_what_still_stands_on_the_day():
    day = date(2026, 3, 18)
    txns = [
        _tx(1, "2026-02-20", "Team placed RHP A on the 60-day injured list. Right elbow UCL reconstruction."),
        _tx(2, "2026-03-01", "Team placed C on the 10-day injured list. Sore wrist."),
        _tx(2, "2026-03-10", "Team activated C from the 10-day injured list."),
        _tx(3, "2026-03-02", "Team placed LHP D on the 15-day injured list. Strained lat."),
        _tx(3, "2026-03-12", "Team transferred LHP D from the 15-day injured list to the 60-day injured list."),
        _tx(4, "2026-03-25", "Team placed E on the 10-day injured list. Hamstring."),  # after the day
        _tx(5, "2026-02-01", "Team placed RHP F on the 15-day injured list. Tommy John surgery."),
        _tx(5, "2026-03-05", "Team activated RHP F from the 15-day injured list."),
    ]
    il, il60, elbow = PT.spring_from_transactions(txns, day)
    assert il == {1, 3} and il60 == {1, 3} and elbow == {1, 5}


def test_spring_features_replace_the_december_roster_and_add_the_two():
    sp = PT.SpringAsOf(2026, date(2026, 3, 18), on40={7}, il={7}, il60=set(), elbow={8})
    f = {"on40_dec": 0.0, "elbow": 0.0}
    PT.with_spring(f, 7, "H", sp)
    assert f == {"on40_dec": 1.0, "elbow": 0.0, "il_spr": 1.0, "il60_spr": 0.0}
    g = PT.with_spring({"on40_dec": 1.0, "elbow": 0.0}, 8, "P", sp)
    assert g["on40_dec"] == 0.0 and g["elbow"] == 1.0  # dropped from the 40-man over the winter; a spring UCL
    names = PT.FEATURES_AA["P"] + PT.SPRING_FEATURES
    X = np.zeros((4, len(names)))
    X[:, names.index("il_spr")] = [0, 1, 0, 1]
    B, B0 = PT.basis(X, "P", names), PT.basis(X[:, :len(PT.FEATURES_AA["P"])], "P", PT.FEATURES_AA["P"])
    assert B.shape[1] == B0.shape[1] + 2 and list(B[:, -2]) == [0, 1, 0, 1]


# ── stage 6 in the tools ────────────────────────────────────────────────────────────────────────────────────────


def test_the_committed_double_a_files_load_and_name_their_features():
    m = PT.load_model(P.DOUBLE_A_FILES["pt"])
    assert m["version"] == "pt-aa-v1" and m["double_a"] == "all"
    for side in PT.SIDES:
        for h in PT.HORIZONS:
            assert m["fits"][side][str(h)]["features"] == PT.FEATURES_AA[side]
    for name in ("pitcher", "hitter"):
        doc = P.load_pitcher_model(P.DOUBLE_A_FILES[name]) if name == "pitcher" else \
            P.load_hitter_model(P.DOUBLE_A_FILES[name])
        assert set(doc["fits"]) == {"v1", "v1L"} and doc["adopted"] == "v1"


def test_double_a_is_in_use_with_its_files_unless_switched_off(monkeypatch):
    monkeypatch.delenv("FA_MLB_AA", raising=False)
    assert P.double_a_in_use() and P.levels() == (1, 11, 12) and PT.levels() == (1, 11, 12)
    assert PT.model_path() == P.DOUBLE_A_FILES["pt"]
    monkeypatch.setenv("FA_MLB_AA", "off")
    assert not P.double_a_in_use() and P.levels() == (1, 11) and PT.model_path() == PT.MODEL_PATH


def test_the_rate_files_follow_the_build(monkeypatch):
    monkeypatch.setattr(P, "DOUBLE_A", "all")
    assert P.load_pitcher_model()["refit"].startswith("studies/PREREG-model-v5.md")
    assert P.load_hitter_model()["refit"].startswith("studies/PREREG-model-v5.md")
    monkeypatch.setattr(P, "DOUBLE_A", "off")
    assert "refit" not in P.load_pitcher_model() and "refit" not in P.load_hitter_model()


def test_project_reads_double_a_only_when_its_lines_are_loaded(monkeypatch):
    lines, people = _world()
    seen = []

    def fake_project_all(lines_, people_, season, pitcher_model=None, **kw):
        seen.append(P.DOUBLE_A)
        return {}
    monkeypatch.setattr(P, "project_all", fake_project_all)
    monkeypatch.setattr(PT, "load_asof", lambda client, season, today=None: PT.AsOf(season))
    monkeypatch.setattr(PT, "load_spring", lambda client, season, today=None: None)
    monkeypatch.delenv("FA_MLB_AA", raising=False)
    PT.project(None, lines, people, 2026)
    PT.project(None, {k: v for k, v in lines.items() if k[1] != "AA"}, people, 2026)
    monkeypatch.setenv("FA_MLB_AA", "off")
    PT.project(None, lines, people, 2026)
    assert seen == ["all", "off", "off"] and P.DOUBLE_A == "off"


# ── stage 7 in the tools ────────────────────────────────────────────────────────────────────────────────────────


def test_the_committed_spring_file_reads_double_a_and_the_spring():
    m = PT.load_model(PT.SPRING_MODEL_PATH)
    assert m["version"] == "pt-spring-v1" and m["spring"]["days_before_opening"] == PT.SPRING_DAYS == 7
    for side in PT.SIDES:
        for h in PT.HORIZONS:
            assert m["fits"][side][str(h)]["features"] == PT.FEATURES_AA[side] + PT.SPRING_FEATURES


def test_the_spring_model_takes_over_once_the_spring_facts_exist(monkeypatch):
    facts = PT.SpringAsOf(2027, date(2027, 3, 18))
    monkeypatch.delenv("FA_MLB_AA", raising=False)
    monkeypatch.delenv("FA_MLB_SPRING", raising=False)
    monkeypatch.setattr(PT, "load_spring", lambda client, season, today=None: facts)
    m, sp = PT.model_for(None, 2027, aa=True)
    assert m["version"] == "pt-spring-v1" and sp is facts
    m, sp = PT.model_for(None, 2027, aa=False)  # no Double-A lines: v1 as before, no spring
    assert m["version"] == "pt-v1" and sp is None
    monkeypatch.setenv("FA_MLB_SPRING", "off")
    m, sp = PT.model_for(None, 2027, aa=True)
    assert m["version"] == "pt-aa-v1" and sp is None
    monkeypatch.delenv("FA_MLB_SPRING")
    monkeypatch.setattr(PT, "load_spring", lambda client, season, today=None: None)  # before the spring day
    assert PT.model_for(None, 2027, aa=True)[0]["version"] == "pt-aa-v1"
    assert PT.model_for(None, 2027, aa=True, path=PT.MODEL_PATH)[0]["version"] == "pt-v1"  # a named file wins


class _Seasons:
    def __init__(self, start):
        self.start = start

    def get(self, *a, **k):
        start = self.start

        class R:
            def json(self):
                return {"seasons": [{"regularSeasonStartDate": start}] if start else []}
        return R()


def test_load_spring_waits_for_its_day_and_for_a_schedule():
    assert PT.spring_day(_Seasons("2027-03-25"), 2027) == date(2027, 3, 18)
    assert PT.spring_day(_Seasons(None), 2027) is None
    assert PT.load_spring(_Seasons("2027-03-25"), 2027, today=date(2027, 3, 18)) is None  # not before the day is past
    assert PT.load_spring(_Seasons(None), 2027, today=date(2027, 4, 1)) is None
