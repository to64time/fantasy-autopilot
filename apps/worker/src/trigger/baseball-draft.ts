/**
 * Gwinnett's rookie draft day board (Kyle, Dec 16 2026: "lets do all of them. take your time and build them correct";
 * docs/BASEBALL-DRAFT-DAY.md; lib/baseball-draft.ts). No schedule of its own: `scans-dispatch` starts it every quarter
 * hour it is due, with a key for that quarter hour in the global scope. `{ live: true }` reads FODS's draft room in the
 * read-only cloud browser (one Browserless session, `/baseball/draft-room` only; the same concurrency slot as the other
 * FODS reads); without it the board is built from the GM desk's morning read of the room (no unit). One push at most
 * a run. Also by hand: Trigger.dev → Tasks → baseball-draft → Test with `{ "live": true }` reads the room now.
 */
import { logger, task } from "@trigger.dev/sdk";
import { openPostgres } from "@fa/db";
import { BASEBALL_DRAFT_TASK, runBaseballDraft } from "../lib/baseball-draft";
import { env } from "../lib/env";
import { fodsSessionState } from "../lib/fods-session";
import { openFods } from "../lib/hawks-reads";
import { push } from "../lib/push";
import { hawksExecutorLimit } from "./hawks-execute";

export const baseballDraft = task({
  id: BASEBALL_DRAFT_TASK,
  concurrency: hawksExecutorLimit,
  retry: { maxAttempts: 1 },
  maxDuration: 180,
  run: async (payload: { reason?: string; live?: boolean } | undefined) => {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const now = new Date();
      // The sign-in hold and the kept session, as every other FODS job (audit S-01): a refused login is not typed again.
      const state = payload?.live ? await fodsSessionState(db, { warn: (m, d) => logger.warn(m, d ?? {}) }) : undefined;
      const r = await runBaseballDraft(db, {
        now,
        notify: async (p) => {
          await push(
            db,
            // On the clock or a pick made: due within the hour, so it rings even in the quiet hours.
            { leagueId: null, group: "intel", kind: "baseball-draft", path: "/baseball/draft", ...(p.urgent ? { dueBy: new Date(now.getTime() + 3_600_000) } : {}) },
            { ntfy: { topic: env.ntfyTopic(), title: p.title, body: `${p.body}\nTap for the draft board.`, priority: p.urgent ? 4 : 3, tags: ["baseball"] } },
            { warn: (m, d) => logger.warn(m, d), noticeId: p.noticeId },
          );
        },
        ...(state ? { openFods: () => openFods({ state }) } : {}),
        warn: (m, d) => logger.warn(m, d),
      });
      logger.info("gwinnett draft board", { reason: payload?.reason, live: !!payload?.live, note: r.note, pushed: r.pushed });
      return { note: r.note, pushed: r.pushed };
    } finally {
      await close();
    }
  },
});
