"""Baseball Savant: Statcast for MLB and Triple-A (every Triple-A park since 2023; PCL parks and Charlotte in 2022;
the Florida State League's Hawk-Eye parks since 2021; no Double-A as of MLB's 2024 note).

Two request kinds:
- "summary": one row per player for a window (group_by=name): PA, K, BB, HR, batted balls, average exit velocity
  and launch angle, hard-hit and barrel rates, xBA / xSLG / xwOBA, whiffs and swings, bat speed and swing length
  (2024+), attack angle (2025+); for pitchers velocity, spin, extension, movement and arm angle. A season is a
  handful of requests, so this is the default path, and an as-of window (opening day to D) is one request.
- "pitch_level": every pitch for a day (about 4,000 rows per level), the input for custom stuff models and
  per-plate-appearance simulation. Bulk over history; gated by policy.json until Kyle says so.
"""

from __future__ import annotations

import csv
import io
from datetime import date, timedelta

from .http import PoliteClient

SOURCE = "savant"
MLB_URL = "https://baseballsavant.mlb.com/statcast_search/csv"
MINORS_URL = "https://baseballsavant.mlb.com/statcast-search-minors/csv"


def _rows(text: str) -> list[dict]:
    return list(csv.DictReader(io.StringIO(text)))


def _max_age(end: date) -> timedelta | None:
    return None if end < date.today() - timedelta(days=3) else timedelta(hours=6)


def summary(
    client: PoliteClient,
    level: str,
    player_type: str,
    start: date,
    end: date,
    pitch_types: tuple[str, ...] = (),
    game_types: tuple[str, ...] = ("R",),
) -> list[dict]:
    """Per-player Statcast summary for games in [start, end] at level 'MLB' or 'AAA'.
    pitch_types (e.g. ('FF',)) restricts to those pitches: one request per arsenal slice. game_types: Savant's season
    types (R regular season, PO postseason)."""
    if player_type not in ("batter", "pitcher"):
        raise ValueError(player_type)
    if start.year != end.year:
        raise ValueError("one season per request")
    params = {
        "all": "true",
        "hfSea": f"{start.year}|",
        "player_type": player_type,
        "game_date_gt": start.isoformat(),
        "game_date_lt": end.isoformat(),
        "group_by": "name",
        "min_pitches": 0,
        "min_results": 0,
        "min_pas": 0,
        "sort_col": "pitches",
        "sort_order": "desc",
        "hfGT": "".join(f"{g}|" for g in game_types),  # R| = regular season
    }
    if pitch_types:
        params["hfPT"] = "".join(f"{p}|" for p in pitch_types)
    if level == "MLB":
        url = MLB_URL
    elif level == "AAA":
        url = MINORS_URL
        params.update({"minors": "true", "hfLevel": "AAA|"})
    else:
        raise ValueError(f"Savant has no Statcast for level {level!r}")
    f = client.get(SOURCE, "summary", url, params, max_age=_max_age(end))
    return _rows(f.text())


def pitch_level(client: PoliteClient, level: str, day: date, game_types: tuple[str, ...] = ("R",),
                store: bool = True) -> list[dict]:
    """Every pitch of one day at 'MLB' or 'AAA'. Gated: raises PolicyError until policy.json allows it.
    game_types: Savant's season types (R regular season, PO postseason). store=False: see `pitch_level_csv`."""
    return _rows(pitch_level_csv(client, level, day, game_types, store).text())


def pitch_level_csv(client: PoliteClient, level: str, day: date, game_types: tuple[str, ...] = ("R",),
                    store: bool = True):
    """The raw answer (a `Fetched`) for one day's pitches. The bulk pull (`pitches.py`) passes store=False: it keeps
    the rows in its own Parquet files, so the CSV (about 3 MB a day) is not kept twice."""
    params = {
        "all": "true",
        "type": "details",
        "hfSea": f"{day.year}|",
        "game_date_gt": day.isoformat(),
        "game_date_lt": day.isoformat(),
        "hfGT": "".join(f"{g}|" for g in game_types),
    }
    url = MLB_URL
    if level == "AAA":
        url = MINORS_URL
        params.update({"minors": "true", "hfLevel": "AAA|"})
    elif level != "MLB":
        raise ValueError(f"Savant has no pitch-level Statcast for level {level!r}")
    return client.get(SOURCE, "pitch_level", url, params, max_age=_max_age(day), store=store)
