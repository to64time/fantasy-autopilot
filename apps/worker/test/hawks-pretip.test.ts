/** The Hawks' pre-tip run is timed off a player who could start, and booked once a day (audit R-14). */
import { leagues } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { describe, expect, it } from "vitest";
import { preTipTipoffs } from "../src/lib/hawks";
import { recordHeartbeat } from "../src/lib/watchdog";
import { bookedPreTip } from "../src/trigger/hawks-daily";

const tz = "America/Los_Angeles";

describe("the pre-tip run's tip-offs", () => {
  it("leaves out a player on IR and one ruled out; a doubtful one still counts", () => {
    const at = (h: number) => new Date(Date.UTC(2026, 11, 26, h));
    const tips = preTipTipoffs([
      { tipoff: at(20), currentSlot: "IR", status: "IL", pPlay: 0 }, // on IR, 12:00 PT
      { tipoff: at(21), currentSlot: "BN", pPlay: 0 }, // ruled out, 13:00 PT
      { tipoff: at(23), currentSlot: "G", pPlay: 0.03 }, // doubtful, 15:00 PT
      { tipoff: at(24), currentSlot: "F", pPlay: 1 },
      { currentSlot: "C", pPlay: 1 }, // no game
    ]);
    expect(tips).toEqual([at(23), at(24)]);
  });
});

describe("bookedPreTip", () => {
  it("reads the first pre-tip booking of the Pacific day, and none from another day", async () => {
    const { db, close } = await openMemoryDb();
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
      const morning = new Date("2026-12-26T17:00:00Z"); // 9:00 PST
      expect(await bookedPreTip(db, morning, tz)).toBeUndefined();
      await recordHeartbeat(db, { task: "hawks-daily-booking", leagueId: "hawks", now: morning, tz, booked: [{ league: "hawks", task: "hawks-daily", at: "2026-12-26T23:30:00.000Z", reason: "15:30 pre-tip plan" }] });
      await recordHeartbeat(db, { task: "hawks-daily-booking", leagueId: "hawks", now: new Date("2026-12-26T23:00:00Z"), tz, booked: [{ league: "hawks", task: "hawks-daily", at: "2026-12-27T02:30:00.000Z", reason: "18:30 pre-tip plan" }] });
      expect(await bookedPreTip(db, new Date("2026-12-26T23:10:00Z"), tz)).toEqual(new Date("2026-12-26T23:30:00Z"));
      expect(await bookedPreTip(db, new Date("2026-12-27T17:00:00Z"), tz)).toBeUndefined();
    } finally {
      await close();
    }
  });
});
