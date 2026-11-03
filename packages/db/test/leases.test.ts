import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { LeaseLostError, acquireLease, currentLease, executorLeases, leagues, ownStoppedLease, releaseLease, renewLease, withLease } from "../src/index";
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
    // ...while the last pass moves with every acquire: the site's "executor last seen".
    expect(row!.lastPassAt).toEqual(new Date("2026-10-18T15:00:40Z"));
    // Another holder cannot release it.
    await releaseLease(db, "hypeseason", "cloud:run_1");
    expect((await acquireLease(db, "hypeseason", "cloud:run_1", { now: new Date("2026-10-18T15:00:55Z") })).ok).toBe(false);
    // Expired: the next holder takes it.
    const later = await acquireLease(db, "hypeseason", "cloud:run_1", { now: new Date("2026-10-18T15:02:00Z"), ttlMs: 60_000 });
    expect(later.ok).toBe(true);
    expect((await db.select().from(executorLeases))[0]).toMatchObject({ holder: "cloud:run_1", acquiredAt: new Date("2026-10-18T15:02:00Z"), lastPassAt: new Date("2026-10-18T15:02:00Z") });
    await close();
  });

  it("only a pass that runs the moves stamps last_pass_at; a read pass and a renewal leave it (audit BUG-049)", async () => {
    const { db, close } = await setup();
    const last = async () => (await db.select().from(executorLeases))[0]?.lastPassAt ?? null;
    // A read pass first, on a league no pass ever ran: the row exists, with no pass time.
    expect((await acquireLease(db, "hypeseason", "cloud:read_1", { now: new Date("2026-10-18T15:00:00Z"), ttlMs: 60_000, runsMoves: false })).ok).toBe(true);
    expect(await last()).toBeNull();
    // A run pass stamps it.
    expect((await acquireLease(db, "hypeseason", "pc:host:1", { now: new Date("2026-10-18T15:05:00Z"), ttlMs: 60_000 })).ok).toBe(true);
    expect(await last()).toEqual(new Date("2026-10-18T15:05:00Z"));
    await renewLease(db, "hypeseason", "pc:host:1");
    expect(await last()).toEqual(new Date("2026-10-18T15:05:00Z"));
    // The cloud's read pass after it takes the lease but keeps the run pass's time.
    await releaseLease(db, "hypeseason", "pc:host:1");
    expect((await acquireLease(db, "hypeseason", "cloud:read_2", { now: new Date("2026-10-18T15:10:00Z"), ttlMs: 60_000, runsMoves: false })).ok).toBe(true);
    expect((await db.select().from(executorLeases))[0]).toMatchObject({ holder: "cloud:read_2", lastPassAt: new Date("2026-10-18T15:05:00Z") });
    // withLease passes the flag through.
    await withLease(db, "hypeseason", "cloud:read_3", async () => undefined, { runsMoves: false });
    expect(await last()).toEqual(new Date("2026-10-18T15:05:00Z"));
    await withLease(db, "hypeseason", "pc:host:2", async () => undefined);
    expect((await last())!.getTime()).toBeGreaterThan(new Date("2026-10-18T15:05:00Z").getTime());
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

  it("a renewal never takes the lease back from an executor that took it meanwhile, even after that one released it", async () => {
    const { db, close } = await setup();
    await acquireLease(db, "hypeseason", "pc:host:1", { now: new Date("2026-10-18T15:00:00Z"), ttlMs: 60_000 });
    // The PC sleeps past its lease; the cloud takes it, runs and gives it back.
    expect((await acquireLease(db, "hypeseason", "cloud:run_1", { now: new Date("2026-10-18T15:16:00Z") })).ok).toBe(true);
    await releaseLease(db, "hypeseason", "cloud:run_1");
    await expect(renewLease(db, "hypeseason", "pc:host:1")).rejects.toBeInstanceOf(LeaseLostError);
    // An expired lease nobody else took is still this holder's to renew.
    await acquireLease(db, "hypeseason", "pc:host:2", { now: new Date("2026-10-18T15:20:00Z"), ttlMs: 1 });
    await expect(renewLease(db, "hypeseason", "pc:host:2")).resolves.toBeUndefined();
    await close();
  });

  it("a failed release is reported, not thrown over the pass's own result", async () => {
    const { db, close } = await setup();
    const errors: unknown[] = [];
    const r = await withLease(db, "hypeseason", "pc:host:1", async () => {
      await db.execute(sql`alter table executor_leases rename to executor_leases_gone`);
      return "done";
    }, { onReleaseError: (e) => errors.push(e) });
    expect(r).toEqual({ ran: true, value: "done" });
    expect(errors).toHaveLength(1);
    await close();
  });
  it("a lease this PC's stopped run left behind is its own to release; a finished, live, foreign or expired one is not", async () => {
    const { db, close } = await setup();
    const now = new Date("2026-10-18T15:00:00Z");
    const me = { host: "kyle-pc", pid: 200 };
    const dead = () => false;
    const lease = (holder: string, minutes: number) => ({ holder, expiresAt: new Date(now.getTime() + minutes * 60_000) });
    expect(ownStoppedLease(lease("pc:kyle-pc:100", 10), me, dead, now)).toBe(true);
    expect(ownStoppedLease(lease("pc:kyle-pc:100", 10), me, () => true, now)).toBe(false); // still running
    expect(ownStoppedLease(lease("pc:kyle-pc:200", 10), me, dead, now)).toBe(false); // this very process
    expect(ownStoppedLease(lease("pc:other-pc:100", 10), me, dead, now)).toBe(false);
    expect(ownStoppedLease(lease("cloud:run_1", 10), me, dead, now)).toBe(false);
    expect(ownStoppedLease(lease("pc:kyle-pc:100", -1), me, dead, now)).toBe(false); // already ran out
    expect(ownStoppedLease(undefined, me, dead, now)).toBe(false);
    // A run that finished cleanly gave its lease back: the next start has nothing to release (and says nothing).
    await withLease(db, "hypeseason", "pc:kyle-pc:100", async () => undefined);
    expect(ownStoppedLease(await currentLease(db, "hypeseason"), me, dead)).toBe(false);
    await close();
  });
});
