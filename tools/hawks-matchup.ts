/**
 * Matchup odds for the Hawks' current head-to-head period (nothing is posted).
 *   pnpm hawks:matchup --their <getTeamRosterInfo capture of the opponent> [--date YYYY-MM-DD] [--days 2]
 *                      [--standings fixtures/hawks/fantrax/standings-2026-10-21.json]
 *                      [--roster fixtures/hawks/fantrax/team-roster-2026-10-21.json] [--season 2027] [--draws 10000]
 * With --standings (a getStandings capture) the window is the rest of Fantrax's matchup period from --date; --days is
 * the fallback (today + tomorrow by default).
 * Both lineups are set on expectation each day; points are drawn from each player's own spread (docs/NBA-MODEL.md).
 * The players come from the worker's own builder (apps/worker/src/lib/hawks.ts `matchupPlayers`, the plan's matchup
 * odds): the newest-wins injury report against the capture's Fantrax tags, the same projection and spread, and the
 * worker's seed (audit BUG-077: this tool had its own copy, reading ESPN's daily file alone).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type FantraxRoster, matchupPeriodFor, parseMatchupPeriods, parseRosterInfo } from "@fa/connector-fantrax";
import { easternDay } from "@fa/ingest";
import type { NbaFit } from "@fa/models";
import { type NbaIdCrosswalk, matchupOdds } from "@fa/planner";
import { requireRuleset } from "@fa/rules";
import { loadHawksSources, matchupPlayers } from "../apps/worker/src/lib/hawks";

function arg(name: string, fallback = ""): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}
const root = process.cwd();
process.env.DATA_RAW_DIR ??= join(root, "data/raw/nba");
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
  const sources = await loadHawksSources(season);
  sources.ruleset = ruleset;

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
  const opts = { crosswalk, aliases };
  // The worker's seed (apps/worker/src/lib/hawks.ts `hawksMatchup`), so the same day gives the same draws.
  const odds = matchupOdds({ ruleset, schedule: sources.schedule, dates, me: matchupPlayers(mine, sources, fit, date, opts), them: matchupPlayers(theirs, sources, fit, date, opts), draws: Number(arg("draws", "10000")), seed: Number(date.replace(/-/g, "")) });
  console.log(`Hawks (${mine.teamId}) vs ${theirs.teamId}, ${span}, ${fit.version}: P(win) ${(100 * odds.pWin).toFixed(0)}%`);
  for (const [label, s] of [["Hawks", odds.me], ["Them", odds.them]] as const) {
    console.log(`\n${label}: expected ${s.expected.toFixed(1)} (p10 ${s.p10.toFixed(0)}, p90 ${s.p90.toFixed(0)})`);
    for (const d of s.days) console.log(`  ${d.date}: ${d.starters.map((x) => `${x.name} ${x.expected.toFixed(1)}`).join(", ") || "no games"}`);
  }
  console.log(`\n${odds.draws} draws, seed ${odds.seed}; both lineups set on expectation; spreads from each player's own games (docs/NBA-MODEL.md); injuries: ESPN's daily file against Fantrax's tags, newest wins (the live list needs the cloud browser). Nothing was posted.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
