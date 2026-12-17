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
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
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


Transport = Callable[[str, dict], tuple[int, bytes]]


def _requests_transport(url: str, headers: dict) -> tuple[int, bytes]:
    import requests

    r = requests.get(url, headers=headers, timeout=90)
    return r.status_code, r.content


def canonical_url(base: str, params: dict | None) -> str:
    if not params:
        return base
    items = sorted((k, str(v)) for k, v in params.items() if v is not None)
    return f"{base}?{urlencode(items, safe='|,:')}"


class HTTPStatusError(RuntimeError):
    """A request that still failed after the retries; `status` is the last answer (-1: no connection)."""

    def __init__(self, url: str, status: int, tries: int):
        super().__init__(f"GET {url} -> {status} after {tries} tries")
        self.url, self.status = url, status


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
    ) -> Fetched:
        """GET base?params. max_age None means a cached copy never expires (closed historical windows);
        pass a timedelta for anything that can still change (today's lineups, the current roster).
        store=False keeps the body out of the cache (and skips the cache read): for bulk pulls whose rows are kept in
        their own files (pitch-level Statcast), so the bytes are not stored twice. The fetch log line is still written,
        with the body's SHA-256."""
        src = check_allowed(source_id, kind, self.policy)
        url = canonical_url(base, params)
        host = urlsplit(url).hostname or ""
        if host not in src.hosts:
            raise ValueError(f"{url} is not on {src.name}'s hosts {src.hosts}")
        body_p, meta_p = self._paths(url) if store else (None, None)
        if store and body_p.exists() and meta_p.exists():
            meta = json.loads(meta_p.read_text())
            fetched_at = datetime.fromisoformat(meta["fetched_at"])
            if max_age is None or self.now() - fetched_at <= max_age:
                body = body_p.read_bytes()
                return Fetched(url, meta["status"], body, fetched_at, True, meta["sha256"], meta["fetch_id"])

        status, body = 0, b""
        for attempt in range(self.max_tries):
            self._wait(host, src.min_interval_s)
            try:
                status, body = self.transport(url, {"User-Agent": USER_AGENT, "Accept": "*/*"})
            except Exception:  # network error: retry with backoff
                status, body = -1, b""
            if status == 200 or (0 < status < 500 and status != 429):
                break
            if attempt < self.max_tries - 1:
                self.sleep(min(60.0, 2.0 * 2**attempt))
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
            raise HTTPStatusError(url, status, self.max_tries)
        if store:
            body_p.write_bytes(body)
            meta_p.write_text(json.dumps(rec))
        return Fetched(url, status, body, fetched_at, False, sha, fetch_id)
