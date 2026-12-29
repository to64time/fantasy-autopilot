/**
 * The nightly FODS reads after the salary read (audit Dec 27 2026, BUG-026): a stop is told, never only logged. A
 * sign-in opens the hold with one push; any other failure opens one exception and one push a day; a night that reads
 * closes it. The pickups say once that they stopped on an old pool read, unless that stop was told. On PGlite.
 */
import { describe, expect, it } from "vitest";
import { FodsSignInRefusedError } from "@fa/connector-fods";
import { exceptions, leagues, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { DEFAULT_PICKUP_POLICY } from "@fa/planner";
import { eq } from "drizzle-orm";
import { FODS_NIGHTLY_READ_FAILED, nightlyFodsReads } from "../src/lib/hawks-nightly-fods";
import { PICKUP_POOL_KIND, PICKUP_POOL_STALE, planPickupRun } from "../src/lib/hawks-pickups";

const NOW = new Date("2026-12-28T06:45:00Z"); // Dec 27, 10:45 PM PST
type Db = Awaited<ReturnType<typeof openMemoryDb>>["db"];

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: {} as never });
  return h;
}
const open = (db: Db, kind: string) => db.select().from(exceptions).where(eq(exceptions.kind, kind));
const fakeFods = () => ({ closed: 0, close: async function (this: { closed: number }) { this.closed++; } });

function deps(over: { readGleague?: () => Promise<string>; readPool?: () => Promise<string>; now?: Date } = {}) {
  const pushes: Array<{ title: string; body: string; kind?: string }> = [];
  const reads: string[] = [];
  const fods = fakeFods();
  return {
    pushes,
    reads,
    fods,
    d: {
      now: over.now ?? NOW,
      open: () => fods,
      readGleague: over.readGleague ?? (async () => (reads.push("gleague"), "0 live auction(s)")),
      readPool: over.readPool ?? (async () => (reads.push("pool"), "pool 40, my offers 1")),
      notify: async (title: string, body: string, about?: { kind: string }) => void pushes.push({ title, body, ...(about ? { kind: about.kind } : {}) }),
    },
  };
}

describe("the nightly FODS reads (audit BUG-026)", () => {
  it("a failure that is not a sign-in: one exception and one push for the night, the other read still runs, a good night closes it", async () => {
    const { db, close } = await setup();
    try {
      const a = deps({ readPool: async () => Promise.reject(new Error("FODS answered 500 on /nba/free-agents")) });
      const note = await nightlyFodsReads(db, a.d);
      expect(a.reads).toEqual(["gleague"]);
      expect(note).toMatch(/free-agent pool read failed: FODS answered 500/);
      expect(a.pushes.map((p) => [p.title, p.kind])).toEqual([["Hawks: FODS's free-agent pool did not read tonight", FODS_NIGHTLY_READ_FAILED]]);
      expect(a.pushes[0]!.body).toMatch(/Pickup offers stop once the last good pool read is 36 hours old/);
      expect(a.fods.closed).toBe(1);
      const rows = await open(db, FODS_NIGHTLY_READ_FAILED);
      expect(rows).toMatchObject([{ status: "open", blocks: false, leagueId: "hawks" }]);
      // The same night again with another error: no second exception, no second push.
      const b = deps({ readGleague: async () => Promise.reject(new Error("Browserless dropped the session")) });
      await nightlyFodsReads(db, b.d);
      expect(b.pushes).toEqual([]);
      expect(await open(db, FODS_NIGHTLY_READ_FAILED)).toHaveLength(1);
      // The next night both read: closed.
      const c = deps({ now: new Date(NOW.getTime() + 86_400_000) });
      expect(await nightlyFodsReads(db, c.d)).toMatch(/closed 1 failed nightly read exception/);
      expect((await open(db, FODS_NIGHTLY_READ_FAILED)).map((x) => x.status)).toEqual(["resolved"]);
    } finally {
      await close();
    }
  });

  it("a sign-in stop opens FODS's sign-in hold with one push and reads nothing more on that connection", async () => {
    const { db, close } = await setup();
    try {
      const a = deps({ readGleague: async () => Promise.reject(new FodsSignInRefusedError("the form came back")) });
      await nightlyFodsReads(db, a.d);
      expect(a.reads).toEqual([]);
      expect(a.pushes.map((p) => [p.title, p.kind])).toEqual([["Hawks: FODS needs a sign-in", "fods-login-required"]]);
      expect(a.pushes[0]!.body).toMatch(/G-League page and free-agent pool .* could not be read: FODS asked for a sign-in/);
      expect(await open(db, "fods-login-required")).toMatchObject([{ status: "open", blocks: false }]);
      expect(await open(db, FODS_NIGHTLY_READ_FAILED)).toEqual([]);
      // Again while it is open: told already.
      const b = deps({ readGleague: async () => Promise.reject(new FodsSignInRefusedError("the form came back")) });
      await nightlyFodsReads(db, b.d);
      expect(b.pushes).toEqual([]);
    } finally {
      await close();
    }
  });

  it("a connection that does not open counts as both reads failing", async () => {
    const { db, close } = await setup();
    try {
      const a = deps();
      await nightlyFodsReads(db, { ...a.d, open: () => Promise.reject(new Error("BROWSERLESS_TOKEN is not set")) });
      expect(a.pushes.map((p) => p.title)).toEqual(["Hawks: FODS's G-League page and free-agent pool did not read tonight"]);
    } finally {
      await close();
    }
  });
});

describe("the pickups on an old pool read (audit BUG-026)", () => {
  const stalePool = (db: Db) => db.insert(snapshots).values({ id: "pool", leagueId: "hawks", source: "fods", kind: PICKUP_POOL_KIND, periodKey: "2026-12-23", fetchedAt: new Date("2026-12-24T07:39:00Z"), sha256: "x", payload: { readAt: "2026-12-24T07:39:00Z", pool: [], offers: [] } });
  const run = async (db: Db) => {
    const pushes: Array<{ title: string; body: string }> = [];
    const r = await planPickupRun(db, { now: NOW, policy: DEFAULT_PICKUP_POLICY, notify: async (p) => void pushes.push(p) });
    return { r, pushes };
  };

  it("say once for each pool read that they stopped, and close it on a fresh read", async () => {
    const { db, close } = await setup();
    try {
      await stalePool(db);
      const first = await run(db);
      expect(first.r.skipped).toMatch(/no fresh read of FODS's free-agent pool/);
      expect(first.pushes.map((p) => p.title)).toEqual(["Hawks pickups: stopped on an old pool read"]);
      expect(first.pushes[0]!.body).toMatch(/last read Wed, Dec 23, 11:39 PM PST/);
      expect((await run(db)).pushes).toEqual([]);
      expect(await open(db, PICKUP_POOL_STALE)).toMatchObject([{ status: "open", blocks: false }]);
      // A fresh read: the notice closes (the plan itself then stops on My Team, which this test has none of).
      await db.insert(snapshots).values({ id: "pool2", leagueId: "hawks", source: "fods", kind: PICKUP_POOL_KIND, periodKey: "2026-12-27", fetchedAt: new Date("2026-12-28T06:40:00Z"), sha256: "x", payload: { readAt: "2026-12-28T06:40:00Z", pool: [], offers: [] } });
      await run(db);
      expect((await open(db, PICKUP_POOL_STALE)).map((x) => x.status)).toEqual(["resolved"]);
    } finally {
      await close();
    }
  });

  it("say nothing when the stop was told already (the sign-in hold, the nightly read's failure)", async () => {
    for (const kind of ["fods-login-required", FODS_NIGHTLY_READ_FAILED]) {
      const { db, close } = await setup();
      try {
        await stalePool(db);
        await db.insert(exceptions).values({ id: "told", leagueId: "hawks", kind, message: "told", blocks: false });
        expect((await run(db)).pushes).toEqual([]);
        expect(await open(db, PICKUP_POOL_STALE)).toEqual([]);
      } finally {
        await close();
      }
    }
  });
});
