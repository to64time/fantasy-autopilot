/**
 * The brainstorm study's B1 (docs/BRAINSTORM-STUDY.md, rules fixed Nov 5 2026 before the first run): a pick's value
 * in a lineup, the gain of its mean outcome (P0, live) against the mean of its outcomes' gains (P1), at the round
 * level (every live pick) and the slot level (for B2), on the S1 study's draft samples and the league's 30 rosters.
 *   pnpm backtest:nba:picks [--raw ./data/raw/nba/history] [--rosters fixtures/hawks/league/lineup-sixth-2026-11-04.json]
 *                           [--out docs/backtest/brainstorm-b1.json]
 * Inputs (gitignored, docs/NBA-DYNASTY.md → Sources): player_box_<2003-2026>.parquet, draft_<2003-2025>.csv.
 * `--write-fit <path> --version <above the live>` (Kyle, Nov 5 2026: "one number per round") also writes the dynasty fit
 * with the round's spread values (`draft.round`, from every draft) on top of `--base` (the live fixture); refused
 * unless the version is above the fixture at `<path>` (audit BUG-075).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { DYNASTY_STUDY, type DraftPickRow, PICKS_STUDY, type SixthRoster, buildDraftSamples, evaluateDraft, fitDraft, picksStudy, rosterCheck, roundSpreadValues } from "@fa/backtest";
import { ESPN_TEAM_IDS, parseCsv, parseNbaPlayerBox, parseParquet } from "@fa/ingest";
import { type DynastyFit, type DynastySeason, buildDynastySeason } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { guardFitWrite, readFixture } from "./lib/fit-guard";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba/history" },
    rosters: { type: "string", default: "fixtures/hawks/league/lineup-sixth-2026-11-04.json" },
    out: { type: "string", default: "docs/backtest/brainstorm-b1.json" },
    "write-fit": { type: "string" },
    version: { type: "string" },
    base: { type: "string", default: "fixtures/models/nba-dynasty-v1.json" },
  },
});
if (values["write-fit"] && !values.version) {
  console.error("--write-fit needs --version (above the fixture it replaces)");
  process.exit(1);
}
guardFitWrite(values["write-fit"], values.version ?? "");
const raw = values.raw!;
const FIRST = 2003;
const LAST = 2026;
const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const t0 = Date.now();

const seasons = new Map<number, DynastySeason>();
for (let s = FIRST; s <= LAST; s++) {
  const rows = (await parseParquet(readFileSync(join(raw, `player_box_${s}.parquet`)))).filter((r) => ESPN_TEAM_IDS[Number(r.team_id)] !== undefined);
  seasons.set(s, buildDynastySeason(s, parseNbaPlayerBox(rows), ruleset));
}
console.log(`seasons ${FIRST}-${LAST} read (${Date.now() - t0} ms)`);

const picks: DraftPickRow[] = [];
for (let d = FIRST; d <= LAST - 1; d++)
  for (const r of parseCsv(readFileSync(join(raw, `draft_${d}.csv`), "utf8"))) {
    const overall = Number(r.overall_pick);
    if (!(overall >= 1 && overall <= 60)) continue;
    picks.push({ draft: d, round: overall <= 30 ? 1 : 2, overall, name: r.athlete_display_name ?? r.athlete_full_name ?? "" });
  }
const draft = buildDraftSamples(picks, seasons, { lastSeason: LAST, maxY: DYNASTY_STUDY.maxK });
const keep = (s: { draft: number }, y: number) => s.draft + y <= DYNASTY_STUDY.trainLastOutcome;
const train = draft.samples.filter((s) => s.draft <= DYNASTY_STUDY.draftTrainLast);
const test = draft.samples.filter((s) => s.draft >= DYNASTY_STUDY.draftTestFirst);
const years = fitDraft(train, DYNASTY_STUDY.maxK, keep);
// The S1 study reproduced first (docs/NBA-DYNASTY.md → the Nov 5 re-run: R0 2293, S1 2116).
const s1 = { R0: evaluateDraft("R0", years, test, DYNASTY_STUDY.maxK).summary, S1: evaluateDraft("S1", years, test, DYNASTY_STUDY.maxK).summary };
console.log(`S1 study reproduced: R0 ${s1.R0.toFixed(0)}, S1 ${s1.S1.toFixed(0)}; picks ${picks.length}, samples ${draft.samples.length} (train ${train.length}, test ${test.length})`);

const rosterFile = JSON.parse(readFileSync(values.rosters!, "utf8")) as { snapshot: string; seasons: number[]; teams: SixthRoster[] };
const result = picksStudy({ train, test, years, rosters: rosterFile.teams });
for (const lvl of ["round", "slot"] as const) {
  const r = result[lvl];
  console.log(`B1-${lvl}: summary P0 ${r.summary.P0.toFixed(1)}, P1 ${r.summary.P1.toFixed(1)}; diff P1−P0 ${r.bootstrap.diff.mean.toFixed(1)} [${r.bootstrap.diff.lo.toFixed(1)}, ${r.bootstrap.diff.hi.toFixed(1)}] -> ${r.decision}`);
  console.log(`  by y: ${r.byY.map((x) => `y${x.y} n${x.picks} RMSE ${x.rmse.P0.toFixed(0)}/${x.rmse.P1.toFixed(0)} bias ${x.bias.P0.toFixed(0)}/${x.bias.P1.toFixed(0)}`).join("; ")}`);
  console.log(`  by band: ${r.byBand.map((b) => `${b.band} bias ${b.bias.P0.toFixed(0)}/${b.bias.P1.toFixed(0)} RMSE ${b.rmse.P0.toFixed(0)}/${b.rmse.P1.toFixed(0)}`).join("; ")}`);
}

// B1-roster (docs/BRAINSTORM-STUDY.md): the exact value per roster against v1.2's one number, on B1's test pairs.
const roster = rosterCheck({ train, test, rosters: rosterFile.teams });
console.log(`B1-roster: summary one number ${roster.summary.oneNumber.toFixed(1)}, per roster ${roster.summary.perRoster.toFixed(1)}; per roster − one number ${roster.bootstrap.diff.mean.toFixed(1)} [${roster.bootstrap.diff.lo.toFixed(1)}, ${roster.bootstrap.diff.hi.toFixed(1)}] -> ${roster.decision}`);
console.log(`  by y: ${roster.byY.map((b) => `y${b.y} ${b.rmse.oneNumber.toFixed(0)}/${b.rmse.perRoster.toFixed(0)}`).join("; ")}`);
const report = {
  study: "docs/BRAINSTORM-STUDY.md → B1",
  ranAt: new Date().toISOString(),
  rules: PICKS_STUDY,
  rosters: { file: values.rosters, snapshot: rosterFile.snapshot, seasons: rosterFile.seasons, teams: rosterFile.teams.length },
  s1Reproduced: s1,
  draft: { picks: picks.length, samples: draft.samples.length, matched: draft.matched, neverPlayed: draft.neverPlayed, dropped: draft.dropped },
  trainYears: years,
  result,
  rosterCheck: roster,
};
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, `${JSON.stringify(report, null, 2)}\n`);
console.log(`report -> ${values.out} (${Date.now() - t0} ms)`);

if (values["write-fit"]) {
  const base = readFixture<DynastyFit>(values.base!);
  if (!base) {
    console.error(`no base fit at ${values.base}`);
    process.exit(1);
  }
  const years = roundSpreadValues(draft.samples, rosterFile.teams);
  const fit: DynastyFit = {
    ...base,
    version: values.version!,
    fittedAt: new Date().toISOString().slice(0, 10),
    draft: { ...base.draft, round: { rule: "spread", years, rosters: rosterFile.snapshot } },
    notes: [...(base.notes ?? []), `draft.round (B1, docs/BRAINSTORM-STUDY.md; Kyle Nov 5 2026 "one number per round"): a pick whose slot is unknown is worth the value whose lineup gain on the median league roster (${rosterFile.snapshot}) equals its round's mean outcome gain, every draft 2003-${LAST - 1}; built on ${base.version}`],
  };
  console.log(`round spread values: ${years.map((x) => `y${x.y} R1 ${x.round1.toFixed(0)} R2 ${x.round2.toFixed(0)} (sixth ${x.sixth})`).join("; ")}`);
  writeFileSync(values["write-fit"], `${JSON.stringify(fit, null, 2)}\n`);
  console.log(`fit -> ${values["write-fit"]} (${fit.version}, on ${base.version})`);
}
