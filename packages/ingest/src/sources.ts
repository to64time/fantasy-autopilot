/**
 * Every data source we use, with its URL, license and freshness limit. Data older than `maxAgeMs`
 * blocks automatic action (the decision cycle holds and raises an exception) instead of being used.
 */
export interface SourceSpec {
  id: string;
  kind: string;
  url: (p: { season: number; week?: number }) => string;
  terms: string;
  /** How old a snapshot may be before it cannot drive an automatic move. */
  maxAgeMs: number;
  /** How often the scheduler should pull it in quiet periods. */
  cadence: string;
}

const H = 3_600_000;
const NFLVERSE = "https://github.com/nflverse/nflverse-data/releases/download";
const DP = "https://raw.githubusercontent.com/dynastyprocess/data/master/files";

const SOURCES_DEF = {
  nflverseSchedule: {
    id: "nflverse", kind: "schedule", url: () => `${NFLVERSE}/schedules/games.csv`,
    terms: "CC-BY-4.0 (nflverse)", maxAgeMs: 24 * H, cadence: "hourly",
  },
  nflversePlayerWeek: {
    id: "nflverse", kind: "stats-player-week", url: ({ season }) => `${NFLVERSE}/stats_player/stats_player_week_${season}.csv`,
    terms: "CC-BY-4.0 (nflverse)", maxAgeMs: 7 * 24 * H, cadence: "daily after 07:00 UTC",
  },
  nflverseTeamWeek: {
    id: "nflverse", kind: "stats-team-week", url: ({ season }) => `${NFLVERSE}/stats_team/stats_team_week_${season}.csv`,
    terms: "CC-BY-4.0 (nflverse)", maxAgeMs: 7 * 24 * H, cadence: "daily after 07:00 UTC",
  },
  nflverseInjuries: {
    id: "nflverse", kind: "injuries", url: ({ season }) => `${NFLVERSE}/injuries/injuries_${season}.csv`,
    terms: "CC-BY-4.0 (nflverse)", maxAgeMs: 24 * H, cadence: "daily; snapshot kept for practice-report history",
  },
  nflverseSnapCounts: {
    id: "nflverse", kind: "snap-counts", url: ({ season }) => `${NFLVERSE}/snap_counts/snap_counts_${season}.csv`,
    terms: "CC-BY-4.0 (nflverse)", maxAgeMs: 7 * 24 * H, cadence: "daily",
  },
  nflverseDepthCharts: {
    id: "nflverse", kind: "depth-charts", url: ({ season }) => `${NFLVERSE}/depth_charts/depth_charts_${season}.csv`,
    terms: "CC-BY-4.0 (nflverse)", maxAgeMs: 3 * 24 * H, cadence: "daily",
  },
  nflverseRosters: {
    id: "nflverse", kind: "rosters", url: ({ season }) => `${NFLVERSE}/weekly_rosters/roster_weekly_${season}.csv`,
    terms: "CC-BY-4.0 (nflverse)", maxAgeMs: 7 * 24 * H, cadence: "daily",
  },
  ffopportunity: {
    id: "ffopportunity", kind: "expected-points", url: ({ season }) => `https://github.com/ffverse/ffopportunity/releases/download/latest-data/ep_weekly_${season}.csv`,
    terms: "License unchecked (ffverse); used as a usage/role input", maxAgeMs: 7 * 24 * H, cadence: "daily",
  },
  dynastyprocessIds: {
    id: "dynastyprocess", kind: "player-ids", url: () => `${DP}/db_playerids.csv`,
    terms: "DynastyProcess data (personal use)", maxAgeMs: 30 * 24 * H, cadence: "weekly",
  },
  fantasyprosWeekly: {
    id: "fantasypros", kind: "weekly-ecr", url: () => `${DP}/fp_latest_weekly.csv`,
    terms: "FantasyPros terms restrict copying; included for Kyle's personal use by his choice", maxAgeMs: 3 * 24 * H, cadence: "daily",
  },
  // The later-week rank (docs/MODEL.md → "The later-week rank"): the rest-of-season positional pages (`rp` ros-*) in
  // DynastyProcess's latest file. Optional: never an input age, so a missing or failed file never holds a plan.
  fantasyprosRos: {
    id: "fantasypros", kind: "ros-ecr", url: () => `${DP}/db_fpecr_latest.csv`,
    terms: "FantasyPros content redistributed by DynastyProcess; FantasyPros terms restrict copying; kept for Kyle's personal use by his choice",
    maxAgeMs: 8 * 24 * H, cadence: "weekly (Friday scrapes)",
  },
  sleeperProjections: {
    id: "sleeper", kind: "projections",
    url: ({ season, week }) => `https://api.sleeper.com/projections/nfl/${season}/${week}?season_type=regular&position[]=QB&position[]=RB&position[]=WR&position[]=TE&position[]=K&position[]=DEF`,
    terms: "Undocumented endpoint; non-commercial use; may change without notice", maxAgeMs: 36 * H, cadence: "daily + Sunday morning",
  },
  sleeperStats: {
    id: "sleeper", kind: "stats",
    url: ({ season, week }) => `https://api.sleeper.com/stats/nfl/${season}/${week}?season_type=regular&position[]=QB&position[]=RB&position[]=WR&position[]=TE&position[]=K&position[]=DEF`,
    terms: "Undocumented endpoint; non-commercial use", maxAgeMs: 7 * 24 * H, cadence: "after games",
  },
  espnProjections: {
    id: "espn", kind: "projections",
    url: ({ season, week }) => `https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/${season}/segments/0/leaguedefaults/3?view=kona_player_info&scoringPeriodId=${week}`,
    terms: "ESPN public fantasy API, undocumented; personal use; needs the X-Fantasy-Filter header for 600 rows; refused by the cloud sandbox", maxAgeMs: 36 * H, cadence: "daily + Sunday morning",
  },
  oddsApiLines: {
    id: "odds-api", kind: "lines",
    url: () => "https://api.the-odds-api.com/v4/sports/americanfootball_nfl/odds?regions=us&markets=spreads,totals&oddsFormat=american",
    terms: "The Odds API free key: 500 credits/month; storing and modeling allowed", maxAgeMs: 48 * H, cadence: "Tue, Fri, Sun",
  },
} satisfies Record<string, SourceSpec>;

export type SourceKey = keyof typeof SOURCES_DEF;
/** Every source, typed uniformly so `url({ season, week })` is callable on any of them. */
export const SOURCES: { readonly [K in SourceKey]: SourceSpec } = SOURCES_DEF;

/** Is a snapshot fetched at `fetchedAt` still usable for an automatic move at `now`? */
export function isFresh(spec: SourceSpec, fetchedAt: Date, now: Date = new Date()): boolean {
  return now.getTime() - fetchedAt.getTime() <= spec.maxAgeMs;
}
