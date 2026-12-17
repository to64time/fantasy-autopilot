import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MIGRATIONS_FOLDER } from "../src/migrate";
import { leagues } from "../src/index";
import { ensureMigratedDataDirFile, migratedCacheKey, migratedCachePath, openMemoryDb } from "../src/testing";

/** The migrated test database is built once per run and loaded from a file (audit O-09); what must stay true. */
describe("the shared migrated test database (audit O-09)", () => {
  it("every openMemoryDb is still its own database: a row written in one is not in the next", async () => {
    const a = await openMemoryDb();
    const b = await openMemoryDb();
    await a.db.insert(leagues).values({ id: "only-in-a", name: "A", sport: "nfl", platform: "yahoo" });
    expect((await a.db.select().from(leagues)).map((l) => l.id)).toEqual(["only-in-a"]);
    expect(await b.db.select().from(leagues)).toEqual([]);
    await a.close();
    // A database opened after the write, from the same copy, is empty too: the copy itself is never written to.
    const c = await openMemoryDb();
    expect(await c.db.select().from(leagues)).toEqual([]);
    await b.close();
    await c.close();
  });

  it("the copy is named by the migrations: a changed or added migration, or a changed journal, is another copy", () => {
    const copy = mkdtempSync(join(tmpdir(), "fa-migrations-"));
    cpSync(MIGRATIONS_FOLDER, copy, { recursive: true });
    const key = migratedCacheKey(copy);
    expect(key).toBe(migratedCacheKey(MIGRATIONS_FOLDER));
    expect(migratedCachePath(MIGRATIONS_FOLDER)).toContain(key);
    // A new migration file.
    writeFileSync(join(copy, "9999_new.sql"), "select 1;");
    const withNew = migratedCacheKey(copy);
    expect(withNew).not.toBe(key);
    // An edit to the journal.
    const journal = join(copy, "meta", "_journal.json");
    writeFileSync(journal, readFileSync(journal, "utf8").replace('"entries"', '"entries" '));
    expect(migratedCacheKey(copy)).not.toBe(withNew);
  });

  it("the file is there once asked for, and is off with FA_TEST_PGDATA_CACHE=off", async () => {
    const path = await ensureMigratedDataDirFile();
    expect(path).toBe(migratedCachePath());
    expect(existsSync(path!)).toBe(true);
    const before = process.env.FA_TEST_PGDATA_CACHE;
    process.env.FA_TEST_PGDATA_CACHE = "off";
    try {
      expect(await ensureMigratedDataDirFile()).toBeUndefined();
    } finally {
      if (before === undefined) delete process.env.FA_TEST_PGDATA_CACHE;
      else process.env.FA_TEST_PGDATA_CACHE = before;
    }
  });
});
