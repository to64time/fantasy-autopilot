"""Guards from the audit of Dec 17 2026 (Batch 10): the rosters default, the ruleset version, the replacement file's
checksum and seasons, dateless transactions, the roster seed, the draft history's presence read, and the copies of the
league's shape and shares that live in more than one file. No network."""

import json
import re
import sys
from datetime import date, datetime, timezone
from pathlib import Path

import pytest

from fa_mlb import fods, lake, league as LG, offseason as O, project as P, prospects as X, pt as PT, scoring
from fa_mlb import spring as SP, trade_offers as TO, value as V
from fa_mlb.http import HTTPStatusError
from fa_mlb.money import load_inputs
from fa_mlb.transactions import Dateless, parse, parse_all

REPO = scoring.REPO
sys.path.insert(0, str(REPO / "mlb" / "studies"))


# --- the rosters a command reads (audit H-02) -----------------------------------------------------------------------

def test_the_default_rosters_file_is_the_newest_read_and_its_age_is_said(tmp_path, monkeypatch):
    monkeypatch.delenv("FA_MLB_ROSTERS", raising=False)
    for name in ("aaa-rosters-2026-12-10.json", "aaa-rosters-2027-01-04.json", "aaa-rosters-notadate.json",
                 "aaa-teams-2027-02-01.csv"):
        (tmp_path / name).write_text("{}")
    said = []
    p = fods.rosters_path(None, folder=tmp_path, today=date(2027, 1, 9), say=said.append)
    assert p.name == "aaa-rosters-2027-01-04.json"
    assert said == ["rosters: aaa-rosters-2027-01-04.json, read 2027-01-04 (5 days old)"]
    assert fods.rosters_path("given.json", folder=tmp_path, say=said.append) == Path("given.json") and len(said) == 1
    monkeypatch.setenv("FA_MLB_ROSTERS", "/x/env.json")
    assert fods.rosters_path(None, folder=tmp_path) == Path("/x/env.json")
    monkeypatch.delenv("FA_MLB_ROSTERS")
    with pytest.raises(FileNotFoundError, match="--rosters"):
        fods.rosters_path(None, folder=tmp_path / "empty")


# --- the ruleset version (audit H-02) -------------------------------------------------------------------------------

def test_the_scorer_stops_when_a_newer_ruleset_file_sits_beside_v1(tmp_path, monkeypatch):
    assert scoring.load_ruleset().version == 1
    folder = tmp_path / "leagues" / "baseball"
    folder.mkdir(parents=True)
    raw = (REPO / "leagues" / "baseball" / "ruleset.v1.json").read_text()
    (folder / "ruleset.v1.json").write_text(raw)
    monkeypatch.setattr(scoring, "REPO", tmp_path)
    assert scoring.load_ruleset().version == 1
    (folder / "ruleset.v2.json").write_text(raw)
    with pytest.raises(ValueError, match="ruleset.v2.json exists"):
        scoring.load_ruleset()
    assert scoring.load_ruleset(folder / "ruleset.v2.json").rules  # a path given is read as given


# --- the replacement file (audit B-67) ------------------------------------------------------------------------------

def test_the_replacement_file_in_the_repo_matches_its_checksum_and_an_edit_is_caught(tmp_path, monkeypatch):
    monkeypatch.delenv("FA_MLB_REPL", raising=False)
    src = V.MODEL_DIR / "replacement-2027.json"
    assert V.load_replacement(2027, "rule")["source"] == src.name
    body = json.loads(src.read_text())
    body["readings"]["rule"]["rates"]["C"] += 0.5  # a hand edit, the checksum left as it was
    bad = tmp_path / "replacement-2027.json"
    bad.write_text(json.dumps(body))
    with pytest.raises(ValueError, match="checksum"):
        V.load_replacement(2027, "rule", bad)


def test_a_replacement_file_is_refused_while_one_of_its_seasons_is_unfinished():
    import values_v3 as V3

    assert V3.unfinished([2027, 2026], today=date(2027, 7, 1)) == [2027]
    assert V3.unfinished([2027, 2026], today=date(2027, 12, 3)) == [2027]  # still settling
    assert V3.unfinished([2027, 2026], today=date(2027, 12, 4)) == []
    with pytest.raises(ValueError, match="2027 is not over yet"):
        V3.write_replacement(None, {}, {}, 2028, today=date(2027, 7, 1))


def test_a_study_run_never_replaces_a_results_file_that_is_there(tmp_path):
    import prospects_v1 as PV

    assert PV.results_path(None, today=date(2027, 1, 5), folder=tmp_path).endswith("prospects-v1-2027-01-05.json")
    (tmp_path / "prospects-v1-2027-01-05.json").write_text("{}")
    with pytest.raises(SystemExit, match="already there"):
        PV.results_path(None, today=date(2027, 1, 5), folder=tmp_path)
    assert PV.results_path(None, True, today=date(2027, 1, 5), folder=tmp_path)
    assert (PV.Path(PV.__file__).parent / "results" / "prospects-v1-2026-12-11.json").exists()  # the recorded run


# --- errors that were swallowed (audit R-33) ------------------------------------------------------------------------

def test_one_dateless_transaction_is_left_out_and_counted():
    ok = {"id": 1, "person": {"id": 9}, "typeCode": "SC", "description": "x", "date": "2026-07-01"}
    with pytest.raises(Dateless):
        parse({"id": 2, "person": {"id": 9}, "typeCode": "SC", "description": "x"})
    txns, skipped = parse_all([ok, {"id": 2, "typeCode": "SC", "description": "x"}, {**ok, "id": 3}])
    assert [t.txn_id for t in txns] == [1, 3] and skipped == 1


def test_a_failed_roster_seed_leaves_the_stored_rosters(tmp_path):
    con = lake.connect(":memory:")
    on, known = date(2026, 1, 1), datetime(2026, 1, 1, tzinfo=timezone.utc)
    good = {144: [{"person": {"id": 1}, "status": {"code": "A"}, "position": {"abbreviation": "SS"}}]}
    assert lake.seed_rosters(con, on, good, known) == 1
    bad = {144: [{"person": {"id": 2}, "status": {"code": "A"}}, {"person": {"id": "not a number"}}]}
    with pytest.raises(Exception):
        lake.seed_rosters(con, on, bad, known)
    assert con.execute("SELECT mlbam_id FROM snap_roster").fetchall() == [(1,)]
    assert lake.seed_rosters(con, on, {}, known) == 0  # an empty read replaces nothing
    assert con.execute("SELECT count(*) FROM snap_roster").fetchall() == [(1,)]


def test_presence_skips_a_level_with_no_list_but_not_a_timeout_or_a_429(monkeypatch):
    from fa_mlb import statsapi

    def players(status):
        def f(client, sid, y):
            if sid == X.SIGNED_SPORTS[-1]:
                raise HTTPStatusError("u", status, 1)
            return [{"id": sid * 10}]
        return f

    monkeypatch.setattr(statsapi, "players", players(404))
    assert X.presence(None, [2015]) == {2015: {s * 10 for s in X.SIGNED_SPORTS[:-1]}}
    for status in (429, 503, -1):
        monkeypatch.setattr(statsapi, "players", players(status))
        with pytest.raises(HTTPStatusError):
            X.presence(None, [2015])


# --- one rule, several copies (audits H-19, H-28) -------------------------------------------------------------------

def test_shared_constants_have_one_home():
    assert SP.mlb_share is PT.mlb_share and SP.FLOOR_PA is PT.FLOOR_PA and SP.FLOOR_OUTS is PT.FLOOR_OUTS
    assert O.GWINNETT is fods.GWINNETT and SP.GWINNETT is fods.GWINNETT and TO.GWINNETT is fods.GWINNETT
    assert X.RELIEF_OUTS is P.RELIEF_OUTS
    import spring_share

    assert spring_share.mlb_share is PT.mlb_share  # the study validates the function the tools project through


def test_the_two_slot_lists_describe_one_lineup():
    assert sorted(LG.HIT_SLOTS) == sorted(s for s, n in V.HIT_SLOTS for _ in range(n))
    assert (LG.SP_SLOTS, LG.RP_SLOTS) == (V.SP_PER_TEAM, V.RP_PER_TEAM)


def _ts(path: str) -> str:
    return (REPO / path).read_text()


def test_typescript_strength_uses_the_models_slots():
    src = _ts("packages/planner/src/mlb/strength.ts")
    slots = re.search(r"export const HIT_SLOTS = \[([^\]]+)\]", src).group(1)
    assert [s.strip().strip('"') for s in slots.split(",")] == LG.HIT_SLOTS
    assert int(re.search(r"export const SP_SLOTS = (\d+)", src).group(1)) == LG.SP_SLOTS
    assert int(re.search(r"export const RP_SLOTS = (\d+)", src).group(1)) == LG.RP_SLOTS


def test_the_arbitration_shares_and_minimum_salary_agree_everywhere():
    for name in ("rivals.json", "deadline-2027.json"):
        d = json.loads(_ts(f"leagues/baseball/{name}"))
        share = d.get("arbShare") or d["value"]["arbShare"]
        assert share == V.ARB_SHARE, name
    assert json.loads(_ts("leagues/baseball/rivals.json"))["minSalary"] == V.MIN_SALARY[2027] == X.FLOOR


def test_the_bid_multipliers_agree_everywhere():
    py = O.mult(load_inputs())
    src = _ts("packages/rules/src/baseball-bids.ts")
    body = re.search(r"BID_MULTIPLIERS[^=]*=\s*\{([^}]+)\}", src).group(1)
    ts = {int(k): float(v) for k, v in re.findall(r"(\d+):\s*([\d.]+)", body)}
    assert ts == py
    rv = re.search(r"multipliers: \{([^}]+)\}", _ts("packages/planner/src/mlb/rivals.ts")).group(1)
    assert {int(k): float(v) for k, v in re.findall(r'"(\d+)":\s*([\d.]+)', rv)} == py


def test_the_pitching_plans_season_length_is_the_lineup_files_regular_season():
    rs = json.loads(_ts("leagues/baseball/lineups.json"))["regularSeason"]
    days = (date.fromisoformat(rs["end"]) - date.fromisoformat(rs["start"])).days + 1
    src = _ts("packages/planner/src/mlb/pitching.ts")
    assert int(re.search(r"export const SEASON_DAYS = (\d+)", src).group(1)) == days
    assert int(re.search(r"export const CLUB_GAMES = (\d+)", src).group(1)) == SP.TEAM_GAMES


def test_the_rate_studies_point_weights_are_the_rulesets():
    import hitter_rates_v1 as HR
    import pitcher_rates_v1 as PR

    w = scoring.variant(scoring.load_ruleset(), "rule").weights()
    for pts in (HR.PTS, PR.PTS):
        for k, v in pts.items():
            if k.endswith("_bbni"):  # a walk that is not intentional scores as a walk
                assert v == w[k.replace("_bbni", "_bb")], k
            elif k == "b_ibb":  # an intentional walk is a walk and the extra half point
                assert v == w["b_bb"] + w["b_ibb"]
            else:
                assert v == w[k], k


def test_the_stats_the_ruleset_scores_and_no_projection_produces_are_these_four():
    rs = scoring.load_ruleset()
    scored = {r.stat for r in rs.rules}
    made = set(P.HIT_RATES) | set(P.FLD_RATES) | set(P.PIT_RATES) | set(P.REL_RATES) | set(P.START_RATES)
    made |= {"b_bb", "p_bb", "p_ip", "p_gs", "p_qs"}  # built from the rates: walks, innings, starts, quality starts
    assert scored - made == {"b_po", "b_cyc", "p_nh", "p_pg"}


def test_a_fit_records_the_libraries_that_made_it():
    v = PT.library_versions()
    assert {"python", "numpy", "duckdb", "pyarrow"} <= set(v) and all(re.match(r"\d+\.\d+", x) for x in v.values())
    assert PT.load_model()["checksum"]  # the model in the repo still loads: its checksum covers the file as fitted
