"""The AAA league's rosters and contracts as FODS shows them, joined to MLBAM ids.

The file is the roster read of the thread "Get ready for the baseball league" (every AAA team's
`/baseball/roster/<team_id>` page in Kyle's signed-in session, GET only): `aaa-rosters-<date>.json` in
`/mnt/project-files/mlb-valuation/`. League data, so it stays out of git; pass its path (or set FA_MLB_ROSTERS).

FODS ids are joined to MLBAM ids by name: unique within the player's MLB organization first, then unique among all
players of his role (pitcher or hitter). Two people of one name with no organization to split them stay unmatched,
never guessed (FODS has two Max Muncys).
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from pathlib import Path

from .crosswalk import Crosswalk, Person

DEFAULT_ROSTERS = Path("/mnt/project-files/mlb-valuation/aaa-rosters-2026-12-10.json")
GWINNETT = "Gwinnett Stripers"

# FODS's club codes -> the Stats API's abbreviations.
TEAM_ALIASES = {"OAK": "ATH", "CHW": "CWS", "WAS": "WSH", "SFG": "SF", "SDP": "SD", "ARZ": "AZ", "ARI": "AZ",
                "TBR": "TB", "KCR": "KC", "CHA": "CWS", "CHN": "CHC"}
NO_TEAM = {"", "(N/A)", "FA", None}
PITCHER_POS = {"SP", "RP", "P"}


@dataclass
class FodsPlayer:
    fods_id: str
    name: str
    team: str  # fantasy team
    positions: list[str]
    mlb_team: str | None
    fpts_2026: float | None
    status: str  # active_26 | 40man_minors | minors_non40
    contract: dict[int, float | str]
    options: str | None = None
    milb: bool = False
    mlbam_id: int | None = None
    raw: dict = field(default_factory=dict, repr=False)

    @property
    def is_pitcher(self) -> bool:
        return bool(self.positions) and all(p in PITCHER_POS for p in self.positions)

    @property
    def is_hitter(self) -> bool:
        return any(p not in PITCHER_POS for p in self.positions)

    def salary(self, year: int) -> float | None:
        v = self.contract.get(year)
        return float(v) if isinstance(v, (int, float)) else None

    def token(self, year: int) -> str | None:
        v = self.contract.get(year)
        return v if isinstance(v, str) else None


def rosters_path(path: str | Path | None = None) -> Path:
    return Path(path or os.environ.get("FA_MLB_ROSTERS") or DEFAULT_ROSTERS)


def load_rosters(path: str | Path | None = None) -> tuple[list[FodsPlayer], list[dict], dict]:
    d = json.loads(rosters_path(path).read_text())
    players = []
    for p in d["players"]:
        team = (p.get("mlb_team") or "").strip()
        team = None if team in NO_TEAM else TEAM_ALIASES.get(team, team)
        contract = {}
        for y, v in (p.get("contract") or {}).items():
            contract[int(y)] = float(v) if isinstance(v, (int, float)) else str(v).replace(" ", "")
        players.append(FodsPlayer(
            fods_id=p["fods_player_id"], name=p["name"], team=p["team"], positions=list(p.get("positions") or []),
            mlb_team=team, fpts_2026=p.get("fpts_2026"), status=p.get("roster_status", ""), contract=contract,
            options=p.get("options"), milb=bool(p.get("milb_badge")), raw=p))
    return players, d["teams"], d["meta"]


NICKNAMES = {
    "jake": "jacob", "nate": "nathaniel", "louie": "louis", "leo": "leonardo", "mike": "michael", "matt": "matthew",
    "chris": "christopher", "josh": "joshua", "zach": "zachary", "zack": "zachary", "nick": "nicholas",
    "alex": "alexander", "tom": "thomas", "tommy": "thomas", "will": "william", "dan": "daniel", "danny": "daniel",
    "sam": "samuel", "sammy": "samuel", "ben": "benjamin", "joe": "joseph", "joey": "joseph", "tony": "anthony",
    "andy": "andrew", "drew": "andrew", "jon": "jonathan", "rob": "robert", "bobby": "robert", "bob": "robert",
    "cam": "cameron", "ken": "kenneth", "kenny": "kenneth", "steve": "steven", "greg": "gregory", "jeff": "jeffrey",
    "pete": "peter", "dave": "david", "ed": "edward", "eddie": "edward", "jimmy": "james", "jim": "james",
    "johnny": "john", "jt": "jt", "cj": "cj", "abe": "abraham", "gabe": "gabriel", "manny": "manuel",
}


def _keys(name: str) -> tuple[str, str]:
    """(exact key, nickname-folded key) for a name: '(SP)' style tags dropped."""
    import re

    from .crosswalk import normalize_name
    n = normalize_name(re.sub(r"\(.*?\)", "", name))
    parts = n.split()
    if parts:
        parts[0] = NICKNAMES.get(parts[0], parts[0])
    return n, " ".join(parts)


def link_mlbam(players: list[FodsPlayer], people: list[Person]) -> Crosswalk:
    """Set each player's mlbam_id where a name match is unique; return the crosswalk with conflicts and misses.

    Candidates are people of the player's role (a pitcher on FODS matches pitchers, two-way players match both).
    Order: exact name within his MLB organization; exact name among everyone of his role; then the same two with
    first names folded (Jake = Jacob, Louie = Louis). The first step with exactly one candidate links; two or more
    is a conflict and stops; an id another FODS player already holds is a conflict too."""
    from .crosswalk import Edge
    cw = Crosswalk(edges=[], conflicts=[], unmatched=[])
    exact: dict[str, list[Person]] = {}
    folded: dict[str, list[Person]] = {}
    for p in people:
        e, f = _keys(p.full_name)
        exact.setdefault(e, []).append(p)
        folded.setdefault(f, []).append(p)
    taken: dict[int, str] = {}
    for fp in players:
        e, f = _keys(fp.name)
        pitcher = fp.is_pitcher
        def role_ok(p: Person) -> bool:
            return p.two_way or p.is_pitcher == pitcher or (not pitcher and fp.is_hitter and not p.is_pitcher)
        steps = []
        for table, key, tag in ((exact, e, "name"), (folded, f, "nickname")):
            cands = [p for p in table.get(key, []) if role_ok(p)]
            if fp.mlb_team:
                steps.append(([p for p in cands if p.org == fp.mlb_team], f"{tag}+org"))
            steps.append((cands, f"{tag}+role"))
        done = False
        for cands, method in steps:
            uniq = {p.mlbam_id: p for p in cands}
            if len(uniq) == 1:
                (pid, _), = uniq.items()
                if pid in taken:
                    cw.conflicts.append({"source": "fods", "source_id": fp.fods_id, "name": fp.name,
                                         "candidates": {pid: [method]},
                                         "reason": f"already linked to FODS player {taken[pid][:8]}"})
                else:
                    cw.edges.append(Edge("fods", fp.fods_id, "both", pid, (method,)))
                    taken[pid] = fp.fods_id
                    fp.mlbam_id = pid
                done = True
                break
            if len(uniq) > 1 and method.endswith("+org"):
                continue  # two in one org: try nothing looser that could pick the wrong one
            if len(uniq) > 1:
                cw.conflicts.append({"source": "fods", "source_id": fp.fods_id, "name": fp.name,
                                     "candidates": {pid: [method] for pid in uniq},
                                     "reason": f"{len(uniq)} people share the name"})
                done = True
                break
        if not done:
            cw.unmatched.append({"source": "fods", "source_id": fp.fods_id, "name": fp.name, "team": fp.mlb_team,
                                 "position": ",".join(fp.positions)})
    return cw
