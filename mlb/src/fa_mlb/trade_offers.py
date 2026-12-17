"""The trade agent's offer sheet: the trade finder's fair deals as `leagues/baseball/trade-offers.json`, the file the
worker's Gwinnett trade agent pitches from (docs/BASEBALL-TRADE-AGENT.md).

Kyle, Dec 11 2026, "all of them if you can" to the coordinator's list, item 2: "Trade agent. Sends fair offers from the
trade finder to the right GMs and tracks their replies." This module only writes the sheet; it decides nothing and
sends nothing. Every offer on it is one the finder already judged fair to the other team by that team's own reading
(`trades.py`: the partner gains at least 10% of what it gives and $1M), because Kyle has said more than once that the
system's asks are "way too much". The worker picks from the sheet in order, one open pitch per Gwinnett player and
per team, and each pitch waits for Kyle's Approve before it goes out.

Order on the sheet (`priority`, lower first):
1. `package`: the deals that fit together (the finder's package, re-read together).
2. `idea`: the listed gets (best per Gwinnett player and per partner).
3. `alternative`: the other fair gets (the finder's diversity cut them; they become the fallback after a pass).
4. `move`: the salary moves (a contract that costs Gwinnett more than it adds, sent with at most one sweetener and up
   to 50% of the salary covered; up to three homes each), only for players Kyle named (`trade-agent.json` `moveNames`).

Never on the sheet (`protect.screen_offers`, the audit's B-62 and B-63): an offer that gives a player Kyle keeps
(`offseason-2027.json` `trades.realism.keep`, `deadline-2027.json` `core.named`), whatever table it came from and
however old that table is, and a salary move for a player he did not name. The sheet carries the kept names (`keep`)
and each offer's 2027 budget flag (`fits2027Budget`, B-64), so the TypeScript agent refuses by name and by budget too.

Two ways to write it: `from_result` after a finder run (`fa-mlb trades --offers`), and `from_tables` from the finder's
saved tables plus the FODS rosters read (`fa-mlb offers`), which needs no model run.
"""

from __future__ import annotations

import csv
import json
import re
from datetime import date
from pathlib import Path

from .http import write_atomic
from . import protect as P

REPO = Path(__file__).resolve().parents[3]
OFFERS_PATH = REPO / "leagues" / "baseball" / "trade-offers.json"
VERSION = 1
from .fods import GWINNETT  # noqa: E402
# The sheet is pitched from for this many days after the finder's run; older, the agent stops and asks for a new run.
MAX_AGE_DAYS = 21
SOURCES = ("package", "idea", "alternative", "move")
COVER = re.compile(r"^(.*?)\s*\((\d+)% of salary covered\)\s*$")


def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def offer_key(team: str, give: list[dict], get: list[dict]) -> str:
    """Stable across runs for the same deal: the team, what Gwinnett sends (with its cover) and what it gets."""
    g = "+".join(sorted(slug(p["name"]) + (f"@{round(p['cover'] * 100)}" if p.get("cover") else "") for p in give))
    t = "+".join(sorted(slug(p["name"]) for p in get)) or "nothing"
    return f"{slug(team)}:{g}>{t}"


def _num(v) -> float | None:
    if v in (None, ""):
        return None
    try:
        return round(float(v), 2)
    except ValueError:
        return None


def _offer(source: str, team: str, team_id: str | None, direction: str | None, give: list[dict], get: list[dict],
           row: dict) -> dict:
    """One offer from a finder row (the CSV's column names, the same as `trades.idea_rows`)."""
    lop = row.get("may_look_lopsided")
    return {
        "key": offer_key(team, give, get),
        "source": source,
        "kind": row.get("kind") or ("get" if get else "move"),
        "team": team,
        **({"teamId": team_id} if team_id else {}),
        **({"teamDirection": direction} if direction else {}),
        "give": give,
        "get": get,
        "gwinnettGainM": _num(row.get("gwinnett_gain_compete_m")),
        "partnerGainM": _num(row.get("partner_gain_m")),
        "neutralBalanceM": _num(row.get("neutral_balance_m")),
        "mayLookLopsided": lop if isinstance(lop, bool) else str(lop).lower() == "true",
        "salary2027M": _num(row.get("salary_change_2027_m")),
        "lineupPar2027": _num(row.get("lineup_par_2027")),
        **({"fills2027": row["fills_2027"]} if row.get("fills_2027") else {}),
        **({"partnerTalentRatio": _num(row["partner_talent_ratio"])}
           if row.get("partner_talent_ratio") not in (None, "") else {}),
        "givesCore": [s.strip() for s in str(row.get("gives_core") or "").split(",") if s.strip()],
        "onTradeBlock": str(row.get("on_trade_block")).lower() == "true",
        **({"partnerSaid": row["partner_said"]} if row.get("partner_said") else {}),
        **({"fits2027Budget": _flag(row.get("fits_2027_budget"))}
           if _flag(row.get("fits_2027_budget")) is not None else {}),
    }


def _flag(v) -> bool | None:
    """The finder's `fits_2027_budget` (a bool from a run, "True" / "False" / "" from its CSV): None when not judged."""
    if isinstance(v, bool):
        return v
    t = str(v).strip().lower() if v is not None else ""
    return True if t == "true" else False if t == "false" else None


BASES = {
    "today": "Gwinnett as it stands on FODS: the offseason plan's free agents are not signed yet, so a get that fills "
             "a hole they would fill counts in full (and the free-agent plan then needs one bid fewer)",
    "plan": "Gwinnett after the offseason plan's free-agent signings (the plan Kyle picked)",
}


def _sheet(offers: list[dict], as_of: str, plan: dict | None, note: str, base: str | None = None,
           keep=None, move_names=None) -> dict:
    """`keep`: the names never offered (default: Kyle's two lists, `protect.kept_names`); `move_names`: the players a
    salary move may send (default: `trade-agent.json` `moveNames`)."""
    kept = tuple(P.kept_names() if keep is None else keep)
    offers, dropped = P.screen_offers(offers, kept, P.move_names() if move_names is None else move_names)
    seen: set[str] = set()
    out = []
    for o in offers:
        if o["key"] in seen:
            continue
        seen.add(o["key"])
        out.append(o)
    for i, o in enumerate(out, 1):
        o["priority"] = i
    return {
        "version": VERSION,
        "asOf": as_of,
        "maxAgeDays": MAX_AGE_DAYS,
        "source": "fa-mlb trades (rule scoring)",
        **({"base": BASES.get(base, base)} if base else {}),
        **({"plan": plan} if plan else {}),
        "note": note,
        "keep": sorted(kept),
        **({"leftOff": dropped} if dropped else {}),
        "offers": out,
    }


NOTE = ("The trade finder's fair deals, in the order the trade agent pitches them (docs/BASEBALL-TRADE-AGENT.md). "
        "Written by fa-mlb (mlb/src/fa_mlb/trade_offers.py), never by hand. Nothing here is sent until Kyle approves "
        "that pitch.")


# --- after a finder run --------------------------------------------------------------------------------------------

def from_result(res: dict, run, as_of: str | None = None, base: str | None = None, keep=None,
                move_names=None) -> dict:
    """The sheet from `trades.find`'s result (with `plan` set by the CLI; `base`: "today" or "plan", the roster the
    gets were judged on)."""
    from . import trades as T

    f = res["finder"]
    ids = {t["team"]: t.get("team_id") for t in run.teams}

    def side(ps, ret):
        return [{"name": p.name, **({"fodsId": p.fods.fods_id} if p.fods else {}),
                 **({"cover": ret[id(p)]} if ret.get(id(p)) else {})} for p in ps]

    def rows(ideas, source):
        out = []
        for i, r in zip(ideas, T.idea_rows(ideas, f)):
            t = f.teams[i.partner]
            o = _offer(source, i.partner, ids.get(i.partner), t.direction, side(i.gives, i.retain), side(i.gets, {}), r)
            # A core player Kyle named in `coreAllowed` may be pitched (the agent skips any other core give).
            if o["givesCore"] and all(n in f.rz.core_allowed for n in o["givesCore"]):
                o["allowCore"] = True
            out.append(o)
        return out

    listed = {id(i) for i in res["ideas"]}
    offers = (rows(res["package"]["deals"], "package") + rows(res["ideas"], "idea")
              + rows([i for i in res["all_ideas"] if id(i) not in listed], "alternative") + rows(res["moves"], "move"))
    return _sheet(offers, as_of or date.today().isoformat(), res.get("plan"), NOTE, base, keep, move_names)


# --- from the saved tables -----------------------------------------------------------------------------------------

def _rosters(path: str | Path) -> tuple[dict[str, str], dict[tuple[str, str], str]]:
    """Team ids by name, and FODS player ids by (team, lowercased name) from the rosters read."""
    d = json.loads(Path(path).read_text())
    teams = {t["team"]: t["team_id"] for t in d["teams"]}
    players: dict[tuple[str, str], str] = {}
    dup: set[tuple[str, str]] = set()
    for p in d["players"]:
        k = (p["team"], p["name"].lower())
        if k in players:
            dup.add(k)
        players[k] = p["fods_player_id"]
    for k in dup:  # two namesakes on one team: no id rather than the wrong one
        players.pop(k, None)
    return teams, players


def parse_side(text: str, team: str, ids: dict[tuple[str, str], str]) -> list[dict]:
    """"Jake Cronenworth (50% of salary covered) + Joe Musgrove" → players with FODS ids and covers."""
    if not text or text.strip() == "nothing":
        return []
    out = []
    for part in text.split(" + "):
        m = COVER.match(part.strip())
        name, cover = (m.group(1), int(m.group(2)) / 100) if m else (part.strip(), 0.0)
        fid = ids.get((team, name.lower()))
        out.append({"name": name, **({"fodsId": fid} if fid else {}), **({"cover": cover} if cover else {})})
    return out


def _read(path: Path) -> list[dict]:
    if not path.exists():
        return []
    with path.open(newline="") as fh:
        return list(csv.DictReader(fh))


def from_tables(trades_dir: str | Path, rosters: str | Path, season: int = 2027, variant: str = "rule",
                as_of: str | None = None, keep=None, move_names=None) -> dict:
    """The sheet from the finder's saved tables (`trades-<season>-<variant>-*.csv` and the summary). The tables may be
    older than Kyle's lists: the kept names and the move names are read now, not when the tables were written."""
    d = Path(trades_dir)
    pre = f"trades-{season}-{variant}"
    teams, ids = _rosters(rosters)
    summary_path = d / f"{pre}-summary.json"
    summary = json.loads(summary_path.read_text()) if summary_path.exists() else {}

    def key(r: dict) -> tuple:
        return (r["partner"], r["gwinnett_gives"], r["gwinnett_gets"])

    def rows(name: str, source: str, skip: set[tuple] = frozenset()) -> list[dict]:
        out = []
        for r in _read(d / f"{pre}-{name}.csv"):
            if r.get("kind") not in ("get", "move") or not r.get("partner"):
                continue
            if key(r) in skip:  # tested on the row the offer comes from, never by position (audit B-68)
                continue
            team = r["partner"]
            out.append(_offer(source, team, teams.get(team), r.get("partner_direction") or None,
                              parse_side(r["gwinnett_gives"], GWINNETT, ids), parse_side(r["gwinnett_gets"], team, ids),
                              r))
        return out

    listed = {key(r) for r in _read(d / f"{pre}-ideas.csv")}
    alternatives = rows("all-ideas", "alternative", listed)
    offers = rows("package", "package") + rows("ideas", "idea") + alternatives + rows("moves", "move")
    stamp = as_of or (date.fromtimestamp(summary_path.stat().st_mtime).isoformat() if summary_path.exists()
                      else date.today().isoformat())
    return _sheet(offers, stamp, summary.get("plan"), NOTE, keep=keep, move_names=move_names)


def write(sheet: dict, path: str | Path = OFFERS_PATH) -> Path:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    write_atomic(p, json.dumps(sheet, indent=2) + "\n")
    return p
