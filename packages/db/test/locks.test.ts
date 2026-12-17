import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { DB_CONNECT_TIMEOUT_S, DB_IDLE_TIMEOUT_S, driverTimeouts } from "../src/client";
import { LOCK_TIMEOUT_MS, LOCKED_STATEMENT_TIMEOUT_MS, boundWaits, lockKey } from "../src/locks";
import { leagues } from "../src/schema";
import { editLeagueSettings } from "../src/site-settings";
import { openMemoryDb } from "../src/testing";

const setting = async (db: { execute: (q: ReturnType<typeof sql>) => Promise<unknown> }, name: string): Promise<string> => {
  const r = (await db.execute(sql`select current_setting(${name}) as v`)) as { rows?: Array<{ v: string }> } | Array<{ v: string }>;
  return (Array.isArray(r) ? r : r.rows!)[0]!.v;
};

describe("bounded waits (audit R-11)", () => {
  it("a lock-taking transaction has a lock and a statement timeout, and they end with it", async () => {
    const { db, close } = await openMemoryDb();
    expect(await setting(db, "lock_timeout")).toBe("0");
    await db.transaction(async (tx) => {
      await lockKey(tx, "exception|hawks|x");
      expect(await setting(tx, "lock_timeout")).toBe(`${LOCK_TIMEOUT_MS / 1000}s`);
      expect(await setting(tx, "statement_timeout")).toBe(`${LOCKED_STATEMENT_TIMEOUT_MS / 60_000}min`);
    });
    await db.transaction(async (tx) => {
      await boundWaits(tx);
      expect(await setting(tx, "lock_timeout")).toBe("10s");
    });
    expect(await setting(db, "lock_timeout")).toBe("0");
    expect(await setting(db, "statement_timeout")).toBe("0");
    await close();
  });

  it("a settings edit still reads, edits and writes under the row lock", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    const out = await editLeagueSettings(db, "hawks", (s) => ({ next: { ...s, dpes: [] }, result: "saved" }));
    expect(out).toBe("saved");
    await close();
  });

  it("the driver's idle and connect timeouts are set unless the address gives its own", () => {
    expect(driverTimeouts("postgres://u:p@h:5432/db")).toEqual({ idle_timeout: DB_IDLE_TIMEOUT_S, connect_timeout: DB_CONNECT_TIMEOUT_S });
    expect(driverTimeouts("postgres://u:p@h:5432/db?idle_timeout=20&connect_timeout=10")).toEqual({});
    expect(driverTimeouts("postgres://u:p@h:5432/db?idle_timeout=20")).toEqual({ connect_timeout: DB_CONNECT_TIMEOUT_S });
    expect(driverTimeouts("not a url")).toEqual({ idle_timeout: DB_IDLE_TIMEOUT_S, connect_timeout: DB_CONNECT_TIMEOUT_S });
  });
});
