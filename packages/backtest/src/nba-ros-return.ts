/**
 * Round 5 (docs/NBA-MODEL.md → Round 5): the rest-of-season P(plays) after a return. Every pool sample with 10 or more
 * of its team's next 20 games on record gets its realized played share over them (round 3 B's target); a returned
 * sample is one whose flags show an absence of `absence`+ team games followed by `since` ≥ 1 more (`lastAbsence`).
 * A rule is any flags → P(plays) function; the candidates are `rosPlayRate` under different `rosReturned` blocks, so a
 * non-returned sample always gets the live number.
 */
import { lastAbsence } from "@fa/models";
import type { NbaDay } from "./nba";

/** Upper bounds of the `since` buckets (team games since the absence): 1, 2, 3-5, 6-10, 11-15. */
export const ROS_RETURN_BUCKETS = [1, 2, 5, 10, 15];
export const ROS_RETURN_BUCKET_LABELS = ["1", "2", "3-5", "6-10", "11-15"];

export interface RosReturnSample {
  season: number;
  /** The player (round 6 clusters its standard errors by him). */
  athlete: string;
  flags: boolean[];
  /** Realized played share over the team's next `horizon` games, tonight included. */
  target: number;
  /** Team games since the latest `absence`+ gap, when there is one and he is back (≥ 1). */
  since?: number;
  /** Returned and his flags before the gap (3 or more) were played at 0.8 or more. */
  rotation: boolean;
}

export function rosReturnSamples(days: readonly NbaDay[], seasons: readonly number[], absence = 5, horizon = 20): RosReturnSample[] {
  // Per player and team: the chronological played flags, and each date's index in them.
  const timeline = new Map<string, boolean[]>();
  const indexOf = new Map<string, Map<string, number>>();
  for (const d of days)
    for (const s of d.samples) {
      const key = `${s.athleteId}|${s.team}`;
      const tl = timeline.get(key) ?? timeline.set(key, []).get(key)!;
      (indexOf.get(key) ?? indexOf.set(key, new Map()).get(key)!).set(d.gameDate, tl.length);
      tl.push(s.played);
    }
  const out: RosReturnSample[] = [];
  for (const d of days) {
    if (!seasons.includes(d.season)) continue;
    for (const s of d.samples) {
      const key = `${s.athleteId}|${s.team}`;
      const idx = indexOf.get(key)!.get(d.gameDate)!;
      const future = timeline.get(key)!.slice(idx, idx + horizon);
      if (future.length < 10) continue;
      const a = lastAbsence(s.appearances, absence);
      const since = a && a.since >= 1 ? a.since : undefined;
      const before = a?.before ?? [];
      const rotation = since !== undefined && before.length >= 3 && before.filter(Boolean).length / before.length >= 0.8;
      out.push({ season: d.season, athlete: s.athleteId, flags: s.appearances, target: future.filter(Boolean).length / future.length, ...(since !== undefined ? { since } : {}), rotation });
    }
  }
  return out;
}

export function rosReturnBucket(since: number): number {
  return ROS_RETURN_BUCKETS.findIndex((upper) => since <= upper);
}

export interface RosRuleScore {
  name: string;
  returned: { n: number; mse: number; bias: number };
  rotation: { n: number; mse: number; bias: number };
  all: { n: number; mse: number };
  /** Per `since` bucket on the returned samples: realized and predicted means. */
  byBucket: Array<{ bucket: string; n: number; realized: number; predicted: number }>;
}

/** Scores one rule; bias = predicted − realized (round 3 B's sign). */
export function scoreRosRule(samples: readonly RosReturnSample[], name: string, rule: (flags: readonly boolean[]) => number): RosRuleScore {
  const acc = { n: 0, se: 0, rn: 0, rse: 0, rb: 0, tn: 0, tse: 0, tb: 0 };
  const buckets = ROS_RETURN_BUCKETS.map(() => ({ n: 0, realized: 0, predicted: 0 }));
  for (const s of samples) {
    const p = rule(s.flags);
    const e = p - s.target;
    acc.n += 1;
    acc.se += e * e;
    if (s.since === undefined) continue;
    acc.rn += 1;
    acc.rse += e * e;
    acc.rb += e;
    if (s.rotation) {
      acc.tn += 1;
      acc.tse += e * e;
      acc.tb += e;
    }
    const b = buckets[rosReturnBucket(s.since)];
    if (b) {
      b.n += 1;
      b.realized += s.target;
      b.predicted += p;
    }
  }
  return {
    name,
    returned: { n: acc.rn, mse: acc.rse / acc.rn, bias: acc.rb / acc.rn },
    rotation: { n: acc.tn, mse: acc.tse / acc.tn, bias: acc.tb / acc.tn },
    all: { n: acc.n, mse: acc.se / acc.n },
    byBucket: buckets.map((b, i) => ({ bucket: ROS_RETURN_BUCKET_LABELS[i]!, n: b.n, realized: b.n ? b.realized / b.n : NaN, predicted: b.n ? b.predicted / b.n : NaN })),
  };
}

/** R2's rates: the realized share per bucket on the training samples, `pseudo` samples toward the live rule's mean there. */
export function fitLiftRates(live: RosRuleScore, pseudo = 10): number[] {
  return live.byBucket.map((b) => (b.n ? Math.round(((b.realized * b.n + b.predicted * pseudo) / (b.n + pseudo)) * 1000) / 1000 : 0));
}
