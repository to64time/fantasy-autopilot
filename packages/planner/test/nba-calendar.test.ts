/**
 * The Hawks' deadline calendar's shape check (`leagues/hawks/calendar.json`): every date a real calendar day.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CalendarError, parseHawksCalendar } from "../src/nba";

const root = join(__dirname, "../../../");
const source = { source: "cba-2026-27", locator: "Pg. 1" };
const withDate = (date: string) => ({ season: "2026-27", dates: [{ id: "x", date, title: "A deadline", source }], undated: [] });

describe("the calendar's dates (audit BUG-222)", () => {
  it("parses the real file", () => {
    expect(parseHawksCalendar(JSON.parse(readFileSync(join(root, "leagues/hawks/calendar.json"), "utf8"))).dates.length).toBeGreaterThan(0);
  });

  it("refuses a day that does not exist, which Date.parse rolls over", () => {
    expect(() => parseHawksCalendar(withDate("2026-11-31"))).toThrow(CalendarError);
    expect(() => parseHawksCalendar(withDate("2027-02-29"))).toThrow(/"2027-02-29" is not a real day/);
    expect(() => parseHawksCalendar(withDate("2026-13-01"))).toThrow(CalendarError);
    expect(() => parseHawksCalendar(withDate("2026-1-05"))).toThrow(CalendarError);
    expect(parseHawksCalendar(withDate("2028-02-29")).dates[0]!.date).toBe("2028-02-29");
  });
});
