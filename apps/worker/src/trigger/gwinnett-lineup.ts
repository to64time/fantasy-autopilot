/**
 * Gwinnett's lineup runs (Kyle, Dec 11 2026, his card "Lineups auto, pickups on Approve"; docs/BASEBALL-LINEUPS.md;
 * lib/gwinnett.ts). No schedule of its own: `daily-planner` books the morning run on each regular-season day (and on
 * each of the 7 days before Opening Day, a spring roster check: the call-ups only, docs/BASEBALL-SPRING.md), and the
 * morning run books the day's later slates. One Browserless browser at a time with the Hawks' reads and executor (the
 * same concurrency slot): MLB's schedule through one connection, FODS's Lineup page in the cloud browser with the
 * stored login, the lineup write and nothing else allowed.
 */
import { idempotencyKeys, logger, task, tasks } from "@trigger.dev/sdk";
import { openPostgres, raiseException, resolveOpenExceptions } from "@fa/db";
import { LoginRequiredError } from "@fa/connector-fods";
import { composeAlert } from "@fa/notify";
import { fetchJsonsInBrowser } from "../lib/browserless";
import { env } from "../lib/env";
import { GWINNETT, GWINNETT_LINEUP_TASK, runGwinnettLineup } from "../lib/gwinnett";
import { openFods } from "../lib/hawks-reads";
import { fodsSessionState } from "../lib/fods-session";
import { push } from "../lib/push";
import { armWakeup } from "../lib/wake";
import { HAWKS_EXECUTE_NOW } from "./hawks-daily";
import { hawksExecutorLimit } from "./hawks-execute";

export const GWINNETT_LINEUP_EXCEPTION = "gwinnett-lineup-failed";
const FODS_LINEUP = "https://frontofficedynastysports.com/baseball/lineup";

/** A push about Gwinnett: Approve links for a move that waits on Kyle, the site or FODS to open. */
export async function notifyGwinnett(
  db: Parameters<typeof push>[0],
  a: { kind: string; title: string; body: string; mode: "approve" | "manual" | "info"; actionId?: string; expiresAt?: Date; priority?: 1 | 2 | 3 | 4 | 5 },
): Promise<void> {
  const path = a.actionId ? `/l/${GWINNETT}/activity/${a.actionId}` : `/l/${GWINNETT}/lineup`;
  const expiresAt = a.expiresAt ?? new Date(Date.now() + 8 * 3_600_000);
  const alert = composeAlert({
    title: a.title,
    body: a.body,
    actionId: a.actionId,
    mode: a.mode,
    platformUrl: a.mode === "info" ? `${env.approvalBaseUrl()}${path}` : FODS_LINEUP,
    platformLabel: a.mode === "info" ? "Open the site" : "Open FODS",
    approvalBaseUrl: env.approvalBaseUrl(),
    secret: env.approvalSecret(),
    expiresAt,
    ntfyTopic: env.ntfyTopic(),
    priority: a.priority,
  });
  alert.ntfy.tags = ["baseball"];
  const group = a.mode === "info" ? "outcome" : "decision";
  await push(db, { leagueId: GWINNETT, group, kind: a.kind, path, ...(a.actionId ? { actionId: a.actionId } : {}), ...(a.mode === "info" ? {} : { dueBy: expiresAt }) }, alert, { warn: (m, d) => logger.warn(m, d) });
}

export const gwinnettLineup = task({
  id: GWINNETT_LINEUP_TASK,
  concurrency: hawksExecutorLimit,
  retry: { maxAttempts: 1 },
  maxDuration: 600,
  run: async (payload: { kind?: "morning" | "follow-up"; reason?: string } | undefined) => {
    const kind = payload?.kind ?? "morning";
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const state = await fodsSessionState(db, { warn: (m, d) => logger.warn(m, d ?? {}) });
      const r = await runGwinnettLineup(db, {
        now: new Date(),
        kind,
        fetchJsons: (urls) => fetchJsonsInBrowser(urls, { userAgent: env.fantraxUserAgent() }),
        openFods: () => openFods({ writes: ["baseball-lineup"], state }),
        notify: (p) => notifyGwinnett(db, p),
        book: async (b) => {
          const idempotencyKey = await idempotencyKeys.create(b.idempotencyKey, { scope: "global" });
          await tasks.trigger<typeof gwinnettLineup>(GWINNETT_LINEUP_TASK, { kind: "follow-up", reason: b.reason }, { delay: b.at, idempotencyKey });
        },
        arm: (actionId, expiresAt) => armWakeup(db, { actionId, taskId: HAWKS_EXECUTE_NOW, expiresAt, warn: (m, d) => logger.warn(m, d) }),
        warn: (m, d) => logger.warn(m, d ?? {}),
      });
      logger.info("gwinnett lineup", { kind, reason: payload?.reason, ...r });
      await resolveOpenExceptions(db, GWINNETT, GWINNETT_LINEUP_EXCEPTION, "the next lineup run went through").catch(() => undefined);
      return r;
    } catch (e) {
      const signIn = e instanceof LoginRequiredError;
      const message = signIn
        ? "FODS asked for a sign-in the stored login did not get past: Gwinnett's lineup was not set. The next run tries again; if it keeps failing, sign in on FODS and check the stored login."
        : `Gwinnett's lineup run stopped: ${(e as Error).message.slice(0, 300)}. Nothing was saved by it; the next run tries again.`;
      logger.error("gwinnett lineup failed", { kind, error: (e as Error).message });
      const raised = await raiseException(db, { leagueId: GWINNETT, kind: GWINNETT_LINEUP_EXCEPTION, message, blocks: false, dedupeOn: "" }).catch(() => undefined);
      if (raised?.created) await notifyGwinnett(db, { kind: "gwinnett-lineup-failed", title: "Gwinnett lineup not set", body: message, mode: "info", priority: 4 }).catch(() => undefined);
      return { failed: message };
    } finally {
      await close();
    }
  },
});
