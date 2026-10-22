/**
 * Grade an NBA trade for the Hawks on rest-of-season values (nothing is sent; every trade is Kyle's own move on WordPress).
 *   pnpm hawks:trade --give <fantrax ids, comma-separated> --get <ids> --their <getTeamRosterInfo capture of their team>
 *                    [--roster fixtures/hawks/fantrax/team-roster-2026-10-21.json] [--date YYYY-MM-DD] [--season 2027]
 * Their capture: the same getTeamRosterInfo JSON saved from Fantrax with their team displayed (docs/fantrax-survey.md).
 * Ids are Fantrax scorer ids (leagues/hawks/espn-ids.json lists the Hawks'); the printout shows every id first.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type FantraxRoster, parseRosterInfo } from "@fa/connector-fantrax";
import { SOURCES, easternDay, fetchBytes, fetchText, latestNbaDepth, latestNbaInjuries, type NbaPlayerGame, parseCsv, parseNbaDepthCharts, parseNbaInjuries, parseNbaPlayerBox, parseNbaRosters, parseNbaSchedule, parseParquet } from "@fa/ingest";
import type { NbaFit } from "@fa/models";
import { DEPTH_RANK_MINUTES, type NbaIdCrosswalk, type RosPlayerInput, gradeNbaTrade, nbaAppearances, nbaRestOfSeason, resolveNbaIds } from "@fa/planner";
import { requireRuleset } from "@fa/rules";

function arg(name: string, fallback = ""): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}
const root = process.cwd();
const cacheDir = join(root, "data/raw/nba");
const DAY = 24 * 3_600_000;

function loadCapture(path: string): FantraxRoster {
  const captured = JSON.parse(readFileSync(join(root, path), "utf8")) as { responses?: Array<{ data: unknown }> };
  return parseRosterInfo(captured.responses ? captured.responses[0]!.data : captured);
}

async function main(): Promise<void> {
  const season = Number(arg("season", "2027"));
  const date = arg("date", easternDay(new Date()));
  const give = arg("give").split(",").filter(Boolean);
  const get = arg("get").split(",").filter(Boolean);
  const theirPath = arg("their");
  if (!theirPath) throw new Error("--their <capture> is required (their getTeamRosterInfo JSON)");
  const ruleset = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hawks/ruleset.v1.json"), "utf8")));
  const fit = JSON.parse(readFileSync(join(root, "fixtures/models/nba-v1.json"), "utf8")) as NbaFit;
  const aliases = JSON.parse(readFileSync(join(root, "leagues/hawks/name-aliases.json"), "utf8")).aliases as Record<string, string>;
  const crosswalk = JSON.parse(readFileSync(join(root, "leagues/hawks/espn-ids.json"), "utf8")) as NbaIdCrosswalk;
  const mine = loadCapture(arg("roster", "fixtures/hawks/fantrax/team-roster-2026-10-21.json"));
  const theirs = loadCapture(theirPath);

  const text = async (key: keyof typeof SOURCES, s: number, maxAgeMs = DAY) => (await fetchText(SOURCES[key].url({ season: s }), { cacheDir, cacheName: `${key === "sdvNbaPlayerBox" ? "player_box" : key === "sdvNbaSchedule" ? "nba_schedule" : "rosters"}_${s}.csv`, maxAgeMs })).text;
  const schedule = parseNbaSchedule(parseCsv(await text("sdvNbaSchedule", season)));
  const rosters = parseNbaRosters(parseCsv(await text("sdvNbaRosters", season)));
  const box = [...parseNbaPlayerBox(parseCsv(await text("sdvNbaPlayerBox", season - 1, 30 * DAY))), ...parseNbaPlayerBox(parseCsv(await text("sdvNbaPlayerBox", season, 6 * 3_600_000)))];
  const history = new Map<string, NbaPlayerGame[]>();
  for (const g of box) (history.get(g.athleteId) ?? history.set(g.athleteId, []).get(g.athleteId)!).push(g);
  for (const list of history.values()) list.sort((a, b) => a.gameDate.localeCompare(b.gameDate));
  const injuries = latestNbaInjuries(parseNbaInjuries(await parseParquet((await fetchBytes(SOURCES.sdvNbaInjuries.url({ season }))).bytes)));
  const depth = latestNbaDepth(parseNbaDepthCharts(await parseParquet((await fetchBytes(SOURCES.sdvNbaDepthCharts.url({ season }))).bytes)));

  const inputs = (r: FantraxRoster): RosPlayerInput[] => {
    const resolved = resolveNbaIds(r.players.map((p) => ({ id: p.scorerId, name: p.name })), rosters, { crosswalk, aliases });
    return r.players
      .filter((p) => p.status !== "minors")
      .map((p) => {
        const m = resolved.get(p.scorerId)!;
        const espn = m.athleteId ? rosters.find((x) => x.athleteId === m.athleteId) : undefined;
        const rank = m.athleteId ? depth.byAthlete.get(m.athleteId)?.rank : undefined;
        return { id: p.scorerId, name: p.name, team: espn?.team, position: p.positions[0] ?? "G", history: m.athleteId ? history.get(m.athleteId) ?? [] : [], injury: m.athleteId ? injuries.byAthlete.get(m.athleteId) : undefined, onIl: p.status === "ir", appearances: m.athleteId ? nbaAppearances(history.get(m.athleteId) ?? [], espn?.team, schedule, date) : undefined, priorMinutes: rank !== undefined ? DEPTH_RANK_MINUTES[rank] ?? 2 : undefined };
      });
  };
  const myRos = nbaRestOfSeason({ ruleset, fit, schedule, date, players: inputs(mine) });
  const theirRos = nbaRestOfSeason({ ruleset, fit, schedule, date, players: inputs(theirs) });
  const show = (title: string, rows: typeof myRos) => {
    console.log(`\n${title}`);
    for (const r of rows) console.log(`  ${r.id.padEnd(6)} ${r.name.padEnd(22)} ROS ${String(r.ros).padStart(7)}  next 7d ${String(r.horizon).padStart(5)}  ${r.note}`);
  };
  show(`Hawks (${mine.teamId}), ${date}, ${fit.version}:`, myRos);
  show(`Their team (${theirs.teamId}):`, theirRos);
  if (!give.length && !get.length) {
    console.log("\nNo --give / --get: values only.");
    return;
  }
  const g = gradeNbaTrade({ roster: myRos, gives: give }, { roster: theirRos, gives: get });
  const r1 = (x: number) => (x >= 0 ? "+" : "") + (Math.round(x * 10) / 10).toFixed(1);
  console.log(`\nGive ${give.join(", ")} (ROS ${g.giveRos.toFixed(1)}) for ${get.join(", ")} (ROS ${g.getRos.toFixed(1)})`);
  console.log(`  me:   ${g.my.before.toFixed(1)} → ${g.my.after.toFixed(1)} (${r1(g.my.delta)}; next 7 days ${r1(g.my.horizonDelta)})`);
  console.log(`  them: ${g.their.before.toFixed(1)} → ${g.their.after.toFixed(1)} (${r1(g.their.delta)}; next 7 days ${r1(g.their.horizonDelta)})`);
  console.log(`  verdict: ${g.verdict.toUpperCase()} — ${g.reasons.join("; ")}`);
  console.log(`  (lineup-weighted: top ${g.weights.starters} by ROS in full, the rest × ${g.weights.benchWeight}; heuristic, docs/NBA-MODEL.md. Cap, contracts, picks and age are not in this number; the CBA is.)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
