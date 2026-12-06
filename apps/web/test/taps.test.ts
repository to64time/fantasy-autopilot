/** The tap trail (lib/taps.ts, Dec 6 2026): one row per button post, without the flash text; a failed write is harmless. */
import { describe, expect, it } from "vitest";
import { recordTap, SITE_TAP_KIND, tapRow } from "../lib/taps";

const now = new Date("2026-12-06T19:00:00Z");

describe("the tap trail", () => {
  it("stores the tap with no league, the day, and the next page without its flash", () => {
    const row = tapRow({ name: "requestHawksRead", outcome: "ran", kind: "league-refresh", back: "/l/hawks/trades#refresh", location: "/l/hawks/trades?flash=Reading+every+roster&tone=good#refresh" }, now);
    expect(row).toMatchObject({ leagueId: null, source: "web", kind: SITE_TAP_KIND, periodKey: "2026-12-06", fetchedAt: now });
    expect(row.payload).toEqual({ name: "requestHawksRead", outcome: "ran", kind: "league-refresh", back: "/l/hawks/trades#refresh", location: "/l/hawks/trades#refresh" });
  });
  it("never throws when the write fails", async () => {
    const written: unknown[] = [];
    await recordTap({ name: "x", outcome: "signin" }, { now, write: async (r) => void written.push(r) });
    expect(written).toHaveLength(1);
    await expect(recordTap({ name: "x", outcome: "error" }, { now, write: async () => { throw new Error("db down"); } })).resolves.toBeUndefined();
  });
});
