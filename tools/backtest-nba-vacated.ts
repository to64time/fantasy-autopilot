/**
 * Round 4 (docs/NBA-MODEL.md): vacated minutes. Grid on β over the training seasons, the test season once, the lineup study.
 *   pnpm backtest:nba:vacated [--raw ./data/raw/nba] [--train 2024,2025] [--test 2026] [--rosters 300]
 *                             [--out docs/backtest/nba-vacated.json] [--write-fit fixtures/models/nba-v1.json --version <above the live>]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { type NbaVariant, buildNbaDays, lineupStudy, prescore, runPass } from "@fa/backtest";
import { parseCsv, parseNbaPlayerBox } from "@fa/ingest";
import type { NbaFit, NbaFitParams } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { guardFitWrite } from "./lib/fit-guard";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba" },
    train: { type: "string", default: "2024,2025" },
    test: { type: "string", default: "2026" },
    fit: { type: "string", default: "fixtures/models/nba-v1.json" },
    out: { type: "string", default: "docs/backtest/nba-vacated.json" },
    rosters: { type: "string", default: "300" },
    "write-fit": { type: "string" },
    /** The written fit's version (default nba-daily-v1.4); it must be above the fixture it replaces (audit BUG-075). */
    version: { type: "string", default: "nba-daily-v1.4" },
  },
});
guardFitWrite(values["write-fit"], values.version!);
const train = values.train!.split(",").map(Number);
const test = values.test!.split(",").map(Number);
const seasons = [...new Set([...train, ...test])].sort();
const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const live = JSON.parse(readFileSync(values.fit!, "utf8")) as NbaFit;
const t0 = Date.now();
const games = seasons.flatMap((s) => parseNbaPlayerBox(parseCsv(readFileSync(join(values.raw!, `player_box_${s}.csv`), "utf8"))));
const days = buildNbaDays(games, ruleset);
prescore(days, ruleset);
const mk = (name: string, params: NbaFitParams, useVacated: boolean): NbaVariant => ({ name, kind: "fit", method: "minutes-rate", params, useContext: true, useAppearance: true, useReturned: true, useVacated });
const withBeta = (beta: number): NbaFitParams => ({ ...live.params, vacated: { beta, cap: 42 } });

// Grid on the training seasons (variant 0 must carry a vacated block: the team sums are computed from its params).
const grid: NbaVariant[] = [mk("V β=0.25", withBeta(0.25), true), mk("V β=0.5", withBeta(0.5), true), mk("V β=0.75", withBeta(0.75), true), mk("V β=1.0", withBeta(1.0), true), mk("live (no vacated)", live.params, false)];
const gridPass = runPass(days, grid, { score: train });
console.log(`${games.length} rows (${Date.now() - t0} ms); train band RMSE: ` + grid.map((v, i) => `${v.name} ${gridPass.errors[i]!.band.rmse.toFixed(4)}`).join(" | "));
const best = grid.slice(0, 4).map((v, i) => ({ v, band: gridPass.errors[i]!.band.rmse })).sort((a, b) => a.band - b.band)[0]!.v;
const beta = best.params!.vacated!.beta;

const variants: NbaVariant[] = [mk(`V β=${beta}`, withBeta(beta), true), mk("live M3 + A1 + returned (v1.3)", live.params, false)];
const pass = runPass(days, variants, { score: test, detail: true });
const lineup = lineupStudy(ruleset, pass.details!, [variants[1]!, variants[0]!], Number(values.rosters));
// lineupStudy pairs against its first variant: reorder so "live" is first.
const liveErr = pass.errors[1]!;
const vErr = pass.errors[0]!;
console.log(`test ${test.join(",")} (${Date.now() - t0} ms):`);
console.log(`  live    band RMSE ${liveErr.band.rmse.toFixed(3)} MAE ${liveErr.band.mae.toFixed(3)} bias ${liveErr.band.bias.toFixed(2)} | lineup ${lineup.realized[0]!.toFixed(2)}`);
console.log(`  V β=${beta} band RMSE ${vErr.band.rmse.toFixed(3)} MAE ${vErr.band.mae.toFixed(3)} bias ${vErr.band.bias.toFixed(2)} | lineup ${lineup.realized[1]!.toFixed(2)} (${lineup.vsFirst[1]!.mean >= 0 ? "+" : ""}${lineup.vsFirst[1]!.mean.toFixed(3)} ± ${lineup.vsFirst[1]!.se.toFixed(3)})`);
const passes = vErr.band.rmse < liveErr.band.rmse && lineup.vsFirst[1]!.mean >= 2 * lineup.vsFirst[1]!.se && lineup.vsFirst[1]!.mean > 0;
console.log(`  promotion rule (band RMSE lower and lineup gain ≥ 2 SE): ${passes ? "PASSES" : "fails"}`);
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, JSON.stringify({ ranAt: new Date().toISOString().slice(0, 10), train, test, fit: live.version, grid: grid.map((v, i) => ({ name: v.name, band: gridPass.errors[i]!.band.rmse })), beta, live: { errors: liveErr, lineup: lineup.realized[0] }, vacated: { errors: vErr, lineup: lineup.realized[1], vsLive: lineup.vsFirst[1] }, passes }, null, 1));
console.log(`wrote ${values.out}`);
if (values["write-fit"] && passes) {
  const fit: NbaFit = { ...live, version: values.version!, fittedAt: new Date().toISOString().slice(0, 10), params: withBeta(beta), evidence: `${live.evidence}, nba-vacated.json` };
  writeFileSync(values["write-fit"], JSON.stringify(fit, null, 2) + "\n");
  console.log(`wrote ${values["write-fit"]} as ${fit.version}`);
} else if (values["write-fit"]) console.log("fixture unchanged (the rule did not pass)");
