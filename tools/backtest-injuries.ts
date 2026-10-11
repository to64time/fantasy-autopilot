/**
 * The injury-persistence study (docs/MODEL.md → "Injury persistence"): does this week's injury status
 * predict availability in later weeks, and how fast do players come back?
 *   pnpm backtest:injuries [--raw ./data/raw] [--train 2021,2022,2023] [--test 2024] [--out docs/backtest/injuries.json]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { describePersistence, evaluatePersistence, loadAll } from "@fa/backtest";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw" },
    train: { type: "string", default: "2021,2022,2023" },
    test: { type: "string", default: "2024" },
    fit: { type: "string", default: "fixtures/models/nfl-v1.json" },
    out: { type: "string", default: "docs/backtest/injuries.json" },
    tier: { type: "string", default: "start" },
  },
});
const tier = values.tier === "deep" ? "deep" : "start";
const train = values.train!.split(",").map(Number);
const test = values.test!.split(",").map(Number);
const data = loadAll(values.raw!, [...new Set([...train, ...test])].sort(), process.cwd());
const live = JSON.parse(readFileSync(values.fit!, "utf8")) as { playRates: Record<"start" | "deep", { "": number; Q: number; D: number; O: number }> };
const report = evaluatePersistence(data, train, test, live.playRates[tier], tier);
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, JSON.stringify(report, null, 1));
console.log(describePersistence(report));
console.log(`\nwrote ${values.out}`);
