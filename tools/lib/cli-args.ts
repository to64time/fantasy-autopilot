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

/**
 * A number given on the command line (audit H-27): finite and inside the limits, or it throws. `Number("abc")` is NaN,
 * and a NaN passed on quietly ends in every figure built from it.
 */
export function numberArg(name: string, raw: string | undefined, opts: { min?: number; max?: number; integer?: boolean } = {}): number {
  const n = raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
  const limits = [opts.integer ? "a whole number" : "a number", opts.min !== undefined ? `at least ${opts.min}` : "", opts.max !== undefined ? `at most ${opts.max}` : ""].filter(Boolean).join(", ");
  if (!Number.isFinite(n) || (opts.integer && !Number.isInteger(n)) || (opts.min !== undefined && n < opts.min) || (opts.max !== undefined && n > opts.max)) {
    throw new Error(`--${name} ${JSON.stringify(raw)}: expected ${limits}`);
  }
  return n;
}

const pacificDate = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/**
 * The date a model file is stamped with (`modelDate`, `fittedAt`; audit H-27). `--date YYYY-MM-DD` when given (a real
 * calendar day, or it throws). Without it, the Pacific day of the newest input (`inputTimes`, the input files' own
 * modification times), so the same inputs give the same file on any later day; with no input time, the Pacific day of
 * `now`. It was the UTC day of the run, which is tomorrow's date in the Pacific evening.
 */
export function modelDateArg(raw: string | undefined, inputTimes: ReadonlyArray<Date> = [], now: Date = new Date()): string {
  if (raw !== undefined) {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00Z`) : undefined;
    if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) throw new Error(`--date ${JSON.stringify(raw)}: expected a day as YYYY-MM-DD`);
    return raw;
  }
  const times = inputTimes.filter((t) => !Number.isNaN(t.getTime()));
  return pacificDate(times.length ? new Date(Math.max(...times.map((t) => t.getTime()))) : now);
}
