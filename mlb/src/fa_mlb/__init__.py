"""fa_mlb: the MLB and Triple-A projection and decision model for Fantasy Autopilot.

Phase 2 (this package so far) is the data layer: polite, cached, logged source clients; a player id crosswalk
across MLBAM, FanGraphs, Baseball Reference, Retrosheet and the fantasy platforms; and a DuckDB lake whose every
row carries the time it became knowable, so any projection can be rebuilt as of a past date.

Outputs use the canonical MLB stat keys of packages/ingest/src/mlb/lines.ts (b_* batting, p_* pitching), so the
TypeScript scoring package can score them without a mapping.
"""

__version__ = "0.1.0"
