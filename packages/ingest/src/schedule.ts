/**
 * nflverse games.csv -> games with kickoff times and market lines.
 * spread_line > 0 means the HOME team is favored (nflverse convention), so
 *   home implied total = (total + spread) / 2, away implied total = (total - spread) / 2.
 */
import { type NflTeam, normalizeTeam } from "@fa/players";
import { type Row, num, requireColumns, requireSomeRows } from "./csv";

export interface Game {
  gameId: string;
  season: number;
  week: number;
  gameType: string;
  /** Kickoff in US Eastern wall-clock as nflverse gives it: "YYYY-MM-DD" + "HH:MM" ("" when the time is not set). */
  gameday: string;
  gametime: string;
  /** Kickoff as an instant, derived from gameday + gametime in America/New_York. */
  kickoff: Date;
  home: NflTeam;
  away: NflTeam;
  homeScore?: number;
  awayScore?: number;
  spread?: number;
  total?: number;
  roof?: string;
  temp?: number;
  wind?: number;
}

/**
 * A game as the schedule file has it: the kickoff is absent when the file's time is blank or not a time ("NA", "TBD":
 * a flexed or final-week game the NFL has not timed yet). Never a guessed 1:00 PM, and never a throw that fails every
 * other week's parse (audit R-27). `Game` is a game whose kickoff is known; `timedGames` narrows to those.
 */
export type ScheduleGame = Omit<Game, "kickoff"> & { kickoff?: Date };

/**
 * The NFL week now: that of the next regular-season game not kicked off; undefined after the last one. The one copy:
 * the daily planner's bookings and the Yahoo executors' first read of a new season (audit BUG-067 of Dec 27 2026).
 */
export function upcomingWeek(games: readonly Game[], now: Date): number | undefined {
  let next: Game | undefined;
  for (const g of games) if (g.gameType === "REG" && g.kickoff > now && (!next || g.kickoff < next.kickoff)) next = g;
  return next?.week;
}

/** The games with a known kickoff: what bookings, locks and "has it kicked off" may use. */
export function timedGames(games: readonly ScheduleGame[]): Game[] {
  return games.filter((g): g is Game => g.kickoff !== undefined);
}

/**
 * Regular-season games with no kickoff time whose day (Eastern) is from yesterday to `days` ahead of `now`: the ones a
 * booking run would have scheduled a check for, which it must alert about instead.
 */
export function untimedGamesSoon(games: readonly ScheduleGame[], now: Date, days = 7): ScheduleGame[] {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const from = day(now.getTime() - 86_400_000);
  const to = day(now.getTime() + days * 86_400_000);
  return untimedGames(games).filter((g) => g.gameType === "REG" && g.gameday >= from && g.gameday <= to);
}

/** The games whose kickoff time the schedule does not give: nothing can be booked for them, so the caller alerts. */
export function untimedGames(games: readonly ScheduleGame[]): ScheduleGame[] {
  return games.filter((g) => g.kickoff === undefined);
}

export interface TeamGameView {
  team: NflTeam;
  opponent: NflTeam;
  home: boolean;
  /** Absent when the schedule does not give the game's time yet. */
  kickoff?: Date;
  gameId: string;
  /** Points the market expects this team to score. */
  impliedTotal?: number;
  /** Positive when this team is favored. */
  favoredBy?: number;
  total?: number;
  roof?: string;
  wind?: number;
  final: boolean;
  pointsAllowed?: number;
}

/** The schedule file's columns the parser cannot work without. */
export const GAMES_COLUMNS = ["season", "week", "gameday", "gametime", "home_team", "away_team"] as const;

/** "HH:MM" in 24-hour time, as nflverse writes a kickoff; anything else (blank, "NA", "TBD") is no time. */
const CLOCK = /^([01]?\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The kickoff instant, or undefined when the day or the time is not one (audit R-27). */
export function kickoffOf(gameday: string | undefined, gametime: string | undefined): Date | undefined {
  const day = (gameday ?? "").trim();
  const time = (gametime ?? "").trim();
  if (!DAY.test(day) || !CLOCK.test(time)) return undefined;
  const at = easternToInstant(day, time);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

export function parseGames(rows: Iterable<Row>, season?: number): ScheduleGame[] {
  const out: ScheduleGame[] = [];
  let seen = 0;
  for (const r of rows) {
    if (seen++ === 0) requireColumns("the NFL schedule (nflverse games.csv)", r, GAMES_COLUMNS);
    const s = num(r, "season");
    if (s === undefined || (season !== undefined && s !== season)) continue;
    const home = normalizeTeam(r.home_team);
    const away = normalizeTeam(r.away_team);
    if (!home || !away || !r.gameday) continue;
    const kickoff = kickoffOf(r.gameday, r.gametime);
    const gametime = kickoff ? r.gametime!.trim() : "";
    out.push({
      gameId: r.game_id ?? `${s}_${r.week}_${away}_${home}`,
      season: s,
      week: num(r, "week") ?? 0,
      gameType: r.game_type ?? "REG",
      gameday: r.gameday,
      gametime,
      ...(kickoff ? { kickoff } : {}),
      home,
      away,
      homeScore: num(r, "home_score"),
      awayScore: num(r, "away_score"),
      spread: num(r, "spread_line"),
      total: num(r, "total_line"),
      roof: r.roof || undefined,
      temp: num(r, "temp"),
      wind: num(r, "wind"),
    });
  }
  // Rows came in and none was a game of any season: a renamed value or the wrong file, never "no games" (audit R-28).
  if (season === undefined) requireSomeRows("the NFL schedule (nflverse games.csv)", seen, out.length);
  return out;
}

/** One game from each team's point of view. */
export function teamGames(games: readonly ScheduleGame[]): Map<string, TeamGameView> {
  const out = new Map<string, TeamGameView>();
  for (const g of games) {
    const final = g.homeScore !== undefined && g.awayScore !== undefined;
    const base = { kickoff: g.kickoff, gameId: g.gameId, total: g.total, roof: g.roof, wind: g.wind, final };
    const homeImplied = g.total !== undefined && g.spread !== undefined ? (g.total + g.spread) / 2 : undefined;
    const awayImplied = g.total !== undefined && g.spread !== undefined ? (g.total - g.spread) / 2 : undefined;
    out.set(`${g.season}|${g.week}|${g.home}`, { ...base, team: g.home, opponent: g.away, home: true, impliedTotal: homeImplied, favoredBy: g.spread, pointsAllowed: g.awayScore });
    out.set(`${g.season}|${g.week}|${g.away}`, { ...base, team: g.away, opponent: g.home, home: false, impliedTotal: awayImplied, favoredBy: g.spread !== undefined ? -g.spread : undefined, pointsAllowed: g.homeScore });
  }
  return out;
}

/** Eastern wall-clock -> UTC instant, handling daylight saving by asking Intl for the offset. */
export function easternToInstant(day: string, time: string): Date {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const [hh, mm] = time.split(":").map(Number) as [number, number];
  // First guess: treat as UTC, then correct by the zone offset at that instant (iterate once for DST edges).
  let guess = Date.UTC(y, m - 1, d, hh, mm);
  for (let i = 0; i < 2; i++) {
    const offsetMin = zoneOffsetMinutes("America/New_York", new Date(guess));
    guess = Date.UTC(y, m - 1, d, hh, mm) - offsetMin * 60_000;
  }
  return new Date(guess);
}

function zoneOffsetMinutes(tz: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - at.getTime()) / 60_000);
}
