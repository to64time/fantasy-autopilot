/**
 * Build a PlayerIndex from the sources we have:
 *  - nflverse weekly rosters (current season; carry gsis, sleeper, yahoo, espn, pfr ids and the current team)
 *  - DynastyProcess db_playerids (adds fantasypros ids and older players)
 * The same merge runs in tools/build-crosswalk.ts (for the committed fixture) and in the ingest (live).
 */
import { parse } from "csv-parse/sync";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PlayerIndex, type CrosswalkRow, type IdKind, type PlayerRecord, canonicalId, normalizePosition, recordFromRow } from "./index";
import { normalizeName } from "./names";
import { normalizeTeam } from "./teams";

type Row = Record<string, string | undefined>;
const na = (v: string | undefined) => (v === undefined || v === "" || v === "NA" ? undefined : v);

/** nflverse roster_weekly_<season>.csv rows -> one record per player, from their latest week. */
export function recordsFromNflverseRosters(rows: Iterable<Row>): PlayerRecord[] {
  const latest = new Map<string, { week: number; row: Row }>();
  for (const r of rows) {
    const pos = normalizePosition(r.position);
    const gsis = na(r.gsis_id);
    if (!pos || !gsis) continue;
    const week = Number(r.week ?? 0);
    const cur = latest.get(gsis);
    if (!cur || week > cur.week) latest.set(gsis, { week, row: r });
  }
  const out: PlayerRecord[] = [];
  for (const { row } of latest.values()) {
    const rec = recordFromRow({
      name: row.full_name ?? "",
      position: row.position ?? "",
      team: row.team,
      gsis_id: row.gsis_id,
      sleeper_id: row.sleeper_id,
      yahoo_id: row.yahoo_id,
      espn_id: row.espn_id,
      pfr_id: row.pfr_id,
    });
    if (rec) out.push(rec);
  }
  return out;
}

/** DynastyProcess db_playerids.csv rows -> records (fantasy positions only). */
export function recordsFromDynastyProcess(rows: Iterable<Row>): PlayerRecord[] {
  const out: PlayerRecord[] = [];
  for (const r of rows) {
    const rec = recordFromRow({
      name: r.name ?? "",
      position: r.position ?? "",
      team: r.team,
      gsis_id: r.gsis_id,
      sleeper_id: r.sleeper_id,
      yahoo_id: r.yahoo_id,
      fantasypros_id: r.fantasypros_id,
      espn_id: r.espn_id,
      pfr_id: r.pfr_id,
    });
    if (rec) out.push(rec);
  }
  return out;
}

/**
 * Merge: nflverse rosters are authoritative for current team and ids; DynastyProcess fills in
 * fantasypros ids and players not on a 2026 roster. Records are joined on gsis id, then sleeper id.
 */
export function mergeRecords(primary: PlayerRecord[], secondary: PlayerRecord[]): PlayerRecord[] {
  const byGsis = new Map<string, PlayerRecord>();
  const bySleeper = new Map<string, PlayerRecord>();
  const merged: PlayerRecord[] = [];
  for (const p of primary) {
    merged.push(p);
    if (p.gsisId) byGsis.set(p.gsisId, p);
    if (p.sleeperId) bySleeper.set(p.sleeperId, p);
  }
  for (const s of secondary) {
    const target = (s.gsisId && byGsis.get(s.gsisId)) || (s.sleeperId && bySleeper.get(s.sleeperId));
    if (target) {
      // Fill gaps only; never overwrite the roster's team or ids.
      for (const k of ["sleeperId", "yahooId", "fantasyprosId", "espnId", "pfrId"] as const) {
        if (!target[k] && s[k]) target[k] = s[k];
      }
      if (!target.team && s.team) target.team = s.team;
    } else {
      merged.push(s);
    }
  }
  return merged;
}

/** One source id that more than one player carries in a crosswalk. */
export interface SharedIdConflict {
  kind: IdKind;
  value: string;
  players: Array<{ id: string; name: string; position: string; team?: string }>;
}

const ID_FIELDS: Array<[IdKind, "gsisId" | "sleeperId" | "yahooId" | "fantasyprosId" | "espnId" | "pfrId"]> = [
  ["gsis", "gsisId"], ["sleeper", "sleeperId"], ["yahoo", "yahooId"], ["fantasypros", "fantasyprosId"], ["espn", "espnId"], ["pfr", "pfrId"],
];

/**
 * Source ids that two different players carry (audit BUG-054: gsis 00-0031320 on Fred Williams KC and Kevin Smith SEA;
 * espn 2582138 / pfr CartKy01 on Kyle Carter and David Morgan). "Different" is a different canonical id, or one canonical
 * id under two names; the same player listed twice (an old player DynastyProcess repeats, same id and name) is not a
 * conflict. `PlayerIndex` never resolves such an id; the build stops on them (tools/build-crosswalk.ts).
 */
export function sharedIdConflicts(records: readonly PlayerRecord[]): SharedIdConflict[] {
  const groups = new Map<string, { kind: IdKind; value: string; records: PlayerRecord[] }>();
  for (const r of records) {
    for (const [kind, field] of ID_FIELDS) {
      const value = r[field];
      if (!value) continue;
      const key = `${kind}:${value}`;
      const g = groups.get(key) ?? { kind, value, records: [] };
      g.records.push(r);
      groups.set(key, g);
    }
  }
  const out: SharedIdConflict[] = [];
  for (const g of groups.values()) {
    const who = new Map<string, PlayerRecord>();
    for (const r of g.records) who.set(`${r.id}|${normalizeName(r.name)}|${r.position}`, r);
    if (who.size < 2) continue;
    out.push({ kind: g.kind, value: g.value, players: [...who.values()].map((r) => ({ id: r.id, name: r.name, position: r.position, ...(r.team ? { team: r.team } : {}) })) });
  }
  return out;
}

export function describeSharedIdConflicts(conflicts: readonly SharedIdConflict[]): string[] {
  if (!conflicts.length) return ["shared ids: none"];
  return [
    `shared ids: ${conflicts.length} source id(s) carried by more than one player (never resolved; fix with a crosswalk override or at the source)`,
    ...conflicts.map((c) => `  ${c.kind} ${c.value}: ${c.players.map((p) => `${p.name} ${p.position}${p.team ? ` ${p.team}` : ""} (${p.id})`).join(" | ")}`),
  ];
}

export const CROSSWALK_COLUMNS = ["id", "name", "position", "team", "gsis_id", "sleeper_id", "yahoo_id", "fantasypros_id", "espn_id", "pfr_id"] as const;

export function toCrosswalkRows(records: PlayerRecord[]): CrosswalkRow[] {
  return records.map((r) => ({
    id: r.id,
    name: r.name,
    position: r.position,
    team: r.team ?? "",
    gsis_id: r.gsisId ?? "",
    sleeper_id: r.sleeperId ?? "",
    yahoo_id: r.yahooId ?? "",
    fantasypros_id: r.fantasyprosId ?? "",
    espn_id: r.espnId ?? "",
    pfr_id: r.pfrId ?? "",
  }));
}

export function crosswalkCsv(records: PlayerRecord[]): string {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = [CROSSWALK_COLUMNS.join(",")];
  for (const row of toCrosswalkRows(records)) lines.push(CROSSWALK_COLUMNS.map((c) => esc(String(row[c] ?? ""))).join(","));
  return `${lines.join("\n")}\n`;
}

export function recordsFromCrosswalkCsv(csv: string): PlayerRecord[] {
  const rows: CrosswalkRow[] = parse(csv, { columns: true, skip_empty_lines: true });
  const recs: PlayerRecord[] = [];
  for (const r of rows) {
    const rec = recordFromRow(r);
    if (rec) recs.push(rec);
  }
  return recs;
}

export function indexFromCrosswalkCsv(csv: string): PlayerIndex {
  return new PlayerIndex(recordsFromCrosswalkCsv(csv));
}

export function indexFromCrosswalkFile(path: string): PlayerIndex {
  return indexFromCrosswalkCsv(readFileSync(path, "utf8"));
}

/** Where the committed point-in-time crosswalk lives, relative to the repo root. */
export function crosswalkRelativePath(season: number): string {
  return `fixtures/players/crosswalk-${season}.csv`;
}

/** The committed crosswalk as an absolute path, resolved from this source file (not valid once bundled: use `crosswalkRelativePath` with a known root). */
export function fixtureCrosswalkPath(season: number): string {
  return fileURLToPath(new URL(`../../../${crosswalkRelativePath(season)}`, import.meta.url));
}

export { canonicalId, normalizeTeam };
