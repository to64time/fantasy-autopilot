"""The free-agent bid strategy's pieces: a rival's most (held to its room), the likely and high prices, the timing
(now when Gwinnett out-values everyone or the player is scarce, answer when there are substitutes), and the bid list
written for the offseason autopilot. No network: every player and team is built here."""

import json
from types import SimpleNamespace

import pytest

from fa_mlb import bids as B, offseason as O
from fa_mlb.money import Money, load_inputs
from fa_mlb.value import PlayerValue, Replacement, Season

INPUTS = load_inputs()
MONEY = Money.from_inputs(INPUTS)
MULTS = O.mult(INPUTS)
LO = MONEY.minimum(2027)
REPL = Replacement({sl: 2.0 for sl in ("C", "1B", "2B", "SS", "3B", "OF", "UT")}, {})
RUN = SimpleNamespace(repl=REPL, price={"per_par": 100_000.0}, season=2027)


def hitter(name, elig, pts, g=150.0, team="", status="guaranteed", fods_id=None):
    s = Season(2027, pts_h=pts, g=g, status=status)
    fods = SimpleNamespace(team=team, fods_id=fods_id) if team or fods_id else None
    return PlayerValue(None, name, 30.0, "H", set(elig) | {"UT"}, fods, SimpleNamespace(start_share=0.0), [s])


def rival(name, players, capacity=100e6, direction="compete"):
    from fa_mlb import league as LG
    return B.Rival(name, direction, "test", 1, "", 150e6, 0.0, capacity, 0.0, capacity, 0, players,
                   LG.best_lineup(players, 0, REPL).total)


def fa(p, gw_2027, vals, max_years=5):
    return O.FreeAgent(p, "", vals, gw_2027, max_years, 0.0, 1)


# --- a rival's most ------------------------------------------------------------------------------------------------

def test_a_rival_bids_what_he_adds_to_its_own_lineup_and_no_more_than_its_room():
    star = hitter("Star", {"OF"}, 600)  # 600 - 300 replacement = 300 PAR = $30M a season to a team with the hole
    empty = rival("Empty", [])
    full = rival("Full", [hitter("Own OF", {"OF"}, 500), hitter("Own OF 2", {"OF"}, 500),
                          hitter("Own OF 3", {"OF"}, 500), hitter("Own 1B", {"1B"}, 500),
                          hitter("Own UT", {"1B"}, 500)])
    vals = [30e6] * 5
    a = B.rival_most(empty, star, vals, RUN, MULTS, LO, 5)
    assert a.adds_2027 == pytest.approx(30e6)
    assert (a.years, a.limited_by) == (5, "value")
    assert a.points == pytest.approx(5 * a.aav * 1.2 / 1e6)
    b = B.rival_most(full, star, vals, RUN, MULTS, LO, 5)
    assert b.adds_2027 == pytest.approx(10e6)  # it only gains over its worst starter: 600 - 500 = 100 PAR
    poor = rival("Poor", [], capacity=5e6)
    c = B.rival_most(poor, star, vals, RUN, MULTS, LO, 5)
    assert (c.aav, c.limited_by) == (5e6, "room")
    assert B.rival_most(rival("Broke", [], capacity=0.0), star, vals, RUN, MULTS, LO, 5).points == 0.0


def test_a_rebuilding_rival_pays_less_for_a_veteran_on_a_short_deal():
    vet = hitter("Vet", {"OF"}, 600)
    vals = [30e6, 0.0]
    win = B.rival_most(rival("Win", []), vet, vals, RUN, MULTS, LO, 2)
    young = B.rival_most(rival("Young", [], direction="rebuild"), vet, vals, RUN, MULTS, LO, 2)
    assert young.points < win.points


# --- pricing and timing --------------------------------------------------------------------------------------------

def target(gw, rivals_points, vals=None, elig=("OF",), name="Target", factor=0.62):
    t = B.Target(fa(hitter(name, set(elig), 500), gw, vals or [gw] * 5), [], 0.0, 0.0)
    t.rivals = [B.RivalBid(f"R{i}", p, 5, p * 1e6 / 6, 0.0, "value") for i, p in enumerate(rivals_points)]
    t.high = max(rivals_points, default=0.0)
    t.likely = t.high * factor
    got = B.price(t.fa, round(t.likely + O.MARGIN, 2), MULTS, LO)
    t.years, t.aav, t.points, t.walk_aav, t.score = got
    t.walk_points = t.years * t.walk_aav * MULTS[t.years] / 1e6
    t.over_walk = sum(1 for r in t.rivals if r.points + O.MARGIN > t.walk_points)
    t.chance = "strong" if not t.over_walk else "contested"
    return t


def test_gwinnett_opens_a_point_over_the_likely_price_and_walks_away_at_its_fair_value():
    t = target(20e6, [100.0])
    assert t.points == pytest.approx(62.0 + 1.0, abs=0.06)  # a point over 0.62 x the top rival's most
    assert t.walk_aav > t.aav
    assert t.chance == "strong"  # 5y at $20M walks away at 120 points, over the rival's full 100
    assert target(20e6, [150.0]).chance == "contested"  # a rival at 150 points tops that walk-away


def test_now_when_strong_or_scarce_answer_when_there_are_substitutes():
    a = target(20e6, [40.0], name="A")  # strong
    b = target(20e6, [150.0], name="B")  # contested
    c = target(18e6, [150.0], name="C")  # contested, an outfielder like B
    d = target(17e6, [150.0], name="D")
    e = target(18e6, [150.0], elig=("3B",), name="E")  # contested, alone at 3B
    B.time_targets([a, b, c, d, e])
    assert a.timing == "now"
    assert b.timing == "answer" and set(b.substitutes) >= {"C", "D"}
    assert e.timing == "now" and "scarce" in e.why
    assert B.slot_class(hitter("DH", {"DH"}, 400)) == {"DH"}
    sp = PlayerValue(None, "SP", 30.0, "P", {"SP"}, None, SimpleNamespace(start_share=1.0), [Season(2027)])
    assert B.slot_class(sp) == {"SP"}


# --- the plan file -------------------------------------------------------------------------------------------------

def test_bid_list_rounds_the_price_up_and_never_puts_the_walk_away_under_it():
    assert B.round_aav(11_684_001) == 11_690_000
    assert B.floor_aav(18_869_999) == 18_860_000
    t = target(20e6, [100.0], name="Randy Arozarena")
    t.fa.player.fods = SimpleNamespace(team="", fods_id="790e8ebe-374f-4eed-9369-83639586bb7c")
    t.timing, t.why = "now", "test"
    row = B.plan_bids({"picks": [B.Pick(t, "primary", 20e6)]})[0]
    assert row["fodsId"] == "790e8ebe-374f-4eed-9369-83639586bb7c"
    assert row["aav"] % 10_000 == 0 and row["walkAwayAav"] >= row["aav"]
    assert row["open"] == "now" and row["role"] == "primary"
    assert row["years"] * row["aav"] * MULTS[row["years"]] / 1e6 >= t.points - 1e-9


def test_write_plan_keeps_everything_but_the_bids(tmp_path):
    src = json.loads((B.Path(__file__).resolve().parents[2] / "fixtures/baseball/offseason-moves-2026-12-11.json").read_text())
    path = tmp_path / "offseason-moves.json"
    path.write_text(json.dumps(src))
    t = target(20e6, [100.0], name="Randy Arozarena")
    t.timing, t.why = "answer", "test"
    b = {"picks": [B.Pick(t, "primary", 20e6)], "strategy": B.Strategy(late_from="2027-02-01"),
         "gwinnett": {"payroll": 202_873_067, "tenders": 6.08e6, "ceiling": 264e6, "budget": 55.05e6}}
    with pytest.raises(B.PlanRefused, match="keeps only"):  # one target for the file's long list
        B.write_plan(b, path)
    B.write_plan(b, path, force=True, say=lambda m: None)
    out = json.loads(path.read_text())
    assert [x["player"] for x in out["bids"]] == ["Randy Arozarena"]
    assert out["lateFrom"] == "2027-02-01"
    for k in ("restructure", "tenders", "budget", "team", "activeUntil"):
        assert out[k] == src[k]


def test_strategy_settings_cite_their_sources():
    s = B.Strategy.from_inputs(INPUTS)
    assert s.market_factor == pytest.approx(0.62)
    assert s.payroll == 202_873_067 and s.tenders == 9_200_000  # with Kyle's four depth tenders (Dec 16 2026)
    assert s.late_from == "2027-02-01"
    blob = json.dumps(INPUTS["bidStrategy"])
    assert "Source" in blob and "Dec 16 2026" in blob


def test_not_in_pool_reads_the_names_from_the_inputs():
    st = B.Strategy.from_inputs({"bidStrategy": {"notInPool": ["Kyle Leahy"]}, "budget": {"overMax": 20e6}})
    assert st.not_in_pool == ("Kyle Leahy",)
    assert B.Strategy.from_inputs({}).not_in_pool == ()


def test_must_reads_kyles_targets_from_the_inputs():
    st = B.Strategy.from_inputs({"bidStrategy": {"must": ["Chris Sale"]}, "budget": {"overMax": 20e6}})
    assert st.must == ("Chris Sale",)
    assert B.Strategy.from_inputs({}).must == ()



def _plan(tmp_path, bids):
    path = tmp_path / "offseason-moves.json"
    path.write_text(json.dumps({"season": 2027, "budget": {"taxLine": 244e6, "overMax": 20e6}, "bids": bids}))
    return path


def _b(names, must=()):
    picks = []
    for n in names:
        t = target(20e6, [100.0], name=n)
        t.timing, t.why = "now", "test"
        picks.append(B.Pick(t, "primary", 20e6))
    return {"picks": picks, "strategy": B.Strategy(must=tuple(must)),
            "gwinnett": {"payroll": 200e6, "tenders": 6e6, "ceiling": 264e6, "budget": 58e6}}


def test_write_plan_refuses_an_empty_or_gutted_list_and_leaves_the_file_whole(tmp_path):
    old = [{"player": n, "years": 2, "aav": 5_000_000, "walkAwayAav": 6_000_000, "role": "primary", "open": "now"}
           for n in ("A One", "B Two", "C Three", "D Four")]
    path = _plan(tmp_path, old)
    before = path.read_text()
    with pytest.raises(B.PlanRefused, match="no bids"):
        B.write_plan(_b([]), path)
    with pytest.raises(B.PlanRefused, match="keeps only 1 of the file's 4"):
        B.write_plan(_b(["A One", "New Guy"]), path)
    with pytest.raises(B.PlanRefused, match="drops B Two"):  # Kyle's must target, in the file, gone from the run
        B.write_plan(_b(["A One", "C Three", "D Four"], must=["B Two"]), path)
    assert path.read_text() == before and not list(tmp_path.glob("*.tmp")) and not list(tmp_path.glob(".*.tmp"))


def test_write_plan_says_what_changed_and_writes_by_rename(tmp_path):
    old = [{"player": n, "years": 2, "aav": 5_000_000, "walkAwayAav": 6_000_000, "role": "primary", "open": "now"}
           for n in ("A One", "B Two")]
    path = _plan(tmp_path, old)
    said = []
    B.write_plan(_b(["A One", "New Guy"]), path, say=said.append)
    assert any("added New Guy" in m for m in said) and any("dropped B Two" in m for m in said)
    assert any("changed A One" in m for m in said)
    out = json.loads(path.read_text())
    assert [r["player"] for r in out["bids"]] == ["A One", "New Guy"] and out["budget"]["overMax"] == 20e6
    assert not list(tmp_path.glob(".*.tmp"))


def test_a_bid_row_the_workers_schema_would_refuse_is_never_written_even_with_force():
    ok = {"player": "A One", "years": 2, "aav": 5_000_000, "walkAwayAav": 6_000_000, "role": "primary", "open": "now"}
    B.check_plan_bids([ok])
    for bad, why in (({**ok, "years": 6}, "years"), ({**ok, "aav": 700_000}, "aav"),
                     ({**ok, "walkAwayAav": 4_000_000}, "walkAwayAav"), ({**ok, "role": "maybe"}, "role"),
                     ({**ok, "open": "later"}, "open")):
        with pytest.raises(B.PlanRefused, match=why):
            B.check_plan_bids([bad])
    with pytest.raises(B.PlanRefused, match="twice"):
        B.check_plan_bids([ok, {**ok, "player": "a one"}])


# --- qualifying offers (Kyle's card of Jan 1 2027: "Yes, reprice those three first") -----------------------------

def test_qo_settings_cite_fods_and_the_cbas_taxpayer_row():
    qo = INPUTS["qualifyingOffer"]
    assert {m["player"] for m in qo["made"]} == {"Michael King", "Chris Sale", "Randy Arozarena"}
    assert "FODS" in qo["madeSource"] and "46.30" in qo["madeSource"]
    sg = qo["signing"]
    assert sg["taxpayer"] is True and "256,391,119" in sg["taxpayerSource"]
    assert [r["rounds"] for r in sg["forfeits"]] == [[2, 5], [3, 6]]
    assert [r["isbp"] for r in sg["forfeits"]] == [1_000_000, 0]
    assert "2nd and 5th Highest | $1,000,000 | 3rd and 6th Highest | $0" in sg["forfeitsSource"]
    qc = INPUTS["bidStrategy"]["qoCost"]
    assert qc["draftSlot"] in range(19, 29) and qc["draftSlotSource"] and qc["reading"]
    s = B.Strategy.from_inputs(INPUTS)
    assert s.qo_points == pytest.approx(46.3)  # 1 year x $23.15M x 2.0
    assert s.qo_team("Chris Sale") == "Indianapolis Indians" and s.qo_team("Alec Bohm") == ""


def test_a_qo_signing_costs_what_the_draft_loses_without_its_picks():
    s = B.qo_signings(INPUTS)
    assert [g.rounds for g in s] == [(2, 5), (3, 6)]
    fx = json.loads((B.REPO / INPUTS["bidStrategy"]["qoCost"]["fixture"]).read_text())
    slot = INPUTS["bidStrategy"]["qoCost"]["draftSlot"]
    six, four, two = (B.draft_plan_value(fx, slot, r) for r in ({1, 2, 3, 4, 5, 6}, {1, 3, 4, 6}, {1, 4}))
    assert six > four > two > 0
    assert s[0].draft == pytest.approx(six - four) and s[1].draft == pytest.approx(four - two)
    assert s[0].cost == pytest.approx(s[0].draft + 1e6) and s[1].cost == pytest.approx(s[1].draft)
    assert "2nd and 5th round picks" in s[0].says() and "$1.0M of international pool" in s[0].says()


def qo_strategy(**kw):
    return B.Strategy(qo_made=(("Target", "Indianapolis Indians"),), qo_points=46.3,
                      qo_signings=(B.QoSigning((2, 5), 1e6, 4e6), B.QoSigning((3, 6), 0.0, 3e6)), **kw)


def priced(strat, gw=20e6, qo_n=0, name="Target", cap=100e6):
    f = fa(hitter(name, {"OF"}, 500), gw, [gw] * 5)
    return B.target(f, {"R": rival("R", [], capacity=cap)}, RUN, MULTS, LO, strat, None, qo_n)


def test_a_qo_target_is_bid_a_point_over_the_qo_and_walks_away_lower_by_its_cost():
    plain = priced(B.Strategy(), cap=3e6)
    t = priced(qo_strategy(), cap=3e6)  # the one rival can pay little, so the QO sets the price
    assert plain.points < 46.3
    assert t.qo_team == "Indianapolis Indians" and t.qo_cost == pytest.approx(5e6)
    assert t.points == pytest.approx(47.3, abs=0.2)  # a point over Indianapolis's 1 year at the QO amount
    assert t.walk_aav < plain.walk_aav  # 2nd + 5th round picks and $1M of pool come off the surplus
    assert t.score == pytest.approx(B.price(t.fa, 47.3, MULTS, LO)[4] - 5e6, rel=1e-3)
    assert "bids start over its 46.3 pts" in t.why and "counted in the walk-away" in t.why
    second = priced(qo_strategy(), cap=3e6, qo_n=1)  # the 3rd and 6th round picks: $3M
    assert second.qo_cost == pytest.approx(3e6) and second.walk_aav > t.walk_aav


def test_no_third_qo_signing_and_none_that_is_not_worth_the_price():
    t = priced(qo_strategy(), qo_n=2)
    assert (t.years, t.chance) == (0, "long shot") and "does not say" in t.why
    assert priced(B.Strategy(), gw=12e6).years  # worth his price with no QO on him ...
    t = priced(qo_strategy(), gw=12e6)  # ... and not once his signing costs $5M
    assert t.years == 0 and t.chance == "long shot"
    assert "Indianapolis Indians's qualifying offer" in t.why and "once signing him costs" in t.why


def test_a_qo_player_kyle_keeps_is_bid_over_the_qo_without_the_cost_but_counts_as_a_signing():
    kept = priced(qo_strategy(qo_kept=("Target",)), cap=3e6)
    plain = priced(B.Strategy(), cap=3e6)
    assert kept.qo_cost == 0.0 and kept.walk_aav == pytest.approx(plain.walk_aav)
    assert kept.points == pytest.approx(47.3, abs=0.2) and "a cost Kyle takes" in kept.why
    s = B.Strategy.from_inputs(INPUTS)
    assert set(s.qo_kept) | set(s.skip) == {"Chris Sale", "Randy Arozarena", "Michael King"}
    assert not set(s.qo_kept) & set(s.skip) and not set(s.skip) & set(s.must)


def test_only_rows_reprices_the_named_players_and_moves_backups_up_inside_the_budget():
    row = lambda n, aav, role: {"player": n, "years": 5, "aav": aav, "walkAwayAav": aav, "role": role,  # noqa: E731
                                "open": "now", "why": "w"}
    old = [row("A", 10e6, "primary"), row("Q", 8e6, "primary"), row("K", 7e6, "primary"),
           row("B1", 9e6, "backup"), row("B2", 6e6, "backup"), row("B3", 1e6, "backup")]
    out = B.only_rows(old, [row("Q", 9e6, "primary")], {"Q", "K"}, budget=30e6)
    assert [(r["player"], r["role"]) for r in out] == [("A", "primary"), ("Q", "primary"), ("B1", "primary"),
                                                       ("B2", "backup"), ("B3", "backup")]
    assert out[1]["aav"] == 9e6 and "moved up from backup: K" in out[2]["why"]
    tight = B.only_rows(old, [], {"Q", "K"}, budget=21e6)  # 11M left: B1 (9M) fits, then B3 (1M), not B2
    assert [r["player"] for r in tight if r["role"] == "primary"] == ["A", "B1", "B3"]
    assert old[3]["role"] == "backup"  # the file's rows are not changed in place
    fresh = [row("Q", 9e6, "primary"), row("N", 2e6, "backup"), row("M", 5e6, "primary")]
    grown = B.only_rows(old, fresh, {"N", "M"}, budget=30e6)  # 26M spent: N (2M) joins, M (5M) does not fit
    assert [(r["player"], r["role"]) for r in grown] == [("A", "primary"), ("Q", "primary"), ("K", "primary"),
                                                         ("N", "primary"), ("B1", "backup"), ("B2", "backup"),
                                                         ("B3", "backup")]


def test_write_plan_only_keeps_the_other_rows_the_late_date_and_the_note(tmp_path):
    path = tmp_path / "offseason-moves.json"
    src = json.loads((B.Path(__file__).resolve().parents[2] / "leagues/baseball/offseason-moves.json").read_text())
    path.write_text(json.dumps(src))
    b = {"picks": [], "strategy": B.Strategy(late_from="2030-01-01", must=("Alec Bohm",)),
         "gwinnett": {"payroll": 202_873_067, "tenders": 9.2e6, "ceiling": 274e6, "budget": 61.93e6}}
    lines = []
    B.write_plan(b, path, only={"Ian Happ"}, say=lines.append)
    out = json.loads(path.read_text())
    assert [r["player"] for r in out["bids"]] == [r["player"] for r in src["bids"] if r["player"] != "Ian Happ"]
    assert out["lateFrom"] == src["lateFrom"] and out["bidsNote"] == src["bidsNote"]
    assert any(x.startswith("  plan: dropped Ian Happ") for x in lines)


def test_a_pitcher_the_league_counts_as_a_starter_fills_only_starter_slots():
    s = B.Strategy.from_inputs(INPUTS)
    assert ("Nick Martinez", "SP") in s.pitcher_roles
    assert all(x["source"] for x in INPUTS["bidStrategy"]["pitcherRoles"])
    dual = PlayerValue(None, "Nick Martinez", 36.0, "P", {"SP", "RP"}, None, SimpleNamespace(start_share=0.5), [])
    other = PlayerValue(None, "Other Arm", 30.0, "P", {"SP", "RP"}, None, SimpleNamespace(start_share=0.5), [])
    s.apply_roles([dual, other])
    assert dual.elig == {"SP"} and other.elig == {"SP", "RP"}


def test_the_money_plan_trade_finder_and_offseason_planner_hold_a_pitcher_to_his_one_role():
    """league.apply_pitcher_roles, which payroll.build, trades.find and offseason.build call on the run's players: the
    same list as the bid run (Justin's answer 4, Dec 29 2026). Six better starters fill the SP slots; listed SP,RP
    Martinez relieves, held to SP he sits, and his PAR is the same either way."""
    from fa_mlb import league as LG

    def arm(name, elig, pts, gs=30.0):
        return PlayerValue(None, name, 30.0, "P", set(elig), None, SimpleNamespace(start_share=1.0),
                           [Season(2027, pts_p=pts, gs=gs, start_eq=gs)])

    repl = Replacement({**REPL.rate, "SP": 7.0, "RP": 1.6}, {})
    six = [arm(f"Starter {i}", {"SP"}, 600.0 - 10 * i) for i in range(6)]
    martinez = arm("Nick Martinez", {"SP", "RP"}, 400.0)
    listed = LG.best_lineup(six + [martinez], 0, repl)
    assert any(c is martinez and sl == "RP" for sl, c, _ in listed.pitchers)
    LG.apply_pitcher_roles(six + [martinez], INPUTS)
    assert martinez.elig == {"SP"}
    held = LG.best_lineup(six + [martinez], 0, repl)
    assert all(c is not martinez for _, c, _ in held.pitchers)
    assert held.total == pytest.approx(listed.total - LG.pitcher_par(martinez, martinez.seasons[0], repl))
    with pytest.raises(ValueError, match="pitcherRoles"):
        LG.apply_pitcher_roles([martinez], {"bidStrategy": {"pitcherRoles": [{"player": "Nick Martinez", "role": "SP/RP"}]}})
