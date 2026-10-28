/**
 * The Hawks' reads (Kyle, Oct 27 2026): `hawks-read` runs one request from the site (another team's roster from
 * Fantrax for a trade grade, or the salaries from FODS), started with the token `armReadToken` keeps in `task_tokens`
 * or by the quarter-hour executor pass; `hawks-cap` reads the salaries every night and refreshes that token. Both
 * only read, through Browserless, in the Hawks executor's concurrency slot (one Browserless browser for the Hawks at a
 * time besides the planner). A failed read closes its request with the reason; nothing is retried by the platform.
 */
import { logger, schedules, task } from "@trigger.dev/sdk";
import { failStuckReads, openPostgres, requestRead } from "@fa/db";
import { env } from "../lib/env";
import { hawksConfig, loadHawksSources, openFantrax } from "../lib/hawks";
import { HAWKS_LEAGUE, HAWKS_READ, type ReadDeps, armReadToken, openFods, runReadRequest } from "../lib/hawks-reads";
import { notifyHawks } from "./hawks-daily";
import { hawksExecutorLimit } from "./hawks-execute";

function readDeps(): ReadDeps {
  return {
    openFods: () => openFods(),
    openFantrax: () => openFantrax(),
    sources: () => loadHawksSources(Number(process.env.NBA_SEASON ?? "2027"), { dynasty: hawksConfig().ruleset }),
    notify: (title, body) => notifyHawks({ title, body, mode: "info" }),
  };
}

export const hawksRead = task({
  id: HAWKS_READ,
  concurrency: hawksExecutorLimit,
  retry: { maxAttempts: 1 },
  run: async (payload: { requestId: string }) => {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const r = await runReadRequest(db, payload.requestId, readDeps());
      logger.info("hawks read", { requestId: payload.requestId, kind: r.request?.kind, target: r.request?.target, status: r.status, note: r.note });
      return { status: r.status, note: r.note };
    } finally {
      await close();
    }
  },
});

export const hawksCap = schedules.task({
  id: "hawks-cap",
  // Nightly, after the day's signings and trades are posted; the site's "Read from FODS" button reads in between.
  cron: { pattern: "40 22 * * *", timezone: "America/Los_Angeles" },
  concurrency: hawksExecutorLimit,
  run: async () => {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      await armReadToken(db, { warn: (m, d) => logger.warn(m, d) });
      const stuck = await failStuckReads(db);
      if (stuck) logger.warn("read requests closed as stuck", { stuck });
      const { request } = await requestRead(db, { leagueId: HAWKS_LEAGUE, kind: "fods-cap", by: "schedule:hawks-cap" });
      const r = await runReadRequest(db, request.id, readDeps());
      logger.info("hawks cap read", { status: r.status, note: r.note });
      return { status: r.status, note: r.note };
    } finally {
      await close();
    }
  },
});
