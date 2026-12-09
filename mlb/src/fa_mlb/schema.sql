-- The MLB lake (DuckDB). Grain and keys of every table, including the ones later phases fill.
--
-- Time columns, everywhere:
--   valid date/time  when the fact is true in the world (game_date, effective_date, window_end)
--   known_at         when it could first have been known. Observed (first_seen by the daily pipeline) or inferred
--                    for history we did not watch (known_at_source). Every model input is read through
--                    `WHERE known_at <= :as_of`, so a projection can be rebuilt exactly as of any past moment.
--   fetched_at       when we pulled it (raw_fetch). fetched_at >= known_at always; a backfill has fetched_at years
--                    after known_at, which is why fetched_at is never used as knowledge time.
--
-- Big, append-only, event-level data (pitch-level Statcast, simulation draws, every day's projections) lives in
-- Parquet beside this file and is read through views; Supabase (500 MB free) gets only what the site and the
-- autopilot read: the latest projections, values and recommendations, and the log of recommendations.

-- ── reference ──────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS ref_level (
  sport_id INTEGER PRIMARY KEY,          -- 1 MLB, 11 AAA, 12 AA, 13 A+, 14 A, 16 ROK
  level TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ref_team (    -- grain: team x season (affiliations and leagues move)
  team_id INTEGER, season INTEGER,
  name TEXT, abbreviation TEXT, sport_id INTEGER, league_id INTEGER, parent_org_id INTEGER, venue_id INTEGER,
  PRIMARY KEY (team_id, season)
);

CREATE TABLE IF NOT EXISTS ref_venue (   -- grain: venue x season (roofs, fences and humidors change)
  venue_id INTEGER, season INTEGER, name TEXT, lat DOUBLE, lon DOUBLE, elevation_ft DOUBLE, roof TEXT,
  PRIMARY KEY (venue_id, season)
);

CREATE TABLE IF NOT EXISTS ref_player (  -- grain: person (MLBAM id)
  mlbam_id INTEGER PRIMARY KEY,
  full_name TEXT, birth_date DATE, bats TEXT, throws TEXT, primary_pos TEXT, two_way BOOLEAN,
  mlb_debut_date DATE,
  first_seen_at TIMESTAMPTZ, last_seen_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS ref_player_xref ( -- grain: (source, source_id, role) -> one person
  source TEXT, source_id TEXT, role TEXT,  -- role: both | hitter | pitcher (Fantrax/Yahoo split Ohtani)
  mlbam_id INTEGER NOT NULL,
  methods TEXT,                            -- e.g. 'chadwick+sfbb', 'rotowire(sfbb)', 'name+org'
  built_at TIMESTAMPTZ,
  PRIMARY KEY (source, source_id, role)
);

CREATE TABLE IF NOT EXISTS ref_xref_issue (  -- conflicts and unmatched ids, never resolved by guessing
  source TEXT, source_id TEXT, role TEXT, issue TEXT, detail TEXT, built_at TIMESTAMPTZ
);

-- ── raw ────────────────────────────────────────────────────────────────────────────────────────────────────
-- raw_fetch is a view over data/mlb/raw/fetch_log.jsonl (one line per HTTP request: url, fetched_at, status,
-- sha256 of the body); the bodies are in data/mlb/cache, so any parsed row can be traced to the bytes it came from.

-- ── facts (things that happened) ───────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS fact_transaction (   -- grain: Stats API transaction id
  txn_id BIGINT PRIMARY KEY,
  mlbam_id INTEGER, type_code TEXT, kind TEXT, il_days INTEGER,
  state_after TEXT,                             -- mlb_active | il10 | il15 | il60 | minors | dfa | fa | restricted
  from_team_id INTEGER, to_team_id INTEGER,
  txn_date DATE, effective_date DATE, retro_date DATE,
  description TEXT,
  known_at TIMESTAMPTZ NOT NULL, known_at_source TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fact_game (          -- grain: game_pk (a suspended game keeps its pk)
  game_pk BIGINT PRIMARY KEY,
  sport_id INTEGER, season INTEGER, game_date DATE, game_type TEXT, doubleheader TEXT, game_number INTEGER,
  home_team_id INTEGER, away_team_id INTEGER, venue_id INTEGER, first_pitch_utc TIMESTAMPTZ, status TEXT,
  known_at TIMESTAMPTZ, known_at_source TEXT
);

CREATE TABLE IF NOT EXISTS fact_lineup (        -- grain: game x team x slot x version (scratches make versions)
  game_pk BIGINT, team_id INTEGER, slot INTEGER, mlbam_id INTEGER, position TEXT,
  first_seen_at TIMESTAMPTZ, last_seen_at TIMESTAMPTZ, source TEXT,
  PRIMARY KEY (game_pk, team_id, slot, first_seen_at)
);

CREATE TABLE IF NOT EXISTS fact_probable (      -- grain: game x side x version (probables change for days)
  game_pk BIGINT, side TEXT, mlbam_id INTEGER, first_seen_at TIMESTAMPTZ, last_seen_at TIMESTAMPTZ,
  PRIMARY KEY (game_pk, side, first_seen_at)
);

CREATE TABLE IF NOT EXISTS fact_player_game (   -- grain: game x player x group (hitting | pitching); backfill-gated
  game_pk BIGINT, mlbam_id INTEGER, grp TEXT, team_id INTEGER, sport_id INTEGER, game_date DATE,
  batting_order INTEGER,                        -- 100 = leadoff starter, 101 = his first substitute, ...
  stats JSON,                                   -- the canonical b_* / p_* keys of packages/ingest/src/mlb/lines.ts
  known_at TIMESTAMPTZ, known_at_source TEXT,
  PRIMARY KEY (game_pk, mlbam_id, grp)
);

CREATE TABLE IF NOT EXISTS stat_window (        -- grain: player x level x group x window (Stats API summaries)
  mlbam_id INTEGER, sport_id INTEGER, grp TEXT, window_start DATE, window_end DATE,
  team_id INTEGER, league_id INTEGER, age INTEGER,
  stats JSON,
  known_at TIMESTAMPTZ, known_at_source TEXT, fetch_url TEXT,
  PRIMARY KEY (mlbam_id, sport_id, grp, window_start, window_end)
);

CREATE TABLE IF NOT EXISTS statcast_window (    -- grain: player x level x role x window x pitch-type slice
  mlbam_id INTEGER, level TEXT, player_type TEXT, window_start DATE, window_end DATE, pitch_types TEXT,
  pa INTEGER, bip INTEGER, metrics JSON,        -- Savant's summary columns as they came
  known_at TIMESTAMPTZ, known_at_source TEXT, fetch_url TEXT,
  PRIMARY KEY (mlbam_id, level, player_type, window_start, window_end, pitch_types)
);

-- ── snapshots (opinions and plans: only ever known when we looked) ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS snap_roster (        -- a team's roster on a date, as the Stats API answered
  on_date DATE, team_id INTEGER, roster_type TEXT, mlbam_id INTEGER, status_code TEXT, position TEXT,
  fetched_at TIMESTAMPTZ, known_at TIMESTAMPTZ, known_at_source TEXT
);

CREATE TABLE IF NOT EXISTS snap_depth_chart (   -- depth charts have no history anywhere free: observed only
  fetched_at TIMESTAMPTZ, source TEXT, team_id INTEGER, position TEXT, depth INTEGER, mlbam_id INTEGER, note TEXT
);

CREATE TABLE IF NOT EXISTS snap_injury (        -- expected-return dates, body part, status text
  fetched_at TIMESTAMPTZ, source TEXT, mlbam_id INTEGER, status TEXT, injury TEXT, expected_return TEXT
);

CREATE TABLE IF NOT EXISTS snap_public_projection ( -- Steamer / ZiPS / ATC / THE BAT X / Depth Charts, as saved
  fetched_at TIMESTAMPTZ, system TEXT, horizon TEXT, mlbam_id INTEGER, stat_key TEXT, value DOUBLE,
  known_at TIMESTAMPTZ, known_at_source TEXT       -- a file Kyle exports: its date; an archive: its publish date
);

CREATE TABLE IF NOT EXISTS snap_prospect_grade (
  fetched_at TIMESTAMPTZ, source TEXT, mlbam_id INTEGER, org_rank INTEGER, overall_rank INTEGER,
  fv INTEGER, eta INTEGER, grades JSON, known_at TIMESTAMPTZ, known_at_source TEXT
);

-- ── model outputs (each run is one as-of moment, rebuildable) ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS model_run (
  run_id TEXT PRIMARY KEY,
  as_of TIMESTAMPTZ NOT NULL,                   -- inputs are filtered to known_at <= as_of
  model_version TEXT, code_sha TEXT, inputs_hash TEXT, params JSON,
  started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, purpose TEXT  -- daily | backtest | study:<id>
);

CREATE TABLE IF NOT EXISTS proj_component (     -- talent: per-component rate posteriors
  run_id TEXT, mlbam_id INTEGER, role TEXT, component TEXT,  -- e.g. K_PA, BB_PA, BARREL_BBE, SB_ATT_OPP
  mean DOUBLE, sd DOUBLE, n_eff DOUBLE, prior_mean DOUBLE, prior_n DOUBLE,
  PRIMARY KEY (run_id, mlbam_id, role, component)
);

CREATE TABLE IF NOT EXISTS proj_playing_time (
  run_id TEXT, mlbam_id INTEGER, role TEXT, horizon_start DATE, horizon_end DATE,
  p_mlb_on_start DOUBLE, mean_pa_or_bf DOUBLE, p10 DOUBLE, p50 DOUBLE, p90 DOUBLE, detail JSON,
  PRIMARY KEY (run_id, mlbam_id, role, horizon_start, horizon_end)
);

CREATE TABLE IF NOT EXISTS proj_stat (          -- what scoring reads: canonical stat keys with percentiles
  run_id TEXT, mlbam_id INTEGER, role TEXT, horizon TEXT, stat_key TEXT,
  mean DOUBLE, p10 DOUBLE, p25 DOUBLE, p50 DOUBLE, p75 DOUBLE, p90 DOUBLE,
  PRIMARY KEY (run_id, mlbam_id, role, horizon, stat_key)
);

CREATE TABLE IF NOT EXISTS recommendation (     -- mirrored to Supabase and the @fa/db ledger by the TS side
  rec_id TEXT PRIMARY KEY, run_id TEXT, league_key TEXT, kind TEXT, payload JSON, created_at TIMESTAMPTZ
);
