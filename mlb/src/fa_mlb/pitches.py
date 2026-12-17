"""Pitch-level Statcast: the pull of every MLB pitch since 2015 and every Triple-A pitch Savant has (2022 on), and the
season tables the projections read from it.

Kyle's data card (Dec 10 2026), "Pitch-level history too, private": a one-time pull over a few nights, then daily,
kept private, accepting that it is bulk in MLBAM's wording and that an IP block is the risk (docs/DECISIONS.md,
`policy.json` `savant_pitch_level`). So the pull is built to be gentle and to stop rather than push:

- one day per request, only days the season's schedule says had games (one schedule request per level and season);
- one request at a time through `PoliteClient` (its pause, retries on 429 / 5xx, the fetch log with each body's
  SHA-256); the CSV itself is not cached (`store=False`): the rows are kept once, as Parquet;
- a refusal (403, or 429 after the client's backoff) stops the whole run; three failed days in a row stop it too;
- resumable: `manifest.jsonl` records every attempt, a day is done once its file is written from a closed day (more
  than 3 days old, when Savant's corrections have settled), and a run picks up where the last one stopped;
- one run at a time (a lock file), and a run can be bounded by a clock time (`--until 07:00`), minutes or requests.

Two places (Kyle's card, Dec 16 2026: "Pull it from the cloud instead"): the pull writes day files to a working
folder on the session's own disk, and `pack` folds them into the store, the project's private files, one file per
level and season, so a session that ends loses at most the days since the last pack:

  work: data/mlb/pitches (gitignored; FA_MLB_PITCHES moves it)
    level=MLB/season=2025/2025-06-14.parquet   one day's pitches as Savant gave them (types fixed, see TYPES); the
                                               file's metadata carries the fetch id, URL, time and the CSV's SHA-256
    manifest.jsonl                             one line per attempt
  store: /mnt/project-files/mlb-pitches (FA_MLB_PITCH_STORE moves it; never in git)
    level=MLB/season=2025/pitches.parquet      the season's pitches, every packed day, ordered by game and pitch
    manifest.jsonl                             the attempts whose days are in the store (a new session starts from it)
    derived/pitcher_season.parquet             per pitcher, level and season: plate-appearance results, swing and
                                               miss, zone and chase, batted balls, quality of contact, velocity
    derived/pitch_type_season.parquet          per pitcher, level, season and pitch type: shape and results
    derived/batter_season.parquet              per batter, level and season: the same counts from the hitter's side

Point in time: a pitch is known the next morning (Savant posts overnight): `known_at` = the day after the game, 9 AM
Eastern, inferred. A season table is known the morning after its last game; a projection for season T reads only
seasons before T.
"""

from __future__ import annotations

import io
import json
import os
import shutil
import time
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Callable, Iterable

import pyarrow as pa
import pyarrow.csv as pacsv
import pyarrow.parquet as pq

from . import savant, statsapi
from .http import HTTPStatusError, PoliteClient, data_dir
from .sql import lit, lit_in, lit_list


@dataclass(frozen=True)
class Level:
    name: str
    sport_id: int
    first_season: int
    schedule_types: tuple[str, ...]  # the Stats API's game types
    savant_types: tuple[str, ...]  # Savant's season types (R regular season, PO postseason)


LEVELS: dict[str, Level] = {
    # Statcast's first season is 2015 (some 2015 pitches lack tracking; the rows are still there).
    "MLB": Level("MLB", 1, 2015, ("R", "F", "D", "L", "W"), ("R", "PO")),
    # Triple-A: the Pacific Coast League's parks and Charlotte in 2022, every park since 2023 (Savant's minors search).
    "AAA": Level("AAA", 11, 2022, ("R",), ("R",)),
}

ROW_CAP = 25_000  # Savant's search answers at most this many rows; a day is about 4,500, so a cap is an error
CLOSED_AFTER = timedelta(days=3)  # a day this old is settled: pulled once more if it was first pulled while open
STOP_AFTER_FAILURES = 3
LOCK_STALE = timedelta(hours=12)

TEXT = {
    "pitch_type", "player_name", "events", "description", "des", "game_type", "stand", "p_throws", "home_team",
    "away_team", "type", "bb_type", "inning_topbot", "pitch_name", "if_fielding_alignment", "of_fielding_alignment",
    "spin_dir", "spin_rate_deprecated", "break_angle_deprecated", "break_length_deprecated", "tfs_deprecated",
    "tfs_zulu_deprecated", "umpire", "sv_id",
}
INTS = {
    "batter", "pitcher", "game_pk", "game_year", "zone", "hit_location", "balls", "strikes", "on_3b", "on_2b", "on_1b",
    "outs_when_up", "inning", "hit_distance_sc", "launch_angle", "release_spin_rate", "spin_axis",
    "fielder_2", "fielder_3", "fielder_4", "fielder_5", "fielder_6", "fielder_7", "fielder_8", "fielder_9",
    "woba_denom", "babip_value", "iso_value", "launch_speed_angle", "at_bat_number", "pitch_number",
    "home_score", "away_score", "bat_score", "fld_score", "post_away_score", "post_home_score", "post_bat_score",
    "post_fld_score", "home_score_diff", "bat_score_diff", "age_pit_legacy", "age_bat_legacy", "age_pit", "age_bat",
    "n_thruorder_pitcher", "n_priorpa_thisgame_player_at_bat", "pitcher_days_since_prev_game",
    "batter_days_since_prev_game", "pitcher_days_until_next_game", "batter_days_until_next_game",
}
FLOATS = {
    "release_speed", "release_pos_x", "release_pos_z", "release_pos_y", "pfx_x", "pfx_z", "plate_x", "plate_z",
    "hc_x", "hc_y", "vx0", "vy0", "vz0", "ax", "ay", "az", "sz_top", "sz_bot", "launch_speed", "effective_speed",
    "release_extension", "estimated_ba_using_speedangle", "estimated_woba_using_speedangle", "woba_value",
    "delta_home_win_exp", "delta_run_exp", "bat_speed", "swing_length", "miss_distance",
    "estimated_slg_using_speedangle", "delta_pitcher_run_exp", "hyper_speed", "home_win_exp", "bat_win_exp",
    "api_break_z_with_gravity", "api_break_x_arm", "api_break_x_batter_in", "arm_angle", "attack_angle",
    "attack_direction", "swing_path_tilt", "intercept_ball_minus_batter_pos_x_inches",
    "intercept_ball_minus_batter_pos_y_inches",
}
TYPES: dict[str, pa.DataType] = {
    **{c: pa.string() for c in TEXT}, **{c: pa.int64() for c in INTS}, **{c: pa.float64() for c in FLOATS},
    "game_date": pa.date32(),
}


class PullStopped(RuntimeError):
    """The site refused (403 / 429 after backoff) or kept failing: the run stops instead of pushing on."""


def root_dir() -> Path:
    env = os.environ.get("FA_MLB_PITCHES")
    return Path(env) if env else data_dir() / "pitches"


def store_dir() -> Path:
    env = os.environ.get("FA_MLB_PITCH_STORE")
    return Path(env) if env else Path("/mnt/project-files/mlb-pitches")


def day_path(root: Path, level: str, day: date) -> Path:
    return root / f"level={level}" / f"season={day.year}" / f"{day.isoformat()}.parquet"


# ── parsing ──────────────────────────────────────────────────────────────────────────────────────────────────


def looks_like_csv(body: bytes) -> bool:
    head = body.lstrip(b"\xef\xbb\xbf")[:40]
    return head.startswith(b'"pitch_type"') or head.startswith(b"pitch_type")


def parse_csv(body: bytes) -> pa.Table:
    """Savant's CSV with fixed column types, so every day's file has the same schema whatever was blank that day.
    A column Savant adds later keeps its inferred type (a blank one becomes float64)."""
    body = body.lstrip(b"\xef\xbb\xbf")
    first, _, rest = body.partition(b"\n")
    names = pacsv.read_csv(io.BytesIO(first + b"\n")).column_names
    if not rest.strip():  # the header alone: Savant has no pitches for the day
        return pa.table({c: pa.array([], type=TYPES.get(c, pa.float64())) for c in names})
    t = pacsv.read_csv(
        io.BytesIO(body),
        convert_options=pacsv.ConvertOptions(column_types={c: TYPES[c] for c in names if c in TYPES},
                                             strings_can_be_null=True),
    )
    cols = []
    for name, col in zip(t.column_names, t.columns):
        if pa.types.is_null(col.type):
            col = col.cast(pa.float64())
        cols.append(col)
    return pa.table(cols, names=t.column_names)


def write_day(path: Path, table: pa.Table, meta: dict) -> int:
    """Write atomically (a .tmp beside it, then rename), the fetch's facts in the file's metadata."""
    path.parent.mkdir(parents=True, exist_ok=True)
    md = dict(table.schema.metadata or {})
    md[b"fa_mlb"] = json.dumps(meta).encode()
    tmp = path.with_suffix(".parquet.tmp")
    pq.write_table(table.replace_schema_metadata(md), tmp, compression="zstd")
    os.replace(tmp, path)
    return path.stat().st_size


# ── manifest ─────────────────────────────────────────────────────────────────────────────────────────────────


class Manifest:
    """manifest.jsonl: one line per attempt. The latest line for a (level, day) is its state."""

    def __init__(self, root: Path):
        self.path = root / "manifest.jsonl"
        self.latest: dict[tuple[str, str], dict] = {}
        self.attempts: dict[tuple[str, str], int] = {}
        if self.path.exists():
            for line in self.path.read_text().splitlines():
                if line.strip():
                    self._take(json.loads(line))

    def _take(self, rec: dict) -> None:
        k = (rec["level"], rec["day"])
        self.latest[k] = rec
        self.attempts[k] = self.attempts.get(k, 0) + 1

    def add(self, rec: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.path.open("a") as f:
            f.write(json.dumps(rec) + "\n")
        self._take(rec)

    def done(self, level: str, day: date) -> bool:
        rec = self.latest.get((level, day.isoformat()))
        if not rec or not rec.get("closed"):
            return False
        if rec["status"] == "ok":
            return True
        # A closed day with no rows twice is a day Savant has nothing for (an untracked Triple-A park in 2022).
        return rec["status"] == "empty" and self.attempts.get((level, day.isoformat()), 0) >= 2


# ── what to pull ─────────────────────────────────────────────────────────────────────────────────────────────

PLAYED_PREFIXES = ("Final", "Game Over", "Completed Early", "Suspended")


def played(detail: str | None) -> bool:
    """A game with pitches on that date: finished, called early, or suspended part-way (its pitches so far count)."""
    return bool(detail) and detail.startswith(PLAYED_PREFIXES)


def game_days(schedule: list[dict], today: date) -> dict[date, set[int]]:
    """Days with at least one played game (before today), with the games played that day."""
    out: dict[date, set[int]] = {}
    for g in schedule:
        d = date.fromisoformat(g["date"])
        if d < today and played(g.get("detail")):
            out.setdefault(d, set()).add(g["game_pk"])
    return out


def seasons_for(level: Level, seasons: Iterable[int] | None, today: date) -> list[int]:
    last = today.year if today >= date(today.year, 3, 1) else today.year - 1
    allowed = range(level.first_season, last + 1)
    return sorted((s for s in (seasons or allowed) if s in allowed), reverse=True)


def plan(client: PoliteClient, manifest: Manifest, levels: list[str], seasons: Iterable[int] | None,
         today: date) -> list[tuple[str, date, set[int]]]:
    """The days still to pull, newest season first (the most useful data arrives first), MLB before Triple-A."""
    todo: list[tuple[int, int, date, str, set[int]]] = []
    for name in levels:
        lv = LEVELS[name]
        for s in seasons_for(lv, seasons, today):
            sched = statsapi.season_schedule(client, lv.sport_id, s, lv.schedule_types)
            for d, games in game_days(sched, today).items():
                if not manifest.done(name, d):
                    todo.append((-s, list(LEVELS).index(name), d, name, games))
    todo.sort(key=lambda t: (t[0], t[1], t[2]))
    return [(name, d, games) for _, _, d, name, games in todo]


# ── the pull ─────────────────────────────────────────────────────────────────────────────────────────────────


class Lock:
    """One pull at a time: a lock file with the holder's pid and start time. A lock older than 12 hours, or one whose
    process is gone on this machine (a cloud session that restarted), is stale."""

    def __init__(self, root: Path, now: Callable[[], datetime]):
        self.path = root / "pull.lock"
        self.now = now

    def __enter__(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if self.path.exists():
            held = json.loads(self.path.read_text() or "{}")
            since = datetime.fromisoformat(held.get("since", "1970-01-01T00:00:00+00:00"))
            if self.now() - since < LOCK_STALE and _alive(held.get("pid")):
                raise PullStopped(f"another pull holds {self.path} (pid {held.get('pid')}, since {since:%Y-%m-%d %H:%M} "
                                  "UTC)")
        self.path.write_text(json.dumps({"pid": os.getpid(), "since": self.now().isoformat()}))
        return self

    def __exit__(self, *exc):
        self.path.unlink(missing_ok=True)


def _alive(pid) -> bool:
    """Whether a process with this pid runs here; True when that can't be told."""
    if not isinstance(pid, int) or pid <= 0:
        return True
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except OSError:
        return True
    return True


def deadline_from(until: str | None, minutes: float | None, start: datetime) -> datetime | None:
    """`until` is a local clock time (HH:MM, the next one after start); `minutes` a span. The earlier one wins."""
    cands = []
    if until:
        hh, mm = (int(x) for x in until.split(":"))
        local = start.astimezone()
        t = local.replace(hour=hh, minute=mm, second=0, microsecond=0)
        if t <= local:
            t += timedelta(days=1)
        cands.append(t.astimezone(timezone.utc))
    if minutes is not None:
        cands.append(start + timedelta(minutes=minutes))
    return min(cands) if cands else None


def pull_day(client: PoliteClient, root: Path, level: str, day: date, games: set[int], today: date) -> dict:
    lv = LEVELS[level]
    t0 = time.monotonic()
    f = savant.pitch_level_csv(client, level, day, lv.savant_types, store=False)
    rec = {"level": level, "day": day.isoformat(), "fetched_at": f.fetched_at.isoformat(), "fetch_id": f.fetch_id,
           "sha256": f.sha256, "bytes": len(f.body), "seconds": round(time.monotonic() - t0, 1),
           "closed": day <= today - CLOSED_AFTER, "games_scheduled": len(games)}
    if not looks_like_csv(f.body):
        return {**rec, "status": "bad_body", "rows": 0}
    try:
        table = parse_csv(f.body)
    except pa.ArrowInvalid as e:  # a cut-off body: counted as a failed day and asked again by the next run
        return {**rec, "status": "bad_body", "rows": 0, "error": str(e)[:200]}
    rows = table.num_rows
    if rows >= ROW_CAP:
        return {**rec, "status": "capped", "rows": rows}
    if rows == 0:
        return {**rec, "status": "empty", "rows": 0, "games": 0}
    got = set(table.column("game_pk").to_pylist())
    size = write_day(day_path(root, level, day), table,
                     {"fetch_id": f.fetch_id, "url": f.url, "fetched_at": f.fetched_at.isoformat(),
                      "sha256": f.sha256, "known_at": known_at(day).isoformat(), "known_at_source": "inferred"})
    return {**rec, "status": "ok", "rows": rows, "games": len(got), "missing_games": sorted(games - got)[:20],
            "file_bytes": size}


def known_at(day: date) -> datetime:
    """The morning after the game, 9 AM Eastern (13:00 UTC in summer; close enough in March and November)."""
    return datetime(day.year, day.month, day.day, 13, tzinfo=timezone.utc) + timedelta(days=1)


def pull(client: PoliteClient, root: Path | None = None, levels: list[str] | None = None,
         seasons: Iterable[int] | None = None, deadline: datetime | None = None, max_requests: int | None = None,
         today: date | None = None, log: Callable[[str], None] = print, store: Path | None = None,
         pack_every: timedelta = timedelta(minutes=30)) -> dict:
    """Pull the days still missing. With a store, the run first learns the days the store already keeps (from this
    run's earlier packs or another run's), packs into the store every `pack_every` and once at the end."""
    root = root or root_dir()
    today = today or date.today()
    levels = levels or list(LEVELS)
    if store is not None:
        seed_manifest(root, store)
    man = Manifest(root)
    out = {"requests": 0, "ok": 0, "rows": 0, "empty": 0, "failed": 0, "stopped": None}
    last_pack = client.now()
    with Lock(root, client.now):
        try:
            _pull_days(client, root, man, levels, seasons, deadline, max_requests, today, log, out, store,
                       pack_every, last_pack)
        finally:
            if store is not None and out["ok"]:
                packed = pack(root, store, log=log)
                out["packed_days"] = sum(p["days"] for p in packed)
    return out


def _pull_days(client, root, man, levels, seasons, deadline, max_requests, today, log, out, store, pack_every,
               last_pack) -> None:
    todo = plan(client, man, levels, seasons, today)
    out["pending_at_start"] = len(todo)
    log(f"{len(todo)} days to pull ({', '.join(levels)})")
    fails = 0
    for level, day, games in todo:
        if store is not None and client.now() - last_pack >= pack_every:
            pack(root, store, log=log)
            last_pack = client.now()
        if deadline and client.now() >= deadline:
            out["stopped"] = "deadline"
            break
        if max_requests is not None and out["requests"] >= max_requests:
            out["stopped"] = "max_requests"
            break
        out["requests"] += 1
        try:
            rec = pull_day(client, root, level, day, games, today)
        except HTTPStatusError as e:
            rec = {"level": level, "day": day.isoformat(), "status": "failed", "http": e.status,
                   "fetched_at": client.now().isoformat(), "closed": day <= today - CLOSED_AFTER}
            man.add(rec)
            out["failed"] += 1
            if e.status in (403, 429):
                out["stopped"] = f"refused ({e.status})"
                log(f"{level} {day}: Savant answered {e.status}; stopping the run (try again tomorrow)")
                break
            fails += 1
            log(f"{level} {day}: failed ({e.status})")
            if fails >= STOP_AFTER_FAILURES:
                out["stopped"] = f"{fails} failures in a row"
                break
            continue
        man.add(rec)
        if rec["status"] == "ok":
            fails = 0
            out["ok"] += 1
            out["rows"] += rec["rows"]
            miss = f", {len(rec['missing_games'])} scheduled games absent" if rec["missing_games"] else ""
            log(f"{level} {day}: {rec['rows']} pitches, {rec['games']} games ({rec['seconds']}s){miss}")
        elif rec["status"] == "empty":
            out["empty"] += 1
            log(f"{level} {day}: no pitches on Savant")
        else:
            fails += 1
            out["failed"] += 1
            log(f"{level} {day}: {rec['status']}")
            if fails >= STOP_AFTER_FAILURES:
                out["stopped"] = f"{fails} failures in a row"
                break
    else:
        out["stopped"] = "done"


# ── the store ────────────────────────────────────────────────────────────────────────────────────────────────


def seed_manifest(work: Path, store: Path) -> int:
    """The working folder learns the days the store already keeps, packed by this run or by another one sharing the
    store (a new session copies the store's manifest; an old folder gets the closed ok days it is missing)."""
    w, st = work / "manifest.jsonl", store / "manifest.jsonl"
    if not st.exists():
        return 0
    if not w.exists():
        w.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(st, w)
        return len(Manifest(work).latest)
    man, new = Manifest(work), []
    for line in st.read_text().splitlines():
        if not line.strip():
            continue
        rec = json.loads(line)
        if rec.get("status") == "ok" and rec.get("closed") and not man.done(rec["level"], date.fromisoformat(rec["day"])):
            new.append(line)
            man._take(rec)
    if new:
        with w.open("a") as f:
            f.write("\n".join(new) + "\n")
    return len(new)


def _season_dirs(root: Path):
    for d in sorted(root.glob("level=*/season=*")):
        yield d.parent.name.split("=", 1)[1], int(d.name.split("=", 1)[1]), d


class StoreLock:
    """Two pulls may share one store (each with its own working folder and seasons): packing takes this lock so the
    store's manifest is never rewritten by both at once. Waits up to 5 minutes; a lock older than 15 minutes is stale."""

    def __init__(self, store: Path, sleep: Callable[[float], None] = time.sleep):
        self.path = store / "pack.lock"
        self.sleep = sleep

    def __enter__(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        for _ in range(300):
            try:
                fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                os.write(fd, str(os.getpid()).encode())
                os.close(fd)
                return self
            except FileExistsError:
                try:
                    if time.time() - self.path.stat().st_mtime > 900:
                        self.path.unlink(missing_ok=True)
                        continue
                except FileNotFoundError:
                    continue
                self.sleep(1.0)
        raise PullStopped(f"the store is locked by another pack ({self.path})")

    def __exit__(self, *exc):
        self.path.unlink(missing_ok=True)


def pack(work: Path, store: Path, log: Callable[[str], None] = print) -> list[dict]:
    """Fold the working folder's day files into the store's season files, then add the packed days' manifest lines
    to the store's manifest and remove the packed day files. A day pulled again replaces its rows. Each season file is
    written beside its target and renamed over it, so a reader never sees half a file."""
    with StoreLock(store):
        return _pack(work, store, log)


PACKING = "_packing.tmp"  # the merged file while a season is packed: not a .parquet, so no glob takes it for a day


def day_files(d: Path) -> list[Path]:
    """The day files of one season folder; names that start with "_" are working files, never days."""
    return sorted(p for p in d.glob("*.parquet") if not p.name.startswith("_"))


def _pack(work: Path, store: Path, log: Callable[[str], None]) -> list[dict]:
    import duckdb

    done = []
    for level, season, d in _season_dirs(work):
        # A pack that stopped half way leaves its merged file behind; it is never a day file (audit R-09).
        for left in (d / PACKING, d / "_packing.parquet"):
            left.unlink(missing_ok=True)
        days = day_files(d)
        if not days:
            continue
        target = store / f"level={level}" / f"season={season}" / "pitches.parquet"
        target.parent.mkdir(parents=True, exist_ok=True)
        new_days = [p.stem for p in days]
        files = [p.as_posix() for p in days]
        local = d / PACKING
        con = duckdb.connect()
        if target.exists():
            files = [target.as_posix(), *files]
        q = (f"SELECT * EXCLUDE (filename) FROM read_parquet({lit_list(files)}, union_by_name = true, filename = true) "
             f"WHERE filename <> {lit(target)} OR CAST(game_date AS VARCHAR) NOT IN ({lit_in(new_days)}) "
             "ORDER BY game_date, game_pk, at_bat_number, pitch_number")
        con.execute(f"COPY ({q}) TO {lit(local)} (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE 250000)")
        rows = con.execute(f"SELECT count(*) FROM read_parquet({lit(local)})").fetchone()[0]
        con.close()
        tmp = target.with_suffix(".parquet.tmp")
        shutil.copyfile(local, tmp)
        os.replace(tmp, target)
        local.unlink()
        for p in days:
            p.unlink()
        done.append({"level": level, "season": season, "days": len(days), "rows": rows,
                     "mb": round(target.stat().st_size / 1e6, 1)})
        log(f"packed {level} {season}: +{len(days)} days, {rows:,} pitches, {done[-1]['mb']} MB in the store")
        # After each season, so a stop during a later season leaves this one's days on record.
        _sync_manifest(work, store, {(level, x) for x in new_days})
    _sync_manifest(work, store, set())
    return done


def _sync_manifest(work: Path, store: Path, packed_keys: set[tuple[str, str]]) -> None:
    """The store's manifest gets the working manifest's lines it lacks, except a day's 'ok' line before that day is
    in the store (so a new session never takes a day for kept that is not)."""
    w, st = work / "manifest.jsonl", store / "manifest.jsonl"
    if not w.exists():
        return
    have = set(st.read_text().splitlines()) if st.exists() else set()
    kept = {(r["level"], r["day"]) for r in map(json.loads, filter(None, have)) if r.get("status") == "ok"}
    kept |= packed_keys
    add = []
    for line in w.read_text().splitlines():
        if not line.strip() or line in have:
            continue
        r = json.loads(line)
        if r.get("status") != "ok" or (r["level"], r["day"]) in kept:
            add.append(line)
    if add:
        st.parent.mkdir(parents=True, exist_ok=True)
        tmp = st.with_suffix(".jsonl.tmp")
        tmp.write_text("".join(x + "\n" for x in [*(st.read_text().splitlines() if st.exists() else []), *add]
                               if x.strip()))
        os.replace(tmp, st)


# ── status ───────────────────────────────────────────────────────────────────────────────────────────────────


def status(client: PoliteClient, root: Path | None = None, today: date | None = None) -> list[dict]:
    """Per level and season: days with games, days done, pitches and bytes stored. Reads schedules (cached)."""
    root = root or root_dir()
    today = today or date.today()
    man = Manifest(root)
    rows = []
    secs = [r.get("seconds") for r in man.latest.values() if r.get("seconds")]
    per_req = (sum(secs) / len(secs)) if secs else 10.0
    for name, lv in LEVELS.items():
        for s in sorted(seasons_for(lv, None, today)):
            days = game_days(statsapi.season_schedule(client, lv.sport_id, s, lv.schedule_types), today)
            done = [d for d in days if man.done(name, d)]
            recs = [man.latest.get((name, d.isoformat())) for d in done]
            rows.append({"level": name, "season": s, "days": len(days), "done": len(done),
                         "pitches": sum(r.get("rows", 0) for r in recs if r),
                         "mb": round(sum(r.get("file_bytes", 0) for r in recs if r) / 1e6, 1)})
    pending = sum(r["days"] - r["done"] for r in rows)
    rows.append({"level": "all", "pending": pending, "hours_left": round(pending * (per_req + 1) / 3600, 1),
                 "seconds_per_request": round(per_req, 1)})
    return rows


# ── derived season tables ────────────────────────────────────────────────────────────────────────────────────

NOT_A_PITCH = "('automatic_ball', 'automatic_strike')"
SWING = ("('swinging_strike', 'swinging_strike_blocked', 'foul', 'foul_tip', 'hit_into_play', 'foul_bunt', "
         "'missed_bunt', 'bunt_foul_tip', 'foul_pitchout', 'swinging_pitchout', 'hit_into_play_no_out', "
         "'hit_into_play_score')")
WHIFF = "('swinging_strike', 'swinging_strike_blocked', 'missed_bunt', 'swinging_pitchout')"
HITS = "('single', 'double', 'triple', 'home_run')"
NOT_PA = "('truncated_pa')"
FASTBALLS = "('FF', 'SI')"


def _src(root: Path) -> str:
    return (f"read_parquet({lit(root / 'level=*' / 'season=*' / '[!_]*.parquet')}, hive_partitioning = true, "
            "union_by_name = true)")


def _counts(role: str) -> str:
    """Aggregates shared by the pitcher and batter tables; `role` is the id column grouped on."""
    return f"""
      {role} AS mlbam_id, level, CAST(season AS INTEGER) AS season,
      count(*) FILTER (WHERE is_pitch) AS pitches,
      count(*) FILTER (WHERE is_pa) AS pa,
      count(*) FILTER (WHERE events IN ('strikeout', 'strikeout_double_play')) AS k,
      count(*) FILTER (WHERE events = 'walk') AS bb,
      count(*) FILTER (WHERE events = 'intent_walk') AS ibb,
      count(*) FILTER (WHERE events = 'hit_by_pitch') AS hbp,
      count(*) FILTER (WHERE events IN {HITS}) AS h,
      count(*) FILTER (WHERE events = 'home_run') AS hr,
      count(*) FILTER (WHERE is_pitch AND description IN {SWING}) AS swings,
      count(*) FILTER (WHERE is_pitch AND description IN {WHIFF}) AS whiffs,
      count(*) FILTER (WHERE is_pitch AND description = 'called_strike') AS called_strikes,
      count(*) FILTER (WHERE is_pitch AND zone BETWEEN 1 AND 9) AS zone_pitches,
      count(*) FILTER (WHERE is_pitch AND zone BETWEEN 11 AND 14) AS out_pitches,
      count(*) FILTER (WHERE is_pitch AND zone BETWEEN 11 AND 14 AND description IN {SWING}) AS chases,
      count(*) FILTER (WHERE is_pitch AND zone BETWEEN 1 AND 9 AND description IN {SWING}) AS zone_swings,
      count(*) FILTER (WHERE is_pitch AND zone BETWEEN 1 AND 9 AND description IN {WHIFF}) AS zone_whiffs,
      count(*) FILTER (WHERE is_pitch AND pitch_number = 1) AS first_pitches,
      count(*) FILTER (WHERE is_pitch AND pitch_number = 1 AND (type IN ('S', 'X'))) AS first_strikes,
      count(*) FILTER (WHERE type = 'X') AS bip,
      count(*) FILTER (WHERE type = 'X' AND bb_type = 'ground_ball') AS gb,
      count(*) FILTER (WHERE type = 'X' AND bb_type = 'line_drive') AS ld,
      count(*) FILTER (WHERE type = 'X' AND bb_type = 'fly_ball') AS fb,
      count(*) FILTER (WHERE type = 'X' AND bb_type = 'popup') AS pu,
      count(*) FILTER (WHERE type = 'X' AND launch_speed IS NOT NULL) AS bbe,
      count(*) FILTER (WHERE type = 'X' AND launch_speed >= 95) AS hard_hit,
      count(*) FILTER (WHERE type = 'X' AND launch_speed_angle = 6) AS barrels,
      sum(launch_speed) FILTER (WHERE type = 'X') AS ev_sum,
      sum(estimated_woba_using_speedangle) FILTER (WHERE type = 'X' AND estimated_woba_using_speedangle IS NOT NULL)
        AS xwoba_con_sum,
      count(*) FILTER (WHERE type = 'X' AND estimated_woba_using_speedangle IS NOT NULL) AS xwoba_con_n,
      sum(woba_value) FILTER (WHERE is_pa) AS woba_sum,
      sum(woba_denom) FILTER (WHERE is_pa) AS woba_denom,
      sum(delta_run_exp) FILTER (WHERE is_pitch) AS run_exp,
      count(DISTINCT game_pk) AS games,
      max(game_date) AS last_game"""


def build(root: Path | None = None, out: Path | None = None) -> dict[str, Path]:
    """The season tables from every stored day: one DuckDB pass each, a few seconds a season."""
    import duckdb

    root = root or root_dir()
    out = out or root / "derived"
    out.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect()
    con.execute(f"""CREATE VIEW p AS SELECT *,
        coalesce(description, '') NOT IN {NOT_A_PITCH} AND coalesce(pitch_type, '') NOT IN ('IN', 'PO', 'AB', 'AS')
          AS is_pitch,
        events IS NOT NULL AND events NOT IN {NOT_PA} AS is_pa
      FROM {_src(root)}""")
    paths = {}
    con.execute(f"""CREATE TABLE pitcher_season AS SELECT {_counts('pitcher')},
        count(*) FILTER (WHERE is_pitch AND pitch_type IN {FASTBALLS}) AS fastballs,
        avg(release_speed) FILTER (WHERE is_pitch AND pitch_type IN {FASTBALLS}) AS fb_velo,
        avg(pfx_z) FILTER (WHERE is_pitch AND pitch_type = 'FF') * 12 AS ff_ivb_in,
        avg(release_extension) FILTER (WHERE is_pitch) AS extension,
        max(p_throws) AS throws,
        count(*) FILTER (WHERE is_pitch AND inning = 1 AND outs_when_up = 0 AND at_bat_number <= 2) AS first_inning_starts
      FROM p GROUP BY ALL""")
    con.execute(f"""CREATE TABLE batter_season AS SELECT {_counts('batter')},
        avg(bat_speed) FILTER (WHERE bat_speed IS NOT NULL) AS bat_speed,
        max(stand) AS bats
      FROM p GROUP BY ALL""")
    con.execute(f"""CREATE TABLE pitch_type_season AS SELECT
        pitcher AS mlbam_id, level, CAST(season AS INTEGER) AS season, pitch_type,
        count(*) AS n,
        avg(release_speed) AS velo, avg(release_spin_rate) AS spin, avg(pfx_x) * 12 AS hmov_in,
        avg(pfx_z) * 12 AS ivb_in, avg(release_extension) AS extension, avg(arm_angle) AS arm_angle,
        count(*) FILTER (WHERE description IN {SWING}) AS swings,
        count(*) FILTER (WHERE description IN {WHIFF}) AS whiffs,
        count(*) FILTER (WHERE description = 'called_strike') AS called_strikes,
        sum(delta_run_exp) AS run_exp
      FROM p WHERE is_pitch AND pitch_type IS NOT NULL GROUP BY ALL""")
    for t in ("pitcher_season", "batter_season", "pitch_type_season"):
        p = out / f"{t}.parquet"
        con.execute(f"COPY (SELECT * FROM {t} ORDER BY season, level, mlbam_id) TO {lit(p)} "
                    "(FORMAT parquet, COMPRESSION zstd)")
        paths[t] = p
    return paths


def load_pitcher_season(path: Path | None = None) -> dict[tuple[int, str, int], dict]:
    """{(season, level, mlbam_id): row} from derived/pitcher_season.parquet."""
    p = path or root_dir() / "derived" / "pitcher_season.parquet"
    t = pq.read_table(p).to_pylist()
    return {(r["season"], r["level"], r["mlbam_id"]): r for r in t}


def load_batter_season(path: Path | None = None) -> dict[tuple[int, str, int], dict]:
    """{(season, level, mlbam_id): row} from derived/batter_season.parquet (the hitter rates' features)."""
    p = path or root_dir() / "derived" / "batter_season.parquet"
    t = pq.read_table(p).to_pylist()
    return {(r["season"], r["level"], r["mlbam_id"]): r for r in t}


# ── verify ───────────────────────────────────────────────────────────────────────────────────────────────────


def verify(client: PoliteClient, level: str, season: int, root: Path | None = None) -> dict:
    """Stored pitches per pitcher against Savant's own season summary for the same search (one summary request,
    allowed kind), and the season's played games against the games stored."""
    import duckdb

    root = root or root_dir()
    lv = LEVELS[level]
    src = f"read_parquet({lit(root / f'level={level}' / f'season={season}' / '[!_]*.parquet')})"
    con = duckdb.connect()
    # Savant's summary counts every row but the pitch clock's automatic balls and strikes (checked on 2026: exact for
    # all 869 MLB pitchers once those are left out).
    ours = dict(con.execute(f"SELECT pitcher, count(*) FROM {src} WHERE coalesce("
                            f"description, '') NOT IN {NOT_A_PITCH} GROUP BY 1").fetchall())
    games = {g for (g,) in con.execute(f"SELECT DISTINCT game_pk FROM {src}").fetchall()}
    # A pitch stored twice (a pack that read its own leftover, audit R-09) shows as a repeated key.
    dup = con.execute(f"SELECT count(*) FROM (SELECT game_pk, at_bat_number, pitch_number FROM {src} "
                      "GROUP BY ALL HAVING count(*) > 1)").fetchall()[0][0]
    first, last = date(season, 2, 15), date(season, 11, 30)
    summ = savant.summary(client, level, "pitcher", first, last, game_types=lv.savant_types)
    theirs = {int(r["player_id"]): int(float(r.get("pitches") or 0)) for r in summ if r.get("player_id")}
    diff = {pid: (ours.get(pid, 0), n) for pid, n in theirs.items() if ours.get(pid, 0) != n}
    sched = statsapi.season_schedule(client, lv.sport_id, season, lv.schedule_types)
    played_games = {g["game_pk"] for g in sched if played(g.get("detail")) and not g["detail"].startswith("Suspended")}
    return {"level": level, "season": season, "pitches_ours": sum(ours.values()), "pitches_savant": sum(theirs.values()),
            "pitchers": len(theirs), "pitchers_differing": len(diff),
            "differing_sample": dict(list(sorted(diff.items(), key=lambda kv: -abs(kv[1][0] - kv[1][1])))[:10]),
            "games_played": len(played_games), "games_stored": len(games & played_games),
            "games_missing": len(played_games - games), "duplicate_keys": dup}
