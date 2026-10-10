/**
 * Builds fixtures/players/crosswalk-<season>.csv from nflverse weekly rosters and DynastyProcess ids.
 *   pnpm crosswalk:build --raw ./data/raw --season 2026
 * Inputs (gitignored, downloaded to data/raw): roster_weekly_<season>.csv (nflverse), db_playerids.csv (DynastyProcess).
 */
import { parse } from "csv-parse/sync";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { crosswalkCsv, mergeRecords, recordsFromDynastyProcess, recordsFromNflverseRosters } from "@fa/players";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw" },
    season: { type: "string", default: "2026" },
    out: { type: "string" },
  },
});
const season = Number(values.season);
const read = (f: string): Record<string, string | undefined>[] => parse(readFileSync(join(values.raw!, f), "utf8"), { columns: true, skip_empty_lines: true });
const rosters = recordsFromNflverseRosters(read(`roster_weekly_${season}.csv`));
const dp = recordsFromDynastyProcess(read("db_playerids.csv"));
const merged = mergeRecords(rosters, dp);
const out = values.out ?? `fixtures/players/crosswalk-${season}.csv`;
writeFileSync(out, crosswalkCsv(merged));
console.log(`nflverse rosters: ${rosters.length}, dynastyprocess: ${dp.length}, merged: ${merged.length} -> ${out}`);
