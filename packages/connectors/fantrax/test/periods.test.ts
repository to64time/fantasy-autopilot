import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FantraxClient, PeriodParseError, RecordedTransport, fetchMatchupPeriods, matchupPeriodFor, parseMatchupPeriods } from "../src";

const captured = JSON.parse(readFileSync(new URL("../../../../fixtures/hawks/fantrax/standings-2026-10-21.json", import.meta.url), "utf8"));
const data = captured.responses[0].data;

describe("matchup periods from getStandings", () => {
  const periods = parseMatchupPeriods(data, 2026);
  it("reads every period of Kyle's capture, two-day and one-day alike, with the year rolled over at January", () => {
    expect(periods).toHaveLength(92);
    expect(periods[0]).toMatchObject({ period: 1, start: "2026-10-20", end: "2026-10-21", dates: ["2026-10-20", "2026-10-21"] });
    expect(periods[1]).toMatchObject({ period: 2, start: "2026-10-22", end: "2026-10-23" });
    expect(periods[4]).toMatchObject({ period: 5, start: "2026-10-28", end: "2026-10-28", dates: ["2026-10-28"], label: "5 (Wed Oct 28)" });
    const march = periods.find((p) => p.label === "70 (Wed Mar 3)");
    expect(march).toMatchObject({ start: "2027-03-03", end: "2027-03-03" });
    expect(periods.at(-1)).toMatchObject({ period: 92, start: "2027-04-10", end: "2027-04-11" });
    // Contiguous, in order, no overlaps: every period starts the day after the previous one ends.
    for (let i = 1; i < periods.length; i++) expect(periods[i]!.start > periods[i - 1]!.end).toBe(true);
  });
  it("finds the period a day falls in, on either day of it", () => {
    expect(matchupPeriodFor(periods, "2026-10-22")?.period).toBe(2);
    expect(matchupPeriodFor(periods, "2026-10-23")?.period).toBe(2);
    expect(matchupPeriodFor(periods, "2026-10-28")?.period).toBe(5);
    expect(matchupPeriodFor(periods, "2026-10-19")).toBeUndefined();
    expect(matchupPeriodFor(periods, "2027-04-12")).toBeUndefined();
  });
  it("crosses the new year once: Dec 31 and Jan 1 sit in consecutive periods of different years", () => {
    const dec = periods.filter((p) => p.start.startsWith("2026-12"));
    const jan = periods.filter((p) => p.start.startsWith("2027-01"));
    expect(dec.length).toBeGreaterThan(0);
    expect(jan.length).toBeGreaterThan(0);
    expect(periods.every((p) => p.start.startsWith("2026-") || p.start.startsWith("2027-"))).toBe(true);
  });
  it("refuses a response without periods or with a label it cannot read", () => {
    expect(() => parseMatchupPeriods({ displayedLists: {} }, 2026)).toThrow(PeriodParseError);
    expect(() => parseMatchupPeriods({ displayedLists: { periods: [{ object1: 1, object2: "1 (sometime)" }] } }, 2026)).toThrow(PeriodParseError);
  });
  it("fetches them through getStandings, a read on the allow list", async () => {
    const transport = new RecordedTransport({ getStandings: data });
    const client = new FantraxClient(transport, "42tulb4qmo1jpsta");
    const got = await fetchMatchupPeriods(client, 2026);
    expect(got).toHaveLength(92);
    expect(client.calls).toEqual([{ method: "getStandings", write: false }]);
  });
});

describe("the standings from getStandings", () => {
  it("reads every team's line from Kyle's capture by the column keys", async () => {
    const { parseStandings, fetchStandings } = await import("../src");
    const rows = parseStandings(data);
    expect(rows).toHaveLength(30);
    expect(rows[0]).toMatchObject({ teamId: "arndseb2mo1jpsti", name: "Milwaukee Bucks", rank: 1, wins: 0, losses: 0, ties: 0, pointsFor: 75.75, pointsAgainst: 57.5, divisionOdds: 1 });
    expect(new Set(rows.map((r) => r.teamId)).size).toBe(30);
    expect(rows.some((r) => r.teamId === "ey8ec4urmo1jpsti")).toBe(true);
    const client = new FantraxClient(new RecordedTransport({ getStandings: data }), "42tulb4qmo1jpsta");
    const both = await fetchStandings(client, 2026);
    expect(both.standings).toHaveLength(30);
    expect(both.periods).toHaveLength(92);
  });

  it("reads '% Playoffs' as the chance of winning the division: it adds up to 100% inside each NBA division", async () => {
    const { parseStandings } = await import("../src");
    const divisions: Record<string, string[]> = {
      Atlantic: ["Boston Celtics", "Brooklyn Nets", "New York Knicks", "Philadelphia 76ers", "Toronto Raptors"],
      Central: ["Chicago Bulls", "Cleveland Cavaliers", "Detroit Pistons", "Indiana Pacers", "Milwaukee Bucks"],
      Southeast: ["Atlanta Hawks", "Charlotte Hornets", "Miami Heat", "Orlando Magic", "Washington Wizards"],
      Northwest: ["Denver Nuggets", "Minnesota Timberwolves", "Oklahoma City Thunder", "Portland Trail Blazers", "Utah Jazz"],
      Pacific: ["Golden State Warriors", "Los Angeles Clippers", "Los Angeles Lakers", "Phoenix Suns", "Sacramento Kings"],
      Southwest: ["Dallas Mavericks", "Houston Rockets", "Memphis Grizzlies", "New Orleans Pelicans", "San Antonio Spurs"],
    };
    const rows = parseStandings(data);
    expect(rows.every((r) => r.divisionOdds !== undefined)).toBe(true);
    for (const teams of Object.values(divisions)) {
      const sum = rows.filter((r) => teams.includes(r.name)).reduce((s, r) => s + r.divisionOdds!, 0);
      expect(sum).toBeCloseTo(1, 6);
    }
  });
});
