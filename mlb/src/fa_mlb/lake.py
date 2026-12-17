"""The DuckDB lake: schema, loaders, and the raw fetch log as a view."""

from __future__ import annotations

import json
from datetime import date, datetime, timezone
from pathlib import Path

import duckdb
import pyarrow as pa

from .crosswalk import Crosswalk
from .http import data_dir
from .sql import lit
from .statsapi import LEVELS
from .transactions import Txn, state_after

SCHEMA = Path(__file__).with_name("schema.sql")


def connect(path: Path | str | None = None) -> duckdb.DuckDBPyConnection:
    """Open (and create) the lake. ':memory:' for tests."""
    if path is None:
        root = data_dir()
        root.mkdir(parents=True, exist_ok=True)
        path = root / "lake.duckdb"
    con = duckdb.connect(str(path))
    con.execute("SET TimeZone = 'UTC'")
    con.execute(SCHEMA.read_text())
    con.executemany("INSERT OR IGNORE INTO ref_level VALUES (?, ?)", list(LEVELS.items()))
    log = data_dir() / "raw" / "fetch_log.jsonl"
    if path != ":memory:" and log.exists():
        con.execute(f"CREATE OR REPLACE VIEW raw_fetch AS SELECT * FROM read_json_auto({lit(log)})")
    return con


def upsert_transactions(con: duckdb.DuckDBPyConnection, txns: list[Txn]) -> int:
    """Insert new transactions; an already-stored id keeps its first known_at (a later fetch never makes a fact
    'known' later or earlier than first recorded)."""
    cols = ["txn_id", "mlbam_id", "type_code", "kind", "il_days", "state_after", "from_team_id", "to_team_id",
            "txn_date", "effective_date", "retro_date", "description", "known_at", "known_at_source"]
    rows = [
        (t.txn_id, t.mlbam_id, t.type_code, t.kind, t.il_days, state_after(t), t.from_team_id, t.to_team_id,
         t.txn_date, t.effective_date, t.retro_date, t.description, t.known_at, t.known_at_source)
        for t in {t.txn_id: t for t in reversed(txns)}.values()  # one row per id, the first seen wins
    ]
    if not rows:
        return 0
    batch = pa.table({c: [r[i] for r in rows] for i, c in enumerate(cols)})  # noqa: F841 (read by DuckDB)
    before = con.execute("SELECT count(*) FROM fact_transaction").fetchall()[0][0]
    con.execute(f"INSERT OR IGNORE INTO fact_transaction ({', '.join(cols)}) SELECT * FROM batch")
    return con.execute("SELECT count(*) FROM fact_transaction").fetchall()[0][0] - before


# 40-man status codes -> roster state (RM: optioned / reassigned to the minors)
SEED_STATE = {"A": "mlb_active", "RM": "minors", "D7": "il7", "D10": "il10", "D15": "il15", "D60": "il60"}


def seed_rosters(con: duckdb.DuckDBPyConnection, on: date, rosters: dict[int, list[dict]],
                 known_at: datetime, source: str = "inferred") -> int:
    """Store each club's 40-man roster on a date (snap_roster). Transactions only say what changed: without a
    starting roster, a veteran with no move in the loaded history has no state at all."""
    rows = []
    for team_id, roster in rosters.items():
        for r in roster:
            rows.append((on, team_id, "40Man", r["person"]["id"], (r.get("status") or {}).get("code"),
                         (r.get("position") or {}).get("abbreviation"), datetime.now(timezone.utc), known_at, source))
    if not rows:
        return 0  # an empty read never replaces the rosters already stored for the date
    # One transaction: a failed insert leaves the date's stored rosters as they were (audit R-33).
    con.execute("BEGIN TRANSACTION")
    try:
        con.execute("DELETE FROM snap_roster WHERE on_date = ? AND roster_type = '40Man'", [on])
        con.executemany("INSERT INTO snap_roster VALUES (?,?,?,?,?,?,?,?,?)", rows)
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise
    return len(rows)


def write_crosswalk(con: duckdb.DuckDBPyConnection, cw: Crosswalk) -> None:
    now = datetime.now(timezone.utc)
    con.execute("DELETE FROM ref_player_xref")
    con.execute("DELETE FROM ref_xref_issue")
    con.executemany(
        "INSERT INTO ref_player_xref VALUES (?,?,?,?,?,?)",
        [(e.source, e.source_id, e.role, e.mlbam_id, "+".join(e.methods), now) for e in cw.edges],
    )
    con.executemany(
        "INSERT INTO ref_xref_issue VALUES (?,?,?,?,?,?)",
        [(c["source"], c["source_id"], c.get("role", "both"), "conflict",
          json.dumps({"reason": c["reason"], "candidates": {str(k): v for k, v in c["candidates"].items()}}), now)
         for c in cw.conflicts]
        + [(u["source"], u["source_id"], u.get("role", "both"), "unmatched", json.dumps(u), now)
           for u in cw.unmatched],
    )


def upsert_players(con: duckdb.DuckDBPyConnection, rows: list[tuple]) -> None:
    """ref_player rows from the Stats API people lists: (id, name, birth, bats, throws, pos, two_way, debut)."""
    now = datetime.now(timezone.utc)
    con.executemany(
        """INSERT INTO ref_player VALUES (?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT (mlbam_id) DO UPDATE SET full_name = excluded.full_name, birth_date = excluded.birth_date,
             bats = excluded.bats, throws = excluded.throws, primary_pos = excluded.primary_pos,
             two_way = excluded.two_way, mlb_debut_date = excluded.mlb_debut_date, last_seen_at = excluded.last_seen_at""",
        [(*r, now, now) for r in rows],
    )


def upsert_stat_window(con, rows: list[dict], sport_id: int, grp: str, start: date, end: date,
                       known_at: datetime, source: str, url: str) -> None:
    con.executemany(
        "INSERT OR REPLACE INTO stat_window VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        [((r.get("player") or {}).get("id"), sport_id, grp, start, end, (r.get("team") or {}).get("id"),
          (r.get("league") or {}).get("id"), (r.get("stat") or {}).get("age"), json.dumps(r.get("stat", {})),
          known_at, source, url) for r in rows if (r.get("player") or {}).get("id")],
    )
