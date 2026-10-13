/**
 * The availability-simulated roster value (docs/MODEL.md → "A." → A-ii). The expectation path values
 * a roster by the best lineup of each player's expected points, which gives bench depth no value
 * beyond filling a slot. Here availability is drawn per player and week, the best legal lineup is
 * taken in each draw, and the mean over draws is the week's value: depth is worth the starts it
 * makes. Common random numbers: a player's uniform for (week, draw) comes from a stream seeded by
 * `${seedKey}|${week}|${id}`, so his draws are identical on every roster and the difference between
 * two rosters is not Monte Carlo noise. A backup inherits `share` × his lead's mean in the draws
 * where the lead is out and he is in (the handcuff block; this week is excluded, its forecast already
 * knows the lead's status). With `draws: 0` the value is the expectation path exactly.
 */
import { seedFromString, seededRandom } from "@fa/core";
import type { Ruleset } from "@fa/rules";
import { optimizeLineup } from "./lineup";
import { type CompiledSlots, type ValuedSlotPlayer, bestTotal, canEvaluate, compileSlots, prefixSums } from "./lineupValue";

export interface RosterSimPlayer {
  id: string;
  positions: readonly string[];
  status?: string;
  /** Expected points given he plays, per week (index = position in `weeks`); 0 on a bye. */
  meanIfPlays: readonly number[];
  /** P(play) per week; 0 on a bye. */
  pPlay: readonly number[];
  /**
   * The lead back he backs up (RB handcuff): his id, the share of the lead's mean he inherits
   * (default: the valuation's `handcuffShare`), and the lead's own means and P(play) when the lead is
   * not on this roster (a lead on the roster supplies his own). Without means the bonus is 0.
   */
  lead?: { id: string; share?: number; meanIfPlays?: readonly number[]; pPlay?: readonly number[] };
}

export interface RosterValueOptions {
  /** The week labels (the seed's week part); `meanIfPlays[i]` is week `weeks[i]`. */
  weeks: readonly number[];
  /** Weight on each week's value (default 1). */
  weights?: readonly number[];
  /** Availability draws per week; 0 = the expectation path. */
  draws: number;
  /** Key the common random numbers are tied to (season | player id | fit version live). */
  seedKey: string;
  /** Default share of the lead's mean a backup inherits when the lead is out (0 = no handcuff block). */
  handcuffShare?: number;
  /** First week index the handcuff bonus applies from (default 1: this week's forecast already knows the lead's status). */
  handcuffFrom?: number;
  /** Uniform draws cache shared across calls with the same seedKey (`uniformCache()`), for the study's thousands of rosters. */
  cache?: Map<string, Float64Array>;
}

export interface RosterValue {
  /** Σ perWeek. */
  total: number;
  /** Mean best-lineup total per week × the week's weight. */
  perWeek: number[];
  /** Monte Carlo standard error of `total` (0 on the expectation path). */
  se: number;
  /** Weeks (indices) in which the roster cannot fill every starter slot even with everyone available. */
  unfillable: number[];
}

export function uniformCache(): Map<string, Float64Array> {
  return new Map();
}

/** The uniforms for (seedKey, week, id): `draws` consecutive numbers from that stream. */
export function uniforms(seedKey: string, week: number, id: string, draws: number, cache?: Map<string, Float64Array>): Float64Array {
  const key = `${seedKey}|${week}|${id}`;
  const hit = cache?.get(key);
  if (hit && hit.length >= draws) return hit;
  const rand = seededRandom(seedFromString(key));
  const out = new Float64Array(draws);
  for (let i = 0; i < draws; i++) out[i] = rand();
  cache?.set(key, out);
  return out;
}

const compiledCache = new WeakMap<Ruleset, CompiledSlots>();
export function compiledFor(rs: Ruleset): CompiledSlots {
  let c = compiledCache.get(rs);
  if (!c) {
    c = compileSlots(rs);
    compiledCache.set(rs, c);
  }
  return c;
}

export function rosterValue(rs: Ruleset, players: readonly RosterSimPlayer[], opts: RosterValueOptions): RosterValue {
  const compiled = compiledFor(rs);
  const fast = canEvaluate(players);
  const weeks = opts.weeks;
  const weights = opts.weights ?? weeks.map(() => 1);
  const perWeek: number[] = [];
  const unfillable: number[] = [];
  const share = opts.handcuffShare ?? 0;
  const from = opts.handcuffFrom ?? 1;
  const byId = new Map(players.map((p) => [p.id, p]));
  const valued: ValuedSlotPlayer[] = players.map((p) => ({ id: p.id, positions: p.positions, value: 0 }));
  const evaluate = (): number => {
    if (fast) return bestTotal(compiled, prefixSums(compiled, valued));
    const o = optimizeLineup(rs, valued.map((v, i) => ({ ...v, status: players[i]!.status })));
    return Number.isFinite(o.total) ? o.total : 0;
  };
  let variance = 0;
  const draws = Math.max(0, Math.floor(opts.draws));
  for (let w = 0; w < weeks.length; w++) {
    const weight = weights[w] ?? 1;
    if (!fast) {
      const o = optimizeLineup(rs, players.map((p) => ({ id: p.id, positions: p.positions, status: p.status, value: 0 })));
      if (o.violations.some((v) => v.code === "empty-starter-slot")) unfillable.push(w);
    } else {
      const count = new Map<string, number>();
      for (const p of players) count.set(p.positions[0]!, (count.get(p.positions[0]!) ?? 0) + 1);
      const full = compiled.patterns.some((pattern) => {
        let n = 0;
        for (const v of Object.values(pattern)) n += v;
        for (const v of Object.values(compiled.pure)) n += v;
        return n === compiled.starters && compiled.positions.every((pos) => (count.get(pos) ?? 0) >= (compiled.pure[pos] ?? 0) + (pattern[pos] ?? 0));
      });
      if (!full) unfillable.push(w);
    }
    if (draws === 0) {
      for (let i = 0; i < players.length; i++) {
        const p = players[i]!;
        valued[i]!.value = (p.meanIfPlays[w] ?? 0) * (p.pPlay[w] ?? 0);
      }
      perWeek.push(evaluate() * weight);
      continue;
    }
    // Draw availability once per player; the lead's draw comes from his own stream whether or not he is rostered.
    const u = players.map((p) => uniforms(opts.seedKey, weeks[w]!, p.id, draws, opts.cache));
    const leadU = players.map((p) => {
      if (!p.lead || w < from) return undefined;
      const lead = byId.get(p.lead.id);
      const pPlay = lead ? lead.pPlay[w] : p.lead.pPlay?.[w];
      const mean = lead ? lead.meanIfPlays[w] : p.lead.meanIfPlays?.[w];
      const s = p.lead.share ?? share;
      if (pPlay === undefined || mean === undefined || !(s > 0) || !(mean > 0)) return undefined;
      return { u: uniforms(opts.seedKey, weeks[w]!, p.lead.id, draws, opts.cache), pPlay, bonus: s * mean };
    });
    let sum = 0;
    let sumSq = 0;
    for (let d = 0; d < draws; d++) {
      for (let i = 0; i < players.length; i++) {
        const p = players[i]!;
        const plays = u[i]![d]! < (p.pPlay[w] ?? 0);
        let value = plays ? (p.meanIfPlays[w] ?? 0) : 0;
        const l = leadU[i];
        if (plays && l && !(l.u[d]! < l.pPlay)) value += l.bonus;
        valued[i]!.value = value;
      }
      const t = evaluate();
      sum += t;
      sumSq += t * t;
    }
    const mean = sum / draws;
    perWeek.push(mean * weight);
    // Weeks are independent draws: the total's variance is the sum of the weekly variances of the mean.
    const varWeek = draws > 1 ? Math.max(0, (sumSq / draws - mean * mean) * (draws / (draws - 1))) : 0;
    variance += (varWeek / draws) * weight * weight;
  }
  let total = 0;
  for (const v of perWeek) total += v;
  return { total, perWeek, se: Math.sqrt(variance), unfillable };
}
