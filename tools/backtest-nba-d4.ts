/**
 * D4, a team change (docs/NBA-MODEL.md → "D4", pre-registered before this ran). Does the live daily model over-project a
 * player's first games for a new team, and does a level factor or a faster minutes window fix it?
 *   - R1: a factor on E[points | plays] by the games he has played for the new team (1, 2-5, 6-10), fitted on train;
 *   - R2: the minutes window folds his first k games for the new team with half-life h (grid), the rest of v1.4 fixed;
 *   - R3: R2's pair with R1's factors refitted on R2's predictions.
 * Selection on train (2024-2025, 2023 as burn-in); the gates on test (2026); 2027 is the holdout (refused here).
 *   pnpm backtest:nba:d4 [--raw ./data/raw/nba] [--leagues 4] [--out docs/backtest/nba-d4.json] [--dry-run]
 *                        [--final-holdout --out docs/backtest/nba-d4-holdout.json] (once, after Apr 20 2027)
 * Every run enters its comparisons in docs/backtest/ledger.json before the pass scores (Kyle, Nov 24 2026; audit
 * BUG-186); `--dry-run` enters nothing. `--final-holdout` is entered as the study's one final run (`openFinalHoldout`:
 * refused before Apr 20 2027, as a dry run, and a second time) before season 2027 is read. `--record`, the old opt-in,
 * is still accepted and changes nothing.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  type BandRow,
  type DayDetail,
  type NbaVariant,
  bandComparison,
  bandRows,
  buildNbaDays,
  leagueLineupStudy,
  openFinalHoldout,
  prescore,
  runPass,
  zBar,
} from "@fa/backtest";
import { parseCsv, parseNbaPlayerBox } from "@fa/ingest";
import type { NbaFit, NbaFitParams } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { requireBoxFiles, LEDGER_PATH, addLook, pacificToday, readLedger, saveLedger } from "./lib/ledger";
import { moverIndex } from "./lib/movers";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba" },
    leagues: { type: "string", default: "4" },
    out: { type: "string", default: "docs/backtest/nba-d4.json" },
    record: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    /** The holdout's one run, after its regular season: the same fits, scored on 2027. */
    "final-holdout": { type: "boolean", default: false },
  },
});
const FINAL = values["final-holdout"]!;
const DRY = values["dry-run"]!;
if (FINAL && DRY) {
  console.error("--final-holdout is entered in the ledger before it scores: it cannot be a dry run");
  process.exit(1);
}
const BURN_IN = [2023];
const TRAIN = [2024, 2025];
const TEST = FINAL ? [2027] : [2026];
const FOLDED = [...new Set([2023, 2024, 2025, 2026, ...TEST])];
const STUDY = "D4: a team change (R1, R2, R3 vs v1.4)";
const COMPARISONS = 3; // R1, R2, R3 each scored against v1.4 on the test season
const BUCKETS: Array<[string, number, number]> = [["1", 1, 1], ["2-5", 2, 5], ["6-10", 6, 10]];
const SHRINK = 100; // pseudo band rows toward a factor of 1
const HALF_LIVES = [1, 1.5, 2];
const KS = [5, 10];

const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const live = JSON.parse(readFileSync(join(process.cwd(), "fixtures/models/nba-v1.json"), "utf8")) as NbaFit;
const ledger = readLedger();
const bar = zBar(ledger, TEST[0]!, COMPARISONS);
// The final run is on record before season 2027 is read (refused before Apr 20 2027 and a second time).
requireBoxFiles(values.raw!, FOLDED);
const final = FINAL ? openFinalHoldout(ledger, { study: STUDY, comparisons: COMPARISONS, note: "the holdout run: season 2027, scored once" }, { today: pacificToday(), save: saveLedger() }) : undefined;

const t0 = Date.now();
const games = FOLDED.flatMap((s) => parseNbaPlayerBox(parseCsv(readFileSync(join(values.raw!, `player_box_${s}.csv`), "utf8"))));
const days = buildNbaDays(games, ruleset);
prescore(days, ruleset);
const movers = moverIndex(games);
console.log(`${games.length} rows, ${days.length} game days (${Date.now() - t0} ms); the bar on ${TEST[0]}: z ${bar.z.toFixed(2)} over ${bar.looks} comparisons`);

// One pass: V0, v1.4 as shipped, and R2's grid (v1.4 with a team-change minutes window).
const p: NbaFitParams = live.params;
const shipped = { kind: "fit" as const, method: live.method, useContext: true, useAppearance: true, useReturned: true };
const r2Grid = HALF_LIVES.flatMap((h) => KS.map((k) => ({ h, k })));
const variants: NbaVariant[] = [
  { name: "V0", kind: "v0" },
  { name: live.version, ...shipped, params: p },
  ...r2Grid.map((g) => ({ name: `R2 h ${g.h} k ${g.k}`, ...shipped, params: { ...p, teamChange: { halfLife: g.h, games: g.k } } })),
];
// The run's comparisons enter the ledger before the pass scores them (the default; --dry-run enters nothing).
if (final) console.log(`the final run on ${TEST[0]} is entered in ${LEDGER_PATH}`);
else if (DRY) console.log("--dry-run: nothing entered in the ledger");
else {
  saveLedger()(addLook(ledger, TEST[0]!, { date: pacificToday(), study: STUDY, comparisons: COMPARISONS, note: "pre-registered in docs/NBA-MODEL.md → D4; movers' first game was seen in the audit's exploratory look (2027) and D1's train factors" }));
  console.log(`recorded ${COMPARISONS} comparisons on ${TEST[0]} in ${LEDGER_PATH}`);
}
const pass = runPass(days, variants, { score: [...TRAIN, ...TEST], detail: true, final });
console.log(`pass, ${variants.length} variants (${Date.now() - t0} ms)`);

const teamOf = new Map<string, string | undefined>();
for (const d of pass.details!) for (const pl of d.players) teamOf.set(`${d.gameDate}|${pl.athleteId}`, pl.team);
const moverOf = (r: { gameDate: string; athleteId: string }) => movers.at(r.athleteId, r.gameDate, teamOf.get(`${r.gameDate}|${r.athleteId}`));
const bucketOf = (g: number | undefined) => BUCKETS.find(([, lo, hi]) => g !== undefined && g >= lo && g <= hi)?.[0];
const rowsOf = (ss: number[]) => bandRows(pass.details!.filter((d) => ss.includes(d.season)));
const trainRows = rowsOf(TRAIN);
const testRows = rowsOf(TEST);
const gOf = (r: BandRow) => moverOf(r)?.g;
const isMover = (lo: number, hi: number) => (r: BandRow) => {
  const g = gOf(r);
  return g !== undefined && g >= lo && g <= hi;
};

// R1 and R3's factors, fitted on train band rows of movers (column `col` = the variant they correct).
const factorsFrom = (rows: BandRow[], col: number) =>
  Object.fromEntries(
    BUCKETS.map(([b]) => {
      const sub = rows.filter((r) => bucketOf(gOf(r)) === b);
      const act = sub.reduce((s, r) => s + r.actual, 0);
      const pred = sub.reduce((s, r) => s + r.predicted[col]!, 0);
      return [b, sub.length && pred > 0 ? (sub.length * (act / pred) + SHRINK) / (sub.length + SHRINK) : 1];
    }),
  ) as Record<string, number>;
const factor = (f: Record<string, number>, g: number | undefined) => f[bucketOf(g) ?? ""] ?? 1;
const r1 = factorsFrom(trainRows, 1);
console.log(`R1 factors (train): ${JSON.stringify(r1)}`);

// R2: the grid point with the lowest train band RMSE over movers' g 2-10.
const rmse = (rows: BandRow[], col: (r: BandRow) => number) => Math.sqrt(rows.reduce((s, r) => s + (col(r) - r.actual) ** 2, 0) / Math.max(1, rows.length));
const trainLater = trainRows.filter(isMover(2, 10));
const r2Train = r2Grid.map((g, k) => ({ ...g, index: k + 2, laterRmse: rmse(trainLater, (r) => r.predicted[k + 2]!) })).sort((a, b) => a.laterRmse - b.laterRmse);
const r2Best = r2Train[0]!;
const r3 = factorsFrom(trainRows, r2Best.index);
console.log(`R2 grid (train RMSE, movers g 2-10): ${r2Train.map((g) => `h ${g.h} k ${g.k} ${g.laterRmse.toFixed(4)}`).join("; ")} -> h ${r2Best.h} k ${r2Best.k}`);
console.log(`R3 factors (train, on R2): ${JSON.stringify(r3)}`);

const columns: Array<{ name: string; of: (r: BandRow) => number }> = [
  { name: live.version, of: (r) => r.predicted[1]! },
  { name: "R1 level factor", of: (r) => r.predicted[1]! * factor(r1, gOf(r)) },
  { name: `R2 h ${r2Best.h} k ${r2Best.k}`, of: (r) => r.predicted[r2Best.index]! },
  { name: `R3 R2 + factors`, of: (r) => r.predicted[r2Best.index]! * factor(r3, gOf(r)) },
];
const trainMovers = trainRows.filter(isMover(1, 10));
const trainSel = columns.map((c) => ({ name: c.name, moverRmse: rmse(trainMovers, c.of) }));
const selected = [...trainSel.slice(1)].sort((a, b) => a.moverRmse - b.moverRmse)[0]!;
const selIndex = columns.findIndex((c) => c.name === selected.name);
console.log(`train band RMSE, movers g 1-10: ${trainSel.map((c) => `${c.name} ${c.moverRmse.toFixed(4)}`).join("; ")} -> selected ${selected.name}`);

// Bias and RMSE by slice for every column, two-way clustered by day and player.
const asRows = (rows: BandRow[]) => rows.map((r) => ({ ...r, predicted: columns.map((c) => c.of(r)) }));
const kindIs = (k: "summer" | "in-season") => (r: BandRow) => moverOf(r)?.kind === k;
const SLICES: Array<[string, (r: BandRow) => boolean]> = [
  ["g 1", isMover(1, 1)],
  ["g 2-5", isMover(2, 5)],
  ["g 6-10", isMover(6, 10)],
  ["g 1-5", isMover(1, 5)],
  ["g 2-10", isMover(2, 10)],
  ["g 1, summer", (r) => isMover(1, 1)(r) && kindIs("summer")(r)],
  ["g 1, in-season", (r) => isMover(1, 1)(r) && kindIs("in-season")(r)],
  ["g 1-5, summer", (r) => isMover(1, 5)(r) && kindIs("summer")(r)],
  ["g 1-5, in-season", (r) => isMover(1, 5)(r) && kindIs("in-season")(r)],
  ["all", () => true],
];
const table = (rows: BandRow[]) =>
  Object.fromEntries(
    SLICES.map(([name, f]) => {
      const sub = asRows(rows.filter(f));
      if (!sub.length) return [name, { n: 0, days: 0, players: 0, columns: [] }];
      const c = bandComparison(sub, 0);
      return [name, { n: c.n, days: c.days, players: c.players, columns: columns.map((col, i) => ({ name: col.name, bias: c.variants[i]!.bias.mean, biasSe: c.variants[i]!.bias.se, rmse: c.variants[i]!.rmse, mseVsShipped: c.mseVsReference[i]!.mean, mseVsShippedSe: c.mseVsReference[i]!.se })) }];
    }),
  );
const trainTable = table(trainRows);
const testTable = table(testRows);
for (const [label, t] of [["train", trainTable], ["test", testTable]] as const) {
  console.log(`${label} band, movers by games for the new team:`);
  for (const [slice, s] of Object.entries(t)) console.log(`  ${slice.padEnd(17)} n=${String(s.n).padStart(6)}  ${s.columns.map((c) => `${c.name.split(" ")[0]} bias ${c.bias >= 0 ? "+" : ""}${c.bias.toFixed(2)}±${c.biasSe.toFixed(2)} rmse ${c.rmse.toFixed(3)}`).join(" | ")}`);
}

// League-like lineups on the test season: v1.4 vs each candidate.
const testDetails = pass.details!.filter((d) => TEST.includes(d.season));
const augmented: DayDetail[] = testDetails.map((d) => ({
  ...d,
  players: d.players.map((pl) => {
    const g = movers.at(pl.athleteId, d.gameDate, pl.team)?.g;
    const e = pl.expected[1];
    const e2 = pl.expected[r2Best.index];
    return {
      ...pl,
      expected: [e, e === undefined ? undefined : e * factor(r1, g), e2, e2 === undefined ? undefined : e2 * factor(r3, g)],
      pPlay: [pl.pPlay[1]!, pl.pPlay[1]!, pl.pPlay[r2Best.index]!, pl.pPlay[r2Best.index]!],
    };
  }),
}));
const lineupVariants = columns.map((c) => ({ name: c.name, kind: "v0" as const }));
const leagues = Number(values.leagues);
const lineup = leagueLineupStudy(ruleset, augmented, lineupVariants, { leagues });
console.log(`league-like lineups vs ${live.version} (test): ${columns.slice(1).map((c, k) => `${c.name}: ${lineup.vsFirst[k + 1]!.mean.toFixed(3)} ± ${lineup.vsFirst[k + 1]!.se.toFixed(3)}`).join("; ")}`);

// The gates (pre-registered), on the selected candidate.
const col = (slice: string, i: number) => testTable[slice]!.columns[i]!;
const v15 = col("g 1-5", 0);
const v1 = col("g 1", 0);
const s1 = col("g 1", selIndex);
const s15 = col("g 1-5", selIndex);
const later = col("g 2-10", selIndex);
const all = col("all", selIndex);
const lu = lineup.vsFirst[selIndex]!;
const gates = {
  P1: { pass: v15.bias > 0 && v15.bias / v15.biasSe >= bar.z, detail: `${live.version} band bias, movers g 1-5: ${v15.bias.toFixed(3)} ± ${v15.biasSe.toFixed(3)} (z ${(v15.bias / v15.biasSe).toFixed(2)}; bar ${bar.z.toFixed(2)}; n ${testTable["g 1-5"]!.n})` },
  P2: {
    pass: Math.abs(s1.bias) <= 0.5 * Math.abs(v1.bias) && Math.abs(s15.bias) <= 0.5 * Math.abs(v15.bias),
    detail: `${selected.name} |bias| g 1 ${Math.abs(s1.bias).toFixed(3)} vs half of ${Math.abs(v1.bias).toFixed(3)}; g 1-5 ${Math.abs(s15.bias).toFixed(3)} vs half of ${Math.abs(v15.bias).toFixed(3)}`,
  },
  G1: { pass: later.mseVsShipped <= later.mseVsShippedSe, detail: `movers g 2-10 band MSE vs ${live.version} ${later.mseVsShipped.toFixed(3)} ± ${later.mseVsShippedSe.toFixed(3)}` },
  G2: {
    pass: all.mseVsShipped <= all.mseVsShippedSe && lu.mean >= -lu.se,
    detail: `season band MSE vs ${live.version} ${all.mseVsShipped.toFixed(4)} ± ${all.mseVsShippedSe.toFixed(4)}; lineups ${lu.mean.toFixed(3)} ± ${lu.se.toFixed(3)}`,
  },
};
const ship = Object.values(gates).every((g) => g.pass);
console.log(`gates for ${selected.name}:`);
for (const [k, g] of Object.entries(gates)) console.log(`  ${k} ${g.pass ? "PASS" : "FAIL"}  ${g.detail}`);
console.log(ship ? `D4 PASSES: ${selected.name} goes to Kyle (nothing is live without his OK)` : "D4 FAILS: v1.4 stays");

const report = {
  ranAt: new Date().toISOString().slice(0, 10),
  preRegistered: "docs/NBA-MODEL.md → D4",
  liveFit: live.version,
  burnIn: BURN_IN,
  train: TRAIN,
  test: TEST,
  bar,
  r1,
  r2Grid: r2Train.map(({ h, k, laterRmse }) => ({ h, k, trainLaterRmse: laterRmse })),
  r2: { h: r2Best.h, k: r2Best.k },
  r3,
  trainMoverRmse: trainSel,
  selected: selected.name,
  trainTable,
  testTable,
  lineup: { leagues, rosterDays: lineup.rosterDays, vsShipped: lineup.vsFirst, columns: columns.map((c) => c.name) },
  gates,
  ship,
};
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, JSON.stringify(report, null, 1));
console.log(`wrote ${values.out} (${Date.now() - t0} ms)`);
