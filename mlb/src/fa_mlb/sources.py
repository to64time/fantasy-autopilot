"""Every data source the model may touch, with its terms as checked, and the policy that gates automated use.

Rule (CLAUDE.md hard rule 5): data sources must be free and their terms checked. A source whose terms forbid
automated access is listed with `automated="forbidden"` and the HTTP client refuses it, so nothing in the pipeline
can call it by accident. Bulk use of MLBAM data is gated by `policy.json` (Kyle's decision, not a default).
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

Automated = Literal["allowed", "limited", "forbidden"]


@dataclass(frozen=True)
class Source:
    id: str
    name: str
    hosts: tuple[str, ...]
    terms_url: str
    terms_quote: str
    checked: str  # date the terms were read
    automated: Automated
    cost: str = "free"
    latency: str = ""
    notes: str = ""
    # per-host minimum seconds between requests (politeness); the client enforces the largest that applies
    min_interval_s: float = 1.0
    kinds: tuple[str, ...] = field(default_factory=tuple)  # request kinds a caller may ask for (policy-gated)


SOURCES: dict[str, Source] = {
    s.id: s
    for s in [
        Source(
            id="mlb_statsapi",
            name="MLB Stats API (statsapi.mlb.com)",
            hosts=("statsapi.mlb.com",),
            terms_url="https://gdx.mlb.com/components/copyright.txt",
            terms_quote=(
                "Only individual, non-commercial, non-bulk use of the Materials is permitted and any other use of "
                "the Materials is prohibited without prior written authorization from MLBAM."
            ),
            checked="2026-12-08",
            automated="limited",
            latency="live (seconds): schedule, lineups, transactions, rosters by date, game feeds, season and "
            "date-range summaries for MLB and every minor level",
            notes="Personal, non-commercial use only; summaries and daily pulls are small. A multi-season "
            "game-by-game backfill is bulk by this wording: kind 'backfill' is gated by policy.json.",
            min_interval_s=1.0,
            kinds=("summary", "daily", "backfill"),
        ),
        Source(
            id="savant",
            name="Baseball Savant (Statcast, MLB and Triple-A)",
            hosts=("baseballsavant.mlb.com",),
            terms_url="https://gdx.mlb.com/components/copyright.txt",
            terms_quote="Same MLBAM notice: individual, non-commercial, non-bulk use only.",
            checked="2026-12-08",
            automated="limited",
            latency="next morning for MLB and Triple-A pitch data; leaderboards daily",
            notes="Per-player summaries (group_by=name) are a handful of requests per window. Pitch-level CSVs "
            "(about 4,000 rows a day per level) are bulk over history: kind 'pitch_level' is gated by policy.json.",
            min_interval_s=3.0,
            kinds=("summary", "pitch_level"),
        ),
        Source(
            id="chadwick_register",
            name="Chadwick Bureau person register",
            hosts=("raw.githubusercontent.com",),
            terms_url="https://github.com/chadwickbureau/register",
            terms_quote="Open Data Commons Attribution License (ODC-By) 1.0.",
            checked="2026-12-08",
            automated="allowed",
            latency="updated about weekly",
            notes="MLBAM, FanGraphs, Baseball Reference (MLB and minors), Retrosheet, NPB ids; no fantasy platforms.",
            min_interval_s=0.5,
            kinds=("file",),
        ),
        Source(
            id="sfbb_idmap",
            name="Smart Fantasy Baseball player ID map",
            hosts=("www.smartfantasybaseball.com",),
            terms_url="https://www.smartfantasybaseball.com/tools/",
            terms_quote="No license or terms stated; offered as a free CSV 'useful for joining information from "
            "different sources'.",
            checked="2026-12-08",
            automated="limited",
            latency="updated by hand every few weeks",
            notes="Adds Yahoo, ESPN, Fantrax, CBS, NFBC, Ottoneu, Rotowire ids. Mostly MLB players and top prospects. "
            "One download a day at most.",
            min_interval_s=5.0,
            kinds=("file",),
        ),
        Source(
            id="fantrax_ids",
            name="Fantrax MLB player id list",
            hosts=("www.fantrax.com",),
            terms_url="https://www.fantrax.com/terms",
            terms_quote="Not yet read for this endpoint: a public player-id list in Fantrax's own API (fxea), no "
            "sign-in. Read the terms before the daily pipeline calls it.",
            checked="2026-12-08",
            automated="limited",
            latency="live",
            notes="fantraxId, name, team, position, and for some players rotowireId / sportRadarId / statsIncId. "
            "Never MLBAM. League pages stay with the TypeScript Fantrax connector (Browserless, hard rule 7).",
            min_interval_s=5.0,
            kinds=("file",),
        ),
        Source(
            id="lahman",
            name="Lahman Baseball Database (via the TypeScript reader, pnpm mlb:history)",
            hosts=("raw.githubusercontent.com",),
            terms_url="https://sabr.org/lahman-database/",
            terms_quote="Creative Commons Attribution-ShareAlike 3.0.",
            checked="2026-12-08",
            automated="allowed",
            latency="yearly (2026 season expected about Jan-Feb 2027)",
            notes="Season lines 1871-2025 for long-horizon aging curves.",
            kinds=("file",),
        ),
        Source(
            id="open_meteo",
            name="Open-Meteo weather (forecast and history)",
            hosts=("api.open-meteo.com", "archive-api.open-meteo.com"),
            terms_url="https://open-meteo.com/en/terms",
            terms_quote="Free for non-commercial use, under 10,000 calls a day, attribution (CC BY 4.0).",
            checked="2026-12-08",
            automated="allowed",
            latency="hourly forecasts; history next day",
            min_interval_s=0.5,
            kinds=("daily",),
        ),
        Source(
            id="fangraphs",
            name="FanGraphs (projections, RosterResource depth charts, The Board)",
            hosts=("www.fangraphs.com", "blogs.fangraphs.com"),
            terms_url="https://www.fangraphs.com/about/terms-of-service",
            terms_quote=(
                "§17: 'You agree not to access the Service by any means other than through the interface that is "
                "provided'; §11: no reproduction 'for any commercial purposes'."
            ),
            checked="2026-12-08",
            automated="forbidden",
            notes="Read only through the site itself (Kyle's browser, or an export he makes). Its API also answers "
            "403 to scripts. Snapshots he saves go in through `fa-mlb import projections`.",
        ),
        Source(
            id="baseball_reference",
            name="Baseball Reference / Stathead",
            hosts=("www.baseball-reference.com",),
            terms_url="https://www.sports-reference.com/data_use.html",
            terms_quote="No 'automated means to access or use the Site, including scripts, bots, scrapers' without "
            "express written permission.",
            checked="2026-12-08",
            automated="forbidden",
            notes="Redundant with the Stats API and Lahman; its ids come from the Chadwick register.",
        ),
    ]
}


class PolicyError(RuntimeError):
    """A request the source's terms or Kyle's policy does not allow."""


DEFAULT_POLICY = {
    # Kyle's card (Dec 8 2026), "Pull MLB's free data in bulk for your personal model?". He answered Dec 10 2026
    # ("Pitch-level history too, private"): policy.json allows both. These defaults stay "ask" so that a checkout
    # without policy.json runs nothing bulk.
    "mlb_backfill": "ask",
    "savant_pitch_level": "ask",
}


def load_policy(path: Path | None = None) -> dict[str, str]:
    p = path or Path(__file__).resolve().parents[2] / "policy.json"
    policy = dict(DEFAULT_POLICY)
    if p.exists():
        policy.update({k: v for k, v in json.loads(p.read_text()).items() if not k.startswith("_")})
    return policy


def check_allowed(source_id: str, kind: str, policy: dict[str, str] | None = None) -> Source:
    """Raise PolicyError unless this source may be called for this kind of request."""
    src = SOURCES.get(source_id)
    if src is None:
        raise PolicyError(f"unknown source {source_id!r}: add it to SOURCES with its terms first")
    if src.automated == "forbidden":
        raise PolicyError(f"{src.name}: its terms forbid automated access ({src.terms_quote})")
    if src.kinds and kind not in src.kinds:
        raise PolicyError(f"{src.name}: request kind {kind!r} is not one of {src.kinds}")
    pol = policy if policy is not None else load_policy()
    gate = {("mlb_statsapi", "backfill"): "mlb_backfill", ("savant", "pitch_level"): "savant_pitch_level"}.get(
        (source_id, kind)
    )
    if gate and pol.get(gate) != "allowed":
        raise PolicyError(
            f"{src.name}: {kind!r} is bulk under MLBAM's notice and waits for Kyle's word (policy.json {gate})"
        )
    return src
