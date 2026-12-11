"""The player id crosswalk: every source's id -> one MLBAM id (and a role), or a recorded conflict. Never a guess.

Why MLBAM is the key: it is the only id that covers every affiliated player at every level (a 19-year-old in
Single-A has one), it is Statcast's key, and the Stats API answers by it. FanGraphs' minor-league ids ("sa...")
change at debut, Baseball Reference keeps separate MLB and minors ids, and the fantasy platforms cover only who
their users can roster.

Grain: (source, source_id, role) -> mlbam_id. role is 'both' unless a platform splits one person in two (Fantrax
lists Shohei Ohtani three times: "Ohtani, Shohei", "Ohtani-H, Shohei" and "Ohtani-P, Shohei"; Yahoo splits him too).

Rules (the same as the Hawks crosswalk, CLAUDE.md `pnpm hawks:crosswalk`): direct id links first; when two links
disagree the id is a conflict and gets no edge; a name match is used only when it is unique within the team (or,
for a player with no team, unique among everyone with that name and position group); everything else is
reported unmatched. Each edge records how it was made.
"""

from __future__ import annotations

import re
import unicodedata
from collections import defaultdict
from dataclasses import dataclass, field

SUFFIXES = {"jr", "sr", "ii", "iii", "iv", "v"}

# Fantrax team codes that differ from the Stats API's abbreviations.
FANTRAX_TEAM_ALIASES = {"ARI": "AZ", "CHW": "CWS"}


def normalize_name(name: str) -> str:
    """'Encarnación-Strand Jr., Christian' -> 'christian encarnacion strand'. Accents, punctuation, hyphens and
    generational suffixes go; 'Last, First' is turned around."""
    if "," in name:
        last, first = name.split(",", 1)
        name = f"{first} {last}"
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    s = re.sub(r"[.'`]", "", s.lower())
    s = re.sub(r"[-_]", " ", s)
    parts = [p for p in s.split() if p not in SUFFIXES]
    return " ".join(parts)


def fantrax_role(name: str) -> tuple[str, str]:
    """('Ohtani-P, Shohei') -> ('Ohtani, Shohei', 'pitcher'). Hyphenated surnames are untouched."""
    m = re.match(r"^(.*)-(P|H),(.*)$", name)
    if m and len(m.group(1)) > 1:
        return f"{m.group(1)},{m.group(3)}", "pitcher" if m.group(2) == "P" else "hitter"
    return name, "both"


def is_pitcher_pos(pos: str | None) -> bool:
    return (pos or "").upper() in {"P", "SP", "RP", "1", "TWP"}


@dataclass(frozen=True)
class Link:
    source: str
    source_id: str
    mlbam_id: int
    method: str
    role: str = "both"


@dataclass
class Person:
    """A Stats API person, the target side of every name match."""

    mlbam_id: int
    full_name: str
    birth_date: str | None
    org: str | None  # parent MLB club abbreviation (a minor leaguer's org), None if unaffiliated
    is_pitcher: bool
    two_way: bool = False
    position: str | None = None  # primary position abbreviation (2B, SP, TWP...), when known
    mlb_debut: str | None = None


@dataclass
class Edge:
    source: str
    source_id: str
    role: str
    mlbam_id: int
    methods: tuple[str, ...]


@dataclass
class Crosswalk:
    edges: list[Edge] = field(default_factory=list)
    conflicts: list[dict] = field(default_factory=list)
    unmatched: list[dict] = field(default_factory=list)

    def lookup(self, source: str, source_id: str, role: str = "both") -> int | None:
        for e in self.edges:
            if e.source == source and e.source_id == source_id and e.role == role:
                return e.mlbam_id
        return None

    def coverage(self, source: str) -> dict:
        n_edges = sum(1 for e in self.edges if e.source == source)
        by_method: dict[str, int] = defaultdict(int)
        for e in self.edges:
            if e.source == source:
                by_method["+".join(e.methods)] += 1
        return {
            "mapped": n_edges,
            "conflicts": sum(1 for c in self.conflicts if c["source"] == source),
            "unmatched": sum(1 for u in self.unmatched if u["source"] == source),
            "by_method": dict(sorted(by_method.items(), key=lambda kv: -kv[1])),
        }


def resolve_links(links: list[Link]) -> Crosswalk:
    """Group direct links by (source, source_id, role): one MLBAM id -> an edge; several -> a conflict."""
    groups: dict[tuple[str, str, str], dict[int, set[str]]] = defaultdict(lambda: defaultdict(set))
    for ln in links:
        if not ln.source_id or ln.mlbam_id <= 0:
            continue
        groups[(ln.source, ln.source_id, ln.role)][ln.mlbam_id].add(ln.method)
    cw = Crosswalk()
    for (source, sid, role), cands in groups.items():
        if len(cands) == 1:
            (mlbam, methods), = cands.items()
            cw.edges.append(Edge(source, sid, role, mlbam, tuple(sorted(methods))))
        else:
            cw.conflicts.append({"source": source, "source_id": sid, "role": role,
                                 "candidates": {m: sorted(v) for m, v in cands.items()},
                                 "reason": "id sources disagree"})
    _flag_many_to_one(cw)
    return cw


# Sources that legitimately give one person several ids: FanGraphs keeps a prospect's "sa..." id after it assigns
# his numeric id at debut, and both stay in use.
MANY_IDS_OK = {"fangraphs"}


def _flag_many_to_one(cw: Crosswalk) -> None:
    """Two different ids of one source pointing at the same person and role is a data error: drop both edges."""
    seen: dict[tuple[str, str, int], list[Edge]] = defaultdict(list)
    for e in cw.edges:
        if e.source not in MANY_IDS_OK:
            seen[(e.source, e.role, e.mlbam_id)].append(e)
    bad = {id(e) for group in seen.values() if len(group) > 1 for e in group}
    if not bad:
        return
    for group in seen.values():
        if len(group) > 1:
            cw.conflicts.append({"source": group[0].source, "source_id": ",".join(e.source_id for e in group),
                                 "role": group[0].role, "candidates": {group[0].mlbam_id: ["many ids"]},
                                 "reason": "several ids of one source map to the same person"})
    cw.edges = [e for e in cw.edges if id(e) not in bad]


def match_by_name(
    cw: Crosswalk,
    source: str,
    records: list[dict],
    people: list[Person],
) -> None:
    """Name-match the records cw has no edge for. Each record: source_id, name, team (MLB abbreviation or None),
    position, role. Unique within the org first; with no org, unique among all people of the position group."""
    mapped = {(e.source_id, e.role) for e in cw.edges if e.source == source}
    conflicted = {(c["source_id"], c.get("role", "both")) for c in cw.conflicts if c["source"] == source}
    by_name: dict[str, list[Person]] = defaultdict(list)
    for p in people:
        by_name[normalize_name(p.full_name)].append(p)
    taken = {(e.mlbam_id, e.role) for e in cw.edges if e.source == source}
    for r in records:
        key = (r["source_id"], r["role"])
        if key in mapped or key in conflicted:
            continue
        cands = by_name.get(normalize_name(r["name"]), [])
        pitcher = r["role"] == "pitcher" or (r["role"] == "both" and is_pitcher_pos(r.get("position")))
        if r["role"] == "both":
            cands = [p for p in cands if p.is_pitcher == pitcher or p.two_way]
        team = r.get("team")
        if team:
            in_org = [p for p in cands if p.org == team]
            method = "name+org"
            pool = in_org
        else:
            method = "name+pos(no team)"
            pool = cands
        uniq = {p.mlbam_id: p for p in pool}
        if len(uniq) == 1:
            (pid, _), = uniq.items()
            if (pid, r["role"]) in taken:
                cw.conflicts.append({"source": source, "source_id": r["source_id"], "role": r["role"],
                                     "candidates": {pid: [method]},
                                     "reason": "name match lands on a person another id already holds"})
                continue
            cw.edges.append(Edge(source, r["source_id"], r["role"], pid, (method,)))
            taken.add((pid, r["role"]))
        elif len(uniq) > 1:
            cw.conflicts.append({"source": source, "source_id": r["source_id"], "role": r["role"],
                                 "candidates": {pid: [method] for pid in uniq},
                                 "reason": f"{len(uniq)} people share the name"})
        else:
            cw.unmatched.append({"source": source, "source_id": r["source_id"], "role": r["role"],
                                 "name": r["name"], "team": team, "position": r.get("position")})
