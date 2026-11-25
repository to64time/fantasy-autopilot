import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type ImportedPlayer, moveShowsOnRoster } from "@fa/connector-manual";
import type { PlayerWeekFact } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import {
  type Recommendation, collapseRecommendations, describeRecommendations, gradeRecommendations, movedPlayers, outcomeFromLedger, recommendationKey, shownByImport, summarize,
} from "../src/counterfactual";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hypeseason/ruleset.v1.json", import.meta.url), "utf8")));
const fact = (week: number, id: string, position: PlayerWeekFact["position"], team: string, stats: Record<string, number>, played = true): PlayerWeekFact =>
  ({ season: 2026, week, id, name: id.toUpperCase(), position, team: team as never, stats, played });
const facts: PlayerWeekFact[] = [
  // Week 5: NYJ defense 3 sacks + 1 int + 17 allowed = 7; CIN defense 1 sack = 1; the WRs: add 7, drop 4.
  fact(5, "DEF:NYJ", "DEF", "NYJ", { def_sack: 3, def_int: 1, def_pts_allowed: 17 }),
  fact(5, "DEF:CIN", "DEF", "CIN", { def_sack: 1, def_pts_allowed: 24 }),
  fact(5, "wrA", "WR", "DAL", { rec: 6, rec_yd: 80 }), // 3 + 4 = 7
  fact(5, "wrB", "WR", "PHI", { rec: 4, rec_yd: 40 }), // 2 + 2 = 4
  fact(5, "rbX", "RB", "PHI", { rush_yd: 100 }), // 5
  // Week 6: NYJ 1 sack = 1 (+ 24 allowed = 0); CIN on bye (no CIN row); wrA DNP on a played DAL game (another DAL row exists); wrB 10 rec 100 yd = 10.
  fact(6, "DEF:NYJ", "DEF", "NYJ", { def_sack: 1, def_pts_allowed: 24 }),
  fact(6, "qbDAL", "QB", "DAL", { pass_yd: 200 }),
  fact(6, "wrB", "WR", "PHI", { rec: 10, rec_yd: 100 }), // 5 + 5 = 10
  fact(6, "rbX", "RB", "PHI", { rush_yd: 20 }), // 1
];

const rec = (over: Partial<Recommendation> & Pick<Recommendation, "type" | "add" | "drop" | "week">): Recommendation => ({
  key: recommendationKey(over.type, over.add, over.drop), kind: "pickup", leagueId: "hypeseason", season: 2026, periodKey: `2026-w0${over.week}`, summary: `${over.type} ${over.add.join(",")} for ${over.drop.join(",")}`,
  outcome: "observed", evidence: "test", firstAt: `2026-10-0${over.week}T00:00:00Z`, repeats: [], ...over,
});

describe("movedPlayers", () => {
  it("a rejected offer keeps give and forgoes get, so its delta has the sign of the planner's expected saving", () => {
    expect(movedPlayers("trade_respond", { give: ["a"], get: ["b"], decision: "reject" })).toEqual({ add: ["a"], drop: ["b"] });
    expect(movedPlayers("trade_respond", { give: ["a"], get: ["b"], decision: "accept" })).toEqual({ add: ["b"], drop: ["a"] });
    expect(movedPlayers("trade_propose", { give: ["a"], get: ["b"] })).toEqual({ add: ["b"], drop: ["a"] });
    expect(movedPlayers("add_drop", { add: "x", drop: "y" })).toEqual({ add: ["x"], drop: ["y"] });
  });
});

describe("gradeRecommendations", () => {
  it("scores added minus dropped per week from the first week, bye = 0, missing rows under noBoxScore", () => {
    // The same defense swap as a move valued over the rest of the season (no one-week expectation): every week counts.
    const swap = rec({ type: "add_drop", add: ["DEF:NYJ"], drop: ["DEF:CIN"], week: 5 });
    const [g] = gradeRecommendations(ruleset, [swap], facts, 6);
    expect(g!.weeks).toEqual([5, 6]);
    expect(g!.weekly.map((w) => w.delta)).toEqual([6, 1]); // wk5: 7 − 1; wk6: 1 − 0 (CIN bye)
    expect(g!.weekly[1]!.noBoxScore).toEqual([]); // a bye is not a missing row
    expect(g!.cumulative).toBe(7);
    expect(g!.perWeek).toBeCloseTo(3.5);
    expect(g!.winWeeks).toBe(2);
    expect(g!.names).toEqual({ "DEF:NYJ": "DEF:NYJ", "DEF:CIN": "DEF:CIN" });
  });
  it("grades a one-week stream (only gainThisWeek expected) over its own week alone (audit BUG-066)", () => {
    const stream = rec({ type: "add_drop", add: ["DEF:NYJ"], drop: ["DEF:CIN"], week: 5, expected: { gainThisWeek: 2 } });
    const [g] = gradeRecommendations(ruleset, [stream], facts, 6);
    expect(g!.weeks).toEqual([5]);
    expect(g!.weekly.map((w) => w.delta)).toEqual([6]); // wk5: 7 − 1; week 6 is another week's stream
    expect(g!.cumulative).toBe(6);
    expect(g!.perWeek).toBe(6);
    expect(g!.winWeeks).toBe(1);
    expect(g!.expectedPerWeek).toBe(2);
    expect(g!.realizedMinusExpected).toBeCloseTo(4);
    // Graded before its week is played: no weeks yet. A rest-of-season expectation keeps every week.
    expect(gradeRecommendations(ruleset, [{ ...stream, week: 7 }], facts, 6)[0]!.weeks).toEqual([]);
    expect(gradeRecommendations(ruleset, [{ ...stream, expected: { gainThisWeek: 2, gainRos: 3, perWeek: 1.5 } }], facts, 6)[0]!.weeks).toEqual([5, 6]);
  });
  it("counts a player whose team played but who has no row as 0 under noBoxScore", () => {
    const pick = rec({ type: "add_drop", add: ["wrA"], drop: ["wrB"], week: 5 });
    const [g] = gradeRecommendations(ruleset, [pick], facts, 6);
    expect(g!.weekly.map((w) => w.delta)).toEqual([3, -10]); // wk5: 7 − 4; wk6: wrA no row (DAL played) − 10
    expect(g!.weekly[1]!.noBoxScore).toEqual(["wrA"]);
    expect(g!.noBoxScore).toBe(1);
    expect(g!.winWeeks).toBe(1);
    expect(g!.expectedPerWeek).toBeUndefined();
    expect(g!.realizedMinusExpected).toBeUndefined();
  });
  it("grades a trade as received minus given, and a record after the graded week has no weeks", () => {
    const trade = rec({ type: "trade_respond", kind: "trade_respond", add: ["rbX"], drop: ["wrA", "wrB"], week: 5, expected: { gainRos: 4, perWeek: 2 } });
    const future = rec({ type: "add", add: ["wrA"], drop: [], week: 7 });
    const [g, f] = gradeRecommendations(ruleset, [trade, future], facts, 6);
    expect(g!.weekly.map((w) => w.delta)).toEqual([5 - 11, 1 - 10]);
    expect(g!.expectedPerWeek).toBe(2);
    expect(g!.realizedMinusExpected).toBeCloseTo(-7.5 - 2);
    expect(f!.weeks).toEqual([]);
    expect(f!.perWeek).toBe(0);
    expect(f!.realizedMinusExpected).toBeUndefined();
  });
});

describe("collapseRecommendations", () => {
  it("merges repeats of the same move onto the first week, keeps the most settled outcome and a ledger kind", () => {
    const a = rec({ type: "add_drop", add: ["DEF:NYJ"], drop: ["DEF:CIN"], week: 5, outcome: "observed", actionId: "a1" });
    const b = rec({ type: "add_drop", add: ["DEF:NYJ"], drop: ["DEF:CIN"], week: 6, outcome: "declined", actionId: "a2", firstAt: "2026-10-06T00:00:00Z" });
    const idea = rec({ type: "trade_propose", kind: "trade_idea", add: ["rbX"], drop: ["wrA"], week: 4, outcome: "not_sent", snapshotId: "s1", expected: { perWeek: 1 } });
    const sent = rec({ type: "trade_propose", kind: "trade_propose", add: ["rbX"], drop: ["wrA"], week: 6, outcome: "pending", actionId: "a3" });
    const other = rec({ type: "add", add: ["wrB"], drop: [], week: 6, outcome: "ignored" });
    const out = collapseRecommendations([sent, b, other, a, idea]);
    expect(out.map((r) => r.key).sort()).toEqual([a.key, idea.key, other.key].sort());
    const stream = out.find((r) => r.key === a.key)!;
    expect(stream.week).toBe(5);
    expect(stream.actionId).toBe("a1");
    expect(stream.outcome).toBe("declined");
    expect(stream.evidence).toBe("test (week 6)");
    expect(stream.repeats).toEqual([{ week: 6, periodKey: "2026-w06", actionId: "a2", snapshotId: undefined, status: undefined, outcome: "declined", at: "2026-10-06T00:00:00Z" }]);
    const trade = out.find((r) => r.key === idea.key)!;
    expect(trade.week).toBe(4);
    expect(trade.kind).toBe("trade_propose");
    expect(trade.actionId).toBe("a3");
    expect(trade.outcome).toBe("pending");
    expect(trade.expected).toEqual({ perWeek: 1 });
    expect(out.find((r) => r.key === other.key)!.repeats).toEqual([]);
  });
  it("ranks taken over declined over pending over ignored over observed", () => {
    const mk = (week: number, outcome: Recommendation["outcome"]) => rec({ type: "add", add: ["x"], drop: [], week, outcome });
    expect(collapseRecommendations([mk(5, "observed"), mk(6, "ignored")])[0]!.outcome).toBe("ignored");
    expect(collapseRecommendations([mk(5, "ignored"), mk(6, "pending")])[0]!.outcome).toBe("pending");
    expect(collapseRecommendations([mk(5, "pending"), mk(6, "declined")])[0]!.outcome).toBe("declined");
    expect(collapseRecommendations([mk(5, "declined"), mk(6, "taken_by_hand")])[0]!.outcome).toBe("taken_by_hand");
    expect(collapseRecommendations([mk(5, "taken_by_hand"), mk(6, "taken_confirmed")])[0]!.outcome).toBe("taken_confirmed");
  });
});

describe("outcomeFromLedger", () => {
  const ev = (toStatus: Parameters<typeof outcomeFromLedger>[1][number]["toStatus"], actor: string, note: string | null = null) => ({ toStatus, actor, note });
  it("reads the outcome from the status, and a cancel from who cancelled", () => {
    expect(outcomeFromLedger("confirmed", []).outcome).toBe("taken_confirmed");
    expect(outcomeFromLedger("reported_done", []).outcome).toBe("taken_reported");
    expect(outcomeFromLedger("failed", [ev("failed", "executor:yahoo", "page changed")])).toEqual({ outcome: "failed", evidence: "page changed" });
    expect(outcomeFromLedger("expired", [ev("expired", "policy", "week graded")])).toEqual({ outcome: "ignored", evidence: "week graded" });
    expect(outcomeFromLedger("cancelled", [ev("proposed", "planner"), ev("cancelled", "policy", "observe mode: recorded only")]).outcome).toBe("observed");
    expect(outcomeFromLedger("cancelled", [ev("proposed", "planner"), ev("cancelled", "kyle:ntfy")])).toEqual({ outcome: "declined", evidence: "kyle:ntfy" });
    for (const s of ["proposed", "alerted", "awaiting_approval", "submitted"] as const) expect(outcomeFromLedger(s, []).outcome).toBe("pending");
  });
  it("BUG-193: a pickup a newer plan replaced is superseded, never declined; only Kyle declines", () => {
    const byPlan = outcomeFromLedger("cancelled", [ev("proposed", "planner"), ev("cancelled", "planner", "superseded by a2, a newer plan's pickup with the same player (DEF: add B, drop X)")]);
    expect(byPlan).toEqual({ outcome: "superseded", evidence: "planner: superseded by a2, a newer plan's pickup with the same player (DEF: add B, drop X)" });
    expect(outcomeFromLedger("cancelled", [ev("proposed", "planner"), ev("cancelled", "planner", "superseded: a newer plan no longer proposes this pickup")]).outcome).toBe("superseded");
    // Kyle's own identical move from the site replaced the plan's row: not a decline either.
    expect(outcomeFromLedger("cancelled", [ev("proposed", "planner"), ev("cancelled", "kyle:site", "replaced by Kyle's own move (the same move, from the site)")]).outcome).toBe("superseded");
    // A system cancel with no such note is nobody declining it.
    expect(outcomeFromLedger("cancelled", [ev("proposed", "planner"), ev("cancelled", "reconciler")]).outcome).toBe("ignored");
    expect(outcomeFromLedger("cancelled", [ev("proposed", "planner"), ev("cancelled", "kyle:site", "no thanks")]).outcome).toBe("declined");
  });
});

describe("summarize and describeRecommendations", () => {
  it("tables kind × outcome, keeps ideas never sent out of the headline, and prints one line", () => {
    const graded = gradeRecommendations(ruleset, [
      rec({ type: "add_drop", add: ["DEF:NYJ"], drop: ["DEF:CIN"], week: 5, outcome: "taken_confirmed", expected: { gainThisWeek: 2 } }),
      rec({ type: "add_drop", add: ["wrA"], drop: ["wrB"], week: 5, outcome: "declined" }),
      rec({ type: "add", add: ["rbX"], drop: [], week: 6, outcome: "ignored" }),
      rec({ type: "add", add: ["wrB"], drop: [], week: 6, outcome: "observed" }),
      rec({ type: "add_drop", add: ["teQ"], drop: ["wrB"], week: 6, outcome: "superseded" }),
      rec({ type: "trade_propose", kind: "trade_idea", add: ["rbX"], drop: ["wrA"], week: 6, outcome: "not_sent", expected: { perWeek: 1.2 } }),
      rec({ type: "trade_respond", kind: "trade_offer", add: ["rbX"], drop: ["wrB"], week: 6, outcome: "pending", expected: { perWeek: -0.5 } }),
    ], facts, 6);
    const s = summarize(graded, 6);
    expect(s.rows.map((r) => `${r.kind}|${r.outcome}|${r.count}`)).toEqual(["pickup|taken_confirmed|1", "pickup|declined|1", "pickup|ignored|1", "pickup|superseded|1", "pickup|observed|1", "trade_idea|not_sent|1", "trade_offer|pending|1"]);
    // The taken stream is a one-week move: graded on week 5 alone (audit BUG-066).
    const taken = s.rows[0]!;
    expect(taken.meanPerWeek).toBeCloseTo(6);
    expect(taken.meanCumulative).toBe(6);
    expect(taken.winRate).toBe(1);
    expect(taken.expectedCount).toBe(1);
    expect(taken.meanExpectedPerWeek).toBe(2);
    expect(taken.meanRealizedMinusExpected).toBeCloseTo(4);
    expect(s.rows[1]!.meanPerWeek).toBeCloseTo(-3.5);
    expect(s.rows[1]!.meanExpectedPerWeek).toBeUndefined();
    expect(s.headline).toMatchObject({ recommended: 5, taken: 1, declined: 1, ignored: 1, superseded: 1, observed: 1, pending: 0, failed: 0, ideasNotSent: 1 });
    expect(s.headline.takenPerWeek).toBeCloseTo(6);
    expect(s.headline.takenExpectedPerWeek).toBe(2);
    expect(s.headline.declinedPerWeek).toBeCloseTo(-3.5);
    expect(describeRecommendations(s)).toBe("Recommendations through wk6: 5 recommended (1 taken +6.0/wk realized vs +2.0 expected, 1 declined -3.5/wk had they been taken, 1 ignored, 1 superseded by a newer plan, 1 observed only); 1 trade idea never sent (not in the numbers).");
    expect(describeRecommendations(summarize([], 6))).toBe("Recommendations through wk6: none yet.");
  });
});

describe("moveShowsOnRoster (trades)", () => {
  const p = (id: string, slot = "BN"): ImportedPlayer => ({ id, name: id, positions: ["WR"], position: "WR", slot, bye: false, matchedVia: "test" });
  const roster = [p("rbX", "RB"), p("wrB"), p("DEF:NYJ", "DEF")];
  it("an accepted offer or a proposal shows when every player received is on the roster and every player given is gone", () => {
    expect(moveShowsOnRoster({ type: "trade_respond", payload: { team: 2, give: ["wrA"], get: ["rbX"], decision: "accept" } }, roster)).toBe(true);
    expect(moveShowsOnRoster({ type: "trade_propose", payload: { team: 2, give: ["wrA"], get: ["rbX"] } }, roster)).toBe(true);
    expect(moveShowsOnRoster({ type: "trade_propose", payload: { team: 2, give: ["wrB"], get: ["rbX"] } }, roster)).toBe(false); // wrB still here
    expect(moveShowsOnRoster({ type: "trade_propose", payload: { team: 2, give: ["wrA"], get: ["rbY"] } }, roster)).toBe(false); // rbY not here
    expect(moveShowsOnRoster({ type: "trade_propose", payload: { team: 2, give: [], get: [] } }, roster)).toBe(false);
  });
  it("a rejected offer cannot be read off the roster", () => {
    expect(moveShowsOnRoster({ type: "trade_respond", payload: { team: 2, give: ["wrA"], get: ["rbX"], decision: "reject" } }, roster)).toBe(false);
  });
  it("pickups and lineups still work as before", () => {
    expect(moveShowsOnRoster({ type: "add_drop", payload: { add: "rbX", drop: "wrA" } }, roster)).toBe(true);
    expect(moveShowsOnRoster({ type: "add_drop", payload: { add: "rbX", drop: "wrB" } }, roster)).toBe(false);
    expect(moveShowsOnRoster({ type: "drop", payload: { add: null, drop: "wrA" } }, roster)).toBe(true);
    expect(moveShowsOnRoster({ type: "set_lineup", payload: { lineup: [{ slot: "RB", playerId: "rbX" }, { slot: "DEF", playerId: "DEF:NYJ" }] } }, roster)).toBe(true);
    expect(moveShowsOnRoster({ type: "set_lineup", payload: { lineup: [] } }, roster)).toBe(false);
  });
  it("shownByImport: an import whose read left rows unresolved never shows a player given away or dropped (audit BUG-051)", () => {
    const at = (h: number) => new Date(Date.UTC(2026, 9, 27, h));
    const trade = { type: "trade_propose" as const, payload: { team: 2, give: ["wrA"], get: ["rbX"] } };
    const unsure = { id: "i1", periodKey: "2026-w08", fetchedAt: at(10), roster, unresolved: [{ name: "Wr A" }] };
    expect(shownByImport(trade, [unsure], at(0))).toBeUndefined();
    const sure = { id: "i2", periodKey: "2026-w08", fetchedAt: at(12), roster };
    expect(shownByImport(trade, [unsure, sure], at(0))).toBe(sure);
  });
});
