import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Db, globalStop, isPaused, leagues, recentDecisions, recordDecision, recordDecisionResult, resumeEverything, stopEverything } from "../src/index";
import { openMemoryDb } from "../src/testing";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await openMemoryDb());
  await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
});
afterAll(async () => close());

describe("the autopilot journal", () => {
  it("records verdicts newest first and writes a result once", async () => {
    const a = await recordDecision(db, { leagueId: "hawks", kind: "gleague_bid", subject: "Bid $1,000 on Chandler", tier: "shadow", outcome: "log", reasons: ["tier shadow for gleague_bid"], facts: { amount: 1000 }, source: "test" });
    await new Promise((r) => setTimeout(r, 5));
    const b = await recordDecision(db, { leagueId: "hawks", kind: "set_lineup", subject: "Lineup", tier: "auto", outcome: "act", reasons: [], source: "test" });
    const rows = await recentDecisions(db, { leagueId: "hawks" });
    expect(rows.map((r) => r.id)).toEqual([b, a]);
    expect(await recordDecisionResult(db, a, "would have bid; outbid by SAC at $2,000")).toBe(true);
    expect(await recordDecisionResult(db, a, "again")).toBe(false);
    expect((await recentDecisions(db)).find((r) => r.id === a)?.result).toMatch(/outbid/);
  });
});

describe("Stop", () => {
  it("pauses every league and move once, however many taps, and resumes", async () => {
    expect(await globalStop(db)).toBeUndefined();
    const one = await stopEverything(db, "kyle:site");
    const two = await stopEverything(db, "kyle:site");
    expect(two).toBe(one);
    expect(await isPaused(db, "hawks", "set_lineup")).toBe(true);
    expect((await globalStop(db))?.reason).toMatch(/kill switch/);
    expect(await resumeEverything(db)).toBe(1);
    expect(await isPaused(db, "hawks", "set_lineup")).toBe(false);
    expect(await globalStop(db)).toBeUndefined();
  });
});
