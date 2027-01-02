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
    block = T.read_block(T.FIXTURES / "trade-block-aaa-2026-12-10.html")
    assert len(block) == 55
    assert len({b.team for b in block}) == 19
    assert all("<" not in b.team for b in block)  # a colored team name is plain text
    lv = [b for b in block if b.team == "Lehigh Valley IronPigs"]
    assert lv and "rebuild" in lv[0].notes.lower()


def test_the_newest_block_is_the_desks_read_and_its_notes_say_who_wants_prospects():
    assert T.block_path().name == "trade-block-aaa-2027-01-01.json"
    block = T.read_block()
    assert len(block) == 39 and len({b.team for b in block}) == 14
    assert {b.name for b in block if b.team == "Round Rock Express"} >= {"Vladimir Guerrero Jr.", "Alex Bregman"}
    dec16 = T.read_block(T.FIXTURES / "trade-block-aaa-2026-12-16.json")
    assert len(dec16) == 38 and len({b.team for b in dec16}) == 15
    gore = next(b for b in block if b.name == "Mackenzie Gore")
    assert gore.team == "Buffalo Bisons" and gore.fods_id == "c43c2f14-ff4f-4afd-a4ca-cdd8772d5493"
    assert {b.team for b in block if T.only_young(b.notes)} == {"Lehigh Valley IronPigs", "Omaha Storm Chasers"}
    assert T.wants_young("still available looking for SP specs") and T.wants_young("Prospects")
    assert T.wants_young("Looking for MILB or recently called up talent")
    assert not T.wants_young("looking for a solid return") and not T.wants_young("cheap")
    assert not T.only_young("Prospects")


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


def test_a_cover_holds_for_the_current_season_only():
    # Justin (Slack DM to Kyle, Dec 29 2026): covered salary counts for the current season only. A $20M contract
    # for 2027-2028 with half covered: the team that gets him pays $10M in 2027 and the whole $20M in 2028.
    assert RZ.cover_seasons == 1 and INPUTS["trades"]["rules"]["coverSeasons"] == 1
    x = player("X", {"C"}, 400, "G", [("guaranteed", 20e6), ("guaranteed", 20e6)], value=2e6)
    y = player("Y", {"SS"}, 450, "P", [("TC", 1e6), ("TC", 1e6)])
    run = run_of([x, y])
    gw = T.Side.of(run, "G", "compete", cover_seasons=RZ.cover_seasons)
    _, _, dsal = gw.gain([x], [], {id(x): 0.5})
    assert dsal[:2] == pytest.approx([-10e6, -20e6])  # Gwinnett saves half of 2027 and all of 2028
    partner = T.Side.of(run, "P", "rebuild", cover_seasons=RZ.cover_seasons)
    _, _, dsal = partner.gain([y], [x], {}, {id(x): 0.5})
    assert dsal[:2] == pytest.approx([10e6 - 1e6, 20e6 - 1e6])
    # The contract reading: 2027 at half (2 - 10 = -8, floor -7.5), 2028 in full (2 - 20 = -18, floor -0.5 x 20).
    w = T.V.DIRECTIONS["compete"]
    assert T.surplus_view(x, "compete", 0.5) == pytest.approx(w[0] * -7.5e6 + w[1] * -10e6)
    # Held for every year (the reading before Justin's answer), the 2028 half would be a second discount.
    assert T.surplus_view(x, "compete", 0.5, cover_seasons=5) == pytest.approx(w[0] * -7.5e6 + w[1] * -5e6)
    # The neutral balance reads it the same way.
    assert T.neutral_balance([], [x], {id(x): 0.5}) == pytest.approx(-T.surplus_view(x, T.NEUTRAL, 0.5))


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


def _talent(p, v):
    p.talent = {"compete": v, "retool": v, "rebuild": v}
    return p


def _finder(direction, team="P", young_only=(), young_for=(), rz=None):
    rz = rz or T.Realism(talent_floor=0.8, rebuild_youth=True)
    teams = {team: SimpleNamespace(direction=direction)}
    f = SimpleNamespace(rz=rz, teams=teams, young_only_teams=set(young_only), young_for=set(young_for))
    f.is_young = lambda p: T.Finder.is_young(f, p)
    return f


def test_a_gm_never_gives_a_star_for_spare_parts_salary_aside():
    star = _talent(player("Star", {"SS"}, 600, "P", [("guaranteed", 27e6)] * 5, age=28.0), 60e6)
    spare = _talent(player("Spare", {"C"}, 100, "G", [("TC", 1e6)] * 5, age=28.0), 15e6)
    other = _talent(player("Other", {"C"}, 100, "G", [("TC", 1e6)] * 5, age=28.0), 10e6)
    f = _finder("retool")
    # 15 + 0.6 x 10 = 21 back for 60: no, whatever the contracts say.
    assert T.Finder.unrealistic(f, "P", [star], [spare, other]) == "gives more as players than it gets"
    good = _talent(player("Good", {"C"}, 400, "G", [("TC", 1e6)] * 5, age=28.0), 45e6)
    assert T.Finder.unrealistic(f, "P", [star], [good, other]) is None  # 45 + 6 = 51 >= 48
    # A salary move asks for nothing: the floor does not apply.
    assert T.Finder.unrealistic(f, "P", [], [spare]) is None


def test_a_rebuilding_team_wants_youth_back_and_a_retooling_one_keeps_its_young_players():
    vet = _talent(player("Vet", {"C"}, 400, "G", [("TC", 1e6)] * 5, age=33.0), 50e6)
    kid = _talent(player("Kid", {"C"}, 400, "G", [("TC", 1e6)] * 5, age=26.0), 50e6)
    theirs_old = _talent(player("Old", {"SS"}, 400, "P", [("TC", 1e6)] * 5, age=31.0), 40e6)
    theirs_young = _talent(player("Young", {"SS"}, 400, "P", [("TC", 1e6)] * 5, age=26.0), 40e6)
    rebuild = _finder("rebuild")
    assert T.Finder.unrealistic(rebuild, "P", [theirs_old], [vet]) == "a rebuilding team would get a veteran as the main piece"
    assert T.Finder.unrealistic(rebuild, "P", [theirs_old], [kid]) is None
    retool = _finder("retool")
    assert T.Finder.unrealistic(retool, "P", [theirs_young], [vet]) == "a retooling team would swap a young player for a veteran"
    assert T.Finder.unrealistic(retool, "P", [theirs_old], [vet]) is None
    assert T.Finder.unrealistic(_finder("compete"), "P", [theirs_young], [vet]) is None  # a contender takes the vet


def test_a_block_note_asking_for_prospects_needs_a_young_player_in_the_deal():
    vet = _talent(player("Vet", {"C"}, 400, "G", [("TC", 1e6)] * 5, age=29.0), 50e6)
    kid = _talent(player("Kid", {"C"}, 400, "G", [("TC", 1e6)] * 5, age=24.0), 50e6)
    gore = _talent(player("Gore", {"SP"}, 400, "P", [("TC", 1e6)] * 5, age=28.0), 40e6)
    f = _finder("compete", young_for={"Gore"})
    assert T.Finder.unrealistic(f, "P", [gore], [vet]) == "its block note asks for prospects"
    assert T.Finder.unrealistic(f, "P", [gore], [kid]) is None
    lv = _finder("compete", young_only={"P"})  # "ONLY want very good or top prospects near MLB": every player
    assert T.Finder.unrealistic(lv, "P", [], [vet]) == "its block note asks for prospects"


def test_a_core_player_goes_only_by_name_on_kyles_word():
    hall = player("DL Hall", {"RP"}, 100, "G", [("TC", 1e6)] * 5, age=28.0)
    marte = player("Ketel Marte", {"2B"}, 500, "G", [("guaranteed", 15e6)] * 5, age=33.0)
    spare = player("Spare", {"C"}, 50, "G", [("TC", 1e6)] * 5, age=28.0)
    core = {id(hall): "DL Hall", id(marte): "Ketel Marte"}

    def may(rz, p):
        return T.Finder.may_give(SimpleNamespace(rz=rz, core=core), p)

    off = T.Realism(core_gives=False)
    assert not may(off, hall) and not may(off, marte) and may(off, spare)
    named = T.Realism(core_gives=False, core_allowed=("DL Hall",))
    assert may(named, hall) and not may(named, marte)
    assert may(T.Realism(), marte)  # coreGives on (the default): every player may go
    assert T.Realism.of({"trades": {"realism": {"coreGives": False, "coreAllowed": ["DL Hall"]}}}).core_allowed == ("DL Hall",)


def test_a_kept_player_is_never_offered_core_or_not():
    hall = player("DL Hall", {"RP"}, 100, "G", [("TC", 1e6)] * 5, age=28.0)
    spare = player("Spare", {"C"}, 50, "G", [("TC", 1e6)] * 5, age=28.0)

    def may(rz, core, p):
        return T.Finder.may_give(SimpleNamespace(rz=rz, core=core), p)

    kept = T.Realism(core_gives=False, keep=("DL Hall",))
    assert not may(kept, {}, hall) and may(kept, {}, spare)  # not core, still kept
    assert not may(T.Realism(keep=("DL Hall",)), {}, hall)  # even with coreGives on
    both = T.Realism(core_gives=False, core_allowed=("DL Hall",), keep=("DL Hall",))
    assert not may(both, {id(hall): "DL Hall"}, hall)  # keep wins over coreAllowed
    assert T.Realism.of({"trades": {"realism": {"keep": ["DL Hall"]}}}).keep == ("DL Hall",)
    assert RZ.keep == ("DL Hall",)  # Kyle's hold of Dec 16 2026, in offseason-2027.json
    # Another spelling of his name is still him, and the deadline plan's named core is kept the same way (B-62).
    assert not may(kept, {}, player("D.L. Hall", {"RP"}, 100, "G", [("TC", 1e6)] * 5, age=28.0))
    named = T.Realism(core_named=("Spare",))
    assert not may(named, {}, spare) and may(named, {}, hall)


# --- inputs --------------------------------------------------------------------------------------------------------

def test_trade_inputs_quote_their_sources():
    t = INPUTS["trades"]
    assert "cover a player" in t["rules"]["cover"] and t["rules"]["coverMax"] == 0.5
    assert t["rules"]["coverSeasons"] == 1 and "current season only" in t["rules"]["coverSeasonsSource"]
    for d in t["directions"] + t["available"]:
        assert d["source"] and d["quote"]
    assert RZ.premium == 0.1 and RZ.max_per_give == 2
    # Round 2 (Dec 16 2026): the player-for-player floor, youth for rebuilders, no core player, a 2027 need.
    assert RZ.talent_floor == 0.8 and RZ.rebuild_youth and not RZ.core_gives
    assert RZ.min_lineup_2027 == 10 and RZ.young_age == 25
    assert INPUTS["budget"]["chosen"] == "restructure, up to $20M over"  # the label; the allowance is overMax
    assert "Up to $20M over if needed" in INPUTS["budget"]["decided"]
    assert INPUTS["budget"]["overMax"] == 30_000_000  # Kyle's card of Dec 16 2026: "Go to $30M over ($274M)"
