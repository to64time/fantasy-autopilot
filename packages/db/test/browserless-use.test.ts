import { describe, expect, it } from "vitest";
import { BROWSERLESS_BUDGET_KIND, NEVER_BLOCKS, browserlessLevel, browserlessMonth, browserlessUnits, browserlessWarning, recordBrowserlessUse } from "../src/index";
import { openMemoryDb } from "../src/testing";

const at = (iso: string) => new Date(iso);

describe("the Browserless meter (audit R-05)", () => {
  it("a unit is each started 30 seconds of a connection", () => {
    expect([0.2, 29.9, 30, 30.1, 61, 119].map(browserlessUnits)).toEqual([1, 1, 1, 2, 3, 4]);
  });

  it("warns at 70% and at 90% of the month's 1,000", () => {
    expect([0, 699, 700, 899, 900, 1400].map((u) => browserlessLevel(u))).toEqual([0, 0, 70, 70, 90, 90]);
    expect(NEVER_BLOCKS.has(BROWSERLESS_BUDGET_KIND)).toBe(true);
  });

  it("sums the calendar month by site and leaves last month out", async () => {
    const { db, close } = await openMemoryDb();
    expect(await browserlessMonth(db, at("2026-12-24T17:00:00Z"))).toMatchObject({ month: "2026-12", units: 0, connections: 0, byLabel: [], percent: 0, level: 0 });
    await recordBrowserlessUse(db, { label: "fantrax", startedAt: at("2026-11-30T23:59:00Z"), seconds: 50 });
    await recordBrowserlessUse(db, { label: "fantrax", startedAt: at("2026-12-01T00:00:01Z"), seconds: 50 });
    await recordBrowserlessUse(db, { label: "fantrax", startedAt: at("2026-12-02T17:00:00Z"), seconds: 12 });
    await recordBrowserlessUse(db, { label: "fods", startedAt: at("2026-12-02T09:00:00Z"), seconds: 95 });
    const m = await browserlessMonth(db, at("2026-12-24T17:00:00Z"));
    expect(m).toMatchObject({ month: "2026-12", units: 7, connections: 3, percent: 1, level: 0 });
    expect(m.byLabel).toEqual([{ label: "fods", units: 4, connections: 1 }, { label: "fantrax", units: 3, connections: 2 }]);
    expect(browserlessWarning(m)).toBeUndefined();
    // A small cap stands in for a heavy month.
    const heavy = await browserlessMonth(db, at("2026-12-24T17:00:00Z"), 10);
    expect(heavy).toMatchObject({ percent: 70, level: 70 });
    const w = browserlessWarning(heavy)!;
    expect(w.title).toBe("Browserless: 70% of the month's units used");
    expect(w.message).toBe("Browserless: 70% of 2026-12's 10 free units used, by the jobs' own count.");
    expect(w.body).toContain("most: fods 4, fantrax 3");
    expect(w.body).toContain("the next warning is at 90%");
    expect(browserlessWarning({ ...heavy, level: 90 })!.body).toContain("set the Hawks' lineups yourself");
    await close();
  });
});
