/**
 * collectRecommendations on the in-memory database, through the real ledger functions: every outcome
 * path, repeats collapsing, ideas and held offers from snapshots, and the rule that `expected` lives in
 * the explanation so a re-recorded plan creates no new ledger rows.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { idempotencyKey } from "@fa/core";
import type { ImportedPlayer } from "@fa/connector-manual";
import { actions, applyDecision, expireOpen, leagues, recordIntent, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { eq } from "drizzle-orm";
import { collectRecommendations, recordPlan, recordRecommendationGrades, type Plan, type Recommendation } from "../src/index";

const L = "hypeseason";
const league = { id: L, myTeam: 6 };
const p = (id: string, slot = "BN"): ImportedPlayer => ({ id, name: id, positions: ["WR"], position: "WR", slot, bye: false, matchedVia: "test" });
const grade = (perWeek: number) => ({ weeks: 10, mine: { before: 0, after: 0, delta: 10 * perWeek, perWeek, rosterAfter: 15, overCapacity: 0, unfillableWeeks: [] }, theirs: { before: 0, after: 0, delta: 0, perWeek: 0, rosterAfter: 15, overCapacity: 0, unfillableWeeks: [] }, issues: [], verdict: "consider" as const, reason: "test" });
const plan = (week: number, intents: Plan["intents"], extra: Partial<Plan> = {}): Plan => ({
  leagueId: L, period: { season: 2026, week }, periodKey: `2026-w0${week}`, modelVersion: "v1", seed: 1, generatedAt: `2026-10-0${week}T12:00:00Z`,
  forecasts: {}, lineup: [], previousLineup: [], changes: [], myTotal: { mean: 80, sd: 15, p10: 60, p50: 80, p90: 100 }, winProbability: 0.5, streaming: [], scratches: [], intents, notes: [], ...extra,
});

let handle: Awaited<ReturnType<typeof openMemoryDb>>;
let recs: Recommendation[];
const byKey = (k: string) => recs.find((r) => r.key === k)!;

beforeAll(async () => {
  handle = await openMemoryDb();
  const { db } = handle;
  await db.insert(leagues).values({ id: L, name: "HypeSeason", sport: "nfl", platform: "yahoo" });
  const intent = (week: number, type: "add" | "add_drop" | "drop" | "waiver_claim" | "trade_respond" | "trade_propose" | "set_lineup", payload: unknown, actor = "planner") =>
    recordIntent(db, { leagueId: L, period: { season: 2026, week }, type, payload, actor, explanation: { summary: `${type} wk${week}` } });

  // An import before anything was recommended (the plan's input): never evidence of a move.
  await saveSnapshot(db, { leagueId: L, source: "yahoo-page", kind: "roster-import", periodKey: "2026-w05", fetchedAt: new Date(Date.now() - 3_600_000), payload: { rosters: { "6": [p("wr1"), p("wr2"), p("DEF:CIN", "DEF"), p("rbA")] } } });

  // observed: observe mode records then cancels (actor "policy"). Week 5 streaming pickup, with the expected gain.
  await recordPlan(db, plan(5, [{ type: "add_drop", payload: { add: "DEF:NYJ", drop: "DEF:CIN", position: "DEF" }, summary: "DEF: add NYJ, drop CIN (+2.0)", expected: { gainThisWeek: 2 } }]), { mode: "observe" });
  // declined: alerted, then Kyle's reject tap.
  const declined = await intent(5, "add_drop", { add: "wrX", drop: "wr1", position: "WR" });
  await transition(db, { actionId: declined.action.id, from: "proposed", to: "alerted", actor: "notifier" });
  await applyDecision(db, { actionIds: [declined.action.id], decision: "reject", actor: "kyle:ntfy", note: "no" });
  // taken_reported: alerted, then Kyle's Done tap.
  const reported = await intent(5, "add", { add: "wrY", drop: null, position: "WR" });
  await transition(db, { actionId: reported.action.id, from: "proposed", to: "alerted", actor: "notifier" });
  await applyDecision(db, { actionIds: [reported.action.id], decision: "done", actor: "kyle:ntfy" });
  // taken_confirmed: alerted, then the page re-read confirms it.
  const confirmed = await intent(5, "waiver_claim", { add: "wrZ", drop: "wr2", position: "WR" });
  await transition(db, { actionId: confirmed.action.id, from: "proposed", to: "alerted", actor: "notifier" });
  await transition(db, { actionId: confirmed.action.id, from: "alerted", to: "confirmed", actor: "verifier:yahoo-page", platformRef: "page" });
  // failed: approved, then the executor could not make it.
  const failed = await intent(5, "trade_respond", { team: 2, give: ["wr1"], get: ["rbQ"], decision: "accept" });
  await applyDecision(db, { actionIds: [failed.action.id], decision: "approve", actor: "kyle:web" });
  await transition(db, { actionId: failed.action.id, from: "submitted", to: "failed", actor: "executor:yahoo", note: "page changed" });
  // ignored: left open until the week was graded.
  await intent(5, "drop", { add: null, drop: "rbA", position: "RB" });
  // Not the planner's: Kyle's own row is not a recommendation; a lineup is graded elsewhere.
  await intent(5, "add", { add: "wrK", drop: null, position: "WR" }, "kyle");
  await intent(5, "set_lineup", { lineup: [{ slot: "WR", playerId: "wr1" }] });
  await expireOpen(db, L, "2026-w05", "week graded");

  // Week 6: the same streaming move again (declined this time), a trade proposal still pending, and a row beyond throughWeek.
  const again = await intent(6, "add_drop", { add: "DEF:NYJ", drop: "DEF:CIN", position: "DEF" });
  await applyDecision(db, { actionIds: [again.action.id], decision: "reject", actor: "kyle:slack" });
  await intent(6, "trade_propose", { team: 3, give: ["wr2"], get: ["teT"] });
  await intent(7, "add", { add: "wrLater", drop: null, position: "WR" });

  // Tuesday trade ideas (4 ideas: the top 3 count) and a held incoming offer in the week 6 plan.
  const idea = (team: number, give: string, get: string, perWeek: number) => ({ team, offer: { give: [give], get: [get] }, giveNames: [give], getNames: [get], grade: grade(perWeek) });
  await saveSnapshot(db, { leagueId: L, source: "planner", kind: "trade-ideas", periodKey: "2026-w06", fetchedAt: new Date(Date.now() + 1000), payload: { ideas: [idea(2, "wr1", "rbQ", 3), idea(3, "wr2", "teT", 2.5), idea(4, "rbA", "wrM", 2), idea(5, "wr1", "wrN", 1)] } });
  await recordPlan(db, plan(6, [], {
    tradeOffers: [
      { offer: { id: "o1", otherTeam: 7, give: ["rbA"], get: ["rbH"] }, graded: { offer: { team: 7, give: ["rbA"], get: ["rbH"] }, giveNames: ["rbA"], getNames: ["rbH"], grade: grade(0.4), weeks: [6], notes: [] } },
      { offer: { id: "o2", otherTeam: 8, give: ["wr2"], get: ["wrP"] }, graded: { offer: { team: 8, give: ["wr2"], get: ["wrP"] }, giveNames: ["wr2"], getNames: ["wrP"], grade: grade(-3), weeks: [6], notes: [] }, decision: "reject" },
      { offer: { id: "o3", otherTeam: 9, give: ["wr1"], get: [] }, hold: "players did not resolve" },
    ],
  }), { mode: "observe" });

  // A later import: the ignored drop was made by hand (rbA gone), the trade with team 3 went through (wr2 gone, teT here),
  // the held offer o1 did not (rbA gone but rbH absent). NYJ was never added.
  await saveSnapshot(db, { leagueId: L, source: "yahoo-page", kind: "roster-import", periodKey: "2026-w06", fetchedAt: new Date(Date.now() + 60_000), payload: { rosters: { "6": [p("wr1"), p("DEF:CIN", "DEF"), p("teT"), p("wrY"), p("wrZ")] } } });
  recs = await collectRecommendations(db, league, 6);
});
afterAll(async () => {
  await handle.close();
});

describe("collectRecommendations", () => {
  it("reads every outcome from the ledger's status and events", () => {
    expect(byKey("add_drop|wrX|wr1")).toMatchObject({ kind: "pickup", week: 5, status: "cancelled", outcome: "declined", evidence: "kyle:ntfy: no" });
    expect(byKey("add|wrY|")).toMatchObject({ outcome: "taken_reported", status: "reported_done" });
    expect(byKey("waiver_claim|wrZ|wr2")).toMatchObject({ outcome: "taken_confirmed", status: "confirmed" });
    expect(byKey("trade_respond|rbQ|wr1")).toMatchObject({ kind: "trade_respond", outcome: "failed", evidence: "page changed", add: ["rbQ"], drop: ["wr1"] });
    expect(byKey("trade_propose|teT|wr2")).toMatchObject({ kind: "trade_propose", week: 6, status: "proposed", outcome: "taken_by_hand" });
    expect(byKey("trade_propose|teT|wr2").evidence).toMatch(/^the 2026-w06 import of .* shows the move \(ledger: proposed\)$/);
  });
  it("a later import showing the move makes it taken by hand; an earlier import is never evidence", () => {
    expect(byKey("drop||rbA")).toMatchObject({ status: "expired", outcome: "taken_by_hand" });
    expect(byKey("drop||rbA").evidence).toContain("ledger: expired");
  });
  it("leaves out rows not proposed by the planner, lineups, and weeks after throughWeek", () => {
    expect(recs.find((r) => r.add.includes("wrK"))).toBeUndefined();
    expect(recs.find((r) => r.type === "set_lineup")).toBeUndefined();
    expect(recs.find((r) => r.add.includes("wrLater"))).toBeUndefined();
  });
  it("collapses the repeated streaming move onto week 5 with the observe-mode expectation and the week 6 decline", () => {
    const r = byKey("add_drop|DEF:NYJ|DEF:CIN");
    expect(r.week).toBe(5);
    expect(r.summary).toBe("DEF: add NYJ, drop CIN (+2.0)");
    expect(r.expected).toEqual({ gainThisWeek: 2 });
    expect(r.outcome).toBe("declined");
    expect(r.repeats).toHaveLength(1);
    expect(r.repeats[0]).toMatchObject({ week: 6, status: "cancelled", outcome: "declined" });
    expect(recs.filter((x) => x.key === r.key)).toHaveLength(1);
  });
  it("lists the top three trade ideas as never sent, merged with a proposal of the same trade", () => {
    const ideas = recs.filter((r) => r.kind === "trade_idea");
    expect(ideas.map((r) => r.key).sort()).toEqual(["trade_propose|rbQ|wr1", "trade_propose|wrM|rbA"]);
    expect(ideas[0]).toMatchObject({ outcome: "not_sent", week: 6, type: "trade_propose" });
    expect(byKey("trade_propose|rbQ|wr1").expected).toEqual({ gainRos: 30, perWeek: 3 });
    // The second idea is the trade_propose row's trade: one record, the ledger's kind, the idea as a repeat.
    const merged = byKey("trade_propose|teT|wr2");
    expect(merged.kind).toBe("trade_propose");
    expect(merged.actionId).toBeDefined();
    expect(merged.repeats).toHaveLength(1);
    expect(merged.repeats[0]).toMatchObject({ week: 6, outcome: "taken_by_hand", actionId: undefined }); // the idea: the same import shows its trade
    expect(merged.repeats[0]!.snapshotId).toBeDefined();
    expect(merged.expected).toEqual({ gainRos: 25, perWeek: 2.5 });
    expect(recs.find((r) => r.add.includes("wrN"))).toBeUndefined(); // the fourth idea
  });
  it("holds incoming offers left to Kyle's call, graded ones only, with the later import deciding", () => {
    const held = recs.filter((r) => r.kind === "trade_offer");
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ key: "trade_respond|rbH|rbA", week: 6, outcome: "ignored", expected: { gainRos: 4, perWeek: 0.4 } });
    expect(held[0]!.evidence).toContain("later imports do not show it");
    expect(recs.find((r) => r.add.includes("wrP"))).toBeUndefined(); // decided offers are ledger rows, not held ones
  });
  it("is pending for a held offer with no later import, and a trade idea shown later is taken by hand", async () => {
    const { db } = handle;
    await db.insert(leagues).values({ id: "other", name: "Other", sport: "nfl", platform: "yahoo" });
    await recordPlan(db, plan(6, [], { leagueId: "other", tradeOffers: [{ offer: { id: "o9", otherTeam: 2, give: ["a"], get: ["b"] }, graded: { offer: { team: 2, give: ["a"], get: ["b"] }, giveNames: ["a"], getNames: ["b"], grade: grade(1), weeks: [6], notes: [] } }] }), { mode: "observe" });
    await saveSnapshot(db, { leagueId: "other", source: "planner", kind: "trade-ideas", periodKey: "2026-w05", fetchedAt: new Date(Date.now() - 1000), payload: { ideas: [{ team: 3, offer: { give: ["c"], get: ["d"] }, giveNames: ["c"], getNames: ["d"], grade: grade(2) }] } });
    const before = await collectRecommendations(db, { id: "other", myTeam: 1 }, 6);
    expect(before.map((r) => [r.kind, r.outcome])).toEqual([["trade_idea", "not_sent"], ["trade_offer", "pending"]]);
    await saveSnapshot(db, { leagueId: "other", source: "yahoo-page", kind: "roster-import", periodKey: "2026-w06", fetchedAt: new Date(Date.now() + 60_000), payload: { rosters: { "1": [p("d"), p("a")] } } });
    const after = await collectRecommendations(db, { id: "other", myTeam: 1 }, 6);
    expect(after.map((r) => [r.kind, r.outcome])).toEqual([["trade_idea", "taken_by_hand"], ["trade_offer", "ignored"]]);
  });
  it("counts the records", () => {
    expect(recs.map((r) => `${r.kind}:${r.outcome}`).sort()).toEqual([
      "pickup:declined", "pickup:declined", "pickup:taken_by_hand", "pickup:taken_confirmed", "pickup:taken_reported",
      "trade_idea:not_sent", "trade_idea:not_sent", "trade_offer:ignored", "trade_propose:taken_by_hand", "trade_respond:failed",
    ]);
  });
});

describe("collectRecommendations by season (audit BUG-071)", () => {
  it("grades one season: the newest the league carries, or the one asked for; last season's weeks never mix in", async () => {
    const { db } = handle;
    const S = "seasons";
    await db.insert(leagues).values({ id: S, name: "Seasons", sport: "nfl", platform: "yahoo" });
    const intent = (season: number, week: number, add: string) =>
      recordIntent(db, { leagueId: S, period: { season, week }, type: "add", payload: { add, drop: null, position: "WR" }, actor: "planner", explanation: { summary: `add ${add}` } });
    await intent(2025, 5, "old5");
    await intent(2026, 3, "new3");
    await saveSnapshot(db, { leagueId: S, source: "planner", kind: "trade-ideas", periodKey: "2025-w04", fetchedAt: new Date(Date.now() - 5000), payload: { ideas: [{ team: 3, offer: { give: ["c"], get: ["oldIdea"] }, giveNames: ["c"], getNames: ["oldIdea"], grade: grade(2) }] } });
    await recordPlan(db, plan(5, [], { leagueId: S, period: { season: 2025, week: 5 }, periodKey: "2025-w05", tradeOffers: [{ offer: { id: "o", otherTeam: 2, give: ["a"], get: ["oldOffer"] }, graded: { offer: { team: 2, give: ["a"], get: ["oldOffer"] }, giveNames: ["a"], getNames: ["oldOffer"], grade: grade(1), weeks: [5], notes: [] } }] }), { mode: "observe" });
    const adds = (rs: Recommendation[]) => rs.flatMap((r) => r.add).sort();
    // Week 6 of 2026: the 2025 rows (weeks 4 and 5, both ≤ 6) stay out.
    const now = await collectRecommendations(db, { id: S, myTeam: 1 }, 6);
    expect(adds(now)).toEqual(["new3"]);
    expect(now.every((r) => r.season === 2026)).toBe(true);
    const last = await collectRecommendations(db, { id: S, myTeam: 1 }, 17, { season: 2025 });
    expect(adds(last)).toEqual(["old5", "oldIdea", "oldOffer"]);
    expect(last.every((r) => r.season === 2025)).toBe(true);
  });
});

describe("collectRecommendations reads one season in SQL (audit P-02)", () => {
  it("finds the newest season from a snapshot alone, skips keys with no season or week, and reads only my team's import rows", async () => {
    const { db } = handle;
    const S = "p02";
    await db.insert(leagues).values({ id: S, name: "P02", sport: "nfl", platform: "yahoo" });
    await recordIntent(db, { leagueId: S, period: { season: 2025, week: 5 }, type: "add", payload: { add: "old5", drop: null, position: "WR" }, actor: "planner", explanation: { summary: "add old5" } });
    const idea = (get: string) => ({ ideas: [{ team: 3, offer: { give: ["c"], get: [get] }, giveNames: ["c"], getNames: [get], grade: grade(2) }] });
    const at = (ms: number) => new Date(Date.now() - ms);
    await saveSnapshot(db, { leagueId: S, source: "planner", kind: "trade-ideas", periodKey: "2026-w02", fetchedAt: at(9000), payload: idea("idea2") });
    await saveSnapshot(db, { leagueId: S, source: "planner", kind: "trade-ideas", periodKey: "2026-w09", fetchedAt: at(8000), payload: idea("idea9") });
    await saveSnapshot(db, { leagueId: S, source: "planner", kind: "trade-ideas", fetchedAt: at(7000), payload: idea("noKey") });
    await saveSnapshot(db, { leagueId: S, source: "planner", kind: "trade-ideas", periodKey: "20260-w01", fetchedAt: at(6000), payload: idea("fiveDigits") });
    await saveSnapshot(db, { leagueId: S, source: "planner", kind: "trade-ideas", periodKey: "2026-w03", fetchedAt: at(5500), payload: {} });
    // A later import that shows idea2's trade on my team (team 1) and the same player on another team's rows only.
    await saveSnapshot(db, { leagueId: S, source: "manual-import", kind: "roster-import", periodKey: "2026-w03", fetchedAt: at(5000), payload: { rosters: { "1": [{ id: "idea2", name: "idea2", position: "WR", slot: "BN" }], "2": [{ id: "idea9", name: "idea9", position: "WR", slot: "BN" }] } } });
    const recs = await collectRecommendations(db, { id: S, myTeam: 1 }, 6);
    expect(recs.map((r) => [r.add[0], r.season, r.week, r.outcome])).toEqual([["idea2", 2026, 2, "taken_by_hand"]]);
    expect((await collectRecommendations(db, { id: S, myTeam: 1 }, 17)).map((r) => [r.add[0], r.outcome])).toEqual([["idea2", "taken_by_hand"], ["idea9", "not_sent"]]);
    expect((await collectRecommendations(db, { id: S, myTeam: 1 }, 17, { season: 2025 })).map((r) => r.add[0])).toEqual(["old5"]);
    expect(await collectRecommendations(db, { id: "nobody-here", myTeam: 1 }, 17)).toEqual([]);
  });
});

describe("recordPlan with expected gains", () => {
  it("keeps `expected` in the explanation so the idempotency key, and the row, do not change when a forecast does", async () => {
    const { db } = handle;
    const payload = { add: "DEF:LA", drop: "DEF:CIN", position: "DEF" };
    const first = await recordPlan(db, plan(6, [{ type: "add_drop", payload, summary: "DEF: add LA (+1.6)", expected: { gainThisWeek: 1.6 } }]), { mode: "recommend" });
    expect(first.actions[0]!.created).toBe(true);
    const row = (await db.select().from(actions).where(eq(actions.id, first.actions[0]!.id)))[0]!;
    expect(row.payload).toEqual(payload);
    expect(row.explanation).toMatchObject({ summary: "DEF: add LA (+1.6)", expected: { gainThisWeek: 1.6 } });
    expect(row.idempotencyKey).toBe(idempotencyKey({ leagueId: L, period: { season: 2026, week: 6 }, type: "add_drop", payload }));
    const countBefore = (await db.select().from(actions)).length;
    const again = await recordPlan(db, plan(6, [{ type: "add_drop", payload, summary: "DEF: add LA (+2.1)", expected: { gainThisWeek: 2.1 } }]), { mode: "recommend" });
    expect(again.actions[0]).toMatchObject({ id: first.actions[0]!.id, created: false });
    expect((await db.select().from(actions)).length).toBe(countBefore);
    expect((await db.select().from(actions).where(eq(actions.id, first.actions[0]!.id)))[0]!.explanation).toMatchObject({ expected: { gainThisWeek: 1.6 } });
  });
});

describe("recordRecommendationGrades", () => {
  it("stores one recommendations snapshot per period", async () => {
    const { db } = handle;
    const summary = { throughWeek: 6, rows: [], headline: { recommended: 0, taken: 0, declined: 0, ignored: 0, superseded: 0, observed: 0, pending: 0, failed: 0, ideasNotSent: 0 } };
    const a = await recordRecommendationGrades(db, { leagueId: L, periodKey: "2026-w06", throughWeek: 6, now: new Date("2026-10-20T13:00:00Z") }, [], summary);
    const b = await recordRecommendationGrades(db, { leagueId: L, periodKey: "2026-w06", throughWeek: 6 }, [], summary);
    expect(a.created).toBe(true);
    expect(b).toEqual({ snapshotId: a.snapshotId, created: false });
    const stored = await db.select().from(snapshots).where(eq(snapshots.kind, "recommendations"));
    expect(stored).toHaveLength(1);
    expect(stored[0]!.payload).toMatchObject({ periodKey: "2026-w06", throughWeek: 6, generatedAt: "2026-10-20T13:00:00.000Z", headline: "Recommendations through wk6: none yet." });
  });
});
