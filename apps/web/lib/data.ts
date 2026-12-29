/**
 * The site's reads, all through the one connection pool and every one filtered by league where the data has one.
 * Pages call these; the shaping lives in pure modules (todo.ts, freshness.ts) so it is tested without a database.
 */
import { and, desc, eq, gt, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { notFound } from "next/navigation";
import { cache } from "react";
import { type ReadKind, type ReadRequest, type RegisteredLeague, type ScanHit, actionEvents, actions, browserSessions, exceptions, executorLeases, newestDispatchBeat, openScanHits, pauses, readRegistry, recentReadRequests, snapshots } from "@fa/db";
import { db } from "./db";
import { ladderCheck } from "./decide";
import { latestNotes } from "./executor-state";
import { payloadCacheFor } from "./snapshot-cache";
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

type NewestRow = { id: string; fetchedAt: Date; periodKey: string | null };
const NEWEST = { id: snapshots.id, fetchedAt: snapshots.fetchedAt, periodKey: snapshots.periodKey };

/**
 * A snapshot's payload by the row's id: from this server process's cache when it holds the row, else from the database
 * and into the cache (audit O-01; lib/snapshot-cache.ts). A row is never changed after it is written, so the id is
 * enough. Parsed fresh on every call, so the caller owns the object. Undefined when the row is gone (pruned between
 * the two reads).
 */
async function payloadById<T>(id: string, group: string): Promise<{ payload: T } | undefined> {
  const d = db();
  const cache = payloadCacheFor(d);
  let text = cache.get(id);
  if (text === undefined) {
    const [row] = await d.select({ text: sql<string | null>`${snapshots.payload}::text` }).from(snapshots).where(eq(snapshots.id, id)).limit(1);
    if (!row || typeof row.text !== "string") return undefined;
    text = row.text;
    cache.set(id, text, group);
  }
  return { payload: JSON.parse(text) as T };
}

async function withPayload<T>(row: NewestRow | undefined, group: string): Promise<{ payload: T; fetchedAt: Date; periodKey: string | null } | undefined> {
  if (!row) return undefined;
  const p = await payloadById<T>(row.id, group);
  return p ? { payload: p.payload, fetchedAt: row.fetchedAt, periodKey: row.periodKey } : undefined;
}

/**
 * The newest snapshot of a kind for a league. Two steps (audit O-01): which row is newest (its id and times only),
 * then its payload, which a warm server process already holds unless a newer snapshot was written since.
 */
export async function latestSnapshot<T>(leagueId: string, kind: string): Promise<{ payload: T; fetchedAt: Date; periodKey: string | null } | undefined> {
  const [row] = await db().select(NEWEST).from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return withPayload<T>(row, `${leagueId}:${kind}`);
}

/**
 * The newest snapshot of a kind whose payload holds a list at `key`: the last good read when the newest one failed
 * (a failed ESPN live read stores an error and no `rows`, audit BUG-162).
 */
export async function latestSnapshotWithList<T>(leagueId: string, kind: string, key: string): Promise<{ payload: T; fetchedAt: Date; periodKey: string | null } | undefined> {
  const [row] = await db()
    .select(NEWEST)
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, kind), sql`jsonb_typeof(${snapshots.payload}->${key}) = 'array'`))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  return withPayload<T>(row, `${leagueId}:${kind}`);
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

/**
 * Some top-level fields of the newest snapshot of a kind, picked in the database: a page that shows two fields of a
 * 500 KB league map does not download the map (audit, Dec 1 2026). `keys` are plain field names; a field the snapshot
 * lacks is left out.
 */
export async function latestSnapshotFields<T, K extends keyof T & string>(leagueId: string, kind: string, keys: readonly K[]): Promise<{ payload: Partial<Pick<T, K>>; fetchedAt: Date } | undefined> {
  for (const k of keys) if (!/^[A-Za-z]+$/.test(k)) throw new Error(`not a field name: ${k}`);
  const picked = sql.join(keys.map((k) => sql.raw(`'${k}', "snapshots"."payload" -> '${k}'`)), sql.raw(", "));
  const [row] = await db()
    .select({ value: sql<unknown>`jsonb_build_object(${picked})`, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, kind)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  if (!row) return undefined;
  const value = (typeof row.value === "string" ? JSON.parse(row.value) : (row.value ?? {})) as Record<string, unknown>;
  // A field the snapshot lacks comes back null: left out, as on the whole payload (nothing inside a field is touched).
  for (const k of keys) if (value[k] === null) delete value[k];
  return { payload: value as Partial<Pick<T, K>>, fetchedAt: row.fetchedAt };
}

/** Snapshots of a kind for a league, newest first (by period, then fetch time). */
export async function snapshotsOf<T>(leagueId: string, kind: string, limit: number): Promise<T[]> {
  const rows = await db().select().from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, kind))).orderBy(desc(snapshots.periodKey), desc(snapshots.fetchedAt)).limit(limit);
  return rows.map((r) => r.payload as T);
}

/**
 * The moves on the table that carry a tank cost (the tank tracker, Dec 10 2026): waiting for Kyle, by hand, or approved
 * and not yet made. Newest first.
 */
export async function openTankMoves(leagueId: string): Promise<Array<{ id: string; leagueId: string; type: string; periodKey: string; status: string; explanation: unknown; createdAt: Date }>> {
  return db()
    .select({ id: actions.id, leagueId: actions.leagueId, type: actions.type, periodKey: actions.periodKey, status: actions.status, explanation: actions.explanation, createdAt: actions.createdAt })
    .from(actions)
    .where(and(eq(actions.leagueId, leagueId), inArray(actions.status, ["awaiting_approval", "alerted", "submitted"]), sql`${actions.explanation} -> 'tank' is not null`))
    .orderBy(desc(actions.createdAt))
    .limit(20);
}

/** A guard only: the needs-you query is not capped in practice (audit BUG-039). */
const NEEDS_YOU_LIMIT = 1000;
const FYI_LIMIT = 50;
/** Open exceptions listed, every league together: a guard, not a cap that can make the count differ from the badge. */
const OPEN_EXCEPTIONS_LIMIT = 500;

/**
 * The to-do list for one league, or for every league when `leagueId` is left out. Read once per request for every
 * league and filtered here (audit, Dec 1 2026: the app's layout and its page each ran the whole pipeline, and the
 * inbox twice plus the count): a league's list is its own items and the all-league exceptions.
 */
export async function todo(leagueId?: string): Promise<{ needsYou: TodoItem[]; fyi: TodoItem[] }> {
  const all = await todoEverywhere();
  if (!leagueId) return all;
  const mine = (i: TodoItem) => i.leagueId === leagueId || i.leagueId === null;
  return { needsYou: all.needsYou.filter(mine), fyi: all.fyi.filter(mine) };
}

const todoEverywhere = cache(async (): Promise<{ needsYou: TodoItem[]; fyi: TodoItem[] }> => {
  const now = new Date();
  const d = db();
  const since = new Date(now.getTime() - 48 * 3_600_000);
  // The four reads are independent: together, not one after another.
  const [leagueRows, needs, info, open, scanHits] = await Promise.all([
    allLeagues(),
    // What needs Kyle, in full (audit BUG-039: one query capped at 50 rows, Hawks drafts and expired approvals included,
    // let the oldest needs-you items drop off and the headline count go wrong): every by-hand move, and every move
    // waiting for Approve whose approval has not expired (an expired one can never be approved, so it is left out here).
    d
      .select()
      .from(actions)
      .where(or(eq(actions.status, "alerted"), and(eq(actions.status, "awaiting_approval"), or(isNull(actions.approvalExpiresAt), gt(actions.approvalExpiresAt, now)))))
      .orderBy(desc(actions.updatedAt))
      .limit(NEEDS_YOU_LIMIT),
    // For information: approved moves waiting for an executor, and failures of the last two days.
    d
      .select()
      .from(actions)
      .where(or(eq(actions.status, "submitted"), and(eq(actions.status, "failed"), gte(actions.updatedAt, since))))
      .orderBy(desc(actions.updatedAt))
      .limit(FYI_LIMIT),
    d.select().from(exceptions).where(eq(exceptions.status, "open")).orderBy(desc(exceptions.createdAt)).limit(OPEN_EXCEPTIONS_LIMIT),
    // The scans' findings (migration 0008); a database without the table yet just has none.
    // Guards only, far above anything real: the headline count is then the app badge's own count (audit, Dec 1 2026).
    openScanHits(d, undefined, 500).catch((): ScanHit[] => []),
  ]);
  const rows = [...needs, ...info];
  const [events, canRun, openPauses] = await Promise.all([
    rows.length ? d.select({ actionId: actionEvents.actionId, note: actionEvents.note, at: actionEvents.at }).from(actionEvents).where(inArray(actionEvents.actionId, rows.map((r) => r.id))) : Promise.resolve([]),
    // Approve only where the ladder in force lets an executor run the type (audit BUG-012).
    ladderCheck(d, [...new Set(rows.map((r) => r.leagueId))]),
    // What holds an approved move, said on its card (audit U-01); a failed read only leaves that line out.
    info.some((r) => r.status === "submitted") ? d.select({ leagueId: pauses.leagueId, actionType: pauses.actionType }).from(pauses).where(isNull(pauses.clearedAt)).catch(() => []) : Promise.resolve([]),
  ]);
  const platforms = new Map(leagueRows.map((l) => [l.id, l.platform]));
  return buildTodo({ leagues: leagueRows, actions: rows, notes: latestNotes(events), exceptions: open, scanHits, canRun, pauses: openPauses, platforms, now });
});

/** When the newest snapshot of a kind was fetched: one probe of an index, never a pass over the kind's rows. */
async function newestFetchedAt(leagueId: string | null, kind: string): Promise<Date | undefined> {
  const [row] = await db()
    .select({ at: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(leagueId === null ? isNull(snapshots.leagueId) : eq(snapshots.leagueId, leagueId), eq(snapshots.kind, kind)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  return row?.at;
}

/** The snapshot kinds a league's chips are read from. The baseball desk's read is stored with no league. */
const ROSTER_KINDS = ["roster-import", "fantrax-roster"];
const PLAN_KINDS = ["plan", "hawks-plan"];
const DESK_READ_KIND = "baseball-desk-read";
const LINEUP_RUN_KIND = "gwinnett-lineup";

/**
 * The freshness strip for one league (plus the cloud browser), or for every league. Each (league, kind) is one
 * "newest row" probe (audit P-09: the group-by read every row of four kinds that are never pruned, on Home and in
 * every league layout), and the probes, the leases and the cloud session are read together (audit P-07).
 */
export async function freshness(leagueId?: string, now: Date = new Date()): Promise<Chip[]> {
  const d = db();
  const leagueRows = (await allLeagues()).filter((l) => !leagueId || l.id === leagueId);
  // A league paused as a whole (its own pause, never the global Stop) shows one grey chip instead (audit BUG-033). A
  // failed read shows the chips as before.
  const pausedRows = await d
    .select({ leagueId: pauses.leagueId, createdAt: pauses.createdAt })
    .from(pauses)
    .where(and(isNull(pauses.clearedAt), isNull(pauses.actionType), sql`${pauses.leagueId} is not null`))
    .catch(() => []);
  const paused = new Map<string, Date>();
  for (const p of pausedRows) if (p.leagueId && (!paused.has(p.leagueId) || paused.get(p.leagueId)!.getTime() > p.createdAt.getTime())) paused.set(p.leagueId, p.createdAt);
  const live = leagueRows.filter((l) => !paused.has(l.id));
  const yahoo = live.some((l) => l.platform === "yahoo");
  const probes = live.flatMap((l) =>
    l.sport === "mlb"
      ? [{ league: l.id, kind: DESK_READ_KIND, at: newestFetchedAt(null, DESK_READ_KIND) }, { league: l.id, kind: LINEUP_RUN_KIND, at: newestFetchedAt(l.id, LINEUP_RUN_KIND) }]
      : [...ROSTER_KINDS, ...PLAN_KINDS].map((kind) => ({ league: l.id, kind, at: newestFetchedAt(l.id, kind) })),
  );
  const [times, leases, cloudRows, jobsBeat] = await Promise.all([
    Promise.all(probes.map((p) => p.at)),
    d.select().from(executorLeases),
    yahoo ? d.select({ lastCheck: browserSessions.lastCheck, lastCheckedAt: browserSessions.lastCheckedAt }).from(browserSessions).where(eq(browserSessions.platform, "yahoo")) : Promise.resolve([]),
    // The jobs' own heartbeat (audit R-03). A failed read is no chip, never a broken page.
    newestDispatchBeat(d).catch(() => null),
  ]);
  // The newest of the kinds, per league, as the group-by gave it.
  const at = (kinds: string[]) => {
    const m = new Map<string, Date>();
    probes.forEach((p, i) => {
      const t = times[i];
      if (t && kinds.includes(p.kind) && (!m.has(p.league) || m.get(p.league)!.getTime() < t.getTime())) m.set(p.league, t);
    });
    return m;
  };
  return describeFreshness({ leagues: leagueRows, rosterReads: at(ROSTER_KINDS), plans: at(PLAN_KINDS), deskReads: at([DESK_READ_KIND]), lineupRuns: at([LINEUP_RUN_KIND]), leases, cloud: cloudRows[0], jobsBeat, paused, now });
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
    .select(NEWEST)
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, kind), sql`${snapshots.payload}->>'teamId' = ${teamId}`))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const r = await withPayload<T>(row, `${leagueId}:${kind}:${teamId}`);
  return r ? { payload: r.payload, fetchedAt: r.fetchedAt } : undefined;
}

/** The newest read request of a kind (and target), for the line under a read button. */
export async function latestReadRequest(leagueId: string, kind: ReadKind, target?: string): Promise<ReadRequest | undefined> {
  const rows = await recentReadRequests(db(), leagueId, { kind, limit: 30 });
  return rows.find((r) => (target ? r.target === target : true));
}
