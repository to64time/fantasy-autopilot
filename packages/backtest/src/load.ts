/**
 * Point-in-time data for the backtest, from the raw downloads in data/raw (gitignored).
 * Everything is keyed so that a week's forecast can only see rows from before that week.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { StatLine } from "@fa/core";
import { type EcrRow, type ScheduleGame, type InjuryRow, type RosterStatusRow, isRosPositionalRow, parseCsv, parseEcrHistoryWeekly, parseEspnProjections, parseExpectedPoints, parseGames, parseInjuries, parseSnapCounts, parseWeeklyEcr, parseWeeklyRosters, teamGames, timedGames, type TeamGameView } from "@fa/ingest";
import { type PlayerWeekFact, attachSnaps, defenseFacts, expectedUsageFacts, playerFacts } from "@fa/models";
import { type FantasyPosition, PlayerIndex, fixtureCrosswalkPath, indexFromCrosswalkFile, normalizeName, defenseTeam } from "@fa/players";
import { requireRuleset, type Ruleset } from "@fa/rules";

/** Shared with the live worker (`@fa/ingest`); re-exported for the study tools. */
export { isRosPositionalRow };

export interface SeasonData {
  season: number;
  facts: PlayerWeekFact[];
  /** week -> player id -> fact */
  byWeek: Map<number, Map<string, PlayerWeekFact>>;
  /** player id -> facts sorted by week ascending */
  byPlayer: Map<string, PlayerWeekFact[]>;
  /** Expected-usage facts (ffopportunity), empty when `ep_weekly_<season>.csv` is absent. */
  expected: PlayerWeekFact[];
  expectedByPlayer: Map<string, PlayerWeekFact[]>;
  injuries: InjuryRow[];
  /** Regular-season weekly roster status: week -> player id -> row (empty when `roster_weekly_<season>.csv` is absent). */
  rosters: Map<number, Map<string, RosterStatusRow>>;
  /** week -> player id -> ECR row */
  ecr: Map<number, Map<string, EcrRow & { id: string }>>;
  /**
   * FantasyPros rest-of-season positional ranks (`fp_ecr_ros_<year>.csv`, the `rp` ros-* pages only), mapped to weeks and
   * ids exactly as the weekly pages are: week -> player id -> row. Empty when the files are absent.
   */
  ros: Map<number, Map<string, EcrRow & { id: string }>>;
  /**
   * Players listed on two skill positions' weekly pages in one scrape this season (the weekly map keeps the last row, so
   * their rank can be the other page's); the later-week rank study leaves them out. Absent when not computed.
   */
  dualListed?: Set<string>;
  /** ESPN weekly stat-line projections (`espn/espn_<season>_w<WW>.json`), week -> player id -> canonical stats; empty when absent. */
  espn: Map<number, Map<string, StatLine>>;
  teamGames: Map<string, TeamGameView>;
  weeks: number[];
  /** The fantasy weeks with no weekly rank scrape, when the season has ranks at all (audit B-60). Set by `loadAll`. */
  weeksWithoutRanks?: number[];
  /**
   * The fantasy season's last week (the ruleset's last playoff week, capped at the NFL's last regular-season week): no
   * availability, persistence or IR sample targets a later week (audit BUG-036: week 18, when starters often rest, is no
   * fantasy week of HypeSeason's). Set by `loadAll`; absent = every week of the schedule.
   */
  lastWeek?: number;
}

/** The ruleset's last fantasy week (its last playoff week); undefined without a playoffs block. */
export function fantasyLastWeek(ruleset: Pick<Ruleset, "playoffs">): number | undefined {
  const weeks = ruleset.playoffs?.weeks ?? [];
  return weeks.length ? Math.max(...weeks) : undefined;
}

/** The last week a sample of `s` may target: its schedule's last week, capped at the fantasy season's (audit BUG-036). */
export function targetLastWeek(s: Pick<SeasonData, "weeks" | "lastWeek">): number {
  const last = Math.max(...s.weeks);
  return s.lastWeek !== undefined ? Math.min(last, s.lastWeek) : last;
}

export interface Loaded {
  ruleset: Ruleset;
  index: PlayerIndex;
  games: ScheduleGame[];
  seasons: Map<number, SeasonData>;
}

const read = (raw: string, f: string) => parseCsv(readFileSync(join(raw, f), "utf8"));

export function loadAll(raw: string, seasons: number[], root: string): Loaded {
  const ruleset = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hypeseason/ruleset.v1.json"), "utf8")));
  const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
  const games = parseGames(read(raw, "games.csv"));
  // FantasyPros weekly history: every fp_ecr_weekly_*.csv in the raw folder (2019-2024 in one file, later seasons one each).
  const ecrFiles = readdirSync(raw).filter((f) => /^fp_ecr_weekly_.*\.csv$/.test(f)).sort();
  const ecrRaw = ecrFiles.flatMap((f) => read(raw, f));
  const ecrAll = parseEcrHistoryWeekly(ecrRaw.map((r) => ({ ...r, ecr_type: "wp" })));
  const rosAll = parseWeeklyEcr(readdirSync(raw).filter((f) => /^fp_ecr_ros_\d{4}\.csv$/.test(f)).sort().flatMap((f) => read(raw, f)).filter(isRosPositionalRow));
  const out = new Map<number, SeasonData>();
  for (const season of seasons) {
    const players = read(raw, `stats_player_week_${season}.csv`);
    const teams = read(raw, `stats_team_week_${season}.csv`);
    // Snap counts (`snap_counts_<season>.csv`, when present) ride on the facts as `snapShare` for the breakout study; no forecast reads them.
    const snapFile = join(raw, `snap_counts_${season}.csv`);
    const facts = existsSync(snapFile)
      ? [...attachSnaps(playerFacts(players, season), parseSnapCounts(read(raw, `snap_counts_${season}.csv`))), ...defenseFacts(teams, players, games, season)]
      : [...playerFacts(players, season), ...defenseFacts(teams, players, games, season)];
    const byWeek = new Map<number, Map<string, PlayerWeekFact>>();
    const byPlayer = new Map<string, PlayerWeekFact[]>();
    for (const f of facts) {
      if (!byWeek.has(f.week)) byWeek.set(f.week, new Map());
      byWeek.get(f.week)!.set(f.id, f);
      if (!byPlayer.has(f.id)) byPlayer.set(f.id, []);
      byPlayer.get(f.id)!.push(f);
    }
    for (const list of byPlayer.values()) list.sort((a, b) => a.week - b.week);
    const expected = existsSync(join(raw, `ep_weekly_${season}.csv`)) ? expectedUsageFacts(parseExpectedPoints(read(raw, `ep_weekly_${season}.csv`)), facts) : [];
    const expectedByPlayer = new Map<string, PlayerWeekFact[]>();
    for (const f of expected) {
      if (!expectedByPlayer.has(f.id)) expectedByPlayer.set(f.id, []);
      expectedByPlayer.get(f.id)!.push(f);
    }
    for (const list of expectedByPlayer.values()) list.sort((a, b) => a.week - b.week);
    const injuries = parseInjuries(read(raw, `injuries_${season}.csv`));
    const rosters = new Map<number, Map<string, RosterStatusRow>>();
    if (existsSync(join(raw, `roster_weekly_${season}.csv`))) {
      for (const r of parseWeeklyRosters(read(raw, `roster_weekly_${season}.csv`))) {
        if (r.gameType !== "REG") continue;
        if (!rosters.has(r.week)) rosters.set(r.week, new Map());
        rosters.get(r.week)!.set(r.gsisId, r);
      }
    }
    const seasonGames = games.filter((g) => g.season === season && g.gameType === "REG");
    const weeks = [...new Set(seasonGames.map((g) => g.week))].sort((a, b) => a - b);
    // A season's scrapes by its game dates, not the year on the stamp (audit B-60): the Friday scrape of Jan 1 ranks
    // week 17 of the season before.
    const inSeason = scrapesOfSeason(games, season);
    const ecr = mapEcrToWeeks(ecrAll.filter((r) => inSeason(r.scrapeDate)), seasonGames, index, facts);
    const ros = mapEcrToWeeks(rosAll.filter((r) => inSeason(r.scrapeDate)), seasonGames, index, facts);
    const espn = loadEspn(raw, season, weeks, index, facts);
    const dualListed = dualListedIds(ecrRaw.filter((r) => inSeason(r.scrape_date ?? "")), index);
    const fantasyLast = fantasyLastWeek(ruleset);
    const weeksWithoutRanks = ecr.size ? weeksMissing(ecr, weeks, fantasyLast) : [];
    if (weeksWithoutRanks.length) console.warn(`backtest: ${season} has no weekly ranks for week${weeksWithoutRanks.length === 1 ? "" : "s"} ${weeksWithoutRanks.join(", ")}`);
    out.set(season, { season, facts, byWeek, byPlayer, expected, expectedByPlayer, injuries, rosters, ecr, ros, espn, teamGames: teamGames(seasonGames), weeks, dualListed, weeksWithoutRanks, ...(fantasyLast !== undefined ? { lastWeek: fantasyLast } : {}) });
  }
  return { ruleset, index, games, seasons: out };
}

/**
 * Whether a rank scrape stamped with a date belongs to a season, by the schedule (audit B-60; a year prefix dropped the
 * Jan 1 scrape of week 17 from its season and offered it to the next one's week 1). A scrape belongs to the season whose
 * last regular-season game is the first one after it, read as `chooseWeeklyScrapes` reads it (noon ET): from the last
 * game of the season before (Jan 1 of the year when that season is not in the schedule) up to this season's last game.
 */
export function scrapesOfSeason(games: readonly ScheduleGame[], season: number): (scrapeDate: string) => boolean {
  const lastKickoff = (yr: number) => {
    const times = timedGames(games.filter((g) => g.season === yr && g.gameType === "REG")).map((g) => g.kickoff.getTime());
    return times.length ? Math.max(...times) : undefined;
  };
  const from = lastKickoff(season - 1) ?? Date.parse(`${season}-01-01T00:00:00Z`);
  const to = lastKickoff(season) ?? Date.parse(`${season + 1}-01-01T00:00:00Z`);
  return (scrapeDate) => {
    const at = Date.parse(`${scrapeDate}T16:00:00Z`);
    return Number.isFinite(at) && at >= from && at < to;
  };
}

/** The fantasy weeks (to `lastWeek` when set) with no entry in a week-keyed map of ranks. */
export function weeksMissing(ranks: ReadonlyMap<number, unknown>, weeks: readonly number[], lastWeek?: number): number[] {
  return weeks.filter((w) => (lastWeek === undefined || w <= lastWeek) && !ranks.has(w));
}

/** The skill positions' weekly pages: a FantasyPros id on two of them in one scrape is dual-listed. */
const WEEKLY_SKILL_PAGE = /(?:^|\/)(qb|ppr-rb|ppr-wr|ppr-te)(?:\.php)?$/;
function dualListedIds(rows: ReadonlyArray<Readonly<Record<string, string | undefined>>>, index: PlayerIndex): Set<string> {
  const pages = new Map<string, Set<string>>();
  for (const r of rows) {
    const page = WEEKLY_SKILL_PAGE.exec(r.fp_page ?? "")?.[1];
    const fp = r.fantasypros_id ?? r.id;
    if (!page || !fp) continue;
    const k = `${r.scrape_date}|${fp}`;
    if (!pages.has(k)) pages.set(k, new Set());
    pages.get(k)!.add(page);
  }
  const out = new Set<string>();
  for (const [k, set] of pages) {
    if (set.size < 2) continue;
    const id = index.byId("fantasypros", k.split("|")[1]!)?.gsisId;
    if (id) out.add(id);
  }
  return out;
}

/**
 * Assign each FantasyPros scrape to the week it ranks (`chooseWeeklyScrapes`: multiple scrapes in one week, the latest
 * one before the week's first kickoff). Players are matched to nflverse ids by fantasypros id, else exact name + position.
 */
/** When a scrape stamped with date d ran: DynastyProcess's job runs Fri 00:03 UTC and stamps that (UTC) date. */
const SCRAPE_RUN_UTC = "T00:03:00Z";

/**
 * Which scrape ranks each week. A scrape belongs to the first week whose last game is after its date read as noon ET;
 * per week, the latest scrape that ran before the week's first kickoff (audit BUG-078: "latest per week" alone preferred
 * a Monday scrape, taken after Sunday's games, over Friday's); when none ran before it (a Thanksgiving week's only
 * scrape), the earliest scrape of the week, the one that knows least about its games.
 */
export function chooseWeeklyScrapes(dates: readonly string[], weeks: ReadonlyArray<{ week: number; firstKickoff: Date; lastKickoff: Date }>): Map<number, string> {
  const sorted = [...weeks].sort((a, b) => a.week - b.week);
  const assigned = new Map<number, string[]>();
  for (const d of [...new Set(dates)].sort()) {
    const at = new Date(`${d}T16:00:00Z`); // the scrape's date read as noon ET
    // The week being ranked: the first week whose last game is after the scrape.
    const w = sorted.find((wk) => wk.lastKickoff > at);
    if (w) (assigned.get(w.week) ?? assigned.set(w.week, []).get(w.week)!).push(d);
  }
  const chosen = new Map<number, string>();
  for (const w of sorted) {
    const list = assigned.get(w.week);
    if (!list?.length) continue;
    const before = list.filter((d) => new Date(`${d}${SCRAPE_RUN_UTC}`) < w.firstKickoff);
    chosen.set(w.week, before.length ? before[before.length - 1]! : list[0]!);
  }
  return chosen;
}

function mapEcrToWeeks(rows: EcrRow[], games: ScheduleGame[], index: PlayerIndex, facts: PlayerWeekFact[]): SeasonData["ecr"] {
  const weekStart = new Map<number, Date>();
  const weekEnd = new Map<number, Date>();
  for (const g of timedGames(games)) {
    if (!weekStart.has(g.week) || g.kickoff < weekStart.get(g.week)!) weekStart.set(g.week, g.kickoff);
    if (!weekEnd.has(g.week) || g.kickoff > weekEnd.get(g.week)!) weekEnd.set(g.week, g.kickoff);
  }
  const weeks = [...weekStart.keys()].map((week) => ({ week, firstKickoff: weekStart.get(week)!, lastKickoff: weekEnd.get(week)! }));
  const chosen = chooseWeeklyScrapes(rows.map((r) => r.scrapeDate), weeks);
  // Name index over this season's facts for players the crosswalk doesn't know by FantasyPros id.
  const nameToId = new Map<string, Set<string>>();
  for (const f of facts) {
    const k = `${normalizeName(f.name)}|${f.position}`;
    if (!nameToId.has(k)) nameToId.set(k, new Set());
    nameToId.get(k)!.add(f.id);
  }
  const out: SeasonData["ecr"] = new Map();
  for (const [w, d] of chosen) {
    const m = new Map<string, EcrRow & { id: string }>();
    for (const r of rows) {
      if (r.scrapeDate !== d) continue;
      let id: string | undefined;
      if (r.position === "DEF") {
        const t = r.team ?? defenseTeam(r.name);
        id = t ? `DEF:${t}` : undefined;
      } else {
        id = index.byId("fantasypros", r.fantasyprosId)?.gsisId;
        if (!id) {
          const c = nameToId.get(`${normalizeName(r.name)}|${r.position}`);
          if (c && c.size === 1) id = [...c][0];
        }
      }
      if (id) m.set(id, { ...r, id });
    }
    out.set(w, m);
  }
  return out;
}

/** Name index over a season's facts, for sources that carry names only (ESPN's cache, FantasyPros rows without an id). */
function nameIndex(facts: PlayerWeekFact[]): Map<string, Set<string>> {
  const nameToId = new Map<string, Set<string>>();
  for (const f of facts) {
    const k = `${normalizeName(f.name)}|${f.position}`;
    if (!nameToId.has(k)) nameToId.set(k, new Set());
    nameToId.get(k)!.add(f.id);
  }
  return nameToId;
}

function loadEspn(raw: string, season: number, weeks: number[], index: PlayerIndex, facts: PlayerWeekFact[]): SeasonData["espn"] {
  const out: SeasonData["espn"] = new Map();
  const names = nameIndex(facts);
  for (const w of weeks) {
    const f = join(raw, "espn", `espn_${season}_w${String(w).padStart(2, "0")}.json`);
    if (!existsSync(f)) continue;
    const m = new Map<string, StatLine>();
    for (const r of parseEspnProjections(JSON.parse(readFileSync(f, "utf8")), w)) {
      // Exact name + position: the crosswalk first (it knows retired and traded players), else this season's box scores.
      let id = index.byExactName(r.name, r.position)?.gsisId;
      if (!id) {
        const c = names.get(`${normalizeName(r.name)}|${r.position}`);
        if (c && c.size === 1) id = [...c][0];
      }
      if (id && !m.has(id)) m.set(id, r.stats);
    }
    out.set(w, m);
  }
  return out;
}

export const POSITIONS: FantasyPosition[] = ["QB", "RB", "WR", "TE", "K", "DEF"];
