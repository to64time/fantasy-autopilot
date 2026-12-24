"""MLB Stats API (statsapi.mlb.com): MLB and every minor level from one undocumented, free, fast API.

Each function names its request kind for the policy gate: "summary" (one request returns a whole level for a season
or a date range), "daily" (today's schedule, lineups, rosters, transactions), "backfill" (game-by-game history,
gated). Closed historical windows are cached forever; anything that can still change gets a max_age.
"""

from __future__ import annotations

from datetime import date, timedelta
from typing import Iterator

from .http import PoliteClient, window

BASE = "https://statsapi.mlb.com/api/v1"

# sportId -> level. 1 MLB, 11 Triple-A, 12 Double-A, 13 High-A, 14 Single-A, 16 Rookie.
LEVELS = {1: "MLB", 11: "AAA", 12: "AA", 13: "A+", 14: "A", 16: "ROK"}
# Triple-A leagues (leagueId): the PCL plays in more hitter-friendly, higher-altitude parks than the IL.
AAA_LEAGUES = {112: "PCL", 117: "IL"}

SOURCE = "mlb_statsapi"


def _open(window_end: date) -> dict:
    """The cache arguments for a window: 6 hours while it is open or settling, forever once it is more than 3 days
    closed (late scoring changes settle by then), and then only a copy fetched after that counts (`http.window`)."""
    return window(window_end)


def season_stats(client: PoliteClient, group: str, sport_id: int, season: int) -> list[dict]:
    """One row per player for a level's season (a traded player's row is combined; `team` is his last team)."""
    f = client.get(
        SOURCE,
        "summary",
        f"{BASE}/stats",
        {"stats": "season", "group": group, "sportId": sport_id, "season": season, "playerPool": "ALL",
         "limit": 10000},
        **_open(date(season, 11, 30)),
    )
    return f.json()["stats"][0]["splits"]


def date_range_stats(client: PoliteClient, group: str, sport_id: int, start: date, end: date,
                     game_type: str | None = None) -> list[dict]:
    """One row per player for games from start through end: the point-in-time summary for an as-of date (a traded
    player's teams combined). `game_type` "R" keeps the regular season only. Hitting and pitching only: MLB has no
    by-date fielding rows (an empty answer, checked Dec 23 2026)."""
    params = {"stats": "byDateRange", "group": group, "sportId": sport_id, "startDate": start.isoformat(),
              "endDate": end.isoformat(), "playerPool": "ALL", "limit": 10000}
    if game_type:
        params["gameType"] = game_type
    f = client.get(SOURCE, "summary", f"{BASE}/stats", params, **_open(end))
    data = f.json().get("stats") or []
    return data[0]["splits"] if data else []


def day_stats(client: PoliteClient, group: str, sport_id: int, day: date) -> list[dict]:
    """Every player's regular-season line for one day: per-game numbers (a doubleheader is the two games summed).
    A bulk kind under MLBAM's wording ("backfill"), allowed by Kyle's data card of Dec 10 2026 (policy.json)."""
    f = client.get(
        SOURCE,
        "backfill",
        f"{BASE}/stats",
        {"stats": "byDateRange", "group": group, "sportId": sport_id, "startDate": day.isoformat(),
         "endDate": day.isoformat(), "gameType": "R", "playerPool": "ALL", "limit": 10000},
        **_open(day),
    )
    data = f.json().get("stats") or []
    return data[0]["splits"] if data else []


def players(client: PoliteClient, sport_id: int, season: int) -> list[dict]:
    """Everyone who appeared at a level in a season: id, name, birth date, bats/throws, position, debut date."""
    f = client.get(SOURCE, "summary", f"{BASE}/sports/{sport_id}/players", {"season": season},
                   **_open(date(season, 11, 30)))
    return f.json()["people"]


def draft(client: PoliteClient, year: int) -> list[dict]:
    """Every pick of a year's Rule 4 draft: pickNumber, pickRound, person (id, birth date, position), school (with its
    class from about 2015 on), Pipeline rank, slot value and signing bonus once signed. One request a year."""
    f = client.get(SOURCE, "summary", f"{BASE}/draft/{year}", {}, **_open(date(year, 11, 30)))
    return [p for r in (f.json().get("drafts") or {}).get("rounds", []) for p in r.get("picks", [])]


def teams(client: PoliteClient, sport_ids: tuple[int, ...], season: int) -> list[dict]:
    f = client.get(SOURCE, "summary", f"{BASE}/teams",
                   {"sportIds": ",".join(map(str, sport_ids)), "season": season},
                   **_open(date(season, 11, 30)))
    return f.json()["teams"]


def people_xref(client: PoliteClient, ids: list[int]) -> list[dict]:
    """People with their cross-reference ids (FanGraphs, ESPN, CBS, Retrosheet, Lahman, BIS), 100 per request."""
    out: list[dict] = []
    for i in range(0, len(ids), 100):
        chunk = ids[i : i + 100]
        f = client.get(SOURCE, "summary", f"{BASE}/people",
                       {"personIds": ",".join(map(str, chunk)), "hydrate": "xrefId"}, max_age=timedelta(days=30))
        out.extend(f.json()["people"])
    return out


def _months(start: date, end: date) -> Iterator[tuple[date, date]]:
    cur = start
    while cur <= end:
        nxt = min(end, (cur.replace(day=1) + timedelta(days=32)).replace(day=1) - timedelta(days=1))
        yield cur, nxt
        cur = nxt + timedelta(days=1)


def transactions(client: PoliteClient, start: date, end: date, sport_id: int | None = None) -> list[dict]:
    """Every transaction (IL moves, options, recalls, selections, DFAs, trades, signings) in a date range, a month
    per request. One season of MLB + affiliates is about 7 requests: a summary, not a backfill."""
    out: list[dict] = []
    for a, b in _months(start, end):
        params = {"startDate": a.isoformat(), "endDate": b.isoformat()}
        if sport_id is not None:
            params["sportId"] = sport_id
        f = client.get(SOURCE, "summary", f"{BASE}/transactions", params, **_open(b))
        out.extend(f.json().get("transactions", []))
    return out


def roster(client: PoliteClient, team_id: int, roster_type: str, on: date) -> list[dict]:
    """A team's roster as it stood on a date: 'active' (26-man), '40Man' (with IL codes D10/D15/D60), 'fullRoster'.
    The Stats API answers for past dates too, which is what lets a backtest see the roster as it was."""
    f = client.get(SOURCE, "daily", f"{BASE}/teams/{team_id}/roster",
                   {"rosterType": roster_type, "date": on.isoformat()}, **_open(on))
    return f.json().get("roster", [])


def schedule(client: PoliteClient, on: date, sport_id: int = 1) -> list[dict]:
    """A day's games with probable pitchers and posted lineups (empty until each team posts, ~3-4 h before)."""
    f = client.get(SOURCE, "daily", f"{BASE}/schedule",
                   {"sportId": sport_id, "date": on.isoformat(),
                    "hydrate": "probablePitcher,lineups,venue,weather"},
                   **(_open(on) if on < date.today() else {"max_age": timedelta(minutes=20)}))
    games: list[dict] = []
    for d in f.json().get("dates", []):
        games.extend(d.get("games", []))
    return games


def season_schedule(client: PoliteClient, sport_id: int, season: int,
                    game_types: tuple[str, ...] = ("R",)) -> list[dict]:
    """Every game of a level's season, one request: gamePk, gameType, the date each was played (`date`, the
    schedule's grouping, so a resumed game shows on the day it finished too) and its state. The pitch pull reads this
    to know which days have games, so it never asks Savant for an off day."""
    f = client.get(SOURCE, "summary", f"{BASE}/schedule",
                   {"sportId": sport_id, "season": season, "gameType": ",".join(game_types),
                    "fields": "dates,date,games,gamePk,gameType,status,abstractGameState,detailedState"},
                   **_open(date(season, 11, 30)))
    out: list[dict] = []
    for d in f.json().get("dates", []):
        for g in d.get("games", []):
            st = g.get("status") or {}
            out.append({"game_pk": g["gamePk"], "game_type": g.get("gameType"), "date": d["date"],
                        "state": st.get("abstractGameState"), "detail": st.get("detailedState")})
    return out
