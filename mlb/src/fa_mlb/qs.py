"""Quality starts, which no MLB season summary counts.

A quality start is 7 points in the AAA league, the largest single item a starter scores. Until per-start lines are
read (MLB's daily summaries, waiting on Kyle's data card), the share of starts that are quality starts is a logistic
function of the pitcher's ERA, times a ramp on innings per start (no one averaging 4 innings a start makes six often):

    QS% = ramp(IP/GS) / (1 + exp(-(b0 + b_era * (ERA - 4))))      ramp = clip((IP/GS - 4) / 1, 0, 1)

Fit v0 (Dec 10 2026): weighted by starts, on the 171 pitchers with 10+ starts in 2026 whose FODS points imply a
count between 0 and their starts ((FODS points - every other scored stat) / 7). FODS's own totals are noisy (see
studies/fods_points_check.py), so this is a stopgap; innings per start added nothing once ERA was in that data,
which is likely the noise talking, so the ramp keeps the obvious structure.
"""

from __future__ import annotations

import math

QS_V0 = {"b0": -0.531, "b_era": -0.53, "ramp_lo": 4.0, "ramp_hi": 5.0, "fit": "FODS-implied 2026, 171 starters"}


def qs_rate(ip_per_gs: float, era: float, fit: dict = QS_V0) -> float:
    if ip_per_gs <= 0:
        return 0.0
    ramp = min(1.0, max(0.0, (ip_per_gs - fit["ramp_lo"]) / (fit["ramp_hi"] - fit["ramp_lo"])))
    z = fit["b0"] + fit["b_era"] * (era - 4.0)
    return ramp / (1.0 + math.exp(-z))
