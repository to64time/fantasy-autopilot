/**
 * Run the ledger's approved moves on Yahoo. Only rows in status `submitted` are touched (Kyle's
 * Approve tap, or the planner in auto mode, put them there). Each one ends `confirmed` with what the
 * re-read showed, or `failed` with the reason; nothing is retried blindly and nothing is ever
 * marked done without the platform showing it.
 */
import { type ActionType, executionPolicy } from "@fa/core";
import { type Action, type Db, type LeagueSettings, actions, isPaused, leagues, openExceptions, raiseException, transition } from "@fa/db";
import type { PlayerIndex } from "@fa/players";
import type { Ruleset, SlotAssignment } from "@fa/rules";
import { and, eq } from "drizzle-orm";
import type { YahooBrowser } from "./browser";
import { setLineup } from "./lineup";
import { addDrop, type TransactionKind } from "./transactions";
import type { YahooLeagueRef } from "./urls";

export const EXECUTABLE_TYPES: ReadonlySet<ActionType> = new Set(["set_lineup", "add", "drop", "add_drop", "waiver_claim"]);

export interface ExecuteInput {
  leagueId: string;
  ref: YahooLeagueRef;
  season: number;
  ruleset: Ruleset;
  index: PlayerIndex;
  now?: Date;
  actor?: string;
}

export interface ExecuteReport {
  considered: number;
  results: Array<{ actionId: string; type: ActionType; outcome: "confirmed" | "failed" | "skipped"; note: string }>;
}

function weekOf(periodKey: string): number | undefined {
  const m = periodKey.match(/-w(\d{2})$/);
  return m ? Number(m[1]) : undefined;
}

export async function executeSubmitted(db: Db, browser: YahooBrowser, input: ExecuteInput): Promise<ExecuteReport> {
  const now = input.now ?? new Date();
  const actor = input.actor ?? "executor:yahoo";
  const report: ExecuteReport = { considered: 0, results: [] };
  const [league] = await db.select().from(leagues).where(eq(leagues.id, input.leagueId));
  if (!league) throw new Error(`League ${input.leagueId} is not in the database`);
  const settings = (league.settings ?? {}) as LeagueSettings;
  const blocking = await openExceptions(db, input.leagueId);
  const queue = await db.select().from(actions).where(and(eq(actions.leagueId, input.leagueId), eq(actions.status, "submitted"))).orderBy(actions.createdAt);
  for (const a of queue) {
    report.considered++;
    const skip = (note: string) => report.results.push({ actionId: a.id, type: a.type, outcome: "skipped", note });
    if (blocking.length) {
      skip(`open exception(s) block automation: ${blocking.map((e) => e.kind).join(", ")}`);
      continue;
    }
    if (await isPaused(db, input.leagueId, a.type)) {
      skip("paused");
      continue;
    }
    if (executionPolicy(settings.automation?.[a.type]) === "never") {
      await raiseException(db, { leagueId: input.leagueId, actionId: a.id, kind: "ladder", message: `${a.type} is approved in the ledger but the league's automation level for it is ${settings.automation?.[a.type] ?? "unset"}; raise the level or cancel the move.` });
      skip("ladder forbids execution at this automation level");
      continue;
    }
    if (a.approvalExpiresAt && a.approvalExpiresAt < now) {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note: `approval expired at ${a.approvalExpiresAt.toISOString()} before execution` });
      report.results.push({ actionId: a.id, type: a.type, outcome: r.ok ? "failed" : "skipped", note: "approval expired before execution" });
      continue;
    }
    const drop = (a.payload as { drop?: unknown }).drop;
    if (typeof drop === "string" && settings.protectedPlayerIds?.includes(drop)) {
      await raiseException(db, { leagueId: input.leagueId, actionId: a.id, kind: "protected-player", message: `${a.type} would drop protected player ${drop}; the system never drops a protected player. Cancel the move or remove the protection.` });
      skip("would drop a protected player");
      continue;
    }
    if (!EXECUTABLE_TYPES.has(a.type)) {
      await raiseException(db, { leagueId: input.leagueId, actionId: a.id, kind: "unsupported-action", message: `The Yahoo executor cannot run ${a.type} yet; do it on Yahoo and mark it done, or cancel it.` });
      skip(`${a.type} is not executable yet`);
      continue;
    }
    const week = weekOf(a.periodKey);
    if (week === undefined) {
      skip(`period ${a.periodKey} has no week`);
      continue;
    }
    const outcome = a.type === "set_lineup" ? await runOne(db, browser, input, a, week, actor) : await runTransaction(db, browser, input, a, week, actor, settings);
    report.results.push({ actionId: a.id, type: a.type, ...outcome });
  }
  return report;
}

async function runOne(db: Db, browser: YahooBrowser, input: ExecuteInput, a: Action, week: number, actor: string): Promise<{ outcome: "confirmed" | "failed" | "skipped"; note: string }> {
  const payload = a.payload as { lineup?: SlotAssignment[] };
  if (!Array.isArray(payload.lineup)) {
    const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note: "payload has no lineup" });
    return { outcome: r.ok ? "failed" : "skipped", note: "payload has no lineup" };
  }
  const result = await setLineup(browser, { ref: input.ref, leagueId: input.leagueId, period: { season: input.season, week }, ruleset: input.ruleset, index: input.index, lineup: payload.lineup });
  if (result.outcome === "confirmed") {
    const note = result.posted ? `saved and re-read: ${result.moves.map((m) => `${m.key} ${m.from}->${m.to}`).join(", ")}` : "already set on Yahoo (re-read matched, nothing posted)";
    const r = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor, note, platformRef: `${result.url} @ ${result.verifiedAt.toISOString()}` });
    if (r.ok) return { outcome: "confirmed", note };
    return { outcome: "skipped", note: `Yahoo shows the lineup, but the ledger row was no longer submitted (${r.reason})` };
  }
  const note = `${result.posted ? "posted, " : ""}${result.reason}${result.detail ? ` ${JSON.stringify(result.detail)}` : ""}`.slice(0, 2000);
  const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note });
  if (result.posted) {
    await raiseException(db, { leagueId: input.leagueId, actionId: a.id, kind: "unverified-write", message: `A lineup save was posted to Yahoo but the re-read did not confirm it: ${result.reason}. Check the team page before anything else runs.` });
  }
  return { outcome: r.ok ? "failed" : "skipped", note };
}

async function runTransaction(db: Db, browser: YahooBrowser, input: ExecuteInput, a: Action, week: number, actor: string, settings: LeagueSettings): Promise<{ outcome: "confirmed" | "failed" | "skipped"; note: string }> {
  const payload = a.payload as { add?: string | null; drop?: string | null };
  const kind = a.type as TransactionKind;
  const result = await addDrop(browser, {
    ref: input.ref, leagueId: input.leagueId, period: { season: input.season, week }, ruleset: input.ruleset, index: input.index,
    kind, add: payload.add ?? undefined, drop: payload.drop ?? undefined, protectedPlayerIds: settings.protectedPlayerIds,
  });
  if (result.outcome === "confirmed") {
    const note = result.claim
      ? `waiver claim placed for ${result.added}${result.dropped ? ` (dropping ${result.dropped})` : ""}; pending until Yahoo runs waivers`
      : `${result.added ? `added ${result.added}` : ""}${result.added && result.dropped ? ", " : ""}${result.dropped ? `dropped ${result.dropped}` : ""}; re-read shows it`;
    const r = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor, note, platformRef: `${result.url} @ ${result.verifiedAt.toISOString()}` });
    if (r.ok) return { outcome: "confirmed", note };
    return { outcome: "skipped", note: `Yahoo shows the transaction, but the ledger row was no longer submitted (${r.reason})` };
  }
  const note = `${result.posted ? "posted, " : ""}${result.reason}${result.detail ? ` ${JSON.stringify(result.detail)}` : ""}`.slice(0, 2000);
  const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note });
  if (result.posted) {
    await raiseException(db, { leagueId: input.leagueId, actionId: a.id, kind: "unverified-write", message: `A ${a.type} was posted to Yahoo but the re-read did not confirm it: ${result.reason}. Check the team page before anything else runs.` });
  }
  return { outcome: r.ok ? "failed" : "skipped", note };
}
