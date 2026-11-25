/**
 * The week review on the in-memory database, through the real ledger functions: every decision path (Kyle's approve,
 * reject and Done, observe mode, the week ending), confirmed and failed results with their notes, and the lineup
 * against the one saved on Yahoo at the period's last import.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ImportedPlayer } from "@fa/connector-manual";
import { applyDecision, expireOpen, leagues, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import type { PlayerWeekFact } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { type Grade, type Plan, type WeekReview, collectWeekReview, describeWeekReview, lineupPoints, recordPlan, reviewMove } from "../src/index";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hypeseason/ruleset.v1.json", import.meta.url), "utf8")));
const L = "hypeseason";
const P = "2026-w07";
const fact = (id: string, position: PlayerWeekFact["position"], stats: Record<string, number>, played = true): PlayerWeekFact =>
  ({ season: 2026, week: 7, id, name: id, position, team: "DAL" as never, stats, played });
const facts: PlayerWeekFact[] = [
  fact("wrA", "WR", { rec: 6, rec_yd: 80 }), // 3 + 4 = 7
  fact("wrB", "WR", { rec: 4, rec_yd: 40 }), // 2 + 2 = 4
  fact("rbX", "RB", { rush_yd: 100 }), // 5
  fact("rbY", "RB", { rush_yd: 20 }, false), // did not play: 0
];
const p = (id: string, slot: string, position: ImportedPlayer["position"] = "WR"): ImportedPlayer => ({ id, name: id, positions: [position], position, slot, bye: false, matchedVia: "test" });
const plan = (intents: Plan["intents"], at: string): Plan => ({
  leagueId: L, period: { season: 2026, week: 7 }, periodKey: P, modelVersion: "v1", seed: 1, generatedAt: at,
  forecasts: {}, lineup: [], previousLineup: [], changes: [], myTotal: { mean: 80, sd: 15, p10: 60, p50: 80, p90: 100 }, streaming: [], scratches: [], intents, notes: [],
});
const grade: Grade = {
  leagueId: L, periodKey: P, modelVersion: "v1", starters: [], projectedTotal: 14, actualTotal: 12, starterMae: 2, starterBias: -1, hindsightBest: 16, benchPointsLeft: 4, missing: [], won: true,
};

let handle: Awaited<ReturnType<typeof openMemoryDb>>;
let review: WeekReview;
const move = (summary: string) => review.moves.find((m) => m.summary === summary)!;

beforeAll(async () => {
  handle = await openMemoryDb();
  const { db } = handle;
  await db.insert(leagues).values({ id: L, name: "HypeSeason", sport: "nfl", platform: "yahoo" });
  const intent = (type: "set_lineup" | "add_drop" | "waiver_claim" | "trade_respond", payload: unknown, summary: string) =>
    recordIntent(db, { leagueId: L, period: { season: 2026, week: 7 }, type, payload, actor: "planner", explanation: { summary } });

  await saveSnapshot(db, { leagueId: L, source: "planner", kind: "plan", periodKey: P, fetchedAt: new Date("2026-10-21T01:00:00Z"), payload: plan([], "2026-10-21T01:00:00Z") });
  await saveSnapshot(db, { leagueId: L, source: "planner", kind: "plan", periodKey: P, fetchedAt: new Date("2026-10-25T15:30:00Z"), payload: plan([], "2026-10-25T15:30:00Z") });
  // Kyle's saved lineup at the last import: wrB and rbY start; the plan's lineup started wrA and rbX.
  await saveSnapshot(db, { leagueId: L, source: "yahoo-page", kind: "roster-import", periodKey: P, fetchedAt: new Date("2026-10-20T16:03:50Z"), payload: { rosters: { "6": [p("wrA", "WR"), p("rbX", "RB", "RB")] } } });
  await saveSnapshot(db, { leagueId: L, source: "yahoo-page", kind: "roster-import", periodKey: P, fetchedAt: new Date("2026-10-24T16:00:00Z"), payload: { rosters: { "6": [p("wrA", "BN"), p("wrB", "WR"), p("rbX", "BN", "RB"), p("rbY", "RB", "RB")] } } });

  // Approved and confirmed from the platform.
  const a = await intent("set_lineup", { slots: { wrA: "WR" } }, "lineup: start wrA");
  await transition(db, { actionId: a.action.id, from: "proposed", to: "awaiting_approval", actor: "planner" });
  await applyDecision(db, { actionIds: [a.action.id], decision: "approve", actor: "kyle:ntfy" });
  await transition(db, { actionId: a.action.id, from: "submitted", to: "confirmed", actor: "executor:yahoo", note: "re-read shows wrA at WR", platformRef: "re-read" });
  // Approved, then failed with its reason.
  const b = await intent("add_drop", { add: "rbX", drop: "rbY" }, "add rbX, drop rbY");
  await transition(db, { actionId: b.action.id, from: "proposed", to: "awaiting_approval", actor: "planner" });
  await applyDecision(db, { actionIds: [b.action.id], decision: "approve", actor: "kyle:ntfy" });
  await transition(db, { actionId: b.action.id, from: "submitted", to: "failed", actor: "executor:yahoo", note: "owned by team 3" });
  // Rejected by Kyle.
  const c = await intent("waiver_claim", { add: "wrB", drop: "wrA" }, "claim wrB, drop wrA");
  await transition(db, { actionId: c.action.id, from: "proposed", to: "awaiting_approval", actor: "planner" });
  await applyDecision(db, { actionIds: [c.action.id], decision: "reject", actor: "kyle:ntfy" });
  // A by-hand move Kyle reported done.
  const d = await intent("trade_respond", { give: ["wrA"], get: ["wrB"], decision: "reject" }, "reject team 4's offer");
  await transition(db, { actionId: d.action.id, from: "proposed", to: "alerted", actor: "planner" });
  await applyDecision(db, { actionIds: [d.action.id], decision: "done", actor: "kyle:ntfy" });
  // Observe mode: recorded, then cancelled by policy.
  await recordPlan(db, plan([{ type: "add_drop", payload: { add: "rbY", drop: "rbX", position: "RB" }, summary: "observe: add rbY" }], "2026-10-22T12:00:00Z"), { mode: "observe" });
  // Nobody acted: the week's grade expires it.
  await intent("set_lineup", { slots: { wrB: "WR" } }, "lineup: start wrB");
  await expireOpen(db, L, P, "week graded");

  review = await collectWeekReview(db, { id: L, myTeam: 6 }, {
    periodKey: P, season: 2026, week: 7, grade, ruleset, facts, recommendations: "Recommendations: 2 taken",
    plannedLineup: [{ playerId: "wrA", slot: "WR" }, { playerId: "rbX", slot: "RB" }], now: new Date("2026-10-27T13:30:00Z"),
  });
});
afterAll(async () => handle.close());

describe("week review", () => {
  it("lists the period's plans and every move with Kyle's decision and the platform's answer", () => {
    expect(review.plans.map((x) => x.at)).toEqual(["2026-10-21T01:00:00.000Z", "2026-10-22T12:00:00.000Z", "2026-10-25T15:30:00.000Z"]);
    expect(move("lineup: start wrA")).toMatchObject({ decision: "approved", decidedBy: "kyle:ntfy", result: "confirmed" });
    expect(move("add rbX, drop rbY")).toMatchObject({ decision: "approved", result: "failed", note: "owned by team 3" });
    expect(move("claim wrB, drop wrA")).toMatchObject({ decision: "rejected", result: "not_run" });
    expect(move("reject team 4's offer")).toMatchObject({ decision: "reported_done", result: "unverified" });
    expect(move("observe: add rbY")).toMatchObject({ decision: "observed", result: "not_run" });
    expect(move("lineup: start wrB")).toMatchObject({ decision: "expired", result: "not_run", note: "week graded" });
    expect(review.counts).toMatchObject({ approved: 2, rejected: 1, reported_done: 1, observed: 1, expired: 1, confirmed: 1, failed: 1, auto: 0 });
  });
  it("scores Kyle's saved lineup at the last import against the plan's", () => {
    // Last import: wrB (4) and rbY (did not play: 0) started. The plan's lineup scored 12 on the grade.
    expect(review.lineup).toEqual({ planned: 12, hindsightBest: 16, yours: { points: 4, importedAt: "2026-10-24T16:00:00.000Z", differs: true }, vsYours: 8 });
    expect(review.won).toBe(true);
  });
  it("reads as a short text for the Scorecard and the Tuesday push", () => {
    const text = describeWeekReview(review).join("\n");
    expect(text).toContain("Week review 2026-w07");
    expect(text).toContain("Moves: 6 recommended · 2 approved · 1 by hand · 1 rejected · 1 unanswered · 1 confirmed · 1 failed");
    expect(text).toContain("add rbX, drop rbY → you approved, FAILED (owned by team 3)");
    expect(text).toContain("so the plan's was +8.0");
    expect(text).toContain("Recommendations: 2 taken");
  });
  it("counts only starters (bench and IR slots score nothing) and only players who played", () => {
    expect(lineupPoints(ruleset, [p("wrA", "WR"), p("wrB", "BN"), p("rbX", "IR", "RB"), p("rbY", "RB", "RB")], facts, 2026, 7)).toBe(7);
  });
  it("a plan lineup replaced by Kyle's own lineup is superseded, not rejected; his reject tap stays a reject (audit BUG-069)", () => {
    const row = { id: "x", type: "set_lineup" as const, status: "cancelled" as const, explanation: { summary: "Set lineup" }, createdAt: new Date("2026-10-25T15:30:00Z") };
    const ev = (actor: string, note: string | null) => [{ actionId: "x", fromStatus: "awaiting_approval" as const, toStatus: "cancelled" as const, actor, note, at: new Date("2026-10-25T16:00:00Z") }];
    expect(reviewMove(row, ev("kyle:site", "replaced by Kyle's own lineup (own-1)"))).toMatchObject({ decision: "superseded", decidedBy: "kyle:site", result: "not_run" });
    expect(reviewMove(row, ev("kyle:ntfy", null)).decision).toBe("rejected");
    expect(reviewMove(row, ev("planner", "superseded by a2, the lineup saved automatically (auto)")).decision).toBe("superseded");
    expect(reviewMove(row, ev("policy", "observe mode: recorded only")).decision).toBe("observed");
    expect(describeWeekReview({ ...review, moves: [reviewMove(row, ev("kyle:site", "replaced by Kyle's own lineup (own-1)"))] }).join("\n")).toContain("Set lineup → replaced by a newer move (replaced by Kyle's own lineup (own-1))");
  });
});
