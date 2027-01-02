/**
 * Protected picks and pick swaps in the Hawks' trade ideas (Kyle, Dec 21 2026: "yes" to building them; the rules are
 * the commissioner's post of Dec 20 2026 and the CBA, encoded in @fa/rules `picks.ts`; docs/TRADE-BRAINSTORM.md →
 * Protected picks and swaps). Two parts:
 *
 * - **Values.** A pick's slot is drawn from a distribution: this season's draft from the finish odds (`firstDist` /
 *   `secondDist`: the lottery's balls and the rest of the round by record), next season's from the same odds pulled
 *   toward even by the rank persistence the dynasty fit's own B2 ratios imply (`rankPersistence`: how much of a rank
 *   effect this season's draft shows a year later, ≈0.64), later drafts even. A slot is worth `slotValue` (the fit's
 *   draft curve) in each career year, scaled so an even draw is worth the round's value (`roundValue`), as every plain
 *   pick is. Then:
 *   - a top-N protected pick is worth its plain value times the share of it that lands past N, plus the chance it lands
 *     in the top N times its backup's value (the next year's 1st of the same team drawn from the odds given that the
 *     team landed in the top N, by the same persistence; any other backup at its own value);
 *   - a swap is worth, to the team that gets the better pick, E[max(0, v(their slot) − v(its own slot))] each season,
 *     and costs the other team exactly that.
 *   The lottery's limits on a pick (FODS's ledger: "Cannot be #1 or top 5") move the barred slots' chance to the next
 *   slot allowed, as the commissioner described.
 * - **Terms to offer.** For each team, the protected versions of its 1sts (top 5 and top 10 by default, each with the
 *   best backup it can give: its next 1st, else its 2nds, else nothing) and the swaps worth most to us (their 1st against
 *   our weakest 1st of that draft), never on a pick FODS shows frozen, protected or already in a swap, never a protection
 *   that would leave a team without a 1st in two straight drafts on any way it resolves (provision
 *   pick-protection-open-points), never top 12 through 15.
 *
 * Every term asset keeps a `pick:` id, so whatever reads players out of an idea by that prefix still reads it as a pick.
 * No model is fit here: the values come from the shipped dynasty fit (nba-dynasty-v1) and tonight's finish odds.
 */
import { type Cap, type DraftPick, type PickBackup, type PickTerm, checkPickTerm, pickTermLabel, pickTermOutcomes, stepienGaps } from "@fa/rules";
import type { PickRankRatios } from "./pick-ranks";

/** What the values need: the window, the fit's slot curve and round values, and tonight's odds. */
export interface PickSlotModel {
  /** This season by its end year (2027 = 2026-27): its draft is "this season's". */
  currentSeason: number;
  /** Seasons in the window. */
  seasons: number;
  /** A slot's value (1-60) in a draftee's career year `y` (1 = rookie season): the fit's `draftSlotValue`. */
  slotValue: (n: number, y: number) => number;
  /** The round's value in career year `y` for a pick whose slot is not known: the fit's `roundPickValue`. */
  roundValue: (round: 1 | 2, y: number) => number;
  /** This season's draft: P(slot k of its round), k = 1..30, by the pick's original team's code; undefined when not read. */
  odds?: (from: string, round: 1 | 2) => readonly number[] | undefined;
  /** How much of this season's draft position carries to the next (0 = none, 1 = all): `rankPersistence`. */
  persistence: number;
  /** The lottery's limits on a pick, by `pickKey` (FODS's ledger). */
  limits?: ReadonlyMap<string, { noFirst: boolean; noTop?: number }>;
}

const pickKey = (p: DraftPick) => `${p.year}|${p.round}|${p.from}`;
const SLOTS = 30;
const even = (): number[] => new Array<number>(SLOTS).fill(1 / SLOTS);

/**
 * How much of a team's draft rank carries to next season's draft, from the fit's own B2 ratios (round 1, k = 0 and
 * k = 1): the least-squares slope of next season's ratio less 1 on this season's ratio less 1. 0.5 when the ratios are
 * missing (a guess the notes name).
 */
export function rankPersistence(byRank: PickRankRatios | undefined): number {
  const r0 = byRank?.horizons.find((h) => h.k === 0 && (h.round ?? 1) === 1)?.ratios;
  const r1 = byRank?.horizons.find((h) => h.k === 1 && (h.round ?? 1) === 1)?.ratios;
  if (!r0?.length || !r1 || r1.length !== r0.length) return 0.5;
  let num = 0;
  let den = 0;
  for (let i = 0; i < r0.length; i++) {
    num += (r0[i]! - 1) * (r1[i]! - 1);
    den += (r0[i]! - 1) ** 2;
  }
  return den > 0 ? Math.min(1, Math.max(0, num / den)) : 0.5;
}

function normalized(p: readonly number[] | undefined): number[] | undefined {
  if (!p || p.length !== SLOTS) return undefined;
  const s = p.reduce((t, x) => t + (Number.isFinite(x) && x > 0 ? x : 0), 0);
  return s > 0 ? p.map((x) => (Number.isFinite(x) && x > 0 ? x / s : 0)) : undefined;
}

/** The barred slots' chance moved to the first slot allowed (the commissioner, Dec 20 2026: "reallocated to the next best available pick"). */
export function withLotteryLimit(p: readonly number[], limit: { noFirst: boolean; noTop?: number } | undefined): number[] {
  const out = [...p];
  if (!limit) return out;
  const barred = Math.max(limit.noTop ?? 0, limit.noFirst ? 1 : 0);
  if (barred <= 0 || barred >= SLOTS) return out;
  let moved = 0;
  for (let k = 0; k < barred; k++) {
    moved += out[k]!;
    out[k] = 0;
  }
  out[barred] = out[barred]! + moved;
  return out;
}

/** A pick's chances of each slot of its round (index 0 = slot 1), as described above. */
export function pickSlotOdds(m: PickSlotModel, pick: DraftPick): number[] {
  const k = pick.year - m.currentSeason;
  const d0 = k === 0 || k === 1 ? normalized(m.odds?.(pick.from, pick.round)) : undefined;
  let p: number[];
  if (k === 0 && d0) p = d0;
  else if (k === 1 && d0) p = d0.map((x) => m.persistence * x + (1 - m.persistence) / SLOTS);
  else p = even();
  return withLotteryLimit(p, m.limits?.get(pickKey(pick)));
}

/** Next season's draft for the same team, given this season's pick landed in its top `top`: the same persistence. */
function nextGivenTop(m: PickSlotModel, p: readonly number[], top: number): number[] {
  const inTop = p.slice(0, top).reduce((t, x) => t + x, 0);
  if (!(inTop > 0)) return even();
  const cond = p.map((x, i) => (i < top ? x / inTop : 0));
  return cond.map((x) => m.persistence * x + (1 - m.persistence) / SLOTS);
}

const slotOf = (round: 1 | 2, k: number) => (round === 1 ? k : SLOTS + k);
const careerYear = (m: PickSlotModel, year: number, season: number) => m.currentSeason + season - year;

/** E[slot value] under `p` in career year `y`, the part past `top` when given. */
function expected(m: PickSlotModel, round: 1 | 2, p: readonly number[], y: number, pastTop = 0): number {
  let s = 0;
  for (let i = pastTop; i < SLOTS; i++) s += p[i]! * m.slotValue(slotOf(round, i + 1), y);
  return s;
}

/** A pick's window values from its slot chances: the round's value × E_p[slot value] / E_even[slot value], each season. */
export function valuesFromOdds(m: PickSlotModel, pick: DraftPick, p: readonly number[]): number[] {
  return Array.from({ length: m.seasons }, (_, i) => {
    const y = careerYear(m, pick.year, i);
    if (y < 1) return 0;
    const flat = expected(m, pick.round, even(), y);
    return flat > 0 ? Math.round(m.roundValue(pick.round, y) * (expected(m, pick.round, p, y) / flat)) : 0;
  });
}

/** The chance a pick lands in its top `top`. */
export function chanceInTop(m: PickSlotModel, pick: DraftPick, top: number): number {
  return pickSlotOdds(m, pick).slice(0, top).reduce((t, x) => t + x, 0);
}

/**
 * A protected pick's window values: the plain pick's (`plain`, as the ideas value it) times the share that lands past the
 * protection, plus the chance it lands inside it times the backup's values. A backup 1st of the same team the next draft
 * is drawn from the odds given the protection held (`nextGivenTop`); any other backup at its plain value.
 */
export function protectedPickValues(m: PickSlotModel, term: Extract<PickTerm, { kind: "protected" }>, plain: (p: DraftPick) => readonly number[]): number[] {
  return chainValues(m, term.pick, term.top, term.else, pickSlotOdds(m, term.pick), plain(term.pick), plain);
}

function chainValues(m: PickSlotModel, pick: DraftPick, top: number, backup: PickBackup, p: readonly number[], base: readonly number[], plain: (p: DraftPick) => readonly number[]): number[] {
  const pTop = p.slice(0, top).reduce((t, x) => t + x, 0);
  const backupValues = (): readonly number[] => {
    if (backup.kind === "nothing") return new Array<number>(m.seasons).fill(0);
    if (backup.kind === "picks") return Array.from({ length: m.seasons }, (_, i) => backup.picks.reduce((t, b) => t + (plain(b)[i] ?? 0), 0));
    const next = backup.pick;
    const linked = next.from === pick.from && next.round === pick.round && next.year === pick.year + 1;
    const q = linked ? withLotteryLimit(nextGivenTop(m, p, top), m.limits?.get(pickKey(next))) : pickSlotOdds(m, next);
    const own = linked ? valuesFromOdds(m, next, q) : plain(next);
    return backup.top === undefined || !backup.else ? own : chainValues(m, next, backup.top, backup.else, q, own, plain);
  };
  const b = backupValues();
  return Array.from({ length: m.seasons }, (_, i) => {
    const y = careerYear(m, pick.year, i);
    const all = y >= 1 ? expected(m, pick.round, p, y) : 0;
    const share = all > 0 ? expected(m, pick.round, p, y, top) / all : 1 - pTop;
    return Math.round((base[i] ?? 0) * share + pTop * (b[i] ?? 0));
  });
}

/**
 * A swap's window values to the team that gets the better pick (and its cost to the other): each season,
 * E[max(0, v(slot of `pick`) − v(slot of `with`))] on the fit's curve, scaled as plain picks are. The two picks' slots are
 * drawn independently.
 */
export function swapValues(m: PickSlotModel, term: Extract<PickTerm, { kind: "swap" }>): number[] {
  const pa = pickSlotOdds(m, term.pick);
  const pb = pickSlotOdds(m, term.with);
  const round = term.pick.round;
  return Array.from({ length: m.seasons }, (_, i) => {
    const y = careerYear(m, term.pick.year, i);
    if (y < 1) return 0;
    const flat = expected(m, round, even(), y);
    if (!(flat > 0)) return 0;
    const v = Array.from({ length: SLOTS }, (_, k) => m.slotValue(slotOf(round, k + 1), y));
    let gain = 0;
    for (let a = 0; a < SLOTS; a++) for (let b = 0; b < SLOTS; b++) if (v[a]! > v[b]!) gain += pa[a]! * pb[b]! * (v[a]! - v[b]!);
    return Math.round((m.roundValue(round, y) / flat) * gain);
  });
}

// ---- Ids and assets ----

function backupId(b: PickBackup): string {
  if (b.kind === "nothing") return "none";
  if (b.kind === "picks") return b.picks.map(pickKey).join("+");
  return b.top === undefined || !b.else ? pickKey(b.pick) : `${pickKey(b.pick)}~top${b.top}~else:${backupId(b.else)}`;
}

/**
 * A term's id in the ideas: a `pick:` id of its base pick with the terms after "~" ("pick:2028|1|PHI~top5~else:2029|1|PHI",
 * "pick:2028|1|PHI~swap:ATL"), so a reader that sorts players from picks by the prefix still reads it as a pick.
 */
export function pickTermId(t: PickTerm): string {
  return t.kind === "swap" ? `pick:${pickKey(t.pick)}~swap:${t.with.from}` : `pick:${pickKey(t.pick)}~top${t.top}~else:${backupId(t.else)}`;
}

/** A pick id with terms (a protected pick or a swap), which the Trades page cannot grade. */
export const isTermPickId = (id: string) => id.startsWith("pick:") && id.includes("~");
/** A swap's id. */
export const isSwapPickId = (id: string) => isTermPickId(id) && id.includes("~swap:");

/** A term as an idea's asset: its name (`pickTermLabel`), its values, the base pick for the counts and the term itself. */
export interface PickTermAsset {
  id: string;
  name: string;
  kind: "pick";
  values: number[];
  pick: { year: number; round: 1 | 2; from: string };
  terms: PickTerm;
  /** What the term is worth against the plain pick, for the notes: "top-10 protected: 71% of the plain 1st". */
  note?: string;
}

export function termAsset(t: PickTerm, values: number[], note?: string): PickTermAsset {
  return { id: pickTermId(t), name: pickTermLabel(t), kind: "pick", values, pick: { year: t.pick.year, round: t.pick.round, from: t.pick.from }, terms: t, ...(note ? { note } : {}) };
}

// ---- Which terms to offer ----

/** front-office.json `trades.pickTerms` (Kyle, Dec 21 2026). */
export interface PickTermRules {
  /** Swaps a team may give us in a sell. */
  swaps: boolean;
  /** Protected 1sts a team may give us in a sell (where a first is allowed), and ours in a buy. */
  protected: boolean;
  /** The protections offered (each within top 1 to 11). */
  protectedTops: number[];
  /**
   * A protected 1st back for an expiring vet (one the Dec 8 rule keeps from asking for a first): false keeps protected
   * 1sts to the deals where a first was already allowed (the coordinator's call of Dec 21 2026 on the recommendation).
   */
  protectedForExpiring: boolean;
  /** Swaps kept per team (the ones worth most to us). */
  swapsPerTeam: number;
  /** Drafts from this season's on that terms are made for (4: 2027-2030). */
  years: number;
}

export const DEFAULT_PICK_TERM_RULES: PickTermRules = { swaps: true, protected: true, protectedTops: [5, 10], protectedForExpiring: false, swapsPerTeam: 2, years: 4 };

/** The `trades.pickTerms` block, checked; the defaults when absent. */
export function parsePickTermRules(raw: unknown): PickTermRules {
  if (raw === undefined || raw === null) return DEFAULT_PICK_TERM_RULES;
  const r = { ...DEFAULT_PICK_TERM_RULES, ...(raw as Partial<PickTermRules>) };
  if (!Array.isArray(r.protectedTops) || r.protectedTops.some((t) => !Number.isInteger(t) || t < 1 || t > 11)) throw new Error("front-office.json trades.pickTerms.protectedTops: whole numbers from 1 to 11 (no top 12 through 15: CBA Pg. 10 (C); deeper is not written)");
  if (!Number.isInteger(r.swapsPerTeam) || r.swapsPerTeam < 0) throw new Error("front-office.json trades.pickTerms.swapsPerTeam: a whole number, 0 or more");
  if (!Number.isInteger(r.years) || r.years < 1) throw new Error("front-office.json trades.pickTerms.years: a whole number, 1 or more");
  return r;
}

/** One pick as the term builder sees it: owned by the team, and what FODS's ledger says of it. */
export interface TermPick extends DraftPick {
  /** FODS: frozen, protected, in a swap or carrying a conditional: no new term on it, and not offered plain either. */
  encumbered?: boolean;
  /** FODS's 🔒 STEPIEN: the 1st cannot go plain (a swap on it still can). */
  stepienLocked?: boolean;
}

export interface TermOptions {
  model: PickSlotModel;
  cap: Cap;
  rules: PickTermRules;
  /** A plain pick's window values, as the ideas value it (round value × the B2 ratio by its team's rank). */
  plain: (p: DraftPick) => readonly number[];
  /** The window's weights, to rank swaps by what they are worth to us. */
  weights: readonly number[];
  /** The day ("YYYY-MM-DD"): the Stepien horizon is a draft later from June 1 of the next draft's year (audit BUG-058). */
  date?: string;
}

const weighted = (vs: readonly number[], w: readonly number[]) => vs.reduce((t, v, i) => t + v * (w[i] ?? 0), 0);

/** Does the team still have a 1st in every two straight drafts on every way the protection can resolve? */
export function stepienHolds(cap: Cap, owned: readonly DraftPick[], term: PickTerm, date?: string): boolean {
  if (!cap.picks.stepien || term.kind === "swap") return true;
  const before = new Set(stepienGaps(cap, owned, date).map((g) => g[0]));
  return pickTermOutcomes(term).every((gone) => {
    const out = new Set(gone.map(pickKey));
    return !stepienGaps(cap, owned.filter((p) => !out.has(pickKey(p))), date).some((g) => !before.has(g[0]));
  });
}

const firstsOf = (picks: readonly TermPick[], year: number) => picks.filter((p) => p.round === 1 && p.year === year);
const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * The protected versions of a team's 1sts it could send: each free 1st of the next `rules.years` drafts that can go
 * plain, at each protection in `rules.protectedTops`, with the best backup the team can give (its next 1st if it may go
 * on every way the chain resolves, else up to two of its 2nds of that draft and the next, else nothing). A version worth
 * 97% or more of the plain pick is left out (the protection changes nothing).
 */
export function protectedTerms(o: TermOptions, picks: readonly TermPick[]): PickTermAsset[] {
  if (!o.rules.protected) return [];
  const m = o.model;
  const owned = picks.map(({ year, round, from }) => ({ year, round, from }));
  const free = (p: TermPick) => !p.encumbered;
  const out: PickTermAsset[] = [];
  for (const base of picks) {
    if (base.round !== 1 || !free(base) || base.stepienLocked || base.year < m.currentSeason || base.year >= m.currentSeason + o.rules.years) continue;
    const pick = { year: base.year, round: 1 as const, from: base.from };
    const plain = o.plain(pick);
    const plainW = weighted(plain, o.weights);
    if (!(plainW > 0)) continue;
    const next = picks.find((p) => p.round === 1 && p.year === base.year + 1 && p.from === base.from && free(p));
    const seconds = picks.filter((p) => p.round === 2 && free(p) && (p.year === base.year || p.year === base.year + 1)).slice(0, 2);
    for (const top of o.rules.protectedTops) {
      const backups: PickBackup[] = [
        ...(next ? [{ kind: "pick" as const, pick: { year: next.year, round: 1 as const, from: next.from } }] : []),
        ...(seconds.length ? [{ kind: "picks" as const, picks: seconds.map(({ year, round, from }) => ({ year, round, from })) }] : []),
        { kind: "nothing" as const },
      ];
      for (const backup of backups) {
        const t: PickTerm = { kind: "protected", pick, top, else: backup };
        if (checkPickTerm(o.cap, t).some((f) => f.level !== "note")) continue;
        if (!stepienHolds(o.cap, owned, t, o.date)) continue;
        const values = protectedPickValues(m, t, o.plain);
        const share = weighted(values, o.weights) / plainW;
        // Worth all but nothing less than the plain pick with this backup: a weaker backup may make it a real protection.
        if (share >= 0.97) continue;
        out.push(termAsset(t, values, `top-${top} protected: ${pct(share)} of the plain 1st (${pct(chanceInTop(m, pick, top))} it lands in the top ${top})`));
        break;
      }
    }
  }
  return out;
}

/**
 * The swaps a team could give us, worth most to us first: for each of the next `rules.years` drafts, its free 1st against
 * our weakest free 1st that draft (by the odds), kept when worth anything; `rules.swapsPerTeam` at most. A 1st the Stepien
 * rule holds back can still be swapped (CBA Pg. 5).
 */
export function swapTerms(o: TermOptions, theirs: readonly TermPick[], ours: readonly TermPick[]): PickTermAsset[] {
  if (!o.rules.swaps || o.rules.swapsPerTeam <= 0) return [];
  const m = o.model;
  const found: Array<{ a: PickTermAsset; w: number }> = [];
  for (let year = m.currentSeason; year < m.currentSeason + o.rules.years; year++) {
    const mine = firstsOf(ours, year).filter((p) => !p.encumbered);
    if (!mine.length) continue;
    const byOdds = (p: TermPick) => weighted(valuesFromOdds(m, p, pickSlotOdds(m, p)), o.weights);
    const weakest = [...mine].sort((a, b) => byOdds(a) - byOdds(b))[0]!;
    for (const p of firstsOf(theirs, year).filter((x) => !x.encumbered)) {
      const t: PickTerm = { kind: "swap", pick: { year, round: 1, from: p.from }, with: { year, round: 1, from: weakest.from } };
      if (checkPickTerm(o.cap, t).some((f) => f.level !== "note")) continue;
      const values = swapValues(m, t);
      const w = weighted(values, o.weights);
      if (!(w > 0)) continue;
      const plainW = byOdds(weakest);
      found.push({ a: termAsset(t, values, `the better of their ${year} 1st (${p.from}) and ours (${weakest.from}): it adds ${plainW > 0 ? pct(w / plainW) : "?"} of our pick's value`), w });
    }
  }
  return found.sort((x, y) => y.w - x.w).slice(0, o.rules.swapsPerTeam).map((f) => f.a);
}
