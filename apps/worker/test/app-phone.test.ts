/**
 * The app with no phone signed up (audit Dec 27 2026, BUG-028, question 5 option a): one item on the to-do and one
 * push while Apple's drop of the last phone lasts; closed when a phone signs up again or Kyle turns the app off; never
 * for an app that was never set up. On PGlite, as the live record of Dec 17 2026 showed it.
 */
import { describe, expect, it } from "vitest";
import { disablePushSubscription, exceptions, markPushResults, savePushSubscription } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { eq } from "drizzle-orm";
import { APP_NO_PHONE, checkAppPhone } from "../src/lib/app-phone";

const phone = { endpoint: "https://web.push.apple.com/QAbc", p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQ", auth: "tBHItJI5svbpez7KI4CCXg", device: "iPhone" };
const DROPPED = new Date("2026-12-17T17:22:00Z"); // Dec 17, 9:22 AM PST

function deps(vapidSet = true) {
  const pushes: Array<{ title: string; body: string }> = [];
  return { pushes, d: { vapidSet, notify: async (p: { title: string; body: string }) => void pushes.push(p) } };
}
const items = (db: Awaited<ReturnType<typeof openMemoryDb>>["db"]) => db.select().from(exceptions).where(eq(exceptions.kind, APP_NO_PHONE));

describe("the app with no phone (audit BUG-028)", () => {
  it("Apple drops the last phone: one to-do item and one push, kept until a phone signs up again", async () => {
    const { db, close } = await openMemoryDb();
    try {
      const s = await savePushSubscription(db, phone, new Date("2026-11-05T22:00:00Z"));
      await markPushResults(db, [{ id: s.id, ok: false, gone: true, error: "410 Gone" }], DROPPED);
      const a = deps();
      expect(await checkAppPhone(db, a.d)).toBe("opened");
      expect(a.pushes.map((p) => p.title)).toEqual(["The app has no phone signed up"]);
      expect(a.pushes[0]!.body).toMatch(/Since Dec 17, 9:22 AM PT the push service has refused iPhone/);
      expect(a.pushes[0]!.body).toMatch(/"jobs have stopped" alarm rings the app's phones only/);
      const [item] = await items(db);
      expect(item).toMatchObject({ status: "open", blocks: false, leagueId: null });
      expect(item!.message).toMatch(/^The app has no phone signed up since Dec 17, 9:22 AM PT: the push service dropped iPhone \(410 Gone\)/);
      // Every later pass: told already.
      const b = deps();
      expect(await checkAppPhone(db, b.d)).toBe("told");
      expect(b.pushes).toEqual([]);
      // Kyle clears it by hand: not raised again for the same drop.
      await db.update(exceptions).set({ status: "resolved" }).where(eq(exceptions.id, item!.id));
      expect(await checkAppPhone(db, deps().d)).toBe("told");
      expect(await items(db)).toHaveLength(1);
      // He turns notifications on again on the iPhone (the same endpoint signed up again): nothing open.
      await db.update(exceptions).set({ status: "open" }).where(eq(exceptions.id, item!.id));
      await savePushSubscription(db, phone, new Date("2026-12-29T18:00:00Z"));
      expect(await checkAppPhone(db, deps().d)).toBe("phone");
      expect((await items(db)).map((x) => x.status)).toEqual(["resolved"]);
    } finally {
      await close();
    }
  });

  it("no item for a phone Kyle turned off himself, an app never set up, or an app without its keys", async () => {
    const { db, close } = await openMemoryDb();
    try {
      expect(await checkAppPhone(db, deps().d)).toBe("off");
      const s = await savePushSubscription(db, phone, new Date("2026-11-05T22:00:00Z"));
      // An earlier error, then Kyle's own switch-off from the list.
      await markPushResults(db, [{ id: s.id, ok: false, error: "timeout" }], new Date("2026-12-01T10:00:00Z"));
      await disablePushSubscription(db, s.id, new Date("2026-12-10T10:00:00Z"));
      const a = deps();
      expect(await checkAppPhone(db, a.d)).toBe("off");
      expect(a.pushes).toEqual([]);
      expect(await checkAppPhone(db, deps(false).d)).toBe("off");
      expect(await items(db)).toEqual([]);
    } finally {
      await close();
    }
  });
});
