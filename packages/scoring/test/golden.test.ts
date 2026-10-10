/**
 * Golden test: re-score real 2026 box scores with HypeSeason's ruleset and compare with the
 * points Yahoo posted. Every row must match to the cent. If Yahoo's settings change, this fails.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { requireRuleset } from "@fa/rules";
import { playerWeekStats, teamDefenseStats, type CsvRow } from "@fa/data-nflverse";
import { scoreStatLine } from "../src/index";

const root = new URL("../../../", import.meta.url);
const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("leagues/hypeseason/ruleset.v1.json", root), "utf8")));

type GoldenRow =
  | { kind: "player"; week: number; name: string; yahooPoints: number; position: string | null; nflverse: CsvRow | null }
  | {
      kind: "dst";
      week: number;
      name: string;
      yahooPoints: number;
      nflverseTeam: CsvRow;
      opponentScore: number;
      defensiveFumbleReturnTds: number;
    };

const golden = JSON.parse(readFileSync(new URL("fixtures/hypeseason/golden-2026.json", root), "utf8")) as {
  rows: GoldenRow[];
};

function ourPoints(row: GoldenRow): number {
  if (row.kind === "dst") {
    const stats = teamDefenseStats({
      teamRow: row.nflverseTeam,
      opponentScore: row.opponentScore,
      defensiveFumbleReturnTds: row.defensiveFumbleReturnTds,
    });
    return scoreStatLine(ruleset, "DEF", stats).total;
  }
  // No box-score row = the player did not play that week.
  if (!row.nflverse || !row.position) return 0;
  return scoreStatLine(ruleset, row.position, playerWeekStats(row.nflverse)).total;
}

describe("HypeSeason scoring vs Yahoo's posted points (2026)", () => {
  it("covers a meaningful sample", () => {
    expect(golden.rows.length).toBeGreaterThan(500);
    expect(golden.rows.some((r) => r.kind === "dst")).toBe(true);
    expect(golden.rows.some((r) => r.kind === "player" && r.position === "K")).toBe(true);
  });

  it("matches every player-week to the cent", () => {
    const mismatches = golden.rows
      .map((r) => ({ week: r.week, name: r.name, kind: r.kind, yahoo: r.yahooPoints, ours: ourPoints(r) }))
      .filter((m) => Math.abs(m.ours - m.yahoo) > 0.005);
    expect(mismatches).toEqual([]);
  });
});
