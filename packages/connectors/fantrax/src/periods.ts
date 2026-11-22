/**
 * The league's matchup periods, as `getStandings` lists them (`displayedLists.periods`, verified on Kyle's capture of
 * Oct 21 2026: fixtures/hawks/fantrax/standings-2026-10-21.json). Labels come in two shapes, "1 (Oct 20 - Oct 21)" for
 * a two-day period and "5 (Wed Oct 28)" for a one-day one; the year is not printed, so it is counted from the season's
 * first calendar year and rolled over when a month goes backwards (Dec -> Jan). Lineup periods are daily and separate
 * (`FantraxRoster.period`); these are the head-to-head scoring windows the matchup odds should cover.
 */
import type { FantraxClient } from "./api";

export interface MatchupPeriod {
  period: number;
  /** First and last day, YYYY-MM-DD, inclusive. */
  start: string;
  end: string;
  /** Every day of the period, start to end. */
  dates: string[];
  label: string;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MONTH_DAY = /([A-Za-z]{3})[a-z]*\s+(\d{1,2})/g;

export class PeriodParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PeriodParseError";
  }
}

const pad = (n: number): string => String(n).padStart(2, "0");

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

function daysBetween(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) {
    out.push(d);
    if (out.length > 31) throw new PeriodParseError(`period ${start} - ${end} is longer than a month`);
  }
  return out;
}

/**
 * `displayedLists.periods` of a getStandings response -> the periods in order. `seasonStartYear` is the calendar year
 * the season opens in (2026 for NBA_SEASON 2027).
 */
export function parseMatchupPeriods(data: unknown, seasonStartYear: number): MatchupPeriod[] {
  const lists = (data as { displayedLists?: { periods?: unknown } } | undefined)?.displayedLists;
  const raw = lists?.periods;
  if (!Array.isArray(raw) || raw.length === 0) throw new PeriodParseError("no displayedLists.periods in getStandings");
  const out: MatchupPeriod[] = [];
  let year = seasonStartYear;
  let lastMonth = 0;
  for (const item of raw as Array<{ object1?: unknown; object2?: unknown }>) {
    const period = Number(item.object1);
    const label = typeof item.object2 === "string" ? item.object2 : "";
    if (!Number.isInteger(period) || !label) throw new PeriodParseError(`unreadable period entry ${JSON.stringify(item)}`);
    const inside = label.match(/\(([^)]*)\)/)?.[1] ?? "";
    const found = [...inside.matchAll(MONTH_DAY)].map((m) => ({ month: MONTHS[m[1]!.toLowerCase()] ?? 0, day: Number(m[2]) }));
    if (found.length === 0 || found.length > 2 || found.some((f) => f.month === 0)) throw new PeriodParseError(`unreadable period label "${label}"`);
    const iso = found.map((f) => {
      if (f.month < lastMonth) year += 1; // the season crossed into the next calendar year
      lastMonth = f.month;
      return `${year}-${pad(f.month)}-${pad(f.day)}`;
    });
    const start = iso[0]!;
    const end = iso[1] ?? start;
    if (end < start) throw new PeriodParseError(`period ${period} ends before it starts ("${label}")`);
    out.push({ period, start, end, dates: daysBetween(start, end), label });
  }
  return out;
}

/** The period a day falls in, if any (days between seasons, e.g. the All-Star break, have none). */
export function matchupPeriodFor(periods: MatchupPeriod[], date: string): MatchupPeriod | undefined {
  return periods.find((p) => p.start <= date && date <= p.end);
}

/** The matchup periods from Fantrax (`getStandings`, a read already on the allow list). */
export async function fetchMatchupPeriods(client: FantraxClient, seasonStartYear: number): Promise<MatchupPeriod[]> {
  return parseMatchupPeriods(await client.call("getStandings"), seasonStartYear);
}

/** One team's line in the standings (`tableList[0]` of getStandings, the combined H2H table). */
export interface StandingsRow {
  teamId: string;
  name: string;
  /** Fantrax's rank in the combined table. */
  rank: number;
  wins: number;
  losses: number;
  ties: number;
  pointsFor: number;
  pointsAgainst: number;
  /**
   * Fantrax's "% Playoffs" column, 0-1, when it shows one. In this league it is the chance of **winning the division**,
   * not of making the playoffs: the column adds up to 100% inside each of the six NBA divisions in both captures
   * (Oct 21 2026, every team 0-0; Nov 21 2026, the 32-3 Pelicans 54% and the 30-5 Grizzlies 46% in the Southwest), so
   * Fantrax counts only the six division winners. The league's playoffs are the NBA's (CBA Pg. 4: 6 seeds and a 7-10
   * play-in per conference), so this is never shown or used as a playoff chance.
   */
  divisionOdds?: number;
}

/**
 * The standings from a getStandings response (verified on Kyle's capture of Oct 21 2026): the first table's columns are
 * read by their keys (win, loss, tie, pointsFor, pointsAgainst, and playoffOdds as `divisionOdds`), the rank and team from
 * the fixed cells.
 */
export function parseStandings(data: unknown): StandingsRow[] {
  const table = (data as { tableList?: Array<{ header?: { cells?: Array<{ key?: string }> }; rows?: Array<{ cells?: Array<{ content?: string }>; fixedCells?: Array<{ content?: string; teamId?: string }> }> }> } | undefined)?.tableList?.[0];
  if (!table?.rows?.length) throw new PeriodParseError("no standings table in getStandings");
  const keys = (table.header?.cells ?? []).map((c) => c.key ?? "");
  const num = (s: string | undefined) => {
    const n = Number(String(s ?? "").replace(/[,%]/g, ""));
    return Number.isFinite(n) ? n : 0;
  };
  return table.rows.map((r) => {
    const team = r.fixedCells?.find((c) => c.teamId);
    if (!team?.teamId) throw new PeriodParseError("a standings row without a team id");
    const cell = (key: string) => r.cells?.[keys.indexOf(key)]?.content;
    const odds = cell("playoffOdds");
    return {
      teamId: team.teamId,
      name: team.content ?? team.teamId,
      rank: num(r.fixedCells?.[0]?.content),
      wins: num(cell("win")),
      losses: num(cell("loss")),
      ties: num(cell("tie")),
      pointsFor: num(cell("pointsFor")),
      pointsAgainst: num(cell("pointsAgainst")),
      ...(odds && /%/.test(odds) ? { divisionOdds: num(odds) / 100 } : {}),
    };
  });
}

/** The standings and the matchup periods from one getStandings read. */
export async function fetchStandings(client: FantraxClient, seasonStartYear: number): Promise<{ standings: StandingsRow[]; periods: MatchupPeriod[] }> {
  const data = await client.call("getStandings");
  return { standings: parseStandings(data), periods: parseMatchupPeriods(data, seasonStartYear) };
}
