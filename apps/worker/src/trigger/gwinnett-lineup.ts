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
import { composeAlert } from "@fa/notify";
import { secondTapFor } from "../lib/alerts";
import { fetchJsonsInBrowser } from "../lib/browserless";
import { env } from "../lib/env";
import { GWINNETT, GWINNETT_LINEUP_TASK, GwinnettRunError, gwinnettFailureMessage, runGwinnettLineup } from "../lib/gwinnett";
import { openFods } from "../lib/hawks-reads";
import { fodsSessionState } from "../lib/fods-session";
import { push } from "../lib/push";
import { armWakeup } from "../lib/wake";
import { type BookedRun, recordHeartbeat } from "../lib/watchdog";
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
    // A pickup bid asks "Yes, send it" on its Approve; a lineup or roster move stays one tap (audit U-09).
    secondTap: a.mode === "approve" && (await secondTapFor(db, [a.actionId])),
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
  run: async (payload: { kind?: "morning" | "follow-up"; reason?: string; attempt?: number } | undefined) => {
    const kind = payload?.kind ?? "morning";
    const { db, close } = openPostgres(env.databaseUrl());
    // The run's heartbeat (audit R-04): the watchdog matches it to the booking by its reason, and reads the runs this
    // one booked (the later slates, a retry) from it. A run that is killed leaves none, which is what the watchdog tells.
    const beat = (b: { outcome: string; booked?: Array<{ at: string; reason: string }>; error?: string }) =>
      recordHeartbeat(
        db,
        {
          task: GWINNETT_LINEUP_TASK,
          leagueId: GWINNETT,
          // The planner's late booking counts only a morning run's heartbeat (audit BUG-069).
          kind,
          ...(payload?.reason ? { reason: payload.reason } : {}),
          outcome: b.outcome,
          ...(b.booked?.length ? { booked: b.booked.map((x): BookedRun => ({ league: GWINNETT, task: GWINNETT_LINEUP_TASK, at: x.at, reason: x.reason })) } : {}),
          // A failed run tells Kyle itself (its own exception and push below).
          ...(b.error ? { ok: false, error: b.error.slice(0, 300), told: true } : {}),
          now: new Date(),
          tz: env.timezone(),
        },
        { warn: (m, d) => logger.warn(m, d) },
      );
    try {
      const state = await fodsSessionState(db, { warn: (m, d) => logger.warn(m, d ?? {}) });
      const r = await runGwinnettLineup(db, {
        now: new Date(),
        kind,
        ...(payload?.attempt ? { attempt: payload.attempt } : {}),
        fetchJsons: (urls) => fetchJsonsInBrowser(urls, { userAgent: env.fantraxUserAgent() }),
        openFods: () => openFods({ writes: ["baseball-lineup"], state }),
        notify: (p) => notifyGwinnett(db, p),
        book: async (b) => {
          const idempotencyKey = await idempotencyKeys.create(b.idempotencyKey, { scope: "global" });
          // A retry of a failed morning is a morning run again (it does what the morning does); the rest are later slates.
          await tasks.trigger<typeof gwinnettLineup>(
            GWINNETT_LINEUP_TASK,
            { kind: b.kind ?? "follow-up", reason: b.reason, ...(b.attempt ? { attempt: b.attempt } : {}) },
            { ...(b.at.getTime() > Date.now() ? { delay: b.at } : {}), idempotencyKey },
          );
        },
        arm: (actionId, expiresAt) => armWakeup(db, { actionId, taskId: HAWKS_EXECUTE_NOW, expiresAt, warn: (m, d) => logger.warn(m, d) }),
        warn: (m, d) => logger.warn(m, d ?? {}),
      });
      logger.info("gwinnett lineup", { kind, reason: payload?.reason, ...r });
      await resolveOpenExceptions(db, GWINNETT, GWINNETT_LINEUP_EXCEPTION, "the next lineup run went through").catch(() => undefined);
      await beat({ outcome: r.outcome ?? "done", booked: r.bookedRuns });
      return r;
    } catch (e) {
      // What the push says is what happened (audit R-02, B-20): whether the lineup was saved before the stop, and when
      // the next try is (the later slates and the retry the run booked before it threw), never a "next run" that is not booked.
      const message = gwinnettFailureMessage(e);
      const info = e instanceof GwinnettRunError ? e.info : undefined;
      const saved = info?.lineup?.outcome === "saved" || info?.lineup?.outcome === "unchanged";
      logger.error("gwinnett lineup failed", { kind, error: (e as Error).message });
      // One exception a failure: the day and the reason are in the message, so each failed run of a day is told once.
      const raised = await raiseException(db, { leagueId: GWINNETT, kind: GWINNETT_LINEUP_EXCEPTION, message, blocks: false }).catch(() => undefined);
      // A retry that failed and booked the next retry stays quiet: the first failure's push named the retries, and the
      // last one to fail says that none is left.
      const retryAhead = (payload?.attempt ?? 1) > 1 && !!info?.booked.some((x) => x.kind === "morning");
      if (raised?.created && !retryAhead) await notifyGwinnett(db, { kind: "gwinnett-lineup-failed", title: saved ? "Gwinnett's run stopped after the lineup" : "Gwinnett lineup not set", body: message, mode: "info", priority: 4 }).catch(() => undefined);
      await beat({ outcome: "failed", booked: info?.booked.map((b) => ({ at: b.at.toISOString(), reason: b.reason })), error: (e as Error).message });
      return { failed: message };
    } finally {
      await close();
    }
  },
});
