/**
 * GR (docs/GLEAGUE-RATING.md, pre-registered Dec 6 2026): does a rating built on G League production beat age plus
 * draft slot at telling which G League players become NBA rotation players within three seasons?
 *   pnpm backtest:gleague-rating [--gleague fixtures/ingest/nba/gleague-espn-player-seasons.csv]
 *                                [--raw ./data/raw/nba/history] [--drafts fixtures/ingest/nba/drafts-wikipedia.csv]
 *                                [--out docs/backtest/gleague-rating.json] [--record]
 * Without `--record`: the data checks only (rows read, every row left out by rule, samples per season), no outcome read.
 * `--record` is the one scored run (λ by leave-one-season-out on 2018-19…2020-21, both arms refit there, scored once on
 * 2021-22 and 2022-23, the gates) and logs the look in docs/backtest/ledger.json.
 * Inputs: the G League seasons pulled on Kyle's PC (`pnpm gleague:history`), sportsdataverse's ESPN NBA box scores
 * (`player_box_<season>.parquet`, CC BY, gitignored), the real drafts (Wikipedia).
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { GR_STUDY, type GleagueSeason, type MultiplicityLedger, type NbaSeasonLine, buildGrSamples, evaluateGr } from "@fa/backtest";
import { ESPN_TEAM_IDS, parseCsv, parseNbaDraft, parseNbaPlayerBox, parseParquet } from "@fa/ingest";
import { buildDynastySeason } from "@fa/models";
import { requireRuleset } from "@fa/rules";

const { values } = parseArgs({
  options: {
    gleague: { type: "string", default: "fixtures/ingest/nba/gleague-espn-player-seasons.csv" },
    raw: { type: "string", default: "./data/raw/nba/history" },
    drafts: { type: "string", default: "fixtures/ingest/nba/drafts-wikipedia.csv" },
    out: { type: "string", default: "docs/backtest/gleague-rating.json" },
    record: { type: "boolean", default: false },
  },
});
const LEDGER = "docs/backtest/ledger.json";
const FIRST_NBA = 2003;
const LAST_NBA = Math.max(...GR_STUDY.test) + GR_STUDY.window;
const t0 = Date.now();
const inputs: Record<string, string> = {};
const read = (file: string) => {
  const buf = readFileSync(file);
  inputs[file] = createHash("sha256").update(buf).digest("hex");
  return buf;
};
const num = (v: string | undefined) => (v === undefined || v === "" ? 0 : Number(v));

const gleague: GleagueSeason[] = parseCsv(read(values.gleague!).toString("utf8")).map((r) => ({
  season: num(r.season_year),
  athleteId: r.espn_athlete_id ?? "",
  name: r.name ?? "",
  dateOfBirth: r.date_of_birth || undefined,
  games: num(r.games),
  min: num(r.minutes),
  pts: num(r.pts),
  reb: num(r.reb),
  ast: num(r.ast),
  stl: num(r.stl),
  blk: num(r.blk),
  tov: num(r.tov),
  fga: num(r.fga),
  fta: num(r.fta),
}));

const ruleset = requireRuleset(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/ruleset.v1.json"), "utf8")));
const nba = new Map<number, Map<string, NbaSeasonLine>>();
for (let s = FIRST_NBA; s <= LAST_NBA; s++) {
  const rows = (await parseParquet(read(join(values.raw!, `player_box_${s}.parquet`)))).filter((r) => ESPN_TEAM_IDS[Number(r.team_id)] !== undefined);
  const games = parseNbaPlayerBox(rows);
  const points = buildDynastySeason(s, games, ruleset).lines;
  const lines = new Map<string, NbaSeasonLine>();
  for (const g of games) {
    if (g.seasonType !== 2 || !((g.stats.min ?? 0) > 0)) continue;
    const l = lines.get(g.athleteId) ?? { games: 0, min: 0, points: points.get(g.athleteId)?.points ?? 0 };
    l.games++;
    l.min += g.stats.min ?? 0;
    lines.set(g.athleteId, l);
  }
  nba.set(s, lines);
}
const picks = parseNbaDraft(parseCsv(read(values.drafts!).toString("utf8")));

const { samples, counts } = buildGrSamples(gleague, nba, picks);
const perSeason = Object.fromEntries([...GR_STUDY.build, ...GR_STUDY.test].map((s) => [s, samples.filter((x) => x.season === s).length]));
const rowsPerSeason = Object.fromEntries([...new Set(gleague.map((r) => r.season))].sort().map((s) => [s, gleague.filter((r) => r.season === s).length]));
const idsInNba = new Set([...nba.values()].flatMap((m) => [...m.keys()]));
const everInNba = new Set(samples.filter((s) => idsInNba.has(s.athleteId)).map((s) => s.athleteId)).size;
console.log(`G League rows per season ${JSON.stringify(rowsPerSeason)}; NBA seasons ${FIRST_NBA}-${LAST_NBA}; drafts ${picks.length} picks (${Date.now() - t0} ms)`);
console.log(`sample: ${JSON.stringify(counts)}; per season ${JSON.stringify(perSeason)}; sampled players with any NBA box-score row (id join check) ${everInNba}`);

if (!values.record) {
  console.log("data checks only: pass --record for the one scored run");
  process.exit(0);
}

const result = evaluateGr(samples);
const f = (x: number) => x.toFixed(4);
console.log(`λ = ${result.lambda} (CV ${result.cv.map((c) => `${c.lambda}:${f(c.logLoss)}`).join(" ")})`);
console.log(`test n ${result.test.n}, hits ${result.test.hits}: log loss B ${f(result.test.B.logLoss)} R ${f(result.test.R.logLoss)} (SE ${f(result.test.se)}); AUC B ${f(result.test.B.auc)} R ${f(result.test.R.auc)}; top ${GR_STUDY.topK} hits ${result.test.topK.map((t) => `${t.season}: B ${t.B} R ${t.R}`).join(", ")}`);
console.log(`gates G1 ${result.gates.G1} G2 ${result.gates.G2} G3 ${result.gates.G3}: R ${result.pass ? "PASSES" : "FAILS"}`);

const report = {
  study: "docs/GLEAGUE-RATING.md → GR",
  ranAt: new Date().toISOString(),
  data: { rowsPerSeason, nbaSeasons: [FIRST_NBA, LAST_NBA], counts, perSeason, inputs },
  rules: GR_STUDY,
  result,
};
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, `${JSON.stringify(report, null, 2)}\n`);
const ledger = JSON.parse(readFileSync(LEDGER, "utf8")) as MultiplicityLedger;
ledger.dynasty!.looks.push({
  date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()),
  study: `GR: the G League rating (R: age, draft slot and G League production, against B: age and draft slot; test seasons ${GR_STUDY.test.join(", ")})`,
  comparisons: 1,
  suggestedBySeason: false,
  note: "first look at these seasons; build seasons 2018-19 to 2020-21 because ESPN's G League starts there (set before any data was read)",
});
writeFileSync(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`);
console.log(`report -> ${values.out}; 1 comparison logged in ${LEDGER} (${Date.now() - t0} ms)`);
