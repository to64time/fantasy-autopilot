/**
 * Matchup odds for the Hawks' current head-to-head period (nothing is posted).
 *   pnpm hawks:matchup --their <getTeamRosterInfo capture of the opponent> [--date YYYY-MM-DD] [--days 2]
 *                      [--standings fixtures/hawks/fantrax/standings-2026-10-21.json]
 *                      [--roster fixtures/hawks/fantrax/team-roster-2026-10-21.json] [--season 2027] [--draws 10000]
 * With --standings (a getStandings capture) the window is the rest of Fantrax's matchup period from --date; --days is
 * the fallback (today + tomorrow by default).
 * Both lineups are set on expectation each day; points are drawn from each player's own spread (docs/NBA-MODEL.md).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type FantraxRoster, matchupPeriodFor, parseMatchupPeriods, parseRosterInfo } from "@fa/connector-fantrax";
import { SOURCES, easternDay, fetchBytes, fetchText, latestNbaDepth, latestNbaInjuries, type NbaPlayerGame, parseCsv, parseNbaDepthCharts, parseNbaInjuries, parseNbaPlayerBox, parseNbaRosters, parseNbaSchedule, parseParquet } from "@fa/ingest";
import type { NbaFit } from "@fa/models";
import { AVAILABILITY_FACTOR, DEPTH_RANK_MINUTES, type MatchupPlayer, type NbaIdCrosswalk, matchupOdds, nbaAppearances, nbaPointsSd, resolveNbaIds } from "@fa/planner";
import { appearanceRate, projectNba } from "@fa/models";
import { requireRuleset } from "@fa/rules";

function arg(name: string, fallback = ""): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}
const root = process.cwd();
const cacheDir = join(root, "data/raw/nba");
const DAY = 24 * 3_600_000;
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

function loadCapture(path: string): FantraxRoster {
  const captured = JSON.parse(readFileSync(join(root, path), "utf8")) as { responses?: Array<{ data: unknown }> };
  return parseRosterInfo(captured.responses ? captured.responses[0]!.data : captured);
}

async function main(): Promise<void> {
  const season = Number(arg("season", "2027"));
  const date = arg("date", easternDay(new Date()));
  const days = Number(arg("days", "2"));
  const theirPath = arg("their");
  if (!theirPath) throw new Error("--their <capture> is required (the opponent's getTeamRosterInfo JSON)");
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

  const players = (r: FantraxRoster): MatchupPlayer[] => {
    const resolved = resolveNbaIds(r.players.map((p) => ({ id: p.scorerId, name: p.name })), rosters, { crosswalk, aliases });
    return r.players
      .filter((p) => p.status !== "minors")
      .map((p) => {
        const m = resolved.get(p.scorerId)!;
        const espn = m.athleteId ? rosters.find((x) => x.athleteId === m.athleteId) : undefined;
        const hist = m.athleteId ? history.get(m.athleteId) ?? [] : [];
        const position = p.positions[0] ?? "G";
        const proj = projectNba({ ruleset, position, history: hist, fit });
        const rank = m.athleteId ? depth.byAthlete.get(m.athleteId)?.rank : undefined;
        const perGame = proj?.expected ?? (rank !== undefined ? (DEPTH_RANK_MINUTES[rank] ?? 2) * fit.params.league.pointsPerMinute : 0);
        const status = m.athleteId ? injuries.byAthlete.get(m.athleteId)?.fantasyStatus : undefined;
        const appearances = m.athleteId ? nbaAppearances(hist, espn?.team, schedule, date) : [];
        const pPlay = status ? AVAILABILITY_FACTOR[status] ?? 0.5 : appearances.length ? appearanceRate(appearances, fit.params) : 1;
        const spread = nbaPointsSd(hist, ruleset, position);
        const sd = spread && proj ? (spread.sd / Math.max(spread.mean, 1)) * proj.expected : undefined;
        return { id: p.scorerId, name: p.name, positions: p.positions, team: espn?.team, perGame, pPlay, sd, onIr: p.status === "ir" };
      });
  };
  let dates = Array.from({ length: days }, (_, i) => addDays(date, i));
  let span = `${dates.join(" + ")} (period boundaries not read; --days ${days})`;
  const standingsPath = arg("standings");
  if (standingsPath) {
    const captured = JSON.parse(readFileSync(join(root, standingsPath), "utf8")) as { responses?: Array<{ data: unknown }> };
    const period = matchupPeriodFor(parseMatchupPeriods(captured.responses ? captured.responses[0]!.data : captured, season - 1), date);
    if (!period) throw new Error(`no Fantrax matchup period covers ${date} in ${standingsPath}`);
    dates = period.dates.filter((d) => d >= date);
    const played = period.dates.length - dates.length;
    span = `period ${period.period} ${dates.join(" + ")}${played ? ` (${played} day${played === 1 ? "" : "s"} already played, not counted)` : ""}`;
  }
  const odds = matchupOdds({ ruleset, schedule, dates, me: players(mine), them: players(theirs), draws: Number(arg("draws", "10000")) });
  console.log(`Hawks (${mine.teamId}) vs ${theirs.teamId}, ${span}, ${fit.version}: P(win) ${(100 * odds.pWin).toFixed(0)}%`);
  for (const [label, s] of [["Hawks", odds.me], ["Them", odds.them]] as const) {
    console.log(`\n${label}: expected ${s.expected.toFixed(1)} (p10 ${s.p10.toFixed(0)}, p90 ${s.p90.toFixed(0)})`);
    for (const d of s.days) console.log(`  ${d.date}: ${d.starters.map((x) => `${x.name} ${x.expected.toFixed(1)}`).join(", ") || "no games"}`);
  }
  console.log(`\n${odds.draws} draws, seed ${odds.seed}; both lineups set on expectation; spreads from each player's own games (docs/NBA-MODEL.md). Nothing was posted.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
