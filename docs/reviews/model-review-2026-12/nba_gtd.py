"""Throwaway: how often does an ESPN-listed GTD player play that day? 2026-27 season so far.
Point in time: the sportsdataverse injury snapshot dated D is taken ~07:00 UTC on D (before any game on D).
Outcome from the box scores of D. No model code is touched.  python -I nba_gtd.py <data dir>"""
import sys, json
import pandas as pd
import numpy as np

d = sys.argv[1]
box = pd.read_parquet(f"{d}/player_box_2027.parquet")
inj = pd.read_parquet(f"{d}/injuries_2027.parquet")
box["min"] = pd.to_numeric(box["minutes"], errors="coerce").fillna(0)
box["played"] = box["min"] > 0
box["athlete_id"] = box["athlete_id"].astype(str)
inj["athlete_id"] = inj["athlete_id"].astype(str)
box["game_date"] = box["game_date"].astype(str)
inj["as_of_date"] = inj["as_of_date"].astype(str)

# Hawks (Fantrax) scoring, read from the ruleset so nothing is guessed.
rs = json.load(open("leagues/hawks/ruleset.v1.json", encoding="utf-8"))
rules = rs["scoring"]["rules"]
col = {"pts": "points", "reb": "rebounds", "ast": "assists", "stl": "steals", "blk": "blocks", "tov": "turnovers",
       "fgm": "field_goals_made", "fga": "field_goals_attempted", "ftm": "free_throws_made", "fta": "free_throws_attempted",
       "fg3m": "three_point_field_goals_made", "3pm": "three_point_field_goals_made", "oreb": "offensive_rebounds",
       "dreb": "defensive_rebounds", "pf": "fouls"}
box["fpts"] = 0.0
unmapped = []
for r in rules:
    if r["stat"] == "fg_miss":
        box["fpts"] += (pd.to_numeric(box["field_goals_attempted"], errors="coerce").fillna(0) - pd.to_numeric(box["field_goals_made"], errors="coerce").fillna(0)) * r["points"]; continue
    if r["stat"] == "ft_miss":
        box["fpts"] += (pd.to_numeric(box["free_throws_attempted"], errors="coerce").fillna(0) - pd.to_numeric(box["free_throws_made"], errors="coerce").fillna(0)) * r["points"]; continue
    c = col.get(r["stat"])
    if c is None:
        unmapped.append(r["stat"]); continue
    box["fpts"] += pd.to_numeric(box[c], errors="coerce").fillna(0) * r["points"]

team_days = set(zip(box["team_id"].astype(str), box["game_date"]))
played = {(a, g): p for a, g, p in zip(box["athlete_id"], box["game_date"], box["played"])}
inj["team_id"] = inj["team_id"].astype(str)
inj = inj[[(t, g) in team_days for t, g in zip(inj["team_id"], inj["as_of_date"])]].copy()
inj["played"] = [played.get((a, g), False) for a, g in zip(inj["athlete_id"], inj["as_of_date"])]

def rate(df):
    n = len(df); k = int(df["played"].sum())
    p = k / n if n else float("nan")
    se = (p * (1 - p) / n) ** 0.5 if n else float("nan")
    return {"n": n, "played": k, "rate": round(p, 3), "ci95": [round(p - 1.96 * se, 3), round(p + 1.96 * se, 3)]}

out = {"unmappedScoringStats": unmapped, "snapshotDays": int(inj["as_of_date"].nunique()),
       "byFantasyStatus": {s: rate(g) for s, g in inj.groupby(inj["detail_fantasy_status"].fillna("none"))}}
g = inj[inj["detail_fantasy_status"] == "GTD"].copy()
# Comment cues ESPN writers use.
cm = g["short_comment"].fillna("").str.lower()
for cue in ["probable", "questionable", "doubtful", "out"]:
    pass
def cue(s):
    for c in ["doubtful", "questionable", "probable", "won't play", "will not play", "ruled out", "expected to play", "will play"]:
        if c in s: return c
    return "no cue"
g["cue"] = cm.map(cue)
out["gtdByCommentCue"] = {c: rate(x) for c, x in g.groupby("cue")}
# Repeat listing: first day of a GTD run vs later days.
g = g.sort_values(["athlete_id", "as_of_date"])
g["prevDayGtd"] = g.groupby("athlete_id")["as_of_date"].shift(1)
g["firstDay"] = g["prevDayGtd"].isna() | (pd.to_datetime(g["as_of_date"]) - pd.to_datetime(g["prevDayGtd"].fillna("1900-01-01"))).dt.days.gt(3)
out["gtdFirstVsRepeat"] = {("first listing" if k else "repeat"): rate(x) for k, x in g.groupby("firstDay")}
# Did he play in his team's previous game?
box_sorted = box.sort_values("game_date")
last_played = {}
prev_play = []
team_games = box.groupby("team_id")["game_date"].apply(lambda s: sorted(set(s))).to_dict()
team_games = {str(k): v for k, v in team_games.items()}
for a, t, dday in zip(g["athlete_id"], g["team_id"], g["as_of_date"]):
    days = [x for x in team_games.get(t, []) if x < dday]
    prev_play.append(played.get((a, days[-1]), False) if days else None)
g["playedLastTeamGame"] = prev_play
out["gtdByLastTeamGame"] = {str(k): rate(x) for k, x in g.groupby(g["playedLastTeamGame"].astype(str))}

# Points when a GTD player plays, relative to his own season mean when not listed (decision-relevant factor).
bp = box[box["played"]]
mean_pts = bp.groupby("athlete_id")["fpts"].mean()
gp = g[g["played"]].copy()
fp = {(a, dd): v for a, dd, v in zip(bp["athlete_id"], bp["game_date"], bp["fpts"])}
gp["fpts"] = [fp.get((a, dd)) for a, dd in zip(gp["athlete_id"], gp["as_of_date"])]
gp["own"] = gp["athlete_id"].map(mean_pts)
gp = gp.dropna(subset=["fpts", "own"])
gp = gp[gp["own"] >= 10]
out["gtdPlayedPointsRatio"] = {"n": int(len(gp)), "meanActual": round(gp["fpts"].mean(), 2), "meanOwnSeason": round(gp["own"].mean(), 2),
                               "ratio": round(gp["fpts"].sum() / gp["own"].sum(), 3)}
# Expected value implied: P(play) x ratio, vs the 0.5 in use.
pr = out["byFantasyStatus"]["GTD"]["rate"]
out["impliedGtdFactor"] = round(pr * out["gtdPlayedPointsRatio"]["ratio"], 3)
# Week-by-week stability of the GTD play rate.
g["week"] = pd.to_datetime(g["as_of_date"]).dt.isocalendar().week.astype(int)
out["gtdByWeek"] = {int(w): rate(x) for w, x in g.groupby("week")}
print(json.dumps(out, indent=1, default=str))

# Walk-forward: cue rates learned on weeks 43-45 applied to weeks 46-49 (Brier vs flat 0.5 and vs flat learned rate).
tr = g[g["week"] <= 45]; te = g[g["week"] >= 46]
def cue_rate(df, c, prior=0.533, k=10):
    x = df[df["cue"] == c]; return (x["played"].sum() + k * prior) / (len(x) + k)
groups = ["probable", "questionable", "doubtful"]
learned = {c: cue_rate(tr, c) for c in groups}
flat_tr = tr["played"].mean()
def pred(c): return learned.get(c, flat_tr)
y = te["played"].astype(float).values
p_cue = np.array([pred(c) for c in te["cue"]])
wf = {"trainRates": {k: round(v, 3) for k, v in learned.items()}, "trainFlat": round(flat_tr, 3), "nTest": int(len(te)),
      "brier_half": round(float(np.mean((0.5 - y) ** 2)), 4), "brier_flatTrain": round(float(np.mean((flat_tr - y) ** 2)), 4),
      "brier_cue": round(float(np.mean((p_cue - y) ** 2)), 4)}
# Paired bootstrap over days for brier_cue - brier_half.
rng = np.random.default_rng(7); days = te["as_of_date"].values; ud = np.unique(days)
d_err = (p_cue - y) ** 2 - (0.5 - y) ** 2
by = {u: d_err[days == u] for u in ud}
bs = [np.concatenate([by[u] for u in rng.choice(ud, len(ud))]).mean() for _ in range(2000)]
wf["brierDiff_cue_minus_half"] = round(float(d_err.mean()), 4); wf["ci90"] = [round(float(np.percentile(bs, 5)), 4), round(float(np.percentile(bs, 95)), 4)]
wf["testRatesByCue"] = {c: rate(te[te["cue"] == c]) for c in groups}
print(json.dumps({"walkForward": wf}, indent=1, default=str))
