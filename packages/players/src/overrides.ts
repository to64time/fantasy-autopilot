/**
 * Hand corrections to the crosswalk: an id a source left blank, with the document that shows it. The build
 * (`pnpm crosswalk:build`) applies them after the merge, so a rebuild never loses them. Each row names one player by
 * gsis id and one id column; a player we cannot find, or a value another player already holds, stops the build.
 */
import { parse } from "csv-parse/sync";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PlayerRecord } from "./index";

export const OVERRIDE_COLUMNS = {
  sleeper_id: "sleeperId",
  yahoo_id: "yahooId",
  fantasypros_id: "fantasyprosId",
  espn_id: "espnId",
  pfr_id: "pfrId",
} as const;
export type OverrideColumn = keyof typeof OVERRIDE_COLUMNS;

export interface CrosswalkOverride {
  gsisId: string;
  column: OverrideColumn;
  value: string;
  /** Where the value was read: a fixture path, a page, a date. Required. */
  source: string;
}

export interface OverrideReport {
  /** Filled a blank. */
  applied: CrosswalkOverride[];
  /** The sources already carry the same value: the row can be deleted. */
  redundant: CrosswalkOverride[];
  /** The sources now carry a different value; the override still wins, but a person should look. */
  replaced: Array<CrosswalkOverride & { was: string }>;
}

export class CrosswalkOverrideError extends Error {}

export function parseOverrides(csv: string): CrosswalkOverride[] {
  const rows: Array<Record<string, string | undefined>> = parse(csv, { columns: true, skip_empty_lines: true, comment: "#", trim: true });
  return rows.map((r, i) => {
    const line = `crosswalk override row ${i + 1}`;
    const gsisId = r.gsis_id ?? "";
    const column = r.column ?? "";
    const value = r.value ?? "";
    const source = r.source ?? "";
    if (!/^00-\d{7}$/.test(gsisId)) throw new CrosswalkOverrideError(`${line}: gsis_id "${gsisId}" is not a gsis id`);
    if (!(column in OVERRIDE_COLUMNS)) {
      throw new CrosswalkOverrideError(`${line}: column "${column}" is not one of ${Object.keys(OVERRIDE_COLUMNS).join(", ")}`);
    }
    if (!value) throw new CrosswalkOverrideError(`${line}: no value`);
    if (!source) throw new CrosswalkOverrideError(`${line}: no source (every correction cites where it was read)`);
    return { gsisId, column: column as OverrideColumn, value, source };
  });
}

/** Applies the overrides to `records` in place and reports what each one did. */
export function applyOverrides(records: PlayerRecord[], overrides: CrosswalkOverride[]): OverrideReport {
  const report: OverrideReport = { applied: [], redundant: [], replaced: [] };
  const byGsis = new Map<string, PlayerRecord>();
  for (const r of records) if (r.gsisId) byGsis.set(r.gsisId, r);
  for (const o of overrides) {
    const target = byGsis.get(o.gsisId);
    if (!target) throw new CrosswalkOverrideError(`crosswalk override: no player with gsis id ${o.gsisId} (${o.source})`);
    const key = OVERRIDE_COLUMNS[o.column];
    const holder = records.find((r) => r !== target && r[key] === o.value);
    if (holder) {
      throw new CrosswalkOverrideError(
        `crosswalk override: ${o.column} ${o.value} for ${target.name} is already ${holder.name}'s (${holder.id}); fix the row or the source`,
      );
    }
    const was = target[key];
    if (was === o.value) report.redundant.push(o);
    else if (was) report.replaced.push({ ...o, was });
    else report.applied.push(o);
    target[key] = o.value;
  }
  return report;
}

export function describeOverrideReport(r: OverrideReport): string[] {
  return [
    `overrides: ${r.applied.length} applied, ${r.redundant.length} already in the sources, ${r.replaced.length} replaced a source value`,
    ...r.redundant.map((o) => `  already in the sources (row can go): ${o.gsisId} ${o.column} ${o.value}`),
    ...r.replaced.map((o) => `  CHECK: ${o.gsisId} ${o.column} was ${o.was} in the sources, override says ${o.value} (${o.source})`),
  ];
}

export const CROSSWALK_OVERRIDES_PATH = "fixtures/players/crosswalk-overrides.csv";

export function fixtureOverridesPath(): string {
  return fileURLToPath(new URL(`../../../${CROSSWALK_OVERRIDES_PATH}`, import.meta.url));
}

export function overridesFromFile(path: string): CrosswalkOverride[] {
  return parseOverrides(readFileSync(path, "utf8"));
}
