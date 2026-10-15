/**
 * pnpm backtest:roster:rescore --in docs/backtest/roster-value-depth-samples.json [--against V2] [--candidates V2h,V2hn,V2l,V0]
 *                              [--out docs/backtest/roster-value-depth-rescore.json]
 * Re-scores a roster-value study's swap samples (docs/MODEL.md → A → "Follow-up: level-invariant payoff and the verdict
 * band"): matched-rate payoff (M3q), rescaled payoff (M3s), realized gain by predicted-delta bucket, calibration slope.
 * No valuation is recomputed.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { type BlockResult, CANDIDATES, VALUATIONS, type ValuationName, describeRescore, rescore } from "@fa/backtest";

const { values } = parseArgs({ options: { in: { type: "string" }, against: { type: "string", default: "V2" }, candidates: { type: "string" }, out: { type: "string", default: "docs/backtest/roster-value-depth-rescore.json" } } });
if (!values.in) throw new Error("--in <samples.json> is required");
const asValuations = (list: string | undefined) => list?.split(",").map((v) => v.trim()).filter((v): v is ValuationName => (VALUATIONS as readonly string[]).includes(v));
// One samples file, or several (per-season runs) joined with commas.
const blocks = values.in.split(",").flatMap((f) => JSON.parse(readFileSync(f.trim(), "utf8")) as BlockResult[]);
const against = asValuations(values.against)?.[0] ?? "V2";
const candidates = asValuations(values.candidates) ?? [...CANDIDATES, "V0"];
const report = rescore(blocks, against, candidates);
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, `${JSON.stringify(report, null, 1)}\n`);
console.log(describeRescore(report));
console.log(`\nwrote ${values.out}`);
