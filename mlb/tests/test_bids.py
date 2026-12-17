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
