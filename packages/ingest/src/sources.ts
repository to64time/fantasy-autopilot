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
/** sportsdataverse's NBA releases (ESPN-derived, CC BY 4.0): docs/NBA-DATA-SOURCES.md. Season key = end year (2027 = 2026-27). */
const SDV = "https://github.com/sportsdataverse/sportsdataverse-data/releases/download";
const SDV_TERMS = "CC-BY-4.0 (sportsdataverse-data; upstream ESPN, consumed only through these releases)";
const NFLVERSE = "https://github.com/nflverse/nflverse-data/releases/download";
const DP = "https://raw.githubusercontent.com/dynastyprocess/data/master/files";

const SOURCES_DEF = {
  // The league's own rosters as Kyle's executor last read them from Yahoo (a `roster-import` snapshot: the PC loop or the
  // cloud browser). Not downloaded here; listed so the freshness gate holds a plan on an old read (audit BUG-083: plans
  // ran for 8+ days on a Nov 2 read with the PC off, and nothing said so). The executors re-read every 6 hours while on.
  yahooRosterImport: {
    id: "yahoo", kind: "roster-import", url: () => "https://football.fantasysports.yahoo.com/",
    terms: "Kyle's own league pages, read by his executor (CLAUDE.md: Yahoo browser automation allowed)", maxAgeMs: 36 * H, cadence: "every 6 h while an executor runs; before each plan run with the cloud browser",
  },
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
    // 48 h, not 24: the file is uploaded once a day, and the stale-data guard measures its own Last-Modified (audit
    // BUG-023), so one late upload must not hold a T-90; two missed days still do.
    terms: "CC-BY-4.0 (nflverse)", maxAgeMs: 48 * H, cadence: "daily; snapshot kept for practice-report history",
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
  // --- NBA (the Hawks on FODS). Kyle, Oct 20 2026: sportsdataverse + Sleeper players/nba + ESPN fantasy projections.
  sdvNbaSchedule: {
    id: "sportsdataverse", kind: "nba-schedule", url: ({ season }) => `${SDV}/espn_nba_schedules/nba_schedule_${season}.csv`,
    terms: SDV_TERMS, maxAgeMs: 36 * H, cadence: "daily after 07:00 UTC (11:30 UTC seen)",
  },
  sdvNbaInjuries: {
    id: "sportsdataverse", kind: "nba-injuries", url: ({ season }) => `${SDV}/espn_nba_injuries/injuries_${season}.parquet`,
    terms: SDV_TERMS, maxAgeMs: 36 * H, cadence: "daily snapshot (parquet only; timestamp.json beside it)",
  },
  sdvNbaDepthCharts: {
    id: "sportsdataverse", kind: "nba-depth-charts", url: ({ season }) => `${SDV}/espn_nba_depthcharts/depthcharts_${season}.parquet`,
    terms: SDV_TERMS, maxAgeMs: 3 * 24 * H, cadence: "daily snapshot (parquet only)",
  },
  sdvNbaPlayerBox: {
    id: "sportsdataverse", kind: "nba-player-box", url: ({ season }) => `${SDV}/espn_nba_player_boxscores/player_box_${season}.csv`,
    terms: SDV_TERMS, maxAgeMs: 7 * 24 * H, cadence: "daily after 07:00 UTC; seasons 2003-present",
  },
  sdvNbaRosters: {
    id: "sportsdataverse", kind: "nba-rosters", url: ({ season }) => `${SDV}/espn_nba_rosters/rosters_${season}.csv`,
    terms: SDV_TERMS, maxAgeMs: 7 * 24 * H, cadence: "daily",
  },
  // Dynasty value (docs/NBA-DYNASTY.md): past seasons' box scores as parquet (~0.6 MB a season) and the NBA drafts.
  sdvNbaPlayerBoxParquet: {
    id: "sportsdataverse", kind: "nba-player-box", url: ({ season }) => `${SDV}/espn_nba_player_boxscores/player_box_${season}.parquet`,
    terms: SDV_TERMS, maxAgeMs: 30 * 24 * H, cadence: "a completed season does not change",
  },
  // Men's college basketball box scores (the prospect rating, docs/PROSPECT-RATING.md): sportsdataverse's releases of
  // ESPN's college data, the same CC BY terms as the NBA files; 2009 = 2008-09; read by the study tool and, if the watch
  // list ships, nightly for the current season.
  sdvMbbPlayerBox: {
    id: "sportsdataverse", kind: "mbb-player-box", url: ({ season }) => `${SDV}/espn_mens_college_basketball_player_boxscores/player_box_${season}.parquet`,
    terms: SDV_TERMS, maxAgeMs: 24 * H, cadence: "daily in season (06:00-12:00 UTC); a completed season does not change",
  },
  // ESPN's pre-draft prospect order, not the picks (found Nov 22 2026: 2022 Holmgren 1 / Banchero 3, 2026 Peterson 1 /
  // Dybantsa 2; 6.6 slots off on average): kept for the studies' reproductions only. The real picks: wikipediaNbaDrafts.
  sdvNbaDraft: {
    id: "sportsdataverse", kind: "nba-draft", url: ({ season }) => `${SDV}/espn_nba_draft/draft_${season}.csv`,
    terms: SDV_TERMS, maxAgeMs: 30 * 24 * H, cadence: "once, after the June draft; 2003-present",
  },
  // The real NBA drafts, 2003 on: Wikipedia's "<year> NBA draft" pages read in a session by `pnpm nba:drafts` (one API
  // request for every year) into the committed fixtures/ingest/nba/drafts-wikipedia.csv, which is what the code reads.
  wikipediaNbaDrafts: {
    id: "wikipedia", kind: "nba-drafts", url: ({ season }) => `https://en.wikipedia.org/wiki/${season}_NBA_draft`,
    terms: "CC BY-SA 4.0 (Wikipedia; a draft's picks are facts); MediaWiki API with a descriptive User-Agent, one request a run; read in a session, never from a cloud job (the committed file runs)",
    maxAgeMs: 400 * 24 * H, cadence: "once a year, after the June draft",
  },
  sleeperNbaPlayers: {
    id: "sleeper", kind: "nba-players", url: () => "https://api.sleeper.app/v1/players/nba",
    terms: "Sleeper API docs: free for non-commercial use; players endpoint at most once a day; ~5 MB", maxAgeMs: 36 * H, cadence: "once a day",
  },
  espnNbaInjuriesLive: {
    id: "espn", kind: "nba-injuries-live", url: () => "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries",
    terms: "ESPN site API, undocumented; Disney terms bar automated access; Kyle accepted that (Oct 20 and Oct 24 2026) for his personal use. Read only through the Browserless browser from Trigger.dev (its terms bar direct requests); the same API on site.web.api.espn.com (ESPN_NBA_INJURIES_MIRROR) and www.espn.com/nba/injuries are its other routes, in the same connection (Dec 3 2026)", maxAgeMs: 3 * H, cadence: "live; read at each Hawks plan run",
  },
  // ESPN's per-player news (the athlete overview), for the Hawks' real-NBA contract news; `espnAthleteOverviewUrl(id)`.
  espnNbaAthleteOverview: {
    id: "espn", kind: "nba-athlete-news", url: () => "https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/{id}/overview",
    terms: "ESPN site API, undocumented; Disney terms bar automated access; Kyle accepted that for his personal use (Oct 20 and Oct 24 2026; this read: \"Add ESPN nightly\", Nov 22 2026). Read only through the Browserless browser from Trigger.dev, Kyle's players only, all in one connection", maxAgeMs: 36 * H, cadence: "nightly, in the league sweep",
  },
  espnNbaProjections: {
    id: "espn", kind: "nba-projections",
    url: ({ season }) => `https://lm-api-reads.fantasy.espn.com/apis/v3/games/fba/seasons/${season}/segments/0/leaguedefaults/3?view=kona_player_info`,
    terms: "ESPN public fantasy API, undocumented; Disney terms bar automated access; Kyle accepted that (Oct 20 2026) for his personal use; needs an ESPN league id for the league-scoped form", maxAgeMs: 36 * H, cadence: "daily",
  },
  // MLB (the baseball dynasty league, docs/MLB-DATA-SOURCES.md). History: the Lahman database as the Lahman R package's
  // data files ({table} = Batting, Pitching, People, Appearances, Teams; xz-compressed R data, read by `pnpm mlb:history`
  // into data/raw/mlb). Seasons through last year; a new release each winter.
  lahmanRData: {
    id: "lahman", kind: "mlb-history", url: () => "https://raw.githubusercontent.com/cdalzell/Lahman/master/data/{table}.RData",
    terms: "CC BY-SA 3.0 (the Lahman Baseball Database, Sean Lahman / SABR: \"This work is licensed under a Creative Commons Attribution-ShareAlike 3.0 Unported License\"); the R package that ships it is GPL. Attribution kept in docs/MLB-DATA-SOURCES.md",
    maxAgeMs: 400 * 24 * H, cadence: "once a year, after the winter release (Lahman 14.0 of Feb 11 2026: 1871-2025)",
  },
  // The Chadwick Bureau's register of people: the id crosswalk (Lahman/Baseball-Reference, MLBAM, Retrosheet, FanGraphs)
  // and birth dates for minor leaguers ({part} = 0-9, a-f).
  chadwickRegister: {
    id: "chadwick", kind: "mlb-people", url: () => "https://raw.githubusercontent.com/chadwickbureau/register/master/data/people-{part}.csv",
    terms: "Open Data Commons Attribution License 1.0 (Chadwick Baseball Bureau register, public extract)", maxAgeMs: 90 * 24 * H, cadence: "monthly",
  },
  // MLB's own Stats API: the current season (majors and minors) once the league is live. Not reachable from the built-in
  // cloud setup (Dec 8 2026); the open-internet environment and Trigger.dev reach it.
  mlbStatsApi: {
    id: "mlb-statsapi", kind: "mlb-stats", url: ({ season }) => `https://statsapi.mlb.com/api/v1/stats?stats=season&season=${season}`,
    terms: "MLB Advanced Media's notice on the API's data: \"Only individual, non-commercial, non-bulk use of the Materials is permitted\" (gdx.mlb.com/components/copyright.txt). Kyle's personal fantasy use, a few requests a day; a history pull of past minor-league seasons is bulk and waits for Kyle's word (docs/MLB-DATA-SOURCES.md)",
    maxAgeMs: 36 * H, cadence: "daily in season",
  },
  // ESPN's live MLB injury list for Gwinnett's news watch (docs/BASEBALL-NEWS.md): day-to-day injuries and offseason
  // surgery notes, which MLB's API does not carry.
  espnMlbInjuriesLive: {
    id: "espn", kind: "mlb-injuries-live", url: () => "https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/injuries",
    terms: "ESPN site API, undocumented; Disney terms bar automated access; Kyle accepted that for his personal use (Oct 20 and Oct 24 2026; this read: his card Dec 16 2026, \"Yes, add ESPN's notes\"). Read only through the Browserless browser from Trigger.dev, in the news watch's one connection (site.web.api.espn.com the other address)",
    maxAgeMs: 36 * H, cadence: "each news watch read: once a morning, twice a day in season",
  },
} satisfies Record<string, SourceSpec>;

export type SourceKey = keyof typeof SOURCES_DEF;
/** Every source, typed uniformly so `url({ season, week })` is callable on any of them. */
export const SOURCES: { readonly [K in SourceKey]: SourceSpec } = SOURCES_DEF;

/**
 * A source whose terms say they are unchecked (hard rule 5: data sources must be free and their terms checked). The
 * fetchers refuse it (`assertTermsChecked`) until someone reads its licence and writes the terms down (audit BUG-215).
 */
export function termsUnchecked(spec: SourceSpec): boolean {
  return /\bunchecked\b/i.test(spec.terms);
}

/** Each source's URL as a pattern: its season and week as digits, the rest literal. */
const URL_PATTERNS: ReadonlyArray<{ key: SourceKey; spec: SourceSpec; pattern: RegExp }> = (Object.keys(SOURCES_DEF) as SourceKey[]).map((key) => {
  const spec: SourceSpec = SOURCES_DEF[key];
  const template = spec.url({ season: "\u0000S" as unknown as number, week: "\u0000W" as unknown as number });
  const escaped = template.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\u0000[SW]/g, "\\d+");
  return { key, spec, pattern: new RegExp(`^${escaped}$`) };
});

/** The declared source a URL belongs to, if any. */
export function sourceForUrl(url: string): { key: SourceKey; spec: SourceSpec } | undefined {
  const hit = URL_PATTERNS.find((p) => p.pattern.test(url));
  return hit ? { key: hit.key, spec: hit.spec } : undefined;
}

/** Throws for a URL of a source whose terms are unchecked: it is neither downloaded nor read from a cache. */
export function assertTermsChecked(url: string): void {
  const source = sourceForUrl(url);
  if (source && termsUnchecked(source.spec)) throw new Error(`not fetched: ${source.key}: its terms are unchecked ("${source.spec.terms}"); hard rule 5 needs them checked and written into SOURCES first`);
}

/** Is a snapshot fetched at `fetchedAt` still usable for an automatic move at `now`? */
export function isFresh(spec: SourceSpec, fetchedAt: Date, now: Date = new Date()): boolean {
  return now.getTime() - fetchedAt.getTime() <= spec.maxAgeMs;
}
