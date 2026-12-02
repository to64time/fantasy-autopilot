/**
 * D1, the early-season level (docs/NBA-MODEL.md → "D1", pre-registered before this ran). Does the live daily model
 * over-project a season's first 20 team games, and does a correction remove it without hurting the rest?
 *   - C1: a factor by bucket of team games (1-5, 6-10, 11-20), fitted on the training seasons' band rows;
 *   - C2: the season carry and the rate's pseudo-minutes on a small grid, the rest of v1.4 fixed;
 *   - C3: C1 split by whether the player is on the team he ended last season with, moved, or had no last season.
 * Selection on train (2024-2025, 2023 as burn-in); the gates on test (2026); 2027 is the holdout (refused here).
 *   pnpm backtest:nba:d1 [--raw ./data/raw/nba] [--leagues 4] [--out docs/backtest/nba-d1.json] [--dry-run]
 *                        [--final-holdout --out docs/backtest/nba-d1-holdout.json] (once, after Apr 20 2027)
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
  twoWayClusteredSe,
  zBar,
} from "@fa/backtest";
import { type NbaPlayerGame, parseCsv, parseNbaPlayerBox } from "@fa/ingest";
import type { NbaFit, NbaFitParams } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { requireBoxFiles, LEDGER_PATH, addLook, pacificToday, readLedger, saveLedger } from "./lib/ledger";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba" },
    leagues: { type: "string", default: "4" },
    out: { type: "string", default: "docs/backtest/nba-d1.json" },
    record: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    /** The holdout's one run, after its regular season: the same fits, scored on 2027 (only team games 21+ are clean). */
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
// The holdout run scores 2027 alone, with 2026 folded into the state first.
const TEST = FINAL ? [2027] : [2026];
const FOLDED = [...new Set([2023, 2024, 2025, 2026, ...TEST])];
const STUDY = "D1: early-season level (C1, C2, C3 vs v1.4)";
const COMPARISONS = 3; // C1, C2, C3 each scored against v1.4 on the test season
const BUCKETS: Array<[string, number, number]> = [["1-5", 1, 5], ["6-10", 6, 10], ["11-20", 11, 20]];
const SHRINK = 100; // pseudo band rows toward the prior factor (1 for C1, the bucket's C1 factor for C3)
const CARRIES = [0.05, 0.1, 0.15, 0.25];
const KRS = [50, 100, 200];

const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const live = JSON.parse(readFileSync(join(process.cwd(), "fixtures/models/nba-v1.json"), "utf8")) as NbaFit;
const ledger = readLedger();
const bar = zBar(ledger, TEST[0]!, COMPARISONS);
// The final run is on record before season 2027 is read (refused before Apr 20 2027 and a second time).
requireBoxFiles(values.raw!, FOLDED);
const final = FINAL ? openFinalHoldout(ledger, { study: STUDY, comparisons: COMPARISONS, note: "the holdout run: season 2027, scored once (only team games 21+ are clean)" }, { today: pacificToday(), save: saveLedger() }) : undefined;

const t0 = Date.now();
const seasons = FOLDED;
const games = seasons.flatMap((s) => parseNbaPlayerBox(parseCsv(readFileSync(join(values.raw!, `player_box_${s}.csv`), "utf8"))));
const days = buildNbaDays(games, ruleset);
prescore(days, ruleset);
console.log(`${games.length} rows, ${days.length} game days (${Date.now() - t0} ms); the bar on ${TEST[0]}: z ${bar.z.toFixed(2)} over ${bar.looks} comparisons`);

// Each player's team at the end of each season (his last regular-season row), for C3's groups.
const endTeam = new Map<string, string>();
const lastDate = new Map<string, string>();
for (const g of games) {
  if (g.seasonType !== 2 || !g.team) continue;
  const key = `${g.season}|${g.athleteId}`;
  if ((lastDate.get(key) ?? "") <= g.gameDate) {
    lastDate.set(key, g.gameDate);
    endTeam.set(key, g.team);
  }
}
const groupOf = (season: number, athleteId: string, team: string | undefined): "stayed" | "moved" | "new" => {
  const prev = endTeam.get(`${season - 1}|${athleteId}`);
  return prev === undefined ? "new" : prev === team ? "stayed" : "moved";
};

// One pass: V0, v1.4 as shipped, and C2's grid (v1.4 with another carry / pseudo-minutes).
const p: NbaFitParams = live.params;
const shipped = { kind: "fit" as const, method: live.method, useContext: true, useAppearance: true, useReturned: true };
const c2Grid = CARRIES.flatMap((carry) => KRS.map((kr) => ({ carry, kr }))).filter((g) => !(g.carry === p.seasonCarry && g.kr === p.rate.shrinkMinutes));
const variants: NbaVariant[] = [
  { name: "V0", kind: "v0" },
  { name: live.version, ...shipped, params: p },
  ...c2Grid.map((g) => ({ name: `C2 carry ${g.carry} kr ${g.kr}`, ...shipped, params: { ...p, seasonCarry: g.carry, rate: { ...p.rate, shrinkMinutes: g.kr } } })),
];
// The run's comparisons enter the ledger before the pass scores them (the default; --dry-run enters nothing).
if (final) console.log(`the final run on ${TEST[0]} is entered in ${LEDGER_PATH}`);
else if (DRY) console.log("--dry-run: nothing entered in the ledger");
else {
  saveLedger()(addLook(ledger, TEST[0]!, { date: pacificToday(), study: STUDY, comparisons: COMPARISONS, note: "pre-registered in docs/NBA-MODEL.md → D1; the early bias was seen in the audit's exploratory look" }));
  console.log(`recorded ${COMPARISONS} comparisons on ${TEST[0]} in ${LEDGER_PATH}`);
}
const pass = runPass(days, variants, { score: [...TRAIN, ...TEST], detail: true, final });
console.log(`pass, ${variants.length} variants (${Date.now() - t0} ms)`);

// Annotate each band row with its group.
const teamOf = new Map<string, string | undefined>();
for (const d of pass.details!) for (const pl of d.players) teamOf.set(`${d.gameDate}|${pl.athleteId}`, pl.team);
const rowsOf = (ss: number[]) => bandRows(pass.details!.filter((d) => ss.includes(d.season)));
const trainRows = rowsOf(TRAIN);
const testRows = rowsOf(TEST);
const bucketOf = (tg: number | undefined) => BUCKETS.find(([, lo, hi]) => tg !== undefined && tg >= lo && tg <= hi)?.[0];
const groupRow = (r: BandRow) => groupOf(r.season, r.athleteId, teamOf.get(`${r.gameDate}|${r.athleteId}`));

// C1 and C3 fitted on train band rows (v1.4's predictions = column 1).
const ratio = (rows: BandRow[], prior: number) => {
  const act = rows.reduce((s, r) => s + r.actual, 0);
  const pred = rows.reduce((s, r) => s + r.predicted[1]!, 0);
  const n = rows.length;
  return n && pred > 0 ? (n * (act / pred) + SHRINK * prior) / (n + SHRINK) : prior;
};
const c1 = Object.fromEntries(BUCKETS.map(([b]) => [b, ratio(trainRows.filter((r) => bucketOf(r.teamGame) === b), 1)]));
const c3: Record<string, number> = {};
for (const [b] of BUCKETS) for (const g of ["stayed", "moved", "new"]) c3[`${b}|${g}`] = ratio(trainRows.filter((r) => bucketOf(r.teamGame) === b && groupRow(r) === g), c1[b]!);
const factorC1 = (tg: number | undefined) => c1[bucketOf(tg) ?? ""] ?? 1;
const factorC3 = (tg: number | undefined, g: string) => c3[`${bucketOf(tg) ?? ""}|${g}`] ?? 1;
console.log(`C1 factors (train): ${JSON.stringify(c1)}`);
console.log(`C3 factors (train): ${JSON.stringify(c3)}`);

// Columns for the comparison: v1.4, C1, C2's best on train, C3.
const early = (r: BandRow) => (r.teamGame ?? 99) <= 20;
const rmse = (rows: BandRow[], col: (r: BandRow) => number) => Math.sqrt(rows.reduce((s, r) => s + (col(r) - r.actual) ** 2, 0) / rows.length);
const c2Train = c2Grid.map((g, k) => ({ ...g, index: k + 2, earlyRmse: rmse(trainRows.filter(early), (r) => r.predicted[k + 2]!) })).sort((a, b) => a.earlyRmse - b.earlyRmse);
const c2Best = c2Train[0]!;
const columns: Array<{ name: string; of: (r: BandRow) => number }> = [
  { name: live.version, of: (r) => r.predicted[1]! },
  { name: "C1 bucket factors", of: (r) => r.predicted[1]! * factorC1(r.teamGame) },
  { name: `C2 carry ${c2Best.carry} kr ${c2Best.kr}`, of: (r) => r.predicted[c2Best.index]! },
  { name: "C3 bucket × stayed / moved / new", of: (r) => r.predicted[1]! * factorC3(r.teamGame, groupRow(r)) },
];
const trainEarly = columns.map((c) => ({ name: c.name, earlyRmse: rmse(trainRows.filter(early), c.of) }));
const selected = [...trainEarly.slice(1)].sort((a, b) => a.earlyRmse - b.earlyRmse)[0]!;
const selIndex = columns.findIndex((c) => c.name === selected.name);
console.log(`train band RMSE in team games 1-20: ${trainEarly.map((c) => `${c.name} ${c.earlyRmse.toFixed(4)}`).join("; ")} -> selected ${selected.name}`);

// The test season: bias and RMSE by bucket for every column, two-way clustered.
const asRows = (rows: BandRow[]) => rows.map((r) => ({ ...r, predicted: columns.map((c) => c.of(r)) }));
const SLICES: Array<[string, (r: BandRow) => boolean]> = [...BUCKETS.map(([b]) => [b, (r: BandRow) => bucketOf(r.teamGame) === b] as [string, (r: BandRow) => boolean]), ["1-20", early], ["21+", (r) => !early(r)], ["all", () => true]];
const table = (rows: BandRow[]) =>
  Object.fromEntries(
    SLICES.map(([name, f]) => {
      const sub = asRows(rows.filter(f));
      const c = bandComparison(sub, 0);
      return [name, { n: c.n, days: c.days, players: c.players, columns: columns.map((col, i) => ({ name: col.name, bias: c.variants[i]!.bias.mean, biasSe: c.variants[i]!.bias.se, rmse: c.variants[i]!.rmse, mseVsShipped: c.mseVsReference[i]!.mean, mseVsShippedSe: c.mseVsReference[i]!.se })) }];
    }),
  );
const testTable = table(testRows);
const trainTable = table(trainRows);
for (const [label, t] of [["train", trainTable], ["test", testTable]] as const) {
  console.log(`${label} band by team game:`);
  for (const [slice, s] of Object.entries(t)) console.log(`  ${slice.padEnd(6)} n=${String(s.n).padStart(5)}  ${s.columns.map((c) => `${c.name.split(" ")[0]} bias ${c.bias >= 0 ? "+" : ""}${c.bias.toFixed(2)}±${c.biasSe.toFixed(2)} rmse ${c.rmse.toFixed(3)}`).join(" | ")}`);
}

// League-like lineups on the test season: v1.4 vs each candidate, over the early days and the whole season.
const testDetails = pass.details!.filter((d) => TEST.includes(d.season));
const augmented: DayDetail[] = testDetails.map((d) => ({
  ...d,
  players: d.players.map((pl) => {
    const e = pl.expected[1];
    const g = groupOf(d.season, pl.athleteId, pl.team);
    return { ...pl, expected: [e, e === undefined ? undefined : e * factorC1(pl.teamGame), pl.expected[c2Best.index], e === undefined ? undefined : e * factorC3(pl.teamGame, g)], pPlay: [pl.pPlay[1]!, pl.pPlay[1]!, pl.pPlay[c2Best.index]!, pl.pPlay[1]!] };
  }),
}));
const lineupVariants = columns.map((c) => ({ name: c.name, kind: "v0" as const }));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
};
const earlyDay = (d: DayDetail) => median(d.players.map((pl) => pl.teamGame ?? 99)) <= 20;
const leagues = Number(values.leagues);
const lineupAll = leagueLineupStudy(ruleset, augmented, lineupVariants, { leagues });
const lineupEarly = leagueLineupStudy(ruleset, augmented, lineupVariants, { leagues, dayFilter: earlyDay });
console.log(`league-like lineups vs ${live.version} (test): ${columns.slice(1).map((c, k) => `${c.name}: early ${lineupEarly.vsFirst[k + 1]!.mean.toFixed(3)} ± ${lineupEarly.vsFirst[k + 1]!.se.toFixed(3)}, season ${lineupAll.vsFirst[k + 1]!.mean.toFixed(3)} ± ${lineupAll.vsFirst[k + 1]!.se.toFixed(3)}`).join("; ")}`);

// The gates (pre-registered), on the selected candidate.
const t20 = testTable["1-20"]!;
const shippedBias = t20.columns[0]!;
const sel = t20.columns[selIndex]!;
const allSel = testTable.all!.columns[selIndex]!;
const gates = {
  P1: { pass: shippedBias.bias > 0 && shippedBias.bias / shippedBias.biasSe >= bar.z, detail: `${live.version} band bias in team games 1-20 ${shippedBias.bias.toFixed(3)} ± ${shippedBias.biasSe.toFixed(3)} (z ${(shippedBias.bias / shippedBias.biasSe).toFixed(2)}; bar ${bar.z.toFixed(2)})` },
  P2: { pass: Math.abs(sel.bias) <= 0.5 * Math.abs(shippedBias.bias), detail: `${selected.name} |bias| ${Math.abs(sel.bias).toFixed(3)} vs half of ${Math.abs(shippedBias.bias).toFixed(3)}` },
  G1: { pass: allSel.mseVsShipped <= 0, detail: `season band MSE vs ${live.version} ${allSel.mseVsShipped.toFixed(3)} ± ${allSel.mseVsShippedSe.toFixed(3)}` },
  G2: {
    pass: lineupEarly.vsFirst[selIndex]!.mean >= -lineupEarly.vsFirst[selIndex]!.se && lineupAll.vsFirst[selIndex]!.mean >= -lineupAll.vsFirst[selIndex]!.se,
    detail: `lineup vs ${live.version}: early ${lineupEarly.vsFirst[selIndex]!.mean.toFixed(3)} ± ${lineupEarly.vsFirst[selIndex]!.se.toFixed(3)}, season ${lineupAll.vsFirst[selIndex]!.mean.toFixed(3)} ± ${lineupAll.vsFirst[selIndex]!.se.toFixed(3)}`,
  },
};
const ship = Object.values(gates).every((g) => g.pass);
console.log(`gates for ${selected.name}:`);
for (const [k, g] of Object.entries(gates)) console.log(`  ${k} ${g.pass ? "PASS" : "FAIL"}  ${g.detail}`);
console.log(ship ? `D1 PASSES: ${selected.name} goes to Kyle (nothing is live without his OK)` : "D1 FAILS: v1.4 stays");

const report = {
  ranAt: new Date().toISOString().slice(0, 10),
  preRegistered: "docs/NBA-MODEL.md → D1",
  liveFit: live.version,
  burnIn: BURN_IN,
  train: TRAIN,
  test: TEST,
  bar,
  c1,
  c3,
  c2Grid: c2Train.map(({ carry, kr, earlyRmse }) => ({ carry, kr, trainEarlyRmse: earlyRmse })),
  trainEarlyRmse: trainEarly,
  selected: selected.name,
  trainTable,
  testTable,
  lineup: { leagues, early: { rosterDays: lineupEarly.rosterDays, vsShipped: lineupEarly.vsFirst }, season: { rosterDays: lineupAll.rosterDays, vsShipped: lineupAll.vsFirst }, columns: columns.map((c) => c.name) },
  gates,
  ship,
};
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, JSON.stringify(report, null, 1));
console.log(`wrote ${values.out} (${Date.now() - t0} ms)`);
