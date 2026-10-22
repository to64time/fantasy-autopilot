/**
 * Runs the Hawks' approved lineups on Fantrax. Every 15 minutes, 9 AM - 7 PM Pacific: each `submitted` set_lineup row
 * for the Hawks goes through `setLineup` (preview, execute, re-read) in a Browserless browser holding Kyle's cookie
 * (never directly from Trigger.dev: lib/browserless.ts); it ends `confirmed` with what the re-read showed, or `failed`
 * with the reason. A row whose day is over, or whose approval expired, is not run. A browser opens only for a row that
 * passed every check, so a run with nothing approved costs no Browserless time. Nothing is retried blindly: a failed row
 * stays failed and the next plan proposes afresh.
 */
import { logger, schedules } from "@trigger.dev/sdk";
import { type FantraxClient, FantraxBrowserUnavailableError, setLineup } from "@fa/connector-fantrax";
import { executionPolicy } from "@fa/core";
import { type Db, type LeagueSettings, actions, leagues, openPostgres, isPaused, openExceptions, raiseException, transition } from "@fa/db";
import { easternDay } from "@fa/ingest";
import type { SlotAssignment } from "@fa/rules";
import { and, eq } from "drizzle-orm";
import { env } from "../lib/env";
import { type FantraxSession, archiveFantraxRoster, fantraxSignInStop, hawksConfig, openFantrax } from "../lib/hawks";
import { HAWKS_LEAGUE_ID } from "./hawks-daily";

export interface HawksExecuteReport {
  considered: number;
  results: Array<{ actionId: string; outcome: "confirmed" | "failed" | "skipped"; note: string }>;
}

export async function executeHawksSubmitted(db: Db, deps: { client: () => FantraxClient; now?: Date }): Promise<HawksExecuteReport> {
  const now = deps.now ?? new Date();
  const today = easternDay(now);
  const actor = "executor:fantrax";
  const report: HawksExecuteReport = { considered: 0, results: [] };
  const [league] = await db.select().from(leagues).where(eq(leagues.id, HAWKS_LEAGUE_ID));
  if (!league) return report;
  const settings = (league.settings ?? {}) as LeagueSettings;
  const blocking = await openExceptions(db, HAWKS_LEAGUE_ID);
  const queue = await db.select().from(actions).where(and(eq(actions.leagueId, HAWKS_LEAGUE_ID), eq(actions.status, "submitted"), eq(actions.type, "set_lineup"))).orderBy(actions.createdAt);
  const { ruleset } = hawksConfig();
  let client: FantraxClient | undefined;
  for (const a of queue) {
    report.considered++;
    const skip = (note: string) => report.results.push({ actionId: a.id, outcome: "skipped", note });
    if (blocking.length) {
      skip(`open exception(s) block automation: ${blocking.map((e) => e.kind).join(", ")}`);
      continue;
    }
    if (await isPaused(db, HAWKS_LEAGUE_ID, "set_lineup")) {
      skip("paused");
      continue;
    }
    if (executionPolicy(settings.automation?.set_lineup) === "never") {
      await raiseException(db, { leagueId: HAWKS_LEAGUE_ID, actionId: a.id, kind: "ladder", message: `set_lineup is approved in the ledger but the Hawks' automation level for it is ${settings.automation?.set_lineup ?? "unset"}; raise the level or cancel the move.` });
      skip("ladder forbids execution at this automation level");
      continue;
    }
    const rowDay = a.periodKey.slice(-10);
    if (rowDay < today) {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "expired", actor, note: `approved for ${rowDay}; it is ${today}: not run` });
      skip(r.ok ? `expired: ${rowDay} is over` : `stale day ${rowDay}, could not expire (${r.reason})`);
      continue;
    }
    if (a.approvalExpiresAt && a.approvalExpiresAt < now) {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note: `approval expired at ${a.approvalExpiresAt.toISOString()} before execution` });
      report.results.push({ actionId: a.id, outcome: r.ok ? "failed" : "skipped", note: "approval expired before execution" });
      continue;
    }
    const payload = a.payload as { lineup?: SlotAssignment[]; fantraxPeriod?: number; teamId?: string; moves?: Array<{ playerId: string; name: string; tipoff?: string }> };
    const started = (payload.moves ?? []).filter((m) => m.tipoff && Date.parse(m.tipoff) <= now.getTime());
    if (started.length) {
      // Fantrax locks a player at his game's tip-off; a move for him now would be refused or, worse, applied to tomorrow.
      const note = `game already started for ${started.map((m) => m.name).join(", ")}: the lineup is locked by the schedule; the next plan proposes afresh`;
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note });
      report.results.push({ actionId: a.id, outcome: r.ok ? "failed" : "skipped", note });
      continue;
    }
    if (!Array.isArray(payload.lineup) || !payload.lineup.length) {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note: "payload has no lineup" });
      report.results.push({ actionId: a.id, outcome: r.ok ? "failed" : "skipped", note: "payload has no lineup" });
      continue;
    }
    let result;
    try {
      client ??= deps.client();
      const reads: Array<{ phase: "before" | "after"; data: unknown }> = [];
      result = await setLineup(client, { ruleset, lineup: payload.lineup.filter((x) => x.slot !== "IR"), period: payload.fantraxPeriod, onRead: (phase, data) => reads.push({ phase, data }) });
      // Both reads on record: the roster as Fantrax showed it before the change and after (a game-day read may hold the first locked rows).
      for (const r of reads) await archiveFantraxRoster(db, { data: r.data, date: rowDay, now: new Date(), teamId: payload.teamId ?? "", read: r.phase === "before" ? "execute-before" : "execute-after", actionId: a.id });
    } catch (e) {
      if (e instanceof FantraxBrowserUnavailableError) {
        // Thrown before any request: nothing reached Fantrax, so the row stays approved for the next run.
        skip(`Browserless unavailable, nothing sent; the move stays approved for the next run (${e.message})`);
        break;
      }
      const stop = fantraxSignInStop(e, "executor");
      if (!stop) throw e;
      await raiseException(db, { leagueId: HAWKS_LEAGUE_ID, actionId: a.id, kind: stop.kind, message: stop.message });
      skip(stop.skipped === "no-cookie" ? "no Fantrax cookie" : stop.skipped === "no-browser" ? "no Browserless token" : "login required");
      break;
    }
    if (result.outcome === "confirmed") {
      const note = result.posted ? `confirmed from the re-read: ${result.moves.map((m) => `${m.name} ${m.from}→${m.to}`).join(", ")}` : "already in place on Fantrax (nothing posted)";
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor, note, platformRef: `fantrax period ${result.period} @ ${result.verifiedAt.toISOString()}` });
      report.results.push({ actionId: a.id, outcome: r.ok ? "confirmed" : "skipped", note });
      continue;
    }
    const note = `${result.reason}${result.detail ? ` ${JSON.stringify(result.detail).slice(0, 300)}` : ""}`;
    const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note });
    if (result.posted) {
      await raiseException(db, { leagueId: HAWKS_LEAGUE_ID, actionId: a.id, kind: "unverified-write", message: `A lineup was posted to Fantrax but could not be confirmed: ${note}. Check the roster page before anything else runs.` });
    }
    report.results.push({ actionId: a.id, outcome: r.ok ? "failed" : "skipped", note });
  }
  return report;
}

export const hawksExecute = schedules.task({
  id: "hawks-execute",
  cron: { pattern: "*/15 9-19 * * *", timezone: "America/Los_Angeles" },
  run: async () => {
    const { db, close } = openPostgres(env.databaseUrl());
    let fx: FantraxSession | undefined;
    try {
      const report = await executeHawksSubmitted(db, { client: () => (fx ??= openFantrax({ allowWrites: true })).client });
      if (report.considered) logger.info("hawks execute", { ...report, browserlessConnections: fx?.connections() ?? 0 });
      return report;
    } finally {
      await fx?.close();
      await close();
    }
  },
});
