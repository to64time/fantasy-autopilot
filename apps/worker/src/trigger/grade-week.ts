/**
 * Tuesday 6 AM Pacific: grade last week's recorded plan against the box scores and store the grade
 * as a snapshot (the scorecard). Posts a short summary to ntfy in recommend mode.
 */
import { schedules, logger } from "@trigger.dev/sdk";
import { readFileSync } from "node:fs";
import { and, desc, eq } from "drizzle-orm";
import { openPostgres, snapshots } from "@fa/db";
import { SOURCES, fetchText, parseCsv, parseGames, saveSnapshot } from "@fa/ingest";
import { defenseFacts, playerFacts } from "@fa/models";
import { sendNtfy } from "@fa/notify";
import { describeGrade, gradePlan, type Plan } from "@fa/planner";
import { requireRuleset } from "@fa/rules";
import { env } from "../lib/env";

export const gradeWeek = schedules.task({
  id: "grade-week",
  cron: { pattern: "0 6 * * 2", timezone: "America/Los_Angeles" },
  run: async () => {
    const config = JSON.parse(readFileSync(process.env.LEAGUES_FILE ?? "leagues/leagues.json", "utf8")) as { leagues: Array<{ id: string; rulesetPath: string; mode: string }> };
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const season = env.season();
      const [stats, teams, games] = await Promise.all([
        fetchText(SOURCES.nflversePlayerWeek.url({ season }), { cacheDir: env.rawDir(), cacheName: `nflversePlayerWeek-${season}.csv`, maxAgeMs: 0 }),
        fetchText(SOURCES.nflverseTeamWeek.url({ season }), { cacheDir: env.rawDir(), cacheName: `nflverseTeamWeek-${season}.csv`, maxAgeMs: 0 }),
        fetchText(SOURCES.nflverseSchedule.url({ season }), { cacheDir: env.rawDir(), cacheName: `nflverseSchedule-${season}.csv`, maxAgeMs: 0 }),
      ]);
      const allGames = parseGames(parseCsv(games.text));
      const rows = parseCsv(stats.text);
      const facts = [...playerFacts(rows, season), ...defenseFacts(parseCsv(teams.text), rows, allGames, season)];
      const out: Array<{ league: string; periodKey: string; benchPointsLeft: number }> = [];
      for (const league of config.leagues) {
        const ruleset = requireRuleset(JSON.parse(readFileSync(league.rulesetPath, "utf8")));
        // The most recent plan whose week has fully played (last game final).
        const plans = await db.select().from(snapshots).where(and(eq(snapshots.leagueId, league.id), eq(snapshots.kind, "plan"))).orderBy(desc(snapshots.fetchedAt)).limit(20);
        const plan = plans.map((p) => p.payload as Plan).find((p) => allGames.filter((g) => g.season === season && g.week === p.period.week && g.gameType === "REG").every((g) => g.homeScore !== undefined));
        if (!plan) continue;
        const already = await db.select({ id: snapshots.id }).from(snapshots).where(and(eq(snapshots.leagueId, league.id), eq(snapshots.kind, "grade"), eq(snapshots.periodKey, plan.periodKey))).limit(1);
        if (already[0]) continue;
        const grade = gradePlan(ruleset, plan, facts);
        await saveSnapshot(db, { leagueId: league.id, source: "grader", kind: "grade", periodKey: plan.periodKey, fetchedAt: new Date(), payload: grade });
        const text = describeGrade(grade);
        logger.info("graded", { league: league.id, text });
        if (league.mode === "recommend") await sendNtfy(env.ntfyServer(), { topic: env.ntfyTopic(), title: `Graded ${plan.periodKey}`, body: text, priority: 2, tags: ["bar_chart"] });
        out.push({ league: league.id, periodKey: plan.periodKey, benchPointsLeft: grade.benchPointsLeft });
      }
      return { graded: out };
    } finally {
      await close();
    }
  },
});
