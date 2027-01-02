/**
 * The Hawks session tools' roster (audit BUG-034 of Dec 27 2026): `pnpm hawks:trade` and `hawks:today` no longer fall
 * back to the Oct 21 2026 capture without a word. A capture names its file and date; without one the newest plan read
 * on record is used; with neither, the tool stops and says what to pass.
 */
import { readFileSync } from "node:fs";
import { leagues } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { describe, expect, it } from "vitest";
import { NO_ROSTER, hawksToolRoster } from "../../../tools/lib/hawks-roster";
import { newestPlanRoster } from "../src/lib/hawks";

const root = new URL("../../../", import.meta.url).pathname;
const capture = "fixtures/hawks/fantrax/team-roster-2026-10-21.json";
const data = (JSON.parse(readFileSync(root + capture, "utf8")) as { responses: Array<{ data: unknown }> }).responses[0]!.data;

describe("the Hawks tools' roster", () => {
  it("a capture given is read and named with its file's date; with neither a capture nor a database the tool stops", async () => {
    const got = await hawksToolRoster(root, capture, undefined);
    expect(got.roster.players.length).toBeGreaterThan(10);
    expect(got.label).toMatch(/^fixtures\/hawks\/fantrax\/team-roster-2026-10-21\.json \(file saved .+ PT; Fantrax period \d+\)$/);
    await expect(hawksToolRoster(root, undefined, undefined)).rejects.toThrow(NO_ROSTER);
  });

  it("the newest stored plan read stands in, never an opponent's read", async () => {
    const { db, close } = await openMemoryDb();
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
      expect(await newestPlanRoster(db)).toBeUndefined();
      await saveSnapshot(db, { leagueId: "hawks", source: "fantrax", kind: "fantrax-roster", periodKey: "2026-12-27", fetchedAt: new Date("2026-12-27T17:00:00Z"), payload: { read: "plan", teamId: "ey8ec4urmo1jpsti", response: data } });
      await saveSnapshot(db, { leagueId: "hawks", source: "fantrax", kind: "fantrax-roster", periodKey: "2026-12-28", fetchedAt: new Date("2026-12-28T17:00:00Z"), payload: { read: "opponent", teamId: "other", response: data } });
      const got = await newestPlanRoster(db);
      expect(got?.readAt.toISOString()).toBe("2026-12-27T17:00:00.000Z");
      expect(got?.roster.players.length).toBeGreaterThan(10);
    } finally {
      await close();
    }
  });
});
