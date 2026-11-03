/**
 * Round 5 (docs/NBA-MODEL.md → Round 5): the rest-of-season P(plays) after a return, as pre-registered.
 *   pnpm backtest:nba:ros-return [--raw ./data/raw/nba] [--train 2024,2025] [--test 2026]
 *                                [--out docs/backtest/nba-ros-return.json] [--write-fit fixtures/models/nba-v1.json --version <above the live>]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { ROS_RETURN_BUCKETS, type RosRuleScore, buildNbaDays, fitLiftRates, rosReturnSamples, scoreRosRule } from "@fa/backtest";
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
    out: { type: "string", default: "docs/backtest/nba-ros-return.json" },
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
const R1: NbaFitParams = { ...live.params, rosReturned: { absence: ABSENCE, rule: "after" } };
const liveTrain = scoreRosRule(trainSamples, "L live", ruleOf(L));
const R2: NbaFitParams = { ...live.params, rosReturned: { absence: ABSENCE, rule: "lift", buckets: ROS_RETURN_BUCKETS, rates: fitLiftRates(liveTrain) } };
const r1Train = scoreRosRule(trainSamples, "R1 after the absence", ruleOf(R1));
const r2Train = scoreRosRule(trainSamples, "R2 fitted lift", ruleOf(R2));
const show = (s: RosRuleScore) =>
  `  ${s.name.padEnd(22)} returned MSE ${s.returned.mse.toFixed(4)} (n ${s.returned.n}, bias ${s.returned.bias >= 0 ? "+" : ""}${s.returned.bias.toFixed(3)}) | rotation ${s.rotation.mse.toFixed(4)} (n ${s.rotation.n}, bias ${s.rotation.bias >= 0 ? "+" : ""}${s.rotation.bias.toFixed(3)}) | all ${s.all.mse.toFixed(5)} (n ${s.all.n})`;
console.log(`train ${train.join(",")}; R2 rates ${R2.rosReturned!.rates!.join(" / ")} for since ≤ ${ROS_RETURN_BUCKETS.join(", ")}`);
for (const s of [liveTrain, r1Train, r2Train]) console.log(show(s));
for (const b of liveTrain.byBucket) console.log(`    since ${b.bucket.padEnd(5)} n ${String(b.n).padStart(5)} realized ${b.realized.toFixed(3)} live ${b.predicted.toFixed(3)}`);
const chosen = r1Train.returned.mse <= r2Train.returned.mse ? { name: "R1", params: R1 } : { name: "R2", params: R2 };
console.log(`C* = ${chosen.name} (lower returned-sample MSE on the training seasons)`);

// The test season: only C* against L, once.
const liveTest = scoreRosRule(testSamples, "L live", ruleOf(L));
const starTest = scoreRosRule(testSamples, `C* = ${chosen.name}`, ruleOf(chosen.params));
console.log(`test ${test.join(",")}:`);
for (const s of [liveTest, starTest]) console.log(show(s));
for (let i = 0; i < liveTest.byBucket.length; i++) {
  const l = liveTest.byBucket[i]!;
  console.log(`    since ${l.bucket.padEnd(5)} n ${String(l.n).padStart(5)} realized ${l.realized.toFixed(3)} live ${l.predicted.toFixed(3)} C* ${starTest.byBucket[i]!.predicted.toFixed(3)}`);
}
const returnedGain = 1 - starTest.returned.mse / liveTest.returned.mse;
const allOk = starTest.all.mse <= liveTest.all.mse;
const rotationOk = starTest.rotation.mse <= liveTest.rotation.mse;
const passes = returnedGain >= 0.1 && allOk && rotationOk;
console.log(`  promotion rule (returned MSE −10% or more, all and rotation MSE not higher): ${passes ? "PASSES" : "fails"} (returned ${(100 * returnedGain).toFixed(1)}% lower, all ${allOk ? "ok" : "higher"}, rotation ${rotationOk ? "ok" : "higher"})`);

mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, JSON.stringify({ ranAt: new Date().toISOString().slice(0, 10), train, test, fit: live.version, absence: ABSENCE, buckets: ROS_RETURN_BUCKETS, r2Rates: R2.rosReturned!.rates, train_: { live: liveTrain, r1: r1Train, r2: r2Train }, chosen: chosen.name, test_: { live: liveTest, chosen: starTest }, returnedGain, passes }, null, 1));
console.log(`wrote ${values.out}`);
if (values["write-fit"] && passes) {
  const fit: NbaFit = { ...live, version: values.version!, fittedAt: new Date().toISOString().slice(0, 10), params: chosen.params, evidence: "docs/NBA-MODEL.md (rounds 1-5); docs/backtest/nba-v1.json, nba-v1.1.json, nba-layers.json, nba-returned.json, nba-ros-return.json" };
  writeFileSync(values["write-fit"], JSON.stringify(fit, null, 2) + "\n");
  console.log(`wrote ${values["write-fit"]} as ${fit.version}`);
} else if (values["write-fit"]) console.log("fixture unchanged (the rule did not pass)");
