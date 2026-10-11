/**
 * pnpm backtest [--raw ./data/raw] [--train 2021] [--test 2022,2023,2024] [--out docs/backtest/latest.json]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { loadAll, runBacktest } from "@fa/backtest";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw" },
    test: { type: "string", default: "2022,2023,2024" },
    out: { type: "string", default: "docs/backtest/latest.json" },
  },
});
const test = values.test!.split(",").map(Number);
const seasons = [...new Set([Math.min(...test) - 1, ...test])].sort();
const t0 = Date.now();
const data = loadAll(values.raw!, seasons, process.cwd());
console.error(`loaded ${seasons.join(",")} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
for (const s of seasons) {
  const sd = data.seasons.get(s)!;
  console.error(`  ${s}: ${sd.facts.length} facts, ECR weeks ${[...sd.ecr.keys()].sort((a, b) => a - b).join(" ")}`);
}
const report = runBacktest(data, test, undefined, (m) => console.error(m));
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, JSON.stringify(report, null, 1));

const fmt = (x: number, d = 2) => x.toFixed(d).padStart(6);
console.log(`\nTest seasons ${test.join(", ")} · ${report.regret[report.models[0]!]!.teamWeeks} synthetic team-weeks\n`);
console.log("Lineup regret (points left on bench vs hindsight-best legal lineup) and points scored:");
for (const m of report.models) {
  const r = report.regret[m]!;
  const v = report.regretVsBaseline[m]!;
  const c = report.regretVsCurrent?.[m];
  console.log(`  ${m.padEnd(36)} regret ${fmt(r.meanRegret)}   points ${fmt(r.meanPoints, 1)}   vs baseline ${fmt(v.meanDiff)} [${fmt(v.ci90[0])}, ${fmt(v.ci90[1])}]  better in ${v.weeksBetter}/${v.weeks} weeks${c ? `   vs current ${fmt(c.meanDiff)} [${fmt(c.ci90[0])}, ${fmt(c.ci90[1])}] ${c.weeksBetter}/${c.weeks}` : ""}`);
}
for (const pos of ["QB", "RB", "WR", "TE", "K", "DEF"] as const) {
  console.log(`\n${pos}  (n=${report.accuracy[report.models[0]!]![pos].n})   RMSE    MAE   bias  Spearman`);
  for (const m of report.models) {
    const a = report.accuracy[m]![pos];
    console.log(`  ${m.padEnd(36)} ${fmt(a.rmse)} ${fmt(a.mae)} ${fmt(a.bias)} ${fmt(a.spearman, 3)}`);
  }
}
