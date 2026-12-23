/**
 * The jobs' door to the autopilot (Phase 0, Dec 6 2026): read the policy, ask `decide` with the state read from the
 * database (the Stop button and any pause), and journal the verdict. A journal write that fails never stops the job
 * that asked: the move goes on as the job's own rules say, and the miss is logged.
 */
import { readFileSync } from "node:fs";
import { DAILY_CAP_EXEMPT, type Move, type Policy, type State, type Verdict, decide, loadPolicy } from "@fa/autopilot";
import type { ActionType } from "@fa/core";
import { type Db, autoActsSince, isLeaguePaused, isPaused, recordDecision } from "@fa/db";
import { repoFile } from "./env";

let cached: Policy | undefined;
export function autopilotPolicy(): Policy {
  return (cached ??= loadPolicy(JSON.parse(readFileSync(repoFile("leagues/autopilot.json"), "utf8"))));
}

/** The start of a time's Pacific day (on a day the clocks change, an hour off at most). */
export function pacificDayStart(now: Date): Date {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" }).formatToParts(now);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return new Date(Math.floor(now.getTime() / 1_000) * 1_000 - (n("hour") * 3_600 + n("minute") * 60 + n("second")) * 1_000);
}

/**
 * The day's count of automatic moves for a kind the policy's `autoMovesPerDay` applies to (audit H-03): today's `act`
 * verdicts in the journal, lineups and reads aside. Undefined when the kind is exempt, the league has no such limit,
 * or the count could not be read (then `decide` holds the move for Approve and says so).
 */
async function autoMovesToday(db: Db, policy: Policy, move: Move, now: Date, warn?: (m: string, d?: Record<string, unknown>) => void): Promise<number | undefined> {
  if (DAILY_CAP_EXEMPT.has(move.kind) || policy.leagues[move.leagueId]?.limits.autoMovesPerDay === undefined) return undefined;
  try {
    return await autoActsSince(db, move.leagueId, pacificDayStart(now), [...DAILY_CAP_EXEMPT]);
  } catch (e) {
    warn?.("autopilot daily count failed", { error: e instanceof Error ? e.message : String(e), kind: move.kind });
    return undefined;
  }
}

/**
 * Decide on a move and journal it. `actionType` names the ledger's pause scope when the move has a ledger type. `now` is
 * the run's own clock, required (audit Dec 22 2026, H-04: callers that passed none had quiet hours and follow-up gaps
 * judged on the machine's clock). The database's pause and that clock are applied after the caller's `state`, so no
 * state a caller passes can lift Stop or move the time (the caller's state used to be spread over them).
 */
export async function decideAndRecord(
  db: Db,
  move: Move,
  opts: { source: string; now: Date; actionType?: ActionType; actionId?: string; facts?: unknown; state?: Partial<Omit<State, "now" | "paused">>; warn?: (m: string, d?: Record<string, unknown>) => void; policy?: Policy },
): Promise<Verdict & { journalId?: string }> {
  const paused = opts.actionType ? await isPaused(db, move.leagueId, opts.actionType) : await isLeaguePaused(db, move.leagueId);
  const policy = opts.policy ?? autopilotPolicy();
  const now = opts.now;
  const counted = opts.state?.autoMovesToday ?? (await autoMovesToday(db, policy, move, now, opts.warn));
  const verdict = decide(policy, move, { ...opts.state, now, paused, ...(counted !== undefined ? { autoMovesToday: counted } : {}) });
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
