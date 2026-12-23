"""Aging curves stat by stat (model v4 stage 3, studies/PREREG-model-v4.md).

The delta method on MLB season lines: for consecutive seasons (Y, Y+1) of the same player, neither 2020, both with
100+ PA (hitters) or 60+ outs (pitchers), the year's change at age a (age on July 1 of Y) is
sum(w x rel. rate in Y+1) / sum(w x rel. rate in Y), w the harmonic mean of the two seasons' PA (outs), each rate
relative to MLB's rate of that stat in its season (so the league's own drift is not read as aging). The log changes are
smoothed over ages 20-41 with a Gaussian kernel (bandwidth 2 years, weights sum(w)); ages outside take the nearest end.
The curve C(a) is the running product, C(20) = 1. The delta method's survivor bias (players who fall off leave the
sample) is not corrected.

`mult(curves, side, stat, age_to, age_from)` is C(age_to) / C(age_from), log-linear between whole ages; a stat with no
curve is not aged.

What the study adopted (stage 3, AG-later): the curves age the seasons after the projected one (`value.season_lines`,
so contract and dynasty values); the projected season keeps v0b's flat rule. The live curves are fit on every MLB pair
2006-2026 and kept in `models/aging-v1.json` (`studies/model_v4.py --write-aging`); `FA_MLB_AGING=flat` in the
environment gives the flat rule back for the later seasons too.
"""

from __future__ import annotations

import json
import math
import os
from collections import defaultdict
from pathlib import Path

from .lines import season_age

MODEL_PATH = Path(__file__).resolve().parents[2] / "models" / "aging-v1.json"
MODEL_NAME = "aging-v1"

AGED_H = ("b_1b", "b_2b", "b_3b", "b_hr", "b_bbni", "b_hbp", "b_so", "b_gidp", "b_sb", "b_cs", "b_r", "b_rbi")
AGED_P = ("p_so", "p_bbni", "p_ibb", "p_hbp", "p_hr", "p_er", "p_h", "p_wp", "p_bk")
MIN_PA, MIN_OUTS = 100, 60
AGES = range(20, 42)
BANDWIDTH = 2.0


def _rates(ln, side: str) -> tuple[float, dict[str, float]] | None:
    from .project import _hit_counts, _pit_counts

    if side == "H":
        if ln.pa < MIN_PA:
            return None
        b = _hit_counts(ln)
        return ln.pa, {k: b.get(k, 0.0) / ln.pa for k in AGED_H}
    if ln.outs < MIN_OUTS:
        return None
    p = _pit_counts(ln)
    return ln.outs, {k: p.get(k, 0.0) / ln.outs for k in AGED_P}


def league_rates(lines, season: int) -> dict[str, dict[str, float]]:
    """MLB's rate of each aged stat in a season: all batting counts over all PA, all pitching counts over all outs."""
    from .project import _hit_counts, _pit_counts

    tot = {"H": defaultdict(float), "P": defaultdict(float)}
    den = {"H": 0.0, "P": 0.0}
    for ln in lines.get((season, "MLB"), {}).values():
        if ln.pa > 0:
            b = _hit_counts(ln)
            for k in AGED_H:
                tot["H"][k] += b.get(k, 0.0)
            den["H"] += ln.pa
        if ln.outs > 0:
            p = _pit_counts(ln)
            for k in AGED_P:
                tot["P"][k] += p.get(k, 0.0)
            den["P"] += ln.outs
    return {s: {k: (tot[s][k] / den[s] if den[s] else 0.0) for k in (AGED_H if s == "H" else AGED_P)}
            for s in ("H", "P")}


def fit(lines, people, first: int, last: int) -> dict:
    """Curves from MLB pairs (Y, Y+1) with first <= Y and Y+1 <= last, each rate relative to MLB's that season
    (the prereg's amendment of Dec 23 2026). `lines`: {(season, level): {mlbam: line}}."""
    lg = {Y: league_rates(lines, Y) for Y in range(first, last + 1) if (Y, "MLB") in lines}
    num = {s: defaultdict(lambda: defaultdict(float)) for s in ("H", "P")}
    den = {s: defaultdict(lambda: defaultdict(float)) for s in ("H", "P")}
    wsum = {s: defaultdict(float) for s in ("H", "P")}
    pairs = {"H": 0, "P": 0}
    for Y in range(first, last):
        if 2020 in (Y, Y + 1):
            continue
        a_lines, b_lines = lines.get((Y, "MLB"), {}), lines.get((Y + 1, "MLB"), {})
        for pid, la in a_lines.items():
            lb = b_lines.get(pid)
            per = people.get(pid)
            if lb is None or per is None or per.birth_date is None:
                continue
            age = season_age(per.birth_date, Y)
            for side in ("H", "P"):
                ra, rb = _rates(la, side), _rates(lb, side)
                if ra is None or rb is None:
                    continue
                w = 2.0 / (1.0 / ra[0] + 1.0 / rb[0])
                pairs[side] += 1
                wsum[side][age] += w
                la_, lb_ = lg[Y][side], lg[Y + 1][side]
                for k, v in ra[1].items():
                    if la_[k] > 0 and lb_[k] > 0:
                        num[side][k][age] += w * rb[1][k] / lb_[k]
                        den[side][k][age] += w * v / la_[k]
    out: dict = {"first": first, "last": last, "pairs": pairs, "bandwidth": BANDWIDTH, "curves": {"H": {}, "P": {}},
                 "weights": {s: {a: round(wsum[s][a], 1) for a in sorted(wsum[s])} for s in ("H", "P")}}
    for side, keys in (("H", AGED_H), ("P", AGED_P)):
        for k in keys:
            d = {a: math.log(num[side][k][a] / den[side][k][a]) for a in wsum[side]
                 if num[side][k][a] > 0 and den[side][k][a] > 0}
            sm = {}
            for a in AGES:
                tw = tx = 0.0
                for b, x in d.items():
                    kw = math.exp(-0.5 * ((a - b) / BANDWIDTH) ** 2) * wsum[side][b]
                    tw += kw
                    tx += kw * x
                sm[a] = tx / tw if tw > 0 else 0.0
            logc, c = {AGES[0]: 0.0}, 0.0
            for a in AGES[:-1]:
                c += sm[a]
                logc[a + 1] = c
            out["curves"][side][k] = {"log_c": {a: round(v, 6) for a, v in logc.items()},
                                      "yearly": {a: round(v, 6) for a, v in sm.items()}}
    return out


def _logc(curve: dict, age: float) -> float:
    lc = curve["log_c"]
    keys = sorted(int(a) for a in lc)
    lo, hi = keys[0], keys[-1]
    a = min(max(age, lo), hi)
    a0 = int(math.floor(a))
    if a0 >= hi:
        return float(lc[hi] if hi in lc else lc[str(hi)])
    get = (lambda x: lc[x]) if a0 in lc else (lambda x: lc[str(x)])
    t = a - a0
    return (1 - t) * get(a0) + t * get(a0 + 1)


def mult(curves: dict, side: str, stat: str, age_to: float | None, age_from: float | None) -> float:
    if age_to is None or age_from is None:
        return 1.0
    c = curves["curves"][side].get(stat)
    if c is None:
        return 1.0
    return math.exp(_logc(c, age_to) - _logc(c, age_from))


def to_json(curves: dict) -> dict:
    """The fit as the model file keeps it (ages as strings), with a checksum over the rest."""
    from .pt import checksum

    body = json.loads(json.dumps({"version": MODEL_NAME, "adopted": "later seasons only (AG-later)", **curves}))
    body["checksum"] = checksum(body)
    return body


def load_model(path: str | Path | None = None) -> dict | None:
    """The adopted curves, or None without a file or with FA_MLB_AGING=flat. A file whose checksum does not match
    its contents is refused."""
    if os.environ.get("FA_MLB_AGING") == "flat":
        return None
    p = Path(path) if path else MODEL_PATH
    if not p.exists():
        return None
    from .pt import checksum

    body = json.loads(p.read_text())
    if body.get("checksum") != checksum({k: v for k, v in body.items() if k != "checksum"}):
        raise ValueError(f"{p}: checksum does not match its contents")
    return body


_ADOPTED: dict = {}


def adopted(name: str) -> dict | None:
    """The curves a projection's `later_aging` names (loaded once), or None."""
    if name != MODEL_NAME:
        return None
    if name not in _ADOPTED:
        _ADOPTED[name] = load_model()
    return _ADOPTED[name]
