"""Rest-of-season rates in season (studies/PREREG-model-v5.md stage 5).

A projection's batting points per PA (hitters) and core points per out (pitchers: every scored pitching stat but quality
starts) blended with what the player has done so far this season:

    rate = (p0 x K + y x n) / (K + n)

p0 the preseason rate, y the year-to-date rate, n the year-to-date PA (outs), one K per group (hitters, starters,
relievers, by the projection's role), fitted walk-forward in the study and written to `models/ros-v1.json`. Fielding
is left out of what is blended (MLB has no by-date fielding rows) and quality starts stay at the projection (MLB's
season stats do not carry them, so the lineup run could not read them year to date).
"""

from __future__ import annotations

import json
from collections import defaultdict
from datetime import date
from pathlib import Path

from . import statsapi
from .lines import BAT_MAP, PIT_MAP, _num

MODEL_PATH = Path(__file__).resolve().parents[2] / "models" / "ros-v1.json"
MODEL_NAME = "ros-v1"
GROUPS = ("H", "SP", "RP")
NOT_CORE = {"p_qs", "p_nh", "p_pg"}  # per start, or not in MLB's day lines
DAY_LINES = Path("/mnt/project-files/mlb-pitching/day-lines")


# --- what is scored ------------------------------------------------------------------------------------------------

def batting_points(b: dict[str, float], rs) -> float:
    """The rule reading's points on the batting stats of a line (fielding left out)."""
    return rs.score({k: v for k, v in b.items() if k.startswith("b_")})


def core_points(p: dict[str, float], rs) -> float:
    """The rule reading's points on a pitching line, quality starts (and no-hitters, perfect games) left out."""
    return rs.score({k: v for k, v in p.items() if k.startswith("p_") and k not in NOT_CORE})


def group_of(pr, side: str) -> str:
    if side == "H":
        return "H"
    return "SP" if pr.start_share >= 0.5 else "RP"


def preseason(pr, rs) -> dict[str, tuple[str, float]]:
    """{side: (group, p0)} for each side the projection has: batting points per PA, core points per out."""
    out: dict[str, tuple[str, float]] = {}
    if pr.hitter and pr.hitter.get("b_pa", 0) > 0:
        out["H"] = ("H", batting_points(pr.hitter, rs) / pr.hitter["b_pa"])
    if pr.pitcher and pr.pitcher.get("p_outs", 0) > 0:
        out["P"] = (group_of(pr, "P"), core_points(pr.pitcher, rs) / pr.pitcher["p_outs"])
    return out


def blend(p0: float, y_pts: float, n: float, k: float) -> float:
    """(p0 K + y n) / (K + n), with y n = the year-to-date points."""
    return (p0 * k + y_pts) / (k + n) if k + n > 0 else p0


# --- year-to-date lines ----------------------------------------------------------------------------------------------

def season_dates(client, season: int) -> tuple[date, date]:
    f = client.get(statsapi.SOURCE, "summary", f"{statsapi.BASE}/seasons/{season}", {"sportId": 1},
                   **statsapi._open(date(season, 11, 30)))
    info = f.json()["seasons"][0]
    return date.fromisoformat(info["regularSeasonStartDate"]), date.fromisoformat(info["regularSeasonEndDate"])


def bat_line(st: dict) -> dict[str, float]:
    """`lines.level_season`'s batting mapping, on one Stats API row."""
    b = {k: _num(st.get(v)) for k, v in BAT_MAP.items()}
    b["b_1b"] = b["b_h"] - b["b_2b"] - b["b_3b"] - b["b_hr"]
    return b


def pit_line(st: dict) -> dict[str, float]:
    """`lines.level_season`'s pitching mapping, on one Stats API row."""
    p = {k: _num(st.get(v)) for k, v in PIT_MAP.items()}
    p["p_irs"] = max(0.0, p["p_ir"] - _num(st.get("inheritedRunnersScored")))
    p["p_ip"] = p["p_outs"] / 3
    return p


def hitting_window(client, start: date, end: date, rs) -> dict[int, tuple[float, float]]:
    """{mlbam_id: (batting points, PA)} over MLB regular-season games from start through end."""
    if end < start:
        return {}
    out = {}
    for r in statsapi.date_range_stats(client, "hitting", 1, start, end, game_type="R"):
        b = bat_line(r["stat"])
        if b["b_pa"] > 0:
            out[r["player"]["id"]] = (batting_points(b, rs), b["b_pa"])
    return out


def pitching_window(client, start: date, end: date, rs) -> dict[int, tuple[float, float]]:
    """{mlbam_id: (core points, outs)} from MLB's by-date pitching rows (what the tools read in season)."""
    if end < start:
        return {}
    out = {}
    for r in statsapi.date_range_stats(client, "pitching", 1, start, end, game_type="R"):
        p = pit_line(r["stat"])
        if p["p_outs"] > 0:
            out[r["player"]["id"]] = (core_points(p, rs), p["p_outs"])
    return out


DAY_COLS = {"p_outs": "outs", "p_so": "so", "p_gs": "gs", "p_cg": "cg", "p_sho": "sho", "p_sv": "sv", "p_hld": "hld",
            "p_bs": "bs", "p_ir": "ir", "p_pko": "pk", "p_hbp": "hbp", "p_bb": "bb", "p_ibb": "ibb", "p_wp": "wp",
            "p_bk": "bk", "p_er": "er", "p_hr": "hr", "p_h": "h"}


def day_line_windows(season: int, cuts: list[date], rs, root: Path | None = None) -> list[dict[int, tuple[float, float]]]:
    """The day-line store's pitching summed between cuts: window i is cuts[i] <= day < cuts[i+1]; each
    {mlbam_id: (core points, outs)} (the study's exact source, `PREREG-model-v5.md`)."""
    import pyarrow.parquet as pq

    t = pq.read_table(Path(root or DAY_LINES) / f"season={season}.parquet",
                      columns=["date", "pitcher", "irs_scored", *DAY_COLS.values()]).to_pydict()
    sums = [defaultdict(lambda: defaultdict(float)) for _ in range(len(cuts) - 1)]
    for i, d in enumerate(t["date"]):
        for w in range(len(cuts) - 1):
            if cuts[w] <= d < cuts[w + 1]:
                row = sums[w][t["pitcher"][i]]
                for k, c in DAY_COLS.items():
                    row[k] += t[c][i] or 0
                row["p_irs"] += (t["ir"][i] or 0) - (t["irs_scored"][i] or 0)
                break
    out = []
    for s in sums:
        o = {}
        for pid, row in s.items():
            if row["p_outs"] > 0:
                row["p_ip"] = row["p_outs"] / 3
                o[pid] = (core_points(row, rs), row["p_outs"])
        out.append(o)
    return out


# --- the model file ----------------------------------------------------------------------------------------------

def to_json(k: dict[str, float], seasons: list[int], extra: dict | None = None) -> dict:
    from .pt import checksum

    body = {"version": MODEL_NAME, "prereg": "studies/PREREG-model-v5.md", "form": "(p0 K + y n) / (K + n)",
            "units": {"H": "PA", "SP": "outs", "RP": "outs"}, "k": {g: float(k[g]) for g in GROUPS},
            "seasons": seasons, **(extra or {})}
    return {**body, "checksum": checksum(body)}


def load_model(path: str | Path | None = None) -> dict | None:
    from .pt import checksum

    p = Path(path) if path else MODEL_PATH
    if not p.exists():
        return None
    m = json.loads(p.read_text())
    body = {k: v for k, v in m.items() if k != "checksum"}
    if m.get("checksum") != checksum(body):
        raise ValueError(f"{p}: checksum does not match its contents")
    return m


def rest_of_season(projs: dict, ytd_h: dict, ytd_p: dict, model: dict, rs) -> dict[int, dict[str, dict]]:
    """For each projection and side: the group, p0, the year-to-date points and opportunities, and the blended rate."""
    out: dict[int, dict[str, dict]] = {}
    for pid, pr in projs.items():
        for side, (g, p0) in preseason(pr, rs).items():
            y_pts, n = (ytd_h if side == "H" else ytd_p).get(pid, (0.0, 0.0))
            out.setdefault(pid, {})[side] = {"group": g, "p0": p0, "ytd_pts": y_pts, "ytd_n": n,
                                             "rate": blend(p0, y_pts, n, model["k"][g])}
    return out
