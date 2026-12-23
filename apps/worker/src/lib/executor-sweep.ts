/**
 * Approved Hawks and Gwinnett moves outside the executor's hours (audit R-11, Dec 22 2026). `hawks-execute` is
 * scheduled every 15 minutes from 9:00 AM to 7:45 PM Pacific; an approved move is otherwise started at once by its
 * wake token or by the planner. When that start fails before 9 AM (an early tip-off's 8:30 lineup) or in the evening,
 * nothing ran the move until 9 AM. `scans-dispatch` runs round the clock, so it starts the executor's own pass for a
 * move that has waited five minutes outside those hours. Inside them the schedule does it, and nothing is doubled.
 *
 * Slack sends (pitches, replies, Ask Memphis) are left out: they hold for their own quiet hours and go with the first
 * scheduled pass. A pass started here is the executor's ordinary pass: same ledger, guards and re-reads.
 */
import { type Db, actions } from "@fa/db";
import { localParts } from "@fa/planner";
import { and, eq, inArray } from "drizzle-orm";

export const SWEEP_LEAGUES = ["hawks", "gwinnett"] as const;
/** `hawks-execute`'s cron hours, Pacific: every 15 minutes, hours 9 to 19. */
export const EXECUTOR_HOURS = { from: 9, until: 20 } as const;
export const SWEEP_WAIT_MS = 5 * 60_000;
/** A move approved longer ago than this has been through a scheduled pass: whatever holds it is not a missed start. */
export const SWEEP_MAX_AGE_MS = 14 * 3_600_000;
const SLACK_SENDS: ReadonlySet<string> = new Set(["trade_propose", "league_message"]);

export interface WaitingMove {
  id: string;
  type: string;
  updatedAt: Date;
}

export function outsideExecutorHours(now: Date, tz: string): boolean {
  const { hour } = localParts(now, tz);
  return hour < EXECUTOR_HOURS.from || hour >= EXECUTOR_HOURS.until;
}

/** The pass to start, or nothing. One start per quarter hour (the key), whatever the number of passes that see it. */
export function executorSweep(rows: readonly WaitingMove[], now: Date, tz: string): { actionIds: string[]; idempotencyKey: string } | undefined {
  if (!outsideExecutorHours(now, tz)) return undefined;
  const waiting = rows.filter((r) => {
    const age = now.getTime() - r.updatedAt.getTime();
    return !SLACK_SENDS.has(r.type) && age >= SWEEP_WAIT_MS && age <= SWEEP_MAX_AGE_MS;
  });
  if (!waiting.length) return undefined;
  const slot = new Date(Math.floor(now.getTime() / 900_000) * 900_000).toISOString();
  return { actionIds: waiting.map((r) => r.id).sort(), idempotencyKey: `hawks-execute-sweep|${slot}` };
}

/** The Hawks' and Gwinnett's approved moves the executor has not finished. */
export async function waitingMoves(db: Db): Promise<WaitingMove[]> {
  return db.select({ id: actions.id, type: actions.type, updatedAt: actions.updatedAt }).from(actions).where(and(inArray(actions.leagueId, [...SWEEP_LEAGUES]), eq(actions.status, "submitted")));
}
