"""Pitching matchups: each start's context as of its day, the pitcher's own expectation, and the model the in-season
pitching planner applies (studies/PREREG-pitching-matchups-v1.md, docs/BASEBALL-PITCHING.md).

Context, from the pitch store's plate appearances before the start's day only:
- the opponent's offense against the starter's hand: wOBA (fixed weights, so MLB's team totals give the same number
  in season) and strikeout rate, this season plus 0.3 of last season, shrunk toward the league and the hand split
  toward the club's own;
- the park: the venue's plate appearances over the three seasons before against its home club's road games, shrunk;
- home or away.
The pitcher's own expectation E is his points per start this season and the two before, shrunk toward the league's.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Iterable

import duckdb
import numpy as np
import pyarrow as pa

from .http import write_atomic
from . import scoring, starts
from .pitches import store_dir as pitch_store
from .sql import lit_list

WOBA_W = {"ubb": 0.69, "hbp": 0.72, "b1": 0.88, "b2": 1.25, "b3": 1.58, "hr": 2.03}
PRIOR_SEASON_WEIGHT = 0.3
K_TEAM = {"woba": 1500.0, "k": 800.0}
K_HAND = 600.0
K_PARK = 12000.0
PARK_SEASONS = 3
FEATURES = {"M1": ["park_woba", "park_k", "home_c"], "M2": ["park_woba", "park_k", "home_c", "opp_woba", "opp_k"]}
GRID = {"a1": [0.4, 0.6, 0.8, 1.0], "a2": [0.0, 0.2, 0.4], "k": [4.0, 8.0, 12.0, 16.0, 24.0]}

COUNT_SQL = """
  count(*) filter (where events is not null and events <> 'truncated_pa') as pa,
  count(*) filter (where events in ('strikeout', 'strikeout_double_play')) as k,
  count(*) filter (where events = 'walk') as ubb,
  count(*) filter (where events = 'intent_walk') as ibb,
  count(*) filter (where events = 'hit_by_pitch') as hbp,
  count(*) filter (where events = 'single') as b1,
  count(*) filter (where events = 'double') as b2,
  count(*) filter (where events = 'triple') as b3,
  count(*) filter (where events = 'home_run') as hr,
  count(*) filter (where events in ('sac_fly', 'sac_fly_double_play')) as sf,
  count(*) filter (where events in ('sac_bunt', 'sac_bunt_double_play')) as sh,
  count(*) filter (where events = 'catcher_interf') as ci
"""
COUNTS = ["pa", "k", "ubb", "ibb", "hbp", "b1", "b2", "b3", "hr", "sf", "sh", "ci"]


def woba_num(c: dict | np.ndarray, get=lambda c, k: c[k]):
    return sum(w * get(c, k) for k, w in WOBA_W.items())


def woba_den(c, get=lambda c, k: c[k]):
    return get(c, "pa") - get(c, "ibb") - get(c, "sh") - get(c, "ci")


def _x(con: duckdb.DuckDBPyConnection, sql: str, params: list | None = None) -> list:
    """Run a statement and finish its result (DuckDB keeps a connection busy until a result is fetched)."""
    return con.execute(sql, params or []).fetchall()


def season_files(seasons: Iterable[int], store: Path | None = None) -> list[str]:
    root = store or pitch_store()
    return [str(root / "level=MLB" / f"season={s}" / "pitches.parquet") for s in seasons]


def plate_appearances(con: duckdb.DuckDBPyConnection, seasons: list[int], store: Path | None = None) -> None:
    """Table `pa_game`: counts per game, batting side and pitcher hand (regular season); `first_pitch`: who threw each
    side's first pitch of each game."""
    files = season_files(seasons, store)
    _x(con, f"""
      create or replace table pa_game as
      select game_pk, game_date::date as day, season,
             case when inning_topbot = 'Top' then 'away' else 'home' end as bat_side, p_throws as hand, {COUNT_SQL}
      from read_parquet({lit_list(files)}) where game_type = 'R'
      group by all
    """)
    _x(con, f"""
      create or replace table first_pitch as
      select game_pk, game_date::date as day, season,
             case when inning_topbot = 'Top' then 'home' else 'away' end as field_side,
             arg_min(pitcher, at_bat_number * 1000 + pitch_number) as pitcher,
             arg_min(p_throws, at_bat_number * 1000 + pitch_number) as hand
      from read_parquet({lit_list(files)}) where game_type = 'R' and inning = 1
      group by all
    """)


def load_games(con: duckdb.DuckDBPyConnection, seasons: list[int], store: Path | None = None) -> None:
    con.register("games_arrow", starts.load_games(seasons, store))
    _x(con, """
      create or replace table games as
      select game_pk, date::date as day, played_on::date as played_on, state, detail, double_header, game_number,
             away_id, home_id, venue_id, away_probable, home_probable, year(date::date) as season
      from games_arrow
      -- a postponed game is listed again on the day it was made up, under the same gamePk: keep the game as played
      qualify row_number() over (partition by game_pk order by (state = 'Final') desc, played_on desc) = 1
    """)


def start_points(lines: pa.Table, rs: scoring.Ruleset | None = None) -> np.ndarray:
    """FODS points for each line (the rule reading), from the day-line columns of `starts.LINE_COLUMNS`."""
    rs = rs or scoring.load_ruleset()
    w = rs.weights()
    col = {k: np.asarray(lines.column(k).to_numpy(), dtype=float) for k in starts.LINE_COLUMNS}
    qs = ((col["outs"] >= 18) & (col["er"] <= 3) & (col["gs"] >= 1)).astype(float)
    nh = ((col["cg"] >= 1) & (col["h"] == 0)).astype(float)
    pg = (nh.astype(bool) & (col["bf"] == col["outs"]) & (col["outs"] >= 27)).astype(float)
    stats = {
        "p_ip": col["outs"] / 3.0, "p_so": col["so"], "p_qs": qs, "p_gs": col["gs"], "p_cg": col["cg"],
        "p_sho": col["sho"], "p_sv": col["sv"], "p_hld": col["hld"], "p_irs": np.maximum(col["ir"] - col["irs_scored"], 0),
        "p_pko": col["pk"], "p_nh": nh, "p_pg": pg, "p_hbp": col["hbp"], "p_bb": col["bb"], "p_wp": col["wp"],
        "p_bk": col["bk"], "p_er": col["er"], "p_hr": col["hr"], "p_bs": col["bs"],
    }
    out = np.zeros(lines.num_rows)
    for k, v in stats.items():
        out += w.get(k, 0.0) * v
    return np.round(out, 2)


def line_stats(row: dict) -> dict[str, float]:
    """One day line → the p_* stats `scoring.Ruleset.score` takes (the check against `start_points`)."""
    qs = 1.0 if row["outs"] >= 18 and row["er"] <= 3 and row["gs"] >= 1 else 0.0
    nh = 1.0 if row["cg"] >= 1 and row["h"] == 0 else 0.0
    pg = 1.0 if nh and row["bf"] == row["outs"] and row["outs"] >= 27 else 0.0
    return {"p_ip": row["outs"] / 3.0, "p_so": row["so"], "p_qs": qs, "p_gs": row["gs"], "p_cg": row["cg"],
            "p_sho": row["sho"], "p_sv": row["sv"], "p_hld": row["hld"], "p_irs": max(row["ir"] - row["irs_scored"], 0),
            "p_pko": row["pk"], "p_nh": nh, "p_pg": pg, "p_hbp": row["hbp"], "p_bb": row["bb"], "p_wp": row["wp"],
            "p_bk": row["bk"], "p_er": row["er"], "p_hr": row["hr"], "p_bs": row["bs"]}


def build_starts(con: duckdb.DuckDBPyConnection, seasons: list[int], pitch_root: Path | None = None,
                 store: Path | None = None) -> dict:
    """Table `start`: one row per start (day line with gamesStarted 1, joined to the game he started), with points.
    Returns the join counts per season (the pre-registered check: 99%+ joined)."""
    plate_appearances(con, seasons, pitch_root)
    load_games(con, seasons, store)
    lines = starts.load_lines(seasons, store)
    pts = start_points(lines)
    con.register("lines_arrow", lines.append_column("pts", pa.array(pts)))
    _x(con, """
      create or replace table line_gs as select *, year(date) as season from lines_arrow where gs = 1
    """)
    _x(con, """
      create or replace table start as
      with fp as (
        select f.*, g.home_id, g.away_id, g.venue_id, g.game_number,
               case when f.field_side = 'home' then g.home_id else g.away_id end as team_id,
               case when f.field_side = 'home' then g.away_id else g.home_id end as opp_id
        from first_pitch f join games g using (game_pk)
      ), m as (
        select l.*, fp.game_pk, fp.field_side, fp.hand, fp.home_id, fp.away_id, fp.venue_id, fp.game_number,
               fp.team_id as fp_team, fp.opp_id,
               count(*) over (partition by l.pitcher, l.date) as n_games
        from line_gs l join fp on fp.pitcher = l.pitcher and fp.day = l.date
      )
      select * exclude (n_games) from m where n_games = 1
    """)
    counts = {}
    for s in seasons:
        n_lines = _x(con, "select count(*) from line_gs where season = ?", [s])[0][0]
        n_join = _x(con, "select count(*) from start where season = ?", [s])[0][0]
        counts[s] = {"day_line_starts": n_lines, "joined": n_join, "share": round(n_join / n_lines, 4) if n_lines else None}
    return counts


def build_context(con: duckdb.DuckDBPyConnection) -> None:
    """Table `ctx`: each start's opponent and park features, as of its day (needs `pa_game`, `games`, `start`)."""
    # Each club's batting per day and hand, and the league's, with season-to-date sums through each day.
    _x(con, f"""
      create or replace table bat_day as
      select p.season, p.day, case when p.bat_side = 'home' then g.home_id else g.away_id end as team_id, p.hand,
             {", ".join(f"sum({c}) as {c}" for c in COUNTS)}
      from pa_game p join games g using (game_pk)
      group by all
    """)
    sums = ", ".join(f"sum({c}) over w as {c}" for c in COUNTS)
    _x(con, f"""
      create or replace table team_cum as
      select season, day, team_id, hand, {sums}
      from (select season, day, team_id, hand, {", ".join(f"sum({c}) as {c}" for c in COUNTS)} from bat_day group by all
            union all
            select season, day, team_id, 'A' as hand, {", ".join(f"sum({c}) as {c}" for c in COUNTS)} from bat_day group by all)
      window w as (partition by season, team_id, hand order by day rows between unbounded preceding and current row)
    """)
    _x(con, f"""
      create or replace table league_cum as
      select season, day, hand, {sums}
      from (select season, day, hand, {", ".join(f"sum({c}) as {c}" for c in COUNTS)} from bat_day group by all
            union all
            select season, day, 'A' as hand, {", ".join(f"sum({c}) as {c}" for c in COUNTS)} from bat_day group by all)
      window w as (partition by season, hand order by day rows between unbounded preceding and current row)
    """)
    _x(con, f"""
      create or replace table team_season as
      select season, team_id, hand, {", ".join(f"max({c}) as {c}" for c in COUNTS)} from team_cum group by all
    """)
    _x(con, f"""
      create or replace table league_season as
      select season, hand, {", ".join(f"max({c}) as {c}" for c in COUNTS)} from league_cum group by all
    """)
    # As of the start's day: this season through the day before (asof join on day < start day), plus last season.
    for who, key, tbl in (("t", "opp_id", "team_cum"), ("l", None, "league_cum")):
        for hand in ("h", "a"):
            on_team = f"and c.team_id = s.{key}" if key else ""
            hand_expr = "s.hand" if hand == "h" else "'A'"
            _x(con, f"""
              create or replace table asof_{who}{hand} as
              select s.pitcher, s.date, {", ".join(f"coalesce(c.{c}, 0) as {c}" for c in COUNTS)}
              from start s asof left join {tbl} c
                on c.season = s.season {on_team} and c.hand = {hand_expr} and c.day < s.date
            """)
            on_team_p = f"and p.team_id = s.{key}" if key else ""
            tbl_p = "team_season" if key else "league_season"
            _x(con, f"""
              create or replace table prior_{who}{hand} as
              select s.pitcher, s.date, {", ".join(f"coalesce(p.{c}, 0) as {c}" for c in COUNTS)}
              from start s left join {tbl_p} p on p.season = s.season - 1 {on_team_p} and p.hand = {hand_expr}
            """)
    # Parks: each venue-season's plate appearances, and its main home club's road games that season.
    _x(con, f"""
      create or replace table venue_season as
      select g.season, g.venue_id, {", ".join(f"sum(p.{c}) as {c}" for c in COUNTS)}
      from pa_game p join games g using (game_pk) group by all
    """)
    _x(con, """
      create or replace table venue_home as
      select season, venue_id, arg_max(home_id, n) as home_id from
        (select season, venue_id, home_id, count(*) as n from games where state = 'Final' group by all) group by all
    """)
    _x(con, f"""
      create or replace table road_season as
      select g.season, g.away_id as team_id, {", ".join(f"sum(p.{c}) as {c}" for c in COUNTS)}
      from pa_game p join games g using (game_pk) group by all
    """)
    _x(con, f"""
      create or replace table park_window as
      select t.season, v.venue_id,
             {", ".join(f"sum(v.{c}) as v_{c}" for c in COUNTS)},
             {", ".join(f"sum(r.{c}) as r_{c}" for c in COUNTS)}
      from (select distinct season from start) t
      join venue_season v on v.season between t.season - {PARK_SEASONS} and t.season - 1
      join venue_home h on h.season = v.season and h.venue_id = v.venue_id
      join road_season r on r.season = v.season and r.team_id = h.home_id
      group by all
    """)


def _get(t: pa.Table, prefix: str = ""):
    return lambda _, k: np.asarray(t.column(prefix + k).to_numpy(), dtype=float)


def _rates(get) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """(wOBA numerator, wOBA denominator, K, PA)."""
    return woba_num(None, get), woba_den(None, get), get(None, "k"), get(None, "pa")


def _div(a, b):
    return np.divide(a, b, out=np.zeros_like(a, dtype=float), where=b > 0)


def opponent_features(cur_h, cur_a, pri_h, pri_a, lcur_h, lcur_a, lpri_h, lpri_a,
                      w_prior: float = PRIOR_SEASON_WEIGHT) -> dict[str, np.ndarray]:
    """The pre-registered opponent features from count arrays (each a tuple of _rates): opp_woba, opp_k."""
    out = {}
    for name, ni, di in (("woba", 0, 1), ("k", 2, 3)):
        def comb(c, p):
            return c[ni] + w_prior * p[ni], c[di] + w_prior * p[di]
        tn, td = comb(cur_a, pri_a)
        hn, hd = comb(cur_h, pri_h)
        ln, ld = comb(lcur_a, lpri_a)
        lhn, lhd = comb(lcur_h, lpri_h)
        L, Lh = _div(ln, ld), _div(lhn, lhd)
        rel_all = (td * _div(_div(tn, td), L) + K_TEAM[name]) / (td + K_TEAM[name])
        rel_h = (hd * _div(_div(hn, hd), Lh) + K_HAND * rel_all) / (hd + K_HAND)
        out[f"opp_{name}"] = rel_h - 1.0
    return out


def park_features(v, r) -> dict[str, np.ndarray]:
    """v, r: _rates tuples at the venue and on its home club's road games (window sums)."""
    out = {}
    for name, ni, di in (("woba", 0, 1), ("k", 2, 3)):
        raw = _div(_div(v[ni], v[di]), _div(r[ni], r[di]))
        n = v[3]
        pf = np.where((n > 0) & (raw > 0), 1.0 + (raw - 1.0) * n / (n + K_PARK), 1.0)
        out[f"park_{name}"] = pf - 1.0
    return out


@dataclass
class Frame:
    """The starts with everything the study needs, as numpy columns."""
    cols: dict[str, np.ndarray] = field(default_factory=dict)

    def __getitem__(self, k):
        return self.cols[k]

    def sub(self, mask) -> "Frame":
        return Frame({k: v[mask] for k, v in self.cols.items()})

    def __len__(self):
        return len(next(iter(self.cols.values())))


def frame(con: duckdb.DuckDBPyConnection) -> Frame:
    """Every start with its points, context features and the pitcher-history inputs of E, in date order."""
    base = con.sql("""
      select s.pitcher, s.date, s.season, s.team_id, s.opp_id, s.hand, s.venue_id, s.game_pk,
             (s.field_side = 'home')::int as home, s.pts, s.outs, s.er, s.so
      from start s order by s.date, s.game_pk, s.field_side
    """).to_arrow_table()
    keyed = {}
    for name in ("asof_th", "asof_ta", "prior_th", "prior_ta", "asof_lh", "asof_la", "prior_lh", "prior_la"):
        keyed[name] = con.sql(f"""
          select x.* from start s join {name} x using (pitcher, date) order by s.date, s.game_pk, s.field_side
        """).to_arrow_table()
    pk = con.sql("""
      select p.* exclude (season, venue_id)
      from start s left join park_window p on p.season = s.season and p.venue_id = s.venue_id
      order by s.date, s.game_pk, s.field_side
    """).to_arrow_table()
    R = {k: _rates(_get(t)) for k, t in keyed.items()}
    opp = opponent_features(R["asof_th"], R["asof_ta"], R["prior_th"], R["prior_ta"],
                            R["asof_lh"], R["asof_la"], R["prior_lh"], R["prior_la"])
    fill = {c: pa.array(np.nan_to_num(np.asarray(pk.column(c).to_numpy(zero_copy_only=False), dtype=float)))
            for c in pk.column_names}
    pkf = pa.table(fill)
    park = park_features(_rates(_get(pkf, "v_")), _rates(_get(pkf, "r_")))
    cols = {c: np.asarray(base.column(c).to_numpy(zero_copy_only=False)) for c in base.column_names}
    cols["date"] = np.asarray(base.column("date").to_numpy(zero_copy_only=False), dtype="datetime64[D]")
    cols["pts"] = cols["pts"].astype(float)
    cols.update(opp)
    cols.update(park)
    cols["home_c"] = cols["home"].astype(float) - 0.5
    return Frame(cols)


# ------------------------------------------------------------------------------------------------ the pitcher's E

def pitcher_history(f: Frame) -> dict[str, np.ndarray]:
    """For each start: n and mean points this season before the day, last season, the season before; μ (last
    season's league mean); whether the pitcher has no start in the three."""
    n = len(f)
    pitcher, season, day, pts = f["pitcher"], f["season"], f["date"], f["pts"]
    season_tot: dict[tuple[int, int], list[float]] = {}
    for i in range(n):
        t = season_tot.setdefault((int(pitcher[i]), int(season[i])), [0.0, 0.0])
        t[0] += 1
        t[1] += pts[i]
    league = {}
    for s in np.unique(season):
        m = season == s
        league[int(s)] = float(pts[m].mean())
    nc = np.zeros(n); mc = np.zeros(n); n1 = np.zeros(n); m1 = np.zeros(n); n2 = np.zeros(n); m2 = np.zeros(n)
    mu = np.zeros(n)
    running: dict[tuple[int, int], list] = {}
    order = np.lexsort((pitcher, day))
    # Starts on the same day by the same pitcher do not happen (dropped in build_starts); a day's own start is excluded.
    for i in order:
        key = (int(pitcher[i]), int(season[i]))
        r = running.setdefault(key, [0.0, 0.0])
        nc[i], mc[i] = r[0], (r[1] / r[0] if r[0] else 0.0)
        p1 = season_tot.get((key[0], key[1] - 1))
        p2 = season_tot.get((key[0], key[1] - 2))
        if p1:
            n1[i], m1[i] = p1[0], p1[1] / p1[0]
        if p2:
            n2[i], m2[i] = p2[0], p2[1] / p2[0]
        mu[i] = league.get(key[1] - 1, np.nan)
        r[0] += 1
        r[1] += pts[i]
    new = (nc == 0) & (n1 == 0) & (n2 == 0)
    return {"nc": nc, "mc": mc, "n1": n1, "m1": m1, "n2": n2, "m2": m2, "mu": mu, "new": new}


def expectation(h: dict[str, np.ndarray], a1: float, a2: float, k: float, mu_new: float) -> np.ndarray:
    num = h["nc"] * h["mc"] + a1 * h["n1"] * h["m1"] + a2 * h["n2"] * h["m2"] + k * h["mu"]
    den = h["nc"] + a1 * h["n1"] + a2 * h["n2"] + k
    e = num / den
    return np.where(h["new"], mu_new, e)


def fit_expectation(h: dict[str, np.ndarray], y: np.ndarray, train: np.ndarray) -> dict:
    """The grid's best (a1, a2, k) by RMSE on the training starts; μ_new from the training starts' new pitchers."""
    mu_new = float(y[train & h["new"]].mean())
    best = None
    for a1 in GRID["a1"]:
        for a2 in GRID["a2"]:
            for k in GRID["k"]:
                e = expectation(h, a1, a2, k, mu_new)
                rmse = float(np.sqrt(np.mean((y[train] - e[train]) ** 2)))
                if best is None or rmse < best["rmse"]:
                    best = {"a1": a1, "a2": a2, "k": k, "mu_new": mu_new, "rmse": rmse}
    return best


# ------------------------------------------------------------------------------------------------ the arms

def design(f: Frame, e: np.ndarray, arm: str) -> np.ndarray:
    cols = [np.ones(len(f)), e] + [f[c] for c in FEATURES.get(arm, [])]
    return np.column_stack(cols)


def fit_ols(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    beta, *_ = np.linalg.lstsq(x, y, rcond=None)
    return beta


def coef_names(arm: str) -> list[str]:
    return ["alpha", "beta_E"] + FEATURES.get(arm, [])


@dataclass
class MatchupModel:
    """What the planner applies: the adopted arm's context coefficients (per unit of each centered feature) and the
    constants that build the features."""
    arm: str
    coefficients: dict[str, float]
    constants: dict
    fit: dict

    def to_json(self) -> dict:
        return {"arm": self.arm, "coefficients": self.coefficients, "constants": self.constants, "fit": self.fit}


def constants() -> dict:
    return {"wobaWeights": WOBA_W, "priorSeasonWeight": PRIOR_SEASON_WEIGHT, "kTeam": K_TEAM, "kHand": K_HAND,
            "kPark": K_PARK, "parkSeasons": PARK_SEASONS, "homeCenter": 0.5}


def save_model(model: MatchupModel, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    write_atomic(path, json.dumps(model.to_json(), indent=2) + "\n")


def today() -> date:
    return date.today()


# ------------------------------------------------------------------------------------------------ the planner's file

HERE = Path(__file__).resolve().parents[2]
MODEL_PATH = HERE / "models" / "pitching-matchups.json"
RESULTS_DIR = HERE / "studies" / "results"


def latest_result(results_dir: Path = RESULTS_DIR) -> dict | None:
    """The newest run of the pre-registered study (studies/results/pitching-matchups-v1-<date>.json)."""
    runs = sorted(results_dir.glob("pitching-matchups-v1-*.json"))
    return json.loads(runs[-1].read_text()) if runs else None


def rotation_rates(result: dict | None) -> dict:
    """The planner's start weights from the study's rotation measurement: the share of announced probables who
    started (pooled over the test seasons) and the rotation rule's hit rate by days ahead (1 = today)."""
    if not result or "rotation" not in result:
        return {"probableHit": 0.95, "daysAhead": {str(d): 0.8 for d in range(1, 9)}, "measured": False}
    r = result["rotation"]
    hits = sum(v["hit"] * v["n"] for v in r["probable_hit"].values())
    n = sum(v["n"] for v in r["probable_hit"].values())
    return {"probableHit": round(hits / n, 4) if n else 0.95,
            "daysAhead": {str(k): v["hit"] for k, v in r["days_ahead"].items()}, "measured": True}


def _counts_row(row: tuple, offset: int = 0) -> list[int]:
    return [int(row[offset + i] or 0) for i in range(len(COUNTS))]


def pitcher_hands(seasons: list[int], pitch_root: Path | None = None, aaa_seasons: list[int] | None = None) -> dict[str, list[int]]:
    """Each pitcher's throwing hand (the one he threw most pitches with) in MLB, and Triple-A for call-ups."""
    root = pitch_root or pitch_store()
    files = [f for f in season_files(seasons, root) if Path(f).exists()]
    files += [str(root / "level=AAA" / f"season={s}" / "pitches.parquet") for s in (aaa_seasons or [])
              if (root / "level=AAA" / f"season={s}" / "pitches.parquet").exists()]
    con = duckdb.connect()
    rows = _x(con, f"select pitcher, mode(p_throws) from read_parquet({lit_list(files)}) where p_throws in ('L', 'R') group by 1")
    out: dict[str, list[int]] = {"L": [], "R": []}
    for pid, hand in rows:
        out[hand].append(int(pid))
    return {k: sorted(v) for k, v in out.items()}


def matchup_file(season: int, *, pitch_root: Path | None = None, store: Path | None = None,
                 model_path: Path = MODEL_PATH, results_dir: Path = RESULTS_DIR, made_at: str | None = None) -> dict:
    """The file the worker's pitching plan reads (fixtures/models/mlb-matchups-<season>.json): the adopted arm, last
    season's batting by club and pitcher hand, the league's, the parks over the three seasons before, pitchers' hands
    and the rotation weights. The same features as the study, from the same counts."""
    prior = season - 1
    window = list(range(season - PARK_SEASONS, season))
    con = duckdb.connect()
    plate_appearances(con, window, pitch_root)
    load_games(con, window, store)
    sums = ", ".join(f"sum(p.{c})::bigint as {c}" for c in COUNTS)
    rows = _x(con, f"""
      select case when p.bat_side = 'home' then g.home_id else g.away_id end as team_id, p.hand, {sums}
      from pa_game p join games g using (game_pk) where p.season = ? group by all order by 1, 2
    """, [prior])
    teams: dict[str, dict[str, list[int]]] = {}
    for r in rows:
        t = teams.setdefault(str(int(r[0])), {})
        t[r[1]] = _counts_row(r, 2)
    for t in teams.values():
        t["A"] = [a + b for a, b in zip(t.get("L", [0] * len(COUNTS)), t.get("R", [0] * len(COUNTS)))]
    league: dict[str, list[int]] = {}
    for r in _x(con, f"select p.hand, {sums} from pa_game p where p.season = ? group by all order by 1", [prior]):
        league[r[0]] = _counts_row(r, 1)
    league["A"] = [a + b for a, b in zip(league.get("L", [0] * len(COUNTS)), league.get("R", [0] * len(COUNTS)))]
    # Parks: the venue's plate appearances against its main home club's road games, the three seasons before.
    _x(con, f"""
      create or replace table venue_season as
      select g.season, g.venue_id, {", ".join(f"sum(p.{c}) as {c}" for c in COUNTS)}
      from pa_game p join games g using (game_pk) group by all
    """)
    _x(con, """
      create or replace table venue_home as
      select season, venue_id, arg_max(home_id, n) as home_id from
        (select season, venue_id, home_id, count(*) as n from games where state = 'Final' group by all) group by all
    """)
    _x(con, f"""
      create or replace table road_season as
      select g.season, g.away_id as team_id, {", ".join(f"sum(p.{c}) as {c}" for c in COUNTS)}
      from pa_game p join games g using (game_pk) group by all
    """)
    pk = con.sql(f"""
      select v.venue_id, arg_max(h.home_id, v.season) as home,
             {", ".join(f"sum(v.{c})::double as v_{c}" for c in COUNTS)},
             {", ".join(f"sum(r.{c})::double as r_{c}" for c in COUNTS)}
      from venue_season v
      join venue_home h on h.season = v.season and h.venue_id = v.venue_id
      join road_season r on r.season = v.season and r.team_id = h.home_id
      where v.season between {season - PARK_SEASONS} and {season - 1}
      group by v.venue_id order by v.venue_id
    """).to_arrow_table()
    park = park_features(_rates(_get(pk, "v_")), _rates(_get(pk, "r_")))
    parks = {}
    for i, vid in enumerate(pk.column("venue_id").to_pylist()):
        parks[str(int(vid))] = {"woba": round(float(park["park_woba"][i]), 5), "k": round(float(park["park_k"][i]), 5),
                                "pa": int(pk.column("v_pa")[i].as_py()), "home": int(pk.column("home")[i].as_py())}
    if model_path.exists():
        model = json.loads(model_path.read_text())
        model.get("fit", {}).pop("rotation", None)
    else:
        model = {"arm": "none", "coefficients": {}, "constants": constants(),
                 "fit": {"note": "the pre-registered study adopted no context term: starts are valued at points per start"}}
    result = latest_result(results_dir)
    return {
        "version": "matchups-v1",
        "season": season,
        "madeAt": made_at or date.today().isoformat(),
        "source": "fa-mlb matchups: the pitch store (Baseball Savant, MLB regular season) and MLB's Stats API schedules; "
                  "studies/PREREG-pitching-matchups-v1.md",
        "study": {"ran": result.get("ran"), "decision": result.get("decision")} if result else None,
        "model": model,
        "priorSeason": prior,
        "counts": COUNTS,
        "teams": teams,
        "league": league,
        "parks": parks,
        "hands": pitcher_hands(window, pitch_root, aaa_seasons=[prior - 1, prior]),
        "rotation": rotation_rates(result),
    }


def write_matchup_file(season: int, out: Path, **kw) -> dict:
    data = matchup_file(season, **kw)
    out.parent.mkdir(parents=True, exist_ok=True)
    write_atomic(out, json.dumps(data, separators=(",", ":")) + "\n")
    return data
