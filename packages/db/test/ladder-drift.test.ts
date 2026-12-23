import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { LADDER_DRIFT_KIND, checkLadderDrift, describeLadderDrift, exceptions, ladderDrift, leagues, openExceptions } from "../src/index";
import { openMemoryDb } from "../src/testing";

describe("the file's move levels against the stored ones (audit R-17)", () => {
  it("is empty when they agree, and for a league whose file names no ladder", () => {
    expect(ladderDrift({ automation: { set_lineup: "auto" } }, { automation: { set_lineup: "auto" } })).toEqual([]);
    expect(ladderDrift({}, { automation: { set_lineup: "observe" } })).toEqual([]);
  });

  it("names a level the file changed, a kind the database lacks and one the file dropped", () => {
    const diffs = ladderDrift(
      { automation: { set_lineup: "auto", fa_offer: "approve" }, automationAfterFirstSave: { add_drop: "approve" } },
      { automation: { set_lineup: "recommend", league_message: "approve" } },
    );
    expect(diffs).toEqual([
      { block: "automation", type: "fa_offer", file: "approve" },
      { block: "automation", type: "league_message", stored: "approve" },
      { block: "automation", type: "set_lineup", file: "auto", stored: "recommend" },
      { block: "automationAfterFirstSave", type: "add_drop", file: "approve" },
    ]);
    expect(describeLadderDrift("hawks", diffs.slice(0, 1))).toBe("hawks: fa_offer file approve, database (none)");
  });

  it("skips a kind Kyle set on the site", () => {
    expect(ladderDrift({ automation: { set_lineup: "auto" } }, { automation: { set_lineup: "recommend" }, siteEdits: { automation: ["set_lineup"] } })).toEqual([]);
  });

  it("raises one notice that holds nothing, once, and closes it when they are in step", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "recommend" } } });
    const file = [{ id: "hawks", automation: { set_lineup: "auto" } }, { id: "not-in-db", automation: { set_lineup: "auto" } }];
    expect(await checkLadderDrift(db, file, { raise: false })).toEqual(["hawks: set_lineup file auto, database recommend"]);
    expect(await db.select().from(exceptions)).toEqual([]);
    await checkLadderDrift(db, file);
    await checkLadderDrift(db, file);
    const rows = await db.select().from(exceptions).where(eq(exceptions.kind, LADDER_DRIFT_KIND));
    expect(rows).toHaveLength(1);
    expect(await openExceptions(db, "hawks")).toEqual([]);
    await db.update(leagues).set({ settings: { automation: { set_lineup: "auto" } } }).where(eq(leagues.id, "hawks"));
    expect(await checkLadderDrift(db, file)).toEqual([]);
    expect((await db.select().from(exceptions))[0]!.status).toBe("resolved");
    await close();
  });
});
