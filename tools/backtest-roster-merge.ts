/**
 * pnpm backtest:roster:merge --in docs/backtest/roster-value-2023.json,docs/backtest/roster-value-2024.json,... --out docs/backtest/roster-value.json
 * Combines per-season runs of `pnpm backtest:roster` (each with its `-samples.json`) into the one report the
 * pre-registration describes: the pooled metrics, the per-season table and the ladder gate are recomputed from the
 * raw blocks with the same functions the single run uses, so a merged report equals the single run's.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { type BlockResult, CANDIDATES, type MetricSet, type RosterStudyReport, VALUATIONS, type ValuationName, computeMetrics, describeRosterStudy, evaluateGate, selectCandidate } from "@fa/backtest";

const { values } = parseArgs({ options: { in: { type: "string" }, out: { type: "string", default: "docs/backtest/roster-value.json" }, "bias-rule": { type: "string", default: "pooled" }, against: { type: "string" }, candidates: { type: "string" } } });
if (!values.in) throw new Error("--in <report.json,...> is required");
const parts = values.in.split(",").map((f) => f.trim());
const reports = parts.map((f) => JSON.parse(readFileSync(f, "utf8")) as RosterStudyReport);
const raw = parts.flatMap((f) => JSON.parse(readFileSync(f.replace(/\.json$/, "-samples.json"), "utf8")) as BlockResult[]);
const blocks = raw.sort((a, b) => a.season - b.season || a.W0 - b.W0);
const valuations = VALUATIONS.filter((v) => blocks.length && blocks.every((b) => b.rosters.every((r) => r.pred[v] !== undefined)));
const pooled = computeMetrics(blocks, valuations);
const perSeason: Record<string, MetricSet> = {};
for (const S of [...new Set(blocks.map((b) => b.season))].sort()) perSeason[String(S)] = computeMetrics(blocks.filter((b) => b.season === S), valuations);
const biasRule = values["bias-rule"] === "per-season" ? "per-season" : values["bias-rule"] === "none" ? "none" : "pooled";
const against = (VALUATIONS as readonly string[]).includes(values.against ?? "") ? (values.against as ValuationName) : undefined;
const first = reports[0]!;
const listed = values.candidates?.split(",").map((v) => v.trim()).filter((v): v is ValuationName => (VALUATIONS as readonly string[]).includes(v));
const candidates = listed?.length ? listed : first.options.candidates ?? CANDIDATES;
const gate = evaluateGate(pooled, perSeason, valuations, biasRule, against ? { against, candidates } : undefined);
const notes = [...new Set(reports.flatMap((r) => r.notes))];
const out: RosterStudyReport = {
  options: { ...first.options, testSeasons: Object.keys(perSeason).map(Number), biasRule, ...(against ? { against, candidates } : {}) },
  fitVersions: Object.assign({}, ...reports.map((r) => r.fitVersions)),
  hazardPresent: reports.every((r) => r.hazardPresent),
  valuations,
  blocks: blocks.map(({ rosters, swaps, marginals, depth, m6, ...rest }) => ({ ...rest, samples: { rosters: rosters.length, swaps: swaps.length, marginals: marginals.length, depth: depth.length, m6: m6.length } })),
  pooled,
  perSeason,
  gate,
  ...(against ? { selected: selectCandidate(gate, pooled, candidates) } : {}),
  timing: { seconds: reports.reduce((t, r) => t + r.timing.seconds, 0), oneValuation200Ms: first.timing.oneValuation200Ms },
  notes: [...notes, `Merged from ${parts.length} per-season runs by tools/backtest-roster-merge.ts.`],
};
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, `${JSON.stringify(out, null, 1)}\n`);
writeFileSync(values.out!.replace(/\.json$/, "-samples.json"), JSON.stringify(blocks));
console.log(describeRosterStudy(out));
console.log(`\nwrote ${values.out}`);
