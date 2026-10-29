/**
 * The NFL custom scans (Kyle, Oct 29 2026; docs/DASHBOARD.md step 6): Kyle's own "tell me when..." checks, set on the
 * site, run by the worker's `scans-dispatch` schedule. A scan is a kind, a schedule (league-local days and times, or
 * every N hours between two times) and a threshold; what it finds is a `scan_hits` row, unique per scan and key, so a
 * finding is pushed once and stays on the league's to-do until Kyle clears it. Nothing here makes a move.
 */
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "./client";
import { SCAN_KINDS, type Scan, type ScanHit, type ScanKind, type ScanParams, type ScanSchedule, WEEKDAYS, scanHits, scans } from "./schema";

export class ScanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScanError";
  }
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const MAX_SCAN_TIMES = 6;

export function isScanKind(x: unknown): x is ScanKind {
  return typeof x === "string" && (SCAN_KINDS as readonly string[]).includes(x);
}

/** The schedule as stored, or a ScanError saying what is wrong with it. */
export function checkScanSchedule(s: ScanSchedule): ScanSchedule {
  const days = [...new Set(s.days)];
  if (!days.length || days.some((d) => !(WEEKDAYS as readonly string[]).includes(d))) throw new ScanError("Pick at least one day.");
  const order = (d: string) => WEEKDAYS.indexOf(d as (typeof WEEKDAYS)[number]);
  days.sort((a, b) => order(a) - order(b));
  if ("times" in s) {
    const times = [...new Set(s.times)].sort();
    if (!times.length) throw new ScanError("Give at least one time.");
    if (times.length > MAX_SCAN_TIMES) throw new ScanError(`At most ${MAX_SCAN_TIMES} times a day.`);
    if (times.some((t) => !HHMM.test(t))) throw new ScanError("Times are HH:MM, 24-hour, Pacific.");
    return { days, times };
  }
  if (!Number.isInteger(s.everyHours) || s.everyHours < 1 || s.everyHours > 24) throw new ScanError("Every 1 to 24 hours.");
  if (!HHMM.test(s.from) || !HHMM.test(s.to)) throw new ScanError("Times are HH:MM, 24-hour, Pacific.");
  if (s.from >= s.to) throw new ScanError("The window's start must come before its end.");
  return { days, everyHours: s.everyHours, from: s.from, to: s.to };
}

/** The kind's threshold, only the keys it reads, each in range. */
export function checkScanParams(kind: ScanKind, p: ScanParams): ScanParams {
  const num = (v: number | undefined, lo: number, hi: number, what: string) => {
    if (v === undefined || !Number.isFinite(v) || v < lo || v > hi) throw new ScanError(`${what} must be between ${lo} and ${hi}.`);
    return v;
  };
  switch (kind) {
    case "starter-trouble":
      return {};
    case "waiver-gem":
      return { margin: num(p.margin, 0, 30, "The margin") };
    case "trade-watch":
      return { minGain: num(p.minGain, 0, 30, "The gain") };
    case "matchup-check": {
      if (!p.preview && p.below === undefined) throw new ScanError("Pick a win-chance level, a preview, or both.");
      return { ...(p.below !== undefined ? { below: num(p.below, 0.01, 0.99, "The win chance") } : {}), ...(p.preview ? { preview: true } : {}) };
    }
  }
}

export async function createScan(db: Db, input: { leagueId: string; kind: ScanKind; schedule: ScanSchedule; params?: ScanParams; enabled?: boolean; by: string; now?: Date }): Promise<Scan> {
  if (!isScanKind(input.kind)) throw new ScanError(`Unknown scan: ${String(input.kind)}.`);
  const now = input.now ?? new Date();
  const [row] = await db
    .insert(scans)
    .values({ id: randomUUID(), leagueId: input.leagueId, kind: input.kind, schedule: checkScanSchedule(input.schedule), params: checkScanParams(input.kind, input.params ?? {}), enabled: input.enabled ?? true, createdBy: input.by, createdAt: now, updatedAt: now })
    .returning();
  return row!;
}

/** A league's scans (every league's without one), oldest first. */
export async function listScans(db: Db, leagueId?: string): Promise<Scan[]> {
  return db.select().from(scans).where(leagueId ? eq(scans.leagueId, leagueId) : undefined).orderBy(asc(scans.createdAt));
}

/** Change a scan's schedule, threshold or on/off; undefined when it no longer exists. */
export async function updateScan(db: Db, id: string, patch: { schedule?: ScanSchedule; params?: ScanParams; enabled?: boolean }, now: Date = new Date()): Promise<Scan | undefined> {
  const [current] = await db.select().from(scans).where(eq(scans.id, id));
  if (!current) return undefined;
  const [row] = await db
    .update(scans)
    .set({
      ...(patch.schedule ? { schedule: checkScanSchedule(patch.schedule) } : {}),
      ...(patch.params ? { params: checkScanParams(current.kind, patch.params) } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      updatedAt: now,
    })
    .where(eq(scans.id, id))
    .returning();
  return row;
}

/** Delete a scan and its findings (cleared or not). */
export async function deleteScan(db: Db, id: string): Promise<boolean> {
  const rows = await db.delete(scans).where(eq(scans.id, id)).returning({ id: scans.id });
  return rows.length > 0;
}

export async function enabledScans(db: Db): Promise<Scan[]> {
  return db.select().from(scans).where(eq(scans.enabled, true)).orderBy(asc(scans.createdAt));
}

export async function markScanRun(db: Db, id: string, at: Date, note: string): Promise<void> {
  await db.update(scans).set({ lastRunAt: at, lastNote: note }).where(eq(scans.id, id));
}

export interface ScanFindingInput {
  key: string;
  title: string;
  body: string;
  path: string;
  details?: Record<string, unknown>;
}

/** Store a run's findings; returns only the new ones (a key this scan found before, cleared or not, is skipped). */
export async function recordFindings(db: Db, scan: Pick<Scan, "id" | "leagueId">, findings: readonly ScanFindingInput[], now: Date = new Date()): Promise<ScanHit[]> {
  if (!findings.length) return [];
  const unique = [...new Map(findings.map((f) => [f.key, f])).values()];
  return db
    .insert(scanHits)
    .values(unique.map((f) => ({ id: randomUUID(), scanId: scan.id, leagueId: scan.leagueId, key: f.key, title: f.title, body: f.body, path: f.path, details: f.details ?? null, foundAt: now })))
    .onConflictDoNothing({ target: [scanHits.scanId, scanHits.key] })
    .returning();
}

export async function markHitsPushed(db: Db, ids: readonly string[], at: Date): Promise<void> {
  if (!ids.length) return;
  await db.update(scanHits).set({ pushedAt: at }).where(inArray(scanHits.id, [...ids]));
}

/** Findings not cleared yet, newest first, for a league or every league. */
export async function openScanHits(db: Db, leagueId?: string, limit = 30): Promise<ScanHit[]> {
  return db
    .select()
    .from(scanHits)
    .where(and(isNull(scanHits.clearedAt), leagueId ? eq(scanHits.leagueId, leagueId) : undefined))
    .orderBy(desc(scanHits.foundAt))
    .limit(limit);
}

/** Clear a finding from the to-do; false when it was already cleared or does not exist. */
export async function clearScanHit(db: Db, id: string, by: string, now: Date = new Date()): Promise<boolean> {
  const rows = await db
    .update(scanHits)
    .set({ clearedAt: now, clearedBy: by })
    .where(and(eq(scanHits.id, id), isNull(scanHits.clearedAt)))
    .returning({ id: scanHits.id });
  return rows.length > 0;
}
