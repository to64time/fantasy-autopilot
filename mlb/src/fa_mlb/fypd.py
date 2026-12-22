"""The 2026 class for the rookie draft day board (docs/BASEBALL-DRAFT-DAY.md; studies/PREREG-fypd-v1.md).

Kyle, Dec 16 2026: "lets do all of them. take your time and build them correct" (item 6: "Rookie draft day. A live board
that updates as picks are made and suggests trading up or down"). The board itself runs in TypeScript in the worker
(`@fa/planner` mlb/draft-day.ts: FODS's draft room read as picks are made, the best pick inside the bonus pool); this
module writes what it reads, `fixtures/models/mlb-fypd-2026.json`: every signed 2026 Rule 4 pick (the AAA league's
next FYPD, docs/BASEBALL-DRAFT.md) with his real signing bonus (what the CBA takes from the pool), the year's slot
values (the pool's assumed table) and his value in the league's dollars.

* **The value** is the prospects board's draft curve (`prospects.smooth` over 2008-2016 picks), read at his own pick or
  at the pick his bonus would have bought (`bonus_pick`), whichever the pre-registered study `fypd-v1` chose
  (`mlb/models/fypd-v1.json`).
* **The outcome** both readings are judged on is the prospects study's V (the next nine MLB seasons above the minimum,
  0.9 a year), priced with the values run in use (`values-2027-rule-summary.json`: its replacement rates and $ a point),
  so the curve needs no full values run (`report.compute`): only MLB's season lines, drafts and player lists.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import numpy as np

from . import prospects as X, value as V
from .scoring import Ruleset

REPO = Path(__file__).resolve().parents[3]
SUMMARY = Path("/mnt/project-files/mlb-valuation/values-2027-rule-summary.json")
MODEL_FILE = REPO / "mlb" / "models" / "fypd-v1.json"
FIXTURE = REPO / "fixtures" / "models" / "mlb-fypd-2026.json"
CURVE_DRAFTS = range(2008, 2017)
TEST_DRAFTS = (2017, 2018, 2019)
LAST_SEASON = 2026
REACH = 300  # the part of a class a 180-pick fantasy draft reaches (the primary metric's rows)


# ---------------------------------------------------------------------------------------------------------------
# The price of a season, from the values run's summary


def valuer_from_summary(rs: Ruleset, path: Path | str = SUMMARY) -> tuple[X.Valuer, dict]:
    """A `prospects.Valuer` on the replacement rates and price of a values run, read from its summary file."""
    s = json.loads(Path(path).read_text())
    rate = {k: float(v) for k, v in s["replacement_points_per_opportunity"].items()}
    cut = {k: list(v) for k, v in (s.get("replacement_players") or {}).items()}
    per_par = float(s["price_per_par"])
    inputs = {"summary": str(path), "season": s.get("season"), "variant": s.get("variant"),
              "playing_time": s.get("playing_time"), "price_per_par": per_par, "replacement": rate}
    return X.Valuer(rs, V.Replacement(rate, cut), per_par), inputs


# ---------------------------------------------------------------------------------------------------------------
# The bonus pick


def slot_table(raw: list[dict]) -> list[tuple[int, float]]:
    """(pick, slot value) for every pick in rounds 1-10 (with the competitive-balance rounds, "1C", "2C") that has a slot
    value above $0, in pick order, made non-increasing (a running minimum: the table's few out-of-order entries, such as
    a later pick filed with a slot, cannot make a later pick worth more)."""
    rows = []
    for p in raw:
        rnd = str(p.get("pickRound") or "")
        digits = "".join(ch for ch in rnd if ch.isdigit())
        if not digits or int(digits) > 10:
            continue
        v = p.get("pickValue")
        v = float(str(v).replace(",", "")) if v not in (None, "") else 0.0
        if v > 0 and p.get("pickNumber"):
            rows.append((int(p["pickNumber"]), v))
    rows.sort()
    out, low = [], float("inf")
    for n, v in rows:
        low = min(low, v)
        out.append((n, low))
    return out


def bonus_pick(bonus: float, own: int, table: list[tuple[int, float]]) -> int:
    """The first pick whose slot value is at or below the bonus (1 at or above the first slot); a bonus below every slot
    in the table reads as the later of his own pick and the pick after the table's last (PREREG-fypd-v1.md)."""
    if not table:
        return own
    if bonus >= table[0][1]:
        return 1
    for n, v in table:
        if v <= bonus:
            return n
    return max(own, table[-1][0] + 1)


# ---------------------------------------------------------------------------------------------------------------
# The study (fypd-v1)


@dataclass
class TestPick:
    year: int
    pick: int
    bonus_pick: int
    kind: str
    rank: int | None
    v: float
    c0: float
    c1: float


def cut_value(by_season: dict[int, float] | None, t: int, last: int = LAST_SEASON) -> float:
    """V after draft year t, counted through `last` (K = min(9, last - t) seasons)."""
    return X.future_value(by_season, t, min(X.HORIZON, last - t))


def test_rows(picks_by_year: dict[int, list[X.Pick]], tables: dict[int, list[tuple[int, float]]],
              vals: dict[int, dict[int, float]], curve: X.Smooth) -> list[TestPick]:
    rows = []
    for y, ps in picks_by_year.items():
        for p in ps:
            if not p.signed or not p.bonus or p.bonus <= 0:
                continue
            b = bonus_pick(p.bonus, p.number, tables[y])
            rows.append(TestPick(y, p.number, b, p.kind, p.rank, cut_value(vals.get(p.mlbam_id), y),
                                 curve.value(p.number, p.kind), curve.value(b, p.kind)))
    return rows


def _compare(rows: list[TestPick]) -> dict:
    y = np.array([r.v for r in rows])
    c0 = np.array([r.c0 for r in rows])
    c1 = np.array([r.c1 for r in rows])
    return {"n": len(rows), "share_with_value": round(float((y > 0).mean()), 4) if len(y) else None,
            "C0": {"spearman": round(X.spearman(c0, y), 4), "top10_share": round(X.top_share(c0, y), 4)},
            "C1": {"spearman": round(X.spearman(c1, y), 4), "top10_share": round(X.top_share(c1, y), 4)}}


def evaluate(rows: list[TestPick]) -> dict:
    """The pre-registered comparison: the primary rows (own pick or bonus pick within REACH), pooled and by year; the
    secondary numbers; the decision."""
    prim = [r for r in rows if r.pick <= REACH or r.bonus_pick <= REACH]
    out = {"primary": {"pooled": _compare(prim), **{str(y): _compare([r for r in prim if r.year == y]) for y in TEST_DRAFTS}},
           "all_signed": {"pooled": _compare(rows), **{str(y): _compare([r for r in rows if r.year == y]) for y in TEST_DRAFTS}}}
    ranked = [r for r in rows if r.rank]
    if len(ranked) >= 3:
        out["pipeline_rank"] = {"n": len(ranked),
                                "spearman_vs_v": round(X.spearman([-r.rank for r in ranked], [r.v for r in ranked]), 4),
                                "C0_same_rows": round(X.spearman([r.c0 for r in ranked], [r.v for r in ranked]), 4),
                                "C1_same_rows": round(X.spearman([r.c1 for r in ranked], [r.v for r in ranked]), 4)}
    pooled = out["primary"]["pooled"]
    gain = pooled["C1"]["spearman"] - pooled["C0"]["spearman"]
    years_ok = sum(1 for y in TEST_DRAFTS if out["primary"][str(y)]["C1"]["spearman"] >= out["primary"][str(y)]["C0"]["spearman"])
    out["c1_minus_c0"] = round(gain, 4)
    out["years_c1_at_least_c0"] = years_ok
    out["chosen"] = "bonus" if gain >= 0.02 and years_ok >= 2 else "pick"
    moved = [r for r in prim if r.bonus_pick != r.pick]
    out["moved"] = {"n": len(moved), "up": sum(1 for r in moved if r.bonus_pick < r.pick),
                    "down": sum(1 for r in moved if r.bonus_pick > r.pick)}
    return out


@dataclass
class StudyData:
    curve: X.Curve
    smooth: X.Smooth
    curve_picks: list[X.Pick]
    rows: list[TestPick]
    inputs: dict


def load_study(client, rs: Ruleset, summary: Path | str = SUMMARY) -> StudyData:
    """MLB 2008-2026, drafts 2008-2019 and the player lists that say who signed; the curve on 2008-2016 picks (counted
    through 2025, as the board in use) and the test rows of 2017-2019 (counted through 2026)."""
    from . import lines as L, statsapi
    val, inputs = valuer_from_summary(rs, summary)
    mlb = {s: L.level_season(client, 1, s) for s in range(2008, LAST_SEASON + 1)}
    vals = X.mlb_values(mlb, val)
    curve_vals = {pid: {s: v for s, v in by.items() if s <= 2025} for pid, by in vals.items()}
    curve_picks = X.history_picks(client, CURVE_DRAFTS, curve_vals)
    curve = X.draft_curve(curve_picks)
    sm = X.smooth(curve)
    seen = X.presence(client, range(min(TEST_DRAFTS), max(TEST_DRAFTS) + 4))
    picks_by_year, tables = {}, {}
    for y in TEST_DRAFTS:
        raw = statsapi.draft(client, y)
        signed = set().union(*(seen.get(k, set()) for k in range(y, y + 4)))
        picks_by_year[y] = X.read_picks(raw, y, signed)
        tables[y] = slot_table(raw)
    return StudyData(curve, sm, curve_picks, test_rows(picks_by_year, tables, vals, sm), inputs)


# ---------------------------------------------------------------------------------------------------------------
# The 2026 class, as the board reads it


def reading_in_use(path: Path = MODEL_FILE) -> str:
    """'bonus' or 'pick': the study's choice (mlb/models/fypd-v1.json); 'pick' (the board's reading before the study)
    when the file is missing."""
    try:
        return json.loads(path.read_text())["reading"]
    except (OSError, KeyError, ValueError):
        return "pick"


def age_on(birth: str | None, d: date) -> float | None:
    if not birth:
        return None
    return round((d - date.fromisoformat(birth[:10])).days / 365.25, 1)


def class_rows(raw: list[dict], year: int, curve: X.Smooth, cells: X.Curve, reading: str) -> list[dict]:
    """Every signed pick of the year (a bonus on record), with both readings' values and the one in use."""
    table = slot_table(raw)
    by_id = {(p.get("person") or {}).get("id"): p for p in raw}
    out = []
    for p in X.read_picks(raw, year):
        if not p.signed or not p.bonus or p.bonus <= 0:
            continue
        b = bonus_pick(p.bonus, p.number, table)
        v_pick, v_bonus = curve.value(p.number, p.kind), curve.value(b, p.kind)
        cell = cells.cells.get((X.bucket(b if reading == "bonus" else p.number), p.kind)) or {}
        r = by_id.get(p.mlbam_id) or {}
        school = r.get("school") or {}
        out.append({
            "mlbamId": p.mlbam_id, "name": p.name, "pos": p.pos, "kind": p.kind, "school": p.school,
            "schoolClass": school.get("schoolClass") or None,
            "age": age_on((r.get("person") or {}).get("birthDate"), date(year, 7, 1)),
            "club": p.club or None, "pick": p.number, "round": p.round, "rank": p.rank,
            "slot": round(p.slot) if p.slot else None, "bonus": round(p.bonus), "bonusPick": b,
            "valuePickM": round(v_pick / 1e6, 3), "valueBonusM": round(v_bonus / 1e6, 3),
            "valueM": round((v_bonus if reading == "bonus" else v_pick) / 1e6, 3),
            "hit": round(cell.get("hit", 0.0), 3) if cell else None,
        })
    out.sort(key=lambda d: d["pick"])
    return out


def build_fixture(client, rs: Ruleset, year: int = 2026, summary: Path | str = SUMMARY,
                  model: Path = MODEL_FILE, today: date | None = None) -> dict:
    from . import statsapi
    d = load_study(client, rs, summary)
    reading = reading_in_use(model)
    raw = statsapi.draft(client, year)
    players = class_rows(raw, year, d.smooth, d.curve, reading)
    slots = {str(p["pickNumber"]): round(float(str(p["pickValue"]).replace(",", "")))
             for p in raw if p.get("pickNumber") and p.get("pickValue") not in (None, "")}
    return {
        "version": 1,
        "draftYear": year,
        "builtAt": (today or date.today()).isoformat(),
        "reading": reading,
        "model": "fypd-v1" if model.exists() else "prospects-v1 curve (pick)",
        "note": ("Every signed 2026 Rule 4 pick (a bonus on record): the AAA league's next FYPD. valueM = the 2008-2016 "
                 "draft curve (V: the next nine MLB seasons above the minimum, 0.9 a year, in the league's dollars) read "
                 "at his own pick or at the pick his bonus would have bought (bonusPick), as fypd-v1 chose (reading). "
                 "bonus = his real signing bonus, what the CBA takes from the pool. slots = the real draft's slot "
                 "values by overall pick, the pool's assumed table (the CBA: 'based on draft slot')."),
        "inputs": {**d.inputs, "curve_drafts": [min(CURVE_DRAFTS), max(CURVE_DRAFTS)]},
        "curve": {kind: [[round(float(np.exp(x)), 1), round(v / 1e6, 3)] for x, v in pts] for kind, pts in d.smooth.points.items()},
        "slots": slots,
        "players": players,
    }


def write_fixture(fx: dict, path: Path = FIXTURE) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(fx, indent=1, ensure_ascii=False) + "\n")
    return path
