/**
 * The brainstorm study's B2 (docs/BRAINSTORM-STUDY.md, rules fixed Nov 5 2026 before the first run): does a team's
 * strength now say which slot its own first will land at, well enough to beat the round's mean slot? The NBA gives
 * the persistence (a team's rank by point differential over its first 10 games against its final rank `k` seasons
 * on), and the league's lottery, as read for this study only, maps a final rank to a slot. Pure; the tool
 * `tools/backtest-nba-slots.ts` reads the box scores.
 */
import { seededRandom } from "@fa/core";

export const SLOTS_STUDY = {
  teams: 30,
  firstGames: 10,
  maxK: 3,
  bucket: 5,
  draws: 200_000,
  lotterySeed: 20261105,
  bootstrap: 1000,
  seed: 20261105,
  trainLastOutcome: 2017,
  testFirstOrigin: 2018,
  firstOrigin: 2005,
  /** W(n): the window weights of a pick's career years 1-4. */
  windowYears: 4,
  decay: 0.9,
} as const;

/** One team's regular-season games in a season: date order, point differential, win. */
export interface TeamSeason {
  teamId: string;
  season: number;
  games: Array<{ date: string; gameId: string; diff: number; win: boolean }>;
}

/** Point differential per game over the first `n` games by date (all of them when fewer). */
export function earlyStrength(ts: TeamSeason, n: number = SLOTS_STUDY.firstGames): number {
  const g = [...ts.games].sort((a, b) => a.date.localeCompare(b.date) || a.gameId.localeCompare(b.gameId)).slice(0, n);
  return g.length ? g.reduce((s, x) => s + x.diff, 0) / g.length : 0;
}

/** Rank 1 = best, by `key` descending, ties by `tie` descending, then team id. */
function rankBy<T extends { teamId: string }>(items: readonly T[], key: (t: T) => number, tie: (t: T) => number = () => 0): Map<string, number> {
  const sorted = [...items].sort((a, b) => key(b) - key(a) || tie(b) - tie(a) || a.teamId.localeCompare(b.teamId));
  return new Map(sorted.map((t, i) => [t.teamId, i + 1]));
}

/** The final rank (1 = best) by win share, ties by point differential per game. */
export function finalRanks(season: readonly TeamSeason[]): Map<string, number> {
  const share = (t: TeamSeason) => t.games.filter((g) => g.win).length / Math.max(1, t.games.length);
  const diff = (t: TeamSeason) => t.games.reduce((s, g) => s + g.diff, 0) / Math.max(1, t.games.length);
  return rankBy(season, share, diff);
}

/** The early-season rank (1 = best) by point differential over the first games. */
export function earlyRanks(season: readonly TeamSeason[], n: number = SLOTS_STUDY.firstGames): Map<string, number> {
  return rankBy(season, (t) => earlyStrength(t, n));
}

/**
 * The league's lottery as read for this study (docs/BRAINSTORM-STUDY.md → B2; not a ruling): teams worst first
 * (w = 1 the worst record); the 3 worst 2 balls each and no lower than 12th; the next 7 3 balls; the next 4 2 balls;
 * the next 2 1 ball; all 16 lottery slots drawn by balls without replacement, the relegated teams taking the slots left
 * through 12th once they equal them, worst first; the 14 playoff teams 17th-30th in inverse record order. Returns each
 * worst-first position's expected `value(slot)`, `draws` seeded draws.
 */
export function lotteryExpectation(value: (slot: number) => number, draws: number = SLOTS_STUDY.draws, seed: number = SLOTS_STUDY.lotterySeed, floorRule: LotteryFloor = "force"): number[] {
  if (floorRule === "nba") return nbaLottery(value, draws, seed);
  const balls = [2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 2, 2, 2, 2, 1, 1];
  const relegated = 3;
  const floor = 12;
  const sum = new Array<number>(SLOTS_STUDY.teams).fill(0);
  const rnd = seededRandom(seed);
  for (let d = 0; d < draws; d++) {
    const left = balls.map((_, i) => i);
    let s = 1;
    while (s <= balls.length) {
      const rel = left.filter((i) => i < relegated);
      if (s <= floor && rel.length > 0 && rel.length === floor - s + 1) {
        for (const i of rel) {
          sum[i]! += value(s++);
          left.splice(left.indexOf(i), 1);
        }
        continue;
      }
      const total = left.reduce((t, i) => t + balls[i]!, 0);
      let x = rnd() * total;
      let pick = left[left.length - 1]!;
      for (const i of left) {
        x -= balls[i]!;
        if (x < 0) {
          pick = i;
          break;
        }
      }
      sum[pick]! += value(s++);
      left.splice(left.indexOf(pick), 1);
    }
  }
  const out = sum.map((v) => v / draws);
  for (let w = balls.length + 1; w <= SLOTS_STUDY.teams; w++) out[w - 1] = value(w);
  return out;
}

/**
 * How the relegated teams' 12th-pick floor is applied. `force` (the pre-registered reading): drawn slot by slot, the
 * relegated teams take the slots left through 12th once they equal them. `nba` (Kyle, Nov 5 2026: "it's the same way
 * the NBA does it, study the NBA rules"): all 16 drawn freely, then a relegated team that fell below 12th moves up to
 * end at 12th (worst record first) and the others shift down; this reproduces the NBA's published 3-2-1 odds (bottom
 * three 5.4% for No. 1, about 16% top 3 and 61% top 10, average No. 8; the 4th-10th worst 8.1% / 24% / 73%, average
 * 7; the 9/10 seeds 5.4% / 16% / 59%, average 9; the 7-v-8 losers 2.7% / 35% top 10, average 12).
 */
export type LotteryFloor = "force" | "nba";

/** The NBA's 3-2-1 draw: all 16 lottery slots by balls, then the relegated floor by moving up (`LotteryFloor` "nba"). */
function nbaLottery(value: (slot: number) => number, draws: number, seed: number): number[] {
  const balls = [2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 2, 2, 2, 2, 1, 1];
  const relegated = 3;
  const floor = 12;
  const sum = new Array<number>(SLOTS_STUDY.teams).fill(0);
  const rnd = seededRandom(seed);
  for (let d = 0; d < draws; d++) {
    const left = balls.map((_, i) => i);
    const order: number[] = [];
    while (left.length) {
      const total = left.reduce((t, i) => t + balls[i]!, 0);
      let x = rnd() * total;
      let pick = left[left.length - 1]!;
      for (const i of left) {
        x -= balls[i]!;
        if (x < 0) {
          pick = i;
          break;
        }
      }
      order.push(pick);
      left.splice(left.indexOf(pick), 1);
    }
    // Relegated teams drawn in the top 12 keep their slots; those that fell take the latest free slots through 12th,
    // worst record first in the earlier of them; the other teams fill the rest in draw order.
    const fell = order.slice(floor).filter((i) => i < relegated).sort((a, b) => a - b);
    const final = new Array<number>(order.length).fill(-1);
    order.slice(0, floor).forEach((i, s) => {
      if (i < relegated) final[s] = i;
    });
    const free = final.slice(0, floor).map((v, s) => (v === -1 ? s : -1)).filter((s) => s >= 0);
    const slotsForFell = free.slice(free.length - fell.length);
    fell.forEach((i, j) => {
      final[slotsForFell[j]!] = i;
    });
    const rest = order.filter((i) => i >= relegated);
    let r = 0;
    for (let s = 0; s < final.length; s++) if (final[s] === -1) final[s] = rest[r++]!;
    final.forEach((i, s) => {
      sum[i]! += value(s + 1);
    });
  }
  const out = sum.map((v) => v / draws);
  for (let w = balls.length + 1; w <= SLOTS_STUDY.teams; w++) out[w - 1] = value(w);
  return out;
}

export interface SlotsHorizon {
  k: number;
  trainPairs: number;
  testPairs: number;
  rmse: { R0: number; R1: number };
  bootstrap: { draws: number; seed: number; diff: { mean: number; lo: number; hi: number } };
  decision: "R1" | "R0";
  /** R1's table: the mean truth per bucket of current ranks (train), best bucket first. */
  table: number[];
  /** The same table over every pair of this horizon (train and test): the shipped form, as the slot curve is refit. */
  allTable: number[];
}

export interface SlotsVariant {
  label: string;
  horizons: SlotsHorizon[];
}

interface Pair {
  origin: number;
  k: number;
  rank: number;
  truth: number;
}

const rmse = (xs: readonly number[]) => (xs.length ? Math.sqrt(xs.reduce((s, x) => s + x * x, 0) / xs.length) : 0);
const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

/**
 * One variant: pairs of (strength rank at origin, truth = V(final rank k seasons on)); R1 by the bucket's train mean.
 * `strength(t)` gives the origin season's ranks (early ranks, or the prior season's final ranks).
 */
export function slotsVariant(label: string, seasons: ReadonlyMap<number, readonly TeamSeason[]>, V: readonly number[], R0: number, strength: (t: number) => Map<string, number> | undefined, bucket: number = SLOTS_STUDY.bucket): SlotsVariant {
  const finals = new Map([...seasons].map(([t, s]) => [t, finalRanks(s)]));
  const last = Math.max(...seasons.keys());
  const pairs: Pair[] = [];
  for (const t of [...seasons.keys()].sort((a, b) => a - b)) {
    if (t < SLOTS_STUDY.firstOrigin) continue;
    const r = strength(t);
    if (!r) continue;
    for (let k = 0; k <= SLOTS_STUDY.maxK; k++) {
      const f = finals.get(t + k);
      if (!f || t + k > last) continue;
      for (const [team, rank] of r) {
        const fr = f.get(team);
        if (fr === undefined) continue;
        pairs.push({ origin: t, k, rank, truth: V[SLOTS_STUDY.teams - fr]! });
      }
    }
  }
  const nb = Math.ceil(SLOTS_STUDY.teams / bucket);
  const bucketOf = (rank: number) => Math.min(nb, Math.ceil(rank / bucket)) - 1;
  const horizons: SlotsHorizon[] = [];
  for (let k = 0; k <= SLOTS_STUDY.maxK; k++) {
    const train = pairs.filter((p) => p.k === k && p.origin + k <= SLOTS_STUDY.trainLastOutcome);
    const test = pairs.filter((p) => p.k === k && p.origin >= SLOTS_STUDY.testFirstOrigin);
    const table = Array.from({ length: nb }, (_, b) => mean(train.filter((p) => bucketOf(p.rank) === b).map((p) => p.truth)));
    const err = (ps: readonly Pair[]) => ({ R0: rmse(ps.map((p) => R0 - p.truth)), R1: rmse(ps.map((p) => table[bucketOf(p.rank)]! - p.truth)) });
    const e = err(test);
    const origins = [...new Set(test.map((p) => p.origin))].sort((a, b) => a - b);
    const byOrigin = new Map(origins.map((o) => [o, test.filter((p) => p.origin === o)]));
    const rnd = seededRandom(SLOTS_STUDY.seed + k);
    const diffs: number[] = [];
    for (let i = 0; i < SLOTS_STUDY.bootstrap; i++) {
      const draw: Pair[] = [];
      for (let j = 0; j < origins.length; j++) draw.push(...byOrigin.get(origins[Math.floor(rnd() * origins.length)]!)!);
      const d = err(draw);
      diffs.push(d.R1 - d.R0);
    }
    diffs.sort((a, b) => a - b);
    const q = (p: number) => diffs[Math.min(diffs.length - 1, Math.max(0, Math.floor(p * diffs.length)))]!;
    const diff = { mean: mean(diffs), lo: q(0.05), hi: q(0.95) };
    const all = pairs.filter((p) => p.k === k);
    const allTable = Array.from({ length: nb }, (_, b) => mean(all.filter((p) => bucketOf(p.rank) === b).map((p) => p.truth)));
    horizons.push({ k, trainPairs: train.length, testPairs: test.length, rmse: e, bootstrap: { draws: SLOTS_STUDY.bootstrap, seed: SLOTS_STUDY.seed + k, diff }, decision: e.R1 < e.R0 && diff.hi < 0 ? "R1" : "R0", table, allTable });
  }
  return { label, horizons };
}

/**
 * A team's second-round slot from its first-round slot under the NBA's 3-2-1 rules (the league's CBA rule (D)): the
 * first 16 picks of the second round go in inverse lottery order (the lottery's 1st picks 46th, its 16th picks 31st),
 * then the playoff teams 47th-60th in the first round's order (worst record first).
 */
export const secondRoundSlot = (firstSlot: number): number => (firstSlot <= 16 ? 47 - firstSlot : firstSlot + 30);

