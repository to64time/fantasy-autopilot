"""Loaders for the id sources, and build_crosswalk(), which puts them together.

Sources: the Chadwick register (MLBAM <-> FanGraphs / Baseball Reference / Retrosheet), the SFBB player ID map
(adds Yahoo, ESPN, Fantrax, Rotowire, CBS, NFBC, Ottoneu), the Stats API's people lists (every player at every
level, the targets of name matches) and Fantrax's own player list (fantraxId with name, team, position, and for
about half of them a Rotowire id).
"""

from __future__ import annotations

import csv
import io
from datetime import timedelta

from . import statsapi
from .crosswalk import (FANTRAX_TEAM_ALIASES, Crosswalk, Link, Person, fantrax_role, match_by_name,
                        resolve_links)
from .http import PoliteClient

CHADWICK = "https://raw.githubusercontent.com/chadwickbureau/register/master/data/people-{}.csv"
SFBB = "https://www.smartfantasybaseball.com/PLAYERIDMAPCSV"
FANTRAX_IDS = "https://www.fantrax.com/fxea/general/getPlayerIds"

# SFBB column -> crosswalk source name
SFBB_IDS = {
    "IDFANGRAPHS": "fangraphs",
    "BREFID": "bbref",
    "RETROID": "retro",
    "YAHOOID": "yahoo",
    "ESPNID": "espn",
    "FANTRAXID": "fantrax",
    "ROTOWIREID": "rotowire",
    "CBSID": "cbs",
    "NFBCID": "nfbc",
    "OTTONEUID": "ottoneu",
}
CHADWICK_IDS = {"key_fangraphs": "fangraphs", "key_bbref": "bbref", "key_bbref_minors": "bbref_minors",
                "key_retro": "retro"}
STATSAPI_XREF = {"fangraphs": "fangraphs", "espn": "espn", "cbs": "cbs", "retrosheet": "retro"}


def _int(v) -> int | None:
    try:
        return int(str(v).strip().split(".")[0])
    except (TypeError, ValueError):
        return None


def chadwick_links(client: PoliteClient) -> list[Link]:
    out: list[Link] = []
    for h in "0123456789abcdef":
        f = client.get("chadwick_register", "file", CHADWICK.format(h), max_age=timedelta(days=7))
        for row in csv.DictReader(io.StringIO(f.text())):
            mlbam = _int(row.get("key_mlbam"))
            if not mlbam:
                continue
            for col, src in CHADWICK_IDS.items():
                v = (row.get(col) or "").strip()
                if v and v != "-1":
                    out.append(Link(src, v, mlbam, "chadwick"))
    return out


def sfbb_rows(client: PoliteClient) -> list[dict]:
    f = client.get("sfbb_idmap", "file", SFBB, max_age=timedelta(days=3))
    return list(csv.DictReader(io.StringIO(f.text())))


def sfbb_links(rows: list[dict], fantrax_roles: dict[str, str]) -> list[Link]:
    out: list[Link] = []
    for row in rows:
        mlbam = _int(row.get("MLBID"))
        if not mlbam:
            continue
        for col, src in SFBB_IDS.items():
            # SFBB wraps Fantrax ids in asterisks ("*01viz*") so spreadsheets keep them as text
            v = (row.get(col) or "").strip().strip("*")
            if not v or v in ("0", "-1", "#N/A"):
                continue
            role = fantrax_roles.get(v, "both") if src == "fantrax" else "both"
            out.append(Link(src, v, mlbam, "sfbb", role))
    return out


def fantrax_records(client: PoliteClient) -> list[dict]:
    f = client.get("fantrax_ids", "file", FANTRAX_IDS, {"sport": "MLB"}, max_age=timedelta(days=1))
    out = []
    for fid, p in f.json().items():
        pos = p.get("position") or ""
        if pos in ("Tm", "TmP", "TmH", "Default"):
            continue  # team entries, not players
        name, role = fantrax_role(p.get("name", ""))
        team = p.get("team")
        team = None if team in (None, "(N/A)", "") else FANTRAX_TEAM_ALIASES.get(team, team)
        out.append({"source_id": fid, "name": name, "role": role, "team": team, "position": pos,
                    "rotowire": str(p["rotowireId"]) if p.get("rotowireId") else None,
                    "sportradar": p.get("sportRadarId")})
    return out


def fantrax_via_rotowire(records: list[dict], sfbb: list[dict]) -> list[Link]:
    rw = {}
    for row in sfbb:
        mlbam, r = _int(row.get("MLBID")), (row.get("ROTOWIREID") or "").strip()
        if mlbam and r:
            rw[r] = mlbam
    return [Link("fantrax", r["source_id"], rw[r["rotowire"]], "rotowire(sfbb)", r["role"])
            for r in records if r["rotowire"] and r["rotowire"] in rw]


def stats_people(client: PoliteClient, seasons: list[int]) -> tuple[list[Person], list[tuple]]:
    """Everyone at any level in these seasons, with the parent club's abbreviation (latest season wins), and the
    rows for ref_player (id, name, birth date, bats, throws, position, two-way, MLB debut)."""
    sport_ids = tuple(statsapi.LEVELS)
    people: dict[int, Person] = {}
    ref: dict[int, tuple] = {}
    for season in sorted(seasons):
        tms = statsapi.teams(client, sport_ids, season)
        abbr = {t["id"]: t.get("abbreviation") for t in tms if t.get("sport", {}).get("id") == 1}
        org = {t["id"]: abbr.get(t.get("parentOrgId") or t["id"]) for t in tms}
        for sid in sport_ids:
            for p in statsapi.players(client, sid, season):
                pos = p.get("primaryPosition", {})
                team_id = (p.get("currentTeam") or {}).get("id")
                people[p["id"]] = Person(
                    mlbam_id=p["id"],
                    full_name=p.get("fullName", ""),
                    birth_date=p.get("birthDate"),
                    org=org.get(team_id),
                    is_pitcher=pos.get("code") == "1",
                    two_way=pos.get("abbreviation") == "TWP",
                    position=pos.get("abbreviation"),
                    mlb_debut=p.get("mlbDebutDate"),
                )
                ref[p["id"]] = (p["id"], p.get("fullName"), p.get("birthDate"),
                                (p.get("batSide") or {}).get("code"), (p.get("pitchHand") or {}).get("code"),
                                pos.get("abbreviation"), pos.get("abbreviation") == "TWP", p.get("mlbDebutDate"))
    return list(people.values()), list(ref.values())


def build_crosswalk(client: PoliteClient, seasons: list[int]) -> tuple[Crosswalk, dict, list[tuple]]:
    fx = fantrax_records(client)
    roles = {r["source_id"]: r["role"] for r in fx}
    sfbb = sfbb_rows(client)
    links = chadwick_links(client) + sfbb_links(sfbb, roles) + fantrax_via_rotowire(fx, sfbb)
    cw = resolve_links(links)
    people, ref_rows = stats_people(client, seasons)
    match_by_name(cw, "fantrax", fx, people)
    report = {
        "people": len(people),
        "fantrax_players": len(fx),
        **{f"coverage_{s}": cw.coverage(s) for s in ("fantrax", "fangraphs", "yahoo", "espn", "bbref")},
    }
    return cw, report, ref_rows
