/**
 * Guards for `pnpm backtest:prospect` (audit H-21), of the kind the other study tools already have:
 *  - `--write-fit` over the shipped fit (`fixtures/models/prospect-rating-v1.json`, read by the worker) needs `--force`
 *    and a `--fit-version` above the live one, and study B's recorded pass;
 *  - `--record` is the study's ONE scored run: it is refused when the ledger already has the look, and the look is
 *    written before the outcomes are scored, so a run that looks bad cannot be dropped without a trace.
 */
import { versionRefusal } from "./fit-guard";

/** The study's line in `docs/backtest/ledger.json` → `dynasty.looks[].study` starts with this. */
export const PROSPECT_LOOK_PREFIX = "Prospect rating:";

/** Why `--record` may not run; undefined when it may (no look of this study in the ledger yet). */
export function prospectRecordRefusal(looks: ReadonlyArray<{ study?: string; date?: string }>): string | undefined {
  const done = looks.find((l) => typeof l.study === "string" && l.study.startsWith(PROSPECT_LOOK_PREFIX));
  if (!done) return undefined;
  return `the prospect-rating study was already scored (${done.date ?? "date unknown"}, in the ledger): it has one scored run, so --record is refused. A new study needs its own pre-registration.`;
}

/**
 * Why `--write-fit <out>` may not write; undefined when it may. A new file needs study B's recorded pass only; an
 * existing one also needs `--force` and a version above the live one.
 */
export function prospectFitRefusal(o: { out: string; exists: boolean; force: boolean; version: string; liveVersion: string | undefined; studyBPassed: boolean | undefined }): string | undefined {
  if (o.studyBPassed !== true) return `refusing to write ${o.out}: the recorded study (docs/backtest/prospect-rating.json) does not show study B passing`;
  if (!o.exists) return undefined;
  if (!o.force) return `${o.out} exists (the shipped prospect fit the worker reads): refusing to overwrite it without --force and --fit-version <label above ${o.liveVersion ?? "the live one"}>`;
  return versionRefusal(o.version, o.liveVersion, "--fit-version");
}
