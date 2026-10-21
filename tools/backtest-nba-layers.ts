/**
 * Round 3 (docs/NBA-MODEL.md): the matchup band / P(win) study and the rest-of-season P(plays) study.
 *   pnpm backtest:nba:layers [--raw ./data/raw/nba] [--train 2024,2025] [--test 2026] [--pairs 50] [--draws 1000] [--every 2]
 *                            [--out docs/backtest/nba-layers.json]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { buildNbaDays, matchupStudy, playShareStudy, prescore } from "@fa/backtest";
import { parseCsv, parseNbaPlayerBox } from "@fa/ingest";
import type { NbaFit } from "@fa/models";
import { requireRuleset } from "@fa/rules";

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

const matchups = matchupStudy(days, fit, ruleset, test, undefined, { pairsPerDay: Number(values.pairs), draws: Number(values.draws), every: Number(values.every) });
console.log(`\nStudy A — two-day matchups (${matchups[0]?.matchups} per variant; ${Date.now() - t0} ms):`);
for (const r of matchups) console.log(`  ${r.name.padEnd(28)} Brier ${r.brier.toFixed(4)} | p10-p90 coverage ${(100 * r.coverage).toFixed(1)}% | MAE of my total ${r.maeTotal.toFixed(1)}`);
const live = matchups[0]!;
console.log("  S1 calibration: " + live.calibration.filter((c) => c.n).map((c) => `[${c.lo.toFixed(1)}-${c.hi.toFixed(1)}) n=${c.n} pred ${c.predicted.toFixed(2)} act ${c.actual.toFixed(2)}`).join("; "));
const bestBrier = Math.min(...matchups.map((m) => m.brier));
const eligible = matchups.filter((m) => m.brier <= bestBrier + 0.005);
const chosen = eligible.sort((a, b) => Math.abs(a.coverage - 0.8) - Math.abs(b.coverage - 0.8))[0]!;
console.log(`  promotion rule: within 0.005 of the best Brier (${bestBrier.toFixed(4)}): ${eligible.map((m) => m.name).join(", ")} -> closest to 80% coverage: ${chosen.name}`);

mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, JSON.stringify({ ranAt: new Date().toISOString().slice(0, 10), train, test, fit: fit.version, studyB: shares, studyA: { pairsPerDay: Number(values.pairs), draws: Number(values.draws), every: Number(values.every), variants: matchups, chosen: chosen.name } }, null, 1));
console.log(`wrote ${values.out}`);
