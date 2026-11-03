/**
 * Guards for the tools that write a model fixture (`fixtures/models/*.json`): a fit is versioned data the live planner
 * and the simulation seeds read, so a tool never replaces it silently.
 *   - `pnpm model:fit` (audit BUG-033) refused to stop at nothing: with no flags it wrote a fresh fit over the live one,
 *     without the later-week rank, the hazard or the handcuff, under the old version label.
 *   - The NBA studies' `--write-fit` (audit BUG-075) wrote older-labelled fits (v1, v1.1, v1.3) over the live v1.4,
 *     dropping the blocks later rounds had added.
 * Now: an existing fixture is replaced only with `--force` (the NFL fit) or a new version above the live one (both), and
 * a refit is merged onto the live fixture so the blocks it does not refit stay as they are.
 */
import { existsSync, readFileSync } from "node:fs";

/** A label's model ("nba-daily-") and its numeric version ([1, 4] for "nba-daily-v1.4"); undefined when it has none. */
export function parseVersion(label: string): { model: string; parts: number[] } | undefined {
  const m = /^(.*?)v(\d+(?:\.\d+)*)$/.exec(label.trim());
  return m ? { model: m[1]!, parts: m[2]!.split(".").map(Number) } : undefined;
}

/** a − b on the numeric parts (missing parts are 0: v1 = v1.0); undefined when the labels name different models. */
export function compareVersions(a: string, b: string): number | undefined {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb || pa.model !== pb.model) return undefined;
  for (let i = 0; i < Math.max(pa.parts.length, pb.parts.length); i++) {
    const d = (pa.parts[i] ?? 0) - (pb.parts[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Why `next` may not replace a fixture whose version is `live`; undefined when it may (a higher version of the same
 * model, or no live fixture). `flag` names the option that sets a new label, for the message.
 */
export function versionRefusal(next: string, live: string | undefined, flag = "--version"): string | undefined {
  if (live === undefined) return undefined;
  const d = compareVersions(next, live);
  if (d === undefined) return `refusing to write ${next} over ${live}: not a version of the same model (pass ${flag} <model>-v<N.N> above ${live})`;
  if (d <= 0) return `refusing to write ${next} over the live ${live}: a fit is only replaced by a higher version (pass ${flag} with a label above ${live})`;
  return undefined;
}

/** The fixture at `path` when it exists: the live fit a write there would replace. */
export function readFixture<T>(path: string): T | undefined {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : undefined;
}

/**
 * For a study's `--write-fit <path>` with the version it would write: exits before the study runs when that version is
 * not above the fixture at `path` (audit BUG-075). Nothing to check without `--write-fit`.
 */
export function guardFitWrite(path: string | undefined, version: string): void {
  if (!path) return;
  const refusal = versionRefusal(version, readFixture<{ version?: string }>(path)?.version);
  if (refusal) {
    console.error(`${refusal}; nothing was run and ${path} is unchanged`);
    process.exit(1);
  }
}

/**
 * A refit built on the live fixture: every key of `live` the refit does not set is kept (later rounds' blocks, the
 * decisions recorded in the fixture), and for each key in `nested` the two objects are merged one level down (the NBA
 * fit's `params`, the dynasty fit's `aging`), the refit winning key by key. A key the refit sets to `undefined` is
 * dropped from the JSON: the refit decided it.
 */
export function buildOnLive<T extends object>(live: T | undefined, refit: T, nested: readonly (keyof T & string)[] = []): T {
  if (!live) return refit;
  const out = { ...live, ...refit } as Record<string, unknown>;
  for (const k of nested) {
    const a = (live as Record<string, unknown>)[k];
    const b = (refit as Record<string, unknown>)[k];
    if (a && typeof a === "object" && b && typeof b === "object") out[k] = { ...(a as object), ...(b as object) };
  }
  return out as T;
}

/** The NFL fit's keys `pnpm model:fit` merges (the rest of `LiveFit` comes from the refit). */
export interface NflFitLike {
  version: string;
  persistence: { hazard?: unknown } & Record<string, unknown>;
  handcuff?: unknown;
  hazardFittedAt?: string;
  laterRank?: unknown;
  [key: string]: unknown;
}

/**
 * `pnpm model:fit`'s full refit merged onto the live NFL fixture (audit BUG-033): the forecast numbers are the refit's;
 * the later-week rank (`laterRank`, Kyle's Oct 30 decision) and any other key the refit does not produce are kept; the
 * healthy-player hazard, the handcuff share and `hazardFittedAt` are kept unless the refit fitted them (`--hazard`).
 */
export function mergeNflFit<T extends NflFitLike>(live: T | undefined, refit: T, opts: { refitHazard: boolean; today: string }): T {
  if (!live) return opts.refitHazard ? ({ ...refit, hazardFittedAt: opts.today } as T) : refit;
  const keepHazard = !opts.refitHazard;
  const hazard = keepHazard ? live.persistence?.hazard : refit.persistence.hazard;
  const out: NflFitLike = { ...live, ...refit, persistence: { ...refit.persistence, ...(hazard !== undefined ? { hazard } : {}) } };
  if (keepHazard) {
    if (live.handcuff !== undefined) out.handcuff = live.handcuff;
    else delete out.handcuff;
    if (live.hazardFittedAt !== undefined) out.hazardFittedAt = live.hazardFittedAt;
    else delete out.hazardFittedAt;
  } else out.hazardFittedAt = opts.today;
  if (refit.laterRank === undefined && live.laterRank !== undefined) out.laterRank = live.laterRank;
  return out as T;
}
