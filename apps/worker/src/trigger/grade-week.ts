/**
 * Tuesday 6 AM Pacific: grade last week's recorded plan against the box scores and store the grade
 * as a snapshot (the scorecard), then store this week's trade ideas with the rest-of-season values the
 * Trades page grades offers from, and this week's role-change alerts (`breakouts` snapshot, item D), and the week in
 * review (`week-review` snapshot: what was recommended, decided and confirmed; the lineup against Kyle's saved one).
 * Posts a short summary to ntfy in recommend mode (the scorecard with the alerts appended). Nothing is
 * sent to any platform.
 */
import { schedules, logger } from "@trigger.dev/sdk";
import { readFileSync } from "node:fs";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import { type Db, type LeagueMode, expireOpen, openPostgres, ownLeaguePause, snapshots } from "@fa/db";
import { type ScheduleGame, SOURCES, checkFreshness, describeStale, fetchText, parseCsv, parseGames, saveSnapshot, timedGames } from "@fa/ingest";
import { type PlayerWeekFact, defenseFacts, playerFacts } from "@fa/models";
import { breakoutsSnapshot, collectRecommendations, collectWeekReview, describeBreakouts, describeGrade, describeIdeas, describeRecommendations, describeWeekReview, gradePlan, gradeRecommendations, playoffOdds, recordRecommendationGrades, summarize, tradeIdeasSnapshot, type Grade, type Plan, type RecommendationsSnapshot } from "@fa/planner";
import { buildPlanInput } from "../lib/context";
import { type Ruleset, requireRuleset } from "@fa/rules";
import { env, repoFile } from "../lib/env";
import { type OutboxPush, type PushNotice, deliverOnce, pendingPushes, push } from "../lib/push";
import { loadJobLeagues, planLeague } from "../lib/registry";
import { withHeartbeat } from "../lib/watchdog";

export const gradeWeek = schedules.task({
  id: "grade-week",
  cron: { pattern: "0 6 * * 2", timezone: "America/Los_Angeles" },
  // The heartbeat after a run that returns is the watchdog's (lib/watchdog.ts): a Tuesday without one is told.
  run: async () => withHeartbeat({ task: "grade-week", leagueId: null, databaseUrl: env.databaseUrl(), tz: env.timezone(), warn: (m, d) => logger.warn(m, d) }, () => runGradeWeek()),
});

async function runGradeWeek() {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      // The league registry (lib/registry.ts): NFL leagues with their planner config and mode.
      // A league paused as a whole on its settings page (the offseason switch, `ownLeaguePause`; Dec 27 2026) is still
      // graded, so its week's open moves expire and its history is whole, but quietly (observe: nothing is pushed), and no
      // trade ideas or role changes are built for a week it will not play.
      const paused = new Set<string>();
      const nflLeagues: Array<ReturnType<typeof planLeague> & { mode: LeagueMode }> = [];
      for (const l of (await loadJobLeagues(db, { warn: (m, d) => logger.warn(m, d) })).filter((x) => x.sport === "nfl")) {
        const off = await ownLeaguePause(db, l.id).catch((e: unknown) => {
          logger.warn("league pause not read; graded as before", { league: l.id, error: (e as Error).message });
          return undefined;
        });
        if (off) {
          paused.add(l.id);
          logger.info("league paused: graded quietly, no trade ideas", { league: l.id, reason: off.reason });
        }
        nflLeagues.push({ ...planLeague(l), mode: off ? "observe" : l.mode });
      }
      const season = env.season();
      const [stats, teams, games] = await Promise.all([
        fetchText(SOURCES.nflversePlayerWeek.url({ season }), { cacheDir: env.rawDir(), cacheName: `nflversePlayerWeek-${season}.csv`, maxAgeMs: 0 }),
        fetchText(SOURCES.nflverseTeamWeek.url({ season }), { cacheDir: env.rawDir(), cacheName: `nflverseTeamWeek-${season}.csv`, maxAgeMs: 0 }),
        fetchText(SOURCES.nflverseSchedule.url({ season }), { cacheDir: env.rawDir(), cacheName: `nflverseSchedule-${season}.csv`, maxAgeMs: 0 }),
      ]);
      const allGames = parseGames(parseCsv(games.text));
      const rows = parseCsv(stats.text);
      const facts = [...playerFacts(rows, season), ...defenseFacts(parseCsv(teams.text), rows, allGames, season)];
      const out: Array<{ league: string; periodKey: string; benchPointsLeft: number; recommendations?: string }> = [];
      /** The scorecard text per league, sent once the coming week's role changes are known (they are appended). */
      const scorecard = new Map<string, { periodKey: string; text: string }>();
      /** Pushes that every channel refused this run: kept in the outbox, and the run fails so the platform retries it. */
      const undelivered: string[] = [];
      // The inbox's group, kind and page per push (docs/NOTIFICATIONS-APP.md): the scorecard is a report (inbox only by
      // default), the trade ideas and role changes league intel.
      const noticeOf = (leagueId: string, key: string): PushNotice => {
        const kind = key.split("|")[0]!;
        if (kind === "scorecard") return { leagueId, group: "report", kind, path: `/l/${leagueId}/scorecard` };
        return { leagueId, group: "intel", kind, path: kind === "trade-ideas" ? `/l/${leagueId}/trades` : `/l/${leagueId}` };
      };
      const deliver = async (leagueId: string, key: string, message: OutboxPush) => {
        const send = (m: OutboxPush) => push(db, noticeOf(leagueId, key), { ntfy: { topic: env.ntfyTopic(), title: m.title, body: m.body, priority: m.priority, tags: m.tags } }, { warn: (w, d) => logger.warn(w, d) });
        const r = await deliverOnce(db, { leagueId, key, message }, send);
        if (r.status === "failed") {
          undelivered.push(`${leagueId} ${key}`);
          logger.error("push not delivered; kept for the retry", { league: leagueId, key, error: r.error });
        }
        return r;
      };
      for (const league of nflLeagues) {
        // A scorecard an earlier attempt graded but could not push (the retry skips the grading as done): sent now.
        if (league.mode === "recommend") for (const p of await pendingPushes(db, league.id, { prefix: "scorecard|", since: new Date(Date.now() - 8 * 86_400_000) })) await deliver(league.id, p.key, p.message);
        const ruleset = requireRuleset(JSON.parse(readFileSync(repoFile(league.rulesetPath), "utf8")));
        // Every week ready and not graded yet, oldest first (audit #7: a week its Tuesday could not grade is graded the
        // next Tuesday, not skipped for the newer one). At most a few: the look-back is three weeks.
        for (let i = 0; i < 4; i++) {
          const graded = await gradeLeagueWeek(db, { league, ruleset, season, allGames, facts }, { deliver, log: logger });
          if (!graded) break;
          scorecard.set(league.id, { periodKey: graded.periodKey, text: graded.text });
          out.push({ league: league.id, periodKey: graded.periodKey, benchPointsLeft: graded.benchPointsLeft, recommendations: graded.recommendations });
        }
      }
      // Trade ideas for the coming week, from the same inputs the planner uses.
      const now = new Date();
      // A game whose kickoff the schedule does not give yet is not "upcoming" by time (audit R-27); the timed ones decide the week.
      const upcoming = timedGames(allGames).filter((g) => g.season === season && g.gameType === "REG" && g.kickoff > now).sort((a, b) => a.kickoff.getTime() - b.kickoff.getTime());
      const week = upcoming[0]?.week;
      const ideasOut: Array<{ league: string; periodKey: string; ideas: number }> = [];
      const breakoutsOut: Array<{ league: string; periodKey: string; alerts: number }> = [];
      const staleOut: Array<{ league: string; message: string }> = [];
      if (week) {
        for (const league of nflLeagues) {
          if (paused.has(league.id)) continue;
          try {
            const input = await buildPlanInput(db, league, week, now);
            // The same gate as the plan and the scans (audit, Dec 1 2026): ideas, values and role changes built on stale
            // rosters or ranks are not stored or pushed; the last good snapshot stays the newest.
            const fresh = checkFreshness(input.inputAges, now);
            if (!fresh.ok) {
              logger.error("trade ideas skipped: stale inputs", { league: league.id, message: describeStale(fresh) });
              staleOut.push({ league: league.id, message: describeStale(fresh) });
              const key = `${season}-w${String(week).padStart(2, "0")}`;
              if (league.mode === "recommend") await deliver(league.id, `trade-ideas-stale|${key}`, { title: `Trade ideas ${key} not built: stale data`, body: `${describeStale(fresh)}. The Trades page keeps last week's values until the next good run.`, priority: 2, tags: ["warning"] });
              continue;
            }
            const playoffs = input.schedule && Object.keys(input.schedule).length ? playoffOdds(input, { schedule: input.schedule, standings: input.standings, draws: 3000 }) : undefined;
            const snap = tradeIdeasSnapshot(input, { now, playoffs });
            await saveSnapshot(db, { leagueId: league.id, source: "planner", kind: "trade-ideas", periodKey: snap.periodKey, fetchedAt: now, payload: snap });
            const text = describeIdeas(snap);
            logger.info("trade ideas", { league: league.id, text });
            // Once per week: a retry (after a scorecard push failed) does not send the ideas twice.
            if (league.mode === "recommend" && snap.ideas.length) await deliver(league.id, `trade-ideas|${snap.periodKey}`, { title: `Trade ideas ${snap.periodKey}`, body: text, priority: 2, tags: ["handshake"] });
            ideasOut.push({ league: league.id, periodKey: snap.periodKey, ideas: snap.ideas.length });
            // Role-change alerts for the coming week (item D): stored for the site and the grader, appended to the scorecard.
            try {
              const alerts = breakoutsSnapshot(input, { now, playoffs });
              if (alerts) {
                await saveSnapshot(db, { leagueId: league.id, source: "planner", kind: "breakouts", periodKey: alerts.periodKey, fetchedAt: now, payload: alerts });
                const described = describeBreakouts(alerts.alerts, { week: alerts.week });
                logger.info("breakouts", { league: league.id, text: described });
                // Role changes go out as their own message, only when something was flagged (the scorecard already went).
                if (league.mode === "recommend" && alerts.alerts.length) await deliver(league.id, `role-changes|${alerts.periodKey}`, { title: `Role changes ${alerts.periodKey}`, body: described, priority: 2, tags: ["eyes"] });
                breakoutsOut.push({ league: league.id, periodKey: alerts.periodKey, alerts: alerts.alerts.length });
              }
            } catch (e) {
              logger.error("breakouts failed", { league: league.id, error: (e as Error).message });
            }
          } catch (e) {
            logger.error("trade ideas failed", { league: league.id, error: (e as Error).message });
          }
        }
      }
      // Every channel refused a push: fail the run so the platform's retry sends what is kept (graded weeks are not
      // graded again; the ideas and role changes already delivered are not sent twice). Audit BUG-059.
      if (undelivered.length) throw new Error(`push not delivered (${undelivered.join("; ")}); kept for the retry`);
      return { graded: out, tradeIdeas: ideasOut, breakouts: breakoutsOut, ...(staleOut.length ? { stale: staleOut } : {}), scorecards: [...scorecard.keys()] };
    } finally {
      await close();
    }
}


/** How far back an ungraded week is still graded: its last game within three weeks. */
export const GRADE_LOOKBACK_MS = 21 * 86_400_000;

/**
 * A week is ready to grade when every regular-season game of it has a final score and the stats file has player rows
 * for every team that played (audit #7: the Tuesday 6 AM download can lag Monday night's game; graded then, Monday's
 * players would score 0). A week not ready waits for the next run.
 */
export function weekReadyToGrade(allGames: readonly ScheduleGame[], facts: readonly PlayerWeekFact[], season: number, week: number): boolean {
  const games = allGames.filter((g) => g.season === season && g.week === week && g.gameType === "REG");
  if (!games.length || games.some((g) => g.homeScore === undefined)) return false;
  const withRows = new Set(facts.filter((f) => f.season === season && f.week === week && f.position !== "DEF").map((f) => f.team as string));
  return games.every((g) => withRows.has(g.home) && withRows.has(g.away));
}

/**
 * Grade one league's oldest ungraded week that is ready (`weekReadyToGrade`), within the look-back: the grade, the recommendations' counterfactual grade, the week's open
 * moves expired, the week in review, the scorecard push (recommend mode). The `grade` snapshot is the week's "done"
 * marker and is written last (audit BUG-176: it was written first, so a run that died after it, on `expireOpen` or an
 * out-of-memory kill, left the week marked graded and the retry skipped it: the expiry, the review and the scorecard
 * were lost for good). Every step before it is safe to do again on a retry: the recommendations snapshot keeps the
 * first one (and the scorecard its line, built before the expiry), `expireOpen` only expires what is still open, the
 * review is rebuilt the same, and the scorecard goes through the outbox, which never sends a push twice. Returns
 * undefined when no week is ready or the week was graded already.
 */
export async function gradeLeagueWeek(
  db: Db,
  input: { league: { id: string; myTeam: number; mode?: string }; ruleset: Ruleset; season: number; allGames: readonly ScheduleGame[]; facts: PlayerWeekFact[]; now?: Date },
  deps: { deliver: (leagueId: string, key: string, message: OutboxPush) => Promise<unknown>; log?: { info: (message: string, data: Record<string, unknown>) => void; error: (message: string, data: Record<string, unknown>) => void } },
): Promise<{ periodKey: string; benchPointsLeft: number; recommendations?: string; text: string } | undefined> {
  const { league, ruleset, season, allGames, facts } = input;
  const log = deps.log ?? { info: () => undefined, error: () => undefined };
  const now = input.now ?? new Date();
  // Each week's latest plan, this season, not graded yet, ready, its last game within the look-back: the oldest first.
  // Only each plan's week is read here, and then the one plan chosen (audit O-02): the newest 60 plans used to be loaded
  // whole on each of up to four passes a league, in the task that was once killed for memory.
  const plans = await db
    .select({ id: snapshots.id, periodKey: sql<string | null>`${snapshots.payload}->>'periodKey'`, season: sql<string | null>`${snapshots.payload}->'period'->>'season'`, week: sql<string | null>`${snapshots.payload}->'period'->>'week'` })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, league.id), eq(snapshots.kind, "plan")))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(60);
  const gradedKeys = new Set((await db.select({ periodKey: snapshots.periodKey }).from(snapshots).where(and(eq(snapshots.leagueId, league.id), eq(snapshots.kind, "grade")))).map((g) => g.periodKey));
  const latestPerWeek = new Map<string, { id: string; periodKey: string; season: number; week: number | undefined }>();
  for (const row of plans) {
    if (row.periodKey === null || latestPerWeek.has(row.periodKey)) continue;
    latestPerWeek.set(row.periodKey, { id: row.id, periodKey: row.periodKey, season: Number(row.season), week: row.week === null ? undefined : Number(row.week) });
  }
  const lastKickoff = (week: number) => Math.max(...timedGames(allGames).filter((g) => g.season === season && g.week === week && g.gameType === "REG").map((g) => g.kickoff.getTime()));
  const chosen = [...latestPerWeek.values()]
    .filter((p) => p.season === season && p.week !== undefined && !gradedKeys.has(p.periodKey))
    .filter((p) => now.getTime() - lastKickoff(p.week!) <= GRADE_LOOKBACK_MS && weekReadyToGrade(allGames, facts, season, p.week!))
    .sort((a, b) => a.week! - b.week!)[0];
  if (!chosen) return undefined;
  const [planRow] = await db.select({ payload: snapshots.payload }).from(snapshots).where(eq(snapshots.id, chosen.id));
  const plan = planRow?.payload as Plan | undefined;
  if (!plan) return undefined;
  // Item E: every run of the week (the source logs) and the season's earlier grades (the FantasyPros map, the tally).
  const weekPlans = (await db.select().from(snapshots).where(and(eq(snapshots.leagueId, league.id), eq(snapshots.kind, "plan"), eq(snapshots.periodKey, plan.periodKey)))).map((p) => p.payload as Plan);
  const priorGrades = (await db.select().from(snapshots).where(and(eq(snapshots.leagueId, league.id), eq(snapshots.kind, "grade"), lt(snapshots.periodKey, plan.periodKey)))).map((g) => g.payload as Grade).filter((g) => g.periodKey.startsWith(`${season}-`));
  let grade: Grade;
  try {
    grade = gradePlan(ruleset, plan, facts, undefined, { weekPlans, priorGrades });
  } catch (e) {
    // The source comparison (item E) must never cost the week its grade: fall back to the plain grade.
    log.error("source grade failed; grading without it", { league: league.id, error: (e as Error).message });
    grade = gradePlan(ruleset, plan, facts);
  }
  let text = describeGrade(grade);
  // Counterfactual grade of every recommendation so far (MODEL.md → C), rebuilt from scratch, before
  // expireOpen turns this week's still-open moves into "ignored".
  let recommendations: string | undefined;
  try {
    const throughWeek = plan.period.week!;
    const recs = await collectRecommendations(db, { id: league.id, myTeam: league.myTeam }, throughWeek);
    const gradedRecs = gradeRecommendations(ruleset, recs, facts, throughWeek);
    const summary = summarize(gradedRecs, throughWeek);
    const stored = await recordRecommendationGrades(db, { leagueId: league.id, periodKey: plan.periodKey, throughWeek }, gradedRecs, summary);
    recommendations = describeRecommendations(summary);
    // A retry after the expiry below: the first attempt's line, built while this week's moves were still open.
    if (!stored.created) {
      const [first] = await db.select({ payload: snapshots.payload }).from(snapshots).where(eq(snapshots.id, stored.snapshotId));
      recommendations = (first?.payload as RecommendationsSnapshot | undefined)?.headline ?? recommendations;
    }
    text += `\n${recommendations}`;
  } catch (e) {
    log.error("recommendation grade failed", { league: league.id, error: (e as Error).message });
  }
  const expired = await expireOpen(db, league.id, plan.periodKey, "week graded");
  // The week in review (docs/BUILD-QUEUE.md 2b): every move's path and the lineup against the one Kyle saved,
  // built after the expiry so an unanswered move reads as one. It never costs the week its scorecard.
  try {
    const review = await collectWeekReview(db, { id: league.id, myTeam: league.myTeam }, { periodKey: plan.periodKey, season, week: plan.period.week!, grade, plannedLineup: plan.lineup, ruleset, facts, recommendations });
    const lines = describeWeekReview(review);
    await saveSnapshot(db, { leagueId: league.id, source: "grader", kind: "week-review", periodKey: plan.periodKey, fetchedAt: new Date(), payload: { ...review, text: lines } });
    const brief = lines.filter((l) => l.startsWith("Moves:") || l.startsWith("Lineup:"));
    if (brief.length) text += `\n${brief.join("\n")}`;
  } catch (e) {
    log.error("week review failed", { league: league.id, error: (e as Error).message });
  }
  log.info("graded", { league: league.id, text, expired: expired.length });
  // Sent now, before the trade-ideas phase: a failure there must not lose the scorecard. A push no channel takes is
  // kept and sent by the retry, which skips the grading itself as done (audit BUG-059).
  if (league.mode === "recommend") await deps.deliver(league.id, `scorecard|${plan.periodKey}`, { title: `Graded ${plan.periodKey}`, body: text, priority: 2, tags: ["bar_chart"] });
  // The "done" marker, last (audit BUG-176).
  await saveSnapshot(db, { leagueId: league.id, source: "grader", kind: "grade", periodKey: plan.periodKey, fetchedAt: new Date(), payload: grade });
  return { periodKey: plan.periodKey, benchPointsLeft: grade.benchPointsLeft, ...(recommendations ? { recommendations } : {}), text };
}
