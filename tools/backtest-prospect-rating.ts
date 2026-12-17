/**
 * The prospect rating (docs/PROSPECT-RATING.md, pre-registered Dec 7 2026): the rookie draft board's part 2.
 *   pnpm backtest:prospect [--mbb ./data/raw/mbb] [--nba ./data/raw/nba/history] [--drafts fixtures/ingest/nba/drafts-wikipedia.csv]
 *                          [--out docs/backtest/prospect-rating.json] [--record]
 * The files: sportsdataverse's `espn_mens_college_basketball_player_boxscores/player_box_<2009…2026>.parquet` into
 * `--mbb` and `espn_nba_player_boxscores/player_box_<2010…2026>.parquet` into `--nba` (CC BY; `SOURCES.sdvMbbPlayerBox`,
 * `SOURCES.sdvNbaPlayerBoxParquet`; from a cloud session with `NODE_USE_ENV_PROXY=1`, or curl).
 * Without `--record`: the data checks only (counts; no outcome level read). `--record` is the one scored run of both
 * studies: it logs the look in the ledger before anything is scored, and is refused once the ledger has it.
 * `--preview <season> --write-fit <file>` refits W; over the shipped fit it needs `--force` and a `--fit-version`
 * above the live one (audit H-21).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { type CollegeSeason, type MultiplicityLedger, PROSPECT_STUDY, buildSampleA, buildSampleB, collegeSeasons, evaluateA, evaluateB, PROSPECT_FEATURES, fitArmW, guardHoldout, numberSeasons, prospectFeatures } from "@fa/backtest";
import { ESPN_TEAM_IDS, parseCsv, parseNbaDraft, parseNbaPlayerBox, parseParquet } from "@fa/ingest";
import { type DynastySeason, type ProspectModel, buildDynastySeason } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { readFixture } from "./lib/fit-guard";
import { prospectFitRefusal, prospectRecordRefusal } from "./lib/prospect-guard";

const { values } = parseArgs({
  options: {
    mbb: { type: "string", default: "./data/raw/mbb" },
    nba: { type: "string", default: "./data/raw/nba/history" },
    drafts: { type: "string", default: "fixtures/ingest/nba/drafts-wikipedia.csv" },
    out: { type: "string", default: "docs/backtest/prospect-rating.json" },
    record: { type: "boolean", default: false },
    /** After a pass: W refit on every season 2009-2022, scored on this college season's file (e.g. 2027 = 2026-27). */
    preview: { type: "string" },
    /** With --preview: write W (refit on every study season) to this fixture, e.g. fixtures/models/prospect-rating-v1.json. */
    "write-fit": { type: "string" },
    /** With --write-fit over an existing fit: required, with --fit-version above the live one (audit H-21). */
    force: { type: "boolean", default: false },
    "fit-version": { type: "string", default: "prospect-rating-v1" },
  },
});
const COLLEGE = [2009, 2026] as const;
const NBA = [2010, 2026] as const;
const LEDGER = "docs/backtest/ledger.json";
guardHoldout(Array.from({ length: NBA[1] - NBA[0] + 1 }, (_, i) => NBA[0] + i));
// Refused before any file is read (audit H-21): a second scored run, and a write over the shipped fit.
if (values.record) {
  const refusal = prospectRecordRefusal((JSON.parse(readFileSync(LEDGER, "utf8")) as MultiplicityLedger).dynasty?.looks ?? []);
  if (refusal) {
    console.error(`${refusal} Nothing was run.`);
    process.exit(1);
  }
}
if (values["write-fit"]) {
  if (!values.preview) {
    console.error("--write-fit goes with --preview <season>; nothing was run");
    process.exit(1);
  }
  const recorded = readFixture<{ b?: { passes?: boolean } }>(values.out!);
  const refusal = prospectFitRefusal({ out: values["write-fit"], exists: existsSync(values["write-fit"]), force: values.force!, version: values["fit-version"]!, liveVersion: readFixture<{ version?: string }>(values["write-fit"])?.version, studyBPassed: recorded?.b?.passes });
  if (refusal) {
    console.error(`${refusal}; nothing was run and ${values["write-fit"]} is unchanged`);
    process.exit(1);
  }
}
const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const t0 = Date.now();
const inputs: Record<string, string> = {};
const read = (file: string) => {
  const buf = readFileSync(file);
  inputs[file] = createHash("sha256").update(buf).digest("hex");
  return buf;
};
// The columns collegeSeasons reads: "game_id", "season_type", "athlete_id", "athlete_display_name", "team_id", "minutes", "points", "rebounds", "assists", "steals", "blocks", "turnovers", "field_goals_attempted", "three_point_field_goals_attempted", "free_throws_attempted", "did_not_play", "team_score", "opponent_team_score".

const college = new Map<number, CollegeSeason[]>();
for (let s = COLLEGE[0]; s <= COLLEGE[1]; s++) {
  college.set(s, collegeSeasons(await parseParquet(read(join(values.mbb!, `player_box_${s}.parquet`))), s));
}
numberSeasons(college);
const nba = new Map<number, DynastySeason>();
for (let s = NBA[0]; s <= NBA[1]; s++) {
  const rows = (await parseParquet(read(join(values.nba!, `player_box_${s}.parquet`)))).filter((r) => ESPN_TEAM_IDS[Number(r.team_id)] !== undefined);
  nba.set(s, buildDynastySeason(s, parseNbaPlayerBox(rows), ruleset));
}
const picks = parseNbaDraft(parseCsv(read(values.drafts!).toString("utf8"))).map((p) => ({ draft: p.draft, overall: p.overall, name: p.name }));
const draftsA = [...PROSPECT_STUDY.a.build, ...PROSPECT_STUDY.a.test];
const seasonsB = [...PROSPECT_STUDY.b.build, ...PROSPECT_STUDY.b.test];
const A = buildSampleA(picks, college, nba, draftsA);
const B = buildSampleB(college, nba, seasonsB);
const collegeCounts = Object.fromEntries([...college].map(([s, list]) => [s, list.length]));
console.log(`read in ${Date.now() - t0} ms; college players a season: ${JSON.stringify(collegeCounts)}`);
console.log(`A (drafts ${draftsA[0]}-${draftsA[draftsA.length - 1]}): ${JSON.stringify(A.counts)}`);
console.log(`B (seasons ${seasonsB[0]}-${seasonsB[seasonsB.length - 1]}): ${JSON.stringify(B.counts)}`);

if (values.preview) {
  // What B would ship: W refit on every season of the study, then this season's players (in season: 6 games or more).
  const season = Number(values.preview);
  const now = collegeSeasons(await parseParquet(read(join(values.mbb!, `player_box_${season}.parquet`))), season);
  const all = new Map(college);
  all.set(season, now);
  numberSeasons(all);
  const W = fitArmW(B.rows);
  const list = now
    .filter((p) => p.games >= 6 && p.min / p.games >= PROSPECT_STUDY.minMpg)
    .map((p) => ({ name: p.name, id: p.athleteId, seasons: p.seasonsSoFar, games: p.games, mpg: Math.round(p.min / p.games), pts40: Math.round((40 * p.pts) / p.min), score: W.predict({ season, name: p.name, collegeId: p.athleteId, x: prospectFeatures(p), outcome: 0 }) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 40);
  console.log(`W refit on seasons ${seasonsB[0]}-${seasonsB[seasonsB.length - 1]} (alpha ${W.alpha}); ${season} watch list, top 40:`);
  for (const [i, p] of list.entries()) console.log(`${i + 1}. ${p.name} (yr ${p.seasons}, ${p.games} g, ${p.mpg} mpg, ${p.pts40} pts/40): ${Math.round(p.score)}`);
  writeFileSync(`data/raw/prospect-preview-${season}.json`, JSON.stringify(list, null, 2));
  if (values["write-fit"]) {
    const model: ProspectModel = {
      version: values["fit-version"]!,
      fittedAt: new Date().toISOString().slice(0, 10),
      features: [...PROSPECT_FEATURES],
      mean: W.st.mean,
      sd: W.st.sd,
      coef: W.coef,
      alpha: W.alpha,
      seasons: [seasonsB[0]!, seasonsB[seasonsB.length - 1]!],
      minGames: PROSPECT_STUDY.minGames,
      minMpg: PROSPECT_STUDY.minMpg,
      notes: ["study B (docs/PROSPECT-RATING.md) passed Dec 6 2026; refit on every college season 2008-09 to 2021-22; the score is expected league points over the next four NBA seasons; Kyle (Dec 6 2026): shown at 15+ games"],
    };
    writeFileSync(values["write-fit"], `${JSON.stringify(model, null, 2)}\n`);
    console.log(`fit -> ${values["write-fit"]}`);
  }
  process.exit(0);
}

if (!values.record) {
  console.log("data checks only: pass --record for the one scored run");
  process.exit(0);
}

// The look goes in the ledger before any outcome is scored (audit H-21): a run that looks bad leaves its trace too.
const ledger = JSON.parse(readFileSync(LEDGER, "utf8")) as MultiplicityLedger;
const again = prospectRecordRefusal(ledger.dynasty?.looks ?? []);
if (again) {
  console.error(`${again} Nothing was scored.`);
  process.exit(1);
}
ledger.dynasty!.looks.push({
  date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()),
  study: `Prospect rating: A (slot + college vs the slot, test drafts ${PROSPECT_STUDY.a.test.join("-")}) and B (the watch list vs a simple read, test college seasons ${PROSPECT_STUDY.b.test.join("-")})`,
  comparisons: PROSPECT_STUDY.comparisons,
  suggestedBySeason: false,
  note: "the first look at college data; NBA outcomes 2019-2026 were used before by the dynasty studies",
});
writeFileSync(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`);
console.log(`${PROSPECT_STUDY.comparisons} comparisons logged in ${LEDGER}, before the scored run`);

const a = evaluateA(A.rows);
const b = evaluateB(B.rows);
const f = (x: number) => x.toFixed(1);
console.log(`A: RMSE S ${f(a.rmse.s)} vs P ${f(a.rmse.p)} (diff ${f(a.rmse.diff)} ± ${f(a.rmse.se)}); Spearman S ${a.spearman.s.toFixed(3)} P ${a.spearman.p.toFixed(3)}; top 10 ${a.top.map((t) => `${t.draft} ${Math.round(t.s)}/${Math.round(t.p)}`).join(", ")}; chosen ${JSON.stringify(a.chosen)}`);
console.log(`A ${a.passes ? "PASSES" : "FAILS"} (A1 ${a.gates.a1}, A2 ${a.gates.a2}, A3 ${a.gates.a3})`);
console.log(`B: RMSE B0 ${f(b.rmse.b0)} vs W ${f(b.rmse.w)} (diff ${f(b.rmse.diff)} ± ${f(b.rmse.se)}); top 30 ${b.top.map((t) => `${t.season} ${Math.round(t.b0)}/${Math.round(t.w)}`).join(", ")}; alpha ${b.alpha}`);
console.log(`B ${b.passes ? "PASSES" : "FAILS"} (B1 ${b.gates.b1}, B2 ${b.gates.b2})`);

const report = { study: "docs/PROSPECT-RATING.md", ranAt: new Date().toISOString(), data: { college: COLLEGE, nba: NBA, collegeCounts, a: A.counts, b: B.counts, inputs }, a, b };
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, `${JSON.stringify(report, null, 2)}\n`);
console.log(`report -> ${values.out} (${Date.now() - t0} ms)`);
