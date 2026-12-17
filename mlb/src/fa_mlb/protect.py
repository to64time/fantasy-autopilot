"""Who Gwinnett never offers, by name: one reading for the trade finder, its tables and the trade agent's offer sheet.

The names are Kyle's: `leagues/baseball/offseason-2027.json` `trades.realism.keep` (his card of Dec 16 2026, "Hold for
now", on DL Hall) and `leagues/baseball/deadline-2027.json` `core.named`. The TypeScript trade agent reads the same two
lists (`@fa/planner/mlb-trade-agent` `parseTradeProtections`) and matches a name the same way (`@fa/core`
`matchesProtected`): case, accents, punctuation and a suffix (Jr., III) set aside; the same last name with the same
first name or its initial is the same player; a listed last name alone covers everyone with it.

Salary moves (a contract sent away for nothing back) go on the offer sheet only for players Kyle named in
`leagues/baseball/trade-agent.json` `moveNames`: the finder picks them by negative surplus, which is how a front-line
starter on a large contract reads (the audit's B-63), so they stay a table for Kyle to read until he names one.

Standard library only, no model: every function here is pure but the three small file readers.
"""

from __future__ import annotations

import json
import re
import unicodedata
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
BASEBALL = REPO / "leagues" / "baseball"
SUFFIXES = {"jr", "sr", "ii", "iii", "iv", "v"}


def name_words(name: str) -> list[str]:
    """ "Jaren Jackson Jr." → ["jaren", "jackson"]: lower case, no accents, no punctuation, no suffix."""
    s = "".join(c for c in unicodedata.normalize("NFD", str(name)) if not unicodedata.combining(c)).lower()
    s = re.sub(r"['’‘`]", "", s)
    words = [w for w in re.sub(r"[^a-z0-9]+", " ", s).split(" ") if w]
    while len(words) > 1 and words[-1] in SUFFIXES:
        words.pop()
    return words


def matches(name: str, entry: str) -> bool:
    """Whether `name` is the player a list entry names."""
    n, e = name_words(name), name_words(entry)
    if not n or not e:
        return False
    if n == e:
        return True
    if n[-1] != e[-1]:
        return False
    if len(e) == 1 or len(n) == 1:
        return True
    a, b = n[0], e[0]
    return a == b or (len(a) == 1 and b.startswith(a)) or (len(b) == 1 and a.startswith(b))


def is_protected(name: str, names) -> bool:
    return any(matches(name, e) for e in names)


def protected_in(names, protected) -> str | None:
    """The first of `names` that is protected, as written."""
    return next((n for n in names if is_protected(n, protected)), None)


def _json(path: Path) -> dict:
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return {}


def deadline_named(path: str | Path | None = None) -> tuple[str, ...]:
    """`deadline-2027.json` `core.named`: the core Kyle named for the deadline plan (empty when the file is absent)."""
    d = _json(Path(path) if path else BASEBALL / "deadline-2027.json")
    return tuple(str(n) for n in d.get("core", {}).get("named", []))


def kept_names(inputs: dict | None = None, named: tuple[str, ...] | None = None) -> tuple[str, ...]:
    """Every name never offered: the offseason plan's `keep`, then the deadline plan's named core, each once."""
    if inputs is None:
        inputs = _json(BASEBALL / "offseason-2027.json")
    keep = [str(n) for n in inputs.get("trades", {}).get("realism", {}).get("keep", [])]
    out: list[str] = []
    for n in keep + list(deadline_named() if named is None else named):
        if not is_protected(n, out):
            out.append(n)
    return tuple(out)


def move_names(path: str | Path | None = None) -> tuple[str, ...]:
    """`trade-agent.json` `moveNames`: the only players a salary move may send (Kyle's word; empty by default)."""
    d = _json(Path(path) if path else BASEBALL / "trade-agent.json")
    return tuple(str(n) for n in d.get("moveNames", []))


def screen_offers(offers: list[dict], kept, moves_for=()) -> tuple[list[dict], list[dict]]:
    """The offers that may go on the sheet, and those left off with why: an offer giving a kept player, and a salary
    move (nothing back) giving anyone not named for a move. Works on the sheet's own dicts (`give`: [{"name": ...}])."""
    ok, dropped = [], []
    for o in offers:
        gives = [p["name"] for p in o.get("give", [])]
        hit = protected_in(gives, kept)
        if hit:
            dropped.append({"key": o.get("key"), "why": f"{hit} is kept (never offered until Kyle says)"})
            continue
        if o.get("kind") == "move" or not o.get("get"):
            unnamed = next((n for n in gives if not is_protected(n, moves_for)), None)
            if unnamed:
                dropped.append({"key": o.get("key"), "why": f"a salary move, and {unnamed} is not named for one"})
                continue
        ok.append(o)
    return ok, dropped
