/**
 * The roster-value study (docs/MODEL.md → "A." → A-ii).
 *   pnpm backtest:roster [--raw ./data/raw] [--train 2020] [--test 2023,2024,2025] [--origins 4,6,8,10] [--deals 10]
 *                        [--swaps 30,30,20] [--draws 1000] [--valuations V0,V1,V2,V3,A0] [--out docs/backtest/roster-value.json]
 *                        [--v2 ladder|shipped] [--against V2 [--candidates V2h,V2hn,V2l]] [--bias-rule pooled|per-season|none]
 * --train is the first training season; each test season is fitted on --train..S−1 (the live fit path).
 * V1 and V3 need the hazard block in the fit (the A-i study); without it they are skipped and the report says so.
 * The depth study (docs/MODEL.md → A → "Depth study"): --valuations V0,V2,V2h,V2hn,V2l --v2 shipped --against V2 --bias-rule none.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { type ValuationName, VALUATIONS, describeRosterStudy, loadAll, runRosterStudy } from "@fa/backtest";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw" },
    train: { type: "string", default: "2020" },
    test: { type: "string", default: "2023,2024,2025" },
    origins: { type: "string", default: "4,6,8,10" },
    deals: { type: "string", default: "10" },
    swaps: { type: "string", default: "30,30,20" },
    draws: { type: "string", default: "1000" },
    valuations: { type: "string", default: VALUATIONS.join(",") },
    hazard: { type: "string", default: "true" },
    "bias-rule": { type: "string", default: "pooled" },
    v2: { type: "string", default: "ladder" },
    against: { type: "string" },
    candidates: { type: "string" },
    "m6-deals": { type: "string", default: "2" },
    out: { type: "string", default: "docs/backtest/roster-value.json" },
  },
});
const test = values.test!.split(",").map(Number);
const trainFrom = Number(values.train);
const seasons = [...new Set([...Array.from({ length: Math.max(0, Math.max(...test) - trainFrom + 1) }, (_, i) => trainFrom + i)])].sort();
const [depth, starter, twoForOne] = values.swaps!.split(",").map(Number) as [number, number, number];
const asValuations = (list: string | undefined) => list?.split(",").map((v) => v.trim()).filter((v): v is ValuationName => (VALUATIONS as readonly string[]).includes(v));
const valuations = asValuations(values.valuations)!;
const against = asValuations(values.against)?.[0];
const biasRule = values["bias-rule"] === "per-season" ? "per-season" : values["bias-rule"] === "none" ? "none" : "pooled";
const t0 = Date.now();
const data = loadAll(values.raw!, seasons, process.cwd());
console.error(`loaded ${seasons.join(",")} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
const report = runRosterStudy(data, {
  trainFrom, testSeasons: test, origins: values.origins!.split(",").map(Number), deals: Number(values.deals), swaps: { depth, starter, twoForOne },
  draws: Number(values.draws), valuations, m6Deals: Number(values["m6-deals"]), hazard: values.hazard !== "false", biasRule, log: (m) => console.error(m),
  v2Inputs: values.v2 === "shipped" ? "shipped" : "ladder", ...(against ? { against, candidates: asValuations(values.candidates) } : {}),
});
const { raw, ...out } = report;
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, `${JSON.stringify(out, null, 1)}\n`);
writeFileSync(values.out!.replace(/\.json$/, "-samples.json"), JSON.stringify(raw));
console.log(describeRosterStudy(out));
console.log(`\nwrote ${values.out} (+ -samples.json with every roster, swap, marginal and depth sample)`);
