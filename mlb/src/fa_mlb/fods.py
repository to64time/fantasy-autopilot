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
import re
import os
import sys
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

from .crosswalk import Crosswalk, Person

ROSTERS_DIR = Path("/mnt/project-files/mlb-valuation")
ROSTERS_NAME = re.compile(r"^aaa-rosters-(\d{4}-\d{2}-\d{2})\.json$")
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


def newest_rosters(folder: Path | None = None) -> tuple[Path, date] | None:
    """The newest `aaa-rosters-<date>.json` in the folder and its date, or None with no such file."""
    found = []
    for p in (folder or ROSTERS_DIR).glob("aaa-rosters-*.json"):
        m = ROSTERS_NAME.match(p.name)
        if m:
            try:
                found.append((date.fromisoformat(m.group(1)), p))
            except ValueError:
                continue
    if not found:
        return None
    day, p = max(found)
    return p, day


def rosters_path(path: str | Path | None = None, folder: Path | None = None, today: date | None = None,
                 say=None) -> Path:
    """The rosters file a command reads: the path given, else FA_MLB_ROSTERS, else the newest read in the project's
    files. The default was one file's name written into the code, so every command kept pricing on the Dec 10 2026
    rosters whatever was read later (audit H-02). When the default is used, its date and age are printed (stderr)."""
    given = path or os.environ.get("FA_MLB_ROSTERS")
    if given:
        return Path(given)
    newest = newest_rosters(folder)
    if newest is None:
        raise FileNotFoundError(f"no aaa-rosters-<date>.json in {folder or ROSTERS_DIR}: pass --rosters or set "
                                "FA_MLB_ROSTERS")
    p, day = newest
    age = ((today or date.today()) - day).days
    (say or (lambda m: print(m, file=sys.stderr)))(
        f"rosters: {p.name}, read {day.isoformat()} ({age} day{'' if age == 1 else 's'} old)")
    return p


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
    """(exact key, nickname-folded key) for a name: '(SP)' style tags and middle initials dropped."""
    from .crosswalk import normalize_name
    n = normalize_name(re.sub(r"\(.*?\)", "", name))
    parts = n.split()
    if len(parts) > 2:
        parts = [parts[0]] + [p for p in parts[1:-1] if len(p) > 1] + [parts[-1]]
    n = " ".join(parts)
    if parts:
        parts[0] = NICKNAMES.get(parts[0], parts[0])
    return n, " ".join(parts)


def _tag(name: str) -> str | None:
    """FODS's disambiguation tag, 'Luis Garcia (2B)' -> '2B'."""
    m = re.search(r"\(([A-Z0-9]{1,3})\)", name)
    return m.group(1) if m else None


def _pos_ok(tag: str | None, p: Person) -> bool:
    if not tag or not p.position:
        return True
    if tag in ("SP", "RP", "P"):
        return p.is_pitcher or p.two_way
    return not p.is_pitcher or p.two_way  # a hitter's tag: positions move (Luis Garcia (2B) plays 1B now)


def _similar(a: str, b: str) -> bool:
    """Near-identical full names with the same surname start: one or two letters apart."""
    from difflib import SequenceMatcher
    if not a or not b or a.split()[-1][:3] != b.split()[-1][:3]:
        return False
    return SequenceMatcher(None, a, b).ratio() >= 0.85


def link_mlbam(players: list[FodsPlayer], people: list[Person]) -> Crosswalk:
    """Set each player's mlbam_id where a name match is unique; return the crosswalk with conflicts and misses.

    Candidates are people of the player's role (a pitcher on FODS matches pitchers, two-way players match both).
    Order: exact name within his MLB organization; exact name among everyone of his role; then the same two with
    first names folded (Jake = Jacob, Louie = Louis); a tag in the name ('Luis Garcia (2B)') must match the person's
    position. Last, a near-identical name in his organization whatever the role. The first step with exactly one
    candidate links; two or more is a conflict and stops; an id another FODS player already holds is a conflict too."""
    from .crosswalk import Edge
    cw = Crosswalk(edges=[], conflicts=[], unmatched=[])
    exact: dict[str, list[Person]] = {}
    folded: dict[str, list[Person]] = {}
    for p in people:
        e, f = _keys(p.full_name)
        exact.setdefault(e, []).append(p)
        folded.setdefault(f, []).append(p)
    from difflib import SequenceMatcher
    people_by_last: dict[str, list[Person]] = {}
    for p in people:
        k = _keys(p.full_name)[0]
        if k:
            people_by_last.setdefault(k.split()[-1][:3], []).append(p)
    by_org: dict[str, list[Person]] = {}
    for p in people:
        if p.org:
            by_org.setdefault(p.org, []).append(p)
    taken: dict[int, str] = {}
    for fp in players:
        e, f = _keys(fp.name)
        pitcher = fp.is_pitcher
        mixed = fp.is_hitter and any(x in PITCHER_POS for x in fp.positions)  # 'SS,RP': FODS lists both

        def role_ok(p: Person) -> bool:
            return mixed or p.two_way or p.is_pitcher == pitcher or (not pitcher and fp.is_hitter and not p.is_pitcher)
        steps = []
        ptag = _tag(fp.name)
        for table, key, tag in ((exact, e, "name"), (folded, f, "nickname")):
            cands = [p for p in table.get(key, []) if role_ok(p) and _pos_ok(ptag, p)]
            if fp.mlb_team:
                steps.append(([p for p in cands if p.org == fp.mlb_team], f"{tag}+org"))
            steps.append((cands, f"{tag}+role"))
        if fp.mlb_team:
            # Last: FODS's spelling or its position is off (Wyler for Wilyer, O'Neil for O'Neill, a pitcher listed
            # at 1B). Same organization, any role, a near-identical name, and only one such person.
            near = [p for p in by_org.get(fp.mlb_team, [])
                    if _similar(e, _keys(p.full_name)[0]) or _similar(f, _keys(p.full_name)[1])]
            steps.append((near, "fuzzy+org"))
        # A spelling FODS got one letter wrong, anywhere in the league (Wyler for Wilyer, after a trade).
        steps.append(([p for p in people_by_last.get(e.split()[-1][:3] if e else "", [])
                       if role_ok(p) and SequenceMatcher(None, e, _keys(p.full_name)[0]).ratio() >= 0.93],
                      "fuzzy+role"))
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
            if len(uniq) > 1 and (method.endswith("+org") or method.startswith("fuzzy")):
                continue  # two in one org: try nothing looser that could pick the wrong one
            if len(uniq) > 1 and fp.status in ("active_26", "40man_minors"):
                # On a 40-man roster: if only one of the namesakes has reached the majors, it is him.
                up = {pid: p for pid, p in uniq.items() if p.mlb_debut}
                if len(up) == 1 and fp.status == "active_26" or len(up) == 1 and fp.fpts_2026:
                    (pid, _), = up.items()
                    if pid not in taken:
                        cw.edges.append(Edge("fods", fp.fods_id, "both", pid, (method + "+debut",)))
                        taken[pid] = fp.fods_id
                        fp.mlbam_id = pid
                        done = True
                        break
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
