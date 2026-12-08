"""Point-in-time reads must never see what was announced after the as-of moment."""

from datetime import datetime
from zoneinfo import ZoneInfo

import duckdb
import pytest

from fa_mlb import lake, pit
from fa_mlb.transactions import classify, inferred_known_at, parse, retro_date, state_after

ET = ZoneInfo("America/New_York")


def raw(i, pid, code, desc, d, eff=None, to=None):
    return {"id": i, "person": {"id": pid}, "typeCode": code, "description": desc, "date": d,
            "effectiveDate": eff or d, "toTeam": {"id": to} if to else None}


KOPECH = raw(1, 100, "SC", "Los Angeles Dodgers placed RHP Michael Kopech on the 15-day injured list retroactive to "
             "June 28, 2025. Right knee inflammation.", "2025-07-01", eff="2025-06-28")
HISTORY = [
    raw(10, 200, "SE", "Cincinnati Reds selected the contract of SS Prospect Guy from Louisville Bats.", "2025-06-10",
        to=113),
    raw(11, 200, "OPT", "Cincinnati Reds optioned SS Prospect Guy to Louisville Bats.", "2025-06-20", to=416),
    raw(12, 200, "CU", "Cincinnati Reds recalled SS Prospect Guy from Louisville Bats.", "2025-07-03", to=113),
    raw(13, 300, "SC", "Cincinnati Reds placed RHP Arm Guy on the 60-day injured list. Elbow.", "2025-05-01"),
    raw(14, 300, "ASG", "Cincinnati Reds sent RHP Arm Guy on a rehab assignment to Louisville Bats.", "2025-06-25",
        to=416),
    raw(15, 400, "SFA", "Cincinnati Reds signed free agent RHP Depth Arm to a minor league contract.", "2025-02-01",
        to=113),
    raw(16, 500, "SC", "National League All-Stars activated SS Star Guy.", "2025-07-14"),
]


@pytest.fixture
def con():
    c = lake.connect(":memory:")
    lake.upsert_transactions(c, [parse(r) for r in [KOPECH, *HISTORY]])
    return c


def test_classifier_and_retro_date():
    assert classify("SC", KOPECH["description"]) == ("il_place", 15)
    assert retro_date(KOPECH["description"]).isoformat() == "2025-06-28"
    assert classify("SC", "Atlanta Braves transferred LHP X from the 15-day injured list to the 60-day injured list."
                    ) == ("il_transfer_60", 60)
    assert classify("SC", HISTORY[-1]["description"])[0] == "ignore"
    assert state_after(parse(HISTORY[5])) == "minors"


def test_knowledge_time_is_the_announcement_not_the_effective_date():
    t = parse(KOPECH)
    assert t.effective_date.isoformat() == "2025-06-28"
    assert t.known_at == inferred_known_at(t.txn_date) == datetime(2025, 7, 2, 0, 0, tzinfo=ET)
    assert t.known_at_source == "inferred"


def test_roster_state_asof_sees_only_what_was_announced(con):
    def state(pid, at):
        rows = pit.roster_state_asof(con, at).filter(f"mlbam_id = {pid}").fetchall()
        return rows[0][1] if rows else None

    # On June 29 the Dodgers' retroactive IL move (effective June 28, announced July 1) is not yet known.
    assert state(100, datetime(2025, 6, 29, 12, tzinfo=ET)) is None
    assert state(100, datetime(2025, 7, 1, 18, tzinfo=ET)) is None  # announced that day: not assumed known
    assert state(100, datetime(2025, 7, 2, 9, tzinfo=ET)) == "il15"
    assert state(200, datetime(2025, 6, 15, tzinfo=ET)) == "mlb_active"
    assert state(200, datetime(2025, 6, 25, tzinfo=ET)) == "minors"
    assert state(200, datetime(2025, 7, 10, tzinfo=ET)) == "mlb_active"


def test_rehab_flag_and_all_star_noise(con):
    rows = {r[0]: r for r in pit.roster_state_asof(con, datetime(2025, 7, 20, tzinfo=ET)).fetchall()}
    assert rows[300][1] == "il60" and rows[300][5] is not None  # on a rehab assignment
    assert 500 not in rows  # the All-Star rosters' own activations change nothing


def test_asof_join_many_moments(con):
    out = pit.states_at(con, [(200, datetime(2025, 6, 9, tzinfo=ET)), (200, datetime(2025, 6, 21, 1, tzinfo=ET)),
                              (200, datetime(2025, 7, 4, 1, tzinfo=ET))])
    assert [r[2] for r in out] == [None, "minors", "mlb_active"]


def test_leak_check_counts_future_rows(con):
    assert pit.leak_check(con, "fact_transaction", datetime(2025, 6, 1, tzinfo=ET)) == 6
    assert pit.leak_check(con, "fact_transaction", datetime(2026, 1, 1, tzinfo=ET)) == 0


def test_first_known_at_is_kept_on_reload(con):
    observed = parse(KOPECH, observed_at=datetime(2025, 7, 1, 16, 5, tzinfo=ET))
    assert lake.upsert_transactions(con, [observed]) == 0
    kt = con.execute("SELECT known_at_source FROM fact_transaction WHERE txn_id = 1").fetchall()[0][0]
    assert kt == "inferred"


def test_schema_has_known_at_on_every_fact_and_snapshot():
    c = duckdb.connect(":memory:")
    c.execute(lake.SCHEMA.read_text())
    tables = [r[0] for r in c.execute("SELECT table_name FROM information_schema.tables").fetchall()]
    for t in tables:
        if t.startswith(("fact_", "stat_", "statcast_")) and t not in ("fact_lineup", "fact_probable"):
            cols = [r[0] for r in c.execute(f"DESCRIBE {t}").fetchall()]
            assert "known_at" in cols, t
        if t.startswith("snap_"):
            cols = [r[0] for r in c.execute(f"DESCRIBE {t}").fetchall()]
            assert "fetched_at" in cols, t
