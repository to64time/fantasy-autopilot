/**
 * Matchup odds for the Hawks' head-to-head points matchups (two-day periods on Fantrax): both sides' best legal lineup
 * each day on expectation, each starter's points drawn from his own spread, summed over the period, P(my total > theirs).
 * A decision layer on the daily projection, not a fitted forecast: the spread is each player's own recent variability
 * (`nbaPointsSd`, EW over his last games, scaled to the projection), independence between players is assumed, and the
 * opponent is assumed to set his best lineup. Seeded, so a run is reproducible.
 */
import { seededRandom } from "@fa/core";
import type { NbaGame, NbaPlayerGame, NbaTeam } from "@fa/ingest";
import type { Ruleset } from "@fa/rules";
import { pointsOf, regularSeasonOnly } from "@fa/models";
import { type DailyPlayer, planDailyLineup } from "./daily";
import { remainingGames } from "./ros";

/** EW standard deviation of a player's points per game played (half-life `halfLife` games), as a ratio to his mean. */
export function nbaPointsSd(history: readonly NbaPlayerGame[], ruleset: Ruleset, position: string, halfLife = 15): { sd: number; mean: number; games: number } | undefined {
  const d = halfLife > 0 ? Math.pow(0.5, 1 / halfLife) : 1; // 0 = a flat mean, as in the projection
  let w = 0;
  let s1 = 0;
  let s2 = 0;
  let games = 0;
  for (const g of regularSeasonOnly(history).sort((a, b) => a.gameDate.localeCompare(b.gameDate))) {
    if (g.dnp || (g.stats.min ?? 0) <= 0) continue;
    const x = pointsOf(ruleset, position, g);
    w = w * d + 1;
    s1 = s1 * d + x;
    s2 = s2 * d + x * x;
    games += 1;
  }
  if (games < 3) return undefined;
  const mean = s1 / w;
  const variance = Math.max(0, s2 / w - mean * mean);
  return { sd: Math.sqrt(variance), mean, games };
}

export interface MatchupPlayer {
  id: string;
  name: string;
  positions: string[];
  team?: NbaTeam;
  /** E[points | plays] per game and P(plays) per game (today's values held over the period). */
  perGame: number;
  pPlay: number;
  /** Spread of points when he plays; defaults to `DEFAULT_SD_RATIO` × perGame. */
  sd?: number;
  /** IR players are never started. */
  onIr?: boolean;
  /**
   * Days his team plays by the schedule that do not count for him: Fantrax showed no game in his row on the day it was
   * read (a postponed game, a trade), and the lineup takes Fantrax's word (audit BUG-007 of Dec 27 2026).
   */
  noGameOn?: readonly string[];
}

export const DEFAULT_SD_RATIO = 0.45;

export interface MatchupInput {
  ruleset: Ruleset;
  /** The schedule (regular season) or, instead, each team's game dates. */
  schedule?: readonly NbaGame[];
  teamGames?: ReadonlyMap<NbaTeam, readonly string[]>;
  /** Period days, Eastern, inclusive. */
  dates: string[];
  me: readonly MatchupPlayer[];
  them: readonly MatchupPlayer[];
  draws?: number;
  seed?: number;
  /** Multiplier on every player's spread (1 = as given). */
  sdScale?: number;
  /** A shared shock per side and draw: one Normal × `shock` × the side's expected total, added to it (S5 in NBA-MODEL.md → Round 3). */
  shock?: number;
}

export interface MatchupSide {
  expected: number;
  /** Per day: the starters chosen on expectation. */
  days: Array<{ date: string; starters: Array<{ id: string; name: string; expected: number }> }>;
  p10: number;
  p90: number;
}

export interface MatchupOdds {
  pWin: number;
  me: MatchupSide;
  them: MatchupSide;
  draws: number;
  seed: number;
}

export function matchupOdds(input: MatchupInput): MatchupOdds {
  const draws = input.draws ?? 10_000;
  const seed = input.seed ?? 20261021;
  const games = input.teamGames ?? remainingGames(input.schedule ?? [], input.dates[0] ?? "0000-00-00");
  const plays = (p: MatchupPlayer, date: string) => !!p.team && !p.noGameOn?.includes(date) && (games.get(p.team) ?? []).includes(date);
  const sdScale = input.sdScale ?? 1;
  const shock = input.shock ?? 0;
  // Each side's starters per day on expectation.
  const side = (players: readonly MatchupPlayer[]) => {
    const days = input.dates.map((date) => {
      const daily: DailyPlayer[] = players.map((p) => ({ id: p.id, name: p.name, positions: p.positions, currentSlot: p.onIr ? "IR" : "BN", expected: plays(p, date) ? p.perGame * p.pPlay : 0, note: "" }));
      const plan = planDailyLineup(input.ruleset, daily);
      return { date, starters: plan.starters.filter((s) => s.player.expected > 0).map((s) => ({ id: s.player.id, name: s.player.name, expected: s.player.expected })) };
    });
    return days;
  };
  const myDays = side(input.me);
  const theirDays = side(input.them);
  const byId = new Map<string, MatchupPlayer>();
  for (const p of [...input.me, ...input.them]) byId.set(p.id, p);
  const rnd = seededRandom(seed);
  const normal = () => {
    const u = Math.max(rnd(), 1e-12);
    const v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const expectedOf = (days: MatchupSide["days"]) => days.reduce((s, d) => s + d.starters.reduce((t, x) => t + x.expected, 0), 0);
  const simulate = (days: MatchupSide["days"], expected: number) => {
    let total = 0;
    for (const d of days) {
      for (const s of d.starters) {
        const p = byId.get(s.id)!;
        if (rnd() > p.pPlay) continue;
        const sd = (p.sd ?? DEFAULT_SD_RATIO * p.perGame) * sdScale;
        total += Math.max(0, p.perGame + sd * normal());
      }
    }
    if (shock > 0) total = Math.max(0, total + shock * expected * normal());
    return total;
  };
  const myExpected = expectedOf(myDays);
  const theirExpected = expectedOf(theirDays);
  const mine: number[] = [];
  const theirs: number[] = [];
  let wins = 0;
  for (let i = 0; i < draws; i++) {
    const a = simulate(myDays, myExpected);
    const b = simulate(theirDays, theirExpected);
    mine.push(a);
    theirs.push(b);
    if (a > b) wins += 1;
    else if (a === b) wins += 0.5;
  }
  const summary = (days: MatchupSide["days"], totals: number[]): MatchupSide => {
    const sorted = [...totals].sort((x, y) => x - y);
    const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
    return { expected: expectedOf(days), days, p10: q(0.1), p90: q(0.9) };
  };
  return { pWin: wins / draws, me: summary(myDays, mine), them: summary(theirDays, theirs), draws, seed };
}
