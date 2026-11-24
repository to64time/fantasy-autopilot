/**
 * The Hawks' deadline calendar (Operations, docs/HAWKS-FRONT-OFFICE.md): `leagues/hawks/calendar.json`, every date
 * quoted from its source. The worker copies it into the nightly `hawks-league` snapshot (the site reads it there);
 * `pnpm hawks:deadlines` prints it at the start of a session. Dates are calendar days in Pacific time.
 */

export interface CalendarSource {
  source: string;
  locator: string;
  quote?: string;
}

export interface CalendarDate {
  id: string;
  /** "YYYY-MM-DD". */
  date: string;
  title: string;
  /** The front-office agent that owns it. */
  owner?: string;
  source: CalendarSource;
}

export interface HawksCalendar {
  season: string;
  note?: string;
  dates: CalendarDate[];
  /** Deadlines whose date the league announces later. */
  undated: Array<Omit<CalendarDate, "date">>;
}

export class CalendarError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CalendarError";
  }
}

/** Checks the file's shape: every entry has an id, a title and a source with a locator; dates are real days. */
export function parseHawksCalendar(raw: unknown): HawksCalendar {
  const c = raw as Partial<HawksCalendar>;
  if (!c || typeof c.season !== "string" || !Array.isArray(c.dates)) throw new CalendarError("calendar: season and dates are required");
  const entry = (e: Partial<CalendarDate>, where: string) => {
    if (!e.id || !e.title) throw new CalendarError(`${where}: id and title are required`);
    if (!e.source?.source || !e.source.locator) throw new CalendarError(`${where} (${e.id}): every date cites its source and locator`);
  };
  c.dates.forEach((d, i) => {
    entry(d, `calendar date ${i + 1}`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date ?? "") || Number.isNaN(Date.parse(`${d.date}T00:00:00Z`))) throw new CalendarError(`calendar date ${i + 1} (${d.id}): "${d.date}" is not YYYY-MM-DD`);
    // Date.parse rolls an impossible day over ("2026-11-31" is Dec 1): the day must come back as written (audit BUG-222).
    if (new Date(`${d.date}T00:00:00Z`).toISOString().slice(0, 10) !== d.date) throw new CalendarError(`calendar date ${i + 1} (${d.id}): "${d.date}" is not a real day`);
  });
  (c.undated ?? []).forEach((d, i) => entry(d, `undated entry ${i + 1}`));
  return { season: c.season, ...(c.note ? { note: c.note } : {}), dates: [...c.dates].sort((a, b) => a.date.localeCompare(b.date)), undated: c.undated ?? [] };
}

/** Whole days from `today` to `date` (both "YYYY-MM-DD"). */
export function daysUntil(today: string, date: string): number {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

export interface UpcomingDeadline extends CalendarDate {
  daysLeft: number;
}

/** The dates from `today` on (today included), soonest first; with `withinDays`, only those that close. */
export function upcomingDeadlines(cal: HawksCalendar, today: string, withinDays?: number): UpcomingDeadline[] {
  return cal.dates
    .map((d) => ({ ...d, daysLeft: daysUntil(today, d.date) }))
    .filter((d) => d.daysLeft >= 0 && (withinDays === undefined || d.daysLeft <= withinDays));
}

/** "Nov 15 (in 18 days)" / "today" / "tomorrow". */
export function whenText(d: UpcomingDeadline): string {
  const day = new Date(`${d.date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return d.daysLeft === 0 ? `${day} (today)` : d.daysLeft === 1 ? `${day} (tomorrow)` : `${day} (in ${d.daysLeft} days)`;
}

/** The calendar day in Pacific time ("YYYY-MM-DD"). */
export function pacificDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now);
}
