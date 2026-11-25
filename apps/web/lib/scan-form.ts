/**
 * The Settings page's "Add a scan" form → a scan's kind, schedule and threshold (Kyle, Oct 29 2026: scans are set on
 * the site). Pure; `@fa/db` checks the schedule and the threshold again when the row is written.
 */
import { type ScanKind, type ScanParams, type ScanSchedule, ScanError, WEEKDAYS, checkScanParams, checkScanSchedule, isScanKind } from "@fa/db";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const num = (f: FormData, k: string): number | undefined => {
  const v = str(f, k);
  if (v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

/** JSON with every object's keys sorted: a value stored in jsonb comes back with its keys in Postgres's order. */
const canonical = (x: unknown): string =>
  JSON.stringify(x, (_k, v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));

/** Whether two scans check the same thing at the same times (Add a scan tapped twice adds one; audit section 5, item 14). */
export function sameScan(a: { kind: string; schedule: unknown; params: unknown }, b: { kind: string; schedule: unknown; params: unknown }): boolean {
  return a.kind === b.kind && canonical(a.schedule) === canonical(b.schedule) && canonical(a.params ?? {}) === canonical(b.params ?? {});
}

/** "9:00, 15:30" → ["09:00", "15:30"]; a time the browser's time input sends is already HH:MM. */
export function parseTimes(text: string): string[] {
  return text
    .split(/[,\s]+/)
    .filter(Boolean)
    .map((t) => (/^\d:\d\d$/.test(t) ? `0${t}` : t));
}

export function parseScanForm(f: FormData): { kind: ScanKind; schedule: ScanSchedule; params: ScanParams } {
  const kind = str(f, "scan-kind");
  if (!isScanKind(kind)) throw new ScanError("Pick what the scan checks.");
  const days = f.getAll("scan-day").map(String).filter((d): d is (typeof WEEKDAYS)[number] => (WEEKDAYS as readonly string[]).includes(d));
  const schedule: ScanSchedule =
    str(f, "scan-when") === "every"
      ? { days, everyHours: num(f, "scan-every") ?? NaN, from: str(f, "scan-from"), to: str(f, "scan-to") }
      : { days, times: parseTimes(str(f, "scan-times")) };
  const below = num(f, "scan-below");
  const raw: ScanParams = {
    margin: num(f, "scan-margin"),
    minGain: num(f, "scan-mingain"),
    ...(below !== undefined ? { below: below / 100 } : {}),
    preview: f.get("scan-preview") === "on",
  };
  return { kind, schedule: checkScanSchedule(schedule), params: checkScanParams(kind, raw) };
}
