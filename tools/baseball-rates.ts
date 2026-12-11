/**
 * Gwinnett's day rates: the projection model's season values (values-<season>-rule-league.csv and the free agents',
 * from the thread "Build the baseball projection model") turned into FODS points per start / per appearance and the
 * share of games, for the daily lineup (docs/BASEBALL-LINEUPS.md). Writes leagues/baseball/day-rates-<season>.json.
 *   pnpm baseball:rates <values-league.csv> [more.csv ...] [--season 2027] [--out leagues/baseball/day-rates-2027.json]
 * A player in two files keeps the first file's row.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { parseCsv } from "@fa/ingest";
import { dayRatesFile, type ValuesRow } from "@fa/planner/mlb-lineup";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { season: { type: "string", default: "2027" }, out: { type: "string" } },
});
if (!positionals.length) {
  console.error("usage: pnpm baseball:rates <values-league.csv> [more.csv ...] [--season 2027] [--out file]");
  process.exit(2);
}
const season = Number(values.season);
const out = values.out ?? `leagues/baseball/day-rates-${season}.json`;
const seen = new Set<string>();
const rows: ValuesRow[] = [];
for (const file of positionals) {
  for (const r of parseCsv(readFileSync(file, "utf8")) as unknown as ValuesRow[]) {
    const key = r.fods_id || String(r.mlbam_id ?? "") || r.name;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(r);
  }
}
const file = dayRatesFile(rows, {
  version: `day-rates-${season}-v1`,
  season,
  source: positionals.map((p) => basename(p)).join(" + "),
  madeAt: new Date().toISOString().slice(0, 10),
});
const json = `{\n  "version": ${JSON.stringify(file.version)},\n  "season": ${file.season},\n  "source": ${JSON.stringify(file.source)},\n  "madeAt": ${JSON.stringify(file.madeAt)},\n  "columns": ${JSON.stringify(file.columns)},\n  "rows": [\n${file.rows.map((r) => `    ${JSON.stringify(r)}`).join(",\n")}\n  ]\n}\n`;
writeFileSync(out, json);
const n = (i: number) => file.rows.filter((r) => r[i] !== null).length;
console.log(`${out}: ${file.rows.length} players (${n(6)} hitters, ${n(8)} starters, ${n(9)} relievers), ${(json.length / 1024).toFixed(0)} KB`);
