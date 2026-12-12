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
    d1 = date.fromisoformat(end) if end else min(date(season, 10, 2), date.today() - timedelta(days=1))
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
