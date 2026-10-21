/**
 * 4 AM Pacific every day: compute today's alert times for each league and book one delayed run per
 * event (see lib/bookings.ts: T-90 before each kickoff slot of the current week, the Sunday 8:30 full
 * plan, and the waiver run on the league's configured evening). Delayed runs cost nothing while they
 * wait. The schedule comes through the same cached fetch as the planner's inputs, so a fresh container
 * at 4 AM fetches it instead of expecting a file an earlier run left behind.
 */
import { schedules } from "@trigger.dev/sdk";
import { readFileSync } from "node:fs";
import { openPostgres } from "@fa/db";
import { SOURCES, fetchText, parseCsv, parseGames } from "@fa/ingest";
import { dailyBookings } from "../lib/bookings";
import { latestRosters } from "../lib/context";
import { env } from "../lib/env";
import { planAndAlert, type PlanJobPayload } from "./plan-and-alert";

export interface LeagueFile {
  leagues: Array<PlanJobPayload["league"] & { mode: "observe" | "recommend" }>;
}

export const dailyPlanner = schedules.task({
  id: "daily-planner",
  cron: { pattern: "0 4 * * *", timezone: "America/Los_Angeles" },
  run: async () => {
    const config = JSON.parse(readFileSync(env.leaguesFile(), "utf8")) as LeagueFile;
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const season = env.season();
      const schedule = await fetchText(SOURCES.nflverseSchedule.url({ season }), { cacheDir: env.rawDir(), cacheName: `nflverseSchedule-${season}.csv`, maxAgeMs: 6 * 3_600_000 });
      const games = parseGames(parseCsv(schedule.text), season);
      const now = new Date();
      const booked: Array<{ league: string; at: string; reason: string }> = [];
      for (const league of config.leagues) {
        if ((league as { sport?: string }).sport && (league as { sport?: string }).sport !== "nfl") continue; // the Hawks have their own jobs (hawks-daily, hawks-execute)
        // T-90 runs only before kickoffs that involve one of my rostered players; every kickoff when no import exists yet.
        let myNflTeams: ReadonlySet<string> | undefined;
        try {
          const mine = (await latestRosters(db, league.id)).get(league.myTeam) ?? [];
          if (mine.length) myNflTeams = new Set(mine.map((p) => p.team).filter((t): t is string => !!t));
        } catch {
          myNflTeams = undefined;
        }
        for (const b of dailyBookings({ games, now, league, tz: env.timezone(), myNflTeams })) {
          await planAndAlert.trigger({ league, week: b.week, mode: league.mode, reason: b.reason, ...(b.focus ? { focus: b.focus } : {}) }, { delay: b.at, idempotencyKey: b.idempotencyKey });
          booked.push({ league: league.id, at: b.at.toISOString(), reason: b.reason });
        }
      }
      return { booked };
    } finally {
      await close();
    }
  },
});
