/**
 * The baseball GM desk, once a morning (Kyle, Dec 10 2026: "and start on 1"; docs/BASEBALL-DESK.md; lib/baseball-desk.ts).
 * A task of its own, started by the first hourly `hawks-slack` run at or after `readAfterHour` Pacific that finds no
 * read of today stored (`deskStartIfDue`: a global key for the day and hour, up to four tries on a failed morning; a
 * second start the same day opens nothing unless `force` or `rosters` is asked; no schedule of its own: the free
 * plan's 10 stay as they are). One Browserless browser at a time with the
 * Hawks' reads (the same concurrency slot as `hawks-read`). Reads only: FODS's `/baseball/` pages in the read-only cloud
 * browser; one push when something matters.
 */
import { logger, task } from "@trigger.dev/sdk";
import { openPostgres } from "@fa/db";
import { env } from "../lib/env";
import { openFods } from "../lib/hawks-reads";
import { fodsSessionState } from "../lib/fods-session";
import { push } from "../lib/push";
import { baseballDeskFailed, runBaseballDesk } from "../lib/baseball-desk";
import { hawksExecutorLimit } from "./hawks-execute";

export const BASEBALL_DESK_TASK = "baseball-desk";

export const baseballDesk = task({
  id: BASEBALL_DESK_TASK,
  concurrency: hawksExecutorLimit,
  retry: { maxAttempts: 1 },
  maxDuration: 600,
  run: async (payload: { reason?: string; rosters?: boolean; force?: boolean } | undefined) => {
    const { db, close } = openPostgres(env.databaseUrl());
    const notify = (p: { title: string; body: string }) =>
      push(
        db,
        { leagueId: null, group: "intel", kind: "baseball-desk", path: "/baseball" },
        { ntfy: { topic: env.ntfyTopic(), title: p.title, body: p.body, priority: 3, tags: ["baseball"] } },
        { warn: (m, d) => logger.warn(m, d) },
      ).then(() => undefined);
    try {
      // The kept FODS session and whether the stored login is on hold (lib/fods-session.ts).
      const state = await fodsSessionState(db, { warn: (m, d) => logger.warn(m, d ?? {}) });
      const r = await runBaseballDesk(db, { now: new Date(), openFods: () => openFods({ state }), notify, ...(payload?.rosters ? { rosters: true } : {}), ...(payload?.force ? { force: true } : {}) });
      logger.info("baseball desk", { reason: payload?.reason, note: r.note, matters: r.desk?.matters });
      return { note: r.note };
    } catch (e) {
      const f = await baseballDeskFailed(db, e, { notify });
      logger.warn("baseball desk failed", f);
      return { failed: f.message };
    } finally {
      await close();
    }
  },
});
