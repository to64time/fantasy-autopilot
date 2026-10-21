/**
 * Dry-run the Hawks' daily lineup from local files and the free sources (nothing is posted anywhere).
 *
 *   pnpm hawks:today [--page fixtures/hawks/fods/lineup-2026-10-20.html] [--date YYYY-MM-DD] [--season 2027]
 *
 * Reads the FODS Lineup page (a saved capture; the fixture by default), matches the roster names to ESPN ids,
 * pulls sportsdataverse's schedule, injuries, depth charts, this and last season's box scores (cached in
 * data/raw/nba for a day), builds each player's availability-baseline expectation and prints the best legal
 * lineup with the moves from the page's current one. docs/FODS-CONNECTOR.md → "Next slices".
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseLineupPage, positionTokens } from "@fa/connector-fods";
import {
  SOURCES,
  easternDay,
  fetchBytes,
  fetchText,
  gamesOn,
  latestNbaDepth,
  latestNbaInjuries,
  matchNbaNames,
  type NbaPlayerGame,
  parseCsv,
  parseNbaDepthCharts,
  parseNbaInjuries,
  parseNbaPlayerBox,
  parseNbaRosters,
  parseNbaSchedule,
  parseParquet,
} from "@fa/ingest";
import { type DailyPlayer, dailyExpectation, planDailyLineup } from "@fa/planner";
import { requireRuleset } from "@fa/rules";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const root = process.cwd();
const cacheDir = join(root, "data/raw/nba");
const DAY = 24 * 3_600_000;

async function main(): Promise<void> {
  const season = Number(arg("season", "2027"));
  const date = arg("date", easternDay(new Date()));
  const pagePath = arg("page", "fixtures/hawks/fods/lineup-2026-10-20.html");
  const ruleset = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hawks/ruleset.v1.json"), "utf8")));
  const aliases = JSON.parse(readFileSync(join(root, "leagues/hawks/name-aliases.json"), "utf8")).aliases as Record<string, string>;
  const page = parseLineupPage(readFileSync(join(root, pagePath), "utf8"));
  console.log(`Hawks lineup dry run for ${date} (page shows ${page.date}; ${page.roster.length} players; scoring ${ruleset.status})`);

  const text = async (key: keyof typeof SOURCES, name: string) =>
    (await fetchText(SOURCES[key].url({ season }), { cacheDir, cacheName: name, maxAgeMs: DAY })).text;
  const schedule = parseNbaSchedule(parseCsv(await text("sdvNbaSchedule", `nba_schedule_${season}.csv`)));
  const rosters = parseNbaRosters(parseCsv(await text("sdvNbaRosters", `rosters_${season}.csv`)));
  const boxThis = parseNbaPlayerBox(parseCsv(await text("sdvNbaPlayerBox", `player_box_${season}.csv`)));
  const boxLast = parseNbaPlayerBox(parseCsv((await fetchText(SOURCES.sdvNbaPlayerBox.url({ season: season - 1 }), { cacheDir, cacheName: `player_box_${season - 1}.csv`, maxAgeMs: 30 * DAY })).text));
  const injuries = latestNbaInjuries(parseNbaInjuries(await parseParquet((await fetchBytes(SOURCES.sdvNbaInjuries.url({ season }))).bytes)));
  const depth = latestNbaDepth(parseNbaDepthCharts(await parseParquet((await fetchBytes(SOURCES.sdvNbaDepthCharts.url({ season }))).bytes)));
  console.log(`sources: schedule ${schedule.length} games, rosters ${rosters.length}, box ${boxLast.length}+${boxThis.length} lines, injuries as of ${injuries.asOf}, depth as of ${depth.asOf}`);

  const day = gamesOn(schedule, date, { regularSeasonOnly: true });
  console.log(`${day.games.length} NBA games on ${date}: ${day.games.map((g) => `${g.away}@${g.home}`).join(", ")}`);

  const history = new Map<string, NbaPlayerGame[]>();
  for (const g of [...boxLast, ...boxThis]) {
    const list = history.get(g.athleteId);
    if (list) list.push(g);
    else history.set(g.athleteId, [g]);
  }
  for (const list of history.values()) list.sort((a, b) => a.gameDate.localeCompare(b.gameDate));

  const matches = new Map(matchNbaNames(page.roster.map((p) => p.name), rosters, { aliases }).map((m) => [m.name, m]));
  const players: DailyPlayer[] = [];
  const skipped: string[] = [];
  for (const p of page.roster) {
    if (p.slot === "MINORS") continue;
    const m = matches.get(p.name)!;
    const espn = m.athleteId ? rosters.find((r) => r.athleteId === m.athleteId) : undefined;
    const tipoff = espn?.team ? day.teams.get(espn.team) : undefined;
    const e = dailyExpectation({
      ruleset,
      position: positionTokens(p.position)[0] ?? "G",
      history: m.athleteId ? history.get(m.athleteId) ?? [] : [],
      tipoff,
      injury: m.athleteId ? injuries.byAthlete.get(m.athleteId) : undefined,
      onIl: p.onIl,
      depthRank: m.athleteId ? depth.byAthlete.get(m.athleteId)?.rank : undefined,
    });
    const note = m.via === "unique" ? `${espn?.team ?? "?"}: ${e.note}` : `no ESPN match (${m.via}); treated as no game`;
    if (m.via !== "unique") skipped.push(p.name);
    players.push({ id: p.id, name: p.name, positions: positionTokens(p.position), status: p.onIl ? "IL" : undefined, locked: p.locked, currentSlot: p.slot === "BENCH" ? "BN" : p.slot, expected: e.expected, note, tipoff });
  }
  const plan = planDailyLineup(ruleset, players);
  console.log(`\nbest lineup: ${plan.expected.toFixed(1)} expected (current ${plan.currentExpected.toFixed(1)}); ${plan.moves.length} moves; empty-value slots: ${plan.emptyValueSlots.join(", ") || "none"}`);
  for (const s of plan.starters) console.log(`  ${s.slot.padEnd(4)} ${s.player.name.padEnd(20)} ${String(s.player.expected).padStart(6)}  ${s.player.note}`);
  console.log("bench:");
  for (const p of players.filter((x) => !plan.starters.some((s) => s.player.id === x.id))) console.log(`  ${(p.currentSlot === "IR" ? "IR" : "BN").padEnd(4)} ${p.name.padEnd(20)} ${String(p.expected).padStart(6)}  ${p.note}`);
  if (plan.moves.length) console.log("moves: " + plan.moves.map((m) => `${m.name} ${m.from}→${m.to}`).join("; "));
  if (skipped.length) console.log(`unmatched (not on an ESPN roster): ${skipped.join(", ")}`);
  const errors = plan.violations.filter((v) => v.severity === "error");
  if (errors.length) console.log("VIOLATIONS: " + errors.map((v) => v.message).join("; "));
  const unitHint = players.some((p) => /minutes stand in/.test(p.note)) ? "\nunits are minutes per game until the scoring weights are fitted (pnpm fods:fit-scoring)." : "";
  console.log(unitHint + "\nNothing was posted. The Approve alert and the executor come in the next slice.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
