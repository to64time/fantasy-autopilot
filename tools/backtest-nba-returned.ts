/**
 * Round 3 D (docs/NBA-MODEL.md): the "returned" rule for tonight's P(plays).
 *   pnpm backtest:nba:returned [--raw ./data/raw/nba] [--train 2024,2025] [--test 2026] [--rosters 300]
 *                              [--out docs/backtest/nba-returned.json] [--write-fit fixtures/models/nba-v1.json --version <above the live>]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { type NbaVariant, buildNbaDays, lineupStudy, prescore, returnStudy, runPass } from "@fa/backtest";
import { parseCsv, parseNbaPlayerBox } from "@fa/ingest";
import type { NbaFit } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { guardFitWrite } from "./lib/fit-guard";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba" },
    train: { type: "string", default: "2024,2025" },
    test: { type: "string", default: "2026" },
    fit: { type: "string", default: "fixtures/models/nba-v1.json" },
    out: { type: "string", default: "docs/backtest/nba-returned.json" },
    rosters: { type: "string", default: "300" },
    "write-fit": { type: "string" },
    /** The written fit's version (default nba-daily-v1.3); it must be above the fixture it replaces (audit BUG-075). */
    version: { type: "string", default: "nba-daily-v1.3" },
  },
});
guardFitWrite(values["write-fit"], values.version!);
const train = values.train!.split(",").map(Number);
const test = values.test!.split(",").map(Number);
const seasons = [...new Set([...train, ...test])].sort();
const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const live = JSON.parse(readFileSync(values.fit!, "utf8")) as NbaFit;
const ABSENCE = 5;
const t0 = Date.now();
const games = seasons.flatMap((s) => parseNbaPlayerBox(parseCsv(readFileSync(join(values.raw!, `player_box_${s}.csv`), "utf8"))));
const days = buildNbaDays(games, ruleset);
prescore(days, ruleset);

// Fit the returned rates on the training seasons: realized rate by run, 10 pseudo-games toward A1's mean in the bucket.
const trainRows = returnStudy(days, live, train, ABSENCE);
const rateOf = (bucket: string) => {
  const r = trainRows.find((x) => x.bucket === bucket);
  if (!r) return undefined;
  return Math.round(((r.realized * r.n + r.a1 * 10) / (r.n + 10)) * 1000) / 1000;
};
const rates = [0, rateOf("second game back") ?? 0, rateOf("third game back") ?? 0];
console.log(`${games.length} rows (${Date.now() - t0} ms); train returned rates: run 1 ${rates[1]} (n ${trainRows.find((x) => x.bucket === "second game back")?.n}), run 2 ${rates[2]} (n ${trainRows.find((x) => x.bucket === "third game back")?.n})`);

const params = { ...live.params, returnedPlay: { absence: ABSENCE, rates } };
const variants: NbaVariant[] = [
  { name: "live M3 + A1", kind: "fit", method: "minutes-rate", params: live.params, useContext: true, useAppearance: true },
  { name: "M3 + A1 + returned", kind: "fit", method: "minutes-rate", params, useContext: true, useAppearance: true, useReturned: true },
];
const pass = runPass(days, variants, { score: test, detail: true, rampAbsence: ABSENCE });
const lineup = lineupStudy(ruleset, pass.details!, variants, Number(values.rosters));
console.log(`test ${test.join(",")} (${Date.now() - t0} ms): returned samples ${pass.returnedN}`);
variants.forEach((v, i) => console.log(`  ${v.name.padEnd(22)} Brier all ${pass.brier[i]!.toFixed(4)} | Brier returned ${pass.returnedBrier[i]!.toFixed(4)} | lineup ${lineup.realized[i]!.toFixed(2)} (${lineup.vsFirst[i]!.mean >= 0 ? "+" : ""}${lineup.vsFirst[i]!.mean.toFixed(3)} ± ${lineup.vsFirst[i]!.se.toFixed(3)})`));
const brierGain = pass.returnedBrier[0]! - pass.returnedBrier[1]!;
const lineupOk = lineup.vsFirst[1]!.mean >= -2 * lineup.vsFirst[1]!.se;
const passes = brierGain >= 0.02 && lineupOk;
console.log(`  promotion rule (returned Brier −0.02 or more, lineup not worse by 2 SE): ${passes ? "PASSES" : "fails"} (gain ${brierGain.toFixed(4)}, lineup ${lineupOk ? "ok" : "worse"})`);
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, JSON.stringify({ ranAt: new Date().toISOString().slice(0, 10), train, test, fit: live.version, rates, trainRows, returnedN: pass.returnedN, variants: variants.map((v, i) => ({ name: v.name, brier: pass.brier[i], returnedBrier: pass.returnedBrier[i], lineup: lineup.realized[i], vsLive: lineup.vsFirst[i] })), passes }, null, 1));
console.log(`wrote ${values.out}`);
if (values["write-fit"] && passes) {
  const fit: NbaFit = { ...live, version: values.version!, fittedAt: new Date().toISOString().slice(0, 10), params, evidence: "docs/NBA-MODEL.md (rounds 1-3); docs/backtest/nba-v1.json, nba-v1.1.json, nba-layers.json, nba-returned.json" };
  writeFileSync(values["write-fit"], JSON.stringify(fit, null, 2) + "\n");
  console.log(`wrote ${values["write-fit"]} as ${fit.version}`);
} else if (values["write-fit"]) console.log("fixture unchanged (the rule did not pass)");
