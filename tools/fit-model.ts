/**
 * Fit Forecast v1's parameters on history and save them as a versioned artifact the live planner loads.
 *   pnpm model:fit [--raw ./data/raw] [--train 2021,2022,2023,2024] [--priors 2025] [--out fixtures/models/nfl-v1.json] [--hazard]
 *   pnpm model:fit --hazard-only [--hazard-train 2020,...,2025] [--out fixtures/models/nfl-v1.json]
 * Rank curves and calibration need seasons with FantasyPros weekly ranks (2021-2024); usage priors and play
 * rates can use the latest full season. `--hazard-only` leaves every forecast number in the existing fixture as it is
 * and adds (or refreshes) the healthy-player hazard and the RB handcuff share fitted on --hazard-train (decision layer
 * v1.4, docs/MODEL.md → A → "Depth study"): the forecast is never refit on a different data vintage by accident.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
    /** Study A-i: also fit the healthy-player hazard and the handcuff share. Off by default. */
    hazard: { type: "boolean", default: false },
    "hazard-only": { type: "boolean", default: false },
    "hazard-train": { type: "string", default: "2020,2021,2022,2023,2024,2025" },
  },
});
if (values["hazard-only"]) {
  const seasons = values["hazard-train"]!.split(",").map(Number);
  const data = loadAll(values.raw!, seasons, process.cwd());
  const existing = JSON.parse(readFileSync(values.out!, "utf8")) as ReturnType<typeof fitForLive> & { breakouts?: unknown };
  const fresh = fitForLive(data, seasons, seasons[seasons.length - 1]!, { hazard: true });
  const hazard = (fresh.persistence as { hazard?: unknown }).hazard;
  const merged = { ...existing, persistence: { ...existing.persistence, hazard }, handcuff: fresh.handcuff, hazardFittedAt: new Date().toISOString().slice(0, 10) };
  writeFileSync(values.out!, `${JSON.stringify(merged, null, 1)}\n`);
  console.log(`wrote ${values.out}: hazard + handcuff fitted on ${seasons.join(",")}; every other number unchanged`);
  console.log("  hazard RB", JSON.stringify((hazard as { byPosition: Record<string, number[]> }).byPosition.RB!.map((x) => Number(x.toFixed(3)))));
  console.log("  handcuff", JSON.stringify(fresh.handcuff));
  process.exit(0);
}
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
