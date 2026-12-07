/**
 * The jobs' door to the autopilot (Phase 0, Dec 6 2026): read the policy, ask `decide` with the state read from the
 * database (the Stop button and any pause), and journal the verdict. A journal write that fails never stops the job
 * that asked: the move goes on as the job's own rules say, and the miss is logged.
 */
import { readFileSync } from "node:fs";
import { type Move, type Policy, type State, type Verdict, decide, loadPolicy } from "@fa/autopilot";
import type { ActionType } from "@fa/core";
import { type Db, isLeaguePaused, isPaused, recordDecision } from "@fa/db";
import { repoFile } from "./env";

let cached: Policy | undefined;
export function autopilotPolicy(): Policy {
  return (cached ??= loadPolicy(JSON.parse(readFileSync(repoFile("leagues/autopilot.json"), "utf8"))));
}

/** Decide on a move and journal it. `actionType` names the ledger's pause scope when the move has a ledger type. */
export async function decideAndRecord(
  db: Db,
  move: Move,
  opts: { source: string; actionType?: ActionType; actionId?: string; facts?: unknown; state?: Partial<State>; warn?: (m: string, d?: Record<string, unknown>) => void; policy?: Policy },
): Promise<Verdict & { journalId?: string }> {
  const paused = opts.actionType ? await isPaused(db, move.leagueId, opts.actionType) : await isLeaguePaused(db, move.leagueId);
  const verdict = decide(opts.policy ?? autopilotPolicy(), move, { now: new Date(), paused, ...opts.state });
  try {
    const journalId = await recordDecision(db, {
      leagueId: move.leagueId,
      kind: move.kind,
      subject: move.subject,
      tier: verdict.tier,
      outcome: verdict.outcome,
      reasons: verdict.reasons,
      facts: opts.facts ?? null,
      dueAt: verdict.until,
      actionId: opts.actionId,
      source: opts.source,
    });
    return { ...verdict, journalId };
  } catch (e) {
    opts.warn?.("autopilot journal write failed", { error: e instanceof Error ? e.message : String(e), kind: move.kind });
  }
  return verdict;
}
