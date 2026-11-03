/**
 * Clock times and calendar days in the site's zone (Pacific, Kyle's: PDT until Nov 1 2026, PST after), with the zone
 * named, for lines that used to print bare UTC or the UTC day (audit BUG-041). Pure, so tested without a page.
 */
import { SITE_TZ } from "./format";

const asDate = (t: Date | string): Date | undefined => {
  const d = typeof t === "string" ? new Date(t) : t;
  return Number.isNaN(d.getTime()) ? undefined : d;
};

/** "9:12 AM PDT". */
export function siteClock(t: Date | string, tz: string = SITE_TZ): string {
  const d = asDate(t);
  return d ? new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz, timeZoneName: "short" }).format(d) : "unknown";
}

/** "Nov 2, 9:12 AM PST". */
export function siteStamp(t: Date | string, tz: string = SITE_TZ): string {
  const d = asDate(t);
  return d ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz, timeZoneName: "short" }).format(d) : "unknown";
}

/** "2026-11-02": the calendar day in the site's zone, so an evening in Pacific is not dated tomorrow. */
export function siteDay(t: Date | string, tz: string = SITE_TZ): string {
  const d = asDate(t);
  if (!d) return "unknown";
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: tz }).formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
