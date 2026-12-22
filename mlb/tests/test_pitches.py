"""The pitch pull: which days it asks for, how it stops, resumes and packs. No network: a fake transport answers."""

import json
import subprocess
import sys
from datetime import date, datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit

import duckdb
import pyarrow.parquet as pq
import pytest

from fa_mlb import pitches as PX
from fa_mlb.http import PoliteClient

HEADER = ('"pitch_type","game_date","release_speed","player_name","batter","pitcher","events","description","zone",'
          '"game_type","stand","p_throws","type","bb_type","balls","strikes","pfx_x","pfx_z","outs_when_up","inning",'
          '"launch_speed","launch_angle","release_extension","game_pk","estimated_woba_using_speedangle",'
          '"woba_value","woba_denom","launch_speed_angle","at_bat_number","pitch_number","delta_run_exp",'
          '"bat_speed","umpire","release_spin_rate","arm_angle"')


def pitch(day, pk, ab, n, pt="FF", desc="ball", ev="", zone=12, typ="B", bb="", ls="", la="", xw="", wv="",
          wd="", lsa="", pitcher=500, batter=600):
    return (f'"{pt}","{day}","95.1","Arm, Some","{batter}","{pitcher}","{ev}","{desc}","{zone}","R","R","R","{typ}",'
            f'"{bb}","0","0","-0.5","1.3","0","1","{ls}","{la}","6.5","{pk}","{xw}","{wv}","{wd}","{lsa}","{ab}",'
            f'"{n}","0.01","","","2300","40.5"')


def day_csv(day, pk=1000):
    rows = [
        pitch(day, pk, 1, 1, desc="called_strike", zone=5, typ="S"),
        pitch(day, pk, 1, 2, desc="swinging_strike", zone=13, typ="S"),
        pitch(day, pk, 1, 3, pt="SL", desc="swinging_strike", ev="strikeout", zone=14, typ="S", wv="0", wd="1"),
        pitch(day, pk, 2, 1, desc="hit_into_play", ev="home_run", zone=5, typ="X", bb="fly_ball", ls="104.2", la="28",
              xw="1.6", wv="2.0", wd="1", lsa="6"),
        pitch(day, pk, 3, 1, pt="SI", desc="hit_into_play", ev="field_out", zone=8, typ="X", bb="ground_ball",
              ls="88.0", la="-5", xw="0.1", wv="0", wd="1", lsa="1"),
    ]
    return ("﻿" + HEADER + "\n" + "\n".join(rows) + "\n").encode()


SCHED = {
    "dates": [
        {"date": "2025-06-01", "games": [{"gamePk": 1000, "gameType": "R", "status": {"abstractGameState": "Final",
                                                                                     "detailedState": "Final"}}]},
        {"date": "2025-06-02", "games": [{"gamePk": 1001, "gameType": "R", "status": {"abstractGameState": "Final",
                                                                                     "detailedState": "Postponed"}}]},
        {"date": "2025-06-03", "games": [{"gamePk": 1002, "gameType": "R", "status": {"abstractGameState": "Final",
                                                                                     "detailedState": "Final"}},
                                         {"gamePk": 1003, "gameType": "R", "status": {"abstractGameState": "Final",
                                                                                     "detailedState": "Completed Early: Rain"}}]},
    ]
}


class Net:
    """Answers schedule requests with SCHED and Savant day requests from `days` (status, body) by date."""

    def __init__(self, days=None):
        self.days = days or {}
        self.calls = []

    def __call__(self, url, headers):
        self.calls.append(url)
        q = parse_qs(urlsplit(url).query)
        if "statsapi" in url:
            return 200, json.dumps(SCHED).encode()
        d = q["game_date_gt"][0]
        ans = self.days.get(d, (200, day_csv(d)))
        return ans.pop(0) if isinstance(ans, list) else ans

    def savant_days(self):
        return [parse_qs(urlsplit(u).query)["game_date_gt"][0] for u in self.calls if "savant" in u]


def client(tmp_path, net, now=datetime(2026, 12, 16, 22, tzinfo=timezone.utc)):
    return PoliteClient(root=tmp_path / "data", transport=net, sleep=lambda s: None, now=lambda: now,
                        policy={"mlb_backfill": "allowed", "savant_pitch_level": "allowed"}, max_tries=2)


def run(tmp_path, net, **kw):
    kw.setdefault("today", date(2026, 12, 16))
    return PX.pull(client(tmp_path, net), tmp_path / "work", ["MLB"], [2025], log=lambda m: None, **kw)


def test_only_played_days_and_resume(tmp_path):
    net = Net()
    res = run(tmp_path, net)
    assert net.savant_days() == ["2025-06-01", "2025-06-03"]  # the postponed day is never asked for
    assert res["ok"] == 2 and res["stopped"] == "done"
    t = pq.read_table(PX.day_path(tmp_path / "work", "MLB", date(2025, 6, 1)))
    assert t.num_rows == 5 and str(t.schema.field("umpire").type) == "string"  # fixed types, blank or not
    meta = json.loads(t.schema.metadata[b"fa_mlb"])
    assert meta["known_at"] == "2025-06-02T13:00:00+00:00" and meta["known_at_source"] == "inferred"
    man = [json.loads(x) for x in (tmp_path / "work" / "manifest.jsonl").read_text().splitlines()]
    assert man[1]["missing_games"] == [1002, 1003]  # the fake day carries game 1000 only: reported, not hidden
    net2 = Net()
    assert run(tmp_path, net2)["pending_at_start"] == 0 and net2.savant_days() == []


def test_refusal_stops_the_run(tmp_path):
    net = Net({"2025-06-01": (403, b"")})
    res = run(tmp_path, net)
    assert res["stopped"] == "refused (403)" and net.savant_days() == ["2025-06-01"]  # a refusal is never retried
    assert not (tmp_path / "work" / "pull.lock").exists()


def test_bad_body_and_empty_days_are_not_done(tmp_path):
    net = Net({"2025-06-01": (200, b"<html>busy</html>"), "2025-06-03": (200, ("﻿" + HEADER + "\n").encode())})
    res = run(tmp_path, net)
    assert res["ok"] == 0 and res["empty"] == 1 and res["failed"] == 1
    man = PX.Manifest(tmp_path / "work")
    assert not man.done("MLB", date(2025, 6, 1)) and not man.done("MLB", date(2025, 6, 3))
    run(tmp_path, Net({"2025-06-01": (200, day_csv("2025-06-01")),
                       "2025-06-03": (200, ("﻿" + HEADER + "\n").encode())}))
    man = PX.Manifest(tmp_path / "work")
    assert man.done("MLB", date(2025, 6, 1)) and man.done("MLB", date(2025, 6, 3))  # empty twice: nothing there


def test_open_days_are_pulled_again_once_closed(tmp_path):
    run(tmp_path, Net(), today=date(2025, 6, 4))
    assert not PX.Manifest(tmp_path / "work").done("MLB", date(2025, 6, 3))
    net = Net()
    run(tmp_path, net, today=date(2025, 6, 20))
    assert net.savant_days() == ["2025-06-03"]  # 06-01 was already 3 days old (closed) the first time


def test_max_requests_and_lock(tmp_path):
    res = run(tmp_path, Net(), max_requests=1)
    assert res["requests"] == 1 and res["stopped"] == "max_requests"
    lock = tmp_path / "work" / "pull.lock"
    lock.write_text(json.dumps({"pid": 1, "since": "2026-12-16T21:00:00+00:00"}))
    with pytest.raises(PX.PullStopped):
        run(tmp_path, Net())
    lock.write_text(json.dumps({"pid": 1, "since": "2026-12-15T01:00:00+00:00"}))  # stale: taken over
    assert run(tmp_path, Net())["ok"] == 1


def test_lock_of_a_gone_process_is_stale(tmp_path):
    gone = subprocess.Popen([sys.executable, "-c", "pass"])
    gone.wait()
    lock = tmp_path / "work" / "pull.lock"
    lock.parent.mkdir(parents=True)
    lock.write_text(json.dumps({"pid": gone.pid, "since": "2026-12-16T21:00:00+00:00"}))  # fresh, but its process ended
    assert run(tmp_path, Net())["ok"] == 2


def test_pack_store_and_new_session(tmp_path):
    store = tmp_path / "store"
    res = run(tmp_path, Net(), store=store)
    assert res["packed_days"] == 2
    season = store / "level=MLB" / "season=2025" / "pitches.parquet"
    assert pq.read_table(season).num_rows == 10
    assert not list((tmp_path / "work" / "level=MLB" / "season=2025").glob("2025-*.parquet"))
    # A new session: an empty working folder starts from the store's manifest and asks for nothing.
    new = tmp_path / "new"
    net = Net()
    res = PX.pull(client(tmp_path, net), new, ["MLB"], [2025], today=date(2026, 12, 16), log=lambda m: None,
                  store=store)
    assert res["pending_at_start"] == 0 and net.savant_days() == []
    # A day pulled again replaces its rows instead of adding to them.
    PX.write_day(PX.day_path(new, "MLB", date(2025, 6, 1)), PX.parse_csv(day_csv("2025-06-01")), {})
    PX.pack(new, store, log=lambda m: None)
    assert pq.read_table(season).num_rows == 10


def test_store_manifest_never_claims_unpacked_days(tmp_path):
    work, store = tmp_path / "work", tmp_path / "store"
    run(tmp_path, Net())
    (work / "level=MLB" / "season=2025" / "2025-06-03.parquet").unlink()  # pretend it was written after the pack began
    PX._sync_manifest(work, store, {("MLB", "2025-06-01")})
    kept = [json.loads(x) for x in (store / "manifest.jsonl").read_text().splitlines()]
    assert [r["day"] for r in kept] == ["2025-06-01"]


def test_season_tables(tmp_path):
    store = tmp_path / "store"
    run(tmp_path, Net(), store=store)
    paths = PX.build(store)
    con = duckdb.connect()
    r = con.execute(f"SELECT * FROM '{paths['pitcher_season']}'").fetchall()
    cols = [d[0] for d in con.description]
    row = dict(zip(cols, r[0]))
    assert (row["mlbam_id"], row["level"], row["season"]) == (500, "MLB", 2025)
    assert row["pitches"] == 10 and row["pa"] == 6 and row["k"] == 2 and row["hr"] == 2 and row["h"] == 2
    assert row["swings"] == 8 and row["whiffs"] == 4 and row["called_strikes"] == 2
    assert row["zone_pitches"] == 6 and row["out_pitches"] == 4 and row["chases"] == 4
    assert row["bip"] == 4 and row["gb"] == 2 and row["fb"] == 2 and row["barrels"] == 2 and row["hard_hit"] == 2
    assert row["first_pitches"] == 6 and row["first_strikes"] == 6
    assert row["xwoba_con_sum"] == pytest.approx(3.4) and row["fb_velo"] == pytest.approx(95.1)
    pt = con.execute(f"SELECT pitch_type, n, whiffs FROM '{paths['pitch_type_season']}' ORDER BY 1").fetchall()
    assert pt == [("FF", 6, 2), ("SI", 2, 0), ("SL", 2, 2)]


def test_deadline_from_clock_time():
    start = datetime(2026, 12, 16, 22, tzinfo=timezone.utc)
    d = PX.deadline_from(None, 30, start)
    assert d == start + timedelta(minutes=30)
    d2 = PX.deadline_from("07:00", None, start)
    assert start < d2 <= start + timedelta(days=1)


def test_cut_off_body_is_a_failed_day_not_a_crash(tmp_path):
    cut = ("\ufeff" + HEADER + "\n" + '"FF","2025-06-01"\n').encode()  # a row with 2 of 35 fields
    res = run(tmp_path, Net({"2025-06-01": (200, cut)}))
    assert res["failed"] == 1 and res["ok"] == 1 and res["stopped"] == "done"
    assert not PX.Manifest(tmp_path / "work").done("MLB", date(2025, 6, 1))
    net = Net()
    assert run(tmp_path, net)["ok"] == 1 and net.savant_days() == ["2025-06-01"]


def test_header_only_body_is_an_empty_day(tmp_path):
    for body in (HEADER, HEADER + "\n"):
        t = PX.parse_csv(("\ufeff" + body).encode())
        assert t.num_rows == 0 and "game_pk" in t.column_names
    res = run(tmp_path, Net({"2025-06-01": (200, ("\ufeff" + HEADER).encode())}))
    assert res["empty"] == 1 and res["ok"] == 1 and res["failed"] == 0


def test_a_second_working_folder_skips_what_the_store_keeps(tmp_path):
    store = tmp_path / "store"
    other = tmp_path / "other"
    PX.pull(client(tmp_path, Net()), other, ["MLB"], [2025], log=lambda m: None, store=store, today=date(2026, 12, 16))
    (tmp_path / "work").mkdir()
    (tmp_path / "work" / "manifest.jsonl").write_text(json.dumps(
        {"level": "MLB", "day": "2024-06-01", "status": "failed", "closed": True}) + "\n")  # an old folder
    net = Net()
    res = run(tmp_path, net, store=store)
    assert net.savant_days() == [] and res["pending_at_start"] == 0


# --- a pack that stopped half way (audit R-09) -------------------------------------------------------------------

def test_a_leftover_packing_file_is_never_read_as_a_day(tmp_path):
    work, store = tmp_path / "work", tmp_path / "store"
    run(tmp_path, Net())
    d = work / "level=MLB" / "season=2025"
    days = PX.day_files(d)
    assert len(days) == 2
    # The old name of the merged file, left by a pack that stopped between the COPY and the unlink: a full copy of a day.
    (d / "_packing.parquet").write_bytes(days[0].read_bytes())
    assert PX.day_files(d) == days
    res = PX.pack(work, store, log=lambda m: None)
    assert res[0]["days"] == 2 and res[0]["rows"] == 10
    assert pq.read_table(store / "level=MLB" / "season=2025" / "pitches.parquet").num_rows == 10
    assert not (d / "_packing.parquet").exists() and not (d / PX.PACKING).exists()
    kept = [json.loads(x) for x in (store / "manifest.jsonl").read_text().splitlines()]
    assert sorted(r["day"] for r in kept if r["status"] == "ok") == ["2025-06-01", "2025-06-03"]


def test_the_season_tables_skip_working_files_and_take_a_path_with_an_apostrophe(tmp_path):
    work = tmp_path / "kyle's work"
    PX.pull(client(tmp_path, Net()), work, ["MLB"], [2025], today=date(2026, 12, 16), log=lambda m: None)
    d = work / "level=MLB" / "season=2025"
    (d / "_packing.parquet").write_bytes(PX.day_files(d)[0].read_bytes())
    paths = PX.build(work)
    n = duckdb.sql(f"select sum(pitches) from read_parquet({PX.lit(paths['pitcher_season'])})").fetchall()[0][0]
    assert n == 10  # the leftover's five pitches are not counted twice
    store = tmp_path / "it's the store"
    assert PX.pack(work, store, log=lambda m: None)[0]["rows"] == 10


def test_sql_literals_double_the_quote():
    from fa_mlb.sql import lit, lit_in, lit_list

    assert lit("a'b") == "'a''b'"
    assert lit_list(["x", "y'z"]) == "['x', 'y''z']"
    assert lit_in(["2025-06-01", "2025-06-03"]) == "'2025-06-01', '2025-06-03'"
