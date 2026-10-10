/**
 * The freshness gate: every input a decision uses must be younger than its source's limit.
 * Too old = hold the decision and say exactly which input is stale, never act on it.
 */
import { SOURCES, type SourceKey, isFresh } from "./sources";

export interface InputAge {
  source: SourceKey;
  fetchedAt: Date;
}

export interface FreshnessResult {
  ok: boolean;
  stale: Array<{ source: SourceKey; fetchedAt: Date; ageHours: number; limitHours: number }>;
}

export function checkFreshness(inputs: readonly InputAge[], now: Date = new Date()): FreshnessResult {
  const stale: FreshnessResult["stale"] = [];
  for (const i of inputs) {
    const spec = SOURCES[i.source];
    if (!isFresh(spec, i.fetchedAt, now)) {
      stale.push({ source: i.source, fetchedAt: i.fetchedAt, ageHours: (now.getTime() - i.fetchedAt.getTime()) / 3_600_000, limitHours: spec.maxAgeMs / 3_600_000 });
    }
  }
  return { ok: stale.length === 0, stale };
}

export function describeStale(r: FreshnessResult): string {
  return r.stale.map((s) => `${s.source} is ${s.ageHours.toFixed(1)}h old (limit ${s.limitHours}h)`).join("; ");
}
