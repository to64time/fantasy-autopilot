import { describe, expect, it } from "vitest";
import { checkFreshness, describeStale, ecrOtherWeek, parseCsv, parseWeeklyEcr } from "../src/index";
import { readFileSync } from "node:fs";


describe("ecrOtherWeek (audit D-07)", () => {
  // Week 16 of 2026: Thu Dec 24 to Mon Dec 28.
  const week = [new Date("2026-12-25T01:15:00Z"), new Date("2026-12-27T18:00:00Z"), new Date("2026-12-29T01:15:00Z")];
  const rows = (kick: string, n: number) => Array.from({ length: n }, () => ({ kickoffAt: new Date(kick) }));

  it("is quiet for this week's page, with Thursday's games already played", () => {
    expect(ecrOtherWeek([...rows("2026-12-25T01:15:00Z", 10), ...rows("2026-12-27T18:00:00Z", 40)], week)).toBeUndefined();
  });

  it("names a page whose games are mostly last week's", () => {
    const words = ecrOtherWeek([...rows("2026-12-20T18:00:00Z", 45), ...rows("2026-12-27T18:00:00Z", 5)], week);
    expect(words).toBe("45 of its 50 rows are for games from Dec 20 to Dec 27, and this week's games run Dec 24 to Dec 28");
  });

  it("never holds on a guess: too few timed rows, or no kickoff known for the week", () => {
    expect(ecrOtherWeek(rows("2026-12-20T18:00:00Z", 19), week)).toBeUndefined();
    expect(ecrOtherWeek([...rows("2026-12-20T18:00:00Z", 10), ...Array.from({ length: 40 }, () => ({}))], week)).toBeUndefined();
    expect(ecrOtherWeek(rows("2026-12-20T18:00:00Z", 50), [])).toBeUndefined();
  });

  it("makes the gate hold whatever the page's age, and says why", () => {
    const now = new Date("2026-12-24T20:00:00Z");
    const r = checkFreshness([{ source: "fantasyprosWeekly", fetchedAt: now, asOf: now, otherPeriod: "45 of its 50 rows are for games from Dec 20 to Dec 27, and this week's games run Dec 24 to Dec 28" }], now, { period: true });
    expect(r.ok).toBe(false);
    expect(checkFreshness([{ source: "fantasyprosWeekly", fetchedAt: now, asOf: now, otherPeriod: "x" }], now).ok).toBe(true);
    expect(describeStale(r)).toBe("fantasyprosWeekly is for another week (45 of its 50 rows are for games from Dec 20 to Dec 27, and this week's games run Dec 24 to Dec 28)");
  });
});

describe("parseWeeklyEcr keeps each row's kickoff (audit D-07)", () => {
  it("reads player_game_kickoff_ts as an instant", () => {
    const rows = parseWeeklyEcr(parseCsv(readFileSync(new URL("../../../fixtures/ingest/fp-weekly-2026-10-10.csv", import.meta.url), "utf8")));
    const allen = rows.find((r) => r.name === "Josh Allen")!;
    expect(allen.kickoffAt).toEqual(new Date(1791850500 * 1000));
    expect(rows.filter((r) => r.kickoffAt).length).toBeGreaterThan(20);
  });
});
