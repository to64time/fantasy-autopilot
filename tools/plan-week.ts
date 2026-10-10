/**
 * Dry run of the weekly plan from local files:
 *   pnpm plan:week --week 6 [--roster fixtures/hypeseason/scrape-2026-w05.txt] [--now 2026-10-15T12:00:00Z]
 * Inputs: data/raw (nflverse 2025/2026 stats, injuries, games.csv, fp_latest_weekly.csv), fixtures/models/nfl-v1.json.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parseScrape, rosterFromScrape } from "@fa/connector-manual";
import { parseCsv, parseGames, parseInjuries, parseWeeklyEcr, teamGames } from "@fa/ingest";
import { defenseFacts, playerFacts } from "@fa/models";
import { fixtureCrosswalkPath, indexFromCrosswalkFile, normalizePosition, normalizeTeam } from "@fa/players";
import { type LeaguePreferences, resolvePreferences } from "@fa/db";
import { requireRuleset } from "@fa/rules";
import { describePlan, planWeek, type LiveFit } from "@fa/planner";

const { values } = parseArgs({
  options: {
    week: { type: "string" },
    season: { type: "string", default: "2026" },
    roster: { type: "string", default: "fixtures/hypeseason/scrape-2026-w05.txt" },
    raw: { type: "string", default: "./data/raw" },
    now: { type: "string" },
    team: { type: "string", default: "6" },
    opponent: { type: "string" },
    json: { type: "boolean", default: false },
  },
});
const season = Number(values.season);
const week = Number(values.week);
if (!week) throw new Error("--week is required");
const raw = values.raw!;
const read = (f: string) => parseCsv(readFileSync(`${raw}/${f}`, "utf8"));
const ruleset = requireRuleset(JSON.parse(readFileSync("leagues/hypeseason/ruleset.v1.json", "utf8")));
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const fit = JSON.parse(readFileSync("fixtures/models/nfl-v1.json", "utf8")) as LiveFit;
const games = parseGames(read("games.csv"));
const rosters = new Map<number, ReturnType<typeof rosterFromScrape>["players"]>();
const scrape = parseScrape(readFileSync(values.roster!, "utf8")).rows;
for (const t of new Set(scrape.map((r) => r.team))) {
  const snap = rosterFromScrape({ leagueId: "hypeseason", season, team: t, rows: scrape, ruleset, index });
  if (snap.unresolved.length) console.error(`team ${t}: unresolved`, snap.unresolved);
  rosters.set(t, snap.players);
}
const thisPlayers = read(`stats_player_week_${season}.csv`);
const lastPlayers = read(`stats_player_week_${season - 1}.csv`);
const factsThisSeason = [...playerFacts(thisPlayers, season), ...defenseFacts(read(`stats_team_week_${season}.csv`), thisPlayers, games, season)];
const factsLastSeason = [...playerFacts(lastPlayers, season - 1), ...defenseFacts(read(`stats_team_week_${season - 1}.csv`), lastPlayers, games, season - 1)];
const schedule = JSON.parse(readFileSync("../atmfl/data/yahoo/schedule.json", "utf8")) as Record<string, Array<[number, number]>>;
const myTeam = Number(values.team);
const pair = (schedule[String(week)] ?? []).find(([a, b]) => a === myTeam || b === myTeam);
const opponentTeam = values.opponent ? Number(values.opponent) : pair ? (pair[0] === myTeam ? pair[1] : pair[0]) : undefined;

const leagueCfg = (JSON.parse(readFileSync("leagues/leagues.json", "utf8")) as { leagues: Array<{ id: string; preferences?: LeaguePreferences }> }).leagues.find((l) => l.id === "hypeseason");
const prefs = resolvePreferences(leagueCfg?.preferences ?? {}, (p) => {
  const pos = normalizePosition(p.position);
  return pos ? index.byExactName(p.name, pos, normalizeTeam(p.team)) : undefined;
});
if (prefs.unresolved.length) console.error("protected players not in the crosswalk:", prefs.unresolved);

const plan = planWeek({
  preferences: prefs,
  leagueId: "hypeseason", ruleset, fit, index, period: { season, week }, now: values.now ? new Date(values.now) : new Date(),
  rosters, myTeam, opponentTeam, factsThisSeason, factsLastSeason,
  ecr: parseWeeklyEcr(read("fp_latest_weekly.csv")), injuries: parseInjuries(read(`injuries_${season}.csv`)),
  teamGames: teamGames(games.filter((g) => g.season === season)),
});
if (values.json) console.log(JSON.stringify(plan, null, 1));
else {
  console.log(describePlan(plan));
  console.log("\nIntents:");
  for (const i of plan.intents) console.log(`  [${i.type}] ${i.summary}`);
}
