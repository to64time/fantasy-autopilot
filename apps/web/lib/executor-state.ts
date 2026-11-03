/**
 * Plain words for the executors' state on the System and Activity pages: the cloud browser's last check (the stored
 * session's `last_check`), the executor lease, and the latest ledger note of each move (a hold, a failure's reason).
 * Pure, so the wording is tested without a database.
 */
import { siteClock } from "./site-time";

/** What the cloud browser's last check means for Kyle, and what to do about it. */
export function describeCloudCheck(lastCheck: string | null): { label: string; tone: "ok" | "warn" | "bad" | "none"; todo?: string } {
  switch (lastCheck) {
    case null:
      return { label: "not checked yet", tone: "none", todo: "Run the probe (SETUP §9 step 6)." };
    case "signed-in":
      return { label: "signed in: Yahoo showed your team page", tone: "ok" };
    case "login-page":
      return { label: "Yahoo asked the cloud to sign in; cloud passes have stopped", tone: "bad", todo: "On the PC: Ctrl+C the loop, run export-session (login first if it says you are signed out), start the loop again. The PC and the alerts are not affected." };
    case "page-error":
      return { label: "Yahoo would not show a page to the cloud", tone: "warn", todo: "The cloud tries again on its own. If it lasts, set YAHOO_CLOUD=off on Trigger.dev; the PC can run the moves." };
    case "bad-key":
      return { label: "the stored session does not open", tone: "bad", todo: "YAHOO_SESSION_KEY on Trigger.dev must match the PC's .env; export-session again after fixing it." };
    case "browser-unavailable":
      return { label: "Browserless could not be reached", tone: "warn", todo: "Usually passes on its own; the free plan's monthly units may be used up. The PC can run the moves." };
    default:
      return { label: lastCheck, tone: "warn" };
  }
}

/** Who holds the executor lease now ("pc:<host>:<pid>", "cloud:<run id>"), or that nobody does. */
export function describeLease(lease: { holder: string; expiresAt: Date } | undefined, now: Date): string {
  if (!lease || lease.expiresAt.getTime() <= now.getTime()) return "free: no executor is working on Yahoo right now";
  const who = lease.holder.startsWith("pc:") ? `your PC (${lease.holder.split(":")[1]})` : lease.holder.startsWith("cloud:") ? "the cloud browser" : lease.holder;
  // Pacific with the zone named, never bare UTC (audit BUG-041).
  return `${who}, until ${siteClock(lease.expiresAt)}`;
}

/** The newest note per move from its ledger events (oldest first or in any order), for the Activity page. */
export function latestNotes(events: ReadonlyArray<{ actionId: string; note: string | null; at: Date }>): Map<string, { note: string; at: Date }> {
  const out = new Map<string, { note: string; at: Date }>();
  for (const e of events) {
    if (!e.note) continue;
    const prev = out.get(e.actionId);
    if (!prev || e.at.getTime() >= prev.at.getTime()) out.set(e.actionId, { note: e.note, at: e.at });
  }
  return out;
}
