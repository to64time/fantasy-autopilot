"""Projection v0: a Marcel-style projection of every stat the AAA league scores, for MLB and Triple-A players.

This is the floor the Phase 3 engine has to beat, built so the valuation layer has numbers today:

- Rates per opportunity (hitters per plate appearance, pitchers per out, relievers' saves, holds, blown saves and
  inherited runners per relief appearance), weighted over the last three seasons (hitters 5/4/3, pitchers 3/2/1),
  regressed to the MLB average with a fixed amount of it (hitters 1,200 PA; pitchers 300 outs; relief items 30
  appearances; fielding to the average of the player's main position, 600 PA).
- Triple-A lines enter translated to MLB terms (each stat times the MLB/AAA ratio of players who played both levels
  in a season, from seasons before the one projected) and at 60% of their weight.
- Age: +0.6% a year under 29 and -0.3% a year over it on the good stats, the inverse on the bad ones.
- Playing time: Marcel's (PA = 0.5 PA last year + 0.1 the year before + 200; outs = 3 x (0.5 IP + 0.1 IP + 25, or 60
  for a starter)). Phase 1 measured that playing time is most of the error, so this is the weakest part on purpose:
  Phase 3 replaces it.
- Quality starts from `qs.py`.

Point in time: a projection for season T reads only seasons T-3..T-1 (and MLE factors from seasons before T).
"""

from __future__ import annotations

import json
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path

from . import qs as QS
from .lines import Person, SeasonLine, season_age

HIT_RATES = ["b_1b", "b_2b", "b_3b", "b_hr", "b_bbni", "b_ibb", "b_hbp", "b_so", "b_sf", "b_sh", "b_gidp", "b_sb",
             "b_cs", "b_r", "b_rbi"]
FLD_RATES = ["f_a", "f_ofa", "f_e", "f_dp", "f_tp", "f_pb"]
PIT_RATES = ["p_so", "p_bbni", "p_ibb", "p_hbp", "p_hr", "p_er", "p_h", "p_wp", "p_bk", "p_pko"]
REL_RATES = ["p_sv", "p_hld", "p_bs", "p_ir", "p_irs"]
START_RATES = ["p_cg", "p_sho"]

BAD = {"b_so", "b_gidp", "b_cs", "p_bbni", "p_ibb", "p_hbp", "p_hr", "p_er", "p_h", "p_wp", "p_bk"}
NO_AGE = set(FLD_RATES) | {"b_ibb", "b_sh", "b_sf", "p_pko"} | set(REL_RATES) | set(START_RATES)

HIT_W, PIT_W = (5, 4, 3), (3, 2, 1)
# Model v4 switches (studies/PREREG-model-v4.md); the defaults are the build before it.
# DEPTH_TARGET: what each pitcher's IP per start is regressed toward: "pooled" the three seasons before together,
# "last" the season before (2020 skipped). AGING_H1: stat-by-stat aging curves (`aging.fit`) for the projected season
# in place of the flat rule; AGING_LATER: the same for the seasons after it (`value.season_lines`).
DEPTH_TARGET = "pooled"
AGING_H1: dict | None = None
AGING_LATER: dict | None = None
HIT_REG, PIT_REG, REL_REG, FLD_REG = 1200.0, 300.0, 30.0, 600.0
AAA_WEIGHT = 0.6
# Double-A (studies/PREREG-model-v5.md stage 6): "off" leaves Double-A lines out (today's build); "add" projects the
# players whose only line in the three seasons is Double-A, and nobody else changes; "all" puts Double-A lines in every
# record. A Double-A season counts at 0.36 of an MLB one (0.6 taken once more for the level below), each stat times the
# chained Triple-A/Double-A and MLB/Triple-A ratios, its part of the record regressed toward the translated Double-A
# average.
DOUBLE_A = "off"
AA_WEIGHT = 0.36
# What the study adopted (AA2): the tools read Double-A lines into every record (`pt.project` sets DOUBLE_A to "all"
# while it projects), with playing time from models/pt-aa-v1.json and the two rate fits refitted on those records
# (models/*-rates-aa.json). Without the three files, or with FA_MLB_AA=off, the tools build as before.
_MODELS = Path(__file__).resolve().parents[2] / "models"
DOUBLE_A_FILES = {"pt": _MODELS / "pt-aa-v1.json", "pitcher": _MODELS / "pitcher-rates-aa.json",
                  "hitter": _MODELS / "hitter-rates-aa.json"}


def double_a_in_use() -> bool:
    import os

    return os.environ.get("FA_MLB_AA") != "off" and all(p.exists() for p in DOUBLE_A_FILES.values())


def levels() -> tuple[int, ...]:
    """The Stats API sport ids the tools load: MLB and Triple-A, and Double-A when it is in use."""
    return (1, 11, 12) if double_a_in_use() else (1, 11)
RELIEF_OUTS = 3.3  # outs in an average relief appearance
FIELD_POS = ("C", "1B", "2B", "3B", "SS", "LF", "CF", "RF")


@dataclass
class Projection:
    mlbam_id: int
    name: str
    season: int
    age: float | None
    hitter: dict[str, float] = field(default_factory=dict)  # projected counts (b_*, f_*)
    pitcher: dict[str, float] = field(default_factory=dict)  # projected counts (p_*)
    hit_rates: dict[str, float] = field(default_factory=dict)  # per PA
    pit_rates: dict[str, float] = field(default_factory=dict)  # per out / per relief app / per start
    main_pos: str | None = None
    pos_games: dict[str, int] = field(default_factory=dict)  # fielding games by position, last season with any
    role: str = "H"  # H, SP, RP, TWP
    ip_per_gs: float = 0.0
    era: float = 0.0
    start_share: float = 0.0  # share of outs pitched in starts
    pa_per_g: float = 4.0
    # Playing time two and three seasons ahead (h -> PA or outs) where playing-time model v1 set it (`pt.apply`);
    # empty means `value.py`'s rule. `pt_model` names who set this season's time ("" = Marcel's).
    pa_ahead: dict[int, float] = field(default_factory=dict)
    outs_ahead: dict[int, float] = field(default_factory=dict)
    pt_model: str = ""
    # The adopted rate fits applied after v0b ("pitcher-v1", "hitter-v1L", ...; empty = v0b's rates as projected).
    rate_models: list[str] = field(default_factory=list)
    # The aging curves for the seasons after this one ("aging-v1" = `models/aging-v1.json`, set by `pt.project`;
    # empty = the flat rule; studies/PREREG-model-v4.md stage 3).
    later_aging: str = ""


def _hit_counts(ln: SeasonLine) -> dict[str, float]:
    b = dict(ln.bat)
    b["b_bbni"] = b.get("b_bb", 0) - b.get("b_ibb", 0)
    for k in FLD_RATES:
        b[k] = ln.fld.get(k, 0.0)
    return b


def _pit_counts(ln: SeasonLine) -> dict[str, float]:
    p = dict(ln.pit)
    p["p_bbni"] = p.get("p_bb", 0) - p.get("p_ibb", 0)
    return p


def age_mult(age: float | None, stat: str) -> float:
    if age is None or stat in NO_AGE:
        return 1.0
    m = 1 + 0.006 * (29 - age) if age < 29 else 1 - 0.003 * (age - 29)
    return 1 / m if stat in BAD else m


def _age(age: float | None, eff: float | None, side: str, stat: str) -> float:
    """The age adjustment of one rate: the flat rule, or with `AGING_H1` the curves from the player's weighted mean
    age over the seasons in his rate to his age in the projected season (studies/PREREG-model-v4.md stage 3)."""
    if AGING_H1 is None:
        return age_mult(age, stat)
    from . import aging

    if stat in NO_AGE:
        return 1.0
    return aging.mult(AGING_H1, side, stat, age, eff)


def main_position(pos_games: dict[str, int]) -> str | None:
    f = {p: g for p, g in pos_games.items() if p in FIELD_POS and g > 0}
    if f:
        return max(f, key=f.get)
    return "DH" if pos_games.get("DH") else None


@dataclass
class Context:
    """What a projection for `season` may know: league averages and MLE factors from earlier seasons only."""
    season: int
    hit_avg: dict[str, float]
    pos_fld_avg: dict[str, dict[str, float]]
    pit_avg: dict[str, float]
    rel_avg: dict[str, float]
    start_avg: dict[str, float]
    mle_hit: dict[str, float]
    mle_pit: dict[str, float]
    ipgs_avg: float
    # The Triple-A averages translated to MLB terms (each AAA rate times its MLE factor): what an average Triple-A
    # player would do in MLB. Used as the regression target for the Triple-A part of a player's record when
    # `level_target` is on (v0b, studies/PREREG-projection-v0.md).
    hit_avg_aaa: dict[str, float] = field(default_factory=dict)
    pit_avg_aaa: dict[str, float] = field(default_factory=dict)
    level_target: bool = False
    # Double-A (DOUBLE_A not "off"): chained translation factors and the translated Double-A averages.
    mle_hit_aa: dict[str, float] = field(default_factory=dict)
    mle_pit_aa: dict[str, float] = field(default_factory=dict)
    hit_avg_aa: dict[str, float] = field(default_factory=dict)
    pit_avg_aa: dict[str, float] = field(default_factory=dict)


def _ratio(num: dict[str, float], den: float, keys) -> dict[str, float]:
    return {k: (num.get(k, 0.0) / den if den else 0.0) for k in keys}


def build_context(lines: dict[tuple[int, str], dict[int, SeasonLine]], season: int,
                  level_target: bool = False) -> Context:
    seasons = [season - 3, season - 2, season - 1]
    ah_tot, a_pa, ap_tot, a_outs = defaultdict(float), 0.0, defaultdict(float), 0.0
    for s in seasons:
        for ln in lines.get((s, "AAA"), {}).values():
            if ln.bat.get("b_pa", 0) > 0 and not ln.pit.get("p_outs"):
                b = _hit_counts(ln)
                for k in HIT_RATES:
                    ah_tot[k] += b.get(k, 0.0)
                a_pa += ln.pa
            if ln.outs > 0:
                pc = _pit_counts(ln)
                for k in PIT_RATES:
                    ap_tot[k] += pc.get(k, 0.0)
                a_outs += ln.outs
    hit_tot, pa_tot = defaultdict(float), 0.0
    pos_tot, pos_pa = defaultdict(lambda: defaultdict(float)), defaultdict(float)
    pit_tot, outs_tot = defaultdict(float), 0.0
    rel_tot, rel_apps = defaultdict(float), 0.0
    st_tot, gs_tot, st_outs = defaultdict(float), 0.0, 0.0
    depth = defaultdict(lambda: [0.0, 0.0])  # season -> [start outs, starts]
    for s in seasons:
        for ln in lines.get((s, "MLB"), {}).values():
            if ln.bat.get("b_pa", 0) > 0 and not ln.pit.get("p_outs"):
                b = _hit_counts(ln)
                for k in HIT_RATES:
                    hit_tot[k] += b.get(k, 0.0)
                pa_tot += ln.pa
                mp = main_position(ln.pos_games)
                if mp:
                    for k in FLD_RATES:
                        pos_tot[mp][k] += b.get(k, 0.0)
                    pos_pa[mp] += ln.pa
            if ln.outs > 0:
                p = _pit_counts(ln)
                for k in PIT_RATES:
                    pit_tot[k] += p.get(k, 0.0)
                outs_tot += ln.outs
                apps = p.get("p_g", 0) - p.get("p_gs", 0)
                if apps > 0:
                    for k in REL_RATES:
                        rel_tot[k] += p.get(k, 0.0)
                    rel_apps += apps
                if p.get("p_gs", 0) > 0:
                    for k in START_RATES:
                        st_tot[k] += p.get(k, 0.0)
                    gs_tot += p["p_gs"]
                    so_ = max(0.0, ln.outs - max(0.0, apps) * RELIEF_OUTS)
                    st_outs += so_
                    depth[s][0] += so_
                    depth[s][1] += p["p_gs"]
    mle_hit, mle_pit = mle_factors(lines, [s for s in seasons])
    aa = _double_a_context(lines, seasons, mle_hit, mle_pit) if DOUBLE_A != "off" else {}
    return Context(
        season=season,
        hit_avg=_ratio(hit_tot, pa_tot, HIT_RATES),
        pos_fld_avg={pos: _ratio(t, pos_pa[pos], FLD_RATES) for pos, t in pos_tot.items()},
        pit_avg=_ratio(pit_tot, outs_tot, PIT_RATES),
        rel_avg=_ratio(rel_tot, rel_apps, REL_RATES),
        start_avg=_ratio(st_tot, gs_tot, START_RATES),
        mle_hit=mle_hit, mle_pit=mle_pit,
        ipgs_avg=_depth_target(depth, st_outs, gs_tot),
        hit_avg_aaa={k: v * mle_hit.get(k, 1.0) for k, v in _ratio(ah_tot, a_pa, HIT_RATES).items()},
        pit_avg_aaa={k: v * mle_pit.get(k, 1.0) for k, v in _ratio(ap_tot, a_outs, PIT_RATES).items()},
        level_target=level_target,
        **aa,
    )


def _double_a_context(lines, seasons, mle_hit, mle_pit) -> dict:
    """Chained factors (Triple-A/Double-A from players at both in one season, times v0b's MLB/Triple-A) and the
    Double-A averages in MLB terms, over the same seasons."""
    fh, fp = mle_factors(lines, seasons, upper="AAA", lower="AA")
    ch = {k: fh.get(k, 1.0) * mle_hit.get(k, 1.0) for k in HIT_RATES}
    cp = {k: fp.get(k, 1.0) * mle_pit.get(k, 1.0) for k in PIT_RATES}
    ht, hpa, pt_, pouts = defaultdict(float), 0.0, defaultdict(float), 0.0
    for s in seasons:
        for ln in lines.get((s, "AA"), {}).values():
            if ln.bat.get("b_pa", 0) > 0 and not ln.pit.get("p_outs"):
                b = _hit_counts(ln)
                for k in HIT_RATES:
                    ht[k] += b.get(k, 0.0)
                hpa += ln.pa
            if ln.outs > 0:
                pc = _pit_counts(ln)
                for k in PIT_RATES:
                    pt_[k] += pc.get(k, 0.0)
                pouts += ln.outs
    return {"mle_hit_aa": ch, "mle_pit_aa": cp,
            "hit_avg_aa": {k: v * ch[k] for k, v in _ratio(ht, hpa, HIT_RATES).items()} if hpa else {},
            "pit_avg_aa": {k: v * cp[k] for k, v in _ratio(pt_, pouts, PIT_RATES).items()} if pouts else {}}


def _depth_target(depth: dict, st_outs: float, gs_tot: float) -> float:
    if DEPTH_TARGET == "last":
        for s in sorted(depth, reverse=True):
            if s != 2020 and depth[s][1] > 0:
                return depth[s][0] / depth[s][1] / 3
    return (st_outs / gs_tot / 3) if gs_tot else 5.2


def mle_factors(lines, seasons, min_pa=60, min_outs=45, upper: str = "MLB",
                lower: str = "AAA") -> tuple[dict[str, float], dict[str, float]]:
    """Upper-level rate / lower-level rate per stat (MLB / AAA unless named), over players with both levels in one
    season, weighted by the smaller sample."""
    hn, hd = defaultdict(float), defaultdict(float)
    pn, pd = defaultdict(float), defaultdict(float)
    for s in seasons:
        mlb, aaa = lines.get((s, upper), {}), lines.get((s, lower), {})
        for pid, a in aaa.items():
            m = mlb.get(pid)
            if not m:
                continue
            if a.pa >= min_pa and m.pa >= min_pa and not m.pit.get("p_outs"):
                w = 2 / (1 / a.pa + 1 / m.pa)
                ab, mb = _hit_counts(a), _hit_counts(m)
                for k in HIT_RATES:
                    hn[k] += w * mb.get(k, 0) / m.pa
                    hd[k] += w * ab.get(k, 0) / a.pa
            if a.outs >= min_outs and m.outs >= min_outs:
                w = 2 / (1 / a.outs + 1 / m.outs)
                ap, mp = _pit_counts(a), _pit_counts(m)
                for k in PIT_RATES:
                    pn[k] += w * mp.get(k, 0) / m.outs
                    pd[k] += w * ap.get(k, 0) / a.outs
    fh = {k: (hn[k] / hd[k] if hd[k] > 0 else 1.0) for k in HIT_RATES}
    fp = {k: (pn[k] / pd[k] if pd[k] > 0 else 1.0) for k in PIT_RATES}
    return fh, fp


def _target(mlb: dict[str, float], aaa: dict[str, float], mlb_share: float, on: bool,
            aa: dict[str, float] | None = None, aa_share: float = 0.0) -> dict[str, float]:
    """Regression target: the MLB average (v0), or with `on` the MLB average for the MLB share of the player's
    weighted playing time and the translated Triple-A average for the rest (v0b); with Double-A in the record, its
    share goes to the translated Double-A average (stage 6)."""
    if not on or not aaa:
        return mlb
    m = max(0.0, min(1.0, mlb_share))
    d = max(0.0, min(1.0 - m, aa_share)) if aa else 0.0
    return {k: m * mlb[k] + (1 - m - d) * aaa.get(k, mlb[k]) + (d * aa.get(k, mlb[k]) if d else 0.0) for k in mlb}


def _level(h, ctx: "Context", side: str) -> tuple[float, dict[str, float]]:
    """A line's weight in the record and its translation factors."""
    if h.level == "MLB":
        return 1.0, {}
    if h.level == "AA":
        return AA_WEIGHT, (ctx.mle_hit_aa if side == "H" else ctx.mle_pit_aa)
    return AAA_WEIGHT, (ctx.mle_hit if side == "H" else ctx.mle_pit)


def project_player(pid: int, history: list[SeasonLine], person: Person | None, ctx: Context) -> Projection | None:
    T = ctx.season
    hist = [h for h in history if T - 3 <= h.season < T]
    if not hist:
        return None
    age = season_age(person.birth_date if person else None, T)
    pr = Projection(pid, person.name if person else str(pid), T, age)

    # Hitting.
    num, den, den_mlb, den_aa = defaultdict(float), 0.0, 0.0, 0.0
    fnum, fden = defaultdict(float), 0.0
    pa_by_season = defaultdict(float)
    g_by_season = defaultdict(float)
    birth = person.birth_date if person else None
    age_w_h = [0.0, 0.0]  # sum(weight x age), sum(weight) over the seasons in the hitting rate
    pos_last: dict[str, int] = {}
    for h in hist:
        if h.pa <= 0:
            continue
        wy = HIT_W[T - 1 - h.season]
        lam, fac = _level(h, ctx, "H")
        b = _hit_counts(h)
        for k in HIT_RATES:
            v = b.get(k, 0.0) * fac.get(k, 1.0)
            num[k] += wy * lam * v
        den += wy * lam * h.pa
        if h.level == "AA":
            den_aa += wy * lam * h.pa
        a_s = season_age(birth, h.season)
        if a_s is not None:
            age_w_h[0] += wy * lam * h.pa * a_s
            age_w_h[1] += wy * lam * h.pa
        if h.level == "MLB":
            den_mlb += wy * h.pa
        for k in FLD_RATES:
            fnum[k] += wy * lam * b.get(k, 0.0)
        fden += wy * lam * h.pa
        if h.level == "MLB":
            pa_by_season[h.season] += h.pa
            g_by_season[h.season] += h.bat.get("b_g", 0)
    with_pos = [h for h in hist if h.pos_games]
    if with_pos:
        last = max(h.season for h in with_pos)
        for h in with_pos:
            if h.season == last:
                for p, g in h.pos_games.items():
                    pos_last[p] = pos_last.get(p, 0) + g
    pitched_outs = sum(h.outs for h in hist)
    batted_pa = sum(h.pa for h in hist)
    is_hitter = batted_pa >= 50 and batted_pa * 2 > pitched_outs / 3 or batted_pa >= 300
    if is_hitter and den > 0:
        pr.pos_games = pos_last
        pr.main_pos = main_position(pos_last)
        tgt = _target(ctx.hit_avg, ctx.hit_avg_aaa, den_mlb / den, ctx.level_target, ctx.hit_avg_aa, den_aa / den)
        eff = age_w_h[0] / age_w_h[1] if age_w_h[1] > 0 else None
        reg = {k: (num[k] + HIT_REG * tgt[k]) / (den + HIT_REG) * _age(age, eff, "H", k) for k in HIT_RATES}
        favg = ctx.pos_fld_avg.get(pr.main_pos or "", {k: 0.0 for k in FLD_RATES})
        for k in FLD_RATES:
            reg[k] = (fnum[k] + FLD_REG * favg.get(k, 0.0)) / (fden + FLD_REG)
        pa = 0.5 * pa_by_season.get(T - 1, 0) + 0.1 * pa_by_season.get(T - 2, 0) + 200
        g_seen = sum(g_by_season.values())
        pa_g = (sum(pa_by_season.values()) / g_seen) if g_seen >= 20 else 3.9
        pr.pa_per_g = min(4.6, max(3.0, pa_g))
        pr.hit_rates = reg
        pr.hitter = hitter_line(reg, pa)

    # Pitching.
    pnum, pden, pden_mlb, pden_aa = defaultdict(float), 0.0, 0.0, 0.0
    rnum, rden = defaultdict(float), 0.0
    snum, sden = defaultdict(float), 0.0
    w_outs_start, w_outs = 0.0, 0.0
    ip_by_season = defaultdict(float)
    age_w_p = [0.0, 0.0]
    for h in hist:
        if h.outs <= 0:
            continue
        wy = PIT_W[T - 1 - h.season]
        lam, fac = _level(h, ctx, "P")
        p = _pit_counts(h)
        for k in PIT_RATES:
            v = p.get(k, 0.0) * fac.get(k, 1.0)
            pnum[k] += wy * lam * v
        pden += wy * lam * h.outs
        if h.level == "AA":
            pden_aa += wy * lam * h.outs
        a_s = season_age(birth, h.season)
        if a_s is not None:
            age_w_p[0] += wy * lam * h.outs * a_s
            age_w_p[1] += wy * lam * h.outs
        if h.level == "MLB":
            pden_mlb += wy * h.outs
        apps = max(0.0, p.get("p_g", 0) - p.get("p_gs", 0))
        if apps > 0:
            for k in REL_RATES:
                rnum[k] += wy * lam * p.get(k, 0.0)
            rden += wy * lam * apps
        gs = p.get("p_gs", 0)
        start_outs = max(0.0, h.outs - apps * RELIEF_OUTS) if gs else 0.0
        if gs:
            for k in START_RATES:
                snum[k] += wy * lam * p.get(k, 0.0)
            sden += wy * lam * gs
        w_outs_start += wy * lam * start_outs
        w_outs += wy * lam * h.outs
        if h.level == "MLB":
            ip_by_season[h.season] += h.outs / 3
    if pden > 0 and (not is_hitter or pitched_outs >= 60):
        tgt = _target(ctx.pit_avg, ctx.pit_avg_aaa, pden_mlb / pden, ctx.level_target, ctx.pit_avg_aa, pden_aa / pden)
        eff = age_w_p[0] / age_w_p[1] if age_w_p[1] > 0 else None
        rates = {k: (pnum[k] + PIT_REG * tgt[k]) / (pden + PIT_REG) * _age(age, eff, "P", k) for k in PIT_RATES}
        for k in REL_RATES:
            rates[k] = (rnum[k] + REL_REG * ctx.rel_avg[k]) / (rden + REL_REG)
        for k in START_RATES:
            rates[k] = (snum[k] + 10 * ctx.start_avg.get(k, 0.0)) / (sden + 10)
        share = w_outs_start / w_outs if w_outs else 0.0
        starter = share >= 0.5
        ipgs = ((w_outs_start / 3) + 10 * ctx.ipgs_avg) / (sden + 10) if sden else ctx.ipgs_avg
        outs = 3 * (0.5 * ip_by_season.get(T - 1, 0) + 0.1 * ip_by_season.get(T - 2, 0) + (60 if starter else 25))
        pr.pit_rates = rates
        pr.start_share = share
        pr.ip_per_gs = ipgs
        pr.era = 27 * rates["p_er"]
        pr.pitcher = pitcher_line(rates, outs, share, ipgs)
        pr.role = ("TWP" if pr.hitter else ("SP" if starter else "RP"))
    elif not pr.hitter:
        return None
    return pr


def hitter_line(rates: dict[str, float], pa: float) -> dict[str, float]:
    b = {k: rates[k] * pa for k in rates}
    b["b_pa"] = pa
    b["b_bb"] = b.get("b_bbni", 0) + b.get("b_ibb", 0)
    return b


def pitcher_line(rates: dict[str, float], outs: float, start_share: float, ipgs: float) -> dict[str, float]:
    p = {k: rates[k] * outs for k in PIT_RATES}
    start_outs = outs * start_share
    gs = start_outs / (3 * ipgs) if ipgs > 0 and start_outs > 0 else 0.0
    apps = (outs - start_outs) / RELIEF_OUTS
    for k in REL_RATES:
        p[k] = rates[k] * apps
    for k in START_RATES:
        p[k] = rates[k] * gs
    p["p_outs"], p["p_ip"], p["p_gs"], p["p_g"] = outs, outs / 3, gs, gs + apps
    p["p_bb"] = p["p_bbni"] + p["p_ibb"]
    p["p_qs"] = gs * QS.qs_rate(ipgs, 27 * rates["p_er"])
    return p


# v0b (the blended regression target) is the projection the values use: the pre-registered backtest's decision rule
# (studies/PREREG-projection-v0.md; results in studies/results/backtest-v0-2026-12-11.json, pooled RMSE 90.0 vs 91.1).
LEVEL_TARGET = True

# Pitcher rates (studies/PREREG-pitcher-rates-v1.md): when that study adopts a model, its fit is written here and
# replaces v0b's five rates per out (strikeouts, walks, hit batters, home runs, earned runs). No file: v0b as is.
PITCHER_MODEL_FILE = Path(__file__).resolve().parents[2] / "models" / "pitcher-rates.json"
RATE_TARGETS = ("p_so", "p_bbni", "p_hbp", "p_hr", "p_er")
RATE_INPUTS = ("p_so", "p_bbni", "p_hbp", "p_hr", "p_er", "p_h")


def load_pitcher_model(path: Path | None = None) -> dict | None:
    p = path or (DOUBLE_A_FILES["pitcher"] if DOUBLE_A == "all" and DOUBLE_A_FILES["pitcher"].exists()
                 else PITCHER_MODEL_FILE)
    return json.loads(p.read_text()) if p.exists() else None


def apply_pitcher_model(projs: dict[int, "Projection"], model: dict, pitch_table: dict | None = None,
                        warn=print) -> str:
    """Replace each pitcher's five rates with the adopted model's and rebuild his line (same outs, role and starts).
    A pitch-feature model ("v1") needs the pitch tables (`pitches.load_pitcher_season`); without them it falls back to
    the same regression without the features ("v1L", stored beside it) and says so. Returns the model used."""
    import numpy as np

    from . import pitch_features as PF

    name = model["adopted"]
    if name == "v1" and pitch_table is None:
        warn("pitcher rates: no pitch tables here, so the v1L fit (no pitch features) is used instead of v1")
        name = "v1L"
    fits = {k: PF.Ridge.from_json(v) for k, v in model["fits"][name].items()}
    means = PF.level_means(pitch_table) if name == "v1" else {}
    byp = PF.by_pitcher(pitch_table) if name == "v1" else {}
    for pr in projs.values():
        if not pr.pit_rates or not pr.pitcher:
            continue
        x = [pr.pit_rates[k] for k in RATE_INPUTS] + [(pr.age if pr.age is not None else 28.0) - 28.0]
        if name == "v1":
            f = PF.features(byp.get(pr.mlbam_id, []), pr.season, means)
            x += [f[c] for c in PF.NAMES]
        X = np.array([x], float)
        for k in RATE_TARGETS:
            pr.pit_rates[k] = float(fits[k].predict(X)[0])
        pr.era = 27 * pr.pit_rates["p_er"]
        pr.pitcher = pitcher_line(pr.pit_rates, pr.pitcher["p_outs"], pr.start_share, pr.ip_per_gs)
        pr.rate_models.append(f"pitcher-{name}")
    return name


def project_all(lines, people: dict[int, Person], season: int,
                level_target: bool = LEVEL_TARGET, pitcher_model: dict | str | None = "auto",
                pitch_table: dict | None = None) -> dict[int, Projection]:
    """Every projection for `season`. pitcher_model "auto" applies the adopted pitcher-rates fit when there is one
    (`models/pitcher-rates.json`, with the pitch tables from the store when the fit needs them); None is v0b as
    committed (the studies pass None so they stay reproducible)."""
    ctx = build_context(lines, season, level_target)
    hist: dict[int, list[SeasonLine]] = defaultdict(list)
    for (s, lvl), ls in lines.items():
        if season - 3 <= s < season and (lvl != "AA" or DOUBLE_A != "off"):
            for pid, ln in ls.items():
                hist[pid].append(ln)
    if DOUBLE_A == "add":  # Double-A only for the players with nothing above it in the window
        hist = defaultdict(list, {pid: (h if all(x.level == "AA" for x in h) else [x for x in h if x.level != "AA"])
                                  for pid, h in hist.items()})
    out = {}
    for pid, h in hist.items():
        pr = project_player(pid, h, people.get(pid), ctx)
        if pr:
            out[pid] = pr
    apply_adopted_pitcher_model(out, pitcher_model, pitch_table)
    return out


def apply_adopted_pitcher_model(projs: dict[int, Projection], pitcher_model: dict | str | None = "auto",
                                pitch_table: dict | None = None) -> str | None:
    """The adopted pitcher-rates fit ("auto": `models/pitcher-rates.json` if there is one) on finished projections,
    with the pitch tables from the store when the fit needs them. Run it after anything that reads v0b's rates as an
    input it was fit on (the playing-time model's quality feature: `pt.project` calls this last). Returns the model
    used, or None."""
    model = load_pitcher_model() if pitcher_model == "auto" else pitcher_model
    if not model:
        return None
    if pitch_table is None and model.get("adopted") == "v1":
        from . import pitches as PX

        path = PX.store_dir() / "derived" / "pitcher_season.parquet"
        pitch_table = PX.load_pitcher_season(path) if path.exists() else None
    return apply_pitcher_model(projs, model, pitch_table)


# Hitter rates (studies/PREREG-hitter-rates-v1.md, PREREG-values-v2.md decision 3): when both studies adopt a model, its
# fit is written here and replaces v0b's 14 scored batting rates per PA. No file: v0b's hitting rates as they are.
HITTER_MODEL_FILE = Path(__file__).resolve().parents[2] / "models" / "hitter-rates.json"
HIT_TARGETS = ("b_1b", "b_2b", "b_3b", "b_hr", "b_bbni", "b_ibb", "b_hbp", "b_so", "b_sf", "b_gidp", "b_sb", "b_cs",
               "b_r", "b_rbi")


def load_hitter_model(path: Path | None = None) -> dict | None:
    p = path or (DOUBLE_A_FILES["hitter"] if DOUBLE_A == "all" and DOUBLE_A_FILES["hitter"].exists()
                 else HITTER_MODEL_FILE)
    return json.loads(p.read_text()) if p.exists() else None


def apply_hitter_model(projs: dict[int, "Projection"], model: dict, batter_table: dict | None = None,
                       warn=print) -> str:
    """Replace each hitter's 14 scored batting rates with the adopted model's and rebuild his line at the same PA
    (fielding stays v0b's). A batter-feature model ("v1") needs the batter tables (`pitches.load_batter_season`);
    without them it falls back to the same regression without the features ("v1L", stored beside it) and says so.
    Returns the model used."""
    import numpy as np

    from . import pitch_features as PF

    name = model["adopted"]
    if name == "v1" and batter_table is None:
        warn("hitter rates: no batter tables here, so the v1L fit (no batter features) is used instead of v1")
        name = "v1L"
    fits = {k: PF.Ridge.from_json(v) for k, v in model["fits"][name].items()}
    means = PF.level_means(batter_table, PF.BATTER_FEATURES) if name == "v1" else {}
    byp = PF.by_pitcher(batter_table) if name == "v1" else {}
    for pr in projs.values():
        if not pr.hit_rates or not pr.hitter:
            continue
        x = [pr.hit_rates[k] for k in HIT_RATES] + [(pr.age if pr.age is not None else 28.0) - 28.0]
        if name == "v1":
            f = PF.batter_features(byp.get(pr.mlbam_id, []), pr.season, means)
            x += [f[c] for c in PF.BATTER_NAMES]
        X = np.array([x], float)
        new = {k: float(fits[k].predict(X)[0]) for k in HIT_TARGETS}
        pr.hit_rates.update(new)
        pr.hitter = hitter_line(pr.hit_rates, pr.hitter["b_pa"])
        pr.rate_models.append(f"hitter-{name}")
    return name


def apply_adopted_aging(projs: dict[int, Projection]) -> str | None:
    """Names the adopted later-season aging curves on finished projections (`models/aging-v1.json`; none or
    FA_MLB_AGING=flat: the flat rule stays). Returns the name used, or None."""
    from . import aging

    if aging.load_model() is None:
        return None
    for pr in projs.values():
        pr.later_aging = aging.MODEL_NAME
    return aging.MODEL_NAME


def apply_adopted_hitter_model(projs: dict[int, Projection], hitter_model: dict | str | None = "auto",
                               batter_table: dict | None = None) -> str | None:
    """The adopted hitter-rates fit ("auto": `models/hitter-rates.json` if there is one) on finished projections, with
    the batter tables from the store when the fit needs them. Like the pitcher fit, it goes on after the playing-time
    model (`pt.project` calls this last). Returns the model used, or None."""
    model = load_hitter_model() if hitter_model == "auto" else hitter_model
    if not model:
        return None
    if batter_table is None and model.get("adopted") == "v1":
        from . import pitches as PX

        path = PX.store_dir() / "derived" / "batter_season.parquet"
        batter_table = PX.load_batter_season(path) if path.exists() else None
    return apply_hitter_model(projs, model, batter_table)
