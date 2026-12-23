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
  /**
   * Set when the data is for another period than the run's, whatever its age (audit D-07: the weekly rank page still
   * showing last week's games): the gate holds when asked to check the period, and the words say what the data is for.
   */
  otherPeriod?: string;
}

export interface FreshnessResult {
  ok: boolean;
  stale: Array<{ source: SourceKey; fetchedAt: Date; asOf?: Date; basis?: InputAge["basis"]; ageHours: number; limitHours: number; otherPeriod?: string }>;
}

/**
 * `period: true` also holds an input that is for another period (`otherPeriod`): the lineup runs ask for it. The
 * early-week jobs (the waiver run, Tuesday's trade ideas, a scan) plan the coming week while the rank page can still
 * be last week's, so they keep the age rule alone.
 */
export function checkFreshness(inputs: readonly InputAge[], now: Date = new Date(), opts: { period?: boolean } = {}): FreshnessResult {
  const stale: FreshnessResult["stale"] = [];
  for (const i of inputs) {
    const spec = SOURCES[i.source];
    const since = i.asOf ?? i.fetchedAt;
    if (opts.period && i.otherPeriod) {
      stale.push({ source: i.source, fetchedAt: i.fetchedAt, ...(i.asOf ? { asOf: i.asOf } : {}), ...(i.basis ? { basis: i.basis } : {}), ageHours: (now.getTime() - since.getTime()) / 3_600_000, limitHours: spec.maxAgeMs / 3_600_000, otherPeriod: i.otherPeriod });
      continue;
    }
    if (!isFresh(spec, since, now)) {
      stale.push({ source: i.source, fetchedAt: i.fetchedAt, ...(i.asOf ? { asOf: i.asOf } : {}), ...(i.basis ? { basis: i.basis } : {}), ageHours: (now.getTime() - since.getTime()) / 3_600_000, limitHours: spec.maxAgeMs / 3_600_000 });
    }
  }
  return { ok: stale.length === 0, stale };
}

export function describeStale(r: FreshnessResult): string {
  return r.stale.map((s) => s.otherPeriod ? `${s.source} is for another week (${s.otherPeriod})` : `${s.source} is ${s.ageHours.toFixed(1)}h old (limit ${s.limitHours}h)${s.basis ? ` by its ${s.basis === "last-modified" ? "last update upstream" : "scrape date"}` : ""}`).join("; ");
}

/** The newest scrape date among rows (YYYY-MM-DD), as the end of that UTC day: a scrape is never counted older than it is. */
export function scrapeDateAsOf(rows: ReadonlyArray<{ scrapeDate?: string }>): Date | undefined {
  const newest = rows.reduce((m, r) => (r.scrapeDate && /^\d{4}-\d{2}-\d{2}$/.test(r.scrapeDate) && r.scrapeDate > m ? r.scrapeDate : m), "");
  return newest ? new Date(`${newest}T23:59:59.999Z`) : undefined;
}

/** A rank page with fewer timed rows than this says nothing about its week. */
const MIN_TIMED_ROWS = 20;
/** A game counts as this week's when its kickoff is within this long of the week's first or last kickoff. */
const WEEK_MARGIN_MS = 6 * 3_600_000;

/**
 * Whether a weekly rank page is for another NFL week than the run's (audit D-07): the file is "the latest weekly page",
 * for whatever week FantasyPros showed when it was scraped, and its age alone let a Monday scrape drive Thursday's
 * lineup. Each row carries the kickoff of the game it ranks the player for; when fewer than half of those fall among
 * this week's games, the words to say so are returned. Undefined when the page is this week's, or cannot tell (too few
 * timed rows, no kickoff known for the week): a page is never held on a guess. Rows for games already played this
 * week (Thursday's, on a Saturday scrape) count as this week's.
 */
export function ecrOtherWeek(rows: ReadonlyArray<{ kickoffAt?: Date }>, weekKickoffs: readonly Date[], tz = "America/Los_Angeles"): string | undefined {
  const timed = rows.flatMap((r) => (r.kickoffAt && !Number.isNaN(r.kickoffAt.getTime()) ? [r.kickoffAt.getTime()] : []));
  if (timed.length < MIN_TIMED_ROWS || !weekKickoffs.length) return undefined;
  const first = Math.min(...weekKickoffs.map((k) => k.getTime()));
  const last = Math.max(...weekKickoffs.map((k) => k.getTime()));
  const inWeek = timed.filter((t) => t >= first - WEEK_MARGIN_MS && t <= last + WEEK_MARGIN_MS).length;
  if (inWeek * 2 >= timed.length) return undefined;
  const day = (ms: number) => new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric" }).format(new Date(ms));
  const sorted = [...timed].sort((a, b) => a - b);
  return `${timed.length - inWeek} of its ${timed.length} rows are for games from ${day(sorted[0]!)} to ${day(sorted[sorted.length - 1]!)}, and this week's games run ${day(first)} to ${day(last)}`;
}
