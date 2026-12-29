/**
 * The weekly Gwinnett report (Kyle, Dec 11 2026: "all of them if you can"; `@fa/planner` mlb/weekly-report.ts;
 * docs/BASEBALL-REPORT.md): Sunday 6 PM Pacific, a delayed run the 4 AM `daily-planner` books (`baseballReportBooking`),
 * so it uses none of the free plan's 10 schedules. Reads only what the jobs stored (no site, no Browserless unit), saves
 * the report as a `baseball-weekly-report` snapshot (the site's /baseball/report page) and sends one short push: a line
 * per section. Also started by hand: Trigger.dev → Tasks → baseball-report → Test (empty payload) builds it now.
 */
import { logger, task } from "@trigger.dev/sdk";
import { openPostgres } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { env } from "../lib/env";
import { push } from "../lib/push";
import { withHeartbeat } from "../lib/watchdog";
import { GWINNETT_REPORT_KIND, gwinnettReport } from "../lib/baseball-report";

export const BASEBALL_REPORT_TASK = "baseball-report";

export const baseballReportTask = task({
  id: BASEBALL_REPORT_TASK,
  machine: "micro",
  retry: { maxAttempts: 2 },
  // Its heartbeat is what the watchdog looks for (audit Dec 27 2026, BUG-029): a booked Sunday report that threw on
  // both tries leaves none, and that gap is told.
  run: async (payload: { reason?: string } | undefined) =>
    withHeartbeat(
      {
        task: BASEBALL_REPORT_TASK,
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
          const report = await gwinnettReport(db, now, (m, d) => logger.warn(m, d));
          await saveSnapshot(db, { source: "worker", kind: GWINNETT_REPORT_KIND, periodKey: report.weekOf, fetchedAt: now, payload: report });
          // Asked for by Kyle, so it rings like the Hawks' report; 6 PM is outside the quiet hours. The inbox row's id is the
          // week's, so a retry of this run sends nothing twice.
          const outcome = await push(
            db,
            { leagueId: null, group: "report", kind: "baseball-report", path: "/baseball/report", alwaysRings: true },
            { ntfy: { topic: env.ntfyTopic(), title: report.push.title, body: `${report.push.body}\nTap for the whole report.`, priority: 3, tags: ["baseball"] } },
            { warn: (m, d) => logger.warn(m, d), noticeId: `baseball-report-${report.weekOf}` },
          );
          logger.info("gwinnett weekly report", { reason: payload?.reason, weekOf: report.weekOf, delivered: outcome.delivered, failed: outcome.failed });
          return { weekOf: report.weekOf, sections: report.sections.length, delivered: outcome.delivered };
        } finally {
          await close();
        }
      },
    ),
});
