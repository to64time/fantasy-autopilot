import { describe, expect, it } from "vitest";
import { journalOutOfOrder, pendingMigrations } from "../../../tools/lib/migrations-check";

const journal = [
  { idx: 0, tag: "0000_init", when: 100 },
  { idx: 1, tag: "0001_a", when: 200 },
  { idx: 2, tag: "0002_b", when: 300 },
];

describe("pendingMigrations (Deploy jobs' check, audit BUG-185)", () => {
  it("lists the journal entries the database has not applied, in order", () => {
    expect(pendingMigrations(journal, [100]).map((e) => e.tag)).toEqual(["0001_a", "0002_b"]);
    expect(pendingMigrations(journal, [100, 200, 300])).toEqual([]);
  });
  it("an empty database is behind by all of them", () => {
    expect(pendingMigrations(journal, []).map((e) => e.idx)).toEqual([0, 1, 2]);
  });
  it("a migration with an older journal time that was never applied is pending, and marked as one drizzle will pass over (audit R-08)", () => {
    // Two branches: 0001 (when 150) was generated first and merged second; the database already has 100 and 200.
    const merged = [
      { idx: 0, tag: "0000_init", when: 100 },
      { idx: 1, tag: "0001_late_merge", when: 150 },
      { idx: 2, tag: "0002_b", when: 200 },
    ];
    // The old check (only entries newer than the newest applied) answered [] here.
    expect(pendingMigrations(merged, [100, 200])).toEqual([{ idx: 1, tag: "0001_late_merge", when: 150, skippedByDrizzle: true }]);
    // A plain newer one is not marked.
    expect(pendingMigrations(merged, [100, 150])).toEqual([{ idx: 2, tag: "0002_b", when: 200, skippedByDrizzle: false }]);
    // postgres-js hands back bigint columns as strings: they compare as numbers.
    expect(pendingMigrations(merged, ["100", "150", "200"] as unknown as number[])).toEqual([]);
  });
});

describe("journalOutOfOrder (audit R-08)", () => {
  it("is empty for a journal whose times rise with idx, and names an entry not newer than an earlier one", () => {
    expect(journalOutOfOrder(journal)).toEqual([]);
    expect(journalOutOfOrder([journal[0]!, { idx: 1, tag: "0001_a", when: 400 }, journal[2]!]).map((e) => e.tag)).toEqual(["0002_b"]);
    expect(journalOutOfOrder([journal[0]!, { idx: 1, tag: "0001_same", when: 100 }]).map((e) => e.tag)).toEqual(["0001_same"]);
    // Judged by idx, whatever order the file lists them in.
    expect(journalOutOfOrder([journal[2]!, journal[0]!, journal[1]!])).toEqual([]);
  });
});
