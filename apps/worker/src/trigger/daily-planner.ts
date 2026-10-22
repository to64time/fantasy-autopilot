/**
 * 4 AM Pacific every day: compute today's alert times for each league and book one delayed run per
 * event (see lib/bookings.ts: T-90 before each kickoff slot of the current week, the Sunday 8:30 full
 * plan, and the waiver run on the league's configured evening); with YAHOO_CLOUD on, also a cloud
 * roster read 15 minutes before each. Delayed runs cost nothing while they wait. The schedule comes
 * through the same cached fetch as the planner's inputs, so a fresh container at 4 AM fetches it
 * instead of expecting a file an earlier run left behind.
 */
import { idempotencyKeys, schedules, tasks } from "@trigger.dev/sdk";
import { readFileSync } from "node:fs";
import { openPostgres } from "@fa/db";
import { SOURCES, fetchText, parseCsv, parseGames } from "@fa/ingest";
import { cloudReadBookings, dailyBookings } from "../lib/bookings";
import { cloudMode, cloudPermits } from "../lib/cloud-browser";
import { latestRosters } from "../lib/context";
import { env } from "../lib/env";
import { planAndAlert, type PlanJobPayload } from "./plan-and-alert";
import type { yahooCloud } from "./yahoo-cloud";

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
        const bookings = dailyBookings({ games, now, league, tz: env.timezone(), myNflTeams });
        for (const b of bookings) {
          // Global keys: a plain string key is scoped to this run, so a re-run of the planner the same day would book twice.
          const idempotencyKey = await idempotencyKeys.create(b.idempotencyKey, { scope: "global" });
          await planAndAlert.trigger({ league, week: b.week, mode: league.mode, reason: b.reason, ...(b.focus ? { focus: b.focus } : {}) }, { delay: b.at, idempotencyKey });
          booked.push({ league: league.id, at: b.at.toISOString(), reason: b.reason });
        }
        // The cloud browser re-reads Yahoo before each plan run (YAHOO_CLOUD read or run; the PC loop does it otherwise).
        if (cloudPermits(cloudMode(process.env.YAHOO_CLOUD), "read")) {
          for (const r of cloudReadBookings(bookings, now, league.id)) {
            const idempotencyKey = await idempotencyKeys.create(r.idempotencyKey, { scope: "global" });
            // By id, with the type only: the planner never loads the cloud job's code.
            await tasks.trigger<typeof yahooCloud>("yahoo-cloud", { leagueId: league.id, mode: "read", week: r.week, reason: r.reason }, { delay: r.at, idempotencyKey });
            booked.push({ league: league.id, at: r.at.toISOString(), reason: r.reason });
          }
        }
      }
      return { booked };
    } finally {
      await close();
    }
  },
});
