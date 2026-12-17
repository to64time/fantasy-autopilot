"""Who Gwinnett never offers (fa_mlb.protect) and the offer sheet's screen (the audit's B-62, B-63, B-64).

Standard library and the two pure modules only: no model, no DuckDB, no network.
"""

import csv
import json

from fa_mlb import protect as P
from fa_mlb import trade_offers as TO

COLS = ["kind", "partner", "partner_direction", "gwinnett_gets", "gwinnett_gives", "gives_core", "on_trade_block",
        "gwinnett_gain_compete_m", "partner_gain_m", "neutral_balance_m", "may_look_lopsided", "lineup_par_2027",
        "salary_change_2027_m", "fits_2027_budget", "partner_said"]


def _row(kind, partner, gets, gives, fits=""):
    return {"kind": kind, "partner": partner, "partner_direction": "rebuild", "gwinnett_gets": gets,
            "gwinnett_gives": gives, "gives_core": "", "on_trade_block": "False", "gwinnett_gain_compete_m": 5.0,
            "partner_gain_m": 4.0, "neutral_balance_m": -3.0, "may_look_lopsided": "False", "lineup_par_2027": 12.0,
            "salary_change_2027_m": 0.4, "fits_2027_budget": fits, "partner_said": ""}


def _tables(tmp_path, ideas, moves=()):
    rosters = {"teams": [{"team": "Gwinnett Stripers", "team_id": "g-1"}, {"team": "Syracuse Mets", "team_id": "s-1"},
                         {"team": "Nashville Sounds", "team_id": "n-1"}],
               "players": [{"team": "Gwinnett Stripers", "name": n, "fods_player_id": f"p-{i}"}
                           for i, n in enumerate(["DL Hall", "Joe Musgrove", "Logan Webb", "Landen Roupp"])]
               + [{"team": "Syracuse Mets", "name": "Bryan Reynolds", "fods_player_id": "p-rey"}]}
    rp = tmp_path / "rosters.json"
    rp.write_text(json.dumps(rosters))
    d = tmp_path / "trades"
    d.mkdir()
    for name, rows in (("package", []), ("ideas", list(ideas)), ("all-ideas", list(ideas)), ("moves", list(moves))):
        with (d / f"trades-2027-rule-{name}.csv").open("w", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=COLS)
            w.writeheader()
            for r in rows:
                w.writerow(r)
    return d, rp


def test_a_name_is_matched_whatever_its_spelling():
    assert P.matches("DL Hall", "DL Hall") and P.matches("D.L. Hall", "DL Hall") and P.matches("dl hall", "DL Hall")
    assert P.matches("Jaren Jackson", "Jaren Jackson Jr.") and P.matches("Nikola Jokic", "Nikola Jokić")
    assert P.matches("D. Peterson", "Darryn Peterson") and P.matches("Peterson", "Darryn Peterson")
    assert P.matches("Drew Peterson", "Peterson")  # a listed last name alone covers everyone with it
    assert not P.matches("Drew Peterson", "Darryn Peterson") and not P.matches("Darren Hall", "DL Hall")
    assert not P.matches("", "DL Hall") and not P.matches("DL Hall", "")
    assert P.name_words("Jimmy Butler III") == ["jimmy", "butler"]
    assert P.protected_in(["Joe Musgrove", "D.L. Hall"], ("DL Hall",)) == "D.L. Hall"
    assert P.protected_in(["Joe Musgrove"], ("DL Hall",)) is None


def test_the_kept_names_are_kyles_two_lists_each_name_once():
    inputs = {"trades": {"realism": {"keep": ["DL Hall"]}}}
    assert P.kept_names(inputs, named=()) == ("DL Hall",)
    assert P.kept_names(inputs, named=("Spencer Strider", "D.L. Hall")) == ("DL Hall", "Spencer Strider")
    assert P.kept_names({}, named=()) == ()
    # The files as committed: Kyle's hold of Dec 16 2026 on Hall; no salary move named.
    assert "DL Hall" in P.kept_names()
    assert P.move_names() == ()
    assert P.deadline_named("/nonexistent/deadline.json") == ()


def test_a_kept_player_in_a_stale_table_never_reaches_the_sheet(tmp_path):
    # The tables were written before Hall joined `keep`: the sheet is screened with today's list all the same.
    d, rp = _tables(tmp_path, [_row("get", "Syracuse Mets", "Bryan Reynolds", "Joe Musgrove + DL Hall"),
                               _row("get", "Syracuse Mets", "Bryan Reynolds", "Joe Musgrove + Landen Roupp")])
    s = TO.from_tables(d, rp, as_of="2026-12-17", keep=("DL Hall",), move_names=())
    assert [[p["name"] for p in o["give"]] for o in s["offers"]] == [["Joe Musgrove", "Landen Roupp"]]
    assert s["keep"] == ["DL Hall"]
    assert [x["why"] for x in s["leftOff"]] == ["DL Hall is kept (never offered until Kyle says)"]
    assert [o["priority"] for o in s["offers"]] == [1]
    # With no list he would be on it: the screen is what keeps him off.
    assert len(TO.from_tables(d, rp, as_of="2026-12-17", keep=(), move_names=())["offers"]) == 2
    # The default reads Kyle's files, where Hall is kept.
    assert all("DL Hall" not in [p["name"] for p in o["give"]] for o in TO.from_tables(d, rp, as_of="2026-12-17")["offers"])


def test_a_salary_move_is_on_the_sheet_only_for_a_player_kyle_named(tmp_path):
    moves = [_row("move", "Nashville Sounds", "nothing", "Logan Webb + Landen Roupp"),
             _row("move", "Nashville Sounds", "nothing", "Joe Musgrove (50% of salary covered)")]
    d, rp = _tables(tmp_path, [_row("get", "Syracuse Mets", "Bryan Reynolds", "Joe Musgrove")], moves)
    s = TO.from_tables(d, rp, as_of="2026-12-17", keep=(), move_names=())
    assert [o["kind"] for o in s["offers"]] == ["get"]
    assert [x["why"] for x in s["leftOff"]] == ["a salary move, and Logan Webb is not named for one",
                                                "a salary move, and Joe Musgrove is not named for one"]
    named = TO.from_tables(d, rp, as_of="2026-12-17", keep=(), move_names=("Joe Musgrove",))
    assert [(o["kind"], [p["name"] for p in o["give"]]) for o in named["offers"]] == [
        ("get", ["Joe Musgrove"]), ("move", ["Joe Musgrove"])]
    # Naming one of two is not enough, and a kept player is never moved even when named.
    assert len(TO.from_tables(d, rp, as_of="2026-12-17", keep=(), move_names=("Landen Roupp",))["offers"]) == 1
    both = TO.from_tables(d, rp, as_of="2026-12-17", keep=("Logan Webb",), move_names=("Logan Webb", "Landen Roupp"))
    assert [o["kind"] for o in both["offers"]] == ["get"]


def test_the_sheet_carries_the_2027_budget_flag(tmp_path):
    d, rp = _tables(tmp_path, [_row("get", "Syracuse Mets", "Bryan Reynolds", "Joe Musgrove", fits="False"),
                               _row("get", "Syracuse Mets", "Bryan Reynolds", "Landen Roupp", fits="True"),
                               _row("get", "Syracuse Mets", "Bryan Reynolds", "Logan Webb")])
    s = TO.from_tables(d, rp, as_of="2026-12-17", keep=(), move_names=())
    assert [o.get("fits2027Budget") for o in s["offers"]] == [False, True, None]
    assert TO._flag(True) is True and TO._flag(False) is False and TO._flag(None) is None and TO._flag("") is None


def test_the_screen_reads_the_sheets_own_offers():
    offers = [{"key": "a", "kind": "get", "give": [{"name": "D.L. Hall"}], "get": [{"name": "X"}]},
              {"key": "b", "kind": "get", "give": [{"name": "Joe Musgrove"}], "get": [{"name": "X"}]},
              {"key": "c", "kind": "get", "give": [{"name": "Joe Musgrove"}], "get": []},  # nothing back: a move
              {"key": "d", "kind": "move", "give": [{"name": "Jesse Winker"}], "get": []}]
    ok, dropped = P.screen_offers(offers, ("DL Hall",), ("Jesse Winker",))
    assert [o["key"] for o in ok] == ["b", "d"]
    assert [x["key"] for x in dropped] == ["a", "c"]
