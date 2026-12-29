"""Run the valuation end to end and write the tables: every player, Gwinnett, the free agents.

`compute()` returns the players with their seasons priced, the replacement levels and the price of a point, for one
scoring reading. `write()` puts the league table (CSV), Gwinnett's table and a JSON summary in a folder.
"""

from __future__ import annotations

import copy
import csv
import json
import os
from dataclasses import dataclass
from pathlib import Path

from . import fods, idmaps, lines as L, pt as PT, ros as ROS, scoring, value as V
from .http import atomic_open, PoliteClient, write_atomic


@dataclass
class Run:
    variant: str
    season: int
    players: list[V.PlayerValue]
    repl: V.Replacement
    price: dict
    link: dict
    teams: list[dict]
    repl_source: str = "projections"  # or the replacement file PREREG-values-v3.md adopted


def model_inputs(run: Run) -> dict:
    """What a run's projections stood on, in the words the values summary records them (audit BUG-072: the money run
    of Dec 24 2026 priced a point at $157,555 against the values run's $157,683 and its record could not say why). A
    silent fallback, such as pitcher v1L when the pitch tables are missing, shows here."""
    return {
        "playing_time": ",".join(sorted({p.proj.pt_model for p in run.players if p.proj and p.proj.pt_model})) or "marcel",
        "rate_models": sorted({m for p in run.players if p.proj for m in p.proj.rate_models}),
        "later_aging": ",".join(sorted({p.proj.later_aging for p in run.players if p.proj and p.proj.later_aging}))
        or "flat",
        "replacement_source": run.repl_source,
    }


def compute(client: PoliteClient, season: int = 2027, variant: str = "rule", rosters: str | None = None,
            projections: dict | None = None, people=None) -> Run:
    if projections is None:
        data, ppl = L.load(client, [season - 3, season - 2, season - 1], PT.levels())
        projections = PT.project(client, data, ppl, season)
    fp, teams, meta = fods.load_rosters(rosters)
    if people is None:
        people, _ = idmaps.stats_people(client, [season - 3, season - 2, season - 1])
    cw = fods.link_mlbam(fp, people)
    rs = scoring.variant(scoring.load_ruleset(), variant)
    years = list(range(season, season + 5))
    pl = V.build(projections, fp, rs, years)
    repl = V.replacement(pl)
    fixed = V.load_replacement(season, variant)
    source = "projections"
    if fixed is None and os.environ.get("FA_MLB_REPL") != "projected":
        print(f"values: no models/replacement-{season}.json, so replacement comes from the projections (the method "
              f"PREREG-values-v3.md replaced); write it with studies/values_v3.py --replacement {season}")
    if fixed:  # PREREG-values-v3.md: the rates seasons gave, not the projections' (their names at the line stay)
        repl = V.Replacement(fixed["rates"], repl.cut)
        source = f"{fixed['source']} (realized {', '.join(str(y) for y in fixed['seasons'])})"
    for p in pl:
        p.y1.par = V.par_of(p.y1, p.elig, repl, p.proj.start_share if p.proj else 0.0)[0]
    price = V.price_per_par(pl, season)
    V.price(pl, repl, price["per_par"], years)
    # A FODS player left unlinked (two namesakes, a misspelling) must not show up as a free agent under his MLB id.
    unlinked = {fods._keys(p.name)[1] for p in fp if not p.mlbam_id}
    for p in pl:
        if p.fods is None and p.name and fods._keys(p.name)[1] in unlinked:
            p.maybe_rostered = True
    link = {"fods_players": len(fp), "linked": sum(1 for p in fp if p.mlbam_id), "conflicts": cw.conflicts,
            "unmatched": cw.unmatched, "rosters_read": meta.get("read_at_pt")}
    return Run(variant, season, pl, repl, price, link, teams, source)


def _m(x: float | None) -> str:
    return "" if x is None else f"{x / 1e6:.2f}"


COLUMNS = ["rank", "name", "fantasy_team", "mlb_team", "roster_status", "age", "role", "eligible", "slot",
           "pts", "par", "value_m", "salary_m", "status", "surplus_m", "dyn_compete_m", "dyn_retool_m",
           "dyn_rebuild_m", "talent_retool_m", "pa", "ip", "gs", "qs", "contract", "mlbam_id", "fods_id",
           "bat_per_pa", "core_per_out", "pts_per_pa", "pts_per_out", "outs_per_start"]


def rows(run: Run) -> list[dict]:
    # The preseason rates the in-season blend starts from (`ros.py`, studies/PREREG-model-v5.md stage 5): batting
    # points per PA and core points (quality starts out) per out, for the day rates (`pnpm baseball:rates`).
    rs = scoring.variant(scoring.load_ruleset(), run.variant)
    out = []
    ranked = sorted(run.players, key=lambda p: -(p.y1.value if p.proj else -1))
    for i, p in enumerate(ranked, 1):
        s = p.y1
        pr = p.proj
        out.append({
            "rank": i if pr else "",
            "name": p.name,
            "fantasy_team": p.fods.team if p.fods else "",
            "mlb_team": (p.fods.mlb_team if p.fods else "") or "",
            "roster_status": p.fods.status if p.fods else ("name-on-fods" if p.maybe_rostered else "unrostered"),
            "age": "" if p.age is None else int(p.age),
            "role": p.role,
            "eligible": ",".join(sorted(p.elig)),
            "slot": s.slot or "",
            "pts": round(s.pts_h + s.pts_p, 1) if pr else "",
            "par": round(s.par, 1) if pr else "",
            "value_m": _m(s.value) if pr else "",
            "salary_m": _m(s.salary),
            "status": s.status if pr else (V.contract_year(p.fods, run.season)[0] if p.fods else ""),
            "surplus_m": _m(s.surplus) if pr else "",
            "dyn_compete_m": _m(p.dynasty.get("compete")) if pr else "",
            "dyn_retool_m": _m(p.dynasty.get("retool")) if pr else "",
            "dyn_rebuild_m": _m(p.dynasty.get("rebuild")) if pr else "",
            "talent_retool_m": _m(p.talent.get("retool")) if pr else "",
            "pa": round(pr.hitter.get("b_pa", 0)) if pr and pr.hitter else "",
            "ip": round(pr.pitcher.get("p_ip", 0), 1) if pr and pr.pitcher else "",
            "gs": round(pr.pitcher.get("p_gs", 0), 1) if pr and pr.pitcher else "",
            "qs": round(pr.pitcher.get("p_qs", 0), 1) if pr and pr.pitcher else "",
            "contract": " ".join(f"{y}:{_m(v) if isinstance(v, float) else v}" for y, v in sorted(p.fods.contract.items())
                                 if y >= run.season) if p.fods else "",
            "mlbam_id": p.mlbam_id or "",
            "fods_id": p.fods.fods_id if p.fods else "",
            **_preseason_rates(pr, rs),
        })
    return out


NOMINAL_PA, NOMINAL_OUTS = 100.0, 30.0


def _preseason_rates(pr, rs) -> dict:
    """The rates the day rates are made of, unrounded by the playing time (a player projected for a few PA or a part
    of a start still gets his true rate): batting and all points per PA, core and all points per out, outs per start.
    A player the playing time leaves at 0 PA (0 outs) gets them from his projected rates on a nominal line, so a
    call-up still has a rate in the lineup."""
    if pr is None:
        return {k: "" for k in ("bat_per_pa", "core_per_out", "pts_per_pa", "pts_per_out", "outs_per_start")}
    from . import project as P

    shell = copy.copy(pr)
    if not (pr.hitter and pr.hitter.get("b_pa", 0) > 0) and pr.hit_rates:
        shell.hitter = P.hitter_line(pr.hit_rates, NOMINAL_PA)
    if not (pr.pitcher and pr.pitcher.get("p_outs", 0) > 0) and pr.pit_rates:
        shell.pitcher = P.pitcher_line(pr.pit_rates, NOMINAL_OUTS, pr.start_share, pr.ip_per_gs)
    pre = ROS.preseason(shell, rs)
    h = shell.hitter if shell.hitter and shell.hitter.get("b_pa", 0) > 0 else None
    p = shell.pitcher if shell.pitcher and shell.pitcher.get("p_outs", 0) > 0 else None
    pr = shell
    return {"bat_per_pa": round(pre["H"][1], 4) if "H" in pre else "",
            "core_per_out": round(pre["P"][1], 4) if "P" in pre else "",
            "pts_per_pa": round(rs.score(h) / h["b_pa"], 4) if h else "",
            "pts_per_out": round(rs.score(p) / p["p_outs"], 4) if p else "",
            "outs_per_start": round(3 * pr.ip_per_gs, 2) if p and pr.ip_per_gs else ""}


def write(run: Run, out_dir: str | Path) -> dict[str, Path]:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    rs = rows(run)
    if not rs:
        # `pnpm mlb:values` would turn an empty league table into a fixture with no values.
        raise ValueError("the values run has no players: nothing written, the tables of the last run stay")
    paths = {}
    tag = f"{run.season}-{run.variant}"
    for name, sel in (("league", rs), ("gwinnett", [r for r in rs if r["fantasy_team"] == fods.GWINNETT]),
                      ("free-agents", [r for r in rs if r["roster_status"] == "unrostered" and r["rank"]][:300])):
        p = out / f"values-{tag}-{name}.csv"
        with atomic_open(p) as f:
            w = csv.DictWriter(f, fieldnames=COLUMNS)
            w.writeheader()
            w.writerows(sel)
        paths[name] = p
    summary = {
        "season": run.season, "variant": run.variant,
        "replacement_points_per_opportunity": {k: round(v, 3) for k, v in run.repl.rate.items()},
        "replacement_source": run.repl_source,
        "replacement_players": run.repl.cut,
        "price_per_par": round(run.price["per_par"]), "price_ratio_of_sums": round(run.price["ratio"]),
        "market_contracts": run.price["n"],
        "link": {k: (len(v) if isinstance(v, list) else v) for k, v in run.link.items()},
        "directions": V.DIRECTIONS, "arb_share": V.ARB_SHARE,
        # Who set the projections' playing time: "pt-v1" (pt.py, studies/PREREG-playing-time-v1.md) or Marcel's.
        "playing_time": ",".join(sorted({p.proj.pt_model for p in run.players if p.proj and p.proj.pt_model})) or "marcel",
        # The adopted rate fits on top of v0b (models/pitcher-rates.json, models/hitter-rates.json), or none.
        "rate_models": sorted({m for p in run.players if p.proj for m in p.proj.rate_models}),
        # The later seasons' aging (models/aging-v1.json, studies/PREREG-model-v4.md stage 3), or the flat rule.
        "later_aging": ",".join(sorted({p.proj.later_aging for p in run.players if p.proj and p.proj.later_aging}))
        or "flat",
    }
    p = out / f"values-{tag}-summary.json"
    write_atomic(p, json.dumps(summary, indent=2, ensure_ascii=False))
    paths["summary"] = p
    return paths
