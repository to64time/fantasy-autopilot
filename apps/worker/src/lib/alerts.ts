/**
 * Which alert a move gets, by the league's ramp-up ladder (leagues.settings.automation, written from
 * leagues.json by pnpm db:seed). A move the PC executor may run (recommend / approve / auto) is alerted with
 * Approve / Reject and waits in `awaiting_approval`; Approve puts it in `submitted` and the executor runs it. A
 * move the ladder does not allow is alerted with Open Yahoo / Done / Skip and waits in `alerted`.
 */
import { executionPolicy } from "@fa/core";
import type { LeagueSettings } from "@fa/db";
/** The moves at automation level `auto`: the planner submits them itself, with a push instead of an Approve alert. */
export function autoMoves<A extends { type: string }>(actions: readonly A[], settings: LeagueSettings): A[] {
  return actions.filter((a) => executionPolicy(settings.automation?.[a.type as keyof NonNullable<LeagueSettings["automation"]>]) === "auto");
}

/** Alerted moves grouped by what the ladder lets the executor do with them: Approve/Reject for executable ones, Done/Skip for the rest. */
export function splitByPolicy<A extends { type: string }>(actions: readonly A[], settings: LeagueSettings): Array<{ mode: "approve" | "manual"; actions: A[] }> {
  const approve = actions.filter((a) => executionPolicy(settings.automation?.[a.type as keyof NonNullable<LeagueSettings["automation"]>]) !== "never");
  const manual = actions.filter((a) => !approve.includes(a));
  const out: Array<{ mode: "approve" | "manual"; actions: A[] }> = [];
  if (approve.length) out.push({ mode: "approve", actions: approve });
  if (manual.length) out.push({ mode: "manual", actions: manual });
  return out;
}
