/**
 * Save a fetched source as a point-in-time snapshot row. Same content twice = one row per fetch
 * (we keep both: the time it was fetched is part of the record), but the hash lets a backtest
 * dedupe and lets the planner tell "nothing changed" from "new data".
 */
import type { Db } from "@fa/db";
import { snapshots } from "@fa/db";
import { sha256Hex } from "@fa/core";
import { randomUUID } from "node:crypto";

export interface SnapshotInput {
  leagueId?: string;
  source: string;
  kind: string;
  periodKey?: string;
  fetchedAt: Date;
  payload: unknown;
  sha256?: string;
}

export async function saveSnapshot(db: Db, input: SnapshotInput): Promise<string> {
  const id = randomUUID();
  await db.insert(snapshots).values({
    id,
    leagueId: input.leagueId ?? null,
    source: input.source,
    kind: input.kind,
    periodKey: input.periodKey ?? null,
    fetchedAt: input.fetchedAt,
    sha256: input.sha256 ?? sha256Hex(JSON.stringify(input.payload)),
    payload: input.payload,
  });
  return id;
}
