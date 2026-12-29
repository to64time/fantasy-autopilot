/**
 * The day's MLB games from MLB's Stats API (`/api/v1/schedule`, hydrated with the probable pitchers and the posted
 * lineups): what Gwinnett's daily lineup needs (docs/BASEBALL-LINEUPS.md). One request a day or two, for Kyle's own
 * fantasy team: MLBAM's "individual, non-commercial, non-bulk use" (the terms of SOURCES `mlbStatsApi`). The worker reads it through
 * the Browserless browser (`fetchJsonsInBrowser`), the same road as ESPN's injury list.
 *
 * Parsed against a real day (fixtures/baseball/mlb/schedule-2026-07-18.json, read Dec 11 2026: a split doubleheader,
 * a postponed game, every probable and lineup posted).
 */

export const MLB_SCHEDULE_FIELDS =
  "dates,date,games,gamePk,gameDate,officialDate,gameType,doubleHeader,gameNumber,status,detailedState,abstractGameState,startTimeTBD,teams,away,home,team,id,abbreviation,probablePitcher,fullName,lineups,homePlayers,awayPlayers,primaryPosition,venue";

/** The schedule for one day (YYYY-MM-DD, the games' official date), with probables and lineups. */
export function mlbScheduleUrl(date: string): string {
  return `https://statsapi.mlb.com/api/v1/schedule?sportId=1&date=${date}&hydrate=probablePitcher,lineups,team&fields=${MLB_SCHEDULE_FIELDS}`;
}

/** The fields of a range read: no lineups (only today's matter), the probables, venues and states. */
export const MLB_SCHEDULE_RANGE_FIELDS =
  "dates,date,games,gamePk,gameDate,officialDate,gameType,doubleHeader,gameNumber,status,detailedState,abstractGameState,startTimeTBD,teams,away,home,team,id,abbreviation,probablePitcher,fullName,venue";

/**
 * The regular season's games from `start` through `end` (YYYY-MM-DD), with the announced probables and venues: the
 * pitching plan's read (docs/BASEBALL-PITCHING.md). For the days already played, MLB's probable is the record of who
 * started (the probable threw his side's first pitch in 98%+ of 2024-2026's games: studies/PREREG-pitching-matchups-v1.md).
 */
export function mlbStartsScheduleUrl(start: string, end: string): string {
  return `https://statsapi.mlb.com/api/v1/schedule?sportId=1&gameType=R&startDate=${start}&endDate=${end}&hydrate=probablePitcher,team&fields=${MLB_SCHEDULE_RANGE_FIELDS}`;
}

/** The 30 clubs: MLB's team id and abbreviation, and the other spellings FODS uses for them (Dec 10 2026's rosters). */
export const MLB_TEAMS: ReadonlyArray<{ id: number; abbr: string; aliases: readonly string[] }> = [
  { id: 108, abbr: "LAA", aliases: ["ANA"] },
  { id: 109, abbr: "AZ", aliases: ["ARI", "ARZ"] },
  { id: 110, abbr: "BAL", aliases: [] },
  { id: 111, abbr: "BOS", aliases: [] },
  { id: 112, abbr: "CHC", aliases: [] },
  { id: 113, abbr: "CIN", aliases: [] },
  { id: 114, abbr: "CLE", aliases: [] },
  { id: 115, abbr: "COL", aliases: [] },
  { id: 116, abbr: "DET", aliases: [] },
  { id: 117, abbr: "HOU", aliases: [] },
  { id: 118, abbr: "KC", aliases: ["KCR"] },
  { id: 119, abbr: "LAD", aliases: [] },
  { id: 120, abbr: "WSH", aliases: ["WAS", "WSN"] },
  { id: 121, abbr: "NYM", aliases: [] },
  { id: 133, abbr: "ATH", aliases: ["OAK"] },
  { id: 134, abbr: "PIT", aliases: [] },
  { id: 135, abbr: "SD", aliases: ["SDP"] },
  { id: 136, abbr: "SEA", aliases: [] },
  { id: 137, abbr: "SF", aliases: ["SFG"] },
  { id: 138, abbr: "STL", aliases: [] },
  { id: 139, abbr: "TB", aliases: ["TBR"] },
  { id: 140, abbr: "TEX", aliases: [] },
  { id: 141, abbr: "TOR", aliases: [] },
  { id: 142, abbr: "MIN", aliases: [] },
  { id: 143, abbr: "PHI", aliases: [] },
  { id: 144, abbr: "ATL", aliases: [] },
  { id: 145, abbr: "CWS", aliases: ["CHW"] },
  { id: 146, abbr: "MIA", aliases: [] },
  { id: 147, abbr: "NYY", aliases: [] },
  { id: 158, abbr: "MIL", aliases: [] },
];

const BY_SPELLING = new Map<string, number>(MLB_TEAMS.flatMap((t) => [t.abbr, ...t.aliases].map((a) => [a, t.id] as [string, number])));

/**
 * MLB's team id for a club as FODS shows it ("ARI", "CHW", "SFG"). FODS's "BAL/PHI" (a player who moved) takes the last
 * club; "(N/A)", "FA" and anything unknown give undefined.
 */
export function mlbTeamId(spelling: string | undefined): number | undefined {
  const parts = (spelling ?? "").toUpperCase().split("/").map((s) => s.trim()).filter(Boolean);
  const last = parts[parts.length - 1];
  return last ? BY_SPELLING.get(last) : undefined;
}

export type MlbGameStatus = "scheduled" | "live" | "final" | "postponed" | "other";

export interface MlbGameSide {
  teamId: number;
  abbr: string;
  /** The probable starter (MLBAM id and name), when announced. */
  probable?: { id: number; name: string };
  /** The posted batting order (MLBAM ids, 1-9), when posted; undefined before. */
  lineup?: number[];
}

export interface MlbGame {
  gamePk: number;
  /** First pitch, ISO UTC. */
  start: string;
  /** The day the game counts for (YYYY-MM-DD). */
  officialDate: string;
  /** "R" regular season, "S" spring, "P"/"F"/"D"/"L"/"W" postseason, "E" exhibition. */
  gameType: string;
  status: MlbGameStatus;
  detailedState: string;
  /** "N", "Y" (a traditional doubleheader), "S" (a split one). */
  doubleHeader: string;
  gameNumber: number;
  startTimeTbd: boolean;
  /** MLB's venue id (the park), when the answer has it. */
  venueId?: number;
  away: MlbGameSide;
  home: MlbGameSide;
}

export interface MlbScheduleDay {
  date: string;
  games: MlbGame[];
}

const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
const s = (x: unknown) => (typeof x === "string" ? x : undefined);
const o = (x: unknown) => (x && typeof x === "object" ? (x as Record<string, unknown>) : undefined);

function statusOf(st: Record<string, unknown> | undefined): MlbGameStatus {
  const detailed = s(st?.detailedState) ?? "";
  if (/postponed|cancel|suspended/i.test(detailed)) return "postponed";
  const abstract = s(st?.abstractGameState);
  if (abstract === "Final") return "final";
  if (abstract === "Live") return "live";
  if (abstract === "Preview") return "scheduled";
  return "other";
}

function sideOf(raw: unknown, lineup: unknown): MlbGameSide | undefined {
  const side = o(raw);
  const team = o(side?.team);
  const id = n(team?.id);
  if (!id) return undefined;
  const pp = o(side?.probablePitcher);
  const ppId = n(pp?.id);
  const ids = Array.isArray(lineup) ? lineup.map((p) => n(o(p)?.id)).filter((x): x is number => x !== undefined) : [];
  return {
    teamId: id,
    abbr: s(team?.abbreviation) ?? MLB_TEAMS.find((t) => t.id === id)?.abbr ?? String(id),
    ...(ppId ? { probable: { id: ppId, name: s(pp?.fullName) ?? String(ppId) } } : {}),
    ...(ids.length ? { lineup: ids } : {}),
  };
}

/** The Stats API's schedule answer → the day's games. Throws on an answer that is not a schedule. */
export function parseMlbSchedule(json: unknown, date: string): MlbScheduleDay {
  return { date, games: parseMlbGames(json, date).filter((g) => g.officialDate === date) };
}

/** Every game of a schedule answer (one day or a range), in the answer's order. Throws on an answer that is not one. */
export function parseMlbGames(json: unknown, fallbackDate = ""): MlbGame[] {
  const root = o(json);
  if (!root || !Array.isArray(root.dates)) throw new Error("not an MLB schedule answer (no dates)");
  const games: MlbGame[] = [];
  for (const d of root.dates as unknown[]) {
    for (const g of (o(d)?.games as unknown[] | undefined) ?? []) {
      const game = o(g);
      const teams = o(game?.teams);
      const lineups = o(game?.lineups);
      const away = sideOf(teams?.away, lineups?.awayPlayers);
      const home = sideOf(teams?.home, lineups?.homePlayers);
      const gamePk = n(game?.gamePk);
      if (!game || !away || !home || !gamePk) continue;
      const st = o(game.status);
      const venueId = n(o(game.venue)?.id);
      games.push({
        gamePk,
        start: s(game.gameDate) ?? "",
        officialDate: s(game.officialDate) ?? s(o(d)?.date) ?? fallbackDate,
        gameType: s(game.gameType) ?? "",
        status: statusOf(st),
        detailedState: s(st?.detailedState) ?? "",
        doubleHeader: s(game.doubleHeader) ?? "N",
        gameNumber: n(game.gameNumber) ?? 1,
        startTimeTbd: st?.startTimeTBD === true,
        ...(venueId ? { venueId } : {}),
        away,
        home,
      });
    }
  }
  return games;
}

/** The day's games that will be played (or are being played): not postponed, regular season unless asked otherwise. */
export function playableGames(day: MlbScheduleDay, types: readonly string[] = ["R"]): MlbGame[] {
  return day.games.filter((g) => g.status !== "postponed" && g.status !== "other" && types.includes(g.gameType));
}

export interface TeamDay {
  /** Games the club plays today (2 on a doubleheader). */
  games: number;
  /**
   * First pitch of its first game with a set time (ISO UTC). A game MLB lists with `startTimeTBD` carries a placeholder
   * time, never read as a first pitch (audit B-44): a club whose games are all TBD gets the slate's earliest known
   * start, and "" when no game of the slate has a time.
   */
  firstPitch: string;
  /** True when none of the club's games has a set time: `firstPitch` is then the slate's, or "". */
  firstPitchTbd?: boolean;
  /** MLBAM ids of today's probable starters for the club, in game order. */
  probables: number[];
  /** MLBAM ids in a posted batting order (any of its games), and whether every one of its games has posted one. */
  lineup: Set<number>;
  lineupsPosted: boolean;
  /** How many of its games have a posted batting order. */
  postedGames: number;
  /**
   * Each posted batting order on its own, in game order (audit BUG-011: on a doubleheader `lineup` is the union of both,
   * so a hitter in one of them read as in both). Absent on a day built by hand: `lineup` alone then.
   */
  postedLineups?: Array<Set<number>>;
  opponents: number[];
  home: boolean[];
  /** Each game's venue id (MLB's), when known, in game order. */
  venues?: Array<number | undefined>;
  /** Each announced probable with his game's opponent, side and venue (the start's context). */
  starts?: Array<{ pitcher: number; opponent: number; home: boolean; venueId?: number }>;
}

/** Each club's day: games, first pitch, probables, posted lineups. */
export function teamDays(games: readonly MlbGame[]): Map<number, TeamDay> {
  const out = new Map<number, TeamDay>();
  const sorted = [...games].sort((a, b) => a.start.localeCompare(b.start) || a.gameNumber - b.gameNumber);
  const known = new Map<number, string>();
  for (const g of sorted) {
    for (const [side, other, home] of [
      [g.away, g.home, false],
      [g.home, g.away, true],
    ] as const) {
      const t: TeamDay = out.get(side.teamId) ?? { games: 0, firstPitch: "", probables: [], lineup: new Set<number>(), lineupsPosted: true, postedGames: 0, postedLineups: [], opponents: [], home: [], venues: [], starts: [] };
      t.games++;
      if (g.start && !g.startTimeTbd && (!known.has(side.teamId) || g.start < known.get(side.teamId)!)) known.set(side.teamId, g.start);
      if (side.probable) {
        t.probables.push(side.probable.id);
        t.starts!.push({ pitcher: side.probable.id, opponent: other.teamId, home, ...(g.venueId ? { venueId: g.venueId } : {}) });
      }
      if (side.lineup) {
        for (const id of side.lineup) t.lineup.add(id);
        t.postedLineups!.push(new Set(side.lineup));
        t.postedGames++;
      } else t.lineupsPosted = false;
      t.opponents.push(other.teamId);
      t.home.push(home);
      t.venues!.push(g.venueId);
      out.set(side.teamId, t);
    }
  }
  const slate = firstPitchOf(games) ?? "";
  for (const [id, t] of out) {
    const own = known.get(id);
    t.firstPitch = own ?? slate;
    if (!own) t.firstPitchTbd = true;
  }
  return out;
}

/** The day's first pitch with a set time (ISO UTC) among the given games; undefined on an off day or when every time is TBD. */
export function firstPitchOf(games: readonly MlbGame[]): string | undefined {
  return games.filter((g) => g.start && !g.startTimeTbd).map((g) => g.start).sort()[0];
}
