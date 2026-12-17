/**
 * Automation level `auto`: the planner submits a move itself (no Approve) and the executor runs it. The Hawks' lineups
 * since Oct 24 2026; HypeSeason's lineups once its first lineup save is confirmed on Yahoo (Kyle, Oct 27 2026,
 * `automationAfterFirstSave` in leagues.json).
 */
import { AUTO_ACTOR } from "@fa/core";
import { type Db, type FirstStep, actions, executorLeases, transition } from "@fa/db";
import { and, eq, inArray } from "drizzle-orm";

/** Who submits a move at automation level `auto`: the Hawks executor's push says "lineup changed" for these. */
export { AUTO_ACTOR };

/**
 * The row goes straight to `submitted` (no alert, no Approve) and, given `start`, the executor starts now. A row still
 * waiting on Approve from before the level became `auto` (the same lineup alerted earlier) is submitted the same way. A
 * failed start is only logged: the executor's next pass runs every `submitted` row.
 */
export async function autoSubmit(db: Db, actionId: string, deps: { start?: (actionId: string) => Promise<unknown>; reason?: string; warn?: (message: string, data: Record<string, unknown>) => void } = {}): Promise<{ submitted: boolean; started: boolean }> {
  let t = await transition(db, { actionId, from: "proposed", to: "submitted", actor: AUTO_ACTOR, note: deps.reason });
  if (!t.ok && t.reason === "status-mismatch" && t.current === "awaiting_approval") t = await transition(db, { actionId, from: "awaiting_approval", to: "submitted", actor: AUTO_ACTOR, note: deps.reason });
  if (!t.ok) return { submitted: false, started: false };
  return { submitted: true, started: await startAuto(actionId, deps) };
}

/**
 * The same step for `recordIntent`'s `firstStep` (audit R-01): the row is recorded and submitted in one transaction,
 * then the caller starts the executor with `startAuto`.
 */
export const autoFirstStep = (reason?: string): FirstStep => ({ to: "submitted", actor: AUTO_ACTOR, ...(reason !== undefined ? { note: reason } : {}) });

/** Start the executor for a row the planner submitted; a failed start is only a warning (its next pass runs the move). */
export async function startAuto(actionId: string, deps: { start?: (actionId: string) => Promise<unknown>; warn?: (message: string, data: Record<string, unknown>) => void } = {}): Promise<boolean> {
  if (!deps.start) return false;
  try {
    await deps.start(actionId);
    return true;
  } catch (e) {
    deps.warn?.("auto: the executor did not start; its next pass runs the move", { actionId, error: (e as Error).message });
    return false;
  }
}

/**
 * A new lineup for a period closes the period's older lineups still waiting on Kyle (proposed, alerted, awaiting
 * approval), so a stale one cannot be approved later. Approved ones (`submitted`) are left to the Yahoo executor, which
 * closes an older approved lineup unsent once a newer one was submitted automatically.
 */
export async function cancelOpenLineups(db: Db, input: { leagueId: string; periodKey: string; keepId: string; note: string; actor: string }): Promise<string[]> {
  const open = await db
    .select({ id: actions.id, status: actions.status })
    .from(actions)
    .where(and(eq(actions.leagueId, input.leagueId), eq(actions.type, "set_lineup"), eq(actions.periodKey, input.periodKey), inArray(actions.status, ["proposed", "awaiting_approval", "alerted"])));
  const done: string[] = [];
  for (const o of open) {
    if (o.id === input.keepId) continue;
    const r = await transition(db, { actionId: o.id, from: o.status, to: "cancelled", actor: input.actor, note: input.note });
    if (r.ok) done.push(o.id);
  }
  return done;
}

/**
 * A plan run's moves at level `auto` (NFL, `plan-and-alert`): each one submitted by the planner; a lineup also cancels
 * the week's older lineups still waiting on Kyle. Returns the moves submitted now (one already approved, saved or
 * closed is left as it is). The executor finds them on its own: the PC loop asks the ledger every 15 s, the cloud
 * dispatcher every 10 minutes.
 */
export async function submitAutoMoves<A extends { id: string; type: string }>(db: Db, moves: readonly A[], input: { leagueId: string; periodKey: string; reason: string }): Promise<A[]> {
  const submitted: A[] = [];
  for (const m of moves) {
    if (!(await autoSubmit(db, m.id, { reason: input.reason })).submitted) continue;
    submitted.push(m);
    if (m.type === "set_lineup") await cancelOpenLineups(db, { leagueId: input.leagueId, periodKey: input.periodKey, keepId: m.id, note: `superseded by ${m.id}, the lineup saved automatically (${input.reason})`, actor: "planner" });
  }
  return submitted;
}

/** How long since the league's executor started a pass, or undefined when none ever recorded one. */
export async function executorLastPass(db: Db, leagueId: string): Promise<Date | undefined> {
  const [row] = await db.select({ lastPassAt: executorLeases.lastPassAt }).from(executorLeases).where(eq(executorLeases.leagueId, leagueId));
  return row?.lastPassAt ?? undefined;
}

/**
 * The line an auto push ends with: who saves the move, and a warning when that executor has not run lately (the PC loop
 * passes every few minutes, so 20 without one means it is off and nothing will be saved until it is back).
 */
export function autoSaveLine(lastPass: Date | undefined, now: Date, opts: { cloud?: boolean } = {}): string {
  const who = opts.cloud ? "The cloud browser saves it" : "Your PC's executor saves it";
  const tail = "and confirms it from Yahoo's re-read; the site's Activity page shows the result.";
  if (opts.cloud) return `${who} ${tail}`;
  if (!lastPass) return `${who} ${tail} No executor pass is on record: start the PC loop, or nothing is saved.`;
  const minutes = Math.round((now.getTime() - lastPass.getTime()) / 60_000);
  if (minutes <= 20) return `${who} ${tail}`;
  const ago = minutes < 120 ? `${minutes} minutes` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} hours` : `${Math.round(minutes / 1440)} days`;
  return `${who} ${tail} Its last pass was ${ago} ago: start the PC loop, or nothing is saved.`;
}
