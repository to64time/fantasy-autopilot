/**
 * The sign-in page's guard against guessing (audit S-10, Dec 17 2026), with no table of its own. A wrong password
 * waits a fixed second before it answers and leaves one row on the tap trail (`site-tap`, name `signIn`, outcome
 * `refused`; lib/taps.ts, pruned after 30 days). The fifth wrong one within an hour puts one warning in the inbox as
 * a held push that is due at once, so the worker's 15-minute sweep rings it on Kyle's channels (the site itself holds
 * no Slack token). At most 20 rows an hour are written, so someone hammering the page cannot fill the table; the
 * delay still applies to every try. Best effort: a database error never changes the sign-in's answer.
 */
import { randomUUID } from "node:crypto";
import { type Db, notifications, snapshots } from "@fa/db";
import { and, eq, gte, isNull, sql } from "drizzle-orm";
import { SIGN_IN_TAP, SITE_TAP_KIND, tapRow } from "./taps";

export const LOGIN_FAIL_DELAY_MS = 1_000;
export const LOGIN_FAIL_WINDOW_MS = 60 * 60_000;
export const LOGIN_FAIL_ALERT_AT = 5;
export const LOGIN_FAIL_ROW_CAP = 20;
export const LOGIN_FAIL_NOTICE = "site-login-failed";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Note one wrong password: the delay, the trail row and, at the fifth in an hour, the warning. Never throws. */
export async function noteFailedSignIn(db: () => Db, deps: { now?: Date; sleep?: (ms: number) => Promise<void> } = {}): Promise<{ failures?: number; alerted: boolean }> {
  const now = deps.now ?? new Date();
  const wait = (deps.sleep ?? sleep)(LOGIN_FAIL_DELAY_MS);
  let out: { failures?: number; alerted: boolean } = { alerted: false };
  try {
    const d = db();
    const since = new Date(now.getTime() - LOGIN_FAIL_WINDOW_MS);
    const [row] = await d
      .select({ n: sql<number>`count(*)::int` })
      .from(snapshots)
      .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, SITE_TAP_KIND), gte(snapshots.fetchedAt, since), sql`${snapshots.payload}->>'name' = ${SIGN_IN_TAP}`, sql`${snapshots.payload}->>'outcome' = 'refused'`));
    const before = row?.n ?? 0;
    if (before < LOGIN_FAIL_ROW_CAP) await d.insert(snapshots).values(tapRow({ name: SIGN_IN_TAP, outcome: "refused" }, now));
    const failures = Math.min(before + 1, LOGIN_FAIL_ROW_CAP);
    out = { failures, alerted: false };
    if (before + 1 >= LOGIN_FAIL_ALERT_AT && before < LOGIN_FAIL_ROW_CAP) {
      const [earlier] = await d.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.kind, LOGIN_FAIL_NOTICE), gte(notifications.createdAt, since))).limit(1);
      if (!earlier) {
        await d.insert(notifications).values({
          id: randomUUID(),
          leagueId: null,
          group: "warning",
          kind: LOGIN_FAIL_NOTICE,
          title: "Wrong site password, several times",
          body: `The site's sign-in page got ${failures} wrong passwords within an hour. If that was not you, change SITE_SECRET on Vercel (every device then signs in again).`,
          path: "/system",
          message: null,
          delivery: "held",
          heldUntil: now,
          createdAt: now,
        });
        out = { failures, alerted: true };
      }
    }
  } catch (e) {
    console.error(`sign-in guard: ${(e as Error).message}`);
  }
  await wait;
  return out;
}
