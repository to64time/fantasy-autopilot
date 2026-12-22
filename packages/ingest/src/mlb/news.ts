/**
 * What MLB's own Stats API says about a set of players, for Gwinnett's news watch (docs/BASEBALL-NEWS.md): every
 * transaction at every level (injured lists, call-ups, options, trades, signings, releases), the clubs and their
 * levels, where each player is now (`parseMlbPeople` in transactions.ts), a pitcher's usage over a window, the games and
 * posted lineups over a window, and a name search for a player no file links. Same terms and road as the schedule
 * (SOURCES `mlbStatsApi`: Kyle's personal fantasy use, a few requests a day, through the Browserless browser from the
 * worker).
 *
 * A transaction's `date` is the day MLB announced it; `effectiveDate` can be earlier (a retroactive IL placement) or
 * later (a transfer to the 60-day list). News goes by the announcement (the projection thread's rule, Dec 2026: an IL
 * fact is known when it is announced, never at its effective date).
 *
 * Parsed against real answers (fixtures/baseball/mlb/news-*.json, read Dec 16 2026).
 */
import { type MlbGame, parseMlbGames } from "./schedule";

const o = (x: unknown) => (x && typeof x === "object" ? (x as Record<string, unknown>) : undefined);
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
const str = (x: unknown) => (typeof x === "string" ? x : undefined);

/* ------------------------------------------------------------ transactions ------------------------------------------------------------ */

export const MLB_TRANSACTION_FIELDS = "transactions,id,person,id,fullName,fromTeam,id,name,toTeam,id,name,date,effectiveDate,typeCode,typeDesc,description";

/** Every move at every level (majors, minors, winter and independent leagues) announced from `start` to `end`. */
export function mlbAllTransactionsUrl(start: string, end: string = start): string {
  return `https://statsapi.mlb.com/api/v1/transactions?startDate=${start}&endDate=${end}&fields=${MLB_TRANSACTION_FIELDS}`;
}

export interface MlbTransaction {
  id: number;
  mlbam: number;
  name: string;
  /** YYYY-MM-DD: the day MLB announced it. */
  date: string;
  /** YYYY-MM-DD: the day it counts from, when MLB gives one. */
  effectiveDate?: string;
  /** MLB's type code (SC, OPT, CU, SE, DES, OUT, REL, TR, SFA, DFA = declared free agency, ...). */
  code: string;
  type: string;
  fromTeam?: { id: number; name: string };
  toTeam?: { id: number; name: string };
  description: string;
}

const teamOf = (x: unknown): { id: number; name: string } | undefined => {
  const t = o(x);
  const id = num(t?.id);
  return id ? { id, name: str(t?.name) ?? String(id) } : undefined;
};

/**
 * The Stats API's transactions answer → one row per player and transaction (a trade lists each player on its own row
 * under one id), oldest first; rows without a player (cash, future considerations) are left out.
 */
export function parseMlbTransactions(json: unknown): MlbTransaction[] {
  const root = o(json);
  if (!root || !Array.isArray(root.transactions)) throw new Error("not an MLB transactions answer (no transactions)");
  const out: MlbTransaction[] = [];
  const seen = new Set<string>();
  for (const raw of root.transactions as unknown[]) {
    const t = o(raw);
    const person = o(t?.person);
    const mlbam = num(person?.id);
    const id = num(t?.id);
    const date = str(t?.date)?.slice(0, 10);
    if (!t || !mlbam || !id || !date) continue;
    const key = `${id}|${mlbam}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const effective = str(t.effectiveDate)?.slice(0, 10);
    const from = teamOf(t.fromTeam);
    const to = teamOf(t.toTeam);
    out.push({
      id,
      mlbam,
      name: str(person?.fullName) ?? String(mlbam),
      date,
      ...(effective ? { effectiveDate: effective } : {}),
      code: str(t.typeCode) ?? "",
      type: str(t.typeDesc) ?? "",
      ...(from ? { fromTeam: from } : {}),
      ...(to ? { toTeam: to } : {}),
      description: (str(t.description) ?? "").replace(/\s+/g, " ").trim(),
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
}

/* ------------------------------------------------------------ clubs and levels ------------------------------------------------------------ */

/** The Stats API's sport ids for the affiliated levels. */
export const MLB_LEVELS: Readonly<Record<number, { label: string; rank: number }>> = {
  1: { label: "MLB", rank: 6 },
  11: { label: "Triple-A", rank: 5 },
  12: { label: "Double-A", rank: 4 },
  13: { label: "High-A", rank: 3 },
  14: { label: "Single-A", rank: 2 },
  16: { label: "Rookie", rank: 1 },
};

export interface MlbClub {
  id: number;
  name: string;
  abbr?: string;
  /** 1 MLB, 11 AAA, 12 AA, 13 High-A, 14 Single-A, 16 Rookie. */
  sportId: number;
  /** The MLB club it belongs to (its own id for an MLB club). */
  orgId?: number;
}

/** Every affiliated club of a season, majors to rookie ball (about 230). */
export function mlbClubsUrl(season: number): string {
  return `https://statsapi.mlb.com/api/v1/teams?sportIds=1,11,12,13,14,16&season=${season}&fields=teams,id,name,abbreviation,sport,id,parentOrgId`;
}

export function parseMlbClubs(json: unknown): Map<number, MlbClub> {
  const teams = o(json)?.teams;
  if (!Array.isArray(teams)) throw new Error("not an MLB teams answer (no teams)");
  const out = new Map<number, MlbClub>();
  for (const raw of teams) {
    const t = o(raw);
    const id = num(t?.id);
    const sportId = num(o(t?.sport)?.id);
    if (!t || !id || !sportId) continue;
    const parent = num(t.parentOrgId);
    const abbr = str(t.abbreviation);
    out.set(id, { id, name: str(t.name) ?? String(id), ...(abbr ? { abbr } : {}), sportId, ...(sportId === 1 ? { orgId: id } : parent ? { orgId: parent } : {}) });
  }
  return out;
}

/* ------------------------------------------------------------ pitchers' appearances ------------------------------------------------------------ */

export interface MlbAppearance {
  /** YYYY-MM-DD, the game's day. */
  date: string;
  teamId?: number;
  started: boolean;
  saves: number;
  holds: number;
  /** He finished the game for his club. */
  finished: boolean;
  outs: number;
}

/** Pitchers' MLB game logs from `start` to `end` (both included), one request for up to ~150 of them. */
export function mlbPitchingLogsUrl(ids: readonly number[], start: string, end: string): string {
  const list = [...new Set(ids)].filter((i) => Number.isInteger(i) && i > 0).sort((a, b) => a - b);
  return `https://statsapi.mlb.com/api/v1/people?personIds=${list.join(",")}&hydrate=stats(group=[pitching],type=[gameLog],startDate=${start},endDate=${end})&fields=people,id,stats,splits,date,team,id,sport,id,stat,gamesStarted,gamesPitched,saves,holds,gamesFinished,outs`;
}

/**
 * Each pitcher's MLB appearances over the window, oldest first (a split with another sport id, the minors, is left
 * out); a pitcher with none is left out.
 */
export function parseMlbPitchingLogs(json: unknown): Map<number, MlbAppearance[]> {
  const out = new Map<number, MlbAppearance[]>();
  for (const raw of (o(json)?.people as unknown[] | undefined) ?? []) {
    const p = o(raw);
    const id = num(p?.id);
    if (!p || !id) continue;
    const apps: MlbAppearance[] = [];
    for (const s of (p.stats as unknown[] | undefined) ?? []) {
      for (const sp of (o(s)?.splits as unknown[] | undefined) ?? []) {
        const split = o(sp);
        const sport = num(o(split?.sport)?.id);
        const date = str(split?.date)?.slice(0, 10);
        if (!split || !date || (sport !== undefined && sport !== 1)) continue;
        const st = o(split.stat);
        if ((num(st?.gamesPitched) ?? 1) < 1) continue;
        const teamId = num(o(split.team)?.id);
        apps.push({ date, ...(teamId ? { teamId } : {}), started: (num(st?.gamesStarted) ?? 0) > 0, saves: num(st?.saves) ?? 0, holds: num(st?.holds) ?? 0, finished: (num(st?.gamesFinished) ?? 0) > 0, outs: num(st?.outs) ?? 0 });
      }
    }
    if (apps.length) out.set(id, apps.sort((a, b) => a.date.localeCompare(b.date)));
  }
  return out;
}

/* ------------------------------------------------------------ games over a window ------------------------------------------------------------ */

/** Regular-season games from `start` to `end` with the probable (on a final game: the listed starter) and the lineups. */
export function mlbScheduleRangeUrl(start: string, end: string): string {
  return `https://statsapi.mlb.com/api/v1/schedule?sportId=1&startDate=${start}&endDate=${end}&gameType=R&hydrate=lineups,probablePitcher&fields=dates,date,games,gamePk,gameDate,officialDate,gameType,doubleHeader,gameNumber,status,detailedState,abstractGameState,teams,away,home,team,id,probablePitcher,id,fullName,lineups,homePlayers,awayPlayers,id`;
}

/** Every game of a schedule answer over several days, oldest first. */
export function parseMlbScheduleRange(json: unknown): MlbGame[] {
  const root = o(json);
  if (!root || !Array.isArray(root.dates)) throw new Error("not an MLB schedule answer (no dates)");
  // One parse of the answer, then each listed day's own games (it used to be parsed again per day: audit B-44).
  const days = new Set((root.dates as unknown[]).map((d) => str(o(d)?.date)).filter((d): d is string => !!d));
  const games = parseMlbGames(json).filter((g) => days.has(g.officialDate));
  return games.sort((a, b) => a.officialDate.localeCompare(b.officialDate) || a.start.localeCompare(b.start) || a.gameNumber - b.gameNumber);
}

/* ------------------------------------------------------------ a name with no id ------------------------------------------------------------ */

export interface MlbPersonHit {
  id: number;
  fullName: string;
  active: boolean;
  birthDate?: string;
  /** The club he is with now and its MLB organization. */
  clubId?: number;
  orgId?: number;
}

/** The Stats API's people search by name (every level). */
export function mlbPeopleSearchUrl(name: string): string {
  return `https://statsapi.mlb.com/api/v1/people/search?names=${encodeURIComponent(name)}&hydrate=currentTeam&fields=people,id,fullName,active,birthDate,currentTeam,id,parentOrgId`;
}

export function parseMlbPeopleSearch(json: unknown): MlbPersonHit[] {
  const out: MlbPersonHit[] = [];
  for (const raw of (o(json)?.people as unknown[] | undefined) ?? []) {
    const p = o(raw);
    const id = num(p?.id);
    if (!p || !id) continue;
    const team = o(p.currentTeam);
    const clubId = num(team?.id);
    const orgId = num(team?.parentOrgId) ?? clubId;
    const birthDate = str(p.birthDate);
    out.push({ id, fullName: str(p.fullName) ?? String(id), active: p.active !== false, ...(birthDate ? { birthDate } : {}), ...(clubId ? { clubId } : {}), ...(orgId ? { orgId } : {}) });
  }
  return out;
}

/* ------------------------------------------------------------ ESPN's injury list ------------------------------------------------------------ */

/**
 * ESPN's live MLB injury list (Kyle's card, Dec 16 2026, "Yes, add ESPN's notes": day-to-day injuries and the
 * offseason's surgery news, which MLB's own API does not carry; SOURCES `espnMlbInjuriesLive`). Read only through the
 * Browserless browser, in the news watch's one connection; the `site.web.api` host is its other address.
 */
export const ESPN_MLB_INJURIES = "https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/injuries";
export const ESPN_MLB_INJURIES_MIRROR = "https://site.web.api.espn.com/apis/site/v2/sports/baseball/mlb/injuries";

export interface EspnMlbInjury {
  /** ESPN's athlete id (from the player card link). */
  athleteId: string;
  name: string;
  /** ESPN's club abbreviation ("ARI", "CHW", "SF"). */
  team?: string;
  position?: string;
  /** ESPN's words: "Day-To-Day", "10-Day-IL", "60-Day-IL", "Out", ... */
  status: string;
  /** When ESPN last wrote the note (ISO). */
  date: string;
  /** "Elbow", with the side and "Surgery" when ESPN gives them. */
  injury?: string;
  /** YYYY-MM-DD: ESPN's expected return. */
  returnDate?: string;
  /** One sentence. */
  comment?: string;
  /** ESPN's longer note. */
  detail?: string;
}

/** How many clubs the injury list's answer names: 0 for an answer with no club in it (an empty `injuries`, audit B-58). */
export function espnMlbInjuryTeams(json: unknown): number {
  const teams = o(json)?.injuries;
  return Array.isArray(teams) ? teams.filter((t) => Array.isArray(o(t)?.injuries)).length : 0;
}

/**
 * The injury list's answer → one row per player (the newest note when one appears twice); undefined when the answer is
 * not the list (a refusal page, a changed shape), so the caller says it was not read. Never throws on an odd entry.
 */
export function parseEspnMlbInjuries(json: unknown): EspnMlbInjury[] | undefined {
  const teams = o(json)?.injuries;
  if (!Array.isArray(teams)) return undefined;
  const byId = new Map<string, EspnMlbInjury>();
  for (const t of teams) {
    for (const raw of (o(t)?.injuries as unknown[] | undefined) ?? []) {
      const e = o(raw);
      const athlete = o(e?.athlete);
      if (!e || !athlete) continue;
      const links = Array.isArray(athlete.links) ? (athlete.links as unknown[]) : [];
      const fromLink = links.map((l) => str(o(l)?.href)?.match(/\/id\/(\d+)/)?.[1]).find(Boolean);
      const athleteId = str(athlete.id) ?? (num(athlete.id) !== undefined ? String(athlete.id) : undefined) ?? fromLink;
      const name = str(athlete.displayName);
      const date = str(e.date);
      if (!athleteId || !name || !date || Number.isNaN(Date.parse(date))) continue;
      const d = o(e.details);
      // ESPN sometimes gives the same word as type and detail ("Concussion", "Concussion"): say it once (Dec 22 2026).
      const injury = [str(d?.side) && !/not specified/i.test(str(d?.side)!) ? str(d?.side) : undefined, str(d?.type), str(d?.detail)]
        .filter((x): x is string => !!x)
        .filter((x, i, all) => all.findIndex((y) => y.toLowerCase() === x.toLowerCase()) === i)
        .join(" ");
      const ret = str(d?.returnDate)?.slice(0, 10);
      const team = str(o(athlete.team)?.abbreviation);
      const position = str(o(athlete.position)?.abbreviation);
      const row: EspnMlbInjury = {
        athleteId,
        name,
        ...(team ? { team } : {}),
        ...(position ? { position } : {}),
        status: str(e.status) ?? str(o(e.type)?.description) ?? "",
        date: new Date(date).toISOString(),
        ...(injury ? { injury } : {}),
        ...(ret && /^\d{4}-\d{2}-\d{2}$/.test(ret) ? { returnDate: ret } : {}),
        ...(str(e.shortComment)?.trim() ? { comment: str(e.shortComment)!.trim() } : {}),
        ...(str(e.longComment)?.trim() ? { detail: str(e.longComment)!.trim() } : {}),
      };
      const had = byId.get(athleteId);
      if (!had || had.date < row.date) byId.set(athleteId, row);
    }
  }
  return [...byId.values()];
}
