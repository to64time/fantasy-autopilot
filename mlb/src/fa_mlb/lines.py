"""Stats API season summaries -> one canonical line per player, level and season.

Keys follow `packages/ingest/src/mlb/lines.ts` (b_* batting, p_* pitching) plus the fielding keys the AAA league's
ruleset scores (f_a assists, f_ofa outfield assists, f_e errors, f_dp double plays, f_tp triple plays, f_pb passed
balls) and a few pitching keys the TS file leaves to "a source that has them" (p_hld holds, p_bs blown saves, p_ir
inherited runners, p_irs inherited runners stranded, p_pko pickoffs). Quality starts are in no Stats API summary:
`qs.py` models them.

Each level-season is four summary requests (hitting, pitching, fielding, catching) and one players request (birth
dates and positions): non-bulk, cached for good once the season is closed.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date

from . import statsapi
from .http import PoliteClient

OF_POS = {"LF", "CF", "RF", "OF"}
FIELD_POS = {"C", "1B", "2B", "3B", "SS", "LF", "CF", "RF", "OF"}

BAT_MAP = {
    "b_g": "gamesPlayed", "b_pa": "plateAppearances", "b_ab": "atBats", "b_h": "hits", "b_2b": "doubles",
    "b_3b": "triples", "b_hr": "homeRuns", "b_r": "runs", "b_rbi": "rbi", "b_sb": "stolenBases",
    "b_cs": "caughtStealing", "b_bb": "baseOnBalls", "b_ibb": "intentionalWalks", "b_so": "strikeOuts",
    "b_hbp": "hitByPitch", "b_sh": "sacBunts", "b_sf": "sacFlies", "b_gidp": "groundIntoDoublePlay",
}
PIT_MAP = {
    "p_g": "gamesPitched", "p_gs": "gamesStarted", "p_gf": "gamesFinished", "p_w": "wins", "p_l": "losses",
    "p_sv": "saves", "p_hld": "holds", "p_bs": "blownSaves", "p_cg": "completeGames", "p_sho": "shutouts",
    "p_outs": "outs", "p_bf": "battersFaced", "p_h": "hits", "p_r": "runs", "p_er": "earnedRuns", "p_hr": "homeRuns",
    "p_bb": "baseOnBalls", "p_ibb": "intentionalWalks", "p_so": "strikeOuts", "p_hbp": "hitBatsmen",
    "p_wp": "wildPitches", "p_bk": "balks", "p_pko": "pickoffs", "p_ir": "inheritedRunners",
}


@dataclass
class Person:
    mlbam_id: int
    name: str
    birth_date: date | None
    primary_pos: str | None  # MLB's primary position abbreviation: C, 1B, ..., P, TWP, DH, OF


@dataclass
class SeasonLine:
    mlbam_id: int
    season: int
    level: str  # "MLB" or "AAA"
    bat: dict[str, float] = field(default_factory=dict)
    pit: dict[str, float] = field(default_factory=dict)
    fld: dict[str, float] = field(default_factory=dict)
    pos_games: dict[str, int] = field(default_factory=dict)  # fielding games by position (LF/CF/RF kept apart)
    team: str | None = None

    @property
    def pa(self) -> float:
        return self.bat.get("b_pa", 0.0)

    @property
    def outs(self) -> float:
        return self.pit.get("p_outs", 0.0)


def _num(v) -> float:
    if v is None or v == "" or v == "-.--":
        return 0.0
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def season_age(birth: date | None, season: int) -> float | None:
    """Age on July 1 of the season (the usual baseball convention)."""
    if birth is None:
        return None
    ref = date(season, 7, 1)
    return ref.year - birth.year - ((ref.month, ref.day) < (birth.month, birth.day))


def _date(s: str | None) -> date | None:
    try:
        return date.fromisoformat(s[:10]) if s else None
    except ValueError:
        return None


def people(client: PoliteClient, sport_id: int, season: int) -> dict[int, Person]:
    out = {}
    for p in statsapi.players(client, sport_id, season):
        out[p["id"]] = Person(p["id"], p.get("fullName", ""), _date(p.get("birthDate")),
                              (p.get("primaryPosition") or {}).get("abbreviation"))
    return out


def affiliated(row: dict, sport_id: int) -> bool:
    """False for a Triple-A row from the Mexican League (league 125): MLB's Stats API files it under Triple-A (sportId
    11) through 2019 (2009-2017 and 2019; not 2018 or since 2021), though its players are not in MLB organizations."""
    lg = (row.get("league") or {}).get("id")
    return sport_id != 11 or lg is None or lg in statsapi.AAA_LEAGUES


def level_season(client: PoliteClient, sport_id: int, season: int,
                 affiliated_only: bool = False) -> dict[int, SeasonLine]:
    """Every player's line at one level in one season (a traded player's teams are combined by MLB).

    `affiliated_only` leaves out the Mexican League's rows that the Stats API files under Triple-A until 2019
    (`affiliated`). It is off by default so the studies already run on those seasons read what they read."""
    level = statsapi.LEVELS[sport_id]
    lines: dict[int, SeasonLine] = {}

    def keep(row: dict) -> bool:
        return not affiliated_only or affiliated(row, sport_id)

    def line(pid: int, row: dict) -> SeasonLine:
        if pid not in lines:
            lines[pid] = SeasonLine(pid, season, level, team=(row.get("team") or {}).get("abbreviation"))
        return lines[pid]

    for r in statsapi.season_stats(client, "hitting", sport_id, season):
        if not keep(r):
            continue
        st = r["stat"]
        b = {k: _num(st.get(v)) for k, v in BAT_MAP.items()}
        b["b_1b"] = b["b_h"] - b["b_2b"] - b["b_3b"] - b["b_hr"]
        line(r["player"]["id"], r).bat = b
    for r in statsapi.season_stats(client, "pitching", sport_id, season):
        if not keep(r):
            continue
        st = r["stat"]
        p = {k: _num(st.get(v)) for k, v in PIT_MAP.items()}
        p["p_irs"] = max(0.0, p["p_ir"] - _num(st.get("inheritedRunnersScored")))
        p["p_ip"] = p["p_outs"] / 3  # the ruleset scores innings; MLB's "inningsPitched" is outs written as 6.1, 6.2
        line(r["player"]["id"], r).pit = p
    for r in statsapi.season_stats(client, "fielding", sport_id, season):
        if not keep(r):
            continue
        pos = r["position"]["abbreviation"]
        st = r["stat"]
        ln = line(r["player"]["id"], r)
        ln.pos_games[pos] = ln.pos_games.get(pos, 0) + int(_num(st.get("games")))
        if pos not in FIELD_POS:
            continue  # pitchers' and DH rows score no fielding points for a hitter line
        f = ln.fld
        a = _num(st.get("assists"))
        f["f_a"] = f.get("f_a", 0.0) + a
        if pos in OF_POS:
            f["f_ofa"] = f.get("f_ofa", 0.0) + a
        f["f_e"] = f.get("f_e", 0.0) + _num(st.get("errors"))
        f["f_dp"] = f.get("f_dp", 0.0) + _num(st.get("doublePlays"))
        f["f_tp"] = f.get("f_tp", 0.0) + _num(st.get("triplePlays"))
        f["f_po"] = f.get("f_po", 0.0) + _num(st.get("putOuts"))
        f["f_inn"] = f.get("f_inn", 0.0) + _num(st.get("innings"))
    f = client.get(statsapi.SOURCE, "summary", f"{statsapi.BASE}/stats",
                   {"stats": "season", "group": "catching", "sportId": sport_id, "season": season,
                    "playerPool": "ALL", "limit": 10000},
                   max_age=statsapi._open(date(season, 11, 30)))
    data = f.json().get("stats") or []
    for r in (data[0]["splits"] if data else []):
        if not keep(r):
            continue
        line(r["player"]["id"], r).fld["f_pb"] = _num(r["stat"].get("passedBall"))
    return lines


def load(client: PoliteClient, seasons: list[int], sport_ids: tuple[int, ...] = (1, 11), affiliated_only: bool = False):
    """(lines[(season, level)][mlbam] , people) for the seasons and levels asked (`affiliated_only`: no Mexican
    League rows in Triple-A, see `level_season`)."""
    out: dict[tuple[int, str], dict[int, SeasonLine]] = {}
    ppl: dict[int, Person] = {}
    for s in seasons:
        for sid in sport_ids:
            out[(s, statsapi.LEVELS[sid])] = level_season(client, sid, s, affiliated_only)
            for pid, p in people(client, sid, s).items():
                if pid not in ppl or (p.birth_date and not ppl[pid].birth_date):
                    ppl[pid] = p
    return out, ppl


def by_player(lines: dict[tuple[int, str], dict[int, SeasonLine]]) -> dict[int, list[SeasonLine]]:
    out: dict[int, list[SeasonLine]] = defaultdict(list)
    for ls in lines.values():
        for pid, ln in ls.items():
            out[pid].append(ln)
    for v in out.values():
        v.sort(key=lambda x: (x.season, x.level))
    return out
