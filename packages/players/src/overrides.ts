/**
 * Hand corrections to the crosswalk: an id a source left blank, with the document that shows it. The build
 * (`pnpm crosswalk:build`) applies them after the merge, so a rebuild never loses them. Each row names one player by
 * gsis id and one id column; a player we cannot find, or a value another player already holds, stops the build.
 */
import { parse } from "csv-parse/sync";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PlayerRecord } from "./index";
import { normalizeName } from "./names";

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

/**
 * A source row the build leaves out: one that carries another player's ids under its own name, so no override can fix
 * it (audit BUG-054: DynastyProcess's db_playerids lists Fred Williams WR with every id of Kevin Smith's, gsis 00-0031320
 * included, and the canonical id is the gsis id). Named by the gsis id the row carries and its name, with the document
 * that shows the ids are someone else's. The build removes every record that matches, before the overrides; a row that
 * matches nothing in the sources (fixed there) stops a build from the sources, and is expected when the build re-reads
 * the committed crosswalk (`--from-fixture`), which no longer has the row.
 */
export interface CrosswalkExclusion {
  gsisId: string;
  name: string;
  source: string;
}

export function parseExclusions(csv: string): CrosswalkExclusion[] {
  const rows: Array<Record<string, string | undefined>> = parse(csv, { columns: true, skip_empty_lines: true, comment: "#", trim: true });
  return rows.map((r, i) => {
    const line = `crosswalk exclusion row ${i + 1}`;
    const gsisId = r.gsis_id ?? "";
    const name = r.name ?? "";
    const source = r.source ?? "";
    if (!/^00-\d{7}$/.test(gsisId)) throw new CrosswalkOverrideError(`${line}: gsis_id "${gsisId}" is not a gsis id`);
    if (!name) throw new CrosswalkOverrideError(`${line}: no name (a row is left out by its gsis id and its name together)`);
    if (!source) throw new CrosswalkOverrideError(`${line}: no source (every correction cites where it was read)`);
    return { gsisId, name, source };
  });
}

export interface ExclusionReport {
  kept: PlayerRecord[];
  /** Each exclusion with the number of records it removed (0: it matched nothing). */
  removed: Array<{ exclusion: CrosswalkExclusion; count: number }>;
}

/** The records without the excluded rows, and what each exclusion removed. */
export function applyExclusions(records: readonly PlayerRecord[], exclusions: readonly CrosswalkExclusion[]): ExclusionReport {
  const matches = (r: PlayerRecord, e: CrosswalkExclusion) => r.gsisId === e.gsisId && normalizeName(r.name) === normalizeName(e.name);
  return {
    kept: records.filter((r) => !exclusions.some((e) => matches(r, e))),
    removed: exclusions.map((exclusion) => ({ exclusion, count: records.filter((r) => matches(r, exclusion)).length })),
  };
}

/**
 * The exclusions applied to each source on its own, before the sources are merged (audit BUG-118). `mergeRecords` joins
 * on the gsis id, so an excluded row that carries a rostered player's gsis id was merged into him first (its ids filling
 * his blanks), and then matched nothing, so the build said "fixed at the source: delete the row". `kept` has one list
 * per source, in order; `removed` counts across all of them.
 */
export function applyExclusionsToSources(sources: readonly (readonly PlayerRecord[])[], exclusions: readonly CrosswalkExclusion[]): { kept: PlayerRecord[][]; removed: ExclusionReport["removed"] } {
  const reports = sources.map((records) => applyExclusions(records, exclusions));
  return {
    kept: reports.map((r) => r.kept),
    removed: exclusions.map((exclusion, i) => ({ exclusion, count: reports.reduce((n, r) => n + r.removed[i]!.count, 0) })),
  };
}

/** Exclusions that matched nothing: an error when the records came from the sources (the row can go). */
export function unmatchedExclusions(report: Pick<ExclusionReport, "removed">): CrosswalkExclusion[] {
  return report.removed.filter((x) => x.count === 0).map((x) => x.exclusion);
}

export function describeExclusions(report: Pick<ExclusionReport, "removed">): string[] {
  const total = report.removed.reduce((n, x) => n + x.count, 0);
  return [
    `exclusions: ${total} source row(s) left out`,
    ...report.removed.map((x) => (x.count
      ? `  left out: ${x.exclusion.name} carrying gsis ${x.exclusion.gsisId} (${x.count} row${x.count === 1 ? "" : "s"})`
      : `  matched nothing: ${x.exclusion.name} carrying gsis ${x.exclusion.gsisId} (already left out, or fixed at the source)`)),
  ];
}

export const CROSSWALK_EXCLUSIONS_PATH = "fixtures/players/crosswalk-exclusions.csv";

export function fixtureExclusionsPath(): string {
  return fileURLToPath(new URL(`../../../${CROSSWALK_EXCLUSIONS_PATH}`, import.meta.url));
}

export function exclusionsFromFile(path: string): CrosswalkExclusion[] {
  return parseExclusions(readFileSync(path, "utf8"));
}
