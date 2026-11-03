/**
 * Study C (docs/NBA-DYNASTY.md → C, pre-registered Oct 28 2026): does a player's start to the current season (his
 * team's first N games) move his later seasons beyond the aging curve A2? Trained on pairs through 2017, C* chosen on
 * train by cross-validation, scored once on origins 2018-2024, shipped per checkpoint where it beats A2 on both metrics.
 *   pnpm backtest:nba:dynasty:start [--raw ./data/raw/nba/history] [--out docs/backtest/nba-dynasty-start.json]
 *                                   [--write-fit fixtures/models/nba-dynasty-v1.json --version <above the live>]
 * Inputs as the dynasty study's (player_box_<2003-2026>.parquet, nba_stats_season_<2003-2026>.csv).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { DYNASTY_STUDY, START_STUDY, type StartEvaluation, type StartSample, a2Predictor, buildDynastySamples, buildStartSamples, crossValidateStart, evaluateStart, fitAging, fitStart, matchSeasonAges, startPredictor, startShips } from "@fa/backtest";
import { ESPN_TEAM_IDS, parseCsv, parseNbaPlayerBox, parseParquet } from "@fa/ingest";
import { type AgingHorizon, type DynastyFit, type DynastySeason, type StartRule, buildDynastySeason, seasonStartLines, startFeatures } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { guardFitWrite } from "./lib/fit-guard";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba/history" },
    out: { type: "string", default: "docs/backtest/nba-dynasty-start.json" },
    "write-fit": { type: "string" },
    /** The written fit's version (default nba-dynasty-v1.1); it must be above the fixture it replaces (audit BUG-075). */
    version: { type: "string", default: "nba-dynasty-v1.1" },
  },
});
guardFitWrite(values["write-fit"], values.version!);
const raw = values.raw!;
const FIRST = 2003;
const LAST = 2026;
const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const t0 = Date.now();

// Seasons, ages and each season's start at every checkpoint (the raw rows are dropped season by season: memory).
const seasons = new Map<number, DynastySeason>();
const ages = new Map<number, Map<string, number>>();
const starts = new Map<number, Map<number, ReturnType<typeof seasonStartLines>>>();
for (let s = FIRST; s <= LAST; s++) {
  const rows = (await parseParquet(readFileSync(join(raw, `player_box_${s}.parquet`)))).filter((r) => ESPN_TEAM_IDS[Number(r.team_id)] !== undefined);
  const games = parseNbaPlayerBox(rows);
  seasons.set(s, buildDynastySeason(s, games, ruleset));
  starts.set(s, new Map(START_STUDY.checkpoints.map((n) => [n, seasonStartLines(games, ruleset, n)])));
  const seen = new Set<string>();
  const ageRows = parseCsv(readFileSync(join(raw, `nba_stats_season_${s}.csv`), "utf8"))
    .filter((r) => r.season_type === "regular-season" && r.measure_type === "base" && r.player_id && r.age && !seen.has(r.player_id) && (seen.add(r.player_id), true))
    .map((r) => ({ playerId: r.player_id!, name: r.player_name ?? "", age: Math.round(Number(r.age)) }));
  ages.set(s, matchSeasonAges(seasons.get(s)!, ageRows).ages);
}
console.log(`seasons ${FIRST}-${LAST} read with their starts (${Date.now() - t0} ms)`);

// Samples: A's, with the next season's start at each checkpoint.
const base = buildDynastySamples(seasons, ages, { firstOrigin: DYNASTY_STUDY.firstOrigin, lastSeason: LAST, maxK: START_STUDY.maxK });
const samples = buildStartSamples(base, (season, n) => {
  const lines = starts.get(season)?.get(n);
  return lines ? (id) => startFeatures(lines.players, id, n) : undefined;
});
const keep = (s: StartSample, k: number) => s.origin + k <= START_STUDY.trainLastOutcome;
const train = samples.filter((s) => s.origin + START_STUDY.minK <= START_STUDY.trainLastOutcome);
const test = samples.filter((s) => s.origin >= START_STUDY.testFirstOrigin);
const played = (n: number) => test.filter((s) => s.start[n]!.g >= 1).length;
console.log(`samples ${samples.length} (origins ${Math.min(...samples.map((s) => s.origin))}-${Math.max(...samples.map((s) => s.origin))}): train ${train.length}, test ${test.length}; test players with a game at N=${START_STUDY.checkpoints.join("/")}: ${START_STUDY.checkpoints.map(played).join("/")}`);

// A2 as live, fitted on A's training pairs (origins whose k=1 outcome is in train), ignoring the start.
const trainA2 = fitAging("A2", samples.filter((s) => s.origin + 1 <= START_STUDY.trainLastOutcome), START_STUDY.maxK, (s, k) => s.origin + k <= START_STUDY.trainLastOutcome);
const a2 = a2Predictor(trainA2);

// C* on train only: C1 at its best K, or C2.
const cv: Record<string, ReturnType<typeof crossValidateStart>> = {};
for (const K of START_STUDY.kGrid) cv[`C1:${K}`] = crossValidateStart("C1", K, train);
cv.C2 = crossValidateStart("C2", 0, train);
const bestC1 = START_STUDY.kGrid.reduce((best, K) => (cv[`C1:${K}`]!.summary < cv[`C1:${best}`]!.summary ? K : best), START_STUDY.kGrid[0] as number);
const cStar: { rule: StartRule; K: number } = cv[`C1:${bestC1}`]!.summary < cv.C2!.summary ? { rule: "C1", K: bestC1 } : { rule: "C2", K: 0 };
console.log(`CV (train): ${Object.entries(cv).map(([k, v]) => `${k} ${v.summary.toFixed(0)}`).join(", ")} -> C* = ${cStar.rule}${cStar.rule === "C1" ? ` (K=${cStar.K})` : ""}`);

// Test, once, for A2 and both candidates at every checkpoint.
const fitsFor = (rule: StartRule, K: number) => new Map(START_STUDY.checkpoints.map((n) => [n, fitStart(rule, K, train, n, keep)] as [number, AgingHorizon[]]));
const c1Fits = fitsFor("C1", bestC1);
const c2Fits = fitsFor("C2", 0);
const c1 = startPredictor("C1", bestC1, c1Fits);
const c2 = startPredictor("C2", 0, c2Fits);
const evals = START_STUDY.checkpoints.map((n) => ({ n, A2: evaluateStart(a2, test, n), C1: evaluateStart(c1, test, n), C2: evaluateStart(c2, test, n) }));
const starOf = (e: (typeof evals)[number]) => (cStar.rule === "C1" ? e.C1 : e.C2);
const line = (name: string, e: StartEvaluation) => `${name}: slice RMSE k2-5 ${e.byK.map((x) => x.rmseSlice.toFixed(0)).join("/")} (summary ${e.summarySlice.toFixed(0)}; all ${e.summaryAll.toFixed(0)}), rank rho ${e.dvSpearman.toFixed(3)}, level ${e.byK[0]!.meanPredSlice.toFixed(0)} vs ${e.byK[0]!.meanActualSlice.toFixed(0)} at k=2, lost-season k=2 RMSE ${e.lostSeason.rmseK2.toFixed(0)} (${e.lostSeason.n})`;
const shipped: number[] = [];
for (const e of evals) {
  console.log(`N=${e.n} (${e.A2.players} players): ${line("A2", e.A2)}; ${line("C1", e.C1)}; ${line("C2", e.C2)}`);
  if (startShips(starOf(e), e.A2)) shipped.push(e.n);
}
const gap = (n: number) => {
  const e = evals.find((x) => x.n === n)!;
  return e.A2.summarySlice - starOf(e).summarySlice;
};
const hypotheses = {
  H4: { text: "C* beats A2 on metric 1's summary at N = 20, 41 and 60", holds: [20, 41, 60].every((n) => gap(n) > 0) },
  H5: { text: "the gain grows with N: gap at 60 > at 20 > at 5", holds: gap(60) > gap(20) && gap(20) > gap(5), gaps: Object.fromEntries(START_STUDY.checkpoints.map((n) => [n, Math.round(gap(n))])) },
  H6: { text: "at N = 5 the gain, if any, is under 2% of A2's summary", holds: gap(5) < 0.02 * evals[0]!.A2.summarySlice },
};
console.log(`H4 ${hypotheses.H4.holds}, H5 ${hypotheses.H5.holds} (gaps ${JSON.stringify(hypotheses.H5.gaps)}), H6 ${hypotheses.H6.holds}; ships at N = ${shipped.join(", ") || "none"}`);

// The shipped checkpoints refit on every pair with an observed outcome.
const refit = shipped.map((n) => ({ n, horizons: fitStart(cStar.rule, cStar.K, samples, n) }));
const report = {
  study: "docs/NBA-DYNASTY.md → C",
  ranAt: new Date().toISOString(),
  samples: { total: samples.length, train: train.length, test: test.length, testPlayedAt: Object.fromEntries(START_STUDY.checkpoints.map((n) => [n, played(n)])) },
  cv: { ...Object.fromEntries(Object.entries(cv).map(([k, v]) => [k, { summary: v.summary, byN: v.byN.map((x) => ({ n: x.n, summary: x.summary })) }])), chosen: cStar },
  evaluations: evals,
  hypotheses,
  decision: { rule: cStar.rule, K: cStar.rule === "C1" ? cStar.K : undefined, shippedCheckpoints: shipped, why: START_STUDY.checkpoints.map((n) => { const e = evals.find((x) => x.n === n)!; const c = starOf(e); return `N=${n}: ${startShips(c, e.A2) ? "ships" : "A2 stays"} (summary ${c.summarySlice.toFixed(0)} vs ${e.A2.summarySlice.toFixed(0)}, rho ${c.dvSpearman.toFixed(3)} vs ${e.A2.dvSpearman.toFixed(3)})`; }) },
  trainCoefficients: { C1: Object.fromEntries([...c1Fits]), C2: Object.fromEntries([...c2Fits]) },
  shippedCoefficients: refit,
};
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, `${JSON.stringify(report, null, 2)}\n`);
console.log(`report -> ${values.out} (${Date.now() - t0} ms)`);

if (values["write-fit"]) {
  const fit = JSON.parse(readFileSync(values["write-fit"], "utf8")) as DynastyFit;
  const notes = (fit.notes ?? []).filter((x) => !x.startsWith("start "));
  // Either way the start block changes, so the fit takes the new version (checked above the live one: audit BUG-075).
  fit.version = values.version!;
  if (shipped.length) {
    fit.aging.start = { rule: cStar.rule, ...(cStar.rule === "C1" ? { K: cStar.K } : {}), checkpoints: refit };
    notes.push(`start ${cStar.rule}${cStar.rule === "C1" ? ` K=${cStar.K}` : ""}: ships at N = ${shipped.join(", ")} (beats A2 on the slice summary and the later-seasons rank on test origins ${START_STUDY.testFirstOrigin}-2024); refit on every pair through ${LAST}; study C in docs/NBA-DYNASTY.md`);
  } else {
    delete fit.aging.start;
    notes.push(`start: no checkpoint beat A2 on both metrics (study C, docs/NBA-DYNASTY.md); the current season's games do not move the later seasons`);
  }
  fit.notes = notes;
  fit.fittedAt = new Date().toISOString().slice(0, 10);
  writeFileSync(values["write-fit"], `${JSON.stringify(fit, null, 2)}\n`);
  console.log(`fit -> ${values["write-fit"]} (${shipped.length ? `start at N = ${shipped.join(", ")}` : "no start"})`);
}
