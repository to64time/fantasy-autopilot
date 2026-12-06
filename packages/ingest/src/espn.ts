/**
 * ESPN weekly stat-line projections -> canonical stat lines, keyed by name and position.
 *
 * Two shapes are accepted:
 * 1. ESPN's public kona endpoint (`lm-api-reads.fantasy.espn.com/.../leaguedefaults/3?view=kona_player_info
 *    &scoringPeriodId=<week>`): `{ players: [{ player: { fullName, defaultPositionId, stats: [{ statSourceId,
 *    scoringPeriodId, stats: { "<statId>": value } }] } }] }`; the projected line is the stats entry with
 *    statSourceId 1 for the week.
 * 2. The cached rows the ATMFL repo stores per week (`data/sources/espn_<season>_w<WW>.json`):
 *    `[{ name, pos, stats: { pass_yd, ... } }]` in Sleeper-style keys.
 * QB/RB/WR/TE only: ESPN's kona view carries no kicker or defense stat lines we can score.
 * The endpoint is refused by the cloud sandbox's network policy (Oct 2026); verify from the worker or Kyle's machine.
 */
import type { StatLine } from "@fa/core";
import { type FantasyPosition, normalizePosition } from "@fa/players";
import { sleeperStatsToCanonical } from "./sleeper";

export interface EspnRow {
  /** ESPN's athlete id (kona rows only; the ATMFL cache has none). */
  espnId?: string;
  name: string;
  position: FantasyPosition;
  stats: StatLine;
}

/** ESPN stat id -> Sleeper-style key (the ATMFL mapping, verified on its 2024-2026 cache). */
export const ESPN_STAT_IDS: Readonly<Record<string, string>> = {
  "3": "pass_yd", "4": "pass_td", "20": "pass_int", "19": "pass_2pt",
  "23": "rush_att", "24": "rush_yd", "25": "rush_td", "26": "rush_2pt",
  "58": "rec_tgt", "53": "rec", "42": "rec_yd", "43": "rec_td", "44": "rec_2pt",
};
const ESPN_POSITIONS: Readonly<Record<number, FantasyPosition>> = { 1: "QB", 2: "RB", 3: "WR", 4: "TE" };

export function parseEspnProjections(json: unknown, week?: number): EspnRow[] {
  if (Array.isArray(json)) return parseCachedRows(json);
  const players = (json as { players?: unknown })?.players;
  if (!Array.isArray(players)) throw new Error("ESPN payload has neither a players array nor cached rows");
  const out: EspnRow[] = [];
  for (const p of players as Array<{ player?: Record<string, unknown> }>) {
    const pl = p.player;
    if (!pl) continue;
    const position = ESPN_POSITIONS[Number(pl.defaultPositionId)];
    const name = typeof pl.fullName === "string" ? pl.fullName : undefined;
    if (!position || !name) continue;
    const entries = Array.isArray(pl.stats) ? (pl.stats as Array<Record<string, unknown>>) : [];
    const st = entries.find((s) => s.statSourceId === 1 && (week === undefined || s.scoringPeriodId === week));
    const raw = st?.stats as Record<string, unknown> | undefined;
    if (!raw) continue;
    const sleeperKeyed: Record<string, number> = {};
    for (const [id, key] of Object.entries(ESPN_STAT_IDS)) {
      const v = raw[id];
      if (typeof v === "number" && Number.isFinite(v)) sleeperKeyed[key] = v;
    }
    if (!Object.keys(sleeperKeyed).length) continue;
    out.push({ ...(pl.id !== undefined && pl.id !== null ? { espnId: String(pl.id) } : {}), name, position, stats: sleeperStatsToCanonical(sleeperKeyed) });
  }
  return out;
}

function parseCachedRows(rows: unknown[]): EspnRow[] {
  const out: EspnRow[] = [];
  for (const r of rows as Array<Record<string, unknown>>) {
    const position = normalizePosition(typeof r.pos === "string" ? r.pos : undefined);
    const name = typeof r.name === "string" ? r.name : undefined;
    const stats = r.stats;
    if (!position || !name || !stats || typeof stats !== "object") continue;
    out.push({ name, position, stats: sleeperStatsToCanonical(stats as Record<string, number | null | undefined>) });
  }
  return out;
}
