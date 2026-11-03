/**
 * Fit Forecast v1's parameters on history and save them as a versioned artifact the live planner loads.
 *   pnpm model:fit --version nfl-forecast-v1.3 --force [--raw ./data/raw] [--train 2021,2022,2023,2024] [--priors 2025]
 *                  [--out fixtures/models/nfl-v1.json] [--hazard]
 *   pnpm model:fit --hazard-only --force [--hazard-train 2020,...,2025] [--out fixtures/models/nfl-v1.json] [--version ...]
 * Rank curves and calibration need seasons with FantasyPros weekly ranks (2021-2024); usage priors and play
 * rates can use the latest full season. `--hazard-only` leaves every forecast number in the existing fixture as it is
 * and adds (or refreshes) the healthy-player hazard and the RB handcuff share fitted on --hazard-train (decision layer
 * v1.4, docs/MODEL.md → A → "Depth study"): the forecast is never refit on a different data vintage by accident.
 *
 * An existing --out is never replaced without --force (audit BUG-033). A full refit also needs --version above the
 * live one (the simulation seeds use the version), and is merged onto the live fixture: the later-week rank and every
 * other key the refit does not produce stay, and so do the hazard, the handcuff share and hazardFittedAt unless
 * --hazard refits them. Any model change still has to beat the shipped version on the backtest first (CLAUDE.md).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { loadAll, fitForLive } from "@fa/backtest";
import { SHIPPED_BREAKOUTS } from "@fa/planner";
import { type NflFitLike, mergeNflFit, versionRefusal } from "./lib/fit-guard";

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
    /** The new fit's version label (required for a full refit over an existing fixture; above the live one). */
    version: { type: "string" },
    /** Replace an existing --out (merged onto it). */
    force: { type: "boolean", default: false },
  },
});
const today = new Date().toISOString().slice(0, 10);
const out = values.out!;
const exists = existsSync(out);
function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
if (exists && !values.force) fail(`${out} exists: refusing to overwrite the live fit without --force (audit BUG-033). Write a new one with --out <file>, or pass --force${values["hazard-only"] ? "" : " and --version <label above the live one>"}.`);

if (values["hazard-only"]) {
  if (!exists) fail(`--hazard-only adds the hazard to an existing fit, and ${out} does not exist`);
  const seasons = values["hazard-train"]!.split(",").map(Number);
  const data = loadAll(values.raw!, seasons, process.cwd());
  const existing = JSON.parse(readFileSync(out, "utf8")) as ReturnType<typeof fitForLive> & { breakouts?: unknown };
  if (values.version) {
    const refusal = versionRefusal(values.version, existing.version);
    if (refusal) fail(refusal);
  }
  const fresh = fitForLive(data, seasons, seasons[seasons.length - 1]!, { hazard: true });
  const hazard = (fresh.persistence as { hazard?: unknown }).hazard;
  const merged = { ...existing, ...(values.version ? { version: values.version } : {}), persistence: { ...existing.persistence, hazard }, handcuff: fresh.handcuff, hazardFittedAt: today };
  writeFileSync(out, `${JSON.stringify(merged, null, 1)}\n`);
  console.log(`wrote ${out}: hazard + handcuff fitted on ${seasons.join(",")}; every other number unchanged (version ${merged.version})`);
  console.log("  hazard RB", JSON.stringify((hazard as { byPosition: Record<string, number[]> }).byPosition.RB!.map((x) => Number(x.toFixed(3)))));
  console.log("  handcuff", JSON.stringify(fresh.handcuff));
  process.exit(0);
}
const live = exists ? (JSON.parse(readFileSync(out, "utf8")) as NflFitLike) : undefined;
if (live) {
  if (!values.version) fail(`a full refit over ${out} needs --version <label above ${live.version}>: the simulation seeds use the version (audit BUG-033)`);
  const refusal = versionRefusal(values.version, live.version);
  if (refusal) fail(refusal);
}
const train = values.train!.split(",").map(Number);
const priors = Number(values.priors);
const data = loadAll(values.raw!, [...new Set([...train, priors])].sort(), process.cwd());
// The breakout-alert thresholds ride along as versioned data (item D); they are never a forecast input.
const fresh = fitForLive(data, train, priors, { hazard: values.hazard });
const refit = { ...fresh, ...(values.version ? { version: values.version } : {}), breakouts: SHIPPED_BREAKOUTS };
const fitted = mergeNflFit(live, refit as unknown as NflFitLike, { refitHazard: values.hazard, today }) as unknown as typeof refit;
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(fitted, null, 1)}\n`);
console.log(`wrote ${out} as ${fitted.version}: rank curves + calibration from ${train.join(",")}, priors from ${priors}${live ? `; merged onto ${live.version} (kept: ${["laterRank", ...(values.hazard ? [] : ["persistence.hazard", "handcuff", "hazardFittedAt"])].filter((k) => k.split(".").reduce<unknown>((o, p) => (o as Record<string, unknown> | undefined)?.[p], live) !== undefined).join(", ") || "nothing"})` : ""}`);
for (const pos of ["QB", "RB", "WR", "TE", "K", "DEF"] as const) {
  const c = fitted.calibration[pos];
  console.log(`  ${pos}: rank1 ${fitted.curves[pos].points[0]!.toFixed(1)} rank12 ${fitted.curves[pos].points[11]!.toFixed(1)} | cal a ${c.a.toFixed(2)} b ${c.b.toFixed(2)} sd ${c.sdC.toFixed(2)}+${c.sdD.toFixed(2)}m (n=${c.n})`);
}
console.log("  play rates", JSON.stringify(fitted.playRates));
console.log("  breakouts", JSON.stringify(fitted.breakouts));
