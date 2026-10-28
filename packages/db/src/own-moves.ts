/**
 * Moves Kyle builds himself on the site (BUILD-QUEUE item 8, Kyle Oct 27 2026). A lineup he sets holds for its week:
 * the planner keeps it and only swaps out a starter who is ruled out (`heldLineup` feeds `PlanInput.heldLineup`).
 */
import { SITE_ACTOR } from "@fa/core";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "./client";
import { actionEvents, actions } from "./schema";

/**
 * Kyle's own lineup for the period: the newest `set_lineup` the site recorded (its first ledger step by `kyle:site`)
 * that is approved, saved or done by hand. A failed, cancelled or expired one holds nothing.
 */
export async function heldLineup(db: Db, leagueId: string, periodKey: string): Promise<{ actionId: string; lineup: Array<{ slot: string; playerId: string }>; at: Date } | undefined> {
  const rows = await db
    .select({ id: actions.id, payload: actions.payload, createdAt: actions.createdAt })
    .from(actions)
    .innerJoin(actionEvents, and(eq(actionEvents.actionId, actions.id), eq(actionEvents.toStatus, "proposed"), eq(actionEvents.actor, SITE_ACTOR)))
    .where(and(eq(actions.leagueId, leagueId), eq(actions.type, "set_lineup"), eq(actions.periodKey, periodKey), inArray(actions.status, ["submitted", "confirmed", "reported_done"])))
    .orderBy(desc(actions.createdAt))
    .limit(1);
  const row = rows[0];
  const lineup = (row?.payload as { lineup?: Array<{ slot: string; playerId: string }> } | undefined)?.lineup;
  return row && lineup?.length ? { actionId: row.id, lineup, at: row.createdAt } : undefined;
}
