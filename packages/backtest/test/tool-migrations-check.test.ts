import { describe, expect, it } from "vitest";
import { pendingMigrations } from "../../../tools/lib/migrations-check";

const journal = [
  { idx: 0, tag: "0000_init", when: 100 },
  { idx: 1, tag: "0001_a", when: 200 },
  { idx: 2, tag: "0002_b", when: 300 },
];

describe("pendingMigrations (Deploy jobs' check, audit BUG-185)", () => {
  it("lists the journal entries newer than the newest applied one, in order", () => {
    expect(pendingMigrations(journal, [100]).map((e) => e.tag)).toEqual(["0001_a", "0002_b"]);
    expect(pendingMigrations(journal, [100, 200, 300])).toEqual([]);
  });
  it("an empty database is behind by all of them", () => {
    expect(pendingMigrations(journal, []).map((e) => e.idx)).toEqual([0, 1, 2]);
  });
});
