/**
 * Builds fixtures/players/crosswalk-<season>.csv from nflverse weekly rosters and DynastyProcess ids, then applies the
 * hand corrections in fixtures/players/crosswalk-overrides.csv (each cites its source).
 *   pnpm crosswalk:build --raw ./data/raw --season 2026
 *   pnpm crosswalk:build --from-fixture   (re-apply the overrides to the committed file, no downloads)
 * Inputs (gitignored, downloaded to data/raw): roster_weekly_<season>.csv (nflverse), db_playerids.csv (DynastyProcess).
 * A source id that two different players carry stops the build before anything is written (audit BUG-054): fix it with
 * an override row (a player's right id replaces the shared one), an exclusion row in
 * fixtures/players/crosswalk-exclusions.csv (a source row carrying another player's ids, gsis included, is left out), or
 * at the source. `--allow-shared-ids` writes anyway, still listing them; the index never resolves such an id either way.
 */
import { parse } from "csv-parse/sync";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  CROSSWALK_EXCLUSIONS_PATH,
  CROSSWALK_OVERRIDES_PATH,
  applyExclusions,
  applyOverrides,
  crosswalkCsv,
  crosswalkRelativePath,
  describeExclusions,
  describeOverrideReport,
  describeSharedIdConflicts,
  exclusionsFromFile,
  mergeRecords,
  overridesFromFile,
  recordsFromCrosswalkCsv,
  recordsFromDynastyProcess,
  recordsFromNflverseRosters,
  sharedIdConflicts,
  unmatchedExclusions,
} from "@fa/players";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw" },
    season: { type: "string", default: "2026" },
    out: { type: "string" },
    overrides: { type: "string", default: CROSSWALK_OVERRIDES_PATH },
    exclusions: { type: "string", default: CROSSWALK_EXCLUSIONS_PATH },
    "from-fixture": { type: "boolean", default: false },
    "allow-shared-ids": { type: "boolean", default: false },
  },
});
const season = Number(values.season);
const out = values.out ?? crosswalkRelativePath(season);
const read = (f: string): Record<string, string | undefined>[] => parse(readFileSync(join(values.raw!, f), "utf8"), { columns: true, skip_empty_lines: true });

let merged;
if (values["from-fixture"]) {
  merged = recordsFromCrosswalkCsv(readFileSync(crosswalkRelativePath(season), "utf8"));
  console.log(`from the committed crosswalk: ${merged.length} players`);
} else {
  const rosters = recordsFromNflverseRosters(read(`roster_weekly_${season}.csv`));
  const dp = recordsFromDynastyProcess(read("db_playerids.csv"));
  merged = mergeRecords(rosters, dp);
  console.log(`nflverse rosters: ${rosters.length}, dynastyprocess: ${dp.length}, merged: ${merged.length}`);
}
const excluded = applyExclusions(merged, exclusionsFromFile(values.exclusions!));
merged = excluded.kept;
for (const line of describeExclusions(excluded)) console.log(line);
// From the sources, an exclusion that matches nothing means the source was fixed: the row should go. The committed
// crosswalk no longer has the excluded rows, so `--from-fixture` expects that.
const unmatched = unmatchedExclusions(excluded);
if (unmatched.length && !values["from-fixture"]) {
  console.error(`not written: ${unmatched.length} exclusion row(s) matched nothing in the sources (${unmatched.map((e) => `${e.name} ${e.gsisId}`).join(", ")}); check the source and delete the row (${values.exclusions})`);
  process.exit(1);
}
const report = applyOverrides(merged, overridesFromFile(values.overrides!));
for (const line of describeOverrideReport(report)) console.log(line);
const shared = sharedIdConflicts(merged);
for (const line of describeSharedIdConflicts(shared)) console.log(line);
if (shared.length && !values["allow-shared-ids"]) {
  console.error(`not written: ${shared.length} shared id(s) above; add override rows (${values.overrides}) or exclusion rows (${values.exclusions}), or pass --allow-shared-ids`);
  process.exit(1);
}
writeFileSync(out, crosswalkCsv(merged));
console.log(`-> ${out}`);
