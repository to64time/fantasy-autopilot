/**
 * The NL East rival tracker, once a morning (Kyle, Dec 16 2026: "lets start all of these"; docs/BASEBALL-RIVALS.md;
 * lib/baseball-rivals.ts). A task of its own, started by the Hawks executor's first pass that finds today's desk read,
 * with a key for the day in the global scope, and a stored-tracker guard. No schedule of its own, no Browserless unit:
 * it reads only what the desk stored and the repo's own files. One push when something matters (a rival's lineup
 * moving, a new division leader, a rival leading a bid, a rival trade or signing, a trade pitch that would help a rival
 * past the plan); the first run sends one summary. Also by hand: Trigger.dev → Tasks → baseball-rivals → Test with
 * `{ "force": true }` builds it again.
 */
import { logger, task } from "@trigger.dev/sdk";
import { openPostgres } from "@fa/db";
import { env } from "../lib/env";
import { push } from "../lib/push";
import { BASEBALL_RIVALS_TASK, runBaseballRivals } from "../lib/baseball-rivals";

export const baseballRivals = task({
  id: BASEBALL_RIVALS_TASK,
  machine: "micro",
  retry: { maxAttempts: 2 },
  maxDuration: 120,
  run: async (payload: { reason?: string; force?: boolean } | undefined) => {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const r = await runBaseballRivals(db, {
        now: new Date(),
        notify: async (p) => {
          await push(
            db,
            { leagueId: null, group: "intel", kind: "baseball-rivals", path: "/baseball/rivals" },
            { ntfy: { topic: env.ntfyTopic(), title: p.title, body: `${p.body}\nTap for the rivals page.`, priority: 3, tags: ["baseball"] } },
            { warn: (m, d) => logger.warn(m, d), noticeId: p.noticeId },
          );
        },
        warn: (m, d) => logger.warn(m, d),
        ...(payload?.force ? { force: true } : {}),
      });
      logger.info("nl east rivals", { reason: payload?.reason, note: r.note, matters: r.tracker?.matters });
      return { note: r.note };
    } finally {
      await close();
    }
  },
});
