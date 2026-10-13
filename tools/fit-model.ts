/**
 * Fit Forecast v1's parameters on history and save them as a versioned artifact the live planner loads.
 *   pnpm model:fit [--raw ./data/raw] [--train 2021,2022,2023,2024] [--priors 2025] [--out fixtures/models/nfl-v1.json] [--hazard]
 * Rank curves and calibration need seasons with FantasyPros weekly ranks (2021-2024); usage priors and play
 * rates can use the latest full season.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { loadAll, fitForLive } from "@fa/backtest";
import { SHIPPED_BREAKOUTS } from "@fa/planner";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw" },
    train: { type: "string", default: "2021,2022,2023,2024" },
    priors: { type: "string", default: "2025" },
    out: { type: "string", default: "fixtures/models/nfl-v1.json" },
    /** Study A-i: also fit the healthy-player hazard and the handcuff share (not read by the planner yet). Off by default. */
    hazard: { type: "boolean", default: false },
  },
});
const train = values.train!.split(",").map(Number);
const priors = Number(values.priors);
const data = loadAll(values.raw!, [...new Set([...train, priors])].sort(), process.cwd());
// The breakout-alert thresholds ride along as versioned data (item D); they are never a forecast input.
const fitted = { ...fitForLive(data, train, priors, { hazard: values.hazard }), breakouts: SHIPPED_BREAKOUTS };
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, `${JSON.stringify(fitted, null, 1)}\n`);
console.log(`wrote ${values.out}: rank curves + calibration from ${train.join(",")}, priors from ${priors}`);
for (const pos of ["QB", "RB", "WR", "TE", "K", "DEF"] as const) {
  const c = fitted.calibration[pos];
  console.log(`  ${pos}: rank1 ${fitted.curves[pos].points[0]!.toFixed(1)} rank12 ${fitted.curves[pos].points[11]!.toFixed(1)} | cal a ${c.a.toFixed(2)} b ${c.b.toFixed(2)} sd ${c.sdC.toFixed(2)}+${c.sdD.toFixed(2)}m (n=${c.n})`);
}
console.log("  play rates", JSON.stringify(fitted.playRates));
console.log("  breakouts", JSON.stringify(fitted.breakouts));
