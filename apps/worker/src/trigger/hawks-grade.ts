/**
 * Grades the Hawks' past days once their box scores are in: every `hawks-plan` snapshot (the latest per day) from the
 * last 10 days without a `hawks-grade` snapshot, when sportsdataverse's player_box file has rows for every game that
 * day. Runs daily at 6 AM Pacific (the box file updates at 07:00 UTC); a day whose rows are not all in yet waits.
 * First, every lineup row of a day already over that is still open is expired (`expirePastLineups`).
 */
import { logger, schedules } from "@trigger.dev/sdk";
import type { ActionStatus } from "@fa/core";
import { type Db, actions, openPostgres, snapshots, transition } from "@fa/db";
import { type NbaGame, type NbaPlayerGame, SOURCES, easternDay, fetchText, gamesOn, parseCsv, parseNbaPlayerBox, parseNbaSchedule, saveSnapshot } from "@fa/ingest";
import type { Ruleset } from "@fa/rules";
import { and, desc, eq, gte, inArray, like } from "drizzle-orm";
import { env } from "../lib/env";
import { hawksConfig } from "../lib/hawks";
import { type HawksPlanForGrade, boxOfDay, gradeHawksDay } from "../lib/hawks-grade";
import { HAWKS_LEAGUE_ID } from "./hawks-daily";

export interface HawksGradeReport {
  graded: string[];
  waiting: string[];
  /** Lineup rows of days already over that were still open, now expired (`expirePastLineups`). */
  expired: string[];
}

/** A lineup row still open: waiting on Kyle, alerted, or approved and not run. */
const OPEN_LINEUP: ActionStatus[] = ["proposed", "awaiting_approval", "alerted", "submitted"];

/**
 * The Hawks' end of day, as `grade-week`'s `expireOpen` is the NFL's end of week: every lineup row of a day already over
 * (Eastern, the executor's day) that is still open is expired. Later runs of the same day close that day's earlier
 * rows, and the executor expires a submitted row of a past day when it runs, but nothing closed a row of a day with no
 * later run: the 3 PM row of Oct 23 2026 was left `awaiting_approval` after its Approve ran out. Database only (no
 * browser, no box scores), so it runs whether or not a day can be graded yet. Only `set_lineup`: the contract
 * reminders' rows close in `contractReminders`.
 */
export async function expirePastLineups(db: Db, now: Date): Promise<string[]> {
  const today = easternDay(now);
  const rows = await db
    .select({ id: actions.id, status: actions.status, periodKey: actions.periodKey })
    .from(actions)
    .where(and(eq(actions.leagueId, HAWKS_LEAGUE_ID), eq(actions.type, "set_lineup"), inArray(actions.status, OPEN_LINEUP)));
  const expired: string[] = [];
  for (const r of rows) {
    const day = r.periodKey.slice(-10);
    if (day >= today) continue;
    const t = await transition(db, { actionId: r.id, from: r.status, to: "expired", actor: "policy", note: `day over: lineup for ${day}, it is ${today}` });
    if (t.ok) expired.push(r.id);
  }
  return expired;
}

/** The grading pass on an open database, with the sources injected (the job loads them; tests hand them over). */
export async function gradeHawksDays(db: Db, deps: { ruleset: Ruleset; now: Date; sources: () => Promise<{ schedule: NbaGame[]; box: NbaPlayerGame[] }> }): Promise<HawksGradeReport> {
  const { now, ruleset } = deps;
  const expired = await expirePastLineups(db, now);
  if (expired.length) logger.info("hawks lineups expired (day over)", { expired });
  const since = new Date(now.getTime() - 10 * 86_400_000);
  const plans = await db.select().from(snapshots).where(and(eq(snapshots.leagueId, HAWKS_LEAGUE_ID), eq(snapshots.kind, "hawks-plan"), gte(snapshots.fetchedAt, since))).orderBy(desc(snapshots.fetchedAt));
  const grades = await db.select({ periodKey: snapshots.periodKey }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS_LEAGUE_ID), eq(snapshots.kind, "hawks-grade"), gte(snapshots.fetchedAt, since)));
  const done = new Set(grades.map((g) => g.periodKey));
  const today = easternDay(now);
  const latestPerDay = new Map<string, HawksPlanForGrade>();
  const firstPerDay = new Map<string, HawksPlanForGrade>();
  for (const p of plans) {
    const key = p.periodKey ?? (p.payload as HawksPlanForGrade).date;
    if (key >= today || done.has(key)) continue;
    if (!latestPerDay.has(key)) latestPerDay.set(key, p.payload as HawksPlanForGrade);
    firstPerDay.set(key, p.payload as HawksPlanForGrade); // newest first: the last set is the day's first plan
  }
  const report: HawksGradeReport = { graded: [], waiting: [], expired };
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
    // The lineup actually saved on Fantrax that day (audit BUG-156): the newest confirmed lineup row of the day.
    const [confirmed] = await db
      .select({ payload: actions.payload })
      .from(actions)
      .where(and(eq(actions.leagueId, HAWKS_LEAGUE_ID), eq(actions.type, "set_lineup"), eq(actions.status, "confirmed"), like(actions.periodKey, `%-${date}`)))
      .orderBy(desc(actions.updatedAt))
      .limit(1);
    const saved = (confirmed?.payload as { lineup?: Array<{ slot: string; playerId: string }> } | undefined)?.lineup;
    const grade = gradeHawksDay(ruleset, plan, rows, { first: firstPerDay.get(date), ...(saved?.length ? { saved } : {}) });
    await saveSnapshot(db, { leagueId: HAWKS_LEAGUE_ID, source: "grader:hawks", kind: "hawks-grade", periodKey: date, fetchedAt: now, payload: grade });
    logger.info("hawks grade", { date, recommended: grade.recommended, atPlanTime: grade.atPlanTime, oracle: grade.oracle });
    report.graded.push(date);
  }
  return report;
}

export async function runHawksGrade(opts: { now?: Date } = {}): Promise<HawksGradeReport> {
  const now = opts.now ?? new Date();
  const season = env.nbaSeason(now);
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
