/**
 * The breakout-alert study (docs/MODEL.md → "D. Breakout and vacated-volume alerts"): ATMFL's thresholds
 * (breakouts-v0) evaluated walk-forward against the shipped forecast, rule by rule, with the gate verdicts.
 *   pnpm backtest:breakouts [--raw ./data/raw] [--train 2020] [--test 2021,2022,2023,2024] [--weeks 4-16] [--out docs/backtest/breakouts.json]
 * --train is the first training season (the shipped model is refitted on the seasons before each test season).
 * --thresholds fixture reads the `breakouts` block of fixtures/models/nfl-v1.json instead of breakouts-v0.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { describeBreakoutStudy, evaluateBreakouts, loadAll } from "@fa/backtest";
import { ATMFL_BREAKOUTS, type BreakoutsFit } from "@fa/planner";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw" },
    train: { type: "string", default: "2020" },
    test: { type: "string", default: "2021,2022,2023,2024" },
    weeks: { type: "string", default: "4-16" },
    thresholds: { type: "string", default: "v0" },
    fit: { type: "string", default: "fixtures/models/nfl-v1.json" },
    out: { type: "string", default: "docs/backtest/breakouts.json" },
  },
});
const test = values.test!.split(",").map(Number);
const first = Number(values.train);
const seasons = [...new Set([...Array.from({ length: Math.max(0, Math.min(...test) - first) }, (_, i) => first + i), ...test])].sort();
const [wFrom, wTo] = values.weeks!.split("-").map(Number) as [number, number];
const thresholds: BreakoutsFit = values.thresholds === "fixture"
  ? (JSON.parse(readFileSync(values.fit!, "utf8")) as { breakouts?: BreakoutsFit }).breakouts ?? ATMFL_BREAKOUTS
  : ATMFL_BREAKOUTS;
const t0 = Date.now();
const data = loadAll(values.raw!, seasons, process.cwd());
console.error(`loaded ${seasons.join(",")} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
for (const s of seasons) {
  const sd = data.seasons.get(s)!;
  console.error(`  ${s}: ${sd.facts.length} facts (${sd.facts.filter((f) => f.snapShare !== undefined).length} with snaps), ${sd.expected.length} expected`);
}
const report = evaluateBreakouts(data, test, thresholds, { weeks: [wFrom, wTo], log: (m) => console.error(m) });
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, JSON.stringify(report, null, 1));
console.log(describeBreakoutStudy(report));
console.log(`\nwrote ${values.out}`);
