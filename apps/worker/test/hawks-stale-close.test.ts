/** The "stale sources" notice closes itself once a Hawks run finds the sources whole again (Dec 6 2026), on PGlite. */
import { describe, expect, it } from "vitest";
import { exceptions, leagues, raiseException } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { closeStaleSourcesIfClear } from "../src/trigger/hawks-daily";

describe("the stale-sources notice", () => {
  it("stays open while a problem or two missing box-score days remain, and closes on a clean run", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax" });
    await raiseException(db, { leagueId: "hawks", kind: "stale-sources", message: "box scores stop at 2026-12-01", blocks: false });
    expect(await closeStaleSourcesIfClear(db, { problems: [], staleGameDays: ["2026-12-02", "2026-12-03"], date: "2026-12-04" })).toBe(0);
    expect(await closeStaleSourcesIfClear(db, { problems: ["injuries are 3 days old"], staleGameDays: [], date: "2026-12-04" })).toBe(0);
    // One missing day is not enough to raise one, so it does not keep one open either.
    expect(await closeStaleSourcesIfClear(db, { problems: [], staleGameDays: ["2026-12-04"], date: "2026-12-05" })).toBe(1);
    const [row] = await db.select().from(exceptions);
    expect(row).toMatchObject({ status: "resolved", resolution: "the 2026-12-05 run found the sources whole again (closed by itself)" });
    expect(await closeStaleSourcesIfClear(db, { problems: [], staleGameDays: [], date: "2026-12-06" })).toBe(0);
    await close();
  });
});
