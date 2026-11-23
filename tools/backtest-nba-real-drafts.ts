/**
 * RD (docs/NBA-DYNASTY.md → RD, pre-registered Nov 22 2026): the draft-slot values on the real picks.
 *   pnpm backtest:nba:real-drafts [--raw ./data/raw/nba/history] [--drafts fixtures/ingest/nba/drafts-wikipedia.csv]
 *                                 [--rosters fixtures/hawks/league/lineup-sixth-2026-11-04.json]
 *                                 [--out docs/backtest/nba-real-drafts.json] [--record]
 *                                 [--write-fit fixtures/models/nba-dynasty-v1.json --version nba-dynasty-v1.6]
 * Without `--record`: the data checks only (ESPN's order reproduces the live v1.5 fit; both pick sets' counts), no
 * draft's outcome level read. `--record` is the one scored run (arms E and W on the real picks, the gates, what W would
 * ship) and logs the look in the ledger. `--write-fit` (only after a pass and Kyle's OK) rebuilds `draft.years` and
 * `draft.round` from the real picks with F*'s weights through 2026, on the live fixture, under a version above it.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { type DraftPickRow, type MultiplicityLedger, RD_STUDY, type SixthRoster, buildDraftSamples, evaluateRd, fitDraftWeighted, guardHoldout, rdDecision, roundSpreadWeighted, schemeLabel } from "@fa/backtest";
import { ESPN_TEAM_IDS, parseCsv, parseNbaDraft, parseNbaPlayerBox, parseParquet } from "@fa/ingest";
import { type DynastyFit, type DynastySeason, buildDynastySeason, draftSlotValue } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { buildOnLive, guardFitWrite, readFixture } from "./lib/fit-guard";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba/history" },
    drafts: { type: "string", default: "fixtures/ingest/nba/drafts-wikipedia.csv" },
    rosters: { type: "string", default: "fixtures/hawks/league/lineup-sixth-2026-11-04.json" },
    fit: { type: "string", default: "fixtures/models/nba-dynasty-v1.json" },
    out: { type: "string", default: "docs/backtest/nba-real-drafts.json" },
    record: { type: "boolean", default: false },
    "write-fit": { type: "string" },
    version: { type: "string", default: "nba-dynasty-v1.6" },
  },
});
guardFitWrite(values["write-fit"], values.version!);
const FIRST = 2003;
const LAST = RD_STUDY.lastSeason;
const LEDGER = "docs/backtest/ledger.json";
guardHoldout(Array.from({ length: LAST - FIRST + 1 }, (_, i) => FIRST + i));
const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const t0 = Date.now();
const pct = (x: number) => `${x >= 0 ? "+" : ""}${(100 * x).toFixed(1)}%`;
const inputs: Record<string, string> = {};
const read = (file: string) => {
  const buf = readFileSync(file);
  inputs[file] = createHash("sha256").update(buf).digest("hex");
  return buf;
};

const seasons = new Map<number, DynastySeason>();
for (let s = FIRST; s <= LAST; s++) {
  const rows = (await parseParquet(read(join(values.raw!, `player_box_${s}.parquet`)))).filter((r) => ESPN_TEAM_IDS[Number(r.team_id)] !== undefined);
  seasons.set(s, buildDynastySeason(s, parseNbaPlayerBox(rows), ruleset));
}
// Arm E's input, exactly as Y1-F read it (the round by overall pick ≤ 30).
const espnPicks: DraftPickRow[] = [];
for (let d = FIRST; d <= LAST - 1; d++)
  for (const r of parseCsv(read(join(values.raw!, `draft_${d}.csv`)).toString("utf8"))) {
    const overall = Number(r.overall_pick);
    if (!(overall >= 1 && overall <= 60)) continue;
    espnPicks.push({ draft: d, round: overall <= 30 ? 1 : 2, overall, name: r.athlete_display_name ?? r.athlete_full_name ?? "" });
  }
// Arm W's input and the truth: the real picks, with the round the draft put them in (ESPN's spellings applied).
const realPicks: DraftPickRow[] = parseNbaDraft(parseCsv(read(values.drafts!).toString("utf8"))).filter((p) => p.draft >= FIRST && p.draft <= LAST - 1);
const E = buildDraftSamples(espnPicks, seasons, { lastSeason: LAST, maxY: 5 });
const W = buildDraftSamples(realPicks, seasons, { lastSeason: LAST, maxY: 5 });
const rosterFile = JSON.parse(readFileSync(values.rosters!, "utf8")) as { snapshot: string; teams: SixthRoster[] };
const rosters = rosterFile.teams;
const counts = (b: typeof E, picks: number) => ({ picks, matched: b.matched, neverPlayed: b.neverPlayed, leftOut: b.dropped, samples: b.samples.length });
const data = { espn: counts(E, espnPicks.length), real: counts(W, realPicks.length) };
console.log(`seasons ${FIRST}-${LAST}, drafts ${FIRST}-${LAST - 1} read (${Date.now() - t0} ms); rosters ${rosterFile.snapshot}`);
console.log(`ESPN's order: ${JSON.stringify(data.espn)}; the real picks: ${JSON.stringify(data.real)}`);

// Data check (no outcome level read): arm E's build through the last season reproduces the live fit.
const live = readFixture<DynastyFit>(values.fit!)!;
const eYears = fitDraftWeighted(E.samples, LAST, RD_STUDY.scheme);
const eSpread = roundSpreadWeighted(E.samples, rosters, LAST, RD_STUDY.scheme);
const yearDiff = Math.max(...eYears.flatMap((x, i) => { const l = live.draft.years[i]!; return [Math.abs(x.c - l.c), Math.abs(x.b - l.b), Math.abs(x.lambda - l.lambda), Math.abs(x.round1 - l.round1), Math.abs(x.round2 - l.round2)]; }));
const spreadDiff = Math.max(...eSpread.flatMap((x, i) => { const l = live.draft.round!.years[i]!; return [Math.abs(x.round1 - l.round1), Math.abs(x.round2 - l.round2)]; }));
console.log(`check: arm E through ${LAST} vs the live ${live.version}: draft.years max |diff| ${yearDiff.toExponential(1)}, draft.round max |diff| ${spreadDiff.toExponential(1)}`);

// What W would ship: the real picks' values through the last season, F*'s weights.
const wYears = fitDraftWeighted(W.samples, LAST, RD_STUDY.scheme);
const wSpread = roundSpreadWeighted(W.samples, rosters, LAST, RD_STUDY.scheme);

if (values["write-fit"]) {
  const path = values["write-fit"]!;
  const liveFit = readFixture<DynastyFit>(path)!;
  const next = buildOnLive<DynastyFit>(
    liveFit,
    {
      ...liveFit,
      version: values.version!,
      fittedAt: new Date().toISOString().slice(0, 10),
      draft: { ...liveFit.draft, years: wYears, round: { ...liveFit.draft.round!, years: wSpread } },
      notes: [`draft (RD, docs/NBA-DYNASTY.md): draft.years and draft.round rebuilt from the real picks (Wikipedia, fixtures/ingest/nba/drafts-wikipedia.csv) instead of ESPN's pre-draft order, ${schemeLabel(RD_STUDY.scheme)} through ${LAST}; built on ${liveFit.version}`],
    },
    [],
    ["notes"],
  );
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`fit -> ${path} (${next.version})`);
}

if (!values.record) {
  console.log("data checks only: pass --record for the one scored run");
  process.exit(0);
}

const test = evaluateRd(E.samples, W.samples, rosters, RD_STUDY.testDrafts);
const wide = evaluateRd(E.samples, W.samples, rosters, RD_STUDY.wideDrafts);
const decision = rdDecision(test.e, test.w);
for (const l of decision.lines) console.log(`  ${l}`);
const wideDecision = rdDecision(wide.e, wide.w);
console.log(`  (drafts ${RD_STUDY.wideDrafts.join("-")}, reported) ${wideDecision.lines.join(" | ")}`);
const H1 = { text: "the refit's S1 per-pick summary is below today's on drafts 2020-2025 (the real slot says more than ESPN's order)", holds: test.w.slot.summary < test.e.slot.summary };
console.log(`W ${decision.ships ? "PASSES" : "FAILS"} (G1 ${decision.g1}, G2 ${decision.g2}, G3 ${decision.g3}); H1 ${H1.holds}`);

// Before / after: the spread values by career year, S1 at some slots (career years 1-5), the Hawks' rookies.
const slotFit = (years: DynastyFit["draft"]["years"]) => ({ ...live, draft: { ...live.draft, years } }) as DynastyFit;
const slots = [1, 2, 5, 9, 12, 15, 23, 30, 45, 60];
const slotTable = (years: DynastyFit["draft"]["years"]) => Object.fromEntries(slots.map((n) => [n, [1, 2, 3, 4, 5].map((y) => Math.round(draftSlotValue(slotFit(years), n, y)))]));
const hawks = [
  { name: "Darryn Peterson", draft: 2026, overall: 2 },
  { name: "Zuby Ejiofor", draft: 2026, overall: 23 },
  { name: "Noa Essengue", draft: 2025, overall: 12 },
].map((p) => {
  const along = (years: DynastyFit["draft"]["years"]) => [0, 1, 2, 3].map((i) => Math.round(draftSlotValue(slotFit(years), p.overall, 2027 + 1 + i - p.draft)));
  return { ...p, today: along(live.draft.years), refit: along(wYears) };
});
console.log(`refit spread R1 ${wSpread.map((x) => x.round1.toFixed(0)).join("/")} (live ${live.draft.round!.years.map((x) => x.round1.toFixed(0)).join("/")}), R2 ${wSpread.map((x) => x.round2.toFixed(0)).join("/")} (live ${live.draft.round!.years.map((x) => x.round2.toFixed(0)).join("/")})`);
for (const h of hawks) console.log(`  ${h.name} (${h.draft} #${h.overall}), 2027-28…2030-31: today ${h.today.join(" / ")}, refit ${h.refit.join(" / ")}`);

const strip = <T extends { slotRows: unknown }>(e: T) => {
  const { slotRows: _, ...rest } = e;
  return rest;
};
const report = {
  study: "docs/NBA-DYNASTY.md → RD",
  ranAt: new Date().toISOString(),
  data: { seasons: [FIRST, LAST], ...data, rosters: rosterFile.snapshot, reproduction: { yearDiff, spreadDiff, live: live.version }, inputs },
  scheme: schemeLabel(RD_STUDY.scheme),
  test: { drafts: RD_STUDY.testDrafts, e: strip(test.e), w: strip(test.w) },
  wide: { drafts: RD_STUDY.wideDrafts, e: strip(wide.e), w: strip(wide.w), decision: wideDecision },
  decision,
  hypotheses: { H1 },
  refit: { spread: wSpread, years: wYears, live: { spread: live.draft.round!.years, years: live.draft.years }, slots: { today: slotTable(live.draft.years), refit: slotTable(wYears) }, hawks },
};
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, `${JSON.stringify(report, null, 2)}\n`);
const ledger = JSON.parse(readFileSync(LEDGER, "utf8")) as MultiplicityLedger;
ledger.dynasty!.looks.push({
  date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()),
  study: `RD: the draft-slot values on the real picks (W, refit on the real picks, against E, today's; test drafts ${RD_STUDY.testDrafts.join("-")})`,
  comparisons: RD_STUDY.comparisons,
  suggestedBySeason: false,
  note: "a data correction (ESPN's draft files are its pre-draft order), not suggested by any outcome; the test drafts were scored before by Y1-P and Y1-F",
});
writeFileSync(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`);
console.log(`report -> ${values.out}; ${RD_STUDY.comparisons} comparison logged in ${LEDGER} (${Date.now() - t0} ms)`);
