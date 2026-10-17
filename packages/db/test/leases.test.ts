import { describe, expect, it } from "vitest";
import { acquireLease, executorLeases, leagues, releaseLease, withLease } from "../src/index";
import { openMemoryDb } from "../src/testing";

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" });
  return h;
}

describe("executor lease", () => {
  it("lets one holder in at a time, extends for the same holder, and frees on release or expiry", async () => {
    const { db, close } = await setup();
    const t0 = new Date("2026-10-18T15:00:00Z");
    const pc = await acquireLease(db, "hypeseason", "pc:host:1", { now: t0, ttlMs: 60_000 });
    expect(pc).toEqual({ ok: true, expiresAt: new Date("2026-10-18T15:01:00Z") });
    const cloud = await acquireLease(db, "hypeseason", "cloud:run_1", { now: new Date("2026-10-18T15:00:30Z"), ttlMs: 60_000 });
    expect(cloud).toEqual({ ok: false, holder: "pc:host:1", expiresAt: new Date("2026-10-18T15:01:00Z") });
    // The holder renews: same acquiredAt, later expiry.
    expect(await acquireLease(db, "hypeseason", "pc:host:1", { now: new Date("2026-10-18T15:00:40Z"), ttlMs: 60_000 })).toEqual({ ok: true, expiresAt: new Date("2026-10-18T15:01:40Z") });
    const [row] = await db.select().from(executorLeases);
    expect(row!.acquiredAt).toEqual(t0);
    // Another holder cannot release it.
    await releaseLease(db, "hypeseason", "cloud:run_1");
    expect((await acquireLease(db, "hypeseason", "cloud:run_1", { now: new Date("2026-10-18T15:00:55Z") })).ok).toBe(false);
    // Expired: the next holder takes it.
    const later = await acquireLease(db, "hypeseason", "cloud:run_1", { now: new Date("2026-10-18T15:02:00Z"), ttlMs: 60_000 });
    expect(later.ok).toBe(true);
    expect((await db.select().from(executorLeases))[0]).toMatchObject({ holder: "cloud:run_1", acquiredAt: new Date("2026-10-18T15:02:00Z") });
    await close();
  });

  it("withLease skips the work while another holder runs, releases after, and stops on a lost lease", async () => {
    const { db, close } = await setup();
    const inner = await withLease(db, "hypeseason", "pc:host:1", async () => {
      const blocked = await withLease(db, "hypeseason", "cloud:run_1", async () => "ran");
      expect(blocked).toMatchObject({ ran: false, holder: "pc:host:1" });
      return "done";
    });
    expect(inner).toEqual({ ran: true, value: "done" });
    // Released: the cloud gets it now.
    expect(await withLease(db, "hypeseason", "cloud:run_1", async () => "ran")).toEqual({ ran: true, value: "ran" });
    // A lease taken over mid-run (after expiry) makes renew throw, and the lease is not released from under the new holder.
    await expect(
      withLease(db, "hypeseason", "pc:host:1", async (renew) => {
        await db.update(executorLeases).set({ holder: "cloud:run_2", expiresAt: new Date(Date.now() + 60_000) });
        await renew();
        return "posted";
      }),
    ).rejects.toThrow(/lost to cloud:run_2/);
    expect((await db.select().from(executorLeases))[0]!.holder).toBe("cloud:run_2");
    expect((await acquireLease(db, "hypeseason", "pc:host:1")).ok).toBe(false);
    await close();
  });
});
