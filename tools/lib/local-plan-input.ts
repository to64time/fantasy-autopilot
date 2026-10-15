/**
 * A PlanInput from local files, for dry runs: data/raw (nflverse stats, injuries, games.csv,
 * fp_latest_weekly.csv), the model fit, a roster scrape and leagues/leagues.json (schedule, preferences).
 */
import { existsSync, readFileSync } from "node:fs";
import { parseScrape, rosterFromScrape } from "@fa/connector-manual";
import { parseMarketPsv, resolveMarket } from "@fa/connector-yahoo";
import { type LeaguePreferences, resolvePreferences } from "@fa/db";
import { parseCsv, parseEcrHistoryWeekly, parseGames, parseInjuries, parseRosPositional, parseWeeklyEcr, teamGames } from "@fa/ingest";
import { defenseFacts, playerFacts } from "@fa/models";
import { fixtureCrosswalkPath, indexFromCrosswalkFile, normalizePosition, normalizeTeam } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import type { LiveFit, PlanInput } from "@fa/planner";

export interface LocalOptions {
  season: number;
  week: number;
  roster: string;
  raw: string;
  team: number;
  opponent?: number;
  now?: Date;
  league?: string;
  /** A JSON file { "6": { "wins": 2, "losses": 2, "ties": 0, "pointsFor": 414.6 }, ... } for playoff odds. */
  standings?: string;
  /** ATMFL's market psv (`yid|name|owner|fanpts|pre_rank|cur_rank|pct_ros`): prices trade proposals. */
  market?: string;
}

export function localPlanInput(o: LocalOptions): PlanInput {
  const leagueId = o.league ?? "hypeseason";
  const read = (f: string) => parseCsv(readFileSync(`${o.raw}/${f}`, "utf8"));
  const cfg = (JSON.parse(readFileSync("leagues/leagues.json", "utf8")) as { leagues: Array<{ id: string; rulesetPath: string; fitPath: string; schedule: Record<string, Array<[number, number]>>; preferences?: LeaguePreferences }> }).leagues.find((l) => l.id === leagueId);
  if (!cfg) throw new Error(`league ${leagueId} is not in leagues/leagues.json`);
  const ruleset = requireRuleset(JSON.parse(readFileSync(cfg.rulesetPath, "utf8")));
  const index = indexFromCrosswalkFile(fixtureCrosswalkPath(o.season));
  const fit = JSON.parse(readFileSync(cfg.fitPath, "utf8")) as LiveFit;
  const games = parseGames(read("games.csv"));
  const rosters = new Map<number, ReturnType<typeof rosterFromScrape>["players"]>();
  const scrape = parseScrape(readFileSync(o.roster, "utf8")).rows;
  for (const t of new Set(scrape.map((r) => r.team))) {
    const snap = rosterFromScrape({ leagueId, season: o.season, team: t, rows: scrape, ruleset, index });
    if (snap.unresolved.length) console.error(`team ${t}: unresolved`, snap.unresolved);
    rosters.set(t, snap.players);
  }
  const thisPlayers = read(`stats_player_week_${o.season}.csv`);
  const lastPlayers = read(`stats_player_week_${o.season - 1}.csv`);
  const pair = (cfg.schedule[String(o.week)] ?? []).find(([a, b]) => a === o.team || b === o.team);
  const opponentTeam = o.opponent ?? (pair ? (pair[0] === o.team ? pair[1] : pair[0]) : undefined);
  const ecr = parseWeeklyEcr(read("fp_latest_weekly.csv"));
  // Earlier scrapes (fp_ecr_weekly_<season>.csv, the DynastyProcess history) give bye / inactive players a rank for later weeks.
  const latestScrape = ecr.reduce((m, r) => (r.scrapeDate > m ? r.scrapeDate : m), "");
  const priorEcr = existsSync(`${o.raw}/fp_ecr_weekly_${o.season}.csv`) ? parseEcrHistoryWeekly(read(`fp_ecr_weekly_${o.season}.csv`)).filter((r) => r.scrapeDate < latestScrape) : [];
  const prefs = resolvePreferences(cfg.preferences ?? {}, (p) => {
    const pos = normalizePosition(p.position);
    return pos ? index.byExactName(p.name, pos, normalizeTeam(p.team)) : undefined;
  }, (id) => index.get(id));
  if (prefs.unresolved.length) console.error("protected players not in the crosswalk:", prefs.unresolved);
  if (prefs.unresolvedOverrides.length) console.error("injury-override players not in the crosswalk (override skipped):", prefs.unresolvedOverrides);
  const market = o.market ? resolveMarket(parseMarketPsv(readFileSync(o.market, "utf8")), index, { season: o.season, week: o.week, fetchedAt: o.now ?? new Date(), source: "atmfl-psv" }) : undefined;
  if (market?.unresolved.length) console.error("market rows not in the crosswalk:", market.unresolved);
  return {
    leagueId, ruleset, fit, index, period: { season: o.season, week: o.week }, now: o.now ?? new Date(),
    rosters, myTeam: o.team, opponentTeam,
    factsThisSeason: [...playerFacts(thisPlayers, o.season), ...defenseFacts(read(`stats_team_week_${o.season}.csv`), thisPlayers, games, o.season)],
    factsLastSeason: [...playerFacts(lastPlayers, o.season - 1), ...defenseFacts(read(`stats_team_week_${o.season - 1}.csv`), lastPlayers, games, o.season - 1)],
    ecr, priorEcr, injuries: parseInjuries(read(`injuries_${o.season}.csv`)),
    // The later-week rank's rest-of-season page (DynastyProcess db_fpecr_latest.csv), read only when the fit's rule is on.
    ...(fit.laterRank && existsSync(`${o.raw}/db_fpecr_latest.csv`) ? { rosEcr: parseRosPositional(read("db_fpecr_latest.csv")) } : {}),
    teamGames: teamGames(games.filter((g) => g.season === o.season)),
    preferences: prefs,
    schedule: cfg.schedule,
    standings: o.standings ? (JSON.parse(readFileSync(o.standings, "utf8")) as PlanInput["standings"]) : undefined,
    ...(market ? { market } : {}),
  };
}

/** "Name, Name" or canonical ids -> canonical ids, looked up on one team's imported roster. */
export function resolveNames(list: string | undefined, roster: readonly { id: string; name: string }[]): string[] {
  if (!list) return [];
  return list.split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
    if (roster.some((p) => p.id === s)) return s;
    const hits = roster.filter((p) => p.name.toLowerCase() === s.toLowerCase());
    if (hits.length !== 1) throw new Error(`${JSON.stringify(s)}: ${hits.length ? "ambiguous" : "not on that roster"} (${roster.map((p) => p.name).join(", ")})`);
    return hits[0]!.id;
  });
}
