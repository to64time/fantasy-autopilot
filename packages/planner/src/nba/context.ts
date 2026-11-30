/**
 * The day's context for the NBA projection (docs/NBA-MODEL.md → M3 and A1), built from the free sources the planner
 * already holds: the schedule and every player's box-score history.
 *   `nbaDayContexts`  — per team playing on `date`: home/away, back-to-back (played the day before), and the opponent's
 *                       allowed points relative to the league (EW over its games before `date`).
 *   `nbaAppearances`  — for one player: played / not in each of his team's recent games before `date` (newest last),
 *                       the input of the appearance rate that stands in for P(plays) when ESPN lists no tag; team
 *                       games past the box scores' latest day (`latestBoxDay`) are not misses (audit BUG-025).
 */
import type { NbaGame, NbaPlayerGame, NbaTeam } from "@fa/ingest";
import { type NbaContext, allowedFactor, allowedOnDay, emptyTeamAllowed, pointsOf, stepTeamAllowed } from "@fa/models";
import type { Ruleset } from "@fa/rules";

/** Team games the backtest's appearance history keeps (packages/backtest/src/nba.ts → APPEARANCE_HISTORY). */
export const APPEARANCE_GAMES = 20;

function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export function nbaDayContexts(schedule: readonly NbaGame[], date: string, box: Iterable<NbaPlayerGame>, ruleset: Ruleset, halfLife = 20): Map<NbaTeam, NbaContext> {
  // Fold every regular-season game day before `date` into the teams' allowed points.
  const byDay = new Map<string, NbaPlayerGame[]>();
  for (const g of box) {
    if (g.seasonType !== 2 || g.gameDate >= date) continue;
    const list = byDay.get(g.gameDate);
    if (list) list.push(g);
    else byDay.set(g.gameDate, [g]);
  }
  const allowed = emptyTeamAllowed(halfLife);
  for (const day of [...byDay.keys()].sort()) stepTeamAllowed(allowed, allowedOnDay(byDay.get(day)!, (g) => pointsOf(ruleset, "G", g)));
  const yesterday = dayBefore(date);
  const playedYesterday = new Set<NbaTeam>();
  for (const g of schedule) if (g.seasonType === 2 && g.gameDate === yesterday) playedYesterday.add(g.home).add(g.away);
  const out = new Map<NbaTeam, NbaContext>();
  for (const g of schedule) {
    if (g.seasonType !== 2 || g.gameDate !== date) continue;
    out.set(g.home, { home: true, backToBack: playedYesterday.has(g.home), opponentAllowed: allowedFactor(allowed, g.away) });
    out.set(g.away, { home: false, backToBack: playedYesterday.has(g.away), opponentAllowed: allowedFactor(allowed, g.home) });
  }
  return out;
}

/**
 * The latest game day with any box-score row before `date`, across every player's history (sportsdataverse's player
 * box file can lag its schedule's `completed` flag by a day). `nbaAppearances` stops its team games there.
 */
export function latestBoxDay(history: ReadonlyMap<string, readonly NbaPlayerGame[]> | Iterable<NbaPlayerGame>, date: string): string | undefined {
  let latest: string | undefined;
  const lists: Iterable<Iterable<NbaPlayerGame>> = history instanceof Map ? (history as ReadonlyMap<string, readonly NbaPlayerGame[]>).values() : [history as Iterable<NbaPlayerGame>];
  for (const list of lists) for (const g of list) if (g.gameDate < date && (!latest || g.gameDate > latest)) latest = g.gameDate;
  return latest;
}

/**
 * Played / not for each of `team`'s completed regular-season games before `date`, from the player's first box row with
 * that team on (a player who just changed teams, with no row for the new one yet, falls back to his own last rows).
 * Newest last; at most `keep` entries (APPEARANCE_GAMES, or the fit's `appearanceHistory`: audit BUG-122). Empty when
 * nothing is known.
 *
 * `boxThrough` (`latestBoxDay` over the whole league's box scores): team games after it are left out, not counted as
 * missed. A completed game the box file has not caught up with says nothing about the player (audit BUG-025: a lagging
 * file read every healthy player on a team that played as "did not play", about 0.91 → 0.66 P(plays)). Callers that
 * hold the league's box scores should pass it; without it every completed schedule game counts, as before.
 */
export function nbaAppearances(history: readonly NbaPlayerGame[], team: NbaTeam | undefined, schedule: readonly NbaGame[], date: string, boxThrough?: string, keep: number = APPEARANCE_GAMES): boolean[] {
  const played = (g: NbaPlayerGame) => !g.dnp && (g.stats.min ?? 0) > 0;
  const regular = history.filter((g) => g.seasonType === 2);
  const withTeam = team ? regular.filter((g) => g.team === team && g.gameDate < date).sort((a, b) => a.gameDate.localeCompare(b.gameDate)) : [];
  if (!team || !withTeam.length) {
    return regular
      .filter((g) => g.gameDate < date)
      .sort((a, b) => a.gameDate.localeCompare(b.gameDate))
      .slice(-keep)
      .map(played);
  }
  const first = withTeam[0]!.gameDate;
  const rowByDate = new Map(withTeam.map((g) => [g.gameDate, g]));
  const teamDates = schedule
    .filter((g) => g.seasonType === 2 && g.completed && g.gameDate >= first && g.gameDate < date && (!boxThrough || g.gameDate <= boxThrough) && (g.home === team || g.away === team))
    .map((g) => g.gameDate)
    .sort();
  return teamDates.slice(-keep).map((d) => {
    const row = rowByDate.get(d);
    return !!row && played(row);
  });
}
