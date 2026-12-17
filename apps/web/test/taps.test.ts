/** The tap trail (lib/taps.ts, Dec 6 2026): one row per button post, without the flash text; a failed write is harmless. */
import { describe, expect, it } from "vitest";
import { snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { BOUNCED_TAP_ROW_CAP, recordBouncedTap, recordTap, SITE_TAP_KIND, tapRow } from "../lib/taps";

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
  it("a post turned away for the sign-in leaves a signin row, capped per hour, and never throws (audit S-08)", async () => {
    const h = await openMemoryDb();
    try {
      const deps = { db: () => h.db, now };
      expect(await recordBouncedTap({ name: "stopAutopilot", back: "/autopilot" }, deps)).toEqual({ recorded: true });
      expect(await recordBouncedTap({ back: "/" }, deps)).toEqual({ recorded: true });
      const rows = await h.db.select().from(snapshots);
      expect(rows.map((r) => r.payload)).toEqual(expect.arrayContaining([{ name: "stopAutopilot", outcome: "signin", back: "/autopilot" }, { name: "unknown", outcome: "signin", back: "/" }]));
      expect(rows.every((r) => r.kind === SITE_TAP_KIND && r.leagueId === null)).toBe(true);
      // The sign-in page is open to anyone: past the cap nothing more is written until the hour has passed.
      for (let i = 2; i < BOUNCED_TAP_ROW_CAP; i++) await recordBouncedTap({ name: "decideMove" }, deps);
      expect(await recordBouncedTap({ name: "decideMove" }, deps)).toEqual({ recorded: false });
      expect(await h.db.select().from(snapshots)).toHaveLength(BOUNCED_TAP_ROW_CAP);
      expect(await recordBouncedTap({ name: "decideMove" }, { db: () => h.db, now: new Date(now.getTime() + 61 * 60_000) })).toEqual({ recorded: true });
      // Other outcomes do not count against it.
      expect(await recordBouncedTap({ name: "x" }, { now, db: () => { throw new Error("db down"); } })).toEqual({ recorded: false });
    } finally {
      await h.close();
    }
  });
});
