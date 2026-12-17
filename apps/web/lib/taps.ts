/**
 * The tap trail (Dec 6 2026): every button post that reaches `/api/act/<name>` leaves one small row (a snapshot of kind
 * `site-tap`, no league) with what came of it. Kyle's "Refresh rosters and payrolls" tap of Thu Dec 3 left no
 * `read_requests` row and Vercel's logs had rolled over, so nothing could say whether the tap reached the site at all.
 * Now a chat can: no row → the post never arrived (the page, the phone, the network) or the session cookie had run out
 * (the proxy turns that post away before the route runs; the sign-in page then says the tap was not recorded); `signin` / `refused` / `error`
 * → the site turned it away and why; `ran` → the action ran and its own records say the rest. Best effort: a failure
 * to write it never changes the tap's answer. The nightly prune keeps 30 days.
 */
import { createHash, randomUUID } from "node:crypto";
import { snapshots } from "@fa/db";
import { db } from "./db";

export const SITE_TAP_KIND = "site-tap";

/** A wrong password on the sign-in page leaves a row under this name (lib/login-guard.ts). */
export const SIGN_IN_TAP = "signIn";

export type TapOutcome = "ran" | "signin" | "refused" | "unknown-action" | "error" | "not-a-form";

export interface Tap {
  name: string;
  outcome: TapOutcome;
  /** The page the button was on (its `back`), when the form had one. */
  back?: string;
  /** Where the browser was sent next, without the flash text. */
  location?: string;
  /** The form's `kind`, for the read buttons. */
  kind?: string;
}

/** A site path without its flash text and tone (the words are the action's, not the trail's). */
function withoutFlash(location: string): string {
  try {
    const u = new URL(location, "https://site.invalid");
    u.searchParams.delete("flash");
    u.searchParams.delete("tone");
    return `${u.pathname}${u.search}${u.hash}`.slice(0, 200);
  } catch {
    return location.slice(0, 200);
  }
}

/** The row the trail stores (exported for the test). */
export function tapRow(tap: Tap, now: Date) {
  const payload = { ...tap, ...(tap.location ? { location: withoutFlash(tap.location) } : {}) };
  return {
    id: randomUUID(),
    leagueId: null,
    source: "web",
    kind: SITE_TAP_KIND,
    periodKey: now.toISOString().slice(0, 10),
    fetchedAt: now,
    sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
    payload,
  };
}

/** Record one tap; never throws. */
export async function recordTap(tap: Tap, deps: { now?: Date; write?: (row: ReturnType<typeof tapRow>) => Promise<unknown> } = {}): Promise<void> {
  try {
    const row = tapRow(tap, deps.now ?? new Date());
    await (deps.write ?? ((r) => db().insert(snapshots).values(r)))(row);
  } catch (e) {
    console.error(`tap trail: ${(e as Error).message}`);
  }
}
