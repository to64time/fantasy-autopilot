/**
 * Small argument checks and defaults for the tools (audit BUG-230).
 */

/** `--hours` for `pnpm trigger:runs`: a whole number of hours (up to 30 days); anything else throws, never "NaNh". */
export function hoursArg(raw: string | undefined): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 720) throw new Error(`--hours ${JSON.stringify(raw)}: expected a whole number of hours from 1 to 720`);
  return n;
}

/**
 * The newest NBA draft `pnpm nba:drafts` reads by default: this year's from June on (the draft is held late in June, and
 * the tool is run right after it), last year's before. It was this year's only from July, so the run after the June
 * draft left it out. A run in June before the draft fails the draft's checks (no picks yet) and writes nothing; pass
 * `--to` with last year then.
 */
export function latestDraftYear(now: Date = new Date()): number {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit" }).format(now).split("-").map(Number);
  return y! - (m! < 6 ? 1 : 0);
}
