/**
 * nflverse games.csv -> games with kickoff times and market lines.
 * spread_line > 0 means the HOME team is favored (nflverse convention), so
 *   home implied total = (total + spread) / 2, away implied total = (total - spread) / 2.
 */
import { type NflTeam, normalizeTeam } from "@fa/players";
import { type Row, num } from "./csv";

export interface Game {
  gameId: string;
  season: number;
  week: number;
  gameType: string;
  /** Kickoff in US Eastern wall-clock as nflverse gives it: "YYYY-MM-DD" + "HH:MM". */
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

export interface TeamGameView {
  team: NflTeam;
  opponent: NflTeam;
  home: boolean;
  kickoff: Date;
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

export function parseGames(rows: Iterable<Row>, season?: number): Game[] {
  const out: Game[] = [];
  for (const r of rows) {
    const s = num(r, "season");
    if (s === undefined || (season !== undefined && s !== season)) continue;
    const home = normalizeTeam(r.home_team);
    const away = normalizeTeam(r.away_team);
    if (!home || !away || !r.gameday) continue;
    const gametime = r.gametime || "13:00";
    out.push({
      gameId: r.game_id ?? `${s}_${r.week}_${away}_${home}`,
      season: s,
      week: num(r, "week") ?? 0,
      gameType: r.game_type ?? "REG",
      gameday: r.gameday,
      gametime,
      kickoff: easternToInstant(r.gameday, gametime),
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
  return out;
}

/** One game from each team's point of view. */
export function teamGames(games: readonly Game[]): Map<string, TeamGameView> {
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
