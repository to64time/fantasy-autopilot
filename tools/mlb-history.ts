/**
 * MLB history for the projection study and the live fit (docs/MLB-PROJECTION.md, docs/MLB-DATA-SOURCES.md): the Lahman
 * database's tables, as the Lahman R package ships them (`SOURCES.lahmanRData`, CC BY-SA 3.0), into data/raw/mlb/lahman
 * (gitignored), with each file's SHA-256 in `manifest.json` so a study's inputs can be named.
 *   pnpm mlb:history [--out data/raw/mlb/lahman] [--check]
 * `--check` reads the files already there and prints each table's seasons and counts (no download). Reading needs `xz`
 * on the PATH (the package's files are xz-compressed R data). From a cloud session: NODE_USE_ENV_PROXY=1.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { LAHMAN_TABLES, SOURCES } from "@fa/ingest";
import { loadLahman } from "@fa/backtest";

const { values } = parseArgs({ options: { out: { type: "string", default: "data/raw/mlb/lahman" }, check: { type: "boolean", default: false } } });
const dir = values.out!;
mkdirSync(dir, { recursive: true });

if (!values.check) {
  const manifest: Record<string, { url: string; sha256: string; bytes: number }> = {};
  for (const table of LAHMAN_TABLES) {
    const url = SOURCES.lahmanRData.url({ season: 0 }).replace("{table}", table);
    const res = await fetch(url, { headers: { "User-Agent": "fantasy-autopilot-mlb-history/1.0 (personal research)" } });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    writeFileSync(join(dir, `${table}.RData`), buf);
    manifest[table] = { url, sha256: createHash("sha256").update(buf).digest("hex"), bytes: buf.length };
    console.log(`${table}: ${buf.length} bytes`);
  }
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify({ fetchedAt: new Date().toISOString(), files: manifest }, null, 2)}\n`);
}

const data = loadLahman(dir, 1871);
const seasons = [...new Set(data.lines.map((l) => l.season))].sort((a, b) => a - b);
const last = seasons[seasons.length - 1]!;
const lastLines = data.lines.filter((l) => l.season === last);
console.log(`people ${data.people.size}; season lines ${data.lines.length}, seasons ${seasons[0]}-${last}`);
console.log(`${last}: ${lastLines.filter((l) => l.bat).length} batting lines, ${lastLines.filter((l) => l.pit).length} pitching lines, HR ${lastLines.reduce((s, l) => s + (l.bat?.b_hr ?? 0), 0)}, team HR ${data.teams.filter((t) => t.season === last).reduce((s, t) => s + t.hr, 0)}`);

