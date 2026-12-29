/**
 * The weekly GM report (Kyle, Dec 6 2026; `@fa/planner` weekly-report): Sunday 6 PM Pacific, a delayed run the 4 AM
 * `daily-planner` books (`weeklyReportBooking`), so it uses none of the free plan's 10 schedules. Reads only what the
 * jobs stored (no site, no Browserless unit), saves the report as a `weekly-gm-report` snapshot (the site's /report page)
 * and sends one short push: a line per section. Also started by hand: Trigger.dev → Tasks → weekly-report → Test (empty
 * payload) builds this week's report now.
 */
import { logger, task } from "@trigger.dev/sdk";
import { openPostgres } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { env } from "../lib/env";
import { push } from "../lib/push";
import { withHeartbeat } from "../lib/watchdog";
import { WEEKLY_REPORT_KIND, weeklyReport } from "../lib/weekly-report";

export const WEEKLY_REPORT_TASK = "weekly-report";

export const weeklyReportTask = task({
  id: WEEKLY_REPORT_TASK,
  machine: "micro",
  retry: { maxAttempts: 2 },
  // Its heartbeat is what the watchdog looks for (audit Dec 27 2026, BUG-029): a booked Sunday report that threw on
  // both tries leaves none, and that gap is told.
  run: async (payload: { reason?: string } | undefined) =>
    withHeartbeat(
      {
        task: WEEKLY_REPORT_TASK,
        leagueId: null,
        ...(payload?.reason ? { reason: payload.reason } : {}),
        databaseUrl: env.databaseUrl(),
        tz: env.timezone(),
        warn: (m, d) => logger.warn(m, d),
      },
      async () => {
        const now = new Date();
        const { db, close } = openPostgres(env.databaseUrl());
        try {
          const report = await weeklyReport(db, now, (m, d) => logger.warn(m, d));
          await saveSnapshot(db, { source: "worker", kind: WEEKLY_REPORT_KIND, periodKey: report.weekOf, fetchedAt: now, payload: report });
          // Kyle asked for this push by name, so it rings (a "report" would otherwise wait in the inbox); 6 PM is outside the
          // quiet hours. The inbox row's id is the week's, so a retry of this run sends nothing twice.
          const outcome = await push(
            db,
            { leagueId: null, group: "report", kind: "weekly-report", path: "/report", alwaysRings: true },
            { ntfy: { topic: env.ntfyTopic(), title: report.push.title, body: `${report.push.body}\nTap for the whole report.`, priority: 3, tags: ["clipboard"] } },
            { warn: (m, d) => logger.warn(m, d), noticeId: `weekly-report-${report.weekOf}` },
          );
          logger.info("weekly report", { reason: payload?.reason, weekOf: report.weekOf, delivered: outcome.delivered, failed: outcome.failed });
          return { weekOf: report.weekOf, sections: report.sections.length, delivered: outcome.delivered };
        } finally {
          await close();
        }
      },
    ),
});
