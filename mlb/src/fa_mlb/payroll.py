"""Gwinnett's money beyond 2027: the payroll 2027-2031 season by season, the tax room each year, and the money moves
that shape it (extensions, restructures, when to dump salary), under the AAA league's CBA.

Kyle, Wed Dec 16 2026, in the project chat: "lets do all of them. take your time and build them correct", to the
coordinator's list whose item 4 is "Plan money beyond 2027. Map the payroll for 2028 to 2031, with extensions, when to
dump salary and how much tax room is left." The write-up is docs/BASEBALL-MONEY.md. Nothing here is a move: a release,
an extension or a restructure is Kyle's call on FODS (a restructure through the offseason autopilot, on his Approve).

Inputs: the player values (`report.compute`, one scoring reading, playing-time model v1), FODS's rosters with the
contract changes since they were read (`leagues/baseball/money-plan.json` gwinnettRead, checked against FODS's Total
Payroll row), the money rules (`offseason-2027.json` money, release, extension, restructure, which quote the CBA), and
the plan in force (`offseason-moves.json`: the bid list's primaries and the tender list).

The pieces:
1. The book: every contract Gwinnett carries, season by season. Guaranteed salaries as FODS shows them (Cole's minus
   $18M in 2029 counts as FODS counts it; the plan shows 2029 without it too). Team-control and arbitration years are
   decided each winter: 2027 by the tender list in force; later years kept when the player's value that season covers
   their estimated cost (team control = the minimum; arbitration = a share of his value, the values model's), a
   team-control year also kept for the depth the tender list keeps. The bid list's primaries at their AAV for their
   years (and, beside, at their walk-aways). Minor leaguers off the 40-man cost nothing ("MiLB/Minors players do not
   count towards the salary cap").
2. Each season's payroll against the line, the room, the real dollars Kyle pays (buy-in plus tax at the offense the
   season would be: Gwinnett was over in 2026, so a 2027 over is its second straight) and the CBA's other penalties
   ($1M of international pool; $40M+ over moves the first pick back 10). Under three readings of the line, since AAA's
   runs a year behind MLB's and MLB's 2027-31 deal is not made: FODS's $244M, the owners' proposal, the players'.
3. Strength by season: Gwinnett's best daily lineup (points above replacement) from the players it controls that
   season, against every team's players under contract (the NL East rivals named), and the lineup slots left empty.
4. The moves, each on the year it belongs to:
   - Releases ("when to dump salary"): for each guaranteed contract, what a release in each league year saves (a
     quarter of that season and half of every later one: the CBA's 75% / 50% guarantee) against the production it gives
     up; the best league year, and the date it must happen by (the rollover into the next league year, after which
     the next season is charged 75%). A trade with up to 50% covered moves the same money only if a partner wants him.
   - Extensions: who can be extended in which offseason (at least a year left; a team-control or arbitration player
     marked unconfirmed, Justin's question 17 being open), priced by FODS's calculator (Justin, Dec 29 2026: not the
     CBA's 150%, which is shown beside) from his 3-year WAR as entered in money-plan.json, with the added years' value
     and the most 3-year WAR at which it still pays. A window whose WAR is not in is not priced and not counted.
   - Restructures: one a winter, once per contract (Woodruff and Cole are used), up to 50% of one season moved to
     another season of the same contract: the plan uses each winter's to bring a season under the line without
     pushing another over, else holds it.
5. The calendar: each league year's contracts ending, control calls, extensions, the restructure, release deadlines
   and the room left to buy with.
"""

from __future__ import annotations

import csv
import dataclasses
import json
import math
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import Path

from . import league as LG
from . import value as V
from .fods import _keys
from .money import Money, load_inputs, offenses
from .report import Run, model_inputs

GWINNETT = "Gwinnett Stripers"
REPO = Path(__file__).resolve().parents[3]
PLAN_FILE = REPO / "leagues/baseball/money-plan.json"
MOVES_FILE = REPO / "leagues/baseball/offseason-moves.json"
DEFAULT_OUT = Path("/mnt/project-files/mlb-money")
MODEL = "money-v1"


def m(x: float | None) -> float | None:
    return None if x is None else round(x / 1e6, 2)


def cf(name: str) -> str:
    return _keys(name)[1]


# --- inputs --------------------------------------------------------------------------------------------------------

def load_plan(path: str | Path | None = None) -> dict:
    return json.loads(Path(path or PLAN_FILE).read_text())


def load_moves(path: str | Path | None = None) -> dict:
    p = Path(path or MOVES_FILE)
    return json.loads(p.read_text()) if p.exists() else {}


def ceilings(plan: dict, inputs: dict, base: "Reading") -> dict[int, float]:
    """Kyle's payroll ceiling by season: offseason-2027.json's money.taxLine plus his budget.overMax, the one file the
    jobs read it from too (`gwinnettMoney` in @fa/rules, audit H-14), so the plan follows the number his cards set
    instead of a copy of it. Without a written line the baseline reading's line stands in. A plan may still name a
    season's ceiling outright."""
    c = plan.get("ceiling") or {}
    out = {int(k): float(v) for k, v in c.items() if k.isdigit()}
    season = c.get("season")
    over = (inputs.get("budget") or {}).get("overMax")
    if season is not None and over is not None and int(season) not in out:
        y = int(season)
        lines = (inputs.get("money") or {}).get("taxLine") or {}
        line = lines.get(str(y), lines.get("later"))
        out[y] = (float(line) if line else base.line_at(y)) + float(over)
    return out


@dataclass(frozen=True)
class Reading:
    """One reading of the league's future line and minimum salary (money-plan.json lines)."""
    key: str
    label: str
    line: dict[int, float]
    minimum: dict[int, float]

    def line_at(self, y: int) -> float:
        return self.line.get(y, self.line[max(self.line)])

    def min_at(self, y: int) -> float:
        return self.minimum.get(y, self.minimum[max(self.minimum)])

    def money(self, base: Money) -> Money:
        """The league's tax and buy-in math (`money.Money`) at this reading's line and minimum."""
        return dataclasses.replace(base, tax_line=dict(self.line), later_line=self.line[max(self.line)],
                                   min_salary=dict(self.minimum))


def readings(plan: dict) -> dict[str, Reading]:
    out = {}
    for k, v in plan["lines"].items():
        if isinstance(v, dict) and "taxLine" in v:
            out[k] = Reading(k, v["label"], {int(y): float(x) for y, x in v["taxLine"].items()},
                             {int(y): float(x) for y, x in v["minSalary"].items()})
    return out


def tenders_in_force(moves: dict) -> dict[str, tuple[str, float | None]]:
    """The tender list in force (offseason-moves.json `tenders`), name key -> (call, expected 2027 cost)."""
    t = moves.get("tenders") or {}
    out: dict[str, tuple[str, float | None]] = {}
    for key, call in (("tender", "Tender"), ("nonTender", "Non-tender"), ("decline", "Decline"),
                      ("matchOrDecline", "Match or decline")):
        for x in t.get(key) or []:
            name = x.get("player") if isinstance(x, dict) else x
            if name:
                exp = x.get("expected") if isinstance(x, dict) else None
                out[cf(name)] = (call, float(exp) if exp is not None else None)
    return out


def primaries(moves: dict) -> list[dict]:
    """The bid list's primaries (open now or answer): the signings the plan counts. Backups are asked only into room a
    lost primary leaves."""
    return [b for b in moves.get("bids") or [] if b.get("role", "primary") == "primary" and b.get("player")]


# --- FODS as it stands now -----------------------------------------------------------------------------------------

def apply_changes(run: Run, plan: dict) -> list[str]:
    """Put the contract changes since the rosters were read (money-plan.json gwinnettRead.contractChanges) on the run's
    players, and price their seasons again. Returns the names changed."""
    changes = plan.get("gwinnettRead", {}).get("contractChanges") or []
    by_id = {p.fods.fods_id: p for p in run.players if p.fods}
    done = []
    for c in changes:
        p = by_id.get(c["fodsId"])
        if p is None:
            raise SystemExit(f"money plan: {c['player']} ({c['fodsId']}) is not on the rosters read")
        for y in [y for y in p.fods.contract if y >= run.season]:
            del p.fods.contract[y]
        for y, v in c["contract"].items():
            p.fods.contract[int(y)] = float(v) if isinstance(v, (int, float)) else str(v)
        V.price([p], run.repl, run.price["per_par"], [s.year for s in p.seasons])
        done.append(p.name)
    return done


def check_payroll(deals: list["Deal"], plan: dict, tolerance: float = 1.0) -> dict[int, float]:
    """Gwinnett's guaranteed salaries by season against FODS's Total Payroll row (gwinnettRead.totalPayroll): the plan
    stops when they differ, since every number after rests on them."""
    want = {int(y): float(v) for y, v in plan.get("gwinnettRead", {}).get("totalPayroll", {}).items()}
    got = {y: sum(d.salary.get(y, 0.0) for d in deals if d.kind == "guaranteed") for y in want}
    off = {y: got[y] - want[y] for y in want if abs(got[y] - want[y]) > tolerance}
    if off:
        raise SystemExit("money plan: Gwinnett's guaranteed salaries differ from FODS's Total Payroll: "
                         + ", ".join(f"{y} {d:+,.0f}" for y, d in sorted(off.items()))
                         + " (read the roster again and update money-plan.json gwinnettRead)")
    return got


# --- 1. The book ---------------------------------------------------------------------------------------------------

@dataclass
class Deal:
    """One contract Gwinnett carries: guaranteed (FODS's salaries), signing (the bid list) or control (TC / ARB years,
    decided each winter)."""
    name: str
    fods_id: str | None
    kind: str
    player: V.PlayerValue | None
    salary: dict[int, float] = field(default_factory=dict)  # guaranteed or signed money by season (credits negative)
    control: dict[int, str] = field(default_factory=dict)  # season -> TC / ARBn as FODS shows it
    cost: dict[int, float] = field(default_factory=dict)  # control: each season's estimated cost
    kept: dict[int, bool] = field(default_factory=dict)  # control: kept that season
    why: dict[int, str] = field(default_factory=dict)  # control: the call's reason
    restructured: bool = False
    top_salary: float = 0.0  # the contract's highest paid season (the CBA's extension price base)
    walk_aav: float | None = None  # signing: the bid list's walk-away AAV

    def value(self, y: int) -> float:
        s = season_of(self.player, y)
        return s.value if s and self.player and self.player.proj else 0.0

    def par(self, y: int) -> float:
        s = season_of(self.player, y)
        return s.par if s and self.player and self.player.proj else 0.0

    def pay(self, y: int, credits: bool = True) -> float:
        if self.kind == "control":
            return self.cost.get(y, 0.0) if self.kept.get(y) else 0.0
        v = self.salary.get(y, 0.0)
        return v if credits or v > 0 else 0.0

    def on(self, y: int) -> bool:
        if self.kind == "control":
            return bool(self.kept.get(y))
        return self.salary.get(y, 0.0) > 0

    @property
    def paid_years(self) -> list[int]:
        return sorted(y for y, v in self.salary.items() if v > 0)

    @property
    def last(self) -> int | None:
        ys = self.paid_years if self.kind != "control" else sorted(self.control)
        return ys[-1] if ys else None


def season_of(p: V.PlayerValue | None, y: int) -> V.Season | None:
    if p is None:
        return None
    return next((s for s in p.seasons if s.year == y), None)


def control_cost(token: str, value: float, y: int, reading: Reading, plan: dict) -> float:
    share = plan["control"]["arbShare"]
    if token == "TC":
        return reading.min_at(y)
    return max(reading.min_at(y), float(share.get(token, share.get("ARB", 0.45))) * max(value, 0.0))


def real_life_token(name: str, y: int, token: str, plan: dict) -> str:
    """The arbitration year real life is in, where FODS's label runs ahead of it (money-plan.json control.realLife)."""
    rl = (plan["control"].get("realLife") or {}).get(name) or {}
    return rl.get(str(y), token)


def book(run: Run, plan: dict, moves: dict, reading: Reading, bid_price: str = "likely") -> list[Deal]:
    years = [int(y) for y in plan["years"]]
    season = years[0]
    calls = tenders_in_force(moves)
    used = {cf(n) for n in plan.get("restructuredBefore", {}).get("players", [])}
    deals: list[Deal] = []
    for p in run.players:
        if not p.fods or p.fods.team != GWINNETT:
            continue
        c = p.fods.contract
        sal = {y: float(v) for y, v in c.items() if isinstance(v, (int, float)) and y >= season and v != 0}
        toks = {y: v for y, v in c.items() if isinstance(v, str) and y >= season and (v == "TC" or v.startswith("ARB"))}
        top = max([float(v) for v in c.values() if isinstance(v, (int, float))] or [0.0])
        if any(v > 0 for v in sal.values()):
            deals.append(Deal(p.name, p.fods.fods_id, "guaranteed", p, salary=sal, restructured=cf(p.name) in used,
                              top_salary=top))
        elif toks:
            d = Deal(p.name, p.fods.fods_id, "control", p, control=toks)
            decide_control(d, calls, plan, reading, season)
            deals.append(d)
    # A free agent the bid list names is found by his FODS id (his last team's row, read before the rollover freed
    # him), else by name among the unrostered players.
    by_id = {p.fods.fods_id: p for p in run.players if p.fods and p.proj}
    byname = {cf(p.name): p for p in run.players if p.fods is None and p.proj}
    for b in primaries(moves):
        p = by_id.get(b.get("fodsId") or "") or byname.get(cf(b["player"]))
        if p is None:
            raise SystemExit(f"money plan: the bid list's {b['player']} is not in the values run")
        aav = float(b["walkAwayAav"] if bid_price == "walk-away" and b.get("walkAwayAav") else b["aav"])
        deals.append(Deal(b["player"], b.get("fodsId"), "signing", p,
                          salary={season + i: aav for i in range(int(b["years"]))}, top_salary=aav,
                          walk_aav=float(b["walkAwayAav"]) if b.get("walkAwayAav") else None))
    return deals


def decide_control(d: Deal, calls: dict, plan: dict, reading: Reading, season: int) -> None:
    """Each controlled season kept or let go (money-plan.json control.keepRule)."""
    call, expected = calls.get(cf(d.name), (None, None))
    gone = False
    depth = call == "Tender"
    for y in sorted(d.control):
        tok = d.control[y]
        if gone:
            d.kept[y], d.why[y] = False, "let go earlier"
            continue
        if y == season and call is not None:
            if call == "Tender":
                d.kept[y] = True
                d.cost[y] = expected if expected is not None else control_cost(tok, d.value(y), y, reading, plan)
                d.why[y] = "the tender list in force"
            else:
                d.kept[y], gone = False, True
                d.why[y] = f"{call.lower()} on the tender list in force"
            continue
        rl = real_life_token(d.name, y, tok, plan)
        cost = control_cost(rl, d.value(y), y, reading, plan)
        if rl.startswith("ARB") and d.kept.get(y - 1):
            cost = max(cost, d.cost.get(y - 1, 0.0))  # an arbitration salary does not go down (control.arbFloor)
        d.cost[y] = cost
        if d.value(y) >= cost and d.value(y) > 0:
            d.kept[y], d.why[y] = True, f"worth {m(d.value(y))}M at {m(cost)}M"
        elif tok == "TC" and depth:
            d.kept[y], d.why[y] = True, "team-control depth the tender list keeps, at the minimum"
        else:
            d.kept[y], gone = False, True
            d.why[y] = f"worth {m(d.value(y))}M, below his {m(cost)}M"


def minors(run: Run) -> list[V.PlayerValue]:
    """Gwinnett's minor leaguers off the 40-man with no contract from this season on: free on the payroll ("MiLB/Minors
    players do not count towards the salary cap"), in the lineup if they are good."""
    def contracted(p: V.PlayerValue) -> bool:
        return any(isinstance(v, (int, float)) and v != 0 or isinstance(v, str) and (v == "TC" or v.startswith("ARB"))
                   for y, v in p.fods.contract.items() if y >= run.season)
    return [p for p in run.players if p.fods and p.fods.team == GWINNETT and p.proj
            and p.fods.status == "minors_non40" and not contracted(p)]


# --- 2. Money by season --------------------------------------------------------------------------------------------

@dataclass
class Moves:
    """The plan's moves on top of the book: releases (league year), extensions (added seasons and AAV), restructures."""
    releases: list[dict] = field(default_factory=list)
    extensions: list[dict] = field(default_factory=list)
    restructures: list[dict] = field(default_factory=list)


def payroll(deals: list[Deal], years: list[int], moves: Moves | None = None, credits: bool = True
            ) -> tuple[dict[int, float], dict[int, dict[str, float]]]:
    """Each season's payroll and its parts (guaranteed, signings, control, extensions, dead money, credits)."""
    moves = moves or Moves()
    rel = {cf(r["player"]): r for r in moves.releases}
    ext = {cf(e["player"]): e for e in moves.extensions}
    shift = {}
    for r in moves.restructures:
        shift.setdefault(cf(r["player"]), []).append(r)
    parts = {y: {"guaranteed": 0.0, "signings": 0.0, "control": 0.0, "extensions": 0.0, "dead": 0.0,
                 "credits": 0.0} for y in years}
    for d in deals:
        k = cf(d.name)
        sal = dict(d.salary)
        for r in shift.get(k, []):
            sal[r["from"]] = sal.get(r["from"], 0.0) - r["amount"]
            sal[r["to"]] = sal.get(r["to"], 0.0) + r["amount"]
        for y in years:
            if d.kind == "control":
                parts[y]["control"] += d.pay(y)
                continue
            v = sal.get(y, 0.0)
            if v < 0:
                if credits:
                    parts[y]["credits"] += v
                continue
            if k in rel and y >= rel[k]["year"]:
                g = 0.75 if y == rel[k]["year"] else 0.5
                parts[y]["dead"] += g * v
                continue
            parts[y]["signings" if d.kind == "signing" else "guaranteed"] += v
        if k in ext:
            e = ext[k]
            for y in years:
                if e["from"] <= y <= e["to"]:
                    parts[y]["extensions"] += e["aav"]
    pay = {y: sum(parts[y].values()) for y in years}
    return pay, parts


def money_rows(pay: dict[int, float], parts: dict[int, dict[str, float]], reading: Reading, base: Money,
               prior_over: int, ceiling: dict[int, float] | None = None) -> list[dict]:
    mon = reading.money(base)
    off = offenses(pay, mon, min(pay), prior_over)
    rows = []
    for y in sorted(pay):
        line = reading.line_at(y)
        over = pay[y] - line
        o = off[y] if over > 0 else 0
        rows.append({
            "season": y, "reading": reading.key, "payroll_m": m(pay[y]),
            **{f"{k}_m": m(v) for k, v in parts[y].items()},
            "line_m": m(line), "room_m": m(-over),
            "ceiling_m": m((ceiling or {}).get(y)),
            "buy_in": mon.buy_in(pay[y], y), "tax": mon.tax(pay[y], y, off[y]),
            "real_dollars": mon.real_cost(pay[y], y, off[y]), "offense": o,
            "offense_if_over": off[y], "tax_if_10m_over": mon.tax(line + 10e6, y, off[y]),
            "tax_if_20m_over": mon.tax(line + 20e6, y, off[y]),
            "penalties": ("$1M off that season's international pool" if over > 0 else "")
            + ("; first draft pick back 10 slots" if over > 40e6 else ""),
        })
    return rows


# --- 3. Strength by season -----------------------------------------------------------------------------------------

def gw_players(deals: list[Deal], run: Run, y: int, moves: Moves | None = None,
               with_signings: bool = True) -> list[V.PlayerValue]:
    moves = moves or Moves()
    rel = {cf(r["player"]): r["year"] for r in moves.releases}
    ext = {cf(e["player"]): e for e in moves.extensions}
    out = []
    for d in deals:
        if d.player is None or not d.player.proj:
            continue
        if d.kind == "signing" and not with_signings:
            continue
        k = cf(d.name)
        if k in rel and y >= rel[k]:
            continue
        if d.on(y) or (k in ext and ext[k]["from"] <= y <= ext[k]["to"]):
            out.append(d.player)
    return out + [p for p in minors(run)]


def team_roster(run: Run, team: str, yi: int) -> list[V.PlayerValue]:
    """A team's players under contract in season index `yi`: a positive salary, team control, arbitration or an unsigned
    minor-league deal (a credit such as Cole's minus $18M is no player)."""
    out = []
    for p in run.players:
        if not LG.on_team(p, team, yi):
            continue
        s = p.seasons[yi]
        if s.status == "guaranteed" and (s.salary or 0) <= 0:
            continue
        out.append(p)
    return out


def strength(run: Run, deals: list[Deal], years: list[int], inputs: dict, moves: Moves | None = None) -> list[dict]:
    """Each season: every team's best lineup from its players under contract, Gwinnett's from its book (with and
    without the bid list), ranks in the league and the NL East."""
    div = next((v for k, v in inputs["divisions"].items() if isinstance(v, list) and GWINNETT in v), [])
    rows = []
    for yi, y in enumerate(years):
        teams = {}
        for t in LG.team_names(run.players):
            if t == GWINNETT:
                continue
            teams[t] = LG.best_lineup(team_roster(run, t, yi), yi, run.repl).total
        lu = LG.best_lineup(gw_players(deals, run, y, moves), yi, run.repl)
        bare = LG.best_lineup(gw_players(deals, run, y, moves, with_signings=False), yi, run.repl).total
        gw = lu.total
        rivals = sorted(((t, v) for t, v in teams.items() if t in div), key=lambda x: -x[1])
        rows.append({
            "season": y, "gwinnett_par": round(gw, 1), "gwinnett_par_without_bids": round(bare, 1),
            "league_rank": 1 + sum(1 for v in teams.values() if v > gw),
            "division_rank": 1 + sum(1 for t, v in rivals if v > gw),
            "best_rival": rivals[0][0] if rivals else "", "best_rival_par": round(rivals[0][1], 1) if rivals else 0.0,
            "rivals": {t: round(v, 1) for t, v in rivals},
            "league_median_par": round(sorted(teams.values())[len(teams) // 2], 1) if teams else 0.0,
            "holes": holes(lu),
        })
    return rows


def holes(lu: LG.Lineup) -> list[str]:
    """The lineup slots no player fills above replacement."""
    want = list(LG.HIT_SLOTS)
    for sl, _, _ in lu.hitters:
        if sl in want:
            want.remove(sl)
    sp = sum(1 for sl, _, _ in lu.pitchers if sl == "SP")
    rp = sum(1 for sl, _, _ in lu.pitchers if sl == "RP")
    return want + ["SP"] * max(0, LG.SP_SLOTS - sp) + ["RP"] * max(0, LG.RP_SLOTS - rp)


# --- 4a. Releases --------------------------------------------------------------------------------------------------

def rollover(plan: dict, season: int) -> date:
    """The day FODS rolls into league year `season` (money-plan.json rollover: Dec 12 of the year before)."""
    mo, d = (int(x) for x in plan["rollover"]["monthDay"].split("-"))
    return date(season - 1, mo, d)


def release_options(deals: list[Deal], years: list[int], inputs: dict, plan: dict) -> list[dict]:
    """For each guaranteed contract and each league year it is still paid in: what a release then saves (the CBA's 75%
    of that season and 50% of each later one stay owed) against the production given up."""
    cur, fut = float(inputs["release"]["currentSeason"]), float(inputs["release"]["futureSeasons"])
    rows = []
    for d in deals:
        if d.kind != "guaranteed":
            continue
        paid = [y for y in d.paid_years if y >= years[0]]
        for L in paid:
            saved = {y: (1 - (cur if y == L else fut)) * d.salary[y] for y in paid if y >= L}
            lost = {y: ext_value(d, y, years) for y in paid if y >= L}
            rows.append({
                "player": d.name, "league_year": L, "contract": " ".join(f"{y}:{m(d.salary[y])}" for y in paid),
                "saves_m": m(sum(saved.values())), "gives_up_m": m(sum(lost.values())),
                "net_m": m(sum(saved.values()) - sum(lost.values())),
                "saves_by_season": {y: m(v) for y, v in saved.items()},
                "dead_by_season": {y: m(d.salary[y] - v) for y, v in saved.items()},
                "release_by": (rollover(plan, L + 1) - timedelta(days=1)).isoformat(),
                "current_season_counts": (f"the {L} saving counts only if he is released before {L}'s next bill (the "
                                          "league bills after free agency, trades and the draft, and never refunds a "
                                          "payroll that drops)") if L == years[0] else "",
                "frees_40": bool(d.player and d.player.fods and d.player.fods.status in ("active_26", "40man_minors")),
            })
    return rows


def pick_releases(rows: list[dict], plan: dict, today: date) -> list[dict]:
    """The plan's dumps (money-plan.json dump): per player the league year with the best net; on the plan when that net
    is at least `minNet` and the production given up is at most a quarter of the money saved. A league year already
    past cannot be chosen."""
    min_net = float(plan["dump"]["minNet"]) / 1e6
    share = float(plan["dump"].get("maxGiveUpShare", 0.25))
    best: dict[str, dict] = {}
    for r in rows:
        if date.fromisoformat(r["release_by"]) < today:  # that league year has rolled over
            continue
        b = best.get(r["player"])
        if b is None or r["net_m"] > b["net_m"] + 1e-9:
            best[r["player"]] = r
    out = []
    for r in sorted(best.values(), key=lambda r: -r["net_m"]):
        ok = r["net_m"] >= min_net and r["gives_up_m"] <= share * r["saves_m"]
        out.append({**r, "year": r["league_year"], "on_plan": ok})
    return out


# --- 4b. Extensions ------------------------------------------------------------------------------------------------

def life_cap(age: float | None, inputs: dict, max_years: int = 8) -> int:
    """How many seasons an extension may add for a player of `age` in the first added season (money-plan.json
    extension.maxAddedYearsNote): the CBA's 8 under 30, else the life-like caps the planner uses for free agents."""
    a = age if age is not None else 30
    if a < 30:
        return max_years
    caps = inputs["freeAgency"].get("lifeLike", {}).get("maxYearsByAge", {})
    for k in sorted(caps, key=int, reverse=True):
        if a >= int(k):
            return max(1, min(max_years, int(caps[k])))
    return min(5, max_years)


def tail_factor(age: float | None) -> float:
    """A season past the values' last one is worth this much of the season before, by the age he is that season."""
    a = age if age is not None else 30
    return 1.0 if a < 30 else (0.9 if a < 34 else 0.8)


def ext_value(d: Deal, y: int, years: list[int]) -> float:
    """His value in season `y`: the values model's through its last season, then carried forward by age."""
    if y <= years[-1]:
        return d.value(y)
    v = d.value(years[-1])
    age0 = d.player.age if d.player else None
    for k in range(years[-1] + 1, y + 1):
        v *= tail_factor(None if age0 is None else age0 + (k - years[0]))
    return v


def fods_aav(war3: float, n: int, rate_m: float, decay: list[float], min_aav: float) -> float:
    """FODS's calculator (offseason-2027.json extension.fods): a 3-year WAR total x the base rate for his role x the
    decay for `n` added years, at least the minimum."""
    return max(min_aav, war3 * rate_m * 1e6 * decay[min(n, len(decay)) - 1])


def fods_war3(d: Deal, window: int, years: list[int], plan: dict) -> tuple[float | None, str]:
    """The 3-year WAR FODS's calculator would take in the offseason before `window`, from money-plan.json
    extension.war, and how it was reached; None when it cannot be priced yet (a season not played, or a WAR not
    entered)."""
    ext = plan["extension"]
    seasons = [window - 3, window - 2, window - 1]
    if seasons[-1] >= years[0]:
        return None, f"his {seasons[-1]} is not played yet"
    entry = ext.get("war", {}).get(d.name)
    if not entry:
        return None, "no WAR entered"
    rows = {int(k): v for k, v in entry.get("seasons", {}).items()}
    pitcher = d.player is not None and d.player.role in ("SP", "RP")
    if pitcher:
        got = []
        for y in seasons:
            r = rows.get(y)
            if r is None:
                return None, f"no {y} entered"
            if "war" in r:
                got.append(float(r["war"]))
            elif float(r.get("ip", 0) or 0) == 0:
                got.append(0.0)  # no MLB innings that season: nothing to count
            else:
                return None, f"no {y} WAR entered"
        return sum(got), f"FanGraphs WAR {seasons[0]}-{seasons[-1]}: {' + '.join(f'{w:g}' for w in got)}"
    need = int(ext.get("qualifyingPa", 400))
    if any(y not in rows or "pa" not in rows[y] for y in seasons):
        return None, "plate appearances not entered"
    q = [y for y in seasons if int(rows[y]["pa"]) >= need]
    if not q:
        return 0.0, f"no {seasons[0]}-{seasons[-1]} season of {need}+ PA, so FODS's calculator gives its minimum"
    if any("war" not in rows[y] for y in q):
        return None, f"no WAR entered for {', '.join(str(y) for y in q if 'war' not in rows[y])}"
    mult = {1: 3.0, 2: 1.5, 3: 1.0}[len(q)]
    wars = [float(rows[y]["war"]) for y in q]
    kinds = "; ".join(sorted({str(rows[y].get("warKind", "Baseball-Reference oWAR")) for y in q}))
    span = f"{seasons[0]}-{seasons[-1]}"
    if len(q) == 1:
        how = f"{q[0]}'s {wars[0]:g} x 3, his only {span} season of {need}+ PA; {kinds}"
    elif len(q) == 2:
        how = f"({wars[0]:g} + {wars[1]:g}) x 1.5, {q[0]} and {q[1]} his {span} seasons of {need}+ PA; {kinds}"
    else:
        how = f"{' + '.join(f'{w:g}' for w in wars)}, {span}; {kinds}"
    return sum(wars) * mult, how


def extension_options(deals: list[Deal], years: list[int], inputs: dict, plan: dict, moves: Moves | None = None
                      ) -> list[dict]:
    """Every extension in the plan's seasons, priced by FODS's calculator in each offseason whose WAR is in (Justin,
    Dec 29 2026: the calculator, not the CBA's 150%), with the most 3-year WAR at which it still pays in every
    window. A team-control or arbitration player is marked unconfirmed (question 17 is open)."""
    ext = inputs["extension"]
    fods = ext["fods"]
    rate, decay, min_aav = fods["baseRateMillionsPerWar"], fods["decay"], float(fods.get("minAav", 760_000))
    mult = float(plan["extension"].get("cbaMultiple", 1.5))
    floor = float(plan["extension"].get("minSurplus", 1e6))
    released = {cf(r["player"]) for r in (moves.releases if moves else [])}
    rows = []
    for d in deals:
        if d.player is None or not d.player.proj or cf(d.name) in released or d.kind == "signing":
            continue
        if d.kind == "guaranteed":
            last = d.last
            if last is None or last < years[0]:
                continue
            windows, cba_base = list(range(years[0], last + 1)), d.top_salary
            cba_basis = f"150% of his top salary (${m(d.top_salary)}M)"
        else:
            arb = sorted(y for y, t in d.control.items() if t.startswith("ARB"))
            if not arb or not d.kept.get(arb[-1]):
                continue  # never reaches a final arbitration year he is kept in
            last = arb[-1]
            if any(not d.kept.get(y) for y in d.control if y <= last):
                continue
            windows, cba_base = list(range(years[0], last + 1)), d.cost.get(last, 0.0)
            cba_basis = f"150% of his {last} arbitration salary (an estimate: ${m(cba_base)}M)"
        kind = "SP" if d.player.role == "SP" else ("RP" if d.player.role == "RP" else "hitter")
        age_then = (d.player.age + (last + 1 - years[0])) if d.player.age is not None else None
        cap = life_cap(age_then, inputs, int(plan["extension"].get("maxAddedYears", 8)))
        lengths = [list(range(last + 1, last + 1 + n)) for n in range(1, cap + 1)]
        vals = {y: ext_value(d, y, years) for y in lengths[-1]}

        def surplus(aav: float, ys: list[int]) -> float:
            return sum(max(vals[y] - aav, -0.5 * aav) for y in ys)

        # The most 3-year WAR at which some length still clears minSurplus (None: not even FODS's minimum does).
        up_to = None
        for ys in lengths:
            n = len(ys)
            if surplus(fods_aav(0.0, n, rate[kind], decay, min_aav), ys) < floor:
                continue
            lo, hi = 0.0, 100.0
            for _ in range(60):
                mid = (lo + hi) / 2
                lo, hi = (mid, hi) if surplus(fods_aav(mid, n, rate[kind], decay, min_aav), ys) >= floor else (lo, mid)
            up_to = lo if up_to is None else max(up_to, lo)
        per_window = []
        for w in windows:
            war3, how = fods_war3(d, w, years, plan)
            opt = {"window": w, "war3": None if war3 is None else round(war3, 2), "war_basis": how,
                   "worth_up_to_war": None if up_to is None else round(up_to, 1)}
            if war3 is not None:
                best = max(((len(ys), surplus(fods_aav(war3, len(ys), rate[kind], decay, min_aav), ys), ys)
                            for ys in lengths), key=lambda t: t[1])
                n, sur, ys = best
                opt.update({"years": n, "from": ys[0], "to": ys[-1], "aav": fods_aav(war3, n, rate[kind], decay, min_aav),
                            "surplus": sur})
            per_window.append(opt)
        priced = [o for o in per_window if "surplus" in o]
        # The window the plan names: the priced one worth most (ties to the latest, a season more to watch him);
        # else the first, unpriced.
        pick = max(priced, key=lambda o: (round(o["surplus"], 2), o["window"])) if priced else per_window[0]
        n = pick.get("years") or 1
        ys = lengths[n - 1]
        aav = pick.get("aav")
        cba_aav = mult * cba_base
        rows.append({
            "player": d.name, "age": int(d.player.age) if d.player.age else None, "kind": d.kind,
            "confirmed": d.kind == "guaranteed",
            "contract_ends": last, "windows": windows,
            "priced_windows": [{"window": o["window"], "surplus_m": m(o["surplus"]), "aav_m": m(o["aav"]),
                                "from": o["from"], "to": o["to"], "years": o["years"]}
                               for o in sorted(priced, key=lambda o: (-round(o["surplus"], 2), -o["window"]))],
            "latest_window": windows[-1], "window_named": pick["window"],
            "decide_by": "the end of the " + str(pick["window"]) + " offseason (before Opening Day "
                         + str(pick["window"]) + ")",
            "adds": f"{ys[0]}-{ys[-1]}" if n > 1 else str(ys[0]), "from": ys[0], "to": ys[-1], "years": n,
            "aav_m": m(aav) if aav is not None else None,
            "price_basis": (f"FODS's calculator at a 3-year WAR of {pick['war3']:g} ({pick['war_basis']})"
                            if aav is not None else f"not priced: {pick['war_basis']}"),
            "war3": pick["war3"], "value_m": [m(vals[y]) for y in ys],
            "surplus_m": m(pick["surplus"]) if aav is not None else None,
            "fods_breakeven_war": None if up_to is None else round(up_to, 1),
            "cba_aav_m": m(cba_aav), "cba_basis": cba_basis,
            "cba_surplus_m": m(max((surplus(cba_aav, y2) for y2 in lengths), default=0.0)),
            "by_window": [{k: (m(v) if k in ("aav", "surplus") else v) for k, v in o.items()} for o in per_window],
        })
    rows.sort(key=lambda r: (r["surplus_m"] is None, -(r["surplus_m"] or 0), -(r["fods_breakeven_war"] or -1)))
    return rows


def pick_extensions(rows: list[dict], plan: dict, inputs: dict) -> list[dict]:
    """The plan's extensions: priced by FODS's calculator and worth at least `minSurplus`, two an offseason at most
    (the CBA), each in its best priced window (ties to the latest)."""
    lim = int(inputs["extension"].get("perOffseason", 2))
    floor = float(plan["extension"].get("minSurplus", 1e6)) / 1e6
    taken: dict[int, int] = {}
    out = []
    for r in rows:
        if r.get("surplus_m") is None or r["surplus_m"] < floor:
            continue
        options = r.get("priced_windows") or [{"window": y, "surplus_m": r["surplus_m"]} for y in reversed(r["windows"])]
        o = next((o for o in options if o["surplus_m"] >= floor and taken.get(o["window"], 0) < lim), None)
        if o is None:
            continue
        taken[o["window"]] = taken.get(o["window"], 0) + 1
        out.append({**r, **{k: v for k, v in o.items() if k != "window"}, "window": o["window"],
                    "aav": o.get("aav_m", r["aav_m"]) * 1e6})
    return out


# --- 4c. Restructures ----------------------------------------------------------------------------------------------

def over_total(pay: dict[int, float], reading: Reading, ys: list[int]) -> float:
    return sum(max(0.0, pay[y] - reading.line_at(y)) for y in ys)


def restructure_options(deals: list[Deal], pay: dict[int, float], L: int, years: list[int], reading: Reading,
                        moves: Moves, step: float = 10_000.0) -> list[dict]:
    """Every legal restructure in league year L's offseason: up to half of one season's salary to another season of
    the same contract, both from L on, on a contract never restructured (counting the plan's own)."""
    used = {cf(r["player"]) for r in moves.restructures}
    released = {cf(r["player"]): r["year"] for r in moves.releases}
    ys = [y for y in years if y >= L]
    rows = []
    for d in deals:
        if d.kind not in ("guaranteed", "signing") or d.restructured or cf(d.name) in used:
            continue
        if cf(d.name) in released and released[cf(d.name)] <= L:
            continue
        paid = [y for y in d.paid_years if y >= L]
        if len(paid) < 2:
            continue
        for fy in paid:
            for ty in paid:
                if ty == fy or fy not in pay:
                    continue
                full = 0.5 * d.salary[fy]
                need = pay[fy] - reading.line_at(fy)
                amt = min(full, math.ceil(need / step) * step) if need > 0 else full
                after = dict(pay)
                after[fy] -= amt
                if ty in after:
                    after[ty] += amt
                before_over = over_total(pay, reading, ys)
                rows.append({
                    "league_year": L, "player": d.name, "from": fy, "to": ty, "amount": amt, "amount_m": m(amt),
                    "over_before_m": m(before_over), "over_after_m": m(over_total(after, reading, ys)),
                    "new_over": [y for y in ys if after[y] > reading.line_at(y) >= pay[y]],
                    "min_room_after_m": m(min(reading.line_at(y) - after[y] for y in ys)),
                })
    rows.sort(key=lambda r: (r["over_after_m"], -r["min_room_after_m"]))
    return rows


def plan_restructures(deals: list[Deal], years: list[int], reading: Reading, moves: Moves, credits: bool = True
                      ) -> tuple[list[dict], list[dict]]:
    """One restructure a winter from 2028 (2027's is Woodruff's): the move that most reduces the money over the line
    in the seasons from then on without putting a new season over; none when no season is over."""
    picked, every = [], []
    for L in years[1:]:
        pay, _ = payroll(deals, years, moves, credits)
        opts = restructure_options(deals, pay, L, years, reading, moves)
        every += opts
        ok = [o for o in opts if not o["new_over"] and o["over_after_m"] < o["over_before_m"]]
        if ok:
            best = min(ok, key=lambda o: (o["over_after_m"], -o["min_room_after_m"], o["to"]))
            moves.restructures.append(best)
            picked.append(best)
    return picked, every


# --- the plan ------------------------------------------------------------------------------------------------------

def build(run: Run, inputs: dict | None = None, plan: dict | None = None, moves: dict | None = None,
          today: date | None = None) -> dict:
    inputs = inputs or load_inputs()
    LG.apply_pitcher_roles(run.players, inputs)  # an SP or an RP, never both (Justin, Dec 29 2026, answer 4)
    plan = plan or load_plan()
    moves = load_moves() if moves is None else moves
    today = today or date.today()
    years = [int(y) for y in plan["years"]]
    reads = readings(plan)
    base_key = plan["lines"]["baseline"]
    base = reads[base_key]
    mon = Money.from_inputs(inputs)
    changed = apply_changes(run, plan)
    deals = book(run, plan, moves, base)
    check_payroll(deals, plan)
    prior = len([y for y in plan["priorOver"]["seasons"] if int(y) == years[0] - 1])
    ceiling = ceilings(plan, inputs, base)

    as_is, parts_as_is = payroll(deals, years)
    rel_rows = release_options(deals, years, inputs, plan)
    rel_pick = pick_releases(rel_rows, plan, today)
    mv = Moves(releases=[{"player": r["player"], "year": r["year"]} for r in rel_pick if r["on_plan"]])
    ext_rows = extension_options(deals, years, inputs, plan, mv)
    mv.extensions = [{"player": e["player"], "from": e["from"], "to": e["to"], "aav": e["aav"],
                      "window": e["window"]} for e in pick_extensions(ext_rows, plan, inputs)]
    rs_pick, rs_rows = plan_restructures(deals, years, base, mv)
    planned, parts_planned = payroll(deals, years, mv)

    money = {"as_is": {}, "planned": {}}
    for k, rd in reads.items():
        d_k = deals if k == base_key else book(run, plan, moves, rd)
        p1, q1 = payroll(d_k, years)
        p2, q2 = payroll(d_k, years, mv)
        money["as_is"][k] = money_rows(p1, q1, rd, mon, prior, ceiling)
        money["planned"][k] = money_rows(p2, q2, rd, mon, prior, ceiling)
    walk = book(run, plan, moves, base, bid_price="walk-away")
    mv_walk = Moves(releases=list(mv.releases), extensions=list(mv.extensions), restructures=list(mv.restructures))
    rs_walk, _ = plan_restructures(walk, years, base, mv_walk)
    pw, qw = payroll(walk, years, mv_walk)
    no_credit, qn = payroll(deals, years, mv, credits=False)
    sens = {"walk_away": money_rows(pw, qw, base, mon, prior, ceiling),
            "no_cole_credit": money_rows(no_credit, qn, base, mon, prior, ceiling)}
    sens_moves = {"walk_away": {"restructures": rs_walk}}

    st_as_is = strength(run, deals, years, inputs)
    st_planned = strength(run, deals, years, inputs, mv)
    market = market_price(run, inputs, deals, years)
    return {
        "season": years[0], "years": years, "today": today.isoformat(), "plan": plan, "inputs": inputs,
        "changed": changed, "deals": deals, "moves": mv, "baseline": base_key, "readings": reads,
        "payroll_as_is": as_is, "payroll_planned": planned, "parts_as_is": parts_as_is, "parts_planned": parts_planned,
        "money": money, "sensitivity": sens, "sensitivity_moves": sens_moves, "releases": rel_rows, "release_picks": rel_pick,
        "extensions": ext_rows, "restructures": rs_rows, "restructure_picks": rs_pick,
        "strength_as_is": st_as_is, "strength": st_planned, "market": market,
        "rival_money": rival_money(run, inputs, years, base),
        "calendar": calendar(deals, years, mv, rel_pick, rs_pick, planned, base, plan),
        "ceiling": ceiling,
    }


def market_price(run: Run, inputs: dict, deals: list[Deal], years: list[int]) -> dict:
    """What a point above replacement costs: the league's price (its market contracts), the 2026 market's share of it
    (bidStrategy.marketFactor), and the bid list's own (its 2027 points over its 2027 AAV)."""
    factor = float(inputs.get("bidStrategy", {}).get("marketFactor", 0.62))
    y = years[0]
    with_b = LG.best_lineup(gw_players(deals, run, y), 0, run.repl).total
    without = LG.best_lineup(gw_players(deals, run, y, with_signings=False), 0, run.repl).total
    spent = sum(d.salary.get(y, 0.0) for d in deals if d.kind == "signing")
    gain = with_b - without
    return {"per_par": run.price["per_par"], "factor": factor, "market_per_par": run.price["per_par"] * factor,
            "bid_list_per_par": spent / gain if gain > 0 else None, "bid_list_par": round(gain, 1),
            "bid_list_aav_m": m(spent)}


def rival_money(run: Run, inputs: dict, years: list[int], reading: Reading) -> list[dict]:
    """The NL East rivals' FODS Total Payroll by season (the rosters read) and their room under the line."""
    div = next((v for k, v in inputs["divisions"].items() if isinstance(v, list) and GWINNETT in v), [])
    rows = []
    for t in run.teams:
        if t["team"] not in div or t["team"] == GWINNETT:
            continue
        tot = (t.get("payroll") or {}).get("Total Payroll") or {}
        rows.append({"team": t["team"], **{f"payroll_{y}_m": m(float(tot.get(str(y), 0.0))) for y in years},
                     **{f"room_{y}_m": m(reading.line_at(y) - float(tot.get(str(y), 0.0))) for y in years}})
    return rows


# --- 5. The calendar -----------------------------------------------------------------------------------------------

def calendar(deals: list[Deal], years: list[int], mv: Moves, rel: list[dict], rs: list[dict],
             pay: dict[int, float], reading: Reading, plan: dict) -> list[dict]:
    """Each league year's money moves, in the order they come up."""
    out = []
    for L in years:
        start = rollover(plan, L)
        ending = [d for d in deals if d.kind in ("guaranteed", "signing") and d.last == L - 1]
        lets_go = [d for d in deals if d.kind == "control" and d.kept.get(L - 1) and not d.kept.get(L) and L in d.control]
        keeps = [d for d in deals if d.kind == "control" and d.kept.get(L)]
        items = []
        if ending:
            items.append(("contracts end", ", ".join(f"{d.name} ({m(d.salary[L - 1])}M)" for d in ending)))
        if L > years[0] and (keeps or lets_go):
            items.append(("control calls", f"keep {len(keeps)} for {m(sum(d.cost.get(L, 0) for d in keeps))}M"
                          + (f"; let go {', '.join(d.name for d in lets_go)}" if lets_go else "")))
        for e in mv.extensions:
            if e["window"] == L:
                items.append(("extend", f"{e['player']}: {e['to'] - e['from'] + 1} more seasons ({e['from']}-{e['to']}) "
                              f"at {m(e['aav'])}M a year"))
        for r in rs:
            if r["league_year"] == L:
                items.append(("restructure", f"{r['player']}: {r['amount_m']}M of {r['from']} moved to {r['to']}"))
        for r in rel:
            if r["on_plan"] and r["year"] == L:
                items.append(("release", f"{r['player']}: by {r['release_by']} (saves {r['saves_m']}M, gives up "
                              f"{r['gives_up_m']}M)"))
        items.append(("room", f"{m(reading.line_at(L) - pay[L])}M under the {m(reading.line_at(L))}M line"
                      if pay[L] <= reading.line_at(L) else
                      f"{m(pay[L] - reading.line_at(L))}M over the {m(reading.line_at(L))}M line"))
        for what, text in items:
            out.append({"league_year": L, "opens": start.isoformat(), "what": what, "text": text})
    return out


# --- writing -------------------------------------------------------------------------------------------------------

def _csv(path: Path, rows: list[dict]) -> Path:
    if not rows:
        path.write_text("")
        return path
    cols: list[str] = []
    for r in rows:
        for k in r:
            if k not in cols:
                cols.append(k)
    with path.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        for r in rows:
            w.writerow({k: (json.dumps(v) if isinstance(v, (dict, list)) else v) for k, v in r.items()})
    return path


def deal_rows(b: dict) -> list[dict]:
    rows = []
    for d in b["deals"]:
        r = {"player": d.name, "kind": d.kind, "age": int(d.player.age) if d.player and d.player.age else None,
             "restructured": d.restructured}
        for y in b["years"]:
            if d.kind == "control":
                r[f"{y}"] = (f"{d.control.get(y, '')} {m(d.cost.get(y))}M {'kept' if d.kept.get(y) else 'out'}"
                             if y in d.control else "")
            else:
                r[f"{y}"] = m(d.salary.get(y)) if y in d.salary else ""
            r[f"value_{y}_m"] = m(d.value(y))
        rows.append(r)
    rows.sort(key=lambda r: (r["kind"], -(sum((r[f"value_{y}_m"] or 0) for y in b["years"]))))
    return rows


def write(run: Run, b: dict, out_dir: str | Path = DEFAULT_OUT) -> dict[str, Path]:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    tag = f"money-{b['season']}-{run.variant}"
    paths = {}
    years_rows = []
    for which in ("as_is", "planned"):
        for k, rows in b["money"][which].items():
            years_rows += [{"plan": which, **r} for r in rows]
    for k, rows in b["sensitivity"].items():
        years_rows += [{"plan": f"planned, {k.replace('_', ' ')}", **r} for r in rows]
    paths["years"] = _csv(out / f"{tag}-years.csv", years_rows)
    paths["book"] = _csv(out / f"{tag}-book.csv", deal_rows(b))
    paths["releases"] = _csv(out / f"{tag}-releases.csv", b["releases"])
    paths["extensions"] = _csv(out / f"{tag}-extensions.csv", b["extensions"])
    paths["restructures"] = _csv(out / f"{tag}-restructures.csv", b["restructures"][:200])
    paths["strength"] = _csv(out / f"{tag}-strength.csv",
                             [{"plan": "as is", **r} for r in b["strength_as_is"]]
                             + [{"plan": "planned", **r} for r in b["strength"]])
    paths["calendar"] = _csv(out / f"{tag}-calendar.csv", b["calendar"])
    paths["rivals"] = _csv(out / f"{tag}-rivals.csv", b["rival_money"])
    s = summary(run, b)
    p = out / f"{tag}-summary.json"
    p.write_text(json.dumps(s, indent=2, ensure_ascii=False))
    paths["summary"] = p
    return paths


def summary(run: Run, b: dict) -> dict:
    base = b["baseline"]
    return {
        "model": MODEL, "season": b["season"], "today": b["today"], "variant": run.variant,
        # The run's projection inputs, as the values summary records them (audit BUG-072).
        **model_inputs(run),
        "price_per_par": round(run.price["per_par"]), "market": b["market"],
        "contract_changes_applied": b["changed"],
        "money_as_is": b["money"]["as_is"][base], "money_planned": b["money"]["planned"][base],
        "money_planned_by_reading": {k: v for k, v in b["money"]["planned"].items()},
        "sensitivity": b["sensitivity"], "sensitivity_moves": b["sensitivity_moves"],
        "releases": [r for r in b["release_picks"]],
        "extensions": [e for e in pick_extensions(b["extensions"], b["plan"], b["inputs"])],
        "extension_options": b["extensions"][:15],
        "restructures": b["restructure_picks"],
        "strength_as_is": b["strength_as_is"], "strength_planned": b["strength"],
        "rival_money": b["rival_money"], "calendar": b["calendar"],
    }


def fixture(run: Run, b: dict) -> dict:
    """The plan in the shape the TypeScript jobs read (`@fa/planner` mlb/money.ts): per contract each season's money
    and value, the plan's moves and the readings of the line, so the morning build can put FODS's newest read under
    it (fixtures/models/mlb-money-<season>.json)."""
    yrs = b["years"]
    deals = []
    for d in b["deals"]:
        x: dict = {"name": d.name, "kind": d.kind, "value": {str(y): m(d.value(y)) for y in yrs}}
        if d.fods_id:
            x["fodsId"] = d.fods_id
        if d.kind == "control":
            x["control"] = {str(y): t for y, t in d.control.items()}
            x["cost"] = {str(y): m(c) for y, c in d.cost.items()}
            x["kept"] = {str(y): bool(k) for y, k in d.kept.items()}
        else:
            x["salary"] = {str(y): m(v) for y, v in d.salary.items()}
        deals.append(x)
    plan = b["plan"]
    inputs = model_inputs(run)
    return {
        "season": b["season"], "years": yrs, "modelDate": b["today"], "model": MODEL,
        "source": f"fa-mlb money ({run.variant} scoring, playing time {inputs['playing_time']}"
                  + (f", rates {' + '.join(inputs['rate_models'])}" if inputs["rate_models"] else "")
                  + (f", replacement from {inputs['replacement_source']}" if inputs["replacement_source"] else "")
                  + f", later seasons aged by {inputs['later_aging']}"
                  + "): mlb/src/fa_mlb/payroll.py, docs/BASEBALL-MONEY.md",
        # The same record as a table (audit BUG-072), so two runs priced apart show which input differed.
        "inputs": inputs,
        "baseline": b["baseline"],
        "readings": {k: {"label": r.label, "line": {str(y): r.line_at(y) for y in yrs},
                         "minimum": {str(y): r.min_at(y) for y in yrs}} for k, r in b["readings"].items()},
        "priorOver": [int(y) for y in plan["priorOver"]["seasons"]],
        "ceiling": {str(y): round(v) for y, v in b["ceiling"].items()},
        # Each reading's own minimum salary prices the control years differently: what that moves each season's planned
        # payroll from the baseline's, so the jobs show every reading's room on its own minimum.
        "readingAdjust": {k: {str(r["season"]): round(r["payroll_m"] - base_r["payroll_m"], 2)
                              for r, base_r in zip(rows, b["money"]["planned"][b["baseline"]])}
                          for k, rows in b["money"]["planned"].items()},
        "pricePerPar": round(run.price["per_par"]),
        "marketPerPar": round(b["market"]["market_per_par"]),
        "deals": deals,
        "moves": {"releases": [{k: r[k] for k in ("player", "year", "release_by", "saves_m", "gives_up_m", "net_m")}
                               for r in b["release_picks"] if r["on_plan"]],
                  "extensions": [{"player": e["player"], "window": e["window"], "from": e["from"], "to": e["to"],
                                  "aavM": e["aav_m"], "surplusM": e["surplus_m"], "basis": e["price_basis"],
                                  "fodsBreakevenWar": e["fods_breakeven_war"], "war3": e.get("war3"),
                                  "unconfirmed": not e.get("confirmed", True)}
                                 for e in pick_extensions(b["extensions"], plan, b["inputs"])],
                  "restructures": [{"player": r["player"], "leagueYear": r["league_year"], "from": r["from"],
                                    "to": r["to"], "amountM": r["amount_m"]} for r in b["restructure_picks"]]},
        "strength": [{k: r[k] for k in ("season", "gwinnett_par", "gwinnett_par_without_bids", "league_rank",
                                         "division_rank", "best_rival", "best_rival_par", "holes")}
                     for r in b["strength"]],
        "calendar": b["calendar"],
    }


def write_fixture(run: Run, b: dict, path: str | Path) -> Path:
    p = Path(path)
    p.write_text(json.dumps(fixture(run, b), indent=1, ensure_ascii=False) + "\n")
    return p
