"""The trade finder's pieces: the trade block, the two readings, the realism rules and the inputs. No network: every
player is built here, and the block is FODS's page as recorded."""

from types import SimpleNamespace

import pytest

from fa_mlb import trades as T
from fa_mlb.money import load_inputs
from fa_mlb.value import PlayerValue, Replacement, Season

INPUTS = load_inputs()
RZ = T.Realism.of(INPUTS)
REPL = Replacement({sl: 2.0 for sl in ("C", "1B", "2B", "SS", "3B", "OF", "UT")}, {})


def player(name, elig, pts, team, contract, value=10e6, age=28.0, g=150.0):
    """`contract`: one (status, salary) per season from 2027; the rest of the five seasons are gone."""
    seasons = []
    for i in range(5):
        st, sal = contract[i] if i < len(contract) else ("gone", None)
        seasons.append(Season(2027 + i, pts_h=pts, g=g, status=st, salary=sal, value=value))
    fods = SimpleNamespace(team=team, fods_id=name)
    return PlayerValue(None, name, age, "H", set(elig) | {"UT"}, fods, SimpleNamespace(start_share=0.0), seasons)


def run_of(players):
    return SimpleNamespace(players=players, repl=REPL, price={"per_par": 100_000.0}, season=2027, variant="rule",
                           teams=[])


# --- the trade block -----------------------------------------------------------------------------------------------

def test_read_block_reads_every_team_and_note():
    block = T.read_block()
    assert len(block) == 55
    assert len({b.team for b in block}) == 19
    assert all("<" not in b.team for b in block)  # a colored team name is plain text
    lv = [b for b in block if b.team == "Lehigh Valley IronPigs"]
    assert lv and "rebuild" in lv[0].notes.lower()


# --- the readings --------------------------------------------------------------------------------------------------

def test_a_negative_salary_is_not_a_season_of_contract():
    p = player("Cole", {"C"}, 0, "G", [("guaranteed", 36e6), ("guaranteed", 36e6), ("guaranteed", -18e6)])
    assert T.on_contract(p, 1) and not T.on_contract(p, 2)
    assert T.salary(p, 2) == 0.0


def test_surplus_view_floors_a_guaranteed_year_and_never_a_control_year_below_zero():
    bad = player("Bad", {"C"}, 0, "X", [("guaranteed", 20e6)], value=2e6)
    # compete weight 1.0 in 2027: value 2 - salary 20 = -18, floored at the release cost -0.75 x 20 = -15.
    assert T.surplus_view(bad, "compete") == pytest.approx(-15e6)
    # Half the salary covered: 2 - 10 = -8, floored at -0.75 x 10 = -7.5.
    assert T.surplus_view(bad, "compete", 0.5) == pytest.approx(-7.5e6)
    tc = player("Kid", {"C"}, 0, "X", [("TC", 5e6)], value=1e6)
    assert T.surplus_view(tc, "compete") == 0.0


def test_receive_view_discounts_depth_and_a_rebuilders_veterans():
    a = player("A", {"C"}, 0, "X", [("TC", 0.0)], value=10e6)
    b = player("B", {"C"}, 0, "X", [("TC", 0.0)], value=10e6, age=33.0)
    one = T.surplus_view(a, "compete")
    assert T.receive_view([(a, 0.0), (b, 0.0)], "compete", RZ) == pytest.approx(one * (1 + RZ.depth))
    # A rebuilding team halves B (33): the larger reading is A's, B's half counts at the depth discount.
    want = T.surplus_view(a, "rebuild") + RZ.depth * RZ.rebuild_age_factor * T.surplus_view(b, "rebuild")
    assert T.receive_view([(a, 0.0), (b, 0.0)], "rebuild", RZ) == pytest.approx(want)
    dead = player("Dead", {"C"}, 0, "X", [("guaranteed", 20e6)], value=0.0)
    assert T.receive_view([(a, 0.0), (dead, 0.0)], "compete", RZ) == pytest.approx(one - 15e6)


def test_side_gain_counts_the_lineup_and_the_salary_each_side_pays():
    # Gwinnett's catcher X: 400 points in 150 games, replacement 2 a game -> 100 PAR; $10M, 2027 only.
    x = player("X", {"C"}, 400, "G", [("guaranteed", 10e6)])
    y = player("Y", {"SS"}, 450, "P", [("TC", 1e6), ("TC", 1e6)])  # 150 PAR, two seasons of control
    run = run_of([x, y])
    gw = T.Side.of(run, "G", "compete")
    # X leaves with half his salary covered: -100 PAR x $100k + $5M saved = -$5M in 2027 (weight 1.0).
    g, dpar, dsal = gw.gain([x], [], {id(x): 0.5})
    assert dpar[0] == pytest.approx(-100) and dsal[0] == pytest.approx(-5e6)
    assert g == pytest.approx(-5e6)
    # Y arrives: +150 PAR and $1M in 2027 and 2028 (weights 1.0 and 0.6).
    g, dpar, _ = gw.gain([], [y])
    assert dpar[:2] == pytest.approx([150, 150])
    assert g == pytest.approx((15e6 - 1e6) + 0.6 * (15e6 - 1e6))
    # The partner receives X with Gwinnett paying half: it pays $5M.
    partner = T.Side.of(run, "P", "rebuild")
    _, _, dsal = partner.gain([y], [x], {}, {id(x): 0.5})
    assert dsal[0] == pytest.approx(5e6 - 1e6)


def test_a_signed_free_agent_is_in_the_lineup_only_for_his_years():
    fa = player("FA", {"OF"}, 450, "", [("gone", None)])
    run = run_of([fa])
    gw = T.Side.of(run, "G", "compete", signed=[(fa, 2)])
    assert [len(r) for r in gw.rosters] == [1, 1, 0, 0, 0]


# --- realism -------------------------------------------------------------------------------------------------------

def test_no_two_quarters_for_a_dollar():
    star = player("Star", {"SS"}, 600, "P", [("TC", 1e6)] * 5, value=40e6)
    mid = player("Mid", {"C"}, 450, "G", [("TC", 1e6)] * 5, value=15e6)
    f = SimpleNamespace(rz=RZ)
    combo = [(mid, 0.0), (mid, 0.0)]
    assert not T.Finder.consolidates(f, [star], combo)  # 15 < 0.6 x 40
    good = player("Good", {"C"}, 500, "G", [("TC", 1e6)] * 5, value=30e6)
    assert T.Finder.consolidates(f, [star], [(good, 0.0)])


def test_diversify_limits_each_player_and_partner():
    a = player("A", {"C"}, 0, "G", [("TC", 0.0)])
    b = player("B", {"C"}, 0, "G", [("TC", 0.0)])

    def idea(partner, gives, score):
        return T.Idea("get", partner, [], gives, {}, score, score, score, score, 0.0, 0.0, [0.0] * 5)

    ideas = [idea("P1", [a], 9), idea("P2", [a], 8), idea("P3", [a, b], 7), idea("P1", [b], 6), idea("P1", [b], 5)]
    got = T.diversify(ideas, RZ)
    assert [(i.partner, i.gw_gain) for i in got] == [("P1", 9), ("P2", 8), ("P1", 6)]


# --- inputs --------------------------------------------------------------------------------------------------------

def test_trade_inputs_quote_their_sources():
    t = INPUTS["trades"]
    assert "cover a player" in t["rules"]["cover"] and t["rules"]["coverMax"] == 0.5
    for d in t["directions"] + t["available"]:
        assert d["source"] and d["quote"]
    assert RZ.premium == 0.1 and RZ.max_per_give == 2
    assert INPUTS["budget"]["chosen"] == "restructure, up to $30M over"
    assert "Up to $20M over if needed" in INPUTS["budget"]["decided"]
