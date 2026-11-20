/**
 * The dynasty study (docs/NBA-DYNASTY.md): the aging curve (B0 / B1 / A1 / A2) and the draft-slot curve (R0 / S1),
 * trained on seasons through 2017 and scored once on 2018-2026, then the shipped forms refit on every season.
 *   pnpm backtest:nba:dynasty [--raw ./data/raw/nba/history] [--out docs/backtest/nba-dynasty.json]
 *                             [--write-fit fixtures/models/nba-dynasty-v1.json --version <above the live>]
 * `--write-fit` builds on the fixture it replaces (study C's aging.start stays) and needs a version above it (BUG-075).
 * Inputs (gitignored, docs/NBA-DYNASTY.md → Sources): player_box_<2003-2026>.parquet, nba_stats_season_<2003-2026>.csv,
 * draft_<2003-2025>.csv.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  DYNASTY_STUDY,
  type DraftPickRow,
  type DynastySample,
  buildDraftSamples,
  buildDynastySamples,
  crossValidateAging,
  evaluateAging,
  evaluateDraft,
  fitAging,
  fitDraft,
  lostSeasonStudy,
  matchSeasonAges,
} from "@fa/backtest";
import { ESPN_TEAM_IDS, parseCsv, parseNbaPlayerBox, parseParquet } from "@fa/ingest";
import { type AgingRule, type DynastyFit, type DynastySeason, buildDynastySeason, projectSeasonAhead } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { buildOnLive, guardFitWrite, readFixture } from "./lib/fit-guard";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba/history" },
    out: { type: "string", default: "docs/backtest/nba-dynasty.json" },
    "write-fit": { type: "string" },
    /** The written fit's version (default nba-dynasty-v1); it must be above the fixture it replaces (audit BUG-075). */
    version: { type: "string", default: "nba-dynasty-v1" },
  },
});
guardFitWrite(values["write-fit"], values.version!);
const raw = values.raw!;
const FIRST = 2003;
const LAST = 2026;
const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const t0 = Date.now();

// Seasons and ages.
const seasons = new Map<number, DynastySeason>();
const ages = new Map<number, Map<string, number>>();
const dataLog: Array<{ season: number; length: number; players: number; ageMatched: number; ageUnmatched: number }> = [];
for (let s = FIRST; s <= LAST; s++) {
  const rows = (await parseParquet(readFileSync(join(raw, `player_box_${s}.parquet`)))).filter((r) => ESPN_TEAM_IDS[Number(r.team_id)] !== undefined);
  const season = buildDynastySeason(s, parseNbaPlayerBox(rows), ruleset);
  seasons.set(s, season);
  const seen = new Set<string>();
  const ageRows = parseCsv(readFileSync(join(raw, `nba_stats_season_${s}.csv`), "utf8"))
    .filter((r) => r.season_type === "regular-season" && r.measure_type === "base" && r.player_id && r.age && !seen.has(r.player_id) && (seen.add(r.player_id), true))
    .map((r) => ({ playerId: r.player_id!, name: r.player_name ?? "", age: Math.round(Number(r.age)) }));
  const m = matchSeasonAges(season, ageRows);
  ages.set(s, m.ages);
  dataLog.push({ season: s, length: season.length, players: season.lines.size, ageMatched: m.ages.size, ageUnmatched: m.unmatched });
}
console.log(`seasons ${FIRST}-${LAST} read (${Date.now() - t0} ms); lengths ${dataLog.map((d) => `${d.season}:${d.length}`).join(" ")}`);

// A. Aging.
const samples = buildDynastySamples(seasons, ages, { firstOrigin: DYNASTY_STUDY.firstOrigin, lastSeason: LAST, maxK: DYNASTY_STUDY.maxK });
const trainKeep = (s: DynastySample, k: number) => s.origin + k <= DYNASTY_STUDY.trainLastOutcome;
const train = samples.filter((s) => s.origin + 1 <= DYNASTY_STUDY.trainLastOutcome);
const test = samples.filter((s) => s.origin >= DYNASTY_STUDY.testFirstOrigin);
console.log(`samples ${samples.length}: train origins ${Math.min(...train.map((s) => s.origin))}-${Math.max(...train.map((s) => s.origin))} (${train.length}), test origins ${Math.min(...test.map((s) => s.origin))}-${Math.max(...test.map((s) => s.origin))} (${test.length})`);
const rules: AgingRule[] = ["B0", "B1", "A1", "A2"];
const trainFits = new Map(rules.map((r) => [r, fitAging(r, train, DYNASTY_STUDY.maxK, trainKeep)]));
const cv = { A1: crossValidateAging("A1", train, DYNASTY_STUDY.trainLastOutcome), A2: crossValidateAging("A2", train, DYNASTY_STUDY.trainLastOutcome) };
const aStar: AgingRule = cv.A2.summary < cv.A1.summary ? "A2" : "A1";
console.log(`CV (train, all pairs): A1 ${cv.A1.summary.toFixed(1)}, A2 ${cv.A2.summary.toFixed(1)} -> A* = ${aStar}`);
const evals = Object.fromEntries(rules.map((r) => [r, evaluateAging(trainFits.get(r)!, test)])) as Record<AgingRule, ReturnType<typeof evaluateAging>>;
for (const r of rules) {
  const e = evals[r];
  console.log(`${r}: slice RMSE ${e.byK.map((x) => x.rmseSlice.toFixed(0)).join("/")} (summary ${e.summarySlice.toFixed(0)}), all ${e.summaryAll.toFixed(0)}; DV rho ${e.dvSpearman.toFixed(3)}; age pairs ${e.agePairs.correct}/${e.agePairs.pairs} = ${e.agePairs.share.toFixed(3)}`);
}
const beats = (a: AgingRule, b: AgingRule) => evals[a].summarySlice < evals[b].summarySlice && evals[a].dvSpearman > evals[b].dvSpearman;
let agingRule: AgingRule;
const agingWhy: string[] = [];
if (beats(aStar, "B0") && beats(aStar, "B1") && evals[aStar].agePairs.share >= evals.B1.agePairs.share) {
  agingRule = aStar;
  agingWhy.push(`${aStar} beats B0 and B1 on the slice RMSE summary and the DV Spearman, and is at least B1 on the age pairs`);
} else if (beats("B1", "B0")) {
  agingRule = "B1";
  agingWhy.push(`${aStar} fails the rule; B1 beats B0 on both`);
} else {
  agingRule = "B0";
  agingWhy.push("neither A* nor B1 beats B0 on both");
}
console.log(`aging decision: ${agingRule} (${agingWhy.join("; ")})`);

// A-2. A lost season: train-fitted A2 coefficients, variant chosen on train, kept only if it beats "as is" on test.
const a2Train = trainFits.get("A2")!;
const lostTrain = lostSeasonStudy(seasons, ages, a2Train, { origins: [DYNASTY_STUDY.firstOrigin, 2012], lastOutcome: DYNASTY_STUDY.trainLastOutcome });
const lostTest = lostSeasonStudy(seasons, ages, a2Train, { origins: [DYNASTY_STUDY.testFirstOrigin, 2024], lastOutcome: LAST });
const lostBest = [...lostTrain].sort((a, b) => a.summary - b.summary)[0]!.variant;
const lostTestOf = (v: string) => lostTest.find((x) => x.variant === v)!.summary;
const lostRule = lostBest !== "asIs" && lostTestOf(lostBest) < lostTestOf("asIs") ? lostBest : "asIs";
console.log(`lost season: train ${lostTrain.map((x) => `${x.variant} ${x.summary.toFixed(0)} (n ${x.byK[0]!.n})`).join(", ")}; test ${lostTest.map((x) => `${x.variant} ${x.summary.toFixed(0)} (n ${x.byK[0]!.n})`).join(", ")} -> ${lostRule}`);

// B. Draft slots.
const picks: DraftPickRow[] = [];
for (let d = FIRST; d <= LAST - 1; d++)
  for (const r of parseCsv(readFileSync(join(raw, `draft_${d}.csv`), "utf8"))) {
    const overall = Number(r.overall_pick);
    if (!(overall >= 1 && overall <= 60)) continue;
    picks.push({ draft: d, round: overall <= 30 ? 1 : 2, overall, name: r.athlete_display_name ?? r.athlete_full_name ?? "" });
  }
const draft = buildDraftSamples(picks, seasons, { lastSeason: LAST, maxY: DYNASTY_STUDY.maxK });
const dTrainKeep = (s: { draft: number }, y: number) => s.draft + y <= DYNASTY_STUDY.trainLastOutcome;
const dTrain = draft.samples.filter((s) => s.draft <= DYNASTY_STUDY.draftTrainLast);
const dTest = draft.samples.filter((s) => s.draft >= DYNASTY_STUDY.draftTestFirst);
const draftTrainYears = fitDraft(dTrain, DYNASTY_STUDY.maxK, dTrainKeep);
const draftEval = { R0: evaluateDraft("R0", draftTrainYears, dTest, DYNASTY_STUDY.maxK), S1: evaluateDraft("S1", draftTrainYears, dTest, DYNASTY_STUDY.maxK) };
const draftRule = draftEval.S1.summary < draftEval.R0.summary ? "S1" : "R0";
// Unmatched picks score 0 only when confirmed never to have played; the rest are left out of draft.samples (audit BUG-037).
const draftDropped = picks.length - draft.samples.length;
const draftNeverPlayed = draft.unmatched - draftDropped;
console.log(`draft: ${draft.matched} picks matched, ${draftNeverPlayed} never played (0 every year), ${draftDropped} dropped (a namesake debuted after the draft: ambiguous or a late debut); R0 ${draftEval.R0.byY.map((x) => x.rmse.toFixed(0)).join("/")} (${draftEval.R0.summary.toFixed(0)}), S1 ${draftEval.S1.byY.map((x) => x.rmse.toFixed(0)).join("/")} (${draftEval.S1.summary.toFixed(0)}) -> ${draftRule}`);

// The shipped forms refit on every season.
const allAging = fitAging(agingRule, samples, DYNASTY_STUDY.maxK);
const allDraft = fitDraft(draft.samples, DYNASTY_STUDY.maxK);
// Built on the live fixture (audit BUG-075): blocks this study does not fit (study C's `aging.start`, B1's `draft.round`, B2's `draft.byRank`) are kept.
const liveFit = values["write-fit"] ? readFixture<DynastyFit>(values["write-fit"]) : undefined;
const fit: DynastyFit = buildOnLive<DynastyFit>(liveFit, {
  version: values.version!,
  fittedAt: new Date().toISOString().slice(0, 10),
  window: { seasons: 5, decay: DYNASTY_STUDY.decay },
  aging: { ...allAging, lostSeason: lostRule },
  draft: { rule: draftRule, years: allDraft },
  seasonGames: 82,
  notes: [
    `aging ${agingRule}: ${agingWhy.join("; ")}`,
    `lost season ${lostRule}: train ${lostTrain.map((x) => `${x.variant} ${x.summary.toFixed(1)}`).join(", ")}; test ${lostTest.map((x) => `${x.variant} ${x.summary.toFixed(1)}`).join(", ")}`,
    `draft ${draftRule}: test summary R0 ${draftEval.R0.summary.toFixed(1)}, S1 ${draftEval.S1.summary.toFixed(1)}`,
    `refit on every pair through ${LAST}; the test numbers in docs/backtest/nba-dynasty.json come from the train-only fit`,
    ...(liveFit?.aging.start ? [`aging.start kept from ${liveFit.version} (study C, pnpm backtest:nba:dynasty:start)`] : []),
  ],
}, ["aging", "draft"], ["notes"]); // the live notes stay, this run's after them (audit BUG-140)

// Worked examples: a player at the same level, by age.
const examples = [21, 24, 27, 30, 33].map((age) => {
  const f = { p0: 2000, p1: 1900, p2: 1800, rate: 2100, age };
  return { age, level: 2000, rule: agingRule, ahead: [1, 2, 3, 4, 5].map((k) => Math.round(projectSeasonAhead(fit, f, k))) };
});
console.log(`examples (2000-point player): ${examples.map((e) => `age ${e.age}: ${e.ahead.join("/")}`).join("; ")}`);

const report = {
  study: "docs/NBA-DYNASTY.md",
  ranAt: new Date().toISOString(),
  data: dataLog,
  aging: {
    samples: samples.length,
    train: { origins: [Math.min(...train.map((s) => s.origin)), Math.max(...train.map((s) => s.origin))], samples: train.length, lastOutcome: DYNASTY_STUDY.trainLastOutcome },
    test: { origins: [Math.min(...test.map((s) => s.origin)), Math.max(...test.map((s) => s.origin))], samples: test.length },
    cv: { A1: cv.A1, A2: cv.A2, chosen: aStar },
    evaluations: evals,
    decision: { rule: agingRule, why: agingWhy },
    trainCoefficients: Object.fromEntries([...trainFits].map(([r, a]) => [r, a.horizons])),
    shippedCoefficients: allAging.horizons,
    lostSeason: { train: lostTrain, test: lostTest, chosenOnTrain: lostBest, decision: lostRule },
  },
  draft: { picks: picks.length, matched: draft.matched, unmatched: draft.unmatched, neverPlayed: draftNeverPlayed, dropped: draftDropped, train: { drafts: [FIRST, DYNASTY_STUDY.draftTrainLast] }, test: { drafts: [DYNASTY_STUDY.draftTestFirst, LAST - 1] }, evaluations: draftEval, decision: draftRule, trainYears: draftTrainYears, shippedYears: allDraft },
  examples,
};
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, `${JSON.stringify(report, null, 2)}\n`);
console.log(`report -> ${values.out} (${Date.now() - t0} ms)`);
if (values["write-fit"]) {
  writeFileSync(values["write-fit"], `${JSON.stringify(fit, null, 2)}\n`);
  console.log(`fit -> ${values["write-fit"]}`);
}
