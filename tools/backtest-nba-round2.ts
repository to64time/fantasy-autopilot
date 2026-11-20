/**
 * Round 2 of the NBA projection study (docs/NBA-MODEL.md → Round 2): the minutes signals (start-aware, blowout-weighted,
 * return ramp) on top of the live fit, scored on the test season against it.
 *   pnpm backtest:nba:round2 [--raw ./data/raw/nba] [--train 2024,2025] [--test 2026] [--fit fixtures/models/nba-v1.json]
 *                            [--out docs/backtest/nba-v1.1.json] [--rosters 300] [--write-fit fixtures/models/nba-v1.json]
 * `--write-fit` writes the live fixture with the changes that pass the promotion rule (version --version, default
 * nba-daily-v1.1, which must be above the fixture it replaces: audit BUG-075) and leaves it untouched when none does.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { type NbaVariant, buildNbaDays, fitReturnRamp, lineupStudy, prescore, runPass } from "@fa/backtest";
import { parseCsv, parseNbaPlayerBox } from "@fa/ingest";
import type { NbaFit, NbaFitParams } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { guardFitWrite, round2Params } from "./lib/fit-guard";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba" },
    train: { type: "string", default: "2024,2025" },
    test: { type: "string", default: "2026" },
    fit: { type: "string", default: "fixtures/models/nba-v1.json" },
    out: { type: "string", default: "docs/backtest/nba-v1.1.json" },
    rosters: { type: "string", default: "300" },
    "write-fit": { type: "string" },
    /** The written fit's version (default nba-daily-v1.1); it must be above the fixture it replaces (audit BUG-075). */
    version: { type: "string", default: "nba-daily-v1.1" },
  },
});
guardFitWrite(values["write-fit"], values.version!);
const train = values.train!.split(",").map(Number);
const test = values.test!.split(",").map(Number);
const seasons = [...new Set([...train, ...test])].sort();
const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const live = JSON.parse(readFileSync(values.fit!, "utf8")) as NbaFit;
const base: NbaFitParams = { ...live.params, minutesModel: undefined, returnRamp: undefined };
const ABSENCE = 5;

const t0 = Date.now();
const games = seasons.flatMap((s) => parseNbaPlayerBox(parseCsv(readFileSync(join(values.raw!, `player_box_${s}.csv`), "utf8"))));
const days = buildNbaDays(games, ruleset);
prescore(days, ruleset);
console.log(`${games.length} rows, ${days.length} game days (${Date.now() - t0} ms); live fit ${live.version}`);

const mk = (name: string, params: NbaFitParams): NbaVariant => ({ name, kind: "fit", method: "minutes-rate", params, useContext: true, useAppearance: true });

// R2 grid on the training seasons (band RMSE), with the live fit beside it.
const grid: NbaVariant[] = [mk("live", base)];
for (const blowoutMargin of [15, 20]) for (const blowoutWeight of [0.25, 0.5]) grid.push(mk(`R2 m${blowoutMargin} w${blowoutWeight}`, { ...base, minutesModel: { blowoutMargin, blowoutWeight } }));
const gridPass = runPass(days, grid, { score: train, rampAbsence: ABSENCE });
const gridRows = grid.map((v, i) => ({ name: v.name, band: gridPass.errors[i]!.band.rmse, rmse: gridPass.errors[i]!.rmse }));
console.log("train band RMSE: " + gridRows.map((r) => `${r.name} ${r.band.toFixed(4)}`).join(" | "));
const bestR2 = grid.slice(1).map((v, i) => ({ v, band: gridPass.errors[i + 1]!.band.rmse })).sort((a, b) => a.band - b.band)[0]!.v;

// R3: the ramp factors on the training seasons from the live fit's minutes.
const rampPass = runPass(days, [mk("live", base)], { score: train, contextFacts: 0, rampAbsence: ABSENCE });
const ramp = fitReturnRamp(rampPass.contextFacts!);
console.log(`return ramp (train): factors ${ramp.factors.join(" / ")} on n ${ramp.n.join(" / ")}`);

// Test season, once.
const r2 = bestR2.params!.minutesModel!;
const variants: NbaVariant[] = [
  mk("live M3 + A1 (nba-daily-v1)", base),
  mk("R1 start-aware minutes", { ...base, minutesModel: { byStart: true } }),
  mk(`R2 blowout m${r2.blowoutMargin} w${r2.blowoutWeight}`, { ...base, minutesModel: { ...r2 } }),
  mk("R3 return ramp", { ...base, returnRamp: { absence: ABSENCE, factors: ramp.factors } }),
  mk("R4 all three", { ...base, minutesModel: { byStart: true, ...r2 }, returnRamp: { absence: ABSENCE, factors: ramp.factors } }),
];
const testPass = runPass(days, variants, { score: test, detail: true, rampAbsence: ABSENCE });
const lineup = lineupStudy(ruleset, testPass.details!, variants, Number(values.rosters));
console.log(`test ${test.join(",")} (${Date.now() - t0} ms):`);
const rows = variants.map((v, i) => {
  const e = testPass.errors[i]!;
  return { name: v.name, errors: e, lineupRealized: lineup.realized[i]!, vsLive: lineup.vsFirst[i]!, spearman: lineup.spearman[i]!, params: { minutesModel: v.params!.minutesModel, returnRamp: v.params!.returnRamp } };
});
for (const r of rows) console.log(`  ${r.name.padEnd(36)} RMSE ${r.errors.rmse.toFixed(3)} | band n=${r.errors.band.n} RMSE ${r.errors.band.rmse.toFixed(3)} MAE ${r.errors.band.mae.toFixed(3)} bias ${r.errors.band.bias.toFixed(2)} | lineup ${r.lineupRealized.toFixed(2)} (${r.vsLive.mean >= 0 ? "+" : ""}${r.vsLive.mean.toFixed(3)} ± ${r.vsLive.se.toFixed(3)}) | Spearman ${r.spearman.toFixed(3)}`);
console.log(`  oracle ${lineup.oracle.toFixed(2)} over ${lineup.rosterDays} roster-days`);

// The promotion rule: band RMSE lower than live AND lineup gain ≥ 2 SE.
const liveBand = rows[0]!.errors.band.rmse;
const passes = (r: (typeof rows)[number]) => r.errors.band.rmse < liveBand && r.vsLive.mean >= 2 * r.vsLive.se && r.vsLive.mean > 0;
const verdicts = rows.slice(1).map((r) => ({ name: r.name, passes: passes(r) }));
console.log("verdicts: " + verdicts.map((v) => `${v.name}: ${v.passes ? "PASSES" : "fails"}`).join(" | "));

const report = { ranAt: new Date().toISOString().slice(0, 10), train, test, liveVersion: live.version, grid: gridRows, ramp, variants: rows, lineup: { rosters: lineup.rosters, rosterDays: lineup.rosterDays, oracle: lineup.oracle, byMonth: lineup.byMonth }, verdicts };
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, JSON.stringify(report, null, 1));
console.log(`wrote ${values.out}`);

if (values["write-fit"]) {
  const r1 = verdicts[0]!.passes;
  const r2ok = verdicts[1]!.passes;
  const r3 = verdicts[2]!.passes;
  if (!r1 && !r2ok && !r3) console.log("no change passes: the fixture is unchanged");
  else {
    // On the live params (audit BUG-139): a change that did not pass leaves what is shipped as it is.
    const params = round2Params<NbaFitParams>(live.params, { r1, ...(r2ok ? { r2 } : {}), ...(r3 ? { r3: { absence: ABSENCE, factors: ramp.factors } } : {}) });
    const fit: NbaFit = { ...live, version: values.version!, fittedAt: report.ranAt, params, evidence: "docs/NBA-MODEL.md (Round 2); docs/backtest/nba-v1.json, nba-v1.1.json" };
    writeFileSync(values["write-fit"], JSON.stringify(fit, null, 2) + "\n");
    console.log(`wrote ${values["write-fit"]} as ${fit.version}`);
  }
}
