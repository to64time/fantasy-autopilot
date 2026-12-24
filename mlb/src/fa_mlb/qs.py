"""Quality starts, which no MLB season summary counts.

A quality start is 7 points in the AAA league, the largest single item a starter scores. The share of a pitcher's
starts that are quality starts is a logistic function of his ERA, times a ramp on innings per start (no one averaging
4 innings a start makes six often):
    QS% = ramp(IP/GS) / (1 + exp(-(b0 + b_era * (ERA - 4))))      ramp = clip((IP/GS - 4) / 1, 0, 1)
v0 (Dec 10 2026) was fit on counts implied by FODS's 2026 totals, which are noisy. v1 (Dec 11 2026) is the same form
fit on exact 2025 counts from MLB's day-by-day lines (`exact_counts`, allowed by Kyle's data card of Dec 10 2026) and
is the one in use, chosen by a pre-registered test on 2026 (studies/PREREG-qs-v1.md).
"""

from __future__ import annotations

import math

QS_V0 = {"b0": -0.531, "b_era": -0.53, "ramp_lo": 4.0, "ramp_hi": 5.0, "fit": "FODS-implied 2026, 171 starters"}


# v1 (Dec 11 2026): the same form refit on exact 2025 counts (studies/PREREG-qs-v1.md, studies/qs_v1.py): 245 MLB
# pitchers with 5+ starts, 4,629 starts, 35.9% quality starts. On 2026, from the point-in-time projection and actual
# starts, RMSE 3.36 quality starts a pitcher against v0's 3.42, so v1 is used by the pre-registered rule; it runs
# about 0.5 a pitcher high on 2026 where v0 was unbiased (studies/results/qs-v1-2026-12-11.json).
QS_V1 = {"b0": -0.425, "b_era": -0.35, "ramp_lo": 4.0, "ramp_hi": 5.0, "fit": "exact 2025 MLB, 245 starters"}
QS_IN_USE = QS_V1


def qs_rate(ip_per_gs: float, era: float, fit: dict | None = None) -> float:
    fit = fit or QS_IN_USE
    if ip_per_gs <= 0:
        return 0.0
    ramp = min(1.0, max(0.0, (ip_per_gs - fit["ramp_lo"]) / (fit["ramp_hi"] - fit["ramp_lo"])))
    if fit.get("form") == "v2":
        z = (fit["c0"] + fit["c1"] * (era - 4.0) + fit["c2"] * (ip_per_gs - V2_IPGS_CENTER)
             + fit["c3"] * fit["env"])
    else:
        z = fit["b0"] + fit["b_era"] * (era - 4.0)
    return ramp / (1.0 + math.exp(-z))


def _outs(ip: str | float | None) -> int:
    """MLB writes innings as 6.1 / 6.2 for 6 and a third / two thirds."""
    if ip in (None, ""):
        return 0
    whole, _, frac = str(ip).partition(".")
    return int(whole or 0) * 3 + int(frac or 0)


def exact_counts(client, season: int, sport_id: int = 1, start: str | None = None, end: str | None = None) -> dict:
    """Quality starts counted from each day's lines: a day with exactly one start, 18+ outs and 3 or fewer earned runs.
    Returns {mlbam_id: {"gs", "qs", "outs", "er", "dh_days"}}; a doubleheader day with two starts counts in neither
    (`dh_days` says how many)."""
    from datetime import date, timedelta

    from . import statsapi
    d0 = date.fromisoformat(start) if start else date(season, 3, 15)
    # Oct 10, not Oct 2: the 2022 regular season ran to Oct 5 and 2021's to Oct 3 (the requests are regular season only,
    # so the days after it add nothing; model v4's check found 94 of 2022's starts missing with Oct 2).
    d1 = date.fromisoformat(end) if end else min(date(season, 10, 10), date.today() - timedelta(days=1))
    out: dict[int, dict] = {}
    d = d0
    while d <= d1:
        for r in statsapi.day_stats(client, "pitching", sport_id, d):
            st = r["stat"]
            gs = int(st.get("gamesStarted") or 0)
            if not gs:
                continue
            pid = r["player"]["id"]
            row = out.setdefault(pid, {"gs": 0, "qs": 0, "outs": 0, "er": 0, "dh_days": 0})
            if gs > 1:
                row["dh_days"] += 1
                continue
            outs, er = _outs(st.get("inningsPitched")), int(st.get("earnedRuns") or 0)
            row["gs"] += 1
            row["outs"] += outs
            row["er"] += er
            row["qs"] += int(outs >= 18 and er <= 3)
        d += timedelta(days=1)
    return out


# ── v2 (studies/PREREG-model-v4.md stage 1) ──────────────────────────────────────────────────────────────────────
# The share from the projection's own ERA and IP per start, with the league's environment E (logit of MLB's quality-
# start share in the season before the projected one, 2020 skipped):
#     QS% = ramp(IP/GS) / (1 + exp(-(c0 + c1 (ERA - 4) + c2 (IP/GS - 5.5) + c3 E)))
# A fit dict with "form": "v2" carries c0..c3 and the E of the season it projects ("env"); `qs_rate` reads either form.
V2_IPGS_CENTER = 5.5


def logit(p: float) -> float:
    return math.log(p / (1.0 - p))


def counts_from_day_lines(season: int, root=None) -> dict:
    """`exact_counts`' answer from the day-line store (/mnt/project-files/mlb-pitching/day-lines, the pitching study's
    copy of MLB's day lines): {mlbam_id: {"gs", "qs", "outs", "er", "dh_days"}}, a doubleheader day in neither."""
    from pathlib import Path

    import pyarrow.parquet as pq

    root = Path(root or "/mnt/project-files/mlb-pitching/day-lines")
    t = pq.read_table(root / f"season={season}.parquet", columns=["pitcher", "gs", "outs", "er"]).to_pydict()
    out: dict[int, dict] = {}
    for pid, gs, outs, er in zip(t["pitcher"], t["gs"], t["outs"], t["er"]):
        if not gs:
            continue
        row = out.setdefault(pid, {"gs": 0, "qs": 0, "outs": 0, "er": 0, "dh_days": 0})
        if gs > 1:
            row["dh_days"] += 1
            continue
        row["gs"] += 1
        row["outs"] += outs
        row["er"] += er
        row["qs"] += int(outs >= 18 and er <= 3)
    return out


def league_share(counts: dict) -> float:
    gs = sum(r["gs"] for r in counts.values())
    return sum(r["qs"] for r in counts.values()) / gs if gs else 0.0


def env_for(season: int, shares: dict[int, float]) -> float:
    """E for a projected season: logit of the league's share in the season before it (2020 skipped)."""
    y = season - 1
    while y == 2020 or y not in shares:
        y -= 1
        if y < min(shares):
            raise KeyError(f"no league quality-start share before {season}")
    return logit(shares[y])


def _v2_z(c, era, ipgs, env):
    import numpy as np

    return c[0] + c[1] * (np.asarray(era) - 4.0) + c[2] * (np.asarray(ipgs) - V2_IPGS_CENTER) + c[3] * np.asarray(env)


def fit_v2(rows: list[dict], iters: int = 100) -> dict:
    """Maximum likelihood of the v2 form: rows {"era", "ipgs", "env", "qs", "gs"}, each pitcher's quality starts
    binomial in his single-start days. Newton steps on the four coefficients with a halving line search."""
    import numpy as np

    era = np.array([r["era"] for r in rows], float)
    ipgs = np.array([r["ipgs"] for r in rows], float)
    env = np.array([r["env"] for r in rows], float)
    q = np.array([r["qs"] for r in rows], float)
    n = np.array([r["gs"] for r in rows], float)
    ramp = np.clip((ipgs - QS_V1["ramp_lo"]) / (QS_V1["ramp_hi"] - QS_V1["ramp_lo"]), 0.0, 1.0)
    X = np.column_stack([np.ones_like(era), era - 4.0, ipgs - V2_IPGS_CENTER, env])
    live = ramp > 0

    def ll(c):
        p = np.clip(ramp * (1.0 / (1.0 + np.exp(-(X @ c)))), 1e-9, 1 - 1e-9)
        return float(np.sum(q * np.log(p) + (n - q) * np.log(1 - p)))

    def grad_hess(c):
        s = 1.0 / (1.0 + np.exp(-(X @ c)))
        p = np.clip(ramp * s, 1e-9, 1 - 1e-9)
        # d log L / dz for p = ramp * s: (q/p - (n-q)/(1-p)) * ramp * s (1 - s)
        dz = np.where(live, (q / p - (n - q) / (1 - p)) * ramp * s * (1 - s), 0.0)
        g = X.T @ dz
        # expected information: n * (dp/dz)^2 / (p (1 - p))
        w = np.where(live, n * (ramp * s * (1 - s)) ** 2 / (p * (1 - p)), 0.0)
        H = (X * w[:, None]).T @ X
        return g, H

    c = np.array([QS_V1["b0"], QS_V1["b_era"], 0.0, 0.0])
    cur = ll(c)
    for _ in range(iters):
        g, H = grad_hess(c)
        step = np.linalg.solve(H + 1e-9 * np.eye(4), g)
        t = 1.0
        while t > 1e-6:
            nc = c + t * step
            nv = ll(nc)
            if nv >= cur - 1e-12:
                break
            t /= 2
        if abs(nv - cur) < 1e-10:
            c, cur = nc, nv
            break
        c, cur = nc, nv
    return {"form": "v2", "c0": float(c[0]), "c1": float(c[1]), "c2": float(c[2]), "c3": float(c[3]),
            "ramp_lo": QS_V1["ramp_lo"], "ramp_hi": QS_V1["ramp_hi"], "rows": len(rows),
            "starts": int(n.sum()), "loglik": cur}
