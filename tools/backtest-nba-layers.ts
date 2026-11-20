/**
 * Round 3 (docs/NBA-MODEL.md): the matchup band / P(win) study and the rest-of-season P(plays) study.
 *   pnpm backtest:nba:layers [--raw ./data/raw/nba] [--train 2024,2025] [--test 2026] [--pairs 50] [--draws 1000] [--every 2]
 *                            [--out docs/backtest/nba-layers.json]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { buildNbaDays, matchupStudy, playShareStudy, prescore, returnStudy } from "@fa/backtest";
import { parseCsv, parseNbaPlayerBox } from "@fa/ingest";
import type { NbaFit } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { layersStudyA } from "./lib/study-merge";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba" },
    train: { type: "string", default: "2024,2025" },
    test: { type: "string", default: "2026" },
    fit: { type: "string", default: "fixtures/models/nba-v1.json" },
    out: { type: "string", default: "docs/backtest/nba-layers.json" },
    pairs: { type: "string", default: "50" },
    draws: { type: "string", default: "1000" },
    every: { type: "string", default: "2" },
    "skip-matchups": { type: "boolean", default: false },
  },
});
const train = values.train!.split(",").map(Number);
const test = values.test!.split(",").map(Number);
const seasons = [...new Set([...train, ...test])].sort();
const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const fit = JSON.parse(readFileSync(values.fit!, "utf8")) as NbaFit;
const t0 = Date.now();
const games = seasons.flatMap((s) => parseNbaPlayerBox(parseCsv(readFileSync(join(values.raw!, `player_box_${s}.csv`), "utf8"))));
const days = buildNbaDays(games, ruleset);
prescore(days, ruleset);
console.log(`${games.length} rows, ${days.length} game days (${Date.now() - t0} ms); fit ${fit.version}`);

const shares = playShareStudy(days, fit, test);
console.log(`\nStudy B — P(plays) over the next 20 team games (test ${test.join(",")}):`);
for (const r of shares) console.log(`  ${r.name.padEnd(26)} n=${r.n} MSE ${r.mse.toFixed(4)} bias ${r.bias >= 0 ? "+" : ""}${r.bias.toFixed(3)} | A1>0.8: n=${r.reliableN} MSE ${r.reliableMse.toFixed(4)}`);

const returns = returnStudy(days, fit, test);
console.log(`\nStudy C — the first game back (absence 5+ team games, test ${test.join(",")}):`);
for (const r of returns) console.log(`  ${r.bucket.padEnd(32)} n=${r.n} realized ${r.realized.toFixed(3)} vs A1 ${r.a1.toFixed(3)}`);
const first = returns.find((r) => r.bucket === "first game back, all");
const floorPasses = !!first && first.realized >= 0.25 && first.realized - first.a1 >= 0.08;
if (first) console.log(`  promotion rule (realized ≥ 0.25 and A1 under by ≥ 0.08): ${floorPasses ? `PASSES -> returnFloor ${(Math.floor(first.realized * 20) / 20).toFixed(2)}` : "fails: A1 stays as is"}`);

const matchups = values["skip-matchups"] ? [] : matchupStudy(days, fit, ruleset, test, undefined, { pairsPerDay: Number(values.pairs), draws: Number(values.draws), every: Number(values.every) });
let chosenName: string | undefined;
if (matchups.length) {
  console.log(`\nStudy A — two-day matchups (${matchups[0]?.matchups} per variant; ${Date.now() - t0} ms):`);
  for (const r of matchups) console.log(`  ${r.name.padEnd(28)} Brier ${r.brier.toFixed(4)} | p10-p90 coverage ${(100 * r.coverage).toFixed(1)}% | MAE of my total ${r.maeTotal.toFixed(1)}`);
  const live = matchups[0]!;
  console.log("  S1 calibration: " + live.calibration.filter((c) => c.n).map((c) => `[${c.lo.toFixed(1)}-${c.hi.toFixed(1)}) n=${c.n} pred ${c.predicted.toFixed(2)} act ${c.actual.toFixed(2)}`).join("; "));
  const bestBrier = Math.min(...matchups.map((m) => m.brier));
  const eligible = matchups.filter((m) => m.brier <= bestBrier + 0.005);
  const chosen = eligible.sort((a, b) => Math.abs(a.coverage - 0.8) - Math.abs(b.coverage - 0.8))[0]!;
  chosenName = chosen.name;
  console.log(`  promotion rule: within 0.005 of the best Brier (${bestBrier.toFixed(4)}): ${eligible.map((m) => m.name).join(", ")} -> closest to 80% coverage: ${chosen.name}`);
}

mkdirSync(dirname(values.out!), { recursive: true });
const previous = (() => { try { return JSON.parse(readFileSync(values.out!, "utf8")) as { ranAt?: string; fit?: string; studyA?: Record<string, unknown> }; } catch { return {}; } })();
const ranAt = new Date().toISOString().slice(0, 10);
// Study A carries its own date and fit: with --skip-matchups the previous block is copied as it ran (audit BUG-144).
const studyA = layersStudyA<Record<string, unknown>>(previous, matchups.length ? { pairsPerDay: Number(values.pairs), draws: Number(values.draws), every: Number(values.every), variants: matchups, chosen: chosenName } : undefined, { ranAt, fit: fit.version });
writeFileSync(values.out!, JSON.stringify({ ranAt, train, test, fit: fit.version, studyB: shares, studyC: { rows: returns, floorPasses }, studyA }, null, 1));
if (!matchups.length && studyA) console.log(`study A not re-run: kept the block of ${studyA.ranAt ?? "an unknown date"} (fit ${studyA.fit ?? "unknown"})`);
console.log(`wrote ${values.out}`);
