/**
 * The rival bid watch's passes between mornings (Kyle, Dec 16 2026: "lets do all of them. take your time and build them
 * correct"; docs/BASEBALL-BID-WATCH.md; lib/baseball-bid-watch-pass.ts). A task of its own with no schedule: started by
 * the Hawks executor's pass at a due slot (a key for the slot in the global scope), or booked by the run before it as a
 * delayed run before the first live auction's end. One Browserless browser at a time with the Hawks' reads, the desk and
 * the moves run (the same concurrency slot). Reads FODS's two AAA league pages in the read-only cloud browser; every bid
 * it proposes is a ledger row on Kyle's to-do, placed only after his Approve (the executor's pass).
 */
import { idempotencyKeys, logger, task, tasks } from "@trigger.dev/sdk";
import { openPostgres } from "@fa/db";
import { env } from "../lib/env";
import { withHeartbeat } from "../lib/watchdog";
import { openFods } from "../lib/hawks-reads";
import { fodsSessionState } from "../lib/fods-session";
import { armWakeup } from "../lib/wake";
import { BASEBALL_BID_WATCH_TASK } from "../lib/baseball-bid-watch";
import { runBidWatchPass } from "../lib/baseball-bid-watch-pass";
import { notifyGwinnett } from "../lib/baseball-moves";
import { HAWKS_EXECUTE_NOW } from "./hawks-daily";
import { hawksExecutorLimit } from "./hawks-execute";

export const baseballBidWatch = task({
  id: BASEBALL_BID_WATCH_TASK,
  // The same slot as the Hawks executor, the desk and the moves run: one Browserless browser at a time.
  concurrency: hawksExecutorLimit,
  retry: { maxAttempts: 1 },
  maxDuration: 300,
  run: async (payload: { slot?: string; end?: string; reason?: string; force?: boolean } | undefined) =>
    withHeartbeat(
      {
        task: BASEBALL_BID_WATCH_TASK,
        leagueId: null,
        ...(payload?.reason ? { reason: payload.reason } : {}),
        databaseUrl: env.databaseUrl(),
        tz: env.timezone(),
        warn: (m, d) => logger.warn(m, d),
      },
      async () => {
        const { db, close } = openPostgres(env.databaseUrl());
        try {
          const warn = (m: string, d?: Record<string, unknown>) => logger.warn(m, d);
          // The kept FODS session and whether the login is on hold (the audit's shared session, as the other FODS jobs).
          const state = await fodsSessionState(db, { warn: (m, d) => logger.warn(m, d ?? {}) });
          const r = await runBidWatchPass(db, {
            now: new Date(),
            ...(payload?.slot ? { slot: payload.slot } : {}),
            ...(payload?.end ? { end: payload.end } : {}),
            openFods: () => openFods({ state }),
            notify: (p) => notifyGwinnett(db, { ...p, group: p.mode === "approve" ? "decision" : "intel", kind: p.kind ?? "baseball-bid-watch" }, { warn }),
            arm: (id, expiresAt) => armWakeup(db, { actionId: id, taskId: HAWKS_EXECUTE_NOW, expiresAt, warn }),
            book: async (b) => {
              const idempotencyKey = await idempotencyKeys.create(`baseball-bid-watch-${b.key}`, { scope: "global" });
              await tasks.trigger<typeof baseballBidWatch>(BASEBALL_BID_WATCH_TASK, { end: b.key, reason: `before the auction that ends ${b.endsAt}` }, { delay: b.at, idempotencyKey });
            },
            warn,
            ...(payload?.force ? { force: true } : {}),
          });
          logger.info("bid watch pass", { reason: payload?.reason, ...r });
          return { skipped: r.skipped, key: r.key, recorded: r.recorded.length, superseded: r.superseded, booked: r.booked };
        } finally {
          await close();
        }
      },
    ),
});
