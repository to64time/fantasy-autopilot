/**
 * Round 6 (docs/NBA-MODEL.md → Round 6): the rest-of-season P(plays) of the starters back from an injury, as pre-registered.
 *   pnpm backtest:nba:ros-rotation [--raw ./data/raw/nba] [--train 2024,2025] [--test 2026]
 *                                  [--out docs/backtest/nba-ros-rotation.json] [--write-fit fixtures/models/nba-v1.json --version <above the live>]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  ROS_RETURN_BUCKETS,
  ROTATION_MIN_BEFORE,
  ROTATION_SHARE,
  type RosRuleScore,
  buildNbaDays,
  fitBlendWeight,
  fitLiftRates,
  fitRotationOffsets,
  pairedGain,
  rosReturnSamples,
  scoreRosRule,
  scoreRotation,
} from "@fa/backtest";
import { parseCsv, parseNbaPlayerBox } from "@fa/ingest";
import { type NbaFit, type NbaFitParams, rosPlayRate } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { guardFitWrite } from "./lib/fit-guard";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba" },
    train: { type: "string", default: "2024,2025" },
    test: { type: "string", default: "2026" },
    fit: { type: "string", default: "fixtures/models/nba-v1.json" },
    out: { type: "string", default: "docs/backtest/nba-ros-rotation.json" },
    "write-fit": { type: "string" },
    /** The written fit's version (default nba-daily-v1.4); it must be above the fixture it replaces (audit BUG-075). */
    version: { type: "string", default: "nba-daily-v1.4" },
  },
});
guardFitWrite(values["write-fit"], values.version!);
const train = values.train!.split(",").map(Number);
const test = values.test!.split(",").map(Number);
const seasons = [...new Set([...train, ...test])].sort();
const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const live = JSON.parse(readFileSync(values.fit!, "utf8")) as NbaFit;
const ABSENCE = 5;
const t0 = Date.now();
const games = seasons.flatMap((s) => parseNbaPlayerBox(parseCsv(readFileSync(join(values.raw!, `player_box_${s}.csv`), "utf8"))));
const days = buildNbaDays(games, ruleset);
const trainSamples = rosReturnSamples(days, train, ABSENCE);
const testSamples = rosReturnSamples(days, test, ABSENCE);
console.log(`${games.length} rows; samples train ${trainSamples.length}, test ${testSamples.length} (${Date.now() - t0} ms)`);

const ruleOf = (params: NbaFitParams) => (flags: readonly boolean[]) => rosPlayRate(flags, params);
const L = live.params;
const liveRule = ruleOf(L);
const block = { absence: ABSENCE, minBefore: ROTATION_MIN_BEFORE, share: ROTATION_SHARE };
const liveRotTrain = scoreRotation(trainSamples, "L live", liveRule);
const blend = fitBlendWeight(trainSamples, liveRule, ABSENCE);
const B1: NbaFitParams = { ...L, rosRotation: { ...block, rule: "blend", weight: blend.weight } };
const B2: NbaFitParams = { ...L, rosRotation: { ...block, rule: "offset", buckets: ROS_RETURN_BUCKETS, values: fitRotationOffsets(liveRotTrain) } };
const B3: NbaFitParams = { ...L, rosRotation: { ...block, rule: "lift", buckets: ROS_RETURN_BUCKETS, values: fitLiftRates(liveRotTrain) } };
const candidates = [
  { name: "B1", label: "B1 before-share blend", params: B1 },
  { name: "B2", label: "B2 offset by games since", params: B2 },
  { name: "B3", label: "B3 rotation lift", params: B3 },
];
const sign = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(3)}`;
const show = (s: RosRuleScore) =>
  `  ${s.name.padEnd(26)} rotation MSE ${s.rotation.mse.toFixed(4)} (n ${s.rotation.n}, bias ${sign(s.rotation.bias)}) | returned ${s.returned.mse.toFixed(4)} (n ${s.returned.n}, bias ${sign(s.returned.bias)}) | all ${s.all.mse.toFixed(5)} (n ${s.all.n})`;

console.log(`train ${train.join(",")}: B1 weight ${blend.weight}; B2 offsets ${B2.rosRotation!.values!.join(" / ")}; B3 rates ${B3.rosRotation!.values!.join(" / ")} for since ≤ ${ROS_RETURN_BUCKETS.join(", ")}`);
console.log(`  B1 grid: ${blend.grid.map((g) => `${g.weight} ${g.mse.toFixed(4)}`).join(", ")}`);
const liveTrain = scoreRosRule(trainSamples, "L live", liveRule);
const candTrain = candidates.map((c) => ({ ...c, score: scoreRosRule(trainSamples, c.label, ruleOf(c.params)) }));
for (const s of [liveTrain, ...candTrain.map((c) => c.score)]) console.log(show(s));
for (const b of liveRotTrain.byBucket) console.log(`    rotation, since ${b.bucket.padEnd(5)} n ${String(b.n).padStart(5)} realized ${b.realized.toFixed(3)} live ${b.predicted.toFixed(3)}`);
const chosen = candTrain.reduce((a, b) => (b.score.rotation.mse < a.score.rotation.mse ? b : a));
console.log(`C* = ${chosen.name} (lowest rotation MSE on the training seasons)`);

// The test season: only C* against L, once.
const liveTest = scoreRosRule(testSamples, "L live", liveRule);
const starRule = ruleOf(chosen.params);
const starTest = scoreRosRule(testSamples, `C* = ${chosen.label}`, starRule);
const liveRotTest = scoreRotation(testSamples, "L live", liveRule);
const starRotTest = scoreRotation(testSamples, "C*", starRule);
const paired = pairedGain(testSamples, liveRule, starRule);
console.log(`test ${test.join(",")}:`);
for (const s of [liveTest, starTest]) console.log(show(s));
for (let i = 0; i < liveRotTest.byBucket.length; i++) {
  const l = liveRotTest.byBucket[i]!;
  console.log(`    rotation, since ${l.bucket.padEnd(5)} n ${String(l.n).padStart(5)} realized ${l.realized.toFixed(3)} live ${l.predicted.toFixed(3)} C* ${starRotTest.byBucket[i]!.predicted.toFixed(3)}`);
}
console.log(`  paired gain (L's squared error − C*'s) ${paired.gain.toFixed(5)} ± ${paired.se.toFixed(5)} clustered by player (${paired.players} players, n ${paired.n}; z ${paired.z.toFixed(2)})`);
const rotationGain = 1 - starTest.rotation.mse / liveTest.rotation.mse;
const returnedOk = starTest.returned.mse <= liveTest.returned.mse;
const allOk = starTest.all.mse <= liveTest.all.mse;
const passes = rotationGain >= 0.05 && paired.z > 2 && returnedOk && allOk;
console.log(`  promotion rule (rotation MSE −5% or more, paired gain > 2 clustered SE, returned and all MSE not higher): ${passes ? "PASSES" : "fails"} (rotation ${(100 * rotationGain).toFixed(1)}% lower, z ${paired.z.toFixed(2)}, returned ${returnedOk ? "ok" : "higher"}, all ${allOk ? "ok" : "higher"})`);

mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(
  values.out!,
  JSON.stringify(
    {
      ranAt: new Date().toISOString().slice(0, 10),
      train,
      test,
      fit: live.version,
      rotation: block,
      buckets: ROS_RETURN_BUCKETS,
      b1: { weight: blend.weight, grid: blend.grid },
      b2Offsets: B2.rosRotation!.values,
      b3Rates: B3.rosRotation!.values,
      train_: { live: liveTrain, liveRotation: liveRotTrain, candidates: Object.fromEntries(candTrain.map((c) => [c.name, c.score])) },
      chosen: chosen.name,
      chosenBlock: chosen.params.rosRotation,
      test_: { live: liveTest, chosen: starTest, liveRotation: liveRotTest, chosenRotation: starRotTest, paired },
      rotationGain,
      passes,
    },
    null,
    1,
  ),
);
console.log(`wrote ${values.out}`);
if (values["write-fit"] && passes) {
  const fit: NbaFit = { ...live, version: values.version!, fittedAt: new Date().toISOString().slice(0, 10), params: chosen.params, evidence: "docs/NBA-MODEL.md (rounds 1-6); docs/backtest/nba-v1.json, nba-v1.1.json, nba-layers.json, nba-returned.json, nba-ros-return.json, nba-ros-rotation.json" };
  writeFileSync(values["write-fit"], JSON.stringify(fit, null, 2) + "\n");
  console.log(`wrote ${values["write-fit"]} as ${fit.version}`);
} else if (values["write-fit"]) console.log("fixture unchanged (the rule did not pass)");
