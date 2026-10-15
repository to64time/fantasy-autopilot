/**
 * The later-week rank study (docs/MODEL.md → "The later-week rank — deep dive (round 2 item 10)"): the live rule (this
 * week's rank for every later week) against the median of the last 4 weekly ranks, FantasyPros' rest-of-season rank and
 * that rank's order on the weekly scale, scored on the later weeks each player played.
 *   pnpm backtest:later-rank [--raw ./data/raw] [--train 2020] [--test 2021,2022,2023,2024,2025] [--origins 4-13]
 *     [--out docs/backtest/later-rank.json]
 * Needs data/raw/fp_ecr_ros_<year>.csv (DynastyProcess db_fpecr.parquet, the rp ros-* pages, by scrape year).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { describeLaterRank, evaluateLaterRank, loadAll } from "@fa/backtest";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw" },
    train: { type: "string", default: "2020" },
    test: { type: "string", default: "2021,2022,2023,2024,2025" },
    origins: { type: "string", default: "4-13" },
    out: { type: "string", default: "docs/backtest/later-rank.json" },
  },
});
const test = values.test!.split(",").map(Number);
const first = Number(values.train);
const [oFrom, oTo] = values.origins!.split("-").map(Number) as [number, number];
const origins = Array.from({ length: oTo - oFrom + 1 }, (_, i) => oFrom + i);
const seasons = [...new Set([...Array.from({ length: Math.max(0, Math.min(...test) - first) }, (_, i) => first + i), ...test])].sort();
const t0 = Date.now();
const data = loadAll(values.raw!, seasons, process.cwd());
console.error(`loaded ${seasons.join(",")} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
for (const s of seasons) {
  const sd = data.seasons.get(s)!;
  console.error(`  ${s}: weekly pages ${[...sd.ecr.keys()].sort((a, b) => a - b).join(",")}; ROS pages ${[...sd.ros.keys()].sort((a, b) => a - b).join(",")}`);
}
const { raw: _raw, ...report } = evaluateLaterRank(data, { trainFrom: first, testSeasons: test, origins, log: (m) => console.error(m) });
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, JSON.stringify(report, null, 1));
console.log(describeLaterRank(report));
console.log(`\nwrote ${values.out}`);
