/**
 * Gwinnett's day rates in season (studies/PREREG-model-v5.md stage 5, adopted Dec 23 2026: rest-of-season points
 * error 19.00 → 18.65 on 2023-2026; mlb/models/ros-v1.json; docs/BASEBALL-LINEUPS.md → In season). Pure.
 *
 * Each player's preseason rate (batting points per PA for a hitter, core points per out for a pitcher: every scored
 * pitching stat but quality starts) is blended with his season so far,
 *     rate = (p0 × K + year-to-date points) / (K + year-to-date PA or outs),
 * one K per group (hitters, starters, relievers), and his day rate moves by the change times the PA or outs in one
 * start or appearance. Fielding and quality starts stay at the projection: MLB's season stats have no by-date fielding
 * and no quality starts, so the test left them out too. A player whose file row has no preseason rate, or who has not
 * played, keeps his rate.
 */
import type { Ruleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";
import type { DayRate, DayRates } from "./lineup";

export interface InSeasonModel {
  /** The model file's version ("ros-v1"). */
  model: string;
  /** The amounts, in PA (hitters) and outs (starters, relievers). */
  k: { H: number; SP: number; RP: number };
}

/** MLB's season so far, by MLBAM id (`@fa/ingest` parseMlbSeasonStats). */
export interface YearToDate {
  asOf: string;
  hitting: ReadonlyMap<number, Readonly<Record<string, number>>>;
  pitching: ReadonlyMap<number, Readonly<Record<string, number>>>;
}

const NOT_CORE = new Set(["p_qs", "p_nh", "p_pg"]);
const pick = (line: Readonly<Record<string, number>>, keep: (k: string) => boolean): Record<string, number> => Object.fromEntries(Object.entries(line).filter(([k]) => keep(k)));

/** The league's points on the batting stats of a line (fielding left out). */
export const battingPoints = (ruleset: Ruleset, line: Readonly<Record<string, number>>): number => scoreStatLine(ruleset, "*", pick(line, (k) => k.startsWith("b_"))).total;

/** The league's points on a pitching line, quality starts (and no-hitters, perfect games) left out. */
export const corePoints = (ruleset: Ruleset, line: Readonly<Record<string, number>>): number => scoreStatLine(ruleset, "*", pick(line, (k) => k.startsWith("p_") && !NOT_CORE.has(k))).total;

/** (p0 × K + points) / (K + n). */
export const blendRate = (p0: number, points: number, n: number, k: number): number => (k + n > 0 ? (p0 * k + points) / (k + n) : p0);

const r2 = (x: number) => Math.round(x * 100) / 100;

function moved(d: DayRate, ytd: YearToDate, model: InSeasonModel, ruleset: Ruleset): DayRate | undefined {
  if (!d.pre || d.mlbam === undefined) return undefined;
  const shift = (points: number, n: number, k: number) => d.pre!.unit * (blendRate(d.pre!.rate, points, n, k) - d.pre!.rate);
  if (d.hit && (d.role === "H" || !d.role)) {
    const line = ytd.hitting.get(d.mlbam);
    const pa = line?.b_pa ?? 0;
    if (!line || pa <= 0) return undefined;
    return { ...d, hit: { ...d.hit, perStart: r2(d.hit.perStart + shift(battingPoints(ruleset, line), pa, model.k.H)) } };
  }
  const line = ytd.pitching.get(d.mlbam);
  const outs = line?.p_outs ?? 0;
  if (!line || outs <= 0) return undefined;
  if (d.sp) return { ...d, sp: { ...d.sp, perStart: r2(d.sp.perStart + shift(corePoints(ruleset, line), outs, model.k.SP)) } };
  if (d.rp) return { ...d, rp: { ...d.rp, perApp: r2(d.rp.perApp + shift(corePoints(ruleset, line), outs, model.k.RP)) } };
  return undefined;
}

/** The day rates with every player who has played this season moved by his season so far. */
export function inSeasonRates(rates: DayRates, ytd: YearToDate, model: InSeasonModel, ruleset: Ruleset): DayRates {
  const next = new Map<DayRate, DayRate>();
  for (const d of new Set([...rates.byFods.values(), ...rates.byMlbam.values(), ...rates.byName.values()])) {
    const m = moved(d, ytd, model, ruleset);
    if (m) next.set(d, m);
  }
  const swap = <K>(map: Map<K, DayRate>) => new Map([...map].map(([k, v]) => [k, next.get(v) ?? v] as [K, DayRate]));
  return { ...rates, byFods: swap(rates.byFods), byMlbam: swap(rates.byMlbam), byName: swap(rates.byName), inSeason: { model: model.model, asOf: ytd.asOf, changed: next.size } };
}
