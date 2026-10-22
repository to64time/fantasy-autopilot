/**
 * The sealed browser session the cloud executor uses (schema: `browser_sessions`). This module stores and reads the
 * sealed text only; sealing and opening happen in the executors, which hold the key.
 */
import { and, eq } from "drizzle-orm";
import type { Db } from "./client";
import { type BrowserSession, browserSessions } from "./schema";

type Platform = BrowserSession["platform"];

/**
 * What the last cloud pass found:
 *   signed-in         Yahoo showed my team page;
 *   login-page        Yahoo asked for a sign-in (cloud passes stop until Kyle exports again);
 *   page-error        Yahoo answered with something other than the page (a block or error page, a status >= 400);
 *   bad-key           the stored session does not open with this YAHOO_SESSION_KEY;
 *   browser-unavailable  Browserless could not be reached.
 */
export type SessionCheck = "signed-in" | "login-page" | "page-error" | "bad-key" | "browser-unavailable";

/** Kyle's export from the PC: replaces whatever was stored and clears the last check. */
export async function saveExportedSession(db: Db, input: { platform: Platform; sealed: string; userAgent?: string; now?: Date }): Promise<void> {
  const now = input.now ?? new Date();
  const row = { platform: input.platform, sealed: input.sealed, userAgent: input.userAgent ?? null, savedBy: "pc:export", savedAt: now, exportedAt: now, lastCheck: null, lastCheckedAt: null };
  await db.insert(browserSessions).values(row).onConflictDoUpdate({ target: browserSessions.platform, set: row });
}

/**
 * A cloud run's refreshed cookies: keeps the export time, so the site can say how old Kyle's sign-in is. Written only
 * while the export the run loaded (`exportedAt`) is still the stored one: a newer export from the PC always wins.
 * Returns false when it did not write.
 */
export async function saveRefreshedSession(db: Db, input: { platform: Platform; sealed: string; savedBy: string; exportedAt: Date; now?: Date }): Promise<boolean> {
  const rows = await db
    .update(browserSessions)
    .set({ sealed: input.sealed, savedBy: input.savedBy, savedAt: input.now ?? new Date() })
    .where(and(eq(browserSessions.platform, input.platform), eq(browserSessions.exportedAt, input.exportedAt)))
    .returning();
  return rows.length > 0;
}

/** Record a cloud check, under the same newer-export-wins guard. Returns false when it did not write. */
export async function recordSessionCheck(db: Db, input: { platform: Platform; check: SessionCheck; exportedAt: Date; at?: Date }): Promise<boolean> {
  const rows = await db
    .update(browserSessions)
    .set({ lastCheck: input.check, lastCheckedAt: input.at ?? new Date() })
    .where(and(eq(browserSessions.platform, input.platform), eq(browserSessions.exportedAt, input.exportedAt)))
    .returning();
  return rows.length > 0;
}

export async function loadBrowserSession(db: Db, platform: Platform): Promise<BrowserSession | undefined> {
  const [row] = await db.select().from(browserSessions).where(eq(browserSessions.platform, platform));
  return row;
}
