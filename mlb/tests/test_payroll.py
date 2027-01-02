"""Gwinnett's money plan beyond 2027 (payroll.py): each season's payroll, the releases, control calls, extensions and
restructures, checked against the CBA's numbers. No network: every contract is built here."""

from datetime import date
from types import SimpleNamespace

import pytest

from fa_mlb import payroll as P
from fa_mlb.money import Money, load_inputs
from fa_mlb.value import PlayerValue, Season

INPUTS = load_inputs()
PLAN = P.load_plan()
BASE = P.readings(PLAN)["fods"]
YEARS = [2027, 2028, 2029, 2030, 2031]


def player(name, values, age=30.0, role="SP"):
    """A player worth `values[i]` dollars in season 2027 + i."""
    seasons = [Season(2027 + i, value=v, par=v / 182_649) for i, v in enumerate(values)]
    return PlayerValue(None, name, age, role, {role}, None, SimpleNamespace(start_share=1.0, pt_model=""), seasons)


def guaranteed(name, salary, values, age=30.0, restructured=False):
    return P.Deal(name, None, "guaranteed", player(name, values, age), salary=dict(salary),
                  restructured=restructured, top_salary=max(salary.values()))


def control(name, tokens, values, age=27.0):
    return P.Deal(name, None, "control", player(name, values, age), control=dict(tokens))


# --- the book ------------------------------------------------------------------------------------------------------

def test_payroll_counts_each_kind_and_the_release_guarantee():
    a = guaranteed("Ace", {2027: 10e6, 2028: 10e6, 2029: 10e6}, [5e6] * 5)
    b = P.Deal("Bat", None, "signing", player("Bat", [8e6] * 5, role="H"), salary={2027: 6e6, 2028: 6e6})
    c = control("Kid", {2027: "TC", 2028: "TC"}, [3e6] * 5)
    c.kept, c.cost = {2027: True, 2028: True}, {2027: 780_000, 2028: 800_000}
    credit = guaranteed("Old", {2027: 20e6, 2029: -18e6}, [0] * 5)
    pay, parts = P.payroll([a, b, c, credit], YEARS)
    assert pay[2027] == pytest.approx(10e6 + 6e6 + 780_000 + 20e6)
    assert parts[2029]["credits"] == pytest.approx(-18e6)
    assert pay[2029] == pytest.approx(10e6 - 18e6)
    no_credit, _ = P.payroll([a, b, c, credit], YEARS, credits=False)
    assert no_credit[2029] == pytest.approx(10e6)
    # Released in league year 2028: 75% of 2028 and 50% of 2029 stay on the books (aaa-cba Waivers).
    mv = P.Moves(releases=[{"player": "Ace", "year": 2028}])
    pay2, parts2 = P.payroll([a], YEARS, mv)
    assert pay2[2027] == pytest.approx(10e6)
    assert parts2[2028]["dead"] == pytest.approx(7.5e6) and parts2[2029]["dead"] == pytest.approx(5e6)


def test_payroll_moves_restructured_money_and_adds_extension_years():
    a = guaranteed("Ace", {2027: 10e6, 2028: 10e6}, [5e6] * 5)
    mv = P.Moves(restructures=[{"player": "Ace", "from": 2028, "to": 2027, "amount": 4e6}],
                 extensions=[{"player": "Ace", "from": 2029, "to": 2030, "aav": 15e6, "window": 2028}])
    pay, parts = P.payroll([a], YEARS, mv)
    assert pay[2027] == pytest.approx(14e6) and pay[2028] == pytest.approx(6e6)
    assert parts[2029]["extensions"] == pytest.approx(15e6) and pay[2031] == 0


def test_check_payroll_stops_when_fods_total_differs():
    plan = {"gwinnettRead": {"totalPayroll": {"2027": 10e6, "2028": 0}}}
    deals = [guaranteed("Ace", {2027: 10e6}, [0] * 5)]
    assert P.check_payroll(deals, plan)[2027] == pytest.approx(10e6)
    with pytest.raises(SystemExit, match="differ from FODS"):
        P.check_payroll(deals, {"gwinnettRead": {"totalPayroll": {"2027": 10e6 + 5}}})


# --- control calls -------------------------------------------------------------------------------------------------

def test_control_follows_the_tender_list_then_value_and_stays_gone():
    plan = PLAN
    calls = {P.cf("Kid"): ("Tender", 780_000.0), P.cf("Gone"): ("Decline", None)}
    kid = control("Kid", {2027: "TC", 2028: "ARB1", 2029: "ARB2", 2030: "ARB3"}, [4e6, 4e6, 1e6, 9e6, 9e6])
    P.decide_control(kid, calls, plan, BASE, 2027)
    assert kid.kept[2027] and kid.cost[2027] == 780_000
    assert kid.kept[2028] and kid.cost[2028] == pytest.approx(max(800_000, 0.30 * 4e6))
    # 2029 ARB2: 45% of $1M is under the minimum, and a salary never drops below last year's, so it costs $1.2M: out.
    assert kid.cost[2029] == pytest.approx(1.2e6) and not kid.kept[2029]
    assert not kid.kept[2030] and kid.why[2030] == "let go earlier"  # once let go, gone
    gone = control("Gone", {2027: "ARB3"}, [5e6] * 5)
    P.decide_control(gone, calls, plan, BASE, 2027)
    assert not gone.kept[2027]


def test_team_control_depth_stays_at_the_minimum():
    calls = {P.cf("Depth"): ("Tender", 780_000.0)}
    d = control("Depth", {2027: "TC", 2028: "TC", 2029: "ARB1"}, [0.0] * 5)
    P.decide_control(d, calls, PLAN, BASE, 2027)
    assert d.kept[2028] and d.cost[2028] == BASE.min_at(2028)
    assert not d.kept[2029]  # an arbitration year is kept only for value


def test_real_life_arbitration_year_prices_holliday():
    plan = {**PLAN, "control": {**PLAN["control"], "realLife": {"Kid": {"2028": "ARB1"}}}}
    kid = control("Kid", {2027: "ARB1", 2028: "ARB2"}, [10e6, 10e6, 0, 0, 0])
    P.decide_control(kid, {P.cf("Kid"): ("Tender", 780_000.0)}, plan, BASE, 2027)
    assert kid.cost[2028] == pytest.approx(0.30 * 10e6)  # FODS says ARB2, real life is in its first year


# --- releases ------------------------------------------------------------------------------------------------------

def test_release_saves_a_quarter_now_and_half_later_by_the_rollover():
    a = guaranteed("Ace", {2027: 10e6, 2028: 10e6, 2029: 10e6}, [1e6] * 5)
    rows = P.release_options([a], YEARS, INPUTS, PLAN)
    r27 = next(r for r in rows if r["league_year"] == 2027)
    assert r27["saves_m"] == pytest.approx(2.5 + 5 + 5)
    assert r27["dead_by_season"] == {2027: 7.5, 2028: 5.0, 2029: 5.0}
    assert r27["release_by"] == "2027-12-11"  # FODS rolls into 2028 on Dec 12
    assert r27["current_season_counts"] and not next(r for r in rows if r["league_year"] == 2028)["current_season_counts"]
    r28 = next(r for r in rows if r["league_year"] == 2028)
    assert r28["saves_m"] == pytest.approx(2.5 + 5)


def test_release_goes_on_the_plan_only_when_it_gives_up_little():
    dead = guaranteed("Dead", {2027: 8e6, 2028: 8e6}, [0.1e6] * 5)
    useful = guaranteed("Useful", {2027: 14e6, 2028: 14e6, 2029: 14e6}, [4e6] * 5)
    small = guaranteed("Small", {2027: 1e6, 2028: 1e6}, [0] * 5)
    rows = P.release_options([dead, useful, small], YEARS, INPUTS, PLAN)
    picks = {r["player"]: r for r in P.pick_releases(rows, PLAN, date(2026, 12, 17))}
    assert picks["Dead"]["on_plan"] and picks["Dead"]["year"] == 2027
    assert not picks["Useful"]["on_plan"]  # nets money but gives up more than a quarter of it
    assert not picks["Small"]["on_plan"]  # under the $2M floor
    # After the 2027 league year rolls over, only later league years remain.
    later = {r["player"]: r for r in P.pick_releases(rows, PLAN, date(2027, 12, 12))}
    assert later["Dead"]["year"] == 2028


# --- extensions ----------------------------------------------------------------------------------------------------

def with_war(war: dict) -> dict:
    """The plan with its own WAR table (money-plan.json extension.war)."""
    return {**PLAN, "extension": {**PLAN["extension"], "war": war}}


def test_fods_calculator_prices_an_extension_from_three_year_war():
    # Justin, Dec 29 2026: FODS's calculator, not the CBA's 150%. A hitter with three 400+ PA seasons: their sum.
    star = guaranteed("Star", {2027: 15.2e6, 2028: 15.2e6}, [39e6, 34e6, 30e6, 27e6, 25e6], age=33.0)
    star.player.role = "H"
    plan = with_war({"Star": {"seasons": {"2024": {"pa": 600, "war": 4.0}, "2025": {"pa": 550, "war": 3.0},
                                          "2026": {"pa": 500, "war": 1.0}}}})
    r = P.extension_options([star], YEARS, INPUTS, plan)[0]
    rate = INPUTS["extension"]["fods"]["baseRateMillionsPerWar"]["hitter"]
    decay = INPUTS["extension"]["fods"]["decay"]
    assert r["war3"] == pytest.approx(8.0) and r["window_named"] == 2027 and r["confirmed"]
    assert r["aav_m"] == pytest.approx(round(8.0 * rate * decay[r["years"] - 1], 2))
    assert r["cba_aav_m"] == pytest.approx(22.8)  # the CBA's 150%, kept for reference
    # 2028's window needs his 2027 WAR, not played yet: shown, never priced.
    later = [o for o in r["by_window"] if o["window"] == 2028][0]
    assert later["war3"] is None and "not played" in later["war_basis"]


def test_fods_calculator_counts_only_400_pa_seasons_and_scales_them():
    def hitter(name):
        d = guaranteed(name, {2027: 5e6}, [20e6] * 5, age=27.0)
        d.player.role = "H"
        return d
    one = with_war({"One": {"seasons": {"2024": {"pa": 200}, "2025": {"pa": 600, "war": 2.0}, "2026": {"pa": 350}}}})
    assert P.fods_war3(hitter("One"), 2027, YEARS, one)[0] == pytest.approx(6.0)  # one season x3
    two = with_war({"Two": {"seasons": {"2024": {"pa": 450, "war": 1.0}, "2025": {"pa": 600, "war": 2.0},
                                        "2026": {"pa": 100}}}})
    assert P.fods_war3(hitter("Two"), 2027, YEARS, two)[0] == pytest.approx(4.5)  # two seasons x1.5
    none = with_war({"None": {"seasons": {"2024": {"pa": 50}, "2025": {"pa": 90}, "2026": {"pa": 300}}}})
    war, how = P.fods_war3(hitter("None"), 2027, YEARS, none)
    assert war == 0.0 and "minimum" in how
    missing = with_war({"Gap": {"seasons": {"2024": {"pa": 500}, "2025": {"pa": 600, "war": 2.0}, "2026": {"pa": 10}}}})
    assert P.fods_war3(hitter("Gap"), 2027, YEARS, missing)[0] is None  # 2024 qualifies but has no WAR
    # A pitcher: FanGraphs WAR over the three seasons; a season with no MLB innings counts nothing.
    arm = guaranteed("Arm", {2027: 5e6}, [20e6] * 5)
    arms = with_war({"Arm": {"seasons": {"2024": {"ip": 90, "war": 1.5}, "2025": {"ip": 0}, "2026": {"ip": 120, "war": 2.0}}}})
    assert P.fods_war3(arm, 2027, YEARS, arms)[0] == pytest.approx(3.5)


def test_unpriced_extension_shows_the_most_war_at_which_it_pays_and_is_never_picked():
    star = guaranteed("Star", {2027: 15.2e6, 2028: 15.2e6}, [39e6, 34e6, 30e6, 27e6, 25e6], age=33.0)
    star.player.role = "H"
    r = P.extension_options([star], YEARS, INPUTS, with_war({}))[0]
    assert r["aav_m"] is None and r["surplus_m"] is None and r["fods_breakeven_war"] > 0
    assert P.pick_extensions([r], PLAN, INPUTS) == []
    # At exactly that 3-year WAR the extension clears the $1M rule, a little above it does not.
    up_to = r["fods_breakeven_war"]
    for war, ok in ((up_to - 0.1, True), (up_to + 0.2, False)):
        plan = with_war({"Star": {"seasons": {"2024": {"pa": 600, "war": war}, "2025": {"pa": 10}, "2026": {"pa": 10}}}})
        plan["extension"]["war"]["Star"]["seasons"]["2024"]["war"] = war / 3  # one qualifying season, x3
        got = P.extension_options([star], YEARS, INPUTS, plan)[0]
        assert (got["surplus_m"] >= 1.0) is ok


def test_control_player_extends_after_his_last_arbitration_year_unconfirmed():
    kid = control("Kid", {2027: "TC", 2028: "ARB1", 2029: "ARB2"}, [20e6] * 5, age=23.0)
    kid.kept = {2027: True, 2028: True, 2029: True}
    kid.cost = {2027: 780_000, 2028: 3.6e6, 2029: 5.4e6}
    kid.player.role = "H"
    plan = with_war({"Kid": {"seasons": {"2024": {"pa": 100}, "2025": {"pa": 600, "war": 1.0}, "2026": {"pa": 300}}}})
    r = P.extension_options([kid], YEARS, INPUTS, plan)[0]
    assert r["windows"] == [2027, 2028, 2029] and not r["confirmed"]  # question 17 is open
    assert r["window_named"] == 2027 and r["from"] == 2030  # the only window whose WAR is in
    assert r["years"] == 8 and r["to"] == 2037  # under 30: the CBA's 8 added years
    assert r["cba_aav_m"] == pytest.approx(8.1)
    assert P.life_cap(26.0, INPUTS) == 8 and P.life_cap(34.0, INPUTS) == 3 and P.life_cap(36.0, INPUTS) == 2
    picked = P.pick_extensions([r], PLAN, INPUTS)
    assert picked[0]["window"] == 2027 and picked[0]["aav"] == pytest.approx(r["aav_m"] * 1e6)
    kid.kept[2029] = False
    assert P.extension_options([kid], YEARS, INPUTS, plan) == []


def test_two_extensions_an_offseason_at_most():
    rows = [{"player": n, "surplus_m": s, "windows": [2028], "aav_m": 1.0} for n, s in (("A", 9), ("B", 8), ("C", 7))]
    got = P.pick_extensions(rows, PLAN, INPUTS)
    assert [r["player"] for r in got] == ["A", "B"]
    assert P.pick_extensions([{"player": "D", "surplus_m": 0.5, "windows": [2028], "aav_m": 1.0}], PLAN, INPUTS) == []


def test_value_past_the_last_season_carries_forward_by_age():
    young = guaranteed("Young", {2027: 1e6}, [10e6] * 5, age=23.0)
    old = guaranteed("Old", {2027: 1e6}, [10e6] * 5, age=33.0)
    assert P.ext_value(young, 2033, YEARS) == pytest.approx(10e6)  # 29 in 2033
    assert P.ext_value(old, 2033, YEARS) == pytest.approx(10e6 * 0.8 * 0.8)  # 38 and 39


# --- restructures --------------------------------------------------------------------------------------------------

def test_restructure_brings_a_season_under_without_putting_another_over():
    line = BASE.line_at(2028)
    big = guaranteed("Big", {2028: line, 2029: 20e6}, [30e6] * 5)
    other = guaranteed("Other", {2028: 5e6, 2029: 5e6}, [1e6] * 5)
    used = guaranteed("Used", {2028: 40e6, 2029: 1e6}, [1e6] * 5, restructured=True)
    mv = P.Moves()
    picked, _ = P.plan_restructures([big, other, used], YEARS, BASE, mv)
    assert len(picked) == 1
    r = picked[0]
    assert r["player"] in ("Big", "Other") and r["player"] != "Used"
    assert r["from"] == 2028 and r["amount"] <= 0.5 * (line if r["player"] == "Big" else 5e6)
    pay, _ = P.payroll([big, other, used], YEARS, mv)
    assert pay[2029] <= BASE.line_at(2029)


def test_no_restructure_when_every_season_is_under():
    a = guaranteed("Ace", {2028: 10e6, 2029: 10e6}, [5e6] * 5)
    picked, _ = P.plan_restructures([a], YEARS, BASE, P.Moves())
    assert picked == []


# --- money by season -----------------------------------------------------------------------------------------------

def test_money_rows_carry_the_offense_chain_and_the_price_of_going_over():
    mon = Money.from_inputs(INPUTS)
    line = BASE.line_at(2027)
    pay = {2027: line + 10e6, 2028: line - 1e6, 2029: line + 1e6}
    parts = {y: {"guaranteed": v} for y, v in pay.items()}
    rows = {r["season"]: r for r in P.money_rows(pay, parts, BASE, mon, prior_over=1)}
    assert rows[2027]["offense"] == 2 and rows[2027]["tax"] == pytest.approx(12.5)
    assert rows[2028]["offense"] == 0 and rows[2028]["offense_if_over"] == 3
    assert rows[2029]["offense"] == 1  # a full season under resets the repeat-offender count
    assert rows[2027]["penalties"].startswith("$1M")


def test_readings_change_the_line_and_minimum():
    r = P.readings(PLAN)
    assert set(r) == {"fods", "owners", "players"}
    assert r["players"].line_at(2028) == 300e6 and r["owners"].line_at(2029) == 258.2e6
    mon = r["players"].money(Money.from_inputs(INPUTS))
    assert mon.line(2030) == 330e6 and mon.minimum(2031) == 2e6


def test_plan_inputs_cite_sources_and_kyles_ceiling():
    assert PLAN["ceiling"]["season"] == 2027 and "Kyle" in PLAN["ceiling"]["source"]
    assert "budget.overMax" in PLAN["ceiling"]["overMaxFrom"]
    for k in ("fods", "owners", "players"):
        assert PLAN["lines"][k]["source"]
    assert all(q["id"] and q["question"] and q["why"] for q in PLAN["questions"])
    assert PLAN["dump"]["minNet"] == 2_000_000 and PLAN["dump"]["maxGiveUpShare"] == 0.25
    assert sum(PLAN["gwinnettRead"]["totalPayroll"].values()) > 0


def test_ceiling_follows_kyles_budget_over_max():
    base = P.readings(PLAN)["fods"]
    plan = {"ceiling": {"season": 2027}}
    assert P.ceilings(plan, {"budget": {"overMax": 20e6}}, base) == {2027: 264e6}
    assert P.ceilings(plan, {"budget": {"overMax": 30e6}}, base) == {2027: 274e6}
    # The source file's own line wins over the reading's.
    assert P.ceilings(plan, {"budget": {"overMax": 30e6}, "money": {"taxLine": {"2027": 250e6}}}, base) == {2027: 280e6}
    # A season named outright wins; no budget, no ceiling.
    assert P.ceilings({"ceiling": {"season": 2027, "2027": 250e6}}, {"budget": {"overMax": 30e6}}, base) == {2027: 250e6}
    assert P.ceilings(plan, {}, base) == {}
    assert P.ceilings(PLAN, INPUTS, base)[2027] == INPUTS["money"]["taxLine"]["2027"] + INPUTS["budget"]["overMax"]


def test_summary_and_fixture_record_the_runs_projection_inputs():
    """Audit BUG-072: the money run's record names the rate models, the later aging and the replacement source as the
    values summary does, so two runs priced apart show which input differed."""
    from fa_mlb.report import Run, model_inputs

    proj = SimpleNamespace(pt_model="pt-aa-v1", rate_models=["hitter-v1", "pitcher-v1"], later_aging="aging-v1")
    run = Run(variant="rule", season=2027, players=[SimpleNamespace(proj=proj), SimpleNamespace(proj=None)], repl=None,
              price={"per_par": 157683.4}, link={}, teams=[], repl_source="replacement-2027.json (realized 2026, 2025)")
    assert model_inputs(run) == {"playing_time": "pt-aa-v1", "rate_models": ["hitter-v1", "pitcher-v1"],
                                 "later_aging": "aging-v1",
                                 "replacement_source": "replacement-2027.json (realized 2026, 2025)"}
    bare = Run(variant="rule", season=2027, players=[], repl=None, price={}, link={}, teams=[])
    assert model_inputs(bare) == {"playing_time": "marcel", "rate_models": [], "later_aging": "flat",
                                  "replacement_source": "projections"}
