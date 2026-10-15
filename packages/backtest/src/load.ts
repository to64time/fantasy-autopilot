/**
 * Point-in-time data for the backtest, from the raw downloads in data/raw (gitignored).
 * Everything is keyed so that a week's forecast can only see rows from before that week.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { StatLine } from "@fa/core";
import { type EcrRow, type Game, type InjuryRow, type RosterStatusRow, parseCsv, parseEcrHistoryWeekly, parseEspnProjections, parseExpectedPoints, parseGames, parseInjuries, parseSnapCounts, parseWeeklyEcr, parseWeeklyRosters, teamGames, type TeamGameView } from "@fa/ingest";
import { type PlayerWeekFact, attachSnaps, defenseFacts, expectedUsageFacts, playerFacts } from "@fa/models";
import { type FantasyPosition, PlayerIndex, fixtureCrosswalkPath, indexFromCrosswalkFile, normalizeName, defenseTeam } from "@fa/players";
import { requireRuleset, type Ruleset } from "@fa/rules";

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
}

export interface Loaded {
  ruleset: Ruleset;
  index: PlayerIndex;
  games: Game[];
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
    const ecr = mapEcrToWeeks(ecrAll.filter((r) => r.scrapeDate.startsWith(String(season))), seasonGames, index, facts);
    const ros = mapEcrToWeeks(rosAll.filter((r) => r.scrapeDate.startsWith(String(season))), seasonGames, index, facts);
    const espn = loadEspn(raw, season, weeks, index, facts);
    const dualListed = dualListedIds(ecrRaw.filter((r) => (r.scrape_date ?? "").startsWith(String(season))), index);
    out.set(season, { season, facts, byWeek, byPlayer, expected, expectedByPlayer, injuries, rosters, ecr, ros, espn, teamGames: teamGames(seasonGames), weeks, dualListed });
  }
  return { ruleset, index, games, seasons: out };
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

/** The rest-of-season positional pages and the position each one ranks (the overall `ro` page and the preseason cheatsheets are left out). */
const ROS_PAGES: Record<string, string> = { "ros-qb": "QB", "ros-ppr-rb": "RB", "ros-ppr-wr": "WR", "ros-ppr-te": "TE", "ros-k": "K", "ros-dst": "DST" };

/** A row of a positional ROS page for a player of that page's own position (a back listed on the WR page as well keeps his RB-page row only). */
export function isRosPositionalRow(r: Readonly<Record<string, string | undefined>>): boolean {
  if (r.ecr_type !== "rp") return false;
  const page = /(?:^|\/)(ros-[a-z-]+?)(?:\.php)?$/.exec(r.fp_page ?? "")?.[1];
  const pos = page ? ROS_PAGES[page] : undefined;
  return !!pos && (r.pos ?? "").trim().toUpperCase() === pos;
}

/**
 * Assign each FantasyPros scrape to the week it ranks: the week whose games start after the scrape
 * date and before the next scrape. Multiple scrapes in one week: the latest one before the week's
 * first Sunday. Players are matched to nflverse ids by fantasypros id, else exact name + position.
 */
function mapEcrToWeeks(rows: EcrRow[], games: Game[], index: PlayerIndex, facts: PlayerWeekFact[]): SeasonData["ecr"] {
  const weekStart = new Map<number, Date>();
  const weekEnd = new Map<number, Date>();
  for (const g of games) {
    if (!weekStart.has(g.week) || g.kickoff < weekStart.get(g.week)!) weekStart.set(g.week, g.kickoff);
    if (!weekEnd.has(g.week) || g.kickoff > weekEnd.get(g.week)!) weekEnd.set(g.week, g.kickoff);
  }
  const weeks = [...weekStart.keys()].sort((a, b) => a - b);
  const dates = [...new Set(rows.map((r) => r.scrapeDate))].sort();
  const dateToWeek = new Map<string, number>();
  for (const d of dates) {
    const at = new Date(`${d}T16:00:00Z`); // scrapes land Friday around noon ET
    // The week being ranked: the first week whose last game is after the scrape.
    const w = weeks.find((wk) => weekEnd.get(wk)! > at);
    if (w !== undefined) dateToWeek.set(d, w);
  }
  // Latest scrape per week.
  const chosen = new Map<number, string>();
  for (const [d, w] of dateToWeek) if (!chosen.has(w) || chosen.get(w)! < d) chosen.set(w, d);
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
