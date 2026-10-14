/**
 * The healthy-player availability study (docs/MODEL.md → "A. Healthy-player availability ahead", A-i):
 * how often is an untagged startable player there k weeks out, does a by-position curve fitted on
 * earlier seasons beat the flat live rate on a held-out season, and what share of a lead RB's points
 * does his backup inherit when the lead sits?
 *   pnpm backtest:availability [--raw ./data/raw] [--train 2020,2021,2022,2023] [--test 2024] [--tier start|deep]
 *     [--handcuff-train 2020,2021,2022,2023,2024] [--handcuff-test 2025] [--out docs/backtest/availability.json]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { type AtmflAvailability, describeAvailability, describeHandcuff, evaluateAvailability, evaluateHandcuff, loadAll } from "@fa/backtest";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw" },
    train: { type: "string", default: "2020,2021,2022,2023" },
    test: { type: "string", default: "2024" },
    "handcuff-train": { type: "string", default: "2020,2021,2022,2023,2024" },
    "handcuff-test": { type: "string", default: "2025" },
    fit: { type: "string", default: "fixtures/models/nfl-v1.json" },
    atmfl: { type: "string", default: "fixtures/models/atmfl-availability-2025.json" },
    out: { type: "string", default: "docs/backtest/availability.json" },
    tier: { type: "string", default: "start" },
  },
});
const tier = values.tier === "deep" ? "deep" : "start";
const nums = (s: string) => s.split(",").map(Number);
const train = nums(values.train!);
const test = nums(values.test!);
const hcTrain = nums(values["handcuff-train"]!);
const hcTest = nums(values["handcuff-test"]!);
const data = loadAll(values.raw!, [...new Set([...train, ...test, ...hcTrain, ...hcTest])].sort(), process.cwd());
const live = JSON.parse(readFileSync(values.fit!, "utf8")) as { playRates: Record<"start" | "deep", { "": number }> };
const atmfl = JSON.parse(readFileSync(values.atmfl!, "utf8")) as AtmflAvailability;
const availability = evaluateAvailability(data, train, test, live.playRates, { tier, atmfl });
const handcuff = evaluateHandcuff(data, hcTrain, hcTest);
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, JSON.stringify({ availability, handcuff }, null, 1));
console.log(describeAvailability(availability));
console.log();
console.log(describeHandcuff(handcuff));
console.log(`\nwrote ${values.out}`);
