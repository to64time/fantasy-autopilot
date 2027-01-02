/**
 * Rest-of-season value for NBA players (the Hawks' dynasty league): the projection summed over the team's remaining
 * regular-season games, so trades Kyle weighs on WordPress have a number behind them. Not a forecast layer of its own:
 * E[points | plays] is today's fitted projection without the day's context (home, back-to-back, opponent average out),
 * and P(plays) per remaining game follows the rules below. The injury rules are **assumptions** (ESPN's injury history
 * starts in Sep 2026, so nothing can be fitted yet) and are data here so a later study can replace them:
 *   OUT  — misses the next `OUT.missGames` team games, then the untagged rate;
 *   GTD, unknown and any other tag — his next game at today's factor (`availabilityFactor`, the daily table: GTD by
 *          ESPN's cue word, probable 0.95, questionable 0.56, doubtful 0.03, else 0.5; unknown 0.75), then the untagged
 *          rate (audit BUG-062: one table for today and the rest of season; BUG-030 of Dec 27: no longer "GTD 0.5");
 *   OFS  — 0 for the season;
 *   none — `rosPlayRate` (round 3 B: half the 3-game and half the 20-game played share) when history exists, else 1.
 * Also returned: the value over the next `horizonDays` (the current and next matchup).
 */
import type { NbaGame, NbaInjuryRow, NbaPlayerGame, NbaTeam } from "@fa/ingest";
import { type NbaFit, nbaSeasonOfDay, projectNba, rosPlayRate } from "@fa/models";
import type { Ruleset } from "@fa/rules";
import { availabilityFactor } from "./expected";

export const ROS_INJURY_ASSUMPTIONS = {
  OUT: { missGames: 5 },
  note: "Assumptions, not fitted (docs/NBA-MODEL.md): ESPN injury snapshots exist only from Sep 2026. Any other tag plays his next game at the daily table's factor (AVAILABILITY_FACTOR).",
} as const;

export interface RosPlayerInput {
  id: string;
  name: string;
  team?: NbaTeam;
  position: string;
  history: readonly NbaPlayerGame[];
  injury?: NbaInjuryRow;
  onIl?: boolean;
  appearances?: readonly boolean[];
  /** Depth-rank prior in minutes for a player with no games (`DEPTH_RANK_MINUTES`), already resolved by the caller. */
  priorMinutes?: number;
}

export interface RosPlayerValue {
  id: string;
  name: string;
  team?: NbaTeam;
  gamesRemaining: number;
  /** E[points | plays] from the projection, no context. */
  perGame: number;
  /** Mean P(plays) over the remaining games under the rules above. */
  pPlay: number;
  ros: number;
  /** Games and value within `horizonDays` from `date` (inclusive of today). */
  horizonGames: number;
  horizon: number;
  note: string;
}

export interface RosInput {
  ruleset: Ruleset;
  fit: NbaFit;
  schedule: readonly NbaGame[];
  /** Eastern day; games on or after it count. */
  date: string;
  horizonDays?: number;
  players: readonly RosPlayerInput[];
}

/** Remaining regular-season game days per team, from `date` on, ascending. */
export function remainingGames(schedule: readonly NbaGame[], date: string): Map<NbaTeam, string[]> {
  const out = new Map<NbaTeam, string[]>();
  for (const g of schedule) {
    if (g.seasonType !== 2 || g.gameDate < date) continue;
    for (const t of [g.home, g.away]) {
      const list = out.get(t);
      if (list) list.push(g.gameDate);
      else out.set(t, [g.gameDate]);
    }
  }
  for (const list of out.values()) list.sort();
  return out;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function nbaRestOfSeason(input: RosInput): RosPlayerValue[] {
  const games = remainingGames(input.schedule, input.date);
  const horizonEnd = addDays(input.date, input.horizonDays ?? 7);
  const out: RosPlayerValue[] = [];
  for (const p of input.players) {
    const dates = p.team ? games.get(p.team) ?? [] : [];
    const projection = projectNba({ ruleset: input.ruleset, position: p.position, history: p.history, fit: input.fit, season: nbaSeasonOfDay(input.date) });
    let perGame = projection?.expected ?? 0;
    let note = projection ? `${perGame.toFixed(1)}/g` : "no games on record";
    if (!projection && p.priorMinutes !== undefined) {
      perGame = p.priorMinutes * input.fit.params.league.pointsPerMinute;
      note = `${perGame.toFixed(1)}/g (depth prior)`;
    }
    const healthy = input.fit.params.appearance && p.appearances?.length ? rosPlayRate(p.appearances, input.fit.params) : 1;
    const status = p.injury?.fantasyStatus;
    const comment = p.injury?.comment;
    // P(plays) per remaining game, in order.
    const pByGame = dates.map((_, i) => {
      if (p.onIl && i === 0) return 0; // on IL today: at least today is lost; the tag says the rest
      if (status === "OFS") return 0;
      if (status === "OUT") return i < ROS_INJURY_ASSUMPTIONS.OUT.missGames ? 0 : healthy;
      // GTD, "unknown" (an ESPN status the feed does not map, e.g. Questionable) or any other tag: the next game at the
      // daily table's factor, as today's expectation has it (audit BUG-062), then the untagged rate.
      if (status) return i === 0 ? availabilityFactor(status, comment) : healthy;
      return healthy;
    });
    const ros = pByGame.reduce((s, q) => s + q * perGame, 0);
    const horizonIdx = dates.map((d, i) => (d < horizonEnd ? i : -1)).filter((i) => i >= 0);
    const horizon = horizonIdx.reduce((s, i) => s + pByGame[i]! * perGame, 0);
    const pPlay = dates.length ? pByGame.reduce((s, q) => s + q, 0) / dates.length : 0;
    const why = status ? `${status}${status === "OUT" ? ` (misses ${ROS_INJURY_ASSUMPTIONS.OUT.missGames}, assumed)` : status === "OFS" ? " (out for the season)" : ` (next game ${availabilityFactor(status, comment).toFixed(2)}, assumed)`}` : healthy < 1 ? `P(plays) ${healthy.toFixed(2)}` : "healthy";
    out.push({ id: p.id, name: p.name, team: p.team, gamesRemaining: dates.length, perGame, pPlay, ros: Math.round(ros * 10) / 10, horizonGames: horizonIdx.length, horizon: Math.round(horizon * 10) / 10, note: `${note}; ${why}; ${dates.length} games left${p.team ? "" : "; no team"}` });
  }
  return out.sort((a, b) => b.ros - a.ros || a.name.localeCompare(b.name));
}
