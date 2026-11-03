/**
 * Pacific times and days where the site printed bare UTC or the UTC day (audit BUG-041), and the Hawks plan's lineup
 * row found by its date whatever the season in front of it (audit BUG-042).
 */
import { describe, expect, it, vi } from "vitest";
import type { TradeIdea } from "@fa/decisions";
import { type LeagueSettings, actions, leagues, recordIntent, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { siteClock, siteDay, siteStamp } from "../lib/site-time";
import { dislikeIdea } from "../lib/trade-center";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({ db: () => holder.db }));
const { hawksLineupKey, latestHawksPlan, lockCheckLine } = await import("../lib/hawks");

describe("site times (audit BUG-041)", () => {
  it("names the Pacific clock and zone, across the Nov 1 2026 change", () => {
    expect(siteClock("2026-10-18T16:12:00Z")).toBe("9:12 AM PDT");
    expect(siteClock(new Date("2026-11-03T03:30:00Z"))).toBe("7:30 PM PST");
    expect(siteStamp(new Date("2026-11-03T03:30:00Z"))).toBe("Nov 2, 7:30 PM PST");
    expect(siteClock("not a time")).toBe("unknown");
  });
  it("dates an evening in Pacific by Kyle's day, not UTC's", () => {
    expect(siteDay(new Date("2026-11-03T01:30:00Z"))).toBe("2026-11-02"); // 5:30 PM PST
    expect(siteDay(new Date("2026-11-03T08:30:00Z"))).toBe("2026-11-03"); // 12:30 AM PST
    expect(siteDay(new Date("2026-10-28T06:00:00Z"))).toBe("2026-10-27"); // 11 PM PDT
  });
  it("prints the Hawks lock check in Pacific", () => {
    const at = "2026-11-03T03:05:00.000Z";
    expect(lockCheckLine({ at, started: [{ name: "Trae Young", fantraxLocked: true }], lockedBeforeTipoff: [], verdict: "rows agree" })).toBe("Lock check at 7:05 PM PST: 1 started game(s), Fantrax's rows locked for all of them.");
    expect(lockCheckLine({ at, started: [{ name: "Trae Young", fantraxLocked: false }], lockedBeforeTipoff: [], verdict: "rows disagree" })).toMatch(/^Lock check at 7:05 PM PST: rows disagree .*still open: Trae Young/);
    expect(lockCheckLine({ at, started: [], lockedBeforeTipoff: [], verdict: "no started games" })).toBeUndefined();
  });
  it("dates a declined trade note on the trade center by Kyle's day", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo", settings: { declinedTrades: [] } });
    const idea = { team: 8, shape: "1-for-1", offer: { give: ["DEF:DEN"], get: ["00-0037240"] }, giveNames: ["DEN D/ST"], getNames: ["Jameson Williams"], grade: {} } as unknown as TradeIdea;
    // 5:30 PM PST on Nov 2 is already Nov 3 in UTC.
    await dislikeIdea(db, { leagueId: "hypeseason", idea, teamName: "Team 8", nameOf: () => undefined, now: new Date("2026-11-03T01:30:00Z") });
    const [l] = await db.select().from(leagues);
    expect((l!.settings as LeagueSettings).declinedTrades).toEqual([{ team: 8, give: ["DEN D/ST"], get: ["Jameson Williams"], date: "2026-11-02", note: "declined on the site" }]);
    await close();
  });
});

describe("the Hawks plan's lineup status (audit BUG-042)", () => {
  it("matches the day's row by its date, whatever season the worker keyed it under", async () => {
    expect(hawksLineupKey("2027-11-02")).toBe("%-2027-11-02");
    for (const bad of [undefined, "", "Nov 2", "2027-11-02%", "_027-11-02"]) expect(hawksLineupKey(bad)).toBeUndefined();

    const { db, close } = await openMemoryDb();
    holder.db = db;
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    const plan = { date: "2027-11-02", model: "nba-v1.4", games: 9, expected: 210, currentExpected: 200, moves: [], starters: [], bench: [], emptyValueSlots: [], unmatched: [], sourcesAsOf: { fetchedAt: "2027-11-02T16:00:00Z" } };
    await db.insert(snapshots).values({ id: "plan-1", leagueId: "hawks", source: "planner:hawks", kind: "hawks-plan", periodKey: plan.date, fetchedAt: new Date("2027-11-02T16:00:00Z"), payload: plan, sha256: "x" });
    expect((await latestHawksPlan("hawks"))!.action).toBeUndefined();
    // The next season's row (NBA_SEASON 2028): a year written into the site lost it.
    await recordIntent(db, { leagueId: "hawks", period: { season: 2028, date: plan.date }, type: "set_lineup", payload: { lineup: [] }, actor: "planner:hawks" });
    // Another day's row and another type never match.
    await recordIntent(db, { leagueId: "hawks", period: { season: 2028, date: "2027-11-01" }, type: "set_lineup", payload: { lineup: [{ x: 1 }] }, actor: "planner:hawks" });
    const view = await latestHawksPlan("hawks");
    expect(view!.action).toMatchObject({ status: "proposed" });
    const rows = await db.select().from(actions);
    expect(rows.map((r) => r.periodKey).sort()).toEqual(["2028-2027-11-01", "2028-2027-11-02"]);
    await close();
  });
});
