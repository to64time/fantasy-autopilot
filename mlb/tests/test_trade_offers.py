"""The trade agent's offer sheet (fa_mlb.trade_offers): keys, sides, order, dedupe, from the finder's saved tables."""

import csv
import json

from fa_mlb import trade_offers as TO

COLS = ["kind", "partner", "partner_direction", "gwinnett_gets", "gwinnett_gives", "gives_core", "on_trade_block",
        "gwinnett_gain_compete_m", "partner_gain_m", "neutral_balance_m", "may_look_lopsided", "lineup_par_2027",
        "salary_change_2027_m", "partner_said"]


def _row(kind, partner, gets, gives, gw=5.0, pg=4.0, core="", lop="False"):
    return {"kind": kind, "partner": partner, "partner_direction": "rebuild", "gwinnett_gets": gets,
            "gwinnett_gives": gives, "gives_core": core, "on_trade_block": "False", "gwinnett_gain_compete_m": gw,
            "partner_gain_m": pg, "neutral_balance_m": -3.0, "may_look_lopsided": lop, "lineup_par_2027": 4.2,
            "salary_change_2027_m": -9.5, "partner_said": ""}


def _write(path, rows):
    with path.open("w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=COLS)
        w.writeheader()
        for r in rows:
            w.writerow(r)


def _setup(tmp_path):
    rosters = {
        "teams": [{"team": "Gwinnett Stripers", "team_id": "g-1"}, {"team": "Durham Bulls", "team_id": "d-1"},
                  {"team": "Memphis Red Birds", "team_id": "m-1"}],
        "players": [
            {"team": "Gwinnett Stripers", "name": "Jake Cronenworth", "fods_player_id": "p-cron"},
            {"team": "Gwinnett Stripers", "name": "Joe Musgrove", "fods_player_id": "p-mus"},
            {"team": "Gwinnett Stripers", "name": "Jesse Winker", "fods_player_id": "p-wink"},
            {"team": "Gwinnett Stripers", "name": "Nick Sogard", "fods_player_id": "p-sog"},
            {"team": "Durham Bulls", "name": "Drew Rasmussen", "fods_player_id": "p-ras"},
            {"team": "Durham Bulls", "name": "Max Muncy", "fods_player_id": "p-m1"},
            {"team": "Durham Bulls", "name": "Max Muncy", "fods_player_id": "p-m2"},
        ],
    }
    rp = tmp_path / "rosters.json"
    rp.write_text(json.dumps(rosters))
    d = tmp_path / "trades"
    d.mkdir()
    pkg = [_row("get", "Durham Bulls", "Drew Rasmussen", "Jake Cronenworth (50% of salary covered) + Joe Musgrove", 11, 11),
           _row("move", "Memphis Red Birds", "nothing", "Jesse Winker + Nick Sogard", 10, 7),
           {**{c: "" for c in COLS}, "kind": "together", "gwinnett_gain_compete_m": 20}]
    _write(d / "trades-2027-rule-package.csv", pkg)
    _write(d / "trades-2027-rule-ideas.csv", [pkg[0]])
    _write(d / "trades-2027-rule-all-ideas.csv", [pkg[0], _row("get", "Durham Bulls", "Max Muncy", "Nick Sogard")])
    _write(d / "trades-2027-rule-moves.csv", [pkg[1], _row("move", "Durham Bulls", "nothing", "Jesse Winker + Nick Sogard")])
    (d / "trades-2027-rule-summary.json").write_text(json.dumps({"plan": {"direction": "compete"}}))
    return d, rp


MOVERS = ("Jesse Winker", "Nick Sogard")  # named by Kyle for a salary move (trade-agent.json moveNames)


def test_sheet_from_tables_orders_and_dedupes(tmp_path):
    d, rp = _setup(tmp_path)
    s = TO.from_tables(d, rp, as_of="2026-12-11", keep=(), move_names=MOVERS)
    assert s["version"] == 1 and s["asOf"] == "2026-12-11" and s["plan"] == {"direction": "compete"}
    assert [(o["source"], o["team"]) for o in s["offers"]] == [
        ("package", "Durham Bulls"), ("package", "Memphis Red Birds"), ("alternative", "Durham Bulls"),
        ("move", "Durham Bulls")]
    assert [o["priority"] for o in s["offers"]] == [1, 2, 3, 4]
    first = s["offers"][0]
    assert first["teamId"] == "d-1" and first["kind"] == "get"
    assert first["give"] == [{"name": "Jake Cronenworth", "fodsId": "p-cron", "cover": 0.5},
                             {"name": "Joe Musgrove", "fodsId": "p-mus"}]
    assert first["get"] == [{"name": "Drew Rasmussen", "fodsId": "p-ras"}]
    assert first["gwinnettGainM"] == 11 and first["partnerGainM"] == 11 and first["mayLookLopsided"] is False
    assert s["offers"][1]["get"] == [] and s["offers"][1]["kind"] == "move"


def test_namesakes_on_one_team_get_no_id(tmp_path):
    d, rp = _setup(tmp_path)
    s = TO.from_tables(d, rp, as_of="2026-12-11")
    muncy = next(o for o in s["offers"] if o["source"] == "alternative")
    assert muncy["get"] == [{"name": "Max Muncy"}]


def test_key_is_stable_and_names_the_cover():
    give = [{"name": "Joe Musgrove"}, {"name": "Jake Cronenworth", "cover": 0.5}]
    key = TO.offer_key("Durham Bulls", give, [{"name": "Drew Rasmussen"}])
    assert key == "durham-bulls:jake-cronenworth@50+joe-musgrove>drew-rasmussen"
    assert TO.offer_key("Durham Bulls", list(reversed(give)), [{"name": "Drew Rasmussen"}]) == key
    assert TO.offer_key("Memphis Red Birds", [{"name": "Jesse Winker"}], []).endswith(">nothing")


def test_parse_side():
    ids = {("Gwinnett Stripers", "jesse winker"): "p-w"}
    assert TO.parse_side("nothing", "Gwinnett Stripers", ids) == []
    assert TO.parse_side("Jesse Winker + Logan Webb (50% of salary covered)", "Gwinnett Stripers", ids) == [
        {"name": "Jesse Winker", "fodsId": "p-w"}, {"name": "Logan Webb", "cover": 0.5}]


def test_write_round_trips(tmp_path):
    d, rp = _setup(tmp_path)
    p = TO.write(TO.from_tables(d, rp, as_of="2026-12-11"), tmp_path / "out" / "offers.json")
    assert json.loads(p.read_text())["offers"][0]["key"].startswith("durham-bulls:")


def test_sheet_from_a_finder_result():
    from types import SimpleNamespace

    from fa_mlb import trades as T

    def pv(name, team):
        return SimpleNamespace(name=name, fods=SimpleNamespace(fods_id=f"id-{name}", team=team), age=30.0,
                               elig={"SP"}, seasons=[])

    cron, mus, ras = pv("Jake Cronenworth", "Gwinnett Stripers"), pv("Joe Musgrove", "Gwinnett Stripers"), pv(
        "Drew Rasmussen", "Durham Bulls")
    deal = T.Idea("get", "Durham Bulls", [ras], [cron, mus], {id(cron): 0.5}, 11e6, 11.5e6, 11.5e6, 22e6, -12e6,
                  11.8, [-17.7e6, -5.7e6, 0, 0, 0])
    alt = T.Idea("get", "Durham Bulls", [ras], [mus], {}, 3e6, 2e6, 2e6, 2e6, -1e6, 1.0, [-9e6, 0, 0, 0, 0])
    team = SimpleNamespace(direction="rebuild", why="rank 28", division="AL East", wants=[])
    run = SimpleNamespace(season=2027, teams=[{"team": "Durham Bulls", "team_id": "d-1"}])
    f = SimpleNamespace(teams={"Durham Bulls": team}, rz=T.Realism(), run=run, budget_2027=None)
    res = {"finder": f, "package": {"deals": [deal]}, "ideas": [deal], "all_ideas": [deal, alt], "moves": [],
           "plan": {"direction": "compete"}}
    s = TO.from_result(res, run, as_of="2026-12-11")
    assert [(o["source"], o["priority"]) for o in s["offers"]] == [("package", 1), ("alternative", 2)]
    o = s["offers"][0]
    assert o["teamId"] == "d-1" and o["teamDirection"] == "rebuild"
    assert o["give"] == [{"name": "Jake Cronenworth", "fodsId": "id-Jake Cronenworth", "cover": 0.5},
                         {"name": "Joe Musgrove", "fodsId": "id-Joe Musgrove"}]
    assert o["gwinnettGainM"] == 11.0 and o["partnerGainM"] == 11.5 and o["mayLookLopsided"] is True


def test_an_offer_giving_a_core_player_kyle_named_may_be_pitched():
    from types import SimpleNamespace

    from fa_mlb import trades as T

    def pv(name, team):
        return SimpleNamespace(name=name, fods=SimpleNamespace(fods_id=f"id-{name}", team=team), age=30.0,
                               elig={"OF"}, seasons=[])

    hall, mus, rey = pv("DL Hall", "Gwinnett Stripers"), pv("Joe Musgrove", "Gwinnett Stripers"), pv(
        "Bryan Reynolds", "Syracuse Mets")
    deal = T.Idea("get", "Syracuse Mets", [rey], [mus, hall], {}, 8.8e6, 13.1e6, 13.1e6, 13.1e6, -5e6, 43.4,
                  [-7.4e6, 0, 0, 0, 0], True, ["DL Hall"], 0.87, "OF")
    run = SimpleNamespace(season=2027, teams=[{"team": "Syracuse Mets", "team_id": "s-1"}])
    team = SimpleNamespace(direction="rebuild", why="Slack", division="NL East", wants=[])

    def sheet(rz):
        f = SimpleNamespace(teams={"Syracuse Mets": team}, rz=rz, run=run, budget_2027=None)
        res = {"finder": f, "package": {"deals": []}, "ideas": [deal], "all_ideas": [deal], "moves": []}
        # `keep=()`: this is the day Kyle lifts his hold on Hall and names him in `coreAllowed` instead.
        return TO.from_result(res, run, as_of="2026-12-16", keep=())["offers"][0]

    assert sheet(T.Realism(core_gives=False))["givesCore"] == ["DL Hall"]
    assert "allowCore" not in sheet(T.Realism(core_gives=False))
    assert sheet(T.Realism(core_gives=False, core_allowed=("DL Hall",)))["allowCore"] is True


def test_an_offer_carries_the_slot_it_fills_and_the_partners_player_for_player_ratio():
    row = _row("get", "Durham Bulls", "Drew Rasmussen", "Nick Sogard + Luis Gil")
    row.update({"fills_2027": "SP", "partner_talent_ratio": "1.13"})
    o = TO._offer("idea", "Durham Bulls", "d-1", "rebuild", [{"name": "Nick Sogard"}], [{"name": "Drew Rasmussen"}], row)
    assert o["fills2027"] == "SP" and o["partnerTalentRatio"] == 1.13
    bare = TO._offer("move", "Durham Bulls", "d-1", "rebuild", [{"name": "Nick Sogard"}], [], _row("move", "Durham Bulls", "nothing", "Nick Sogard"))
    assert "fills2027" not in bare and "partnerTalentRatio" not in bare


def test_the_sheet_says_which_roster_the_gets_were_judged_on():
    sheet = TO._sheet([], "2026-12-16", None, TO.NOTE, "today")
    assert sheet["base"].startswith("Gwinnett as it stands on FODS")
    assert "base" not in TO._sheet([], "2026-12-16", None, TO.NOTE)


def test_an_alternative_is_judged_on_its_own_row_when_a_row_before_it_is_skipped(tmp_path):
    """Audit B-68: the offers were paired with the raw rows by position, so one skipped row shifted every later test."""
    d, rp = _setup(tmp_path)
    listed = _row("get", "Durham Bulls", "Drew Rasmussen", "Jesse Winker")
    other = _row("get", "Durham Bulls", "Drew Rasmussen", "Nick Sogard")
    _write(d / "trades-2027-rule-package.csv", [])
    _write(d / "trades-2027-rule-moves.csv", [])
    _write(d / "trades-2027-rule-ideas.csv", [listed])
    # A row the sheet skips (no partner) sits first; then the idea already listed; then a real alternative.
    _write(d / "trades-2027-rule-all-ideas.csv", [_row("together", "", "", ""), listed, other])
    s = TO.from_tables(d, rp, as_of="2026-12-11", keep=(), move_names=())
    alts = [o for o in s["offers"] if o["source"] == "alternative"]
    assert [[p["name"] for p in o["give"]] for o in alts] == [["Nick Sogard"]]
    assert sum(1 for o in s["offers"] if [p["name"] for p in o["give"]] == ["Jesse Winker"]) == 1
