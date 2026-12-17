"""The one way the model reads the web: an honest client name, a pause between requests per host, a disk cache, a
log line for every fetch, and the policy gate in sources.py before any request leaves.

Reads are idempotent, so transient failures (429, 5xx, a dropped connection) are retried a few times with backoff.
Nothing here ever writes to a site.
"""

from __future__ import annotations

import hashlib
import json
import os
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Callable
from urllib.parse import urlencode, urlsplit

from .sources import check_allowed

USER_AGENT = "fa-mlb/0.1 (personal fantasy research; non-commercial)"


def data_dir() -> Path:
    env = os.environ.get("FA_MLB_DATA")
    if env:
        return Path(env)
    return Path(__file__).resolve().parents[3] / "data" / "mlb"


@dataclass
class Fetched:
    url: str
    status: int
    body: bytes
    fetched_at: datetime
    from_cache: bool
    sha256: str
    fetch_id: str

    def json(self):
        return json.loads(self.body)

    def text(self) -> str:
        return self.body.decode("utf-8-sig")


# A transport answers (status, body) or (status, body, response headers); the headers carry Retry-After.
Transport = Callable[[str, dict], tuple]

RETRY_AFTER_CAP_S = 120.0
SETTLE_DAYS = 3


def _requests_transport(url: str, headers: dict) -> tuple[int, bytes, dict]:
    import requests

    r = requests.get(url, headers=headers, timeout=90)
    return r.status_code, r.content, dict(r.headers)


def window(end: date, open_age: timedelta = timedelta(hours=6), today: date | None = None) -> dict:
    """The cache arguments for a body about a window that ends on `end` (a season, a day, a date range): while the
    window is open or settling (through `end` + 3 days, late scoring changes) a copy is good for `open_age`; after
    that it is kept forever, but only a copy fetched after the settle period counts as final. A copy fetched earlier
    (mid-season, or on the day itself) is refetched once and then kept (audit B-16). Use as `client.get(..., **window(end))`."""
    final = end + timedelta(days=SETTLE_DAYS + 1)
    still_open = (today or date.today()) < final
    return {"max_age": open_age if still_open else None,
            "final_after": datetime(final.year, final.month, final.day, tzinfo=timezone.utc)}


def write_atomic(path: Path, data: bytes | str) -> None:
    """Write to a temporary name beside the file and rename it into place, so a reader never sees half a file."""
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    if isinstance(data, str):
        tmp.write_text(data)
    else:
        tmp.write_bytes(data)
    os.replace(tmp, path)


@contextmanager
def atomic_open(path: Path, newline: str | None = ""):
    """Open a text file for writing under a temporary name; it takes the real name only when the block ends without an
    error, so a run that stops half way leaves the old file whole (audit R-32)."""
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        with tmp.open("w", newline=newline) as f:
            yield f
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def _retry_after(headers: dict) -> float | None:
    """The server's Retry-After in seconds (the seconds form only), or None."""
    for k, v in (headers or {}).items():
        if str(k).lower() == "retry-after":
            try:
                return max(0.0, float(v))
            except (TypeError, ValueError):
                return None
    return None


def canonical_url(base: str, params: dict | None) -> str:
    if not params:
        return base
    items = sorted((k, str(v)) for k, v in params.items() if v is not None)
    return f"{base}?{urlencode(items, safe='|,:')}"


class HTTPStatusError(RuntimeError):
    """A request that still failed after the retries; `status` is the last answer (-1: no connection)."""

    def __init__(self, url: str, status: int, tries: int):
        super().__init__(f"GET {url} -> {status} after {tries} tries")
        self.url, self.status, self.tries = url, status, tries


class PoliteClient:
    def __init__(
        self,
        root: Path | None = None,
        transport: Transport | None = None,
        sleep: Callable[[float], None] = time.sleep,
        now: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
        policy: dict[str, str] | None = None,
        max_tries: int = 4,
    ):
        self.root = root or data_dir()
        self.cache = self.root / "cache"
        self.cache.mkdir(parents=True, exist_ok=True)
        self.log_path = self.root / "raw" / "fetch_log.jsonl"
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        self.transport = transport or _requests_transport
        self.sleep = sleep
        self.now = now
        self.policy = policy
        self.max_tries = max_tries
        self._last: dict[str, float] = {}

    def _paths(self, url: str) -> tuple[Path, Path]:
        h = hashlib.sha256(url.encode()).hexdigest()
        d = self.cache / h[:2]
        d.mkdir(exist_ok=True)
        return d / f"{h}.body", d / f"{h}.meta.json"

    def _wait(self, host: str, interval: float) -> None:
        last = self._last.get(host)
        if last is not None:
            gap = time.monotonic() - last
            if gap < interval:
                self.sleep(interval - gap)
        self._last[host] = time.monotonic()

    def get(
        self,
        source_id: str,
        kind: str,
        base: str,
        params: dict | None = None,
        max_age: timedelta | None = None,
        store: bool = True,
        final_after: datetime | None = None,
    ) -> Fetched:
        """GET base?params. max_age None means a cached copy never expires (closed historical windows);
        pass a timedelta for anything that can still change (today's lineups, the current roster).
        store=False keeps the body out of the cache (and skips the cache read): for bulk pulls whose rows are kept in
        their own files (pitch-level Statcast), so the bytes are not stored twice. The fetch log line is still written,
        with the body's SHA-256.
        final_after (with max_age None): a stored copy counts as final only when it was fetched at or after this
        moment; an earlier copy was taken while the window could still change and is fetched again once (`window`)."""
        src = check_allowed(source_id, kind, self.policy)
        url = canonical_url(base, params)
        host = urlsplit(url).hostname or ""
        if host not in src.hosts:
            raise ValueError(f"{url} is not on {src.name}'s hosts {src.hosts}")
        body_p, meta_p = self._paths(url) if store else (None, None)
        if store and body_p.exists() and meta_p.exists():
            try:
                meta = json.loads(meta_p.read_text())
                fetched_at = datetime.fromisoformat(meta["fetched_at"])
                cached = (meta["status"], meta["sha256"], meta["fetch_id"])
            except (ValueError, KeyError, TypeError):  # a torn or hand-damaged meta file is a cache miss
                cached = None
            if cached is not None:
                if fetched_at.tzinfo is None:
                    fetched_at = fetched_at.replace(tzinfo=timezone.utc)
                if max_age is None:
                    fresh = final_after is None or fetched_at >= final_after
                else:
                    fresh = self.now() - fetched_at <= max_age
                if fresh:
                    body = body_p.read_bytes()
                    return Fetched(url, cached[0], body, fetched_at, True, cached[1], cached[2])

        status, body, tries = 0, b"", 0
        for attempt in range(self.max_tries):
            self._wait(host, src.min_interval_s)
            tries = attempt + 1
            headers: dict = {}
            try:
                res = self.transport(url, {"User-Agent": USER_AGENT, "Accept": "*/*"})
                status, body = res[0], res[1]
                headers = res[2] if len(res) > 2 else {}
            except Exception:  # network error: retry with backoff
                status, body = -1, b""
            if status == 200 or (0 < status < 500 and status != 429):
                break
            if attempt < self.max_tries - 1:
                backoff = min(60.0, 2.0 * 2**attempt)
                asked = _retry_after(headers)
                self.sleep(backoff if asked is None else min(RETRY_AFTER_CAP_S, max(backoff, asked)))
        fetched_at = self.now()
        sha = hashlib.sha256(body).hexdigest()
        fetch_id = str(uuid.uuid4())
        rec = {
            "fetch_id": fetch_id,
            "source_id": source_id,
            "kind": kind,
            "url": url,
            "fetched_at": fetched_at.isoformat(),
            "status": status,
            "bytes": len(body),
            "sha256": sha,
        }
        with self.log_path.open("a") as f:
            f.write(json.dumps(rec) + "\n")
        if status != 200:
            raise HTTPStatusError(url, status, tries)
        if store:
            write_atomic(body_p, body)
            write_atomic(meta_p, json.dumps(rec))
        return Fetched(url, status, body, fetched_at, False, sha, fetch_id)
