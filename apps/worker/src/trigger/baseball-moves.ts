/**
 * Gwinnett's offseason moves, once a morning (Kyle, Dec 11 2026: "Offseason autopilot"; docs/BASEBALL-OFFSEASON-AUTOPILOT.md;
 * lib/baseball-moves.ts). A task of its own, started by the Hawks executor's first pass that finds today's desk read,
 * with a key for the day in the global scope (a plain string from inside a task is scoped to that run in Trigger.dev
 * v4, which made the desk run hourly: PR #246) and a stored-plan guard. No schedule of its own. One Browserless browser
 * at a time with the Hawks' reads and the desk (the same concurrency slot). Reads FODS in the read-only cloud browser;
 * every move it finds is a ledger row on Kyle's to-do, placed only after his Approve (the executor's pass).
 */
import { idempotencyKeys, logger, task, tasks } from "@trigger.dev/sdk";
import { openPostgres } from "@fa/db";
import { env } from "../lib/env";
import { tomorrowBy, withHeartbeat } from "../lib/watchdog";
import { openFods } from "../lib/hawks-reads";
import { fodsSessionState } from "../lib/fods-session";
import { armWakeup } from "../lib/wake";
import { BASEBALL_MOVES_TASK, movesActiveOn, notifyGwinnett, runBaseballMoves } from "../lib/baseball-moves";
import { BASEBALL_BID_WATCH_TASK } from "../lib/baseball-bid-watch";
import type { baseballBidWatch } from "./baseball-bid-watch";
import { HAWKS_EXECUTE_NOW } from "./hawks-daily";
import { hawksExecutorLimit } from "./hawks-execute";

export const baseballMoves = task({
  id: BASEBALL_MOVES_TASK,
  // The same slot as the Hawks executor and the desk: one Browserless browser at a time.
  concurrency: hawksExecutorLimit,
  retry: { maxAttempts: 1 },
  maxDuration: 300,
  run: async (payload: { reason?: string; force?: boolean } | undefined) => 
    withHeartbeat(
      {
        task: BASEBALL_MOVES_TASK,
        leagueId: null,
        ...(payload?.reason ? { reason: payload.reason } : {}),
        databaseUrl: env.databaseUrl(),
        tz: env.timezone(),
        warn: (m, d) => logger.warn(m, d),
        // The watchdog's view (audit R-04): a run that throws leaves no heartbeat, and the next one is due tomorrow
        // (the Hawks executor starts it after the desk's morning read) while the offseason plan is still active.
        // A run that found no desk read with Gwinnett's roster (audit R-02), or stopped at FODS's sign-in (audit BUG-027),
        // is a failed run, already told.
        beat: (out) => {
          const next = tomorrowBy(new Date(), env.timezone(), "13:00");
          return { ...(out.noRoster || out.signIn ? { ok: false, error: String(out.skipped).slice(0, 300), told: true } : {}), ...(movesActiveOn(next) ? { nextBy: next.toISOString() } : {}) };
        },
      },
      async () => {
      const { db, close } = openPostgres(env.databaseUrl());
      try {
        const state = await fodsSessionState(db, { warn: (m, d) => logger.warn(m, d ?? {}) });
        const r = await runBaseballMoves(db, {
          now: new Date(),
          openFods: () => openFods({ state }),
          notify: (p) => notifyGwinnett(db, { ...p, group: p.mode === "approve" ? "decision" : "intel", kind: p.kind ?? "baseball-moves" }, { warn: (m, d) => logger.warn(m, d) }),
          arm: (id, expiresAt) => armWakeup(db, { actionId: id, taskId: HAWKS_EXECUTE_NOW, expiresAt, warn: (m, d) => logger.warn(m, d) }),
          // The rival bid watch's end-game pass, before the first live auction on a target ends.
          book: async (b) => {
            const idempotencyKey = await idempotencyKeys.create(`baseball-bid-watch-${b.key}`, { scope: "global" });
            await tasks.trigger<typeof baseballBidWatch>(BASEBALL_BID_WATCH_TASK, { end: b.key, reason: `before the auction that ends ${b.endsAt}` }, { delay: b.at, idempotencyKey });
          },
          warn: (m, d) => logger.warn(m, d),
          ...(payload?.force ? { force: true } : {}),
        });
        logger.info("baseball moves", { reason: payload?.reason, skipped: r.skipped, recorded: r.recorded, pushed: r.pushed, bids: r.outcome?.bids.map((b) => `${b.player} ${b.years}y ${b.aav}`), restructure: r.outcome?.restructure?.player, waiting: r.outcome?.waiting, watch: r.watch });
        return { skipped: r.skipped, recorded: r.recorded.length, ...(r.noRoster ? { noRoster: true } : {}), ...(r.signIn ? { signIn: true } : {}) };
      } finally {
        await close();
      }
      },
    ),
});
