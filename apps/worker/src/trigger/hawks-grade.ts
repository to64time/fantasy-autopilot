/**
 * Grades the Hawks' past days once their box scores are in: every `hawks-plan` snapshot (the latest per day) from the
 * last 10 days without a `hawks-grade` snapshot, when sportsdataverse's player_box file has rows for every game that
 * day. Runs daily at 6 AM Pacific (the box file updates at 07:00 UTC); a day whose rows are not all in yet waits.
 */
import { logger, schedules } from "@trigger.dev/sdk";
import { type Db, openPostgres, snapshots } from "@fa/db";
import { type NbaGame, type NbaPlayerGame, SOURCES, easternDay, fetchText, gamesOn, parseCsv, parseNbaPlayerBox, parseNbaSchedule, saveSnapshot } from "@fa/ingest";
import type { Ruleset } from "@fa/rules";
import { and, desc, eq, gte } from "drizzle-orm";
import { env } from "../lib/env";
import { hawksConfig } from "../lib/hawks";
import { type HawksPlanForGrade, boxOfDay, gradeHawksDay } from "../lib/hawks-grade";
import { HAWKS_LEAGUE_ID } from "./hawks-daily";

export interface HawksGradeReport {
  graded: string[];
  waiting: string[];
}

/** The grading pass on an open database, with the sources injected (the job loads them; tests hand them over). */
export async function gradeHawksDays(db: Db, deps: { ruleset: Ruleset; now: Date; sources: () => Promise<{ schedule: NbaGame[]; box: NbaPlayerGame[] }> }): Promise<HawksGradeReport> {
  const { now, ruleset } = deps;
  const since = new Date(now.getTime() - 10 * 86_400_000);
  const plans = await db.select().from(snapshots).where(and(eq(snapshots.leagueId, HAWKS_LEAGUE_ID), eq(snapshots.kind, "hawks-plan"), gte(snapshots.fetchedAt, since))).orderBy(desc(snapshots.fetchedAt));
  const grades = await db.select({ periodKey: snapshots.periodKey }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS_LEAGUE_ID), eq(snapshots.kind, "hawks-grade"), gte(snapshots.fetchedAt, since)));
  const done = new Set(grades.map((g) => g.periodKey));
  const today = easternDay(now);
  const latestPerDay = new Map<string, HawksPlanForGrade>();
  for (const p of plans) {
    const key = p.periodKey ?? (p.payload as HawksPlanForGrade).date;
    if (key >= today || done.has(key) || latestPerDay.has(key)) continue;
    latestPerDay.set(key, p.payload as HawksPlanForGrade);
  }
  const report: HawksGradeReport = { graded: [], waiting: [] };
  if (!latestPerDay.size) return report;
  const { schedule, box } = await deps.sources();
  for (const [date, plan] of [...latestPerDay.entries()].sort()) {
    const day = gamesOn(schedule, date, { regularSeasonOnly: true });
    const rows = boxOfDay(box, date);
    const teamsWithRows = new Set([...rows.values()].map((r) => r.team));
    const missing = [...day.teams.keys()].filter((t) => !teamsWithRows.has(t));
    if (missing.length) {
      report.waiting.push(`${date} (no box rows yet for ${missing.join(", ")})`);
      continue;
    }
    const grade = gradeHawksDay(ruleset, plan, rows);
    await saveSnapshot(db, { leagueId: HAWKS_LEAGUE_ID, source: "grader:hawks", kind: "hawks-grade", periodKey: date, fetchedAt: now, payload: grade });
    logger.info("hawks grade", { date, recommended: grade.recommended, atPlanTime: grade.atPlanTime, oracle: grade.oracle });
    report.graded.push(date);
  }
  return report;
}

export async function runHawksGrade(opts: { now?: Date } = {}): Promise<HawksGradeReport> {
  const now = opts.now ?? new Date();
  const season = Number(process.env.NBA_SEASON ?? "2027");
  const { ruleset } = hawksConfig();
  const { db, close } = openPostgres(env.databaseUrl());
  try {
    return await gradeHawksDays(db, {
      ruleset,
      now,
      sources: async () => {
        const cacheDir = env.rawDir();
        const schedule = parseNbaSchedule(parseCsv((await fetchText(SOURCES.sdvNbaSchedule.url({ season }), { cacheDir, cacheName: `sdvNbaSchedule-${season}.csv`, maxAgeMs: 86_400_000 })).text));
        const box = parseNbaPlayerBox(parseCsv((await fetchText(SOURCES.sdvNbaPlayerBox.url({ season }), { cacheDir, cacheName: `sdvNbaPlayerBox-${season}.csv`, maxAgeMs: 3 * 3_600_000 })).text));
        return { schedule, box };
      },
    });
  } finally {
    await close();
  }
}

export const hawksGrade = schedules.task({
  id: "hawks-grade",
  cron: { pattern: "0 6 * * *", timezone: "America/Los_Angeles" },
  run: async () => runHawksGrade(),
});
