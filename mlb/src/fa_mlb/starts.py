"""Every MLB start with its exact line and its context: the table the pitching matchup study and the in-season
pitching planner are built on (docs/BASEBALL-PITCHING.md, studies/PREREG-pitching-matchups-v1.md).

Three sources, joined by pitcher and day:
- MLB's day lines (Stats API `byDateRange` for one day, every pitcher; the "backfill" kind Kyle's data card of
  Dec 10 2026 allowed): the exact line of each start (outs, strikeouts, earned runs, home runs, walks, hit batters,
  wild pitches, balks, complete games, shutouts), so a start's FODS points are exact, quality start included;
- the season's games (one schedule request a season): each game's day, teams, venue and announced probables;
- the pitch-level store (`/mnt/project-files/mlb-pitches`, docs/MLB-PITCHES.md): who threw the game's first pitch
  for each side (the starter), his hand, and every plate appearance, from which the opponents' offense and the
  parks are measured as of each day (`matchups.py`).

The day lines are kept in the project's private files (`/mnt/project-files/mlb-pitching/day-lines/`), never in git:
a later session reads them back instead of asking MLB again.
"""

from __future__ import annotations

import os
from datetime import date, timedelta
from pathlib import Path
from typing import Callable, Iterable

import pyarrow as pa
import pyarrow.parquet as pq

from . import statsapi
from .http import PoliteClient

SOURCE = "mlb_statsapi"

# The day line's fields: everything a start scores on FODS (docs/BASEBALL-PITCHING.md), and the relievers' lines too.
DAY_FIELDS = ("stats,splits,stat,gamesStarted,gamesPlayed,outs,hits,earnedRuns,runs,homeRuns,baseOnBalls,"
              "intentionalWalks,hitBatsmen,strikeOuts,wildPitches,balks,pickoffs,completeGames,shutouts,saves,holds,"
              "blownSaves,inheritedRunners,inheritedRunnersScored,battersFaced,player,id,team")

LINE_COLUMNS = {
    "gs": "gamesStarted", "g": "gamesPlayed", "outs": "outs", "h": "hits", "er": "earnedRuns", "r": "runs",
    "hr": "homeRuns", "bb": "baseOnBalls", "ibb": "intentionalWalks", "hbp": "hitBatsmen", "so": "strikeOuts",
    "wp": "wildPitches", "bk": "balks", "pk": "pickoffs", "cg": "completeGames", "sho": "shutouts", "sv": "saves",
    "hld": "holds", "bs": "blownSaves", "ir": "inheritedRunners", "irs_scored": "inheritedRunnersScored",
    "bf": "battersFaced",
}

LINE_SCHEMA = pa.schema([("date", pa.date32()), ("pitcher", pa.int64()), ("team_id", pa.int64())]
                        + [(k, pa.int32()) for k in LINE_COLUMNS])

GAME_FIELDS = ("dates,date,games,gamePk,gameType,officialDate,doubleHeader,gameNumber,status,abstractGameState,"
               "detailedState,teams,away,home,team,id,probablePitcher,venue")


def store_dir() -> Path:
    env = os.environ.get("FA_MLB_PITCHING_STORE")
    return Path(env) if env else Path("/mnt/project-files/mlb-pitching")


def _open(day: date) -> timedelta | None:
    return None if day < date.today() - timedelta(days=3) else timedelta(hours=6)


def day_lines(client: PoliteClient, day: date, sport_id: int = 1) -> list[dict]:
    """Every pitcher's regular-season line for one day (a doubleheader's two games summed: a starter starts one)."""
    f = client.get(
        SOURCE, "backfill", f"{statsapi.BASE}/stats",
        {"stats": "byDateRange", "group": "pitching", "sportId": sport_id, "startDate": day.isoformat(),
         "endDate": day.isoformat(), "gameType": "R", "playerPool": "ALL", "limit": 10000, "fields": DAY_FIELDS},
        max_age=_open(day),
    )
    data = f.json().get("stats") or []
    out = []
    for s in (data[0].get("splits") or []) if data else []:
        st, pl, tm = s.get("stat") or {}, s.get("player") or {}, s.get("team") or {}
        if not pl.get("id"):
            continue
        row = {"date": day, "pitcher": int(pl["id"]), "team_id": int(tm.get("id") or 0)}
        for k, src in LINE_COLUMNS.items():
            row[k] = int(st.get(src) or 0)
        out.append(row)
    return out


def season_games(client: PoliteClient, season: int, sport_id: int = 1) -> list[dict]:
    """The season's regular-season games: day, teams, venue, state and the announced probables (one request)."""
    f = client.get(
        SOURCE, "summary", f"{statsapi.BASE}/schedule",
        {"sportId": sport_id, "season": season, "gameType": "R", "hydrate": "probablePitcher", "fields": GAME_FIELDS},
        max_age=statsapi._open(date(season, 11, 30)),
    )
    out: list[dict] = []
    for d in f.json().get("dates", []):
        for g in d.get("games", []):
            st = g.get("status") or {}
            t = g.get("teams") or {}
            away, home = t.get("away") or {}, t.get("home") or {}
            out.append({
                "game_pk": int(g["gamePk"]),
                "date": g.get("officialDate") or d["date"],
                "played_on": d["date"],
                "state": st.get("abstractGameState"),
                "detail": st.get("detailedState"),
                "double_header": g.get("doubleHeader") or "N",
                "game_number": int(g.get("gameNumber") or 1),
                "away_id": int((away.get("team") or {}).get("id") or 0),
                "home_id": int((home.get("team") or {}).get("id") or 0),
                "venue_id": int((g.get("venue") or {}).get("id") or 0),
                "away_probable": int((away.get("probablePitcher") or {}).get("id") or 0),
                "home_probable": int((home.get("probablePitcher") or {}).get("id") or 0),
            })
    return out


def final_game_days(games: Iterable[dict], today: date) -> list[date]:
    """Days with a regular-season game that finished (a suspended game counts on the day it ended), before today."""
    days = {date.fromisoformat(g["played_on"]) for g in games
            if g["state"] == "Final" and not str(g["detail"] or "").startswith("Postponed")}
    return sorted(d for d in days if d < today)


def lines_path(season: int, store: Path | None = None) -> Path:
    return (store or store_dir()) / "day-lines" / f"season={season}.parquet"


def games_path(season: int, store: Path | None = None) -> Path:
    return (store or store_dir()) / "games" / f"season={season}.parquet"


def pull_lines(client: PoliteClient, seasons: Iterable[int], store: Path | None = None,
               log: Callable[[str], None] = print, today: date | None = None) -> dict[int, int]:
    """The day lines and the games of each season into the store (a season already there whole is skipped)."""
    today = today or date.today()
    done: dict[int, int] = {}
    for season in seasons:
        games = season_games(client, season)
        gp = games_path(season, store)
        gp.parent.mkdir(parents=True, exist_ok=True)
        tmp = gp.with_suffix(".tmp")
        pq.write_table(pa.Table.from_pylist(games), tmp)
        tmp.replace(gp)
        days = final_game_days(games, today)
        lp = lines_path(season, store)
        if lp.exists():
            have = set(pq.read_table(lp, columns=["date"]).column("date").to_pylist())
            if set(days) <= have:
                log(f"{season}: {len(days)} days already in the store")
                done[season] = len(days)
                continue
        rows: list[dict] = []
        for i, d in enumerate(days):
            rows.extend(day_lines(client, d))
            if (i + 1) % 25 == 0:
                log(f"{season}: {i + 1}/{len(days)} days, {len(rows)} lines")
        lp.parent.mkdir(parents=True, exist_ok=True)
        tmp = lp.with_suffix(".tmp")
        pq.write_table(pa.Table.from_pylist(rows, schema=LINE_SCHEMA), tmp)
        tmp.replace(lp)
        log(f"{season}: {len(days)} days, {len(rows)} lines -> {lp}")
        done[season] = len(days)
    return done


def load_lines(seasons: Iterable[int], store: Path | None = None) -> pa.Table:
    return pa.concat_tables([pq.read_table(lines_path(s, store)) for s in seasons])


def load_games(seasons: Iterable[int], store: Path | None = None) -> pa.Table:
    return pa.concat_tables([pq.read_table(games_path(s, store)) for s in seasons], promote_options="default")
