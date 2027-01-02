"""The Opening Day roster plan (spring.py): options, the starting-pitcher count, MLB playing time, the 26-man's caps,
the limits. No network."""

import dataclasses
from types import SimpleNamespace

from fa_mlb import spring as SP
from fa_mlb.value import PlayerValue, Season

RULES = SP.Rules.load()
FAST = dataclasses.replace(RULES, seasons=1)


def player(name, elig, *, pts_h=0.0, g=0.0, pts_p=0.0, gs=0.0, apps=0.0, start_share=0.0, role="H"):
    s = Season(2027, pts_h=pts_h, pts_p=pts_p, g=g, gs=gs, apps=apps, start_eq=gs)
    proj = SimpleNamespace(start_share=start_share, hitter={"b_pa": 4 * g} if g else {},
                           pitcher={"p_outs": 18 * gs + 3.3 * apps} if gs + apps else {}, mlbam_id=None)
    return PlayerValue(None, name, 27.0, role, set(elig), None, proj, [s, Season(2028)])


def member(name, elig, now="active_26", token="TC", next_token="TC", used=0, sends=0, **kw):
    m = SP.Member(name, None, None, player(name, elig, **kw), now, token, next_token, used, sends)
    SP.day_model(m, FAST)
    return m


def hitter(name, pos, pts, now="active_26", **kw):
    return member(name, {pos, "UT"}, now=now, pts_h=pts, g=150.0, **kw)


def starter(name, pts, now="active_26", elig=("SP",), **kw):
    return member(name, set(elig), now=now, pts_p=pts, gs=30.0, start_share=1.0, role="SP", **kw)


def reliever(name, pts, now="active_26", **kw):
    return member(name, {"RP"}, now=now, pts_p=pts, apps=60.0, role="RP", **kw)


# --- options and the starting-pitcher count -------------------------------------------------------------------------

def test_options_follow_the_cba():
    assert SP.Member("a", None, None, None, "active_26", "$9.83M", "$9.83M").optionable(RULES)[0] is False
    assert SP.Member("b", None, None, None, "active_26", "ARB3", "UFA").optionable(RULES)[0] is False
    assert SP.Member("c", None, None, None, "active_26", "ARB4", "ARB5").optionable(RULES)[0] is False
    assert SP.Member("d", None, None, None, "active_26", "TC", "TC", 3, 0).optionable(RULES)[0] is False
    assert SP.Member("e", None, None, None, "active_26", "TC", "TC", 1, 5).optionable(RULES)[0] is False
    ok, why = SP.Member("f", None, None, None, "active_26", "ARB1", "ARB2", 1, 0).optionable(RULES)
    assert ok and why == "2 option years left"
    assert SP.Member("g", None, None, None, "minors_non40", "MiLB", "MiLB").optionable(RULES)[0] is True


def test_fods_options_column():
    assert SP._opts("1yr / 2s") == (1, 2)
    assert SP._opts("0yr/0s") == (0, 0)
    assert SP._opts("") == (None, None)


def test_a_pitcher_listed_at_sp_counts_against_the_six_and_is_no_reliever():
    # The commissioner, Dec 29 2026: a pitcher is an SP or an RP, never both; Nick Martinez (SP and RP) is an SP.
    assert starter("Webb", 300).sp_tag is True
    martinez = starter("Martinez", 280, elig=("SP", "RP"))
    assert martinez.sp_tag is True and martinez.rp_only is False
    hall = reliever("Hall", 100)
    assert hall.sp_tag is False and hall.rp_only is True


# --- MLB playing time -------------------------------------------------------------------------------------------------

def line(pa=0.0, outs=0.0):
    return SimpleNamespace(pa=pa, outs=outs)


def test_mlb_share_weights_the_last_three_seasons_3_2_1():
    lines = {(2026, "MLB"): {1: line(pa=100)}, (2026, "AAA"): {1: line(pa=300)},
             (2025, "AAA"): {1: line(pa=500)}, (2024, "MLB"): {1: line(pa=600)}}
    # (3*100 + 1*600) / (3*400 + 2*500 + 1*600)
    assert abs(SP.mlb_share(lines, 1, 2027, "H") - 900 / 2800) < 1e-9
    assert SP.mlb_share(lines, 2, 2027, "H") == 1.0  # no line at either level
    assert SP.mlb_share({(2026, "AAA"): {3: line(outs=200)}}, 3, 2027, "P") == 0.0


def test_m1_takes_the_floor_away_in_proportion_to_the_triple_a_share():
    lines = {(2026, "AAA"): {7: line(pa=500, outs=150)}}
    pr = SimpleNamespace(mlbam_id=7, hitter={"b_pa": 200.0}, pitcher={"p_outs": 75.0}, start_share=0.0)
    assert SP.playing_time(pr, lines, 2027, False) == (200.0, 75.0)
    assert SP.playing_time(pr, lines, 2027, True) == (0.0, 0.0)  # all Triple-A: Marcel's floor only, all gone
    lines[(2026, "MLB")] = {7: line(pa=500, outs=150)}
    pa, outs = SP.playing_time(pr, lines, 2027, True)
    assert (pa, outs) == (100.0, 37.5)


def test_a_projection_timed_by_the_fitted_model_is_not_scaled_again():
    m = member("Fringe", {"OF", "UT"}, pts_h=100.0, g=100.0)
    m.pv.proj.pt_model = "pt-v1"
    m.pv.proj.hitter = {"b_pa": 400.0}
    SP.pt_scale(m, {(2026, "AAA"): {None: SimpleNamespace(pa=500.0, outs=0.0)}}, 2027)
    assert m.pt_h == 1.0 and m.pt_p == 1.0


def test_playing_time_scales_the_day_model():
    m = hitter("Salazar", "C", 200.0)
    full = m.h_p
    m.pt_h = 0.25
    SP.day_model(m, FAST)
    assert abs(m.h_p - full * 0.25) < 1e-9
    assert abs(m.pts_mlb - 50.0) < 1e-9


# --- the 26-man -------------------------------------------------------------------------------------------------------

def team(n_sp=8, extra_minors=0):
    ms = [hitter(f"H{i}", pos, 300 - 10 * i) for i, pos in
          enumerate(["C", "1B", "2B", "SS", "3B", "OF", "OF", "OF", "1B", "2B", "OF", "C", "SS", "3B"])]
    ms += [starter(f"S{i}", 280 - 10 * i) for i in range(n_sp)]
    ms += [reliever(f"R{i}", 150 - 10 * i) for i in range(8)]
    ms += [hitter(f"M{i}", "OF", 250, now="minors_non40", token="MiLB") for i in range(extra_minors)]
    return ms


def scenario(ms, forty=None):
    on40 = sum(1 for m in ms if m.now in SP.ON_40)
    return SP.Scenario("t", "test", ms, [], on40 if forty is None else forty)


def test_the_26_man_keeps_the_caps():
    sc = scenario(team(n_sp=9))
    SP.choose_26(sc, FAST)
    assert len(sc.active) == 26
    assert sum(m.sp_tag for m in sc.active) <= RULES.sp_max
    assert sc.total > 0 and all(v >= 0 for v in sc.gains.values())


def test_a_minor_leaguer_needs_a_40_man_spot():
    ms = team(extra_minors=3)
    sc = scenario(ms, forty=39)  # one spot open: at most one minor leaguer joins
    SP.choose_26(sc, FAST)
    assert len(sc.adds_to_40) == 1
    sc = scenario(ms, forty=40)
    SP.choose_26(sc, FAST)
    assert sc.adds_to_40 == []


def test_common_random_numbers_give_a_player_the_same_season_in_any_pool():
    a = [hitter("Same", "C", 200.0), hitter("Other", "1B", 100.0)]
    b = [hitter("Third", "SS", 150.0), hitter("Same", "C", 200.0)]
    sa, sb = SP.Sim(a, FAST), SP.Sim(b, FAST)
    assert (sa.plays[..., 0] == sb.plays[..., 1]).all()


def test_the_plan_is_reproducible():
    one, two = scenario(team()), scenario(team())
    SP.choose_26(one, FAST)
    SP.choose_26(two, FAST)
    assert [m.name for m in one.active] == [m.name for m in two.active] and one.total == two.total


def test_moves_option_who_can_go_down_and_ask_about_who_cannot():
    ms = team()
    ms.append(hitter("Vet", "OF", 10, token="$5.00M", next_token="UFA"))
    ms.append(hitter("Kid", "OF", 9, token="TC", used=0))
    sc = scenario(ms)
    SP.choose_26(sc, FAST)
    rows = {r["player"]: r for r in SP.moves(sc, RULES)}
    assert rows["Vet"]["move"] == "keep or waive" and "cannot be optioned" in rows["Vet"]["why"]
    assert rows["Kid"]["move"] == "option"


def test_a_starter_who_cannot_be_optioned_is_kept_in_place_of_a_starter_who_can():
    # Six starters fill the six; a seventh on a guaranteed deal (listed SP and RP, so an SP) is left out: keeping him
    # sends a starter down, the weakest one who can be optioned, never a reliever (that would make seven).
    ms = team(n_sp=0)
    ms += [starter(f"V{k}", 300 - 10 * k, token="$5.00M", next_token="$5.00M") for k in range(5)]
    ms.append(starter("Kid SP", 250, token="TC", used=0))
    ms.append(starter("Swing", 120, elig=("SP", "RP"), token="$1.00M", next_token="UFA"))
    sc = scenario(ms)
    SP.choose_26(sc, FAST)
    assert sum(1 for m in sc.active if m.sp_tag) == RULES.sp_max and "Swing" not in {m.name for m in sc.active}
    rows = {r["player"]: r for r in SP.moves(sc, RULES)}
    assert rows["Swing"]["move"] == "keep or waive"
    assert "in place of Kid SP (the six starters are full" in rows["Swing"]["why"]


def test_the_backup_catcher_is_not_the_call_up_bar():
    ms = [hitter("Starter C", "C", 260), hitter("Backup C", "C", 60), hitter("Bench", "OF", 140),
          hitter("Kid", "SS", 180, now="minors_non40", token="MiLB")]
    sc = scenario(ms)
    sc.active = ms[:3]
    sc.counted = {"Starter C": 260.0, "Backup C": 60.0, "Bench": 120.0}
    [row] = SP.prospect_rows(sc, RULES)
    assert row["bar"].startswith("Bench (") and row["beats_bar_if_up"]
    sc.active = ms[:3] + [hitter("Third C", "C", 50)]
    sc.counted["Third C"] = 30.0
    [row] = SP.prospect_rows(sc, RULES)
    assert row["bar"].startswith("Third C (")


# --- the limits -------------------------------------------------------------------------------------------------------

def test_counts_and_limits():
    ms = team()
    c = SP.counts(ms, None, RULES)
    assert c["active"] == len(ms) and c["forty"] == len(ms) and c["minors_non40"] == 0
    sc = scenario(ms)
    SP.choose_26(sc, FAST)
    c = SP.counts(ms, sc.active, RULES)
    assert c["active"] == 26 and c["minors_all"] == len(ms) - 26


def test_desk_roster_json_loads():
    import json
    import tempfile
    d = {"myTeam": {"players": [
        {"id": "ABC", "name": "Someone", "status": "forty-minors", "contract": {"2027": 780000, "2028": "TC"},
         "options": "1yr / 0s"},
        {"id": "def", "name": "Kid", "status": "minors", "contract": {}}]}}
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(d, f)
    run = SimpleNamespace(players=[])
    ms = SP.gwinnett_members(run, f.name)
    assert [(m.name, m.now, m.token, m.next_token, m.opts_used) for m in ms] == [
        ("Someone", "40man_minors", "$0.78M", "TC", 1), ("Kid", "minors_non40", "MiLB", "MiLB", None)]


def test_config_cites_its_sources():
    raw = RULES.raw
    assert "aaa-cba" in raw["roster"]["source"]
    assert raw["playingTime"]["model"] in ("M0", "M1")
    assert RULES.opening_day.isoformat() == "2027-03-24" and RULES.days == 187


def test_the_tender_list_in_force_wins_over_the_planners_call(tmp_path):
    f = tmp_path / "moves.json"
    f.write_text('{"tenders": {"tender": [{"player": "Arb Starter", "expected": 1400000}], "nonTender": ["Depth Kid"],'
                 ' "decline": ["Old Arm"], "matchOrDecline": ["Swing Man"]}}')
    calls = SP.tender_list(f)
    assert calls == {"Arb Starter": "Tender", "Depth Kid": "Non-tender", "Old Arm": "Decline", "Swing Man": "Match or decline"}
    assert SP.tender_list(tmp_path / "missing.json") == {}
    ms = [hitter("Arb Starter", "SS", 200), hitter("Depth Kid", "OF", 150), hitter("Planner Only", "1B", 100)]
    planner = [SimpleNamespace(player=SimpleNamespace(name="Arb Starter"), call="Decline", cost=1.4),
               SimpleNamespace(player=SimpleNamespace(name="Planner Only"), call="Non-tender", cost=0.78)]
    scs = SP.scenarios(None, ms, planner, [], RULES, calls)
    tenders = next(sc for sc in scs if sc.key == "tenders")
    assert [m.name for m in tenders.leaving] == ["Depth Kid", "Planner Only"]  # the list's call; else the planner's


def test_signings_come_from_the_bid_list_in_force(tmp_path):
    f = tmp_path / "moves.json"
    f.write_text('{"bids": [{"player": "Chris Sale", "years": 2, "aav": 16530000, "role": "primary"},'
                 ' {"player": "Taylor Ward", "years": 3, "aav": 6260000, "role": "backup"},'
                 ' {"player": "Nobody Projected", "years": 1, "aav": 760000, "role": "primary"}]}')
    bids = SP.bid_list(f)
    assert [b["player"] for b in bids] == ["Chris Sale", "Nobody Projected"]  # a backup is not counted
    assert SP.bid_list(tmp_path / "missing.json") == []
    sale = player("Chris Sale", {"SP"}, pts_p=300.0, gs=30.0, role="SP")
    run = SimpleNamespace(players=[sale])
    got = SP.signing_members(run, {}, None, bids)
    assert [m.name for m in got] == ["Chris Sale"] and got[0].signing == "2y $16.5M (bid list)"
    assert got[0].now == "signing"
