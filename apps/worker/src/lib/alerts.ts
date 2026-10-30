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

/**
 * The push when open exceptions hold a league's run (Oct 29 2026: the Week 8 T-90's failed alert held HypeSeason, and
 * nothing said so): which run, what holds it, and where to clear it. While they are open no move is proposed and no
 * approved move is saved, by either executor.
 */
export function heldPush(leagueId: string, reason: string, blocking: ReadonlyArray<{ kind: string; message: string }>): { title: string; body: string } {
  const cut = (m: string) => (m.length > 160 ? `${m.slice(0, 159)}…` : m);
  const lines = blocking.map((e) => `• ${e.kind}: ${cut(e.message)}`);
  return {
    title: `${leagueId}: ${reason} held, nothing proposed`,
    body: `${blocking.length === 1 ? "An open exception holds" : `${blocking.length} open exceptions hold`} every move:\n${lines.join("\n")}\nResolve ${blocking.length === 1 ? "it" : "them"} on the site's Exceptions page; until then no lineup is proposed and no approved move is saved.`,
  };
}
