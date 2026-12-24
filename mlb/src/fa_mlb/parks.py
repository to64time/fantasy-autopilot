"""Park and Triple-A league factors: past lines put in a neutral park, the projection put back in the player's park
(model v4 stage 2, studies/PREREG-model-v4.md).

- A park's factor for a stat (singles, doubles, triples, home runs, unintentional walks, strikeouts, hit by pitch,
  runs, all per plate appearance) is the rate in its games, both teams, over its home team's rate in road games, both
  teams, corrected for the home park missing from the road set: f = N x raw / (N - 1 + raw), N the parks the team's
  road games are spread over (MLB 30; Triple-A: its league, PCL 10, IL 20). MLB parks are venues (MLB's game list), so a
  moved team starts a new park; Triple-A parks are home teams. Counts come from the pitch store (MLB 2015 on, Triple-A
  2022 on), regular season.
- A season's factor is the plate-appearance-weighted mean of log f over that season and the two before (2020 left out
  where another season is there), shrunk toward 0 by its reliability var_true / (var_true + var_noise of the mean):
  var_noise from the counts (1/home count + 1/road count), var_true the spread of single-season log f across parks
  less the mean var_noise, by stat and level, on seasons up to the one asked.
- Triple-A leagues: a Triple-A park's factor is its within-league factor times its league's factor (the league's rate
  over the PCL's and IL's together, from MLB's season summaries, three-season mean, no shrinkage). A Triple-A line with
  no park mix (before 2022) is divided by its league's factor alone; the Mexican League, which the Stats API files
  under Triple-A until 2019, gets its own league factor the same way.
- A line is neutral when each count is divided by the player's mix of parks that season (his plate appearances, or
  batters faced, at each park) times their factors; hits allowed by the hit types' factors weighted by the level's hit
  mix; runs, runs batted in and earned runs by the runs factor.
- The park for season S: the player's team on MLB's 40-man rosters of Dec 1 before S, at the venue where it played
  most home games in S-1: 0.5 x f + 0.5 x (30 - f) / 29 (half the games at home, the rest spread over the other parks).
"""

from __future__ import annotations

import copy
import math
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

from .lines import SeasonLine

STATS = ("b1", "b2", "b3", "hr", "ubb", "so", "hbp", "runs")
HIT_TYPES = ("b1", "b2", "b3", "hr")
MLB_N = 30
LEAGUE_N = {112: 10, 117: 20}
AFFILIATED = (112, 117)
# The rates a projection carries that a park moves (hitters per PA, pitchers per out), and the park stat for each.
HIT_RATE_STAT = {"b_1b": "b1", "b_2b": "b2", "b_3b": "b3", "b_hr": "hr", "b_bbni": "ubb", "b_so": "so", "b_hbp": "hbp",
                 "b_r": "runs", "b_rbi": "runs"}
PIT_RATE_STAT = {"p_h": "hits", "p_hr": "hr", "p_bbni": "ubb", "p_so": "so", "p_hbp": "hbp", "p_er": "runs"}

_COUNTS = """
  count(*) filter (where events is not null and events <> 'truncated_pa') as pa,
  count(*) filter (where events = 'single') as b1,
  count(*) filter (where events = 'double') as b2,
  count(*) filter (where events = 'triple') as b3,
  count(*) filter (where events = 'home_run') as hr,
  count(*) filter (where events = 'walk') as ubb,
  count(*) filter (where events in ('strikeout', 'strikeout_double_play')) as so,
  count(*) filter (where events = 'hit_by_pitch') as hbp"""


def _seasons_for(Y: int, have) -> list[int]:
    """Y and the two seasons before it that `have` holds, 2020 left out when another season is there."""
    ys = [y for y in (Y, Y - 1, Y - 2) if y in have]
    if 2020 in ys and len(ys) > 1:
        ys.remove(2020)
    return ys


@dataclass
class ParkData:
    # (level, season, park) -> stat -> factor (Triple-A factors include the league's); park: MLB venue id, AAA code.
    F: dict = field(default_factory=dict)
    # Triple-A league factors from the season summaries: (season, league id, side "H"/"P") -> stat -> factor.
    LF: dict = field(default_factory=dict)
    # (level, season, side "B"/"P", mlbam id) -> park -> plate appearances
    mix: dict = field(default_factory=dict)
    # (level, season) -> hit type -> share of hits
    hit_mix: dict = field(default_factory=dict)
    home_venue: dict = field(default_factory=dict)  # (season, MLB team id) -> venue id
    line_league: dict = field(default_factory=dict)  # (season, mlbam id, side "H"/"P") -> Triple-A league id
    single: dict = field(default_factory=dict)  # (level, season, park) -> stat -> (log f, var_noise, weight)
    var_true: dict = field(default_factory=dict)  # (level, season, stat) -> var_true on seasons up to that one

    # ── factors ──

    def factor(self, level: str, season: int, park, stat: str) -> float:
        d = self.F.get((level, season, park))
        if d is None:
            return 1.0
        if stat == "hits":
            hm = self.hit_mix.get((level, season)) or {}
            return sum(hm.get(t, 0.0) * d.get(t, 1.0) for t in HIT_TYPES) or 1.0
        return d.get(stat, 1.0)

    def league_factor(self, season: int, league: int | None, side: str, stat: str) -> float:
        d = self.LF.get((season, league, side))
        if d is None:
            return 1.0
        if stat == "hits":
            return d.get("hits", 1.0)
        return d.get(stat, 1.0)

    def line_factors(self, ln: SeasonLine, side: str) -> dict[str, float] | None:
        """Each park stat's divisor for one line's hitting ("H") or pitching ("P"), or None for a line left as is."""
        mx = self.mix.get((ln.level, ln.season, "B" if side == "H" else "P", ln.mlbam_id))
        stats = STATS + (("hits",) if side == "P" else ())
        if mx:
            n = sum(mx.values())
            if n > 0:
                return {s: sum(v * self.factor(ln.level, ln.season, p, s) for p, v in mx.items()) / n for s in stats}
        if ln.level == "AAA":
            lg = self.line_league.get((ln.season, ln.mlbam_id, side))
            if (ln.season, lg, side) in self.LF:
                return {s: self.league_factor(ln.season, lg, side, s) for s in stats}
        return None

    def target(self, season_before: int, team_id: int | None) -> dict[str, float] | None:
        """Multipliers for a projection in `team_id`'s park, from the factors of the season before the projected one."""
        if team_id is None:
            return None
        v = self.home_venue.get((season_before, team_id))
        if v is None or ("MLB", season_before, v) not in self.F:
            return None
        out = {}
        for s in STATS + ("hits",):
            f = self.factor("MLB", season_before, v, s)
            out[s] = 0.5 * f + 0.5 * (MLB_N - f) / (MLB_N - 1)
        return out


# ── building the tables ────────────────────────────────────────────────────────────────────────────────────────


def _store_files(store: Path) -> str:
    from .sql import lit

    return (f"read_parquet({lit(store / 'level=*' / 'season=*' / '[!_]*.parquet')}, hive_partitioning = true, "
            "union_by_name = true)")


def build(client, store: Path | None = None, games_store: Path | None = None,
          summary_seasons: tuple[int, int] = (2009, 2026)) -> ParkData:
    """Every factor and mix the store holds, and the Triple-A league factors from MLB's season summaries."""
    import duckdb
    import pyarrow as pa

    from . import pitches as PX, starts, statsapi

    store = store or PX.store_dir()
    con = duckdb.connect()
    con.execute(f"""create table g as select level, cast(season as integer) as season, game_pk, home_team, away_team,
      {_COUNTS}, max(post_home_score) + max(post_away_score) as runs
      from {_store_files(store)} where game_type = 'R' group by all""")
    mlb_seasons = [r[0] for r in con.execute("select distinct season from g where level = 'MLB' order by 1").fetchall()]
    games = starts.load_games(mlb_seasons, games_store)
    con.register("games_arrow", games)
    con.execute("create table gm as select game_pk, venue_id, home_id, away_id, state from games_arrow")
    pd = ParkData()

    # Triple-A teams' leagues (season, code) -> league id.
    aaa_lg: dict[tuple[int, str], int] = {}
    for (s,) in con.execute("select distinct season from g where level = 'AAA'").fetchall():
        for t in statsapi.teams(client, (11,), s):
            if (t.get("sport") or {}).get("id") == 11 and t.get("abbreviation"):
                aaa_lg[(s, t["abbreviation"])] = (t.get("league") or {}).get("id")

    # Per game: park, home and away keys.
    rows = con.execute("""
      select g.level, g.season, coalesce(cast(m.venue_id as varchar), g.home_team) as park,
             coalesce(cast(m.home_id as varchar), g.home_team) as home, coalesce(cast(m.away_id as varchar), g.away_team) as away,
             g.pa, g.b1, g.b2, g.b3, g.hr, g.ubb, g.so, g.hbp, g.runs
      from g left join gm m on g.level = 'MLB' and m.game_pk = g.game_pk""").fetchall()
    home_n = defaultdict(lambda: defaultdict(int))  # (level, season, team) -> park -> games
    hsum = defaultdict(lambda: defaultdict(float))  # (level, season, park, team) -> stat sums
    rsum = defaultdict(lambda: defaultdict(float))  # (level, season, team) -> stat sums on the road
    for lv, s, park, home, away, *c in rows:
        home_n[(lv, s, home)][park] += 1
        for k, v in zip(("pa",) + STATS, c):
            hsum[(lv, s, park, home)][k] += v or 0
            rsum[(lv, s, away)][k] += v or 0
    raw_single: dict = {}
    for (lv, s, team), parks in home_n.items():
        park = max(parks, key=parks.get)
        if lv == "MLB":
            if not (str(team).isdigit() and str(park).isdigit()):
                continue
            pd.home_venue[(s, int(team))] = int(park)
            N = MLB_N
        else:
            N = LEAGUE_N.get(aaa_lg.get((s, team)), 15)
        h, r = hsum[(lv, s, park, team)], rsum[(lv, s, team)]
        if not h["pa"] or not r["pa"]:
            continue
        key = (lv, s, int(park) if lv == "MLB" and str(park).isdigit() else park)
        out = {}
        for k in STATS:
            if h[k] <= 0 or r[k] <= 0:
                continue
            raw = (h[k] / h["pa"]) / (r[k] / r["pa"])
            f = N * raw / (N - 1 + raw)
            out[k] = (math.log(f), 1.0 / h[k] + 1.0 / r[k], h["pa"] + r["pa"])
        raw_single[key] = out
    pd.single = raw_single

    # Reliability by level, stat and season (single-season values up to that season), then the shrunk factors.
    by_level_season = defaultdict(list)
    for (lv, s, park), d in raw_single.items():
        by_level_season[lv].append((s, park, d))
    for lv, items in by_level_season.items():
        seasons = sorted({s for s, _, _ in items})
        have = set(seasons)
        for Y in seasons:
            for k in STATS:
                vals = [d[k] for s, _, d in items if s <= Y and k in d]
                vt = 0.0
                if len(vals) >= 3:
                    xs = [v[0] for v in vals]
                    m = sum(xs) / len(xs)
                    var_obs = sum((x - m) ** 2 for x in xs) / (len(xs) - 1)
                    vn = sum(v[1] for v in vals) / len(vals)
                    vt = max(0.0, var_obs - vn)
                pd.var_true[(lv, Y, k)] = vt
            parks = {p for s, p, _ in items if s in _seasons_for(Y, have) or s == Y}
            for park in parks:
                ys = [y for y in _seasons_for(Y, have) if (lv, y, park) in raw_single]
                if not ys:
                    continue
                fac = {}
                for k in STATS:
                    vals = [raw_single[(lv, y, park)][k] for y in ys if k in raw_single[(lv, y, park)]]
                    if not vals:
                        continue
                    W = sum(v[2] for v in vals)
                    mean = sum(v[2] * v[0] for v in vals) / W
                    noise = sum(v[2] ** 2 * v[1] for v in vals) / W ** 2
                    vt = pd.var_true.get((lv, Y, k), 0.0)
                    rel = vt / (vt + noise) if vt + noise > 0 else 0.0
                    fac[k] = math.exp(rel * mean)
                pd.F[(lv, Y, park)] = fac
    # Hit mix per level and season.
    for lv, s, b1, b2, b3, hr in con.execute(
            "select level, season, sum(b1), sum(b2), sum(b3), sum(hr) from g group by all").fetchall():
        tot = (b1 or 0) + (b2 or 0) + (b3 or 0) + (hr or 0)
        if tot:
            pd.hit_mix[(lv, s)] = {"b1": b1 / tot, "b2": b2 / tot, "b3": b3 / tot, "hr": hr / tot}

    # Player mixes: plate appearances by park, as a batter and as a pitcher.
    mix_rows = con.execute(f"""
      with p as (select p.level, cast(p.season as integer) as season, p.batter, p.pitcher,
                        coalesce(cast(m.venue_id as varchar), p.home_team) as park
                 from {_store_files(store)} p left join gm m on p.level = 'MLB' and m.game_pk = p.game_pk
                 where p.game_type = 'R' and p.events is not null and p.events <> 'truncated_pa')
      select level, season, 'B' as side, batter as pid, park, count(*) from p group by all
      union all
      select level, season, 'P' as side, pitcher as pid, park, count(*) from p group by all""").fetchall()
    for lv, s, side, pid, park, n in mix_rows:
        pk = int(park) if lv == "MLB" and str(park).isdigit() else park
        pd.mix.setdefault((lv, s, side, pid), {})[pk] = n

    # Triple-A league factors from the season summaries, and each Triple-A line's league.
    lo, hi = summary_seasons
    tot: dict = defaultdict(lambda: defaultdict(float))  # (season, league, side) -> sums
    for s in range(lo, hi + 1):
        if s == 2020:
            continue
        for group, side in (("hitting", "H"), ("pitching", "P")):
            for r in statsapi.season_stats(client, group, 11, s):
                lg = (r.get("league") or {}).get("id")
                pd.line_league[(s, r["player"]["id"], side)] = lg
                st = r["stat"]
                g = lambda k: float(st.get(k) or 0)  # noqa: E731
                t = tot[(s, lg, side)]
                h = g("hits")
                t["pa"] += g("plateAppearances") if side == "H" else g("battersFaced")
                t["b2"] += g("doubles")
                t["b3"] += g("triples")
                t["hr"] += g("homeRuns")
                t["b1"] += h - g("doubles") - g("triples") - g("homeRuns")
                t["hits"] += h
                t["ubb"] += g("baseOnBalls") - g("intentionalWalks")
                t["so"] += g("strikeOuts")
                t["hbp"] += g("hitByPitch") if side == "H" else g("hitBatsmen")
                t["runs"] += g("runs")
    single_lf: dict = {}
    for (s, lg, side), t in tot.items():
        aff = defaultdict(float)
        for a in AFFILIATED:
            for k, v in tot.get((s, a, side), {}).items():
                aff[k] += v
        if not t["pa"] or not aff["pa"]:
            continue
        single_lf[(s, lg, side)] = ({k: math.log((t[k] / t["pa"]) / (aff[k] / aff["pa"]))
                                     for k in STATS + ("hits",) if t[k] > 0 and aff[k] > 0}, t["pa"])
    have = {s for s, _, _ in single_lf}
    for (s, lg, side) in single_lf:
        ys = [y for y in _seasons_for(s, have) if (y, lg, side) in single_lf]
        fac = {}
        for k in STATS + ("hits",):
            vals = [(single_lf[(y, lg, side)][0][k], single_lf[(y, lg, side)][1]) for y in ys
                    if k in single_lf[(y, lg, side)][0]]
            if vals:
                W = sum(w for _, w in vals)
                fac[k] = math.exp(sum(w * x for x, w in vals) / W)
        pd.LF[(s, lg, side)] = fac
    # Triple-A parks: within-league factor times the league's (hitting side).
    for (lv, s, park), d in list(pd.F.items()):
        if lv != "AAA":
            continue
        lg = aaa_lg.get((s, park))
        lf = pd.LF.get((s, lg, "H"), {})
        pd.F[(lv, s, park)] = {k: v * lf.get(k, 1.0) for k, v in d.items()}
    return pd


# ── using them ─────────────────────────────────────────────────────────────────────────────────────────────────


def neutral_line(ln: SeasonLine, pd: ParkData) -> SeasonLine:
    out = copy.copy(ln)
    if ln.bat.get("b_pa", 0) > 0:
        f = pd.line_factors(ln, "H")
        if f:
            b = dict(ln.bat)
            for key, st in (("b_1b", "b1"), ("b_2b", "b2"), ("b_3b", "b3"), ("b_hr", "hr"), ("b_so", "so"),
                            ("b_hbp", "hbp"), ("b_r", "runs"), ("b_rbi", "runs")):
                b[key] = b.get(key, 0.0) / f[st]
            ibb = b.get("b_ibb", 0.0)
            b["b_bb"] = ibb + (b.get("b_bb", 0.0) - ibb) / f["ubb"]
            b["b_h"] = b["b_1b"] + b["b_2b"] + b["b_3b"] + b["b_hr"]
            out.bat = b
    if ln.pit.get("p_outs", 0) > 0:
        f = pd.line_factors(ln, "P")
        if f:
            p = dict(ln.pit)
            for key, st in (("p_h", "hits"), ("p_hr", "hr"), ("p_so", "so"), ("p_hbp", "hbp"), ("p_er", "runs"),
                            ("p_r", "runs")):
                p[key] = p.get(key, 0.0) / f[st]
            ibb = p.get("p_ibb", 0.0)
            p["p_bb"] = ibb + (p.get("p_bb", 0.0) - ibb) / f["ubb"]
            out.pit = p
    return out


def neutralize(lines: dict, pd: ParkData) -> dict:
    """A copy of `lines` ({(season, level): {mlbam: SeasonLine}}) with every line in a neutral park."""
    return {key: {pid: neutral_line(ln, pd) for pid, ln in ls.items()} for key, ls in lines.items()}


def team_at(client, season: int, on: date | None = None) -> dict[int, int]:
    """{mlbam id: MLB team id} on the 40-man rosters of Dec 1 of `season` (or `on`)."""
    from . import statsapi

    on = on or date(season, 12, 1)
    out: dict[int, int] = {}
    for t in statsapi.teams(client, (1,), season):
        if (t.get("sport") or {}).get("id") != 1:
            continue
        for r in statsapi.roster(client, t["id"], "40Man", on):
            out[r["person"]["id"]] = t["id"]
    return out


def apply_target(projs: dict, pd: ParkData, season: int, teams: dict[int, int]) -> int:
    """Put each projection for `season` in its team's park (`teams`: mlbam -> team id, as of the winter before);
    players with no team stay neutral. Rebuilds the lines at the same playing time. Returns how many moved."""
    from .project import hitter_line, pitcher_line

    n = 0
    for pid, pr in projs.items():
        m = pd.target(season - 1, teams.get(pid))
        if not m:
            continue
        n += 1
        if pr.hit_rates and pr.hitter:
            for k, st in HIT_RATE_STAT.items():
                if k in pr.hit_rates:
                    pr.hit_rates[k] *= m[st]
            pr.hitter = hitter_line(pr.hit_rates, pr.hitter["b_pa"])
        if pr.pit_rates and pr.pitcher:
            for k, st in PIT_RATE_STAT.items():
                if k in pr.pit_rates:
                    pr.pit_rates[k] *= m[st]
            pr.era = 27 * pr.pit_rates["p_er"]
            pr.pitcher = pitcher_line(pr.pit_rates, pr.pitcher["p_outs"], pr.start_share, pr.ip_per_gs)
        pr.rate_models.append("parks")
    return n
