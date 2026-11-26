/**
 * The site's reads, all through the one connection pool and every one filtered by league where the data has one.
 * Pages call these; the shaping lives in pure modules (todo.ts, freshness.ts) so it is tested without a database.
 */
import { and, desc, eq, gt, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { notFound } from "next/navigation";
import { cache } from "react";
import { type ReadKind, type ReadRequest, type RegisteredLeague, type ScanHit, actionEvents, actions, browserSessions, exceptions, executorLeases, openScanHits, readRegistry, recentReadRequests, snapshots } from "@fa/db";
import { db } from "./db";
import { ladderCheck } from "./decide";
import { latestNotes } from "./executor-state";
import { type Chip, describeFreshness } from "./freshness";
import { type TodoItem, buildTodo } from "./todo";

/** Every league, HypeSeason first (one query per request). */
export const allLeagues = cache(async (): Promise<RegisteredLeague[]> => readRegistry(db()));

/** The league a `/l/<league>/...` page is about, or the 404 page. */
export async function leagueOr404(id: string): Promise<RegisteredLeague> {
  const l = (await allLeagues()).find((x) => x.id === id);
  if (!l) notFound();
  return l;
}

/** A team's display name from the registry ("Team 7" when the registry has none). */
export function teamName(l: RegisteredLeague | undefined, team: number | string | undefined): string {
  if (team === undefined) return "?";
  return l?.registry?.teamNames[String(team)] ?? `Team ${team}`;
}

/** The newest snapshot of a kind for a league. */
export async function latestSnapshot<T>(leagueId: string, kind: string): Promise<{ payload: T; fetchedAt: Date; periodKey: string | null } | undefined> {
  const [row] = await db().select().from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: row.fetchedAt, periodKey: row.periodKey } : undefined;
}

/**
 * The newest snapshot of a kind whose payload holds a list at `key`: the last good read when the newest one failed
 * (a failed ESPN live read stores an error and no `rows`, audit BUG-162).
 */
export async function latestSnapshotWithList<T>(leagueId: string, kind: string, key: string): Promise<{ payload: T; fetchedAt: Date; periodKey: string | null } | undefined> {
  const [row] = await db()
    .select()
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, kind), sql`jsonb_typeof(${snapshots.payload}->${key}) = 'array'`))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  return row ? { payload: row.payload as T, fetchedAt: row.fetchedAt, periodKey: row.periodKey } : undefined;
}

/**
 * One top-level field of the newest snapshot of a kind, read in the database (the Trades page wants the talk's `offers`,
 * not its 30 days of posts). `key` is a plain field name.
 */
export async function latestSnapshotField<T>(leagueId: string, kind: string, key: string): Promise<{ value: T | undefined; fetchedAt: Date } | undefined> {
  if (!/^[A-Za-z]+$/.test(key)) throw new Error(`not a field name: ${key}`);
  const [row] = await db()
    .select({ value: sql<unknown>`${snapshots.payload} -> ${sql.raw(`'${key}'`)}`, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, kind)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  if (!row) return undefined;
  const value = typeof row.value === "string" ? (JSON.parse(row.value) as T) : ((row.value ?? undefined) as T | undefined);
  return { value, fetchedAt: row.fetchedAt };
}

/** Snapshots of a kind for a league, newest first (by period, then fetch time). */
export async function snapshotsOf<T>(leagueId: string, kind: string, limit: number): Promise<T[]> {
  const rows = await db().select().from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, kind))).orderBy(desc(snapshots.periodKey), desc(snapshots.fetchedAt)).limit(limit);
  return rows.map((r) => r.payload as T);
}

/** A guard only: the needs-you query is not capped in practice (audit BUG-039). */
const NEEDS_YOU_LIMIT = 1000;
const FYI_LIMIT = 50;

/** The to-do list for one league, or for every league when `leagueId` is left out. */
export async function todo(leagueId?: string, now: Date = new Date()): Promise<{ needsYou: TodoItem[]; fyi: TodoItem[] }> {
  const d = db();
  const leagueRows = await allLeagues();
  const since = new Date(now.getTime() - 48 * 3_600_000);
  const inLeague = leagueId ? eq(actions.leagueId, leagueId) : undefined;
  // What needs Kyle, in full (audit BUG-039: one query capped at 50 rows, Hawks drafts and expired approvals included,
  // let the oldest needs-you items drop off and the headline count go wrong): every by-hand move, and every move waiting
  // for Approve whose approval has not expired (an expired one can never be approved, so it is left out here, in SQL).
  const needs = await d
    .select()
    .from(actions)
    .where(and(inLeague, or(eq(actions.status, "alerted"), and(eq(actions.status, "awaiting_approval"), or(isNull(actions.approvalExpiresAt), gt(actions.approvalExpiresAt, now))))))
    .orderBy(desc(actions.updatedAt))
    .limit(NEEDS_YOU_LIMIT);
  // For information: approved moves waiting for an executor, and failures of the last two days.
  const info = await d
    .select()
    .from(actions)
    .where(and(inLeague, or(eq(actions.status, "submitted"), and(eq(actions.status, "failed"), gte(actions.updatedAt, since)))))
    .orderBy(desc(actions.updatedAt))
    .limit(FYI_LIMIT);
  const rows = [...needs, ...info];
  const events = rows.length ? await d.select({ actionId: actionEvents.actionId, note: actionEvents.note, at: actionEvents.at }).from(actionEvents).where(inArray(actionEvents.actionId, rows.map((r) => r.id))) : [];
  // Approve only where the ladder in force lets an executor run the type (audit BUG-012).
  const canRun = await ladderCheck(d, [...new Set(rows.map((r) => r.leagueId))]);
  const open = await d
    .select()
    .from(exceptions)
    .where(and(eq(exceptions.status, "open"), leagueId ? or(eq(exceptions.leagueId, leagueId), isNull(exceptions.leagueId)) : undefined))
    .orderBy(desc(exceptions.createdAt))
    .limit(20);
  // The scans' findings (migration 0008); a database without the table yet just has none.
  let scanHits: ScanHit[] = [];
  try {
    scanHits = await openScanHits(d, leagueId);
  } catch {
    scanHits = [];
  }
  return buildTodo({ leagues: leagueRows, actions: rows, notes: latestNotes(events), exceptions: open, scanHits, canRun, now });
}

/** The freshness strip for one league (plus the cloud browser), or for every league. */
export async function freshness(leagueId?: string, now: Date = new Date()): Promise<Chip[]> {
  const d = db();
  const leagueRows = (await allLeagues()).filter((l) => !leagueId || l.id === leagueId);
  const latest = await d
    .select({ leagueId: snapshots.leagueId, kind: snapshots.kind, at: sql<string>`max(${snapshots.fetchedAt})` })
    .from(snapshots)
    .where(inArray(snapshots.kind, ["roster-import", "fantrax-roster", "plan", "hawks-plan"]))
    .groupBy(snapshots.leagueId, snapshots.kind);
  const at = (kinds: string[]) => new Map(latest.filter((r) => r.leagueId && kinds.includes(r.kind)).map((r) => [r.leagueId!, new Date(r.at)]));
  const leases = await d.select().from(executorLeases);
  const yahoo = leagueRows.some((l) => l.platform === "yahoo");
  const [cloud] = yahoo ? await d.select({ lastCheck: browserSessions.lastCheck, lastCheckedAt: browserSessions.lastCheckedAt }).from(browserSessions).where(eq(browserSessions.platform, "yahoo")) : [];
  return describeFreshness({ leagues: leagueRows, rosterReads: at(["roster-import", "fantrax-roster"]), plans: at(["plan", "hawks-plan"]), leases, cloud, now });
}

/** My roster in the newest Yahoo roster read (`roster-import`): who the preferences form can protect. */
export async function myRoster(leagueId: string, myTeam: number | null | undefined): Promise<Array<{ id: string; name: string; position?: string }>> {
  if (!myTeam) return [];
  const [row] = await db()
    .select({ roster: sql<Array<{ id: string; name: string; position?: string }> | null>`${snapshots.payload}->'rosters'->(${String(myTeam)}::text)` })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "roster-import")))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  return (row?.roster ?? []).map((p) => ({ id: p.id, name: p.name, position: p.position }));
}

/** The newest snapshot of a kind for one team (the payload's `teamId`): a trade partner's values. */
export async function latestTeamSnapshot<T>(leagueId: string, kind: string, teamId: string): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const [row] = await db()
    .select()
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, kind), sql`${snapshots.payload}->>'teamId' = ${teamId}`))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  return row ? { payload: row.payload as T, fetchedAt: row.fetchedAt } : undefined;
}

/** The newest read request of a kind (and target), for the line under a read button. */
export async function latestReadRequest(leagueId: string, kind: ReadKind, target?: string): Promise<ReadRequest | undefined> {
  const rows = await recentReadRequests(db(), leagueId, { kind, limit: 30 });
  return rows.find((r) => (target ? r.target === target : true));
}
