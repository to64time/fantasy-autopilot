/**
 * sportsdataverse espn_nba_schedules/nba_schedule_<season>.csv -> one row per game with its tip-off instant.
 * `game_date` is the Eastern calendar day (the NBA's and FODS's day), `date` the UTC instant.
 */
import { type Row, num, requireColumns, requireSomeRows } from "../csv";
import { ESPN_TEAM_IDS, type NbaTeam, normalizeNbaTeam } from "./teams";

export interface NbaGame {
  /** ESPN event id. */
  id: string;
  season: number;
  /** 1 preseason, 2 regular season, 3 postseason. */
  seasonType: number;
  /** Eastern calendar day, YYYY-MM-DD. */
  gameDate: string;
  tipoff: Date;
  /**
   * False when ESPN has not set the time yet (`time_valid` false: the instant is then midnight Eastern, a placeholder).
   * Absent or true: `tipoff` is the real one (audit BUG-117).
   */
  timeValid?: boolean;
  home: NbaTeam;
  away: NbaTeam;
  completed: boolean;
  homeScore?: number;
  awayScore?: number;
  /** ESPN's status (`status_type_name`: STATUS_SCHEDULED, STATUS_FINAL...), when the file has it. */
  status?: string;
}

/**
 * Statuses of a game that will not be played at its listed time (audit BUG-212): ESPN keeps the row, and a rescheduled
 * game comes back as STATUS_SCHEDULED on its new date. The parser drops them, so nothing counts them as a game.
 */
export const NBA_GAME_OFF_STATUSES: ReadonlySet<string> = new Set(["STATUS_POSTPONED", "STATUS_CANCELED", "STATUS_CANCELLED"]);

function teamOf(r: Row, side: "home" | "away"): NbaTeam | undefined {
  const id = num(r, `${side}_id`);
  return (id !== undefined && ESPN_TEAM_IDS[id]) || normalizeNbaTeam(r[`${side}_abbreviation`]);
}

/** The schedule file's columns the parser cannot work without (a list: any one of the spellings). */
export const NBA_SCHEDULE_COLUMNS = [["id", "game_id"], ["date", "start_date"], ["home_id", "home_abbreviation"], ["away_id", "away_abbreviation"]] as const;

export function parseNbaSchedule(rows: Iterable<Row>): NbaGame[] {
  const out: NbaGame[] = [];
  let seen = 0;
  for (const r of rows) {
    if (seen++ === 0) requireColumns("the NBA schedule (sportsdataverse)", r, NBA_SCHEDULE_COLUMNS);
    const id = r.id ?? r.game_id;
    const home = teamOf(r, "home");
    const away = teamOf(r, "away");
    const when = r.date ?? r.start_date;
    if (!id || !home || !away || !when) continue; // TBD placeholders (playoffs) have no teams
    const tipoff = new Date(when);
    if (Number.isNaN(tipoff.getTime())) continue;
    const status = (r.status_type_name ?? "").trim().toUpperCase() || undefined;
    if (status && NBA_GAME_OFF_STATUSES.has(status)) continue;
    const gameDate = r.game_date && /^\d{4}-\d{2}-\d{2}/.test(r.game_date) ? r.game_date.slice(0, 10) : easternDay(tipoff);
    const completed = (r.status_type_completed ?? "").toLowerCase() === "true";
    out.push({
      id,
      season: num(r, "season") ?? Number(gameDate.slice(0, 4)) + (Number(gameDate.slice(5, 7)) >= 7 ? 1 : 0),
      seasonType: num(r, "season_type") ?? 2,
      gameDate,
      tipoff,
      ...((r.time_valid ?? "").trim().toLowerCase() === "false" ? { timeValid: false } : {}),
      home,
      away,
      completed,
      homeScore: completed ? num(r, "home_score") : undefined,
      awayScore: completed ? num(r, "away_score") : undefined,
      ...(status ? { status } : {}),
    });
  }
  // Rows came in and none was a game: a renamed value or the wrong file, never "no games" (audit R-28).
  requireSomeRows("the NBA schedule (sportsdataverse)", seen, out.length);
  out.sort((a, b) => a.tipoff.getTime() - b.tipoff.getTime() || a.id.localeCompare(b.id));
  return out;
}

/** The Eastern calendar day of an instant (the NBA schedules by it). */
export function easternDay(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/**
 * The games on one Eastern day; `teams` is each team's tip-off that day (a doubleheader is impossible in the NBA).
 * `timeUnknown` is the teams whose game has no time yet (`timeValid` false): they play that day, but their `teams`
 * instant is a placeholder and must not be read as a tip-off (audit BUG-117; `knownTipoff`).
 */
export function gamesOn(games: readonly NbaGame[], gameDate: string, opts: { regularSeasonOnly?: boolean } = {}): { games: NbaGame[]; teams: Map<NbaTeam, Date>; timeUnknown: Set<NbaTeam> } {
  const day = games.filter((g) => g.gameDate === gameDate && (!opts.regularSeasonOnly || g.seasonType === 2));
  const teams = new Map<NbaTeam, Date>();
  const timeUnknown = new Set<NbaTeam>();
  for (const g of day) {
    teams.set(g.home, g.tipoff);
    teams.set(g.away, g.tipoff);
    if (g.timeValid === false) {
      timeUnknown.add(g.home);
      timeUnknown.add(g.away);
    }
  }
  return { games: day, teams, timeUnknown };
}

/** A team's tip-off that day when its time is set; undefined for no game and for a game whose time is still TBD. */
export function knownTipoff(day: Pick<ReturnType<typeof gamesOn>, "teams" | "timeUnknown">, team: NbaTeam | undefined): Date | undefined {
  return team && !day.timeUnknown.has(team) ? day.teams.get(team) : undefined;
}
