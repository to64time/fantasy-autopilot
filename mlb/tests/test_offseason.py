"""The offseason planner's pieces: the lineup assignment, the league's money, free-agent bids, tender calls, the
restructure and the plan's payroll. No network: every player is built here."""

import itertools
from types import SimpleNamespace

import pytest

from fa_mlb import league as LG, offseason as O
from fa_mlb.money import Money, load_inputs, offenses
from fa_mlb.value import PlayerValue, Replacement, Season

INPUTS = load_inputs()
MONEY = Money.from_inputs(INPUTS)


# --- the lineup ----------------------------------------------------------------------------------------------------

def test_hungarian_matches_brute_force():
    w = [[3, 1, 4, 1], [5, 9, 2, 6], [5, 3, 5, 8]]
    got = LG.hungarian(w)
    best = max(itertools.permutations(range(4), 3), key=lambda cols: sum(w[i][c] for i, c in enumerate(cols)))
    assert sum(w[i][c] for i, c in enumerate(got)) == sum(w[i][c] for i, c in enumerate(best))
    assert len(set(got)) == 3


def hitter(name, elig, pts, g=150.0, team="", status="guaranteed"):
    s = Season(2027, pts_h=pts, g=g, status=status)
    fods = SimpleNamespace(team=team) if team else None
    return PlayerValue(None, name, 30.0, "H", set(elig) | {"UT"}, fods, SimpleNamespace(start_share=0.0), [s])


def test_best_lineup_moves_a_two_position_player_so_the_better_one_starts():
    repl = Replacement({sl: 2.0 for sl in ("C", "1B", "2B", "SS", "3B", "OF", "UT")}, {})
    a = hitter("Corner", {"1B", "3B"}, 450)  # 1B or 3B
    b = hitter("First", {"1B"}, 420)  # 1B only
    lu = LG.best_lineup([a, b], 0, repl)
    slots = {p.name: sl for sl, p, _ in lu.hitters}
    assert slots == {"Corner": "3B", "First": "1B"}
    assert lu.total == pytest.approx((450 - 300) + (420 - 300))
    c = hitter("Third", {"3B"}, 500)
    assert LG.adds([a, b], c, 0, repl) == pytest.approx(500 - 300)  # Corner moves to UT, nobody is lost


# --- money ---------------------------------------------------------------------------------------------------------

def test_money_reproduces_fods_2026_bill_for_gwinnett():
    # FODS /league/irl-financials, 2026: $256,391,119 payroll, $241M line -> buy-in $96.40 + tax $11.54 = $107.94.
    assert MONEY.buy_in(256_391_119, 2026) == pytest.approx(96.40)
    assert MONEY.tax(256_391_119, 2026, 1) == pytest.approx(11.54)
    assert MONEY.real_cost(256_391_119, 2026, 1) == pytest.approx(107.94)


def test_tax_bands_and_repeat_offenders():
    line = MONEY.line(2027)
    assert MONEY.tax(line - 1, 2027) == 0
    assert MONEY.tax(line + 10e6, 2027, 2) == pytest.approx(12.5)  # second straight season: $1.25 per $1M
    assert MONEY.tax(line + 30e6, 2027, 1) == pytest.approx(20 * 0.75 + 10 * 1.00)
    pay = {2027: line + 1, 2028: line + 1, 2029: line - 1, 2030: line + 1}
    assert offenses(pay, MONEY, 2027, prior_over=1) == {2027: 2, 2028: 3, 2029: 4, 2030: 1}


def test_money_rows_flag_the_cbas_other_penalties():
    rows = O.money_rows(MONEY, {2027: MONEY.line(2027) + 45e6}, prior_over=1)
    assert "international pool" in rows[0]["penalties"] and "10 slots" in rows[0]["penalties"]
    assert rows[0]["offense_if_over"] == 2


# --- free agents ---------------------------------------------------------------------------------------------------

def test_life_like_lengths_by_age():
    assert O.max_years(38, INPUTS) == 2
    assert O.max_years(34, INPUTS) == 3
    assert O.max_years(27, INPUTS) == 5
    assert O.max_years(None, INPUTS) == 5


def test_market_bid_takes_the_length_with_the_most_points():
    mults = O.mult(INPUTS)
    flat = [10e6] * 5
    pts, yrs = O.market_bid(flat, mults)
    assert (round(pts, 1), yrs) == (60.0, 5)  # 5 x $10M x 1.2
    pts, yrs = O.market_bid(flat, mults, max_n=2)
    assert (round(pts, 1), yrs) == (36.0, 2)
    assert O.market_bid([20e6, 2e6, 0, 0, 0], mults) == (pytest.approx(40.0), 1)  # 2y: 2 x $11M x 1.8 = 39.6
    assert O.market_bid([20e6, 8e6, 0, 0, 0], mults) == (pytest.approx(50.4), 2)  # 3y: 44.8
    assert O.market_bid(flat, mults, factor=0.6)[0] == pytest.approx(36.0)


def test_contract_surplus_floors_a_dead_year_at_the_release_cost():
    w = [1.0, 1.0]
    assert O.contract_surplus([10e6, 0.0], 8e6, w) == pytest.approx(2e6 - 4e6)  # cut in year 2: 50% dead
    assert O.contract_surplus([10e6, 0.0], 8e6, w, first_free=True) == pytest.approx(10e6 - 4e6)


def test_fair_aav_breaks_even():
    vals, w = [12e6, 9e6, 6e6], O.weights("compete", 3)
    a = O.fair_aav(vals, w, MONEY.minimum(2027))
    assert O.contract_surplus(vals, a, w) == pytest.approx(0.0, abs=1.0)
    assert O.fair_aav([0.0, 0.0], [1.0, 1.0], MONEY.minimum(2027)) == 0.0


# --- tenders -------------------------------------------------------------------------------------------------------

def tender(kind, cost, keep, real="", needed=False, v27=0.0):
    p = SimpleNamespace(seasons=[SimpleNamespace(value=v27)], proj=True)
    t = O.Tender(p, kind, cost, "", real, {d: keep for d in O.DIRS}, needed)
    return O.call_for(t, "compete", 780_000)[0]


def test_tender_calls():
    assert tender("ARB", 2.3e6, 5e6, real="non-tendered") == "Match or decline"
    assert tender("ARB", 1.4e6, 3e6, v27=4.4e6) == "Tender"
    assert tender("ARB", 4.1e6, -2e6, real="tendered") == "Decline"
    assert tender("ARB", 4.1e6, -2e6, real="tendered", needed=True) == "Decline"  # too dear for depth
    assert tender("TC", 0.78e6, 0.0, needed=True) == "Tender (depth)"
    assert tender("TC", 0.78e6, 0.0) == "Non-tender"


def gw_player(name, tok, v27):
    """A Gwinnett control player for tender_calls: the token for 2027, nothing later."""
    fods = SimpleNamespace(team=O.GWINNETT, status="active_26", token=lambda y, t=tok: t if y == 2027 else None)
    return SimpleNamespace(name=name, fods=fods, proj=True, seasons=[SimpleNamespace(value=v27)] * 5)


def test_the_tender_list_in_force_wins_and_the_planners_call_stays_beside_it(monkeypatch):
    kept, cut = gw_player("Kept Arm", "TC", 5e6), gw_player("Cut Bat", "TC", 3e6)
    off = gw_player("Not Listed", "TC", 0.0)
    run = SimpleNamespace(season=2027, repl=None, players=[kept, cut, off])
    monkeypatch.setattr(O, "gwinnett", lambda r: r.players)
    monkeypatch.setattr(O, "active_26", lambda ps, repl, yi=0: set())
    monkeypatch.setattr(O.LG, "on_team", lambda p, team, yi: True)
    in_force = {O.cf("Kept Arm"): ("Tender", 900_000.0), O.cf("Cut Bat"): ("Non-tender", None)}
    ts = {t.player.name: t for t in O.tender_calls(run, INPUTS, MONEY, in_force)}
    assert (ts["Kept Arm"].call, ts["Kept Arm"].cost, ts["Kept Arm"].listed) == ("Tender", 900_000.0, True)
    assert ts["Cut Bat"].call == "Non-tender" and ts["Cut Bat"].planner_call == "Tender"
    assert "the planner's own call: tender" in ts["Cut Bat"].why
    assert ts["Not Listed"].call == ts["Not Listed"].planner_call == "Non-tender" and not ts["Not Listed"].listed
    chk = O.tender_list_check(list(ts.values()), {**in_force, O.cf("Gone Guy"): ("Tender", None)})
    assert chk == {"on_list": 2, "planner_differs": ["Cut Bat: list non-tender, planner tender"],
                   "not_on_list": ["Not Listed"], "unmatched": [O.cf("Gone Guy")]}
    assert O.same_call("Tender (depth)") == O.same_call("Tender")
    assert O.same_call("Decline") == O.same_call("Non-tender")


def test_the_tender_list_in_force_costs_what_the_bid_list_budgets():
    calls = O.tenders_in_force(O.load_moves())
    tendered = [exp for call, exp in calls.values() if call == "Tender"]
    assert len(tendered) == 11 and sum(tendered) == INPUTS["bidStrategy"]["gwinnett"]["tenders"]  # $9.2M
    assert {"pedro pages", "alex lange", "jake mangum", "jared young"} <= {
        k for k, (call, _) in calls.items() if call == "Tender"} | set(O.kyle_tenders(INPUTS))


def test_name_lookup_ignores_case():
    assert O.lookup({"Zach McKinstry": {"estimate": 5e6}}, "Zach Mckinstry") == {"estimate": 5e6}


# --- the restructure and the plan's payroll ------------------------------------------------------------------------

def test_best_restructure_skips_2026_and_a_later_season_over_the_line():
    rows = [
        {"player": "A", "from": 2027, "to": 2026, "room_2027_m": 20.0, "into_past_season": True, "over_line_after": []},
        {"player": "B", "from": 2027, "to": 2028, "room_2027_m": 19.0, "into_past_season": False,
         "over_line_after": [2028]},
        {"player": "C", "from": 2027, "to": 2028, "room_2027_m": 18.0, "into_past_season": False, "over_line_after": []},
        {"player": "C", "from": 2027, "to": 2029, "room_2027_m": 18.0, "into_past_season": False, "over_line_after": []},
    ]
    best = O.best_restructure(rows, 2027)
    assert (best["player"], best["to"]) == ("C", 2028)


def test_best_restructure_never_picks_a_move_that_is_not_allowed():
    rows = [{"player": "C", "from": 2027, "to": 2028, "room_2027_m": 18.0, "into_past_season": False,
             "over_line_after": [], "allowed": False}]
    assert O.best_restructure(rows, 2027) is None


def deal(name, sal):
    fods = SimpleNamespace(contract=dict(sal), salary=lambda y, s=dict(sal): s.get(y))
    return SimpleNamespace(name=name, fods=fods)


def test_restructures_leave_out_a_contract_restructured_before_and_none_once_the_one_is_used(monkeypatch):
    run = SimpleNamespace(players=[deal("Gerrit Cole", {2027: 36e6, 2028: 36e6}),
                                   deal("Other Arm", {2027: 10e6, 2028: 10e6})])
    monkeypatch.setattr(O, "gwinnett", lambda r: r.players)
    pay = {2026: 250e6, 2027: 200e6, 2028: 150e6}
    rows = O.restructures(run, INPUTS, MONEY, pay, {O.cf("Gerrit Cole")})
    assert {r["player"] for r in rows} == {"Other Arm"} and all(r["allowed"] for r in rows)
    assert O.best_restructure(rows, 2027)["player"] == "Other Arm"
    used = O.restructures(run, INPUTS, MONEY, pay, {O.cf("Gerrit Cole")}, used_by="Brandon Woodruff")
    assert used and not any(r["allowed"] for r in used) and O.best_restructure(used, 2027) is None
    assert "went to Brandon Woodruff" in used[0]["status"]


def test_kyles_restructure_is_this_offseasons_one_and_fods_payroll_already_carries_it():
    moves = {"restructure": {"decided": True, "player": "Brandon Woodruff", "fodsId": "w", "fromYear": 2027,
                             "toYear": 2031, "amount": 14_500_000}}
    changes = [{"player": "Brandon Woodruff", "fodsId": "w", "restructured": True}]
    rs = O.restructure_in_force(moves, {"gwinnettRead": {"contractChanges": changes}}, 2027)
    assert (rs["player"], rs["applied"], rs["room_2027"]) == ("Brandon Woodruff", True, 14_500_000.0)
    assert not rs["allowed"]  # never picked as a new move
    assert O.extra_room(rs) == 0.0  # already in FODS's payroll
    assert O.plan_payroll({2027: 200e6, 2031: 50e6}, 2027, 9.2e6, [], rs) == {2027: 209.2e6, 2031: 50e6}
    pending = O.restructure_in_force(moves, {}, 2027)  # decided, not on FODS's payroll yet
    assert not pending["applied"] and O.extra_room(pending) == 14_500_000.0
    assert O.plan_payroll({2027: 200e6, 2031: 50e6}, 2027, 0.0, [], pending) == {2027: 185.5e6, 2031: 64.5e6}
    assert O.restructure_in_force({"restructure": {"decided": False, "player": "X"}}, {}, 2027) is None
    assert O.extra_room(None) == 0.0
    real = O.restructure_in_force(O.load_moves(), O.load_plan(), 2027)  # the files in force: Woodruff, on FODS
    assert (real["player"], real["applied"]) == ("Brandon Woodruff", True)
    assert {"Brandon Woodruff", "Gerrit Cole"} <= set(O.load_plan()["restructuredBefore"]["players"])


def test_payroll_now_takes_fods_newer_read_and_stops_when_the_salaries_do_not_add_up(monkeypatch):
    run = SimpleNamespace(players=[deal("Woody", {2027: 14.5e6, 2031: 43.5e6}), deal("Credit", {2027: -1e6})])
    monkeypatch.setattr(O, "gwinnett", lambda r: r.players)
    team = {"payroll": {"Total Payroll": {"2026": 250e6, "2027": 29e6, "2031": 29e6}}}
    plan = {"gwinnettRead": {"totalPayroll": {"2027": 14.5e6, "2031": 43.5e6}}}
    assert O.payroll_now(run, team, [2026, 2027, 2028, 2031], plan) == {2026: 250e6, 2027: 14.5e6, 2028: 0.0,
                                                                         2031: 43.5e6}
    with pytest.raises(SystemExit, match="2027 -14,500,000"):
        O.payroll_now(run, team, [2026, 2027], {"gwinnettRead": {"totalPayroll": {"2027": 29e6}}})
    assert O.payroll_now(run, team, [2026, 2027], {}) == {2026: 250e6, 2027: 29e6}  # no newer read: the rosters' row


def test_plan_payroll_adds_tenders_restructure_and_each_signing_year():
    fa = SimpleNamespace()
    s = O.Signing(fa, O.Bid(3, 5e6, 24.0, True, {}, {}), 0, 0, 0, (3, 5e6, 24.0))
    rs = {"from": 2027, "to": 2028, "amount_m": 18.0}
    pay = O.plan_payroll({2026: 250e6, 2027: 200e6, 2028: 150e6, 2029: 50e6, 2030: 40e6}, 2027, 6e6, [s], rs)
    assert pay == {2027: 200e6 + 6e6 - 18e6 + 5e6, 2028: 150e6 + 18e6 + 5e6, 2029: 55e6, 2030: 40e6}


# --- the inputs file -----------------------------------------------------------------------------------------------

def test_inputs_cite_their_sources():
    for key in ("money", "release", "qualifyingOffer", "freeAgency", "extension", "restructure", "divisions"):
        blob = str(INPUTS[key])
        assert "source" in blob.lower() or "aaa-cba" in blob or "fods" in blob.lower(), key
    assert INPUTS["qualifyingOffer"]["amount"] == 23_150_000
    assert set(O.mult(INPUTS)) == {1, 2, 3, 4, 5}
    assert INPUTS["direction"]["chosen"] == "compete"
    assert O.division_of("Gwinnett Stripers", INPUTS) == "NL East"


def test_kyle_tenders_come_from_the_inputs():
    k = O.kyle_tenders({"teamControl": {"kyleTenders": {"players": ["Pedro Pages"], "decided": "his card"}}})
    assert k == {"pedro pages": "his card"}
    assert O.kyle_tenders({}) == {}
    assert "pedro pages" in O.kyle_tenders(INPUTS)  # Kyle's card of Dec 16 2026 is in the inputs


# --- dollars stay dollars, and the allowance over the line comes from the inputs (audits B-65, H-02) ----------------

def test_a_restructure_moves_its_exact_dollars_not_the_table_figure():
    rs = {"from": 2027, "to": 2028, "amount_m": 18.0, "amount": 18_004_999.0, "room_2027_m": 18.0,
          "room_2027": 18_004_999.0}
    pay = O.plan_payroll({2027: 200e6, 2028: 150e6}, 2027, 0.0, [], rs)
    assert pay == {2027: 200e6 - 18_004_999.0, 2028: 150e6 + 18_004_999.0}
    assert O.restructure_dollars(rs, "room_2027") == 18_004_999.0
    assert O.restructure_dollars({"room_2027_m": 18.0}, "room_2027") == 18e6  # an older row: the table's figure


def test_the_budgets_read_the_allowance_from_the_inputs():
    b = O.budgets_for(INPUTS)  # today's file says $30M (Kyle's card of Dec 16 2026); the labels stay the planner's
    assert [lab for lab, _, _ in b] == [x[0] for x in O.BUDGETS] and [o for _, _, o in b] == [0.0, 0.0, 30_000_000.0]
    b = O.budgets_for({"budget": {"overMax": 12_500_000}})
    assert [o for _, _, o in b] == [0.0, 0.0, 12_500_000.0] and [lab for lab, _, _ in b] == [x[0] for x in O.BUDGETS]
