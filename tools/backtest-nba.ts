/**
 * The NBA daily-projection study (docs/NBA-MODEL.md): grid search on the training seasons, one scoring of the test
 * season, the lineup study, and optionally the fit fixture.
 *   pnpm backtest:nba [--raw ./data/raw/nba] [--train 2024,2025] [--test 2026] [--out docs/backtest/nba-v1.json]
 *                     [--rosters 300] [--write-fit fixtures/models/nba-v1.json]
 * Inputs: data/raw/nba/player_box_<season>.csv (sportsdataverse espn_nba_player_boxscores), gitignored.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { type NbaVariant, buildNbaDays, fitContext, gridVariants, leaguePriors, lineupStudy, prescore, runPass } from "@fa/backtest";
import { parseCsv, parseNbaPlayerBox } from "@fa/ingest";
import type { NbaFit } from "@fa/models";
import { requireRuleset } from "@fa/rules";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba" },
    train: { type: "string", default: "2024,2025" },
    test: { type: "string", default: "2026" },
    out: { type: "string", default: "docs/backtest/nba-v1.json" },
    rosters: { type: "string", default: "300" },
    "write-fit": { type: "string" },
  },
});
const train = values.train!.split(",").map(Number);
const test = values.test!.split(",").map(Number);
const seasons = [...new Set([...train, ...test])].sort();
const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));

const t0 = Date.now();
const games = seasons.flatMap((s) => parseNbaPlayerBox(parseCsv(readFileSync(join(values.raw!, `player_box_${s}.csv`), "utf8"))));
const days = buildNbaDays(games, ruleset);
prescore(days, ruleset);
const league = leaguePriors(days, train, ruleset);
const count = (ss: number[]) => days.filter((d) => ss.includes(d.season)).reduce((n, d) => n + d.samples.length, 0);
console.log(`${games.length} rows, ${days.length} game days; samples train ${count(train)}, test ${count(test)}; league priors ${JSON.stringify(league)} (${Date.now() - t0} ms)`);

// 1. Grid search on the training seasons: RMSE in the decision band.
const grid = gridVariants(league);
const gridPass = runPass(days, grid, { score: train });
const ranked = grid
  .map((v, i) => ({ name: v.name, method: v.method!, params: v.params!, band: gridPass.errors[i]!.band, rmse: gridPass.errors[i]!.rmse }))
  .sort((a, b) => a.band.rmse - b.band.rmse);
const bestM1 = ranked.find((r) => r.method === "points")!;
const bestM2 = ranked.find((r) => r.method === "minutes-rate")!;
console.log(`grid (${grid.length} variants, ${Date.now() - t0} ms): best M1 ${bestM1.name} band RMSE ${bestM1.band.rmse.toFixed(3)}; best M2 ${bestM2.name} band RMSE ${bestM2.band.rmse.toFixed(3)}`);

// 2. Context factors for the best M2, fitted on the training seasons.
const ctxPass = runPass(days, [{ name: "M2", kind: "fit", method: "minutes-rate", params: bestM2.params }], { score: train, contextFacts: 0 });
const context = fitContext(ctxPass.contextFacts!);
console.log(`context factors (train): ${JSON.stringify(context)}`);
// Appearance parameters: a small grid on the training Brier.
const appGrid: NbaVariant[] = [];
for (const g of [3, 5, 10, 20]) for (const k of [0.5, 1, 3, 8]) appGrid.push({ name: `A1 n${g} k${k}`, kind: "fit", method: "minutes-rate", params: { ...bestM2.params, appearance: { games: g, shrinkGames: k } }, useAppearance: true });
const appPass = runPass(days, appGrid, { score: train });
const bestApp = appGrid.map((v, i) => ({ v, brier: appPass.brier[i]! })).sort((a, b) => a.brier - b.brier)[0]!;
console.log(`appearance (train Brier): ${appGrid.map((v, i) => `${v.name} ${appPass.brier[i]!.toFixed(4)}`).join(", ")} -> ${bestApp.v.name}`);
const appearance = bestApp.v.params!.appearance!;

// 3. The test season, once.
const m2 = { ...bestM2.params, context, appearance };
const variants: NbaVariant[] = [
  { name: "V0 live (mean of last 15)", kind: "v0" },
  { name: `M1 ${bestM1.name}`, kind: "fit", method: "points", params: { ...bestM1.params, appearance } },
  { name: `M2 ${bestM2.name}`, kind: "fit", method: "minutes-rate", params: m2 },
  { name: "M3 = M2 + context", kind: "fit", method: "minutes-rate", params: m2, useContext: true },
  { name: "M2 + A1", kind: "fit", method: "minutes-rate", params: m2, useAppearance: true },
  { name: "M3 + A1", kind: "fit", method: "minutes-rate", params: m2, useContext: true, useAppearance: true },
  { name: "M2, no previous-season shrinkage", kind: "fit", method: "minutes-rate", params: { ...m2, minutes: { ...m2.minutes, shrinkGames: 0 }, rate: { ...m2.rate, shrinkMinutes: 0 } } },
];
const testPass = runPass(days, variants, { score: test, detail: true });
const lineup = lineupStudy(ruleset, testPass.details!, variants, Number(values.rosters));
console.log(`test ${test.join(",")} (${Date.now() - t0} ms):`);
variants.forEach((v, i) => {
  const e = testPass.errors[i]!;
  console.log(`  ${v.name.padEnd(44)} RMSE ${e.rmse.toFixed(3)} MAE ${e.mae.toFixed(3)} | band n=${e.band.n} RMSE ${e.band.rmse.toFixed(3)} MAE ${e.band.mae.toFixed(3)} bias ${e.band.bias.toFixed(2)} | Brier ${testPass.brier[i]!.toFixed(4)} | lineup ${lineup.realized[i]!.toFixed(2)} (${lineup.vsFirst[i]!.mean >= 0 ? "+" : ""}${lineup.vsFirst[i]!.mean.toFixed(2)} ± ${lineup.vsFirst[i]!.se.toFixed(2)} vs V0) | Spearman ${lineup.spearman[i]!.toFixed(3)}`);
});
console.log(`  oracle lineup ${lineup.oracle.toFixed(2)} over ${lineup.rosterDays} roster-days`);
console.log("  by month: " + lineup.byMonth.map((m) => `${m.month} ${m.realized.map((r) => r.toFixed(1)).join("/")}`).join(" | "));
if (testPass.calibration) console.log("  A1 calibration: " + testPass.calibration.filter((c) => c.n).map((c) => `[${c.lo.toFixed(1)}-${c.hi.toFixed(1)}) n=${c.n} pred ${c.predicted.toFixed(2)} act ${c.actual.toFixed(2)}`).join("; "));

const report = {
  ranAt: new Date().toISOString().slice(0, 10),
  train,
  test,
  samples: { train: count(train), test: count(test) },
  league,
  grid: { count: grid.length, top: ranked.slice(0, 15), bestM1, bestM2 },
  context,
  appearance: { chosen: appearance, trainBrier: appGrid.map((v, i) => ({ name: v.name, brier: appPass.brier[i] })) },
  testVariants: variants.map((v, i) => ({ name: v.name, method: v.method, useContext: !!v.useContext, useAppearance: !!v.useAppearance, errors: testPass.errors[i], brier: testPass.brier[i], lineupRealized: lineup.realized[i], vsV0: lineup.vsFirst[i], spearman: lineup.spearman[i] })),
  lineup: { rosters: lineup.rosters, rosterDays: lineup.rosterDays, oracle: lineup.oracle, byMonth: lineup.byMonth },
  calibration: testPass.calibration,
};
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, JSON.stringify(report, null, 1));
console.log(`wrote ${values.out}`);

if (values["write-fit"]) {
  const fit: NbaFit = {
    version: "nba-daily-v1",
    fittedAt: report.ranAt,
    method: "minutes-rate",
    params: m2,
    evidence: "docs/NBA-MODEL.md; docs/backtest/nba-v1.json",
  };
  writeFileSync(values["write-fit"], JSON.stringify(fit, null, 2) + "\n");
  console.log(`wrote ${values["write-fit"]} (method ${fit.method}; edit the method/context/appearance fields per the decision in docs/NBA-MODEL.md)`);
}
