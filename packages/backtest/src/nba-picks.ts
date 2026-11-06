/**
 * The brainstorm study's B1 (docs/BRAINSTORM-STUDY.md, rules fixed Nov 5 2026 before the first run): is a draft pick
 * worth more in a lineup than the lineup value of its mean outcome? A pick's outcomes are spread (a top pick is
 * sometimes a starter, often nothing), and the lineup count (top 6 in full, the rest × 0.3) is convex, so the mean
 * of the lineup gains (P1) can differ from the gain of the mean (P0, live). Scored on the S1 study's draft samples
 * against the league's own rosters, each reduced to its 6th-best value a season. Pure; `tools/backtest-nba-picks.ts`
 * reads the files.
 */
import { seededRandom } from "@fa/core";
import { type DraftRoundValues, type DraftYear, type DynastyFit, draftSlotValue, roundPickValue } from "@fa/models";
import { NBA_TRADE_WEIGHTS, type NbaTradeWeights } from "@fa/planner";
import { DYNASTY_STUDY, type DraftSample } from "./nba-dynasty";

export const PICKS_STUDY = {
  maxY: 5,
  decay: 0.9,
  /** B1-slot's neighbourhood: train picks within this many overall slots. */
  slotWindow: 3,
  bootstrap: 1000,
  seed: 20261105,
  bands: [
    { label: "1-5", from: 1, to: 5 },
    { label: "6-14", from: 6, to: 14 },
    { label: "15-30", from: 15, to: 30 },
    { label: "31-60", from: 31, to: 60 },
  ],
} as const;

/**
 * What a player worth `x` adds to a roster whose 6th-best value is `v6`, under `teamValue`'s count with 6 starters:
 * in the top 6 he pushes the 6th to the bench (`x − (1 − bench)·v6`), else he sits on it (`bench · x`).
 */
export function lineupGain(x: number, v6: number, w: NbaTradeWeights = NBA_TRADE_WEIGHTS): number {
  return Math.max(w.benchWeight * x, x - (1 - w.benchWeight) * v6);
}

/** A roster as the study sees it: its 6th-best value in each later season of the window. */
export interface SixthRoster {
  teamId: string;
  name: string;
  sixth: number[];
}

/** Career year `y` goes on the rosters' season `min(y, n)` (1-based) of `sixth`. */
export const rosterSeason = (y: number, seasons: number) => Math.min(y, seasons) - 1;

type Level = "round" | "slot";

export interface PickLevelResult {
  byY: Array<{ y: number; picks: number; pairs: number; rmse: { P0: number; P1: number }; bias: { P0: number; P1: number } }>;
  summary: { P0: number; P1: number };
  byBand: Array<{ band: string; pairs: number; bias: { P0: number; P1: number }; rmse: { P0: number; P1: number } }>;
  bootstrap: { draws: number; seed: number; diff: { mean: number; lo: number; hi: number } };
  decision: "P1" | "P0";
}

export interface PicksStudyResult {
  round: PickLevelResult;
  slot: PickLevelResult;
  rosters: number;
  train: { picks: number };
  test: { picks: number; drafts: number[] };
}

interface Pair {
  draft: number;
  y: number;
  overall: number;
  truth: number;
  P0: number;
  P1: number;
}

const rmse = (xs: readonly number[]) => (xs.length ? Math.sqrt(xs.reduce((s, x) => s + x * x, 0) / xs.length) : 0);
const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

/** The S1 fit from the train years alone, in the shape `draftSlotValue` / `roundPickValue` read. */
function slotFit(years: DraftYear[]): DynastyFit {
  return { draft: { rule: "S1", years } } as unknown as DynastyFit;
}

/** Every (test pick, roster) pair with an outcome, with both predictions at the given level. */
function pairs(level: Level, train: readonly DraftSample[], test: readonly DraftSample[], years: DraftYear[], rosters: readonly SixthRoster[], keepTrain: (s: DraftSample, y: number) => boolean): Pair[] {
  const fit = slotFit(years);
  const S = Math.min(...rosters.map((r) => r.sixth.length));
  const out: Pair[] = [];
  for (let y = 1; y <= PICKS_STUDY.maxY; y++) {
    const pool = train.filter((s) => s.outcomes[y - 1] !== undefined && keepTrain(s, y));
    const k = rosterSeason(y, S);
    // P1's outcome pools, by round or by slot.
    const poolFor = (n: number): number[] =>
      level === "round"
        ? pool.filter((s) => (s.overall <= 30) === (n <= 30)).map((s) => s.outcomes[y - 1]!)
        : pool.filter((s) => Math.abs(s.overall - n) <= PICKS_STUDY.slotWindow).map((s) => s.outcomes[y - 1]!);
    const cache = new Map<number, number[]>();
    for (const t of test) {
      const truthX = t.outcomes[y - 1];
      if (truthX === undefined) continue;
      const key = level === "round" ? (t.overall <= 30 ? 1 : 31) : t.overall;
      const outcomes = cache.get(key) ?? cache.set(key, poolFor(t.overall)).get(key)!;
      const point = level === "round" ? roundPickValue(fit, t.overall <= 30 ? 1 : 2, y) : draftSlotValue(fit, t.overall, y);
      for (const r of rosters) {
        const v6 = r.sixth[k]!;
        out.push({ draft: t.draft, y, overall: t.overall, truth: lineupGain(truthX, v6), P0: lineupGain(point, v6), P1: mean(outcomes.map((x) => lineupGain(x, v6))) });
      }
    }
  }
  return out;
}

function summarize(ps: readonly Pair[]): { byY: PickLevelResult["byY"]; summary: { P0: number; P1: number } } {
  const byY: PickLevelResult["byY"] = [];
  for (let y = 1; y <= PICKS_STUDY.maxY; y++) {
    const list = ps.filter((p) => p.y === y);
    byY.push({
      y,
      picks: new Set(list.map((p) => `${p.draft}|${p.overall}`)).size,
      pairs: list.length,
      rmse: { P0: rmse(list.map((p) => p.P0 - p.truth)), P1: rmse(list.map((p) => p.P1 - p.truth)) },
      bias: { P0: mean(list.map((p) => p.P0 - p.truth)), P1: mean(list.map((p) => p.P1 - p.truth)) },
    });
  }
  const sum = (m: "P0" | "P1") => byY.reduce((s, x) => s + PICKS_STUDY.decay ** (x.y - 1) * x.rmse[m], 0);
  return { byY, summary: { P0: sum("P0"), P1: sum("P1") } };
}

function level(levelName: Level, train: readonly DraftSample[], test: readonly DraftSample[], years: DraftYear[], rosters: readonly SixthRoster[], keepTrain: (s: DraftSample, y: number) => boolean): PickLevelResult {
  const ps = pairs(levelName, train, test, years, rosters, keepTrain);
  const { byY, summary } = summarize(ps);
  const byBand = PICKS_STUDY.bands.map((b) => {
    const list = ps.filter((p) => p.overall >= b.from && p.overall <= b.to);
    return { band: b.label, pairs: list.length, bias: { P0: mean(list.map((p) => p.P0 - p.truth)), P1: mean(list.map((p) => p.P1 - p.truth)) }, rmse: { P0: rmse(list.map((p) => p.P0 - p.truth)), P1: rmse(list.map((p) => p.P1 - p.truth)) } };
  });
  // Bootstrap by test draft year: resample the years with replacement, the summary difference P1 − P0 each draw.
  const drafts = [...new Set(ps.map((p) => p.draft))].sort((a, b) => a - b);
  const byDraft = new Map(drafts.map((d) => [d, ps.filter((p) => p.draft === d)]));
  const rnd = seededRandom(PICKS_STUDY.seed);
  const diffs: number[] = [];
  for (let i = 0; i < PICKS_STUDY.bootstrap; i++) {
    const draw: Pair[] = [];
    for (let j = 0; j < drafts.length; j++) draw.push(...byDraft.get(drafts[Math.floor(rnd() * drafts.length)]!)!);
    const s = summarize(draw).summary;
    diffs.push(s.P1 - s.P0);
  }
  diffs.sort((a, b) => a - b);
  const q = (p: number) => diffs[Math.min(diffs.length - 1, Math.max(0, Math.floor(p * diffs.length)))]!;
  const diff = { mean: mean(diffs), lo: q(0.05), hi: q(0.95) };
  return { byY, summary, byBand, bootstrap: { draws: PICKS_STUDY.bootstrap, seed: PICKS_STUDY.seed, diff }, decision: summary.P1 < summary.P0 && diff.hi < 0 ? "P1" : "P0" };
}

/**
 * B1 at both levels. `train` / `test` are the S1 study's draft samples (`buildDraftSamples`, split by draft year);
 * `years` the S1 fit on train (`fitDraft` with the train keep).
 */
export function picksStudy(input: { train: readonly DraftSample[]; test: readonly DraftSample[]; years: DraftYear[]; rosters: readonly SixthRoster[] }): PicksStudyResult {
  const keepTrain = (s: DraftSample, y: number) => s.draft + y <= DYNASTY_STUDY.trainLastOutcome;
  return {
    round: level("round", input.train, input.test, input.years, input.rosters, keepTrain),
    slot: level("slot", input.train, input.test, input.years, input.rosters, keepTrain),
    rosters: input.rosters.length,
    train: { picks: input.train.length },
    test: { picks: input.test.length, drafts: [...new Set(input.test.map((s) => s.draft))].sort((a, b) => a - b) },
  };
}

/** The value `c` whose lineup gain on a roster with 6th-best `v6` is `m`: the inverse of `lineupGain` in `x`. */
export function equivalentValue(m: number, v6: number, w: NbaTradeWeights = NBA_TRADE_WEIGHTS): number {
  const b = w.benchWeight;
  return m >= b * v6 ? m + (1 - b) * v6 : m / b;
}

const median = (xs: readonly number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const h = Math.floor(s.length / 2);
  return s.length % 2 ? s[h]! : (s[h - 1]! + s[h]!) / 2;
};

/**
 * Kyle's "one number per round" (Nov 5 2026) from B1's passing rule: per career year and round, the value whose lineup
 * gain on the typical league roster (the median 6th-best of the rosters that season) equals the mean gain of the
 * round's real outcomes, over every sample with that year (the shipped forms are refit on all drafts, as S1's).
 */
export function roundSpreadValues(samples: readonly DraftSample[], rosters: readonly SixthRoster[], maxY: number = PICKS_STUDY.maxY): DraftRoundValues["years"] {
  const S = Math.min(...rosters.map((r) => r.sixth.length));
  const out: DraftRoundValues["years"] = [];
  for (let y = 1; y <= maxY; y++) {
    const sixth = median(rosters.map((r) => r.sixth[rosterSeason(y, S)]!));
    const value = (round: 1 | 2) => {
      const xs = samples.filter((s) => s.round === round && s.outcomes[y - 1] !== undefined).map((s) => s.outcomes[y - 1]!);
      return equivalentValue(mean(xs.map((x) => lineupGain(x, sixth))), sixth);
    };
    out.push({ y, round1: value(1), round2: value(2), sixth });
  }
  return out;
}

export interface RosterCheckResult {
  byY: Array<{ y: number; pairs: number; rmse: { oneNumber: number; perRoster: number } }>;
  summary: { oneNumber: number; perRoster: number };
  bootstrap: { draws: number; seed: number; diff: { mean: number; lo: number; hi: number } };
  decision: "per-roster" | "one-number";
}

/**
 * The exact pick value per roster against v1.2's one number per round (docs/BRAINSTORM-STUDY.md → B1-roster, rules
 * fixed before the run), on B1's test pairs at the round level. Per roster: the mean lineup gain of the round's train
 * outcomes on that roster (B1's P1). One number: the round value fitted on train at the median roster
 * (`roundSpreadValues` on train), its gain on each roster. Truth: the real outcome's gain. Per roster replaces the one
 * number if its summary is lower and the 90% bootstrap interval of (per roster − one number) is below 0.
 */
export function rosterCheck(input: { train: readonly DraftSample[]; test: readonly DraftSample[]; rosters: readonly SixthRoster[] }): RosterCheckResult {
  const keepTrain = (s: DraftSample, y: number) => s.draft + y <= DYNASTY_STUDY.trainLastOutcome;
  const trainKept = input.train.map((s) => ({ ...s, outcomes: s.outcomes.map((x, i) => (keepTrain(s, i + 1) ? x : undefined)) }));
  const one = roundSpreadValues(trainKept, input.rosters);
  const S = Math.min(...input.rosters.map((r) => r.sixth.length));
  type P = { draft: number; y: number; truth: number; one: number; per: number };
  const ps: P[] = [];
  for (let y = 1; y <= PICKS_STUDY.maxY; y++) {
    const k = rosterSeason(y, S);
    const pool = (round: 1 | 2) => trainKept.filter((s) => s.round === round && s.outcomes[y - 1] !== undefined).map((s) => s.outcomes[y - 1]!);
    const pools = { 1: pool(1), 2: pool(2) };
    const c = one[y - 1]!;
    for (const t of input.test) {
      const x = t.outcomes[y - 1];
      if (x === undefined) continue;
      const round = t.overall <= 30 ? 1 : 2;
      for (const r of input.rosters) {
        const v6 = r.sixth[k]!;
        ps.push({ draft: t.draft, y, truth: lineupGain(x, v6), one: lineupGain(round === 1 ? c.round1 : c.round2, v6), per: mean(pools[round].map((o) => lineupGain(o, v6))) });
      }
    }
  }
  const summ = (list: readonly P[]) => {
    const byY = Array.from({ length: PICKS_STUDY.maxY }, (_, i) => {
      const l = list.filter((p) => p.y === i + 1);
      return { y: i + 1, pairs: l.length, rmse: { oneNumber: rmse(l.map((p) => p.one - p.truth)), perRoster: rmse(l.map((p) => p.per - p.truth)) } };
    });
    const sum = (m: "oneNumber" | "perRoster") => byY.reduce((t, b) => t + PICKS_STUDY.decay ** (b.y - 1) * b.rmse[m], 0);
    return { byY, summary: { oneNumber: sum("oneNumber"), perRoster: sum("perRoster") } };
  };
  const { byY, summary } = summ(ps);
  const drafts = [...new Set(ps.map((p) => p.draft))].sort((a, b) => a - b);
  const byDraft = new Map(drafts.map((d) => [d, ps.filter((p) => p.draft === d)]));
  const rnd = seededRandom(PICKS_STUDY.seed);
  const diffs: number[] = [];
  for (let i = 0; i < PICKS_STUDY.bootstrap; i++) {
    const draw: P[] = [];
    for (let j = 0; j < drafts.length; j++) draw.push(...byDraft.get(drafts[Math.floor(rnd() * drafts.length)]!)!);
    const s2 = summ(draw).summary;
    diffs.push(s2.perRoster - s2.oneNumber);
  }
  diffs.sort((a, b) => a - b);
  const q = (p: number) => diffs[Math.min(diffs.length - 1, Math.max(0, Math.floor(p * diffs.length)))]!;
  const diff = { mean: mean(diffs), lo: q(0.05), hi: q(0.95) };
  return { byY, summary, bootstrap: { draws: PICKS_STUDY.bootstrap, seed: PICKS_STUDY.seed, diff }, decision: summary.perRoster < summary.oneNumber && diff.hi < 0 ? "per-roster" : "one-number" };
}

