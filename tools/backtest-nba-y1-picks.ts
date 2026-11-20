/**
 * Y1-P (docs/NBA-DYNASTY.md → Y1-P, pre-registered Nov 19 2026): the picks' level on rolling origins, against Y1's
 * veterans.
 *   pnpm backtest:nba:y1:picks [--raw ./data/raw/nba/history] [--rosters fixtures/hawks/league/lineup-sixth-2026-11-04.json]
 *                              [--out docs/backtest/nba-y1-picks.json] [--record]
 * Without `--record`: the data counts and a reproduction of the shipped pick values (the fit on every draft), nothing of
 * the test drafts' levels. `--record` is the one run: it measures drafts 2015-2025, writes the report and logs the look.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  type DraftPickRow,
  type MultiplicityLedger,
  type PickMeasure,
  type SixthRoster,
  Y1P_STUDY,
  buildDraftSamples,
  guardHoldout,
  knownAt,
  rollingDraftYears,
  roundSpreadValues,
  y1pLevel,
  y1pReading,
  y1pRows,
} from "@fa/backtest";
import { ESPN_TEAM_IDS, parseCsv, parseNbaPlayerBox, parseParquet } from "@fa/ingest";
import { type DynastyFit, type DynastySeason, buildDynastySeason } from "@fa/models";
import { requireRuleset } from "@fa/rules";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba/history" },
    rosters: { type: "string", default: "fixtures/hawks/league/lineup-sixth-2026-11-04.json" },
    out: { type: "string", default: "docs/backtest/nba-y1-picks.json" },
    record: { type: "boolean", default: false },
  },
});
const FIRST = 2003;
const LAST = Y1P_STUDY.lastSeason;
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
const draft = buildDraftSamples(picks, seasons, { lastSeason: LAST, maxY: Y1P_STUDY.maxY });
const rosterFile = JSON.parse(readFileSync(values.rosters!, "utf8")) as { snapshot: string; teams: SixthRoster[] };
const rosters = rosterFile.teams;
console.log(`seasons ${FIRST}-${LAST}, drafts ${FIRST}-${LAST - 1} read (${Date.now() - t0} ms): ${picks.length} picks, ${draft.matched} matched, ${draft.neverPlayed} never played, ${draft.dropped} dropped; ${draft.samples.length} samples; rosters ${rosterFile.snapshot} (${rosters.length})`);

// Reproduction (no test level): the fit on every draft through 2026 against the values Y1-P measured (nba-dynasty-v1.4,
// all drafts with equal weight). From v1.5 on the fixture holds Y1-F's recent-era values, so the check is skipped there.
const live = JSON.parse(readFileSync("fixtures/models/nba-dynasty-v1.json", "utf8")) as DynastyFit;
const spreadAll = roundSpreadValues(knownAt(draft.samples, LAST), rosters);
const s1All = rollingDraftYears(draft.samples, LAST);
if (live.version === "nba-dynasty-v1.4") {
  console.log(`reproduction, spread values (rolling at ${LAST} vs shipped): ${spreadAll.map((x, i) => `y${x.y} R1 ${x.round1.toFixed(0)}/${live.draft.round!.years[i]!.round1.toFixed(0)} R2 ${x.round2.toFixed(0)}/${live.draft.round!.years[i]!.round2.toFixed(0)}`).join("; ")}`);
  console.log(`reproduction, S1 round means (rolling at ${LAST} vs shipped): ${s1All.map((x, i) => `y${x.y} ${x.round1.toFixed(0)}/${live.draft.years[i]!.round1.toFixed(0)}`).join("; ")}`);
} else console.log(`the fixture is ${live.version} (Y1-F's recent-era values): the all-drafts reproduction was checked against nba-dynasty-v1.4 on Nov 19 2026`);

if (!values.record) {
  console.log("data checks only: pass --record for the one run on drafts 2015-2025");
  process.exit(0);
}

const measures: PickMeasure[] = ["spread", "slot", "roundMean"];
const levels = measures.flatMap((m) => {
  const rows = y1pRows(draft.samples, m, rosters);
  return ([1, 2] as const).map((round) => y1pLevel(rows, m, round, rosters));
});
for (const l of levels) console.log(`${l.measure} round ${l.round}: window ${pct(l.windowLevel)} ± ${(100 * l.se).toFixed(1)} | ${l.byY.map((c) => `y${c.y} ${c.pred.toFixed(0)} vs ${c.realized.toFixed(0)} (${pct(c.level)}, ${c.picks})`).join("; ")}`);
const main = levels.find((l) => l.measure === "spread" && l.round === 1)!;
const reading = y1pReading(main);
console.log(`the league's firsts (spread values): ${pct(main.windowLevel)} ± ${(100 * main.se).toFixed(1)}; veterans (Y1) ${pct(Math.min(...Object.values(Y1P_STUDY.veterans)))} to ${pct(Math.max(...Object.values(Y1P_STUDY.veterans)))}; gap ${(100 * reading.gap).toFixed(1)} points -> ${reading.reading}`);

const report = {
  study: "docs/NBA-DYNASTY.md → Y1-P",
  ranAt: new Date().toISOString(),
  data: { seasons: [FIRST, LAST], picks: picks.length, matched: draft.matched, neverPlayed: draft.neverPlayed, dropped: draft.dropped, rosters: rosterFile.snapshot, inputs },
  reproduction: { spread: spreadAll, shippedSpread: live.draft.round!.years, s1: s1All },
  veterans: Y1P_STUDY.veterans,
  levels,
  reading: { measure: "spread, round 1", ...reading },
};
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, `${JSON.stringify(report, null, 2)}\n`);
const ledger = JSON.parse(readFileSync(LEDGER, "utf8")) as MultiplicityLedger;
ledger.dynasty!.looks.push({
  date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()),
  study: "Y1-P: the picks' level (drafts 2015-2025, rolling; descriptive)",
  comparisons: 0,
  note: "a measurement on study B's draft samples, no candidate; it reads Y1's veteran levels",
});
writeFileSync(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`);
console.log(`report -> ${values.out}; look logged in ${LEDGER} (${Date.now() - t0} ms)`);
