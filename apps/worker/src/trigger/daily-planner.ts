/**
 * 4 AM Pacific every day: compute today's alert times for each league and book one delayed run per
 * event. Fixed alert times for NFL Release 1: Thursday night (T-90 before TNF), Sunday 8:30 AM
 * Pacific (full plan), T-90 before every kickoff involving one of our starters, Monday night (T-90),
 * and the waiver run on the league's configured evening (leagues.json → waivers.alert, default none).
 * Delayed runs cost nothing while they wait.
 */
import { schedules } from "@trigger.dev/sdk";
import { readFileSync } from "node:fs";
import { openPostgres } from "@fa/db";
import { parseCsv, parseGames } from "@fa/ingest";
import { nextWaiverAlert } from "@fa/planner";
import { env } from "../lib/env";
import { planAndAlert, type PlanJobPayload } from "./plan-and-alert";

export interface LeagueFile {
  leagues: Array<PlanJobPayload["league"] & { mode: "observe" | "recommend"; weekOf: (date: Date) => number }>;
}

/** Sunday 08:30 Pacific as an instant for a given date (handles DST through Intl). */
function pacific(date: string, time: string): Date {
  const [h, m] = time.split(":").map(Number) as [number, number];
  const guess = new Date(`${date}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: env.timezone(), hourCycle: "h23", hour: "2-digit" }).formatToParts(guess);
  const localHour = Number(parts.find((p) => p.type === "hour")?.value);
  const offset = h - localHour; // hours to add so that local time reads `time`
  return new Date(guess.getTime() + offset * 3_600_000);
}

export const dailyPlanner = schedules.task({
  id: "daily-planner",
  cron: { pattern: "0 4 * * *", timezone: "America/Los_Angeles" },
  run: async () => {
    const config = JSON.parse(readFileSync(process.env.LEAGUES_FILE ?? "leagues/leagues.json", "utf8")) as { leagues: Array<PlanJobPayload["league"] & { mode: "observe" | "recommend"; firstKickoffWeek1: string }> };
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const season = env.season();
      const gamesText = readFileSync(`${env.rawDir()}/nflverseSchedule-${season}.csv`, "utf8");
      const games = parseGames(parseCsv(gamesText), season).filter((g) => g.gameType === "REG");
      const now = new Date();
      const dayEnd = new Date(now.getTime() + 24 * 3_600_000);
      const booked: Array<{ league: string; at: string; reason: string }> = [];
      for (const league of config.leagues) {
        // Week = the week of the next game not yet kicked off.
        const upcoming = games.filter((g) => g.kickoff > now).sort((a, b) => a.kickoff.getTime() - b.kickoff.getTime());
        const week = upcoming[0]?.week;
        if (!week) continue;
        const todays = upcoming.filter((g) => g.week === week && g.kickoff < dayEnd);
        const events = new Map<number, string>();
        for (const g of todays) events.set(g.kickoff.getTime() - 90 * 60_000, `T-90 ${g.away}@${g.home}`);
        const today = now.toISOString().slice(0, 10);
        const sunday830 = pacific(today, "08:30");
        if (new Date(today).getUTCDay() === 0 && sunday830 > now) events.set(sunday830.getTime(), "Sunday 8:30 plan");
        for (const [at, reason] of events) {
          if (at <= now.getTime()) continue;
          await planAndAlert.trigger({ league, week, mode: league.mode, reason }, { delay: new Date(at), idempotencyKey: `${league.id}|${week}|${reason}|${today}` });
          booked.push({ league: league.id, at: new Date(at).toISOString(), reason });
        }
        const waiverSpec = league.waivers?.alert;
        if (waiverSpec) {
          const at = nextWaiverAlert(now, waiverSpec, env.timezone());
          if (at < dayEnd) {
            const reason = "Waiver run";
            await planAndAlert.trigger({ league, week, mode: league.mode, reason, focus: "waivers" }, { delay: at, idempotencyKey: `${league.id}|${week}|${reason}|${today}` });
            booked.push({ league: league.id, at: at.toISOString(), reason });
          }
        }
      }
      return { booked };
    } finally {
      await close();
    }
  },
});
