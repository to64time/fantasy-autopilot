/**
 * Study Y1 (docs/NBA-DYNASTY.md → Y1, pre-registered Nov 19 2026): the aging curve's level, on rolling origins.
 *   pnpm backtest:nba:y1 [--raw ./data/raw/nba/history] [--out docs/backtest/nba-y1.json] [--record]
 * Without `--record`: the data checks, the validation table and the candidate it selects, and a reproduction of study
 * A's published test level (the 2017 fit), nothing else of the test origins. `--record` is the one official run: it
 * scores test origins 2018-2025 once, writes the report and adds Y1's comparisons to docs/backtest/ledger.json.
 * Inputs as the dynasty studies' (player_box_<2003-2026>.parquet, nba_stats_season_<2003-2026>.csv); 2027 is never read.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  DYNASTY_STUDY,
  type MultiplicityLedger,
  START_STUDY,
  type Y1Candidate,
  type Y1Comparison,
  type Y1Fit,
  type Y1Path,
  type Y1PathEval,
  Y1_PATHS,
  Y1_STUDY,
  buildDynastySamples,
  buildStartSamples,
  buildY1Samples,
  candidateLabel,
  compareY1,
  eraAvailability,
  evaluateY1,
  fitY1,
  guardHoldout,
  matchSeasonAges,
  pathLabel,
  rosterableSlice,
  validationScore,
  y1Decision,
  y1Rows,
} from "@fa/backtest";
import { ESPN_TEAM_IDS, parseCsv, parseNbaPlayerBox, parseParquet } from "@fa/ingest";
import { type DynastySeason, buildDynastySeason, seasonStartLines, startFeatures } from "@fa/models";
import { requireRuleset } from "@fa/rules";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba/history" },
    out: { type: "string", default: "docs/backtest/nba-y1.json" },
    record: { type: "boolean", default: false },
  },
});
const FIRST = 2003;
const LAST = 2026;
const LEDGER = "docs/backtest/ledger.json";
guardHoldout(Array.from({ length: LAST - FIRST + 1 }, (_, i) => FIRST + i));
const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const t0 = Date.now();
const pct = (x: number) => `${x >= 0 ? "+" : ""}${(100 * x).toFixed(1)}%`;

// Seasons, ages and each season's start at every checkpoint (as study C).
const seasons = new Map<number, DynastySeason>();
const ages = new Map<number, Map<string, number>>();
const starts = new Map<number, Map<number, ReturnType<typeof seasonStartLines>>>();
// The inputs' checksums go in the report: the sportsdataverse release is refreshed in place (study A's own numbers moved
// slightly between the Nov 5 re-run and the Nov 19 download).
const inputs: Record<string, string> = {};
const read = (file: string) => {
  const buf = readFileSync(join(values.raw!, file));
  inputs[file] = createHash("sha256").update(buf).digest("hex");
  return buf;
};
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
const base = buildDynastySamples(seasons, ages, { firstOrigin: DYNASTY_STUDY.firstOrigin, lastSeason: LAST, maxK: Y1_STUDY.maxK });
const samples = buildY1Samples(
  buildStartSamples(base, (season, n) => {
    const lines = starts.get(season)?.get(n);
    return lines ? (id) => startFeatures(lines.players, id, n) : undefined;
  }),
  seasons,
);
const slice = rosterableSlice(samples);
const era = [...seasons].map(([s, x]) => ({ season: s, availability: Number(eraAvailability(x).toFixed(4)) }));
// Data check (no outcome is read): P = A × R for every season line.
let worst = 0;
for (const s of samples) for (let i = 0; i < 3; i++) worst = Math.max(worst, Math.abs(s.avail[i]! * s.rate[i]! - (i === 0 ? s.features.p0 : i === 1 ? s.features.p1 : s.features.p2)));
console.log(`seasons ${FIRST}-${LAST} read (${Date.now() - t0} ms); ${samples.length} samples, origins ${Math.min(...samples.map((s) => s.origin))}-${Math.max(...samples.map((s) => s.origin))}; max |A·R − P| ${worst.toExponential(1)}`);
console.log(`era availability (top 450, rate-weighted): ${era.map((e) => `${e.season} ${e.availability.toFixed(3)}`).join(", ")}`);

// Rolling fits, built when first asked for.
const fits = new Map<number, Y1Fit>();
const fitAt = (t: number) => {
  if (!fits.has(t)) fits.set(t, fitY1(samples, t, slice));
  return fits.get(t)!;
};

// Validation: origins 2012-2016, pairs with outcome ≤ 2017; the candidate with the lowest summed slice summary is Y*.
const V = Y1_STUDY.validation;
const candidates: Y1Candidate[] = [...Y1_STUDY.windows.map((W) => ({ method: "L1" as const, W })), { method: "L2" }, { method: "L3" }];
const valEval = (c: Y1Candidate) => Y1_PATHS.map((p) => evaluateY1(y1Rows(samples, fitAt, V, p, c, slice), p, candidateLabel(c), V.lastOutcome));
const validation = [{ method: "base" } as Y1Candidate, ...candidates].map((c) => ({ candidate: candidateLabel(c), c, evals: valEval(c) }));
for (const v of validation) {
  v.evals.forEach((e) => e.byK.length || console.warn(`validation ${v.candidate} ${pathLabel(e.path)}: no pairs`));
  console.log(`validation ${v.candidate}: score ${validationScore(v.evals).toFixed(0)} | ${v.evals.map((e) => `${pathLabel(e.path)} ${e.summarySlice.toFixed(0)} (${pct(e.windowLevel)})`).join("; ")}`);
}
const ranked = validation.filter((v) => v.c.method !== "base").sort((a, b) => validationScore(a.evals) - validationScore(b.evals));
const star = ranked[0]!.c;
const l1 = ranked.find((v) => v.c.method === "L1")!.c;
console.log(`Y* = ${candidateLabel(star)} (L1's window on validation: W = ${l1.W})`);

// The 2017 fit study A shipped its test numbers from, on the A path only: reproduces the published level (docs/NBA-DYNASTY.md
// → Results: 886 vs 824 at k = 1, 530 vs 480 at k = 5; the audit's +7.6% / +10.8% / +11.9% / +12.7% / +10.3%).
const T = Y1_STUDY.test;
const fixedFit = fitAt(Y1_STUDY.fixedSplitLastOutcome);
const fixedA = evaluateY1(y1Rows(samples, () => fixedFit, T, "A", { method: "base" }, slice), "A", "base, 2017 fit", T.lastOutcome);
console.log(`reproduction, A2 fitted through 2017 on the test slice: ${fixedA.byK.map((x) => `k${x.k} ${x.meanPred.toFixed(0)} vs ${x.meanActual.toFixed(0)} (${pct(x.level)})`).join(", ")}`);

if (!values.record) {
  console.log("validation only: pass --record for the one official run on test origins 2018-2025");
  process.exit(0);
}

// The official run: test origins 2018-2025, each predicted by the fit at its own origin.
const ledger = JSON.parse(readFileSync(LEDGER, "utf8")) as MultiplicityLedger;
const testRows = (p: Y1Path, c: Y1Candidate) => y1Rows(samples, fitAt, T, p, c, slice);
const scored: Y1Candidate[] = [l1, { method: "L2" }, { method: "L3" }];
const comparisons = new Map<string, Y1Comparison[]>(scored.map((c) => [candidateLabel(c), Y1_PATHS.map((p) => compareY1(testRows(p, { method: "base" }), testRows(p, c), p, candidateLabel(c), T.lastOutcome))]));
const fixedEvals: Y1PathEval[] = Y1_PATHS.map((p) => evaluateY1(y1Rows(samples, () => fixedFit, T, p, { method: "base" }, slice), p, "base, 2017 fit", T.lastOutcome));
for (const [name, comps] of comparisons) {
  const d = y1Decision(comps);
  console.log(`\n${name}${name === candidateLabel(star) ? " (Y*)" : ""}: P0 ${d.p0} P1 ${d.p1} G1 ${d.g1} G2 ${d.g2} -> ${d.ships ? "passes" : "fails"}`);
  for (const l of d.lines) console.log(`  ${l}`);
}
const starComps = comparisons.get(candidateLabel(star))!;
const decision = y1Decision(starComps);
const baseEvals = starComps.map((c) => c.base);
const cPaths = baseEvals.filter((e) => e.path !== "A");
const hypotheses = {
  H1: {
    text: "the rolling baseline still runs high: window level above +3% on the A path and on at least three of the five C paths",
    holds: baseEvals[0]!.windowLevel > Y1_STUDY.levelBar && cPaths.filter((e) => e.windowLevel > Y1_STUDY.levelBar).length >= 3,
  },
  H2: { text: "Y* brings every path's window level within ±3%", holds: starComps.every((c) => Math.abs(c.cand.windowLevel) <= Y1_STUDY.levelBar) },
};
console.log(`\nfixed 2017 fit (the audit's measure): ${fixedEvals.map((e) => `${pathLabel(e.path)} ${pct(e.windowLevel)}`).join("; ")}`);
console.log(`H1 ${hypotheses.H1.holds}, H2 ${hypotheses.H2.holds}; Y* = ${candidateLabel(star)} ${decision.ships ? "PASSES" : "FAILS"} (P0 ${decision.p0}, P1 ${decision.p1}, G1 ${decision.g1}, G2 ${decision.g2})`);

const round = (e: Y1PathEval) => ({ ...e, byK: e.byK.map((x) => ({ ...x, meanPred: Math.round(x.meanPred), meanActual: Math.round(x.meanActual), level: Number(x.level.toFixed(4)), rmseSlice: Number(x.rmseSlice.toFixed(1)), rmseAll: Number(x.rmseAll.toFixed(1)) })) });
const report = {
  study: "docs/NBA-DYNASTY.md → Y1",
  ranAt: new Date().toISOString(),
  data: { seasons: [FIRST, LAST], samples: samples.length, era, inputs },
  validation: validation.map((v) => ({ candidate: v.candidate, score: validationScore(v.evals), paths: v.evals.map(round) })),
  selected: { star: candidateLabel(star), l1Window: l1.W },
  test: Object.fromEntries([...comparisons].map(([name, comps]) => [name, { decision: y1Decision(comps), paths: comps.map((c) => ({ path: c.path, base: round(c.base), cand: round(c.cand), summaryDiff: c.summaryDiff, rhoDiff: c.rhoDiff })) }])),
  fixedSplit: fixedEvals.map(round),
  hypotheses,
  decision: { star: candidateLabel(star), ...decision },
};
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, `${JSON.stringify(report, null, 2)}\n`);
ledger.dynasty!.looks.push({
  date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()),
  study: `Y1: the aging curve's level (${scored.map(candidateLabel).join(", ")} against rolling A2 / C2)`,
  comparisons: Y1_STUDY.comparisons,
  suggestedBySeason: true,
  note: "suggested by the audit's look at study A's test slice (F3) and study C's level column",
});
writeFileSync(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`);
console.log(`report -> ${values.out}; ${Y1_STUDY.comparisons} comparisons recorded in ${LEDGER} (${Date.now() - t0} ms)`);
