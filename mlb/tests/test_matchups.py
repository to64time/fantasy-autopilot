"""Pitching matchups (studies/PREREG-pitching-matchups-v1.md): features, points, the pitcher's E, the planner's file."""

import json
from datetime import date, timedelta

import duckdb
import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from fa_mlb import matchups as M, scoring, starts as ST

LEAGUE = {"pa": 1000, "k": 220, "ubb": 80, "ibb": 5, "hbp": 10, "b1": 140, "b2": 45, "b3": 4, "hr": 30, "sf": 8,
          "sh": 3, "ci": 1}


def rates(c: dict, scale: float = 1.0):
    """A _rates tuple from one counts dict (arrays of one)."""
    arr = {k: np.array([v * scale], dtype=float) for k, v in c.items()}
    return M._rates(lambda _, k: arr[k])


def zero():
    return rates({k: 0 for k in LEAGUE})


def test_an_average_offense_is_zero_and_a_better_one_is_shrunk():
    lg = rates(LEAGUE, 30)
    same = M.opponent_features(rates(LEAGUE), rates(LEAGUE), zero(), zero(), lg, lg, zero(), zero())
    assert same["opp_woba"][0] == pytest.approx(0.0) and same["opp_k"][0] == pytest.approx(0.0)
    hot = dict(LEAGUE, hr=60, b1=150)  # more power, same strikeouts
    big = rates(hot, 20)  # 20,000 PA: barely shrunk
    f = M.opponent_features(big, big, zero(), zero(), lg, lg, zero(), zero())
    num = lambda c: sum(w * c[k] for k, w in M.WOBA_W.items())
    den = lambda c: c["pa"] - c["ibb"] - c["sh"] - c["ci"]
    raw = (num(hot) / den(hot)) / (num(LEAGUE) / den(LEAGUE)) - 1
    assert 0.9 * raw < f["opp_woba"][0] < raw
    small = rates(hot, 0.1)  # 100 PA: the club's rate mostly the league's, the hand split mostly the club's
    n = 0.1 * den(hot)  # the weight is the wOBA denominator (PA less IBB, sacrifice bunts, interference)
    rel_all = (n * (1 + raw) + M.K_TEAM["woba"]) / (n + M.K_TEAM["woba"])
    want = (n * (1 + raw) + M.K_HAND * rel_all) / (n + M.K_HAND) - 1
    assert M.opponent_features(small, small, zero(), zero(), lg, lg, zero(), zero())["opp_woba"][0] == pytest.approx(want)
    # Against one hand: a club that hits left-handers hard reads hot against a left-hander, near its own against a right.
    vl, vr = rates(hot, 3), rates(LEAGUE, 9)
    club = M._rates(lambda _, k: vl[0] * 0 + np.array([hot[k] * 3 + LEAGUE[k] * 9], dtype=float))
    lg_l, lg_r = rates(LEAGUE, 8), rates(LEAGUE, 22)
    f_l = M.opponent_features(vl, club, zero(), zero(), lg_l, lg, zero(), zero())["opp_woba"][0]
    f_r = M.opponent_features(vr, club, zero(), zero(), lg_r, lg, zero(), zero())["opp_woba"][0]
    assert f_l > f_r and f_l > 0.5 * raw
    # Last season counts at 0.3: with no games yet this season, last season alone gives the feature.
    only_prior = M.opponent_features(zero(), zero(), big, big, zero(), zero(), lg, lg)
    assert only_prior["opp_woba"][0] > 0.5 * raw


def test_park_factor_is_shrunk_and_zero_without_games():
    v = rates(dict(LEAGUE, hr=45), 12)  # 12,000 PA at the venue
    r = rates(LEAGUE, 12)
    pf = M.park_features(v, r)
    num = lambda c: sum(w * c[k] for k, w in M.WOBA_W.items())
    den = lambda c: c["pa"] - c["ibb"] - c["sh"] - c["ci"]
    raw = (num(dict(LEAGUE, hr=45)) / den(LEAGUE)) / (num(LEAGUE) / den(LEAGUE)) - 1
    assert pf["park_woba"][0] == pytest.approx(raw * 12000 / (12000 + M.K_PARK))
    assert M.park_features(zero(), zero())["park_woba"][0] == 0.0


def line(**kw):
    row = {k: 0 for k in ST.LINE_COLUMNS}
    row.update(kw)
    return row


def test_points_per_line_match_the_scoring_module():
    rs = scoring.load_ruleset()
    rng = np.random.default_rng(11)
    rows = [line(gs=1, outs=18, er=3, so=7, bb=2, h=5, hr=1, bf=25),  # a quality start
            line(gs=1, outs=27, er=0, so=10, h=0, cg=1, sho=1, bf=27),  # a perfect game
            line(gs=0, outs=3, sv=1, so=2, bf=4)]
    for _ in range(50):
        rows.append(line(gs=1, outs=int(rng.integers(0, 24)), er=int(rng.integers(0, 8)), so=int(rng.integers(0, 12)),
                         bb=int(rng.integers(0, 5)), h=int(rng.integers(0, 10)), hr=int(rng.integers(0, 3)),
                         wp=int(rng.integers(0, 2)), hbp=int(rng.integers(0, 2)), bf=30))
    got = M.start_points(pa.Table.from_pylist(rows), rs)
    want = [round(rs.score(M.line_stats(r)), 2) for r in rows]
    assert np.allclose(got, want)
    assert got[0] == pytest.approx(6 + 7 + 7 + 1 - 1 - 3 - 1)  # IP, K, QS, GS, BB x2 at -0.5, ER, HR
    assert got[1] > got[0] + 30  # CG, SHO, no-hitter and perfect game bonuses


def test_e_shrinks_toward_last_seasons_league_and_new_pitchers_get_mu_new():
    h = {"nc": np.array([0.0, 10.0, 0.0]), "mc": np.array([0.0, 12.0, 0.0]), "n1": np.array([30.0, 0.0, 0.0]),
         "m1": np.array([10.0, 0.0, 0.0]), "n2": np.array([0.0, 0.0, 0.0]), "m2": np.zeros(3),
         "mu": np.array([9.0, 9.0, 9.0]), "new": np.array([False, False, True])}
    e = M.expectation(h, a1=0.6, a2=0.2, k=8.0, mu_new=6.5)
    assert e[0] == pytest.approx((0.6 * 30 * 10 + 8 * 9) / (0.6 * 30 + 8))
    assert e[1] == pytest.approx((10 * 12 + 8 * 9) / 18)
    assert e[2] == 6.5


def test_rotation_rates_pool_the_test_seasons():
    res = {"rotation": {"probable_hit": {"2024": {"hit": 0.9, "n": 100}, "2025": {"hit": 1.0, "n": 300}},
                        "days_ahead": {"1": {"hit": 0.85, "n": 10}, "2": {"hit": 0.8, "n": 10}}}}
    r = M.rotation_rates(res)
    assert r["probableHit"] == pytest.approx(0.975) and r["daysAhead"] == {"1": 0.85, "2": 0.8} and r["measured"]
    assert not M.rotation_rates(None)["measured"]


# ------------------------------------------------------------------------------------------------ a tiny store

TEAMS = {1: (10, [101, 102]), 2: (20, [201, 202]), 3: (30, [301, 302])}
HANDS = {101: "R", 102: "L", 201: "R", 202: "L", 301: "R", 302: "R"}


def build_store(tmp_path, seasons=(2024, 2025, 2026), days=24):
    """Every day one game; venue 10 gives up home runs, venue 30 strikeouts; team 2 hits left-handers hard."""
    pitch_root, store = tmp_path / "pitches", tmp_path / "lines"
    pk = 1000
    for s in seasons:
        pitches, games, lines = [], [], []
        start = date(s, 4, 1)
        pairs = [(1, 2), (2, 3), (3, 1), (2, 1), (3, 2), (1, 3)]
        turn = {t: 0 for t in TEAMS}
        for d in range(days):
            day = start + timedelta(days=d)
            home, away = pairs[d % len(pairs)]
            pk += 1
            sp = {}
            for t in (home, away):
                sp[t] = TEAMS[t][1][turn[t] % 2]
                turn[t] += 1
            games.append({"game_pk": pk, "date": day.isoformat(), "played_on": day.isoformat(), "state": "Final",
                          "detail": "Final", "double_header": "N", "game_number": 1, "away_id": away, "home_id": home,
                          "venue_id": TEAMS[home][0], "away_probable": sp[away], "home_probable": sp[home]})
            ab = 0
            for half, (bat, fld) in (("Top", (away, home)), ("Bot", (home, away))):
                pitcher = sp[fld]
                for i in range(12):
                    ab += 1
                    ev = "field_out"
                    if TEAMS[home][0] == 10 and i < 3:
                        ev = "home_run"
                    elif TEAMS[home][0] == 30 and i < 5:
                        ev = "strikeout"
                    elif bat == 2 and HANDS[pitcher] == "L" and i < 4:
                        ev = "double"
                    elif i == 10:
                        ev = "strikeout"
                    elif i == 11:
                        ev = "single"
                    pitches.append({"game_pk": pk, "game_date": day.isoformat(), "season": s, "inning_topbot": half,
                                    "p_throws": HANDS[pitcher], "events": ev, "game_type": "R", "inning": 1,
                                    "pitcher": pitcher, "at_bat_number": ab, "pitch_number": 1})
                lines.append(dict(line(gs=1, g=1, outs=18, er=int(TEAMS[home][0] == 10) * 3, so=6, bf=24),
                                  date=day, pitcher=pitcher, team_id=fld))
        p = pitch_root / "level=MLB" / f"season={s}" / "pitches.parquet"
        p.parent.mkdir(parents=True, exist_ok=True)
        pq.write_table(pa.Table.from_pylist(pitches), p)
        ST.games_path(s, store).parent.mkdir(parents=True, exist_ok=True)
        pq.write_table(pa.Table.from_pylist(games), ST.games_path(s, store))
        ST.lines_path(s, store).parent.mkdir(parents=True, exist_ok=True)
        pq.write_table(pa.Table.from_pylist(lines, schema=ST.LINE_SCHEMA), ST.lines_path(s, store))
    return pitch_root, store


def test_starts_join_and_features_see_only_days_before(tmp_path):
    pitch_root, store = build_store(tmp_path)
    con = duckdb.connect()
    joins = M.build_starts(con, [2024, 2025, 2026], pitch_root, store)
    assert all(v["share"] == 1.0 for v in joins.values())
    M.build_context(con)
    f = M.frame(con)
    assert len(f) == 3 * 24 * 2
    first = f["date"] == np.datetime64("2024-04-01")
    # The first day of the first season: nothing before it, so no opponent or park signal.
    assert np.allclose(f["opp_woba"][first], 0) and np.allclose(f["park_woba"][first], 0)
    # Parks only from the seasons before: 2024 has none, 2026 sees venue 10's home runs and venue 30's strikeouts.
    s26 = f["season"] == 2026
    assert np.all(f["park_woba"][f["season"] == 2024] == 0)
    assert np.all(f["park_woba"][s26 & (f["venue_id"] == 10)] > 0.01)
    assert np.all(f["park_k"][s26 & (f["venue_id"] == 30)] > 0.01)
    # As of the day: rewriting a day's own events does not move that day's features.
    day = np.datetime64("2026-04-10")
    before = {k: f[k][f["date"] == day].copy() for k in ("opp_woba", "opp_k", "park_woba")}
    con.execute("update pa_game set hr = hr + 50 where day = date '2026-04-10'")
    M.build_context(con)
    g = M.frame(con)
    for k, v in before.items():
        assert np.allclose(g[k][g["date"] == day], v)
    assert not np.allclose(g["opp_woba"][g["date"] == np.datetime64("2026-04-11")],
                           f["opp_woba"][f["date"] == np.datetime64("2026-04-11")])


def test_the_planners_file_has_last_seasons_batting_parks_and_hands(tmp_path):
    pitch_root, store = build_store(tmp_path)
    data = M.matchup_file(2027, pitch_root=pitch_root, store=store, model_path=tmp_path / "none.json",
                          results_dir=tmp_path, made_at="2026-12-17")
    assert data["model"]["arm"] == "none" and data["priorSeason"] == 2026 and data["counts"] == M.COUNTS
    assert set(data["teams"]) == {"1", "2", "3"}
    total = np.sum([t["A"] for t in data["teams"].values()], axis=0)
    assert list(total) == data["league"]["A"]
    assert data["parks"]["10"]["woba"] > 0.01 and data["parks"]["10"]["home"] == 1
    assert data["parks"]["30"]["k"] > 0.01
    assert data["hands"]["L"] == [102, 202]
    assert data["rotation"]["measured"] is False
    # The arm the study adopted rides along when its model file exists.
    mp = tmp_path / "model.json"
    mp.write_text(json.dumps({"arm": "M1", "coefficients": {"park_woba": -20.0}, "constants": M.constants(),
                              "fit": {"rotation": {"x": 1}}}))
    d2 = M.matchup_file(2027, pitch_root=pitch_root, store=store, model_path=mp, results_dir=tmp_path)
    assert d2["model"]["arm"] == "M1" and "rotation" not in d2["model"]["fit"]


# ------------------------------------------------------------------------------------------------ TS parity

PARITY = M.HERE.parent / "fixtures" / "baseball" / "mlb" / "matchup-parity.json"


def parity_cases() -> list[dict]:
    """Random counts through the study's formulas; packages/planner/test/mlb-pitching.test.ts checks the TS side gives
    the same features from the same counts (the planner applies what the study measured)."""
    rng = np.random.default_rng(20261217)

    def counts(pa_n):
        pa_n = int(pa_n)
        if pa_n == 0:
            return [0] * len(M.COUNTS)
        k = int(pa_n * rng.uniform(0.17, 0.27)); ubb = int(pa_n * rng.uniform(0.06, 0.1)); ibb = int(rng.integers(0, 8))
        hbp = int(pa_n * 0.01); b2 = int(pa_n * rng.uniform(0.035, 0.055)); b3 = int(rng.integers(0, 6))
        hr = int(pa_n * rng.uniform(0.02, 0.04)); b1 = int(pa_n * rng.uniform(0.12, 0.16))
        return [pa_n, k, ubb, ibb, hbp, b1, b2, b3, hr, int(pa_n * 0.008), int(rng.integers(0, 5)), int(rng.integers(0, 2))]

    cases = []
    for i in range(6):
        scale = [0, 0.05, 0.3, 1.0, 1.0, 0.6][i]
        t = {"cur": {h: counts(3000 * scale * (0.3 if h == "L" else 0.7)) for h in "LR"},
             "prior": {h: counts(6000 * (0.3 if h == "L" else 0.7)) for h in "LR"}}
        lg = {"cur": {h: counts(90000 * scale * (0.3 if h == "L" else 0.7)) for h in "LR"},
              "prior": {h: counts(180000 * (0.3 if h == "L" else 0.7)) for h in "LR"}}
        hand = ["L", "R", "L", "R", None, "R"][i]
        cases.append({"team": t, "league": lg, "hand": hand})
    for c in cases:
        def r(d):
            return M._rates(lambda _, k: np.array([d[M.COUNTS.index(k)]], dtype=float))

        def add(a, b):
            return [x + y for x, y in zip(a, b)]
        t, lg, h = c["team"], c["league"], c["hand"]
        hsel = (lambda d: d[h]) if h else (lambda d: add(d["L"], d["R"]))
        f = M.opponent_features(r(hsel(t["cur"])), r(add(t["cur"]["L"], t["cur"]["R"])), r(hsel(t["prior"])),
                                r(add(t["prior"]["L"], t["prior"]["R"])), r(hsel(lg["cur"])),
                                r(add(lg["cur"]["L"], lg["cur"]["R"])), r(hsel(lg["prior"])),
                                r(add(lg["prior"]["L"], lg["prior"]["R"])))
        c["expected"] = {k: float(v[0]) for k, v in f.items()}
    return cases


def test_parity_fixture_matches_the_study_formulas():
    cases = parity_cases()
    if not PARITY.exists():  # written once; a formula change shows up as a diff of this file
        PARITY.write_text(json.dumps({"counts": M.COUNTS, "constants": M.constants(), "cases": cases}, indent=1) + "\n")
    saved = json.loads(PARITY.read_text())
    assert saved["counts"] == M.COUNTS and saved["constants"] == json.loads(json.dumps(M.constants()))
    for got, want in zip(cases, saved["cases"]):
        for k in ("opp_woba", "opp_k"):
            assert got["expected"][k] == pytest.approx(want["expected"][k], abs=1e-12)
