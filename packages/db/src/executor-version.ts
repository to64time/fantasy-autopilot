/**
 * Which code an executor that runs outside the deployed jobs is on (audit X-01, Dec 22 2026: Kyle's PC ran Dec 6 code
 * for sixteen days, so none of an audit's Yahoo fixes applied to the saves it made, and nothing said so). The PC loop
 * records its checkout when it starts and every few hours (apps/pc-executor/src/version.ts); the watchdog and the
 * site's System page read the newest record. A snapshot row, so no schema change.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "./client";
import { snapshots } from "./schema";

export const EXECUTOR_VERSION_KIND = "executor-version";
export const EXECUTOR_VERSION_SOURCE = "pc-executor";

export interface ExecutorVersion {
  host: string;
  /** The checkout's commit (full sha) and when it was committed (ISO). */
  commit: string;
  committedAt?: string;
  branch?: string;
  /**
   * Commits on origin/main the checkout lacks that change the code the executor runs; absent when origin could not be
   * asked (offline, no git).
   */
  behindExecutor?: number;
}

export async function recordExecutorVersion(db: Db, input: ExecutorVersion & { leagueId: string; now?: Date }): Promise<void> {
  const { leagueId, now, ...payload } = input;
  await db.insert(snapshots).values({
    id: randomUUID(),
    leagueId,
    source: EXECUTOR_VERSION_SOURCE,
    kind: EXECUTOR_VERSION_KIND,
    periodKey: null,
    fetchedAt: now ?? new Date(),
    sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
    payload,
  });
}

export async function latestExecutorVersion(db: Db, leagueId: string): Promise<(ExecutorVersion & { at: Date }) | undefined> {
  const [row] = await db
    .select({ at: snapshots.fetchedAt, payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, EXECUTOR_VERSION_KIND)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const p = row?.payload as Partial<ExecutorVersion> | undefined;
  if (!row || !p || typeof p.commit !== "string" || typeof p.host !== "string") return undefined;
  return { host: p.host, commit: p.commit, ...(typeof p.committedAt === "string" ? { committedAt: p.committedAt } : {}), ...(typeof p.branch === "string" ? { branch: p.branch } : {}), ...(typeof p.behindExecutor === "number" ? { behindExecutor: p.behindExecutor } : {}), at: row.at };
}
