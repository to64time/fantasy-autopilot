/**
 * The freshness gate: every input a decision uses must be younger than its source's limit.
 * Too old = hold the decision and say exactly which input is stale, never act on it.
 *
 * An input's age is its data's own age when the data says it (`asOf`: the file's Last-Modified, the scrape date in the
 * rows), else the download time. Measured on the download alone the gate could never fire: the worker re-downloads
 * every 30 minutes, so a file the upstream stopped updating always looked minutes old (audit BUG-023).
 */
import { SOURCES, type SourceKey, isFresh } from "./sources";

export interface InputAge {
  source: SourceKey;
  /** When we downloaded it (the cache's time for a cached copy). */
  fetchedAt: Date;
  /** The data's own time, when known: what the age is measured from. */
  asOf?: Date;
  /** What `asOf` was read from. */
  basis?: "last-modified" | "scrape-date";
}

export interface FreshnessResult {
  ok: boolean;
  stale: Array<{ source: SourceKey; fetchedAt: Date; asOf?: Date; basis?: InputAge["basis"]; ageHours: number; limitHours: number }>;
}

export function checkFreshness(inputs: readonly InputAge[], now: Date = new Date()): FreshnessResult {
  const stale: FreshnessResult["stale"] = [];
  for (const i of inputs) {
    const spec = SOURCES[i.source];
    const since = i.asOf ?? i.fetchedAt;
    if (!isFresh(spec, since, now)) {
      stale.push({ source: i.source, fetchedAt: i.fetchedAt, ...(i.asOf ? { asOf: i.asOf } : {}), ...(i.basis ? { basis: i.basis } : {}), ageHours: (now.getTime() - since.getTime()) / 3_600_000, limitHours: spec.maxAgeMs / 3_600_000 });
    }
  }
  return { ok: stale.length === 0, stale };
}

export function describeStale(r: FreshnessResult): string {
  return r.stale.map((s) => `${s.source} is ${s.ageHours.toFixed(1)}h old (limit ${s.limitHours}h)${s.basis ? ` by its ${s.basis === "last-modified" ? "last update upstream" : "scrape date"}` : ""}`).join("; ");
}

/** The newest scrape date among rows (YYYY-MM-DD), as the end of that UTC day: a scrape is never counted older than it is. */
export function scrapeDateAsOf(rows: ReadonlyArray<{ scrapeDate?: string }>): Date | undefined {
  const newest = rows.reduce((m, r) => (r.scrapeDate && /^\d{4}-\d{2}-\d{2}$/.test(r.scrapeDate) && r.scrapeDate > m ? r.scrapeDate : m), "");
  return newest ? new Date(`${newest}T23:59:59.999Z`) : undefined;
}
