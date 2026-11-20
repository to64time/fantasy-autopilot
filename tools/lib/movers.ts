/**
 * Who is a mover on a given night, for D4 (docs/NBA-MODEL.md → "D4"): a player whose team differs from the team of his
 * previous regular-season row (played or not, any earlier season in the data), and how many games he has played for
 * the new team counting tonight's (`g` = 1 on his first game played for it). A player with no earlier row is not a mover.
 */
import type { NbaPlayerGame } from "@fa/ingest";

export interface MoverAt {
  /** Games played for the new team, tonight's included when he plays tonight (1 = his first). */
  g: number;
  /** A change between seasons, or within one (a trade). */
  kind: "summer" | "in-season";
}

export interface MoverIndex {
  /** The player on `date` (a YYYY-MM-DD game day) for `team` (his team tonight; else his row's, else his last one). */
  at(athleteId: string, date: string, team?: string): MoverAt | undefined;
}

interface Rows {
  dates: string[];
  teams: string[];
  seasons: number[];
  /** Played rows for the current team since the latest change, this row included; undefined before any change. */
  since: (number | undefined)[];
  kind: ("summer" | "in-season" | undefined)[];
}

export function moverIndex(games: readonly NbaPlayerGame[]): MoverIndex {
  const by = new Map<string, NbaPlayerGame[]>();
  for (const g of games) {
    if (g.seasonType !== 2 || !g.team) continue;
    (by.get(g.athleteId) ?? by.set(g.athleteId, []).get(g.athleteId)!).push(g);
  }
  const index = new Map<string, Rows>();
  for (const [id, list] of by) {
    list.sort((a, b) => (a.gameDate === b.gameDate ? a.gameId.localeCompare(b.gameId) : a.gameDate.localeCompare(b.gameDate)));
    const rows: Rows = { dates: [], teams: [], seasons: [], since: [], kind: [] };
    for (let i = 0; i < list.length; i++) {
      const r = list[i]!;
      const played = !r.dnp && (r.stats.min ?? 0) > 0;
      const prev = i > 0 ? rows : undefined;
      let since = prev ? rows.since[i - 1] : undefined;
      let kind = prev ? rows.kind[i - 1] : undefined;
      if (prev && rows.teams[i - 1] !== r.team) {
        since = 0;
        kind = rows.seasons[i - 1] !== r.season ? "summer" : "in-season";
      }
      if (since !== undefined && played) since += 1;
      rows.dates.push(r.gameDate);
      rows.teams.push(r.team!);
      rows.seasons.push(r.season);
      rows.since.push(since);
      rows.kind.push(kind);
    }
    index.set(id, rows);
  }
  return {
    at(athleteId, date, team) {
      const rows = index.get(athleteId);
      if (!rows) return undefined;
      // j: his last row before tonight.
      let lo = 0;
      let hi = rows.dates.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (rows.dates[mid]! < date) lo = mid + 1;
        else hi = mid;
      }
      const j = lo - 1;
      if (j < 0) return undefined;
      const tonight = rows.dates[lo] === date ? lo : undefined;
      const tonightTeam = team ?? (tonight !== undefined ? rows.teams[tonight] : rows.teams[j]);
      if (tonightTeam !== rows.teams[j]) {
        const season = tonight !== undefined ? rows.seasons[tonight]! : rows.seasons[j]!;
        return { g: 1, kind: season !== rows.seasons[j] ? "summer" : "in-season" };
      }
      const since = rows.since[j];
      return since === undefined ? undefined : { g: since + 1, kind: rows.kind[j]! };
    },
  };
}
