/**
 * The IR return-timing study (docs/MODEL.md → "IR return timing"): when does a player on injured
 * reserve play again, given the games he has already missed and whether he is designated for return?
 *   pnpm backtest:ir [--raw ./data/raw] [--train 2021,2022,2023] [--test 2024] [--out docs/backtest/ir.json]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { describeIr, evaluateIr, loadAll } from "@fa/backtest";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw" },
    train: { type: "string", default: "2021,2022,2023" },
    test: { type: "string", default: "2024" },
    fit: { type: "string", default: "fixtures/models/nfl-v1.json" },
    out: { type: "string", default: "docs/backtest/ir.json" },
    tier: { type: "string", default: "start" },
  },
});
const tier = values.tier === "deep" ? "deep" : "start";
const train = values.train!.split(",").map(Number);
const test = values.test!.split(",").map(Number);
const data = loadAll(values.raw!, [...new Set([...train, ...test])].sort(), process.cwd());
const live = JSON.parse(readFileSync(values.fit!, "utf8")) as { persistence?: { afterIr: number } };
const report = evaluateIr(data, train, test, live.persistence?.afterIr ?? 0.5, tier);
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, JSON.stringify(report, null, 1));
console.log(describeIr(report));
console.log(`\nwrote ${values.out}`);
