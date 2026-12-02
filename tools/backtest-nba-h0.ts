/**
 * H0, the NBA harness re-baseline (AUDIT-2026-11.md §4.5; docs/NBA-MODEL.md → "H0"). No model changes here: the live
 * daily fit (fixtures/models/nba-v1.json) and the layers it ships are scored again on the fixed harness, so every later
 * study starts from honest numbers:
 *   - 2023 folded as burn-in (never scored), 2024-2025 the training seasons, 2026 the test season; 2027 is the frozen
 *     holdout and is refused (`guardHoldout`);
 *   - the season boundary and first games fixed in `buildNbaDays` (BUG-099, BUG-145);
 *   - band errors per season, with SEs clustered by day and player;
 *   - the league-like lineup study (30 rosters of 15, only players with a game) beside the old 13-of-tonight's study;
 *   - per-season tables of the fitted constants (context factors, the opponent exponent, the return ramp, A1's Brier).
 *   pnpm backtest:nba:h0 [--raw ./data/raw/nba] [--burn-in 2023] [--train 2024,2025] [--test 2026] [--leagues 4]
 *                        [--out docs/backtest/nba-h0.json] [--dry-run]
 *                        [--test 2027 --final-holdout (once, after Apr 20 2027)]
 * Every run enters its line (0 comparisons: a re-baseline decides nothing) on each test season in
 * docs/backtest/ledger.json before the pass scores (Kyle, Nov 24 2026; audit BUG-186); `--dry-run` enters nothing.
 * `--final-holdout` is entered as H0's one final run (`openFinalHoldout`: refused before Apr 20 2027, as a dry run, and a
 * second time) before season 2027 is read.
 * Inputs: data/raw/nba/player_box_<season>.csv (sportsdataverse espn_nba_player_boxscores), gitignored.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  NBA_HOLDOUT,
  type NbaVariant,
  bandComparison,
  bandRows,
  buildNbaDays,
  fitContext,
  fitReturnRamp,
  guardHoldout,
  leagueLineupStudy,
  lineupStudy,
  openFinalHoldout,
  prescore,
  runPass,
} from "@fa/backtest";
import { parseCsv, parseNbaPlayerBox } from "@fa/ingest";
import type { NbaFit, NbaFitParams } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { requireBoxFiles, LEDGER_PATH, addLook, pacificToday, readLedger, saveLedger } from "./lib/ledger";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba" },
    "burn-in": { type: "string", default: "2023" },
    train: { type: "string", default: "2024,2025" },
    test: { type: "string", default: "2026" },
    leagues: { type: "string", default: "4" },
    rosters: { type: "string", default: "300" },
    out: { type: "string", default: "docs/backtest/nba-h0.json" },
    "dry-run": { type: "boolean", default: false },
    /** The holdout's one run, after its regular season (with --test 2027). */
    "final-holdout": { type: "boolean", default: false },
  },
});
const list = (s: string) => (s ? s.split(",").map(Number) : []);
const burnIn = list(values["burn-in"]!);
const train = list(values.train!);
const test = list(values.test!);
const FINAL = values["final-holdout"]!;
const DRY = values["dry-run"]!;
if (FINAL && DRY) {
  console.error("--final-holdout is entered in the ledger before it scores: it cannot be a dry run");
  process.exit(1);
}
if (FINAL && !test.includes(NBA_HOLDOUT.season)) {
  console.error(`--final-holdout scores the holdout: pass --test ${NBA_HOLDOUT.season}`);
  process.exit(1);
}
// A run that would score the holdout without its final run stops here, before anything is read or entered.
if (!FINAL) guardHoldout([...train, ...test]);
const STUDY = "H0 re-baseline: the live fit and its layers on the fixed harness";
const ledger = readLedger();
// The final run is on record before season 2027 is read (refused before Apr 20 2027 and a second time).
requireBoxFiles(values.raw!, [...burnIn, ...train, ...test]);
const final = FINAL ? openFinalHoldout(ledger, { study: STUDY, comparisons: 0, note: "the holdout run: every shipped layer scored once on season 2027; descriptive, no decision taken on it" }, { today: pacificToday(), save: saveLedger() }) : undefined;
const seasons = [...new Set([...burnIn, ...train, ...test])].sort();
const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const live = JSON.parse(readFileSync(join(process.cwd(), "fixtures/models/nba-v1.json"), "utf8")) as NbaFit;

const t0 = Date.now();
const games = seasons.flatMap((s) => parseNbaPlayerBox(parseCsv(readFileSync(join(values.raw!, `player_box_${s}.csv`), "utf8"))));
const days = buildNbaDays(games, ruleset);
prescore(days, ruleset);
const count = (ss: number[]) => days.filter((d) => ss.includes(d.season)).reduce((n, d) => n + d.samples.length, 0);
console.log(`${games.length} rows, ${days.length} game days; samples burn-in ${count(burnIn)} (not scored), train ${count(train)}, test ${count(test)} (${Date.now() - t0} ms)`);

const p: NbaFitParams = live.params;
const { returnRamp: _ramp, ...noRamp } = p;
const variants: NbaVariant[] = [
  { name: "V0 (mean of the last 15)", kind: "v0" },
  { name: `${live.version} as shipped (M3 + A1 + returned + ramp)`, kind: "fit", method: live.method, params: p, useContext: true, useAppearance: true, useReturned: true },
  { name: "without the returned rule (plain A1)", kind: "fit", method: live.method, params: p, useContext: true, useAppearance: true },
  { name: "without P(plays) (A1 off)", kind: "fit", method: live.method, params: p, useContext: true },
  { name: "without context (M2 + A1 + returned + ramp)", kind: "fit", method: live.method, params: p, useAppearance: true, useReturned: true },
  { name: "without the return ramp", kind: "fit", method: live.method, params: noRamp, useContext: true, useAppearance: true, useReturned: true },
  { name: "M2 bare (no context, no ramp; facts for the stability table)", kind: "fit", method: live.method, params: noRamp, useAppearance: true },
];
const FACTS = 6;
const scored = [...train, ...test];
// The run's line enters the ledger on each test season before the pass scores (the default; --dry-run enters nothing).
const others = test.filter((s) => s !== NBA_HOLDOUT.season); // the holdout's line is the final run's, entered above
if (final) console.log(`the final run on ${NBA_HOLDOUT.season} is entered in ${LEDGER_PATH}`);
if (DRY) console.log("--dry-run: nothing entered in the ledger");
else if (others.length) {
  for (const s of others) addLook(ledger, s, { date: pacificToday(), study: STUDY, comparisons: 0, note: `${live.version} and its layers scored again (league-like lineups, two-way SEs); no decision taken on it` });
  saveLedger()(ledger);
  console.log(`entered on ${others.join(", ")} in ${LEDGER_PATH} (0 comparisons)`);
}
const pass = runPass(days, variants, { score: scored, detail: true, contextFacts: FACTS, final });
console.log(`pass over ${scored.join(",")} (${Date.now() - t0} ms)`);

// 1. Band errors per season, two-way clustered, against V0.
const bySeasonBand = scored.map((season) => {
  const c = bandComparison(bandRows(pass.details!.filter((d) => d.season === season)), 0);
  return {
    season,
    role: test.includes(season) ? "test" : "train",
    n: c.n,
    days: c.days,
    players: c.players,
    variants: variants.map((v, i) => ({ name: v.name, bias: c.variants[i]!.bias.mean, biasSe: c.variants[i]!.bias.se, rmse: c.variants[i]!.rmse, mseVsV0: c.mseVsReference[i]!.mean, mseVsV0Se: c.mseVsReference[i]!.se })),
  };
});
for (const s of bySeasonBand) {
  console.log(`band ${s.season} (${s.role}) n=${s.n}, ${s.days} days, ${s.players} players:`);
  for (const v of s.variants) console.log(`  ${v.name.padEnd(62)} bias ${v.bias >= 0 ? "+" : ""}${v.bias.toFixed(2)} ± ${v.biasSe.toFixed(2)}  RMSE ${v.rmse.toFixed(3)}  MSE vs V0 ${v.mseVsV0 >= 0 ? "+" : ""}${v.mseVsV0.toFixed(2)} ± ${v.mseVsV0Se.toFixed(2)}`);
}

// 2. Per-season Brier and the stability table of the fitted constants.
const stability = scored.map((season) => {
  const facts = pass.contextFacts!.filter((f) => f.season === season);
  const s = pass.bySeason.find((x) => x.season === season)!;
  return { season, role: test.includes(season) ? "test" : "train", samples: s.samples, brier: Object.fromEntries(variants.map((v, i) => [v.name, s.brier[i]])), context: fitContext(facts), returnRamp: fitReturnRamp(facts) };
});
console.log("stability (fitted on each season alone; shipped: context " + JSON.stringify(p.context) + ", ramp " + JSON.stringify(p.returnRamp?.factors) + "):");
for (const s of stability) console.log(`  ${s.season} ${s.role.padEnd(5)} context ${JSON.stringify(s.context)} ramp ${JSON.stringify(s.returnRamp.factors)} (n ${s.returnRamp.n.join("/")}) Brier shipped ${s.brier[variants[1]!.name]!.toFixed(4)} plain A1 ${s.brier[variants[2]!.name]!.toFixed(4)}`);

// 3. The lineup studies on the test season: the league-like one (primary) and the old synthetic one (for scale).
const testDetails = pass.details!.filter((d) => test.includes(d.season));
const LAYERS: Array<[string, number, number]> = [
  ["returned rule (v1.3) vs plain A1", 1, 2],
  ["P(plays) (A1 + returned) vs none", 1, 3],
  ["context vs none", 1, 4],
  ["return ramp (v1.1) vs none", 1, 5],
];
const league = leagueLineupStudy(ruleset, testDetails, variants, { leagues: Number(values.leagues), pairs: LAYERS.map(([, a, b]) => [a, b] as const) });
const espnOnly = leagueLineupStudy(ruleset, testDetails, variants, { leagues: Number(values.leagues), eligibility: "espn" });
const synthetic = lineupStudy(ruleset, testDetails, variants, Number(values.rosters));
console.log(`league-like lineups (test ${test.join(",")}): ${league.leagues} leagues × ${league.teams} rosters of ${league.size}, ${league.rosterDays} roster-days, ${league.withGame.toFixed(2)} players with a game a roster-day, ${(league.unfillable * 100).toFixed(1)}% cannot fill every slot; oracle ${league.oracle.toFixed(2)}`);
variants.forEach((v, i) => {
  const l = league.vsFirst[i]!;
  const s = synthetic.vsFirst[i]!;
  console.log(`  ${v.name.padEnd(62)} league ${league.realized[i]!.toFixed(2)} (${l.mean >= 0 ? "+" : ""}${l.mean.toFixed(2)} ± ${l.se.toFixed(2)} vs V0; day-only ± ${l.seA.toFixed(2)})  synthetic ${synthetic.realized[i]!.toFixed(2)} (${s.mean >= 0 ? "+" : ""}${s.mean.toFixed(2)} ± ${s.se.toFixed(2)})`);
});
const layers = Object.fromEntries(LAYERS.map(([name], k) => {
  const l = league.pairs[k]!;
  return [name, { mean: l.mean, se: l.se, seDay: l.seA, seRoster: l.seB }];
}));
console.log(`with ESPN's single positions instead: ${espnOnly.withGame.toFixed(2)} with a game, ${(espnOnly.unfillable * 100).toFixed(1)}% cannot fill every slot; shipped vs V0 ${espnOnly.vsFirst[1]!.mean.toFixed(2)} ± ${espnOnly.vsFirst[1]!.se.toFixed(2)}`);
console.log("each shipped layer on league-like rosters (the shipped model minus the layer → with it):");
for (const [k, v] of Object.entries(layers)) console.log(`  ${k.padEnd(40)} ${v.mean >= 0 ? "+" : ""}${v.mean.toFixed(3)} ± ${v.se.toFixed(3)} (day-only ± ${v.seDay.toFixed(3)}, roster-only ± ${v.seRoster.toFixed(3)})`);

const report = {
  ranAt: new Date().toISOString().slice(0, 10),
  liveFit: live.version,
  burnIn,
  train,
  test,
  samples: { burnIn: count(burnIn), train: count(train), test: count(test) },
  variants: variants.map((v) => v.name),
  bandBySeason: bySeasonBand,
  stability,
  leagueLineup: { teams: league.teams, size: league.size, leagues: league.leagues, rosterDays: league.rosterDays, withGame: league.withGame, unfillable: league.unfillable, oracle: league.oracle, realized: league.realized, vsV0: league.vsFirst, byMonth: league.byMonth },
  espnPositionsLineup: { withGame: espnOnly.withGame, unfillable: espnOnly.unfillable, oracle: espnOnly.oracle, realized: espnOnly.realized, vsV0: espnOnly.vsFirst },
  syntheticLineup: { rosters: synthetic.rosters, rosterDays: synthetic.rosterDays, oracle: synthetic.oracle, realized: synthetic.realized, vsV0: synthetic.vsFirst },
  layers,
  calibration: pass.calibration,
};
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, JSON.stringify(report, null, 1));
console.log(`wrote ${values.out} (${Date.now() - t0} ms)`);
