/**
 * What holds an approved move (audit Dec 22 2026, U-01): the Stop button, a pause on the league or the move's type, or
 * an open exception that blocks the league. Every executor skips such a move and leaves it approved, so an Approve's
 * answer and the to-do's "Waiting to run" card say so plainly instead of "Saving it now". The rules are the executors'
 * own: `@fa/db` isPaused (a pause with no league stops every league) and openExceptions (an exception with no league
 * holds every league; `blocks: false` and the never-blocking kinds hold nothing). A message sent as Kyle on Slack
 * (`trade_propose`, `league_message` outside Yahoo: lib/pitch-send.ts in the worker) checks only the pauses.
 *
 * `holdReason` (lib/todo.ts, beside the to-do it also serves) is pure, so the rules are tested without a database;
 * `holdsFor` reads the state for a tap's answer.
 */
import { type Db, actions, exceptions, leagues, pauses } from "@fa/db";
import { eq, inArray, isNull } from "drizzle-orm";
import { type HoldState, holdReason } from "./todo";
import { staleExecutorLine, wakeLine } from "./wake";

export { type HoldState, holdReason };

/** The hold of each move, by id; a move nothing holds is left out. Never throws: a failed read holds nothing (logged). */
export async function holdsFor(db: Db, ids: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ids.length) return out;
  try {
    const [rows, open, openPauses] = await Promise.all([
      db.select({ id: actions.id, leagueId: actions.leagueId, type: actions.type, platform: leagues.platform, name: leagues.name }).from(actions).innerJoin(leagues, eq(leagues.id, actions.leagueId)).where(inArray(actions.id, [...ids])),
      db.select({ leagueId: exceptions.leagueId, kind: exceptions.kind, blocks: exceptions.blocks }).from(exceptions).where(eq(exceptions.status, "open")),
      db.select({ leagueId: pauses.leagueId, actionType: pauses.actionType }).from(pauses).where(isNull(pauses.clearedAt)),
    ]);
    const state: HoldState = { pauses: openPauses, exceptions: open, platforms: new Map(rows.map((r) => [r.leagueId, r.platform])), names: new Map(rows.map((r) => [r.leagueId, r.name])) };
    for (const r of rows) {
      const why = holdReason(r, state);
      if (why) out.set(r.id, why);
    }
  } catch (e) {
    console.error(`holds: reading what holds the moves failed: ${(e as Error).message}`);
  }
  return out;
}

/** The sentence for the approved moves something holds: "" when none is held. */
export function heldText(approved: readonly string[], holds: ReadonlyMap<string, string>): string {
  const held = approved.filter((id) => holds.has(id));
  if (!held.length) return "";
  const reasons = [...new Set(held.map((id) => holds.get(id)!))].join("; ");
  const later = "It runs once that is cleared, if its time has not run out; Cancel it on the to-do if it should not.";
  if (held.length === approved.length) return ` But nothing runs yet: ${reasons}. ${later}`;
  return ` ${held.length} of the ${approved.length} approved will not run yet: ${reasons}. ${later}`;
}

/**
 * The end of an Approve's answer, for the site, the alert link and Slack's button: what holds a move first, then for the
 * rest the wake line ("Saving it now" / "next pass") and the PC loop's warning (lib/wake.ts). `wake: false` leaves the
 * wake line out (a move Kyle built on the site, whose own answer already says when it runs).
 */
export async function afterApproveText(db: Db, approved: readonly string[], woken: readonly string[], now: Date = new Date(), opts: { wake?: boolean } = {}): Promise<string> {
  if (!approved.length) return "";
  const holds = await holdsFor(db, approved);
  const free = approved.filter((id) => !holds.has(id));
  const freeWoken = woken.filter((id) => free.includes(id));
  const wake = opts.wake === false ? "" : wakeLine(free.length, freeWoken.length);
  return `${heldText(approved, holds)}${wake}${free.length ? await staleExecutorLine(db, free, freeWoken, now) : ""}`;
}
