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
import { and, desc, eq, lt } from "drizzle-orm";
import { expireOpen, openPostgres, snapshots } from "@fa/db";
import { SOURCES, fetchText, parseCsv, parseGames, saveSnapshot } from "@fa/ingest";
import { defenseFacts, playerFacts } from "@fa/models";
import { breakoutsSnapshot, collectRecommendations, collectWeekReview, describeBreakouts, describeGrade, describeIdeas, describeRecommendations, describeWeekReview, gradePlan, gradeRecommendations, playoffOdds, recordRecommendationGrades, summarize, tradeIdeasSnapshot, type Grade, type Plan } from "@fa/planner";
import { buildPlanInput } from "../lib/context";
import { requireRuleset } from "@fa/rules";
import { env, repoFile } from "../lib/env";
import { type OutboxPush, type PushNotice, deliverOnce, pendingPushes, push } from "../lib/push";
import { loadJobLeagues, planLeague } from "../lib/registry";

export const gradeWeek = schedules.task({
  id: "grade-week",
  cron: { pattern: "0 6 * * 2", timezone: "America/Los_Angeles" },
  run: async () => {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      // The league registry (lib/registry.ts): NFL leagues with their planner config and mode.
      const nflLeagues = (await loadJobLeagues(db, { warn: (m, d) => logger.warn(m, d) })).filter((l) => l.sport === "nfl").map((l) => ({ ...planLeague(l), mode: l.mode }));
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
        // The most recent plan whose week has fully played (last game final).
        const plans = await db.select().from(snapshots).where(and(eq(snapshots.leagueId, league.id), eq(snapshots.kind, "plan"))).orderBy(desc(snapshots.fetchedAt)).limit(20);
        const plan = plans.map((p) => p.payload as Plan).find((p) => allGames.filter((g) => g.season === season && g.week === p.period.week && g.gameType === "REG").every((g) => g.homeScore !== undefined));
        if (!plan) continue;
        const already = await db.select({ id: snapshots.id }).from(snapshots).where(and(eq(snapshots.leagueId, league.id), eq(snapshots.kind, "grade"), eq(snapshots.periodKey, plan.periodKey))).limit(1);
        if (already[0]) continue;
        // Item E: every run of the week (the source logs) and the season's earlier grades (the FantasyPros map, the tally).
        const weekPlans = (await db.select().from(snapshots).where(and(eq(snapshots.leagueId, league.id), eq(snapshots.kind, "plan"), eq(snapshots.periodKey, plan.periodKey)))).map((p) => p.payload as Plan);
        const priorGrades = (await db.select().from(snapshots).where(and(eq(snapshots.leagueId, league.id), eq(snapshots.kind, "grade"), lt(snapshots.periodKey, plan.periodKey)))).map((g) => g.payload as Grade).filter((g) => g.periodKey.startsWith(`${season}-`));
        let grade: Grade;
        try {
          grade = gradePlan(ruleset, plan, facts, undefined, { weekPlans, priorGrades });
        } catch (e) {
          // The source comparison (item E) must never cost the week its grade: fall back to the plain grade.
          logger.error("source grade failed; grading without it", { league: league.id, error: (e as Error).message });
          grade = gradePlan(ruleset, plan, facts);
        }
        await saveSnapshot(db, { leagueId: league.id, source: "grader", kind: "grade", periodKey: plan.periodKey, fetchedAt: new Date(), payload: grade });
        let text = describeGrade(grade);
        // Counterfactual grade of every recommendation so far (MODEL.md → C), rebuilt from scratch, before
        // expireOpen turns this week's still-open moves into "ignored".
        let recommendations: string | undefined;
        try {
          const throughWeek = plan.period.week!;
          const recs = await collectRecommendations(db, { id: league.id, myTeam: league.myTeam }, throughWeek);
          const gradedRecs = gradeRecommendations(ruleset, recs, facts, throughWeek);
          const summary = summarize(gradedRecs, throughWeek);
          await recordRecommendationGrades(db, { leagueId: league.id, periodKey: plan.periodKey, throughWeek }, gradedRecs, summary);
          recommendations = describeRecommendations(summary);
          text += `\n${recommendations}`;
        } catch (e) {
          logger.error("recommendation grade failed", { league: league.id, error: (e as Error).message });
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
          logger.error("week review failed", { league: league.id, error: (e as Error).message });
        }
        logger.info("graded", { league: league.id, text, expired: expired.length });
        // Sent now, before the trade-ideas phase: a failure there must not lose the scorecard. A push no channel takes is
        // kept and sent by the retry, which skips the grading itself as done (audit BUG-059).
        if (league.mode === "recommend") await deliver(league.id, `scorecard|${plan.periodKey}`, { title: `Graded ${plan.periodKey}`, body: text, priority: 2, tags: ["bar_chart"] });
        scorecard.set(league.id, { periodKey: plan.periodKey, text });
        out.push({ league: league.id, periodKey: plan.periodKey, benchPointsLeft: grade.benchPointsLeft, recommendations });
      }
      // Trade ideas for the coming week, from the same inputs the planner uses.
      const now = new Date();
      const upcoming = allGames.filter((g) => g.season === season && g.gameType === "REG" && g.kickoff > now).sort((a, b) => a.kickoff.getTime() - b.kickoff.getTime());
      const week = upcoming[0]?.week;
      const ideasOut: Array<{ league: string; periodKey: string; ideas: number }> = [];
      const breakoutsOut: Array<{ league: string; periodKey: string; alerts: number }> = [];
      if (week) {
        for (const league of nflLeagues) {
          try {
            const input = await buildPlanInput(db, league, week, now);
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
      return { graded: out, tradeIdeas: ideasOut, breakouts: breakoutsOut, scorecards: [...scorecard.keys()] };
    } finally {
      await close();
    }
  },
});
