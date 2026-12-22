/**
 * Item E's seed (docs/MODEL.md → "E. Yahoo's projection scored live beside ours"): the evidence in hand before
 * the live system logs anything, never counted toward the rule.
 *   pnpm sources:seed --atmfl ../atmfl --nflverse ./data/raw [--weeks 1,2,4,5] [--out docs/backtest/sources-seed.json]
 * ATMFL's data/yahoo/lineups_2026.csv holds Yahoo's projected points for every rostered player (t, w, slot, yid,
 * pts, proj, status): weeks 1, 2 and 4 were scraped after the games (Yahoo keeps the pre-game projection on the
 * played row, but nothing proves the number never moved: provenance `atmfl-retro`), week 5 before kickoff
 * (`atmfl-pretime`). Ours is rebuilt point in time with the live fit: the week's FantasyPros scrape, this season's
 * box scores before the week, last season's, the injury report and the lines. FantasyPros' r2p_pts exists only
 * for week 5 (the committed fixture). The table printed here is what the write-up quotes.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { loadAll } from "@fa/backtest";
import type { ImportedPlayer } from "@fa/connector-manual";
import { type EcrRow, parseCsv, parseWeeklyEcr } from "@fa/ingest";
import { type FantasyPosition, type PlayerRecord, defenseRecord, defenseTeam, normalizePosition } from "@fa/players";
import { type LiveFit, type Plan, type SourceGrade, gradeSources, planWeek, sourceTable, summarizeSourceGrades } from "@fa/planner";

const { values } = parseArgs({
  options: {
    atmfl: { type: "string", default: "../atmfl" },
    nflverse: { type: "string", default: "./data/raw" },
    weeks: { type: "string", default: "1,2,4,5" },
    season: { type: "string", default: "2026" },
    team: { type: "string", default: "6" },
    out: { type: "string", default: "docs/backtest/sources-seed.json" },
  },
});
const season = Number(values.season);
const weeks = values.weeks!.split(",").map(Number);
const myTeam = Number(values.team);
const root = process.cwd();

const data = loadAll(values.nflverse!, [season - 1, season], root);
const { ruleset, index } = data;
const fit = JSON.parse(readFileSync(join(root, "fixtures/models/nfl-v1.json"), "utf8")) as LiveFit;
const thisSeason = data.seasons.get(season)!;
const lastSeason = data.seasons.get(season - 1)!;

// Names for the Yahoo ids the crosswalk does not know (rookies): ATMFL's players_rostered.psv (yid|name).
const names = new Map<string, string>();
for (const line of readFileSync(join(values.atmfl!, "data/yahoo/players_rostered.psv"), "utf8").split("\n")) {
  const [yid, name] = line.split("|");
  if (yid && name) names.set(yid.trim(), name.trim());
}

interface LineupRow { t: number; w: number; slot: string; yid: string; pts?: number; proj?: number; status: string }
const lineups: LineupRow[] = parseCsv(readFileSync(join(values.atmfl!, "data/yahoo/lineups_2026.csv"), "utf8")).map((r) => ({
  t: Number(r.t), w: Number(r.w), slot: r.slot ?? "", yid: r.yid ?? "", pts: r.pts ? Number(r.pts) : undefined, proj: r.proj ? Number(r.proj) : undefined, status: r.status ?? "",
}));

const SLOT_POSITION: Record<string, FantasyPosition | undefined> = { QB: "QB", RB: "RB", WR: "WR", TE: "TE", K: "K", DEF: "DEF" };
const unresolved = new Map<string, string>();
function resolve(r: LineupRow): { player: PlayerRecord; via: string } | undefined {
  if (r.yid.startsWith("DEF:")) {
    const team = defenseTeam(r.yid.slice(4));
    return team ? { player: defenseRecord(team), via: "defense-name" } : undefined;
  }
  const byId = index.byId("yahoo", r.yid);
  if (byId) return { player: byId, via: "yahoo-id" };
  const name = names.get(r.yid);
  if (!name) return undefined;
  const positions: FantasyPosition[] = SLOT_POSITION[r.slot] ? [SLOT_POSITION[r.slot]!] : r.slot === "W/T" ? ["WR", "TE"] : r.slot === "W/R" ? ["WR", "RB"] : ["QB", "RB", "WR", "TE", "K"];
  const hits = positions.map((p) => index.byExactName(name, p)).filter((p): p is PlayerRecord => !!p);
  return hits.length === 1 ? { player: hits[0]!, via: "exact-name" } : undefined;
}

function rostersFor(week: number): Map<number, ImportedPlayer[]> {
  const out = new Map<number, ImportedPlayer[]>();
  for (const r of lineups.filter((x) => x.w === week)) {
    const res = resolve(r);
    if (!res) {
      unresolved.set(r.yid, `${names.get(r.yid) ?? r.yid} (${r.slot}, week ${week})`);
      continue;
    }
    const p = res.player;
    const bye = !!p.team && !thisSeason.teamGames.has(`${season}|${week}|${p.team}`);
    const list = out.get(r.t) ?? [];
    list.push({ id: p.id, name: p.name, positions: [p.position], position: p.position, team: p.team, status: r.status || undefined, slot: r.slot, yahooId: p.yahooId, yahooProjected: r.proj, yahooPoints: r.pts, bye, matchedVia: res.via });
    out.set(r.t, list);
  }
  return out;
}

/** This week's FantasyPros rows: the committed fixture (with r2p_pts) for the week it covers, else the DynastyProcess history. */
const fixture = parseWeeklyEcr(parseCsv(readFileSync(join(root, "fixtures/ingest/fp-weekly-2026-10-10.csv"), "utf8")));
const fixtureWeek = 5;
function ecrFor(week: number): { ecr: EcrRow[]; priorEcr: EcrRow[] } {
  const history = [...(thisSeason.ecr.get(week)?.values() ?? [])];
  const ecr = week === fixtureWeek ? fixture : history;
  const scrape = ecr.reduce((m, r) => (r.scrapeDate > m ? r.scrapeDate : m), "");
  const priorEcr: EcrRow[] = [];
  for (const [w, rows] of thisSeason.ecr) if (w < week) for (const r of rows.values()) if (r.scrapeDate < scrape) priorEcr.push(r);
  return { ecr, priorEcr };
}

const grades: SourceGrade[] = [];
const plans: Record<number, Plan> = {};
for (const week of weeks) {
  const rosters = rostersFor(week);
  const kickoffs = [...thisSeason.teamGames.values()].filter((g) => g.gameId.startsWith(`${season}_${String(week).padStart(2, "0")}`)).flatMap((g) => (g.kickoff ? [g.kickoff.getTime()] : []));
  const firstKick = new Date(Math.min(...kickoffs));
  const lastKick = new Date(Math.max(...kickoffs));
  const now = new Date(firstKick.getTime() - 3_600_000);
  const retro = week !== fixtureWeek;
  // Week 5: ATMFL's scrape and Kyle's saved page are from Saturday Oct 10; the retro weeks were scraped after the games.
  const fetchedAt = retro ? new Date(lastKick.getTime() + 24 * 3_600_000) : new Date("2026-10-10T17:00:00Z");
  const { ecr, priorEcr } = ecrFor(week);
  const plan = planWeek({
    leagueId: "hypeseason", ruleset, fit, index, period: { season, week }, now, rosters, myTeam,
    factsThisSeason: thisSeason.facts, factsLastSeason: lastSeason.facts, ecr, priorEcr, injuries: thisSeason.injuries, teamGames: thisSeason.teamGames,
    draws: 500, rosterImport: { fetchedAt, periodKey: `${season}-w${String(week).padStart(2, "0")}` },
  });
  plans[week] = plan;
  // Only games with a final score are graded (the Monday game of the latest week may not be in the box scores yet).
  const finalTeams = new Set([...thisSeason.teamGames.values()].filter((g) => g.gameId.startsWith(`${season}_${String(week).padStart(2, "0")}`) && g.final).map((g) => g.team as string));
  const grade = gradeSources({ ruleset, plans: [plan], facts: thisSeason.facts, myTeam, expectedTeams: 12, provenance: retro ? "atmfl-retro" : "atmfl-pretime", waiveImportTiming: retro, finalTeams });
  grades.push(grade);
  const rostered = [...rosters.values()].reduce((n, l) => n + l.length, 0);
  console.log(`week ${week}: ${rosters.size} rosters, ${rostered} players (${lineups.filter((x) => x.w === week).length} rows), ${plan.sourceLog!.entries.length} logged, ${grade.scored} scored (${grade.noRunBeforeKickoff} no run before kickoff, ${grade.unfinished} game not final, ${grade.missingFacts} without a box score), FP on ${(100 * grade.fpCoverage).toFixed(0)}%; run ${now.toISOString()}, import ${fetchedAt.toISOString()}`);
}
if (unresolved.size) console.error(`unresolved Yahoo ids (left off the rosters): ${[...unresolved.values()].join("; ")}`);

console.log("\n" + sourceTable(grades));
const f = (x: number | undefined, d = 2) => (x === undefined ? "—" : x.toFixed(d));
console.log("\nPer position (MAE ours / Yahoo / blend, n):");
for (const pos of ["QB", "RB", "WR", "TE", "K", "DEF"] as const) {
  const cells = grades.map((g) => {
    const o = g.byPosition.ours[pos], y = g.byPosition.yahoo[pos], b = g.byPosition.blend[pos];
    return o?.n ? `w${g.week}: ${f(o.mae)} / ${f(y?.mae)} / ${f(b?.mae)} (${o.n})` : `w${g.week}: —`;
  });
  console.log(`  ${pos.padEnd(3)} ${cells.join("  ")}`);
}
console.log("\nBy status (bias ours / Yahoo, n):");
for (const st of ["healthy", "Q", "D", "O"]) {
  const cells = grades.map((g) => {
    const m = g.byStatus[st];
    return m?.ours.n ? `w${g.week}: ${f(m.ours.bias)} / ${f(m.yahoo.bias)} (${m.ours.n})` : `w${g.week}: —`;
  });
  console.log(`  ${st.padEnd(7)} ${cells.join("  ")}`);
}
console.log("\nMy starters / my roster (MAE ours / Yahoo):");
for (const g of grades) console.log(`  w${g.week}: starters ${f(g.splits.myStarters.ours.mae)} / ${f(g.splits.myStarters.yahoo.mae)} (${g.splits.myStarters.ours.n}) · roster ${f(g.splits.myRoster.ours.mae)} / ${f(g.splits.myRoster.yahoo.mae)} (${g.splits.myRoster.ours.n})`);
const summary = summarizeSourceGrades(grades, { includeUncounted: true });
console.log(`\nSeed pooled over ${summary.weeks} weeks (never counted): MAE ours ${f(summary.pooled.ours.mae)} · Yahoo ${f(summary.pooled.yahoo.mae)} (${f(summary.maeVsOurs.yahoo.mean)} [${f(summary.maeVsOurs.yahoo.ci90[0])}, ${f(summary.maeVsOurs.yahoo.ci90[1])}]) · blend ${f(summary.pooled.blend.mae)} (${f(summary.maeVsOurs.blend.mean)} [${f(summary.maeVsOurs.blend.ci90[0])}, ${f(summary.maeVsOurs.blend.ci90[1])}]) · 2:1 ${f(summary.pooled.blend21.mae)}; ρ ours ${f(summary.pooled.ours.spearman)} · Yahoo ${f(summary.pooled.yahoo.spearman)}; bench left ours ${f(summary.regret.ours, 1)} · Yahoo ${f(summary.regret.yahoo, 1)} · blend ${f(summary.regret.blend, 1)} (${f(summary.regretVsOurs.blend.mean)} [${f(summary.regretVsOurs.blend.ci90[0])}, ${f(summary.regretVsOurs.blend.ci90[1])}]); Q bias ours ${f(summary.questionable.ours)} · Yahoo ${f(summary.questionable.yahoo)} (${summary.questionable.n}); FP (week 5, unmapped) MAE vs ours ${f(summary.fantasypros.maeDiff)} · ρ ${f(summary.fantasypros.spearmanDiff)} (${summary.fantasypros.n})`);
console.log(`Gate as the seed would read it (for information only; the seed never counts): ${summary.verdictText}`);

mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, `${JSON.stringify({ generatedAt: new Date().toISOString().slice(0, 10), season, weeks, note: "Seeded from ATMFL's lineups_2026.csv; weeks 1, 2 and 4 were scraped after the games (atmfl-retro), week 5 before kickoff (atmfl-pretime). Never counted toward item E's rule.", grades, summary }, null, 1)}\n`);
console.log(`wrote ${values.out}`);
