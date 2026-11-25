/**
 * The frozen NBA holdout (H0; AUDIT-2026-11.md §4.5), enforced in every scored or tuned pass (Kyle, Nov 24 2026; audit
 * BUG-186: the guard was opt-in per tool, so seven older drivers took `--test 2027` or `--train …,2027`, and a final run
 * could be repeated). The shared entry points that score or fit on seasons (`runPass`, `leaguePriors`, the layer studies,
 * `rosReturnSamples`) call `guardHoldout` themselves: the holdout season is refused unless the caller holds the final
 * token, and the only way to get one is `openFinalHoldout`, which enters the run in the multiplicity ledger first and
 * refuses a second final run of the same study. Kept apart from nba-h0.ts so nba.ts can import it without a cycle.
 */
import type { LedgerLook, MultiplicityLedger } from "./nba-h0";

/**
 * The 2026-27 NBA season (season 2027 in the box files) is the holdout. It is scored once, after its regular season ends,
 * with the final token, and each such run is recorded in the ledger. Its first weeks were already looked at in the audit's
 * live check (§4.3: the early-season over-projection D1 studies), so for D1 the holdout is clean only past those weeks.
 */
export const NBA_HOLDOUT = { season: 2027, opensOn: "2027-04-20" } as const;

export class HoldoutError extends Error {}

/** Proof that a study's one final run on the holdout is entered in the ledger; only `openFinalHoldout` makes one. */
export interface FinalHoldout {
  readonly season: number;
  readonly study: string;
  readonly section: "season" | "dynasty";
}

const issued = new WeakSet<object>();

/**
 * The one final run of a study on the holdout: refused before `NBA_HOLDOUT.opensOn` (`today`, a Pacific date) and when
 * the ledger already holds a final run of the same study; otherwise the run's line (`final: true`, dated `today`) is
 * appended to the holdout season's looks (a daily study) or to the dynasty looks (`section: "dynasty"`) and the ledger is
 * saved (`save`, the tool's file write) before the token is returned, so the run is on record before anything is scored.
 */
export function openFinalHoldout(
  ledger: MultiplicityLedger,
  look: Omit<LedgerLook, "date" | "final">,
  opts: { today: string; save: (ledger: MultiplicityLedger) => void; section?: "season" | "dynasty" },
): FinalHoldout {
  const { season, opensOn } = NBA_HOLDOUT;
  if (opts.today < opensOn) throw new HoldoutError(`the ${season} holdout opens on ${opensOn}, after the regular season (today ${opts.today})`);
  const section = opts.section ?? "season";
  const looks = section === "dynasty" ? ledger.dynasty?.looks : ledger.seasons[String(season)]?.looks;
  if (!looks) throw new HoldoutError(`the ledger has no ${section === "dynasty" ? "dynasty" : `season ${season}`} section to enter the final run in`);
  const earlier = looks.find((l) => l.final && l.study === look.study);
  if (earlier) throw new HoldoutError(`${look.study}: its final run on the ${season} holdout is already in the ledger (${earlier.date}); the holdout is scored once`);
  looks.push({ date: opts.today, ...look, final: true });
  opts.save(ledger);
  const token: FinalHoldout = Object.freeze({ season, study: look.study, section });
  issued.add(token);
  return token;
}

/**
 * Refuse to score or fit on the holdout season (`scored`: the seasons a pass scores or tunes on) unless `final` is a token
 * from `openFinalHoldout`, the study's one final run, entered in the ledger.
 */
export function guardHoldout(scored: readonly number[], opts: { final?: FinalHoldout } = {}): void {
  if (!scored.includes(NBA_HOLDOUT.season)) return;
  if (!opts.final || !issued.has(opts.final) || opts.final.season !== NBA_HOLDOUT.season) {
    throw new HoldoutError(`season ${NBA_HOLDOUT.season} is the frozen holdout (H0): it is scored or tuned on only in a study's one final run, after its regular season (--final-holdout, entered in docs/backtest/ledger.json first), never otherwise`);
  }
}
