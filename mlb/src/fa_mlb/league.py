"""Teams in the AAA league: who is on each roster in a season, each team's best daily lineup, and what one player adds.

The lineup is the league's 15 daily starters: C, 1B, 2B, SS, 3B, three OF and UT for hitters; for pitchers the six
starters the active roster may hold (the two SP slots a day take their starts) and the four RP slots. Each player is
counted at his points above replacement (PAR, `value.par_of`) for the slot he fills, so a team's total is the PAR of
its starters, and what a player adds to a team is the change in that total when he joins it (he may push a starter to
the bench, or move one to UT). The assignment is exact (the Hungarian method), not greedy: a 1B/3B can cover 3B so a
better 1B starts.

A player is on a team in a season while FODS shows a salary, team control (TC), arbitration (ARB) or an unsigned
minor-league deal for him that year; after that he is gone (`value.contract_year`).
"""

from __future__ import annotations

from dataclasses import dataclass, field

from .value import PlayerValue, Replacement, Season, par_of

HIT_SLOTS = ["C", "1B", "2B", "SS", "3B", "OF", "OF", "OF", "UT"]
SP_SLOTS, RP_SLOTS = 6, 4
ON_ROSTER = ("guaranteed", "TC", "MiLB")  # plus ARB1..ARB4 / ARB


def hungarian(weight: list[list[float]]) -> list[int]:
    """Maximum-weight assignment of rows to distinct columns (rows <= columns). Returns the column of each row.

    The classic O(n^2 m) potentials method on cost = -weight."""
    n = len(weight)
    if n == 0:
        return []
    m = len(weight[0])
    assert m >= n, "more rows than columns"
    INF = float("inf")
    u = [0.0] * (n + 1)
    v = [0.0] * (m + 1)
    p = [0] * (m + 1)  # p[j] = row matched to column j (1-based), 0 = free
    way = [0] * (m + 1)
    for i in range(1, n + 1):
        p[0] = i
        j0 = 0
        minv = [INF] * (m + 1)
        used = [False] * (m + 1)
        while True:
            used[j0] = True
            i0, delta, j1 = p[j0], INF, 0
            for j in range(1, m + 1):
                if not used[j]:
                    cur = -weight[i0 - 1][j - 1] - u[i0] - v[j]
                    if cur < minv[j]:
                        minv[j], way[j] = cur, j0
                    if minv[j] < delta:
                        delta, j1 = minv[j], j
            for j in range(m + 1):
                if used[j]:
                    u[p[j]] += delta
                    v[j] -= delta
                else:
                    minv[j] -= delta
            j0 = j1
            if p[j0] == 0:
                break
        while True:
            j1 = way[j0]
            p[j0] = p[j1]
            j0 = j1
            if j0 == 0:
                break
    out = [-1] * n
    for j in range(1, m + 1):
        if p[j]:
            out[p[j] - 1] = j - 1
    return out


def on_team(p: PlayerValue, team: str, yi: int) -> bool:
    """Is `p` on `team` in season index `yi` (0 = 2027)?"""
    if not p.fods or p.fods.team != team or yi >= len(p.seasons):
        return False
    st = p.seasons[yi].status
    return st in ON_ROSTER or st.startswith("ARB")


def hitter_par(s: Season, elig: set[str], repl: Replacement, slot: str) -> float:
    ok = slot in elig or (slot == "UT" and "UT" in elig)
    if not ok or s.g <= 0:
        return 0.0
    return max(0.0, s.g * (s.pts_h / s.g - repl.rate[slot]))


def pitcher_par(p: PlayerValue, s: Season, repl: Replacement) -> float:
    if s.gs + s.apps <= 0:
        return 0.0
    par, _ = par_of(Season(s.year, 0.0, s.pts_p, 0.0, s.gs, s.apps, s.start_eq), p.elig, repl,
                    p.proj.start_share if p.proj else 0.0)
    return par


@dataclass
class Lineup:
    hitters: list[tuple[str, PlayerValue, float]] = field(default_factory=list)  # (slot, player, PAR)
    pitchers: list[tuple[str, PlayerValue, float]] = field(default_factory=list)

    @property
    def total(self) -> float:
        return sum(x[2] for x in self.hitters) + sum(x[2] for x in self.pitchers)

    def names(self) -> set[str]:
        return {x[1].name for x in self.hitters + self.pitchers}


def best_lineup(players: list[PlayerValue], yi: int, repl: Replacement) -> Lineup:
    """The PAR-maximizing daily lineup from `players` in season index `yi`."""
    hit = [p for p in players if p.proj and yi < len(p.seasons) and p.seasons[yi].g > 0]
    pit = [p for p in players if p.proj and yi < len(p.seasons) and p.seasons[yi].gs + p.seasons[yi].apps > 0]
    lu = Lineup()
    if hit:
        cols = hit + [None] * max(0, len(HIT_SLOTS) - len(hit))
        w = [[hitter_par(c.seasons[yi], c.elig, repl, sl) if c else 0.0 for c in cols] for sl in HIT_SLOTS]
        for sl, j in zip(HIT_SLOTS, hungarian(w)):
            c = cols[j]
            if c is not None:
                v = hitter_par(c.seasons[yi], c.elig, repl, sl)
                if v > 0:
                    lu.hitters.append((sl, c, v))
    if pit:
        slots = ["SP"] * SP_SLOTS + ["RP"] * RP_SLOTS
        cols = pit + [None] * max(0, len(slots) - len(pit))
        val = {id(c): pitcher_par(c, c.seasons[yi], repl) for c in pit}

        def fits(c, sl):
            if sl == "SP":
                return "SP" in c.elig
            return "RP" in c.elig or not ({"SP", "RP"} & c.elig)

        w = [[val[id(c)] if c and fits(c, sl) else 0.0 for c in cols] for sl in slots]
        for sl, j in zip(slots, hungarian(w)):
            c = cols[j]
            if c is not None and fits(c, sl) and val[id(c)] > 0:
                lu.pitchers.append((sl, c, val[id(c)]))
    return lu


def apply_pitcher_roles(players: list[PlayerValue], inputs: dict) -> None:
    """A pitcher the league counts as a starter only, or a reliever only, fills only those slots in `best_lineup`: the
    commissioner (Justin), Slack DM to Kyle, Dec 29 2026, answer 4 (a pitcher is an SP or an RP, never both; Nick
    Martinez counts as an SP until he moves to a real-life bullpen). FODS may still list him as both. The list is the
    offseason plan's `bidStrategy.pitcherRoles` (the bid run reads the same one), matched by name. Only his slots
    change: `par_of` values a pitcher the same whatever he is listed at. A role that is neither SP nor RP raises."""
    roles = {}
    for x in inputs.get("bidStrategy", {}).get("pitcherRoles", ()):
        if x.get("role") not in ("SP", "RP") or not x.get("player"):
            raise ValueError(f"offseason plan: bidStrategy.pitcherRoles: {x!r} needs a player and SP or RP")
        roles[x["player"]] = x["role"]
    for p in players:
        if p.name in roles:
            p.elig = (set(p.elig) - {"SP", "RP"}) | {roles[p.name]}


def roster(players: list[PlayerValue], team: str, yi: int) -> list[PlayerValue]:
    return [p for p in players if on_team(p, team, yi)]


def adds(team_players: list[PlayerValue], cand: PlayerValue, yi: int, repl: Replacement,
         base: float | None = None) -> float:
    """PAR the team gains in season `yi` if `cand` joins it."""
    if base is None:
        base = best_lineup(team_players, yi, repl).total
    return best_lineup(team_players + [cand], yi, repl).total - base


def loses(team_players: list[PlayerValue], p: PlayerValue, yi: int, repl: Replacement,
          base: float | None = None) -> float:
    """PAR the team loses in season `yi` without `p` (0 if he is not in its best lineup)."""
    if base is None:
        base = best_lineup(team_players, yi, repl).total
    rest = [q for q in team_players if q is not p]
    return base - best_lineup(rest, yi, repl).total


def team_names(players: list[PlayerValue]) -> list[str]:
    return sorted({p.fods.team for p in players if p.fods and p.fods.team})


def strength(players: list[PlayerValue], repl: Replacement, yi: int = 0) -> list[dict]:
    """Every team's lineup PAR in season `yi`, best first."""
    rows = []
    for t in team_names(players):
        lu = best_lineup(roster(players, t, yi), yi, repl)
        rows.append({"team": t, "par": lu.total, "hit_par": sum(x[2] for x in lu.hitters),
                     "pitch_par": sum(x[2] for x in lu.pitchers)})
    rows.sort(key=lambda r: -r["par"])
    for i, r in enumerate(rows, 1):
        r["rank"] = i
    return rows
