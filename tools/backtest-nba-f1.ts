/**
 * F1, the audit's two model fixes (docs/NBA-MODEL.md → "F1", pre-registered before this ran), each against v1.4:
 *   - F1a (BUG-119): `seasonRoll`, a player's state rolled to the season being projected before projecting;
 *   - F1b (BUG-122): `appearanceHistory` 23, so round 6's 11-15 bucket can fire; scored on the rest-of-season P(plays).
 * Train (2024-2025, 2023 as burn-in) reported; the gates on test (2026); 2027 is the holdout (refused here).
 *   pnpm backtest:nba:f1 [--raw ./data/raw/nba] [--leagues 4] [--out docs/backtest/nba-f1.json] [--dry-run]
 *                        [--final-holdout --out docs/backtest/nba-f1-holdout.json] (once, after Apr 20 2027)
 * The run enters its 2 comparisons in docs/backtest/ledger.json before the pass scores (Kyle, Nov 24 2026; audit
 * BUG-186); `--dry-run` enters nothing. `--final-holdout` is entered as the study's one final run (`openFinalHoldout`:
 * refused before Apr 20 2027, as a dry run, and a second time) before season 2027 is read.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  type BandRow,
  type DayDetail,
  type NbaVariant,
  type RosReturnSample,
  ROS_RETURN_BUCKETS,
  ROS_RETURN_BUCKET_LABELS,
  bandComparison,
  bandRows,
  buildNbaDays,
  leagueLineupStudy,
  openFinalHoldout,
  prescore,
  rosReturnSamples,
  runPass,
  scoreRosRule,
  zBar,
} from "@fa/backtest";
import { parseCsv, parseNbaPlayerBox } from "@fa/ingest";
import { type NbaFit, type NbaFitParams, rosPlayRate } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { requireBoxFiles, LEDGER_PATH, addLook, pacificToday, readLedger, saveLedger } from "./lib/ledger";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba" },
    leagues: { type: "string", default: "4" },
    out: { type: "string", default: "docs/backtest/nba-f1.json" },
    "dry-run": { type: "boolean", default: false },
    /** The holdout's one run, after its regular season: the same comparison, scored on 2027. */
    "final-holdout": { type: "boolean", default: false },
  },
});
const DRY = values["dry-run"]!;
const FINAL = values["final-holdout"]!;
if (FINAL && DRY) {
  console.error("--final-holdout is entered in the ledger before it scores: it cannot be a dry run");
  process.exit(1);
}
const BURN_IN = [2023];
const TRAIN = [2024, 2025];
const TEST = FINAL ? [2027] : [2026];
const FOLDED = [...new Set([2023, 2024, 2025, 2026, ...TEST])];
const STUDY = "F1: the audit's model fixes (F1a season roll BUG-119, F1b 23 flags BUG-122, each vs v1.4)";
const COMPARISONS = 2;
const FLAGS = 23;
const LIVE_FLAGS = 20;

const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
// F1 compares against v1.4: the live fixture without either fix (v1.5 is v1.4 + `appearanceHistory` 23, Nov 30 2026),
// so the holdout run at season's end scores the same three numbers.
const fixture = JSON.parse(readFileSync(join(process.cwd(), "fixtures/models/nba-v1.json"), "utf8")) as NbaFit;
const { seasonRoll: _roll, appearanceHistory: _flags, ...v14params } = fixture.params;
const live: NbaFit = { ...fixture, version: "nba-daily-v1.4", params: v14params };
const ledger = readLedger();
const bar = zBar(ledger, TEST[0]!, COMPARISONS);
// The final run is on record before season 2027 is read (refused before Apr 20 2027 and a second time).
requireBoxFiles(values.raw!, FOLDED);
const final = FINAL ? openFinalHoldout(ledger, { study: STUDY, comparisons: COMPARISONS, note: "the holdout run: season 2027, scored once" }, { today: pacificToday(), save: saveLedger() }) : undefined;

const t0 = Date.now();
const games = FOLDED.flatMap((s) => parseNbaPlayerBox(parseCsv(readFileSync(join(values.raw!, `player_box_${s}.csv`), "utf8"))));
const days = buildNbaDays(games, ruleset);
prescore(days, ruleset);
console.log(`${games.length} rows, ${days.length} game days (${Date.now() - t0} ms); the bar on ${TEST[0]}: z ${bar.z.toFixed(2)} over ${bar.looks} comparisons`);

if (final) console.log(`the final run on ${TEST[0]} is entered in ${LEDGER_PATH}`);
else if (DRY) console.log("--dry-run: nothing entered in the ledger");
else {
  saveLedger()(addLook(ledger, TEST[0]!, { date: pacificToday(), study: STUDY, comparisons: COMPARISONS, note: "pre-registered in docs/NBA-MODEL.md → F1; the audit's code findings BUG-119 (reproduced on 2027 live data) and BUG-122 (arithmetic), never scored on 2024-2026" }));
  console.log(`recorded ${COMPARISONS} comparisons on ${TEST[0]} in ${LEDGER_PATH}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// F1a: v1.4 and v1.4 with the season roll, one pass.
const p: NbaFitParams = live.params;
const shipped = { kind: "fit" as const, method: live.method, useContext: true, useAppearance: true, useReturned: true };
const variants: NbaVariant[] = [
  { name: "V0", kind: "v0" },
  { name: live.version, ...shipped, params: p },
  { name: "F1a season roll", ...shipped, params: { ...p, seasonRoll: true } },
];
const pass = runPass(days, variants, { score: [...TRAIN, ...TEST], detail: true, final });
console.log(`pass, ${variants.length} variants (${Date.now() - t0} ms)`);

const columns = ["v1.4", "F1a"];
const rowsOf = (ss: number[]): BandRow[] => bandRows(pass.details!.filter((d) => ss.includes(d.season))).map((r) => ({ ...r, predicted: [r.predicted[1]!, r.predicted[2]!] }));
const differs = (r: BandRow) => Math.abs(r.predicted[0]! - r.predicted[1]!) > 1e-9;
const slice = (rows: BandRow[]) => {
  if (!rows.length) return { n: 0 };
  const c = bandComparison(rows, 0);
  return {
    n: c.n,
    days: c.days,
    players: c.players,
    columns: columns.map((name, i) => ({ name, bias: c.variants[i]!.bias.mean, biasSe: c.variants[i]!.bias.se, rmse: c.variants[i]!.rmse })),
    mseVsV14: c.mseVsReference[1]!.mean,
    mseVsV14Se: c.mseVsReference[1]!.se,
  };
};
const f1aTable = (ss: number[]) => {
  const rows = rowsOf(ss);
  return { all: slice(rows), changed: slice(rows.filter(differs)), teamGames1to5: slice(rows.filter((r) => (r.teamGame ?? 99) <= 5)) };
};
const f1aTrain = f1aTable(TRAIN);
const f1aTest = f1aTable(TEST);
for (const [label, t] of [["train", f1aTrain], ["test", f1aTest]] as const) {
  console.log(`F1a ${label} band:`);
  for (const [name, s] of Object.entries(t)) {
    if (!("columns" in s) || !s.columns) {
      console.log(`  ${name.padEnd(14)} n=0`);
      continue;
    }
    console.log(`  ${name.padEnd(14)} n=${String(s.n).padStart(6)}  ${s.columns.map((c) => `${c.name} bias ${c.bias >= 0 ? "+" : ""}${c.bias.toFixed(3)}±${c.biasSe.toFixed(3)} rmse ${c.rmse.toFixed(3)}`).join(" | ")}  MSE vs v1.4 ${s.mseVsV14.toFixed(4)} ± ${s.mseVsV14Se.toFixed(4)}`);
  }
}

// League-like lineups on the test season: v1.4 against F1a.
const testDetails: DayDetail[] = pass.details!.filter((d) => TEST.includes(d.season)).map((d) => ({ ...d, players: d.players.map((pl) => ({ ...pl, expected: [pl.expected[1], pl.expected[2]], pPlay: [pl.pPlay[1]!, pl.pPlay[2]!] })) }));
const leagues = Number(values.leagues);
const lineup = leagueLineupStudy(ruleset, testDetails, columns.map((name) => ({ name, kind: "v0" as const })), { leagues });
const lu = lineup.vsFirst[1]!;
console.log(`F1a league-like lineups vs v1.4 (test): ${lu.mean.toFixed(3)} ± ${lu.se.toFixed(3)} (${lineup.rosterDays} roster-days; v1.4 ${lineup.realized[0]!.toFixed(2)}, F1a ${lineup.realized[1]!.toFixed(2)}, oracle ${lineup.oracle.toFixed(2)})`);

// ---------------------------------------------------------------------------------------------------------------------
// F1b: round 5's samples over days that keep 23 flags; v1.4's rule on the last 20 (today) against the same rule on 23.
const days23 = buildNbaDays(games, ruleset, { flags: FLAGS });
prescore(days23, ruleset);
const l20 = (flags: readonly boolean[]) => rosPlayRate(flags.slice(-LIVE_FLAGS), p);
const f23 = (flags: readonly boolean[]) => rosPlayRate(flags, p);

/** The paired gain over every sample (L20's squared error − F23's), clustered by player (CR1), and where the two differ. */
function gainAll(samples: readonly RosReturnSample[]) {
  const rows = samples.map((s) => ({ athlete: s.athlete, d: (l20(s.flags) - s.target) ** 2 - (f23(s.flags) - s.target) ** 2, differ: Math.abs(l20(s.flags) - f23(s.flags)) > 1e-12 }));
  const n = rows.length;
  const gain = rows.reduce((t, r) => t + r.d, 0) / n;
  const byPlayer = new Map<string, number>();
  for (const r of rows) byPlayer.set(r.athlete, (byPlayer.get(r.athlete) ?? 0) + (r.d - gain));
  const g = byPlayer.size;
  let ss = 0;
  for (const v of byPlayer.values()) ss += v * v;
  const se = g > 1 ? Math.sqrt((ss * g) / (g - 1)) / n : NaN;
  const changed = rows.filter((r) => r.differ);
  return { n, players: g, gain, se, z: gain / se, changed: changed.length, changedPlayers: new Set(changed.map((r) => r.athlete)).size };
}

/** Realized and predicted by bucket of games since, on the returned rotation samples (rotation as 23 flags define it). */
function byBucket(samples: readonly RosReturnSample[]) {
  return ROS_RETURN_BUCKETS.map((upper, i) => {
    const lo = i === 0 ? 1 : ROS_RETURN_BUCKETS[i - 1]! + 1;
    const sub = samples.filter((s) => s.rotation && s.since !== undefined && s.since >= lo && s.since <= upper);
    const mean = (f: (s: RosReturnSample) => number) => (sub.length ? sub.reduce((t, s) => t + f(s), 0) / sub.length : NaN);
    return { bucket: ROS_RETURN_BUCKET_LABELS[i]!, n: sub.length, realized: mean((s) => s.target), l20: mean((s) => l20(s.flags)), f23: mean((s) => f23(s.flags)) };
  });
}

const f1b = (ss: number[]) => {
  const samples = rosReturnSamples(days23, ss, 5, 20, final);
  return { samples: samples.length, l20: scoreRosRule(samples, "L20 (v1.4 today)", l20), f23: scoreRosRule(samples, "F23", f23), gain: gainAll(samples), byBucket: byBucket(samples) };
};
const f1bTrain = f1b(TRAIN);
const f1bTest = f1b(TEST);
for (const [label, t] of [["train", f1bTrain], ["test", f1bTest]] as const) {
  console.log(`F1b ${label}: ${t.samples} samples; MSE all L20 ${t.l20.all.mse.toFixed(6)} F23 ${t.f23.all.mse.toFixed(6)}; rotation (23 flags) n ${t.l20.rotation.n} L20 ${t.l20.rotation.mse.toFixed(5)} F23 ${t.f23.rotation.mse.toFixed(5)}`);
  console.log(`  gain ${t.gain.gain.toExponential(3)} ± ${t.gain.se.toExponential(3)} (z ${t.gain.z.toFixed(2)}), differ on ${t.gain.changed} samples of ${t.gain.changedPlayers} players`);
  for (const b of t.byBucket) console.log(`  since ${b.bucket.padEnd(5)} n=${String(b.n).padStart(5)} realized ${b.realized.toFixed(3)} L20 ${b.l20.toFixed(3)} F23 ${b.f23.toFixed(3)}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// The gates (pre-registered).
const a = f1aTest.all as { mseVsV14: number; mseVsV14Se: number };
const zA = -a.mseVsV14 / a.mseVsV14Se;
const g = f1bTest.gain;
const gates = {
  F1a: {
    pass: a.mseVsV14 < 0 && lu.mean >= -lu.se,
    detail: `band MSE vs v1.4 ${a.mseVsV14.toFixed(5)} ± ${a.mseVsV14Se.toFixed(5)} (z ${zA.toFixed(2)}; bar ${bar.z.toFixed(2)}); lineups ${lu.mean.toFixed(3)} ± ${lu.se.toFixed(3)}`,
    clearsBar: zA >= bar.z,
  },
  F1b: {
    pass: g.gain > 0,
    detail: `rest-of-season MSE gain over all samples ${g.gain.toExponential(3)} ± ${g.se.toExponential(3)} (z ${g.z.toFixed(2)}; bar ${bar.z.toFixed(2)}); differ on ${g.changed} of ${g.n}`,
    clearsBar: g.z >= bar.z,
  },
};
for (const [k, x] of Object.entries(gates)) console.log(`  ${k} ${x.pass ? "PASS" : "FAIL"}${x.pass && !x.clearsBar ? " (beats v1.4, not shown to matter: under the bar)" : ""}  ${x.detail}`);

const report = {
  ranAt: new Date().toISOString().slice(0, 10),
  preRegistered: "docs/NBA-MODEL.md → F1",
  liveFit: live.version,
  burnIn: BURN_IN,
  train: TRAIN,
  test: TEST,
  bar,
  f1a: { train: f1aTrain, test: f1aTest, lineup: { leagues, rosterDays: lineup.rosterDays, realized: lineup.realized, oracle: lineup.oracle, vsV14: lu } },
  f1b: { flags: FLAGS, train: f1bTrain, test: f1bTest },
  gates,
};
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, JSON.stringify(report, null, 1));
console.log(`wrote ${values.out} (${Date.now() - t0} ms)`);
