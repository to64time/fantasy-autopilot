/**
 * Y1-L (docs/NBA-DYNASTY.md → Y1-L, pre-registered Nov 19 2026): the veterans' level-only correction (the era ratio on
 * the live A2 / C2 curve).
 *   pnpm backtest:nba:y1:level [--raw ./data/raw/nba/history] [--out docs/backtest/nba-y1-level.json] [--record]
 *   pnpm backtest:nba:y1:level --final-holdout     (after Apr 20 2027 only: the binding check on the 2027 diagonal)
 * Without a flag: the era series and the factors at each origin (inputs only, no outcome read). `--record`: the one
 * provisional run on Y1's test origins 2018-2025. `--final-holdout`: entered in the ledger first, then reads season 2027
 * once (`openFinalHoldout`, `guardHoldout`; a second run is refused), scores the diagonal ending in 2027 and gives the
 * keep-or-revert verdict.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  DYNASTY_STUDY,
  type MultiplicityLedger,
  START_STUDY,
  type Y1Comparison,
  type Y1Fit,
  type Y1Path,
  type Y1PathEval,
  Y1L_STUDY,
  Y1_PATHS,
  Y1_STUDY,
  buildDynastySamples,
  buildStartSamples,
  buildY1Samples,
  compareY1,
  diagonalLevel,
  eraAvailability,
  eraFactors,
  eraRows,
  evaluateY1,
  fitY1,
  guardHoldout,
  holdoutVerdict,
  matchSeasonAges,
  openFinalHoldout,
  pathLabel,
  rosterableSlice,
  windowFrom,
  y1Rows,
  y1lDecision,
} from "@fa/backtest";
import { ESPN_TEAM_IDS, parseCsv, parseNbaPlayerBox, parseParquet } from "@fa/ingest";
import { type DynastySeason, buildDynastySeason, seasonStartLines, startFeatures } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { pacificToday, readLedger, saveLedger } from "./lib/ledger";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba/history" },
    out: { type: "string" },
    record: { type: "boolean", default: false },
    "final-holdout": { type: "boolean", default: false },
  },
});
const FINAL = values["final-holdout"]!;
const FIRST = 2003;
const LAST = FINAL ? Y1L_STUDY.holdout.season : Y1_STUDY.test.lastOutcome;
const LEDGER = "docs/backtest/ledger.json";
// The binding check is entered in the ledger's dynasty looks before season 2027 is read: refused before Apr 20 2027 and
// a second time (`openFinalHoldout`; audit BUG-186: it was entered after the run, and could be run again).
const final = FINAL
  ? openFinalHoldout(readLedger(LEDGER), { study: "Y1-L: the binding check on the 2027 diagonal (the holdout season)", comparisons: 1, note: "season 2027, read once" }, { today: pacificToday(), save: saveLedger(LEDGER), section: "dynasty" })
  : undefined;
guardHoldout(Array.from({ length: LAST - FIRST + 1 }, (_, i) => FIRST + i), { final });
const out = values.out ?? (FINAL ? "docs/backtest/nba-y1-level-holdout.json" : "docs/backtest/nba-y1-level.json");
const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const t0 = Date.now();
const pct = (x: number) => `${x >= 0 ? "+" : ""}${(100 * x).toFixed(1)}%`;
const inputs: Record<string, string> = {};
const read = (file: string) => {
  const buf = readFileSync(join(values.raw!, file));
  inputs[file] = createHash("sha256").update(buf).digest("hex");
  return buf;
};

// As Y1: seasons, ages, each season's start at every checkpoint.
const seasons = new Map<number, DynastySeason>();
const ages = new Map<number, Map<string, number>>();
const starts = new Map<number, Map<number, ReturnType<typeof seasonStartLines>>>();
for (let s = FIRST; s <= LAST; s++) {
  const rows = (await parseParquet(read(`player_box_${s}.parquet`))).filter((r) => ESPN_TEAM_IDS[Number(r.team_id)] !== undefined);
  const games = parseNbaPlayerBox(rows);
  seasons.set(s, buildDynastySeason(s, games, ruleset));
  starts.set(s, new Map(START_STUDY.checkpoints.map((n) => [n, seasonStartLines(games, ruleset, n)])));
  const seen = new Set<string>();
  const ageRows = parseCsv(read(`nba_stats_season_${s}.csv`).toString("utf8"))
    .filter((r) => r.season_type === "regular-season" && r.measure_type === "base" && r.player_id && r.age && !seen.has(r.player_id) && (seen.add(r.player_id), true))
    .map((r) => ({ playerId: r.player_id!, name: r.player_name ?? "", age: Math.round(Number(r.age)) }));
  ages.set(s, matchSeasonAges(seasons.get(s)!, ageRows).ages);
}
const samples = buildY1Samples(
  buildStartSamples(buildDynastySamples(seasons, ages, { firstOrigin: DYNASTY_STUDY.firstOrigin, lastSeason: LAST, maxK: Y1_STUDY.maxK }), (season, n) => {
    const lines = starts.get(season)?.get(n);
    return lines ? (id) => startFeatures(lines.players, id, n) : undefined;
  }),
  seasons,
);
const slice = rosterableSlice(samples);
const era = new Map([...seasons].map(([s, x]) => [s, eraAvailability(x)]));
const fits = new Map<number, Y1Fit>();
const fitAt = (t: number) => {
  if (!fits.has(t)) fits.set(t, fitY1(samples, t, slice));
  return fits.get(t)!;
};
const factors = new Map<number, Map<string, number>>();
const factorsAt = (t: number) => {
  if (!factors.has(t)) factors.set(t, eraFactors(samples, t, slice, era));
  return factors.get(t)!;
};
console.log(`seasons ${FIRST}-${LAST} read (${Date.now() - t0} ms); ${samples.length} samples`);

// Inputs only (no outcome read): the factors at each origin, k = 2 on every path; the live origin 2026 in full.
const T = Y1_STUDY.test;
for (let t = T.firstOrigin; t <= 2026; t++) console.log(`factors at ${t} (k=2): ${Y1_PATHS.map((p) => `${p === "A" ? "A2" : `C${p}`} ${factorsAt(t).get(`${p}|2`)!.toFixed(3)}`).join(", ")}`);
const live = factorsAt(2026);
console.log(`live origin 2026, k 2-5: ${Y1_PATHS.map((p) => `${p === "A" ? "A2" : `C${p}`} ${[2, 3, 4, 5].map((k) => live.get(`${p}|${k}`)!.toFixed(3)).join("/")}`).join("; ")}`);

if (FINAL) {
  // The binding check: the diagonal ending in 2027, each pair from the fit and factors at its own origin.
  const H = Y1L_STUDY.holdout;
  const range = { firstOrigin: H.firstOrigin, lastOrigin: H.lastOrigin, lastOutcome: H.season };
  const levels = Y1_PATHS.map((p) => {
    const b = diagonalLevel(y1Rows(samples, fitAt, range, p, { method: "base" }, slice), H.season);
    const c = diagonalLevel(eraRows(samples, fitAt, factorsAt, range, p, slice), H.season);
    return { path: p, base: b.level, cand: c.level, pairs: b.pairs };
  });
  const k1 = { base: diagonalLevel(y1Rows(samples, fitAt, range, "A", { method: "base" }, slice), H.season, 1), cand: diagonalLevel(eraRows(samples, fitAt, factorsAt, range, "A", slice), H.season, 1) };
  const verdict = holdoutVerdict(levels);
  for (const l of levels) console.log(`${pathLabel(l.path)} on the 2027 diagonal (k 2-5, ${l.pairs} pairs): live ${pct(l.base)}, era ratio ${pct(l.cand)}`);
  console.log(`verdict: ${verdict.keep ? "KEEP the era ratio" : "REVERT to the uncorrected curve"} (closer on ${verdict.closer} of 6, within ±5% on ${verdict.within} of 6)`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify({ study: "docs/NBA-DYNASTY.md → Y1-L, the binding check", ranAt: new Date().toISOString(), inputs, levels, k1Origin2026: k1, verdict }, null, 2)}\n`);
  // Its ledger line was entered before season 2027 was read (`openFinalHoldout` above).
  process.exit(0);
}

if (!values.record) {
  console.log("inputs only: pass --record for the one provisional run on origins 2018-2025");
  process.exit(0);
}

// The provisional run: Y1's test origins, each pair from the fit and the factors at its own origin.
const comps: Y1Comparison[] = Y1_PATHS.map((p) => compareY1(y1Rows(samples, fitAt, T, p, { method: "base" }, slice), eraRows(samples, fitAt, factorsAt, T, p, slice), p, "era ratio", T.lastOutcome));
const decision = y1lDecision(comps);
for (const l of decision.lines) console.log(`  ${l}`);
const S = { ...Y1L_STUDY.settled, lastOutcome: T.lastOutcome };
const settled = Y1_PATHS.map((p: Y1Path) => {
  const b: Y1PathEval = evaluateY1(y1Rows(samples, fitAt, S, p, { method: "base" }, slice), p, "base", S.lastOutcome);
  const c: Y1PathEval = evaluateY1(eraRows(samples, fitAt, factorsAt, S, p, slice), p, "era ratio", S.lastOutcome);
  return { path: p, base: windowFrom(b), cand: windowFrom(c) };
});
console.log(`settled era (origins ${S.firstOrigin}-${S.lastOrigin}, reported only): ${settled.map((x) => `${pathLabel(x.path)} ${pct(x.base)} -> ${pct(x.cand)}`).join("; ")}`);
console.log(`the era ratio ${decision.passes ? "PASSES" : "FAILS"} the provisional gates (V1 ${decision.v1}, V2 ${decision.v2}, V3 ${decision.v3})`);
const report = {
  study: "docs/NBA-DYNASTY.md → Y1-L (provisional)",
  ranAt: new Date().toISOString(),
  data: { seasons: [FIRST, LAST], samples: samples.length, era: Object.fromEntries(era), inputs },
  factors: Object.fromEntries([...factors].map(([t, f]) => [t, Object.fromEntries(f)])),
  test: comps.map((c) => ({ path: c.path, levelK2to5: { base: windowFrom(c.base), cand: windowFrom(c.cand) }, base: c.base, cand: c.cand, summaryDiff: c.summaryDiff, rhoDiff: c.rhoDiff })),
  settled,
  decision,
};
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
const ledger = JSON.parse(readFileSync(LEDGER, "utf8")) as MultiplicityLedger;
ledger.dynasty!.looks.push({
  date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()),
  study: "Y1-L: the era ratio on the live curve (provisional, origins 2018-2025)",
  comparisons: Y1L_STUDY.comparisons,
  suggestedBySeason: true,
  note: "suggested by Y1's results on the same origins; the binding check is the 2027 diagonal",
});
writeFileSync(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`);
console.log(`report -> ${out}; 1 comparison logged in ${LEDGER} (${Date.now() - t0} ms)`);
