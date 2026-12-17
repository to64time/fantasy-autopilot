"""Points under a league's ruleset, read from the same JSON the TypeScript side scores with.

The ruleset (`leagues/<league>/ruleset.v*.json`) is the one source of the rules; `@fa/scoring` is the authority.
This is the same sum (each rule's stat times its points, for every rule whose `appliesTo` covers the player), so a
projection can be scored here without a round trip to Node. `fixtures/mlb/scoring-golden.json` holds lines scored
by `@fa/scoring`; a test on each side checks it, so the two cannot drift apart silently.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]


@dataclass(frozen=True)
class Rule:
    id: str
    stat: str
    points: float
    applies_to: tuple[str, ...]


@dataclass(frozen=True)
class Ruleset:
    league_id: str
    version: int
    status: str
    decimals: int
    rules: tuple[Rule, ...]
    raw: dict

    def weights(self, position: str = "*") -> dict[str, float]:
        """stat -> points for a player at `position` (summed if two rules score one stat)."""
        out: dict[str, float] = {}
        for r in self.rules:
            if "*" in r.applies_to or position in r.applies_to:
                out[r.stat] = out.get(r.stat, 0.0) + r.points
        return out

    def score(self, stats: dict[str, float], position: str = "*") -> float:
        w = self.weights(position)
        return sum(v * w[k] for k, v in stats.items() if k in w and v)

    def breakdown(self, stats: dict[str, float], position: str = "*") -> dict[str, float]:
        return {r.id: stats.get(r.stat, 0.0) * r.points for r in self.rules
                if ("*" in r.applies_to or position in r.applies_to) and stats.get(r.stat)}


def load_ruleset(path: str | Path | None = None, league: str = "baseball") -> Ruleset:
    if path:
        p = Path(path)
    else:
        # The TypeScript side reads ruleset.v1.json by path as well (packages/rules/src/load.ts). When a later
        # version is added the two languages must move together, so this stops instead of scoring on v1 unseen.
        folder = REPO / "leagues" / league
        p = folder / "ruleset.v1.json"
        newer = sorted(f.name for f in folder.glob("ruleset.v*.json") if f.name != p.name)
        if newer:
            raise ValueError(f"{folder}: {', '.join(newer)} exists beside ruleset.v1.json; the Python scorer reads "
                             "v1 only. Pass the path of the version in force, and move both languages together.")
    raw = json.loads(p.read_text())
    sc = raw["scoring"]
    if sc.get("kind") != "points":
        raise ValueError(f"{p}: only points scoring is valued here (got {sc.get('kind')})")
    if sc.get("brackets") or sc.get("bonuses"):
        raise ValueError(f"{p}: brackets and bonuses are not supported by the Python scorer yet")
    rules = tuple(Rule(r["id"], r["stat"], float(r["points"]), tuple(r.get("appliesTo", ["*"]))) for r in sc["rules"])
    return Ruleset(raw.get("leagueId", league), int(raw.get("version", 1)), raw.get("status", ""),
                   int(sc.get("decimals", 2)), rules, raw)


# The stats a hitter's line scores and a pitcher's line scores (a two-way player gets both).
def hitter_stats(rs: Ruleset) -> list[str]:
    return [r.stat for r in rs.rules if r.stat.startswith(("b_", "f_"))]


def pitcher_stats(rs: Ruleset) -> list[str]:
    return [r.stat for r in rs.rules if r.stat.startswith("p_")]


# How FODS's own 2026 totals behave (studies/fods_points_check.py, Dec 10 2026): batting and errors as written, but
# no points for assists, double plays or triple plays turned, and an intentional walk worth 0.5 in all (not a walk's
# 1 plus 0.5). FODS's reference page says otherwise; which one 2027 uses is a question for the commissioner, so the
# values are computed both ways.
VARIANTS = {
    "rule": {},
    "observed": {"f_a": 0.0, "f_ofa": 0.0, "f_dp": 0.0, "f_tp": 0.0, "b_ibb": -0.5},
}


def variant(rs: Ruleset, name: str) -> Ruleset:
    """The ruleset with one scoring reading applied: 'rule' (FODS's reference page) or 'observed' (2026 totals)."""
    over = VARIANTS[name]
    if not over:
        return rs
    rules = tuple(Rule(r.id, r.stat, over.get(r.stat, r.points), r.applies_to) for r in rs.rules)
    return Ruleset(rs.league_id, rs.version, f"{rs.status}+{name}", rs.decimals, rules, rs.raw)
