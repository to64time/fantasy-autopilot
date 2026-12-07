/**
 * ESPN's G League answers (league `nba-development`) read into player seasons, for `pnpm gleague:history`
 * (tools/gleague-history-pull.ts; the study: docs/GLEAGUE-RATING.md). Pure functions: no network, no files.
 *
 * What ESPN has (probed from Kyle's PC, Dec 6 2026): no G League season totals (core `statistics`, v3 `stats` and
 * `gamelog` all answer 404), so a season is summed from its box scores. The month scoreboard lists the games, each
 * game's `summary` has every player's line, and the league's athlete record has the date of birth and height. ESPN's
 * seasons start with 2018-19 (core `seasons` lists 2019 on; the 2017 and 2018 scoreboards are empty). The athlete id is
 * ESPN's one id for the player: the same id answers under `leagues/nba` (4585610 Kenneth Lofton Jr., 4065673 Tony
 * Bradley).
 */

/** ESPN's season key is the end year: 2019 = 2018-19. */
export const seasonLabel = (year: number): string => `${year - 1}-${String(year % 100).padStart(2, "0")}`;

/** The scoreboard months read for a season, October to April (`dates=YYYYMM`). */
export function seasonMonths(year: number): string[] {
  return [
    ...[10, 11, 12].map((m) => `${year - 1}${String(m).padStart(2, "0")}`),
    ...[1, 2, 3, 4].map((m) => `${year}${String(m).padStart(2, "0")}`),
  ];
}

/** The season types summed into a player season: the regular season and the Showcase Cup (ESPN: "Tip-Off Tournament"). */
export const INCLUDED_SEASON_TYPES: Readonly<Record<number, string>> = { 2: "regular season", 5: "Showcase Cup" };

export interface ScoreboardEvent {
  id: string;
  date: string;
  seasonYear: number;
  seasonType: number;
  completed: boolean;
  status: string;
}

/** The games on one month's scoreboard. */
export function parseScoreboard(body: unknown): ScoreboardEvent[] {
  const events = (body as { events?: unknown[] } | null)?.events;
  if (!Array.isArray(events)) throw new Error("scoreboard: no events array");
  return events.map((raw) => {
    const e = raw as { id?: string; date?: string; season?: { year?: number; type?: number }; status?: { type?: { completed?: boolean; name?: string } } };
    if (!e.id || !e.season?.year || !e.season.type) throw new Error(`scoreboard: an event without id or season (${JSON.stringify(raw).slice(0, 120)})`);
    return {
      id: String(e.id),
      date: e.date ?? "",
      seasonYear: Number(e.season.year),
      seasonType: Number(e.season.type),
      completed: e.status?.type?.completed === true,
      status: e.status?.type?.name ?? "",
    };
  });
}

export const STAT_FIELDS = ["min", "pts", "reb", "ast", "stl", "blk", "tov", "fgm", "fga", "fg3m", "fg3a", "ftm", "fta"] as const;
export type StatField = (typeof STAT_FIELDS)[number];
export type StatLine = Record<StatField, number>;

export interface GameLine extends StatLine {
  athleteId: string;
  name: string;
  teamId: string;
  team: string;
}

export interface BoxScore {
  eventId: string;
  seasonYear: number;
  seasonType: number;
  date: string;
  completed: boolean;
  /** Players who played: `didNotPlay` not true, and minutes above 0 or any other cell not zero. */
  lines: GameLine[];
  /** Listed but did not play (`didNotPlay`, or a row of "--" minutes and zeros: 296 of the first 682 games had one). */
  dnp: number;
  /** Rows that played but carry no ESPN athlete id (one name only): left out of every player season, listed. */
  unidentified: { team: string; name: string; min: number; pts: number }[];
}

/** A box cell: "32", "+8", "-19", "--" or "" (no value counts 0). */
function cell(v: string | undefined): number {
  if (v === undefined) return 0;
  const t = v.trim();
  if (t === "" || /^-+$/.test(t)) return 0;
  const n = Number(t);
  if (!Number.isFinite(n)) throw new Error(`box score: cell ${JSON.stringify(v)} is not a number`);
  return n;
}

/** A cell that says something happened: a number other than 0, or made-attempted other than "0-0". */
function nonZero(v: string | undefined): boolean {
  const t = (v ?? "").trim();
  if (t === "" || /^-+$/.test(t)) return false;
  const m = /^(\d+)-(\d+)$/.exec(t);
  if (m) return Number(m[1]) > 0 || Number(m[2]) > 0;
  const n = Number(t);
  return Number.isFinite(n) && n !== 0;
}

/** "7-14" → [7, 14]. */
function madeAttempted(v: string | undefined): [number, number] {
  const t = (v ?? "").trim();
  if (t === "" || /^-+$/.test(t)) return [0, 0];
  const m = /^(\d+)-(\d+)$/.exec(t);
  if (!m) throw new Error(`box score: made-attempted cell ${JSON.stringify(v)}`);
  return [Number(m[1]), Number(m[2])];
}

const NEEDED_KEYS = [
  "minutes",
  "points",
  "fieldGoalsMade-fieldGoalsAttempted",
  "threePointFieldGoalsMade-threePointFieldGoalsAttempted",
  "freeThrowsMade-freeThrowsAttempted",
  "rebounds",
  "assists",
  "turnovers",
  "steals",
  "blocks",
] as const;

/**
 * Every player's line from a game's `summary?event=` answer. The columns are found by ESPN's `keys`, never by position;
 * a box without one of them throws (ESPN changed its format: the run stops rather than guess).
 */
export function parseBoxScore(body: unknown): BoxScore {
  const s = body as {
    header?: { id?: string; season?: { year?: number; type?: number }; competitions?: { date?: string; status?: { type?: { completed?: boolean } } }[] };
    boxscore?: { players?: unknown[] };
  } | null;
  const header = s?.header;
  if (!header?.id || !header.season?.year || !header.season.type) throw new Error("box score: no header");
  const comp = header.competitions?.[0];
  const out: BoxScore = {
    eventId: String(header.id),
    seasonYear: Number(header.season.year),
    seasonType: Number(header.season.type),
    date: comp?.date ?? "",
    completed: comp?.status?.type?.completed === true,
    lines: [],
    dnp: 0,
    unidentified: [],
  };
  for (const rawTeam of s?.boxscore?.players ?? []) {
    const t = rawTeam as {
      team?: { id?: string; abbreviation?: string };
      statistics?: { keys?: string[]; athletes?: { athlete?: { id?: string; displayName?: string; shortName?: string }; didNotPlay?: boolean; stats?: string[] }[] }[];
    };
    const group = (t.statistics ?? []).find((g) => g.keys?.includes("minutes"));
    if (!group) {
      if ((t.statistics ?? []).some((g) => (g.athletes ?? []).length > 0)) throw new Error(`box score ${out.eventId}: players without a minutes column`);
      continue;
    }
    const keys = group.keys ?? [];
    const at: Record<string, number> = {};
    for (const k of NEEDED_KEYS) {
      const i = keys.indexOf(k);
      if (i < 0) throw new Error(`box score ${out.eventId}: no "${k}" column (keys: ${keys.join(",")})`);
      at[k] = i;
    }
    for (const a of group.athletes ?? []) {
      const id = a.athlete?.id;
      const stats = a.stats ?? [];
      // ESPN lists some benched players with didNotPlay false, "--" minutes and zeros: a game only when something happened.
      const played = a.didNotPlay !== true && stats.length > 0 && (cell(stats[at.minutes!]) > 0 || stats.some((v, i) => i !== at.minutes && nonZero(v)));
      if (!played) {
        out.dnp++;
        continue;
      }
      if (!id) {
        out.unidentified.push({ team: t.team?.abbreviation ?? "", name: a.athlete?.displayName ?? a.athlete?.shortName ?? "", min: cell(stats[at.minutes!]), pts: cell(stats[at.points!]) });
        continue;
      }
      const [fgm, fga] = madeAttempted(stats[at["fieldGoalsMade-fieldGoalsAttempted"]!]);
      const [fg3m, fg3a] = madeAttempted(stats[at["threePointFieldGoalsMade-threePointFieldGoalsAttempted"]!]);
      const [ftm, fta] = madeAttempted(stats[at["freeThrowsMade-freeThrowsAttempted"]!]);
      out.lines.push({
        athleteId: String(id),
        name: a.athlete?.displayName ?? "",
        teamId: String(t.team?.id ?? ""),
        team: t.team?.abbreviation ?? "",
        min: cell(stats[at.minutes!]),
        pts: cell(stats[at.points!]),
        reb: cell(stats[at.rebounds!]),
        ast: cell(stats[at.assists!]),
        stl: cell(stats[at.steals!]),
        blk: cell(stats[at.blocks!]),
        tov: cell(stats[at.turnovers!]),
        fgm,
        fga,
        fg3m,
        fg3a,
        ftm,
        fta,
      });
    }
  }
  return out;
}

export interface AthleteBio {
  id: string;
  name: string;
  /** YYYY-MM-DD, or "" when ESPN has none. */
  dateOfBirth: string;
  /** Inches, or undefined when ESPN has none. */
  heightIn: number | undefined;
}

/**
 * The league's athlete record (`sports.core.api.espn.com/.../leagues/nba-development/athletes/<id>`). ESPN writes a
 * birth date as that day's midnight Pacific in UTC ("1998-01-08T08:00Z"), so the date is the first ten characters.
 */
export function parseAthleteBio(body: unknown): AthleteBio {
  const a = body as { id?: string | number; fullName?: string; displayName?: string; dateOfBirth?: string; height?: number } | null;
  if (!a?.id) throw new Error("athlete: no id");
  const dob = typeof a.dateOfBirth === "string" && /^\d{4}-\d{2}-\d{2}/.test(a.dateOfBirth) ? a.dateOfBirth.slice(0, 10) : "";
  const h = typeof a.height === "number" && a.height > 0 ? a.height : undefined;
  return { id: String(a.id), name: a.fullName ?? a.displayName ?? "", dateOfBirth: dob, heightIn: h };
}

export interface PlayerSeason extends StatLine {
  seasonYear: number;
  athleteId: string;
  name: string;
  games: number;
  gamesRegular: number;
  gamesCup: number;
  /** Team abbreviations in the order he first played for each. */
  teams: string[];
}

/** Sums box-score lines into player seasons (regular season and Showcase Cup games only). */
export function addToSeasons(seasons: Map<string, PlayerSeason>, box: BoxScore): void {
  if (!(box.seasonType in INCLUDED_SEASON_TYPES)) return;
  for (const l of box.lines) {
    const key = `${box.seasonYear}|${l.athleteId}`;
    let p = seasons.get(key);
    if (!p) {
      p = { seasonYear: box.seasonYear, athleteId: l.athleteId, name: l.name, games: 0, gamesRegular: 0, gamesCup: 0, teams: [], min: 0, pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, tov: 0, fgm: 0, fga: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0 };
      seasons.set(key, p);
    }
    p.games++;
    if (box.seasonType === 5) p.gamesCup++;
    else p.gamesRegular++;
    if (l.name) p.name = l.name;
    if (l.team && !p.teams.includes(l.team)) p.teams.push(l.team);
    for (const f of STAT_FIELDS) p[f] += l[f];
  }
}

export const CSV_COLUMNS = [
  "season",
  "season_year",
  "espn_athlete_id",
  "name",
  "date_of_birth",
  "height_in",
  "games",
  "games_regular",
  "games_cup",
  "minutes",
  "pts",
  "reb",
  "ast",
  "stl",
  "blk",
  "tov",
  "fgm",
  "fga",
  "fg3m",
  "fg3a",
  "ftm",
  "fta",
  "teams",
] as const;

function csvCell(v: string | number | undefined): string {
  const s = v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The CSV, one row per player season, sorted by season then ESPN id (numeric); LF line ends. */
export function playerSeasonsCsv(seasons: Iterable<PlayerSeason>, bios: ReadonlyMap<string, AthleteBio>): string {
  const rows = [...seasons].sort((a, b) => a.seasonYear - b.seasonYear || Number(a.athleteId) - Number(b.athleteId) || a.athleteId.localeCompare(b.athleteId));
  const lines = [CSV_COLUMNS.join(",")];
  for (const p of rows) {
    const bio = bios.get(p.athleteId);
    const minutes = Math.round(p.min * 10) / 10;
    const values: (string | number | undefined)[] = [
      seasonLabel(p.seasonYear),
      p.seasonYear,
      p.athleteId,
      bio?.name || p.name,
      bio?.dateOfBirth ?? "",
      bio?.heightIn,
      p.games,
      p.gamesRegular,
      p.gamesCup,
      minutes,
      p.pts,
      p.reb,
      p.ast,
      p.stl,
      p.blk,
      p.tov,
      p.fgm,
      p.fga,
      p.fg3m,
      p.fg3a,
      p.ftm,
      p.fta,
      p.teams.join("|"),
    ];
    lines.push(values.map(csvCell).join(","));
  }
  return `${lines.join("\n")}\n`;
}
