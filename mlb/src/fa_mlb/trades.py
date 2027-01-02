"""Gwinnett's trade finder: who to move (Woodruff's contract and the other dead money), who to get (the 2027 holes and
young talent), and what a fair ask is.

Kyle, Dec 10 2026: "start with 3 then work your way down" (4 = "Trade finder. Moves Woodruff's contract and the vets
for fair asks, and finds young talent."); his direction card: "Compete for the NL East". He has said more than once
that the system's trade asks are "way too much" (the Hawks, Dec 6 and Dec 8 2026), so an idea here is a deal the
other team should accept by its own reading, not one that is even only by ours. Nothing here is a move: trades are
Kyle's, proposed by him.

Two readings of every deal:
- **Gwinnett's**: what the deal does to Gwinnett's best daily lineup in each season 2027-31 (points above replacement
  x the league's price of a point), less the salary Gwinnett takes on, weighted the compete way. This is where the
  edge is: a player is worth more to the team whose lineup he fits.
- **The partner's**, the smaller of two: its contract-surplus reading (value less salary each season, a guaranteed
  year floored at its release cost, a team-control or arbitration year never below zero) and its own lineup reading
  (the same sum as Gwinnett's, for its roster), each weighted by the partner's direction. A direction is what the team
  said (its trade-block note, its Slack post: `trades.directions`), else its 2027 strength rank (1-10 compete, 11-20
  retool, 21-30 rebuild).
The realism settings (`trades.realism` in the inputs): the partner must gain at least 10% of what it gives up; in its
surplus reading a second incoming player counts at 60%; a rebuilding team counts a player of 30 or more at half; when
Gwinnett asks for the best player in a deal it must send one worth at least 60% of him; no Gwinnett player appears in
more than two listed ideas, no partner in more than two. Of the ideas that pass, the one whose smaller gain is
largest leads: the split a negotiation lands near. A deal that looks one-sided on a neutral reading (retool weights)
is flagged, since the commissioner reverses a trade "deemed lopsided".

The CBA's trade rules (aaa-cba, Trades): players, ISBP money and Competitive Balance picks can be traded, regular
draft picks cannot; a team may cover up to 50% of a player's salary, and the cover holds for the current season only,
never a later year (the commissioner, Justin, in a Slack DM to Kyle, Dec 29 2026; `trades.rules.coverSeasons`): the
finder charges a covered player's later years in full to the team that gets him; this year's FYPD players cannot be
traded before the World Series after their draft. ISBP money is a sweetener the finder does not price (it buys
international amateurs, which the values model does not see), and neither are prospects without a projection (the
draft and prospect board adds them).
"""

from __future__ import annotations

import html
import itertools
import json
import re
from dataclasses import dataclass, field
from pathlib import Path

from .http import write_atomic
from . import league as LG
from . import protect as P
from . import value as V
from .money import load_inputs
from .offseason import DIRS, GWINNETT, _csv, division_of, m, ranks, weights
from .report import Run

FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "baseball" / "fods"
DEFAULT_OUT = Path("/mnt/project-files/mlb-trades")
NEUTRAL = "retool"
MIN_GAIN = 1e6  # the least a side should gain for the idea to be worth a message
CORE = 10e6  # a Gwinnett player whose leaving costs Gwinnett this much (compete) is flagged as core
YEARS = 5


@dataclass
class Realism:
    premium: float = 0.1
    depth: float = 0.6
    consolidation: float = 0.6
    rebuild_age: int = 30
    rebuild_age_factor: float = 0.5
    max_per_give: int = 2
    max_per_partner: int = 2
    lopsided: float = 10e6
    cover: float = 0.5
    # The seasons a cover holds, from the current one (Justin, Dec 29 2026: the current season only).
    cover_seasons: int = 1
    # Round 2 (Dec 16 2026): a GM also compares what he gives and gets as players, salary aside; a rebuilding team
    # wants youth back; a team whose block note asks for prospects gets none of Gwinnett's veterans; and a get must fill
    # a 2027 need (Kyle's "Compete for the NL East").
    talent_floor: float = 0.0
    min_lineup_2027: float | None = None
    rebuild_youth: bool = False
    core_gives: bool = True
    young_age: int = 25
    # Core players Kyle has said may go (by name), even with `coreGives` off; the sheet marks their offers `allowCore`.
    core_allowed: tuple[str, ...] = ()
    # Players never offered, core or not, until Kyle says (his card of Dec 16 2026 held a pitch sending DL Hall).
    keep: tuple[str, ...] = ()
    # The core Kyle named for the deadline plan (`deadline-2027.json` `core.named`): never offered either.
    core_named: tuple[str, ...] = ()

    @classmethod
    def of(cls, inputs: dict) -> "Realism":
        t = inputs.get("trades", {})
        r = t.get("realism", {})
        lineup = r.get("minLineupPar2027")
        return cls(premium=float(r.get("partnerPremium", 0.1)), depth=float(r.get("depthDiscount", 0.6)),
                   consolidation=float(r.get("consolidation", 0.6)), rebuild_age=int(r.get("rebuildAge", 30)),
                   rebuild_age_factor=float(r.get("rebuildAgeFactor", 0.5)),
                   max_per_give=int(r.get("maxPerGive", 2)), max_per_partner=int(r.get("maxPerPartner", 2)),
                   lopsided=float(r.get("lopsided", 10e6)),
                   cover=float(t.get("rules", {}).get("coverMax", 0.5)),
                   cover_seasons=int(t.get("rules", {}).get("coverSeasons", 1)),
                   talent_floor=float(r.get("talentFloor", 0.0)),
                   min_lineup_2027=None if lineup is None else float(lineup),
                   rebuild_youth=bool(r.get("rebuildYouth", False)), core_gives=bool(r.get("coreGives", True)),
                   young_age=int(r.get("youngAge", 25)),
                   core_allowed=tuple(str(n) for n in r.get("coreAllowed", [])),
                   keep=tuple(str(n) for n in r.get("keep", [])),
                   core_named=P.deadline_named())

    @property
    def retain(self) -> tuple[float, ...]:
        return (0.0, self.cover) if self.cover > 0 else (0.0,)


# --- the trade block -----------------------------------------------------------------------------------------------

@dataclass
class BlockEntry:
    team: str
    fods_id: str
    name: str
    positions: str
    notes: str
    source: str = "FODS trade block"


def block_path() -> Path | None:
    """The newest recorded block: the page itself (`.html`) or the desk's read of it (`.json`), by the date in the
    name."""
    files = sorted([*FIXTURES.glob("trade-block-aaa-*.html"), *FIXTURES.glob("trade-block-aaa-*.json")],
                   key=lambda f: (f.stem, f.suffix == ".json"))
    return files[-1] if files else None


def read_block(path: str | Path | None = None) -> list[BlockEntry]:
    """FODS's AAA trade block (`/baseball/trade-block`): each team's listed players and notes. A `.json` file is the
    baseball desk's read of the page (snapshot `baseball-desk-read`, `tradeBlock`)."""
    p = Path(path) if path else block_path()
    if not p or not p.exists():
        return []
    s = p.read_text()
    if p.suffix == ".json":
        return [BlockEntry(b["team"], b["playerId"], b["name"], ",".join(b.get("positions") or []),
                           (b.get("notes") or "").strip()) for b in json.loads(s)["players"]]
    out = []
    for sec in re.split(r'<div class="trade-block-team">', s)[1:]:
        tm = re.search(r"<h3>(.*?)</h3>", sec, re.S)
        if not tm:
            continue
        team = html.unescape(re.sub(r"<[^>]+>", "", tm.group(1)).strip())
        for row in re.findall(r"<tr>(.*?)</tr>", sec, re.S):
            cells = re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)
            a = re.search(r'href="/player/([0-9a-f-]+)">(.*?)</a>', row)
            if not a or len(cells) < 7:
                continue
            note = html.unescape(re.sub(r"<[^>]+>", "", cells[-1]).strip())
            out.append(BlockEntry(team, a.group(1), html.unescape(a.group(2)), html.unescape(cells[1].strip()), note))
    return out


def said_available(run: Run, inputs: dict) -> list[BlockEntry]:
    """Players a team said are available outside FODS's block (`trades.available`, e.g. a Slack post)."""
    out = []
    for a in inputs.get("trades", {}).get("available", []):
        for name in a["players"]:
            for p in run.players:
                if p.fods and p.fods.team == a["team"] and p.name.lower() == name.lower():
                    out.append(BlockEntry(a["team"], p.fods.fods_id, p.name, ",".join(sorted(p.elig)), "",
                                          a["source"]))
    return out


# --- teams ---------------------------------------------------------------------------------------------------------

@dataclass
class Team:
    name: str
    par: float
    rank: int
    direction: str
    why: str
    payroll_2027: float
    division: str
    wants: list[str] = field(default_factory=list)


def team_profiles(run: Run, inputs: dict, block: list[BlockEntry]) -> dict[str, Team]:
    strength = LG.strength(run.players, run.repl, 0)
    notes: dict[str, list[str]] = {}
    for b in block:
        if b.notes:
            notes.setdefault(b.team, [])
            if b.notes not in notes[b.team]:
                notes[b.team].append(b.notes)
    said = {d["team"]: d for d in inputs.get("trades", {}).get("directions", [])}
    for d in said.values():
        notes.setdefault(d["team"], []).append(d["quote"])
    pay = {t["team"]: float(t["payroll"]["Total Payroll"].get(str(run.season), 0.0)) for t in run.teams}
    out = {}
    for r in strength:
        name = r["team"]
        text = " ".join(notes.get(name, [])).lower()
        if name == GWINNETT:
            d, why = "compete", "Kyle's direction (Dec 10 2026)"
        elif name in said:
            d, why = said[name]["direction"], f"it said so: \"{said[name]['quote']}\""
        elif "rebuild" in text:
            d, why = "rebuild", "its trade-block note says rebuild"
        elif r["rank"] <= 10:
            d, why = "compete", f"inferred: 2027 strength rank {r['rank']}"
        elif r["rank"] <= 20:
            d, why = "retool", f"inferred: 2027 strength rank {r['rank']}"
        else:
            d, why = "rebuild", f"inferred: 2027 strength rank {r['rank']}"
        out[name] = Team(name, r["par"], r["rank"], d, why, pay.get(name, 0.0), division_of(name, inputs),
                         notes.get(name, []))
    return out


# --- the readings --------------------------------------------------------------------------------------------------

def on_contract(p: V.PlayerValue, yi: int) -> bool:
    """Under contract to his team in season index `yi`. A negative salary (FODS shows Cole at -$18M in 2029, a
    question for Justin) is not a season of contract."""
    if yi >= len(p.seasons):
        return False
    s = p.seasons[yi]
    if s.status == "guaranteed":
        return (s.salary or 0.0) >= 0
    return s.status in LG.ON_ROSTER or s.status.startswith("ARB")


def salary(p: V.PlayerValue, yi: int) -> float:
    return max(0.0, p.seasons[yi].salary or 0.0) if on_contract(p, yi) else 0.0


def surplus_view(p: V.PlayerValue, direction: str, retain: float = 0.0, cover_seasons: int = 1) -> float:
    """A GM's reading of a player: weighted contract surplus, his holder paying (1 - retain) of each salary in the
    seasons a cover holds (the first `cover_seasons`, the current season only by the league's rule) and all of it
    after."""
    w = V.DIRECTIONS[direction]
    total = 0.0
    for i, s in enumerate(p.seasons[:YEARS]):
        if not on_contract(p, i):
            continue
        sal = max(0.0, s.salary or 0.0) * (1.0 - (retain if i < cover_seasons else 0.0))
        if s.status == "guaranteed":
            keep = 0.75 if i == 0 else 0.5
            total += w[i] * max(s.value - sal, -keep * sal)
        else:
            total += w[i] * max(0.0, s.value - sal)
    return total


def age_factor(p: V.PlayerValue, direction: str, rz: Realism) -> float:
    if direction == "rebuild" and p.age is not None and p.age >= rz.rebuild_age:
        return rz.rebuild_age_factor
    return 1.0


def receive_view(ps: list[tuple[V.PlayerValue, float]], direction: str, rz: Realism) -> float:
    """What a team makes of the players it receives (each with the share of salary the sender keeps paying): the most
    valuable counts in full, the others at the depth discount; a rebuilding team halves players of 30 or more. A
    negative reading (a bad contract) always counts in full."""
    vals = sorted((surplus_view(p, direction, r, rz.cover_seasons) * age_factor(p, direction, rz) for p, r in ps),
                  reverse=True)
    pos = [v for v in vals if v > 0]
    neg = [v for v in vals if v <= 0]
    return (pos[0] + rz.depth * sum(pos[1:]) if pos else 0.0) + sum(neg)


def talent_view(p: V.PlayerValue, direction: str, rz: Realism) -> float:
    """A GM's reading of a player as a player, salary aside: his weighted value (`value.talent`), a rebuilding team
    halving one of 30 or more."""
    return p.talent.get(direction, 0.0) * age_factor(p, direction, rz)


def receive_talent(ps: list[V.PlayerValue], direction: str, rz: Realism) -> float:
    """What a team makes of the players it receives as players: the best in full, the others at the depth discount."""
    vals = sorted((talent_view(p, direction, rz) for p in ps), reverse=True)
    return (vals[0] + rz.depth * sum(vals[1:])) if vals else 0.0


YOUNG_NOTE = re.compile(r"prospect|specs?\b|milb|recently called up", re.I)


def wants_young(note: str) -> bool:
    """A block note asking for prospects ("Prospects", "looking for SP specs", "MILB or recently called up talent")."""
    return bool(YOUNG_NOTE.search(note or ""))


def only_young(note: str) -> bool:
    """A note that rules everything else out: "ONLY want very good or top prospects near MLB"."""
    return wants_young(note) and bool(re.search(r"\bonly\b", note or "", re.I))


@dataclass
class Side:
    """A team's lineup reading: its best lineup each season, and what a deal does to it."""
    run: Run
    name: str
    rosters: list[list[V.PlayerValue]]
    par: list[float]
    w: list[float]
    cover_seasons: int = 1

    @classmethod
    def of(cls, run: Run, team: str, direction: str,
           signed: list[tuple[V.PlayerValue, int]] | None = None, cover_seasons: int = 1) -> "Side":
        """`signed`: free agents the team plans to sign, each with his years (in its lineup those seasons)."""
        rosters = [LG.roster(run.players, team, yi) + [p for p, n in (signed or []) if yi < n]
                   for yi in range(YEARS)]
        par = [LG.best_lineup(r, yi, run.repl).total for yi, r in enumerate(rosters)]
        return cls(run, team, rosters, par, weights(direction, YEARS), cover_seasons)

    def gain(self, out: list[V.PlayerValue], inc: list[V.PlayerValue], out_cover: dict[int, float] | None = None,
             in_cover: dict[int, float] | None = None) -> tuple[float, list[float], list[float]]:
        """The weighted gain: lineup value change less salary change, each season. `out_cover`: the share of salary
        this team keeps paying on players it sends; `in_cover`: the share the sender keeps paying on players it
        receives. A cover holds only in the first `cover_seasons` seasons (the current one); later salary moves in
        full. Returns (gain, PAR change by season, salary change by season)."""
        out_cover, in_cover = out_cover or {}, in_cover or {}
        gone = {id(p) for p in out}
        price = self.run.price["per_par"]
        total, dpar, dsal = 0.0, [], []
        for yi in range(YEARS):
            roster = [p for p in self.rosters[yi] if id(p) not in gone] + [p for p in inc if on_contract(p, yi)]
            par = LG.best_lineup(roster, yi, self.run.repl).total
            held = yi < self.cover_seasons
            ds = (sum((1.0 - (in_cover.get(id(p), 0.0) if held else 0.0)) * salary(p, yi) for p in inc)
                  - sum((1.0 - (out_cover.get(id(p), 0.0) if held else 0.0)) * salary(p, yi) for p in out))
            dpar.append(par - self.par[yi])
            dsal.append(ds)
            total += self.w[yi] * ((par - self.par[yi]) * price - ds)
        return total, dpar, dsal


# --- ideas ---------------------------------------------------------------------------------------------------------

@dataclass
class Idea:
    kind: str  # get | move
    partner: str
    gets: list[V.PlayerValue]
    gives: list[V.PlayerValue]
    retain: dict[int, float]
    gw_gain: float
    partner_gain: float
    partner_surplus: float
    partner_lineup: float
    neutral: float
    dpar_2027: float
    dsal: list[float]
    on_block: bool = False
    core: list[str] = field(default_factory=list)
    talent_ratio: float | None = None  # what the partner receives as players / what it gives (salary aside)
    fills: str = ""  # the 2027 lineup slots the incoming players take

    @property
    def score(self) -> float:
        return min(self.gw_gain, self.partner_gain)


def neutral_balance(gets: list[V.PlayerValue], gives: list[V.PlayerValue], retain: dict[int, float],
                    cover_seasons: int = 1) -> float:
    """Gwinnett's side minus the partner's on a neutral reading: positive = Gwinnett gets more on paper."""
    return (sum(surplus_view(p, NEUTRAL) for p in gets)
            - sum(surplus_view(p, NEUTRAL, retain.get(id(p), 0.0), cover_seasons) for p in gives))


def give_options(gw: Side, rz: Realism) -> list[tuple[V.PlayerValue, float]]:
    """Every Gwinnett player who could go in a deal, with each salary-cover choice for a guaranteed contract."""
    out = []
    for p in gw.rosters[0]:
        if not p.proj:
            continue
        out.append((p, 0.0))
        if rz.cover and p.seasons[0].status == "guaranteed" and (p.seasons[0].salary or 0) > 2e6:
            out.append((p, rz.cover))
    return out


class Finder:
    """`signed`: the offseason plan's signings (player, years), so a target is judged against the lineup Gwinnett
    will have; `budget_2027`: what the plan leaves of the 2027 budget (an idea adding more salary is flagged)."""

    def __init__(self, run: Run, inputs: dict, block: list[BlockEntry] | None = None,
                 signed: list[tuple[V.PlayerValue, int]] | None = None, budget_2027: float | None = None):
        self.run, self.inputs = run, inputs
        self.rz = Realism.of(inputs)
        block = read_block() if block is None else block
        self.block = block + said_available(run, inputs)
        self.teams = team_profiles(run, inputs, self.block)
        self.signed = signed or []
        self.budget_2027 = budget_2027
        self.gw = Side.of(run, GWINNETT, "compete", self.signed, self.rz.cover_seasons)
        self.sides: dict[str, Side] = {}
        self.on_block = {b.fods_id for b in self.block}
        signed_ids = {id(p) for p, _ in self.signed}
        self.gives = [(p, r) for p, r in give_options(self.gw, self.rz) if id(p) not in signed_ids]
        # Gwinnett's change if a player leaves alone (exact), per cover choice.
        self.alone = {(id(p), r): self.gw.gain([p], [], {id(p): r})[0] for p, r in self.gives}
        self.core = {id(p): p.name for p, r in self.gives if r == 0.0 and -self.alone[(id(p), 0.0)] >= CORE}
        # Gwinnett's 2027 lineup change if a player leaves alone (the needs screen of `get_ideas`).
        self.alone_par = {(id(p), r): self.gw.gain([p], [], {id(p): r})[1][0] for p, r in self.gives}
        # Block notes asking for prospects: for the whole team ("ONLY want ... prospects") or for that player.
        self.young_only_teams = {b.team for b in self.block if only_young(b.notes)}
        self.young_for = {b.fods_id for b in self.block if wants_young(b.notes)}
        self.moved: list[Idea] = []

    def side(self, team: str) -> Side:
        if team not in self.sides:
            self.sides[team] = Side.of(self.run, team, self.teams[team].direction, cover_seasons=self.rz.cover_seasons)
        return self.sides[team]

    def partner_reading(self, team: str, gets: list[V.PlayerValue], gives: list[V.PlayerValue],
                        ret: dict[int, float]) -> tuple[float, float, float]:
        """(partner gain, its surplus reading, its lineup reading). `gets` = what Gwinnett gets (the partner
        sends them); `gives` = what Gwinnett sends, with the cover Gwinnett keeps paying."""
        d = self.teams[team].direction
        sur = receive_view([(p, ret.get(id(p), 0.0)) for p in gives], d, self.rz) - sum(
            surplus_view(p, d) * age_factor(p, d, self.rz) for p in gets)
        lin, _, _ = self.side(team).gain(gets, gives, {}, ret)
        return min(sur, lin), sur, lin

    def needs(self, team: str, gets: list[V.PlayerValue]) -> float:
        """The least the partner must gain to say yes: the premium on what it gives up, and at least MIN_GAIN."""
        d = self.teams[team].direction
        return max(MIN_GAIN, self.rz.premium * sum(max(0.0, surplus_view(p, d)) for p in gets))

    def may_give(self, p: V.PlayerValue) -> bool:
        """A core player goes only with `coreGives` on or by name in `coreAllowed` (Kyle's word); a player in `keep`,
        or named core for the deadline plan, never goes (matched as `protect.matches`: another spelling of his name
        is still him). Every place a Gwinnett player is put in a package asks here: the gets, the salary moves (the
        contract itself and its sweetener), the young-talent packages and "what it takes"."""
        if P.is_protected(p.name, self.rz.keep) or P.is_protected(p.name, self.rz.core_named):
            return False
        return self.rz.core_gives or id(p) not in self.core or self.core[id(p)] in self.rz.core_allowed

    def is_young(self, p: V.PlayerValue) -> bool:
        return (p.age is not None and p.age <= self.rz.young_age) or bool(p.fods and getattr(p.fods, "milb", False))

    def unrealistic(self, team: str, gets: list[V.PlayerValue], gives: list[V.PlayerValue]) -> str | None:
        """Why the partner's GM would not take the deal as people trade, beyond the two readings (None: he might):
        - he gives more as players than he gets back (salary aside, `talentFloor`): no Yamamoto for two spare parts;
        - a rebuilding team's main incoming player is 30 or older, or a retooling team's is while the player it
          gives is under 28 (`rebuildYouth`): it wants youth back;
        - its block note asks for prospects (for the team, or for the player asked for) and nothing young goes."""
        t = self.teams[team]
        if gets and self.rz.talent_floor:
            gives_t = sum(talent_view(p, t.direction, self.rz) for p in gets)
            if receive_talent(gives, t.direction, self.rz) < self.rz.talent_floor * gives_t:
                return "gives more as players than it gets"
        if self.rz.rebuild_youth and t.direction != "compete" and gives:
            main = max(gives, key=lambda p: p.talent.get(t.direction, 0.0))
            old = main.age is not None and main.age >= self.rz.rebuild_age
            if old and t.direction == "rebuild":
                return "a rebuilding team would get a veteran as the main piece"
            best = max(gets, key=lambda p: p.talent.get(t.direction, 0.0)) if gets else None
            if old and best is not None and best.age is not None and best.age < self.rz.rebuild_age - 2:
                return "a retooling team would swap a young player for a veteran"
        asks_young = team in self.young_only_teams or any(p.fods and p.fods.fods_id in self.young_for for p in gets)
        if asks_young and not any(self.is_young(p) for p in gives):
            return "its block note asks for prospects"
        return None

    def talent_ratio(self, team: str, gets: list[V.PlayerValue], gives: list[V.PlayerValue]) -> float | None:
        d = self.teams[team].direction
        out = sum(talent_view(p, d, self.rz) for p in gets)
        return round(receive_talent(gives, d, self.rz) / out, 2) if out > 0 else None

    def fills(self, out: list[V.PlayerValue], inc: list[V.PlayerValue]) -> str:
        """The 2027 lineup slots the incoming players take after the deal ("3B", "SP")."""
        if not inc:
            return ""
        gone = {id(p) for p in out}
        roster = [p for p in self.gw.rosters[0] if id(p) not in gone] + [p for p in inc if on_contract(p, 0)]
        lu = LG.best_lineup(roster, 0, self.run.repl)
        mine = {id(p) for p in inc}
        return ", ".join(slot for slot, p, _ in [*lu.hitters, *lu.pitchers] if id(p) in mine)

    def consolidates(self, gets: list[V.PlayerValue], combo) -> bool:
        """When Gwinnett asks for the best player in the deal, it sends one worth at least `consolidation` of him."""
        best_get = max(surplus_view(p, NEUTRAL) for p in gets)
        best_give = max(surplus_view(p, NEUTRAL, r, self.rz.cover_seasons) for p, r in combo)
        return best_get <= 0 or best_give >= self.rz.consolidation * best_get

    def targets(self, max_targets: int, min_add: float) -> list[tuple[float, V.PlayerValue]]:
        run, gw = self.run, self.gw
        price = run.price["per_par"]
        cands = []
        for p in run.players:
            if (not p.fods or p.fods.team == GWINNETT or p.fods.team not in self.teams or not p.proj
                    or not on_contract(p, 0)):
                continue
            add = LG.adds(gw.rosters[0], p, 0, run.repl, gw.par[0]) * price
            if add >= min_add:
                cands.append((add, p))
        cands.sort(key=lambda x: -x[0])
        free = [(gw.gain([], [p])[0], p) for _, p in cands[: max_targets * 2]]
        free.sort(key=lambda x: -x[0])
        out = [x for x in free if x[0] > 0][:max_targets]
        seen = {id(p) for _, p in out}
        out += [x for x in free if x[1].fods.fods_id in self.on_block and id(x[1]) not in seen and x[0] > -5e6]
        return out

    def get_ideas(self, max_targets: int = 120, min_add: float = 2e6, exact: int = 20) -> list[Idea]:
        """For each target, the best deal by the smaller gain. With `minLineupPar2027` set, a deal must raise
        Gwinnett's 2027 lineup by that many points (a 2027 need, not a salary saving); with `coreGives` off, no core
        player is offered; `unrealistic` drops the deals a GM would laugh at."""
        ideas: list[Idea] = []
        rz = self.rz
        gives = [(p, r) for p, r in self.gives if self.may_give(p)]
        for g_free, x in self.targets(max_targets, min_add):
            t = self.teams[x.fods.team]
            need = self.needs(t.name, [x])
            add_par = LG.adds(self.gw.rosters[0], x, 0, self.run.repl, self.gw.par[0]) if rz.min_lineup_2027 is not None else 0.0
            ranked = []
            for k in (1, 2):
                for combo in itertools.combinations(gives, k):
                    if len({id(p) for p, _ in combo}) < k:
                        continue
                    sur = receive_view(list(combo), t.direction, rz) - surplus_view(x, t.direction) * age_factor(
                        x, t.direction, rz)
                    if sur < need:
                        continue
                    approx = g_free + sum(self.alone[(id(p), r)] for p, r in combo)
                    if approx < MIN_GAIN or not self.consolidates([x], combo):
                        continue
                    # The needs screen is additive and so rough (a starter replaced at his own slot costs less than
                    # alone): half the bar here, the exact reading below.
                    if rz.min_lineup_2027 is not None and (
                            add_par + sum(self.alone_par[(id(p), r)] for p, r in combo) < rz.min_lineup_2027 / 2):
                        continue
                    if self.unrealistic(t.name, [x], [p for p, _ in combo]):
                        continue
                    ranked.append((min(approx, sur), combo))
            ranked.sort(key=lambda z: -z[0])
            best: list[Idea] = []
            for _, combo in ranked[:exact]:
                out = [p for p, _ in combo]
                ret = {id(p): r for p, r in combo if r}
                g, dpar, dsal = self.gw.gain(out, [x], ret)
                if g < MIN_GAIN or (rz.min_lineup_2027 is not None and dpar[0] < rz.min_lineup_2027):
                    continue
                pg, sur, lin = self.partner_reading(t.name, [x], out, ret)
                if pg < need:
                    continue
                best.append(Idea("get", t.name, [x], out, ret, g, pg, sur, lin,
                                 neutral_balance([x], out, ret, self.rz.cover_seasons),
                                 dpar[0], dsal, x.fods.fods_id in self.on_block,
                                 [self.core[id(p)] for p in out if id(p) in self.core],
                                 self.talent_ratio(t.name, [x], out), self.fills(out, [x])))
            best.sort(key=lambda i: -i.score)
            ideas.extend(best[:1])
        ideas.sort(key=lambda i: -i.score)
        return ideas

    def moves(self) -> list[Idea]:
        """Gwinnett's contracts that cost more than they add: the best homes for each, with the least sweetener (one
        other Gwinnett player) and salary cover that make the other team come out ahead by both its readings."""
        bad = [p for p, r in self.gives if r == 0.0 and p.seasons[0].status == "guaranteed" and salary(p, 0) >= 2e6
               and self.alone[(id(p), 0.0)] > MIN_GAIN and self.may_give(p)]
        out = []
        for p in bad:
            per_team = []
            for t in self.teams.values():
                if t.name == GWINNETT:
                    continue
                opts = []
                for r in self.rz.retain:
                    if (id(p), r) not in self.alone:
                        continue
                    for q in [None] + [q for q, rq in self.gives if q is not p and not rq
                                       and self.may_give(q)]:
                        combo = [(p, r)] + ([(q, 0.0)] if q else [])
                        if self.unrealistic(t.name, [], [c[0] for c in combo]):
                            continue
                        sur = receive_view(combo, t.direction, self.rz)
                        if sur < MIN_GAIN:
                            continue
                        approx = self.alone[(id(p), r)] + (self.alone[(id(q), 0.0)] if q else 0.0)
                        if approx < MIN_GAIN:
                            continue
                        opts.append((min(approx, sur), combo))
                opts.sort(key=lambda z: -z[0])
                for _, combo in opts[:4]:
                    gives = [c[0] for c in combo]
                    ret = {id(c[0]): c[1] for c in combo if c[1]}
                    g, dpar, dsal = self.gw.gain(gives, [], ret)
                    if g < MIN_GAIN:
                        continue
                    pg, sur, lin = self.partner_reading(t.name, [], gives, ret)
                    if pg < MIN_GAIN:
                        continue
                    per_team.append(Idea("move", t.name, [], gives, ret, g, pg, sur, lin,
                                         neutral_balance([], gives, ret, self.rz.cover_seasons), dpar[0], dsal, False,
                                         [self.core[id(c)] for c in gives if id(c) in self.core]))
                    break
            per_team.sort(key=lambda i: -i.score)
            out.extend(per_team[:3])
        self.moved = out
        return out

    def young(self, max_age: int = 26, min_years: int = 3, n: int = 12, exact: int = 8) -> list[dict]:
        """Young talent: the best young targets for Gwinnett's lineup (26 or younger, under control 3+ seasons) and
        the cheapest package their team would accept by both its readings, even where Gwinnett comes out behind."""
        rows = []
        for g_free, x in self.targets(80, 2e6):
            years = sum(1 for yi in range(YEARS) if on_contract(x, yi))
            if x.age is None or x.age > max_age or years < min_years:
                continue
            t = self.teams[x.fods.team]
            need = self.needs(t.name, [x])
            opts = []
            for k in (1, 2):
                for combo in itertools.combinations(self.gives, k):
                    if len({id(p) for p, _ in combo}) < k or not self.consolidates([x], combo):
                        continue
                    if not all(self.may_give(p) for p, _ in combo):
                        continue
                    sur = receive_view(list(combo), t.direction, self.rz) - surplus_view(x, t.direction) * age_factor(
                        x, t.direction, self.rz)
                    if sur < need:
                        continue
                    opts.append((g_free + sum(self.alone[(id(p), r)] for p, r in combo), combo))
            opts.sort(key=lambda z: -z[0])
            best = None
            for _, combo in opts[:exact]:
                out = [p for p, _ in combo]
                ret = {id(p): r for p, r in combo if r}
                pg, sur, lin = self.partner_reading(t.name, [x], out, ret)
                if pg < need:
                    continue
                g, _, _ = self.gw.gain(out, [x], ret)
                if best is None or g > best[0]:
                    best = (g, out, ret)
            rows.append({"player": x.name, "age": int(x.age), "team": t.name, "team_direction": t.direction,
                         "positions": ",".join(sorted(x.elig - {"UT", "DH"})), "contract": contract_text(x),
                         "on_trade_block": x.fods.fods_id in self.on_block,
                         "to_gwinnett_if_free_m": m(g_free), "his_team_values_him_m": m(surplus_view(x, t.direction)),
                         "cheapest_package": _names(best[1], best[2]) if best else "nothing Gwinnett has is enough",
                         "gwinnett_gain_with_it_m": m(best[0]) if best else None})
            if len(rows) >= n:
                break
        return rows

    def what_it_takes(self, p: V.PlayerValue, exact: int = 6) -> Idea | None:
        """For a contract no fair move was found for: the cheapest package (him at full cover, plus one or two other
        Gwinnett players) that some team would accept by both its readings, even if Gwinnett comes out behind."""
        best: Idea | None = None
        if not self.may_give(p):
            return None
        others = [q for q, rq in self.gives if q is not p and not rq and self.may_give(q)]
        for t in self.teams.values():
            if t.name == GWINNETT:
                continue
            opts = []
            for k in (1, 2):
                for extra in itertools.combinations(others, k):
                    combo = [(p, self.rz.cover)] + [(q, 0.0) for q in extra]
                    sur = receive_view(combo, t.direction, self.rz)
                    if sur < MIN_GAIN:
                        continue
                    opts.append((self.alone[(id(p), self.rz.cover)] + sum(self.alone[(id(q), 0.0)] for q in extra),
                                 combo))
            opts.sort(key=lambda z: -z[0])
            for _, combo in opts[:exact]:
                gives = [c[0] for c in combo]
                ret = {id(p): self.rz.cover}
                pg, sur, lin = self.partner_reading(t.name, [], gives, ret)
                if pg < MIN_GAIN:
                    continue
                g, dpar, dsal = self.gw.gain(gives, [], ret)
                if best is None or g > best.gw_gain:
                    best = Idea("move", t.name, [], gives, ret, g, pg, sur, lin,
                                neutral_balance([], gives, ret, self.rz.cover_seasons),
                                dpar[0], dsal, False, [self.core[id(c)] for c in gives if id(c) in self.core])
                break
        return best

    def bad_contracts(self) -> list[dict]:
        """Each Gwinnett contract that costs more than it adds: keep, release, or the best trade found."""
        rows = []
        g_cur = float(self.inputs["release"]["currentSeason"])
        g_fut = float(self.inputs["release"]["futureSeasons"])
        for p, r in self.gives:
            if r or p.seasons[0].status != "guaranteed" or salary(p, 0) < 2e6 or self.alone[(id(p), 0.0)] <= 0:
                continue
            # gain() counts the whole salary as saved; a release still pays the guaranteed share.
            owed = sum(self.gw.w[yi] * (g_cur if yi == 0 else g_fut) * salary(p, yi) for yi in range(YEARS))
            moved = [i for i in self.moved if i.gives[0] is p]
            best = max(moved, key=lambda i: i.score) if moved else self.what_it_takes(p)
            rows.append({"player": p.name, "age": int(p.age) if p.age else None, "contract": contract_text(p),
                         "owed_m": m(sum(salary(p, yi) for yi in range(YEARS))),
                         "best_trade": (f"to {best.partner}: {_names(best.gives, best.retain)}" if best else "none found"),
                         "best_trade_fair": bool(moved),
                         "best_trade_gain_m": m(best.gw_gain) if best else None,
                         "moving_him_for_nothing_gain_m": m(self.alone[(id(p), 0.0)]),
                         "with_50_covered_gain_m": m(self.alone.get((id(p), self.rz.cover))),
                         "release_gain_m": m(self.alone[(id(p), 0.0)] - owed),
                         "market_compete_m": m(surplus_view(p, "compete")),
                         "market_retool_m": m(surplus_view(p, "retool")),
                         "market_rebuild_m": m(surplus_view(p, "rebuild"))})
        rows.sort(key=lambda r: -(r["moving_him_for_nothing_gain_m"] or 0))
        return rows

    def sellable(self) -> list[dict]:
        """What each Gwinnett player is worth to the market (each direction) against what he gives Gwinnett."""
        rows = []
        for p, r in self.gives:
            if r:
                continue
            rows.append({"player": p.name, "age": int(p.age) if p.age else None, "role": p.role,
                         "contract": contract_text(p), "salary_2027_m": m(salary(p, 0)),
                         "years_left": sum(1 for yi in range(YEARS) if on_contract(p, yi)),
                         "core": id(p) in self.core, "may_go": self.may_give(p),
                         "gwinnett_keeps_compete_m": m(-self.alone[(id(p), 0.0)]),
                         **{f"market_{d}_m": m(surplus_view(p, d)) for d in DIRS}})
        rows.sort(key=lambda r: -(r["market_retool_m"] or 0))
        return rows


def diversify(ideas: list[Idea], rz: Realism, limit: int = 40) -> list[Idea]:
    """The listed ideas: best first, no Gwinnett player in more than `max_per_give`, no partner in more than
    `max_per_partner`."""
    uses: dict[int, int] = {}
    per: dict[str, int] = {}
    out = []
    for i in ideas:
        if any(uses.get(id(p), 0) >= rz.max_per_give for p in i.gives) or per.get(i.partner, 0) >= rz.max_per_partner:
            continue
        out.append(i)
        for p in i.gives:
            uses[id(p)] = uses.get(id(p), 0) + 1
        per[i.partner] = per.get(i.partner, 0) + 1
        if len(out) >= limit:
            break
    return out


def package(f: Finder, ideas: list[Idea], max_deals: int = 3) -> dict:
    """A set of deals that can all happen (gets and salary moves, best first): no player twice, one deal per partner,
    the combined effect on Gwinnett's lineup re-read exactly (deals interact: two outfielders do not both start)."""
    chosen: list[Idea] = []
    used: set[int] = set()
    base = 0.0
    for i in ideas:
        if len(chosen) >= max_deals:
            break
        ids = {id(p) for p in i.gives + i.gets}
        if ids & used or any(c.partner == i.partner for c in chosen):
            continue
        trial = chosen + [i]
        g, _, dsal = f.gw.gain([p for c in trial for p in c.gives], [p for c in trial for p in c.gets],
                               {k: v for c in trial for k, v in c.retain.items()})
        if g - base < MIN_GAIN or (f.budget_2027 is not None and dsal[0] > f.budget_2027):
            continue
        chosen.append(i)
        used |= ids
        base = g
    g, dpar, dsal = f.gw.gain([p for c in chosen for p in c.gives], [p for c in chosen for p in c.gets],
                              {k: v for c in chosen for k, v in c.retain.items()})
    return {"deals": chosen, "gain": g, "dpar": dpar, "dsal": dsal, "par_2027": f.gw.par[0] + dpar[0]}


def plan_in_force(run: Run, inputs: dict, b: dict) -> tuple[list[tuple[V.PlayerValue, int]], float, dict]:
    """The offseason plan Kyle picked (`direction`, `budget` in the inputs; full market): its signings, what it leaves
    of the 2027 budget, and a description."""
    d = inputs.get("direction", {}).get("chosen", "compete")
    label = inputs.get("budget", {}).get("chosen", "under the line")
    sc = next(s for s in b["scenarios"] if s.direction == d and s.factor == 1.0 and s.budget == label)
    money = b["money"]
    left = money.line(run.season) + sc.over - sc.payroll[run.season]
    signed = [(s.fa.player, s.bid.years) for s in sc.signings]
    return signed, left, {"direction": d, "budget": label, "over_max_m": m(sc.over),
                          "signings": [f"{s.fa.player.name} {s.bid.years}y ${s.bid.aav / 1e6:.1f}M" for s in sc.signings],
                          "payroll_2027_m": m(sc.payroll[run.season]), "budget_left_2027_m": m(left)}


def respend(run: Run, inputs: dict, b: dict, pk: dict) -> dict:
    """The package's 2027 savings spent again in free agency: the offseason planner's greedy plan for the chosen
    direction, on Gwinnett's roster after the trades, with the plan's budget plus what the trades save."""
    from . import offseason as O

    d = inputs.get("direction", {}).get("chosen", "compete")
    label = inputs.get("budget", {}).get("chosen", "under the line")
    budgets = O.budgets_for(inputs)
    over = next(o for lab, _, o in budgets if lab == label)
    use_rs = next(r for lab, r, _ in budgets if lab == label)
    rs = b.get("restructure", b["best_restructure"]) if use_rs else None
    budget = b["room_after_tenders"] + over + O.extra_room(rs)
    gives = {id(p) for c in pk["deals"] for p in c.gives}
    gets = [p for c in pk["deals"] for p in c.gets]
    roster = [p for p in LG.roster(run.players, GWINNETT, 0) if id(p) not in gives] + gets
    saved = -pk["dsal"][0]
    spots = b["spots"] + len(gives) - len(gets)
    ss = O.signing_plan(run, inputs, b["money"], d, budget + saved, spots, 1.0, base=roster)
    par = LG.best_lineup(roster + [s.fa.player for s in ss], 0, run.repl).total
    strength = LG.strength(run.players, run.repl, 0)
    plan_sc = next(s for s in b["scenarios"] if s.direction == d and s.factor == 1.0 and s.budget == label)
    payroll = plan_sc.payroll[run.season] + pk["dsal"][0] + sum(s.bid.aav for s in ss) - sum(
        s.bid.aav for s in plan_sc.signings)
    return {"saved_2027_m": m(saved), "budget_m": m(budget + saved),
            "signings": [f"{s.fa.player.name} {s.bid.years}y ${s.bid.aav / 1e6:.1f}M" for s in ss],
            "par_2027": round(par, 1), "rank": ranks(par, strength, inputs), "payroll_2027_m": m(payroll),
            "over_line_m": m(payroll - b["money"].line(run.season))}


def find(run: Run, inputs: dict | None = None, block: list[BlockEntry] | None = None, max_targets: int = 120,
         signed: list[tuple[V.PlayerValue, int]] | None = None, budget_2027: float | None = None) -> dict:
    inputs = inputs or load_inputs()
    LG.apply_pitcher_roles(run.players, inputs)  # an SP or an RP, never both (Justin, Dec 29 2026, answer 4)
    f = Finder(run, inputs, block, signed, budget_2027)
    ideas = f.get_ideas(max_targets)
    listed = diversify(ideas, f.rz)
    strength = LG.strength(run.players, run.repl, 0)
    moves = f.moves()
    pk = package(f, sorted(listed + moves, key=lambda i: -i.score))
    return {"finder": f, "teams": f.teams, "block": f.block, "gw": f.gw, "all_ideas": ideas, "ideas": listed,
            "moves": moves, "bad": f.bad_contracts(), "young": f.young(), "sell": f.sellable(), "package": pk,
            "strength": strength, "rank_before": ranks(f.gw.par[0], strength, inputs),
            "rank_after": ranks(pk["par_2027"], strength, inputs)}


# --- rows ----------------------------------------------------------------------------------------------------------

def _names(ps: list[V.PlayerValue], ret: dict[int, float]) -> str:
    return " + ".join(p.name + (f" ({int(ret[id(p)] * 100)}% of salary covered)" if ret.get(id(p)) else "")
                      for p in ps) or "nothing"


def contract_text(p: V.PlayerValue) -> str:
    parts = []
    for yi in range(YEARS):
        if on_contract(p, yi):
            s = p.seasons[yi]
            parts.append(f"{s.year}:{m(s.salary)}" if s.status == "guaranteed" else f"{s.year}:{s.status}")
    return " ".join(parts)


def idea_rows(ideas: list[Idea], f: Finder) -> list[dict]:
    out = []
    for i in ideas:
        t = f.teams[i.partner]
        out.append({
            "kind": i.kind, "partner": i.partner, "partner_direction": t.direction, "why_direction": t.why,
            "partner_division": t.division, "gwinnett_gets": _names(i.gets, {}),
            "gwinnett_gives": _names(i.gives, i.retain),
            "gets_age": ",".join(str(int(p.age)) for p in i.gets if p.age),
            "gets_positions": ",".join(",".join(sorted(p.elig - {"UT", "DH"})) for p in i.gets),
            "gets_contract": "; ".join(contract_text(p) for p in i.gets),
            "gives_contract": "; ".join(contract_text(p) for p in i.gives),
            "on_trade_block": i.on_block, "gives_core": ", ".join(i.core),
            "gwinnett_gain_compete_m": m(i.gw_gain), "partner_gain_m": m(i.partner_gain),
            "partner_surplus_reading_m": m(i.partner_surplus), "partner_lineup_reading_m": m(i.partner_lineup),
            "neutral_balance_m": m(i.neutral), "may_look_lopsided": abs(i.neutral) > f.rz.lopsided,
            "lineup_par_2027": round(i.dpar_2027, 1), "fills_2027": i.fills,
            "partner_talent_ratio": i.talent_ratio,
            **{f"salary_change_{f.run.season + k}_m": m(v) for k, v in enumerate(i.dsal)},
            "fits_2027_budget": None if f.budget_2027 is None else i.dsal[0] <= f.budget_2027,
            "partner_said": " | ".join(t.wants),
        })
    return out


def team_rows(teams: dict[str, Team]) -> list[dict]:
    return [{"team": t.name, "rank": t.rank, "par_2027": round(t.par, 1), "division": t.division,
             "direction": t.direction, "why": t.why, "payroll_2027_m": m(t.payroll_2027),
             "said": " | ".join(t.wants)} for t in sorted(teams.values(), key=lambda t: t.rank)]


def package_rows(pk: dict, f: Finder) -> list[dict]:
    rows = idea_rows(pk["deals"], f)
    rows.append({"kind": "together", "gwinnett_gain_compete_m": m(pk["gain"]),
                 "lineup_par_2027": round(pk["dpar"][0], 1),
                 **{f"salary_change_{f.run.season + k}_m": m(v) for k, v in enumerate(pk["dsal"])}})
    return rows


def write(run: Run, res: dict, out_dir: str | Path = DEFAULT_OUT) -> dict[str, Path]:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    f: Finder = res["finder"]
    pre = f"trades-{run.season}-{run.variant}"
    paths = {
        "ideas": _csv(out / f"{pre}-ideas.csv", idea_rows(res["ideas"], f)),
        "all_ideas": _csv(out / f"{pre}-all-ideas.csv", idea_rows(res["all_ideas"], f)),
        "moves": _csv(out / f"{pre}-moves.csv", idea_rows(res["moves"], f)),
        "bad_contracts": _csv(out / f"{pre}-bad-contracts.csv", res["bad"]),
        "young": _csv(out / f"{pre}-young-talent.csv", res["young"]),
        "package": _csv(out / f"{pre}-package.csv", package_rows(res["package"], f)),
        "sellable": _csv(out / f"{pre}-sellable.csv", res["sell"]),
        "teams": _csv(out / f"{pre}-teams.csv", team_rows(res["teams"])),
    }
    pk = res["package"]
    summary = {
        "season": run.season, "variant": run.variant, "price_per_par": round(run.price["per_par"]),
        "realism": f.rz.__dict__, "block_players": len(res["block"]),
        "plan": res.get("plan"),
        "gwinnett_par_2027": round(f.gw.par[0], 1), "rank_before": res["rank_before"],
        "package": {"deals": [f"{_names(i.gets, {})} from {i.partner} for {_names(i.gives, i.retain)}"
                              for i in pk["deals"]],
                    "gain_compete_m": m(pk["gain"]), "par_2027_after": round(pk["par_2027"], 1),
                    "salary_change_m": [m(v) for v in pk["dsal"]], "rank_after": res["rank_after"]},
        "ideas": len(res["ideas"]), "ideas_before_diversity": len(res["all_ideas"]), "moves": len(res["moves"]),
        "respend": res.get("respend"),
        "core": sorted(f.core.values()),
        "note": "Ideas only: nothing is proposed or posted. League data stays out of git.",
    }
    p = out / f"{pre}-summary.json"
    write_atomic(p, json.dumps(summary, indent=2) + "\n")
    paths["summary"] = p
    return paths
