"""Point-in-time reads. Every function takes an as-of moment and sees only rows with known_at <= as_of.

The pattern for any model input: build the table of (player, decision moment) rows the model needs, and ASOF JOIN
each to the latest fact known at that moment. DuckDB's ASOF JOIN does this in one pass, which is what makes a
season of daily as-of rebuilds cheap enough to backtest.
"""

from __future__ import annotations

from datetime import datetime

import duckdb

ROSTER_STATE_SQL = """
WITH seed AS (  -- the latest 40-man roster snapshot known at as_of, as pseudo-transactions
  SELECT -row_number() OVER () AS txn_id, mlbam_id,
         CASE status_code WHEN 'A' THEN 'mlb_active' WHEN 'RM' THEN 'minors' WHEN 'D7' THEN 'il7'
              WHEN 'D10' THEN 'il10' WHEN 'D15' THEN 'il15' WHEN 'D60' THEN 'il60' END AS state_after,
         'seed' AS kind, team_id AS to_team_id, NULL::INTEGER AS from_team_id, on_date AS txn_date, known_at
  FROM snap_roster
  WHERE roster_type = '40Man' AND known_at <= $as_of
  QUALIFY on_date = max(on_date) OVER ()
),
known AS (
  SELECT txn_id, mlbam_id, state_after, kind, to_team_id, from_team_id, txn_date, known_at
  FROM fact_transaction WHERE known_at <= $as_of AND mlbam_id IS NOT NULL
  UNION ALL SELECT * FROM seed WHERE state_after IS NOT NULL
),
last_state AS (
  SELECT mlbam_id, state_after AS state, txn_date AS state_since, kind AS state_kind, known_at AS state_known_at
  FROM known WHERE state_after IS NOT NULL
  QUALIFY row_number() OVER (PARTITION BY mlbam_id ORDER BY known_at DESC, txn_date DESC, txn_id DESC) = 1
),
last_team AS (
  SELECT mlbam_id, coalesce(to_team_id, from_team_id) AS team_id
  FROM known WHERE coalesce(to_team_id, from_team_id) IS NOT NULL AND kind <> 'ignore'
  QUALIFY row_number() OVER (PARTITION BY mlbam_id ORDER BY known_at DESC, txn_date DESC, txn_id DESC) = 1
),
rehab AS (  -- a rehab assignment known after the IL placement it belongs to
  SELECT k.mlbam_id, max(k.txn_date) AS rehab_since
  FROM known k JOIN last_state s USING (mlbam_id)
  WHERE k.kind = 'rehab' AND s.state LIKE 'il%' AND k.txn_date >= s.state_since
  GROUP BY k.mlbam_id
)
SELECT s.mlbam_id, s.state, s.state_since, s.state_kind,
       CASE WHEN s.state = 'fa' THEN NULL ELSE t.team_id END AS team_id, r.rehab_since,
       date_diff('day', s.state_since, CAST($as_of AS DATE)) AS days_in_state
FROM last_state s LEFT JOIN last_team t USING (mlbam_id) LEFT JOIN rehab r USING (mlbam_id)
"""


def roster_state_asof(con: duckdb.DuckDBPyConnection, as_of: datetime) -> duckdb.DuckDBPyRelation:
    """Each player's roster state (mlb_active, il10/il15/il60, minors, dfa, fa, restricted) as it was known at
    as_of, with the day it began, his last known team, and whether he was on a rehab assignment."""
    return con.sql(ROSTER_STATE_SQL, params={"as_of": as_of})


def states_at(con: duckdb.DuckDBPyConnection, moments: list[tuple[int, datetime]]) -> list[tuple]:
    """For many (player, moment) pairs at once: the latest known state at each moment (ASOF JOIN)."""
    con.execute("CREATE OR REPLACE TEMP TABLE _moments (mlbam_id INTEGER, as_of TIMESTAMPTZ)")
    con.executemany("INSERT INTO _moments VALUES (?, ?)", moments)
    return con.execute("""
        SELECT m.mlbam_id, m.as_of, t.state_after AS state, t.txn_date, t.kind
        FROM _moments m
        ASOF LEFT JOIN (SELECT * FROM fact_transaction WHERE state_after IS NOT NULL) t
          ON m.mlbam_id = t.mlbam_id AND m.as_of >= t.known_at
        ORDER BY m.mlbam_id, m.as_of
    """).fetchall()


def first_callups(con: duckdb.DuckDBPyConnection, season: int) -> duckdb.DuckDBPyRelation:
    """Players first moved to an MLB roster in this season: the targets of the call-up model (when a Triple-A
    player arrives). A player whose MLB debut (ref_player) came before his first move on record is left out, so a
    history loaded from a later year does not turn veterans into 'first' call-ups."""
    return con.sql("""
        WITH ups AS (
          SELECT mlbam_id, min(txn_date) AS first_up FROM fact_transaction WHERE kind = 'to_mlb' GROUP BY mlbam_id
        )
        SELECT u.mlbam_id, u.first_up, t.to_team_id, p.mlb_debut_date, t.description
        FROM ups u
        JOIN fact_transaction t ON t.mlbam_id = u.mlbam_id AND t.txn_date = u.first_up AND t.kind = 'to_mlb'
        LEFT JOIN ref_player p ON p.mlbam_id = u.mlbam_id
        WHERE year(u.first_up) = $season AND (p.mlb_debut_date IS NULL OR p.mlb_debut_date >= u.first_up)
        QUALIFY row_number() OVER (PARTITION BY u.mlbam_id ORDER BY t.txn_id) = 1
        ORDER BY u.first_up
    """, params={"season": season})


def leak_check(con: duckdb.DuckDBPyConnection, table: str, as_of: datetime) -> int:
    """Rows of a table an as-of read must not see. A model run asserts its inputs return 0 here."""
    return con.execute(f"SELECT count(*) FROM {table} WHERE known_at > ?", [as_of]).fetchall()[0][0]
