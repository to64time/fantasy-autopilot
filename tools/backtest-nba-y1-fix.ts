/**
 * Y1-F (docs/NBA-DYNASTY.md → Y1-F, pre-registered Nov 19 2026): recent-era pick values, chosen on drafts 2015-2019,
 * scored once on drafts 2020-2025.
 *   pnpm backtest:nba:y1:fix [--raw ./data/raw/nba/history] [--rosters fixtures/hawks/league/lineup-sixth-2026-11-04.json]
 *                            [--out docs/backtest/nba-y1-fix.json] [--record]
 *                            [--write-fit fixtures/models/nba-dynasty-v1.json --version nba-dynasty-v1.5]
 * Without `--record`: the data checks (the live scheme reproduces Y1-P's values), the validation table and the scheme it
 * selects, nothing of drafts 2020-2025. `--record` is the one run on the test drafts. `--write-fit` (after the pass and
 * Kyle's OK, Nov 19 2026: "Ship") rebuilds `draft.years` and `draft.round` with F*'s weights on every draft through 2026,
 * on the live fixture (the other blocks kept), under a version above it.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  type DraftPickRow,
  type MultiplicityLedger,
  type PickScheme,
  type SixthRoster,
  Y1F_STUDY,
  buildDraftSamples,
  evaluateY1F,
  fitDraftWeighted,
  guardHoldout,
  knownAt,
  roundSpreadValues,
  roundSpreadWeighted,
  schemeLabel,
  y1fDecision,
  y1fRows,
  y1fScore,
  y1pRows,
} from "@fa/backtest";
import { ESPN_TEAM_IDS, parseCsv, parseNbaPlayerBox, parseParquet } from "@fa/ingest";
import { type DynastyFit, type DynastySeason, buildDynastySeason } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { buildOnLive, guardFitWrite, readFixture } from "./lib/fit-guard";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba/history" },
    rosters: { type: "string", default: "fixtures/hawks/league/lineup-sixth-2026-11-04.json" },
    out: { type: "string", default: "docs/backtest/nba-y1-fix.json" },
    record: { type: "boolean", default: false },
    "write-fit": { type: "string" },
    version: { type: "string", default: "nba-dynasty-v1.5" },
  },
});
guardFitWrite(values["write-fit"], values.version!);
const FIRST = 2003;
const LAST = Y1F_STUDY.lastSeason;
const LEDGER = "docs/backtest/ledger.json";
guardHoldout(Array.from({ length: LAST - FIRST + 1 }, (_, i) => FIRST + i));
const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const t0 = Date.now();
const pct = (x: number) => `${x >= 0 ? "+" : ""}${(100 * x).toFixed(1)}%`;
const inputs: Record<string, string> = {};
const read = (file: string) => {
  const buf = readFileSync(join(values.raw!, file));
  inputs[file] = createHash("sha256").update(buf).digest("hex");
  return buf;
};

const seasons = new Map<number, DynastySeason>();
for (let s = FIRST; s <= LAST; s++) {
  const rows = (await parseParquet(read(`player_box_${s}.parquet`))).filter((r) => ESPN_TEAM_IDS[Number(r.team_id)] !== undefined);
  seasons.set(s, buildDynastySeason(s, parseNbaPlayerBox(rows), ruleset));
}
const picks: DraftPickRow[] = [];
for (let d = FIRST; d <= LAST - 1; d++)
  for (const r of parseCsv(read(`draft_${d}.csv`).toString("utf8"))) {
    const overall = Number(r.overall_pick);
    if (!(overall >= 1 && overall <= 60)) continue;
    picks.push({ draft: d, round: overall <= 30 ? 1 : 2, overall, name: r.athlete_display_name ?? r.athlete_full_name ?? "" });
  }
const samples = buildDraftSamples(picks, seasons, { lastSeason: LAST, maxY: Y1F_STUDY.maxY }).samples;
const rosterFile = JSON.parse(readFileSync(values.rosters!, "utf8")) as { snapshot: string; teams: SixthRoster[] };
const rosters = rosterFile.teams;
console.log(`seasons ${FIRST}-${LAST}, drafts ${FIRST}-${LAST - 1} read (${Date.now() - t0} ms): ${samples.length} samples; rosters ${rosterFile.snapshot}`);

// Data checks (no level of any draft read): the live scheme reproduces the shipped values and Y1-P's predictions.
const live: PickScheme = { kind: "all" };
const spreadLive = roundSpreadWeighted(samples, rosters, LAST, live);
const spreadRef = roundSpreadValues(knownAt(samples, LAST), rosters);
const worstSpread = Math.max(...spreadLive.flatMap((x, i) => [Math.abs(x.round1 - spreadRef[i]!.round1), Math.abs(x.round2 - spreadRef[i]!.round2)]));
const rowsRef = y1pRows(samples, "slot", rosters, { drafts: [2010, 2025], lastSeason: LAST });
const rowsLive = y1fRows(samples, "slot", rosters, live, { drafts: [2010, 2025], lastSeason: LAST });
const worstSlot = Math.max(...rowsLive.map((r, i) => Math.abs(r.pred - rowsRef[i]!.pred)));
console.log(`checks: the live scheme vs the shipped spread values, max |diff| ${worstSpread.toExponential(1)}; vs Y1-P's S1 predictions (${rowsRef.length} rows), max |diff| ${worstSlot.toExponential(1)}`);

// Validation: drafts 2015-2019; the lowest |firsts' level| + |seconds' level| (spread values) is F*.
const V = { drafts: Y1F_STUDY.validationDrafts, lastSeason: LAST };
const schemes: PickScheme[] = [...Y1F_STUDY.windows.map((D) => ({ kind: "window" as const, D })), ...Y1F_STUDY.halfLives.map((h) => ({ kind: "halfLife" as const, h }))];
const validation = [live, ...schemes].map((s) => ({ s, e: evaluateY1F(samples, rosters, s, V) }));
for (const { s, e } of validation)
  console.log(`validation ${schemeLabel(s)}: score ${(100 * y1fScore(e)).toFixed(1)} | spread R1 ${pct(e.spread.round1.windowLevel)} R2 ${pct(e.spread.round2.windowLevel)}; S1 R1 ${pct(e.slot.round1.windowLevel)} R2 ${pct(e.slot.round2.windowLevel)}, summary ${e.slot.summary.toFixed(0)}`);
const star = validation.filter((v) => v.s.kind !== "all").sort((a, b) => y1fScore(a.e) - y1fScore(b.e))[0]!.s;
console.log(`F* = ${schemeLabel(star)}`);

if (values["write-fit"]) {
  // The shipped form: F*'s weights on every draft through the last season; byRank and every other block as they are.
  const path = values["write-fit"]!;
  const liveFit = readFixture<DynastyFit>(path)!;
  const years = fitDraftWeighted(samples, LAST, star);
  const spread = roundSpreadWeighted(samples, rosters, LAST, star);
  const next = buildOnLive<DynastyFit>(
    liveFit,
    {
      ...liveFit,
      version: values.version!,
      fittedAt: new Date().toISOString().slice(0, 10),
      draft: { ...liveFit.draft, years, round: { ...liveFit.draft.round!, years: spread } },
      notes: [
        `draft (Y1-F, docs/NBA-DYNASTY.md; Kyle Nov 19 2026 "Ship"): draft.years and draft.round rebuilt from every draft's outcomes through ${LAST} with weights halving every ${star.kind === "halfLife" ? star.h : "?"} drafts (${schemeLabel(star)}); on drafts 2020-2025 the seconds' spread level went from -37.1% to -10.9%, the firsts' from -1.9% to -3.4%; built on ${liveFit.version}`,
      ],
    },
    [],
    ["notes"],
  );
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`fit -> ${path} (${next.version}): spread R1 ${spread.map((x) => x.round1.toFixed(0)).join("/")}, R2 ${spread.map((x) => x.round2.toFixed(0)).join("/")}; S1 round means R1 ${years.map((x) => x.round1.toFixed(0)).join("/")}, R2 ${years.map((x) => x.round2.toFixed(0)).join("/")}`);
}

if (!values.record) {
  console.log("validation only: pass --record for the one run on drafts 2020-2025");
  process.exit(0);
}

const T = { drafts: Y1F_STUDY.testDrafts, lastSeason: LAST };
const base = evaluateY1F(samples, rosters, live, T);
const cand = evaluateY1F(samples, rosters, star, T);
const decision = y1fDecision(base, cand);
for (const l of decision.lines) console.log(`  ${l}`);
const hypotheses = {
  H1: { text: "the live values still run low on the newest drafts: the seconds' spread level below −20% on drafts 2020-2025", holds: base.spread.round2.windowLevel < -0.2 },
  H2: { text: "F* passes Q1-Q3", holds: decision.ships },
};
// What F* would ship (refit on every draft through 2026), beside the live fixture.
const fixture = JSON.parse(readFileSync("fixtures/models/nba-dynasty-v1.json", "utf8")) as DynastyFit;
const shipSpread = roundSpreadWeighted(samples, rosters, LAST, star);
const shipYears = fitDraftWeighted(samples, LAST, star);
console.log(`F* = ${schemeLabel(star)} ${decision.ships ? "PASSES" : "FAILS"} (Q1 ${decision.q1}, Q2 ${decision.q2}, Q3 ${decision.q3}); H1 ${hypotheses.H1.holds}`);
console.log(`refit through ${LAST}: spread R1 ${shipSpread.map((x) => x.round1.toFixed(0)).join("/")} (live ${fixture.draft.round!.years.map((x) => x.round1.toFixed(0)).join("/")}), R2 ${shipSpread.map((x) => x.round2.toFixed(0)).join("/")} (live ${fixture.draft.round!.years.map((x) => x.round2.toFixed(0)).join("/")})`);

const strip = <T extends { slotRows: unknown }>(e: T) => {
  const { slotRows: _, ...rest } = e;
  return rest;
};
const report = {
  study: "docs/NBA-DYNASTY.md → Y1-F",
  ranAt: new Date().toISOString(),
  data: { seasons: [FIRST, LAST], samples: samples.length, rosters: rosterFile.snapshot, inputs },
  validation: validation.map(({ e }) => ({ score: y1fScore(e), ...strip(e) })),
  selected: schemeLabel(star),
  test: { base: strip(base), cand: strip(cand) },
  decision,
  hypotheses,
  refit: { scheme: schemeLabel(star), spread: shipSpread, years: shipYears, live: { spread: fixture.draft.round!.years, years: fixture.draft.years } },
};
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, `${JSON.stringify(report, null, 2)}\n`);
const ledger = JSON.parse(readFileSync(LEDGER, "utf8")) as MultiplicityLedger;
ledger.dynasty!.looks.push({
  date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()),
  study: `Y1-F: recent-era pick values (${schemeLabel(star)} against all drafts; test drafts 2020-2025)`,
  comparisons: Y1F_STUDY.comparisons,
  suggestedBySeason: true,
  note: "suggested by Y1-P's seconds on drafts 2015-2025, which include the test drafts",
});
writeFileSync(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`);
console.log(`report -> ${values.out}; ${Y1F_STUDY.comparisons} comparison logged in ${LEDGER} (${Date.now() - t0} ms)`);
