"""Gwinnett's Opening Day roster plan for 2027: the 26-man, the depth chart, options, the 40-man with the offseason
plan's tenders and signings, the roster limits, and when each prospect comes up.

Kyle, Dec 16 2026: "lets start all of these" (the coordinator's card of four baseball builds; this one is "the depth
chart, prospect call-up timing, and the 40-man and AAA roster limits for Opening Day on Mar 24 2027, all under the
CBA"). The direction is his card of Dec 10 2026, "Compete for the NL East". Nothing here is a move: the lineups
autopilot proposes the moves on FODS for his one tap (docs/BASEBALL-LINEUPS.md), and tenders, signings, DFAs and
releases stay his own.

Inputs: the player values (`report.compute`, the projection model's 2027 seasons), Gwinnett's FODS roster (the values'
roster read, its expired contracts gone as FODS's Dec 12 rollover released them; or a newer read with --roster), the
offseason planner's tender calls and plan in force (`offseason.build`), the prospect board's Gwinnett table
(`fa-mlb prospects`), MLB's own record of where each player is now (Stats API people, one request per 100), and the
league's roster rules (`leagues/baseball/spring-2027.json`, each with its source).

The 26-man is chosen by what each player adds to Gwinnett's daily lineups over a simulated 2027, the way the lineups
autopilot sets them: each day a hitter is in his club's posted lineup with his share of the season's 187 days, a
starter is a listed probable with his share, and a reliever's club plays with its share of the days (a reliever's
appearance is not known when the lineup locks, so his slot counts his expected points); the best 15 that day count
(C, 1B, 2B, SS, 3B, three OF, UT, two SP, four RP, each by FODS's eligibility). Greedy, one player at a time, the
biggest gain first, under the CBA's caps (26, six starting pitchers, 40 on the 40-man). Seeded: the same inputs give
the same plan (CLAUDE.md hard rule 5).
"""

from __future__ import annotations

import csv
import json
import re
import zlib
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import Path

import numpy as np

from . import league as LG
from . import offseason as O
from . import statsapi
from . import value as V
from .http import PoliteClient, write_atomic
from .report import Run

from .fods import GWINNETT  # noqa: E402
REPO = Path(__file__).resolve().parents[3]
CONFIG = REPO / "leagues" / "baseball" / "spring-2027.json"
DEFAULT_OUT = Path("/mnt/project-files/mlb-spring")
DEFAULT_PROSPECTS = Path("/mnt/project-files/mlb-prospects/prospects-2026-gwinnett.csv")
TEAM_GAMES = 162
SP_SLOTS, RP_SLOTS = 2, 4  # a day's starters (aaa-cba "Starting Lineups")
ON_40 = ("active_26", "40man_minors", "il")
PLAN = ("compete", 1.0, "restructure, up to $20M over")  # Kyle's cards of Dec 10 2026
DESK_STATUS = {"active": "active_26", "forty-minors": "40man_minors", "minors": "minors_non40", "il": "il"}


# --- the rules -----------------------------------------------------------------------------------------------------

@dataclass
class Rules:
    opening_day: date
    season_end: date
    active_max: int
    active_min: int
    active_min_cba: int
    active_max_late: int
    forty_max: int
    sp_max: int
    minors_max_cba: int
    minors_max_fods: int
    option_years: int
    sends_max: int
    stay_h: int
    stay_p: int
    qo: float
    fypd_rounds: int
    seed: int
    seasons: int
    raw: dict = field(default_factory=dict, repr=False)

    @property
    def days(self) -> int:
        return (self.season_end - self.opening_day).days + 1

    @property
    def team_share(self) -> float:
        """The share of the season's days a club plays (162 games in 187 days, doubleheaders aside)."""
        return min(1.0, TEAM_GAMES / self.days)

    @classmethod
    def load(cls, path: str | Path | None = None) -> "Rules":
        d = json.loads(Path(path or CONFIG).read_text())
        r, o = d["roster"], d["options"]
        return cls(
            opening_day=date.fromisoformat(d["dates"]["openingDay"]),
            season_end=date.fromisoformat(d["dates"]["seasonEnd"]),
            active_max=r["activeMax"], active_min=r["activeMin"], active_min_cba=r["activeMinCba"],
            active_max_late=r["activeMaxLate"], forty_max=r["fortyMax"], sp_max=r["spOnActiveMax"],
            minors_max_cba=r["minorsMaxCba"], minors_max_fods=r["minorsMaxFods"],
            option_years=o["years"], sends_max=o["sendsPerYear"], stay_h=o["stayDays"]["H"], stay_p=o["stayDays"]["P"],
            qo=float(d["qualifyingOffer"]["amount"]), fypd_rounds=d["fypd"]["rounds"],
            seed=d["plan"]["seed"], seasons=d["plan"]["seasons"], raw=d)


# --- Gwinnett's players --------------------------------------------------------------------------------------------

@dataclass
class Member:
    name: str
    fods_id: str | None
    mlbam: int | None
    pv: V.PlayerValue | None
    now: str  # active_26 | 40man_minors | minors_non40 | il | signing
    token: str  # 2027 contract as FODS shows it: "$9.83M", TC, ARB1, MiLB
    next_token: str  # 2028's
    opts_used: int | None = None
    sends: int | None = None
    call: str = ""  # the offseason planner's call (Tender, Non-tender, Decline, Match or decline), or "sign"
    tender_cost: float = 0.0  # the tender's 2027 cost the offseason planner assumed (TC: the minimum)
    signing: str = ""  # "5y $18.3M" for a planned signing
    real: dict = field(default_factory=dict)
    prospect: dict = field(default_factory=dict)
    # One day of 2027 (Rules.days): hitter plays (share, points), starter starts (share, points), reliever's points
    # per day his club plays.
    h_p: float = 0.0
    h_v: float = 0.0
    s_p: float = 0.0
    s_v: float = 0.0
    r_e: float = 0.0
    # MLB playing time over the projection's (studies/PREREG-spring-share.md, M1): hitting, pitching.
    pt_h: float = 1.0
    pt_p: float = 1.0

    @property
    def elig(self) -> set[str]:
        return set(self.pv.elig) if self.pv else set()

    @property
    def season(self) -> V.Season | None:
        return self.pv.seasons[0] if self.pv and self.pv.proj and self.pv.seasons else None

    @property
    def role(self) -> str:
        s = self.season
        if not s:
            return "P" if self.pv and self.pv.role in ("SP", "RP", "P") else "H"
        if s.g > 0 and s.pts_h > 0 and s.gs + s.apps <= 0:
            return "H"
        if s.gs + s.apps > 0 and (s.g <= 0 or s.pts_p >= s.pts_h):
            return "SP" if (self.pv.proj.start_share if self.pv.proj else 0) >= 0.5 else "RP"
        return "H"

    @property
    def is_pitcher(self) -> bool:
        return self.role in ("SP", "RP", "P")

    @property
    def sp_tag(self) -> bool:
        """Counts against the six starting pitchers on the 26-man: every pitcher FODS lists at SP, one listed at SP and
        RP too: the commissioner's answer of Dec 29 2026 (a pitcher is an SP or an RP, never both; Nick Martinez counts
        as an SP until he moves to a real-life bullpen; spring-2027.json `roster.spCount`). FODS's own counter left
        Martinez out on Dec 16 (5/6), so this is the stricter count."""
        return "SP" in self.elig

    @property
    def rp_only(self) -> bool:
        """Fills a relief slot: not listed at SP (an SP/RP pitcher is an SP, the same answer)."""
        return "SP" not in self.elig

    @property
    def pts(self) -> float:
        s = self.season
        if not s:
            return 0.0
        return s.pts_p if self.is_pitcher else s.pts_h

    @property
    def pts_mlb(self) -> float:
        """His 2027 points at the MLB playing time the plan expects (M1)."""
        return self.pts * (self.pt_p if self.is_pitcher else self.pt_h)

    @property
    def value_m(self) -> float:
        s = self.season
        return round(s.value / 1e6, 2) if s else 0.0

    @property
    def guaranteed(self) -> bool:
        return self.token.startswith("$")

    def optionable(self, rules: Rules) -> tuple[bool, str]:
        """Can he be optioned down in 2027 (the CBA's reading; FODS's own button may differ: spring-2027.json)."""
        if self.now == "minors_non40" or self.token == "MiLB":
            return True, "a minor leaguer: three option years once he is on the 40-man"
        if self.guaranteed:
            return False, "a guaranteed contract: the CBA gives options only to team control and arbitration players"
        if self.token.startswith("ARB") and (self.next_token == "UFA" or self.token == "ARB4"):
            return False, "his final arbitration year: options end once it is settled"
        used = self.opts_used or 0
        if used >= rules.option_years:
            return False, "all three option years used"
        if (self.sends or 0) >= rules.sends_max:
            return False, "sent down five times this year: a sixth needs waivers"
        return True, f"{rules.option_years - used} option year{'s' if rules.option_years - used != 1 else ''} left"


def _opts(s: str | None) -> tuple[int | None, int | None]:
    m = re.match(r"\s*(\d+)\s*yr\s*/\s*(\d+)\s*s", s or "")
    return (int(m.group(1)), int(m.group(2))) if m else (None, None)


def _token(fp, year: int) -> str:
    if fp is None:
        return ""
    v = fp.contract.get(year)
    if isinstance(v, (int, float)):
        return f"${v / 1e6:.2f}M"
    if v:
        return str(v).replace(" ", "")
    return "MiLB" if fp.status == "minors_non40" else ""


# --- MLB playing time (studies/PREREG-spring-share.md) ---------------------------------------------------------------

# One copy of the share and its floors: the tools project through `pt.mlb_share`, and the study behind them
# (studies/spring_share.py) imports it from here, so both read the same function (audit H-28).
from .pt import FLOOR_OUTS, FLOOR_PA, SHARE_W, mlb_share  # noqa: E402,F401


def playing_time(pr, lines, season: int, scaled: bool) -> tuple[float, float]:
    """(PA, outs) of a projection: Marcel's as projected (M0), or with the floor scaled by the MLB share (M1)."""
    pa = pr.hitter.get("b_pa", 0.0) if pr.hitter else 0.0
    outs = pr.pitcher.get("p_outs", 0.0) if pr.pitcher else 0.0
    if not scaled:
        return pa, outs
    if pa:
        pa = max(0.0, pa - FLOOR_PA * (1 - mlb_share(lines, pr.mlbam_id, season, "H")))
    if outs:
        outs = max(0.0, outs - FLOOR_OUTS[pr.start_share >= 0.5] * (1 - mlb_share(lines, pr.mlbam_id, season, "P")))
    return pa, outs


def pt_scale(m: "Member", lines, season: int) -> None:
    """Scale his projected season to the MLB time M1 expects (the study's decision rule chose it: spring-2027.json).
    A projection already timed by a fitted playing-time model (pt.py, `pt_model` "pt-v1" or a later file's version,
    "pt-aa-v1") is left as it is: M1 on top would cut the same fringe players twice. M1 stays for Marcel's playing time
    (FA_MLB_PT=off)."""
    pr = m.pv.proj if m.pv else None
    if not pr or lines is None or (getattr(pr, "pt_model", None) or "").startswith("pt-"):
        return
    pa0, outs0 = playing_time(pr, lines, season, False)
    pa1, outs1 = playing_time(pr, lines, season, True)
    m.pt_h = pa1 / pa0 if pa0 else 1.0
    m.pt_p = outs1 / outs0 if outs0 else 1.0


def day_model(m: Member, rules: Rules) -> None:
    """A season's projection as one day's chances: hitters and starters known before the lineup locks (posted orders,
    probables), relievers at their expected points on a day their club plays."""
    s = m.season
    if not s:
        return
    days = rules.days
    if s.g > 0 and s.pts_h > 0 and m.role == "H":
        m.h_p, m.h_v = min(1.0, m.pt_h * s.g / days), s.pts_h / s.g
    if m.is_pitcher and s.gs + s.apps > 0:
        if s.gs <= 0:
            per_app = s.pts_p / s.apps
        elif s.apps <= 0:
            m.s_p, m.s_v, per_app = min(1.0, m.pt_p * s.gs / days), s.pts_p / s.gs, 0.0
        else:
            eq = s.start_eq if s.start_eq > s.gs else s.gs + 0.2 * s.apps
            per = s.pts_p / eq
            m.s_p, m.s_v = min(1.0, m.pt_p * s.gs / days), per
            per_app = per * (eq - s.gs) / s.apps
        if s.apps > 0:
            m.r_e = per_app * m.pt_p * s.apps / TEAM_GAMES


def gwinnett_members(run: Run, roster_path: str | Path | None = None) -> list[Member]:
    """Gwinnett as FODS shows it now. From the values' roster read, the contracts that ended after 2026 dropped (FODS's
    Dec 12 rollover released them); or from a newer FODS read (the GM desk's roster JSON) when given."""
    by_fods = {p.fods.fods_id: p for p in run.players if p.fods}
    out: list[Member] = []
    if roster_path:
        d = json.loads(Path(roster_path).read_text())
        rows = d.get("players") or d.get("myTeam", {}).get("players") or []
        for r in rows:
            fid = (r.get("id") or r.get("fods_player_id") or "").lower()
            pv = by_fods.get(fid)
            status = DESK_STATUS.get(r.get("status", ""), r.get("roster_status", ""))
            contract = r.get("contract") or {}
            tok = lambda y: (f"${contract[str(y)] / 1e6:.2f}M" if isinstance(contract.get(str(y)), (int, float))
                             else str(contract.get(str(y)) or ("MiLB" if status == "minors_non40" else "")).replace(" ", ""))
            used, sends = _opts(r.get("options"))
            out.append(Member(r["name"], fid, pv.mlbam_id if pv else None, pv, status, tok(2027), tok(2028), used, sends))
        return out
    for p in run.players:
        fp = p.fods
        if not fp or fp.team != GWINNETT:
            continue
        if p.seasons and p.seasons[0].status == "gone":
            continue
        used, sends = _opts(fp.options)
        out.append(Member(p.name, fp.fods_id, p.mlbam_id, p, fp.status, _token(fp, 2027), _token(fp, 2028),
                          used, 0 if sends is not None else None))  # a new league year: send-downs start at 0
    return out


# --- where each player is in real life (MLB Stats API) -------------------------------------------------------------

def real_status(client: PoliteClient, ids: list[int], season: int, on: date | None = None) -> dict[int, dict]:
    """Where each player is in real life: on an MLB club's 40-man (the 30 clubs' 40-man rosters on `on`), with a farm
    club and its level, playing winter ball, without a club, or inactive (released or retired)."""
    on = on or date.today()
    levels: dict[int, str] = {}
    abbr: dict[int, str] = {}
    mlb_ids = []
    for t in statsapi.teams(client, (1, 11, 12, 13, 14, 16), season - 1):
        sid = (t.get("sport") or {}).get("id")
        levels[t["id"]] = statsapi.LEVELS.get(sid, "other")
        abbr[t["id"]] = t.get("abbreviation") or t.get("name", "")
        if sid == 1:
            mlb_ids.append(t["id"])
    forty: dict[int, str] = {}
    for tid in mlb_ids:
        for r in statsapi.roster(client, tid, "40Man", on):
            pid = (r.get("person") or {}).get("id")
            if pid:
                forty[pid] = abbr.get(tid, str(tid))
    out: dict[int, dict] = {}
    ids = sorted({i for i in ids if i})
    for i in range(0, len(ids), 100):
        f = client.get(statsapi.SOURCE, "daily", f"{statsapi.BASE}/people",
                       {"personIds": ",".join(map(str, ids[i:i + 100])), "hydrate": "currentTeam"},
                       max_age=timedelta(hours=12))
        for p in f.json().get("people", []):
            ct = p.get("currentTeam") or {}
            tid = ct.get("id")
            parent = ct.get("parentOrgId")
            lvl = levels.get(tid, "other") if tid else ""
            club = forty.get(p["id"])
            if not p.get("active", True):
                where, level = "inactive (released or retired)", "none"
            elif club:
                where, level = f"{club} 40-man", "MLB40"
                if tid and lvl == "other":
                    where += f" (winter ball: {ct.get('name', '')})"
            elif not tid:
                where, level = "no club (free agent)", "none"
            elif lvl == "other":
                where, level = f"winter ball ({ct.get('name', '')}), on no 40-man", "winter"
            elif lvl == "MLB":
                # An MLB club as his current team but not on its 40-man: in the offseason, a free agent (the Stats
                # API keeps his last club); MLB's lockout (since Dec 2 2026) stops every signing until it ends.
                where, level = f"real-life free agent (last with {abbr.get(tid, ct.get('name', ''))})", "FA"
            else:
                where, level = f"{ct.get('name', '')} ({lvl}, {abbr.get(parent, '')})", lvl
            out[p["id"]] = {"where": where, "level": level, "mlb_club": bool(club), "club_40": club or "",
                            "debut": p.get("mlbDebutDate") or "", "age": p.get("currentAge"), "read": on.isoformat()}
    return out


# --- the season simulation -----------------------------------------------------------------------------------------

class Sim:
    """Seeded days of 2027 for a pool of players; `total(idx)` = Gwinnett's season points with those players."""

    def __init__(self, pool: list[Member], rules: Rules):
        self.pool = pool
        self.rules = rules
        n, d, s = len(pool), rules.days, rules.seasons
        # Common random numbers: each player's days come from his own stream (the seed and his name), so a player
        # has the same season in every scenario and pool, and two rosters differ only by who is on them.
        u = np.empty((s, d, n, 3))
        for i, m in enumerate(pool):
            u[:, :, i, :] = np.random.default_rng([rules.seed, zlib.crc32(m.name.encode())]).random((s, d, 3))
        hp = np.array([m.h_p for m in pool])
        sp = np.array([m.s_p for m in pool])
        self.plays = u[..., 0] < hp
        self.starts = u[..., 1] < sp
        self.club = u[..., 2] < rules.team_share
        self.hcol = [[(m.h_v if (sl in m.elig or (sl == "UT" and "UT" in m.elig)) else 0.0) for sl in LG.HIT_SLOTS]
                     for m in pool]
        self.can_sp = ["SP" in m.elig for m in pool]
        self.can_rp = [m.rp_only for m in pool]
        self._h: dict[tuple, tuple[float, tuple]] = {}
        self._p: dict[tuple, tuple[float, tuple]] = {}

    def _hday(self, avail: tuple[int, ...]) -> tuple[float, tuple]:
        got = self._h.get(avail)
        if got is not None:
            return got
        if not avail:
            self._h[avail] = (0.0, ())
            return self._h[avail]
        cols = list(avail) + [None] * max(0, len(LG.HIT_SLOTS) - len(avail))
        w = [[self.hcol[c][k] if c is not None else 0.0 for c in cols] for k in range(len(LG.HIT_SLOTS))]
        tot, used = 0.0, []
        for k, j in enumerate(LG.hungarian(w)):
            c = cols[j]
            if c is not None and w[k][j] > 0:
                tot += w[k][j]
                used.append((c, w[k][j]))
        self._h[avail] = (tot, tuple(used))
        return self._h[avail]

    def _pday(self, key: tuple[tuple[int, float], ...]) -> tuple[float, tuple]:
        got = self._p.get(key)
        if got is not None:
            return got
        if not key:
            self._p[key] = (0.0, ())
            return self._p[key]
        slots = ["SP"] * SP_SLOTS + ["RP"] * RP_SLOTS
        cols = list(key) + [None] * max(0, len(slots) - len(key))

        def val(c, sl):
            if c is None:
                return 0.0
            i, v = c
            ok = self.can_sp[i] if sl == "SP" else self.can_rp[i]
            return max(0.0, v) if ok else 0.0

        w = [[val(c, sl) for c in cols] for sl in slots]
        tot, used = 0.0, []
        for k, j in enumerate(LG.hungarian(w)):
            if w[k][j] > 0:
                tot += w[k][j]
                used.append((cols[j][0], w[k][j]))
        self._p[key] = (tot, tuple(used))
        return self._p[key]

    def total(self, idx: list[int], detail: bool = False) -> tuple[float, dict[int, float]]:
        hit = [i for i in idx if self.pool[i].h_p > 0]
        pit = [i for i in idx if self.pool[i].s_p > 0 or self.pool[i].r_e > 0]
        tot = 0.0
        counted: dict[int, float] = {}
        S, D = self.plays.shape[0], self.plays.shape[1]
        for s in range(S):
            for d in range(D):
                h = self._hday(tuple(i for i in hit if self.plays[s, d, i]))
                key = []
                for i in pit:
                    m = self.pool[i]
                    if self.starts[s, d, i]:
                        key.append((i, round(m.s_v, 3)))
                    elif m.r_e > 0 and self.club[s, d, i]:
                        key.append((i, round(m.r_e, 3)))
                p = self._pday(tuple(key))
                tot += h[0] + p[0]
                if detail:
                    for i, v in h[1] + p[1]:
                        counted[i] = counted.get(i, 0.0) + v
        return tot / S, {i: v / S for i, v in counted.items()}


# --- the 26-man ----------------------------------------------------------------------------------------------------

@dataclass
class Scenario:
    key: str
    label: str
    members: list[Member]  # everyone on Gwinnett in this scenario, leavers left out
    leaving: list[Member]
    forty: int  # on the 40-man before Opening Day's moves
    active: list[Member] = field(default_factory=list)
    gains: dict[str, float] = field(default_factory=dict)
    counted: dict[str, float] = field(default_factory=dict)
    total: float = 0.0
    adds_to_40: list[Member] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


def choose_26(sc: Scenario, rules: Rules) -> None:
    """Greedy: the player who adds the most to the simulated season next, under 26 / six SP / 40 on the 40-man."""
    pool = [m for m in sc.members if m.h_p > 0 or m.s_p > 0 or m.r_e > 0]
    sim = Sim(pool, rules)
    room40 = rules.forty_max - sc.forty
    chosen: list[int] = []
    base = 0.0
    sp = 0
    adds = 0
    while len(chosen) < rules.active_max:
        best, best_gain, best_tot = None, None, None
        for i, m in enumerate(pool):
            if i in chosen:
                continue
            if m.sp_tag and sp >= rules.sp_max:
                continue
            if m.now == "minors_non40" and adds >= room40:
                continue
            tot, _ = sim.total(chosen + [i])
            g = tot - base
            # Ties (nobody adds anything): a player already on the 40-man first, then the bigger projection.
            k = (round(g, 3), m.now != "minors_non40", m.pts)
            if best is None or k > best_gain:
                best, best_gain, best_tot = i, k, tot
        if best is None:
            break
        chosen.append(best)
        m = pool[best]
        sc.gains[m.name] = round(best_tot - base, 1)
        base = best_tot
        sp += m.sp_tag
        if m.now == "minors_non40":
            adds += 1
            sc.adds_to_40.append(m)
    sc.active = [pool[i] for i in chosen]
    sc.total, counted = sim.total(chosen, detail=True)
    sc.counted = {pool[i].name: round(v, 1) for i, v in counted.items()}
    if len(sc.active) < rules.active_max:
        sc.notes.append(f"only {len(sc.active)} players with a 2027 projection could fill the 26-man")
    if len(sc.active) < rules.active_min:
        sc.notes.append(f"under FODS's minimum of {rules.active_min} (the CBA's is {rules.active_min_cba})")


def keep_gain(sc: Scenario, who: Member, rules: Rules) -> tuple[float, str]:
    """What keeping `who` (a non-tender or decline) adds to the plan's Opening Day 26-man: the best swap of one of the
    26 for him under the same caps, in simulated season points (0 if no swap helps)."""
    if not (who.h_p > 0 or who.s_p > 0 or who.r_e > 0):
        return 0.0, ""
    pool = [m for m in sc.active] + [who]
    sim = Sim(pool, rules)
    base, _ = sim.total(list(range(len(sc.active))))
    best, out = 0.0, ""
    sp = sum(1 for m in sc.active if m.sp_tag)
    for k, m in enumerate(sc.active):
        if who.sp_tag and not m.sp_tag and sp >= rules.sp_max:
            continue
        idx = [i for i in range(len(sc.active)) if i != k] + [len(sc.active)]
        tot, _ = sim.total(idx)
        if tot - base > best:
            best, out = tot - base, m.name
    return round(best, 1), out


def scenarios(run: Run, members: list[Member], tenders: list, signings: list, rules: Rules,
              in_force: dict[str, str] | None = None) -> list[Scenario]:
    """`in_force` (`tender_list`): the tender list Kyle sends, which wins over the planner's call for each name in it."""
    calls = {t.player.name: t for t in tenders}
    in_force = in_force or {}
    for m in members:
        t = calls.get(m.name)
        m.call = in_force.get(m.name) or (t.call if t else "")
        m.tender_cost = t.cost if t else 0.0
    out = []

    def forty(ms):
        return sum(1 for m in ms if m.now in ON_40 or m.now == "signing")

    today = list(members)
    out.append(Scenario("today", "As FODS shows it today, everyone tendered, no signings", today, [], forty(today)))
    leave = [m for m in members if m.call in ("Non-tender", "Decline")]
    kept = [m for m in members if m not in leave]
    out.append(Scenario("tenders", "After the tender calls in force (the tender list, else the offseason planner), no signings", kept, leave, forty(kept)))
    plan = kept + signings
    out.append(Scenario("plan", "The plan in force: the tender calls and the planned signings", plan, leave, forty(plan)))
    # The plan with the team-control non-tenders back in the pool (each at about the minimum): the ones the best 26
    # takes are worth tendering for depth (keep_tenders picks them after choose_26).
    tc = [m for m in leave if m.call == "Non-tender"]
    out.append(Scenario("keep", "The plan, with the team-control players the planner non-tenders available as depth",
                        plan + tc, [m for m in leave if m not in tc], forty(plan + tc)))
    return out


def keep_tenders(sc: Scenario) -> list[Member]:
    """After choose_26 on the "keep" scenario: tender the non-tenders the best 26 took; the rest still leave."""
    kept = [m for m in sc.members if m.call == "Non-tender" and m in sc.active]
    gone = [m for m in sc.members if m.call == "Non-tender" and m not in sc.active]
    sc.members = [m for m in sc.members if m not in gone]
    sc.leaving = sc.leaving + gone
    sc.forty = sum(1 for m in sc.members if m.now in ON_40 or m.now == "signing")
    return kept


BIDS_FILE = REPO / "leagues/baseball/offseason-moves.json"


def tender_list(path: Path = BIDS_FILE) -> dict[str, str]:
    """The offseason autopilot's tender list in force (offseason-moves.json `tenders`: the list pushed to Kyle when
    FODS's window opens, his own calls in it), as the planner's words: name -> Tender, Non-tender, Decline or Match or
    decline. The plan follows it rather than the planner's call of the day, as it follows the bid list."""
    if not path.exists():
        return {}
    t = json.loads(path.read_text()).get("tenders") or {}
    out: dict[str, str] = {}
    for key, call in (("tender", "Tender"), ("nonTender", "Non-tender"), ("decline", "Decline"),
                      ("matchOrDecline", "Match or decline")):
        for x in t.get(key) or []:
            name = x.get("player") if isinstance(x, dict) else x
            if name:
                out[name] = call
    return out


def bid_list(path: Path = BIDS_FILE) -> list[dict]:
    """The offseason autopilot's bid list in force (fa-mlb bids --write-plan): its primary targets, in order. A backup
    is asked only into room a lost primary leaves, so the plan counts the primaries."""
    if not path.exists():
        return []
    bids = json.loads(path.read_text()).get("bids") or []
    return [x for x in bids if x.get("role", "primary") == "primary" and x.get("player")]


def signing_members(run: Run, b: dict, names: list[str] | None, bids: list[dict] | None = None) -> list[Member]:
    """The planned signings: the names given, else the autopilot's bid list in force (its primaries), else the
    offseason planner's plan in force (each player's values-table row)."""
    if names is None and bids:
        byname = {p.name.casefold(): p for p in run.players if p.proj}
        out = []
        for x in bids:
            p = byname.get(x["player"].strip().casefold())
            if not p:
                continue  # no 2027 projection: he adds nothing the plan can count
            out.append(Member(p.name, p.fods.fods_id if p.fods else None, p.mlbam_id, p, "signing",
                              f"${x['aav'] / 1e6:.2f}M", "", call="sign",
                              signing=f"{x['years']}y ${x['aav'] / 1e6:.1f}M (bid list)"))
        if out:
            return out
    if names:
        byname = {p.name.casefold(): p for p in run.players if p.proj}
        out = []
        for n in names:
            p = byname.get(n.strip().casefold())
            if not p:
                raise SystemExit(f"no 2027 projection for a free agent named {n!r}")
            out.append(Member(p.name, p.fods.fods_id if p.fods else None, p.mlbam_id, p, "signing", "", "",
                              call="sign", signing="named"))
        return out
    d, f, budget = PLAN
    sc = next(s for s in b["scenarios"] if s.direction == d and s.factor == f and s.budget == budget)
    return [Member(s.fa.player.name, s.fa.player.fods.fods_id if s.fa.player.fods else None, s.fa.player.mlbam_id,
                   s.fa.player, "signing", f"${s.bid.aav / 1e6:.2f}M", "", call="sign",
                   signing=f"{s.bid.years}y ${s.bid.aav / 1e6:.1f}M") for s in sc.signings]


# --- the depth chart, the moves, the limits ------------------------------------------------------------------------

def plan_status(m: Member, sc: Scenario) -> str:
    if m in sc.leaving:
        return "leaves"
    if m in sc.active:
        return "26-man"
    if m.now == "signing":
        return "40-man (minors)"
    if m.now in ("active_26", "40man_minors", "il"):
        return "40-man (minors)"
    return "minors (off the 40-man)"


def depth_chart(sc: Scenario, run: Run, rules: Rules) -> list[dict]:
    """Each lineup slot: the starter from the 26-man's best season lineup, then the next two who can play it (the
    26-man first, then the 40-man's minors, then the rest of the minors)."""
    act = sc.active
    lu = LG.best_lineup([m.pv for m in act if m.pv], 0, run.repl)
    by_pv = {id(m.pv): m for m in sc.members if m.pv}
    rows = []
    tier = {"26-man": 0, "40-man (minors)": 1, "minors (off the 40-man)": 2}
    starters = {}
    for sl, p, par in lu.hitters:
        starters.setdefault(sl, []).append((by_pv[id(p)], par))
    used_h = {m.name for v in starters.values() for m, _ in v}
    for sl in ("C", "1B", "2B", "SS", "3B", "OF", "UT"):
        firsts = starters.get(sl, [])
        elig = [m for m in sc.members if m.h_p > 0 and m.name not in used_h
                and (sl in m.elig or (sl == "UT" and "UT" in m.elig))]
        elig.sort(key=lambda m: (tier.get(plan_status(m, sc), 3), -m.pts_mlb))
        n = len(firsts)
        for k, (m, par) in enumerate(firsts, 1):
            rows.append(_drow(sl if n == 1 else f"{sl}{k}", 1, m, sc, rules, f"starts ({par:.0f} pts above replacement)"))
        for k, m in enumerate(elig[:2], 2):
            rows.append(_drow(sl, k, m, sc, rules, "next up"))
    # Pitchers: the rotation (SP-eligible) and the bullpen, by projected points.
    sps = sorted([m for m in sc.members if m.role == "SP" and (m.s_p > 0 or m.r_e > 0)],
                 key=lambda m: (tier.get(plan_status(m, sc), 3), -m.pts_mlb))
    rps = sorted([m for m in sc.members if m.role != "SP" and m.is_pitcher and (m.s_p > 0 or m.r_e > 0)],
                 key=lambda m: (tier.get(plan_status(m, sc), 3), -m.pts_mlb))
    for k, m in enumerate(sps[: rules.sp_max + 3], 1):
        rows.append(_drow(f"SP{k}", 1 if k <= rules.sp_max else 2, m, sc, rules,
                          "rotation" if plan_status(m, sc) == "26-man" else "next starter up"))
    n_rp = sum(1 for m in rps if plan_status(m, sc) == "26-man")
    for k, m in enumerate(rps[: n_rp + 3], 1):
        rows.append(_drow(f"RP{k}", 1 if plan_status(m, sc) == "26-man" else 2, m, sc, rules,
                          ("the four a day" if k <= RP_SLOTS else "bullpen depth") if plan_status(m, sc) == "26-man"
                          else "next reliever up"))
    return rows


def _drow(slot: str, depth: int, m: Member, sc: Scenario, rules: Rules, note: str) -> dict:
    return {"slot": slot, "depth": depth, "player": m.name, "plan": plan_status(m, sc), "now": m.now,
            "pts_2027": round(m.pts, 1), "pts_2027_mlb": round(m.pts_mlb, 1),
            "counted_pts": sc.counted.get(m.name, 0.0),
            "real_club": m.real.get("where", ""), "contract_2027": m.token or m.signing, "note": note}


def _keep_in_place_of(m: Member, sc: Scenario, rules: Rules, weakest: dict) -> tuple[Member | None, str]:
    """Who goes down if Kyle keeps `m` (who cannot be optioned) on the 26-man: the 26's weakest on his side, or, when
    he counts as a starter and the six are full, the weakest starter, one who can be optioned first."""
    if m.sp_tag and sum(1 for x in sc.active if x.sp_tag) >= rules.sp_max:
        sps = [x for x in sc.active if x.sp_tag]
        can = [x for x in sps if x.optionable(rules)[0]]
        alt = min(can or sps, key=lambda x: sc.counted.get(x.name, 0.0)) if sps else None
        return alt, (" (the six starters are full, so a starter goes down; he can be optioned)" if can
                     else " (the six starters are full, so a starter goes down)")
    return weakest.get("P" if m.is_pitcher else "H"), ""


def moves(sc: Scenario, rules: Rules) -> list[dict]:
    """From FODS today to the plan's Opening Day, in an order that keeps every count legal: who leaves (Kyle's
    tender pages), who goes down (options first), who joins the 40-man, who comes up, who signs."""
    out = []
    act = {m.name for m in sc.active}
    weakest = {}
    for m in sc.active:
        r = "P" if m.is_pitcher else "H"
        if r not in weakest or sc.counted.get(m.name, 0) < sc.counted.get(weakest[r].name, 0):
            weakest[r] = m
    for m in sc.leaving:
        g, over = keep_gain(sc, m, rules)
        kept = (f"; kept, he would add {g:.0f} points in place of {over}" if g >= 1
                else "; kept, he would not make the 26-man")
        out.append({"step": 1, "move": m.call.lower(), "player": m.name, "now": m.now, "who": "Kyle (FODS's team control / arbitration pages)",
                    "why": f"the tender call in force: {m.call}{kept}", "frees_40": m.now in ON_40,
                    "keep_gain": g, "in_place_of": over})
    for m in sc.members:
        if m.now != "active_26" or m.name in act:
            continue
        ok, why = m.optionable(rules)
        if ok:
            out.append({"step": 2, "move": "option", "player": m.name, "now": m.now, "who": "autopilot, on Kyle's tap",
                        "why": f"not in the best 26 ({why}); uses an option year (the first send-down of 2027)", "frees_40": False})
        else:
            alt, note = _keep_in_place_of(m, sc, rules, weakest)
            out.append({"step": 2, "move": "keep or waive", "player": m.name, "now": m.now, "who": "Kyle",
                        "why": f"not in the best 26 but cannot be optioned ({why}): keep him on the 26-man in place of "
                               f"{alt.name if alt else 'the 26th man'}{note}, or DFA him (48-hour waivers; a claim takes "
                               f"his contract)",
                        "frees_40": False})
    for m in sc.adds_to_40:
        out.append({"step": 3, "move": "add to the 40-man", "player": m.name, "now": m.now, "who": "autopilot, on Kyle's tap",
                    "why": "one of the best 26 from the minors: a 40-man spot first", "frees_40": False})
    for m in sc.active:
        if m.now in ("40man_minors", "minors_non40"):
            out.append({"step": 4, "move": "call up", "player": m.name, "now": m.now, "who": "autopilot, on Kyle's tap",
                        "why": f"adds {sc.gains.get(m.name, 0):.0f} points to the simulated season", "frees_40": False})
    for m in sc.members:
        if m.now == "signing":
            out.append({"step": 5, "move": "sign", "player": m.name, "now": "free agent", "who": "Kyle (the bid; the offseason autopilot)",
                        "why": f"the plan's signing ({m.signing}); 24 hours to make room once he signs (aaa-cba)",
                        "frees_40": False, "lands": "26-man" if m.name in act else "40-man (minors)"})
    return out


def counts(ms: list[Member], active: list[Member] | None, rules: Rules) -> dict:
    on40 = [m for m in ms if m.now in ON_40 or m.now == "signing"]
    if active is not None:
        on40 = list({id(m): m for m in on40 + active}.values())
        act = active
    else:
        act = [m for m in ms if m.now == "active_26"]
    non40 = [m for m in ms if m not in on40]
    return {"active": len(act), "sp_on_active": sum(1 for m in act if m.sp_tag), "forty": len(on40),
            "minors_non40": len(non40), "minors_all": len(on40) - len(act) + len(non40)}


def limit_rows(scs: list[Scenario], members: list[Member], rules: Rules) -> list[dict]:
    rows = []

    def row(stage, c, note="", season=False):
        problems = []
        if c["active"] > rules.active_max:
            problems.append(f"26-man over {rules.active_max}")
        if c["active"] < rules.active_min:
            short = f"26-man {rules.active_min - c['active']} under FODS's minimum {rules.active_min}"
            if season:
                problems.append(short)
            else:
                note = f"{note}; to fill by Opening Day: {short}" if note else f"to fill by Opening Day: {short}"
        if c["forty"] > rules.forty_max:
            problems.append(f"40-man over {rules.forty_max} by {c['forty'] - rules.forty_max}")
        if c["sp_on_active"] > rules.sp_max:
            problems.append(f"{c['sp_on_active']} starting pitchers on the 26-man (max {rules.sp_max})")
        if c["minors_non40"] > rules.minors_max_cba:
            problems.append(f"minors off the 40-man over the CBA's {rules.minors_max_cba}")
        if c["minors_all"] > rules.minors_max_fods:
            problems.append(f"minors over FODS's {rules.minors_max_fods}")
        rows.append({"stage": stage, "26_man": f"{c['active']}/{rules.active_max}",
                     "sp_on_26": f"{c['sp_on_active']}/{rules.sp_max}", "40_man": f"{c['forty']}/{rules.forty_max}",
                     "minors_off_40": f"{c['minors_non40']}/{rules.minors_max_cba}",
                     "minors_all_fods": f"{c['minors_all']}/{rules.minors_max_fods}",
                     "legal": "yes" if not problems else "no: " + "; ".join(problems), "note": note})

    row("FODS today (contracts ended after 2026 gone)", counts(members, None, rules),
        "FODS's own count on Dec 16 2026: 26-man 21, 40-man 35, minors 79")
    tenders = next(s for s in scs if s.key == "tenders")
    row("after the tender calls", counts(tenders.members, None, rules),
        f"{len(tenders.leaving)} leave: " + ", ".join(m.name for m in tenders.leaving))
    plan = next(s for s in scs if s.key == "plan")
    sign = [m for m in plan.members if m.now == "signing"]
    row("after the planned signings", counts(plan.members, None, rules),
        "each signing takes a 40-man spot: " + ", ".join(m.name for m in sign))
    for sc in scs:
        row(f"Opening Day ({sc.key})", counts(sc.members, sc.active, rules), sc.label, season=True)
    c = counts(plan.members, plan.active, rules)
    c = dict(c, minors_non40=c["minors_non40"] + rules.fypd_rounds, minors_all=c["minors_all"] + rules.fypd_rounds)
    row("after the FYPD (6 picks to the minors)", c, "the draft room is closed: no date yet", season=True)
    return rows


# --- prospects and call-up timing ----------------------------------------------------------------------------------

def read_prospects(path: str | Path | None) -> dict[str, dict]:
    p = Path(path or DEFAULT_PROSPECTS)
    if not p.exists():
        return {}
    with p.open() as f:
        return {r["fods_id"]: r for r in csv.DictReader(f) if r.get("fods_id")}


def eta(m: Member) -> str:
    lvl26 = m.prospect.get("level", "")
    real = m.real
    if real.get("where", "").startswith("inactive"):
        return "inactive in real life (released or retired): no path"
    if real.get("level") == "none":
        return "no club in real life: nothing until he signs somewhere"
    if real.get("mlb_club") and (lvl26 == "AAA" or real.get("debut")):
        return "2027: any day his club calls him up (on its 40-man)"
    if real.get("mlb_club"):
        return "2027 at the earliest (on his club's 40-man, not yet at Triple-A)"
    if lvl26 == "AAA" or real.get("level") == "AAA":
        return "2027 midseason at the earliest: his club must add him to its 40-man"
    if lvl26 == "AA" or real.get("level") == "AA":
        return "late 2027 at the earliest; more likely 2028"
    return "2028 or later"


def prospect_rows(sc: Scenario, rules: Rules) -> list[dict]:
    """Gwinnett's minor leaguers against the bar: the 26-man's weakest player in the same role (fewest points counted),
    by his 2027 season at the MLB time expected; a prospect beats it when his season once he is up is bigger. A catcher
    is not the bar while the 26-man has two or fewer: the call-ups keep two (Kyle tendered Pedro Pages as the backup)."""
    bar = {}
    catchers = sum(1 for m in sc.active if "C" in m.elig)
    for m in sc.active:
        if "C" in m.elig and catchers <= 2:
            continue
        r = "H" if m.role == "H" else ("SP" if m.role == "SP" else "RP")
        v = sc.counted.get(m.name, 0.0)
        if r not in bar or v < bar[r][2]:
            bar[r] = (m.name, m.pts_mlb, v)
    rows = []
    for m in sc.members:
        if m.now not in ("minors_non40", "40man_minors") or m in sc.active:
            continue
        pv_m = float(m.prospect.get("value_m") or 0)
        if pv_m <= 0 and m.pts <= 0:
            continue
        r = "H" if m.role == "H" else ("SP" if m.role == "SP" else "RP")
        b = bar.get(r)
        e = eta(m)
        if m.now == "40man_minors":
            action = "On the 40-man: up when his club calls him up and he beats the bar (the autopilot proposes it)"
        elif e.startswith("2027"):
            action = ("Off the 40-man until his club calls him up: a spot now scores nothing, and once he is up and "
                      "sent back down he uses an option year; then a 40-man spot and the call-up, on your tap")
        elif e.startswith(("no club", "inactive")):
            action = "No path in real life: the first to go if a minors spot is ever needed"
        else:
            action = "Leave him in the minors: no 40-man spot needed in 2027"
        rows.append({
            "player": m.name, "role": r, "now": m.now, "age_2026": m.prospect.get("age_2026") or "",
            "org": m.prospect.get("mlb_org") or (m.pv.fods.mlb_team if m.pv and m.pv.fods else ""),
            "level_2026": m.prospect.get("level", ""), "real_now": m.real.get("where", ""),
            "mlb_debut": m.real.get("debut", ""), "prospect_value_m": round(pv_m, 2),
            "pts_2027_if_up": round(m.pts, 1), "pts_2027_expected": round(m.pts_mlb, 1),
            "bar": f"{b[0]} ({b[1]:.0f} pts expected)" if b else "",
            "beats_bar_if_up": bool(b and m.pts > b[1]), "eta": e, "plan": action,
            "options": m.optionable(rules)[1]})
    rows.sort(key=lambda r: (-r["prospect_value_m"], -r["pts_2027_if_up"]))
    return rows


def qo_rows(sc: Scenario, rules: Rules) -> list[dict]:
    """Pending free agents after 2027: FODS's QO needs all 162 games on the 26-man (an option breaks it)."""
    rows = []
    for m in sc.members:
        if m.next_token != "UFA" or m in sc.leaving:
            continue
        v28 = m.pv.seasons[1].value if m.pv and m.pv.proj and len(m.pv.seasons) > 1 else 0.0
        worth = v28 >= rules.qo
        rows.append({"player": m.name, "contract_2027": m.token, "value_2028_m": round(v28 / 1e6, 2),
                     "qo_m": round(rules.qo / 1e6, 2), "plan_status": plan_status(m, sc),
                     "verdict": ("worth a QO: keep him on the 26-man from game 1 (an option breaks eligibility)" if worth
                                 else "no QO worth making: his days on the 26-man don't matter for one")})
    return sorted(rows, key=lambda r: -r["value_2028_m"])


# --- build and write -----------------------------------------------------------------------------------------------

def build(run: Run, client: PoliteClient | None = None, rules: Rules | None = None, roster: str | None = None,
          prospects: str | None = None, signings: list[str] | None = None, offseason: dict | None = None,
          lines=None, bids: list[dict] | None = None, tenders: dict[str, str] | None = None) -> dict:
    """`lines` (MLB and Triple-A season lines, `lines.load`) scale each player's playing time to MLB time (M1, the
    study's choice); without them the projection's own playing time is used."""
    rules = rules or Rules.load()
    members = gwinnett_members(run, roster)
    b = offseason or O.build(run)
    sign = signing_members(run, b, signings, bid_list() if bids is None else bids)
    pros = read_prospects(prospects)
    for m in members:
        if m.fods_id and m.fods_id in pros:
            m.prospect = pros[m.fods_id]
    if client is not None:
        real = real_status(client, [m.mlbam for m in members + sign if m.mlbam], run.season)
        for m in members + sign:
            m.real = real.get(m.mlbam or -1, {})
            if m.real.get("level") == "winter" and m.pv and m.pv.fods and m.pv.fods.mlb_team:
                m.real["where"] += f"; FODS lists him with {m.pv.fods.mlb_team}"
    for m in members + sign:
        if rules.raw.get("playingTime", {}).get("model") == "M1":
            pt_scale(m, lines, run.season)
        if m.real.get("where", "").startswith("inactive"):
            m.pt_h = m.pt_p = 0.0  # released or retired in real life: no MLB games to score
        day_model(m, rules)
    scs = scenarios(run, members, b["tenders"], sign, rules, tender_list() if tenders is None else tenders)
    kept: list[Member] = []
    for sc in scs:
        choose_26(sc, rules)
        if sc.key == "keep":
            kept = keep_tenders(sc)
    plan = next(s for s in scs if s.key == "plan")
    return {"rules": rules, "members": members, "signings": sign, "scenarios": scs, "plan": plan, "kept": kept,
            "depth": depth_chart(plan, run, rules), "moves": moves(plan, rules),
            "limits": limit_rows(scs, members, rules), "prospects": prospect_rows(plan, rules),
            "qos": qo_rows(plan, rules), "offseason": b}


def roster_rows(res: dict) -> list[dict]:
    rules: Rules = res["rules"]
    scs = {s.key: s for s in res["scenarios"]}
    plan = scs["plan"]
    rows = []
    for m in res["members"] + res["signings"]:
        ok, why = m.optionable(rules)
        rows.append({
            "player": m.name, "role": "H" if m.role == "H" else ("SP" if m.sp_tag else "RP"),
            "eligible": ",".join(sorted(m.elig - {"UT"})), "now": m.now,
            "contract_2027": m.token or m.signing, "contract_2028": m.next_token,
            "planner_call": m.call, "tender_for_depth": m in res["kept"], "options_used": m.opts_used if m.opts_used is not None else "",
            "optionable": ok, "options_note": why, "real_now": m.real.get("where", ""),
            "pts_2027": round(m.pts, 1), "mlb_time": round(m.pt_p if m.is_pitcher else m.pt_h, 2),
            "pts_2027_mlb": round(m.pts_mlb, 1), "value_2027_m": m.value_m,
            "today": plan_status(m, scs["today"]) if m in scs["today"].members else "",
            "after_tenders": plan_status(m, scs["tenders"]) if m in scs["tenders"].members or m in scs["tenders"].leaving else "",
            "plan": plan_status(m, plan),
            "adds_pts": plan.gains.get(m.name, ""), "counted_pts": plan.counted.get(m.name, "")})
    order = {"26-man": 0, "40-man (minors)": 1, "minors (off the 40-man)": 2, "leaves": 3}
    rows.sort(key=lambda r: (order.get(r["plan"], 4), -(r["counted_pts"] or 0), -r["pts_2027_mlb"]))
    return rows


def summary(res: dict, run: Run) -> dict:
    rules: Rules = res["rules"]
    out = {"season": run.season, "opening_day": rules.opening_day.isoformat(), "season_days": rules.days,
           "lockout": rules.raw["dates"]["lockout"], "seed": rules.seed, "seasons_simulated": rules.seasons,
           "scenarios": []}
    for sc in res["scenarios"]:
        c = counts(sc.members, sc.active, rules)
        hit = [m for m in sc.active if m.role == "H"]
        out["scenarios"].append({
            "key": sc.key, "label": sc.label, "season_pts": round(sc.total, 1),
            "hitters": len(hit), "pitchers": len(sc.active) - len(hit), "sp_on_26": c["sp_on_active"],
            "forty_man": c["forty"], "forty_spots_open": rules.forty_max - c["forty"],
            "adds_to_40": [m.name for m in sc.adds_to_40], "leaving": [m.name for m in sc.leaving],
            "active_26": [m.name for m in sc.active], "notes": sc.notes})
    plan = res["plan"]
    keep = next(s for s in res["scenarios"] if s.key == "keep")
    out["tender_for_depth"] = {
        "players": [m.name for m in res["kept"]],
        "season_pts_gain": round(keep.total - plan.total, 1),
        "cost_2027_m": round(sum(m.tender_cost for m in res["kept"]) / 1e6, 2),
        "note": "The team-control players the offseason planner non-tenders that the best 26 would take back, each at "
                "about the minimum (TC salary not set on FODS yet); a 40-man spot each."}
    out["signings"] = [f"{m.name} {m.signing}" for m in res["signings"]]
    out["moves"] = [f"{r['move']}: {r['player']}" for r in res["moves"]]
    out["cannot_option"] = [r["player"] for r in res["moves"] if r["move"] == "keep or waive"]
    out["qos_worth_it"] = [r["player"] for r in res["qos"] if r["verdict"].startswith("worth")]
    out["prospects_2027"] = [r["player"] for r in res["prospects"] if r["eta"].startswith("2027")]
    out["open_questions"] = [q for q in (rules.raw[k].get("openQuestion") for k in ("roster", "options", "ruleV")) if q]
    return out


def _csv(path: Path, rows: list[dict]) -> Path:
    return O._csv(path, rows)


def write(res: dict, run: Run, out_dir: str | Path = DEFAULT_OUT) -> dict[str, Path]:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    tag = f"{run.season}-{run.variant}"
    paths = {
        "roster": _csv(out / f"spring-{tag}-roster.csv", roster_rows(res)),
        "depth": _csv(out / f"spring-{tag}-depth.csv", res["depth"]),
        "moves": _csv(out / f"spring-{tag}-moves.csv", res["moves"]),
        "limits": _csv(out / f"spring-{tag}-limits.csv", res["limits"]),
        "prospects": _csv(out / f"spring-{tag}-prospects.csv", res["prospects"]),
        "qos": _csv(out / f"spring-{tag}-qualifying-offers.csv", res["qos"]),
    }
    p = out / f"spring-{tag}-summary.json"
    write_atomic(p, json.dumps(summary(res, run), indent=2))
    paths["summary"] = p
    return paths
