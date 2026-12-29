/**
 * The app with no phone signed up (audit Dec 27 2026, BUG-028; question 5, option a). When Apple drops the last phone
 * (a 404/410 from its push service), the phone is switched off and the next push closes the channel's exception as a
 * channel Kyle retired (November audit BUG-204). Nothing said so afterwards: the app was off from Dec 17 with no word,
 * and the site's "jobs have stopped" alarm, which rings the app's phones only (audit R-03), could reach nobody.
 *
 * So every dispatcher pass checks: with the app's keys set, no phone active, and the newest phone switched off by the
 * push service (not by Kyle from the list), one non-blocking `push-app-no-phone` item stays on the to-do with one push
 * (Slack still rings) until a phone signs up again or Kyle turns the app off on purpose. One Kyle clears by hand is not
 * raised again for the same drop.
 */
import { type Db, type PushSubscription, exceptions, listPushSubscriptions, raiseException, resolveException } from "@fa/db";
import { and, eq } from "drizzle-orm";

export const APP_NO_PHONE = "push-app-no-phone";

/** The push service switched it off: `markPushResults` sets the error and the switch-off in one update, Kyle's tap only the switch-off. */
export function droppedByPushService(s: Pick<PushSubscription, "disabledAt" | "lastErrorAt">): boolean {
  return !!s.disabledAt && !!s.lastErrorAt && Math.abs(s.disabledAt.getTime() - s.lastErrorAt.getTime()) < 1_000;
}

const pacific = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d);

export type AppPhoneState = "phone" | "off" | "told" | "opened";

/** One check (see the module's header). Never throws on a push that fails: the item stays on the to-do. */
export async function checkAppPhone(
  db: Db,
  deps: { vapidSet: boolean; notify: (p: { title: string; body: string }) => Promise<unknown>; warn?: (message: string, data: Record<string, unknown>) => void },
): Promise<AppPhoneState> {
  const close = async (why: string) => {
    const open = await db.select({ id: exceptions.id }).from(exceptions).where(and(eq(exceptions.kind, APP_NO_PHONE), eq(exceptions.status, "open")));
    for (const o of open) await resolveException(db, o.id, why);
  };
  if (!deps.vapidSet) {
    await close("the app's push keys are not set: it is not a push channel");
    return "off";
  }
  const phones = await listPushSubscriptions(db);
  if (phones.some((p) => !p.disabledAt)) {
    await close("a phone is signed up to the app again");
    return "phone";
  }
  // None ever signed up: the app was never a channel.
  const newest = [...phones].sort((a, b) => b.disabledAt!.getTime() - a.disabledAt!.getTime())[0];
  if (!newest) return "off";
  if (!droppedByPushService(newest)) {
    await close("Kyle turned the app's last phone off");
    return "off";
  }
  const since = newest.disabledAt!;
  const raised = await raiseException(db, {
    kind: APP_NO_PHONE,
    message: `The app has no phone signed up since ${pacific(since)} PT: the push service dropped ${newest.device} (${(newest.lastError ?? "gone").slice(0, 120)}). Pushes ring on Slack only, and the site's "jobs have stopped" alarm, which rings the app's phones only, reaches nobody. Turn notifications on again from the app's Phone notifications page on the iPhone.`,
    blocks: false,
    // The same drop once, also after Kyle clears it by hand.
    dedupeSince: since,
  });
  if (!raised.created) return "told";
  await deps
    .notify({
      title: "The app has no phone signed up",
      body: `Since ${pacific(since)} PT the push service has refused ${newest.device}, so the app's pushes stopped and only Slack rings. The site's "jobs have stopped" alarm rings the app's phones only, so it reaches nobody until a phone is signed up again: turn notifications on again from the app's Phone notifications page on the iPhone, then send a test. On the to-do until then.`,
    })
    .catch((e: unknown) => deps.warn?.("no-phone push failed; the item is on the to-do", { error: (e as Error).message }));
  return "opened";
}
