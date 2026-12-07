/**
 * The rookie draft board, part 1: the Hawks' picks (Kyle, Dec 6 2026: "yes lets do #2 now", then on the card "Picks
 * now, prospect model next"; docs/DRAFT-BOARD.md). No new model: every number comes from two that passed their studies.
 * - **Where a pick lands:** the finish odds' whole draft order (`FinishOdds.firstDist` / `secondDist`, nba-finish-v1,
 *   docs/NBA-FINISH-ODDS.md): the lottery's 16 as drawn, then the rest worst record first.
 * - **What a slot is worth:** the dynasty fit's slot curve (`draftSlotValue`, nba-dynasty-v1.6, built from the real NBA
 *   picks: docs/NBA-DYNASTY.md → RD), read on the league's convention that league pick n is worth NBA pick n (the
 *   league drafts only that year's draft-eligible players, CBA Pg. 11, and the slot curve is how every pick is valued).
 * - **What it costs:** a first at the league's rookie scale by slot (the newest class on the cap tables, CBA Pg. 11:
 *   the real scale at 120%), a second $2.00M (CBA Pg. 11).
 * - **The tank:** the Hawks' own first in the runs they finished bottom 3 (2 balls, no lower than 12th) beside the
 *   runs they had 3 balls (4th-10th worst): Kyle's target is bottom 3 (Dec 6 2026), and this shows what it buys.
 * No imports, so the site reads it as is (`@fa/planner/nba-draft-board`).
 */

export const DRAFT_BOARD_VERSION = "draft-board-v1";
/** CBA Pg. 11: a second-rounder's first-year salary. */
export const SECOND_ROUND_SALARY = 2_000_000;
/** Career years counted in a pick's value: the rookie deal's four seasons (2027-28 … 2030-31 for a 2027 pick). */
export const BOARD_YEARS = 4;

export interface BoardSlotStats {
  /** Expected overall slot (1-60). */
  expectedSlot: number;
  /** Most likely slot. */
  likelySlot: number;
  /** The 10th and 90th percentile slots. */
  range: [number, number];
  pTop3: number;
  pTop5: number;
  pTop10: number;
  /** Expected league points over career years 1-4, and in each. */
  value: number;
  byYear: number[];
  /** Expected first-year salary (undefined when the scale is not known). */
  salary?: number;
}

export interface BoardPick extends BoardSlotStats {
  year: number;
  round: 1 | 2;
  from: string;
  fromName?: string;
  fromTeamId?: string;
  /** P(slot k) within the round, k = 1..30; overall slot = (round − 1) × 30 + k. */
  dist: number[];
}

export interface BoardTank {
  /** The Hawks' own first. */
  pBottomThree: number;
  pThreeBalls: number;
  bottomThree?: BoardSlotStats;
  threeBalls?: BoardSlotStats;
  /**
   * Bottom 3's four-year value minus 3 balls' (undefined when either never happened). It can be negative: bottom 3 has
   * one ball fewer (CBA Pg. 10, "to incentivize winning") and buys the floor (never below 12th) instead.
   */
  gain?: number;
}

/** One college player on the watch list (`apps/worker` `lib/hawks-prospects.ts`; docs/PROSPECT-RATING.md, study B). */
export interface WatchRow {
  rank: number;
  name: string;
  athleteId: string;
  team?: string;
  /** College seasons in the files through this one (1 = his first; capped at 4). */
  seasonsSoFar: number;
  games: number;
  mpg: number;
  pts40: number;
  reb40: number;
  ast40: number;
  /** The watch model's score: expected league points over the next four NBA seasons (a full season's games). */
  score: number;
}

export interface WatchList {
  /** The college season's end year (= the draft it feeds). */
  season: number;
  model: string;
  minGames: number;
  rows: WatchRow[];
  note: string;
}

export interface DraftBoard {
  version: string;
  year: number;
  picks: BoardPick[];
  tank?: BoardTank;
  /** The slot curve the values come from, for the page's chart: overall slots 1-60, four-year points. */
  curve: number[];
  /** The rookie scale's first-year salary by slot (1-30) when read. */
  scale?: number[];
  /** The college watch list, when read tonight. */
  watch?: WatchList;
  notes: string[];
}

/** One team's distributions, as the finish odds give them (`FinishOdds`). */
export interface BoardOdds {
  teamId: string;
  pBottomThree: number;
  pThreeBalls: number;
  firstDist?: number[];
  secondDist?: number[];
  firstDistIfBottomThree?: number[];
  firstDistIfThreeBalls?: number[];
}

export interface BoardInput {
  year: number;
  myTeamId: string;
  /** Every pick the Hawks hold in that draft (both rounds). */
  picks: ReadonlyArray<{ year: number; round: 1 | 2; from: string; fromTeamId?: string; fromName?: string }>;
  odds: readonly BoardOdds[];
  /** Expected points of NBA overall pick `n` in career year `y` (`@fa/models` `draftSlotValue` with the live fit). */
  slotValue: (n: number, y: number) => number;
  /** First-year salary by first-round slot, highest first (`rookieScale` from the cap tables). */
  scale?: readonly number[];
  watch?: WatchList;
}

const r0 = (x: number) => Math.round(x);
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

/** Four-year points of overall slot `n`, and each year's. */
export function slotYears(slotValue: BoardInput["slotValue"], n: number): number[] {
  return Array.from({ length: BOARD_YEARS }, (_, i) => slotValue(n, i + 1));
}

/** The stats of a within-round distribution (it need not sum to 1: it is normalized; an empty one gives undefined). */
export function slotStats(dist: readonly number[], round: 1 | 2, slotValue: BoardInput["slotValue"], scale?: readonly number[]): BoardSlotStats | undefined {
  const total = dist.reduce((s, x) => s + x, 0);
  if (!(total > 0)) return undefined;
  const p = dist.map((x) => x / total);
  const base = (round - 1) * 30;
  let expectedSlot = 0;
  let likely = 0;
  const byYear = new Array<number>(BOARD_YEARS).fill(0);
  let salary = 0;
  const salaryKnown = round === 2 || !!scale?.length;
  let cum = 0;
  let lo = 0;
  let hi = 0;
  p.forEach((q, k) => {
    const n = base + k + 1;
    expectedSlot += q * n;
    if (q > (p[likely] ?? 0)) likely = k;
    slotYears(slotValue, n).forEach((v, i) => (byYear[i]! += q * v));
    if (round === 2) salary += q * SECOND_ROUND_SALARY;
    else if (scale?.length) salary += q * (scale[Math.min(k, scale.length - 1)] ?? 0);
    const before = cum;
    cum += q;
    if (before < 0.1 && cum >= 0.1) lo = n;
    if (before < 0.9 && cum >= 0.9) hi = n;
  });
  if (!hi) hi = base + p.length;
  if (!lo) lo = base + 1;
  const top = (k: number) => p.slice(0, Math.max(0, k - base)).reduce((s, x) => s + x, 0);
  return {
    expectedSlot: Math.round(expectedSlot * 10) / 10,
    likelySlot: base + likely + 1,
    range: [lo, hi],
    pTop3: r4(top(3)),
    pTop5: r4(top(5)),
    pTop10: r4(top(10)),
    value: r0(byYear.reduce((s, x) => s + x, 0)),
    byYear: byYear.map(r0),
    ...(salaryKnown ? { salary: r0(salary) } : {}),
  };
}

export function buildDraftBoard(input: BoardInput): DraftBoard {
  const notes: string[] = [];
  const oddsOf = new Map(input.odds.map((o) => [o.teamId, o]));
  const picks: BoardPick[] = [];
  for (const p of input.picks.filter((x) => x.year === input.year).sort((a, b) => a.round - b.round || a.from.localeCompare(b.from))) {
    const o = p.fromTeamId ? oddsOf.get(p.fromTeamId) : undefined;
    const dist = (p.round === 1 ? o?.firstDist : o?.secondDist) ?? [];
    const stats = slotStats(dist, p.round, input.slotValue, input.scale);
    if (!stats) {
      notes.push(`${p.from} ${p.round === 1 ? "first" : "second"}: no draft order for its team tonight`);
      continue;
    }
    picks.push({ year: p.year, round: p.round, from: p.from, ...(p.fromName ? { fromName: p.fromName } : {}), ...(p.fromTeamId ? { fromTeamId: p.fromTeamId } : {}), dist: dist.map(r4), ...stats });
  }
  const me = oddsOf.get(input.myTeamId);
  let tank: BoardTank | undefined;
  if (me) {
    const bottomThree = me.firstDistIfBottomThree ? slotStats(me.firstDistIfBottomThree, 1, input.slotValue, input.scale) : undefined;
    const threeBalls = me.firstDistIfThreeBalls ? slotStats(me.firstDistIfThreeBalls, 1, input.slotValue, input.scale) : undefined;
    tank = {
      pBottomThree: r4(me.pBottomThree),
      pThreeBalls: r4(me.pThreeBalls),
      ...(bottomThree ? { bottomThree } : {}),
      ...(threeBalls ? { threeBalls } : {}),
      ...(bottomThree && threeBalls ? { gain: bottomThree.value - threeBalls.value } : {}),
    };
    const ownFirst = input.picks.some((p) => p.year === input.year && p.round === 1 && p.fromTeamId === input.myTeamId);
    if (!ownFirst) notes.push("the Hawks' own first is not on their roster tonight: the tank view is for a pick they do not hold");
  }
  if (!input.scale?.length) notes.push("no rookie scale on the cap tables tonight: firsts carry no salary");
  notes.push("league pick n is valued as NBA pick n (the slot curve); picks 17-30 go worst record first, as the NBA orders them (the CBA gives no order past the lottery)");
  return {
    version: DRAFT_BOARD_VERSION,
    year: input.year,
    picks,
    ...(tank ? { tank } : {}),
    curve: Array.from({ length: 60 }, (_, i) => r0(slotYears(input.slotValue, i + 1).reduce((s, x) => s + x, 0))),
    ...(input.scale?.length ? { scale: [...input.scale] } : {}),
    ...(input.watch ? { watch: input.watch } : {}),
    notes,
  };
}

/** A real draftee (after the June NBA draft: `fixtures/ingest/nba/drafts-wikipedia.csv`). */
export interface Draftee {
  name: string;
  /** NBA overall pick. */
  slot: number;
  nbaTeam?: string;
  /** Taken in the league already (a rostered player). */
  taken?: boolean;
}

export interface ClassRow extends Draftee {
  rank: number;
  /** Four-year points at his NBA slot. */
  value: number;
}

/**
 * The June board: the class still on the board, best first by the slot curve's value at his real NBA slot (the same
 * value the dynasty model gives a rookie until his first season, docs/NBA-DYNASTY.md). Until the prospect model passes
 * its study, the slot is the only ranking input.
 */
export function rankDraftClass(draftees: readonly Draftee[], slotValue: BoardInput["slotValue"]): ClassRow[] {
  return draftees
    .filter((d) => !d.taken && d.slot >= 1)
    .map((d) => ({ ...d, value: r0(slotYears(slotValue, d.slot).reduce((s, x) => s + x, 0)) }))
    .sort((a, b) => b.value - a.value || a.slot - b.slot)
    .map((d, i) => ({ ...d, rank: i + 1 }));
}
