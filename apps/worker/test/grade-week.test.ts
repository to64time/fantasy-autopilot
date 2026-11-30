/**
 * `grade-week` on PGlite (audit BUG-176): the grade snapshot marks a week done, so it is written last; a run that dies
 * on the way leaves the week ungraded and the retry does every step (the expiry, the review, the scorecard) once.
 */
import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { actions, leagues, recordIntent, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import type { Game } from "@fa/ingest";
import { saveSnapshot } from "@fa/ingest";
import type { PlayerWeekFact } from "@fa/models";
import type { Plan } from "@fa/planner";
import { requireRuleset } from "@fa/rules";
import { type OutboxPush, deliverOnce } from "../src/lib/push";
import { gradeLeagueWeek, weekReadyToGrade } from "../src/trigger/grade-week";

// The first expiry throws, as a database error or a killed run would stop it.
const failures = vi.hoisted(() => ({ expireOpen: 0 }));
vi.mock("@fa/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@fa/db")>();
  return {
    ...real,
    expireOpen: async (...args: Parameters<typeof real.expireOpen>) => {
      if (failures.expireOpen > 0) {
        failures.expireOpen--;
        throw new Error("connection terminated");
      }
      return real.expireOpen(...args);
    },
  };
});

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hypeseason/ruleset.v1.json", import.meta.url), "utf8")));
const fc = (id: string, name: string, position: "QB" | "RB" | "WR" | "TE" | "K" | "DEF", expected: number) => ({
  id, name, position, status: "" as const, onBye: false, locked: false, pPlay: 1, pPlaySim: 1, meanIfPlays: expected, sdIfPlays: 5, expected, baseMean: expected, parts: { market: 1 },
});
const plan: Plan = {
  leagueId: "hypeseason", period: { season: 2026, week: 6 }, periodKey: "2026-w06", modelVersion: "v1", seed: 1, generatedAt: "2026-10-18T15:00:00Z",
  forecasts: { qb: fc("qb", "QB One", "QB", 18), rb1: fc("rb1", "RB One", "RB", 12), wr1: fc("wr1", "WR One", "WR", 11), wr2: fc("wr2", "WR Two", "WR", 9) },
  lineup: [{ slot: "QB", playerId: "qb" }, { slot: "RB", playerId: "rb1" }, { slot: "WR", playerId: "wr1" }, { slot: "BN", playerId: "wr2" }],
  previousLineup: [], changes: [], myTotal: { mean: 41, sd: 10, p10: 28, p50: 41, p90: 54 }, winProbability: 0.6, streaming: [], scratches: [], intents: [], notes: [],
};
const fact = (id: string, position: PlayerWeekFact["position"], stats: Record<string, number>, team: PlayerWeekFact["team"] = "BUF", week = 6): PlayerWeekFact => ({ season: 2026, week, id, name: id, position, team, stats, played: true });
// The opponent's rows too: a week is graded only once the stats file has every team that played (audit #7).
const facts = [fact("qb", "QB", { pass_yd: 300, pass_td: 2 }), fact("rb1", "RB", { rush_yd: 100 }), fact("wr1", "WR", { rec: 6, rec_yd: 80 }), fact("wr2", "WR", { rec: 10, rec_yd: 140 }), fact("nyjqb", "QB", { pass_yd: 200 }, "NYJ")];
const game: Game = { gameId: "2026_06_BUF_NYJ", season: 2026, week: 6, gameType: "REG", gameday: "2026-10-18", gametime: "13:00", kickoff: new Date("2026-10-18T17:00:00Z"), home: "NYJ", away: "BUF", homeScore: 17, awayScore: 24 } as Game;
const league = { id: "hypeseason", myTeam: 6, mode: "recommend" };
/** The Tuesday after the fixture's week 6. */
const tuesday = new Date("2026-10-20T13:00:00Z");

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" });
  await saveSnapshot(h.db, { leagueId: "hypeseason", source: "planner", kind: "plan", periodKey: plan.periodKey, fetchedAt: new Date(plan.generatedAt), payload: plan });
  // A move nobody answered that week: the grading expires it.
  const open = await recordIntent(h.db, { leagueId: "hypeseason", period: plan.period, type: "add_drop", payload: { add: "wr9", drop: "wr2", position: "WR" }, actor: "planner" });
  return { ...h, openId: open.action.id };
}

const kinds = async (db: Awaited<ReturnType<typeof setup>>["db"], kind: string) => db.select().from(snapshots).where(and(eq(snapshots.leagueId, "hypeseason"), eq(snapshots.kind, kind)));

describe("grade-week (audit BUG-176)", () => {
  it("a run that dies after grading leaves the week ungraded, and the retry completes every step once", async () => {
    const { db, close, openId } = await setup();
    const sent: OutboxPush[] = [];
    const deliver = (leagueId: string, key: string, message: OutboxPush) => deliverOnce(db, { leagueId, key, message }, async (m) => sent.push(m));
    const input = { league, ruleset, season: 2026, allGames: [game], facts, now: tuesday };

    failures.expireOpen = 1;
    await expect(gradeLeagueWeek(db, input, { deliver })).rejects.toThrow(/connection terminated/);
    // Not marked done: no grade, no scorecard; the move is still open.
    expect(await kinds(db, "grade")).toHaveLength(0);
    expect(sent).toHaveLength(0);

    // The platform's retry: graded, the move expired, the review stored, the scorecard sent.
    const r = await gradeLeagueWeek(db, input, { deliver });
    expect(r).toMatchObject({ periodKey: "2026-w06" });
    expect(await kinds(db, "grade")).toHaveLength(1);
    expect(await kinds(db, "week-review")).toHaveLength(1);
    expect(await kinds(db, "recommendations")).toHaveLength(1);
    const [row] = await db.select({ status: actions.status }).from(actions).where(eq(actions.id, openId));
    expect(row?.status).toBe("expired");
    expect(sent).toEqual([expect.objectContaining({ title: "Graded 2026-w06" })]);
    expect(sent[0]!.body).toBe(r!.text);

    // A third run finds the week done and sends nothing.
    expect(await gradeLeagueWeek(db, input, { deliver })).toBeUndefined();
    expect(sent).toHaveLength(1);
    expect(await kinds(db, "grade")).toHaveLength(1);
    await close();
  });

  it("a run that dies after the scorecard went out grades the week on the retry without a second push", async () => {
    const { db, close } = await setup();
    const sent: OutboxPush[] = [];
    let die = true;
    const deliver = async (leagueId: string, key: string, message: OutboxPush) => {
      const r = await deliverOnce(db, { leagueId, key, message }, async (m) => sent.push(m));
      if (die) {
        die = false;
        throw new Error("killed after the push");
      }
      return r;
    };
    const input = { league, ruleset, season: 2026, allGames: [game], facts, now: tuesday };
    await expect(gradeLeagueWeek(db, input, { deliver })).rejects.toThrow(/killed/);
    expect(await kinds(db, "grade")).toHaveLength(0);
    expect(await gradeLeagueWeek(db, input, { deliver })).toMatchObject({ periodKey: "2026-w06" });
    expect(await kinds(db, "grade")).toHaveLength(1);
    expect(sent).toHaveLength(1);
    await close();
  });
});

describe("grade-week picks the week to grade (audit #7)", () => {
  const week7: Game = { ...game, gameId: "2026_07_BUF_MIA", week: 7, gameday: "2026-10-25", kickoff: new Date("2026-10-25T17:00:00Z"), home: "MIA", away: "BUF", homeScore: 10, awayScore: 20 } as Game;
  const plan7: Plan = { ...plan, period: { season: 2026, week: 7 }, periodKey: "2026-w07", generatedAt: "2026-10-25T15:00:00Z" };
  const facts7 = [fact("qb", "QB", { pass_yd: 250 }, "BUF", 7), fact("miaqb", "QB", { pass_yd: 150 }, "MIA", 7)];
  const deliverTo = (db: Awaited<ReturnType<typeof setup>>["db"], sent: OutboxPush[]) => (leagueId: string, key: string, message: OutboxPush) => deliverOnce(db, { leagueId, key, message }, async (m) => sent.push(m));

  it("waits while the stats file lacks a team that played (Monday night not in yet); grades once it is in", async () => {
    const { db, close } = await setup();
    const sent: OutboxPush[] = [];
    const lagging = facts.filter((f) => f.team !== "NYJ");
    expect(await gradeLeagueWeek(db, { league, ruleset, season: 2026, allGames: [game], facts: lagging, now: tuesday }, { deliver: deliverTo(db, sent) })).toBeUndefined();
    expect(await kinds(db, "grade")).toHaveLength(0);
    expect(await gradeLeagueWeek(db, { league, ruleset, season: 2026, allGames: [game], facts, now: tuesday }, { deliver: deliverTo(db, sent) })).toMatchObject({ periodKey: "2026-w06" });
    await close();
  });

  it("a week its Tuesday could not grade is graded the next Tuesday, before the newer week", async () => {
    const { db, close } = await setup();
    await saveSnapshot(db, { leagueId: "hypeseason", source: "planner", kind: "plan", periodKey: plan7.periodKey, fetchedAt: new Date(plan7.generatedAt), payload: plan7 });
    const sent: OutboxPush[] = [];
    const input = { league, ruleset, season: 2026, allGames: [game, week7], facts: [...facts, ...facts7], now: new Date("2026-10-27T13:00:00Z") };
    expect(await gradeLeagueWeek(db, input, { deliver: deliverTo(db, sent) })).toMatchObject({ periodKey: "2026-w06" });
    expect(await gradeLeagueWeek(db, input, { deliver: deliverTo(db, sent) })).toMatchObject({ periodKey: "2026-w07" });
    expect(await gradeLeagueWeek(db, input, { deliver: deliverTo(db, sent) })).toBeUndefined();
    expect(weekReadyToGrade([game], facts, 2026, 6)).toBe(true);
    expect(weekReadyToGrade([{ ...game, homeScore: undefined } as Game], facts, 2026, 6)).toBe(false);
    await close();
  });

  it("does not reach back past three weeks", async () => {
    const { db, close } = await setup();
    const sent: OutboxPush[] = [];
    expect(await gradeLeagueWeek(db, { league, ruleset, season: 2026, allGames: [game], facts, now: new Date("2026-11-30T14:00:00Z") }, { deliver: deliverTo(db, sent) })).toBeUndefined();
    await close();
  });
});
