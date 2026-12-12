/**
 * The baseball league's points, scored here and by the Python model (mlb/src/fa_mlb/scoring.py) from the same
 * ruleset: both must give fixtures/mlb/scoring-golden.json's totals (mlb/tests/test_values.py checks the Python side).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { requireRuleset } from "@fa/rules";
import { roundPoints, scoreStatLine } from "../src/index";

const root = new URL("../../../", import.meta.url);
const golden = JSON.parse(readFileSync(new URL("fixtures/mlb/scoring-golden.json", root), "utf8")) as {
  ruleset: string;
  position: string;
  lines: Array<{ name: string; stats: Record<string, number>; points: number }>;
};
const ruleset = requireRuleset(JSON.parse(readFileSync(new URL(golden.ruleset, root), "utf8")));

describe("baseball scoring golden (shared with the Python model)", () => {
  for (const line of golden.lines) {
    it(line.name, () => {
      const decimals = ruleset.scoring.kind === "points" ? ruleset.scoring.decimals : 2;
      expect(scoreStatLine(ruleset, golden.position, line.stats).total).toBe(roundPoints(line.points, decimals));
    });
  }
});
