/**
 * Study RD (docs/NBA-DYNASTY.md → RD, pre-registered Nov 22 2026): the draft-slot values on the real picks.
 *
 * Every draft-slot value live today (`nba-dynasty-v1.5`: S1 in `draft.years`, the round spread values in
 * `draft.round`) was built from sportsdataverse's `espn_nba_draft` files, which hold ESPN's pre-draft prospect order,
 * not the picks. RD changes nothing but that input: Y1-F's shipped rule (F*, weights halving every 2 drafts), S1's
 * form, the spread rule, the rosters and the rolling origins stay as registered. Both arms are scored on the real picks
 * (the player drafted at each slot, in the round the draft put him):
 *   - E, today: the values built at each origin from ESPN's order (what runs live since "Real picks now": today's
 *     curve at the real slot);
 *   - W, the refit: the same values built from the real picks.
 * Gates (Y1-F's frame, test drafts 2020-2025): G1 the rookies' S1 per-pick summary not worse than E's by more than one
 * jackknife SE of the paired difference; G2 the firsts' spread |window level| at most E's or 5%; G3 the seconds' at most
 * E's or 15%. W ships (as `nba-dynasty-v1.6`, after Kyle's OK) only if all three pass.
 */
import type { DraftSample } from "./nba-dynasty";
import { jackknife } from "./nba-y1";
import { type PickScheme, type Y1FEvaluation, evaluateY1F, slotSummary } from "./nba-y1-fix";
import type { Y1PRow } from "./nba-y1-picks";
import type { SixthRoster } from "./nba-picks";

export const RD_STUDY = {
  /** Y1-F's F*, the live scheme since v1.5: unchanged. */
  scheme: { kind: "halfLife", h: 2 } as PickScheme,
  /** Y1-F's test drafts, rolling origins: the gates. */
  testDrafts: [2020, 2025] as [number, number],
  /** Study B's / Y1-P's test drafts: reported beside, not gated. */
  wideDrafts: [2015, 2025] as [number, number],
  lastSeason: 2026,
  firstsFloor: 0.05,
  secondsFloor: 0.15,
  comparisons: 1,
} as const;

export type RdArm = Y1FEvaluation & { slotRows: Y1PRow[] };

/** Arm E (values from ESPN's order) and arm W (from the real picks), both scored on the real picks. */
export function evaluateRd(espn: readonly DraftSample[], real: readonly DraftSample[], rosters: readonly SixthRoster[], drafts: [number, number], lastSeason: number = RD_STUDY.lastSeason): { e: RdArm; w: RdArm } {
  const opts = { drafts, lastSeason, evalSamples: real };
  return { e: evaluateY1F(espn, rosters, RD_STUDY.scheme, opts), w: evaluateY1F(real, rosters, RD_STUDY.scheme, opts) };
}

export interface RdDecision {
  g1: boolean;
  g2: boolean;
  g3: boolean;
  ships: boolean;
  slotDiff: { value: number; se: number };
  lines: string[];
}

/** The pre-registered gates for W against E on the test drafts. */
export function rdDecision(e: RdArm, w: RdArm): RdDecision {
  const pct = (x: number) => `${x >= 0 ? "+" : ""}${(100 * x).toFixed(1)}%`;
  const drafts = [...new Set(e.slotRows.map((r) => r.draft))].sort((a, b) => a - b);
  const slotDiff = jackknife(drafts, (drop) => slotSummary(w.slotRows, drop) - slotSummary(e.slotRows, drop));
  const g1 = slotDiff.value <= slotDiff.se;
  const g2 = Math.abs(w.spread.round1.windowLevel) <= Math.max(RD_STUDY.firstsFloor, Math.abs(e.spread.round1.windowLevel));
  const g3 = Math.abs(w.spread.round2.windowLevel) <= Math.max(RD_STUDY.secondsFloor, Math.abs(e.spread.round2.windowLevel));
  const lines = [
    `rookies (S1): summary ${e.slot.summary.toFixed(0)} -> ${w.slot.summary.toFixed(0)} (diff ${slotDiff.value.toFixed(1)} ± ${slotDiff.se.toFixed(1)}, G1 ${g1}); levels R1 ${pct(e.slot.round1.windowLevel)} -> ${pct(w.slot.round1.windowLevel)}, R2 ${pct(e.slot.round2.windowLevel)} -> ${pct(w.slot.round2.windowLevel)}`,
    `firsts (spread): ${pct(e.spread.round1.windowLevel)} -> ${pct(w.spread.round1.windowLevel)} ± ${(100 * w.spread.round1.se).toFixed(1)} (G2 ${g2})`,
    `seconds (spread): ${pct(e.spread.round2.windowLevel)} -> ${pct(w.spread.round2.windowLevel)} ± ${(100 * w.spread.round2.se).toFixed(1)} (G3 ${g3})`,
  ];
  return { g1, g2, g3, ships: g1 && g2 && g3, slotDiff, lines };
}
