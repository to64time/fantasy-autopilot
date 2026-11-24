/**
 * pnpm backtest [--raw ./data/raw] [--train 2021] [--test 2022,2023,2024] [--out docs/backtest/latest.json] [--models core|espn|level]
 * --train is the first training season (default: the season before the earliest test season).
 * --models level (the in-season level study) writes docs/backtest/level.json by default and prints its selection table and gate.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { MODEL_SETS, backtestSeasons, loadAll, runBacktest } from "@fa/backtest";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw" },
    train: { type: "string" },
    test: { type: "string", default: "2022,2023,2024" },
    out: { type: "string" },
    models: { type: "string", default: "core" },
  },
});
const models = MODEL_SETS[values.models!];
if (!models) throw new Error(`--models must be one of ${Object.keys(MODEL_SETS).join(", ")}`);
values.out ??= values.models === "level" ? "docs/backtest/level.json" : "docs/backtest/latest.json";
const test = values.test!.split(",").map(Number);
// Every season from the first training season through the last test one, so no test season trains with a gap (BUG-230).
const seasons = backtestSeasons(test, values.train ? Number(values.train) : undefined);
const t0 = Date.now();
const data = loadAll(values.raw!, seasons, process.cwd());
console.error(`loaded ${seasons.join(",")} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
for (const s of seasons) {
  const sd = data.seasons.get(s)!;
  console.error(`  ${s}: ${sd.facts.length} facts, ECR weeks ${[...sd.ecr.keys()].sort((a, b) => a - b).join(" ")}`);
}
const report = runBacktest(data, test, models, (m) => console.error(m));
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
if (report.sourceCoverage) {
  console.log("\nSecond-source coverage (ranked player-weeks with a line):");
  for (const pos of ["QB", "RB", "WR", "TE", "K", "DEF"] as const) {
    const c = report.sourceCoverage[pos];
    console.log(`  ${pos}  ${c.withSource}/${c.ranked} (${(100 * c.withSource / Math.max(1, c.ranked)).toFixed(0)}%)`);
  }
}
for (const pos of ["QB", "RB", "WR", "TE", "K", "DEF"] as const) {
  console.log(`\n${pos}  (n=${report.accuracy[report.models[0]!]![pos].n})   RMSE    MAE   bias  Spearman`);
  for (const m of report.models) {
    const a = report.accuracy[m]![pos];
    console.log(`  ${m.padEnd(36)} ${fmt(a.rmse)} ${fmt(a.mae)} ${fmt(a.bias)} ${fmt(a.spearman, 3)}`);
  }
}

/* --- F. in-season level study: the selection table and the gate line. --- */
if (report.level) {
  const L = report.level;
  const P = ["QB", "RB", "WR", "TE", "K", "DEF"] as const;
  console.log(`\nLevel study: leave-one-season-out selection (score = mean over positions of (RMSE_M3 − RMSE)/RMSE_M3 on the other seasons)`);
  console.log(`  ${"candidate".padEnd(36)} ${L.selection.map((f) => String(f.heldOut).padStart(8)).join("")}`);
  for (const c of L.candidates) {
    console.log(`  ${c.name.padEnd(36)} ${L.selection.map((f) => `${(100 * f.scores[c.name]!.score).toFixed(2).padStart(7)}%`).join("")}${L.selection.some((f) => f.chosen === c.name) ? "   ← chosen for " + L.selection.filter((f) => f.chosen === c.name).map((f) => f.heldOut).join(", ") : ""}`);
  }
  if (L.selection.some((f) => f.inSample)) console.log("  (single test season: the choice is in-sample, not a leave-one-season-out selection)");
  console.log(`\nLevel study: ${L.composite} vs ${L.base}`);
  console.log(`  pooled RMSE Δ (positive = better): ${P.map((p) => `${p} ${(L.pooled[L.base]![p].rmse - L.pooled[L.composite]![p].rmse).toFixed(3)}`).join("  ")}`);
  console.log(`  pooled bias: ${P.map((p) => `${p} ${L.pooled[L.base]![p].bias.toFixed(2)}→${L.pooled[L.composite]![p].bias.toFixed(2)}`).join("  ")}`);
  console.log(`  deep-tier RMSE Δ: ${P.map((p) => `${p} ${(L.byTier[L.base]!.deep[p].rmse - L.byTier[L.composite]!.deep[p].rmse).toFixed(3)}`).join("  ")}`);
  const rv = L.regretVsBase[L.composite]!;
  console.log(`  paired regret vs base: ${rv.meanDiff.toFixed(3)} [${rv.ci90[0].toFixed(3)}, ${rv.ci90[1].toFixed(3)}], better in ${rv.weeksBetter}/${rv.weeks} weeks`);
  console.log(`  season level SD (L1, startable tier): ${P.map((p) => `${p} ${L.seasonLevelSd.start[p].tau.toFixed(2)}`).join("  ")}`);
  for (const c of L.gate.checks) console.log(`  ${c.ok ? "ok  " : "FAIL"} ${c.name}: ${c.detail}`);
  console.log(`\nGATE: ${L.gate.gated ? (L.gate.passed ? `PASSED (branch ${L.gate.branch})` : "FAILED") : "not gated (fewer than two test seasons)"}`);
}
