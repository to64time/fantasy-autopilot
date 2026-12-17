import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MIGRATIONS_FOLDER } from "../src/migrate";

/**
 * drizzle applies only the journal entries newer than the newest migration a database has recorded. A migration whose
 * `when` is older than an earlier entry's (two branches each generated one and merged in the other order) is therefore
 * never applied to production, while a fresh test database applies everything, so no other test can see it (audit R-08).
 */
describe("the migration journal (audit R-08)", () => {
  const journal = (JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8")) as { entries: Array<{ idx: number; tag: string; when: number }> }).entries;

  it("has an idx for every entry, counting from 0 with no gap, in file order", () => {
    expect(journal.length).toBeGreaterThan(0);
    expect(journal.map((e) => e.idx)).toEqual(journal.map((_, i) => i));
  });

  it("each entry's `when` is newer than every earlier entry's, or production would never apply it", () => {
    for (let i = 1; i < journal.length; i++) {
      expect(journal[i]!.when, `${journal[i]!.tag} has a time not newer than ${journal[i - 1]!.tag}'s: generate it again on main (never edit an applied migration)`).toBeGreaterThan(journal[i - 1]!.when);
    }
  });

  it("no two entries share a time (the check compares the applied set by it)", () => {
    expect(new Set(journal.map((e) => e.when)).size).toBe(journal.length);
  });
});
