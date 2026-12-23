import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LeaseLostError, acquireLease, currentLease, leagues, releaseLease, renewLease } from "../src/index";
import { openMemoryDb } from "../src/testing";

/**
 * Property test for the executor lease (audit H-13): any order of take, release and waiting, by three executors, keeps
 * to a simple model: one holder at a time, a take succeeds exactly when nobody else holds an unexpired lease, and only
 * the holder can give it back. The clock is the test's (`now`), as in the example tests.
 */
const HOLDERS = ["pc:host:1", "cloud:run_a", "cloud:run_b"] as const;
const TTL = 60_000;
type Op = { kind: "take"; who: number } | { kind: "release"; who: number } | { kind: "wait"; ms: number };
const op: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant("take" as const), who: fc.nat(2) }),
  fc.record({ kind: fc.constant("release" as const), who: fc.nat(2) }),
  fc.record({ kind: fc.constant("wait" as const), ms: fc.constantFrom(1_000, 30_000, 59_999, 60_000, 60_001, 120_000) }),
);

describe("executor lease, by property (audit H-13)", () => {
  it("any order of take, release and wait matches the one-holder model", async () => {
    const { db, close } = await openMemoryDb();
    let run = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 25 }), async (ops) => {
        const league = `lease-${run++}`;
        await db.insert(leagues).values({ id: league, name: league, sport: "nfl", platform: "yahoo" });
        let now = new Date("2026-12-27T18:00:00Z").getTime();
        let model: { holder: string; expiresAt: number } | undefined;
        for (const o of ops) {
          if (o.kind === "wait") {
            now += o.ms;
            continue;
          }
          const who = HOLDERS[o.who]!;
          const free = !model || model.expiresAt <= now || model.holder === who;
          if (o.kind === "take") {
            const got = await acquireLease(db, league, who, { now: new Date(now), ttlMs: TTL });
            expect(got.ok).toBe(free);
            if (free) model = { holder: who, expiresAt: now + TTL };
            else expect(got).toMatchObject({ ok: false, holder: model!.holder });
          } else {
            await releaseLease(db, league, who);
            if (model?.holder === who) model = { holder: who, expiresAt: 0 };
          }
          const row = await currentLease(db, league);
          expect(row?.holder).toBe(model?.holder);
          if (model) expect(row!.expiresAt.getTime()).toBe(model.expiresAt);
        }
      }),
      { numRuns: 40 },
    );
    await close();
  }, 120_000);

  it("a renewal never takes a lease over: whoever is not the row's holder gets LeaseLostError and changes nothing", async () => {
    const { db, close } = await openMemoryDb();
    let run = 0;
    await fc.assert(
      fc.asyncProperty(fc.nat(2), fc.nat(2), fc.boolean(), async (holder, renewer, released) => {
        const league = `renew-${run++}`;
        await db.insert(leagues).values({ id: league, name: league, sport: "nfl", platform: "yahoo" });
        await acquireLease(db, league, HOLDERS[holder]!, { ttlMs: TTL });
        if (released) await releaseLease(db, league, HOLDERS[holder]!);
        const before = await currentLease(db, league);
        if (renewer === holder) {
          await renewLease(db, league, HOLDERS[renewer]!, { ttlMs: TTL });
          expect((await currentLease(db, league))!.holder).toBe(HOLDERS[holder]);
        } else {
          await expect(renewLease(db, league, HOLDERS[renewer]!, { ttlMs: TTL })).rejects.toBeInstanceOf(LeaseLostError);
          expect(await currentLease(db, league)).toEqual(before);
        }
      }),
      { numRuns: 20 },
    );
    await close();
  }, 120_000);
});
