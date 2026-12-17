"""Transactions: the backbone of point-in-time roster state (IL moves, call-ups, options, DFAs, trades).

Three dates on every Stats API transaction, and only one of them is when the world could know:
- `date`: the day the move was announced. This is the knowledge date.
- `effectiveDate`: when it counts. IL placements are often retroactive (July 2025: 56 of the month's MLB IL moves
  carry an effectiveDate 1-3 days before `date`), and some records are edited after the fact.
- `resolutionDate`.
A backtest that keys on effectiveDate sees injuries before they were announced. known_at() therefore uses `date`,
and for history that we did not watch happen it is the conservative end of that day (00:00 ET the next day), with
known_at_source='inferred'. Rows the daily pipeline sees appear get their observed first-seen time instead.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")

MONTHS = {m: i for i, m in enumerate(
    ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october",
     "november", "december"], start=1)}

# kind -> the roster state it leaves the player in (None: no change of state, e.g. a trade only changes team)
STATE_AFTER = {
    "to_mlb": "mlb_active",
    "il_activate": "mlb_active",
    "activate": "mlb_active",
    "il_place": "il",  # il10 / il15 / il60 from il_days
    "il_transfer_60": "il60",
    "other_list": "restricted",
    "rehab": None,  # stays on the IL; flagged as rehabbing (a return is usually 1-3 weeks away)
    "to_minors": "minors",
    "outright": "minors",
    "assigned": "minors",
    "dfa": "dfa",
    "released": "fa",
    "free_agent": "fa",
    "signed": None,  # a signing's level comes from the team it was with (toTeam)
    "team_change": None,
    "ignore": None,
    "other": None,
}


@dataclass(frozen=True)
class Txn:
    txn_id: int
    mlbam_id: int | None
    type_code: str
    kind: str
    il_days: int | None
    from_team_id: int | None
    to_team_id: int | None
    txn_date: date
    effective_date: date | None
    retro_date: date | None
    description: str
    known_at: datetime
    known_at_source: str


def _d(s: str | None) -> date | None:
    return date.fromisoformat(s[:10]) if s else None


def classify(type_code: str, description: str) -> tuple[str, int | None]:
    d = description.lower()
    if "all-stars" in d:
        return "ignore", None  # the All-Star rosters' own activations
    if type_code == "SC":
        m = re.search(r"placed .* on the (\d+)-day injured list", d)
        if m:
            return "il_place", int(m.group(1))
        if re.search(r"transferred .* to the 60-day injured list", d):
            return "il_transfer_60", 60
        m = re.search(r"activated .* from the (\d+)-day injured list", d)
        if m:
            return "il_activate", int(m.group(1))
        if re.search(r"placed .* on the (paternity|bereavement|restricted|suspended|reserve|military)", d):
            return "other_list", None
        if re.search(r"(activated|reinstated)", d):
            return "activate", None
        return "other", None
    if type_code == "ASG":
        return ("rehab", None) if "rehab assignment" in d else ("assigned", None)
    return {
        "CU": ("to_mlb", None),
        "SE": ("to_mlb", None),
        "OPT": ("to_minors", None),
        "OUT": ("outright", None),
        "DES": ("dfa", None),
        "TR": ("team_change", None),
        "CLW": ("team_change", None),
        "REL": ("released", None),
        "DFA": ("free_agent", None),
        "SFA": ("signed", None),
        "SGN": ("signed", None),
    }.get(type_code, ("other", None))


def retro_date(description: str) -> date | None:
    m = re.search(r"retroactive to ([a-z]+) (\d{1,2}), (\d{4})", description.lower())
    if not m or m.group(1) not in MONTHS:
        return None
    return date(int(m.group(3)), MONTHS[m.group(1)], int(m.group(2)))


def inferred_known_at(txn_date: date) -> datetime:
    """The end of the announcement day, Eastern: a decision made any time on that day is assumed not to know it."""
    return datetime.combine(txn_date + timedelta(days=1), time(0, 0), tzinfo=ET)


class Dateless(ValueError):
    """A transaction with neither a date nor an effective date: it cannot be placed in time."""


def parse_all(raws: list[dict], observed_at: datetime | None = None) -> tuple[list[Txn], int]:
    """Every transaction that has a date, and how many were left out for having none: one bad row never aborts a
    whole load (audit R-33)."""
    out, skipped = [], 0
    for raw in raws:
        try:
            out.append(parse(raw, observed_at))
        except Dateless:
            skipped += 1
    return out, skipped


def parse(raw: dict, observed_at: datetime | None = None) -> Txn:
    kind, il_days = classify(raw.get("typeCode", ""), raw.get("description", ""))
    txn_date = _d(raw.get("date")) or _d(raw.get("effectiveDate"))
    if txn_date is None:
        raise Dateless(f"transaction {raw.get('id')} has no date")
    known = observed_at if observed_at is not None else inferred_known_at(txn_date)
    return Txn(
        txn_id=raw["id"],
        mlbam_id=(raw.get("person") or {}).get("id"),
        type_code=raw.get("typeCode", ""),
        kind=kind,
        il_days=il_days,
        from_team_id=(raw.get("fromTeam") or {}).get("id"),
        to_team_id=(raw.get("toTeam") or {}).get("id"),
        txn_date=txn_date,
        effective_date=_d(raw.get("effectiveDate")),
        retro_date=retro_date(raw.get("description", "")),
        description=raw.get("description", ""),
        known_at=known,
        known_at_source="observed" if observed_at is not None else "inferred",
    )


# The 30 MLB clubs' team ids (stable since the Stats API began; Athletics 133 kept its id through the move).
MLB_TEAM_IDS = frozenset({108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 133, 134, 135, 136,
                          137, 138, 139, 140, 141, 142, 143, 144, 145, 146, 147, 158})


def state_after(t: Txn) -> str | None:
    """The roster state a transaction leaves the player in, or None when it changes no state."""
    d = t.description.lower()
    if t.kind == "signed" and "minor league contract" in d:
        return "minors"
    if t.kind == "signed" and t.to_team_id in MLB_TEAM_IDS:
        return "mlb_active"  # a major-league deal puts him on the 40-man; an IL move or option follows if not active
    if t.type_code == "CLW" and t.to_team_id in MLB_TEAM_IDS:
        return "mlb_active"  # claimed onto the 40-man; an option to the minors usually follows within days
    if t.kind in ("assigned", "signed"):
        if t.to_team_id is None or t.to_team_id in MLB_TEAM_IDS:
            return None  # e.g. "assigned to Minnesota Twins" ends a rehab stint; he is still on the IL
        return "minors"
    s = STATE_AFTER.get(t.kind)
    if s == "il":
        return f"il{t.il_days}" if t.il_days else "il"
    return s
