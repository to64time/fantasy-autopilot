/**
 * ESPN's G League history (league `nba-development`), pulled once from Kyle's PC for the pre-registered study in
 * docs/GLEAGUE-RATING.md. Kyle, Dec 6 2026: "ESPN, pulled once from your PC"; ESPN's endpoints are grey under Disney's
 * terms, which he accepted for this personal use (docs/NBA-DATA-SOURCES.md → ESPN G League history). ESPN refuses cloud
 * containers, and no Trigger.dev or GitHub runner ever calls it (hard rule 7): this runs on his PC only.
 *   pnpm gleague:history [--from 2017] [--to 2026] [--out fixtures/ingest/nba/gleague-espn-player-seasons.csv]
 *                        [--cache data/raw/gleague-espn] [--gap-ms 1100] [--no-keep-awake]
 * Seasons are ESPN's end years (2017 = 2016-17). The path, probed from the PC (tools/lib/gleague-espn.ts has what ESPN
 * lacks): (1) each season's month scoreboards, October to April, list the games; (2) each final regular-season or
 * Showcase Cup game's box score (`summary?event=`) gives every player's line, summed into player seasons (preseason and
 * playoffs left out); (3) one league athlete record per player gives date of birth and height.
 * Rules: one request at a time and at least `--gap-ms` (never under 1,000 ms) between the starts of two requests; no
 * cookies or sign-in; every answer (200 or 404) is cached gzip in `--cache` (gitignored), so a rerun resumes where the
 * last one stopped and asks ESPN nothing it already answered; a 403 or 429 stops the run at once (exit 3) and nothing
 * more is asked. Only `nba-development` URLs are read: no NBA outcome data, nothing fitted. Writes the CSV and a json
 * beside it (when, the CSV's sha256, the counts per season, the raw answers' manifest hash); `progress.json` and
 * `pull.log` in the cache folder say how far it is. On Windows it keeps the PC awake while it runs
 * (SetThreadExecutionState through a PowerShell child that ends with this process). A second copy started while one runs
 * stops at once (exit 4, `pull.lock` in the cache folder), so ESPN never gets two requests a second.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  type AthleteBio,
  INCLUDED_SEASON_TYPES,
  type PlayerSeason,
  type ScoreboardEvent,
  addToSeasons,
  parseAthleteBio,
  parseBoxScore,
  parseScoreboard,
  playerSeasonsCsv,
  seasonLabel,
  seasonMonths,
} from "./lib/gleague-espn";

const { values } = parseArgs({
  options: {
    from: { type: "string", default: "2017" },
    to: { type: "string", default: "2026" },
    out: { type: "string", default: "fixtures/ingest/nba/gleague-espn-player-seasons.csv" },
    cache: { type: "string", default: "data/raw/gleague-espn" },
    "gap-ms": { type: "string", default: "1100" },
    "no-keep-awake": { type: "boolean", default: false },
  },
});
const from = Number(values.from);
const to = Number(values.to);
const gapMs = Number(values["gap-ms"]);
if (!(Number.isInteger(from) && Number.isInteger(to) && from >= 2002 && to >= from && to - from < 15)) throw new Error(`--from ${values.from} --to ${values.to}: ESPN end years, at most 15 seasons`);
if (!(Number.isFinite(gapMs) && gapMs >= 1000)) throw new Error(`--gap-ms ${values["gap-ms"]}: at least 1000 (one request a second at most)`);
const cacheDir = values.cache;
const outCsv = values.out;
const outJson = outCsv.replace(/\.csv$/, "") + ".json";

const SITE = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba-development";
const CORE = "https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba-development";
// A plain client name; no personal contact goes out (CLAUDE.md). No cookies: Node's fetch keeps none.
const UA = "fantasy-autopilot-gleague-history/1.0 (personal research)";

mkdirSync(cacheDir, { recursive: true });
const logFile = join(cacheDir, "pull.log");
const progressFile = join(cacheDir, "progress.json");
const log = (msg: string): void => {
  console.log(msg);
  appendFileSync(logFile, `${new Date().toISOString()} ${msg}\n`);
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const pacific = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" }).format(d);

/** A 403 or 429 from ESPN: stop at once, ask nothing more. */
class StopError extends Error {}

// ---- keep the PC awake (Windows only) ----
function keepAwake(): () => void {
  if (process.platform !== "win32" || values["no-keep-awake"]) return () => {};
  // ES_CONTINUOUS | ES_SYSTEM_REQUIRED = 0x80000001 = 2147483649; held while this process lives, released when the child ends.
  const ps = [
    "$sig = '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint esFlags);'",
    "$k = Add-Type -MemberDefinition $sig -Name Power -Namespace FaGleagueKeepAwake -PassThru",
    "[void]$k::SetThreadExecutionState([uint32]2147483649)",
    `while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 20 }`,
  ].join("\n");
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")], { stdio: "ignore", windowsHide: true });
  child.on("error", (e) => log(`keep-awake could not start (${e.message}); the PC may sleep`));
  log("keep-awake: on (Windows will not go to sleep while this runs; the screen may still turn off)");
  return () => {
    if (child.exitCode === null) child.kill();
  };
}

// ---- the one HTTP client: serial, paced, cached ----
interface Envelope {
  url: string;
  status: number;
  fetched_at: string;
  body_sha256: string;
  body: string;
}
const stats = { network: 0, cached: 0, lastStart: 0, firstFetch: "", lastFetch: "", networkMs: 0 };
const manifest = new Map<string, string>();
const startedAt = new Date();

function noteFetched(env: Envelope): void {
  if (!stats.firstFetch || env.fetched_at < stats.firstFetch) stats.firstFetch = env.fetched_at;
  if (!stats.lastFetch || env.fetched_at > stats.lastFetch) stats.lastFetch = env.fetched_at;
}

async function get(kind: string, key: string, url: string): Promise<{ status: number; body: unknown }> {
  if (!url.includes("/nba-development")) throw new Error(`${url}: only nba-development is read here`);
  const file = join(cacheDir, kind, `${key}.json.gz`);
  if (existsSync(file)) {
    try {
      const env = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")) as Envelope;
      stats.cached++;
      manifest.set(`${kind}/${key}`, `${env.status} ${env.body_sha256}`);
      noteFetched(env);
      return { status: env.status, body: JSON.parse(env.body) };
    } catch {
      log(`${file}: unreadable cache file, asking ESPN again`);
    }
  }
  const waits = [10_000, 30_000, 90_000];
  for (let attempt = 0; ; attempt++) {
    const wait = stats.lastStart + gapMs - Date.now();
    if (wait > 0) await sleep(wait);
    stats.lastStart = Date.now();
    stats.network++;
    let status: number;
    let text: string;
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(60_000) });
      status = res.status;
      if (status === 403 || status === 429) {
        const head = (await res.text().catch(() => "")).slice(0, 200);
        throw new StopError(`ESPN answered HTTP ${status} on ${url}${res.headers.get("retry-after") ? ` (Retry-After: ${res.headers.get("retry-after")})` : ""}: ${head}`);
      }
      text = await res.text();
    } catch (e) {
      if (e instanceof StopError) throw e;
      if (attempt >= waits.length) throw new Error(`${url}: ${(e as Error).message} (${attempt + 1} tries)`);
      log(`${url}: ${(e as Error).message}; trying again in ${waits[attempt]! / 1000} s`);
      await sleep(waits[attempt]!);
      continue;
    } finally {
      stats.networkMs += Date.now() - stats.lastStart;
    }
    if (status >= 500 && attempt < waits.length) {
      log(`${url}: HTTP ${status}; trying again in ${waits[attempt]! / 1000} s`);
      await sleep(waits[attempt]!);
      continue;
    }
    if (status !== 200 && status !== 404) throw new Error(`${url}: HTTP ${status} ${text.slice(0, 200)}`);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      if (attempt < waits.length) {
        log(`${url}: HTTP ${status} but not JSON; trying again in ${waits[attempt]! / 1000} s`);
        await sleep(waits[attempt]!);
        continue;
      }
      throw new Error(`${url}: HTTP ${status} answered something that is not JSON: ${text.slice(0, 200)}`);
    }
    const env: Envelope = { url, status, fetched_at: new Date().toISOString(), body_sha256: sha256(text), body: text };
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, gzipSync(JSON.stringify(env)));
    renameSync(tmp, file);
    manifest.set(`${kind}/${key}`, `${status} ${env.body_sha256}`);
    noteFetched(env);
    return { status, body };
  }
}

let phase = "start";
let phaseDone = 0;
let phaseTotal = 0;
let lastProgress = 0;
function progress(force = false): void {
  if (!force && stats.network - lastProgress < 10) return;
  lastProgress = stats.network;
  const perRequest = stats.network ? (Date.now() - startedAt.getTime()) / stats.network : gapMs;
  const left = Math.max(0, phaseTotal - phaseDone);
  const doc = {
    phase,
    phase_done: phaseDone,
    phase_total: phaseTotal,
    network_requests: stats.network,
    cache_hits: stats.cached,
    started_at: startedAt.toISOString(),
    updated_at: new Date().toISOString(),
    phase_eta_minutes: Math.round((left * Math.max(perRequest, gapMs)) / 60_000),
  };
  writeFileSync(progressFile, `${JSON.stringify(doc, null, 2)}\n`);
}

interface SeasonCount {
  months: number;
  events_listed: number;
  events_by_type: Record<string, number>;
  final_included: number;
  not_final: number;
  box_scores: number;
  box_scores_missing: number;
  box_scores_empty: number;
}

async function main(): Promise<void> {
  log(`G League history from ESPN: seasons ${seasonLabel(from)} to ${seasonLabel(to)}, at least ${gapMs} ms between requests, cache ${cacheDir}`);
  const count = new Map<number, SeasonCount>();
  for (let y = from; y <= to; y++) count.set(y, { months: 0, events_listed: 0, events_by_type: {}, final_included: 0, not_final: 0, box_scores: 0, box_scores_missing: 0, box_scores_empty: 0 });

  // 1. The games: each season's month scoreboards.
  const events = new Map<string, ScoreboardEvent>();
  const months = Array.from({ length: to - from + 1 }, (_, i) => seasonMonths(from + i)).flat();
  phase = "scoreboards";
  phaseDone = 0;
  phaseTotal = months.length;
  for (const ym of months) {
    const { status, body } = await get("scoreboard", ym, `${SITE}/scoreboard?dates=${ym}&limit=1000`);
    const evs = status === 200 ? parseScoreboard(body) : [];
    if (evs.length >= 1000) throw new Error(`scoreboard ${ym}: ${evs.length} games, the request's limit; some may be cut off`);
    for (const e of evs) events.set(e.id, e);
    phaseDone++;
    progress();
  }
  for (let y = from; y <= to; y++) count.get(y)!.months = seasonMonths(y).length;
  for (const e of events.values()) {
    const c = count.get(e.seasonYear);
    if (!c) continue;
    c.events_listed++;
    c.events_by_type[e.seasonType] = (c.events_by_type[e.seasonType] ?? 0) + 1;
    if (!(e.seasonType in INCLUDED_SEASON_TYPES)) continue;
    if (e.completed) c.final_included++;
    else c.not_final++;
  }
  const included = [...events.values()]
    .filter((e) => count.has(e.seasonYear) && e.seasonType in INCLUDED_SEASON_TYPES && e.completed)
    .sort((a, b) => a.date.localeCompare(b.date) || Number(a.id) - Number(b.id));
  for (const [y, c] of count) log(`${seasonLabel(y)}: ${c.events_listed} games listed, ${c.final_included} final regular-season / Showcase Cup games to read`);

  // 2. The box scores.
  const seasons = new Map<string, PlayerSeason>();
  const unidentified: { season: string; event: string; team: string; name: string; min: number; pts: number }[] = [];
  let typeMismatch = 0;
  phase = "box scores";
  phaseDone = 0;
  phaseTotal = included.length;
  progress(true);
  for (const e of included) {
    const c = count.get(e.seasonYear)!;
    const { status, body } = await get("summary", e.id, `${SITE}/summary?event=${e.id}`);
    phaseDone++;
    if (status === 404) {
      c.box_scores_missing++;
    } else {
      const box = parseBoxScore(body);
      if (box.seasonYear !== e.seasonYear || box.seasonType !== e.seasonType) {
        typeMismatch++;
        log(`game ${e.id}: scoreboard says ${e.seasonYear}/${e.seasonType}, box score ${box.seasonYear}/${box.seasonType}; the scoreboard's is kept`);
        box.seasonYear = e.seasonYear;
        box.seasonType = e.seasonType;
      }
      for (const u of box.unidentified) {
        unidentified.push({ season: seasonLabel(e.seasonYear), event: e.id, ...u });
        log(`game ${e.id}: ${u.team} ${u.name || "(no name)"} played (${u.min} min, ${u.pts} pts) without an ESPN id; left out`);
      }
      if (box.lines.length === 0) c.box_scores_empty++;
      else {
        c.box_scores++;
        addToSeasons(seasons, box);
      }
    }
    if (phaseDone % 250 === 0) log(`box scores: ${phaseDone} of ${included.length} (${stats.network} asked of ESPN, ${stats.cached} from the cache)`);
    progress();
  }

  // 3. One athlete record per player: date of birth and height.
  const ids = [...new Set([...seasons.values()].map((p) => p.athleteId))].sort((a, b) => Number(a) - Number(b));
  const bios = new Map<string, AthleteBio>();
  const noRecord: string[] = [];
  phase = "athletes";
  phaseDone = 0;
  phaseTotal = ids.length;
  progress(true);
  log(`athletes: ${ids.length} players`);
  for (const id of ids) {
    const { status, body } = await get("athlete", id, `${CORE}/athletes/${id}?lang=en&region=us`);
    phaseDone++;
    if (status === 404) noRecord.push(id);
    else bios.set(id, parseAthleteBio(body));
    if (phaseDone % 250 === 0) log(`athletes: ${phaseDone} of ${ids.length}`);
    progress();
  }

  // 4. The CSV and the json beside it.
  const csv = playerSeasonsCsv(seasons.values(), bios);
  mkdirSync(dirname(outCsv), { recursive: true });
  writeFileSync(outCsv, csv);
  const noDob = new Set(ids.filter((id) => !bios.get(id)?.dateOfBirth));
  const bySeason = [...count].map(([y, c]) => {
    const rows = [...seasons.values()].filter((p) => p.seasonYear === y);
    return {
      season: seasonLabel(y),
      season_year: y,
      rows: rows.length,
      rows_10_plus_games: rows.filter((p) => p.games >= 10).length,
      rows_without_date_of_birth: rows.filter((p) => noDob.has(p.athleteId)).length,
      ...c,
    };
  });
  const manifestText = [...manifest].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k} ${v}`).join("\n");
  const generatedAt = new Date();
  const summary = {
    what: "ESPN G League (nba-development) player seasons for the study in docs/GLEAGUE-RATING.md: regular season plus Showcase Cup, summed from box scores",
    source: "ESPN site and core APIs, league nba-development; grey under the Disney Terms of Use, accepted by Kyle for his personal use (Dec 6 2026)",
    pulled_by: "tools/gleague-history-pull.ts (pnpm gleague:history) on Kyle's PC",
    generated_at: generatedAt.toISOString(),
    generated_at_pacific: pacific(generatedAt),
    espn_answers_fetched_between: [stats.firstFetch, stats.lastFetch],
    csv: outCsv.split(/[\\/]/).pop(),
    csv_sha256: sha256(csv),
    csv_bytes: Buffer.byteLength(csv),
    rows: seasons.size,
    players: ids.length,
    players_without_date_of_birth: noDob.size,
    players_without_espn_record: noRecord.length,
    seasons_without_games: bySeason.filter((s) => s.final_included === 0).map((s) => s.season),
    seasons: bySeason,
    season_types_included: INCLUDED_SEASON_TYPES,
    season_types_left_out: "1 preseason, 3 postseason, 4 offseason",
    game_counted_when: "didNotPlay is not true and the row has minutes above 0 or any other cell not zero (ESPN lists some benched players with \"--\" minutes and zeros)",
    appearances_without_espn_id: unidentified,
    minutes: "the box score's whole minutes, summed",
    box_score_season_mismatches: typeMismatch,
    athlete_ids: "ESPN's one athlete id per person: the same id answers under leagues/nba (checked Dec 6 2026: 4585610 Kenneth Lofton Jr., 4065673 Tony Bradley)",
    endpoints: {
      scoreboard: `${SITE}/scoreboard?dates=YYYYMM&limit=1000 (October to April of each season)`,
      box_score: `${SITE}/summary?event=ID`,
      athlete: `${CORE}/athletes/ID`,
    },
    requests: { pacing_ms: gapMs, asked_of_espn_this_run: stats.network, read_from_cache_this_run: stats.cached, answers_used: manifest.size },
    raw_answers_manifest_sha256: sha256(manifestText),
    raw_answers_cache: `${cacheDir} (gitignored; gzip, one file per answer with its URL, status, time and sha256)`,
    nba_outcome_data_read: false,
    fitted: false,
  };
  const summaryText = `${JSON.stringify(summary, null, 2)}\n`;
  writeFileSync(outJson, summaryText);
  writeFileSync(join(cacheDir, "summary.json"), summaryText);
  writeFileSync(join(cacheDir, "manifest.txt"), `${manifestText}\n`);
  phase = "done";
  progress(true);
  log(`wrote ${outCsv} (${seasons.size} rows, sha256 ${summary.csv_sha256}) and ${outJson}`);
  for (const s of bySeason) log(`  ${s.season}: ${s.rows} player seasons (${s.rows_10_plus_games} with 10+ games), ${s.box_scores} box scores${s.final_included === 0 ? " — ESPN has no games" : ""}`);
  log(`  players without a date of birth: ${noDob.size} of ${ids.length}`);
  log(`  asked of ESPN this run: ${stats.network}; from the cache: ${stats.cached}`);
}

// One pull at a time: two copies would ask ESPN twice a second. The lock names the process holding it.
const lockFile = join(cacheDir, "pull.lock");
function takeLock(): void {
  if (existsSync(lockFile)) {
    const pid = Number(readFileSync(lockFile, "utf8").trim());
    let alive = false;
    try {
      if (pid > 0 && pid !== process.pid) {
        process.kill(pid, 0);
        alive = true;
      }
    } catch {
      alive = false;
    }
    if (alive) {
      console.error(`Another pull is running (process ${pid}, ${lockFile}): this one asks ESPN nothing and stops.`);
      process.exit(4);
    }
  }
  writeFileSync(lockFile, String(process.pid));
}
takeLock();
const release = keepAwake();
process.on("exit", () => {
  release();
  try {
    if (readFileSync(lockFile, "utf8").trim() === String(process.pid)) rmSync(lockFile);
  } catch {
    // already gone
  }
});
process.on("SIGINT", () => {
  log("stopped by Ctrl+C; everything answered so far is cached, run it again to resume");
  release();
  process.exit(130);
});
try {
  await main();
} catch (e) {
  phase = e instanceof StopError ? "stopped" : "failed";
  progress(true);
  if (e instanceof StopError) {
    log(`STOPPED: ${e.message}`);
    log(`Nothing more was asked of ESPN (${stats.network} requests this run). The cache keeps every answer so far; tell Claude before running it again.`);
    release();
    process.exit(3);
  }
  log(`FAILED: ${(e as Error).stack ?? String(e)}`);
  log("The cache keeps every answer so far; a rerun resumes from there.");
  release();
  process.exit(1);
}
