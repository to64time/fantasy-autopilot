/**
 * The sealed browser session the cloud executor uses (schema: `browser_sessions`). This module stores and reads the
 * sealed text only; sealing and opening happen in the executors, which hold the key.
 */
import { eq } from "drizzle-orm";
import type { Db } from "./client";
import { type BrowserSession, browserSessions } from "./schema";

type Platform = BrowserSession["platform"];

/** Kyle's export from the PC: replaces whatever was stored. */
export async function saveExportedSession(db: Db, input: { platform: Platform; sealed: string; userAgent?: string; now?: Date }): Promise<void> {
  const now = input.now ?? new Date();
  const row = { platform: input.platform, sealed: input.sealed, userAgent: input.userAgent ?? null, savedBy: "pc:export", savedAt: now, exportedAt: now, lastCheck: null, lastCheckedAt: null };
  await db.insert(browserSessions).values(row).onConflictDoUpdate({ target: browserSessions.platform, set: row });
}

/** A cloud run's refreshed cookies: keeps the export time, so the site can say how old Kyle's sign-in is. */
export async function saveRefreshedSession(db: Db, input: { platform: Platform; sealed: string; savedBy: string; now?: Date }): Promise<void> {
  await db.update(browserSessions).set({ sealed: input.sealed, savedBy: input.savedBy, savedAt: input.now ?? new Date() }).where(eq(browserSessions.platform, input.platform));
}

export async function recordSessionCheck(db: Db, platform: Platform, check: "signed-in" | "login-page", at: Date = new Date()): Promise<void> {
  await db.update(browserSessions).set({ lastCheck: check, lastCheckedAt: at }).where(eq(browserSessions.platform, platform));
}

export async function loadBrowserSession(db: Db, platform: Platform): Promise<BrowserSession | undefined> {
  const [row] = await db.select().from(browserSessions).where(eq(browserSessions.platform, platform));
  return row;
}
