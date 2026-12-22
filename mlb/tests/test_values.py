"""Player values: scoring readings, the QS model, projection pieces, replacement level, PAR, contracts, the FODS
linker. No network: every input is built here."""


import pytest

from fa_mlb import fods, project as P, scoring, value as V
from fa_mlb.crosswalk import Person
from fa_mlb.qs import qs_rate


# --- scoring -------------------------------------------------------------------------------------------------------

def test_ruleset_is_the_baseball_draft_and_points_only():
    rs = scoring.load_ruleset()
    w = rs.weights()
    assert w["p_qs"] == 7 and w["b_hr"] == 4 and w["b_so"] == -0.5 and w["p_ip"] == 1


def test_the_two_readings_differ_only_in_fielding_and_ibb():
    rs = scoring.load_ruleset()
    rule, obs = scoring.variant(rs, "rule"), scoring.variant(rs, "observed")
    ibb = {"b_bb": 1, "b_ibb": 1}  # an intentional walk is in b_bb too
    assert rule.score(ibb) == pytest.approx(1.5)
    assert obs.score(ibb) == pytest.approx(0.5)
    fielding = {"f_a": 10, "f_ofa": 2, "f_dp": 3}
    assert rule.score(fielding) != 0 and obs.score(fielding) == 0
    batting = {"b_1b": 100, "b_hr": 20, "b_so": 120, "f_e": 5}
    assert rule.score(batting) == obs.score(batting)


# --- quality starts ------------------------------------------------------------------------------------------------

def test_qs_rate_needs_length_and_falls_with_era():
    assert qs_rate(3.9, 2.0) == 0.0
    assert qs_rate(0.0, 2.0) == 0.0
    assert qs_rate(6.0, 2.5) > qs_rate(6.0, 4.0) > qs_rate(6.0, 6.0) > 0
    assert qs_rate(4.5, 3.0) == pytest.approx(0.5 * qs_rate(6.0, 3.0))


def test_exact_quality_starts_from_day_lines(monkeypatch):
    from datetime import date

    from fa_mlb import qs as Q, statsapi
    days = {
        date(2025, 4, 1): [{"player": {"id": 1}, "stat": {"gamesStarted": 1, "inningsPitched": "6.0", "earnedRuns": 3}},
                           {"player": {"id": 2}, "stat": {"gamesStarted": 1, "inningsPitched": "5.2", "earnedRuns": 0}},
                           {"player": {"id": 3}, "stat": {"gamesStarted": 0, "inningsPitched": "1.0", "earnedRuns": 0}}],
        date(2025, 4, 2): [{"player": {"id": 1}, "stat": {"gamesStarted": 1, "inningsPitched": "7.1", "earnedRuns": 4}},
                           {"player": {"id": 2}, "stat": {"gamesStarted": 2, "inningsPitched": "12.0", "earnedRuns": 2}}],
    }
    monkeypatch.setattr(statsapi, "day_stats", lambda client, group, sport, d: days.get(d, []))
    out = Q.exact_counts(None, 2025, start="2025-04-01", end="2025-04-02")
    assert out[1] == {"gs": 2, "qs": 1, "outs": 40, "er": 7, "dh_days": 0}
    assert out[2]["gs"] == 1 and out[2]["qs"] == 0 and out[2]["dh_days"] == 1  # 17 outs; a doubleheader is left out
    assert 3 not in out
    assert Q._outs("6.2") == 20 and Q._outs("0.1") == 1 and Q._outs(None) == 0


# --- projection pieces ---------------------------------------------------------------------------------------------

def test_regression_target_blends_by_mlb_share():
    mlb, aaa = {"b_hr": 0.03}, {"b_hr": 0.02}
    assert P._target(mlb, aaa, 1.0, True)["b_hr"] == pytest.approx(0.03)
    assert P._target(mlb, aaa, 0.0, True)["b_hr"] == pytest.approx(0.02)
    assert P._target(mlb, aaa, 0.25, True)["b_hr"] == pytest.approx(0.0225)
    assert P._target(mlb, aaa, 0.0, False) is mlb  # v0: the MLB average for everyone


def test_age_curve_helps_good_stats_young_and_hurts_them_old():
    assert P.age_mult(25, "b_hr") > 1 > P.age_mult(34, "b_hr")
    assert P.age_mult(25, "b_so") < 1 < P.age_mult(34, "b_so")  # bad stats the other way
    assert P.age_mult(25, "f_a") == 1  # fielding is not aged


def test_pitcher_line_splits_starts_and_relief_by_outs():
    rates = {k: 0.0 for k in P.PIT_RATES + P.REL_RATES + P.START_RATES}
    rates["p_er"] = 4 / 27
    line = P.pitcher_line(rates, outs=540, start_share=1.0, ipgs=6.0)
    assert line["p_gs"] == pytest.approx(30) and line["p_ip"] == pytest.approx(180)
    assert line["p_qs"] == pytest.approx(30 * qs_rate(6.0, 4.0))
    swing = P.pitcher_line(rates, outs=540, start_share=0.5, ipgs=5.0)
    assert swing["p_gs"] == pytest.approx(18) and swing["p_g"] == pytest.approx(18 + 270 / P.RELIEF_OUTS)


# --- valuation -----------------------------------------------------------------------------------------------------

def _hitter(name, pts, g, elig):
    pv = V.PlayerValue(None, name, 27.0, "H", set(elig) | {"UT"}, None, None, [V.Season(2027, pts_h=pts, g=g)])
    return pv


def _pitcher(name, pts, gs, apps, share, ipgs=5.5):
    pr = P.Projection(0, name, 2027, 28.0, start_share=share, ip_per_gs=ipgs)
    eq = gs + apps * P.RELIEF_OUTS / (3 * ipgs)
    return V.PlayerValue(None, name, 28.0, "SP" if share >= 0.5 else "RP", {"SP" if share >= 0.5 else "RP"}, None, pr,
                         [V.Season(2027, pts_p=pts, gs=gs, apps=apps, start_eq=eq)])


def test_utility_replacement_is_never_below_a_position():
    players = [_hitter(f"c{i}", 300 - i, 150, ["C"]) for i in range(60)]
    players += [_hitter(f"o{i}", 500 - i, 150, ["OF"]) for i in range(150)]
    for pos in ("SS", "2B", "3B", "1B"):
        players += [_hitter(f"{pos}{i}", 400 - i, 150, [pos]) for i in range(60)]
    repl = V.replacement(players, teams=30)
    assert repl.rate["UT"] == max(repl.rate[s] for s, _ in V.HIT_SLOTS)
    assert repl.rate["C"] < repl.rate["OF"]  # the catchers left over are worse: catcher is scarce


def test_par_takes_the_best_slot_and_clips_at_zero():
    repl = V.Replacement({"C": 1.5, "SS": 2.0, "2B": 2.0, "3B": 2.0, "1B": 2.0, "OF": 2.0, "UT": 2.0, "SP": 9.0,
                          "RP": 1.8}, {})
    s = V.Season(2027, pts_h=300, g=150)
    assert V.par_of(s, {"C", "1B", "UT"}, repl) == (pytest.approx(150 * (2 - 1.5)), "C")
    assert V.par_of(V.Season(2027, pts_h=200, g=150), {"1B", "UT"}, repl)[0] == 0.0


def test_a_swingman_is_not_paid_per_start_for_his_relief_points():
    repl = V.Replacement({"C": 0, "SS": 0, "2B": 0, "3B": 0, "1B": 0, "OF": 0, "UT": 0, "SP": 9.0, "RP": 1.8}, {})
    sw = _pitcher("swing", pts=155, gs=11.5, apps=44, share=0.55, ipgs=5.2)
    par, slot = V.par_of(sw.y1, {"SP"}, repl, 0.55)
    # 155 points over 11.5 starts would be 13.5 a start; counted with the relief outings it is below replacement
    assert slot == "SP" and par == 0.0
    ace = _pitcher("ace", pts=400, gs=30, apps=0, share=1.0)
    assert V.par_of(ace.y1, {"RP"}, repl, 1.0) == (pytest.approx(30 * (400 / 30 - 9.0)), "RP(starts)")


def _fp(contract, status="active_26", positions=("SS",)):
    return fods.FodsPlayer("id", "X", "Team", list(positions), "ATL", None, status, contract)


def test_contract_years():
    assert V.contract_year(None, 2027) == ("free agent", None)
    assert V.contract_year(_fp({2027: 5e6}), 2027) == ("guaranteed", 5e6)
    assert V.contract_year(_fp({2027: "TC"}), 2027) == ("TC", 780_000)
    assert V.contract_year(_fp({2027: "TC"}), 2028) == ("gone", None)
    assert V.contract_year(_fp({2027: "ARB2"}), 2027) == ("ARB2", None)
    assert V.contract_year(_fp({}, status="minors_non40"), 2029) == ("MiLB", 820_000)
    assert V.contract_year(_fp({}, status="active_26"), 2027) == ("gone", None)


def test_surplus_floors_and_directions():
    repl = V.Replacement({"C": 0, "SS": 1.0, "2B": 0, "3B": 0, "1B": 0, "OF": 0, "UT": 1.0, "SP": 9, "RP": 1.8}, {})
    bad = V.PlayerValue(None, "bad", 30.0, "H", {"SS", "UT"}, _fp({y: 20e6 for y in V.YEARS}), None,
                        [V.Season(y, pts_h=150, g=150) for y in V.YEARS])
    arb = V.PlayerValue(None, "arb", 26.0, "H", {"SS", "UT"}, _fp({2027: "ARB1", 2028: "ARB2", 2029: "UFA"}), None,
                        [V.Season(y, pts_h=450, g=150) for y in V.YEARS])
    V.price([bad, arb], repl, per_par=100_000)
    # A sunk deal: worth nothing, but releasing him still costs 75% now and 50% later, so that is the floor.
    assert bad.seasons[0].surplus == pytest.approx(-0.75 * 20e6)
    assert bad.seasons[1].surplus == pytest.approx(-0.5 * 20e6)
    # Arbitration: paid a share of his value, never negative (he can be let go), nothing after control.
    s0 = arb.seasons[0]
    assert s0.value == pytest.approx(300 * 100_000)
    assert s0.salary == pytest.approx(V.ARB_SHARE["ARB1"] * s0.value)
    assert s0.surplus == pytest.approx(s0.value - s0.salary)
    assert arb.seasons[2].status == "gone" and arb.seasons[2].surplus == 0
    for d, w in V.DIRECTIONS.items():
        assert arb.dynasty[d] == pytest.approx(sum(wi * s.surplus for wi, s in zip(w, arb.seasons)))
    assert V.DIRECTIONS["compete"][0] > V.DIRECTIONS["rebuild"][0]
    assert V.DIRECTIONS["rebuild"][3] > V.DIRECTIONS["compete"][3]


def test_price_per_par_is_the_slope_through_the_origin():
    ps = []
    for par, sal in ((100, 20.78e6), (200, 40.78e6), (50, 1.0e6)):
        p = V.PlayerValue(None, "p", 28.0, "H", {"UT"}, _fp({2027: sal}), P.Projection(0, "p", 2027, 28.0),
                          [V.Season(2027)])
        p.y1.par = par
        ps.append(p)
    out = V.price_per_par(ps, 2027)
    assert out["n"] == 2  # the $1M deal is under the $2M market floor
    assert out["per_par"] == pytest.approx(200_000)


def test_availability_falls_with_age():
    assert V.availability(28, False) == 1.0
    assert V.availability(33, False) == pytest.approx(0.96 ** 2)
    assert V.availability(36, False) == pytest.approx(0.96 ** 3 * 0.92 ** 2)
    assert V.availability(32, True) == pytest.approx(0.95 ** 2)


# --- the FODS linker -----------------------------------------------------------------------------------------------

def _person(pid, name, org, pitcher=False, pos=None, debut=None):
    return Person(pid, name, None, org, pitcher, False, pos or ("P" if pitcher else "SS"), debut)


def _fods(name, team, positions, status="active_26", fpts=None):
    return fods.FodsPlayer(name, name, "Team", list(positions), team, fpts, status, {})


def test_linker_exact_nickname_tag_and_fuzzy():
    people = [
        _person(1, "Jacob Wilson", "ATH"), _person(2, "Wilyer Abreu", "BOS", pos="RF"),
        _person(3, "Luis García Jr.", "NYY", pos="1B", debut="2020-08-14"), _person(4, "Luis Garcia", "MIL", pos="C"),
        _person(5, "Luis Garcia", "HOU", pitcher=True), _person(6, "Payton Tolle", "BOS", pitcher=True),
    ]
    fp = [_fods("Jake Wilson", "ATH", ["SS"]), _fods("Wyler Abreu", "BOS", ["OF"]),
          _fods("Luis Garcia (2B)", "WSH", ["2B"]), _fods("Payton Tolle", "BOS", ["1B"])]
    cw = fods.link_mlbam(fp, people)
    assert [p.mlbam_id for p in fp] == [1, 2, 3, 6]
    methods = {e.source_id: e.methods[0] for e in cw.edges}
    assert methods["Jake Wilson"] == "nickname+org"
    assert methods["Wyler Abreu"] == "fuzzy+org"
    assert methods["Luis Garcia (2B)"].endswith("+debut")  # two hitters named Luis Garcia; one has reached MLB
    assert methods["Payton Tolle"] == "fuzzy+org"  # FODS lists a pitcher at 1B


def test_linker_leaves_true_namesakes_alone():
    people = [_person(1, "Juan Sanchez", "ATL", pitcher=True), _person(2, "Juan Sanchez", "TOR", pitcher=True)]
    fp = [_fods("Juan Sanchez", "NYY", ["SP"], status="minors_non40")]
    cw = fods.link_mlbam(fp, people)
    assert fp[0].mlbam_id is None and cw.conflicts and not cw.edges


def test_linker_never_gives_one_id_twice():
    people = [_person(1, "Michael Massey", "KC", pos="2B")]
    fp = [_fods("Michael Massey", "KC", ["2B"]), _fods("Michael Massey", "KC", ["2B"])]
    cw = fods.link_mlbam(fp, people)
    assert [p.mlbam_id for p in fp] == [1, None]
    assert "already linked" in cw.conflicts[0]["reason"]


def test_middle_initials_and_tags_do_not_block_a_match():
    assert fods._keys("Josh H. Smith")[0] == "josh smith"
    assert fods._keys("Luis Garcia (SP)")[0] == "luis garcia"
    assert fods._tag("Luis Garcia (SP)") == "SP" and fods._tag("Luis Garcia") is None


def test_scoring_matches_the_shared_golden_fixture():
    import json
    golden = json.loads((scoring.REPO / "fixtures/mlb/scoring-golden.json").read_text())
    rs = scoring.load_ruleset(scoring.REPO / golden["ruleset"])
    for line in golden["lines"]:
        assert rs.score(line["stats"], golden["position"]) == pytest.approx(line["points"], abs=1e-6), line["name"]


def test_replacement_file_by_reading_and_the_switch_back(tmp_path, monkeypatch):
    """PREREG-values-v3.md: a season's replacement file gives each reading's rates; none, or FA_MLB_REPL=projected,
    leaves the projections' own (None)."""
    import json

    body = {"season": 2027, "seasons": [2026, 2025],
            "readings": {"rule": {"rates": {"C": 1.5, "SP": 7.0}}, "observed": {"rates": {"C": 1.4, "SP": 7.0}}}}
    f = tmp_path / "replacement-2027.json"
    f.write_text(json.dumps(body))
    got = V.load_replacement(2027, "observed", f)
    assert got["rates"]["C"] == 1.4 and got["seasons"] == [2026, 2025] and got["source"] == f.name
    assert V.load_replacement(2027, "rule", tmp_path / "none.json") is None
    monkeypatch.setenv("FA_MLB_REPL", "projected")
    assert V.load_replacement(2027, "rule", f) is None
