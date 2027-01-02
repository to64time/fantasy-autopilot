/**
 * 4 AM Pacific every day: compute today's alert times for each league and book one delayed run per
 * event (see lib/bookings.ts: T-90 before each kickoff slot of the current week, the Sunday 8:30 full
 * plan, and the waiver run on the league's configured evening); with YAHOO_CLOUD on, also a cloud
 * roster read 15 minutes before each; for the Hawks, `hawks-daily` at 9:00 and 15:00 (`hawksPlanBookings`: a
 * free-plan schedule would fire up to an hour late); `notify-release` at 7:00 for the pushes the quiet hours held, and
 * each league's inbox cleared of earlier seasons (docs/NOTIFICATIONS-APP.md); on Sundays `weekly-report` at 18:00 (the GM report) and `baseball-report` with it (the Gwinnett report). Delayed runs cost nothing while they wait. The schedule comes
 * through the same cached fetch as the planner's inputs, so a fresh container at 4 AM fetches it
 * (Gwinnett: `gwinnett-lineup` at 8:30 on each MLB regular-season day, lib/gwinnett.ts)
 * instead of expecting a file an earlier run left behind.
 */
import { idempotencyKeys, logger, schedules, tasks } from "@trigger.dev/sdk";
import { type FileLadder, checkLadderDrift, clearNoticesBefore, noticeSeasonStart, openPostgres, ownLeaguePause } from "@fa/db";
import { SOURCES, easternDay, fetchText, gamesOn, parseCsv, parseGames, parseNbaSchedule, timedGames, untimedGamesSoon } from "@fa/ingest";
import { FINAL_LOCK_CHECK_LEAD_MINUTES, LOCK_CHECK_LEAD_MINUTES, cloudReadBookings, dailyBookings, fantasySeasonOver, lastFantasyWeek, latePlanStart, hawksEarlyBooking, hawksMissedPlanTimes, hawksPlanBookings, lockCheckBookings, noGameAheadError, pausedSeasonReminder, ttlUntil, notifyReleaseBooking, baseballReportBooking, weeklyReportBooking } from "../lib/bookings";
import { cloudMode, cloudPermits } from "../lib/cloud-browser";
import { latestRosters } from "../lib/context";
import { env, mlbSeasonAt, repoFile } from "../lib/env";
import { deliverOnce, push } from "../lib/push";
import { requireRuleset } from "@fa/rules";
import { readFileSync } from "node:fs";
import { loadJobLeagues, planLeague } from "../lib/registry";
import { type BookedRun, type HeartbeatPayload, ranToday, recordHeartbeat } from "../lib/watchdog";
import { planAndAlert } from "./plan-and-alert";
import type { hawksDaily } from "./hawks-daily";
import type { gwinnettLineup } from "./gwinnett-lineup";
import { GWINNETT_LINEUP_TASK, gwinnettLineupConfig, gwinnettMorningBooking, gwinnettRanToday } from "../lib/gwinnett";
import type { lineupLockCheck } from "./lock-check";
import type { notifyRelease } from "./notify-release";
import type { weeklyReportTask } from "./weekly-report";
import type { baseballReportTask } from "./baseball-report";
import type { yahooCloud } from "./yahoo-cloud";

/** Trigger.dev's `ttl` for a delayed run whose event is known (lib/bookings.ts `ttlUntil`), or nothing. */
const ttlOption = (at: Date, event: Date | undefined, now: Date): { ttl?: number } => {
  const ttl = ttlUntil(at, event, now);
  return ttl ? { ttl } : {};
};

export const dailyPlanner = schedules.task({
  id: "daily-planner",
  cron: { pattern: "0 4 * * *", timezone: "America/Los_Angeles" },
  run: async () => {
    const now = new Date();
    const booked: BookedRun[] = [];
    const errors: Array<{ league?: string; message: string }> = [];
    const missed: NonNullable<HeartbeatPayload["missed"]> = [];
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      // The league registry (lib/registry.ts); leagues.json while the registry is not seeded or the database is unreadable.
      const leagueList = await loadJobLeagues(db, { warn: (m, d) => logger.warn(m, d) });
      // The file's move levels against the stored ones (audit R-17): one notice that holds nothing, closed by itself.
      try {
        const file = JSON.parse(readFileSync(repoFile("leagues/leagues.json"), "utf8")) as { leagues: Array<{ id: string } & FileLadder> };
        const drift = await checkLadderDrift(db, file.leagues);
        if (drift.length) logger.warn("the ladder in leagues.json differs from the database", { drift });
      } catch (e) {
        logger.error("ladder check failed", { error: (e as Error).message });
      }
      // The inbox (docs/NOTIFICATIONS-APP.md): what the quiet hours hold rings at 7 AM, and each league keeps its season.
      try {
        const release = notifyReleaseBooking(now, env.timezone());
        if (release) {
          const idempotencyKey = await idempotencyKeys.create(release.idempotencyKey, { scope: "global" });
          await tasks.trigger<typeof notifyRelease>("notify-release", undefined, { delay: release.at, idempotencyKey });
          booked.push({ league: "all", task: "notify-release", at: release.at.toISOString(), reason: "quiet hours end" });
        }
      } catch (e) {
        logger.error("the 7 AM release not booked; scans-dispatch sweeps it", { error: (e as Error).message });
      }
      // Sundays: the weekly GM report at 6 PM (lib/bookings.ts weeklyReportBooking; Kyle, Dec 6 2026).
      try {
        const report = weeklyReportBooking(now, env.timezone());
        if (report) {
          const idempotencyKey = await idempotencyKeys.create(report.idempotencyKey, { scope: "global" });
          await tasks.trigger<typeof weeklyReportTask>("weekly-report", { reason: report.reason }, { delay: report.at, idempotencyKey });
          booked.push({ league: "all", task: "weekly-report", at: report.at.toISOString(), reason: report.reason });
        }
      } catch (e) {
        logger.error("the weekly GM report not booked", { error: (e as Error).message });
        errors.push({ message: `the Sunday GM report was not booked: ${(e as Error).message}` });
      }
      // Sundays: the weekly Gwinnett report at the same 6 PM (lib/bookings.ts baseballReportBooking; Kyle, Dec 11 2026).
      try {
        const report = baseballReportBooking(now, env.timezone());
        if (report) {
          const idempotencyKey = await idempotencyKeys.create(report.idempotencyKey, { scope: "global" });
          await tasks.trigger<typeof baseballReportTask>("baseball-report", { reason: report.reason }, { delay: report.at, idempotencyKey });
          booked.push({ league: "all", task: "baseball-report", at: report.at.toISOString(), reason: report.reason });
        }
      } catch (e) {
        logger.error("the weekly Gwinnett report not booked", { error: (e as Error).message });
        errors.push({ message: `the Sunday Gwinnett report was not booked: ${(e as Error).message}` });
      }
      const seasonStarts: Date[] = [];
      for (const league of leagueList) {
        try {
          const season = league.sport === "nba" ? env.nbaSeason(now) : league.sport === "mlb" ? mlbSeasonAt(now) : env.season(now);
          const start = noticeSeasonStart(league.sport, season);
          seasonStarts.push(start);
          const cleared = await clearNoticesBefore(db, league.id, start);
          if (cleared) logger.info("inbox: last season cleared", { league: league.id, cleared });
        } catch (e) {
          logger.warn("inbox: last season not cleared", { league: league.id, error: (e as Error).message });
        }
      }
      // The notices of no league (the watchdog's, the baseball Slack's, the reports'): nothing cleared them (audit
      // P-03). Before the earliest of the leagues' season starts, so none goes that a league's own rule would keep.
      if (seasonStarts.length && seasonStarts.length === leagueList.length) {
        try {
          const cleared = await clearNoticesBefore(db, null, new Date(Math.min(...seasonStarts.map((d) => d.getTime()))));
          if (cleared) logger.info("inbox: last season cleared", { league: null, cleared });
        } catch (e) {
          logger.warn("inbox: last season not cleared", { league: null, error: (e as Error).message });
        }
      }
      // The Hawks first: they need no NFL source, so an nflverse outage cannot cost them their plan runs (nor a failure
      // here the NFL bookings; a retry of the planner books nothing twice).
      for (const league of leagueList) {
        if (league.sport !== "nba") continue;
        try {
          // A planner first run after 9:00 (a Trigger.dev outage through the morning) books the 9:00 run at once when
          // no Hawks plan ran today, under the 9:00 key, so it is never booked twice (audit BUG-060); a time past and not
          // replaced is named in the heartbeat, and the "recovered" push says so.
          const late = !(await ranToday(db, "hawks-daily", now, env.timezone(), league.id));
          for (const b of hawksPlanBookings(now, env.timezone(), league.id, { late })) {
            const idempotencyKey = await idempotencyKeys.create(b.idempotencyKey, { scope: "global" });
            // By id, with the type only: the planner never loads the Hawks' code.
            await tasks.trigger<typeof hawksDaily>("hawks-daily", { reason: b.reason }, { ...(b.at.getTime() > now.getTime() ? { delay: b.at } : {}), idempotencyKey });
            booked.push({ league: league.id, task: "hawks-daily", at: b.at.toISOString(), reason: b.reason });
          }
          missed.push(...hawksMissedPlanTimes(now, env.timezone(), { late }).map((reason) => ({ league: league.id, task: "hawks-daily", reason })));
        } catch (e) {
          logger.error("hawks plan runs not booked", { league: league.id, error: (e as Error).message });
          errors.push({ league: league.id, message: `the Hawks' plan runs were not booked: ${(e as Error).message}` });
        }
        // A tip-off before the 9:00 run could cover it (a noon-Eastern matinee): one run 30 minutes before it (audit
        // BUG-106). The schedule file is the free one `hawks-daily` reads (the same cache); no site is touched.
        try {
          const season = env.nbaSeason(now);
          const file = await fetchText(SOURCES.sdvNbaSchedule.url({ season }), { cacheDir: env.rawDir(), cacheName: `sdvNbaSchedule-${season}.csv`, maxAgeMs: 24 * 3_600_000 });
          const day = gamesOn(parseNbaSchedule(parseCsv(file.text)), easternDay(now), { regularSeasonOnly: true });
          const early = hawksEarlyBooking(day.games.map((g) => g.tipoff), now, env.timezone(), league.id);
          if (early) {
            const idempotencyKey = await idempotencyKeys.create(early.idempotencyKey, { scope: "global" });
            await tasks.trigger<typeof hawksDaily>("hawks-daily", { reason: early.reason }, { ...(early.at > now ? { delay: early.at } : {}), idempotencyKey });
            booked.push({ league: league.id, task: "hawks-daily", at: early.at.toISOString(), reason: early.reason });
          }
        } catch (e) {
          logger.error("hawks early tip-off not checked", { league: league.id, error: (e as Error).message });
          errors.push({ league: league.id, message: `the Hawks' early tip-off (before 9:15 AM) was not checked, so no run was booked before one: ${(e as Error).message}` });
        }
      }
      // Gwinnett (baseball): the morning lineup run on each regular-season day (lib/gwinnett.ts; Kyle's card Dec 11 2026,
      // "Lineups auto, pickups on Approve"); that run books the day's later slates itself. In the week before Opening Day
      // the same booking is the spring roster check (call-ups only, docs/BASEBALL-SPRING.md). No site is touched here.
      for (const league of leagueList) {
        if (league.sport !== "mlb") continue;
        try {
          // A planner started again after 8:30 AM PT (audit R-02) books the morning run for now when no lineup run of today
          // left a heartbeat: the same key as the 8:30 booking, so a run already booked is not booked twice.
          const b = gwinnettMorningBooking(now, gwinnettLineupConfig(), { late: !(await gwinnettRanToday(db, now)) });
          if (b) {
            const idempotencyKey = await idempotencyKeys.create(b.idempotencyKey, { scope: "global" });
            await tasks.trigger<typeof gwinnettLineup>(GWINNETT_LINEUP_TASK, { kind: "morning", reason: b.reason }, { ...(b.at.getTime() > now.getTime() ? { delay: b.at } : {}), idempotencyKey });
            booked.push({ league: league.id, task: GWINNETT_LINEUP_TASK, at: b.at.toISOString(), reason: b.reason });
          }
        } catch (e) {
          logger.error("gwinnett lineup run not booked", { league: league.id, error: (e as Error).message });
          errors.push({ league: league.id, message: `Gwinnett's morning lineup run was not booked: ${(e as Error).message}` });
        }
      }
      // The NFL leagues, each on its own (audit BUG-080): a failure is told by the watchdog through the heartbeat below,
      // instead of ending the run with every later league unbooked and nothing said.
      // The Hawks have their own jobs (hawks-daily, hawks-execute). An NFL league paused as a whole on its settings page
      // (its own pause, never the global Stop: `ownLeaguePause`) is off for the offseason (Kyle, Dec 27 2026): no plan run,
      // lock check or cloud read is booked, and its schedule is not read for it. From August on Kyle hears once a season
      // that it is still paused, so a new season does not start with nothing booked and nothing said.
      const nflLeagues: typeof leagueList = [];
      // Kept in the heartbeat: an Unpause later today starts the planner again for the day's runs (lib/planner-retry.ts).
      const pausedLeagues: string[] = [];
      for (const l of leagueList) {
        if (l.sport !== "nfl") continue;
        let off: Awaited<ReturnType<typeof ownLeaguePause>>;
        try {
          off = await ownLeaguePause(db, l.id);
        } catch (e) {
          logger.warn("league pause not read; booking as before", { league: l.id, error: (e as Error).message });
        }
        if (!off) {
          nflLeagues.push(l);
          continue;
        }
        pausedLeagues.push(l.id);
        logger.info("league paused: no NFL runs booked", { league: l.id, reason: off.reason, since: off.createdAt.toISOString() });
        const reminder = pausedSeasonReminder(l.id, off, now, env.timezone());
        if (reminder) await deliverOnce(db, { leagueId: l.id, key: reminder.key, message: reminder.message }, (m) => push(db, { leagueId: l.id, group: "intel", kind: "season-paused", path: `/l/${l.id}/settings` }, { ntfy: { topic: env.ntfyTopic(), title: m.title, body: m.body, priority: m.priority, tags: m.tags } }, { warn: (w, d) => logger.warn(w, d) })).catch((e: unknown) => logger.warn("still-paused push not sent", { league: l.id, error: (e as Error).message }));
      }
      let games: ReturnType<typeof timedGames> | undefined;
      if (nflLeagues.length) {
        try {
          const season = env.season(now);
          const schedule = await fetchText(SOURCES.nflverseSchedule.url({ season }), { cacheDir: env.rawDir(), cacheName: `nflverseSchedule-${season}.csv`, maxAgeMs: 6 * 3_600_000 });
          const all = parseGames(parseCsv(schedule.text), season);
          // Bookings need a kickoff: a game the schedule has not timed yet (a flexed or final-week game) gets no T-90 and
          // no lock check, and Kyle is told so rather than a 1:00 PM guess being booked (audit R-27).
          games = timedGames(all);
          const untimed = untimedGamesSoon(all, now);
          if (untimed.length) {
            const list = untimed.map((g) => `${g.away}@${g.home} (${g.gameday})`).join(", ");
            logger.error("NFL games with no kickoff time in the schedule", { season, games: list });
            errors.push({ message: `the NFL schedule gives no kickoff time yet for ${list}: no plan run or lock check can be booked for ${untimed.length > 1 ? "those games" : "that game"}, so check the lineup by hand before ${untimed.length > 1 ? "they lock" : "it locks"}` });
          }
          // No game ahead from August to January is the wrong season, not a quiet day (audit BUG-226): the watchdog tells it.
          const gap = noGameAheadError(games, now, env.timezone(), season);
          if (gap) {
            logger.error("no NFL game ahead in the season's schedule", { season, error: gap });
            errors.push({ message: gap });
          }
        } catch (e) {
          logger.error("the NFL schedule was not read; no NFL runs booked", { error: (e as Error).message });
          errors.push({ message: `the NFL schedule was not read, so no NFL plan runs, lock checks or waiver runs were booked: ${(e as Error).message}` });
        }
      }
      for (const entry of games ? nflLeagues : []) {
        const league = planLeague(entry);
        try {
          // T-90 runs only before kickoffs that involve one of my rostered players; every kickoff when no import exists yet,
          // and the slot of a day with a single kickoff slot whatever the roster (a pickup that morning; audit BUG-225).
          let myNflTeams: ReadonlySet<string> | undefined;
          try {
            const mine = (await latestRosters(db, league.id)).get(league.myTeam) ?? [];
            if (mine.length) myNflTeams = new Set(mine.map((p) => p.team).filter((t): t is string => !!t));
          } catch {
            myNflTeams = undefined;
          }
          // After the league's last playoff week nothing is booked (audit R-20), and Kyle hears it once.
          let lastWeek: number | undefined;
          try {
            lastWeek = lastFantasyWeek(requireRuleset(JSON.parse(readFileSync(repoFile(league.rulesetPath), "utf8"))));
          } catch (e) {
            logger.warn("ruleset not read for the season's last week; booking as before", { league: league.id, error: (e as Error).message });
          }
          if (fantasySeasonOver(games!, now, lastWeek)) {
            logger.info("fantasy season over: no NFL runs booked", { league: league.id, lastWeek });
            if (entry.mode === "recommend") {
              const message = { title: `${league.id}: the fantasy season is over`, body: `Week ${lastWeek} was the last playoff week, so no more plan runs, lock checks or waiver runs are booked for this league. They start again with next season's schedule.` };
              await deliverOnce(db, { leagueId: league.id, key: `season-over|${env.season(now)}`, message }, (m) => push(db, { leagueId: league.id, group: "intel", kind: "season-over", path: `/l/${league.id}` }, { ntfy: { topic: env.ntfyTopic(), title: m.title, body: m.body, priority: m.priority, tags: m.tags } }, { warn: (w, d) => logger.warn(w, d) })).catch((e: unknown) => logger.warn("season-over push not sent", { error: (e as Error).message }));
            }
            continue;
          }
          const bookings = dailyBookings({ games: games!, now, league, tz: env.timezone(), myNflTeams, lastWeek });
          // The cloud browser re-reads Yahoo before each plan run (YAHOO_CLOUD read or run; the PC loop does it otherwise).
          // Started before the plan runs (audit R-13): a late plan run waits a few minutes for its read.
          const cloudRead = cloudPermits(cloudMode(process.env.YAHOO_CLOUD), "read");
          if (cloudRead) {
            for (const r of cloudReadBookings(bookings, now, league.id)) {
              const idempotencyKey = await idempotencyKeys.create(r.idempotencyKey, { scope: "global" });
              // By id, with the type only: the planner never loads the cloud job's code.
              await tasks.trigger<typeof yahooCloud>("yahoo-cloud", { leagueId: league.id, mode: "read", week: r.week, reason: r.reason }, { delay: r.at, idempotencyKey });
              booked.push({ league: league.id, task: "yahoo-cloud", at: r.at.toISOString(), reason: r.reason });
            }
          }
          for (const b of bookings) {
            // Global keys: a plain string key is scoped to this run, so a re-run of the planner the same day would book twice.
            const idempotencyKey = await idempotencyKeys.create(b.idempotencyKey, { scope: "global" });
            // A T-90 whose time has passed before its kickoff runs at once (audit BUG-058), or a few minutes later when a
            // cloud read was started for it just above (audit R-13).
            const lateStart = cloudRead ? latePlanStart(b, now) : undefined;
            await planAndAlert.trigger(
            { league, week: b.week, mode: entry.mode, reason: b.reason, ...(b.focus ? { focus: b.focus } : {}), ...(b.lockSlot ? { lockAt: b.lockSlot.kickoff.toISOString() } : {}) },
            // A T-90 that a platform delay holds past its kickoff is dropped, not run late (audit R-21). The other plan
            // runs (the 8:30 plans, the waiver run) carry no expiry: late, they still plan the later slots.
            { ...(b.dueAt ? (lateStart ? { delay: lateStart } : {}) : { delay: b.at }), idempotencyKey, ...(b.reason.startsWith("T-90 ") ? ttlOption(lateStart ?? b.at, b.lockSlot?.kickoff, now) : {}) },
          );
            booked.push({ league: league.id, task: "plan-and-alert", at: (lateStart ?? b.at).toISOString(), reason: b.reason });
          }
          // The lock check 30 minutes before each T-90's kickoff slot (lib/lock-check.ts): a push unless the lineup is saved;
          // and the final one 10 minutes before it (Nov 22 2026): only a lineup still waiting or approved but not saved.
          for (const [minutes, final] of [[LOCK_CHECK_LEAD_MINUTES, false], [FINAL_LOCK_CHECK_LEAD_MINUTES, true]] as const) {
            for (const c of lockCheckBookings(bookings, now, league.id, minutes)) {
              const idempotencyKey = await idempotencyKeys.create(c.idempotencyKey, { scope: "global" });
              await tasks.trigger<typeof lineupLockCheck>("lineup-lock-check", { leagueId: league.id, myTeam: league.myTeam, week: c.week, lockAt: c.lockAt.toISOString(), slot: c.slot, reason: c.reason, ...(final ? { final } : {}) }, { delay: c.at, idempotencyKey, ...ttlOption(c.at, c.lockAt, now) });
              booked.push({ league: league.id, task: "lineup-lock-check", at: c.at.toISOString(), reason: c.reason });
            }
          }
        } catch (e) {
          logger.error("NFL runs not booked", { league: league.id, error: (e as Error).message });
          errors.push({ league: league.id, message: `this league's plan runs, lock checks and waiver run were not all booked: ${(e as Error).message}` });
        }
      }
      // The watchdog's record of what was booked (lib/watchdog.ts): a run missing from it, or a run that never finishes, is told.
      await recordHeartbeat(db, { task: "daily-planner", now, tz: env.timezone(), booked, errors, ...(missed.length ? { missed } : {}), ...(pausedLeagues.length ? { paused: pausedLeagues } : {}), outcome: errors.length ? "booked with errors" : "booked" }, { warn: (m, d) => logger.warn(m, d) });
      // Bookings are idempotent, so a run with errors is retried by the platform (2 attempts); the watchdog reads only the
      // newest heartbeat's errors, so an error a retry fixed is never told.
      if (errors.length) throw new Error(`daily-planner: ${errors.length} booking error(s): ${errors.map((e) => e.message).join("; ")}`);
      return { booked };
    } finally {
      await close();
    }
  },
});
